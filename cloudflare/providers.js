import { item, readJSON, download, norm, matches, catalog, repo, modelScope } from "./common.js";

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
  if (!repo.test(q.q) && !/^[\w-][\w.-]*$/.test(q.q)) return {};
  const [org, name] = q.q.includes("/") ? q.q.split("/") : ["", q.q];
  const select = (ids) =>
    ids
      .filter(
        (id) =>
          repo.test(id) &&
          (!org || id.toLowerCase().startsWith(org.toLowerCase() + "/")) &&
          norm(id.split("/")[1]).includes(norm(name)),
      )
      .slice(0, 6);
  const jobs = {
    huggingface: async () => {
      const list = await readJSON(
        "https://huggingface.co/api/models?search=" +
          enc(name) +
          "&sort=downloads&limit=8" +
          (org ? "&author=" + enc(org) : ""),
      );
      return select(list.map((m) => m.id)).map((id) => item(id, "https://huggingface.co/" + id, "model"));
    },
    modelscope: async () => {
      const params = new URLSearchParams({ search: name, page_number: "1", page_size: "12" });
      if (org) params.set("owner", org);
      const r = await modelScope("/openapi/v1/models?" + params);
      if (!r.success || !Array.isArray(r.data?.models)) throw Error("ModelScope unavailable");
      const ids = r.data.models
        .filter((m) => !m.private && !m.gated && typeof m.id === "string")
        .map((m) => m.id);
      return select(ids).map((id) => item(id, "https://modelscope.cn/models/" + id, "model"));
    },
  };
  if (!org || name.toLowerCase().startsWith(org.toLowerCase()))
    jobs.ollama = async () => {
      const family = name.toLowerCase(),
        html = await download("https://ollama.com/library/" + family);
      return [
        ...new Set(
          Array.from(html.matchAll(/href="\/library\/([\w.-]+:(?:latest|\d+(?:\.\d+)?[bm]))"/g), (m) => m[1]),
        ),
      ]
        .filter((id) => id.startsWith(family + ":"))
        .slice(0, 8)
        .map((id) => item(id, "https://ollama.com/library/" + id, "model"));
    };
  return jobs;
}

function paper(q, title, doi) {
  if (!title || !matches(q, title) || !/^10\.\d+\/.+/.test(doi)) return [];
  const id = doi.match(/^10\.48550\/arxiv\.(\d{4}\.\d{4,5})$/i)?.[1];
  return [id ? item(title, "https://arxiv.org/pdf/" + id, "pdf") : item(title, "https://doi.org/" + doi)];
}

export function official(q) {
  const query = enc(q.q);
  switch (q.kind) {
    case "film":
      return {
        wikidata: async () => {
          const data = await readJSON(
            "https://www.wikidata.org/w/api.php?action=wbsearchentities&language=" +
              (/[\u4e00-\u9fff]/.test(q.q) ? "zh" : "en") +
              "&format=json&search=" +
              query,
          );
          return data.search
            .filter((v) => matches(q, v.label))
            .map((v) => item(v.label, "https://www.wikidata.org/wiki/" + v.id));
        },
      };
    case "model":
      return modelProviders(q);
    case "software": {
      const os = family(q.q);
      if (os)
        return { systems: () => systems(q, os).catch(() => [item(os + " · 官方下载", catalog.systems[os])]) };
      return {
        github: async () => {
          if (!repo.test(q.q)) {
            const r = await readJSON("https://api.github.com/search/repositories?per_page=5&q=" + query);
            return r.items
              .filter((v) => repo.test(v.full_name) && matches(q, v.full_name))
              .map((v) => item(v.full_name, "https://github.com/" + v.full_name));
          }
          const r = await readJSON("https://api.github.com/repos/" + q.q + "/releases/latest");
          return (r.assets || [])
            .filter(
              (a) =>
                /\.(exe|msi|dmg|deb|pkg|AppImage|zip|rpm)$/i.test(a.name) &&
                a.browser_download_url.startsWith("https://github.com/"),
            )
            .slice(0, 6)
            .map((a) => ({ ...item(a.name, a.browser_download_url, "installer"), size_bytes: a.size }));
        },
        homebrew: async () => {
          const name = (q.q.includes("/") ? q.aliases[0] || "" : q.q).toLowerCase();
          if (!/^[a-z0-9-]+$/.test(name)) return [];
          const v = await readJSON("https://formulae.brew.sh/api/cask/" + name + ".json");
          return v.token === name && v.url.startsWith("https://")
            ? [{ ...item(v.token + " " + v.version, v.url, "installer"), reported_sha256: v.sha256 }]
            : [];
        },
      };
    }
    case "book":
      return {
        openlibrary: async () =>
          (
            await readJSON("https://openlibrary.org/search.json?title=" + query + "&limit=6&fields=key,title")
          ).docs
            .filter((v) => matches(q, v.title) && v.key.startsWith("/works/"))
            .map((v) => item(v.title, "https://openlibrary.org" + v.key)),
        wikisource: async () =>
          (
            await readJSON(
              "https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch=" +
                query +
                "&format=json&srlimit=5",
            )
          ).query.search
            .filter((v) => matches(q, v.title))
            .map((v) => item(v.title, "https://zh.wikisource.org/?curid=" + v.pageid)),
        d2l: async () =>
          matches(q, "动手学深度学习")
            ? Array.from(
                (await download("https://zh.d2l.ai/")).matchAll(
                  /href=["'](?:\.\/|\/)?(pdf\/[\w.-]+\.pdf)["']/g,
                ),
                (m) => item("动手学深度学习 " + m[1], "https://zh.d2l.ai/" + m[1], "pdf"),
              )
            : [],
      };
    case "paper":
      return {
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
