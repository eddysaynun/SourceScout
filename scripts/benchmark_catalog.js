// Offline known-item retrieval from a deterministic sample of built catalogs.
// No live providers, personal data or logs. One query per unique sampled title.
// Matching a title is measurable but says nothing about usage rights or availability.
import { catalog, merge } from "../cloudflare/common.js";
import { indexed } from "../cloudflare/index.js";
import { ranked } from "../cloudflare/relevance.js";
import { database } from "../cloudflare/test-db.js";
import { compact, keywords } from "../web/query.js";

const db = database();
const limit = 80;
const samples = new Map();
let seed = Number(process.env.SAMPLE_SEED || 74131);
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const insert = db.prepare("INSERT INTO catalogs VALUES(?,?,?,?,0)");
for (const [kind, blocks] of Object.entries(catalog.index)) {
  const titles = new Map();
  for (const { part, source, content } of blocks) {
    await insert.bind(source, kind, part, content).run();
    for (const row of content.split("\n")) {
      const [key, title] = row.split("\t");
      if (key.length >= 4 && title.length <= 160 && !/https?:|[?@&=]/i.test(title)) titles.set(key, title);
    }
  }
  if (!titles.size) continue;
  const shuffled = [...titles.values()];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  samples.set(kind, shuffled);
}

// Old single-query catalog branch, with empty resources table and equal source
// quality. Reproduce the original substring test and the same limits.
async function legacy(q) {
  const key = q.q.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const long = [...key].length >= 3;
  const sql = long
    ? "SELECT c.content FROM catalog_fts CROSS JOIN catalogs c ON c.rowid=catalog_fts.rowid WHERE catalog_fts MATCH ? AND c.kind=? LIMIT 16"
    : "SELECT content FROM catalogs WHERE instr(content,?)>0 AND kind=? LIMIT 16";
  const found = await db
    .prepare(sql)
    .bind(long ? '"' + key + '"' : key, q.kind)
    .all();
  const rows = [];
  for (const b of found.results) {
    for (const line of b.content.split("\n")) {
      const [term, title, url, type, source] = line.split("\t");
      if (term.includes(key) && q.channels.includes(type)) rows.push({ title, url, type, sources: [source] });
      if (rows.length === 90) break;
    }
    if (rows.length === 90) break;
  }
  return merge(rows);
}

for (const partial of [false, true]) {
  const total = { queries: 0, old: 0, current: 0, regressions: 0, first: 0 };
  for (const [kind, titles] of samples) {
    const channels = ["official", ...(catalog.channels[kind] || [])];
    const stats = { queries: 0, old: 0, current: 0, regressions: 0, first: 0 };
    const used = new Set();
    for (const title of titles) {
      const parts = keywords(title).filter((s) => s.length >= 2 && /\p{L}/u.test(s));
      if (partial && parts.length < 2) continue;
      const text = partial ? parts[0] + " " + parts.at(-1) : title;
      if (used.has(text)) continue;
      used.add(text);
      const q = { kind, q: text, aliases: [], channels, verify: false };
      const old = await legacy(q);
      const next = ranked(q, await indexed(db, q));
      const target = compact(title);
      const match = (row) => compact(row.title) === target;
      const a = old.slice(0, 5).some(match),
        b = next.slice(0, 5).some(match);
      stats.queries++;
      stats.old += Number(a);
      stats.current += Number(b);
      stats.first += Number(!!next[0] && match(next[0]));
      stats.regressions += Number(a && !b);
      if (process.argv.includes("--details") && !b)
        console.log(
          kind,
          partial ? "partial" : "full",
          text.slice(0, 60),
          target.slice(0, 75),
          a ? "regression" : "miss",
          next.length,
        );
      if (stats.queries === limit) break;
    }
    for (const k in stats) total[k] += stats[k];
    console.log(partial ? "partial" : "full", kind, stats);
  }
  console.log(partial ? "partial" : "full", "TOTAL", total);
}
