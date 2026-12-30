import assert from "node:assert/strict";
import test from "node:test";
import sample from "../testdata/catalog.example.json" with { type: "json" };
import { catalogPicks, catalogProfile } from "./catalog-profile.js";
import { restrictedSearch } from "./restricted.js";
import { addFileSources } from "./catalog-files.js";
import { addMediaSources } from "./catalog-media.js";
import { addVideoSources } from "./catalog-video.js";

const site = (key) => ({ name: key, url: "https://" + key + ".example" });
const rules = {
  version: "prior",
  visual: [["sea", "海"]],
  focus: ["sea"],
  providers: { screen: site("screen") },
};
const id = "12345678-1234-4234-9234-123456789abc";
const sources = {
  version: "next",
  indexedScreen: true,
  video: { post: site("post"), channel: site("channel"), menu: site("menu"), serial: site("serial") },
  comics: { ...site("series"), api: "https://api.example", tag: id, rating: "selected" },
  literature: "classics",
  feed: { ...site("files"), filters: [3, 4], genres: ["Open"] },
  channels: ["web_one"],
};
const configure = (x) => catalogProfile(JSON.stringify(sample), JSON.stringify(rules), JSON.stringify(x));
const profile = configure(sources);

test("catalog editions validate extra destinations, filters and channels as a unit", () => {
  assert.equal(configure().rules.version, "prior");
  assert.equal(profile.rules.version, "next");
  assert.deepEqual(catalogPicks(profile).video.at(-1), ["screen", "screen"]);
  assert.equal(catalogPicks(configure()).video.length, sample.picks.video.length);
  for (const edit of [
    (x) => (x.version = "../escape"),
    (x) => (x.video.post.url = "http://post.example"),
    (x) => (x.video.extra = site("other")),
    (x) => (x.comics.api = "https://api.example/path"),
    (x) => x.channels.push("other?search"),
    (x) => (x.feed.filters = [-1]),
    (x) => (x.feed.genres = []),
    (x) => (x.indexedScreen = 1),
  ]) {
    const invalid = structuredClone(sources);
    edit(invalid);
    assert.equal(configure(invalid), null);
  }
});

test("a named catalog pages through confirmed paths locally, and rejects code or host mismatches", async (t) => {
  const items = Array.from({ length: 36 }, (_, i) => {
    const code = "DEMO-" + (100 + i);
    return {
      title: "Work " + i,
      code,
      tags: ["海", "Studio Alpha"],
      links: [
        { source: "screen", url: "https://screen.example/videos/" + code.toLowerCase() + "/" },
        { source: "cards", url: "https://post.example/" + i + "/" },
      ],
    };
  });
  for (const url of [
    "https://other.example/videos/demo-999/",
    "https://screen.example/videos/demo-998/",
    "https://screen.example/search/demo-999/",
  ])
    items.unshift({ title: "Wrong", code: "DEMO-999", links: [{ source: "screen", url }] });
  const keys = [];
  const env = {
    CATALOG_DIRECTORY: {
      get: async (key) => {
        keys.push(key);
        return { kind: "video", version: "next", items };
      },
    },
  };
  const upstream = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Offline");
  });
  const search = (q, offset) => restrictedSearch(profile, "video", q, env, null, offset);
  const first = await search("SCREEN");
  const second = await search("screen", first.next);
  const all = [...first.items, ...second.items];
  assert.equal(first.items.length, 30);
  assert.equal(second.items.length, 6);
  assert.equal(second.next, undefined);
  assert.equal(new Set(all.map((row) => row.code)).size, 36);
  assert.ok(all.every((row) => row.links.length === 1 && row.links[0].source === "screen" && !row.tags));
  assert.equal((await search("screen DEMO00123")).items[0].code, "DEMO-123");
  assert.equal((await search("screen DEMO-999")).items.length, 0);
  assert.equal((await search("screen 海")).items.length, 30);
  assert.equal((await search("screen other")).items.length, 0);
  assert.equal((await search("screen 制片组甲")).items.length, 30);
  assert.equal(upstream.mock.callCount(), 0);
  assert.ok(keys.every((k) => k === "next:video"));
});

test("four video formats accept matching details and reject ads, adjacent codes, and arbitrary redirects", async (t) => {
  let redirect = "/video/work123";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const url = new URL(raw);
    calls.push(url.hostname);
    assert.equal(init.redirect, "manual");
    assert.equal(init.cache, "no-store");
    if (url.hostname === "serial.example") {
      if (url.pathname === "/search") {
        assert.equal(init.method, "POST");
        assert.equal(init.body.get("sn"), "DEMO-123");
        return new Response(null, { status: 301, headers: { location: redirect } });
      }
      return new Response("<h3>Launch <small>DEMO-123</small></h3>");
    }
    const markup = (prefix, href, code, extra = "") =>
      prefix + '<a href="' + href + '" ' + extra + ">" + code + " Demo</a>";
    if (url.hostname === "post.example")
      return new Response(
        markup("<h2>", "/42/demo-123-notes/", "DEMO-123", 'rel="bookmark"') +
          "</h2>" +
          markup("<h2>", "/43/demo-1234-other/", "DEMO-1234", 'rel="bookmark"') +
          "</h2>",
      );
    if (url.hostname === "channel.example")
      return new Response(
        markup('<p class="inf">', "/video/31/demo-123-recap/", "DEMO-123") +
          markup('<p class="inf">', "https://other.example/video/42/demo-123/", "DEMO-123"),
      );
    const card = (id, title, extra = "") =>
      '<div class="card-body video-card__body"><a href="/en/' +
      id +
      '" ' +
      extra +
      "><h5>" +
      title +
      "</h5></a></div>";
    return new Response(
      card("DEMO-123", "DEMO-123 Film") +
        card("DEMO-124", "DEMO-123 Other") +
        card("DEMO-123", "DEMO-123 Ad", 'onclick="location.href"'),
    );
  });
  async function run() {
    const requests = [];
    addVideoSources(profile, requests, "DEMO-123", "DEMO-123");
    return Promise.all(requests.map((r) => r[2]));
  }
  const lists = await run();
  assert.deepEqual(
    lists.map((rows) => rows.length),
    [1, 1, 1, 1],
  );
  assert.ok(lists.flat().every((v) => v.code === "DEMO-123"));
  redirect = "https://other.example/video/work123";
  assert.equal((await run()).at(-1).length, 0);
  assert.ok(!calls.includes("other.example"));
});

test("visual records require the correct medium, reviewed subject and a valid detail identifier", async (t) => {
  t.mock.method(globalThis, "fetch", async (raw) => {
    const params = new URL(raw).searchParams;
    assert.equal(params.get("q"), "sea");
    const category = params.get("category");
    return Response.json({
      results: [
        { id, category, title: "Sea", creator: "Ada", url: "https://unexpected.example/image.jpg" },
        { id, category: "other", title: "Sea" },
        { id, category, title: "Other", tags: [{ name: "seaside" }] },
        { id: "../error", category, title: "Sea" },
      ],
    });
  });
  for (const kind of ["image", "photo"]) {
    const entries = [];
    addMediaSources(profile, entries, kind, "海");
    const rows = await entries[0][2];
    assert.equal(rows[0].url, "https://openverse.org/image/" + id);
    assert.ok(!JSON.stringify(rows).includes("unexpected"));
    assert.ok(rows.every((v) => v.url.endsWith(id)));
  }
});

test("series and books require a matching work, rating, and collection membership", async (t) => {
  const series = (tags, contentRating = "selected", title = "Island") => ({
    id,
    type: "manga",
    attributes: { title: { en: title }, contentRating, year: 2021, tags },
  });
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.host === "openlibrary.org")
      return Response.json({
        docs: [
          { key: "/works/OL28W", title: "Island", subject: ["Classics"] },
          { key: "/works/OL29W", title: "Island", subject: ["Unrelated"] },
          { key: "/works/../other", title: "Island", subject: ["Classics"] },
        ],
      });
    assert.equal(url.searchParams.get("contentRating[]"), "selected");
    const include = url.searchParams.has("includedTags[]");
    assert.equal(url.searchParams.get(include ? "includedTags[]" : "excludedTags[]"), id);
    return Response.json({
      result: "ok",
      data: [
        series([{ id }]),
        series([]),
        series([{ id }], "different"),
        series([], "different"),
        series([], "selected", "River"),
        { ...series([{ id }]), id: "../bad" },
      ],
    });
  });
  for (const kind of ["book", "doujin"]) {
    const requests = [];
    addMediaSources(profile, requests, kind, "Island");
    const groups = await Promise.all(requests.map((v) => v[2]));
    assert.equal(groups[0].length, 1);
    assert.equal(groups[0][0].url, "https://series.example/title/" + id);
    if (kind === "book")
      assert.deepEqual(
        groups[1].map((v) => v.url),
        ["https://openlibrary.org/works/OL28W"],
      );
    else assert.equal(groups.length, 1);
  }
});

test("film and game results only include matching classified releases and tolerate a failed game lookup", async (t) => {
  const release = {
    title: "Island",
    classification: String(sample.ratings.minimum),
    type: "Film",
    dataType: "release",
    slug: "/release/island-xyz",
  };
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname === "www.bbfc.co.uk") {
      const pageProps = {
        searchResults: {
          results: [
            release,
            { ...release, type: "Game" },
            { ...release, classification: "U" },
            { ...release, slug: "//bad.example" },
            { ...release, title: "Unrelated" },
          ],
        },
      };
      return new Response(
        '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps } }) + "</script>",
      );
    }
    if (url.pathname.includes("storesearch"))
      return Response.json({ items: [1, 2, 3, 4, 5].map((id) => ({ id, name: "Island" })) });
    const app = Number(url.searchParams.get("appids"));
    assert.ok(app <= 4);
    if (app === 4) throw Error("Offline");
    return Response.json({
      [app]: {
        success: true,
        data: {
          steam_appid: app,
          name: "Island",
          type: app === 2 ? "dlc" : "game",
          ratings: { pegi: { rating: app === 3 ? 3 : sample.ratings.minimum } },
          trailers: ["https://other.example/film"],
        },
      },
    });
  });
  const expected = {
    game: "https://store.steampowered.com/app/1/",
    film: "https://www.bbfc.co.uk/release/island-xyz",
  };
  for (const [kind, link] of Object.entries(expected)) {
    const requests = [];
    addMediaSources(profile, requests, kind, "Island");
    const hits = await requests[0][2];
    assert.deepEqual(
      hits.map((r) => r.url),
      [link],
    );
    assert.ok(!JSON.stringify(hits).includes("trailers"));
  }
});

test("file sources keep only validated identifiers or approved public shares", async (t) => {
  const item = (n, category, title, hash, path = "/details.php?id=") =>
    "<item><category>" +
    category +
    "</category><title>" +
    title +
    "</title><guid><![CDATA[https://files.example" +
    path +
    n +
    "]]></guid>" +
    '<description><![CDATA[<a href="magnet:?xt=urn:btih:' +
    hash +
    '&tr=ignored">download</a>Size: 12MB]]></description></item>';
  const token = "A".repeat(32);
  const calls = t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname === "t.me")
      return new Response(
        '<div data-post="web_one/1"><div class="tgme_widget_message_text">Island<br/><a href="https://pan.quark.cn/s/abc987">https://pan.quark.cn/s/abc987</a></div></div>',
      );
    assert.equal(url.pathname, "/rss.php");
    assert.equal(url.searchParams.get("terms"), "Island");
    return new Response(
      "<channel>" +
        [
          item(1, "Open", "Island", token),
          item(2, "Other", "Island", token),
          item(3, "Open", "Unrelated", token),
          item(4, "Open", "Island", "bad"),
          item(5, "Open", "Island", token, "/other?id="),
          item(6, "Open", "Island", token, "/details.php?id=11&path="),
        ].join("") +
        "</channel>",
    );
  });
  const requests = [];
  for (const kind of ["magnet", "drive"]) addFileSources(profile, requests, kind, "Island");
  const results = await Promise.all(requests.map((v) => v[2]));
  assert.deepEqual(results[0], [
    {
      title: "Island",
      infoHash: "0".repeat(40),
      size: "12MB",
      url: "https://files.example/details.php?id=1",
    },
  ]);
  assert.equal(results[1][0].drive, "quark");
  assert.equal(calls.mock.callCount(), 2);
});
