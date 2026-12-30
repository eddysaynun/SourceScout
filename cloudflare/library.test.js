import test from "node:test";
import sample from "../testdata/catalog.example.json" with { type: "json" };
import assert from "node:assert/strict";
import worker from "./worker.js";
import { database, sqlite } from "./test-db.js";
import { maxItems, collection } from "../web/collection.js";
import { parseLines, markdown } from "../web/transfer.js";
import { readFileSync } from "node:fs";

const origin = "https://sourcescout.example";
const config = {
  CATALOG_PROFILE: JSON.stringify(sample),
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_local",
  SUPABASE_PROVIDERS: "email,github,google",
};
const owner = "user1",
  guest = "user2";
const book = {
  title: "入门",
  url: "https://example.com/book?pwd=private-code&id=4#private-fragment",
  kind: "book",
  tags: ["基础", "基础"],
  note: "个人笔记",
  access_code: "private-code",
};
const hidden = { title: "私人链接", url: "https://private.example/", kind: "paper", private: true };
const draft = { title: "专题", description: "简介", items: [book, hidden], extra: "不得保存" };
const ref = ({ id, revision }) => ({ id, revision });
function client(env, cookies = {}) {
  return async function request(path, body, status = 200, key = owner, headers = {}) {
    const req = new Request(origin + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        origin,
        ...(cookies[key] ? { Cookie: cookies[key] } : {}),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    const response = await worker.fetch(req, env);
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data).slice(0, 300));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    if (key && response.headers.has("Set-Cookie")) {
      const cookie = response.headers.get("Set-Cookie");
      assert.match(cookie, /HttpOnly; Secure; SameSite=Lax/);
      cookies[key] = cookie.split(";")[0];
    }
    return data;
  };
}
const dbTest = (name, fn) =>
  test(name, { skip: !sqlite }, async (t) => {
    const DB = database(),
      cookies = {};
    const api = client({ DB, ...config }, cookies);
    t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, config.SUPABASE_URL + "/auth/v1/user");
      assert.equal(options.headers.apikey, config.SUPABASE_PUBLISHABLE_KEY);
      assert.equal(options.redirect, "manual");
      const id = options.headers.Authorization.slice(7);
      if (id === "invalid") return new Response(null, { status: 401 });
      return Response.json({
        id,
        email: id + "@example.org",
        email_confirmed_at: id === "pending" ? null : "yesterday",
        user_metadata: { username: "测试用户" },
      });
    });
    for (const user of [owner, guest]) await api("auth/exchange", { access_token: user }, 200, user);
    return fn(api, DB, cookies, t);
  });

dbTest(
  "restricted search requires a separate confirmation for this active session",
  async (api, db, cookies, t) => {
    const open = "restricted/open";
    const confirm = "restricted/confirm";
    const search = "restricted/search";
    const { entry } = sample;
    const yes = { entry, confirmed: true };
    const query = { entry, kind: "video", q: "Private lookup" };
    const { user } = await api("auth/session");
    const account = { "X-Account": user.id };
    const other = { "X-Account": (await api("auth/session", null, 200, guest)).user.id };
    await api(open, null, 405);
    await api(open, { entry }, 401, null);
    await api(open, { entry }, 409);
    await api(open, { entry: "other+" }, 404, owner, account);
    const disabled = client({ ...config, DB: db, CATALOG_PROFILE: undefined }, cookies);
    await disabled(open, { entry }, 404, owner, account);
    await disabled(confirm, yes, 404, owner, account);
    assert.deepEqual(await api(open, { entry }, 200, owner, account), {
      title: sample.title,
      accept: sample.accept,
    });
    await api(confirm, null, 405);
    await api(search, null, 405);
    await api(confirm, yes, 401, null);
    await api(search, query, 401, null);
    await api(confirm, yes, 409);
    await api(confirm, yes, 409, owner, other);
    await api(confirm, yes, 403, owner, { ...account, origin: "https://another.example" });
    for (const confirmed of [false, "true", 1, undefined])
      await api(confirm, { entry, confirmed }, 403, owner, account);
    await api(search, { ...query, ...yes }, 403, owner, account);
    for (const kind of ["image", "photo", "doujin", "magnet", "drive"]) {
      const body = { ...query, kind };
      await api(search, body, 401, null);
      await api(search, body, 403, owner, account);
    }
    const { grant, lifetime, picks } = await api(confirm, yes, 200, owner, account);
    assert.deepEqual(Object.keys(picks), Object.keys(sample.picks));
    assert.deepEqual(picks.video[0], sample.picks.video[0].slice(0, 2));
    assert.ok(!JSON.stringify(picks).includes(sample.picks.video[0][2]));
    assert.ok(!JSON.stringify(await api("auth/session")).includes(sample.picks.video[0][0]));
    assert.equal(lifetime, 1800);
    assert.ok(!JSON.stringify(await api("auth/session")).includes(grant.signature));
    const body = { ...query, grant };
    const updated = client(
      { ...config, DB: db, CATALOG_PROFILE: JSON.stringify({ ...sample, accept: ["继续", "Continue"] }) },
      cookies,
    );
    await updated(search, body, 403, owner, account);
    await api(search, { ...body, entry: "other+" }, 404, owner, account);
    await api(search, body, 403, guest, other);
    await api("auth/exchange", { access_token: owner }, 200, "second");
    await api(search, body, 403, "second", account);
    await api(search, { ...query, grant: { ...grant, expires: grant.expires + 1 } }, 403, owner, account);
    await api(search, body, 403, owner, { ...account, origin: "" });
    await api(search, body, 400, owner, { ...account, "content-type": "text/plain" });
    await api(search + "?q=private", body, 400, owner, account);
    await api(search, { ...body, q: "x".repeat(3000) }, 400, owner, account);
    const limited = client(
      { ...config, DB: db, SEARCHES: { limit: async () => ({ success: false }) } },
      cookies,
    );
    await limited(search, body, 429, owner, account);
    const upstream = t.mock.method(globalThis, "fetch", async (url) =>
      new URL(url).host === "www.wikidata.org"
        ? Response.json({ query: { search: [] } })
        : new Response(
            '<script id="__NEXT_DATA__">' +
              JSON.stringify({
                props: {
                  pageProps: {
                    q: query.q,
                    works: [
                      {
                        work_id: "DEMO-001",
                        title: "Private match",
                        prefix: "example",
                        products: [{ content_type: "video" }],
                      },
                    ],
                  },
                },
              }) +
              "</script>",
          ),
    );
    const result = await api(search, body, 200, owner, { ...account, "X-SourceScout": "web" });
    assert.equal(result.items[0].title, "Private match");
    for (const table of ["heat", "cache", "resources", "evidence", "queue", "collections"])
      assert.equal((await db.prepare("SELECT count(*) n FROM " + table).first()).n, 0);
    const time = t.mock.method(Date, "now", () => grant.expires * 1000);
    await api(search, body, 403, owner, account);
    time.mock.restore();
    const before = cookies[owner];
    await api("auth/logout", {});
    await api(search, body, 401, owner, { ...account, cookie: before });
    assert.deepEqual(upstream.mock.calls.map((call) => new URL(call.arguments[0]).hostname).sort(), [
      "studio.example",
      "works.example",
      "www.wikidata.org",
    ]);
  },
);

dbTest("private drafts and releases are separate, revocable and owner-scoped", async (api, db) => {
  const row = await api("library/save", { draft }, 201);
  assert.equal(row.public_id, null);
  assert.deepEqual(row.draft.items[0].tags, ["基础"]);
  assert.doesNotMatch(JSON.stringify(row), /access_code|不得保存|owner/);
  assert.notEqual((await db.prepare("SELECT owner FROM collections").first()).owner, owner);
  assert.deepEqual(await api("library"), [row]);
  assert.deepEqual(await api("library/marks"), [book.url, hidden.url]);
  assert.deepEqual(await api("library/marks", null, 200, guest), []);
  assert.deepEqual(await api("library", null, 200, guest), []);
  await api("topics/" + row.id, null, 404, null);
  for (const op of ["save", "delete", "publish", "unpublish"])
    await api("library/" + op, { ...ref(row), draft }, 409, guest);
  const link = await api("library/publish", ref(row));
  const url = "topics/" + link.public_id;
  const view = await api(url, null, 200, null);
  assert.equal(view.author, "测试用户");
  assert.ok(!JSON.stringify(view).includes("@example.org"));
  assert.deepEqual(view.items, [
    { title: book.title, url: "https://example.com/book?id=4", kind: "book", tags: ["基础"], note: "" },
  ]);
  assert.doesNotMatch(JSON.stringify(view), /private|个人笔记|私人链接|owner|revision|draft/);
  assert.deepEqual((await api("topics")).entries, []);
  const updated = await api("library/save", { ...ref(link), draft: { ...draft, title: "新版" } });
  assert.notEqual(updated.revision, updated.published_revision);
  assert.deepEqual(await api(url), view);
  await api("library/publish", { ...ref(link), listed: true }, 409);
  await api("library/delete", ref(row), 409);
  const listed = await api("library/publish", { ...ref(updated), notes: true, listed: true });
  assert.equal(listed.public_id, link.public_id);
  assert.equal(listed.revision, listed.published_revision);
  assert.equal((await api(url)).items[0].note, "个人笔记");
  const directory = await api("topics", null, 200, null);
  assert.equal(directory.entries[0].title, "新版");
  assert.equal(directory.entries[0].count, 1);
  for (const q of ["新版", "入门", "基础", "图书", "测试用户"])
    assert.equal((await api("topics", { q }, 200, null)).entries.length, 1);
  for (const q of ["私人链接", "个人笔记", "example.org", "example.com", "专题"])
    assert.equal((await api("topics", { q }, 200, null)).entries.length, 0);
  assert.doesNotMatch(JSON.stringify(directory), /private|个人笔记|私人链接|owner|revision|draft/);
  const revoked = await api("library/unpublish", ref(listed));
  await api(url, null, 404);
  assert.deepEqual((await api("topics")).entries, []);
  const next = await api("library/publish", ref(revoked));
  assert.notEqual(next.public_id, listed.public_id);
  await api(url, null, 404);
  await api("library/delete", ref(next));
  await api("topics/" + next.public_id, null, 404);
  assert.deepEqual(await api("library"), []);
});

dbTest("reject invalid data and empty publications, enforce origin and bounds", async (api) => {
  await api("library", null, 401, null);
  await api("library/save", { draft }, 403, owner, { origin: "https://another.example" });
  await api("library/save", { draft }, 400, owner, { "content-type": "text/plain" });
  for (const change of [
    { title: " " },
    { items: Array(maxItems + 1).fill(book) },
    { items: [book, book] },
    { items: [{ ...book, kind: "__proto__" }] },
    { items: [{ ...book, tags: [1] }] },
    ...["javascript:alert(1)", "data:text/html,hi", "//example.com", "https://a:b@example.com/"].map(
      (url) => ({ items: [{ ...book, url }] }),
    ),
    { title: "a".repeat(180000) },
  ])
    await api("library/save", { draft: { ...draft, ...change } }, 400);
  const row = await api("library/save", { draft: { ...draft, items: [hidden] } }, 201);
  await api("library/publish", { ...ref(row), draft }, 400);
  await api("library/publish", { ...ref(row), listed: "yes" }, 400);
  await api("topics?before=bad", null, 400);
  await client({ LIBRARY_WRITES: { limit: async () => ({ success: false }) } })(
    "library/save",
    { draft },
    429,
  );
  await client({})("topics", null, 503);
});

dbTest("evidence is bounded to the selected version without fetching private links", async (api, db) => {
  const saved = await api("library/save", { draft }, 201);
  const live = await api("library/publish", ref(saved));
  const path = "library/evidence/" + saved.id;
  await api(path, null, 404, guest);
  for (const [url, state, due] of [
    [book.url, "expired", 1],
    [hidden.url, "blocked", 1],
    ["https://example.com/book?id=4", "listed", -1],
  ]) {
    await db
      .prepare("INSERT INTO evidence VALUES(?,?,?,'private details',unixepoch(),unixepoch()+?)")
      .bind(url, "quark", state, due * 100)
      .run();
  }
  const res = await api(path);
  assert.equal(res.revision, live.revision);
  assert.deepEqual(
    res.evidence.map((i) => i.state),
    ["expired", "blocked"],
  );
  assert.doesNotMatch(JSON.stringify(res), /private|https/);
  assert.deepEqual((await api("topics/" + live.public_id)).evidence, []);
  for (const table of ["queue", "heat", "resources"])
    assert.equal((await db.prepare("SELECT count(*) n FROM " + table).first()).n, 0);
});

dbTest("directory pagination handles timestamp ties and owner limits", async (api) => {
  for (let i = 0; i < 30; i++) {
    const created = await api("library/save", { draft: { ...draft, title: "册" + i } }, 201);
    await api("library/publish", { ...ref(created), listed: true });
  }
  await api("library/save", { draft }, 409);
  const first = await api("topics");
  assert.equal(first.entries.length, 24);
  const second = await api("topics?before=" + first.before);
  assert.equal(second.before, null);
  assert.equal(new Set([...first.entries, ...second.entries].map((e) => e.id)).size, 30);
});

dbTest(
  "author shelves only include listed releases, even when authors have the same name",
  async (api, DB) => {
    const { user } = await api("auth/session");
    const other = (await api("auth/session", null, 200, guest)).user;
    assert.equal(user.name, other.name);
    assert.notEqual(user.shelf_id, other.shelf_id);
    assert.notEqual(user.id, user.shelf_id);
    const home = "shelves/" + user.shelf_id;
    const html = readFileSync(new URL("../web/index.html", import.meta.url));
    const ASSETS = { fetch: async () => new Response(html) };
    const page = () => worker.fetch(new Request(origin + "/u/" + user.shelf_id), { DB, ASSETS });
    const create = (title, key = owner) => api("library/save", { draft: { ...draft, title } }, 201, key);
    const unlisted = await api("library/publish", ref(await create("仅凭链接可见")));
    const link = await api("topics/" + unlisted.public_id, null, 200, null);
    assert.equal(link.shelf_id, undefined);
    await create("仅本人可见");
    await api("library/publish", { ...ref(await create("另一位作者", guest)), listed: true }, 200, guest);
    await api(home, null, 404, null);
    const first = await api("library/publish", { ...ref(await create("读书笔记")), listed: true });
    const second = await api("library/publish", { ...ref(await create("入门教程")), listed: true });
    assert.equal((await api("topics/" + first.public_id, null, 200, null)).shelf_id, user.shelf_id);
    const updated = await api("library/save", { ...ref(second), draft: { ...draft, title: "未发布的修改" } });
    await api("auth/profile", { name: "新昵称" });
    const shelf = await api(home, null, 200, null);
    assert.equal(shelf.title, "测试用户的知识库");
    assert.deepEqual(shelf.entries.map((e) => e.title).sort(), ["读书笔记", "入门教程"].sort());
    const view = await page();
    assert.equal(view.status, 200);
    const markup = await view.text();
    assert.match(markup, /读书笔记/);
    assert.doesNotMatch(
      markup,
      /新昵称|仅凭链接可见|仅本人可见|另一位作者|未发布的修改|私人链接|example.org/,
    );
    assert.ok(!markup.includes(user.id));
    await api("shelves/" + user.id, null, 404, null);
    await api("library/publish", { ...ref(updated), listed: false });
    assert.equal((await api(home)).entries.length, 1);
    await api("library/unpublish", ref(first));
    await api(home, null, 404, null);
    assert.equal((await page()).status, 404);
  },
);

dbTest("Supabase identities persist over sessions, sign-out and expiry", async (api, db, cookies) => {
  const { user, config: clientConfig } = await api("auth/session");
  assert.equal(user.name, "测试用户");
  assert.deepEqual(clientConfig.providers, ["email", "github", "google"]);
  assert.deepEqual((await api("auth/session", null, 200, null)).user, null);
  const otherProject = client({ DB: db, ...config, SUPABASE_URL: "https://other.supabase.co" }, cookies);
  assert.equal((await otherProject("auth/session")).user, null);
  await otherProject("library", null, 401);
  assert.notEqual(user.id, (await api("auth/session", null, 200, guest)).user.id);
  await api("auth/exchange", { access_token: "invalid" }, 401);
  await api("auth/exchange", { access_token: "pending" }, 403);
  await api("auth/profile", { name: "x@y.example" }, 400);
  await api("auth/profile", { name: "不应该更新" }, 409, owner, { "X-Account": "wrong" });
  await api("auth/logout-all", {}, 409, owner, { "X-Account": "wrong" });
  await api("auth/profile", { name: "私人昵称" });
  await api("library/save", { draft }, 409, owner, { "X-Account": "wrong" });
  await api("library/save", { draft, owner: guest }, 201);
  assert.deepEqual(await api("library", null, 200, guest), []);
  const second = "second";
  const same = await api("auth/exchange", { access_token: owner }, 200, second);
  assert.equal(same.user.id, user.id);
  assert.equal(same.user.name, "私人昵称");
  assert.equal((await api("library", null, 200, second)).length, 1);
  assert.notEqual(cookies[owner], cookies[second]);
  const old = cookies[owner];
  await api("auth/logout", {});
  await api("library", null, 401, owner, { cookie: old });
  await api("auth/logout-all", {}, 200, second);
  await api("library", null, 401, second);
  await db.prepare("UPDATE sessions SET expires=0").run();
  await api("library", null, 401, guest);
  await api("auth/exchange", { access_token: owner }, 403, owner, { origin: "" });
});

test("only public provider settings reach clients", async () => {
  for (const key of ["sb_secret_invalid", "service", ""]) {
    const api = client({ ...config, SUPABASE_PUBLISHABLE_KEY: key });
    assert.equal((await api("auth/session")).config, null);
    await api("auth/exchange", { access_token: "test" }, 503);
  }
});

test("callbacks use the site shell and only the configured Auth origin", async () => {
  const ASSETS = {
    fetch: async (req) => {
      assert.equal(req.url, origin + "/");
      return new Response("site", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    },
  };
  for (const env of [{}, config]) {
    const response = await worker.fetch(new Request(origin + "/auth/callback?code=example"), {
      ...env,
      ASSETS,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store, no-transform");
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    const policy = response.headers.get("Content-Security-Policy");
    assert.ok(policy.endsWith("connect-src 'self'" + (env.SUPABASE_URL ? " " + config.SUPABASE_URL : "")));
    assert.equal(await response.text(), "site");
  }
  assert.deepEqual(await client({})("auth/session"), { user: null, config: null });
  const emailOnly = client({ ...config, SUPABASE_PROVIDERS: undefined });
  assert.deepEqual((await emailOnly("auth/session")).config.providers, ["email"]);
});

dbTest("moving resources is atomic, including conflicts and duplicates", async (api) => {
  const a = await api("library/save", { draft }, 201);
  const b = await api("library/save", { draft: { ...draft, items: [book] } }, 201);
  const other = await api("library/save", { draft }, 201, guest);
  const transfer = { ...ref(a), destination: ref(b), item: hidden, index: 1 };
  await api("library/move", { ...transfer, destination: ref(other) }, 409);
  await api("library/move", { ...transfer, item: book }, 400);
  const rows = await api("library/move", transfer);
  assert.deepEqual(
    rows.find((r) => r.id === a.id).draft.items.map((i) => i.title),
    [book.title],
  );
  assert.deepEqual(
    rows.find((r) => r.id === b.id).draft.items.map((i) => i.title),
    [hidden.title, book.title],
  );
  await api("library/move", transfer, 409);
  assert.deepEqual(new Set(await api("library")), new Set(rows));
});

test("bulk paste validates lines and skips duplicates, Markdown preserves notes as text", () => {
  const src =
    "标题 https://example.org/a\n- [文章](https://example.org/b)\nhttps://example.org/a\nhttps://private.example";
  const { items, duplicates } = parseLines(src, [hidden]);
  assert.equal(duplicates, 2);
  assert.deepEqual(
    items.map((i) => i.title),
    ["标题", "文章"],
  );
  assert.throws(() => parseLines("abc\njavascript:test", []), /1、2/);
  const doc = collection({ ...draft, items: [{ ...book, note: "![a](x)\n<img>" }] });
  const md = markdown(doc);
  assert.ok(md.includes("## [入门](<" + book.url + ">)"));
  assert.ok(!md.includes("![") && !md.includes("<img>"));
});

dbTest("link previews use only a live publication and encode text in HTML and metadata", async (api, DB) => {
  const title = '专题 "A" & <B> $&';
  const description = "书籍</template>\n第二行";
  const saved = await api("library/save", { draft: { ...draft, title, description } }, 201);
  const release = await api("library/publish", ref(saved));
  const html = readFileSync(new URL("../web/index.html", import.meta.url));
  const ASSETS = { fetch: async () => new Response(html) };
  const fetchPage = () => worker.fetch(new Request(origin + "/s/" + release.public_id), { DB, ASSETS });
  const view = await fetchPage();
  assert.equal(view.status, 200);
  assert.equal(view.headers.get("Cache-Control"), "no-store, no-transform");
  assert.match(view.headers.get("X-Robots-Tag"), /noindex/);
  const content = await view.text();
  assert.ok(content.includes("专题 &quot;A&quot; &amp; &lt;B&gt; $&"));
  assert.ok(content.includes("书籍&lt;/template&gt;"));
  assert.doesNotMatch(content, /个人笔记|私人链接|private-code|private-fragment|user1@example.org/);
  const localized = await worker.fetch(new Request(origin + "/s/" + release.public_id + "?lang=en"), {
    DB,
    ASSETS,
  });
  const rendered = await localized.text();
  assert.match(rendered, /<html lang="en">/);
  assert.match(rendered, /\d+ resources? by /);
  assert.ok(rendered.includes("专题 &quot;A&quot; &amp; &lt;B&gt; $&"));
  assert.doesNotMatch(rendered, /个人笔记|私人链接|private-code|private-fragment|user1@example.org/);
  await api("library/unpublish", ref(release));
  const after = await fetchPage();
  assert.equal(after.status, 404);
  assert.doesNotMatch(await after.text(), /书籍|入门/);
});

import { providerAvatar, validAvatar } from "./avatars.js";
test("social photos are restricted to the verified provider's CDN and omit tracking data", () => {
  const github = "https://avatars.githubusercontent.com/u/17?v=4&ignored=1";
  const google = "https://lh3.googleusercontent.com/a-/A-B_22=s96-c?ignored=1";
  const profile = (provider, picture) => ({ app_metadata: { provider }, user_metadata: { picture } });
  assert.equal(
    providerAvatar(profile("github", github)),
    "https://avatars.githubusercontent.com/u/17?s=192&v=4",
  );
  assert.equal(
    providerAvatar(profile("google", google)),
    "https://lh3.googleusercontent.com/a-/A-B_22=s192-c",
  );
  assert.equal(
    providerAvatar({ identities: [{ provider: "google", identity_data: { picture: google } }] }),
    "https://lh3.googleusercontent.com/a-/A-B_22=s192-c",
  );
  assert.equal(providerAvatar(profile("email", github)), undefined);
  assert.equal(providerAvatar(profile("google", github)), undefined);
  for (const href of [
    "http://lh3.googleusercontent.com/a/x",
    "https://example.org/image",
    "https://lh3.googleusercontent.com.example.org/a/p",
    "data:image/svg+xml,x",
    "javascript:void(0)",
  ]) {
    assert.equal(providerAvatar(profile("google", href)), undefined);
    assert.equal(validAvatar(href), false);
  }
});

dbTest(
  "invalid or cross-account avatar changes never update the name or public releases",
  async (api, db) => {
    for (const value of [
      "",
      {},
      false,
      "data:image/jpeg;base64,/9j/2Q==",
      "data:image/jpeg;base64," + "A".repeat(46000),
    ]) {
      await api("auth/profile", { name: "不应保存", avatar: value }, 400);
    }
    await api("auth/profile", { name: "不应保存", avatar: null }, 409, owner, { "X-Account": "other" });
    const { user } = await api("auth/session");
    assert.equal(user.name, "测试用户");
    await db
      .prepare("INSERT INTO avatars(owner,provider) VALUES(?,?)")
      .bind(user.id, "https://avatars.githubusercontent.com/u/1234")
      .run();
    assert.ok((await api("auth/session")).user.avatar);
    assert.equal((await api("auth/session", null, 200, guest)).user.avatar, undefined);
    const saved = await api("library/save", { draft }, 201);
    const pub = await api("library/publish", { ...ref(saved), listed: true });
    for (const path of ["topics", "topics/" + pub.public_id, "shelves/" + user.shelf_id])
      assert.doesNotMatch(JSON.stringify(await api(path, null, 200, null)), /avatar|githubusercontent/);
  },
);

dbTest(
  "streaming search checks the grant before storage and emits matches while catalogs are pending",
  async (api, db, cookies, t) => {
    const { entry } = sample;
    const headers = { "X-Account": (await api("auth/session")).user.id };
    const { grant } = await api("restricted/confirm", { entry, confirmed: true }, 200, owner, headers);
    const keys = [];
    const env = {
      ...config,
      DB: db,
      CATALOG_RULES: JSON.stringify({
        version: "v1",
        visual: [["ocean", "海"]],
        focus: ["ocean"],
        providers: {},
      }),
      CATALOG_DIRECTORY: {
        get: async (key) => {
          keys.push(key);
          return {
            version: "v1",
            kind: "image",
            items: [
              { title: "Ocean", links: [{ source: "Museum", url: "https://www.clevelandart.org/art/123" }] },
            ],
          };
        },
      },
    };
    const request = (overrides = {}) =>
      worker.fetch(
        new Request(origin + "/api/restricted/search", {
          method: "POST",
          headers: {
            origin,
            ...headers,
            Cookie: cookies[owner],
            "Content-Type": "application/json",
            Accept: "application/x-ndjson",
          },
          body: JSON.stringify({ entry, grant, kind: "image", q: "海", ...overrides }),
        }),
        env,
      );
    assert.equal((await request({ grant: null })).status, 403);
    assert.equal((await request({ kind: "unknown" })).status, 400);
    assert.equal((await request({ q: "https://example.org" })).status, 400);
    for (const offset of [-30, 1, 30.5, 2520, "30"]) assert.equal((await request({ offset })).status, 400);
    assert.deepEqual(keys, []);
    let finish;
    const gate = new Promise((resolve) => {
      finish = resolve;
    });
    t.mock.method(globalThis, "fetch", async (raw) => {
      await gate;
      return new URL(raw).host === "commons.wikimedia.org"
        ? Response.json({ query: { search: [{ ns: 6, pageid: 22, title: "File:Ocean_Wave.png" }] } })
        : new Response(null, { status: 503 });
    });
    const response = await request();
    assert.match(response.headers.get("content-type"), /^application\/x-ndjson/);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const { partial } = JSON.parse((await reader.read()).value);
    assert.deepEqual(keys, ["v1:image"]);
    assert.equal(partial.indexed, true);
    assert.equal(partial.items[0].title, "Ocean");
    finish();
    const { result } = JSON.parse((await reader.read()).value);
    assert.deepEqual(
      result.items.map((i) => i.title),
      ["Ocean Wave", "Ocean"],
    );
    assert.equal((await reader.read()).done, true);
    assert.deepEqual(keys, ["v1:image"]);
  },
);
