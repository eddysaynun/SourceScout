// Keep the original web/ entry for local servers and for tabs opened before
// deployment. The Worker serves a separate output with stable feature URLs.
import { build, transform } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const output = "cloudflare/generated/site";
await rm(output, { recursive: true, force: true });
await cp("web", output, { recursive: true });
await mkdir(output + "/ui", { recursive: true });

// Only the modules shared across feature boundaries need explicit exports.
// A single module instance holds the language, selection and current account.
// ESM preserves live bindings when another feature updates the account.
const features = {
  app: ["app", "i18n", "ui", "query", "links", "picks", "suggest", "library-entry"],
  account: ["account", "forms", "avatar"],
  library: ["library"],
  restricted: ["restricted"],
  results: ["results"],
  compare: ["compare"],
};
const owners = new Map(
  Object.entries(features).flatMap(([entry, modules]) =>
    modules.map((name) => ["./" + name + ".js", "./" + entry + ".js"]),
  ),
);
const options = { minify: true, charset: "utf8", target: "es2022" };
for (const [entry, modules] of Object.entries(features)) {
  const entryFile = "./" + entry + ".js";
  const contents = modules.map((name) => 'export * from "./' + name + '.js";').join("\n");
  await build({
    ...options,
    stdin: { contents, resolveDir: path.resolve("web") },
    outfile: output + "/ui/" + entry + ".js",
    bundle: true,
    format: "esm",
    plugins: [
      {
        name: "feature-entries",
        setup(ctx) {
          ctx.onResolve({ filter: /^\.\// }, ({ path: file }) => {
            if (file === "./en.js" || file === "./generated/auth.js")
              return { path: "." + file, external: true };
            const owner = owners.get(file);
            if (owner && owner !== entryFile) return { path: owner, external: true };
          });
        },
      },
    ],
  });
}
for (const file of ["en.js", "style.css", "library.css"]) {
  const loader = file.split(".").at(-1);
  const { code } = await transform(await readFile("web/" + file, "utf8"), { ...options, loader });
  await writeFile(output + "/" + file, code);
}

// Local test servers can still run web/index.html without this build.
// The production page loads a single entry, then the requested feature.
const html = (await readFile("web/index.html", "utf8"))
  .replace(/^ *<link rel="modulepreload" [^>]+>\r?\n/gm, "")
  .replace('src="/app.js"', 'src="/ui/app.js"');
if (!html.includes('src="/ui/app.js"') || html.includes('rel="modulepreload"'))
  throw new Error("Check the production entry in web/index.html");
await writeFile(output + "/index.html", html);
