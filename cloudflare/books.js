import { item, norm } from "./common.js";
import { plan, matchesTerm, ranked } from "./relevance.js";

// Only a bucket number is sent to the static asset service. The alphabet,
// normalization and bucket calculation are shared with scripts/books.py.
const fold = (value) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "");
export function bucket(word) {
  let n = 0;
  for (const c of word) n = (n * 31 + c.codePointAt(0)) % 512;
  return n;
}

function anchor(text) {
  const words =
    fold(text)
      .replace(/([\u3400-\u9fff]+)/g, " $1 ")
      .match(/[\p{L}\p{N}]+/gu) || [];
  return words
    .filter((word) => word.length >= 2)
    .sort((a, b) => b.length - a.length)[0]
    ?.replace(/^([\u3400-\u9fff]{2}).*$/, "$1");
}

export async function books(assets, q) {
  const variants = plan(q);
  const anchors = [...new Set(variants.map((v) => anchor(v.text)).filter(Boolean))].slice(0, 4);
  const tests = variants.map((v) => ({ key: fold(v.key), parts: v.parts.map(fold) }));
  const chunks = await Promise.all(
    anchors.map(async (word) => {
      const url = "https://assets.local/generated/books/" + bucket(word) + ".json";
      const response = await assets.fetch(url);
      if (!response.ok) throw Error("Book index unavailable");
      const docs = await response.json();
      return Object.hasOwn(docs, word) ? docs[word] : [];
    }),
  );
  const rows = new Map();
  for (const chunk of chunks) {
    for (const [id, title, author, language] of chunk) {
      if (!Number.isSafeInteger(id) || id <= 0 || rows.has(id)) continue;
      if (!matchesTerm(tests, norm(fold(title + " " + author)))) continue;
      rows.set(id, {
        ...item(title, "https://www.gutenberg.org/ebooks/" + id),
        author,
        language,
        sources: ["public:gutenberg"],
      });
    }
  }
  return ranked(q, [...rows.values()], {}, 20);
}
