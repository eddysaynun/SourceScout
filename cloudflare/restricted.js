// Only called after the session and access checks. No public index, heat, cache,
// verification queue or public-search fallback. Keep upstream payloads private.
import { identity, norm } from "./common.js";
import { catalogKinds } from "./catalog-profile.js";
import { directoryMatches, indexedPicks, recordKey } from "./catalog-index.js";
import { dvdCode } from "./catalog-terms.js";
import { addPartnerSources } from "./catalog-sources.js";
import { addCatalogs, plain, read, text, year } from "./restricted-catalogs.js";
import { searchTerm } from "../web/restricted-query.js";

const nz = "https://www.classificationoffice.govt.nz/find-a-rating/?";
const pegi = "https://pegi.info/search-pegi?";
const kodansha = "https://kodansha.us";
const wikidata = "https://www.wikidata.org";

const creatorLink = (base, name) => new URL("/talents/" + encodeURIComponent(name), base).href;
async function works(base, q, code, byCreator = false) {
  const url = byCreator ? creatorLink(base, q) : base + "?" + new URLSearchParams({ q });
  const html = await read(url, byCreator ? 4000 : 5500);
  const json = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const page = JSON.parse(json).props.pageProps;
  if ((byCreator ? page.name : page.q) !== q || !Array.isArray(page.works)) throw Error("Unexpected catalog");
  const rows = [];
  for (const work of page.works) {
    const id = text(work?.work_id);
    const prefix = work?.prefix;
    const title = text(work?.title);
    if (!title || typeof prefix !== "string" || !/^[\w-]{0,50}$/.test(prefix) || !/^[\w-]{2,64}$/.test(id))
      continue;
    if (code && dvdCode(id) !== code) continue;
    if (
      byCreator &&
      !(Array.isArray(work.actors) && work.actors.some((a) => norm(text(a?.name)) === norm(q)))
    )
      continue;
    // The catalog also lists stills and books. Use video releases only.
    if (!Array.isArray(work.products) || !work.products.some((v) => v?.content_type === "video")) continue;
    // The default publisher's canonical path is /works/ID, with no colon.
    rows.push({
      title,
      code: id,
      year: year(work.min_date),
      url: base + "/" + (prefix ? prefix + ":" : "") + id,
    });
  }
  return rows;
}

// Use exact, localized person labels only. A catalog title or a partial name
// should never turn into the first person returned by a general search.
async function creatorName(q) {
  const language = /^\p{Script=Han}{2,8}$/u.test(q)
    ? "zh"
    : /^[a-z]{2,20} [a-z]{2,20}$/i.test(q)
      ? "en"
      : null;
  if (!language) return;
  const data = await wiki({ action: "wbsearchentities", language, uselang: "ja", search: q, limit: 5 }, 2400);
  const names = data.search.filter(
    (v) =>
      norm(text(v.match?.text)) === norm(q) &&
      /女優|俳優|タレント|モデル/.test(v.description) &&
      /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]{2,24}$/u.test(v.label),
  );
  if (names.length === 1) return names[0].label;
}

async function findWorks(base, q, code, knownCreator) {
  if (code) return works(base, code, code);
  if (knownCreator) {
    const rows = await works(base, q, null, true).catch(() => []);
    if (rows.length) return rows;
  }
  return works(base, q);
}

async function lookup(base, code) {
  let data;
  try {
    data = JSON.parse(await read(base + "dvd_id=" + code + "/json"));
  } catch (e) {
    if (e.message === "HTTP 404") return [];
    throw e;
  }
  const id = text(data.content_id);
  const title = text(data.title);
  if (!title || !/^[\w-]{2,80}$/.test(id)) throw Error("Unexpected release");
  return [{ title, code, year: year(data.release_date), url: base + "id=" + id + "/" }];
}

const media = { film: "", game: "5", book: "9" };
function nzLink(ratings, kind, title) {
  const params = new URLSearchParams({ search: title, age_rating: ratings.decisionId });
  if (media[kind]) params.set("medium", media[kind]);
  return nz + params;
}
async function classifications(ratings, kind, q) {
  const html = await read(nzLink(ratings, kind, q));
  // The page also shows unfiltered featured titles. Only decision records
  // with their own matching rating symbol and a matching approved format qualify.
  const listing = html.split('data-listing=""')[1]?.split("</main>")[0];
  if (!listing) throw Error("Missing decisions");
  const rows = [];
  for (const entry of listing.split("</table>").slice(0, -1)) {
    if (entry.match(/\bsvg-sprite--rating_([A-Z0-9]+)\b/)?.[1] !== ratings.decision) continue;
    const formats = plain(entry.match(/Approved formats:\s*<\/td>\s*<td>([\s\S]*?)<\/td>/i)?.[1]);
    const title = plain(entry.match(/<h3\b[^>]*>([^<]*)<\/h3>/i)?.[1]);
    const type = /\bBook\b/i.test(formats)
      ? "book"
      : /\bGames\b/i.test(formats)
        ? "game"
        : /\b(?:Blu-ray|DVD|VHS|DCP|35MM|16MM|70MM|Laser Disc|Digital Cinema Package)\b/i.test(formats)
          ? "film"
          : null;
    if (!title || kind !== type) continue;
    const date = entry.match(/<p class="small">\s*(\d{4})\b/)?.[1];
    rows.push({ title, year: date, url: nzLink(ratings, kind, title), rating: ratings.decision });
  }
  return rows;
}

// Use PEGI's indexed age parameter and canonical encoding for multiword titles.
const gameLink = (ratings, title) =>
  pegi +
  new URLSearchParams({ "age[0]": String(ratings.minimum), q: title }).toString().replaceAll("+", "%20");
async function games(ratings, q) {
  const html = await read(gameLink(ratings, q));
  const results = html.split('class="results-count"')[1];
  if (!results) throw Error("Missing games");
  const rows = [];
  for (const match of results.matchAll(/<article class="game">([\s\S]*?)<\/article>/g)) {
    const content = match[1];
    if (!content.includes('alt="age rating ' + ratings.minimum + '"')) continue;
    const title = plain(content.match(/<h3>([^<]+)<\/h3>/)?.[1]);
    if (title) rows.push({ title, rating: "PEGI " + ratings.minimum, url: gameLink(ratings, title) });
  }
  return rows;
}

async function books(ratings, q) {
  const params = new URLSearchParams({ q, age_rating: String(ratings.minimum), count: "12" });
  const data = JSON.parse(await read(kodansha + "/wp-json/kodansha/v1/search-series?" + params));
  if (!data.success || !Array.isArray(data.data)) throw Error("Missing book results");
  return data.data
    .filter(
      (v) => v?.age_rating?.rating === ratings.minimum && text(v.name) && /^[a-z0-9-]+$/.test(v.slug || ""),
    )
    .map((v) => ({
      title: text(v.name),
      rating: ratings.minimum + "+",
      url: kodansha + "/series/" + v.slug + "/",
    }));
}

const wiki = async (params, ms) =>
  JSON.parse(await read(wikidata + "/w/api.php?" + new URLSearchParams({ ...params, format: "json" }), ms));
// Use the English title only for an exact Chinese match of the right medium.
// This step never handles studio titles or product codes.
const descriptions = {
  film: /\b(film|movie|television series)\b/i,
  game: /\bvideo game\b/i,
  book: /\b(book|manga|novel|comic)\b/i,
};
async function englishTitle(kind, q) {
  if (!/\p{Script=Han}/u.test(q)) return q;
  const data = await wiki(
    { action: "wbsearchentities", language: "zh", uselang: "en", search: q, limit: 8 },
    3500,
  );
  const hit = data.search.find(
    (v) =>
      descriptions[kind].test(v.description) &&
      norm(text(v.match?.text)) === norm(q) &&
      /^[A-Za-z0-9]/.test(text(v.label)),
  );
  return text(hit?.label) || q;
}

// Keep the configured medium and classification on the fallback page, too.
async function wikiTitles(srsearch, title, rating) {
  const { query } = await wiki({ action: "query", list: "search", srsearch, srlimit: 12, srprop: "" }, 4000);
  const ids = query.search.map((v) => v.title).filter((id) => /^Q\d+$/.test(id));
  if (!ids.length) return [];
  const { entities } = await wiki(
    {
      action: "wbgetentities",
      ids: ids.join("|"),
      props: "labels",
      languages: "en|mul|zh-hans|zh|ja",
    },
    4000,
  );
  const rows = [];
  for (const id of ids) {
    const labels = Object.values(entities[id]?.labels || {}).map((label) => text(label.value));
    const match = labels.find((s) => norm(s).includes(norm(title)));
    if (match) rows.push({ title: match, rating, url: wikidata + "/wiki/" + id });
  }
  return rows;
}

export async function restrictedSearch(profile, kind, raw, env = {}, preview, offset = 0) {
  let q = searchTerm(raw);
  if (!q || !catalogKinds.includes(kind)) return;
  // An explicitly named directory reads only published record links. Never
  // forward a directory name or an index page request to unrelated providers.
  const scope = kind === "video" && profile.rules?.sources?.indexedScreen && profile.rules.providers.screen;
  if (
    scope &&
    (q.toLowerCase() === scope.name.toLowerCase() ||
      q.toLowerCase().startsWith(scope.name.toLowerCase() + " "))
  ) {
    const term = q.slice(scope.name.length).trim();
    try {
      const rows = await directoryMatches(env, profile, kind, term, dvdCode(term), scope, offset);
      const result = { items: rows.slice(0, 30), indexed: true, failed: false, unavailable: [] };
      if (rows.length > 30) result.next = offset + 30;
      if (!rows.length && term && !offset) result.scope = scope.name;
      return result;
    } catch {
      return { items: [], failed: true, unavailable: [] };
    }
  }
  const input = norm(q);
  const match = (row) => row.some((term) => norm(term) === input);
  const pick = profile.picks?.[kind]?.find(match);
  const topic = !pick && profile.rules?.topics?.[kind]?.find(match);
  if (pick) q = pick[2] || pick[1];
  else if (topic) q = topic[0];
  const { ratings, filters, sources: providers } = profile;
  const sources = [];
  let sites = [];
  const code = kind === "video" && dvdCode(q);
  const credit = kind === "video" && !pick && !code && profile.creators?.find(match);
  const directory = directoryMatches(env, profile, kind, q, code)
    .catch(() => [])
    .then((items) => {
      if (!items.length && pick) items = indexedPicks(env, profile, kind, pick);
      if (items.length && preview) preview({ items, unavailable: [], failed: false, indexed: true, sites });
      return items;
    });
  if (kind === "video") {
    const { works: catalog, release } = providers;
    if (credit) q = credit[0];
    const creator =
      !!credit || (!!pick && !code && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(q));
    const url = creator
      ? creatorLink(catalog.url, q)
      : catalog.url + "?" + new URLSearchParams({ q: code || q });
    sources.push([catalog.name, url, findWorks(catalog.url, q, code, creator)]);
    if (code) sources.push([release.name, new URL("/", release.url).href, lookup(release.url, code)]);
  } else if (Object.hasOwn(media, kind)) {
    q = await englishTitle(kind, q).catch(() => q);
    sources.push(["NZ Classification Office", nzLink(ratings, kind, q), classifications(ratings, kind, q)]);
    if (kind === "game") sources.push(["PEGI", gameLink(ratings, q), games(ratings, q)]);
    if (kind === "book") {
      const url = kodansha + "/search/?" + new URLSearchParams({ q, age_rating: String(ratings.minimum) });
      sources.push(["Kodansha", url, books(ratings, q)]);
    }
  }
  sites = addCatalogs(profile, sources, kind, q, code);
  addPartnerSources(profile, sources, sites, kind, q, code);
  if (!code && filters[kind]) {
    const { type, filter, rating } = filters[kind];
    const title = q.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const search = "haswbstatement:P31=" + type + " haswbstatement:" + filter + ' "' + title + '"';
    const url = wikidata + "/wiki/Special:Search?" + new URLSearchParams({ search });
    sources.push(["Wikidata", url, wikiTitles(search, title, rating)]);
  }

  const found = new Map();
  const unavailable = [];
  const shared = new Map();
  const [results, records] = await Promise.all([
    Promise.allSettled(sources.map(([, , response]) => response)),
    directory,
  ]);
  // Try a translated credit only after all ordinary sources missed. Avoid an
  // extra person lookup for studios, work titles and exact product codes.
  if (
    kind === "video" &&
    !pick &&
    !code &&
    !credit &&
    !topic &&
    !records.length &&
    !results.some((r) => r.status === "fulfilled" && r.value.length)
  ) {
    const name = await creatorName(q).catch(() => null);
    if (name) {
      sources[0][1] = creatorLink(providers.works.url, name);
      [results[0]] = await Promise.allSettled([works(providers.works.url, name, null, true)]);
    }
  }
  const lists = [];
  for (const [index, [source, fallback]] of sources.entries()) {
    const result = results[index];
    if (result.status === "rejected") {
      // Do not return upstream response bodies, request URLs or raw exceptions.
      const reason = result.reason;
      const error =
        reason?.name === "TimeoutError" ? "超时" : reason?.message?.match(/^HTTP \d{3}$/)?.[0] || "请求失败";
      unavailable.push({ source, url: fallback, error });
      continue;
    }
    if (result.value.length)
      lists.push(
        result.value.map(({ url, rating, drive, ...row }) => ({
          ...row,
          links: [{ source, rating, url, ...(drive && { drive }) }],
        })),
      );
  }
  const indexed = !lists.length && records.length > 0;
  if (indexed || (env.CATALOG_DIRECTORY && records.length)) lists.push(records);

  // Interleave results before applying the display limit, so one long
  // response cannot hide all the other catalogs. Keep all links for a work.
  const length = Math.max(0, ...lists.map((rows) => rows.length));
  for (let i = 0; i < length; i++) {
    for (const rows of lists) {
      const row = rows[i];
      if (!row) continue;
      const key = recordKey(kind, row, row.links[0].url);
      if (!key || (row.infoHash && found.has(key))) continue;
      const item = found.get(key) || { ...row, links: [] };
      for (const link of row.links) {
        const shareId = link.drive && identity({ url: link.url, type: link.drive });
        const previous = shared.get(shareId);
        if (previous) {
          // Prefer a public share that includes its access code.
          if (!new URL(previous.url).search && new URL(link.url).search) Object.assign(previous, link);
          continue;
        }
        if (item.links.some((v) => v.url === link.url)) continue;
        if (link.drive) shared.set(shareId, link);
        item.links.push(link);
      }
      if (item.links.length) found.set(key, item);
    }
  }
  const items = [...found.values()];
  const key = norm(code || q);
  const exact = (item) => norm(item.code || item.title) === key;
  items.sort((a, b) => Number(exact(b)) - Number(exact(a)));
  return {
    items: items.slice(0, 30),
    unavailable,
    failed: !items.length && unavailable.length === sources.length,
    ...(indexed && { indexed: true }),
    ...(sites.length && { sites }),
  };
}
