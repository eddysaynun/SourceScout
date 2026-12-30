// Read-only selections from the configured catalog, prepared independently of
// user requests. Never return a different pick when a free-text query misses.
import { share, norm } from "./common.js";
import { videoTerms, dvdCode, visualTerms, visualWordMatch } from "./catalog-terms.js";
import { text } from "./restricted-catalogs.js";

const hosts = {
  video: ["www.wikidata.org"],
  image: ["commons.wikimedia.org", "archive.org", "www.clevelandart.org", "www.moma.org", "openverse.org"],
  photo: ["commons.wikimedia.org", "archive.org", "www.clevelandart.org", "www.moma.org", "openverse.org"],
  game: ["www.classificationoffice.govt.nz", "www.wikidata.org", "pegi.info", "store.steampowered.com"],
  book: ["www.classificationoffice.govt.nz", "kodansha.us", "openlibrary.org"],
  film: ["www.classificationoffice.govt.nz", "www.wikidata.org", "www.bbfc.co.uk"],
};
const providers = { video: ["works", "release", "studio"], doujin: ["books"], magnet: ["feed"] };

// Collection accessions identify distinct works even when the artist reused
// the title. Keep equivalent identifiers together across catalog editions.
export function recordKey(kind, row, url) {
  if (kind === "magnet") return row.infoHash;
  if (kind === "video" && row.code) return norm(dvdCode(row.code) || row.code);
  if (
    (kind === "image" || kind === "photo") &&
    (url.startsWith("https://www.clevelandart.org/art/") ||
      url.startsWith("https://www.moma.org/collection/works/") ||
      url.startsWith("https://openverse.org/image/"))
  )
    return url;
  return norm(row.title);
}

function indexedLink(link, kind, allowed) {
  if (!text(link?.source) || typeof link.url !== "string" || !URL.canParse(link.url)) return;
  const url = new URL(link.url);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    /\.(?:jpe?g|gif|png|webp|mp4|webm|torrent)$/i.test(url.pathname)
  )
    return;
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
  return validatedItems(profile, kind, rows, 6);
}

export function validatedItems(profile, kind, rows, limit) {
  if (!Array.isArray(rows)) return [];
  const allowed = new Set(hosts[kind]);
  for (const provider of providers[kind] || []) allowed.add(new URL(profile.sources[provider].url).hostname);
  if (kind === "video" && profile.rules)
    for (const provider of Object.values(profile.rules.providers))
      allowed.add(new URL(provider.url).hostname);
  const additional = profile.rules?.sources;
  if (additional) {
    if (kind === "video")
      for (const v of Object.values(additional.video)) allowed.add(new URL(v.url).hostname);
    if (kind === "doujin" || kind === "book") allowed.add(new URL(additional.comics.url).hostname);
    if (kind === "magnet") allowed.add(new URL(additional.feed.url).hostname);
  }
  const items = [];
  for (const row of rows) {
    if (items.length >= limit) break;
    const title = text(row?.title);
    if (!title || !Array.isArray(row.links)) continue;
    const screen = kind === "video" && profile.rules?.providers.screen;
    const links = row.links
      .map((v) => indexedLink(v, kind, allowed))
      .filter((link) => {
        if (!link) return false;
        if (!screen || (link.source !== screen.name && new URL(link.url).origin !== screen.url)) return true;
        const path = link.url.slice(screen.url.length).match(/^\/videos\/([a-z0-9]+-[a-z0-9-]+)\/$/i);
        return (
          link.source === screen.name &&
          link.url.startsWith(screen.url + "/") &&
          path &&
          norm(dvdCode(path[1]) || path[1]) === norm(dvdCode(text(row.code)) || text(row.code))
        );
      });
    if (!links.length) continue;
    const item = { title, links };
    for (const key of ["year", "code", "author", "size"]) if (text(row[key])) item[key] = text(row[key]);
    if (kind === "magnet") {
      if (!/^[a-f0-9]{40}$/.test(row.infoHash)) continue;
      item.infoHash = row.infoHash;
    }
    items.push(item);
  }
  return items;
}

// The only storage key is a configured edition and category. Keywords, user
// IDs and grants never go to KV. Only matching rows leave the Worker.
export async function directoryMatches(env, profile, kind, q, code, scope, offset = 0) {
  if (!profile.rules || !env.CATALOG_DIRECTORY) {
    if (scope) throw Error("Directory unavailable");
    return [];
  }
  const version = profile.rules.version;
  const data = await env.CATALOG_DIRECTORY.get(version + ":" + kind, "json");
  if (data?.kind !== kind || data.version !== version || !Array.isArray(data.items)) {
    if (scope) throw Error("Directory unavailable");
    return [];
  }
  const visual = kind === "image" || kind === "photo";
  const terms = !q
    ? []
    : visual
      ? visualTerms(q, profile.rules)
      : kind === "video"
        ? videoTerms(profile, q)?.names || [q]
        : [q];
  const queries = terms.map((term) => ({
    term,
    phrase: norm(term),
    words: term.split(/\s+/).map(norm).filter(Boolean),
  }));
  const matches = [];
  const preferred =
    kind === "video" && profile.rules.sources?.indexedScreen && profile.rules.providers.screen?.name;
  const requested = code && norm(code);
  for (const item of data.items) {
    if (typeof item?.title !== "string" || !Array.isArray(item.links)) continue;
    const featured = preferred && item.links.some((link) => link?.source === preferred);
    if (scope && !featured) continue;
    const id = norm(dvdCode(text(item.code)) || text(item.code));
    if (requested && requested !== id) continue;
    const title = norm(item.title);
    const author = norm(text(item.author));
    const tags = Array.isArray(item.tags) ? item.tags.map((s) => norm(text(s))) : [];
    const fields = [title, author, id, text(item.year), ...tags];
    let rank = 0;
    for (const { term, phrase, words } of queries) {
      if (!phrase) continue;
      if (id === phrase || title === phrase) rank = 5;
      else if (author === phrase || tags.includes(phrase)) rank = Math.max(rank, 4);
      else {
        const phraseHit = fields.some((f) => f.includes(phrase));
        if (!phraseHit && !(words.length > 1 && words.every((word) => fields.some((f) => f.includes(word)))))
          continue;
        if (
          visual &&
          !visualWordMatch(term, item.title, item.author, ...(Array.isArray(item.tags) ? item.tags : []))
        )
          continue;
        rank = Math.max(rank, phraseHit ? 3 : 2);
      }
    }
    if (rank || requested || (scope && !q)) matches.push({ rank: rank + (featured ? 0.5 : 0), item });
  }
  matches.sort((a, b) => b.rank - a.rank);
  // Different accessions may share an identical, very short title. Show a
  // range of works before filling the remaining slots with repeated titles.
  const titles = new Set();
  const unique = [],
    repeats = [];
  for (const { item } of matches) {
    const title = norm(item.title);
    (titles.has(title) ? repeats : unique).push(item);
    titles.add(title);
  }
  const rows = [...unique, ...repeats];
  if (!scope) return validatedItems(profile, kind, rows, 30);
  const selected = rows.map((row) => ({
    ...row,
    links: row.links.filter((link) => link?.source === scope.name),
  }));
  return validatedItems(profile, kind, selected, offset + 31).slice(offset);
}
