"use strict";
const $ = (id) => document.getElementById(id);
const paths = {
  film: "M3 4h18v16H3z M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4M7 12h10",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  software: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  paper: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h6",
  model: "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  linux: "M2 3h20v15H2zM8 22h8M12 18v4M6 8l3 2.5L6 13M12 13h5",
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
  film: ["影视", "输入电影或剧集名称", "流浪地球", "星际穿越", "瘴气营地的青春性事与死亡"],
  book: ["图书", "输入书名", "三体", "红楼梦", "动手学深度学习"],
  software: ["软件", "输入软件名或 GitHub 仓库", "obsproject/obs-studio", "firefox", "vlc"],
  paper: ["论文", "输入完整论文标题", "Attention Is All You Need", "Deep Learning"],
  model: ["AI 模型", "输入组织名/模型名", "Qwen/Qwen2.5-7B-Instruct", "openai/whisper-small"],
  linux: ["系统", "输入 Ubuntu 版本号和类型", "Ubuntu 24.04 desktop", "Ubuntu 24.04 server"],
};
const suggestedAliases = {
  红楼梦: "紅樓夢",
  瘴气营地的青春性事与死亡: "Teenage Sex and Death at Camp Miasma",
  "obsproject/obs-studio": "obs",
};
const providerNames = {
  "web:dizhu": "网页搜索",
  "pan:tg": "公开频道",
  "pan:plugin": "网盘插件",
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
  ubuntu: "Ubuntu",
  reference: "历史记录",
};
const status = {
  file_match: ["文件匹配", "pass"],
  bytes: ["文件可读", "pass"],
  readable: ["页面可读", "pass"],
  manifest: ["清单可见", "pass"],
  metadata: ["仅元数据", ""],
  unknown: ["无法确认", "warn"],
  listed: ["名称待核对", "warn"],
  locked: ["访问受限", "warn"],
  expired: ["已失效", "fail"],
  missing: ["已失效", "fail"],
  wrong_type: ["类型不符", "fail"],
  unchecked: ["未检测", ""],
};
const detailText = {
  file_match: "目录中的名称与文件类型匹配，未下载文件。",
  listed: "发现目标类型的文件，名称仍需核对。",
  manifest: "仓库列出了权重文件，未下载权重。",
  bytes: "文件开头可读取，未检查完整文件。",
  metadata: "仅返回目录信息。",
  readable: "已检查标题和页面正文标记。",
  wrong_type: "当前目录未发现需要的文件类型。",
  unknown: "本次未能确认，请稍后重试。",
  locked: "需要登录、提取码或额外访问权限。",
};
const reasons = {
  "partial directory": "只检查了部分目录。",
  limit: "本次最多检测 16 个分享。",
  "unexpected content": "响应内容与预期格式不符。",
  "host not on probe allowlist": "此主机不在检测范围内。",
};
let kind = "film",
  current = null,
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
function flagOptions() {
  $("q").setCustomValidity("");
  $("options").classList.toggle(
    "custom",
    $("quark").checked || !$("check").checked || !!$("aliases").value.trim(),
  );
}
$("settings").oninput = flagOptions;
function reset() {
  if (current) current.abort();
  current = null;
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
    flagOptions();
  }
  kind = k;
  for (const b of $("kinds").children) b.setAttribute("aria-pressed", String(b.dataset.id === k));
  $("q").placeholder = kinds[k][1];
  $("examples").replaceChildren(el("span", "试试"));
  for (const text of kinds[k].slice(2)) {
    const b = el("button", text);
    b.type = "button";
    b.onclick = () => {
      $("q").value = text;
      $("aliases").value = suggestedAliases[text] || "";
      flagOptions();
      $("form").requestSubmit();
    };
    $("examples").append(b);
  }
}
for (const [k, [title]] of Object.entries(kinds)) {
  const b = el("button");
  b.dataset.id = k;
  b.type = "button";
  b.append(icon(k), title);
  b.onclick = () => selectKind(k);
  $("kinds").append(b);
}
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
    label.textContent = "服务在线";
    label.className = "ok";
    label.title = data.pansou_configured ? "已配置 PanSou" : "未配置 PanSou，仅使用网页与官方数据源";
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
  software: ["DMG", "PKG", "EXE", "DEB", "RPM", "MSI", "APPIMAGE"],
  model: ["GGUF", "SAFETENSORS"],
  linux: ["TORRENT", "ISO"],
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
function dimensions(v) {
  if (v.type === "catalog") return ["—", "—"];
  if (v.type === "reading") return ["—", "网页"];
  const files = (v.files || []).filter((f) => !f.size?.endsWith("项"));
  const matches = files.filter((f) => extensions[kind].includes(ext(f.name)));
  const main = matches.length ? matches : files;
  const formats = [...new Set(main.map((f) => ext(f.name)).filter(Boolean))];
  const format =
    formats.slice(0, 2).join(" / ") || (v.type === "quark" ? "—" : ext(v.url.split("?")[0]) || "—");
  let size = bytes(v.size_bytes);
  if (main.length === 1) size = human(main[0].size);
  if (main.length > 1 && main.every((f) => Number(f.size) > 0))
    size = bytes(main.reduce((s, f) => s + Number(f.size), 0));
  return [size, format];
}
function provider(n) {
  return providerNames[n] || n.replace(/^(tg|plugin):/, "");
}
function source(v) {
  if (v.type === "quark") return "夸克网盘";
  if (v.url.startsWith("https://arxiv.org/")) return "arXiv";
  return v.sources.map(provider).join(" / ");
}
function row(v, article) {
  const [size, format] = dimensions(v);
  const [label, tone] =
    v.state === "unchecked" && current && started.verify && !v.reason
      ? ["检测中", "wait"]
      : status[v.state] || status.unknown;
  const line = el("div", "", "line"),
    title = el("button", "", "title"),
    glyph = el("span", "", "glyph");
  glyph.append(icon(kind, 19));
  const labelText = (v.title || v.folder || v.url).replace(/^夸克网盘[丨|]/, "");
  const titleText = el("span", labelText);
  if (v.type === "catalog") titleText.append(el("small", v.url.split("/").slice(-1)[0]));
  title.append(glyph, titleText);
  title.title = "查看文件与来源";
  const state = el("span", "", `state ${tone}`);
  state.append(icon(["pass", "fail", "wait"].includes(tone) ? tone : "info", 15), label);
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
  if (v.type === "quark") {
    const first = v.sources.find((n) => /^(tg|plugin):/.test(n)) || v.sources[0];
    src.append(el("small", provider(first)));
  }
  line.append(title, src, el("span", size, "size"), el("span", format), state, tools);
  detail.append(el("p", "来源　" + evidence));
  const reason = reasons[v.reason] || detailText[v.state];
  if (reason) detail.append(el("p", reason));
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
  if (/^https:\/\//i.test(v.url)) {
    const copy = el("button", "", "icon");
    copy.title = "复制链接";
    copy.setAttribute("aria-label", copy.title);
    copy.append(icon("copy", 17));
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(v.url);
        copy.replaceChildren(icon("pass"));
        setTimeout(() => copy.replaceChildren(icon("copy", 17)), 1400);
      } catch {
        window.prompt("复制链接", v.url);
      }
    };
    tools.append(copy);
    if (tone !== "fail") {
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
function render() {
  const container = $("rows"),
    previous = new Map([...container.children].map((a) => [a.dataset.url, a]));
  let visible = 0;
  for (const v of rows.values()) {
    if ($("only").checked && status[v.state]?.[1] !== "pass") continue;
    const article = previous.get(v.url) || el("article");
    article.dataset.url = v.url;
    previous.delete(v.url);
    if (article.item !== v || article.busy !== !!current) {
      article.item = v;
      article.busy = !!current;
      row(v, article);
    }
    if (container.children[visible] !== article)
      container.insertBefore(article, container.children[visible] || null);
    visible++;
  }
  for (const a of previous.values()) a.remove();
  $("count").textContent = visible;
  $("table").hidden = !visible;
  $("empty").hidden = !!visible;
  $("empty").textContent = current
    ? "正在查找匹配的资源…"
    : message
      ? ""
      : $("only").checked
        ? "没有检测通过的结果，试试关闭筛选。"
        : "没有匹配的资源，试试其他关键词或类别。";
  $("stop").hidden = !current;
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
        provider(n) + "　" + (!s ? "检索中" : s.error ? "请求失败" : s.count + " 条"),
        s?.error ? "fail" : "",
      );
      if (s?.error) part.title = s.error;
      return part;
    }),
  );
}
$("only").onchange = render;
$("stop").onclick = () => {
  current?.abort();
  current = null;
  $("progress").textContent = "已停止";
  render();
};
function receive(type, data) {
  if (type === "start") stats = new Map(data.map((name) => [name, null]));
  if (type === "source") {
    stats.set(data.stat.source, data.stat);
    for (const item of data.items || []) {
      const prev = rows.get(item.url);
      if (prev) item.sources = [...new Set([...prev.sources, ...item.sources])];
      rows.set(item.url, item);
    }
  }
  if (type === "checked") rows.set(data.url, data);
  if (type === "done") {
    rows = new Map(data.items.map((v) => [v.url, v]));
    current = null;
    $("progress").textContent = `${data.verified_groups} 组通过检测 · ${(data.ms / 1000).toFixed(1)} 秒`;
    if (!started.verify) $("progress").textContent = "搜索完成";
    if (!rows.size && data.sources.some((s) => s.error)) message = "部分来源请求失败，暂未找到结果。";
  } else {
    const waiting = [...stats.values()].some((s) => !s);
    $("progress").textContent = waiting ? "搜索中…" : started.verify ? "正在检测…" : "正在整理…";
  }
  render();
}
async function stream(request, signal) {
  const response = await fetch("/search/stream", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok)
    throw Error(response.status === 429 ? "服务繁忙，请稍后再试。" : "请检查关键词和别名长度。");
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
  const channel = $("quark").checked ? "quark" : "";
  if (!channel && kind === "model" && !/^[\w.-]+\/[\w.-]+$/.test(q)) {
    $("q").setCustomValidity("请使用组织名/模型名，例如 Qwen/Qwen2.5-7B-Instruct");
    $("q").reportValidity();
    return;
  }
  if (!channel && kind === "linux" && !/\b\d{2}\.\d{2}\b/.test(q)) {
    $("q").setCustomValidity("请输入 Ubuntu 版本，例如 Ubuntu 24.04");
    $("q").reportValidity();
    return;
  }
  current?.abort();
  const controller = new AbortController();
  current = controller;
  started = {
    q: kind === "linux" && !channel && !/ubuntu/i.test(q) ? "Ubuntu " + q : q,
    kind,
    channel,
    aliases,
    verify: $("check").checked,
  };
  rows.clear();
  stats.clear();
  message = "";
  document.body.classList.add("active");
  $("results").hidden = false;
  $("only").checked = false;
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
