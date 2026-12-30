import assert from "node:assert/strict";
import test from "node:test";
import sample from "../testdata/catalog.example.json" with { type: "json" };
import { buildDirectory } from "../scripts/build_catalog_directory.js";
import { catalogProfile } from "./catalog-profile.js";
import { visualTerms } from "./catalog-terms.js";
import { restrictedSearch } from "./restricted.js";

const rules = {
  version: "v2",
  visual: [
    ["ocean", "海", "海洋"],
    ["blue", "蓝", "藍"],
  ],
  focus: ["ocean"],
  providers: {
    cards: { name: "Cards", url: "https://cards.example" },
    list: { name: "Catalog", url: "https://list.example" },
    screen: { name: "Screen", url: "https://screen.example" },
  },
};
const configure = (extra) => catalogProfile(JSON.stringify(sample), JSON.stringify(extra));
const profile = configure(rules);
const image = (id, title = "Ocean") => ({
  title,
  author: "J. Doe",
  links: [{ source: "Museum", url: "https://www.clevelandart.org/art/" + id }],
});

test("only configured origins and complete topics are eligible for expansion", () => {
  assert.deepEqual(visualTerms("海", rules), ["海", "ocean"]);
  assert.deepEqual(visualTerms("蓝海", rules), ["蓝海", "blue ocean"]);
  assert.deepEqual(visualTerms("藍 海洋", rules), ["藍 海洋", "blue ocean"]);
  assert.deepEqual(visualTerms("张海", rules), ["张海"]);
  assert.deepEqual(visualTerms("Blue 海", rules), ["Blue 海"]);
  for (const edit of [
    (v) => (v.providers.cards.url = "http://cards.example"),
    (v) => (v.providers.list.url += "/query"),
    (v) => (v.providers.screen.url = "https://user:password@screen.example"),
    (v) => (v.providers.other = v.providers.cards),
    (v) => (v.visual = [["bad()", "x"]]),
    (v) => (v.focus = []),
    (v) => (v.topics = { book: [["blue", "蓝"]] }),
    (v) => (v.topics = { video: [["https://example.org", "演出"]] }),
    (v) => (v.version = "../new"),
  ]) {
    const invalid = structuredClone(rules);
    edit(invalid);
    assert.equal(configure(invalid), null);
  }
});

test("collection records require a matching topic, format, and safe accession", async (t) => {
  const museum = t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.host !== "openaccess-api.clevelandart.org") return new Response(null, { status: 503 });
    assert.equal(url.searchParams.get("q"), "ocean");
    assert.doesNotMatch(url.searchParams.get("fields"), /image|thumbnail/);
    const row = {
      type: "Drawing",
      title: "Ocean",
      accession_number: "1912.1",
      creation_date: "1912",
      creators: [{ description: "J. Doe (American)" }],
      images: { web: "https://other.example/img.jpg" },
    };
    return Response.json({
      data: [
        row,
        { ...row, accession_number: "1912.2" },
        { ...row, accession_number: "1912.3", type: "Photograph" },
        { ...row, accession_number: "../escape" },
        { ...row, title: "Unrelated" },
        { ...row, type: "Vase" },
      ],
    });
  });
  for (const kind of ["image", "photo"]) {
    const r = await restrictedSearch(profile, kind, "海");
    assert.deepEqual(
      r.items.map((v) => v.links[0].url.split("/").at(-1)),
      kind === "image" ? ["1912.1", "1912.2"] : ["1912.3"],
    );
    assert.equal(r.items[0].author, "J. Doe");
    assert.equal(r.items[0].year, "1912");
    assert.doesNotMatch(JSON.stringify(r), /other\.example|Unrelated|escape/);
    assert.equal(
      new URL(museum.mock.calls.at(-1).arguments[0]).searchParams.get("type"),
      kind === "photo" ? "Photograph" : null,
    );
  }
});

test("fixed catalogs merge normalized codes and exclude injected URLs and similar identifiers", async (t) => {
  const page = (code, host = "cards.example") => {
    const href = "https://" + host + "/movies/" + code.toLowerCase() + "/";
    return (
      '<div class="card-body d-flex flex-column"><a href="' +
      href +
      '" class="cut-text">' +
      code +
      '</a><a href="' +
      href +
      '" class="cut-text">Blue &amp; Green</a><!-- card-body -->'
    );
  };
  const entry = (id, code) =>
    '<div class="item"><a href="/v/' +
    id +
    '" class="box"><div class="video-title"><strong>' +
    code +
    '</strong> Blue sky</div><div class="meta">2025-05-04</div></a>';
  const upstream = t.mock.method(globalThis, "fetch", async (raw) => {
    switch (new URL(raw).hostname) {
      case "cards.example":
        return new Response(page("ABC-012") + page("ABC-0121") + page("ABC-012", "evil.example"));
      case "list.example":
        return new Response(entry("B23", "ABC-012") + entry("C45", "ABC-013") + entry("../wrong", "ABC-012"));
      case "screen.example":
        return new Response(
          '<a href="/videos/abc-012/">ABC-012 Blue sky</a><a href="https://evil.example/videos/abc-012/">ABC-012 Bad</a>',
        );
      default:
        return new Response(null, { status: 503 });
    }
  });
  const r = await restrictedSearch(profile, "video", "ＡＢＣ０００１２");
  assert.equal(r.items.length, 1);
  assert.deepEqual(
    r.items[0].links.map((v) => v.url),
    [
      "https://cards.example/movies/abc-012/",
      "https://list.example/v/B23",
      "https://screen.example/videos/abc-012/",
    ],
  );
  assert.equal(r.items[0].title, "Blue & Green");
  assert.equal(r.sites.at(-1).url, "https://screen.example/search/abc-012/");
  for (const {
    arguments: [, options],
  } of upstream.mock.calls) {
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    assert.deepEqual(Object.keys(options.headers), ["User-Agent"]);
  }
});

test("creator queries use reviewed localized names and retain the shortcut on refusal", async (t) => {
  const [zh, en, native] = sample.picks.video[0];
  const seen = [];
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    seen.push(url);
    if (url.hostname === "list.example") {
      const card = (title, code) =>
        '<div class="item"><a href="/v/' +
        code +
        '" class="box"><div class="video-title"><strong>' +
        code +
        "</strong>" +
        title +
        "</div></a>";
      return new Response(card(native, "REF01") + card("Other", "REF02"));
    }
    return new Response("private response", { status: 403 });
  });
  const result = await restrictedSearch(profile, "video", zh);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].code, "REF01");
  assert.equal(seen.find((u) => u.hostname === "cards.example").searchParams.get("s"), en);
  assert.equal(seen.find((u) => u.hostname === "list.example").searchParams.get("q"), native);
  assert.equal(result.sites.at(-1).url, "https://screen.example/search/" + encodeURIComponent(en) + "/");
  assert.ok(result.unavailable.some((r) => r.source === "Screen" && r.error === "HTTP 403"));
  assert.doesNotMatch(JSON.stringify(result), /private response|REF02/);
});

test("free text searches the right edition without passing queries to storage or exposing tags", async (t) => {
  const [bulk] = buildDirectory(profile, [
    {
      kind: "image",
      q: "ocean",
      aliases: ["蓝海"],
      items: [
        { ...image("100.1"), tags: ["blue"], extra: "internal" },
        image("100.2"),
        { title: "Bad", links: [{ source: "Bad", url: "https://other.example/test" }] },
        { title: "Attachment", links: [{ source: "Bad", url: "https://www.clevelandart.org/image.png" }] },
      ],
    },
    { kind: "image", q: "sketch", items: [image("100.1")] },
  ]);
  assert.doesNotMatch(bulk.value, /other\.example|Attachment|internal/);
  const data = JSON.parse(bulk.value);
  assert.equal(data.items.length, 2);
  const keys = [];
  const env = {
    CATALOG_DIRECTORY: {
      async get(key, type) {
        keys.push([key, type]);
        return data;
      },
    },
  };
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("Offline");
  });
  for (const [term, n] of [
    ["海", 2],
    ["J Doe", 2],
    ["sketch", 1],
    ["unrelated", 0],
  ]) {
    const frames = [];
    const result = await restrictedSearch(profile, "image", term, env, (v) => frames.push(v));
    assert.equal(result.items.length, n);
    assert.equal(frames.length, Number(n > 0));
    if (n) assert.deepEqual(frames[0].items, result.items);
    assert.doesNotMatch(JSON.stringify(result.items), /tags|internal/);
  }
  assert.deepEqual(keys, Array(4).fill(["v2:image", "json"]));
  assert.equal((await restrictedSearch(profile, "photo", "海", env)).items.length, 0);
  data.version = "old";
  assert.equal((await restrictedSearch(profile, "image", "海", env)).items.length, 0);
});

test("a long online listing leaves room for directory matches and a storage failure preserves online results", async (t) => {
  t.mock.method(globalThis, "fetch", async (raw) =>
    new URL(raw).host === "commons.wikimedia.org"
      ? Response.json({
          query: {
            search: Array.from({ length: 42 }, (_, i) => ({
              ns: 6,
              pageid: i + 1,
              title: "File:Ocean_" + i + ".png",
            })),
          },
        })
      : new Response(null, { status: 503 }),
  );
  const env = {
    CATALOG_DIRECTORY: {
      get: async () => ({ version: "v2", kind: "image", items: [image("200.1", "Ocean Blue")] }),
    },
  };
  const r = await restrictedSearch(profile, "image", "海", env);
  assert.equal(r.items.length, 30);
  assert.ok(r.items.some((item) => item.title === "Ocean Blue"));
  env.CATALOG_DIRECTORY.get = async () => {
    throw Error("Unavailable");
  };
  assert.equal((await restrictedSearch(profile, "image", "海", env)).items.length, 30);
});

test("topic spelling is category-specific and never starts a person lookup", async (t) => {
  const configured = configure({
    ...rules,
    topics: {
      video: [["海辺", "seaside", "海边"]],
      doujin: [["beach", "海边"]],
    },
  });
  const urls = [];
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    urls.push(url);
    return new Response(null, { status: 403 });
  });
  await restrictedSearch(configured, "video", "海边");
  assert.equal(urls.find((u) => u.hostname === "list.example").searchParams.get("q"), "海辺");
  assert.equal(urls.find((u) => u.hostname === "cards.example").searchParams.get("s"), "seaside");
  assert.ok(
    !urls.some(
      (u) => u.pathname.startsWith("/talents/") || u.searchParams.get("action") === "wbsearchentities",
    ),
  );
  await restrictedSearch(configured, "doujin", "海边");
  assert.equal(urls.find((u) => u.hostname === "comics.example").searchParams.get("search"), "beach");
});

test("visual topics match word starts across the live catalog and the directory", async (t) => {
  const env = {
    CATALOG_DIRECTORY: {
      get: async () => ({
        version: "v2",
        kind: "image",
        items: [image("200.1", "Harbor party"), image("200.2", "Artistic views")],
      }),
    },
  };
  t.mock.method(globalThis, "fetch", async (raw) =>
    new URL(raw).host === "commons.wikimedia.org"
      ? Response.json({
          query: {
            search: [
              { ns: 6, pageid: 21, title: "File:Winter_party.png" },
              { ns: 6, pageid: 22, title: "File:Art_festival.png" },
            ],
          },
        })
      : new Response(null, { status: 503 }),
  );
  const r = await restrictedSearch(profile, "image", "艺术", env);
  assert.deepEqual(
    r.items.map((v) => v.title),
    ["Art festival", "Artistic views"],
  );
});
