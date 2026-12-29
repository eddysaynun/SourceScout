import { item, readJSON } from "./common.js";
import { compatible } from "./relevance.js";
import { synonyms } from "../web/query.js";

const simple = (v, max = 260) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const year = (v) => String(v ?? "").match(/^(1[0-9]{3}|20[0-9]{2})(?:\b|$)/)?.[1];
const enc = encodeURIComponent;
const medium = { movies: "video", audio: "audio", image: "image", video: "video", texts: "text" };
function result(title, url, type, author, date, extra = {}) {
  return {
    ...item(simple(title), url),
    media: type,
    author: simple(Array.isArray(author) ? author[0] : author, 100),
    year: year(date),
    ...extra,
  };
}

// External catalogs return metadata only. Always construct the outbound
// page URL from a public object ID, never fetch a media or thumbnail URL.
export function media(q) {
  // Use one request per service. Prefer the original Latin query, then a
  // visitor-supplied translation, then a curated bilingual equivalent.
  const keyword =
    [q.q, ...(q.aliases || []), ...synonyms(q.kind, q.q)].find((text) => /^[A-Za-z]/.test(text)) || q.q;
  const text = keyword
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s.-]+/gu, " ")
    .trim();
  if (!text) return {};
  const sources = {
    archive: async () => {
      const type =
        q.kind === "film" ? "mediatype:movies" : "(mediatype:movies OR mediatype:audio OR mediatype:image)";
      const params = new URLSearchParams({
        q: 'title:("' + text + '") AND ' + type,
        rows: "12",
        output: "json",
      });
      for (const key of ["identifier", "title", "creator", "mediatype", "year"]) params.append("fl[]", key);
      const r = await readJSON("https://archive.org/advancedsearch.php?" + params);
      return r.response.docs
        .filter(
          (d) =>
            /^[a-zA-Z0-9_][\w.-]{0,160}$/.test(d.identifier) && simple(d.title) && compatible(q, d.title),
        )
        .map((d) =>
          result(
            d.title,
            "https://archive.org/details/" + d.identifier,
            medium[d.mediatype],
            d.creator,
            d.year,
          ),
        );
    },
    commons: async () => {
      const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        generator: "search",
        gsrsearch: text,
        gsrnamespace: "6",
        gsrlimit: "12",
        prop: "imageinfo",
        iiprop: "mime|size",
      });
      const r = await readJSON("https://commons.wikimedia.org/w/api.php?" + params);
      if (r.error) throw Error("Commons unavailable");
      return (r.query?.pages || [])
        .filter((p) => p.ns === 6 && p.title?.startsWith("File:") && compatible(q, p.title.slice(5)))
        .sort((a, b) => a.index - b.index)
        .map((p) => {
          const info = p.imageinfo?.[0] || {};
          const mime = info.mime?.split("/")[0];
          const format = p.title.match(/\.([a-z0-9]{2,6})$/i)?.[1].toUpperCase();
          const url =
            "https://commons.wikimedia.org/wiki/" +
            enc(p.title.replaceAll(" ", "_")).replace("File%3A", "File:");
          return result(p.title.slice(5), url, medium[mime], "", "", {
            format,
            size_bytes: Number.isSafeInteger(info.size) ? info.size : undefined,
          });
        });
    },
    nasa: async () => {
      const r = await readJSON(
        "https://images-api.nasa.gov/search?" + new URLSearchParams({ q: text, page_size: "12" }),
      );
      return r.collection.items
        .map((i) => i.data?.[0])
        .filter(
          (d) =>
            simple(d?.title) &&
            compatible(q, d.title) &&
            typeof d.nasa_id === "string" &&
            /^[\w][\w. -]{0,180}$/.test(d.nasa_id),
        )
        .map((d) =>
          result(
            d.title,
            "https://images.nasa.gov/details/" + enc(d.nasa_id),
            medium[d.media_type],
            d.photographer || d.center || "NASA",
            d.date_created,
          ),
        );
    },
  };
  if (q.kind === "film") return { archive: sources.archive };
  return Object.fromEntries(
    Object.entries(sources).filter(([key]) => q.channels.includes("official") || q.channels.includes(key)),
  );
}
