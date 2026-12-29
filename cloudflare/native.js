import { picks } from "../web/picks.js";
import { parseTarget } from "./drives.js";
import { indexed } from "./index.js";
import { catalog, checked, merge, norm, now, shares } from "./common.js";
import { applyChecks, classify, fileCheck, saveCheck } from "./checks.js";
import { getJob, realtime, saveResources } from "./feeds.js";
import { schedule, usage } from "./scheduler.js";
import { ranked } from "./relevance.js";
import { media } from "./media.js";
import { mediaSources, externalDrives } from "../web/links.js";
import { official } from "./providers.js";

// Low-volume traffic can rank public suggestions immediately, without
// disclosing the text of a visitor's one-off query. Systems belong to software.
const publicTitles = new Map();
for (const [section, titles] of Object.entries(picks)) {
  const kind = section === "systems" ? "software" : section;
  for (const title of titles) publicTitles.set(kind + ":" + norm(title), title);
}
const publicTerms = JSON.stringify([...publicTitles.keys()]);
// A paste is supported even if a channel has no indexed shares. Only offer
// international drive filters when the coverage roll-up has seen that drive
// for this category. Do not scan the resource table during discovery.
async function catalogChannels(db) {
  const coverage = await getJob(db, "coverage", {});
  return Object.fromEntries(
    Object.keys(catalog.index).map((kind) => {
      if (kind === "media") return [kind, Object.keys(mediaSources)];
      const types = new Set(
        kind === "film"
          ? shares.filter((id) => !Object.hasOwn(externalDrives, id))
          : catalog.channels[kind] || [],
      );
      for (const [section, feed] of catalog.feeds) {
        if (section !== kind) continue;
        for (const id of Object.keys(coverage[feed] || {})) {
          if (shares.includes(id) && coverage[feed][id] > 0) types.add(id);
        }
      }
      return [kind, [...types]];
    }),
  );
}

export async function info(db, path) {
  if (path === "/health")
    return {
      ok: true,
      mode: "cloudflare",
      revision: catalog.revision,
      public: true,
      storage: "D1",
      cron: await getJob(db, "cron", null),
      checks: await usage(db),
      channels: catalog.feeds.length,
      gutenberg_texts: catalog.books,
      software_catalog: catalog.software,
      catalog_channels: await catalogChannels(db),
    };
  if (path === "/quality") return getJob(db, "quality", {});
  const day = Math.floor(now() / 86400);
  const { results } = await db
    .prepare(
      `WITH weekly AS (
       SELECT kind,term,min(title) AS title,sum(hits) AS count,max(day) AS last_day,max(rowid) AS last_id
       FROM heat WHERE day BETWEEN ? AND ?
       GROUP BY kind,term
       HAVING sum(hits)>=3 OR (kind || ':' || term) IN (SELECT value FROM json_each(?))
     ), ranked AS (
       SELECT *,row_number() OVER (PARTITION BY kind ORDER BY count DESC,last_day DESC,last_id DESC) AS position
       FROM weekly
     )
     SELECT kind,term,title,count FROM ranked WHERE position<=6
     ORDER BY count DESC,last_day DESC,last_id DESC`,
    )
    .bind(day - 6, day, publicTerms)
    .all();
  const trending = results.map(({ kind, term, title, count }) => ({
    kind,
    title: publicTitles.get(kind + ":" + term) ?? title,
    count,
  }));
  return {
    public: true,
    catalog_channels: await catalogChannels(db),
    trending,
    ready: await getJob(db, "ready", []),
  };
}
export function record(db, q) {
  const term = norm(q.q);
  const title = publicTitles.get(q.kind + ":" + term);
  if (!title && (q.q.length > 80 || /[@:?=&]|\d{8}|https|token|password/i.test(q.q))) return;
  return db
    .prepare(`INSERT INTO heat VALUES(?,?,?,?,1) ON CONFLICT(day,kind,term) DO UPDATE SET hits=hits+1`)
    .bind(Math.floor(now() / 86400), q.kind, term, title ?? q.q)
    .run();
}
function summarize(q, items, sources, start, cached) {
  const groups = new Set(items.map((v) => norm(v.title)));
  if (q.verify)
    for (const v of items) {
      if (!v.checked_at && !v.checking && v.state === "link" && parseTarget(v)) v.can_check = true;
    }
  return {
    mode: "cloudflare",
    query: q,
    items,
    sources,
    cached,
    pending: items.filter((v) => v.checking).length,
    ms: Date.now() - start,
    raw: sources.reduce((n, s) => n + s.count, 0),
    unique_urls: items.length,
    groups: groups.size,
    verified_groups: new Set(items.filter(checked).map((v) => norm(v.title))).size,
  };
}
const cacheKey = (q) => JSON.stringify([6, q.kind, q.q, q.aliases, [...q.channels].sort(), q.verify]);
export async function search(env, ctx, q, status, emit = () => {}, selection) {
  const start = Date.now(),
    db = env.DB,
    key = cacheKey(q);
  const row = await db.prepare("SELECT body FROM cache WHERE id=? AND until>?").bind(key, now()).first();
  if (row) {
    const { items, sources, quality } = JSON.parse(row.body);
    emit(
      "start",
      sources.map((s) => s.source),
    );
    for (const stat of sources) emit("source", { stat, items: [] });
    let results = await applyChecks(db, q, items);
    // A manual request can only select entries in this exact live snapshot.
    // Never pass a client-supplied target to fetch or to the queue.
    const candidates = selection
      ? results.filter(
          (v) =>
            (!selection.target || selection.target === v.url) &&
            (!selection.drive || selection.drive === v.type),
        )
      : results;
    if (selection?.target && !candidates.length) return null;
    const started = (!status || selection) && q.verify ? await schedule(env, ctx, candidates) : 0;
    if (started) results = await applyChecks(db, q, items);
    const snapshot = summarize(q, ranked(q, results, quality), sources, start, true);
    if (selection && !started && !snapshot.pending && candidates.some((v) => v.can_check)) {
      const { search } = await usage(db);
      snapshot.pause = search.used >= search.limit ? "quota" : "cooldown";
    }
    return snapshot;
  }
  if (status) return null;
  const scores = getJob(db, "quality", {}).catch(() => ({}));
  const jobs = q.kind === "media" ? media(q) : { d1: () => indexed(db, q) };
  if (q.kind !== "media" && q.channels.includes("official")) Object.assign(jobs, official(q, env));
  if (
    q.channels.some((c) => shares.includes(c)) &&
    ["film", "book", "software", "paper", "model"].includes(q.kind)
  )
    jobs["pan:tg"] = async () => realtime(db, q, await scores);
  emit("start", Object.keys(jobs));
  const sources = [],
    results = [],
    checks = [],
    testing = new Set();
  let driveWork;
  await Promise.all(
    Object.entries(jobs).map(async ([source, run]) => {
      const begun = Date.now();
      const stat = { source, count: 0 };
      let items = [];
      try {
        const raw = (await run()).map((v) => ({ ...v, sources: v.sources || [source] }));
        items = ranked(q, await applyChecks(db, q, merge(raw)), await scores);
        stat.count = items.length;
        if (source === "pan:tg" && raw.length) ctx.waitUntil(saveResources(db, q.kind, raw));
      } catch (error) {
        // Do not expose URLs, response text, stack traces or query strings.
        const message = error?.message || "";
        // Missing package, edition or DOI is a legitimate empty response.
        const absent =
          message === "HTTP 404" && ["github", "homebrew", "pypi", "doi", "openlibrary"].includes(source);
        if (!absent)
          stat.error = /^(?:HTTP [45]\d\d|busy)$/.test(message)
            ? message
            : error?.name === "TimeoutError"
              ? "timeout"
              : "unavailable";
      }
      stat.ms = Date.now() - begun;
      sources.push(stat);
      results.push(...items);
      emit("source", {
        stat,
        items: q.verify
          ? items.map((v) => (v.state === "link" && !v.checked_at ? { ...v, state: "unchecked" } : v))
          : items,
      });
      if (!q.verify) return;
      if (!driveWork && items.some((v) => shares.includes(v.type) && !v.checked_at && !v.checking)) {
        driveWork = schedule(env, ctx, items, (update) => {
          const v = items.find((v) => v.url === update.url);
          if (v) emit("checked", classify(q, { ...v, ...update, sources: v.sources }));
        }).catch(() => 0);
      }
      const candidates = items.filter(
        (v) => !v.checked_at && ["model", "torrent", "pdf"].includes(v.type) && !testing.has(v.url),
      );
      for (const v of candidates.slice(0, 2)) {
        if (testing.size >= (q.kind === "model" ? 8 : 6)) break;
        testing.add(v.url);
        checks.push(
          (async () => {
            const details = await fileCheck(v);
            if (!details) return;
            const update = await saveCheck(db, v, details);
            results.push(update);
            emit("checked", update);
          })().catch(() => {}),
        );
      }
    }),
  );
  await Promise.all(checks);
  const scoresBySource = await scores;
  const candidates = merge(results, results.length);
  const items = candidates.length <= 100 ? candidates : ranked(q, candidates, scoresBySource, 100);
  const quality = Object.fromEntries(
    [...new Set(items.flatMap((v) => v.sources))]
      .filter((n) => scoresBySource[n])
      .map((n) => [n, { score: scoresBySource[n].score }]),
  );
  await driveWork;
  // Cache candidate metadata separately. Evidence can change between two polls.
  const raw = items.map(
    ({
      url,
      title,
      type,
      sources,
      size_bytes,
      reported_sha256,
      id_match,
      author,
      year,
      language,
      media,
      format,
    }) => ({
      url,
      title,
      type,
      sources,
      state: shares.includes(type) ? "link" : "metadata",
      size_bytes,
      reported_sha256,
      id_match,
      author,
      year,
      language,
      media,
      format,
    }),
  );
  // Do not pin a transient upstream outage for the full half hour.
  const degraded = sources.some((s) => s.error);
  const ttl = items.length && !degraded ? 1800 : 120;
  await db
    .prepare("INSERT OR REPLACE INTO cache VALUES(?,?,?)")
    .bind(key, JSON.stringify({ items: raw, sources, quality }), now() + ttl)
    .run();
  const latest = q.verify ? await applyChecks(db, q, raw) : items;
  return summarize(q, ranked(q, latest, quality), sources, start, false);
}
