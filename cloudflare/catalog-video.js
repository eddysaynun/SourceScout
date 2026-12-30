// Public directory records only. Require the listing's identifier to agree
// with the detail path and the requested work, including zero-padded codes.
import { dvdCode, videoTerms } from "./catalog-terms.js";
import { matches, plain, read, year } from "./restricted-catalogs.js";

const formats = {
  post: {
    block: /<h2\b[^>]*>\s*(<a\b[^>]*\brel="bookmark"[^>]*>[\s\S]*?<\/a>)\s*<\/h2>/gi,
    path: /^\/\d+\/([a-z0-9]+-\d{2,7})(?:-[^/?#]*)?\/$/i,
  },
  menu: {
    block: /<div class="card-body video-card__body">\s*(<a\b[^>]*>[\s\S]*?<\/a>)/gi,
    path: /^\/en\/([a-z0-9]+-\d{2,7})\/?$/i,
  },
  channel: {
    block: /<p class="inf">\s*(<a\b[^>]*>[\s\S]*?<\/a>)/gi,
    path: /^\/video\/\d+\/([a-z0-9]+-\d{2,7})(?:-[^/?#]*)?\/?$/i,
  },
};

const canonical = (v) => dvdCode(v) || v.toUpperCase();

async function listing(key, origin, url, code, names) {
  const html = await read(url, 4500);
  const { block, path } = formats[key];
  const rows = [];
  for (const [, anchor] of html.matchAll(block)) {
    if (/\sonclick=|\brel="[^"]*nofollow/i.test(anchor)) continue;
    const href = anchor.match(/\shref="([^"]+)"/)?.[1];
    if (!href || !URL.canParse(href, origin)) continue;
    const link = new URL(href, origin);
    if (link.origin !== origin || link.username || link.password || link.search || link.hash) continue;
    const id = link.pathname.match(path)?.[1];
    if (!id || (code && canonical(id) !== code)) continue;
    const heading = key === "menu" ? anchor.match(/<h5\b[^>]*>([\s\S]*?)<\/h5>/i)?.[1] : anchor;
    const title = plain(heading);
    const shown = title.match(/\b([a-z0-9]+-\d{2,7})(?!\d)/i)?.[1];
    if (!shown || canonical(shown) !== canonical(id)) continue;
    if (!code && !names.some((term) => matches(term, plain(anchor)))) continue;
    rows.push({
      title,
      code: canonical(id),
      year: year(anchor.match(/datetime="([^"]+)"/)?.[1]),
      url: link.href,
    });
  }
  return rows;
}

// This site's public lookup form returns a same-origin record location.
// Never follow a challenge, arbitrary redirect or download URL.
async function serial(origin, code) {
  const r = await fetch(origin + "/search", {
    method: "POST",
    body: new URLSearchParams({ sn: code }),
    headers: { "User-Agent": "SourceScout/1.0 (+https://sourcescout.heyedwardchen.com/)" },
    signal: AbortSignal.timeout(3200),
    redirect: "manual",
    cache: "no-store",
  });
  await r.body?.cancel();
  if (r.ok || r.status === 404) return [];
  if (![301, 302, 303].includes(r.status)) throw Error("HTTP " + r.status);
  const url = new URL(r.headers.get("location") || "/", origin);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/video\/[a-z0-9]{2,32}\/?$/i.test(url.pathname)
  )
    return [];
  const html = await read(url.href, 3300);
  const title = plain(html.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1]);
  if (!title || ![...title.matchAll(/\b([a-z]{2,12}-\d{2,6})(?!\d)/gi)].some((m) => canonical(m[1]) === code))
    return [];
  return [{ code, title, url: url.href }];
}

export function addVideoSources(profile, sources, q, code) {
  const terms = videoTerms(profile, q);
  for (const [key, { name, url: origin }] of Object.entries(profile.rules.sources.video)) {
    if (key === "serial") {
      if (code) sources.push([name, origin + "/", serial(origin, code)]);
      continue;
    }
    const value = code || (key === "menu" ? terms?.native : terms?.english) || q;
    const term = encodeURIComponent(value);
    const url =
      origin +
      (key === "post" ? "/?s=" + term : key === "menu" ? "/en/search/" + term : "/search/" + term + "/");
    sources.push([name, url, listing(key, origin, url, code, terms?.names || [q])]);
  }
}
