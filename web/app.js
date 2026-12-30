import { english, t as tr } from "./i18n.js";
import { navigation } from "./navigation.js";
import { sharedLink, looksLikeLink } from "./links.js";
import { searchOptions } from "./search-options.js";
import { identifier, modelName, compact, catalogEntry } from "./query.js";
import { profile, interests, recommend, related } from "./recommend.js";
import { attachSuggestions, titleFor } from "./suggest.js";
import { picks, channelNames } from "./picks.js";
import { $, el, icon } from "./ui.js";
import { toast, openLibrary, openRestricted, syncBookmarks, initAccount } from "./library-entry.js";

const kinds = {
  film: ["影视", "输入电影或剧集名称"],
  book: ["图书", "输入书名、作者或 ISBN"],
  software: ["软件", "输入软件、系统或 GitHub 地址"],
  paper: ["论文", "输入标题、DOI 或 arXiv 编号"],
  model: ["AI 模型", "输入模型名或模型仓库地址"],
  media: ["媒体", "搜索照片、视频和音频"],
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
const options = searchOptions(() => kind);

function queryChanged() {
  refreshPin();
  $("q").setCustomValidity("");
}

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
    kind = k;
    options.refresh();
    queryChanged();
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
    queryChanged();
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
selectKind(kind, systemPicks);
$("q").oninput = () => {
  queryChanged();
  if (!$("q").value) reset();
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
  if (!direct && (!compact(q) || q.length > 240)) {
    $("q").setCustomValidity(tr("请输入 240 字以内的关键词。"));
    $("q").reportValidity();
    return;
  }
  syncBookmarks();
  const { channels, verify } = options.request();
  if (!direct && channels.includes("official") && kind === "model" && !modelName(q)) {
    $("q").setCustomValidity(tr("请输入模型名或模型仓库地址，例如 Qwen3.5"));
    $("q").reportValidity();
    return;
  }
  current?.abort();
  const controller = new AbortController();
  current = controller;
  const request = { q, kind, channels, verify, async: true };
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
    if (v.channel) options.refresh(v.channel);
    $("q").value = v.localized ? titleFor(kind, v.title) : v.title;
    queryChanged();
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
  options.setCatalog(data.catalog_channels);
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
let restrictedVisit;
window.addEventListener("pagehide", () => restrictedVisit?.abort());
function route() {
  restrictedVisit?.abort();
  restrictedVisit = null;
  dismissSuggestions();
  $("interests").close();
  $("settings").close();
  const share = /^\/(s|u)\//.test(location.pathname);
  if (share && location.hash) {
    $("sharedTopic")?.remove();
    history.replaceState(null, "", "/" + location.hash);
  }
  const section = location.hash.slice(1).split("/")[0] || (share ? "topic" : "search");
  const library = section === "library";
  const publicPage = section === "topics" || section === "topic" || section === "shelf";
  const restricted = catalogEntry.test(location.hash.slice(1));
  const search = !library && !publicPage && !restricted;
  for (const a of document.querySelectorAll(".pages a")) {
    if (!restricted && a.hash === (search ? "#search" : library ? "#library" : "#topics"))
      a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  if (!search && !$("finder").hidden) searchScroll = window.scrollY;
  $("finder").hidden = !search;
  $("workspace").hidden = search;
  if (!search) {
    window.scrollTo(0, 0);
    if (restricted) {
      restrictedVisit = new AbortController();
      openRestricted(restrictedVisit.signal);
    } else openLibrary();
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
  if (homeData) showHome(homeData);
  else showPicks();
  if (!$("finder").hidden) document.title = tr("SourceScout · 资源搜索");
  else if (!restrictedVisit) openLibrary();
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
  $("q").value = detail.title.slice(0, 160);
  queryChanged();
  requestAnimationFrame(() => {
    $("q").select();
    window.scrollTo(0, 0);
  });
});
