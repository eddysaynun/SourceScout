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
  assert.deepEqual((await discover()).catalog_channels, health.catalog_channels);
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
import { schedule, drain, usage, selectChecks, limits, queueChecks } from "./scheduler.js";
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

const sampleDrive = (type, host, tail = "") => ({
  type,
  url: "https://" + host + "/s/sample" + tail,
  sources: ["demo"],
});
test(
  "daily provider statistics count HTTP outcomes and contain no share data",
  { skip: !sqlite },
  async (t) => {
    const DB = database(),
      pending = [],
      ctx = { waitUntil: (p) => pending.push(p) };
    const url = sampleDrive("quark", "pan.quark.cn");
    t.mock.method(globalThis, "fetch", async (target, init) => {
      if (target.includes("token?")) {
        const id = JSON.parse(init.body).pwd_id;
        if (id.endsWith("5")) return Response.json({ code: 41011 });
        return Response.json({ code: 0, data: { stoken: "transient-secret" } });
      }
      return Response.json({
        code: 0,
        data: { list: [{ file_name: "Private.mp4", file_type: 1, size: 555 }] },
      });
    });
    const candidates = Array.from({ length: 5 }, (_, i) => ({ ...url, url: url.url + (i + 1) }));
    await schedule({ DB }, ctx, candidates);
    await Promise.all(pending);
    const stats = (await (await worker.fetch(new Request(base + "/health"), { DB })).json()).checks;
    assert.equal(stats.providers.quark.total, 5);
    assert.equal(stats.providers.quark.requests, 9);
    assert.equal(stats.providers.quark.listed, 4);
    assert.equal(stats.providers.quark.expired, 1);
    assert(stats.providers.quark.avg_ms >= 0);
    assert.doesNotMatch(JSON.stringify(stats), /sample|secret|Private|https|demo/);
    await DB.prepare("UPDATE jobs SET id='http-0:quark' WHERE id GLOB 'http-*'").run();
    assert.deepEqual((await usage(DB)).providers, {});
  },
);
test("mixed batches learn from observations without disabling a selected drive", () => {
  const rows = [
    sampleDrive("quark", "pan.quark.cn"),
    sampleDrive("115", "115.com"),
    sampleDrive("xunlei", "pan.xunlei.com"),
  ];
  const stats = {
    quark: { total: 10, listed: 6, avg_ms: 3000 },
    115: { total: 10, listed: 9, avg_ms: 900 },
    xunlei: { total: 5, unknown: 4, avg_ms: 2500 },
  };
  const select = (items) => selectChecks(items, 6, 20, stats).map((v) => v.url);
  assert.deepEqual(select(rows), [rows[1].url, rows[0].url]);
  assert.deepEqual(select([rows[2]]), [rows[2].url]);
  assert.deepEqual(
    selectChecks(rows, 6, 20, { xunlei: { total: 4, unknown: 4 } }).map((v) => v.url),
    rows.map((v) => v.url),
  );
});
test(
  "feed batches skip existing evidence and queued URLs before taking the next two",
  { skip: !sqlite },
  async () => {
    const db = database();
    const v = Array.from({ length: 6 }, (_, i) => sampleDrive("quark", "pan.quark.cn", i));
    await db
      .prepare("insert into evidence values(?, 'demo','listed','{}',?,?)")
      .bind(v[0].url, now(), now() + 500)
      .run();
    await queueChecks(db, [v[1]]);
    const added = await queueChecks(db, v);
    assert.deepEqual(added.map((v) => v.url).sort(), [v[2].url, v[3].url]);
    assert.deepEqual((await queueChecks(db, v)).map((v) => v.url).sort(), [v[4].url, v[5].url]);
    assert.equal((await queueChecks(db, v)).length, 0);
  },
);
test("a network error never consumes a browser slot", { skip: !sqlite }, async (t) => {
  const DB = database(),
    pending = [],
    ctx = { waitUntil: (p) => pending.push(p) };
  const env = { DB, BROWSER: { quickAction: () => assert.fail("network retry") } };
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  await schedule(env, ctx, [sampleDrive("xunlei", "pan.xunlei.com")]);
  await Promise.all(pending);
  await drain(env);
  const stats = await usage(DB);
  assert.equal(stats.browser.used, 0);
  assert.equal(stats.providers.xunlei.unknown, 1);
  assert.equal((await DB.prepare("SELECT count(*) as n FROM queue").first()).n, 0);
});
test(
  "recommendations join only fresh evidence to indexed titles and bound quality samples",
  { skip: !sqlite },
  async (t) => {
    const DB = database(),
      time = now();
    t.mock.method(globalThis, "fetch", async () => new Response(""));
    const first = sampleDrive("quark", "pan.quark.cn", "demo"),
      second = sampleDrive("baidu", "pan.baidu.com", "demo");
    await saveResources(DB, "film", [
      { ...first, title: "One" },
      { ...second, title: "Expired" },
    ]);
    await DB.prepare(
      "INSERT INTO evidence VALUES(?, 'demo', 'listed','{}',?,?), (?, 'demo', 'listed','{}',?,?)",
    )
      .bind(first.url, time, time + 1800, second.url, time - 7200, time - 60)
      .run();
    await DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<=2050)
    INSERT INTO evidence SELECT 'mock:'||i,'demo','unknown','{}',?,? FROM n`,
    )
      .bind(time - 8000, time - 5000)
      .run();
    await tick({ scheduledTime: 60000 }, { DB });
    const read = async (path) => (await worker.fetch(new Request(base + path), { DB })).json();
    const health = await read("/health");
    const home = await read("/discover");
    assert.deepEqual(health.cron.failures, []);
    assert.deepEqual(home.catalog_channels, health.catalog_channels);
    assert.ok(home.catalog_channels.film.includes("123"));
    assert.deepEqual(home.ready, [{ kind: "film", channel: "quark", title: "One" }]);
    assert.equal((await read("/quality")).demo.samples, 2048);
  },
);

import { record } from "./native.js";
const discover = async (DB) => (await worker.fetch(new Request(base + "/discover"), { DB })).json();

test(
  "only web searches affect the chart, including cache hits but never status polls",
  { skip: !sqlite },
  async (t) => {
    const DB = database(),
      pending = [],
      ctx = { waitUntil: (p) => pending.push(p) };
    t.mock.method(globalThis, "fetch", async () => new Response(html));
    const search = async (path, fromWeb) => {
      const requestHeaders = fromWeb ? { "X-SourceScout": "web" } : {};
      const res = await worker.fetch(request(path, film, requestHeaders), { DB }, ctx);
      assert.equal(res.status, 200);
      await res.text();
      await Promise.all(pending);
    };
    await search("/search", false);
    assert.deepEqual((await discover(DB)).trending, []);
    await search("/search/stream", true);
    assert.deepEqual((await discover(DB)).trending, [{ kind: "film", title: "星际穿越", count: 1 }]);
    await search("/search/status", true);
    await search("/search", true);
    assert.deepEqual((await discover(DB)).trending, [{ kind: "film", title: "星际穿越", count: 2 }]);
  },
);
test(
  "existing sparse records map to public titles without revealing raw one-off queries",
  { skip: !sqlite },
  async () => {
    const DB = database(),
      day = Math.floor(now() / 86400);
    const hit = (d, kind, key, title, count) =>
      DB.prepare("INSERT INTO heat VALUES(?,?,?,?,?)").bind(d, kind, key, title, count).run();
    await hit(day - 6, "film", "星际穿越", "星 际.穿越", 1);
    await hit(day, "film", "星际穿越", "星际穿越", 1);
    await hit(day - 7, "film", "星际穿越", "星际穿越", 30);
    await hit(day, "book", "星际穿越", "星际穿越", 1);
    await hit(day, "book", "test", "Test", 2);
    await hit(day, "software", "debian", "DEBIAN", 1);
    const home = await discover(DB);
    assert.deepEqual(home.trending, [
      { kind: "film", title: "星际穿越", count: 2 },
      { kind: "software", title: "Debian", count: 1 },
    ]);
    await record(DB, { kind: "book", q: "Test" });
    assert.deepEqual((await discover(DB)).trending[0], { kind: "book", title: "Test", count: 3 });
    assert.equal(record(DB, { kind: "film", q: "someone@example.invalid" }), undefined);
    assert.equal(record(DB, { kind: "book", q: "https://example.invalid/" }), undefined);
  },
);
test(
  "each category ranks up to six eligible terms, including identical titles across categories",
  { skip: !sqlite },
  async () => {
    const DB = database();
    assert.deepEqual((await discover(DB)).trending, []);
    for (const title of ["三体", "指环王", "西游记", "现在就出发", "阿凡达", "沙丘", "甄嬛传"]) {
      for (let i = 0; i < 2; i++) await record(DB, { kind: "film", q: title });
    }
    await record(DB, { kind: "film", q: "三体" });
    const title = "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding";
    await record(DB, { kind: "paper", q: title });
    await record(DB, { kind: "book", q: "三体" });
    await record(DB, { kind: "software", q: "Debian" });
    const { trending } = await discover(DB);
    const byKind = (kind) => trending.filter((v) => v.kind === kind);
    assert.equal(byKind("film").length, 6);
    assert.deepEqual(byKind("film")[0], { kind: "film", title: "三体", count: 3 });
    assert.deepEqual(byKind("book"), [{ kind: "book", title: "三体", count: 1 }]);
    assert.deepEqual(byKind("paper"), [{ kind: "paper", title, count: 1 }]);
    assert.deepEqual(byKind("software"), [{ kind: "software", title: "Debian", count: 1 }]);
    assert.deepEqual(byKind("model"), []);
    assert.equal((await discover(undefined)).unavailable, true);
  },
);
