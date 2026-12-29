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

// Round-robin prevents a single high-volume provider from occupying every slot.
// Keep room under the per-invocation request ceiling for search and D1 operations.
export function selectChecks(items, max = 6, cost = 20) {
  const groups = new Map(),
    selected = [];
  for (const v of items) {
    if (v.checked_at || v.checking || !Object.hasOwn(requestCost, v.type) || !parseTarget(v)) continue;
    if (!groups.has(v.type)) groups.set(v.type, []);
    groups.get(v.type).push(v);
  }
  const order = ["quark", "uc", "115", "123", "baidu", "aliyun", "tianyi", "xunlei"];
  for (let depth = 0; depth < max && selected.length < max; depth++) {
    for (const type of order) {
      const v = groups.get(type)?.[depth];
      if (!v || cost < requestCost[type]) continue;
      selected.push({ url: v.url, source: v.sources[0] });
      cost -= requestCost[type];
      if (selected.length === max) break;
    }
  }
  return selected;
}

async function enqueue(db, rows, priority, t, lease) {
  if (!rows.length) return [];
  const { results } = await db
    .prepare(
      `INSERT INTO queue(url,source,priority,queued,lease)
    SELECT json_extract(value,'$.url'),json_extract(value,'$.source'),?,?,? FROM json_each(?)
    WHERE NOT EXISTS(SELECT 1 FROM evidence WHERE url=json_extract(value,'$.url') AND due>?)
    ON CONFLICT(url) DO UPDATE SET priority=excluded.priority,queued=excluded.queued,lease=excluded.lease,source=excluded.source
    WHERE queue.lease<=? AND (queue.priority>excluded.priority OR excluded.lease>0)
    RETURNING url,source,priority,lease`,
    )
    .bind(priority, t, lease, JSON.stringify(rows), t, t)
    .all();
  return results;
}

export function queueChecks(db, items, priority = 10) {
  return enqueue(db, selectChecks(items, 2), priority, now(), 0);
}

export async function usage(db) {
  const t = now(),
    names = Object.keys(limits);
  const { results } = await db
    .prepare("SELECT id,value FROM jobs WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(names.map((n) => daily(n, t))))
    .all();
  return Object.fromEntries(
    names.map((name) => [
      name,
      { used: Number(results.find((r) => r.id === daily(name, t))?.value || 0), limit: limits[name] },
    ]),
  );
}

async function checkOne(db, v, allowBrowser) {
  const target = share(v.url);
  if (!target) return;
  const details = await driveCheck(target);
  if (details.reason === "rate limited") {
    await db
      .prepare("INSERT OR REPLACE INTO jobs VALUES(?,?,?)")
      .bind("pause:" + target.type, String(now() + 600), now())
      .run();
  }
  await saveCheck(db, { url: v.url, sources: [v.source] }, details);
  // Only unresolved dynamic pages merit a browser. No challenge retries.
  const fallback =
    allowBrowser &&
    ["xunlei", "aliyun", "115"].includes(target.type) &&
    details.state === "unknown" &&
    !["rate limited", "unsupported share URL"].includes(details.reason) &&
    target.url === v.url;
  if (fallback) {
    await db
      .prepare("UPDATE queue SET priority=?,lease=0 WHERE url=? AND lease=?")
      .bind(retryBrowser + (v.priority > 0 ? 1 : 0), v.url, v.lease)
      .run();
  } else {
    await db.prepare("DELETE FROM queue WHERE url=? AND lease=?").bind(v.url, v.lease).run();
  }
}

async function run(env, rows) {
  const queue = rows.slice();
  await Promise.all(
    Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) {
        const job = queue.shift();
        // The second wave can take up to another 8.5 seconds.
        if (job.lease - now() < 9) return;
        try {
          await checkOne(env.DB, job, !!env.BROWSER);
        } catch {
          console.warn("Could not store drive evidence");
        }
      }
    }),
  );
}

// Foreground jobs lease only the current query's URLs. Atomic upserts protect
// against two simultaneous searches for the same entry across edge locations.
export async function schedule(env, ctx, items) {
  if (!items.some((v) => !v.checked_at && !v.checking && Object.hasOwn(requestCost, v.type))) return 0;
  const t = now(),
    db = env.DB;
  const { results } = await db
    .prepare("SELECT id,value FROM jobs WHERE id=? OR (id GLOB 'pause:*' AND CAST(value AS INTEGER)>?)")
    .bind(daily("search", t), t)
    .all();
  const meter = results.find((v) => v.id === daily("search", t));
  const paused = new Set(results.filter((v) => v.id.startsWith("pause:")).map((v) => v.id.slice(6)));
  const remaining = Math.max(0, limits.search - Number(meter?.value || 0));
  const candidates = selectChecks(items.filter((v) => !paused.has(v.type)));
  const rows = await enqueue(db, candidates.slice(0, remaining), 0, t, t + leaseSeconds);
  if (!rows.length) return 0;
  if (!(await quota(db, "search", rows.length, t))) {
    await db
      .prepare("DELETE FROM queue WHERE lease=? AND url IN (SELECT value FROM json_each(?))")
      .bind(t + leaseSeconds, JSON.stringify(rows.map((v) => v.url)))
      .run();
    return 0;
  }
  ctx.waitUntil(run(env, rows));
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
  const counts = await usage(db);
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
