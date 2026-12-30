// Build a private, read-only search directory from reviewed metadata snapshots.
// Run after npm run build with an ignored folder containing profile.json,
// rules.json, optional sources.json and snapshots/*.json ({kind, q, aliases?,
// items}). All links must come from actual listings. No user logs.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { catalogKinds, catalogProfile } from "../cloudflare/catalog-profile.js";
import { validatedItems, recordKey } from "../cloudflare/catalog-index.js";
import { text } from "../cloudflare/restricted-catalogs.js";
import { searchTerm } from "../web/restricted-query.js";

export function buildDirectory(profile, snapshots) {
  const { version } = profile.rules;
  const groups = new Map();
  for (const { kind, q, items, aliases = [] } of snapshots) {
    if (!catalogKinds.includes(kind) || !searchTerm(q) || !Array.isArray(items) || !Array.isArray(aliases))
      throw Error("Invalid metadata snapshot");
    if (!groups.has(kind)) groups.set(kind, new Map());
    const group = groups.get(kind);
    for (const row of items) {
      const [item] = validatedItems(profile, kind, [row], 1);
      if (!item) continue;
      const key = recordKey(kind, item, item.links[0].url);
      if (!key) continue;
      if (!group.has(key)) group.set(key, { ...item, links: [], tags: new Set() });
      const entry = group.get(key);
      if (item.code && item.title !== item.code && entry.title === entry.code) entry.title = item.title;
      for (const field of ["author", "year"]) if (!entry[field] && item[field]) entry[field] = item[field];
      for (const link of item.links) {
        if (!entry.links.some((v) => v.url === link.url)) entry.links.push(link);
      }
      const tags = Array.isArray(row.tags) ? row.tags : [];
      for (const term of [q, ...aliases, ...tags]) {
        if (searchTerm(term)) entry.tags.add(text(term));
      }
    }
  }
  const bulk = [];
  for (const [kind, entries] of groups) {
    const items = Array.from(entries.values(), (item) => ({ ...item, tags: [...item.tags] }));
    if (!items.length || items.length > 2500) throw Error("Check record count for " + kind);
    const value = JSON.stringify({ version, kind, items });
    if (Buffer.byteLength(value) > 2_000_000) throw Error("Directory too large for " + kind);
    bulk.push({ key: version + ":" + kind, value });
  }
  return bulk;
}

async function build(folder) {
  if (!folder) throw Error("Specify the private input folder");
  const read = (file) => readFile(folder + "/" + file, "utf8");
  const extra = await read("sources.json").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  const profile = catalogProfile(await read("profile.json"), await read("rules.json"), extra);
  if (!profile?.rules) throw Error("Invalid profile");
  const snapshots = [];
  for (const file of (await readdir(folder + "/snapshots")).sort()) {
    if (file.endsWith(".json")) snapshots.push(JSON.parse(await read("snapshots/" + file)));
  }
  const bulk = buildDirectory(profile, snapshots);
  for (const { value } of bulk) {
    const { kind, items } = JSON.parse(value);
    console.log(kind, items.length, Buffer.byteLength(value));
  }
  await writeFile(folder + "/directory.json", JSON.stringify(bulk), { mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await build(process.argv[2]);
