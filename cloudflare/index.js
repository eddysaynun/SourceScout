import { item, merge, now, shares } from "./common.js";
import { compatible, matchesTerm, plan } from "./relevance.js";
const types = ["catalog", "model", "torrent", "pdf", "iso", "installer"];

// Trigrams cover normalized Chinese, Latin and mixed titles. FTS does not
// index terms shorter than three Unicode code points, so keep exact scans
// for short queries. Operators and punctuation never enter MATCH.
export function queries(q) {
  const variants = plan(q);
  const keys = variants.map((v) => v.key),
    channels = q.channels.flatMap((c) => (c === "official" ? types : c));
  const anchors = variants.map((v) => v.parts.filter((t) => [...t].length >= 3));
  const full = anchors.every((parts) => parts.length);
  const phrase = anchors
    .map((parts) => "(" + parts.map((t) => '"' + t + '"').join(" AND ") + ")")
    .join(" OR ");
  const placeholders = keys.map(() => "?").join(",");
  // Use long words to narrow the FTS lookup, then verify short facets such as
  // "4K" against the same title before applying the per-channel cap.
  const verify = !full || anchors.some((parts, i) => parts.length !== variants[i].parts.length);
  const contains = (field) =>
    "(" + variants.map((v) => v.parts.map(() => "instr(" + field + ",?)>0").join(" AND ")).join(" OR ") + ")";
  const where = (fts, field) =>
    [...(full ? [fts + " MATCH ?"] : []), ...(verify ? [contains(field)] : [])].join(" AND ");
  const lookup = full ? "resource_fts CROSS JOIN resources r ON r.rowid=resource_fts.rowid" : "resources r";
  const values = [...(full ? [phrase] : []), ...(verify ? variants.flatMap((v) => v.parts) : [])];
  // Assemble just a small set of row IDs first. Rank within each drive before
  // applying the result cap, with known dead links at the back across drives.
  const sql = `WITH pool AS (
  SELECT r.rowid AS rid,r.channel,r.seen,r.term IN (${placeholders}) AS exact,
    CASE WHEN e.state IN ('listed','bytes','manifest','readable') THEN 0
         WHEN e.state IS NULL THEN 1
         WHEN e.state IN ('blocked','expired','missing') THEN 3 ELSE 2 END AS tier
  FROM ${lookup}
  LEFT JOIN evidence e ON e.url=r.url AND e.due>?
  WHERE ${where("resource_fts", "r.term")} AND r.kind=? AND r.channel IN (SELECT value FROM json_each(?))
 ), slots AS (
  SELECT *,row_number() OVER (PARTITION BY channel ORDER BY tier,exact DESC,seen DESC,rid) AS pos FROM pool
 )
 SELECT r.item FROM slots s CROSS JOIN resources r ON r.rowid=s.rid
 ORDER BY s.tier=3,s.pos,s.tier,s.exact DESC,s.seen DESC,s.rid LIMIT 72`;
  const index = full ? "catalog_fts CROSS JOIN catalogs c ON c.rowid=catalog_fts.rowid" : "catalogs c";
  const blocks =
    "SELECT c.content FROM " +
    index +
    " WHERE " +
    where("catalog_fts", "c.content") +
    " AND c.kind=? LIMIT 16";
  return [
    [sql, [...keys, now(), ...values, q.kind, JSON.stringify(channels)]],
    [blocks, [...values, q.kind]],
  ];
}

export async function indexed(db, q) {
  const rows = await db.batch(queries(q).map(([s, args]) => db.prepare(s).bind(...args)));
  const out = rows[0].results.map((r) => JSON.parse(r.item)).filter((v) => compatible(q, v.title));
  out.push(...catalogItems(q, rows[1].results, 90 - out.length));
  return merge(out).map((v) => (shares.includes(v.type) ? { ...v, state: "link" } : v));
}

export function catalogItems(q, blocks, limit) {
  const variants = plan(q);
  const out = [];
  for (const row of blocks) {
    if (!variants.some((v) => v.parts.every((t) => row.content.includes(t)))) continue;
    for (const line of row.content.split("\n")) {
      const [term, title, url, channel, source] = line.split("\t");
      if (!matchesTerm(variants, term) || !q.channels.includes(channel) || !compatible(q, title)) continue;
      const type =
        channel !== "official"
          ? channel
          : source === "public:papers"
            ? "pdf"
            : q.kind === "model"
              ? "model"
              : "catalog";
      out.push({
        ...item(title, url, type, channel === "official" ? "metadata" : "link"),
        sources: [source],
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}
