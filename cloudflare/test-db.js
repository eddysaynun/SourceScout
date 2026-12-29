import { readFileSync } from "node:fs";

export const sqlite = await import("node:sqlite").catch(() => null);
export function database() {
  const sql = new sqlite.DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  return {
    prepare(text) {
      const p = sql.prepare(text);
      const stmt = (...params) => ({
        bind: stmt,
        first: async () => p.get(...params),
        all: async () => ({ results: p.all(...params) }),
        run: async () => p.run(...params),
      });
      return stmt();
    },
    batch: (arr) => Promise.all(arr.map((s) => s.all())),
  };
}
