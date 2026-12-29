import { bucket } from "./books.js";
import { item, repo } from "./common.js";
import { synonyms } from "../web/query.js";

// Lookup in build-time Homebrew manifests. A release API failure should never
// erase a known upstream project. The build maps canonical IDs and short names
// to the same compact record. No user input is used as a path or hostname.
export async function packages(assets, q) {
  const requested = q.q.trim().toLowerCase();
  const exact = repo.test(requested);
  const terms = exact ? [requested] : [requested, ...q.aliases, ...synonyms("software", requested)];
  const groups = new Map();
  for (const term of terms) {
    const key = term.trim().toLowerCase().replace(/\s+/g, "");
    if (!/^[\w+][\w@+./-]{0,159}$/.test(key)) continue;
    const n = bucket(key) % 64;
    if (!groups.has(n) && groups.size >= 4) continue;
    if (!groups.has(n)) groups.set(n, new Set());
    groups.get(n).add(key);
  }
  const chunks = await Promise.all(
    [...groups].map(async ([n, keys]) => {
      const response = await assets.fetch("https://assets.local/generated/packages/" + n + ".json");
      if (!response.ok) throw Error("Package catalog unavailable");
      const data = await response.json();
      return [...keys].flatMap((key) => (Object.hasOwn(data, key) ? data[key] : []));
    }),
  );
  const found = new Map();
  for (const [family, token, project] of chunks.flat()) {
    if (!["cask", "formula"].includes(family) || !/^[a-z0-9+][a-z0-9@+_.-]{0,99}$/.test(token)) continue;
    if (exact && project?.toLowerCase() !== requested) continue;
    const link = "https://formulae.brew.sh/" + family + "/" + token;
    found.set(link, {
      ...item(token, link),
      sources: ["public:" + (family === "cask" ? "casks" : "formulae")],
    });
    if (project && repo.test(project)) {
      const url = "https://github.com/" + project;
      found.set(url, {
        ...item(project, url),
        ...(project.toLowerCase() === requested && { id_match: true }),
        sources: ["public:projects"],
      });
    }
  }
  return [...found.values()];
}
