// Only read the result list. Build links from validated identifiers and
// configured origins, never from arbitrary HTML or media attributes.
import { addMediaSources } from "./catalog-media.js";
import { addFileSources } from "./catalog-files.js";
import { addVideoSources } from "./catalog-video.js";
import { dvdCode, videoTerms, visualTerms } from "./catalog-terms.js";
import { matches, matchesVisual, plain, read, text, year } from "./restricted-catalogs.js";

const museum = "https://openaccess-api.clevelandart.org/api/artworks?";
const collection = "https://www.clevelandart.org/art/";
const artwork = new Set(["Drawing", "Painting", "Print", "Bound Volume", "Portfolio", "Mixed Media"]);

export function museumRows(records, kind, terms, focus, indexing = false) {
  const rows = [];
  for (const record of records) {
    if (kind === "photo" ? record?.type !== "Photograph" : !artwork.has(record?.type)) continue;
    const id = record.accession_number;
    const title = text(record.title);
    if (!title || typeof id !== "string" || !/^[a-z0-9][\w.-]{1,63}$/i.test(id)) continue;
    if (!focus.some((s) => matchesVisual(s, title))) continue;
    const author = text(record.creators?.[0]?.description).split(" (")[0];
    const medium = kind === "photo" ? "photograph photography" : text(record.type);
    if (!terms.some((q) => matchesVisual(q, title, author, medium, text(record.technique)))) continue;
    rows.push({
      title,
      author,
      year: year(record.creation_date),
      url: collection + id,
      ...(indexing && { tags: [medium, text(record.technique)] }),
    });
  }
  return rows;
}

async function museumSearch(kind, terms, focus) {
  const q = terms.at(-1);
  const params = new URLSearchParams({
    q: focus.some((s) => matchesVisual(s, q)) ? q : focus[0] + " " + q,
    limit: "80",
    fields: "accession_number,title,type,creation_date,creators,technique",
  });
  if (kind === "photo") params.set("type", "Photograph");
  const data = JSON.parse(await read(museum + params, 4300));
  if (!Array.isArray(data.data)) throw Error("Unexpected collection");
  return museumRows(data.data, kind, terms, focus);
}

function listingRows(html, base) {
  const rows = [];
  for (const part of html.split('<div class="item">').slice(1)) {
    const card = part.split("</a>")[0];
    const id = card.match(/<a\s+href="\/v\/([a-zA-Z0-9]{3,24})"\s+class="box"/)?.[1];
    const info = card.match(/class="video-title">\s*<strong>([^<]+)<\/strong>([\s\S]*?)<\/div>/);
    if (!id || !info) continue;
    const code = plain(info[1]);
    const title = plain(info[2]);
    const date = card.match(/class="meta">\s*(\d{4})\b/)?.[1];
    rows.push({ code, title, year: date, url: base + "/v/" + id });
  }
  return rows;
}

function cardRows(html, base) {
  const rows = [];
  for (const part of html.split('<div class="card-body d-flex flex-column">').slice(1)) {
    const card = part.split("<!-- card-body -->")[0];
    const links = [...card.matchAll(/<a\s+href="([^"]+)"[^>]*class="cut-text"[^>]*>([\s\S]*?)<\/a>/g)];
    if (links.length !== 2) continue;
    const code = plain(links[0][2]);
    const url = base + "/movies/" + code.toLowerCase() + "/";
    if (!links.every((link) => link[1] === url)) continue;
    rows.push({ code, title: plain(links[1][2]), url });
  }
  return rows;
}

function screenRows(html, base) {
  const rows = [];
  for (const [, href, body] of html.matchAll(/<a\b[^>]*?\shref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const path = href.startsWith(base + "/") ? href.slice(base.length) : href;
    const code = path.match(/^\/videos\/([a-z0-9]+-[a-z0-9-]+)\/$/i)?.[1];
    const title = plain(body);
    if (
      !code ||
      title.slice(0, code.length).toLowerCase() !== code.toLowerCase() ||
      /^[a-z0-9-]/i.test(title.slice(code.length))
    )
      continue;
    rows.push({ code: code.toUpperCase(), title, url: base + path });
  }
  return rows;
}

const parsers = { cards: cardRows, list: listingRows, screen: screenRows };
async function videos(key, base, url, code, names) {
  const html = await read(url, 4000);
  if (/<title>\s*(Just a moment|Access denied|Attention Required)/i.test(html)) throw Error("Unavailable");
  return parsers[key](html, base).filter(
    (row) =>
      /^[a-z0-9][\w-]{1,40}$/i.test(row.code) &&
      row.title &&
      (code
        ? (dvdCode(row.code) || row.code.toUpperCase()) === code
        : names.some((q) => matches(q, row.title, row.code))),
  );
}

export function addPartnerSources(profile, sources, sites, kind, q, code) {
  const rules = profile.rules;
  if (!rules) return;
  if (rules.sources) {
    addMediaSources(profile, sources, kind, q);
    addFileSources(profile, sources, kind, q);
  }
  if (kind === "photo" || kind === "image") {
    const terms = visualTerms(q, rules);
    const url = collection + "collection/search?" + new URLSearchParams({ search: terms.at(-1) });
    sources.push(["Cleveland Museum of Art", url, museumSearch(kind, terms, rules.focus)]);
  }
  if (kind !== "video") return;
  const creator = videoTerms(profile, q);
  const names = creator?.names || [q];
  for (const [key, { name, url: base }] of Object.entries(rules.providers)) {
    const term = code || (key === "list" ? creator?.native : creator?.english) || q;
    const value = encodeURIComponent(term);
    const url =
      key === "cards"
        ? base + "/?s=" + value
        : key === "list"
          ? base + "/search?q=" + value + "&f=all"
          : base + "/search/" + encodeURIComponent(code?.toLowerCase() || term) + "/";
    if (key === "screen") {
      sites.push({ source: name, url });
      if (rules.sources?.indexedScreen) continue;
    }
    sources.push([name, url, videos(key, base, url, code, names)]);
  }
  if (rules.sources) addVideoSources(profile, sources, q, code);
}
