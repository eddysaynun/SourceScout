import { item, readJSON } from "./common.js";
import { matchesTitle } from "./relevance.js";
import { preprints } from "./arxiv.js";
import { identifier, synonyms } from "../web/query.js";

const enc = encodeURIComponent;
const clean = (text, length) =>
  typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, length) : "";

// Keep the same fields for every registry and in cached search results.
// List the first credited creator, as for the arXiv records.
function credit(creator, year) {
  const name =
    creator?.display_name ||
    [creator?.given || creator?.givenName, creator?.family || creator?.familyName]
      .filter(Boolean)
      .join(" ") ||
    creator?.name;
  const author = clean(name, 100);
  return {
    ...(author && { author }),
    ...(Number.isInteger(year) && year > 0 && year < 3000 && { year: String(year) }),
  };
}
const crossrefCredit = (v) => credit(v.author?.[0], v.published?.["date-parts"]?.[0]?.[0]);

function paper(q, title, doi, metadata) {
  const name = clean(title, 300);
  if (
    !name ||
    !matchesTitle(q, name) ||
    typeof doi !== "string" ||
    !/^10\.\d{4,9}\/[^\s?#]{1,240}$/i.test(doi)
  )
    return [];
  const id = doi.match(/^10\.48550\/arxiv\.(\d{4}\.\d{4,5})$/i)?.[1];
  const row = id
    ? item(name, "https://arxiv.org/pdf/" + id, "pdf")
    : item(name, "https://doi.org/" + doi.toLowerCase());
  return [{ ...row, ...metadata }];
}
function exact(doi, title, source, metadata) {
  const name = clean(title, 300);
  return name
    ? [{ ...item(name, "https://doi.org/" + doi), sources: [source], id_match: true, ...metadata }]
    : [];
}

// A different DOI in an otherwise valid response is not an exact match.
// Only try another registry when the first one has no record for this DOI.
async function byDOI(doi) {
  const registries = {
    crossref: async () => {
      const { message } = await readJSON("https://api.crossref.org/works/" + enc(doi), {
        signal: AbortSignal.timeout(4500),
      });
      if (message?.DOI?.toLowerCase() !== doi) return [];
      return exact(doi, message.title?.[0], "crossref", crossrefCredit(message));
    },
    datacite: async () => {
      const { data } = await readJSON("https://api.datacite.org/dois/" + doi.split("/").map(enc).join("/"), {
        signal: AbortSignal.timeout(4500),
      });
      if (data?.id?.toLowerCase() !== doi || !data.attributes) return [];
      const v = data.attributes;
      return exact(doi, v.titles?.[0]?.title, "datacite", credit(v.creators?.[0], v.publicationYear));
    },
  };
  const [primary, secondary] = doi.startsWith("10.5281/zenodo.")
    ? [registries.datacite, registries.crossref]
    : [registries.crossref, registries.datacite];
  try {
    return await primary();
  } catch (error) {
    if (error.message !== "HTTP 404") throw error;
    return secondary();
  }
}

async function zenodo(doi, id) {
  // Read only the record's public metadata, never its files. A concept DOI
  // and a particular deposited version are different research objects.
  const row = await readJSON("https://zenodo.org/api/records/" + id, { signal: AbortSignal.timeout(4000) });
  const v = row?.metadata;
  if (String(row?.id) !== id || !v || (row.doi || v.doi)?.toLowerCase() !== doi) return [];
  return exact(doi, v.title, "zenodo", credit(v.creators?.[0], Number(v.publication_date?.slice(0, 4))));
}

export function research(q, db) {
  const id = identifier(q.q);
  if (id?.type === "arxiv") return { arxiv: () => preprints(db, q) };
  if (id?.type === "doi") {
    const doi = id.q.toLowerCase();
    const record = doi.match(/^10\.5281\/zenodo\.([1-9]\d{0,14})$/)?.[1];
    return { doi: () => byDOI(doi), ...(record && { zenodo: () => zenodo(doi, record) }) };
  }
  const aliases = synonyms("paper", q.q);
  const title = aliases[0] || q.q;
  const query = enc(title);
  const jobs = {
    crossref: async () => {
      const data = await readJSON(
        "https://api.crossref.org/works?query.title=" + query + "&rows=5&select=title,DOI,author,published",
      );
      return data.message.items.flatMap((v) => paper(q, v.title?.[0], v.DOI, crossrefCredit(v)));
    },
    openalex: async () => {
      const data = await readJSON(
        "https://api.openalex.org/works?search=" +
          query +
          "&per_page=5&select=title,doi,authorships,publication_year",
      );
      return data.results.flatMap((v) =>
        paper(
          q,
          v.title,
          v.doi?.replace(/^https:\/\/doi\.org\//i, ""),
          credit(v.authorships?.[0]?.author, v.publication_year),
        ),
      );
    },
  };
  // Two editorial recommendations are not preprints. Give the article
  // itself a stable entry even when third-party metadata is unavailable.
  if (aliases.includes("10.1038/nature14539")) {
    jobs.nature = () => [
      { ...item(title, "https://doi.org/10.1038/nature14539"), author: "Yann LeCun", year: "2015" },
    ];
  } else if (aliases[0] === "The Illustrated Transformer") {
    jobs.alammar = () => [
      { ...item(title, "https://jalammar.github.io/illustrated-transformer/"), author: "Jay Alammar" },
    ];
  } else jobs.arxiv = () => preprints(db, q);
  return jobs;
}
