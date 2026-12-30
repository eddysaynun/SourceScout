import { driveShares, matches, plain, read } from "./restricted-catalogs.js";

// Normalize the two standard text representations of a 20-byte identifier.
// Only its value and the catalog's record URL may leave this adapter.
function identifier(raw) {
  if (/^[a-f0-9]{40}$/i.test(raw)) return raw.toLowerCase();
  if (!/^[a-z2-7]{32}$/i.test(raw)) return;
  const bits = [...raw.toUpperCase()]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  return bits
    .match(/.{4}/g)
    .map((s) => parseInt(s, 2).toString(16))
    .join("");
}

async function records(feed, url, q) {
  const rss = await read(url, 4500);
  if (!rss.includes("<channel>") || !rss.includes("</channel>")) throw Error("Missing records");
  const rows = [];
  for (const [, body] of rss.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const category = plain(body.match(/<category>([^<]+)<\/category>/)?.[1]);
    if (!feed.genres.includes(category)) continue;
    const title = plain(body.match(/<title>([^<]+)<\/title>/)?.[1]);
    const page = body.match(/<guid>\s*<!\[CDATA\[([^\]]+)\]\]>\s*<\/guid>/)?.[1];
    if (
      !page?.startsWith(feed.url + "/details.php?id=") ||
      !/^\d{1,14}$/.test(page.split("=")[1]) ||
      page !== feed.url + "/details.php?id=" + page.split("=")[1] ||
      !title ||
      !matches(q, title)
    )
      continue;
    const hash = body.match(/magnet:\?xt=urn:btih:([a-z0-9]+)(?=[&"'])/i)?.[1];
    const infoHash = hash && identifier(hash);
    if (!infoHash) continue;
    const size = body.match(/Size:\s*(\d+(?:\.\d+)?\s*[KMGT]i?B)\b/i)?.[1];
    rows.push({ title, infoHash, size, url: page });
  }
  return rows;
}

export function addFileSources(profile, sources, kind, q) {
  const { channels, feed } = profile.rules.sources;
  if (kind === "magnet") {
    const params = "filter=" + feed.filters.join(",") + "&terms=" + encodeURIComponent(q);
    sources.push([
      feed.name,
      feed.url + "/search.php?" + params,
      records(feed, feed.url + "/rss.php?" + params, q),
    ]);
  }
  if (kind === "drive") {
    for (const name of channels) {
      const url = "https://t.me/s/" + name + "?q=" + encodeURIComponent(q);
      if (!sources.some(([id]) => id === name)) sources.push([name, url, driveShares(url, name, q)]);
    }
  }
}
