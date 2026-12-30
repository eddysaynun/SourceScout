import { compact } from "../web/query.js";

export function dvdCode(value) {
  // Treat a zero-padded content ID as a reference to the same DVD code.
  const match = value.match(/^([a-z]{2,12})[\s_‐‑–—-]?(\d{2,6})$/i);
  return match && match[1].toUpperCase() + "-" + String(Number(match[2])).padStart(3, "0");
}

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

// Only translate complete topics or phrases that can be entirely segmented
// into reviewed terms. Don't translate a name just because it contains a topic.
export function visualTerms(q, rules) {
  const raw = q.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const words = new Map(topics);
  for (const [canonical, ...aliases] of rules?.visual || [])
    for (const alias of aliases) words.set(alias, canonical);
  const terms = new Set([raw]);
  const exact = words.get(raw);
  if (exact) terms.add(exact);
  else if (/^[\p{Script=Han} ]{2,32}$/u.test(raw)) {
    const phrase = raw.replaceAll(" ", "");
    const pieces = new Map([[phrase.length, []]]);
    for (let i = phrase.length - 1; i >= 0; i--) {
      for (let end = phrase.length; end > i; end--) {
        if (!pieces.has(end)) continue;
        const word = words.get(phrase.slice(i, end));
        if (word) {
          pieces.set(i, [word, ...pieces.get(end)]);
          break;
        }
      }
    }
    const parts = pieces.get(0);
    if (parts?.length && parts.length <= 4) terms.add([...new Set(parts)].join(" "));
  }
  return [...terms];
}

// An English topic can be the start of a longer word ("print" in
// "prints"), but a suffix such as "art" in "party" is not a match.
export function visualWordMatch(query, ...fields) {
  if (!/^[a-z]+(?:[ -]+[a-z]+)*$/i.test(query)) return true;
  const tokens =
    fields
      .join(" ")
      .toLowerCase()
      .match(/[a-z]+/g) || [];
  return query
    .toLowerCase()
    .split(/[ -]+/)
    .every((word) => tokens.some((token) => token.startsWith(word)));
}

export function videoTerms(profile, q) {
  const key = compact(q);
  const match = (row) => row.some((name) => compact(name) === key);
  const pick = profile.picks?.video?.find(match);
  const credit = profile.creators?.find(match) || profile.rules?.topics?.video?.find(match);
  const names = pick || credit;
  if (!names) return;
  const native = pick ? pick[2] : credit[0];
  if (!native) return;
  return { native, english: names.find((s) => /^[a-z][a-z -]+$/i.test(s)) || native, names };
}
