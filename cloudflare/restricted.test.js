import assert from "node:assert/strict";
import test from "node:test";
import { restrictedSearch as searchCatalog } from "./restricted.js";
import { catalogProfile } from "./catalog-profile.js";
import { buildSelections } from "../scripts/build_catalog_index.js";
import sample from "../testdata/catalog.example.json" with { type: "json" };
import worker from "./worker.js";

const profile = catalogProfile(JSON.stringify(sample));
const restrictedSearch = (kind, q) => searchCatalog(profile, kind, q);

test("catalog configuration requires a valid entry, filters and fixed HTTPS destinations", () => {
  assert.deepEqual(profile, sample);
  for (const raw of [undefined, "", "{}", "null", "["]) assert.equal(catalogProfile(raw), null);
  for (const edit of [
    (p) => (p.entry = "invalid/menu"),
    (p) => (p.title = []),
    (p) => (p.ratings.minimum = 0),
    (p) => (p.filters.film.filter = "invalid"),
    (p) => (p.sources.works.url = "http://works.example"),
    (p) => (p.sources.studio.url = "https://user:pass@studio.example"),
    (p) => (p.sites.image[0].url = "https://{q}.example/"),
    (p) => (p.sites.photo[0].url = "https://albums.example/q"),
    (p) => (p.subjects.image.topics = []),
    (p) => (p.picks.video = [["Only one label"]]),
    (p) => p.picks.game[0].push("https://bad.example"),
    (p) => (p.picks.extra = []),
    (p) => (p.picks.film = "query"),
    (p) => (p.creators = [["Name", "https://bad.example"]]),
  ]) {
    const copy = structuredClone(sample);
    edit(copy);
    assert.equal(catalogProfile(JSON.stringify(copy)), null);
  }
  const previous = structuredClone(sample);
  delete previous.picks;
  assert.deepEqual(catalogProfile(JSON.stringify(previous)), previous);
});

const html = (text) => new Response(text);
const worksPage = (q, works) =>
  html(
    '<script id="__NEXT_DATA__" type="application/json">' +
      JSON.stringify({ props: { pageProps: { q, works } } }) +
      "</script>",
  );
const decision = (rating, title, format) =>
  '<svg class="svg-sprite--rating_' +
  rating +
  ' age-rating-svg"></svg>' +
  '<h3 class="h2">' +
  title +
  "&nbsp;</h3><table><tr><td>Approved formats:</td><td>" +
  format +
  "</td></tr></table>";
const office = (...rows) =>
  html(decision("PG", "Featured", "DVD") + '<div data-listing="">' + rows.join("") + "</div></main>");

test("private categories stay out of public search, discovery and the offline catalog", async () => {
  for (const env of [{}, { DB: {} }]) {
    for (const path of ["/search", "/search/stream", "/search/status", "/search/check"]) {
      for (const input of [
        ...["video", "image", "photo", "doujin", "magnet", "drive"].map((kind) => ({ kind })),
        { kind: "film", grant: {} },
        { kind: "book", confirmed: true },
        { kind: "game", entry: sample.entry },
      ]) {
        const request = new Request("https://example.test" + path, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SourceScout": "web" },
          body: JSON.stringify({ ...input, q: "Private lookup", verify: true }),
        });
        assert.equal((await worker.fetch(request, env)).status, 400);
      }
    }
  }
  for (const path of ["/discover", "/health"]) {
    const response = await worker.fetch(new Request("https://example.test" + path), {});
    assert.doesNotMatch(await response.text(), /"video"|restricted|(?:works|studio|feed)\.example/i);
  }
});

test("bad categories, links, credentials and unbounded inputs never go upstream", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected request");
  });
  for (const kind of ["__proto__", "all", ["game"], null])
    assert.equal(await restrictedSearch(kind, "query"), undefined);
  for (const q of [
    " ",
    "?",
    "https://example.com/video",
    "example.net/foo",
    "magnet:?xt=xyz",
    "分享链接：pan.quark.cn/s/example",
    "private tg://resolve/test",
    "name\ud800",
    "example＠test.com",
    "key=value",
    "a".repeat(121),
    ["title"],
  ])
    for (const kind of ["video", "image", "photo", "doujin", "magnet", "drive"])
      assert.equal(await restrictedSearch(kind, q), undefined);
  assert.equal(fetch.mock.callCount(), 0);
});

test("look up a normalized code on two sources, combining only safe metadata and fixed-host links", async (t) => {
  const work = {
    work_id: "DEMO-013",
    prefix: "publisher",
    title: "Demo release",
    min_date: "2019-01-03",
    products: [{ content_type: "video", url: "https://evil.example/movie" }],
    actors: [{ image_url: "https://evil.example/image" }],
  };
  const upstream = t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname === "works.example") {
      return worksPage(url.searchParams.get("q"), [
        { ...work, work_id: "DEMO-0131" },
        { ...work, prefix: "../evil" },
        { ...work, products: [{ content_type: "book" }] },
        work,
        work,
      ]);
    }
    return Response.json({
      content_id: "demo00013",
      title: "English title",
      sample: "https://evil.example/trailer",
    });
  });
  for (const q of ["ＤＥＭＯ－０１３", "demo 013", "demo00013"]) {
    const result = await restrictedSearch("video", q);
    assert.deepEqual(result.items, [
      {
        title: "Demo release",
        code: "DEMO-013",
        year: "2019",
        links: [
          { source: "Works", url: "https://works.example/works/publisher:DEMO-013", rating: undefined },
          {
            source: "Releases",
            url: "https://releases.example/detail/id=demo00013/",
            rating: undefined,
          },
        ],
      },
    ]);
    assert.deepEqual(result.unavailable, []);
    assert.equal(result.failed, false);
  }
  assert.equal(upstream.mock.callCount(), 6);
  for (const {
    arguments: [url, options],
  } of upstream.mock.calls) {
    assert.ok(url.includes("DEMO-013"));
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    assert.deepEqual(Object.keys(options.headers), ["User-Agent"]);
  }
});

test("translated titles and classified editions stay in their own categories", async (t) => {
  const seen = [];
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    seen.push(url);
    const args = url.searchParams;
    if (url.hostname === "www.wikidata.org") {
      if (args.get("action") === "wbsearchentities")
        return Response.json({
          search: [
            { label: "Wrong", match: { text: "示例" }, description: "video game" },
            { label: "Example", match: { text: "示例" }, description: "2010 film" },
          ],
        });
      if (args.get("action") === "query")
        return Response.json({ query: { search: [{ title: "Q123" }, { title: "../bad" }] } });
      return Response.json({ entities: { Q123: { labels: { en: { value: "Example" } } } } });
    }
    if (url.hostname === "pegi.info")
      return html(
        '<article class="game"><img alt="age rating 12"><h3>Featured</h3></article>' +
          '<div class="results-count"><article class="game"><img alt="age rating 16"><h3>Other</h3></article>' +
          '<article class="game"><img alt="age rating 12"><h3>Demo &amp; Game</h3></article>',
      );
    if (url.hostname === "kodansha.us")
      return Response.json({
        success: true,
        data: [
          { name: "Demo Book", slug: "demo-book", age_rating: { rating: 12 } },
          { name: "Demo Book Junior", slug: "junior", age_rating: { rating: 16 } },
          { name: "Bad link", slug: "//other.test", age_rating: { rating: 12 } },
        ],
      });
    return office(
      decision("PG", "Example", "Blu-ray"),
      decision("RP", "Ignore", "DVD"),
      decision("R16", "Ignore", "DVD"),
      decision("PG", "Demo Book", "Book"),
      decision("PG", "Demo &amp; Game", "Games"),
      decision("PG", "Other", "Poster"),
    );
  });
  for (const [kind, q, title, source, rating] of [
    ["film", "示例", "Example", "Wikidata", "PG"],
    ["book", "Demo Book", "Demo Book", "Kodansha", "12+"],
    ["game", "Demo & Game", "Demo & Game", "PEGI", "PEGI 12"],
  ]) {
    const result = await restrictedSearch(kind, q);
    assert.deepEqual(
      result.items.map((v) => v.title),
      [title],
    );
    assert.deepEqual(
      result.items[0].links.map((v) => [v.source, v.rating]),
      [
        ["NZ Classification Office", "PG"],
        [source, rating],
      ],
    );
  }
  const requests = seen.filter((u) => u.hostname === "www.classificationoffice.govt.nz");
  assert.deepEqual(
    requests.map((u) => u.searchParams.get("medium")),
    [null, "9", "5"],
  );
  assert.equal(requests[0].searchParams.get("search"), "Example");
  assert.equal(seen.find((u) => u.hostname === "pegi.info").search, "?age%5B0%5D=12&q=Demo%20%26%20Game");
  const filters = seen.find((u) => u.searchParams.has("srsearch")).searchParams.get("srsearch");
  assert.match(filters, /P2629=Q10001/);
  assert.doesNotMatch(filters, /P136/);
});

test("Wikidata game results and fallback links retain the configured game classification filter", async (t) => {
  let expected;
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname !== "www.wikidata.org") return new Response(null, { status: 503 });
    if (url.searchParams.has("srsearch")) {
      expected = url.searchParams.get("srsearch");
      if (expected.includes("Offline")) throw Error("provider unavailable");
      return Response.json({ query: { search: [{ title: "Q10" }, { title: "Q11" }] } });
    }
    return Response.json({
      entities: {
        Q10: { labels: { en: { value: "Demo Game" } } },
        Q11: { labels: { en: { value: "Unrelated game" } } },
      },
    });
  });
  const game = await restrictedSearch("game", "Demo Game");
  assert.equal(expected, 'haswbstatement:P31=Q7889 haswbstatement:P908=Q10002 "Demo Game"');
  assert.deepEqual(
    game.items.map((v) => v.title),
    ["Demo Game"],
  );
  assert.equal(game.items[0].links[0].rating, "PEGI 12");
  const offline = await restrictedSearch("game", "Offline");
  assert.equal(offline.failed, true);
  const fallback = offline.unavailable.find((v) => v.source === "Wikidata");
  assert.equal(new URL(fallback.url).searchParams.get("search"), expected);
});

test("one failed source preserves results, total failure is distinct from an empty search", async (t) => {
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname === "works.example") return new Response(null, { status: 403 });
    if (url.hostname === "www.wikidata.org") {
      if (url.searchParams.has("srsearch")) return Response.json({ query: { search: [{ title: "Q7" }] } });
      return Response.json({ entities: { Q7: { labels: { mul: { value: "Example Title" } } } } });
    }
    if (url.hostname === "releases.example") throw Error("private provider error");
    if (url.hostname === "pegi.info") return html('<div class="results-count">No results</div>');
    return office();
  });
  const partial = await restrictedSearch("video", "Example Title");
  assert.equal(partial.items[0].links[0].url, "https://www.wikidata.org/wiki/Q7");
  assert.equal(partial.unavailable[0].error, "HTTP 403");
  assert.equal(partial.failed, false);
  const down = await restrictedSearch("video", "DEMO-404");
  assert.equal(down.failed, true);
  assert.doesNotMatch(JSON.stringify(down), /private provider error/);
  assert.deepEqual(await restrictedSearch("game", "Unknown"), { items: [], unavailable: [], failed: false });
});

test("image and photo searches use separate subjects, excluding attachments and unrelated files", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (raw) => {
    if (new URL(raw).hostname === "commons.wikimedia.org")
      return Response.json({
        query: {
          search: [
            { ns: 6, pageid: 24, title: "File:Summer_art.png", thumb: "https://evil.example/thumb" },
            { ns: 6, pageid: 25, title: "File:Summer art.exe" },
            { ns: 0, pageid: 26, title: "File:Summer page.png" },
            { ns: 6, pageid: "../27", title: "File:Summer cover.jpg" },
            { ns: 6, pageid: 28, title: "File:Other.jpg" },
          ],
        },
      });
    return Response.json({
      response: {
        docs: [
          { mediatype: "image", identifier: "summer-art", title: "Summer art", year: 2020 },
          { mediatype: "texts", identifier: "album", title: "Album", creator: ["Summer"] },
          { mediatype: "image", identifier: "../wrong", title: "Summer print" },
          { mediatype: "audio", identifier: "audio", title: "Summer track" },
        ],
      },
    });
  });
  for (const kind of ["image", "photo"]) {
    const result = await restrictedSearch(kind, "Summer");
    assert.deepEqual(
      result.items.map((i) => i.title),
      ["Summer art", "Album"],
    );
    assert.equal(result.items[0].links.length, 2);
    assert.equal(result.items[1].author, "Summer");
    assert.doesNotMatch(JSON.stringify(result), /evil\.example|thumb|\.exe|\.jpg|\.png/);
    const [commons, archive] = fetch.mock.calls.slice(-2).map((c) => new URL(c.arguments[0]));
    assert.equal(commons.searchParams.get("srnamespace"), "6");
    assert.ok(
      commons.searchParams.get("srsearch").includes(kind === "image" ? "Illustrations" : "Photography"),
    );
    assert.ok(
      archive.searchParams
        .get("q")
        .includes(kind === "image" ? 'subject:"illustration"' : 'subject:"photography"'),
    );
    assert.equal(new URL(result.sites[0].url).searchParams.get("type"), kind);
    assert.equal(result.sites[1].source, kind === "image" ? "Artwork" : "Films");
  }
  assert.equal(fetch.mock.callCount(), 4);
});

test("doujin title and artist matches never include the empty-page recommendation carousel", async (t) => {
  const card = (title, author, host = "comics.example") =>
    '<div class="product-layout has-extra-button"><span>Artist:</span> <span><a href="/artist">' +
    author +
    '</a></span><div class="name "><a href="https://' +
    host +
    '/album_1?search=tracking">' +
    title +
    "</a></div></div>";
  let empty = false;
  t.mock.method(globalThis, "fetch", async () =>
    html(
      '<div class="main-products-wrapper">' +
        (empty
          ? "<p>No result found - but we though you might like.</p>"
          : '<div class="products-filter"></div>') +
        card("Demo &amp; Design", "Summer") +
        card("Other", "Guest") +
        card("Summer", "Guest", "comics.example.evil.example") +
        "</div>",
    ),
  );
  const result = await restrictedSearch("doujin", "Summer");
  assert.deepEqual(
    result.items.map((i) => [i.title, i.author]),
    [["Demo & Design", "Summer"]],
  );
  assert.equal(result.items[0].links[0].url, "https://comics.example/album_1");
  assert.deepEqual(
    result.sites.map((s) => s.source),
    ["Books", "Creators", "Press"],
  );
  empty = true;
  const none = await restrictedSearch("doujin", "Summer");
  assert.equal(none.failed, false);
  assert.deepEqual(none.items, []);
  assert.equal(none.sites.length, 3);
});

test("video results accept only matching studio records and keep click-through searches separate", async (t) => {
  const studio = { id: 123, name: "Demo Studio" };
  const clip = {
    id: 456,
    title: "Sample",
    studio,
    link: "/studio/123/456/sample",
    thumb: "https://evil.example",
    description: "private preview",
  };
  const page = {
    success: true,
    data: {
      clips: [
        clip,
        { ...clip, link: "/studio/123/567/other" },
        { ...clip, link: "https://evil.example" },
        { ...clip, studio: { id: 123, name: "Other" }, title: "Recommended only" },
      ],
    },
  };
  const state = { state: { loaderData: { "routes/($lang).clips.search.$": page } } };
  const fetch = t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname === "works.example") return worksPage("Demo Studio", []);
    if (url.hostname === "www.wikidata.org") return Response.json({ query: { search: [] } });
    return html("<script>window.__remixContext = " + JSON.stringify(state) + ";</script>");
  });
  const result = await restrictedSearch("video", "Demo Studio");
  assert.deepEqual(
    result.items.map((v) => v.title),
    ["Sample"],
  );
  assert.equal(result.items[0].links[0].url, "https://studio.example/studio/123/456/sample");
  assert.doesNotMatch(JSON.stringify(result), /evil\.example|thumb|private preview/);
  assert.deepEqual(
    result.sites.map((s) => s.source),
    ["Films", "Movies"],
  );
  assert.equal(fetch.mock.callCount(), 3);
  assert.ok(
    fetch.mock.calls.some((call) => call.arguments[0].endsWith("/clips/search/search/Demo%20Studio")),
  );
});

test("magnet search never fetches an enclosure and keeps only validated info hashes", async (t) => {
  const uid = "0123456789ABCDEF0123456789ABCDEF01234567";
  const entry = (id, hash, title = "Studio 10", domain = "feed.example") =>
    "<item><title>" +
    title +
    '</title><guid isPermaLink="true">https://' +
    domain +
    "/view/" +
    id +
    "</guid><link>https://evil.example/file.torrent</link><nyaa:infoHash>" +
    hash +
    "</nyaa:infoHash><nyaa:size>2.4 GiB</nyaa:size><description>magnet:?xt=unsafe</description></item>";
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    html(
      "<rss><channel>" +
        entry(1, uid) +
        entry(2, uid.toLowerCase()) +
        entry(3, uid + "x") +
        entry(4, "a".repeat(40), "Unrelated") +
        entry(5, "b".repeat(40), "Studio 10", "evil.example") +
        entry(6, "c".repeat(40)) +
        "</channel></rss>",
    ),
  );
  const r = await restrictedSearch("magnet", "Studio 10");
  assert.deepEqual(
    r.items.map((i) => i.infoHash),
    [uid.toLowerCase(), "c".repeat(40)],
  );
  assert.equal(r.items[0].size, "2.4 GiB");
  assert.equal(r.items[0].links.length, 1);
  assert.equal(r.items[0].links[0].url, "https://feed.example/view/1");
  assert.doesNotMatch(JSON.stringify(r), /evil|magnet:|torrent/);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(new URL(url).searchParams.get("page"), "rss");
  assert.equal(options.cache, "no-store");
});

test("cloud drive searches restrict channels, match each title and deduplicate sanitized shares", async (t) => {
  const message = (channel, title, url) =>
    '<div data-post="' +
    channel +
    '/12"><div class="tgme_widget_message_text js-message_text">' +
    title +
    '<br/><a href="' +
    url +
    '">link</a></div></div>';
  const fetch = t.mock.method(globalThis, "fetch", async (raw) => {
    const channel = new URL(raw).pathname.split("/").pop();
    if (channel === "vip115hot") return new Response(null, { status: 429 });
    return html(
      message(channel, "资源名称：Demo movie 密码: secret", "https://pan.quark.cn/s/demo001?tracking=foo") +
        message(
          channel,
          "Demo Movie",
          "https://pan.baidu.com/s/demo002" + (channel === "yunpanx" ? "" : "?pwd=abc"),
        ) +
        message(channel, "Demo fake", "https://pan.quark.cn.evil.example/s/demo") +
        message(channel, "Off topic", "https://pan.quark.cn/s/other") +
        message("spoof", "Demo invalid", "https://pan.quark.cn/s/other"),
    );
  });
  const result = await restrictedSearch("drive", "Demo");
  assert.equal(result.failed, false);
  assert.equal(result.unavailable[0].error, "HTTP 429");
  assert.deepEqual(
    result.items.map((i) => i.title.toLowerCase()),
    ["demo movie"],
  );
  assert.deepEqual(result.items[0].links.map((l) => l.drive).sort(), ["baidu", "quark"]);
  assert.equal(
    result.items[0].links.find((l) => l.drive === "baidu").url,
    "https://pan.baidu.com/s/demo002?pwd=abc",
  );
  assert.doesNotMatch(JSON.stringify(result), /tracking|other|evil|invalid/);
  for (const {
    arguments: [raw, options],
  } of fetch.mock.calls) {
    const url = new URL(raw);
    assert.equal(url.hostname, "t.me");
    assert.equal(url.searchParams.get("q"), "Demo");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "manual");
    assert.deepEqual(Object.keys(options.headers), ["User-Agent"]);
  }
});

test("translated visual topics keep the original phrase on outbound searches and leave names alone", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    requests.push(url);
    if (url.hostname === "commons.wikimedia.org")
      return Response.json({ query: { search: [{ ns: 6, pageid: 12, title: "File:Summer sample.jpg" }] } });
    return Response.json({
      response: { docs: [{ mediatype: "texts", identifier: "book-1", title: "夏日相册" }] },
    });
  });
  const result = await restrictedSearch("photo", "夏日");
  assert.equal(result.items.length, 2);
  assert.ok(requests[0].searchParams.get("srsearch").includes('intitle:"summer"'));
  assert.ok(requests[1].searchParams.get("q").includes('title:"夏日" OR creator:"夏日"'));
  assert.ok(requests[1].searchParams.get("q").includes('title:"summer" OR creator:"summer"'));
  assert.equal(new URL(result.sites[0].url).searchParams.get("q"), "夏日");
  const name = await restrictedSearch("photo", "夏日美术馆");
  assert.equal(name.items.length, 0);
  assert.ok(requests[2].searchParams.get("srsearch").includes('intitle:"夏日美术馆"'));
  assert.doesNotMatch(requests[3].searchParams.get("q"), /summer/i);
});

const credited = {
  title: "Catalog match",
  prefix: "",
  work_id: "DEMO-023",
  actors: [{ name: sample.picks.video[0][2] }],
  products: [{ content_type: "video" }],
};
const creditPage = (name, works) =>
  html(
    '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps: { name, works } } }) + "</script>",
  );

test("localized creator names select only exact credits and support unprefixed work paths", async (t) => {
  const terms = sample.picks.video[0];
  let queries = 0;
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname !== "works.example") return new Response(null, { status: 503 });
    queries++;
    if (decodeURIComponent(url.pathname) !== "/talents/" + terms[2]) return worksPage("", []);
    return creditPage(terms[2], [
      credited,
      { ...credited, prefix: "label", work_id: "DEMO-024" },
      { ...credited, work_id: "DEMO-025", actors: [{ name: terms[2] + " II" }] },
      { ...credited, work_id: "DEMO-026", products: [{ content_type: "book" }] },
      { ...credited, work_id: "DEMO-027", prefix: null },
      { ...credited, work_id: "DEMO-028", prefix: "/unsafe" },
      { ...credited, work_id: "../bad" },
    ]);
  });
  for (const term of [...terms, "STUDIO   ALPHA", "Ｓｔｕｄｉｏ Ａｌｐｈａ"]) {
    const found = await restrictedSearch("video", term);
    assert.deepEqual(
      found.items.map((i) => i.links[0].url),
      ["https://works.example/works/DEMO-023", "https://works.example/works/label:DEMO-024"],
    );
  }
  assert.equal(queries, terms.length + 2);
  const custom = { ...profile, creators: [[terms[2], "Alternate credit"]] };
  const alternate = await searchCatalog(custom, "video", "Alternate credit");
  assert.equal(alternate.items[0].code, credited.work_id);
  assert.equal(queries, terms.length + 3);
});

test("an empty title search can resolve one exact multilingual credit without guessing", async (t) => {
  const query = "小林光";
  const label = sample.picks.video[0][2];
  let candidates = [{ label, match: { text: query }, description: "日本の俳優" }];
  let credits = 0;
  t.mock.method(globalThis, "fetch", async (raw) => {
    const url = new URL(raw);
    if (url.hostname === "www.wikidata.org") {
      if (url.searchParams.get("action") === "wbsearchentities") return Response.json({ search: candidates });
      return Response.json({ query: { search: [] } });
    }
    if (url.hostname !== "works.example") return new Response(null, { status: 503 });
    if (url.pathname.startsWith("/talents/")) {
      credits++;
      return creditPage(label, [credited]);
    }
    return worksPage(query, []);
  });
  assert.equal((await restrictedSearch("video", query)).items[0].code, credited.work_id);
  const [person] = candidates;
  for (const rows of [
    [person, person],
    [{ ...person, match: { text: query + "二" } }],
    [{ ...person, description: "映画" }],
    [{ ...person, label: "../../escape" }],
  ]) {
    candidates = rows;
    assert.deepEqual((await restrictedSearch("video", query)).items, []);
  }
  assert.equal(credits, 1);
});

test("index entries only cover exact configured terms and never supersede live results", async (t) => {
  const first = sample.picks.video[0];
  const key = first[2];
  const record = {
    title: "Selected work",
    code: "EX-12",
    links: [{ source: "Works", url: "https://works.example/works/EX-12" }],
  };
  const rows = [
    { ...record, ignored: "private field" },
    ...[
      "javascript:alert(1)",
      "https://other.example/item",
      "https://user@works.example/x",
      "http://works.example/x",
      "/bad",
    ].map((url) => ({ ...record, links: [{ source: "Works", url }] })),
  ];
  const env = { CATALOG_INDEX_VIDEO: JSON.stringify({ [key]: rows }) };
  let available = false;
  t.mock.method(globalThis, "fetch", async (raw) => {
    if (available && new URL(raw).hostname === "works.example") return creditPage(key, [credited]);
    return new Response(null, { status: 503 });
  });
  for (const term of first) {
    const found = await searchCatalog(profile, "video", term, env);
    assert.equal(found.indexed, true);
    assert.equal(found.failed, false);
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].code, record.code);
    assert.doesNotMatch(JSON.stringify(found.items), /private field|other\.example|javascript:/);
  }
  assert.equal((await searchCatalog(profile, "book", first[0], env)).items.length, 0);
  assert.equal((await searchCatalog(profile, "video", first[0] + "乙", env)).items.length, 0);
  assert.equal(
    (await searchCatalog(profile, "video", first[0], { CATALOG_INDEX_VIDEO: "{" })).items.length,
    0,
  );
  available = true;
  const result = await searchCatalog(profile, "video", first[0], env);
  assert.equal(result.indexed, undefined);
  assert.equal(result.items[0].code, credited.work_id);
});

test("catalog selection builder validates every pick and bounds each binding", () => {
  const picks = { image: sample.picks.image };
  const config = { ...profile, picks };
  const books = Object.fromEntries(
    picks.image.map(([, en]) => [
      en,
      Array.from({ length: 5 }, (_, i) => ({
        title: en + i + "插画".repeat(100),
        links: [{ source: "Commons", url: "https://commons.wikimedia.org/wiki/Example" }],
      })),
    ]),
  );
  const result = buildSelections(config, { image: books });
  assert.ok(Buffer.byteLength(result.CATALOG_INDEX_IMAGE) <= 4800);
  assert.ok(Object.values(JSON.parse(result.CATALOG_INDEX_IMAGE)).every((rows) => rows.length > 0));
  assert.throws(() => buildSelections(config, { image: {} }), /No usable result/);
});
