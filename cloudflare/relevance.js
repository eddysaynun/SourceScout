import { compact, keywords, synonyms, identifier, modelName, repo } from "../web/query.js";
import { attributes } from "../web/attributes.js";

// Expand a title independently of format qualifiers. Limit both the number
// of variants and the terms per variant to stay under D1's parameter budget.
const formats = {
  film: [
    ["4K", "2160p"],
    ["8K", "4320p"],
    ["HEVC", "H265", "x265"],
    ["AVC", "H264", "x264"],
    ["杜比视界", "Dolby Vision"],
  ],
  software: [
    ["arm64", "aarch64"],
    ["x64", "x86_64", "amd64"],
    ["macOS", "darwin", "dmg"],
    ["windows", "win64", "exe", "msi"],
  ],
};
function expanded(q, id) {
  const text = q.q.normalize("NFKC").trim();
  // A versioned ID must not silently turn into a broad title query.
  if (id?.kind === "paper" && q.kind === "paper") return new Set([id.q, ...(q.aliases || [])]);
  const choices = new Set([text, ...(q.aliases || []), ...synonyms(q.kind, text)]);
  if (q.kind === "model") choices.add(modelName(text));
  if (q.kind === "film" || q.kind === "software") {
    const title = text
      .replace(
        q.kind === "film"
          ? /(?<![a-z0-9])(?:[248]k|(?:4320|2160|1440|1080|720|480)p|[hx]\.?26[45]|avc|hevc|hdr(?:10\+?)?|(?:19|20)\d\d)(?![a-z0-9])/gi
          : /\b(?:arm64|aarch64|x86_64|x64|amd64|macos|darwin|dmg|windows|win64|exe|msi)\b/gi,
        " ",
      )
      .trim();
    if (title && title !== text) {
      for (const alias of synonyms(q.kind, title)) choices.add(text.replace(title, alias));
    }
    for (const group of formats[q.kind]) {
      const regex = new RegExp("(?<![a-z0-9])(?:" + group.join("|") + ")(?![a-z0-9])", "i");
      if (!regex.test(text)) continue;
      for (const alias of [...choices]) {
        for (const word of group) {
          if (choices.size >= 16) break;
          choices.add(alias.replace(regex, word));
        }
      }
    }
  }
  return choices;
}

const intent = new WeakMap();
function constraints(q) {
  if (intent.has(q)) return intent.get(q);
  const fields = Object.entries(attributes(q.kind, q.q)).map(([key, value]) => [key, value.split(" / ")]);
  const version = ["software", "model"].includes(q.kind) && q.q.normalize("NFKC").match(/\d+(?:\.\d+)+/)?.[0];
  // An episode or mission number must match an entire number, not the
  // first few digits of a different one. Keep partial service metadata usable.
  const titleKind = ["media", "film", "book", "paper"].includes(q.kind);
  const clean = q.q.trim().normalize("NFKC");
  const numbers = titleKind && !identifier(clean) ? clean.match(/(?<![\d.])\d{2,4}(?![\d.a-z])/gi) || [] : [];
  const brief = titleKind && /^[a-z]{2,4}$/i.test(clean) ? clean : null;
  const project = q.kind === "software" && repo.test(clean) ? clean.toLowerCase() : "";
  // Short package names may also be aliases of full repository IDs. Treat
  // these as words, preserving longer exact aliases such as OBSStudio.
  const packages = q.kind === "software" && plan(q).some((v) => /^[a-z]{2,4}$/.test(v.key)) ? plan(q) : null;
  const spec = { fields, version, numbers, brief, project, packages };
  intent.set(q, spec);
  return spec;
}
// A substring is insufficient for typed values. "7B" occurs in "17B",
// "0.7B", etc. Missing metadata stays unknown, conflicting metadata does not.
export function compatible(q, title) {
  const { fields, version, numbers, brief, packages, project } = constraints(q);
  if (project && repo.test(title.trim()) && title.trim().toLowerCase() !== project) return false;
  if (packages) {
    const key = compact(title);
    const hits = packages.filter((v) => matchesTerm([v], key));
    if (hits.length && hits.every((v) => /^[a-z]{2,4}$/.test(v.key))) {
      const words =
        title
          .normalize("NFKC")
          .toLowerCase()
          .match(/[a-z]+/g) || [];
      if (!hits.some((v) => words.includes(v.key))) return false;
    }
  }
  if (brief || numbers.length) {
    const text = title.normalize("NFKC");
    if (numbers.length) {
      const present = text.match(/\d+/g) || [];
      if (numbers.some((n) => !present.includes(n) && present.some((v) => v.includes(n)))) return false;
    }
    if (
      brief &&
      text.toLowerCase().includes(brief.toLowerCase()) &&
      !text
        .split(/[^a-z]+/i)
        .some(
          (w) =>
            w.toLowerCase().startsWith(brief.toLowerCase()) ||
            (brief !== brief.toLowerCase() && w.includes(brief)),
        )
    )
      return false;
  }
  if (!fields.length && !version) return true;
  const found = attributes(q.kind, title);
  for (const [key, values] of fields) {
    if (!found[key]) continue;
    if (
      !found[key]
        .split(" / ")
        .some((v) =>
          values.some((w) => w === v || (w === "HDR" && v.startsWith("HDR")) || v.startsWith(w + "_")),
        )
    )
      return false;
  }
  if (version) {
    const versions = title.normalize("NFKC").match(/\d+(?:\.\d+)+/g);
    if (versions && !versions.some((v) => v === version || v.startsWith(version + "."))) return false;
    if (!versions && q.kind === "model" && found["参数量"]?.includes(version.replaceAll(".", "") + "B"))
      return false;
  }
  return true;
}

// One plan per immutable request, shared by D1, the catalog and live sources.
// Only expand a bounded number of meaningful parts. Preserve an exact path
// for punctuation, very long titles, initials and version identifiers.
const plans = new WeakMap();
export function plan(q) {
  if (plans.has(q)) return plans.get(q);
  const seen = new Set(),
    variants = [];
  const id = identifier(q.q);
  for (const text of expanded(q, id)) {
    if (variants.length === 10) break;
    const key = compact(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const tokens = keywords(text);
    // A complete paper title with function words is very sensitive to
    // inserted negations. Retain bag-of-words recall for abbreviated searches.
    const sentence =
      q.kind === "paper" &&
      tokens.length >= 5 &&
      tokens.some((t) => ["is", "are", "of", "the", "in", "on", "for", "and"].includes(t));
    const split =
      !sentence &&
      tokens.length > 1 &&
      tokens.length <= 8 &&
      tokens.some((t) => t.length >= 2) &&
      tokens.every((t) => t.length > 1 || /^\d$/.test(t)) &&
      !/^10\.\d{4,9}\//.test(text);
    variants.push({ text, key, parts: split ? tokens : [key] });
  }
  plans.set(q, variants);
  return variants;
}

export function matchesTerm(variants, key) {
  return variants.some(
    (v) => key.includes(v.key) || (v.parts.length > 1 && v.parts.every((part) => key.includes(part))),
  );
}
export const matchesTitle = (q, title) => matchesTerm(plan(q), compact(title)) && compatible(q, title);

// Normalized term frequency with candidate-local inverse document frequency.
// The phrase bonus rewards order and proximity, which a bag of words misses.
function lexical(variants, key, weights, avgLength) {
  let score = 0,
    match;
  for (const [i, { key: phrase, parts }] of variants.entries()) {
    const pos = key.indexOf(phrase);
    const full = pos >= 0;
    if (!full && (parts.length === 1 || !parts.every((t) => key.includes(t)))) continue;
    let bm = 0,
      total = 0,
      min = key.length,
      max = 0;
    for (const t of parts) {
      let at = key.indexOf(t),
        tf = 0;
      min = Math.min(min, at);
      max = Math.max(max, at + t.length);
      while (at >= 0 && tf < 3) {
        tf++;
        at = key.indexOf(t, at + t.length);
      }
      const weight = weights.get(t);
      bm += (weight * tf * 2.2) / (tf + 1.2 * (0.3 + (0.7 * key.length) / avgLength));
      total += weight;
    }
    const proximity = Math.min(1, phrase.length / Math.max(1, max - min));
    const field = key === phrase ? 95 : pos === 0 ? 68 : full ? 54 : 22 + 18 * proximity;
    const value = field + (12 * bm) / total + 14 * Math.min(1, phrase.length / key.length) - (i ? 5 : 0);
    if (value > score) {
      score = value;
      match = i ? "alias" : key === phrase ? "exact" : full ? "phrase" : "terms";
    }
  }
  return { score, match };
}

const extra =
  /\b(?:trailer|interview|soundtrack|behind the scenes|teaser|making of)\b|预告|访谈|花絮|特辑|混剪|原声|解说|幕后/i;
const passed = new Set(["file_match", "manifest", "readable", "bytes"]);
const failed = new Set(["blocked", "expired", "missing", "wrong_type"]);

// Keep proof of availability separate from match quality. Diversity can
// rearrange close neighbors but never put a dead link ahead of a live one.
export function ranked(q, items, quality = {}, limit = items.length) {
  if (!items.length) return [];
  // Catalogs transliterate accents in titles and authors inconsistently.
  const fold = (s) => (q.kind === "book" ? s.normalize("NFKD").replace(/\p{Mn}/gu, "") : s);
  const variants =
    q.kind === "book" ? plan(q).map((v) => ({ key: fold(v.key), parts: v.parts.map(fold) })) : plan(q);
  const keys = items.map((v) => compact(fold(v.title)));
  const avgLength = Math.max(1, keys.reduce((n, key) => n + key.length, 0) / keys.length);
  const weights = new Map();
  for (const part of new Set(variants.flatMap((v) => v.parts))) {
    let df = 0;
    for (const key of keys) if (key.includes(part)) df++;
    weights.set(part, Math.log1p((keys.length - df + 0.5) / (df + 0.5)));
  }
  const preferFeature = q.kind === "film" && !extra.test(q.q);
  const repoQuery = q.kind === "model" || q.kind === "software";
  const pool = items.map((v, i) => {
    const key = keys[i];
    let { score, match } = lexical(variants, key, weights, avgLength);
    if (typeof v.author === "string" && v.author) {
      // The exact author outranks a biography merely mentioning that name.
      // Avoid matching across the boundary between two different authors.
      const authors = fold(v.author).split(/, |; /).map(compact);
      const exact = authors.some((a) =>
        variants.some((v) => v.key === a || (v.parts.length === 2 && v.parts[1] + v.parts[0] === a)),
      );
      const authorScore = exact
        ? q.kind === "book" && variants.some((v) => v.parts.length >= 2)
          ? 150
          : 116
        : 0.85 *
          Math.max(...authors.map((name) => lexical(variants, name + " " + key, weights, avgLength).score));
      if (authorScore > score) {
        score = authorScore;
        match = "author";
      }
    }
    if (preferFeature && extra.test(v.title)) score -= 42;
    // A curated long title disambiguates acronyms such as LoRA. Exact
    // publication identifiers keep precedence over other same-title works.
    if (q.kind === "paper" && v.type === "pdf" && variants.some((t) => t.key === key && key.length >= 12))
      score += 24;
    if (
      repoQuery &&
      v.title.includes("/") &&
      variants.some((t) => t.key === compact(v.title.split("/").at(-1)))
    )
      score += 38;
    const trust = Math.max(0, ...v.sources.map((n) => quality[n]?.score ?? 50));
    const evidence = passed.has(v.state)
      ? 400
      : failed.has(v.state)
        ? -400
        : v.state === "listed"
          ? 34
          : v.state === "share_open"
            ? 10
            : v.state === "locked"
              ? -14
              : 0;
    const origin =
      v.type === "catalog" || v.type === "model" || v.type === "installer" ? v.sources[0] : v.type;
    const canonical = v.id_match ? 145 : 0;
    const value =
      score + canonical + evidence + Math.min(trust, 100) * 0.17 + Math.min(v.sources.length, 4) * 2;
    return { v, origin, key, value, match };
  });
  pool.sort((a, b) => b.value - a.value);
  const titles = new Map(),
    origins = new Map(),
    out = [];
  // Greedy reranking is limited to the first screenfuls. Never discard a
  // mirror just because its title resembles another edition.
  while (pool.length && out.length < Math.min(16, limit)) {
    let best = -Infinity,
      pick = 0;
    for (let i = 0; i < pool.length && pool[i].value >= best; i++) {
      const { key, origin, value } = pool[i];
      const adjusted =
        value - Math.min(2, titles.get(key) || 0) * 23 - Math.min(3, origins.get(origin) || 0) * 5;
      if (adjusted > best) {
        best = adjusted;
        pick = i;
      }
    }
    const [hit] = pool.splice(pick, 1);
    titles.set(hit.key, (titles.get(hit.key) || 0) + 1);
    origins.set(hit.origin, (origins.get(hit.origin) || 0) + 1);
    out.push(hit);
  }
  return [...out, ...pool]
    .slice(0, limit)
    .map(({ v, match }) => (["terms", "alias", "author"].includes(match) ? { ...v, matched_by: match } : v));
}
