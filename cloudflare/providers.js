import { packages } from "./packages.js";
import { books } from "./books.js";
import { media, archiveBooks } from "./media.js";
import { preprints } from "./arxiv.js";
import { compatible, matchesTitle } from "./relevance.js";
import { identifier, modelName, synonyms } from "../web/query.js";
import { item, readJSON, download, norm, catalog, repo, modelScope } from "./common.js";

const enc = encodeURIComponent;
export function family(text) {
  const key = norm(text);
  if (["windows", "win11"].includes(key)) return "Windows 11";
  if (key === "win10") return "Windows 10";
  if (key === "arch") return "Arch Linux";
  return Object.keys(catalog.systems).find((name) => key.startsWith(norm(name)));
}
async function systems(q, os) {
  const url = catalog.systems[os],
    fallback = [item(os + " · 官方下载", url)];
  const ver = q.q.match(/\d+(?:\.\d+)*/)?.[0];
  switch (os) {
    case "Debian": {
      const base = "https://cdimage.debian.org/debian-cd/current/amd64/bt-cd/";
      const path = (await download(base)).match(/href="(debian-([0-9.]+)-amd64-netinst\.iso\.torrent)"/);
      if (path && (!ver || (path[2] + ".").startsWith(ver + ".")))
        return [item(path[1], base + path[1], "torrent")];
      break;
    }
    case "Arch Linux": {
      const m = (await download(url)).match(/href="(\/releng\/releases\/([0-9.]+)\/torrent\/)"/);
      if (m && (!ver || (m[2] + ".").startsWith(ver + ".")))
        return [
          item("Arch Linux " + m[2] + " x86_64.iso.torrent", "https://archlinux.org" + m[1], "torrent"),
        ];
      break;
    }
    case "Ubuntu": {
      if (!/^\d\d\.\d\d$/.test(ver || "")) break;
      const base = "https://releases.ubuntu.com/" + ver + "/";
      const files = Array.from(
        (await download(base)).matchAll(/href="(ubuntu-[0-9.]+-(desktop|live-server)-amd64\.iso\.torrent)"/g),
      )
        .filter(
          (m) => !/desktop|server/i.test(q.q) || m[2].includes(/server/i.test(q.q) ? "server" : "desktop"),
        )
        .map((m) => item(m[1], base + m[1], "torrent"));
      if (files.length) return files.reverse().slice(0, 6);
      break;
    }
    case "Fedora": {
      const releases = await readJSON("https://fedoraproject.org/releases.json");
      const r = releases
        .filter(
          (v) =>
            v.arch === "x86_64" &&
            v.variant === (/server/i.test(q.q) ? "Server" : "Workstation") &&
            /^\d+$/.test(v.version) &&
            (!ver || v.version === ver) &&
            v.link?.startsWith("https://download.fedoraproject.org/pub/fedora/linux/releases/") &&
            v.link.endsWith(".iso"),
        )
        .sort((a, b) => b.version - a.version)[0];
      if (r)
        return [
          {
            ...item("Fedora " + r.version + " " + r.variant + " x86_64.iso", r.link, "iso"),
            size_bytes: Number(r.size),
            reported_sha256: r.sha256,
          },
        ];
    }
  }
  return fallback;
}

function modelProviders(q) {
  const nameOrRepo = modelName(q.q);
  if (!nameOrRepo) return {};
  const [org, name] = nameOrRepo.includes("/") ? nameOrRepo.split("/") : ["", nameOrRepo];
  // A "family size" request may span several versioned names. Query the
  // family, then require a matching parameter count on the returned IDs.
  const family = org ? name : name.replace(/^([A-Za-z]+)-\d+(?:\.\d+)?[bm]$/i, "$1");
  const broad = name !== family;
  const intent = { ...q, q: broad ? name.replace("-", " ") : name };
  const model = (id, host) => ({
    ...item(id, host + id, "model"),
    ...(nameOrRepo.toLowerCase() === id.toLowerCase() && { id_match: true }),
  });
  const select = (ids) =>
    ids
      .filter(
        (id) =>
          typeof id === "string" &&
          repo.test(id) &&
          (!org || id.toLowerCase().startsWith(org.toLowerCase() + "/")) &&
          matchesTitle(intent, id.split("/")[1]),
      )
      .sort(
        (a, b) =>
          Number(b.toLowerCase() === nameOrRepo.toLowerCase()) -
          Number(a.toLowerCase() === nameOrRepo.toLowerCase()),
      )
      .slice(0, 6);
  const jobs = {
    huggingface: async () => {
      const list = await readJSON(
        "https://huggingface.co/api/models?search=" +
          enc(family) +
          "&sort=downloads&limit=" +
          (broad ? 40 : 12) +
          (org ? "&author=" + enc(org) : ""),
      );
      return select(list.filter((m) => !m.private && !m.gated).map((m) => m.id)).map((id) =>
        model(id, "https://huggingface.co/"),
      );
    },
    modelscope: async () => {
      const params = new URLSearchParams({
        search: family,
        page_number: "1",
        page_size: broad ? "30" : "12",
      });
      if (org) params.set("owner", org);
      const r = await modelScope("/openapi/v1/models?" + params);
      if (!r.success || !Array.isArray(r.data?.models)) throw Error("ModelScope unavailable");
      const ids = r.data.models
        .filter((m) => !m.private && !m.gated && typeof m.id === "string")
        .map((m) => m.id);
      return select(ids).map((id) => model(id, "https://modelscope.cn/models/"));
    },
  };
  if (!org || name.toLowerCase().startsWith(org.toLowerCase()))
    jobs.ollama = async () => {
      const library = name.toLowerCase().replace(/-\d+(?:\.\d+)?[bm]$/i, ""),
        html = await download("https://ollama.com/library/" + library);
      return [
        ...new Set(
          Array.from(html.matchAll(/href="\/library\/([\w.-]+:(?:latest|\d+(?:\.\d+)?[bm]))"/g), (m) => m[1]),
        ),
      ]
        .filter((id) => id.startsWith(library + ":") && matchesTitle(intent, id))
        .slice(0, 8)
        .map((id) => item(id, "https://ollama.com/library/" + id, "model"));
    };
  return jobs;
}

function paper(q, title, doi) {
  if (!title || !matchesTitle(q, title) || !/^10\.\d+\/.+/.test(doi)) return [];
  const id = doi.match(/^10\.48550\/arxiv\.(\d{4}\.\d{4,5})$/i)?.[1];
  return [id ? item(title, "https://arxiv.org/pdf/" + id, "pdf") : item(title, "https://doi.org/" + doi)];
}

// DataCite registers research data and software as well as publications.
// Avoid adding latency to successful Crossref lookups. Query another registry
// only when the first has no record for this exact DOI.
async function byDOI(value) {
  const doi = value.toLowerCase();
  const resolve = (title, source, year) => [
    {
      ...item(title, "https://doi.org/" + value),
      sources: [source],
      id_match: true,
      ...(Number.isInteger(year) && year > 0 && year < 3000 ? { year: String(year) } : {}),
    },
  ];
  const registries = {
    crossref: async () => {
      const { message } = await readJSON("https://api.crossref.org/works/" + enc(value), {
        signal: AbortSignal.timeout(4000),
      });
      const title = message?.title?.[0];
      if (typeof title !== "string" || !title || message.DOI?.toLowerCase() !== doi) return [];
      return resolve(title, "crossref", message.published?.["date-parts"]?.[0]?.[0]);
    },
    datacite: async () => {
      const { data } = await readJSON(
        "https://api.datacite.org/dois/" + value.split("/").map(enc).join("/"),
        { signal: AbortSignal.timeout(3000) },
      );
      const title = data?.attributes?.titles?.[0]?.title;
      if (typeof title !== "string" || !title || data.id?.toLowerCase() !== doi) return [];
      return resolve(title, "datacite", data.attributes.publicationYear);
    },
  };
  const [primary, secondary] = /^10\.5281\/zenodo\./.test(doi)
    ? [registries.datacite, registries.crossref]
    : [registries.crossref, registries.datacite];
  try {
    return await primary();
  } catch (error) {
    if (error.message !== "HTTP 404") throw error;
    return secondary();
  }
}

export function official(q, env = {}) {
  const id = identifier(q.q);
  const aliases = synonyms(q.kind, q.q);
  const query = enc(q.q);
  switch (q.kind) {
    case "film":
      return {
        ...media(q),
        wikidata: async () => {
          const data = await readJSON(
            "https://www.wikidata.org/w/api.php?action=wbsearchentities&language=" +
              (/[\u4e00-\u9fff]/.test(q.q) ? "zh" : "en") +
              "&format=json&search=" +
              query,
          );
          return data.search
            .filter((v) => matchesTitle(q, v.label))
            .map((v) => item(v.label, "https://www.wikidata.org/wiki/" + v.id));
        },
      };
    case "model":
      return modelProviders(q);
    case "software": {
      const os = family(q.q) || (aliases.length && family(aliases[0]));
      if (os)
        return { systems: () => systems(q, os).catch(() => [item(os + " · 官方下载", catalog.systems[os])]) };
      return {
        ...(catalog.software?.packages && env.ASSETS && { packages: () => packages(env.ASSETS, q) }),
        ...(/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(q.q) && {
          pypi: async () => {
            const data = await readJSON("https://pypi.org/pypi/" + query + "/json");
            const name = data.info?.name;
            if (!name || norm(name) !== norm(q.q) || !/^[a-z0-9][a-z0-9._-]+$/i.test(name)) return [];
            return [item(name, "https://pypi.org/project/" + name + "/")];
          },
          npm: async () => {
            const data = await readJSON("https://registry.npmjs.org/-/v1/search?text=" + query + "&size=5");
            return data.objects
              .map((o) => o.package?.name)
              .filter(
                (name) =>
                  typeof name === "string" &&
                  /^(?:@[a-z\d_.-]+\/)?[a-z\d._-]+$/.test(name) &&
                  norm(name.split("/").at(-1)) === norm(q.q),
              )
              .slice(0, 2)
              .map((name) => item(name, "https://www.npmjs.com/package/" + name));
          },
        }),
        github: async () => {
          if (!repo.test(q.q)) {
            const r = await readJSON("https://api.github.com/search/repositories?per_page=5&q=" + query);
            return r.items
              .filter((v) => repo.test(v.full_name) && matchesTitle(q, v.full_name))
              .map((v) => item(v.full_name, "https://github.com/" + v.full_name));
          }
          const project = { ...item(q.q, "https://github.com/" + q.q), id_match: true };
          let r;
          try {
            r = await readJSON("https://api.github.com/repos/" + q.q + "/releases/latest");
          } catch (e) {
            if (e.message !== "HTTP 404") throw e;
            const repoInfo = await readJSON("https://api.github.com/repos/" + q.q);
            return repoInfo.full_name?.toLowerCase() === q.q.toLowerCase() ? [project] : [];
          }
          return [
            project,
            ...(r.assets || [])
              .filter(
                (a) =>
                  /\.(exe|msi|dmg|deb|pkg|AppImage|zip|rpm)$/i.test(a.name) &&
                  a.browser_download_url?.startsWith("https://github.com/") &&
                  compatible(q, a.name),
              )
              .slice(0, 6)
              .map((a) => ({ ...item(a.name, a.browser_download_url, "installer"), size_bytes: a.size })),
          ];
        },
        homebrew: async () => {
          const name = (
            q.q.includes("/")
              ? q.aliases[0] || aliases.at(-1) || ""
              : aliases.find((t) => /^[a-z0-9-]+$/.test(t)) || q.q
          ).toLowerCase();
          if (!/^[a-z0-9-]+$/.test(name)) return [];
          const v = await readJSON("https://formulae.brew.sh/api/cask/" + name + ".json");
          return v.token === name && v.url.startsWith("https://")
            ? [{ ...item(v.token + " " + v.version, v.url, "installer"), reported_sha256: v.sha256 }]
            : [];
        },
      };
    }
    case "book":
      if (id?.type === "isbn")
        return {
          archive: () => archiveBooks(q, id.q),
          openlibrary: async () => {
            const key = "ISBN:" + id.q;
            const data = await readJSON(
              "https://openlibrary.org/api/books?bibkeys=" + key + "&format=json&jscmd=data",
            );
            const book = data[key];
            if (!book?.title || !/^\/books\/OL\d+M$/.test(book.key)) return [];
            return [
              {
                ...item(book.title, "https://openlibrary.org" + book.key),
                id_match: true,
                author: book.authors
                  ?.slice(0, 2)
                  .map((a) => a.name)
                  .filter(Boolean)
                  .join(", ")
                  .slice(0, 150),
                year: book.publish_date?.match(/\b(?:1[0-9]{3}|20[0-9]{2})\b/)?.[0],
              },
            ];
          },
        };
      return {
        archive: () => archiveBooks(q),
        ...(catalog.books && env.ASSETS && { gutenberg: () => books(env.ASSETS, q) }),
        openlibrary: async () =>
          (
            await readJSON(
              "https://openlibrary.org/search.json?q=" +
                enc(aliases.find((t) => /^[A-Z]/.test(t)) || q.q) +
                "&limit=8&fields=key,title,author_name,first_publish_year",
            )
          ).docs
            .filter(
              (v) =>
                typeof v.title === "string" &&
                /^\/works\/OL\d+W$/.test(v.key) &&
                (matchesTitle(q, v.title) ||
                  v.author_name?.slice(0, 2).some((a) => matchesTitle(q, a + " " + v.title))),
            )
            .map((v) => ({
              ...item(v.title, "https://openlibrary.org" + v.key),
              author: v.author_name?.slice(0, 2).join(", ").slice(0, 150),
              year: v.first_publish_year,
            })),
        wikisource: async () =>
          (
            await readJSON(
              "https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch=" +
                query +
                "&format=json&srlimit=5",
            )
          ).query.search
            .filter((v) => matchesTitle(q, v.title))
            .map((v) => item(v.title, "https://zh.wikisource.org/?curid=" + v.pageid)),
        d2l: async () =>
          matchesTitle(q, "动手学深度学习")
            ? Array.from(
                (await download("https://zh.d2l.ai/")).matchAll(
                  /href=["'](?:\.\/|\/)?(pdf\/[\w.-]+\.pdf)["']/g,
                ),
                (m) => item("动手学深度学习 " + m[1], "https://zh.d2l.ai/" + m[1], "pdf"),
              )
            : [],
      };
    case "paper":
      if (id?.type === "arxiv") return { arxiv: () => preprints(env.DB, q) };
      if (id?.type === "doi") return { doi: () => byDOI(id.q) };
      return {
        arxiv: () => preprints(env.DB, q),
        crossref: async () =>
          (
            await readJSON("https://api.crossref.org/works?query.title=" + query + "&rows=5&select=title,DOI")
          ).message.items.flatMap((v) => paper(q, v.title?.[0], v.DOI)),
        openalex: async () =>
          (
            await readJSON("https://api.openalex.org/works?search=" + query + "&per_page=5&select=title,doi")
          ).results.flatMap((v) => paper(q, v.title, v.doi?.replace("https://doi.org/", ""))),
      };
    default:
      return {};
  }
}
