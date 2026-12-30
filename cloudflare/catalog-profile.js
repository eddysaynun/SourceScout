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
  return Object.fromEntries(
    Object.entries(profile.picks || {}).map(([kind, rows]) => [kind, rows.map(([zh, en]) => [zh, en])]),
  );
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

export function catalogProfile(raw) {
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
    return profile;
  } catch {
    return null;
  }
}
