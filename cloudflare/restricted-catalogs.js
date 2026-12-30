// Text metadata only. All requests use fixed destinations, without user cookies,
// share checks, automatic redirects or writes to the public search database.
import { download, norm } from "./common.js";
import { parseFeed } from "./feeds.js";

export const read = (url, ms = 5500) =>
  download(url, { cache: "no-store", signal: AbortSignal.timeout(ms) }, 3_000_000);
export const text = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, 320) : "");
export const year = (s) => text(s).match(/\b(?:19|20)\d\d\b/)?.[0];
const entities = { amp: "&", quot: '"', apos: "'", nbsp: " ", lt: "<", gt: ">" };
export function plain(s) {
  return text(
    s
      ?.replace(/<[^>]*>/g, " ")
      .replace(/&(amp|quot|apos|nbsp|lt|gt|#\d{1,6});/g, (_, key) =>
        key.startsWith("#") ? String.fromCodePoint(Number(key.slice(1))) : entities[key],
      ),
  );
}

// Providers can insert unrelated recommendations into their normal response,
// even on empty searches. Require a title, creator or code match locally.
function matches(query, ...fields) {
  const target = fields.map(norm).join(" ");
  return target.includes(norm(query)) || query.split(/\s+/).every((word) => target.includes(norm(word)));
}

async function clips(origin, url, q) {
  const html = await read(url);
  const json = html.match(/window\.__remixContext\s*=\s*([\s\S]*?);\s*<\/script>/)?.[1];
  const page = JSON.parse(json).state.loaderData["routes/($lang).clips.search.$"];
  if (!page?.success || !Array.isArray(page.data?.clips)) throw Error("Missing clips");
  const rows = [];
  for (const clip of page.data.clips) {
    const title = text(clip?.title);
    const author = text(clip?.studio?.name);
    const link = text(clip?.link);
    const id = link.match(/^\/studio\/(\d+)\/(\d+)\/[\w-]+$/);
    if (!title || !id || id[1] !== String(clip.studio?.id) || id[2] !== String(clip.id)) continue;
    if (matches(q, title, author)) rows.push({ title, author, url: origin + link });
  }
  return rows;
}

async function doujin(origin, url, q) {
  const listing = (await read(url)).split('class="main-products-wrapper">')[1];
  if (!listing) throw Error("Missing book search");
  if (/^\s*<p>\s*No result found/i.test(listing)) return [];
  if (!listing.includes('class="products-filter"')) throw Error("Missing book filter");
  const rows = [];
  for (const block of listing.split('class="product-layout ').slice(1)) {
    const item = block.match(/<div class="name\s*">\s*<a href="([^"]+)"[^>]*>([^<]+)<\/a>/);
    if (!item || !item[1].startsWith(origin + "/")) continue;
    const slug = item[1].slice(origin.length + 1).split("?")[0];
    if (!/^[\w-]+$/.test(slug)) continue;
    const title = plain(item[2]);
    const author = plain(block.match(/Artist:<\/span>\s*<span><a[^>]*>([^<]+)<\/a>/)?.[1]);
    if (title && matches(q, title, author)) rows.push({ title, author, url: origin + "/" + slug });
  }
  return rows;
}

const commons = "https://commons.wikimedia.org";
// Use an English catalog term only for these complete, reviewed topic names.
// Do not translate a person's name, a work title or the user's site shortcuts.
const topics = new Map([
  ["插画", "illustration"],
  ["插畫", "illustration"],
  ["素描", "drawing"],
  ["绘画", "painting"],
  ["油画", "oil painting"],
  ["海报", "poster"],
  ["艺术", "art"],
  ["艺术照", "art photography"],
  ["摄影", "photography"],
  ["写真", "photography"],
  ["肖像", "portrait"],
  ["人像", "portrait"],
  ["复古", "vintage"],
  ["復古", "vintage"],
  ["黑白", "black and white"],
  ["街拍", "street"],
  ["户外", "outdoor"],
  ["海滩", "beach"],
  ["沙滩", "beach"],
  ["夏日", "summer"],
  ["夏天", "summer"],
  ["泳装", "swimsuit"],
  ["和服", "kimono"],
  ["艺术摄影", "art photography"],
]);

async function images(search, q) {
  const params = new URLSearchParams({
    action: "query",
    list: "search",
    srnamespace: "6",
    srsearch: search,
    srlimit: "18",
    srprop: "",
    format: "json",
  });
  const data = JSON.parse(await read(commons + "/w/api.php?" + params));
  const rows = [];
  for (const file of data.query.search) {
    if (file?.ns !== 6 || !Number.isSafeInteger(file.pageid) || file.pageid <= 0) continue;
    const name = text(file.title).match(/^File:(.+)\.(?:jpe?g|png|webp|tiff?|gif)$/i);
    if (!name || !matches(q, name[1])) continue;
    rows.push({
      title: name[1].replaceAll("_", " "),
      url: commons + "/wiki/Special:Redirect/page/" + file.pageid,
    });
  }
  return rows;
}

const archive = "https://archive.org";
async function archiveImages(query, terms) {
  const params = new URLSearchParams({ q: query, rows: "16", output: "json" });
  for (const key of ["identifier", "title", "creator", "year", "mediatype"]) params.append("fl[]", key);
  const data = JSON.parse(await read(archive + "/advancedsearch.php?" + params));
  const rows = [];
  for (const doc of data.response.docs) {
    if (
      !["image", "texts"].includes(doc?.mediatype) ||
      !/^[a-zA-Z0-9_][\w.-]{0,160}$/.test(text(doc.identifier))
    )
      continue;
    const title = text(doc.title);
    const author = text(Array.isArray(doc.creator) ? doc.creator[0] : doc.creator);
    if (title && terms.some((term) => matches(term, title, author)))
      rows.push({
        title,
        author,
        year: year(String(doc.year)),
        url: archive + "/details/" + text(doc.identifier),
      });
  }
  return rows;
}

// Take the hash and detail page only. Never use a torrent enclosure URL,
// download a torrent, preserve trackers or execute a magnet from the feed.
async function magnets(origin, url, q) {
  const rss = await read(url);
  if (!rss.includes("<channel>") || !rss.includes("</channel>")) throw Error("Missing feed");
  const rows = [];
  for (const match of rss.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = match[1];
    const page = body.match(/<guid[^>]*>([^<]+)<\/guid>/)?.[1];
    if (!page?.startsWith(origin + "/view/") || !/^\d{1,16}$/.test(page.slice(origin.length + 6))) continue;
    const hash = body.match(/<nyaa:infoHash>([a-f\d]{40})<\/nyaa:infoHash>/i)?.[1];
    const title = plain(body.match(/<title>([^<]+)<\/title>/)?.[1]);
    if (!hash || !title || !matches(q, title)) continue;
    const size = body.match(/<nyaa:size>(\d+(?:\.\d+)? [KMGT]?i?B)<\/nyaa:size>/)?.[1];
    rows.push({ title, infoHash: hash.toLowerCase(), size, url: page });
  }
  return rows;
}

// Reuse only the public link parser, never the ingestion/scheduling path.
async function driveShares(url, channel, q) {
  const html = await read(url);
  const { items, ids } = parseFeed("film", channel, html);
  if (!ids.length && !html.includes("tgme_channel_info")) throw Error("Missing channel");
  const rows = [];
  for (const item of items) {
    const title = text(
      item.title
        .split(/https?:\/\/|(?:提取码|访问码|密码)\s*[：:]/i)[0]
        .replace(/^[\p{Extended_Pictographic}\uFE0F\s]*(?:资源名称|影片名称|片名|名称|书名)\s*[：:]/u, ""),
    );
    if (title && matches(q, title)) rows.push({ title, url: item.url, drive: item.type });
  }
  return rows;
}

// Site shortcuts are separate from fetched records. Only the matching query
// is interpolated into each configured HTTPS link, after explicit submission.
export function addCatalogs(profile, sources, kind, q, code) {
  const term = encodeURIComponent(q);
  const { studio, books, feed } = profile.sources;
  if (kind === "video" && !code) {
    const url = studio.url + "/clips/search/search/" + term;
    sources.push([studio.name, url, clips(studio.url, url, q)]);
  }
  if (kind === "doujin") {
    const url = books.url + "/index.php?route=product/search&search=" + term;
    sources.push([books.name, url, doujin(books.url, url, q)]);
  }
  if (kind === "image" || kind === "photo") {
    const terms = [q.replace(/[^\p{L}\p{N}]+/gu, " ").trim()];
    if (topics.has(q)) terms.push(topics.get(q));
    const name = terms.at(-1);
    const { category, topics: subjectsForKind } = profile.subjects[kind];
    const search = 'deepcat:"' + category + '" filetype:bitmap intitle:"' + name + '"';
    const url = commons + "/wiki/Special:Search?" + new URLSearchParams({ search, ns6: "1" });
    sources.push(["Wikimedia Commons", url, images(search, name)]);
    const subjects = subjectsForKind.map((topic) => 'subject:"' + topic + '"').join(" OR ");
    const names = terms.map((term) => 'title:"' + term + '" OR creator:"' + term + '"').join(" OR ");
    const query = "(mediatype:image OR mediatype:texts) AND (" + subjects + ") AND (" + names + ")";
    sources.push([
      "Internet Archive",
      archive + "/search?" + new URLSearchParams({ query }),
      archiveImages(query, terms),
    ]);
  }
  if (kind === "magnet") {
    const params = new URLSearchParams({ c: "0_0", f: "0", q });
    const url = feed.url + "/?" + params;
    sources.push([feed.name, url, magnets(feed.url, feed.url + "/?page=rss&" + params, q)]);
  }
  if (kind === "drive") {
    for (const channel of ["vip115hot", "yunpanx", "quarkfree", "tgsearchers7", "qukanmovie", "BooksRealm"]) {
      const url = "https://t.me/s/" + channel + "?q=" + term;
      sources.push([channel, url, driveShares(url, channel, q)]);
    }
  }
  return (profile.sites[kind] || []).map(({ source, url }) => ({
    source,
    url: url.replace("{q}", encodeURIComponent(code || q)),
  }));
}
