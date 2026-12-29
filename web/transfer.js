import { t as tr, english, count } from "./i18n.js";
import { categories, link, maxItems } from "./collection.js";

// A deliberately small paste format, one link per line. No HTML processing or
// metadata fetching. Reject malformed input as a unit so the user can fix it.
export function parseLines(text, existing) {
  const seen = new Set(existing.map((i) => i.url));
  const items = [],
    invalid = [];
  let duplicates = 0;
  for (const [n, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim().replace(/^[-*+]\s+/, "");
    if (!line) continue;
    if (line.length > 2500) {
      invalid.push(n + 1);
      continue;
    }
    const match =
      line.match(/^\[(.+?)\]\((https?:\/\/\S+)\)$/i) || line.match(/^(?:(.+?)\s+)?(https?:\/\/\S+)$/i);
    try {
      if (!match) throw Error();
      const url = link(match[2]);
      const title = match[1]?.trim() || new URL(url).hostname;
      if (title.length > 300) throw Error();
      if (seen.has(url)) duplicates++;
      else {
        items.push({ title, url });
        seen.add(url);
      }
    } catch {
      invalid.push(n + 1);
    }
  }
  if (invalid.length)
    throw Error(tr("请检查第 ") + invalid.slice(0, 6).join(english ? ", " : "、") + tr(" 行的链接和标题。"));
  if (items.length + existing.length > maxItems)
    throw Error(tr("此专题还可添加 ") + count(maxItems - existing.length, " 条资源。"));
  return { items, duplicates };
}

const literal = (s) => s.replace(/([\\`*_{}[\]<>!#|~])/g, "\\$1");
const quote = (s) =>
  literal(s)
    .split(/\r?\n/)
    .map((line) => "> " + line)
    .join("\n");
export function markdown(doc) {
  const lines = ["# " + literal(doc.title)];
  if (doc.description) lines.push(quote(doc.description));
  for (const item of doc.items) {
    lines.push("## [" + literal(item.title) + "](<" + item.url + ">)");
    lines.push(
      [tr(categories[item.kind]), ...item.tags.map((t) => "#" + literal(t)), item.private && tr("仅自己可见")]
        .filter(Boolean)
        .join(" · "),
    );
    if (item.note) lines.push(quote(item.note));
  }
  return lines.join("\n\n") + "\n";
}
