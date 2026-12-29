// Translate only application copy. Search queries, third-party titles, user
// notes, account names and page content never enter the translation table.
export let english = false;
export const locale = () => (english ? "en" : "zh-CN");
let strings = {};
// Only known validation messages from the collection schema go through this path.
function validation(key) {
  if (typeof key !== "string") return key;
  const long = key.match(/^(.+)最多 (\d+) 个字符。$/);
  if (long && Object.hasOwn(strings, long[1]))
    return t(long[1]) + " can be up to " + long[2] + " characters.";
  const required = key.match(/^请填写(.+)。$/);
  if (required && Object.hasOwn(strings, required[1])) return t(required[1]) + " is required.";
  const limit = key.match(/^每个专题最多收录 (\d+) 条资源。$/);
  return limit ? "Each collection holds up to " + limit[1] + " resources." : key;
}
export function count(n, suffix) {
  if (english && n === 1 && Object.hasOwn(strings, suffix + "|one")) return n + strings[suffix + "|one"];
  return n + t(suffix);
}
export function t(key, params) {
  const value = !english ? key : Object.hasOwn(strings, key) ? strings[key] : validation(key);
  return params ? value.replace(/\{(\w+)\}/g, (_, name) => params[name]) : value;
}

const parts = [];
function rememberShell() {
  const root = document.body;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const key = node.data.trim();
    if (/\p{Script=Han}/u.test(key) && !node.parentElement.closest("template")) {
      const original = node.data;
      parts.push(() => {
        if (node.isConnected) node.data = original.replace(key, () => t(key));
      });
    }
  }
  for (const attr of ["aria-label", "title", "placeholder", "label"]) {
    for (const el of root.querySelectorAll("[" + attr + "]")) {
      const key = el.getAttribute(attr);
      if (/\p{Script=Han}/u.test(key)) parts.push(() => el.setAttribute(attr, t(key)));
    }
  }
}

async function language(on, persist = false) {
  if (on && !english) strings = (await import("./en.js")).default;
  if (persist) {
    const setting = on ? "en" : "zh";
    try {
      localStorage.setItem("sourcescout.language", setting);
    } catch {}
    const url = new URL(location.href);
    if (url.searchParams.has("lang")) {
      url.searchParams.set("lang", setting);
      history.replaceState(history.state, "", url);
    }
  }
  english = on;
  document.documentElement.lang = locale();
  for (const update of parts) update();
  const button = document.getElementById("language");
  button.lastChild.textContent = on ? "中文" : "EN";
  button.title = button.ariaLabel = on ? "切换到简体中文" : "Switch to English";
  document.dispatchEvent(new Event("languagechange"));
}

if (typeof document !== "undefined") {
  const requested = new URLSearchParams(location.search).get("lang");
  let saved;
  try {
    saved = localStorage.getItem("sourcescout.language");
  } catch {}
  const choice = /^(zh|en)$/.test(requested) ? requested : saved;
  rememberShell();
  await language(choice ? choice === "en" : !navigator.language.startsWith("zh")).catch(() =>
    language(false),
  );
  const button = document.getElementById("language");
  button.onclick = async () => {
    button.disabled = true;
    try {
      await language(!english, true);
    } catch {
      const tip = document.getElementById("toast");
      tip.textContent = "语言包加载失败，请重试。";
      tip.hidden = false;
      setTimeout(() => (tip.hidden = true), 2500);
    } finally {
      button.disabled = false;
    }
  };
}
