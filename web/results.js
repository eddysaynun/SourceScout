import { linkProviders, externalDrives, looksLikeLink } from "./links.js";
import { suggest } from "./suggest.js";
import { t as tr, english as isEnglish, locale, count } from "./i18n.js";
import { attributes } from "./attributes.js";
import { editionLanguages } from "./languages.js";
import { updateSelection } from "./selection.js";
import { compact, keywords, identifier, repo } from "./query.js";
import { channelNames } from "./picks.js";
import { $, el, icon } from "./ui.js";
import { bookmark, mark as refreshBookmark } from "./library-entry.js";

// No prefetch or proxying. Links are built only when a visitor opens this
// section. Keep direct paste URLs, aliases and credentials out of the links.
const searchSites = {
  film: [
    ["IMDb", "https://www.imdb.com/find/?q="],
    ["Internet Archive", "https://archive.org/search?query="],
  ],
  book: [
    ["Open Library", "https://openlibrary.org/search?q="],
    ["Project Gutenberg", "https://www.gutenberg.org/ebooks/search/?query="],
    ["Google Books", "https://books.google.com/books?q="],
  ],
  software: [
    ["GitHub", "https://github.com/search?type=repositories&q="],
    ["PyPI", "https://pypi.org/search/?q="],
    ["npm", "https://www.npmjs.com/search?q="],
  ],
  paper: [
    ["Google Scholar", "https://scholar.google.com/scholar?q="],
    ["Semantic Scholar", "https://www.semanticscholar.org/search?q="],
    ["arXiv", "https://arxiv.org/search/?searchtype=all&query="],
  ],
  model: [
    ["Hugging Face", "https://huggingface.co/models?search="],
    ["ModelScope", "https://modelscope.cn/models?name="],
    ["Ollama", "https://ollama.com/search?q="],
  ],
  media: [
    ["YouTube", "https://www.youtube.com/results?search_query="],
    ["Vimeo", "https://vimeo.com/search?q="],
    ["SoundCloud", "https://soundcloud.com/search?q="],
    ["Wikimedia Commons", "https://commons.wikimedia.org/wiki/Special:MediaSearch?search="],
    ["Internet Archive", "https://archive.org/search?query="],
  ],
};
function canSearchElsewhere() {
  return (
    started?.q &&
    !started.local &&
    !looksLikeLink(started.q) &&
    !/[?&=#]|token|password|密码/i.test(started.q)
  );
}
$("elsewhere").querySelector("summary").prepend(icon("down", 14));
$("elsewhere").ontoggle = () => {
  const box = $("searchSites");
  box.replaceChildren();
  if (!$("elsewhere").open || !canSearchElsewhere()) return;
  const id = identifier(started.q);
  const destinations = searchSites[kind].map(([name, url]) => [name, url + encodeURIComponent(started.q)]);
  if (kind === "software" && repo.test(started.q))
    destinations[0] = [tr("打开 GitHub 仓库"), "https://github.com/" + started.q];
  if (kind === "book" && id?.type === "isbn")
    destinations[0] = ["Open Library", "https://openlibrary.org/isbn/" + id.q];
  if (kind === "paper" && id?.type === "arxiv")
    destinations.unshift([tr("查看 arXiv 原文"), "https://arxiv.org/abs/" + id.q]);
  if (kind === "paper" && id?.type === "doi")
    destinations.unshift([tr("打开 DOI 链接"), "https://doi.org/" + id.q]);
  for (const [name, url] of destinations) {
    const link = el("a", name);
    link.href = url;
    link.rel = "noopener noreferrer";
    link.target = "_blank";
    link.append(icon("open", 14));
    box.append(link);
  }
};

const providerNames = {
  arxiv: "arXiv",
  doi: "DOI",
  datacite: "DataCite",
  zenodo: "Zenodo",
  nature: "Nature",
  alammar: "Jay Alammar",
  gutenberg: "Project Gutenberg",
  d1: "云端资源库",
  cloud: "云端目录",
  "web:dizhu": "网页搜索",
  "pan:tg": "公开频道",
  "pan:plugin": "网盘插件",
  "index:scenlinx": "Pan Resources",
  "index:acoooder": "AliyunPanShare",
  "index:leobba": "Quark Share",
  ollama: "Ollama",
  github: "GitHub",
  homebrew: "Homebrew",
  d2l: "动手学深度学习",
  wikidata: "Wikidata",
  wikisource: "维基文库",
  openlibrary: "Open Library",
  openalex: "OpenAlex",
  crossref: "Crossref",
  huggingface: "Hugging Face",
  modelscope: "ModelScope",
  systems: "系统官网",
  packages: "软件包目录",
  "public:casks": "Homebrew 目录",
  "public:formulae": "Homebrew 目录",
  "public:projects": "代码仓库目录",
  "public:papers": "每日论文",
  "public:gutenberg": "古登堡计划",
  "public:downloads": "Hugging Face 热门",
  "public:newmodels": "Hugging Face 更新",
  reference: "历史记录",
};
const methods = { api: "网盘 API", http: "HTTP 检测", browser: "浏览器检测", legacy: "历史检测" };
const status = {
  link: ["仅链接", ""],
  file_match: ["文件匹配", "pass"],
  bytes: ["文件可读", "pass"],
  readable: ["页面可读", "pass"],
  manifest: ["清单可见", "pass"],
  metadata: ["仅元数据", ""],
  unknown: ["无法确认", "warn"],
  listed: ["目录可读", "warn"],
  share_open: ["分享可读", "warn"],
  blocked: ["已屏蔽", "fail"],
  locked: ["访问受限", "warn"],
  expired: ["已失效", "fail"],
  missing: ["已失效", "fail"],
  wrong_type: ["类型不符", "fail"],
  unchecked: ["未检测", ""],
};
const detailText = {
  link: "尚未确认链接内容。",
  file_match: "目录中的名称与文件类型匹配，未下载文件。",
  listed: "目录中有目标格式的文件，文件名或目录名未匹配搜索词，请核对内容。",
  manifest: "仓库列出了权重文件，未下载权重。",
  bytes: "文件开头可读取，未检查完整文件。",
  metadata: "仅返回目录信息。",
  readable: "已检查标题和页面正文标记。",
  wrong_type: "当前目录未发现需要的文件类型。",
  unknown: "本次未能确认，请稍后重试。",
  locked: "需要登录、提取码或额外访问权限。",
};
const reasons = {
  queued: "后台检测中，完成后自动更新。",
  "rate limited": "网盘暂时限制请求，请稍后再试。",
  "partial directory": "只检查了部分目录。",
  limit: "本轮检测已结束。",
  "share blocked": "网盘明确提示该分享内容无法访问。",
  "share cancelled or invalid": "网盘提示分享已取消、过期或链接无效。",
  "directory visible": "可以查看分享目录，尚未核对到目标文件。",
  "incorrect code": "网盘提示链接自带的提取码或访问码错误。",
  "code required": "需要提取码或访问码，未能读取目录。",
  "login or challenge": "网盘要求登录或完成安全验证。",
  "unsupported share URL": "暂不支持检测这种分享地址。",
  "share HTTP error": "分享页请求失败，未判定为失效。",
  "unrecognized share page": "未能识别分享页，未判定为失效。",
  TimeoutError: "网盘响应超时，请稍后重试。",
  "unexpected content": "响应内容与预期格式不符。",
  "host not on probe allowlist": "此主机不在检测范围内。",
};
let kind,
  current = null,
  watching = null,
  submittingChecks = false,
  pendingChecks = 0,
  quotaReached = false,
  rows = new Map(),
  stats = new Map(),
  started,
  message = "";
const extensions = {
  media: ["JPG", "JPEG", "PNG", "SVG", "MP3", "WAV", "WEBM", "MOV", "MP4"],
  film: ["MP4", "MKV", "AVI", "MOV", "M4V", "WEBM", "TS"],
  book: ["PDF", "EPUB", "MOBI", "AZW3", "DJVU"],
  paper: ["PDF"],
  software: ["DMG", "PKG", "EXE", "DEB", "RPM", "MSI", "APPIMAGE", "TORRENT", "ISO"],
  model: ["GGUF", "SAFETENSORS"],
};
function ext(name) {
  return name.match(/\.([a-z0-9]{1,12})$/i)?.[1].toUpperCase();
}
function bytes(n) {
  n = Number(n);
  if (!Number.isFinite(n) || n <= 0) return "—";
  let u = 0;
  while (n >= 1024 && u < 4) {
    n /= 1024;
    u++;
  }
  return Number(n.toFixed(2)) + " " + ["B", "KB", "MB", "GB", "TB"][u];
}
function human(s) {
  if (!s) return "—";
  if (s === "文件夹") return tr(s);
  if (isEnglish && /^\d+ 项$/.test(s)) return s.replace("项", "items");
  if (/^\d+$/.test(s)) return bytes(Number(s));
  return String(s).replace(/^([\d.]+)\s*([KMGT])B?$/i, "$1 $2B");
}
function sizeBytes(s) {
  const m = String(s)
    .trim()
    .match(/^([\d.]+)\s*([KMGT]?)I?B?$/i);
  return m ? Number(m[1]) * 1024 ** " KMGT".indexOf(m[2].toUpperCase()) : 0;
}
// The search snapshot is immutable. Reuse parsed sizes and formats across
// filters, sorting and subsequent polls until this result actually changes.
const dimensionsByItem = new WeakMap();
const formatLabel = (v) => tr({ video: "视频", image: "图片", audio: "音频", text: "文本" }[v] || v);

function dimensions(v) {
  if (dimensionsByItem.has(v)) return dimensionsByItem.get(v);
  const files = (v.files || []).filter((f) => f.size !== "文件夹" && !String(f.size).endsWith("项"));
  const matches = files.filter((f) => extensions[kind].includes(ext(f.name)));
  const main = matches.length ? matches : files;
  const formats = [...new Set(main.map((f) => ext(f.name)).filter(Boolean))];
  if (!formats.length) {
    const fallback =
      v.format ||
      v.media ||
      { reading: "网页", pdf: "PDF", iso: "ISO", torrent: "TORRENT", magnet: "MAGNET", ed2k: "ED2K" }[v.type];
    const format = fallback || (v.type === "installer" && ext(v.url.split("?")[0]));
    if (format) formats.push(format);
  }
  let total = Number(v.size_bytes) || 0;
  const sizes = main.map((f) => sizeBytes(f.size));
  // A manifest can have many more shards than its ten-file preview.
  if (!total && sizes.length && sizes.every((n) => n > 0)) total = sizes.reduce((a, b) => a + b, 0);
  const size = bytes(total);
  const range = !total
    ? "unknown"
    : total < 100 * 1024 ** 2
      ? "small"
      : total < 1024 ** 3
        ? "medium"
        : total < 5 * 1024 ** 3
          ? "large"
          : "huge";
  const parsed = { total, size, range, formats: formats.length ? formats : ["未知格式"] };
  dimensionsByItem.set(v, parsed);
  return parsed;
}
function providerName(n) {
  if (Object.hasOwn(linkProviders, n)) return linkProviders[n];
  return Object.hasOwn(providerNames, n) ? providerNames[n] : n.replace(/^(tg|plugin):/, "");
}
function provider(n) {
  return tr(providerName(n));
}
function sourceKey(v) {
  if (channelNames.has(v.type)) return channelNames.get(v.type);
  if (v.url.startsWith("https://www.gutenberg.org/")) return "Project Gutenberg";
  if (v.url.startsWith("https://github.com/")) return "GitHub";
  if (v.url.startsWith("https://formulae.brew.sh/")) return "Homebrew";
  if (v.url.startsWith("https://arxiv.org/")) return "arXiv";
  return v.sources.map(providerName).join(" / ");
}
function sourceLabel(key) {
  return key
    .split(" / ")
    .map((s) => tr(s))
    .join(" / ");
}
function source(v) {
  return sourceLabel(sourceKey(v));
}
function statusGroup(state) {
  if (state === "expired" || state === "missing") return "expired";
  return status[state]?.[1] === "pass" ? "pass" : state;
}
function displayName(v) {
  return (v.title || v.folder || v.url).replace(/^夸克网盘[丨|]/, "");
}
function reference(v) {
  if (kind !== "paper") return;
  const id = identifier(v.url);
  if (id?.kind === "paper") return (id.type === "arxiv" ? "arXiv " : "DOI ") + id.q;
}
const languages = new WeakMap(),
  namesByLocale = new Map();
function languageCodes(v) {
  if (!languages.has(v)) languages.set(v, editionLanguages(v.language));
  return languages.get(v);
}
function languageName(code) {
  if (!Intl.DisplayNames) return code.toUpperCase();
  const lang = locale();
  if (!namesByLocale.has(lang))
    namesByLocale.set(lang, new Intl.DisplayNames([lang], { type: "language", fallback: "none" }));
  return namesByLocale.get(lang).of(code) || code.toUpperCase();
}
function languageLabel(v, category) {
  return category === "book" ? languageCodes(v).map(languageName).join(" / ") : v.language?.toUpperCase();
}
function describe(v) {
  if (!/^https?:\/\//i.test(v.url)) return;
  let url;
  try {
    url = new URL(v.url);
  } catch {
    return;
  }
  if (url.username || url.password || url.href.length > 2048) return;
  const name = displayName(v);
  const { size, formats } = dimensions(v);
  const category = kind;
  const [label, tone] = v.reason === "queued" ? ["检测中", "wait"] : status[v.state] || status.unknown;
  return {
    raw: v,
    url: v.url,
    reference: reference(v),
    kind,
    tone,
    size,
    private: !!v.private || Object.hasOwn(externalDrives, v.type),
    get label() {
      return tr(label);
    },
    get origin() {
      return source(v);
    },
    get language() {
      return languageLabel(v, category);
    },
    get method() {
      return tr(methods[v.method]);
    },
    get format() {
      return formats[0] === "未知格式" ? "—" : formats.map(formatLabel).join(" / ");
    },
    title: (name === v.url ? url.hostname : name).slice(0, 300),
    get specs() {
      return attributes(
        category,
        [name, v.folder, v.year, ...(v.files || []).map((f) => f.name)].filter(Boolean).join(" "),
      );
    },
    get preview() {
      return v.files?.map((f) => f.name + "  " + human(f.size));
    },
  };
}
function row(v, article, { size, formats }, [label, tone]) {
  if (v.reason === "queued") [label, tone] = [tr("检测中"), "wait"];
  const format = formats[0] === "未知格式" ? "—" : formats.map(formatLabel).join(" / ");
  const line = el("div", "", "line"),
    title = el("button", "", "title"),
    glyph = el("span", "", "glyph");
  glyph.append(icon(kind, 19));
  const labelText = displayName(v);
  const titleText = el("span", labelText, "resultTitle");
  const credit = [v.author, v.year, languageLabel(v, kind)].filter(Boolean).join(" · ");
  if (credit) titleText.append(el("small", credit));
  if (v.type === "catalog" && v.url.includes("wikidata.org/"))
    titleText.append(el("small", v.url.split("/").slice(-1)[0]));
  const identity = el("div", "", "identity");
  title.append(glyph, titleText, icon("down", 14));
  identity.append(title);
  title.title = tr("查看文件与来源");
  const state = el(v.can_check ? "button" : "span", "", `state ${tone}`);
  label = tr(label);
  const method = tr(methods[v.method]);
  if (v.can_check) {
    state.type = "button";
    state.classList.add("checkOne");
    state.title = tr("检测此链接");
    state.append(icon("refresh", 14), tr("检测链接"));
    state.onclick = () => moreChecks(v.url);
  } else {
    state.title = [method, tr(reasons[v.reason]) || tr(detailText[v.state]) || label]
      .filter(Boolean)
      .join(" · ");
    const mark = icon(["pass", "fail", "wait"].includes(tone) ? tone : "info", 15);
    if (tone === "wait") mark.classList.add("spin");
    state.append(mark, label);
  }
  const tools = el("div", "", "tools"),
    detail = el("div", "", "detail");
  detail.hidden = article.dataset.open !== "yes";
  title.setAttribute("aria-expanded", String(!detail.hidden));
  title.onclick = () => {
    detail.hidden = !detail.hidden;
    article.dataset.open = detail.hidden ? "no" : "yes";
    if (!detail.hidden && !detail.hasChildNodes()) fillDetail();
    title.setAttribute("aria-expanded", String(!detail.hidden));
  };
  const src = el("span", source(v), "source");
  const evidence = v.sources.map(provider).join(" / ");
  src.title = evidence;
  if (channelNames.has(v.type)) {
    const first = v.sources.find((n) => /^(tg|plugin):/.test(n)) || v.sources[0];
    if (first && provider(first) !== source(v)) src.append(el("small", provider(first)));
  }
  line.append(identity, src, el("span", size, "size"), el("span", format), state, tools);
  const https = /^https:\/\//i.test(v.url);
  if (https || v.type === "magnet" || v.type === "ed2k") {
    const copy = el("button", "", "icon");
    const text = v.access_code ? v.url + tr(" 访问码 ") + v.access_code : v.url;
    copy.title = v.access_code ? tr("复制链接和访问码") : tr("复制链接");
    copy.setAttribute("aria-label", copy.title);
    copy.append(icon("copy", 17));
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.replaceChildren(icon("pass"));
        setTimeout(() => copy.replaceChildren(icon("copy", 17)), 1400);
      } catch {
        window.prompt(copy.title, text);
      }
    };
    tools.append(copy);
    if (https && tone !== "fail") {
      const link = el("a", "", "icon");
      link.href = v.url;
      link.rel = "noopener noreferrer";
      link.target = "_blank";
      link.title = tr("打开来源");
      link.setAttribute("aria-label", link.title);
      link.append(icon("open", 17));
      tools.append(link);
    }
  }
  article.choice = describe(v);
  if (article.choice)
    tools.prepend(bookmark(v.url, article.choice.title, kind, { private: article.choice.private }));
  function fillDetail() {
    const why = v.id_match
      ? tr("标识符匹配")
      : v.matched_by === "terms"
        ? tr("全部关键词匹配")
        : v.matched_by === "alias"
          ? tr("别名匹配")
          : v.matched_by === "author"
            ? tr("作者匹配")
            : "";
    const id = article.choice?.reference;
    const origin = id?.startsWith(evidence + " ") ? "" : evidence;
    detail.append(el("p", [origin, id, why].filter(Boolean).join(" · "), "provenance"));
    const reason = v.local
      ? tr("仅在本机识别，未检测链接内容。")
      : tr(reasons[v.reason]) || tr(detailText[v.state]);
    if (reason) detail.append(el("p", reason));
    const score = el("p");
    score.hidden = true;
    detail.append(score);
    async function showQuality() {
      await loadQuality();
      const scored = v.sources.filter((n) => quality[n]);
      if (scored.length) {
        score.textContent = scored
          .map(
            (n) =>
              provider(n) +
              tr("　来源评分 ") +
              quality[n].score +
              (isEnglish ? " / 100 (" : " / 100（") +
              count(quality[n].samples, " 条检测）"),
          )
          .join("　");
        score.hidden = false;
      }
    }
    showQuality();
    if (v.checked_at) {
      const at = new Date(v.checked_at * 1000).toLocaleString(locale());
      const time = v.check_ms > 0 ? (v.check_ms / 1000).toFixed(1) + tr(" 秒") : "";
      const meta = el("p", [method || tr("上次检测"), at, time].filter(Boolean).join(" · "));
      if (v.expires_at)
        meta.title = tr("检测结果有效至 ") + new Date(v.expires_at * 1000).toLocaleString(locale());
      detail.append(meta);
    }
    if (v.access_code) detail.append(el("p", tr("访问码　") + v.access_code));
    if (v.folder) detail.append(el("p", v.folder));
    if (v.files?.length) {
      const list = el("ul");
      for (const f of v.files) {
        const li = el("li");
        li.append(el("div", f.name), el("span", human(f.size)));
        list.append(li);
      }
      detail.append(list);
    }
    if (v.reported_sha256) detail.append(el("p", "SHA-256　" + v.reported_sha256));
    if (v.possible_mirrors?.length)
      detail.append(el("p", v.reported_sha256 ? tr("另有相同摘要的下载地址") : tr("另有疑似重复的分享")));
    if (https || v.type === "magnet" || v.type === "ed2k") detail.append(el("p", v.url));
  }
  if (!detail.hidden) fillDetail();
  const focus = article.contains(document.activeElement) ? document.activeElement : null;
  article.replaceChildren(line, detail);
  if (focus) {
    const target = focus.classList.contains("bookmark") ? tools.querySelector(".bookmark") : title;
    target?.focus({ preventScroll: true });
  }
}
const filters = [...$("filters").querySelectorAll("select:not(#orderBy),input")];
$("filters").querySelector(".refine").prepend(icon("search", 17));
$("refine").oninput = render;
function clearFilters() {
  selectedFacets.clear();
  facetsExpanded = false;
  $("orderBy").value = "";
  for (const f of filters) f.value = "";
}
function syncOptions(select, values, label = formatLabel) {
  const list = [...values].sort((a, b) => a.localeCompare(b, locale()));
  const chosen = select.value;
  // Preserve an active filter while verification changes the available values.
  if (chosen && !values.has(chosen)) list.push(chosen);
  if (
    select.options.length === list.length + 1 &&
    list.every((v, i) => select.options[i + 1].value === v && select.options[i + 1].text === label(v))
  )
    return;
  select.replaceChildren(select.options[0], ...list.map((name) => new Option(label(name), name)));
  select.value = chosen;
}
function sourceError(error) {
  if (error === "busy" || /HTTP 503/.test(error)) return tr("来源繁忙");
  if (/timeout|deadline exceeded/i.test(error)) return tr("超时");
  if (/HTTP (401|403)/.test(error)) return tr("访问受限");
  if (/HTTP 429/.test(error)) return tr("请求过于频繁");
  return error.match(/HTTP \d{3}/)?.[0] || tr("请求失败");
}
const articles = new Map();
let searchText = new WeakMap();
let snapshot,
  stopped = false;
const selectedFacets = new Set(),
  parsedFacets = new WeakMap();
let facetsExpanded = false;
function tags(v) {
  let specs = parsedFacets.get(v);
  if (specs) return specs;
  const attrs = attributes(kind, [v.title, v.folder, v.year].filter(Boolean).join(" "));
  if (v.media && kind !== "book") attrs["介质"] = v.media;
  specs = Object.entries(attrs).flatMap(([k, value]) => value.split(" / ").map((s) => k + ":" + s));
  if (kind === "book") for (const code of languageCodes(v)) specs.push("语言:" + code);
  parsedFacets.set(v, specs);
  return specs;
}
function facetPass(v) {
  if (!selectedFacets.size) return true;
  const values = tags(v);
  for (const criterion of selectedFacets) {
    const prefix = criterion.split(":")[0] + ":";
    if (!values.some((key) => key.startsWith(prefix) && selectedFacets.has(key))) return false;
  }
  return true;
}
function renderFacets(counts) {
  const container = $("facets");
  const keys = [...counts.keys()].filter((k) => counts.get(k) < rows.size && !k.startsWith("年份:"));
  keys.sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  const shown = new Set([...(facetsExpanded ? keys : keys.slice(0, 8)), ...selectedFacets]);
  container.hidden = !shown.size;
  const prior = new Map([...container.children].map((b) => [b.dataset.key, b]));
  let previous;
  for (const key of shown) {
    const [field, name] = key.split(":");
    const b = prior.get(key) || el("button");
    b.type = "button";
    b.dataset.key = key;
    const label = field === "语言" ? languageName(name) : formatLabel(name);
    b.title = tr(field) + " · " + label;
    const total = String(counts.get(key) || 0);
    b.setAttribute("aria-label", b.title + " (" + total + ")");
    b.setAttribute("aria-pressed", String(selectedFacets.has(key)));
    b.replaceChildren(label, el("span", total));
    b.onclick = () => {
      if (!selectedFacets.delete(key)) selectedFacets.add(key);
      render();
    };
    if (!b.isConnected || b.previousElementSibling !== (previous || null)) {
      if (previous) previous.after(b);
      else container.prepend(b);
    }
    previous = b;
    prior.delete(key);
  }
  const extra = keys.slice(8).filter((key) => !selectedFacets.has(key));
  if (extra.length) {
    const more = prior.get("more") || el("button");
    more.type = "button";
    more.dataset.key = "more";
    more.textContent = facetsExpanded ? tr("收起") : tr("显示更多") + " (" + extra.length + ")";
    more.setAttribute("aria-expanded", String(facetsExpanded));
    more.onclick = (event) => {
      facetsExpanded = !facetsExpanded;
      renderFacets(counts);
      if (facetsExpanded && event.detail === 0)
        [...container.children].find((b) => b.dataset.key === extra[0])?.focus();
    };
    if (!more.isConnected) container.append(more);
    prior.delete("more");
  }
  for (const b of prior.values()) b.remove();
}
function includesTerms(v, terms) {
  if (!terms.length) return true;
  if (!searchText.has(v)) {
    const fields = [
      v.title,
      v.folder,
      v.author,
      v.year,
      v.language,
      source(v),
      ...v.sources,
      ...(v.files || []).map((f) => f.name),
    ];
    searchText.set(
      v,
      fields
        .filter(Boolean)
        .map((x) => compact(String(x)))
        .join(" "),
    );
  }
  return terms.every((t) => searchText.get(v).includes(t));
}
function render() {
  const container = $("rows"),
    previous = new Map([...container.children].map((a) => [a.dataset.url, a]));
  const sources = new Set(),
    formats = new Set(),
    counts = new Map();
  const src = $("sourceFilter").value,
    format = $("formatFilter").value,
    range = $("sizeFilter").value,
    state = $("statusFilter").value;
  const terms = keywords($("refine").value);
  const orderBy = $("orderBy").value;
  const shown = [];
  let pending = 0,
    unavailable = 0;
  // During a large stream, show the first confirmed matches above the
  // backlog. Once complete, preserve the server's mirror-aware ranking.
  const items = [...rows.values()];
  if (orderBy === "recent") items.sort((a, b) => (b.checked_at || 0) - (a.checked_at || 0));
  else if (orderBy) {
    const direction = orderBy === "asc" ? 1 : -1;
    items.sort((a, b) => {
      const x = dimensions(a).total,
        y = dimensions(b).total;
      return x && y ? (x - y) * direction : Number(!x) - Number(!y);
    });
  } else if (current && started.verify) {
    const order = (v) => (statusGroup(v.state) === "pass" ? 0 : v.state === "unchecked" ? 2 : 1);
    items.sort((a, b) => order(a) - order(b));
  }
  for (const v of items) {
    if (current && started.verify && v.state === "unchecked" && !v.reason && !state) {
      pending++;
      continue;
    }
    const d = dimensions(v),
      origin = sourceKey(v),
      group = statusGroup(v.state);
    const hiddenByDefault = group === "expired" || group === "blocked";
    if (hiddenByDefault) unavailable++;
    if (v.reason === "queued" && !state && !previous.has(v.url)) {
      pending++;
      continue;
    }
    sources.add(origin);
    if (!hiddenByDefault || state) for (const key of tags(v)) counts.set(key, (counts.get(key) || 0) + 1);
    for (const f of d.formats) formats.add(f);
    if (
      (src && src !== origin) ||
      (format && !d.formats.includes(format)) ||
      (range && range !== d.range) ||
      !includesTerms(v, terms) ||
      !facetPass(v) ||
      (state.startsWith("via:")
        ? v.method !== state.slice(4)
        : state
          ? state !== "all" && state !== group
          : hiddenByDefault)
    )
      continue;
    let article = articles.get(v.url);
    if (!article) {
      article = el("article");
      article.dataset.url = v.url;
      articles.set(v.url, article);
    }
    previous.delete(v.url);
    if (article.item !== v) {
      article.item = v;
      row(v, article, d, status[v.state] || status.unknown);
    } else if (!article.isConnected) {
      const button = article.querySelector(".bookmark");
      if (button) refreshBookmark(button);
    }
    shown.push(article);
  }
  const visible = shown.length;
  for (const a of previous.values()) a.remove();
  let cursor = container.firstElementChild;
  for (const article of shown) {
    if (article === cursor) cursor = cursor.nextElementSibling;
    else if (article.isConnected && container.moveBefore) container.moveBefore(article, cursor);
    else container.insertBefore(article, cursor);
  }
  updateSelection(shown, rows, describe);
  syncOptions($("sourceFilter"), sources, sourceLabel);
  syncOptions($("formatFilter"), formats);
  renderFacets(counts);
  const filtered = filters.some((f) => f.value) || selectedFacets.size > 0;
  for (const f of filters) f.classList.toggle("picked", !!f.value);
  const finished = rows.size - pending;
  $("filters").hidden = !finished && !filtered && (!pending || !!current);
  if (current) {
    const waiting = [...stats.values()].some((s) => !s);
    const phase = waiting ? tr("搜索中…") : pending ? tr("正在检测…") : tr("正在整理…");
    $("progress").textContent = pending ? pending + tr(" 条待检测 · ") + phase : phase;
  }
  $("statusFilter").options[0].textContent = unavailable
    ? tr("隐藏不可用 (") + unavailable + ")"
    : tr("隐藏不可用");
  $("clearFilters").hidden = !filtered && !orderBy;
  $("orderBy").classList.toggle("picked", !!orderBy);
  $("count").textContent = filtered ? visible + " / " + finished : visible;
  $("table").hidden = !visible;
  $("empty").hidden = !!visible;
  $("empty").textContent = stopped
    ? tr("已停止")
    : current
      ? pending
        ? tr("正在核对候选链接，检测完成后逐条显示…")
        : tr("正在查找匹配的资源…")
      : message
        ? ""
        : pending && !filtered
          ? tr("正在后台检测，可在状态筛选中查看待检测链接。")
          : !filtered && unavailable && unavailable === finished
            ? tr("已检测的链接均已失效或被屏蔽，可在状态筛选中查看。")
            : filtered
              ? tr("没有符合筛选条件的结果。")
              : tr("没有匹配的资源，试试其他关键词或类别。");
  $("recovery").hidden = !!visible || (!!current && !pending);
  if (!$("recovery").hidden) {
    const action = el("button");
    if (filtered) {
      action.textContent = tr("清除筛选");
      action.onclick = $("clearFilters").onclick;
    } else if (unavailable || pending) {
      action.textContent = tr(current ? "显示候选" : "显示全部状态");
      action.onclick = () => {
        $("statusFilter").value = "all";
        render();
      };
    } else {
      action.textContent = message || stopped ? tr("重试") : tr("调整搜索范围");
      action.onclick = () => {
        if (message || stopped) return $("form").requestSubmit();
        if ($("settings").hidden) $("options").click();
        $("channels").querySelector("button:not([hidden])")?.focus();
      };
    }
    $("recovery").replaceChildren(action);
    if (!rows.size && !current && started && !stopped && !started.local) {
      for (const hit of suggest(kind, started.q)
        .filter((h) => h.correction || h.kind !== kind)
        .slice(0, 2)) {
        const accept = el("button", tr("可能想搜") + " “" + hit.title + "”");
        accept.onclick = () => document.dispatchEvent(new CustomEvent("searchsuggestion", { detail: hit }));
        $("recovery").prepend(accept);
      }
    }
  }
  $("elsewhere").hidden = !!current || !canSearchElsewhere();
  $("stop").hidden = !current;
  const remaining = items.filter((v) => v.can_check && (!src || src === sourceKey(v))).length;
  const busy = submittingChecks || pendingChecks > 0;
  const more = $("moreChecks");
  more.hidden = !!current || (!remaining && !busy) || quotaReached;
  more.disabled = busy;
  const mark = icon("refresh", 15);
  if (busy) mark.classList.add("spin");
  more.replaceChildren(mark, busy ? tr("检测中") : tr("继续检测"));
  more.title = count(remaining, " 条链接可分批检测");
  for (const b of $("rows").querySelectorAll(".checkOne")) b.disabled = busy || quotaReached;
  $("error").hidden = !message;
  $("error").textContent = tr(message);
  const complete = [...stats.values()].filter(Boolean),
    bad = complete.filter((x) => x.error);
  $("sources").hidden = !stats.size;
  $("stats").textContent =
    complete.length +
    "/" +
    stats.size +
    (isEnglish ? (stats.size === 1 ? " source returned" : " sources returned") : " 个来源已返回") +
    (bad.length ? (isEnglish ? ", " : "，") + bad.length + tr(" 个异常") : "");
  $("providers").replaceChildren(
    ...[...stats].map(([n, s]) => {
      const part = el(
        "span",
        provider(n) + "　" + (!s ? tr("检索中") : s.error ? sourceError(s.error) : count(s.count, " 条")),
        s?.error ? "fail" : "",
      );
      if (s?.error) part.title = s.error;
      return part;
    }),
  );
}
$("filters").onchange = render;
$("clearFilters").onclick = () => {
  clearFilters();
  render();
};
export function stop(error) {
  stopped = !error;
  current = null;
  message = error;
  $("progress").textContent = error ? tr("搜索未完成") : tr("已停止");
  render();
}

export function resetResults() {
  started = snapshot = null;
  stopped = false;
  $("facets").hidden = true;
  $("elsewhere").hidden = true;
  $("elsewhere").open = false;
  $("searchSites").replaceChildren();
  watching?.abort();
  cancelAnimationFrame(nextRender);
  nextRender = current = watching = null;
  submittingChecks = quotaReached = false;
  pendingChecks = 0;
  message = "";
  rows.clear();
  articles.clear();
  stats.clear();
  clearFilters();
  $("rows").replaceChildren();
  $("clearFilters").hidden = true;
  updateSelection([], rows, describe);
  for (const id of ["table", "empty", "sources", "filters", "moreChecks", "recovery"]) $(id).hidden = true;
  $("count").textContent = "";
}
let nextRender;
function showSnapshot(data, first) {
  snapshot = { data, first };
  pendingChecks = data.pending || 0;
  quotaReached = data.pause === "quota";
  // Keep expanded rows and keyboard focus when an unrelated check finishes.
  rows = new Map(
    data.items.map((v) => {
      const prev = rows.get(v.url);
      return [
        v.url,
        prev &&
        prev.state === v.state &&
        prev.checked_at === v.checked_at &&
        JSON.stringify(prev) === JSON.stringify(v)
          ? prev
          : v,
      ];
    }),
  );
  for (const url of articles.keys()) if (!rows.has(url)) articles.delete(url);
  if (data.sources) stats = new Map(data.sources.map((s) => [s.source, s]));
  summarize(data, first);
}
function summarize(data, first) {
  if (started.local) {
    $("progress").textContent = tr("本机识别");
    return;
  }
  const summary = [];
  const listed = data.items.filter((v) => v.state === "listed" || v.state === "share_open").length;
  if (started.verify && data.verified_groups) summary.push(count(data.verified_groups, " 组通过检测"));
  if (listed) summary.push(count(listed, " 个目录可读"));
  const unchecked = data.items.filter((v) => v.state === "unchecked").length;
  if (data.pending) summary.push(count(data.pending, " 条后台检测中"));
  else if (started.verify && unchecked) summary.push(unchecked + tr(" 条未检测"));
  if (quotaReached) summary.push(tr("今日检测额度已用完"));
  else if (data.pause === "cooldown") summary.push(tr("网盘暂时限流，请稍后再试"));
  if (!summary.length) summary.push(tr("搜索完成"));
  if (data.mode === "catalog") summary.push(tr("仅搜索云端目录"));
  if (first && data.cached) summary.push(tr("缓存命中"));
  if (first) summary.push(data.ms < 100 ? tr("不到 0.1 秒") : (data.ms / 1000).toFixed(1) + tr(" 秒"));
  $("progress").textContent = summary.join(" · ");
}

$("moreChecks").onclick = () => moreChecks();
async function moreChecks(target) {
  if (current || submittingChecks || pendingChecks || quotaReached) return;
  const drive = [...channelNames].find(([, label]) => label === $("sourceFilter").value)?.[0];
  const request = started;
  watching?.abort();
  const controller = new AbortController();
  watching = controller;
  submittingChecks = true;
  message = "";
  render();
  try {
    const response = await fetch("/search/check", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...request, target, drive: target ? undefined : drive }),
    });
    if (controller.signal.aborted) return;
    if (!response.ok)
      throw Error(
        response.status === 404
          ? "搜索结果已过期，请重新搜索。"
          : response.status === 429
            ? "请求过于频繁，请稍后再试。"
            : "暂时无法检测，请稍后重试。",
      );
    const data = await response.json();
    if (controller.signal.aborted) return;
    showSnapshot(data, false);
    if (data.pending) watchChecks(request);
  } catch (error) {
    if (!controller.signal.aborted)
      message = error instanceof TypeError ? "暂时无法连接检测服务。" : error.message;
  } finally {
    if (!controller.signal.aborted) {
      submittingChecks = false;
      render();
    }
  }
}

function watchChecks(request) {
  const controller = new AbortController();
  watching = controller;
  const { signal } = controller;
  let failures = 0;
  async function poll() {
    if (signal.aborted) return;
    if (document.hidden || $("finder").hidden) {
      const resume = () => {
        if (document.hidden || $("finder").hidden) return;
        document.removeEventListener("visibilitychange", resume);
        window.removeEventListener("hashchange", resume);
        poll();
      };
      document.addEventListener("visibilitychange", resume, { signal });
      window.addEventListener("hashchange", resume, { signal });
      return;
    }
    try {
      const response = await fetch("/search/status", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (signal.aborted) return;
      failures = 0;
      showSnapshot(data, false);
      render();
      if (!data.pending) return;
    } catch {
      if (signal.aborted) return;
      if (++failures >= 3) {
        pendingChecks = 0;
        $("progress").textContent = tr("进度更新中断，请重新搜索");
        render();
        return;
      }
    }
    setTimeout(
      poll,
      failures || [...rows.values()].some((v) => statusGroup(v.state) === "pass") ? 3000 : 550,
    );
  }
  setTimeout(poll, 450);
}
function receive(type, data) {
  if (type === "start") stats = new Map(data.map((name) => [name, null]));
  if (type === "source") {
    stats.set(data.stat.source, data.stat);
    for (const item of data.items || []) {
      const prev = rows.get(item.url);
      if (prev) item.sources = [...new Set([...prev.sources, ...item.sources])];
      rows.set(item.url, prev?.checked_at && !item.checked_at ? { ...prev, sources: item.sources } : item);
    }
  }
  if (type === "checked") rows.set(data.url, data);
  if (type === "done") {
    current = null;
    showSnapshot(data, true);
    if (data.pending) watchChecks(started);
    if (!rows.size && data.sources.some((s) => s.error)) {
      message = data.sources.every((s) => s.error)
        ? "所有来源查询失败，请稍后重试。"
        : "部分来源查询失败，暂未找到结果。";
      $("sources").open = true;
    }
    cancelAnimationFrame(nextRender);
    nextRender = undefined;
    render();
  } else if (!nextRender) {
    nextRender = requestAnimationFrame(() => {
      nextRender = undefined;
      render();
    });
  }
}
export function localLink(category, link) {
  kind = category;
  started = { kind, local: true, verify: false };
  const name = linkProviders[link.type];
  const url = new URL(link.url);
  const slug = url.pathname.split("/").filter(Boolean).at(-1);
  let text = "";
  if (slug && /\.[a-z0-9]{2,5}$/i.test(slug)) {
    try {
      text = decodeURIComponent(slug).slice(0, 180);
    } catch {}
  }
  showSnapshot(
    {
      items: [{ ...link, title: text || name, sources: [link.type], local: true, state: "link" }],
      sources: [],
    },
    true,
  );
  render();
}

document.addEventListener("languagechange", () => {
  if (!started) return;
  searchText = new WeakMap();
  for (const article of articles.values()) article.item = null;
  if (snapshot) summarize(snapshot.data, snapshot.first);
  else if (!current) $("progress").textContent = tr(stopped ? "已停止" : "搜索未完成");
  render();
});

export async function stream(request, controller, response) {
  started = request;
  kind = request.kind;
  current = controller;
  const { signal } = controller;
  if (!response.ok) {
    if (response.status === 400) throw Error("请检查关键词和别名长度。");
    if (response.status === 429) throw Error("服务繁忙，请稍后再试。");
    if (response.status === 503) throw Error("搜索暂不可用，请稍后重试或更换来源。");
    throw Error("搜索请求失败，请稍后重试。");
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (signal.aborted) return;
    if (done) throw Error("连接中断，请重新搜索。");
    buffer += value;
    let i;
    while ((i = buffer.indexOf("\n\n")) !== -1) {
      const [event, line] = buffer.slice(0, i).split("\n");
      buffer = buffer.slice(i + 2);
      const type = event.slice(7);
      receive(type, JSON.parse(line.slice(6)));
      if (type === "done") return;
    }
  }
}
let quality = {},
  qualityRequest;
function loadQuality() {
  return (qualityRequest ??= fetch("/quality")
    .then((r) => (r.ok ? r.json() : {}))
    .then((data) => {
      quality = data;
    })
    .catch(() => {
      qualityRequest = null;
    }));
}
