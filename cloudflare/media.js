import { item, readJSON } from "./common.js";
import { compatible, matchesTitle } from "./relevance.js";
import { synonyms } from "../web/query.js";
import { editionLanguages } from "../web/languages.js";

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

// Only query public metadata. Never fetch an attachment or a preview.
// Give a supplied translation priority over the built-in equivalents.
function catalogTerm(q) {
  const keyword =
    [q.q, ...(q.aliases || []), ...synonyms(q.kind, q.q)].find((text) => /^[A-Za-z]/.test(text)) || q.q;
  return keyword
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s.-]+/gu, " ")
    .trim();
}

async function archive(query, fields = []) {
  const params = new URLSearchParams({ q: query, rows: "12", output: "json" });
  for (const key of ["identifier", "title", "creator", "mediatype", "year", ...fields])
    params.append("fl[]", key);
  const r = await readJSON("https://archive.org/advancedsearch.php?" + params);
  return r.response.docs.filter(
    (d) =>
      typeof d.identifier === "string" && /^[a-zA-Z0-9_][\w.-]{0,160}$/.test(d.identifier) && simple(d.title),
  );
}

const list = (value) => (Array.isArray(value) ? value : [value]);
export async function archiveBooks(q, isbn) {
  const text = catalogTerm(q);
  if (!text) return [];
  const parts = text.match(/[\p{L}\p{N}]+/gu) || [];
  const creator =
    parts.length > 1 && parts.length <= 4
      ? parts.map((word) => 'creator:"' + word + '"').join(" AND ")
      : 'creator:"' + text + '"';
  const term = isbn ? "isbn:" + isbn : '(title:"' + text + '" OR (' + creator + "))";
  const rows = await archive("mediatype:texts AND " + term, isbn ? ["isbn", "language"] : ["language"]);
  const out = [];
  for (const d of rows) {
    if (d.mediatype !== "texts") continue;
    // Keep author searches useful with "last name, first name, dates" records.
    const authors = list(d.creator)
      .map((name) =>
        simple(name)
          .replace(/,\s*(?:\d{3,4}|b\.|d\.).*$/, "")
          .replace(/^([^,]+),\s*([^,]+)$/, "$2 $1"),
      )
      .filter(Boolean)
      .slice(0, 2);
    if (isbn) {
      if (!list(d.isbn).some((value) => String(value).replace(/[-\s]/g, "").toUpperCase() === isbn)) continue;
    } else if (!matchesTitle(q, d.title) && !authors.some((name) => matchesTitle(q, name + " " + d.title)))
      continue;
    out.push(
      result(d.title, "https://archive.org/details/" + d.identifier, "text", authors.join(", "), d.year, {
        language: editionLanguages(d.language).join("; "),
        ...(isbn ? { id_match: true } : {}),
      }),
    );
  }
  return out;
}

export function media(q) {
  const text = catalogTerm(q);
  if (!text) return {};
  const sources = {
    archive: async () => {
      const type =
        q.kind === "film" ? "mediatype:movies" : "(mediatype:movies OR mediatype:audio OR mediatype:image)";
      const rows = await archive('title:("' + text + '") AND ' + type);
      return rows
        .filter((d) => compatible(q, d.title))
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
      // File names have their own prefix index. Use it before resorting to a
      // full-text search. Do not retry a busy service or a rate-limit response.
      const read = async (parts) => {
        const params = new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...parts });
        const r = await readJSON("https://commons.wikimedia.org/w/api.php?" + params);
        if (r.error) throw Error(/busy|maxlag|ratelimit/.test(r.error.code) ? "busy" : "Commons unavailable");
        return r.query || {};
      };
      const valid = (p) => p.ns === 6 && p.title?.startsWith("File:") && compatible(q, p.title.slice(5));
      const prefix = text[0].toUpperCase() + text.slice(1);
      const resultSet = await read({
        list: "allimages",
        aiprefix: prefix,
        aiprop: "size|mime",
        ailimit: "12",
      });
      let entries = (resultSet.allimages || []).filter(valid);
      if (!entries.length) {
        const query = await read({
          generator: "search",
          gsrsearch: text,
          gsrnamespace: "6",
          gsrlimit: "12",
          prop: "imageinfo",
          iiprop: "mime|size",
        });
        entries = (query.pages || []).filter(valid).sort((a, b) => a.index - b.index);
      }
      return entries.map((p) => {
        const info = p.imageinfo?.[0] || p;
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
