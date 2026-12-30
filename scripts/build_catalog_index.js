// Build read-only fallback records only from explicitly configured picks.
// Run after npm run build. Input and output stay in the ignored reports folder.
// No user history, online storage, or deployment credentials are used.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { catalogProfile } from "../cloudflare/catalog-profile.js";
import { indexedPicks } from "../cloudflare/catalog-index.js";
import { restrictedSearch } from "../cloudflare/restricted.js";

export function buildSelections(profile, records) {
  const bindings = {};
  for (const [kind, rows] of Object.entries(profile.picks)) {
    const binding = "CATALOG_INDEX_" + kind.toUpperCase();
    const entries = Object.create(null);
    // Give each term a first match before spending the remaining space.
    for (let pos = 0; pos < 5; pos++) {
      for (const pick of rows) {
        const q = pick[2] || pick[1];
        const item = records[kind]?.[q]?.[pos];
        if (!item) continue;
        const list = (entries[q] ??= []);
        list.push(item);
        if (Buffer.byteLength(JSON.stringify(entries)) > 4800) list.pop();
      }
    }
    bindings[binding] = JSON.stringify(entries);
    for (const [i, pick] of rows.entries()) {
      if (!indexedPicks(bindings, profile, kind, pick).length)
        throw Error("No usable result for " + kind + " pick " + (i + 1));
    }
  }
  return bindings;
}

async function build() {
  const dir = "reports/catalog-index";
  const profile = catalogProfile(await readFile(dir + "/profile.json", "utf8"));
  if (!profile?.picks) throw Error("Provide a catalog profile with picks.");
  const records = {};
  for (const [kind, rows] of Object.entries(profile.picks)) {
    records[kind] = Object.create(null);
    for (const pick of rows) {
      let result = await restrictedSearch(profile, kind, pick[0]);
      if (!result.items.length && result.unavailable.length)
        result = await restrictedSearch(profile, kind, pick[0]);
      records[kind][pick[2] || pick[1]] = result.items;
    }
    console.log(kind, rows.length);
  }
  const bindings = buildSelections(profile, records);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(dir + "/bindings.json", JSON.stringify(bindings), { mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await build();
