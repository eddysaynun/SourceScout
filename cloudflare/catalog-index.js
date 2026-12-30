// Read-only selections from the configured catalog, prepared independently of
// user requests. Never return a different pick when a free-text query misses.
import { share } from "./common.js";
import { text } from "./restricted-catalogs.js";

const hosts = {
  video: ["www.wikidata.org"],
  image: ["commons.wikimedia.org", "archive.org"],
  photo: ["commons.wikimedia.org", "archive.org"],
  game: ["www.classificationoffice.govt.nz", "www.wikidata.org", "pegi.info"],
  book: ["www.classificationoffice.govt.nz", "kodansha.us"],
  film: ["www.classificationoffice.govt.nz", "www.wikidata.org"],
};
const providers = { video: ["works", "release", "studio"], doujin: ["books"], magnet: ["feed"] };

function indexedLink(link, kind, allowed) {
  if (!text(link?.source) || typeof link.url !== "string" || !URL.canParse(link.url)) return;
  const url = new URL(link.url);
  if (url.protocol !== "https:" || url.port || url.username || url.password) return;
  if (kind === "drive") {
    const drive = share(link.url);
    if (drive && drive.type === link.drive)
      return { source: text(link.source), url: drive.url, drive: drive.type };
  } else if (allowed.has(url.hostname)) {
    return { source: text(link.source), url: url.href, rating: text(link.rating) || undefined };
  }
}

export function indexedPicks(env, profile, kind, pick) {
  const raw = env["CATALOG_INDEX_" + kind.toUpperCase()];
  if (!raw) return [];
  let rows;
  try {
    rows = JSON.parse(raw)[pick[2] || pick[1]];
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const allowed = new Set(hosts[kind]);
  for (const provider of providers[kind] || []) allowed.add(new URL(profile.sources[provider].url).hostname);
  const items = [];
  for (const row of rows.slice(0, 6)) {
    const title = text(row?.title);
    if (!title || !Array.isArray(row.links)) continue;
    const links = row.links.map((v) => indexedLink(v, kind, allowed)).filter(Boolean);
    if (!links.length) continue;
    const item = { title, links };
    for (const key of ["year", "code", "author", "size"]) if (text(row[key])) item[key] = text(row[key]);
    if (kind === "magnet" && /^[a-f0-9]{40}$/.test(row.infoHash)) item.infoHash = row.infoHash;
    items.push(item);
  }
  return items;
}
