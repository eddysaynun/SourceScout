import { t as tr } from "./i18n.js";
import { $, el, icon } from "./ui.js";

export let user = null;
let session;
export async function request(path, body, account) {
  let response;
  try {
    response = await fetch("/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(account ? { "X-Account": account } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw Error(tr("暂时无法连接，请检查网络后重试。"));
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401 && user && account === user.id) {
    $("editor").close();
    setUser(null);
    toast(tr("登录已过期，请重新登录。"));
  }
  if (!response.ok || data === null) throw Error(tr(data?.error) || tr("服务暂时不可用，请稍后重试。"));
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

export async function initAccount() {
  $("account").onclick = async () => {
    try {
      await (await load()).account();
    } catch (e) {
      toast(e.message);
    }
  };
  if (location.pathname === "/auth/callback") {
    const params = new URLSearchParams(location.search);
    history.replaceState(null, "", "/");
    try {
      const lib = await load();
      const item = await lib.finishLogin(params);
      if (item?.topicId) await lib.copyTopic(item.topicId);
      else if (item?.items) await lib.addResources(item.items);
      else if (item) await lib.addResource(item);
    } catch (e) {
      toast(e.message);
    }
  } else getSession().catch(() => {});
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
async function load() {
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
  const [lib] = await Promise.all([import("./library.js"), styles]);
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
