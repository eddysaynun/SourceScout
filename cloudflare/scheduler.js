import { now, share } from "./common.js";
import { driveCheck, parseTarget, requestCost } from "./drives.js";
import { saveCheck, scrape } from "./checks.js";

// Free tier: each queue insert, evidence write and queue delete may also
// update two indexes. These are app safety ceilings, not promised capacity.
export const limits = { search: 2400, background: 1200, browser: 26 };
const retryBrowser = 20;
const leaseSeconds = 26;
const daily = (name, t) => name + "-" + Math.floor(t / 86400);
function quota(db, name, n, t) {
  const cap =
    name === "background" ? Math.floor((((t % 86400) + 60) * limits.background) / 86400) : limits[name];
  return db
    .prepare(
      `INSERT INTO jobs(id,value,updated) SELECT ?,?,? WHERE ?<=?
    ON CONFLICT(id) DO UPDATE SET value=CAST(value AS INTEGER)+?,updated=excluded.updated
    WHERE CAST(value AS INTEGER)+?<=? AND updated<=? RETURNING value`,
    )
    .bind(daily(name, t), n, t, n, cap, n, n, cap, t - (name === "browser" ? 20 : 0))
    .first();
}

// One row per drive and UTC day. Count finished HTTP checks, even if a
// subsequent browser check replaces the evidence for the same URL.
const prefix = (t) => daily("http", t) + ":";
const states = ["listed", "share_open", "expired", "blocked", "locked", "unknown"];
function recordHTTP(db, type, details) {
  const t = now();
  const state = states.includes(details.state) ? details.state : "unknown";
  const path = "$." + state;
  return db
    .prepare(
      `INSERT INTO jobs VALUES(?,json_object('total',1,'requests',?,'ms',?,?,1),?)
    ON CONFLICT(id) DO UPDATE SET value=json_set(jobs.value,
    '$.total',json_extract(jobs.value,'$.total')+1,
    '$.requests',json_extract(jobs.value,'$.requests')+?,
    '$.ms',json_extract(jobs.value,'$.ms')+?,
    ?,coalesce(json_extract(jobs.value,?),0)+1),updated=excluded.updated`,
    )
    .bind(
      prefix(t) + type,
      details.requests,
      details.check_ms,
      state,
      t,
      details.requests,
      details.check_ms,
      path,
      path,
    );
}
function providers(rows, t) {
  const result = {};
  for (const { id, value } of rows) {
    if (!id.startsWith(prefix(t))) continue;
    const type = id.slice(prefix(t).length);
    if (!Object.hasOwn(requestCost, type)) continue;
    const { ms, ...counts } = JSON.parse(value);
    result[type] = { ...counts, avg_ms: Math.round(ms / counts.total) };
  }
  return result;
}

// Favour fast, usable listings. A directory alone is weak evidence. A
// provider that repeatedly returns only a shell still works when requested
// explicitly or when there are no alternatives.
function quality(row) {
  if (!row || row.total < 5) return 0.4;
  const visible = (row.listed || 0) + 0.25 * (row.share_open || 0);
  return (visible + 2) / (row.total + 4) / (1 + row.avg_ms / 5000);
}
function uncertain(row) {
  return row?.total >= 5 && (row.unknown || 0) / row.total >= 0.8;
}

// Round-robin prevents a single high-volume provider from occupying every slot.
// Keep room under the per-invocation request ceiling for search and D1 operations.
export function selectChecks(items, max = 6, cost = 20, stats = {}) {
  const groups = new Map(),
    selected = [];
  for (const v of items) {
    if (v.checked_at || v.checking || !Object.hasOwn(requestCost, v.type) || !parseTarget(v)) continue;
    if (!groups.has(v.type)) groups.set(v.type, []);
    groups.get(v.type).push(v);
  }
  const order = ["quark", "uc", "115", "123", "baidu", "aliyun", "tianyi", "xunlei"];
  order.sort((a, b) => quality(stats[b]) - quality(stats[a]));
  const reliable = order.filter((type) => groups.has(type) && !uncertain(stats[type]));
  const pool = reliable.length ? reliable : order;
  for (let depth = 0; depth < max && selected.length < max; depth++) {
    for (const type of pool) {
      const v = groups.get(type)?.[depth];
      if (!v || cost < requestCost[type]) continue;
      selected.push({ url: v.url, source: v.sources[0] });
      cost -= requestCost[type];
      if (selected.length === max) break;
    }
  }
  return selected;
}

async function enqueue(db, rows, priority, t, lease, take = rows.length) {
  if (!rows.length) return [];
  const { results } = await db
    .prepare(
      `INSERT INTO queue(url,source,priority,queued,lease)
    SELECT json_extract(value,'$.url'),json_extract(value,'$.source'),?,?,? FROM json_each(?)
    WHERE NOT EXISTS(SELECT 1 FROM evidence WHERE url=json_extract(value,'$.url') AND due>?)
      AND (? OR NOT EXISTS(SELECT 1 FROM queue WHERE url=json_extract(value,'$.url') AND priority<=?))
    LIMIT ?
    ON CONFLICT(url) DO UPDATE SET priority=excluded.priority,queued=excluded.queued,lease=excluded.lease,source=excluded.source
    WHERE queue.lease<=? AND (queue.priority>excluded.priority OR excluded.lease>0)
    RETURNING url,source,priority,lease`,
    )
    .bind(priority, t, lease, JSON.stringify(rows), t, lease, priority, take, t)
    .all();
  return results;
}

export function queueChecks(db, items, priority = 10, take = 2) {
  // Let D1 skip previously checked or already queued links before limiting.
  return enqueue(db, selectChecks(items, 24, 120), priority, now(), 0, take);
}

export async function usage(db, withProviders = true) {
  const t = now(),
    names = Object.keys(limits);
  const { results } = await db
    .prepare(
      "SELECT id,value FROM jobs WHERE id IN (SELECT value FROM json_each(?))" +
        (withProviders ? " OR id GLOB ?" : ""),
    )
    .bind(JSON.stringify(names.map((n) => daily(n, t))), ...(withProviders ? [prefix(t) + "*"] : []))
    .all();
  const meters = Object.fromEntries(
    names.map((name) => [
      name,
      { used: Number(results.find((r) => r.id === daily(name, t))?.value || 0), limit: limits[name] },
    ]),
  );
  if (withProviders) meters.providers = providers(results, t);
  return meters;
}

async function checkOne(db, v, allowBrowser) {
  const target = share(v.url);
  if (!target) return;
  const details = await driveCheck(target, target.type === "xunlei" ? { timeout: 3500 } : {});
  if (details.reason === "rate limited") {
    await db
      .prepare("INSERT OR REPLACE INTO jobs VALUES(?,?,?)")
      .bind("pause:" + target.type, String(now() + 600), now())
      .run();
  }
  const updated = await saveCheck(
    db,
    { url: v.url, sources: [v.source] },
    details,
    recordHTTP(db, target.type, details),
  );
  // Only unresolved dynamic pages merit a browser. No challenge retries.
  const fallback =
    allowBrowser &&
    ["xunlei", "aliyun", "115"].includes(target.type) &&
    details.state === "unknown" &&
    details.reason === "unrecognized share page" &&
    target.url === v.url;
  if (fallback) {
    await db
      .prepare("UPDATE queue SET priority=?,lease=0 WHERE url=? AND lease=?")
      .bind(retryBrowser + (v.priority > 0 ? 1 : 0), v.url, v.lease)
      .run();
  } else {
    await db.prepare("DELETE FROM queue WHERE url=? AND lease=?").bind(v.url, v.lease).run();
  }
  return updated;
}

async function run(env, rows, onCheck) {
  const queue = rows.slice();
  await Promise.all(
    Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) {
        const job = queue.shift();
        // The second wave can take up to another 8.5 seconds.
        if (job.lease - now() < 9) return;
        try {
          const update = await checkOne(env.DB, job, !!env.BROWSER);
          if (update) onCheck?.(update);
        } catch {
          console.warn("Could not store drive evidence");
        }
      }
    }),
  );
}

// Foreground jobs lease only the current query's URLs. Atomic upserts protect
// against two simultaneous searches for the same entry across edge locations.
export async function schedule(env, ctx, items, onCheck) {
  if (!items.some((v) => !v.checked_at && !v.checking && Object.hasOwn(requestCost, v.type))) return 0;
  const t = now(),
    db = env.DB;
  const { results } = await db
    .prepare(
      "SELECT id,value FROM jobs WHERE id=? OR id GLOB ? OR (id GLOB 'pause:*' AND CAST(value AS INTEGER)>?)",
    )
    .bind(daily("search", t), prefix(t) + "*", t)
    .all();
  const meter = results.find((v) => v.id === daily("search", t));
  const paused = new Set(results.filter((v) => v.id.startsWith("pause:")).map((v) => v.id.slice(6)));
  const remaining = Math.max(0, limits.search - Number(meter?.value || 0));
  const candidates = selectChecks(
    items.filter((v) => !paused.has(v.type)),
    6,
    20,
    providers(results, t),
  );
  const rows = await enqueue(db, candidates.slice(0, remaining), 0, t, t + leaseSeconds);
  if (!rows.length) return 0;
  if (!(await quota(db, "search", rows.length, t))) {
    await db
      .prepare("DELETE FROM queue WHERE lease=? AND url IN (SELECT value FROM json_each(?))")
      .bind(t + leaseSeconds, JSON.stringify(rows.map((v) => v.url)))
      .run();
    return 0;
  }
  ctx.waitUntil(run(env, rows, onCheck));
  return rows.length;
}

async function browserFallback(env) {
  const t = now(),
    db = env.DB;
  if (!env.BROWSER) return;
  const v = await db
    .prepare(
      `UPDATE queue SET lease=? WHERE url=(
    SELECT q.url FROM queue q JOIN evidence e ON q.url=e.url
    WHERE q.priority>=? AND q.lease<=? AND q.queued>? AND e.state='unknown' AND e.due>?
    ORDER BY q.priority,q.queued DESC LIMIT 1) RETURNING url,source,lease`,
    )
    .bind(t + 40, retryBrowser, t, t - 1800, t)
    .first();
  if (!v) return;
  if (!(await quota(db, "browser", 1, t))) return;
  const target = share(v.url);
  if (target && target.url === v.url) {
    const start = Date.now();
    try {
      const d = await scrape(env.BROWSER, target);
      if (d.state !== "unknown")
        await saveCheck(
          db,
          { ...target, sources: [v.source] },
          { ...d, method: "browser", check_ms: Date.now() - start },
        );
    } catch {
      console.warn("Browser fallback unavailable");
    }
  }
  await db.prepare("DELETE FROM queue WHERE url=? AND lease=?").bind(v.url, v.lease).run();
}

export async function drain(env) {
  const db = env.DB,
    t = now();
  const counts = await usage(db, false);
  const available =
    Math.min(limits.background, Math.floor((((t % 86400) + 60) * limits.background) / 86400)) -
    counts.background.used;
  const tasks = [];
  if (available > 0)
    tasks.push(
      (async () => {
        const { results: paused } = await db
          .prepare("SELECT id FROM jobs WHERE id GLOB 'pause:*' AND CAST(value AS INTEGER)>?")
          .bind(t)
          .all();
        const { results } = await db
          .prepare(
            `UPDATE queue SET lease=? WHERE url IN
      (SELECT q.url FROM queue q WHERE q.priority<? AND q.lease<=? AND q.queued>?
       AND NOT EXISTS (SELECT 1 FROM evidence e WHERE e.url=q.url AND e.due>?)
       ORDER BY q.priority,q.queued DESC LIMIT ?) RETURNING url,source,priority,lease`,
          )
          .bind(t + leaseSeconds, retryBrowser, t, t - 86400, t, Math.min(2, available))
          .all();
        const jobs = results.filter((v) => !paused.some((p) => p.id === "pause:" + share(v.url)?.type));
        if (jobs.length && (await quota(db, "background", jobs.length, t))) await run(env, jobs);
      })(),
    );
  if (counts.browser.used < limits.browser) tasks.push(browserFallback(env));
  await Promise.all(tasks);
}
