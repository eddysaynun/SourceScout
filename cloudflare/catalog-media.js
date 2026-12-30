// Only fetch textual catalog metadata. Use each record's own medium and
// classification, not an unfiltered list or the search page's default rating.
import { visualTerms } from "./catalog-terms.js";
import { read, year, text, matches, matchesVisual } from "./restricted-catalogs.js";
import { norm } from "./common.js";

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

async function openImages(kind, terms, focus, filters) {
  const term = terms.at(-1);
  const category = kind === "photo" ? "photograph" : "illustration";
  const params = new URLSearchParams({
    ...filters,
    q: focus.some((v) => matchesVisual(v, term)) ? term : focus[0] + " " + term,
    page_size: "20",
    category,
  });
  const data = JSON.parse(await read("https://api.openverse.org/v1/images/?" + params, 4300));
  const rows = [];
  for (const v of data.results) {
    const title = text(v.title);
    const author = text(v.creator);
    if (!title || v.category !== category || !uuid.test(v.id)) continue;
    const tags = Array.isArray(v.tags) ? v.tags.map((t) => text(t?.name)) : [];
    if (!focus.some((s) => matchesVisual(s, title, ...tags))) continue;
    if (!terms.some((q) => matchesVisual(q, title, author, ...tags))) continue;
    rows.push({ title, author, url: "https://openverse.org/image/" + v.id });
  }
  return rows;
}

async function comics(source, kind, q) {
  const specific = kind === "doujin";
  const params = new URLSearchParams({
    limit: "30",
    title: q,
    "contentRating[]": source.rating,
    [specific ? "includedTags[]" : "excludedTags[]"]: source.tag,
  });
  const data = JSON.parse(await read(source.api + "/manga?" + params, 4500));
  if (data.result !== "ok" || !Array.isArray(data.data)) throw Error("Invalid series list");
  const rows = [];
  for (const v of data.data) {
    const a = v?.attributes;
    if (
      v?.type !== "manga" ||
      !uuid.test(v.id) ||
      a?.contentRating !== source.rating ||
      !Array.isArray(a.tags) ||
      a.tags.some((t) => t.id === source.tag) !== specific
    )
      continue;
    const names = [a.title, ...(a.altTitles || [])].flatMap((t) => Object.values(t || {})).map(text);
    const title = names.find((t) => t && matches(q, t));
    if (title) rows.push({ title, year: year(String(a.year)), url: source.url + "/title/" + v.id });
  }
  return rows;
}

async function books(topic, q) {
  const params = new URLSearchParams({
    subject: topic,
    title: q,
    fields: "title,key,author_name,first_publish_year,subject",
    limit: "20",
  });
  const data = JSON.parse(await read("https://openlibrary.org/search.json?" + params, 4400));
  const rows = [];
  for (const v of data.docs) {
    const title = text(v.title);
    if (
      !title ||
      !matches(q, title) ||
      !/^\/works\/OL\d+W$/.test(v.key) ||
      !Array.isArray(v.subject) ||
      !v.subject.some((t) => norm(text(t)) === norm(topic))
    )
      continue;
    rows.push({
      title,
      author: text(v.author_name?.[0]),
      year: year(String(v.first_publish_year)),
      url: "https://openlibrary.org" + v.key,
    });
  }
  return rows;
}

const board = "https://www.bbfc.co.uk";
async function movies(ratings, url, q) {
  const html = await read(url, 4600);
  const state = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const page = JSON.parse(state).props.pageProps;
  const rows = [];
  for (const record of page.searchResults.results) {
    if (record.dataType !== "release" || record.type !== "Film" || !/^\/release\/[\w-]+$/.test(record.slug))
      continue;
    const rating = text(record.classification);
    const title = text(record.title);
    if (![String(ratings.minimum), ratings.decision].includes(rating) || !title || !matches(q, title))
      continue;
    rows.push({ title, rating: "BBFC " + rating, year: year(record.date), url: board + record.slug });
  }
  return rows;
}

const shop = "https://store.steampowered.com";
async function games(ratings, q) {
  const params = new URLSearchParams({ term: q, l: "english", cc: "gb" });
  const listing = JSON.parse(await read(shop + "/api/storesearch/?" + params, 2900));
  const candidates = listing.items
    .filter((v) => Number.isSafeInteger(v.id) && v.id > 0 && matches(q, text(v.name)))
    .slice(0, 4);
  const checks = await Promise.allSettled(
    candidates.map(async ({ id }) => {
      const result = JSON.parse(await read(shop + "/api/appdetails?appids=" + id + "&cc=gb&l=english", 3400))[
        id
      ];
      const v = result?.data;
      const title = text(v?.name);
      const rating = String(v?.ratings?.pegi?.rating);
      if (
        !result?.success ||
        v?.steam_appid !== id ||
        v.type !== "game" ||
        rating !== String(ratings.minimum) ||
        !title ||
        !matches(q, title)
      )
        return;
      return {
        title,
        rating: "PEGI " + rating,
        year: year(v.release_date?.date),
        url: shop + "/app/" + id + "/",
      };
    }),
  );
  if (checks.length && checks.every((r) => r.status === "rejected")) throw checks[0].reason;
  return checks.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
}

export function addMediaSources(profile, sources, kind, q) {
  const { rules, ratings } = profile;
  const { comics: source, literature } = rules.sources;
  if (kind === "image" || kind === "photo") {
    const terms = visualTerms(q, rules);
    const url = "https://openverse.org/search/image?" + new URLSearchParams({ q: terms.at(-1) });
    sources.push(["Openverse", url, openImages(kind, terms, rules.focus, rules.sources.imageFilters)]);
  }
  if (kind === "book" || kind === "doujin") {
    const url = source.url + "/titles?" + new URLSearchParams({ q });
    sources.push([source.name, url, comics(source, kind, q)]);
  }
  if (kind === "book")
    sources.push([
      "Open Library",
      "https://openlibrary.org/search?" + new URLSearchParams({ title: q, subject: literature }),
      books(literature, q),
    ]);
  if (kind === "film") {
    const url = board + "/search?q=" + encodeURIComponent(q);
    sources.push(["BBFC", url, movies(ratings, url, q)]);
  }
  if (kind === "game")
    sources.push(["Steam", shop + "/search/?" + new URLSearchParams({ term: q }), games(ratings, q)]);
}
