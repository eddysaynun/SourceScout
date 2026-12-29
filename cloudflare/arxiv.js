import { download, item } from "./common.js";
import { matchesTitle } from "./relevance.js";
import { identifier, synonyms } from "../web/query.js";

// The shared lease limits this application's legacy API calls across all
// edge locations. A busy feed is skipped, never retried on another host.
export async function preprints(db, q) {
  const alias = synonyms("paper", q.q);
  const requested = identifier(q.q);
  const id = requested?.type === "arxiv" ? requested.q : alias.find((n) => n.startsWith("arXiv:"))?.slice(6);
  const known = id && synonyms("paper", "arxiv:" + id.split("v")[0])[0];
  if (known && !id.includes("v"))
    return [
      {
        ...item(known, "https://arxiv.org/pdf/" + id, "pdf"),
        ...(requested && { id_match: true }),
      },
    ];
  const title = (alias[0] || q.q).replace(/[^\p{L}\p{N} .-]+/gu, " ").trim();
  if (!title) return [];
  const params = new URLSearchParams(
    id
      ? { id_list: id }
      : {
          search_query: 'ti:"' + title + '"',
          start: "0",
          max_results: "6",
        },
  );
  const slot = await db
    .prepare(
      "INSERT INTO jobs VALUES('arxiv-api','null',unixepoch()+8) " +
        "ON CONFLICT(id) DO UPDATE SET updated=excluded.updated " +
        "WHERE updated <= unixepoch() RETURNING updated",
    )
    .first();
  if (!slot) {
    if (id) throw Error("arXiv busy");
    return [];
  }
  let xml;
  try {
    xml = await download(
      "https://export.arxiv.org/api/query?" + params,
      { signal: AbortSignal.timeout(4000) },
      300000,
    );
  } finally {
    await db
      .prepare("UPDATE jobs SET updated=unixepoch()+4 WHERE id='arxiv-api' AND updated=?")
      .bind(slot.updated)
      .run();
  }
  const results = [];
  for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const ref = entry.match(/<id>https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5})(v\d+)?<\/id>/);
    if (!ref || (id && id !== ref[1] && id !== ref[1] + ref[2])) continue;
    const value = (tag) =>
      (entry.match(new RegExp("<" + tag + ">([^<]*)</" + tag + ">"))?.[1] || "")
        .replaceAll("&amp;", "&")
        .replaceAll("&quot;", '"')
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 280);
    const name = value("title");
    if (!name || (!id && !matchesTitle(q, name))) continue;
    results.push({
      ...item(name, "https://arxiv.org/pdf/" + (id || ref[1]), "pdf"),
      author: value("name"),
      year: value("published").slice(0, 4),
      ...(requested && { id_match: true }),
    });
  }
  return results;
}
