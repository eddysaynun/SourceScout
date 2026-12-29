import { t as tr, english } from "./i18n.js";
import { el, icon } from "./ui.js";
import { compact, synonyms, keywords, identifier } from "./query.js";
import { looksLikeLink, sharedLink, linkProviders } from "./links.js";
import { picks } from "./picks.js";

// Feed decoration and ratings are not part of a title. Keep season numbers,
// release years and meaningful qualifiers. Result details retain the original.
export function titleFor(kind, text) {
  const clean =
    kind === "film"
      ? text
          .replace(/^(?:[\p{Extended_Pictographic}\uFE0F\u200D]+\s*)+/u, "")
          .replace(
            /^(?:[\[【](?:电影|电视剧|剧集|动画|动漫|纪录片|综艺)[\]】]|(?:电影|电视剧|剧集|动画|动漫|纪录片|综艺)\s*[：:])\s*/u,
            "",
          )
          .replace(/\s*[⭐★]\uFE0F?\s*\d+(?:\.\d+)?\s*$/u, "")
          .replace(/\s*[\[【](?:WEB[- ]?(?:DL|4K)|(?:国|粤|双)语中字|更至\d+集|内封简繁)[\]】]/gi, "")
          .trim() || text
      : text;
  return english && /\p{Script=Han}/u.test(clean)
    ? synonyms(kind, clean).find((n) => /^[a-z]/i.test(n)) || clean
    : clean;
}

const candidates = (kind, titles, boost = 0) =>
  titles.map((title) => ({
    title,
    kind,
    keys: [...new Set([title, ...synonyms(kind, title)].map(compact))],
    boost,
  }));
const editorial = Object.entries(picks).flatMap(([kind, titles]) =>
  candidates(kind === "systems" ? "software" : kind, titles, 4),
);

// One wrong character, insertion, deletion or adjacent transposition. No
// quadratic edit-distance matrix on every keystroke across the public titles.
function close(a, b) {
  if (Math.abs(a.length - b.length) > 1 || a.length < 3 || b.length < 3) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length)
    return (
      a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
    );
  return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(a.length < b.length));
}

export function suggest(kind, raw, home, index = []) {
  const text = raw.trim(),
    key = compact(text),
    id = identifier(text);
  if (id && (kind !== id.kind || text !== id.q)) return [{ kind: id.kind, title: id.q, type: id.type }];
  if (!key || looksLikeLink(text) || /[?&=@]/.test(text)) return [];
  const tokens = keywords(text);
  const dynamic = [...(home?.ready || []), ...(home?.trending || [])]
    .filter((v) => Object.hasOwn(picks, v.kind) && v.title?.length <= 150)
    .map((v) => candidates(v.kind, [v.title], 2)[0]);
  const hits = new Map();
  for (const pool of [editorial, dynamic, index]) {
    for (const row of pool) {
      if (row.kind !== kind && key.length < 2) continue;
      for (const [n, name] of row.keys.entries()) {
        const pos = name.indexOf(key);
        const rank =
          name === key
            ? 100
            : pos === 0
              ? 85
              : pos > 0
                ? 68
                : tokens.length > 1 && tokens.every((t) => name.includes(t))
                  ? 58
                  : key.length <= 48 && close(key, name)
                    ? 48
                    : 0;
        if (!rank) continue;
        const score =
          rank + row.boost + (row.kind === kind ? 8 : 0) - Math.log2(1 + name.length) - (n ? 2 : 0);
        const k = row.kind + ":" + row.keys[0];
        if (score > (hits.get(k)?.score ?? -Infinity))
          hits.set(k, {
            title: titleFor(row.kind, row.title),
            kind: row.kind,
            score,
            correction: rank === 48,
          });
      }
    }
  }
  return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, 6);
}

const loaded = new Map();
export function vocabulary(kind) {
  if (!["software", "book", "paper", "model"].includes(kind)) return Promise.resolve([]);
  if (!loaded.has(kind))
    loaded.set(
      kind,
      fetch("/generated/titles-" + kind + ".json")
        .then((r) => (r.ok ? r.json() : []))
        .then((titles) => candidates(kind, titles))
        .catch(() => []),
    );
  return loaded.get(kind);
}

// Keep focus and the user's composing text in the input. Keyboard selection
// is explicit. A late vocabulary response must not reopen a dismissed menu.
export function attachSuggestions(input, list, context, choose, label) {
  let active = -1,
    revision = 0,
    choices = [],
    composing = false;
  function dismiss() {
    revision++;
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  }
  function draw(rows) {
    choices = rows;
    list.replaceChildren(
      ...rows.map((v, i) => {
        const option = el("div", "", "suggestion");
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.id = "choice-" + i;
        option.append(icon(v.local ? "lock" : v.kind), el("span", v.local || v.title, "pickTitle"));
        const category = v.local ? tr("本机识别") : label(v.kind);
        option.append(el("small", v.correction ? tr("可能想搜 · ") + category : category), icon("enter", 15));
        option.onmousedown = (e) => e.preventDefault();
        option.onclick = () => accept(v);
        return option;
      }),
    );
    list.hidden = !rows.length;
    list.scrollTop = 0;
    input.setAttribute("aria-expanded", String(!list.hidden));
  }
  function accept(v) {
    dismiss();
    choose(v);
  }
  function refresh() {
    dismiss();
    if (composing || document.activeElement !== input || !input.value.trim()) return;
    const { kind, home } = context();
    const value = input.value;
    const id = revision;
    const direct = sharedLink(value.trim());
    if (direct)
      return draw([{ kind: direct.kind || kind, title: direct.url, local: linkProviders[direct.type] }]);
    draw(suggest(kind, value, home));
    if (value.trim().length >= 2 && !identifier(value) && !looksLikeLink(value) && !/[?&=@]/.test(value))
      vocabulary(kind).then((index) => {
        if (id === revision && active < 0 && index.length && !list.matches(":hover"))
          draw(suggest(kind, value, home, index));
      });
  }
  input.addEventListener("compositionstart", () => {
    composing = true;
    dismiss();
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    refresh();
  });
  input.addEventListener("input", refresh);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing || composing) return;
    if (e.key === "Escape" && !list.hidden) {
      e.preventDefault();
      dismiss();
      return;
    }
    const move = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (move && list.hidden) refresh();
    if (list.hidden) return;
    if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      accept(choices[active]);
    }
    if (!move) return;
    e.preventDefault();
    list.children[active]?.setAttribute("aria-selected", "false");
    active =
      active === -1 ? (move > 0 ? 0 : choices.length - 1) : (active + move + choices.length) % choices.length;
    const option = list.children[active];
    input.setAttribute("aria-activedescendant", option.id);
    option.setAttribute("aria-selected", "true");
    option.scrollIntoView({ block: "nearest" });
  });
  input.addEventListener("blur", dismiss);
  return dismiss;
}
