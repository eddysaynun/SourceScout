import { item, merge, now, shares, terms } from "./common.js";
const types = ["catalog", "model", "torrent", "pdf", "iso", "installer"];

// Trigrams cover normalized Chinese, Latin and mixed titles. FTS does not
// index terms shorter than three Unicode code points, so keep exact scans
// for short queries. Operators and punctuation never enter MATCH.
export function queries(q) {
  const keys = [...new Set(terms(q))],
    channels = q.channels.flatMap((c) => (c === "official" ? types : c));
  const full = keys.every((k) => [...k].length >= 3);
  const phrase = keys.map((k) => '"' + k + '"').join(" OR ");
  const placeholders = keys.map(() => "?").join(",");
  const contains = (field) => keys.map(() => "instr(" + field + ",?)>0").join(" OR ");
  const match = full ? "resource_fts MATCH ?" : "(" + contains("r.term") + ")";
  const lookup = full ? "resource_fts CROSS JOIN resources r ON r.rowid=resource_fts.rowid" : "resources r";
  const values = full ? [phrase] : keys;
  // Assemble just a small set of row IDs first. Rank within each drive before
  // applying the result cap, with known dead links at the back across drives.
  const sql = `WITH pool AS (
  SELECT r.rowid AS rid,r.channel,r.seen,r.term IN (${placeholders}) AS exact,
    CASE WHEN e.state IN ('listed','bytes','manifest','readable') THEN 0
         WHEN e.state IS NULL THEN 1
         WHEN e.state IN ('blocked','expired','missing') THEN 3 ELSE 2 END AS tier
  FROM ${lookup}
  LEFT JOIN evidence e ON e.url=r.url AND e.due>?
  WHERE ${match} AND r.kind=? AND r.channel IN (SELECT value FROM json_each(?))
 ), slots AS (
  SELECT *,row_number() OVER (PARTITION BY channel ORDER BY tier,exact DESC,seen DESC,rid) AS pos FROM pool
 )
 SELECT r.item FROM slots s CROSS JOIN resources r ON r.rowid=s.rid
 ORDER BY s.tier=3,s.pos,s.tier,s.exact DESC,s.seen DESC,s.rid LIMIT 72`;
  const blocks = full
    ? "SELECT c.content FROM catalog_fts CROSS JOIN catalogs c ON c.rowid=catalog_fts.rowid WHERE catalog_fts MATCH ? AND c.kind=? LIMIT 16"
    : "SELECT content FROM catalogs WHERE (" + contains("content") + ") AND kind=? LIMIT 16";
  return [
    [sql, [...keys, now(), ...values, q.kind, JSON.stringify(channels)]],
    [blocks, [...values, q.kind]],
  ];
}

export async function indexed(db, q) {
  const keys = terms(q);
  const rows = await db.batch(queries(q).map(([s, args]) => db.prepare(s).bind(...args)));
  const out = rows[0].results.map((r) => JSON.parse(r.item));
  for (const row of rows[1].results) {
    for (const line of row.content.split("\n")) {
      const [term, title, url, channel, source] = line.split("\t");
      if (!keys.some((k) => term.includes(k)) || !q.channels.includes(channel)) continue;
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
      if (out.length >= 90) break;
    }
    if (out.length >= 90) break;
  }
  return merge(out).map((v) => (shares.includes(v.type) ? { ...v, state: "link" } : v));
}
