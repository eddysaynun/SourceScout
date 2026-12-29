import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import catalog from "./generated/index.json" with { type: "json" };
const base = "https://sourcescout.heyedwardchen.com";
const request = (path, body, extra = {}) =>
  new Request(base + path, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...extra },
  });
const film = { q: "星际穿越", kind: "film", channels: ["quark", "baidu"] };

test("fallback searches without exposing credentials", async () => {
  const down = {};
  const health = await (await worker.fetch(new Request(base + "/health"), down)).json();
  assert.equal(health.mode, "catalog");
  assert.equal(health.revision, catalog.revision);
  const first = catalog.index.film[0].content.split("\n", 1)[0].split("\t");
  const query = { ...film, q: first[1], channels: [first[3]] };
  const r = await worker.fetch(request("/search/stream", query), down);
  const text = await r.text();
  assert.match(text, /event: start/);
  const result = JSON.parse(text.split("event: done\ndata: ")[1]);
  assert(result.items.length);
  assert(result.items.every((i) => i.type === first[3] && !i.url.includes("?") && i.state === "link"));
  assert.equal(result.verified_groups, 0);
  const os = await (await worker.fetch(request("/search", { kind: "software", q: "Debian" }), {})).json();
  assert(os.items.some((v) => v.url.includes("debian.org")));
});

test("reject administration, oversized searches and cross-site requests", async () => {
  const env = {};
  for (const [req, status] of [
    [new Request(base + "/discover", { method: "DELETE" }), 405],
    [request("/search", { ...film, include_known: true }), 400],
    [request("/search", { ...film, q: "x".repeat(5000) }), 400],
    [request("/search", film, { origin: "https://bad.example" }), 403],
  ])
    assert.equal((await worker.fetch(req, env)).status, status);
  assert.equal(
    (await worker.fetch(request("/search", film), { SEARCHES: { limit: async () => ({ success: false }) } }))
      .status,
    429,
  );
});

import { classify } from "./checks.js";
import { schedule, drain, usage, selectChecks, limits } from "./scheduler.js";
import { parseFeed, saveResources, tick } from "./feeds.js";
import { merge, share, now } from "./common.js";
import { readFileSync } from "node:fs";

test("reject unsupported channels, invalid kinds and deceptive hosts", async () => {
  for (const extra of [{ channels: ["vpc"] }, { kind: ["film"] }, { kind: "__proto__" }])
    assert.equal((await worker.fetch(request("/search", { ...film, ...extra }), {})).status, 400);
  assert.equal(share("https://pan.quark.cn.evil.invalid/s/abcd"), undefined);
  assert.equal(share("https://a@pan.quark.cn/s/abcd"), undefined);
  assert.equal(share("https://pan.quark.cn/other"), undefined);
  assert.equal(share("https://pan.quark.cn/s/abcd?tracking=9").url, "https://pan.quark.cn/s/abcd");
});
const html = `<div data-post="demo/18"><div class="tgme_widget_message_text js-message_text">名称：星际穿越<br/>
  <a href="https://pan.quark.cn/s/example">link</a></div></div><div data-post="demo/19"></div>`;
test("feed cursors include messages without links and preserve provenance", () => {
  const { ids, items } = parseFeed("film", "demo", html);
  assert.deepEqual(ids, [18, 19]);
  assert.equal(items[0].title, film.q);
  const rows = merge([...items, { ...items[0], sources: ["index:test"] }]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].sources, ["tg:demo", "index:test"]);
});
test("only matching files can pass", () => {
  const q = { ...film, aliases: [] };
  const state = (name) => classify(q, { state: "listed", files: [{ name }] }).state;
  assert.equal(state("Another.mp4"), "listed");
  assert.equal(state(film.q + ".txt"), "listed");
  assert.equal(state(film.q + ".mp4"), "file_match");
});

// Use the actual schema and SQL, without requiring credentials for the production database.
const sqlite = await import("node:sqlite").catch(() => null);
function database() {
  const sql = new sqlite.DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  return {
    prepare(text) {
      const p = sql.prepare(text);
      const stmt = (...params) => ({
        bind: stmt,
        first: async () => p.get(...params),
        all: async () => ({ results: p.all(...params) }),
        run: async () => p.run(...params),
      });
      return stmt();
    },
    batch: (arr) => Promise.all(arr.map((s) => s.all())),
  };
}
test("stream, cache, public HTTP, expiry and independent budgets", { skip: !sqlite }, async (t) => {
  const DB = database(),
    pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const env = { DB };
  const d = parseFeed("film", "demo", html);
  await saveResources(DB, "film", d.items);
  let finish;
  const wait = new Promise((resolve) => {
    finish = resolve;
  });
  let apiCalls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.startsWith("https://t.me/")) return new Response(html);
    apiCalls++;
    await wait;
    if (url.includes("/token?")) return Response.json({ code: 0, data: { stoken: "sample" } });
    return Response.json({
      code: 0,
      data: { list: [{ file_name: "星际穿越.mkv", file_type: 1, size: 1000 }] },
    });
  });
  const q = { ...film, verify: true };
  const stream = await worker.fetch(request("/search/stream", q), env, ctx);
  const text = await stream.text();
  const done = JSON.parse(text.split("event: done\ndata: ")[1]);
  assert.equal(done.mode, "cloudflare");
  assert.equal(done.unique_urls, 1);
  assert.equal(done.pending, 1);
  const read = async (path = "/search/status") => (await worker.fetch(request(path, q), env, ctx)).json();
  assert.equal((await read("/search")).pending, 1);
  assert.equal((await read()).pending, 1);
  assert.equal(apiCalls, 1);
  finish();
  await Promise.all(pending);
  const fresh = await read();
  assert.equal(fresh.cached, true);
  assert.equal(fresh.verified_groups, 1);
  assert.equal(fresh.items[0].method, "api");
  assert.equal(fresh.pending, 0);
  assert.equal(apiCalls, 2);
  assert.equal((await usage(DB)).search.used, 1);
  assert.equal((await usage(DB)).browser.used, 0);
  await DB.prepare("UPDATE evidence SET due=0").run();
  assert.equal((await read()).verified_groups, 0);
  await DB.prepare("UPDATE jobs SET value=? WHERE id LIKE 'search-%'").bind(limits.search).run();
  assert.equal(await schedule(env, ctx, d.items), 0);
  assert.equal((await read()).pending, 0);
  await DB.prepare("UPDATE cache SET until=0").run();
  assert.equal((await worker.fetch(request("/search/status", q), env, ctx)).status, 404);
});
test(
  "simultaneous searches acquire each job once and new results do not trigger another call",
  { skip: !sqlite },
  async (t) => {
    const DB = database(),
      env = { DB },
      pending = [],
      ctx = { waitUntil: (p) => pending.push(p) };
    const d = parseFeed("film", "demo", html);
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ code: 41011, message: "分享已取消" }, { status: 404 }),
    );
    const leases = await Promise.all([schedule(env, ctx, d.items), schedule(env, ctx, d.items)]);
    assert.equal(leases[0] + leases[1], 1);
    await Promise.all(pending);
    assert.equal(await schedule(env, ctx, d.items), 0);
    assert.equal((await DB.prepare("select state from evidence").first()).state, "expired");
    assert.equal((await DB.prepare("select count(*) as n from queue").first()).n, 0);
  },
);
test("fair scheduling accounts for each provider's worst-case cost", () => {
  const list = Array.from({ length: 15 }, (_, i) => ({
    type: "quark",
    url: "https://pan.quark.cn/s/example" + i,
    sources: ["demo"],
  }));
  const other = { type: "baidu", url: "https://pan.baidu.com/s/1example", sources: ["demo"] };
  assert.equal(selectChecks(list).length, 5);
  const mixed = selectChecks([...list, other]);
  assert.equal(mixed[1].url, other.url);
  assert.equal(mixed.length, 4);
});
test("only inconclusive dynamic pages can consume browser quota", { skip: !sqlite }, async (t) => {
  const DB = database(),
    pending = [],
    ctx = { waitUntil: (p) => pending.push(p) };
  const env = {
    DB,
    BROWSER: { quickAction: async () => Response.json({ result: [{ results: [{ text: "Example.mp4" }] }] }) },
  };
  t.mock.method(globalThis, "fetch", async () => new Response("<html>Loading</html>"));
  await schedule(env, ctx, [{ type: "xunlei", url: "https://pan.xunlei.com/s/example", sources: ["demo"] }]);
  await Promise.all(pending);
  assert.equal((await usage(DB)).browser.used, 0);
  assert.equal((await DB.prepare("select state from evidence").first()).state, "unknown");
  await drain(env);
  assert.equal((await usage(DB)).browser.used, 1);
  assert.equal((await DB.prepare("select state from evidence").first()).state, "listed");
});
test(
  "cloud cron persists cursor, rows, heartbeat and retries without duplicates",
  { skip: !sqlite },
  async (t) => {
    const DB = database();
    t.mock.method(
      globalThis,
      "fetch",
      async () => new Response(html.replaceAll("demo/", catalog.feeds[0][1] + "/")),
    );
    const event = { scheduledTime: 60000 * catalog.feeds.length };
    for (let i = 0; i < 2; i++) await tick(event, { DB });
    const health = await (await worker.fetch(new Request(base + "/health"), { DB })).json();
    assert.equal(health.storage, "D1");
    assert(health.cron.at <= now());
    assert.deepEqual(health.cron.failures, []);
    assert.equal((await DB.prepare("SELECT latest FROM feeds").first()).latest, 19);
    assert.equal((await DB.prepare("SELECT count(*) n FROM resources").first()).n, 1);
  },
);
test("a rate limited provider cools down without trying a browser", { skip: !sqlite }, async (t) => {
  const DB = database(),
    pending = [],
    ctx = { waitUntil: (p) => pending.push(p) };
  const env = { DB, BROWSER: { quickAction: () => assert.fail("unexpected retry") } };
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 429 }));
  const list = parseFeed("film", "demo", html).items;
  assert.equal(await schedule(env, ctx, list), 1);
  await Promise.all(pending);
  assert.equal(await schedule(env, ctx, [{ ...list[0], url: list[0].url + "2" }]), 0);
  assert.equal((await DB.prepare("SELECT count(*) n FROM queue").first()).n, 0);
  assert.equal((await usage(DB)).browser.used, 0);
});

import { indexed } from "./index.js";
import { chooseFeeds } from "./feeds.js";
test(
  "small keywords, punctuation, normalized aliases, and FTS trigger updates",
  { skip: !sqlite },
  async () => {
    const db = database(),
      row = parseFeed("film", "demo", html).items[0];
    await saveResources(db, "film", [row]);
    const find = (q, aliases = []) => indexed(db, { ...film, q, aliases });
    assert.equal((await find("星际")).length, 1);
    assert.equal((await find("星际 - 穿越")).length, 1);
    assert.equal((await find("Interstellar", ["星际穿越"])).length, 1);
    assert.equal((await find("Interstellar", ["星际"])).length, 1);
    assert.equal((await find("Missing")).length, 0);
    await db.prepare("UPDATE resources SET term=?").bind("comet").run();
    assert.equal((await find("COMET")).length, 1);
    assert.equal((await find("星际穿越")).length, 0);
    await db.prepare("DELETE FROM resources").run();
    assert.equal((await find("COMET")).length, 0);
    await db
      .prepare("INSERT INTO catalogs VALUES ('demo','film',0,?,0)")
      .bind("星际穿越\t星际穿越\thttps://pan.quark.cn/s/test\tquark\tdemo")
      .run();
    assert.equal((await find("星际穿越")).length, 1);
    await db.prepare("UPDATE catalogs SET content=''").run();
    assert.equal((await find("星际穿越")).length, 0);
  },
);
test("provider fairness and fresh evidence apply before the result limit", { skip: !sqlite }, async () => {
  const db = database();
  const row = parseFeed("film", "demo", html).items[0];
  const rows = Array.from({ length: 100 }, (_, i) => ({ ...row, url: row.url + i }));
  rows.push({ ...row, type: "baidu", url: "https://pan.baidu.com/s/1example" });
  for (let i = 0; i < rows.length; i += 25) await saveResources(db, "film", rows.slice(i, i + 25));
  await db
    .prepare("INSERT INTO evidence VALUES(?,'demo','listed','{}',0,?)")
    .bind(rows[99].url, now() + 60)
    .run();
  const items = await indexed(db, { ...film, aliases: [] });
  assert.equal(items.length, 72);
  assert(items.some((x) => x.type === "baidu"));
  assert(items.some((x) => x.url === rows[99].url));
});
test("channel selection uses observed coverage, not just its name", () => {
  const coverage = {
    qukanmovie: { 115: 20 },
    quarkfree: { quark: 3, baidu: 10 },
    netdisk_movies: { aliyun: 50, quark: 9 },
  };
  assert.deepEqual(chooseFeeds({ ...film, channels: ["115"] }, coverage, {}, 0), ["qukanmovie"]);
  const feeds = chooseFeeds(film, coverage, {}, 0);
  assert.equal(feeds[0], "quarkfree");
  assert(!feeds.includes("qukanmovie"));
});
test("manual checks accept only selected entries in the exact cached query", { skip: !sqlite }, async (t) => {
  const DB = database(),
    env = { DB },
    pending = [],
    ctx = { waitUntil: (p) => pending.push(p) };
  const api = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.startsWith("https://t.me/")) return new Response('<div class="tgme_channel_info"></div>');
    api.push(JSON.parse(opts.body).pwd_id);
    return Response.json({ code: 41011 }, { status: 404 });
  });
  const row = parseFeed("film", "demo", html).items[0];
  const list = Array.from({ length: 7 }, (_, i) => ({ ...row, url: row.url + i }));
  await saveResources(DB, "film", list);
  const q = { ...film, verify: true };
  const manual = (extra) => worker.fetch(request("/search/check", { ...q, ...extra }), env, ctx);
  assert.equal((await manual({ target: list[0].url })).status, 404);
  assert.equal((await manual({ target: 123 })).status, 400);
  assert.equal((await manual({ drive: "uc" })).status, 400);
  await worker.fetch(request("/search", q), env, ctx);
  await Promise.all(pending);
  const read = async () => (await worker.fetch(request("/search/status", q), env, ctx)).json();
  const remaining = (await read()).items.filter((v) => v.can_check);
  assert.equal(remaining.length, 2);
  assert.equal((await manual({ target: "https://pan.quark.cn/s/other" })).status, 404);
  assert.equal((await manual({ target: "https://other.invalid/" })).status, 404);
  assert.equal((await manual({ target: remaining[0].url, q: "another" })).status, 404);
  assert.equal(api.length, 5);
  assert.equal((await manual({ target: remaining[1].url })).status, 200);
  await Promise.all(pending);
  assert.equal(api.length, 6);
  assert.equal(api.at(-1), remaining[1].url.split("/").pop());
  assert.equal((await manual({ drive: "quark" })).status, 200);
  await Promise.all(pending);
  assert.equal(api.length, 7);
  assert.equal((await read()).items.filter((v) => v.can_check).length, 0);
});
