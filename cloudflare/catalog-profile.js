// Deployment-specific rules live in a Worker binding. An absent or invalid
// profile disables this catalog. Only display labels are sent to its reader.
import { catalogEntry } from "../web/query.js";
import { searchTerm } from "../web/restricted-query.js";

export const catalogKinds = ["video", "image", "photo", "doujin", "film", "game", "book", "magnet", "drive"];

const label = (value) => typeof value === "string" && value.trim() !== "" && value.length <= 180;
const pair = (values) => Array.isArray(values) && values.length === 2 && values.every(label);

// A pick contains two display names, an optional catalog spelling (defaults to
// the English name) and any additional exact aliases. Keep lookup terms private.
export function catalogPicks(profile) {
  const picks = Object.fromEntries(
    Object.entries(profile.picks || {}).map(([kind, rows]) => [kind, rows.map(([zh, en]) => [zh, en])]),
  );
  const screen = profile.rules?.sources?.indexedScreen && profile.rules.providers.screen;
  if (screen) (picks.video ??= []).push([screen.name, screen.name]);
  return picks;
}

const validAliases = (row) =>
  Array.isArray(row) &&
  row.length >= 2 &&
  row.length <= 12 &&
  row.every((s) => label(s) && searchTerm(s) === s);

function validPicks(picks) {
  if (!picks || typeof picks !== "object" || Array.isArray(picks)) return false;
  return Object.entries(picks).every(
    ([kind, rows]) =>
      catalogKinds.includes(kind) && Array.isArray(rows) && rows.length <= 12 && rows.every(validAliases),
  );
}

function validUrl(input, template = false) {
  if (typeof input !== "string" || input.length > 800) return false;
  const url = new URL(input);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    /[{}]/.test(url.hostname)
  )
    return false;
  if (template)
    return (
      input.startsWith(url.origin + "/") &&
      input.split("{q}").length === 2 &&
      !/[{}]/.test(input.replace("{q}", ""))
    );
  return !url.search && !input.includes("{");
}

// Source origins and topic vocabularies can be rolled out independently. Do
// not accept endpoints or query templates from the client.
function catalogRules(raw) {
  const rules = JSON.parse(raw);
  if (typeof rules.version !== "string" || !/^[\w-]{1,24}$/.test(rules.version))
    throw Error("Invalid edition");
  if (
    !Array.isArray(rules.visual) ||
    !rules.visual.every(
      (row) =>
        Array.isArray(row) &&
        row.length >= 2 &&
        row.every(label) &&
        /^[a-zA-Z][a-zA-Z -]{0,48}$/.test(row[0]),
    )
  )
    throw Error("Invalid topic");
  if (!Array.isArray(rules.focus) || !rules.focus.length || !rules.focus.every(label))
    throw Error("Invalid scope");
  if (
    rules.topics !== undefined &&
    (!rules.topics ||
      typeof rules.topics !== "object" ||
      Array.isArray(rules.topics) ||
      !Object.entries(rules.topics).every(
        ([kind, rows]) =>
          ["video", "doujin"].includes(kind) &&
          Array.isArray(rows) &&
          rows.length <= 80 &&
          rows.every(validAliases),
      ))
  )
    throw Error("Invalid topic translation");
  if (!rules.providers || typeof rules.providers !== "object" || Array.isArray(rules.providers))
    throw Error("Invalid catalog sources");
  for (const [key, source] of Object.entries(rules.providers)) {
    if (
      !["cards", "list", "screen"].includes(key) ||
      !label(source.name) ||
      !validUrl(source.url) ||
      new URL(source.url).origin !== source.url
    )
      throw Error("Invalid catalog origin");
  }
  return rules;
}

// A new edition and its additional origins roll out together. Older Workers
// continue to read their own edition until the new code is serving requests.
function catalogSources(raw) {
  const extra = JSON.parse(raw);
  const { version, video, comics, feed, channels, imageFilters = {} } = extra;
  if (
    !imageFilters ||
    typeof imageFilters !== "object" ||
    Array.isArray(imageFilters) ||
    !Object.entries(imageFilters).every(([name, value]) => /^[a-z_]+$/.test(name) && label(value))
  )
    throw Error("Invalid image filters");
  const origin = (value) => validUrl(value) && new URL(value).origin === value;
  const source = (v) => label(v?.name) && origin(v.url);
  if (
    typeof version !== "string" ||
    !/^[\w-]{1,24}$/.test(version) ||
    typeof extra.indexedScreen !== "boolean" ||
    !video ||
    Array.isArray(video) ||
    typeof video !== "object" ||
    !Object.entries(video).every(
      ([key, v]) => ["post", "menu", "channel", "serial"].includes(key) && source(v),
    ) ||
    !source(comics) ||
    !origin(comics.api) ||
    !/^[a-f0-9-]{36}$/.test(comics.tag) ||
    !label(comics.rating) ||
    !label(extra.literature) ||
    !source(feed) ||
    !Array.isArray(feed.genres) ||
    !feed.genres.length ||
    !feed.genres.every(label) ||
    !Array.isArray(feed.filters) ||
    !feed.filters.length ||
    !feed.filters.every((id) => Number.isInteger(id) && id > 0) ||
    !Array.isArray(channels) ||
    channels.length > 12 ||
    !channels.every((c) => typeof c === "string" && /^[a-z0-9_]{4,42}$/i.test(c))
  )
    throw Error("Invalid catalog sources");
  return extra;
}

export function catalogProfile(raw, extra, sourcesConfig) {
  if (!raw) return null;
  try {
    const profile = JSON.parse(raw);
    const { entry, title, accept, video, ratings, sources, filters, subjects, sites } = profile;
    if (profile.picks !== undefined && !validPicks(profile.picks)) return null;
    if (
      profile.creators !== undefined &&
      (!Array.isArray(profile.creators) || !profile.creators.every(validAliases))
    )
      return null;
    if (typeof entry !== "string" || !catalogEntry.test(entry) || ![title, accept, video].every(pair))
      return null;
    if (
      !Number.isInteger(ratings.minimum) ||
      ratings.minimum <= 0 ||
      ratings.minimum > 99 ||
      !/^[A-Z0-9]+$/.test(ratings.decision) ||
      !/^\d+$/.test(ratings.decisionId)
    )
      return null;
    for (const id of ["works", "release", "studio", "books", "feed"]) {
      const { name, url } = sources[id];
      if (!label(name) || !validUrl(url)) return null;
    }
    for (const id of ["film", "video", "game"]) {
      const { type, filter, rating } = filters[id];
      if (
        !/^Q\d+$/.test(type) ||
        !/^P\d+=Q\d+(?:\|P\d+=Q\d+)*$/.test(filter) ||
        (rating !== undefined && !label(rating))
      )
        return null;
    }
    for (const id of ["image", "photo"]) {
      const { category, topics } = subjects[id];
      if (!label(category) || !Array.isArray(topics) || !topics.length || !topics.every(label)) return null;
    }
    for (const list of Object.values(sites)) {
      if (!Array.isArray(list) || !list.every(({ source, url }) => label(source) && validUrl(url, true)))
        return null;
    }
    if (extra) profile.rules = catalogRules(extra);
    if (profile.rules && sourcesConfig) {
      profile.rules.sources = catalogSources(sourcesConfig);
      profile.rules.version = profile.rules.sources.version;
      if (profile.rules.sources.indexedScreen && !profile.rules.providers.screen) return null;
    }
    return profile;
  } catch {
    return null;
  }
}
