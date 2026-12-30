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
import { suggest, titleFor } from "../web/suggest.js";
import { sharedLink } from "../web/links.js";
import { availableSources, normalizeSources } from "../web/search-options.js";
import { interests, profile, recommend, related, tagsFor } from "../web/recommend.js";
import { picks } from "../web/picks.js";
import { editionLanguages } from "../web/languages.js";
import { t, count } from "../web/i18n.js";
import en from "../web/en.js";

const query = (kind, q, channels = ["official"]) => ({ kind, q, channels, aliases: [], verify: false });
const dbTest = (name, fn) => test(name, { skip: !sqlite }, (t) => fn(t, database()));

test("source choices are scoped to the category and survive catalog changes", () => {
  const catalog = { film: ["baidu", "quark", "baidu", "nasa", "mega"], book: ["gdrive", "baidu"] };
  const film = availableSources("film", catalog);
  const book = availableSources("book", catalog);
  assert.deepEqual(film, ["official", "quark", "baidu"]);
  assert.deepEqual(book, ["official", "baidu", "gdrive"]);
  assert.deepEqual(availableSources("model", catalog), ["official"]);
  assert.deepEqual(availableSources("media", catalog), ["archive", "commons", "nasa"]);
  assert.deepEqual(normalizeSources("film", film, film), []);
  assert.deepEqual(normalizeSources("book", [], book), []);
  assert.deepEqual(normalizeSources("book", ["baidu", "quark"], book), ["baidu"]);
  assert.deepEqual(normalizeSources("book", ["quark"], book), ["official"]);
  assert.deepEqual(normalizeSources("film", ["gdrive"], film), []);
});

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
          allimages: [
            {
              ns: 6,
              title: "File:Apollo 11 #1.png",
              mime: "image/png",
              size: 2000,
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

test("each editorial title has a related work and each applicable interest gets a fresh rotation", () => {
  for (const tag of interests) assert.ok(en[tag], tag);
  for (const [type, titles] of Object.entries(picks)) {
    const kind = type === "systems" ? "software" : type;
    const tags = new Set();
    for (const title of titles) {
      const next = related(kind, title);
      assert.ok(next.length, title);
      assert.ok(
        next.every((v) => v.title !== title || v.kind !== kind),
        title,
      );
      assert.equal(new Set(next.map((v) => v.key)).size, next.length);
      for (const tag of tagsFor(kind, title)) tags.add(tag);
    }
    for (const tag of tags) {
      const state = profile([tag], false);
      const first = recommend(type, state);
      const second = recommend(type, state, null, 1);
      assert.ok(first[0].tags.includes(tag), type + " / " + tag);
      assert.equal(new Set([...first, ...second].map((v) => v.key)).size, first.length + second.length);
    }
  }
  assert.ok(related("book", "Alice in Wonderland").some((v) => v.title === "小王子"));
  assert.ok(related("book", "Alice in Wonderland").every((v) => v.title !== "爱丽丝梦游仙境"));
  assert.deepEqual(related("book", "an unrecognized personal query"), []);
});

test("edition languages combine aliases without guessing from missing or malformed data", () => {
  assert.deepEqual(editionLanguages(["eng; en-US", "fre", "fr_CA", "zh-Hant-TW", "chi"]), ["en", "fr", "zh"]);
  assert.deepEqual(editionLanguages("de; en"), ["de", "en"]);
  assert.deepEqual(editionLanguages([null, {}, "und", "mul", "zxx", "???", "an open book"]), []);
  assert.deepEqual(editionLanguages(undefined), []);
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

test("Commons uses the file name index first and stops on a busy response", async (t) => {
  let busy = false;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (raw) => {
    const params = new URL(raw).searchParams;
    calls.push(params.get("list") || params.get("generator"));
    if (busy) return Response.json({ error: { code: "cirrussearch-too-busy-error" } });
    if (params.has("list")) {
      assert.equal(params.get("aiprefix"), "Moon");
      return Response.json({ query: { allimages: [] } });
    }
    return Response.json({
      query: {
        pages: [
          { ns: 6, title: "File:Full Moon.png", index: 1, imageinfo: [{ mime: "image/png", size: 1234 }] },
        ],
      },
    });
  });
  const source = media(query("media", "moon", ["commons"])).commons;
  const hits = await source();
  assert.equal(hits[0].size_bytes, 1234);
  assert.equal(hits[0].media, "image");
  assert.deepEqual(calls, ["allimages", "search"]);
  busy = true;
  await assert.rejects(source, /busy/);
  assert.equal(calls.length, 3);
});

dbTest(
  "ISBN lookup retains exact matching archive editions when Open Library is unavailable",
  async (t, DB) => {
    t.mock.method(globalThis, "fetch", async (raw) => {
      const url = new URL(raw);
      if (url.hostname === "openlibrary.org") return new Response("limited", { status: 429 });
      assert.equal(url.hostname, "archive.org");
      assert.equal(url.searchParams.get("q"), "mediatype:texts AND isbn:9780141439518");
      assert.ok(url.searchParams.getAll("fl[]").includes("language"));
      const book = {
        title: "Pride and Prejudice",
        mediatype: "texts",
        identifier: "sample-edition",
        year: 2003,
        language: ["eng", "en"],
        creator: ["Austen, Jane, 1775-1817", "Jones, Vivien, 1952-"],
        isbn: ["978-0-14-143951-8", "0141439513"],
      };
      return Response.json({
        response: {
          docs: [
            book,
            { ...book, identifier: "../fake" },
            { ...book, identifier: "wrong", isbn: "9780140000000" },
            { ...book, identifier: "noserial", isbn: undefined },
            { ...book, identifier: "badkind", mediatype: "movies" },
          ],
        },
      });
    });
    const q = query("book", "9780141439518");
    const data = await search({ DB }, {}, q, false);
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].id_match, true);
    assert.equal(data.items[0].author, "Jane Austen, Vivien Jones");
    assert.equal(data.items[0].url, "https://archive.org/details/sample-edition");
    assert.equal(data.items[0].year, "2003");
    assert.equal(data.items[0].language, "en");
    assert.equal(data.sources.find((s) => s.source === "openlibrary").error, "HTTP 429");
    const cached = await search({ DB }, {}, q, false);
    assert.deepEqual(cached.items, data.items);
  },
);

test("archive creator match respects inverted names and independent title filters", async (t) => {
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    assert.ok(url.searchParams.get("q").includes('creator:"Jane" AND creator:"Austen"'));
    return Response.json({
      response: {
        docs: [
          {
            title: "Emma",
            creator: "Austen, Jane, 1775-1817",
            mediatype: "texts",
            identifier: "emma123",
            language: "fre",
          },
          { title: "Emma", creator: "Other", mediatype: "texts", identifier: "unrelated" },
        ],
      },
    });
  });
  const data = await official(query("book", "简·奥斯汀")).archive();
  assert.equal(data[0].language, "fr");
  assert.deepEqual(
    data.map((row) => row.author),
    ["Jane Austen"],
  );
});

dbTest(
  "local package metadata keeps canonical projects available and safe when live APIs fail",
  async (t, DB) => {
    const assets = {
      fetch: async (raw) => {
        const url = new URL(raw);
        assert.match(url.pathname, /^\/generated\/packages\/\d+\.json$/);
        return Response.json({
          "obsproject/obs-studio": [
            ["cask", "obs", "obsproject/obs-studio"],
            ["invalid", "obs", "obsproject/obs-studio"],
            ["formula", "../file", "obsproject/obs-studio"],
            ["formula", "wrong", "other/repo"],
          ],
        });
      },
    };
    t.mock.method(globalThis, "fetch", async () => {
      throw Error("Do not leak request details");
    });
    const q = query("software", "OBSProject/OBS-Studio");
    const data = await search({ DB, ASSETS: assets }, {}, q, false);
    assert.equal(data.items[0].url, "https://github.com/obsproject/obs-studio");
    assert.equal(data.items[0].id_match, true);
    assert.equal(data.items[1].url, "https://formulae.brew.sh/cask/obs");
    assert.equal(data.items.length, 2);
    assert.equal(data.sources.find((s) => s.source === "github").error, "unavailable");
    assert.doesNotMatch(JSON.stringify(data), /Do not leak/);
  },
);

test("HTML transformation is disabled without weakening the self-only script policy", async () => {
  const ASSETS = {
    fetch: async () =>
      new Response("<body></body>", {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=0, must-revalidate",
        },
      }),
  };
  for (const [path, prefix] of [
    ["/", "public, max-age=0, must-revalidate"],
    ["/auth/callback", "no-store"],
  ]) {
    const r = await worker.fetch(new Request("https://site.example" + path), { ASSETS });
    assert.equal(r.headers.get("Cache-Control"), prefix + ", no-transform");
    assert.match(r.headers.get("Content-Security-Policy"), /^default-src 'self';/);
  }
});

test("DOI lookups use the matching registry and never retry throttled providers", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    requests.push(url.hostname);
    if (url.hostname === "api.crossref.org")
      return new Response("", { status: raw.includes("limited") ? 429 : 404 });
    const id = decodeURIComponent(url.pathname.slice("/dois/".length));
    return Response.json({
      data: {
        id: id.includes("mismatch") ? "10.0000/wrong" : id.toUpperCase(),
        attributes: {
          titles: [{ title: "Open research data" }],
          publicationYear: 2026,
        },
      },
    });
  });
  const read = (id) => official(query("paper", id)).doi();
  assert.equal((await read("10.5281/zenodo.12345"))[0].year, "2026");
  assert.deepEqual(requests, ["api.datacite.org"]);
  const hits = await read("10.1234/open");
  assert.equal(hits[0].id_match, true);
  assert.deepEqual(hits[0].sources, ["datacite"]);
  assert.deepEqual(await read("10.1234/mismatch"), []);
  await assert.rejects(() => read("10.1234/limited"), /HTTP 429/);
  assert.equal(requests.at(-1), "api.crossref.org");
});

test("film discovery labels strip feed decorations but retain meaningful titles", () => {
  assert.equal(titleFor("film", "🎬 【电影】星际穿越"), "星际穿越");
  assert.equal(titleFor("film", "动漫：千与千寻"), "千与千寻");
  assert.equal(titleFor("film", "电影人生"), "电影人生");
  assert.equal(titleFor("film", "🎬 片名 (2026) ⭐8.0"), "片名 (2026)");
  assert.equal(titleFor("film", "片名 第二季 (2026) [WEB-4K] [国语中字] [更至4集]"), "片名 第二季 (2026)");
  assert.equal(titleFor("film", "片名 [导演剪辑版]"), "片名 [导演剪辑版]");
  assert.equal(titleFor("book", "📕 Reading"), "📕 Reading");
});

test("first recommendations make room for items outside hot and fresh sections", () => {
  const home = {
    trending: [
      { kind: "film", title: "Interstellar" },
      { kind: "film", title: "流浪地球" },
      { kind: "book", title: "西游记" },
    ],
    ready: [{ kind: "film", title: "🎬【电影】Inception" }],
  };
  const pages = [0, 1, 2].map((page) => recommend("film", profile(), home, page).map((v) => v.title));
  assert.equal(pages[0].length, 8);
  assert.ok(pages[0].includes("西游记"));
  for (const title of ["星际穿越", "流浪地球", "盗梦空间"]) {
    assert.ok(!pages[0].includes(title));
    assert.ok(pages[2].includes(title));
  }
  assert.equal(new Set(pages.flat()).size, 24);
});

test("every editorial paper has an original reference without a live metadata request", async (t) => {
  t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected live request"));
  const urls = new Set();
  for (const title of picks.paper) {
    const jobs = official(query("paper", title));
    const source = jobs.arxiv || jobs.nature || jobs.alammar;
    const [original] = await source();
    assert.ok(original?.author, title);
    assert.match(original.url, /^https:\/\/(arxiv\.org\/pdf\/|doi\.org\/10\.|jalammar\.github\.io\/)/);
    if (jobs.arxiv) {
      const [copy] = await official(query("paper", original.url.split("/").at(-1))).arxiv();
      assert.equal(copy.id_match, true);
      assert.equal(copy.url, original.url);
      assert.equal(copy.author, original.author);
      assert.match(copy.year, /^20\d\d$/);
    }
    urls.add(original.url);
  }
  assert.equal(urls.size, picks.paper.length);
});

test("paper results retain authors and years and coalesce case variants of the same DOI", async (t) => {
  const title = "History of Technology";
  const doi = "10.1123/History-1";
  t.mock.method(globalThis, "fetch", async (raw) => {
    const u = new URL(raw);
    if (u.hostname === "api.crossref.org")
      return Response.json({
        message: {
          items: [
            {
              title: [title],
              DOI: doi,
              author: [{ given: "A.", family: "Smith" }],
              published: { "date-parts": [[2019, 4]] },
            },
            {
              title: [title],
              DOI: "10.1123/History-2",
              author: [{ name: "Collective" }],
              published: { "date-parts": [[2024]] },
            },
            { title: ["Other title"], DOI: "10.1123/History-3" },
          ],
        },
      });
    return Response.json({
      results: [
        {
          title,
          doi: "https://doi.org/" + doi.toLowerCase(),
          publication_year: 2019,
          authorships: [{ author: { display_name: "A. Smith" } }],
        },
      ],
    });
  });
  const jobs = official(query("paper", title));
  const cross = await jobs.crossref(),
    alex = await jobs.openalex();
  assert.deepEqual(
    cross.map((v) => [v.author, v.year]),
    [
      ["A. Smith", "2019"],
      ["Collective", "2024"],
    ],
  );
  assert.deepEqual(alex[0], cross[0]);
  assert.notEqual(cross[0].url, cross[1].url);
});

test("Zenodo verifies the exact record and deposited DOI, not another version", async (t) => {
  let doi = "10.5281/zenodo.321";
  let id = 321;
  t.mock.method(globalThis, "fetch", async (raw) => {
    if (raw.startsWith("https://api.datacite.org/"))
      return Response.json({ data: { id: "10.5281/zenodo.other" } });
    assert.equal(raw, "https://zenodo.org/api/records/321");
    return Response.json({
      id,
      doi,
      metadata: { title: "Open Data", creators: [{ name: "Author" }], publication_date: "2025-02-02" },
    });
  });
  const { doi: zenodo } = official(query("paper", doi));
  const [record] = await zenodo();
  assert.equal(record.url, "https://doi.org/" + doi);
  assert.equal(record.author, "Author");
  assert.equal(record.year, "2025");
  assert.equal(record.id_match, true);
  id = 322;
  assert.deepEqual(await zenodo(), []);
  id = 321;
  doi = "10.5281/zenodo.322";
  assert.deepEqual(await zenodo(), []);
  assert.deepEqual(await official(query("paper", "10.5281/zenodo.321/other")).doi(), []);
});

test("a verified Zenodo result cancels a stalled registry lookup", async (t) => {
  const doi = "10.5281/zenodo.321";
  let cancelled = false;
  t.mock.method(globalThis, "fetch", async (raw, { signal }) => {
    if (raw.startsWith("https://api.datacite.org/"))
      return new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            cancelled = true;
            reject(signal.reason);
          },
          { once: true },
        );
      });
    assert.equal(raw, "https://zenodo.org/api/records/321");
    return Response.json({ id: 321, doi, metadata: { title: "Deposit" } });
  });
  const [record] = await official(query("paper", doi)).doi();
  assert.deepEqual(record.sources, ["zenodo"]);
  assert.ok(cancelled);
});
