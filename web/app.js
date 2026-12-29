"use strict";
const $ = (id) => document.getElementById(id);
const paths = {
  film: "M3 4h18v16H3z M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4M7 12h10",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  software: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  paper: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h6",
  model: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  refresh: "M20 7V3m0 4h-4M4 17v4m0-4h4M20 7a9 9 0 0 0-16 2m0 8a9 9 0 0 0 16-2",
  chart: "M4 19V13m6 6V9m6 10V5m5 14H2",
  rising: "M3 17l6-6 4 4 8-9m-6 0h6v6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  options:
    "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  moon: "M20.5 14a9 9 0 0 1-10.6-11A9.2 9.2 0 1 0 20.5 14Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5",
  pass: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
  fail: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9l6 6m0-6-6 6",
  wait: "M21 12a9 9 0 1 1-9-9",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 7v.3",
  open: "M14 3h7v7M21 3 10 14M18 14v6H4V6h6",
  copy: "M8 8h13v13H8zM4 15H3V3h12v1",
};
function icon(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    path = document.createElementNS(ns, "path");
  Object.entries({
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.8,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": true,
  }).forEach(([k, v]) => svg.setAttribute(k, v));
  path.setAttribute("d", paths[name]);
  svg.append(path);
  if (name === "wait") svg.classList.add("spin");
  return svg;
}
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
const kinds = {
  film: ["影视", "输入电影或剧集名称"],
  book: ["图书", "输入书名"],
  software: ["软件", "输入软件、系统或仓库名"],
  paper: ["论文", "输入完整论文标题"],
  model: ["AI 模型", "输入模型名或组织名/模型名"],
};
const suggestedAliases = {
  红楼梦: "紅樓夢",
  瘴气营地的青春性事与死亡: "Teenage Sex and Death at Camp Miasma",
  "obsproject/obs-studio": "obs",
};
const providerNames = {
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
  "public:casks": "Homebrew 目录",
  "public:papers": "每日论文",
  "public:gutenberg": "古登堡计划",
  "public:downloads": "Hugging Face 热门",
  "public:newmodels": "Hugging Face 更新",
  reference: "历史记录",
};
const channelNames = new Map([
  ["official", "官网与目录"],
  ["quark", "夸克网盘"],
  ["baidu", "百度网盘"],
  ["aliyun", "阿里云盘"],
  ["xunlei", "迅雷云盘"],
  ["115", "115 网盘"],
  ["123", "123 云盘"],
  ["uc", "UC 网盘"],
  ["tianyi", "天翼云盘"],
  ["mobile", "移动云盘"],
  ["pikpak", "PikPak"],
  ["magnet", "磁力链接"],
  ["ed2k", "电驴链接"],
]);
const methods = {api:"网盘 API",http:"HTTP 检测",browser:"浏览器检测",legacy:"历史检测"};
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
let kind = "film",
  categoryChosen = false,
  homeData = {},
  systemPicks = false,
  rotation = 0,
  current = null,
  watching = null,
  submittingChecks = false,
  pendingChecks = 0,
  quotaReached = false,
  rows = new Map(),
  stats = new Map(),
  started,
  message = "";
function theme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("theme").replaceChildren(icon(dark ? "sun" : "moon", 20));
  $("theme").setAttribute("aria-label", dark ? "切换浅色模式" : "切换深色模式");
}
theme(localStorage.getItem("theme") === "dark");
$("theme").onclick = () => {
  theme(document.documentElement.dataset.theme !== "dark");
  localStorage.setItem("theme", document.documentElement.dataset.theme);
};
$("lens").append(icon("search", 23));
$("options").append(icon("options", 21));
function settings(open) {
  $("settings").hidden = !open;
  $("options").setAttribute("aria-expanded", String(open));
}
$("options").onclick = () => settings($("settings").hidden);
// An empty selection means all available channels. The category defaults
// keep non-film queries on the existing official adapters unless opted in.
const selected = new Set();
let catalogChannels = { film: ["quark", "baidu", "aliyun", "xunlei", "115", "uc"] };
function channels() {
  return selected.size ? [...selected] : [...channelNames.keys()].filter(available);
}
function available(id) {
  return !id || id === "official" || !!catalogChannels[kind]?.includes(id);
}
function updateChannels() {
  for (const b of $("channels").children) {
    const id = b.dataset.id;
    b.disabled = !available(id);
    b.title = b.disabled ? "当前分类暂不支持" : "";
    b.setAttribute("aria-pressed", String(id ? selected.has(id) : !selected.size));
  }
  flagOptions();
}
function defaultChannels() {
  selected.clear();
  if (kind !== "film") selected.add("official");
  updateChannels();
}
for (const [id, name] of [["", "全部"], ...channelNames]) {
  const b = el("button", name);
  b.type = "button";
  b.dataset.id = id;
  b.onclick = () => {
    if (!id) selected.clear();
    else if (!selected.delete(id)) selected.add(id);
    if (selected.size === [...channelNames.keys()].filter(available).length) selected.clear();
    updateChannels();
  };
  $("channels").append(b);
}
function flagOptions() {
  $("q").setCustomValidity("");
  $("options").classList.toggle(
    "custom",
    (kind === "film" ? selected.size > 0 : selected.size !== 1 || !selected.has("official")) ||
      !$("check").checked ||
      !!$("aliases").value.trim(),
  );
}
$("settings").oninput = flagOptions;
function reset() {
  watching?.abort();
  if (current) current.abort();
  current = null;
  refreshHome();
  rows.clear();
  stats.clear();
  document.body.classList.remove("active");
  $("results").hidden = true;
  $("rows").replaceChildren();
  $("q").focus();
}
function selectKind(k) {
  if (k !== kind) {
    reset();
    $("q").value = "";
    $("aliases").value = "";
    kind = k;
    defaultChannels();
  }
  for (const b of $("kinds").children) b.setAttribute("aria-pressed", String(b.dataset.id === k));
  $("q").placeholder = kinds[k][1];
  if (categoryChosen) {
    rotation = 0;
    systemPicks = false;
    showPicks();
    showHome(homeData);
  }
}
for (const [k, [title]] of Object.entries(kinds)) {
  const b = el("button");
  b.dataset.id = k;
  b.type = "button";
  b.append(icon(k), title);
  b.onclick = () => {
    if (kind === k && !$("results").hidden) reset();
    categoryChosen = true;
    selectKind(k);
  };
  $("kinds").append(b);
}
defaultChannels();
selectKind(kind);
$("q").oninput = () => {
  $("q").setCustomValidity("");
  if (!$("q").value) reset();
  if (Object.values(suggestedAliases).includes($("aliases").value)) {
    $("aliases").value = "";
    flagOptions();
  }
};
async function health() {
  const label = $("health");
  try {
    const res = await fetch("/health", { cache: "no-store", signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw Error();
    const data = await res.json();
    if (JSON.stringify(catalogChannels) !== JSON.stringify(data.catalog_channels || {})) {
      catalogChannels = data.catalog_channels || {};
      for (const id of selected) if (!available(id)) selected.delete(id);
      updateChannels();
    }
    label.textContent = data.mode === "catalog" ? "目录模式" : "服务在线";
    label.className = "ok";
    label.title = data.mode === "catalog" ? "实时来源暂不可用，仅搜索公开目录" : "Cloudflare Workers · D1";
  } catch {
    label.textContent = "服务离线";
    label.className = "down";
  }
}
health();
setInterval(health, 30000);

const extensions = {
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
  if (!Number(n)) return "—";
  let u = 0;
  while (n >= 1024 && u < 4) {
    n /= 1024;
    u++;
  }
  return Number(n.toFixed(2)) + " " + ["B", "KB", "MB", "GB", "TB"][u];
}
function human(s) {
  if (!s) return "—";
  if (/^\d+$/.test(s)) return bytes(Number(s));
  return s.replace(/^([\d.]+)\s*([KMGT])B?$/i, "$1 $2B");
}
function sizeBytes(s) {
  const m = String(s)
    .trim()
    .match(/^([\d.]+)\s*([KMGT]?)I?B?$/i);
  return m ? Number(m[1]) * 1024 ** " KMGT".indexOf(m[2].toUpperCase()) : 0;
}
function dimensions(v) {
  const files = (v.files || []).filter((f) => f.size !== "文件夹" && !f.size?.endsWith("项"));
  const matches = files.filter((f) => extensions[kind].includes(ext(f.name)));
  const main = matches.length ? matches : files;
  const formats = [...new Set(main.map((f) => ext(f.name)).filter(Boolean))];
  if (!formats.length) {
    const fallback = { reading: "网页", pdf: "PDF", iso: "ISO", torrent: "TORRENT", magnet: "MAGNET", ed2k: "ED2K" }[
      v.type
    ];
    const format = fallback || (v.type === "installer" && ext(v.url.split("?")[0]));
    if (format) formats.push(format);
  }
  let total = v.size_bytes || 0;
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
  return { size, range, formats: formats.length ? formats : ["未知格式"] };
}
function provider(n) {
  return providerNames[n] || n.replace(/^(tg|plugin):/, "");
}
function source(v) {
  if (channelNames.has(v.type)) return channelNames.get(v.type);
  if (v.url.startsWith("https://arxiv.org/")) return "arXiv";
  return v.sources.map(provider).join(" / ");
}
function statusGroup(state) {
  if (state === "expired" || state === "missing") return "expired";
  return status[state]?.[1] === "pass" ? "pass" : state;
}
function row(v, article, { size, formats }, [label, tone]) {
  if (v.reason === "queued") [label,tone] = ["检测中", "wait"];
  const format = formats[0] === "未知格式" ? "—" : formats.join(" / ");
  const line = el("div", "", "line"),
    title = el("button", "", "title"),
    glyph = el("span", "", "glyph");
  glyph.append(icon(kind, 19));
  const labelText = (v.title || v.folder || v.url).replace(/^夸克网盘[丨|]/, "");
  const titleText = el("span", labelText);
  if (v.type === "catalog" && v.url.includes("wikidata.org/")) titleText.append(el("small", v.url.split("/").slice(-1)[0]));
  title.append(glyph, titleText);
  title.title = "查看文件与来源";
  const state = el(v.can_check ? "button" : "span", "", `state ${tone}`);
  const method = methods[v.method];
  if (v.can_check) {
    state.type = "button";
    state.classList.add("checkOne");
    state.title = "检测此链接";
    state.append(icon("refresh", 14), "检测链接");
    state.onclick = () => moreChecks(v.url);
  } else {
    state.title = [method, reasons[v.reason] || detailText[v.state] || label].filter(Boolean).join(" · ");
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
    title.setAttribute("aria-expanded", String(!detail.hidden));
  };
  const src = el("span", source(v), "source");
  const evidence = v.sources.map(provider).join(" / ");
  src.title = evidence;
  if (channelNames.has(v.type)) {
    const first = v.sources.find((n) => /^(tg|plugin):/.test(n)) || v.sources[0];
    src.append(el("small", provider(first)));
  }
  line.append(title, src, el("span", size, "size"), el("span", format), state, tools);
  detail.append(el("p", "来源　" + evidence));
  const reason = reasons[v.reason] || detailText[v.state];
  if (reason) detail.append(el("p", reason));
  const scored = v.sources.filter((n) => quality[n]);
  if (scored.length)
    detail.append(
      el(
        "p",
        scored
          .map(
            (n) =>
              provider(n) +
              "　来源评分 " +
              quality[n].score +
              " / 100（" +
              quality[n].samples +
              " 条检测）",
          )
          .join("　"),
      ),
    );
  if (v.checked_at) {
    const at = new Date(v.checked_at * 1000).toLocaleString("zh-CN");
    const time = v.check_ms > 0 ? (v.check_ms / 1000).toFixed(1) + " 秒" : "";
    const meta = el("p", [method || "上次检测", at, time].filter(Boolean).join(" · "));
    if (v.expires_at) meta.title = "检测结果有效至 " + new Date(v.expires_at * 1000).toLocaleString("zh-CN");
    detail.append(meta);
  }
  if (v.access_code) detail.append(el("p", "访问码　" + v.access_code));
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
    detail.append(el("p", v.reported_sha256 ? "另有相同摘要的下载地址" : "另有疑似重复的分享"));
  const https = /^https:\/\//i.test(v.url);
  if (https || v.type === "magnet" || v.type === "ed2k") {
    const copy = el("button", "", "icon");
    const text = v.access_code ? v.url + " 访问码 " + v.access_code : v.url;
    copy.title = v.access_code ? "复制链接和访问码" : "复制链接";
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
      link.title = "打开来源";
      link.setAttribute("aria-label", link.title);
      link.append(icon("open", 17));
      tools.append(link);
    }
    detail.append(el("p", v.url));
  }
  article.replaceChildren(line, detail);
}
const filters = [...$("filters").querySelectorAll("select")];
function clearFilters() {
  for (const f of filters) f.value = "";
}
function syncOptions(select, values) {
  const list = [...values].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const chosen = select.value;
  // Preserve an active filter while verification changes the available values.
  if (chosen && !values.has(chosen)) list.push(chosen);
  if (
    select.options.length === list.length + 1 &&
    list.every((v, i) => select.options[i + 1].value === v)
  )
    return;
  select.replaceChildren(select.options[0], ...list.map((name) => new Option(name, name)));
  select.value = chosen;
}
function sourceError(error) {
  if (/timeout|deadline exceeded/i.test(error)) return "超时";
  if (/HTTP (401|403)/.test(error)) return "访问受限";
  if (/HTTP 429/.test(error)) return "请求过于频繁";
  return error.match(/HTTP \d{3}/)?.[0] || "请求失败";
}
function render() {
  const container = $("rows"),
    previous = new Map([...container.children].map((a) => [a.dataset.url, a]));
  const sources = new Set(),
    formats = new Set();
  const src = $("sourceFilter").value,
    format = $("formatFilter").value,
    range = $("sizeFilter").value,
    state = $("statusFilter").value;
  let visible = 0,
    pending = 0,
    unavailable = 0;
  // During a large stream, show the first confirmed matches above the
  // backlog. Once complete, preserve the server's mirror-aware ranking.
  const items = [...rows.values()];
  if (current && started.verify) {
    const order = (v) => (statusGroup(v.state) === "pass" ? 0 : v.state === "unchecked" ? 2 : 1);
    items.sort((a, b) => order(a) - order(b));
  }
  for (const v of items) {
    if (current && started.verify && v.state === "unchecked" && !v.reason) {
      pending++;
      continue;
    }
    const d = dimensions(v),
      origin = source(v),
      group = statusGroup(v.state);
    const hiddenByDefault = group === "expired" || group === "blocked";
    if (hiddenByDefault) unavailable++;
    if (v.reason === "queued" && !state && !previous.has(v.url)) {
      pending++;
      continue;
    }
    sources.add(origin);
    for (const f of d.formats) formats.add(f);
    if (
      (src && src !== origin) ||
      (format && !d.formats.includes(format)) ||
      (range && range !== d.range) ||
      (state.startsWith("via:") ? v.method !== state.slice(4) :
        state ? state !== "all" && state !== group : hiddenByDefault)
    )
      continue;
    const article = previous.get(v.url) || el("article");
    article.dataset.url = v.url;
    previous.delete(v.url);
    if (article.item !== v) {
      article.item = v;
      row(v, article, d, status[v.state] || status.unknown);
    }
    if (container.children[visible] !== article)
      container.insertBefore(article, container.children[visible] || null);
    visible++;
  }
  for (const a of previous.values()) a.remove();
  syncOptions($("sourceFilter"), sources);
  syncOptions($("formatFilter"), formats);
  const filtered = filters.some((f) => f.value);
  for (const f of filters) f.classList.toggle("picked", !!f.value);
  const finished = rows.size - pending;
  $("filters").hidden = !finished && !filtered && (!pending || !!current);
  if (current) {
    const waiting = [...stats.values()].some((s) => !s);
    const phase = waiting ? "搜索中…" : pending ? "正在检测…" : "正在整理…";
    $("progress").textContent = pending ? pending + " 条待检测 · " + phase : phase;
  }
  $("statusFilter").options[0].textContent = unavailable
    ? "隐藏不可用 (" + unavailable + ")"
    : "隐藏不可用";
  $("clearFilters").hidden = !filtered;
  $("count").textContent = filtered ? visible + " / " + finished : visible;
  $("table").hidden = !visible;
  $("empty").hidden = !!visible;
  $("empty").textContent = current
    ? pending
      ? "正在核对候选链接，检测完成后逐条显示…"
      : "正在查找匹配的资源…"
    : message
      ? ""
      : pending && !filtered
        ? "正在后台检测，可在状态筛选中查看待检测链接。"
        : !filtered && unavailable && unavailable === finished
          ? "已检测的链接均已失效或被屏蔽，可在状态筛选中查看。"
          : filtered
            ? "没有符合筛选条件的结果。"
            : "没有匹配的资源，试试其他关键词或类别。";
  $("stop").hidden = !current;
  const remaining = items.filter(v => v.can_check && (!src || src === source(v))).length;
  const busy = submittingChecks || pendingChecks > 0;
  const more = $("moreChecks");
  more.hidden = !!current || (!remaining && !busy) || quotaReached;
  more.disabled = busy;
  const mark = icon("refresh", 15);
  if (busy) mark.classList.add("spin");
  more.replaceChildren(mark, busy ? "检测中" : "继续检测");
  more.title = remaining + " 条链接可分批检测";
  for (const b of $("rows").querySelectorAll(".checkOne")) b.disabled = busy || quotaReached;
  $("error").hidden = !message;
  $("error").textContent = message;
  const complete = [...stats.values()].filter(Boolean),
    bad = complete.filter((x) => x.error);
  $("sources").hidden = !stats.size;
  $("stats").textContent =
    `${complete.length}/${stats.size} 个来源已返回` + (bad.length ? "，" + bad.length + " 个异常" : "");
  $("providers").replaceChildren(
    ...[...stats].map(([n, s]) => {
      const part = el(
        "span",
        provider(n) + "　" + (!s ? "检索中" : s.error ? sourceError(s.error) : s.count + " 条"),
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
$("stop").onclick = () => {
  current?.abort();
  current = null;
  $("progress").textContent = "已停止";
  render();
};
let nextRender;
function showSnapshot(data, first) {
  pendingChecks = data.pending || 0;
  quotaReached = data.pause === "quota";
  // Keep expanded rows and keyboard focus when an unrelated check finishes.
  rows = new Map(
    data.items.map((v) => {
      const prev = rows.get(v.url);
      return [
        v.url,
        prev &&
        !first &&
        prev.checked_at === v.checked_at &&
        prev.state === v.state &&
        prev.can_check === v.can_check &&
        prev.method === v.method &&
        JSON.stringify(prev.possible_mirrors) === JSON.stringify(v.possible_mirrors)
          ? prev
          : v,
      ];
    }),
  );
  const summary = [];
  const listed = data.items.filter((v) => v.state === "listed" || v.state === "share_open").length;
  if (started.verify && data.verified_groups) summary.push(data.verified_groups + " 组通过检测");
  if (listed) summary.push(listed + " 个目录可读");
  const unchecked = data.items.filter((v) => v.state === "unchecked").length;
  if (data.pending) summary.push(data.pending + " 条后台检测中");
  else if (started.verify && unchecked) summary.push(unchecked + " 条未检测");
  if (quotaReached) summary.push("今日检测额度已用完");
  else if (data.pause === "cooldown") summary.push("网盘暂时限流，请稍后再试");
  if (!summary.length) summary.push("搜索完成");
  if (data.mode === "catalog") summary.push("仅搜索云端目录");
  if (first && data.cached) summary.push("缓存命中");
  if (first) summary.push(data.ms < 100 ? "不到 0.1 秒" : (data.ms / 1000).toFixed(1) + " 秒");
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
      throw Error(response.status === 404 ? "搜索结果已过期，请重新搜索。" :
        response.status === 429 ? "请求过于频繁，请稍后再试。" : "暂时无法检测，请稍后重试。");
    const data = await response.json();
    if (controller.signal.aborted) return;
    showSnapshot(data, false);
    if (data.pending) watchChecks(request);
  } catch (error) {
    if (!controller.signal.aborted) message = error instanceof TypeError ? "暂时无法连接检测服务。" : error.message;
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
        $("progress").textContent = "进度更新中断，请重新搜索";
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
      rows.set(
        item.url,
        prev?.checked_at && !item.checked_at ? { ...prev, sources: item.sources } : item,
      );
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
  }
  if (type === "done") {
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
async function stream(request, signal) {
  const response = await fetch("/search/stream", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "X-SourceScout": "web" },
    body: JSON.stringify(request),
  });
  if (!response.ok)
    throw Error(
      response.status === 503
        ? "当前分类暂不支持所选来源。"
        : response.status === 429
          ? "服务繁忙，请稍后再试。"
          : "请检查关键词和别名长度。",
    );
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
$("form").onsubmit = async (ev) => {
  ev.preventDefault();
  const q = $("q").value.trim(),
    aliases = $("aliases")
      .value.split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
  if (!q || aliases.length > 5) {
    settings(true);
    $("q").setCustomValidity("请输入关键词，别名最多 5 个。");
    $("q").reportValidity();
    return;
  }
  const requested = channels(),
    official = requested.includes("official");
  if (official && kind === "model" && !/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(q)) {
    $("q").setCustomValidity("请输入模型名或组织名/模型名，例如 Qwen3.5");
    $("q").reportValidity();
    return;
  }
  watching?.abort();
  current?.abort();
  const controller = new AbortController();
  current = controller;
  submittingChecks = false;
  pendingChecks = 0;
  quotaReached = false;
  started = {
    q,
    kind,
    channels: requested,
    aliases,
    verify: $("check").checked,
    async: true,
  };
  rows.clear();
  stats.clear();
  message = "";
  document.body.classList.add("active");
  $("results").hidden = false;
  clearFilters();
  $("progress").textContent = "搜索中…";
  $("sources").open = false;
  settings(false);
  render();
  try {
    await stream(started, controller.signal);
  } catch (err) {
    if (controller.signal.aborted) return;
    current = null;
    message = err instanceof TypeError ? "无法连接搜索服务，请检查后端。" : err.message;
    $("progress").textContent = "搜索未完成";
    render();
    health();
  }
};

const picks = {
  film: [
    "星际穿越", "现在就出发", "流浪地球", "死神来了", "西游记", "指环王", "哈尔的移动城堡", "盗梦空间",
    "肖申克的救赎", "千与千寻", "阿凡达", "三体", "楚门的世界", "大明王朝1566", "疯狂动物城", "火星救援",
    "瘴气营地的青春性事与死亡", "沙丘", "宇宙探索编辑部", "寻梦环游记", "机器人总动员", "漫长的季节", "甄嬛传", "地球脉动",
  ],
  book: [
    "动手学深度学习", "红楼梦", "三体", "活着", "百年孤独", "挪威的森林", "西游记", "史记",
    "水浒传", "三国演义", "小王子", "傲慢与偏见", "人类简史", "追风筝的人", "围城", "局外人",
    "月亮与六便士", "呐喊", "乡土中国", "平凡的世界", "苏菲的世界", "海底两万里", "时间简史", "Pride and Prejudice",
  ],
  software: [
    "obsproject/obs-studio", "firefox", "vlc", "iterm2", "blender", "krita", "visual-studio-code", "docker-desktop",
    "gimp", "inkscape", "libreoffice", "zotero", "calibre", "handbrake", "iina", "audacity",
    "orbstack", "raycast", "obsidian", "wireshark", "brave-browser", "git-credential-manager", "notion", "sublime-text",
  ],
  systems: [
    "Debian", "Arch Linux", "Fedora", "Ubuntu 24.04 desktop", "Windows 11", "macOS", "Linux Mint", "openSUSE",
    "FreeBSD", "AlmaLinux", "Rocky Linux", "Windows 10", "Ubuntu 24.04 server", "Fedora Server", "Ubuntu 22.04 desktop", "Ubuntu 22.04 server",
  ],
  paper: [
    "Attention Is All You Need", "Deep Residual Learning for Image Recognition", "Denoising Diffusion Probabilistic Models",
    "Generative Adversarial Nets", "Adam: A Method for Stochastic Optimization", "Language Models are Few-Shot Learners",
    "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale",
    "Auto-Encoding Variational Bayes", "Playing Atari with Deep Reinforcement Learning", "Deep Learning", "Scaling Laws for Neural Language Models",
    "Chain-of-Thought Prompting Elicits Reasoning in Large Language Models", "LoRA: Low-Rank Adaptation of Large Language Models",
    "Learning Transferable Visual Models From Natural Language Supervision", "The Illustrated Transformer",
    "Segment Anything", "Neural Ordinary Differential Equations",
  ],
  model: [
    "Qwen/Qwen3.5", "openai/whisper-small", "deepseek-ai/DeepSeek-R1", "Qwen/Qwen2.5-7B-Instruct",
    "google/gemma-2-2b-it", "BAAI/bge-m3", "Qwen/Qwen3-8B", "openai/whisper-large-v3",
    "google-bert/bert-base-uncased", "openai/clip-vit-base-patch32", "FacebookAI/roberta-base", "mistralai/Mistral-7B-Instruct-v0.3",
    "Qwen/Qwen3-Embedding-0.6B", "deepseek-ai/DeepSeek-V3", "sentence-transformers/all-MiniLM-L6-v2",
    "facebook/bart-large-cnn", "google/flan-t5-base", "BAAI/bge-small-zh-v1.5",
  ],
};
let quality = {};
function shortcut(v) {
  const btn = el("button");
  btn.type = "button";
  btn.title = v.title;
  btn.onclick = () => {
    selectKind(v.kind === "linux" ? "software" : v.kind);
    defaultChannels();
    if (v.channel) {
      selected.clear();
      selected.add(v.channel);
      updateChannels();
    }
    $("q").value = v.title;
    $("aliases").value = suggestedAliases[v.title] || "";
    flagOptions();
    $("form").requestSubmit();
    window.scrollTo(0, 0);
  };
  return btn;
}
function showPicks() {
  if (!categoryChosen) return;
  const type = kind === "software" && systemPicks ? "systems" : kind;
  $("recommendations").hidden = false;
  $("pickTitle").textContent = kinds[kind][0] + "推荐";
  $("softwareKinds").hidden = kind !== "software";
  for (const btn of $("softwareKinds").children) {
    btn.setAttribute("aria-pressed", String(btn.dataset.type === type));
  }
  const choices = picks[type];
  const long = kind === "paper" || kind === "model";
  $("picks").classList.toggle("long", long);
  const count = long ? 6 : 8;
  const start = (rotation * count) % choices.length;
  $("picks").replaceChildren(
    ...choices.slice(start, start + count).map((title) => {
      const btn = shortcut({ kind, title });
      btn.dataset.kind = kind;
      btn.append(el("span", title, "pickTitle"));
      return btn;
    }),
  );
}
for (const btn of $("softwareKinds").children) {
  btn.onclick = () => {
    systemPicks = btn.dataset.type === "systems";
    rotation = 0;
    showPicks();
  };
}
function showHome(data) {
  homeData = data;
  const hot = (data.trending || []).slice(0, 6);
  $("clearHot").hidden = !!data.public || !hot.length;
  $("hotList").replaceChildren(
    ...hot.map((v, i) => {
      const b = shortcut(v);
      b.append(
        el("strong", String(i + 1)),
        el("span", v.title, "pickTitle"),
        el("small", v.count + " 次"),
      );
      return b;
    }),
  );
  if (!hot.length) {
    const empty = el("div", "", "noHot");
    empty.append(icon("chart", 30), el("span", "暂无站内搜索记录"));
    $("hotList").append(empty);
  }
  const fresh = categoryChosen ? (data.ready || []).filter((v) => v.kind === kind).slice(0, 5) : [];
  $("fresh").hidden = !fresh.length;
  $("freshList").replaceChildren(
    ...fresh.map((v) => {
      const b = shortcut(v);
      b.append(el("span", v.title, "pickTitle"));
      b.title = channelNames.get(v.channel) + " · " + v.title;
      return b;
    }),
  );
}
async function refreshHome() {
  try {
    const response = await fetch("/discover", { cache: "no-store" });
    if (response.ok) showHome(await response.json());
  } catch {
    /* The curated list also works offline. */
  }
}
$("cycle").prepend(icon("refresh", 15));
$("cycle").onclick = () => {
  rotation++;
  showPicks();
};
$("clearHot").onclick = async () => {
  if (!window.confirm("清空本站近 7 天的搜索热榜？")) return;
  try {
    const response = await fetch("/discover", { method: "DELETE", headers: { "X-SourceScout": "web" } });
    if (!response.ok) throw Error();
    showHome(await response.json());
  } catch {
    window.alert("清空失败，请稍后重试。");
  }
};
$("fresh").querySelector("strong").prepend(icon("pass", 16));
$("discover").querySelectorAll("h2")[1].prepend(icon("rising", 20));
showPicks();
showHome({});
refreshHome();
fetch("/quality")
  .then((r) => (r.ok ? r.json() : {}))
  .then((data) => {
    quality = data;
  })
  .catch(() => {});
setInterval(() => {
  if (!$("results").hidden || document.hidden) return;
  refreshHome();
}, 60000);
