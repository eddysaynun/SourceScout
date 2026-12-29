import {
  catalog,
  download,
  item,
  merge,
  norm,
  now,
  readJSON,
  repo,
  share,
  shares,
  matches,
} from "./common.js";
import { drain, queueChecks } from "./scheduler.js";

function clean(html) {
  return html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .trim();
}
function entry(kind, raw, title, source) {
  const drive = share(raw);
  if (drive) return { ...item(title, drive.url, drive.type, "link"), sources: [source] };
  const paper = raw.match(/^https:\/\/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?/);
  if (kind === "paper" && paper)
    return { ...item(title, "https://arxiv.org/pdf/" + paper[1], "pdf"), sources: [source] };
  const host = kind === "software" ? "github.com" : kind === "model" ? "huggingface.co" : null;
  if (!host || !raw.startsWith("https://" + host + "/")) return;
  const id = raw.split("/").slice(3, 5).join("/");
  if (repo.test(id))
    return {
      ...item(id + " " + title, "https://" + host + "/" + id, kind === "model" ? "model" : "catalog"),
      sources: [source],
    };
}

export function parseFeed(kind, name, html) {
  const ids = [],
    items = [];
  for (const block of html.split('data-post="').slice(1)) {
    const post = block.match(/^([\w]+)\/(\d+)"/);
    if (post?.[1].toLowerCase() !== name.toLowerCase()) continue;
    const id = Number(post[2]);
    ids.push(id);
    const body = block.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (!body) continue;
    const text = clean(body.replace(/<br\s*\/?>/gi, "\n"));
    const title = (
      text.match(/(?:^|\n)\s*(?:名称|片名|书名)[：:]\s*([^\n]+)/)?.[1] ||
      text.split("\n").find((line) => norm(line) && !line.includes("http")) ||
      ""
    )
      .trim()
      .slice(0, 150);
    if (!title) continue;
    for (const [, url] of body.matchAll(/href="(https?:\/\/[^"]{1,500})"/g)) {
      const v = entry(kind, clean(url), title, "tg:" + name);
      if (v) items.push({ ...v, id });
    }
  }
  return { ids, items: items.reverse() };
}
async function page(kind, name, params = "") {
  const html = await download("https://t.me/s/" + name + params);
  const data = parseFeed(kind, name, html);
  if (!data.ids.length && !html.includes("tgme_channel_info")) throw Error("invalid feed");
  return data;
}
// Recompute from actual indexed origins instead of assuming a channel's
// name identifies its provider. Several feeds publish on multiple drives.
async function channelCoverage(db) {
  const { results } = await db
    .prepare(
      `SELECT substr(json_extract(item,'$.sources[0]'),4) name,
    channel,count(*) samples FROM resources WHERE json_extract(item,'$.sources[0]') LIKE 'tg:%'
    GROUP BY name,channel`,
    )
    .all();
  const coverage = Object.create(null);
  for (const row of results) {
    (coverage[row.name] ??= Object.create(null))[row.channel] = row.samples;
  }
  await job(db, "coverage", coverage);
}

export function chooseFeeds(q, coverage, quality, slot) {
  const names = catalog.feeds.filter(([kind]) => kind === q.kind).map(([, name]) => name);
  if (!names.length) return [];
  const targets = new Set(q.channels.filter((c) => shares.includes(c)));
  const weights = (name) => coverage[name] || {};
  const gain = (name) => [...targets].reduce((n, id) => n + Math.log2(1 + (weights(name)[id] || 0)), 0);
  const score = (name) => gain(name) * (quality["tg:" + name]?.score ?? 50);
  const ranked = names.filter((n) => score(n) > 0);
  const pool = ranked.length ? ranked : names;
  const selected = [];
  // First cover as many requested providers as possible, then rotate within
  // that pool so that one large channel doesn't permanently hide the rest.
  while (pool.length && selected.length < 3) {
    pool.sort((a, b) => score(b) - score(a));
    const idx = score(pool[0]) === 0 ? slot % pool.length : 0;
    const [name] = pool.splice(idx, 1);
    selected.push(name);
    for (const type of Object.keys(weights(name))) targets.delete(type);
  }
  return selected;
}

export async function realtime(db, q, quality) {
  const coverage = await getJob(db, "coverage", {});
  const selected = chooseFeeds(q, coverage, quality, Math.floor(now() / 1800));
  if (!selected.length) return [];
  const jobs = selected.map((name) => [name, q.q]);
  const alt = q.aliases.find((a) => norm(a) !== norm(q.q));
  if (alt) jobs.push([selected[0], alt]);
  const responses = await Promise.allSettled(
    jobs.map(([name, text]) => page(q.kind, name, "?q=" + encodeURIComponent(text))),
  );
  if (responses.every((x) => x.status === "rejected")) throw Error("feeds unavailable");
  return merge(
    responses
      .flatMap((x) => x.value?.items || [])
      .filter((v) => q.channels.includes(v.type) && matches(q, v.title)),
    32,
  );
}

export async function saveResources(db, kind, list) {
  if (!list.length) return;
  const rows = merge(list, 30).map((v) => ({ term: norm(v.title), v }));
  await db
    .prepare(
      `INSERT OR IGNORE INTO resources
    SELECT ?,json_extract(value,'$.v.url'),json_extract(value,'$.v.type'),json_extract(value,'$.term'),
    json_extract(value,'$.v'),? FROM json_each(?)`,
    )
    .bind(kind, now(), JSON.stringify(rows))
    .run();
}

async function sync(db, [kind, name], history = false) {
  const t = now();
  const f = (await db.prepare("SELECT * FROM feeds WHERE name=?").bind(name).first()) || {
    latest: 0,
    oldest: 0,
    high: 0,
    boundary: 0,
    pages: 0,
  };
  if (history && (!f.oldest || f.pages >= 12)) return;
  const before = history ? f.oldest : f.boundary;
  let data;
  try {
    data = await page(kind, name, before ? "?before=" + before : "");
  } catch {
    await db
      .prepare(
        `INSERT INTO feeds(name,kind,attempted,error) VALUES(?,?,?,'unavailable')
      ON CONFLICT(name) DO UPDATE SET attempted=excluded.attempted,error=excluded.error`,
      )
      .bind(name, kind, t)
      .run();
    return;
  }
  const records = data.items.filter((v) => (history ? v.id < before : v.id > f.latest));
  await saveResources(db, kind, records);
  await queueChecks(db, records, 10);
  const lo = Math.min(...data.ids),
    hi = Math.max(...data.ids);
  if (history) {
    if (lo >= before) f.pages = 12;
    else {
      f.oldest = lo;
      f.pages++;
    }
  } else if (data.ids.length) {
    f.high = Math.max(f.high, hi);
    if (!f.oldest) f.oldest = lo;
    if (f.latest && lo > f.latest + 1 && (!before || lo < before)) f.boundary = lo;
    else {
      f.latest = f.high;
      f.boundary = 0;
    }
  } else if (before) {
    f.latest = f.high;
    f.boundary = 0;
  }
  await db
    .prepare(
      `INSERT INTO feeds VALUES (?,?,?,?,?,?,?,?,?,'',?)
    ON CONFLICT(name) DO UPDATE SET latest=excluded.latest,oldest=excluded.oldest,boundary=excluded.boundary,
    high=excluded.high,pages=excluded.pages,synced=excluded.synced,attempted=excluded.attempted,
    error='',hits=feeds.hits+excluded.hits`,
    )
    .bind(name, kind, f.latest, f.oldest, f.boundary, f.high, f.pages, t, t, records.length)
    .run();
}

// Refresh bounded batches on top of the full build-time catalogs.
async function refresh(db, slot) {
  const folders = Object.entries(catalog.repos).flatMap(([r, dirs]) => dirs.map((d) => [r, d]));
  const [key, dir] = [["downloads"], ["newmodels"], ["papers"], ["gutenberg"], ...folders][
    slot % (4 + folders.length)
  ];
  let kind,
    list = [];
  if (dir) {
    const source = "index:" + key.split("/")[0];
    kind = dir.includes("软件") ? "software" : dir.includes("学习") ? "book" : "film";
    const text = await download(
      "https://raw.githubusercontent.com/" +
        key +
        "/main/" +
        dir.split("/").map(encodeURIComponent).join("/") +
        ".md",
      {},
      5000000,
    );
    const sample = text
      .slice(0, 45000)
      .replace(/<\/tr>/gi, "\n")
      .replace(/<\/td>/gi, "|");
    let name = "";
    for (const line of sample.split("\n")) {
      if (/^名称[：:]/.test(line)) name = line.slice(3).trim();
      const title = name || clean(line.replace(/^\|/, "").split("|")[0]);
      if (!title || title.length > 180) continue;
      for (const [url] of line.matchAll(/https:\/\/[\w.-]+\/s\/[\w-]+/g)) {
        const v = entry(kind, url, title, source);
        if (v) list.push(v);
      }
      if (list.length >= 30) break;
    }
  } else {
    const url = catalog.public[key].replace(/limit=\d+/, "limit=30");
    if (key === "papers") {
      kind = "paper";
      list = (await readJSON(url))
        .filter((v) => /^\d{4}\.\d{4,5}$/.test(v.paper?.id))
        .map((v) => item(v.paper.title, "https://arxiv.org/pdf/" + v.paper.id, "pdf"));
    } else if (key === "gutenberg") {
      kind = "book";
      list = Array.from((await download(url)).matchAll(/href="(\/ebooks\/\d+)">([^<]+)</g), (m) =>
        item(clean(m[2]), "https://www.gutenberg.org" + m[1]),
      );
    } else {
      kind = "model";
      list = (await readJSON(url))
        .filter((v) => repo.test(v.id))
        .map((v) => item(v.id, "https://huggingface.co/" + v.id, "model"));
    }
    for (const v of list) v.sources = ["public:" + key];
  }
  if (!list.length) throw Error("empty catalog");
  await saveResources(db, kind, list);
  await job(db, "sync:" + key + (dir ? "/" + dir : ""), list.length);
}

export const job = (db, id, value) =>
  db.prepare("INSERT OR REPLACE INTO jobs VALUES (?,?,?)").bind(id, JSON.stringify(value), now()).run();
export async function getJob(db, id, fallback) {
  const r = await db.prepare("SELECT value FROM jobs WHERE id=?").bind(id).first();
  return r ? JSON.parse(r.value) : fallback;
}
// Bound the samples and look up each title using the existing (kind,url)
// primary key. The cost should not grow with the entire resource history.
async function rollup(db) {
  const { results } = await db
    .prepare(
      `SELECT source,count(*) samples,
    sum(state IN ('listed','bytes','manifest','readable')) good
    FROM (SELECT source,state FROM evidence ORDER BY checked DESC LIMIT 2048) GROUP BY source`,
    )
    .all();
  const scores = Object.fromEntries(
    results.map((v) => [
      v.source,
      { samples: v.samples, score: Math.round((100 * (v.good + 2)) / (v.samples + 4)) },
    ]),
  );
  await job(db, "quality", scores);
  const t = now();
  const recent = await db
    .prepare(
      `WITH available AS (
     SELECT url,checked FROM evidence WHERE checked>=? AND due>? AND state IN ('listed','manifest','bytes','readable')
     ORDER BY checked DESC LIMIT 250
    )
    SELECT r.kind,r.channel,json_extract(r.item,'$.title') title FROM available e
    CROSS JOIN resources r ON r.url=e.url WHERE r.kind IN ('film','book','software','paper','model')
    ORDER BY e.checked DESC LIMIT 100`,
    )
    .bind(t - 86400, t)
    .all();
  const ready = [];
  for (const v of recent.results) {
    if (!shares.includes(v.channel)) v.channel = "official";
    if (v.title.length <= 50 && !ready.some((x) => x.title === v.title)) ready.push(v);
  }
  await job(db, "ready", ready);
}
async function cleanup(db) {
  const t = now();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires<=?").bind(t),
    db.prepare("DELETE FROM cache WHERE until<?").bind(t),
    db.prepare("DELETE FROM heat WHERE day<?").bind(Math.floor(t / 86400) - 6),
    db
      .prepare(
        "DELETE FROM jobs WHERE (id LIKE 'browser-%' OR id LIKE 'background-%' OR id LIKE 'search-%' OR id LIKE 'http-%') AND updated<?",
      )
      .bind(t - 172800),
    db.prepare("DELETE FROM queue WHERE queued<?").bind(t - 86400),
    db.prepare("DELETE FROM resources WHERE seen<?").bind(t - 90 * 86400),
    db.prepare("DELETE FROM evidence WHERE due<?").bind(t - 30 * 86400),
  ]);
}
export async function tick(event, env) {
  const db = env.DB,
    minute = Math.floor(event.scheduledTime / 60000),
    feeds = catalog.feeds;
  const needRollup = minute % 30 === 1 || !(await getJob(db, "quality", null));
  const tasks = { sync: sync(db, feeds[minute % feeds.length]), checks: drain(env), catalog: syncBuild(db) };
  if (minute % 60 === 4) tasks.recheck = recheck(db);
  if (minute % 3 === 0) tasks.history = sync(db, feeds[(Math.floor(minute / 3) + 1) % feeds.length], true);
  if (minute % 15 === 0) tasks.refresh = refresh(db, Math.floor(minute / 15));
  if (needRollup) tasks.rollup = rollup(db);
  if (minute % 360 === 7 || !(await db.prepare("SELECT 1 FROM jobs WHERE id='coverage'").first()))
    tasks.coverage = channelCoverage(db);
  if (minute % 1440 === 2) tasks.cleanup = cleanup(db);
  const jobs = await Promise.allSettled(Object.values(tasks));
  const failures = Object.keys(tasks).filter((key, i) => jobs[i].status === "rejected");
  await job(db, "cron", { at: now(), failures });
}

// Each production build carries the complete public catalog. Publish a few
// blocks per tick, preserving the previous data if an upstream was down.
async function syncBuild(db) {
  const cursor = await getJob(db, "build", {});
  if (cursor.revision === catalog.revision && cursor.done) return;
  const start = cursor.revision === catalog.revision ? cursor.offset : 0;
  let offset = 0;
  const work = [];
  for (const [kind, blocks] of Object.entries(catalog.index)) {
    for (const b of blocks) {
      if (offset++ < start) continue;
      work.push(
        db
          .prepare(
            `INSERT INTO catalogs VALUES(?,?,?,?,?)
        ON CONFLICT(kind,source,part) DO UPDATE SET content=excluded.content,updated=excluded.updated
        WHERE content<>excluded.content`,
          )
          .bind(b.source, kind, b.part, b.content, now()),
      );
      if (work.length === 8) break;
    }
    if (work.length === 8) break;
  }
  if (work.length) await db.batch(work);
  await job(db, "build", { revision: catalog.revision, offset, done: work.length < 8 });
}

async function recheck(db) {
  const { results } = await db
    .prepare(
      `SELECT url,source FROM evidence
    WHERE due<=? AND state IN ('listed','share_open')
      AND NOT EXISTS (SELECT 1 FROM queue q WHERE q.url=evidence.url)
    ORDER BY due DESC LIMIT 30`,
    )
    .bind(now())
    .all();
  const list = results.map((v) => ({ ...share(v.url), sources: [v.source] })).filter((v) => v.type);
  await queueChecks(db, list, 12, 6);
}
