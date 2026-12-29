import { english, t as tr } from "./i18n.js";
import { navigation } from "./navigation.js";
import { sharedLink, mediaSources, looksLikeLink } from "./links.js";
import { identifier, modelName, compact } from "./query.js";
import { profile, interests, recommend, related } from "./recommend.js";
import { attachSuggestions, titleFor } from "./suggest.js";
import { picks, channelNames } from "./picks.js";
import { $, el, icon } from "./ui.js";
import { toast, openLibrary, syncBookmarks, initAccount } from "./library-entry.js";

const kinds = {
  film: ["影视", "输入电影或剧集名称"],
  book: ["图书", "输入书名、作者或 ISBN"],
  software: ["软件", "输入软件、系统或 GitHub 地址"],
  paper: ["论文", "输入标题、DOI 或 arXiv 编号"],
  model: ["AI 模型", "输入模型名或模型仓库地址"],
  media: ["媒体", "搜索照片、视频和音频"],
};
const suggestedAliases = {
  红楼梦: "紅樓夢",
  瘴气营地的青春性事与死亡: "Teenage Sex and Death at Camp Miasma",
  "obsproject/obs-studio": "obs",
};
const preferenceKey = "sourcescout.interests";
let reader = profile();
try {
  const saved = JSON.parse(localStorage.getItem(preferenceKey));
  if (saved && Array.isArray(saved.tags))
    reader = profile(
      interests.filter((t) => saved.tags.includes(t)),
      saved.adaptive !== false,
    );
} catch {}
const homeParams = new URLSearchParams(location.search);
const initialKind = homeParams.get("kind");
let kind = Object.hasOwn(kinds, initialKind) ? initialKind : "film",
  homeData = null,
  homeRequest = 0,
  systemPicks = kind === "software" && homeParams.get("tab") === "systems",
  rotation = 0,
  current = null,
  results;
const refreshPin = navigation(
  kinds,
  () => kind,
  (v) => shortcut(v).click(),
);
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
  if (!id) return true;
  if (kind === "media") return Object.hasOwn(mediaSources, id);
  return id === "official" || !!catalogChannels[kind]?.includes(id);
}
$("linkHelp").onclick = () => {
  $("linkTypes").hidden = !$("linkTypes").hidden;
  $("linkHelp").setAttribute("aria-expanded", String(!$("linkTypes").hidden));
};
function updateChannels() {
  $("checkOption").hidden = kind === "media";
  for (const b of $("channels").children) {
    const id = b.dataset.id;
    b.hidden = !available(id);
    b.disabled = !available(id);
    b.textContent = tr(channelNames.get(id) || "全部");
    b.title = b.disabled ? tr("当前分类暂不支持") : "";
    b.setAttribute("aria-pressed", String(id ? selected.has(id) : !selected.size));
  }
  flagOptions();
}
function defaultChannels() {
  selected.clear();
  if (!["film", "media"].includes(kind)) selected.add("official");
  updateChannels();
}
for (const [id, name] of [["", tr("全部")], ...channelNames]) {
  const b = el("button", tr(name));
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
  refreshPin();
  $("q").setCustomValidity("");
  $("options").classList.toggle(
    "custom",
    (["film", "media"].includes(kind)
      ? selected.size > 0
      : selected.size !== 1 || !selected.has("official")) ||
      (kind !== "media" && !$("check").checked) ||
      !!$("aliases").value.trim(),
  );
}
$("settings").oninput = flagOptions;
function reset() {
  if (current) current.abort();
  $("stop").hidden = true;
  current = null;
  if (!$("results").hidden) {
    rotation = 0;
    showPicks();
    refreshHome();
  }
  results?.resetResults();
  document.body.classList.remove("active");
  $("results").hidden = true;
  $("rows").replaceChildren();
  $("q").focus({ preventScroll: true });
}
// The active category survives a reload. Never put search text in the URL.
function rememberCategory() {
  const url = new URL(location.href);
  if (kind === "film") url.searchParams.delete("kind");
  else url.searchParams.set("kind", kind);
  if (systemPicks) url.searchParams.set("tab", "systems");
  else url.searchParams.delete("tab");
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}
function selectKind(k, systems = false) {
  if (k !== kind) {
    const value = $("results").hidden ? $("q").value : "";
    reset();
    $("q").value = value;
    $("aliases").value = "";
    kind = k;
    defaultChannels();
  }
  for (const b of $("kinds").children) b.setAttribute("aria-pressed", String(b.dataset.id === k));
  $("q").placeholder = tr(kinds[k][1]);
  rotation = 0;
  systemPicks = k === "software" && systems;
  rememberCategory();
  showPicks();
  if (homeData) showHome(homeData);
}
for (const [k, [title]] of Object.entries(kinds)) {
  const b = el("button");
  b.dataset.id = k;
  b.type = "button";
  b.append(icon(k, 19), el("span", tr(title)));
  b.onclick = () => {
    if (kind === k && !$("results").hidden) reset();
    selectKind(k);
  };
  $("kinds").append(b);
}
const dismissSuggestions = attachSuggestions(
  $("q"),
  $("suggestions"),
  () => ({ kind, home: homeData }),
  (v) => {
    if (v.kind !== kind) selectKind(v.kind, picks.systems.includes(v.title));
    $("q").value = v.title;
    flagOptions();
    $("form").requestSubmit();
  },
  (k) => tr(kinds[k][0]),
);
document.addEventListener("keydown", (e) => {
  const shortcut =
    (e.key === "/" && !e.metaKey && !e.ctrlKey) || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey));
  if (
    !shortcut ||
    e.isComposing ||
    e.altKey ||
    $("finder").hidden ||
    document.querySelector("dialog[open]") ||
    ((e.target.id !== "q" || e.key === "/") && e.target.matches("input,textarea,select,[contenteditable]"))
  )
    return;
  e.preventDefault();
  $("q").select();
});
if (matchMedia("(pointer:fine)").matches && !location.hash && location.pathname === "/")
  $("q").focus({ preventScroll: true });
defaultChannels();
selectKind(kind, systemPicks);
$("q").oninput = () => {
  refreshPin();
  $("q").setCustomValidity("");
  if (!$("q").value) reset();
  if (Object.values(suggestedAliases).includes($("aliases").value)) {
    $("aliases").value = "";
    flagOptions();
  }
};
$("form").onsubmit = async (ev) => {
  ev.preventDefault();
  dismissSuggestions();
  const input = $("q");
  const raw = input.value.trim();
  const direct = sharedLink(raw);
  const id = direct ? null : identifier(raw);
  if (direct?.kind && direct.kind !== kind) selectKind(direct.kind);
  if (!direct && !id && looksLikeLink(raw)) {
    input.setCustomValidity(tr("暂不支持该地址。请搜索资源名称，或在知识库中直接添加链接。"));
    input.reportValidity();
    return;
  }
  if (id && kind !== id.kind) selectKind(id.kind);
  const q = id?.q || raw.normalize("NFKC");
  input.value = direct?.url || q;
  refreshPin();
  const aliases = $("aliases")
    .value.split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    !direct &&
    (!compact(q) ||
      q.length > 240 ||
      aliases.length > 5 ||
      aliases.some((a) => !compact(a) || a.length > 240 || looksLikeLink(a)))
  ) {
    settings(true);
    $("q").setCustomValidity(tr("请使用 240 字以内的关键词，最多 5 个别名。"));
    $("q").reportValidity();
    return;
  }
  syncBookmarks();
  const requested = channels(),
    official = requested.includes("official");
  if (!direct && official && kind === "model" && !modelName(q)) {
    $("q").setCustomValidity(tr("请输入模型名或模型仓库地址，例如 Qwen3.5"));
    $("q").reportValidity();
    return;
  }
  current?.abort();
  const controller = new AbortController();
  current = controller;
  const request = {
    q,
    kind,
    channels: requested,
    aliases,
    verify: kind !== "media" && $("check").checked,
    async: true,
  };
  results?.resetResults();
  if (!direct) reader.learn(kind, q);
  showRelated(direct ? "" : q);
  if (matchMedia("(pointer:coarse)").matches) input.blur();
  window.scrollTo(0, 0);
  document.body.classList.add("active");
  $("results").hidden = $("stop").hidden = false;
  $("error").hidden = true;
  $("progress").textContent = tr("搜索中…");
  $("sources").open = false;
  settings(false);
  try {
    if (direct) {
      const view = await import("./results.js");
      if (controller.signal.aborted) return;
      results = view;
      view.localLink(kind, direct);
      return;
    }
    // Start fetching results immediately, even on a cold module cache.
    const [view, response] = await Promise.all([
      import("./results.js"),
      fetch("/search/stream", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-SourceScout": "web" },
        body: JSON.stringify(request),
      }),
    ]);
    if (controller.signal.aborted) return;
    results = view;
    await view.stream(request, controller, response);
  } catch (err) {
    if (controller.signal.aborted) return;
    const message = err instanceof TypeError ? "连接失败，请稍后重试。" : err.message;
    if (results) results.stop(message);
    else {
      $("error").hidden = false;
      $("stop").hidden = true;
      $("progress").textContent = tr("搜索未完成");
      $("error").textContent = tr(message);
    }
  }
};
$("stop").onclick = () => {
  current?.abort();
  $("stop").hidden = true;
  $("progress").textContent = tr("已停止");
  results?.stop("");
};

function shortcut(v) {
  const btn = el("button");
  btn.type = "button";
  btn.title = v.title;
  btn.onclick = () => {
    const category = v.kind === "linux" ? "software" : v.kind;
    selectKind(category, category === "software" && picks.systems.includes(v.title));
    defaultChannels();
    if (v.channel && available(v.channel)) {
      selected.clear();
      selected.add(v.channel);
      updateChannels();
    }
    $("q").value = v.localized ? titleFor(kind, v.title) : v.title;
    $("aliases").value = suggestedAliases[v.title] || "";
    flagOptions();
    $("form").requestSubmit();
    window.scrollTo(0, 0);
  };
  return btn;
}
function showRelated(q) {
  const links = related(kind, q, homeData);
  const container = $("related");
  container.hidden = !links.length;
  container.replaceChildren(
    ...links.map((v) => {
      const btn = shortcut({ ...v, localized: true });
      const text = titleFor(v.kind, v.title);
      btn.append(icon(v.kind, 15), el("span", text, "pickTitle"));
      btn.title = [tr(kinds[v.kind][0]), text, tr(v.reason)].filter(Boolean).join(" · ");
      return btn;
    }),
  );
}
function showPicks() {
  const type = kind === "software" && systemPicks ? "systems" : kind;
  $("pickTitle").textContent = english ? "For You" : kinds[kind][0] + tr("推荐");
  $("softwareKinds").hidden = kind !== "software";
  for (const btn of $("softwareKinds").children) {
    btn.setAttribute("aria-pressed", String(btn.dataset.type === type));
  }
  const choices = recommend(type, reader, homeData, rotation);
  $("tune").classList.toggle("personal", !!reader.preferences.length);
  const long = kind === "paper" || kind === "model";
  $("picks").classList.toggle("long", long);
  $("picks").replaceChildren(
    ...choices.map(({ title, reason, channel }) => {
      const btn = shortcut({ kind, title, channel, localized: true });
      title = titleFor(kind, title);
      btn.title = title;
      if (reason) {
        btn.title = title + " · " + tr(reason);
        btn.dataset.reason = reason;
      }
      btn.dataset.kind = kind;
      btn.append(el("span", title, "pickTitle"), icon("arrowUpRight", 15));
      return btn;
    }),
  );
}
for (const btn of $("softwareKinds").children) {
  btn.onclick = () => {
    systemPicks = btn.dataset.type === "systems";
    rememberCategory();
    rotation = 0;
    showPicks();
  };
}
function showHome(data) {
  if (data.catalog_channels && JSON.stringify(data.catalog_channels) !== JSON.stringify(catalogChannels)) {
    catalogChannels = data.catalog_channels;
    for (const id of selected) if (!available(id)) selected.delete(id);
    updateChannels();
  }
  homeData = data;
  if (!$("picks").contains(document.activeElement)) showPicks();
  const hot = (data.trending || []).filter((v) => v.kind === kind).slice(0, 6);
  $("clearHot").hidden = !!data.public || !hot.length;
  $("hotList").replaceChildren(
    ...hot.map((v, i) => {
      const b = shortcut({ ...v, localized: true });
      b.append(el("strong", String(i + 1)), el("span", titleFor(kind, v.title), "pickTitle"));
      return b;
    }),
  );
  if (!hot.length) {
    const empty = el("div", "", "noHot");
    empty.append(icon("chart", 30), el("span", data.unavailable ? tr("热榜暂时不可用") : tr("暂无上榜词")));
    $("hotList").append(empty);
  }
  const fresh = (data.ready || []).filter((v) => v.kind === kind).slice(0, 5);
  $("fresh").hidden = !fresh.length;
  $("fresh").setAttribute("aria-busy", "false");
  $("freshList").replaceChildren(
    ...fresh.map((v) => {
      const b = shortcut({ ...v, localized: true });
      b.append(el("span", titleFor(kind, v.title), "pickTitle"));
      b.title = [tr(channelNames.get(v.channel)), titleFor(kind, v.title)].filter(Boolean).join(" · ");
      return b;
    }),
  );
}
async function refreshHome() {
  const request = ++homeRequest;
  try {
    const response = await fetch("/discover", { cache: "no-store", signal: AbortSignal.timeout?.(8000) });
    if (!response.ok) throw Error();
    const data = await response.json();
    if (request === homeRequest) showHome(data);
  } catch {
    if (request === homeRequest && !homeData) showHome({ public: true, unavailable: true });
  }
}
$("tune").append(icon("heart", 17));
$("closeInterests").append(icon("close"));
$("closeInterests").onclick = () => $("interests").close();
function configure(tags, auto) {
  $("adaptive").checked = auto;
  $("interestTags").replaceChildren(
    ...interests.map((t) => {
      const b = el("button", tr(t));
      b.dataset.interest = t;
      b.type = "button";
      b.setAttribute("aria-pressed", String(tags.includes(t)));
      b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
      return b;
    }),
  );
}
$("tune").onclick = () => {
  configure(reader.preferences, reader.adaptive);
  // WebKit doesn't focus a clicked button. Give the dialog a return target.
  $("tune").focus({ preventScroll: true });
  $("interests").showModal();
};
$("restoreInterests").onclick = () => configure([], true);
$("applyInterests").onclick = () => {
  const tags = [...$("interestTags").querySelectorAll('[aria-pressed="true"]')].map(
    (b) => b.dataset.interest,
  );
  const adaptive = $("adaptive").checked;
  reader = profile(tags, adaptive);
  try {
    localStorage.setItem(preferenceKey, JSON.stringify({ tags, adaptive }));
  } catch {
    toast(tr("浏览器存储不可用，偏好仅在当前页面生效。"));
  }
  $("interests").close();
  rotation = 0;
  showPicks();
};
$("cycle").prepend(icon("refresh", 15));
$("cycle").onclick = () => {
  rotation++;
  showPicks();
};
$("clearHot").onclick = async () => {
  if (!window.confirm(tr("清空本站近 7 天的搜索热榜？"))) return;
  try {
    const response = await fetch("/discover", { method: "DELETE", headers: { "X-SourceScout": "web" } });
    if (!response.ok) throw Error();
    showHome(await response.json());
  } catch {
    window.alert(tr("清空失败，请稍后重试。"));
  }
};
$("fresh").querySelector("strong").prepend(icon("pass", 16));
$("discover").querySelectorAll("h2")[1].prepend(icon("rising", 20));
$("discover").querySelector(".boards").hidden = false;
let searchScroll = 0;
function route() {
  dismissSuggestions();
  $("interests").close();
  const share = /^\/(s|u)\//.test(location.pathname);
  if (share && location.hash) {
    $("sharedTopic")?.remove();
    history.replaceState(null, "", "/" + location.hash);
  }
  const section = location.hash.slice(1).split("/")[0] || (share ? "topic" : "search");
  const library = section === "library";
  const publicPage = section === "topics" || section === "topic" || section === "shelf";
  const search = !library && !publicPage;
  for (const a of document.querySelectorAll(".pages a")) {
    if (a.hash === (search ? "#search" : library ? "#library" : "#topics"))
      a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  if (!search && !$("finder").hidden) searchScroll = window.scrollY;
  $("finder").hidden = !search;
  $("workspace").hidden = search;
  if (!search) {
    window.scrollTo(0, 0);
    openLibrary();
    return;
  }
  $("workspace").replaceChildren();
  document.title = tr("SourceScout · 资源搜索");
  window.scrollTo(0, searchScroll);
  if (!homeData) refreshHome();
  if (!$("results").hidden) syncBookmarks();
}
document.addEventListener("languagechange", () => {
  dismissSuggestions();
  for (const b of $("kinds").children) b.querySelector("span").textContent = tr(kinds[b.dataset.id][0]);
  $("q").placeholder = tr(kinds[kind][1]);
  updateChannels();
  if (homeData) showHome(homeData);
  else showPicks();
  if ($("finder").hidden) openLibrary();
  else document.title = tr("SourceScout · 资源搜索");
  if (!$("results").hidden) showRelated(sharedLink($("q").value) ? "" : $("q").value);
});
window.addEventListener("hashchange", route);
initAccount();
route();
setInterval(() => {
  if ($("finder").hidden || !$("results").hidden || document.hidden) return;
  refreshHome();
}, 60000);

// Correction chips require an explicit click before starting another search.
document.addEventListener("searchsuggestion", ({ detail }) => shortcut(detail).click());
document.addEventListener("findresource", ({ detail }) => {
  reset();
  selectKind(detail.kind);
  defaultChannels();
  $("aliases").value = "";
  $("q").value = detail.title.slice(0, 160);
  flagOptions();
  requestAnimationFrame(() => {
    $("q").select();
    window.scrollTo(0, 0);
  });
});
