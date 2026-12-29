import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { books, bucket } from "./books.js";
import { preprints } from "./arxiv.js";
import { catalog, share } from "./common.js";
import { database, sqlite } from "./test-db.js";
import { info, search } from "./native.js";
import { media } from "./media.js";
import { official } from "./providers.js";
import { ranked } from "./relevance.js";
import worker from "./worker.js";
import { suggest } from "../web/suggest.js";
import { sharedLink } from "../web/links.js";
import { profile, recommend, related, tagsFor } from "../web/recommend.js";
import { t, count } from "../web/i18n.js";
import en from "../web/en.js";

const query = (kind, q, channels = ["official"]) => ({ kind, q, channels, aliases: [], verify: false });
const dbTest = (name, fn) => test(name, { skip: !sqlite }, (t) => fn(t, database()));

test("drive and media paste preserves local access, excludes share secrets from public ingestion", () => {
  for (const [type, url] of [
    ["gdrive", "https://drive.google.com/drive/folders/abCD01234"],
    ["gdrive", "https://docs.google.com/document/d/AbCdEfgh123/edit"],
    ["onedrive", "https://1drv.ms/f/s!ABCdefghijk"],
    ["dropbox", "https://www.dropbox.com/s/abcd12345/report.pdf"],
    ["mediafire", "https://www.mediafire.com/file/abc12345/file.ext"],
    ["box", "https://app.box.com/s/ABc_123456"],
  ]) {
    assert.equal(share(url)?.type, type);
    assert.deepEqual(sharedLink(url + "?utm_source=ref"), { url, type, private: true });
    for (const suffix of ["?password=abc", "?authkey=abc", "#secret", "?rlkey=abc"]) {
      assert.ok(sharedLink(url + suffix)?.url.endsWith(suffix));
      assert.equal(share(url + suffix), undefined);
    }
  }
  assert.equal(share("https://mega.nz/file/ABCDEFGH"), undefined);
  assert.equal(sharedLink("https://mega.nz/file/ABCDEFGH#key").private, true);
  assert.equal(
    sharedLink("https://drive.google.com/open?id=ABCDEFGH").url,
    "https://drive.google.com/file/d/ABCDEFGH/view",
  );
  for (const url of [
    "http://drive.google.com/file/d/12345678",
    "https://app.box.com.evil.example/s/aabbccddee",
    "https://foo@drive.google.com/file/d/AbcdEfghi",
    "https://youtu.be/no",
    "https://www.dropbox.com/help/test",
  ]) {
    assert.equal(sharedLink(url), undefined);
  }
  for (const url of [
    "https://vimeo.com/123456",
    "https://soundcloud.com/artist/track",
    "https://youtu.be/abcdefgh123",
    "https://commons.wikimedia.org/wiki/File:Foo.jpg",
    "https://images.nasa.gov/details/ABC-345",
    "https://archive.org/details/sample",
  ]) {
    assert.equal(sharedLink(url + "?utm_campaign=track").kind, "media");
    assert.equal(share(url), undefined);
  }
});

dbTest(
  "coverage only offers international drive filters when a feed in that category has records",
  async (_, DB) => {
    const [kind, feed] = catalog.feeds[0];
    const channels = async () => (await info(DB, "/discover")).catalog_channels[kind];
    assert.ok(!(await channels()).includes("dropbox"));
    await DB.prepare("INSERT INTO jobs VALUES('coverage',?,0)")
      .bind(JSON.stringify({ [feed]: { dropbox: 5, mega: 12 } }))
      .run();
    assert.ok((await channels()).includes("dropbox"));
    assert.ok(!(await channels()).includes("mega"));
  },
);

test("URLs in aliases or embedded in ordinary queries do not go to upstream providers", async () => {
  for (const q of [
    { q: "title https://example.org/foo" },
    { q: "title", aliases: ["https://example.org/report.pdf?key=abc"] },
    { q: "title", aliases: ["ｈｔｔｐｓ：／／example.org"] },
  ]) {
    const res = await worker.fetch(
      new Request("https://example.org/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "paper", ...q }),
      }),
      {},
    );
    assert.equal(res.status, 400);
  }
});

test("media adapters request metadata only and construct permanent catalog links", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    calls.push(url);
    if (url.hostname === "archive.org")
      return Response.json({
        response: {
          docs: [
            {
              title: "Apollo 11",
              identifier: "apollo-11",
              mediatype: "movies",
              year: 1969,
              creator: ["NASA"],
            },
            { title: "Other", identifier: "../../discard" },
          ],
        },
      });
    if (url.hostname === "images-api.nasa.gov")
      return Response.json({
        collection: {
          items: [
            {
              data: [
                { title: "Apollo 11", nasa_id: "AS11-123", media_type: "image", date_created: "1969-01-01" },
              ],
            },
            { data: [{ title: "Apollo", nasa_id: "not/an/id" }] },
          ],
        },
      });
    if (url.hostname === "commons.wikimedia.org")
      return Response.json({
        query: {
          pages: [
            {
              ns: 6,
              title: "File:Apollo 11 #1.png",
              index: 1,
              imageinfo: [{ mime: "image/png", size: 2000 }],
            },
            { ns: 0, title: "Home" },
          ],
        },
      });
    throw Error("Unexpected endpoint");
  });
  const sources = media(query("media", "阿波罗 11 号"));
  for (const [source, url, type] of [
    ["archive", "https://archive.org/details/apollo-11", "video"],
    ["commons", "https://commons.wikimedia.org/wiki/File:Apollo_11_%231.png", "image"],
    ["nasa", "https://images.nasa.gov/details/AS11-123", "image"],
  ]) {
    const rows = await sources[source]();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, url);
    assert.equal(rows[0].media, type);
    assert.equal(rows[0].state, "metadata");
  }
  assert.equal(calls.length, 3);
  assert.ok(calls.every((url) => [...url.searchParams.values()].some((v) => v.includes("Apollo 11"))));
  assert.deepEqual(Object.keys(media(query("media", "test", ["nasa"]))), ["nasa"]);
  assert.deepEqual(Object.keys(media(query("film", "test"))), ["archive"]);
  await media({ ...query("media", "登月计划", ["nasa"]), aliases: ["Apollo 11"] }).nasa();
  assert.equal(calls.at(-1).searchParams.get("q"), "Apollo 11");
});

dbTest("one failing media source does not hide other results, cache retains attribution", async (t, DB) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (raw) => {
    requests++;
    if (!raw.includes("images-api.nasa.gov")) return new Response("", { status: 503 });
    return Response.json({
      collection: {
        items: [
          {
            data: [
              {
                title: "Aurora",
                nasa_id: "ABC-3",
                center: "NASA",
                media_type: "image",
                date_created: "2025-04-01",
              },
            ],
          },
        ],
      },
    });
  });
  const q = query("media", "Aurora");
  const events = [];
  const data = await search({ DB }, {}, q, false, (what, value) => events.push([what, value]));
  assert.equal(data.items[0].year, "2025");
  assert.equal(data.sources.filter((v) => v.error).length, 2);
  assert.equal(events.filter((e) => e[0] === "source").length, 3);
  const cached = await search({ DB }, {}, q, false);
  assert.deepEqual(cached.items, data.items);
  assert.equal(requests, 3);
  assert.ok((await DB.prepare("SELECT until-unixepoch() ttl FROM cache").first()).ttl <= 120);
});

dbTest(
  "arXiv parses Atom with version checks and respects the shared release interval on failure",
  async (t, DB) => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (raw) => {
      calls++;
      assert.equal(new URL(raw).searchParams.get("id_list"), "2301.00001v2");
      return new Response(
        "<feed><entry><id>http://arxiv.org/abs/2301.00001v1</id><title>Wrong</title></entry>" +
          "<entry><id>https://arxiv.org/abs/2301.00001v2</id><published>2023-01-01</published>" +
          "<author><name>Jane Doe</name></author><title>Research  &amp;   findings</title></entry></feed>",
      );
    });
    const known = await preprints(DB, query("paper", "Attention Is All You Need"));
    assert.equal(known[0].url, "https://arxiv.org/pdf/1706.03762");
    assert.equal(calls, 0);
    const q = query("paper", "2301.00001v2");
    const items = await preprints(DB, q);
    assert.equal(items.length, 1);
    assert.equal(items[0].title, "Research & findings");
    assert.equal(items[0].author, "Jane Doe");
    assert.equal(items[0].id_match, true);
    await assert.rejects(() => preprints(DB, q), /busy/);
    assert.deepEqual(await preprints(DB, query("paper", "unknown")), []);
    assert.equal(calls, 1);
    await DB.prepare("UPDATE jobs SET updated=0 WHERE id='arxiv-api'").run();
    globalThis.fetch = async () => new Response("", { status: 429 });
    await assert.rejects(() => preprints(DB, q), /HTTP 429/);
    await assert.rejects(() => preprints(DB, q), /busy/);
  },
);

test("accent folding, author priority, duplicate elimination and sharded title lookup", async () => {
  let reads = 0;
  const assets = {
    fetch: async (raw) => {
      reads++;
      assert.equal(new URL(raw).pathname, "/generated/books/" + bucket("charlotte") + ".json");
      return Response.json({
        charlotte: [
          [100, "Biography of Charlotte Brontë", "Author", "en"],
          [101, "Jane Eyre", "Charlotte Brontë", "en"],
          [102, "Wuthering Heights", "Emily Brontë", "en"],
          [101, "Jane Eyre", "Charlotte Brontë", "en"],
        ],
      });
    },
  };
  const result = await books(assets, query("book", "Bronte Charlotte"));
  assert.equal(result.length, 2);
  assert.equal(reads, 1);
  assert.equal(result[0].matched_by, "author");
  const author = ranked(query("book", "Charlotte Bronte"), result);
  assert.equal(author[0].title, "Jane Eyre");
  assert.equal(author[0].url, "https://www.gutenberg.org/ebooks/101");
});

test(
  "built public lookup tables can find titles by Chinese, author and language",
  { skip: !catalog.books },
  async () => {
    const assets = {
      fetch: async (raw) => {
        const path = new URL(raw).pathname;
        assert.match(path, /^\/generated\/books\/\d+\.json$/);
        return new Response(await readFile(new URL("../web" + path, import.meta.url)));
      },
    };
    const title = await books(assets, query("book", "傲慢与偏见"));
    assert.ok(title.some((row) => row.url === "https://www.gutenberg.org/ebooks/1342"));
    assert.equal(title[0].language, "en");
    const author = await books(assets, query("book", "简·奥斯汀"));
    assert.ok(author.length >= 5 && author[0].author.includes("Jane Austen"));
    assert.equal(author[0].matched_by, "author");
    assert.ok((await books(assets, query("book", "红楼梦"))).length);
  },
);

test("official catalogs accept matching author names and exact package names", async (t) => {
  t.mock.method(globalThis, "fetch", async (raw) => {
    if (raw.includes("openlibrary.org"))
      return Response.json({
        docs: [
          { key: "/works/OL123W", title: "Emma", author_name: ["Jane Austen"], first_publish_year: 1815 },
          { key: "/works/OL456W", title: "Emily", author_name: ["Someone Else"] },
        ],
      });
    if (raw.includes("registry.npmjs.org"))
      return Response.json({
        objects: [{ package: { name: "example" } }, { package: { name: "example-test" } }],
      });
    return Response.json({ info: { name: "Example" } });
  });
  assert.equal((await official(query("book", "Jane Austen")).openlibrary())[0].title, "Emma");
  const packages = official(query("software", "example"));
  assert.deepEqual(
    (await packages.npm()).map((v) => v.title),
    ["example"],
  );
  assert.equal((await packages.pypi())[0].url, "https://pypi.org/project/Example/");
});

test("editorial preferences are explicit, adaptive concept weights fade, recommendations rotate", () => {
  const disabled = profile(["科幻"], false);
  disabled.learn("film", "Interstellar");
  assert.equal(disabled.weights.size + disabled.visited.size, 0);
  const first = recommend("film", disabled);
  assert.ok(first[0].tags.includes("科幻"));
  const second = recommend("film", disabled, null, 1);
  assert.equal(new Set([...first, ...second].map((v) => v.key)).size, 16);
  const adaptive = profile();
  adaptive.learn("film", "星际穿越");
  const before = adaptive.weights.get("科幻");
  adaptive.learn("software", "terminal");
  assert.ok(adaptive.weights.get("科幻") < before);
  assert.deepEqual(tagsFor("film", "Interstellar"), tagsFor("film", "星际穿越"));
  const mixed = related("film", "星际穿越", null, 6);
  assert.ok(mixed.some((v) => v.kind === "media"));
  assert.ok(mixed.every((v) => v.title !== "星际穿越"));
  assert.equal(new Set(mixed.map((v) => v.key)).size, mixed.length);
  adaptive.learn("book", "private words from a reader");
  assert.ok([...adaptive.visited].every((v) => !v.includes("private")));
});

test("suggestions offer one-edit corrections and category changes without reflecting URL parameters", () => {
  const corrected = suggest("film", "Interstellra")[0];
  assert.equal(corrected.title, "星际穿越");
  assert.equal(corrected.correction, true);
  assert.equal(suggest("film", "星季穿越")[0].correction, true);
  const id = suggest("film", "https://arxiv.org/pdf/1706.03762?token=abcd")[0];
  assert.equal(id.kind, "paper");
  assert.equal(id.title, "1706.03762");
  assert.deepEqual(suggest("book", "https://mega.nz/file/testonly#private"), []);
  assert.deepEqual(suggest("film", "ab"), suggest("film", "ab", null, []));
  assert.equal(t("搜索"), "搜索");
  assert.equal(count(1, " 条资源"), "1 条资源");
  assert.equal(en["搜索"], "Search");
});
