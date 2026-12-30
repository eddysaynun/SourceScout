import { t as tr } from "./i18n.js";
import { $, el, icon } from "./ui.js";

export let user = null;
let session;
export async function request(path, body, account, signal, readStream) {
  let response;
  try {
    const timeout = AbortSignal.timeout(15000);
    response = await fetch("/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(account ? { "X-Account": account } : {}),
        ...(readStream ? { Accept: "application/x-ndjson" } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw Error(tr("暂时无法连接，请检查网络后重试。"));
  }
  const streaming =
    readStream && response.ok && response.headers.get("Content-Type")?.startsWith("application/x-ndjson");
  const data = await (streaming ? readStream(response.body) : response.json()).catch(() => null);
  if (response.status === 401 && user && account === user.id) {
    $("editor").close();
    setUser(null);
    toast(tr("登录已过期，请重新登录。"));
  }
  if (!response.ok || data === null) {
    const error = Error(tr(data?.error) || tr("服务暂时不可用，请稍后重试。"));
    error.status = response.status;
    throw error;
  }
  return data;
}

export function setUser(next, broadcast = true) {
  const changed = next?.id !== user?.id;
  user = next;
  const button = $("account");
  button.textContent = next ? Array.from(next.name)[0] : tr("登录");
  if (next?.avatar) {
    const img = new Image(36, 36);
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.onerror = () => img.remove();
    img.src = next.avatar;
    button.append(img);
  }
  button.title = next ? next.name + tr(" · 账号设置") : tr("登录或注册");
  button.setAttribute("aria-label", button.title);
  button.classList.toggle("signed", !!next);
  if (changed) {
    updateMarks();
    document.dispatchEvent(new Event("accountchange"));
  }
  if (broadcast) {
    try {
      localStorage.setItem("sourcescout.account", crypto.randomUUID());
    } catch {}
  }
}
export function getSession() {
  if (!session) {
    const task = request("auth/session")
      .then(({ user: next, config }) => {
        if (task === session) setUser(next, false);
        return config;
      })
      .catch((e) => {
        if (task === session) session = null;
        throw e;
      });
    session = task;
  }
  return session;
}
window.addEventListener("storage", (e) => {
  if (e.key === "sourcescout.account") location.reload();
  if (e.key === "sourcescout.updated" && !document.querySelector(".rail")) {
    updateMarks();
    if (document.querySelector(".bookmark")) syncBookmarks();
  }
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});

// Load just the form and cropper on account intent. Fetch both dependencies
// in parallel with their importer to avoid a waterfall on high-RTT connections.
let accountModule;
function loadAccount() {
  accountModule ??= Promise.all([
    import("./account.js"),
    import("./avatar.js"),
    import("./forms.js"),
    loadStyles(),
  ])
    .then(([module]) => module)
    .catch((error) => {
      accountModule = null;
      throw error;
    });
  return accountModule;
}
function clearAccountRoute() {
  if (/^#(login|register)$/.test(location.hash))
    history.replaceState(history.state, "", location.pathname + location.search);
}
let opening = 0;
async function openAccount() {
  const button = $("account");
  const attempt = ++opening;
  const busy = setTimeout(() => {
    if (attempt === opening) button.setAttribute("aria-busy", "true");
  }, 180);
  try {
    const [module] = await Promise.all([loadAccount(), getSession()]);
    if (attempt !== opening || document.querySelector("dialog[open]")) return;
    if (user && /^#(login|register)$/.test(location.hash)) {
      location.hash = "#library";
      return;
    }
    await module.account();
  } catch (e) {
    if (attempt === opening) {
      clearAccountRoute();
      toast(e.message);
    }
  } finally {
    clearTimeout(busy);
    if (attempt === opening) button.removeAttribute("aria-busy");
  }
}
export async function initAccount() {
  const button = $("account");
  button.onclick = openAccount;
  const warm = () => loadAccount().catch(() => {});
  for (const event of ["pointerenter", "focus", "pointerdown"])
    button.addEventListener(event, warm, { once: true, passive: true });
  const openLink = () => {
    if (/^#(login|register)$/.test(location.hash)) openAccount();
  };
  $("editor").addEventListener("close", () => {
    if ($("editor").open || !/^#(login|register)$/.test(location.hash)) return;
    if (user) location.hash = "#library";
    else clearAccountRoute();
  });
  window.addEventListener("hashchange", () => {
    opening++;
    button.removeAttribute("aria-busy");
    if ($("editor").open) $("editor").close();
    openLink();
  });
  if (location.pathname === "/auth/callback") {
    const params = new URLSearchParams(location.search);
    history.replaceState(null, "", "/");
    try {
      const item = await (await loadAccount()).finishLogin(params);
      if (item?.topicId) await (await load()).copyTopic(item.topicId);
      else if (item?.items) await (await load()).addResources(item.items);
      else if (item) await (await load()).addResource(item);
    } catch (e) {
      toast(e.message);
    }
  } else {
    getSession().catch(() => {});
    openLink();
  }
}

let timer;
export function toast(message, action, href) {
  const tip = $("toast");
  tip.replaceChildren(message);
  if (action) {
    const a = el("a", action);
    a.href = href;
    a.onclick = () => {
      tip.hidden = true;
    };
    tip.append(a);
  }
  tip.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(
    () => {
      tip.hidden = true;
    },
    action ? 5200 : 2400,
  );
}

let styles;
function loadStyles() {
  if (!styles) {
    const css = el("link");
    css.rel = "stylesheet";
    css.href = "/library.css";
    styles = new Promise((resolve, reject) => {
      css.onload = resolve;
      css.onerror = () => {
        styles = null;
        css.remove();
        reject(Error(tr("样式加载失败。")));
      };
    });
    document.head.append(css);
  }
  return styles;
}
async function load() {
  const [lib] = await Promise.all([import("./library.js"), loadStyles()]);
  return lib;
}

export async function openLibrary() {
  const path = location.href;
  const root = $("workspace");
  root.replaceChildren(el("p", tr("正在打开…"), "loading"));
  try {
    const lib = await load();
    if (location.href === path) await lib.renderPage();
  } catch {
    if (location.href === path) root.replaceChildren(el("p", tr("加载失败，请刷新重试。")));
  }
}

export async function openRestricted(signal) {
  const root = $("workspace");
  root.replaceChildren(el("p", tr("正在打开…"), "loading"));
  document.title = "SourceScout";
  try {
    const [view] = await Promise.all([import("./restricted.js"), loadStyles(), getSession()]);
    if (!signal.aborted) view.mount(root, signal);
  } catch {
    if (!signal.aborted) root.replaceChildren(el("p", tr("加载失败，请刷新重试。")));
  }
}

let saved = new Set(),
  marksFreshUntil = 0,
  marksTask;
export function mark(button) {
  const active = saved.has(button.dataset.link);
  button.title = active ? tr("已收藏，编辑或另存") : tr("收藏到知识库");
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(active));
}
export function updateMarks(urls) {
  marksTask = null;
  marksFreshUntil = urls ? Date.now() + 60000 : 0;
  saved = new Set(urls);
  document.querySelectorAll(".bookmark").forEach(mark);
}
export function bookmark(url, title, kind, details = {}) {
  const button = el("button", "", "icon bookmark");
  button.dataset.link = new URL(url).href;
  button.append(icon("bookmark", 18));
  mark(button);
  button.onclick = async () => {
    try {
      const lib = await load();
      await lib.addResource({ title, url, kind, ...details });
    } catch (error) {
      toast(error.message || tr("加载失败，请重试。"));
    }
  };
  return button;
}
export async function syncBookmarks() {
  await getSession().catch(() => {});
  if (!user) return updateMarks();
  if (Date.now() < marksFreshUntil) return;
  if (marksTask) return marksTask;
  const task = request("library/marks", null, user.id)
    .then((urls) => {
      if (marksTask === task) updateMarks(urls);
    })
    .catch(() => {
      if (marksTask === task) marksTask = null;
    });
  marksTask = task;
  return task;
}

export async function collectSelection(items) {
  try {
    await (await load()).addResources(items);
  } catch (error) {
    toast(error.message || tr("加载失败，请重试。"));
  }
}

document.addEventListener("languagechange", () => setUser(user, false));
