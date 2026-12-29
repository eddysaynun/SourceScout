import { library } from "./library.js";

const escape = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

// An unfurled link must show the published version only. Resolve the public
// API once and hand that same response to the reader without a second query.
export async function topicPage(req, env, path) {
  const shelf = path.startsWith("/u/");
  const endpoint = shelf ? "/api/shelves/" : "/api/topics/";
  const api = new Request(new URL(endpoint + path.slice(3), req.url), { headers: req.headers });
  const [asset, response] = await Promise.all([env.ASSETS.fetch(new URL("/", req.url)), library(api, env)]);
  const doc = await response.json();
  const lang = new URL(req.url).searchParams.get("lang");
  const english = lang === "en" || (lang !== "zh" && /^en\b/i.test(req.headers.get("accept-language")));
  const title = response.ok
    ? shelf && english
      ? doc.entries[0].author + "’s Library"
      : doc.title
    : english
      ? "Collection unavailable"
      : doc.error;
  const description = !response.ok
    ? ""
    : shelf
      ? doc.entries.length +
        (english
          ? doc.entries.length === 1
            ? " public collection · "
            : " public collections · "
          : " 个公开专题 · ") +
        doc.entries
          .slice(0, 3)
          .map((e) => e.title)
          .join(english ? ", " : "、")
      : (english
          ? doc.items.length + (doc.items.length === 1 ? " resource by " : " resources by ") + doc.author
          : doc.author + " 整理的 " + doc.items.length + " 条资源") +
        (doc.description ? " · " + doc.description.slice(0, 160) : "");
  const meta = [
    "<title>" + escape(title) + " · SourceScout</title>",
    '<meta property="og:title" content="' + escape(title) + '">',
    '<meta property="og:description" content="' + escape(description) + '">',
    '<meta property="og:site_name" content="SourceScout">',
    '<meta name="description" content="' + escape(description) + '">',
    '<link rel="preload" href="/library.css" as="style">',
  ].join("\n");
  const html = (await asset.text())
    .replace('<html lang="zh-CN">', english ? '<html lang="en">' : '<html lang="zh-CN">')
    .replace(/<title>.*?<\/title>/, () => meta)
    .replace('<main id="finder">', '<main id="finder" hidden>')
    .replace(
      "</body>",
      () => '<template id="sharedTopic">' + escape(JSON.stringify(doc)) + "</template></body>",
    );
  return new Response(req.method === "HEAD" ? null : html, {
    status: response.status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": doc.listed || (shelf && response.ok) ? "nofollow" : "noindex, nofollow",
    },
  });
}
