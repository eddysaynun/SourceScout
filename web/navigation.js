import { $, el, icon } from "./ui.js";
import { t } from "./i18n.js";
import { looksLikeLink } from "./links.js";
import { compact } from "./query.js";
import { toast } from "./library-entry.js";

const key = "sourcescout.pins";
const canSave = (value) =>
  !!compact(value) &&
  value.length <= 160 &&
  !looksLikeLink(value) &&
  !/[?&=@]|token|password|密码/i.test(value);
const same = (a, b) => a.kind === b.kind && compact(a.title) === compact(b.title);
const pane = $("toggleSide");
let collapsed = false;
try {
  collapsed = localStorage.getItem("sourcescout.collapsed") === "1";
} catch {}
function updatePane() {
  document.body.classList.toggle("compactSide", collapsed);
  pane.setAttribute("aria-expanded", String(!collapsed));
  pane.title = pane.ariaLabel = t(collapsed ? "展开侧栏" : "收起侧栏");
}
pane.append(icon("panel", 21));
pane.onclick = () => {
  collapsed = !collapsed;
  updatePane();
  try {
    localStorage.setItem("sourcescout.collapsed", collapsed ? "1" : "0");
  } catch {}
};
$("language").prepend(icon("globe", 17));
$("openPins").append(icon("star", 20));
$("pin").append(icon("star", 19));
$("closePins").append(icon("close"));
$("closePins").onclick = () => $("pinDialog").close();
$("openPins").onclick = () => $("pinDialog").showModal();
$("searchKey").textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K";
const scheme = matchMedia("(prefers-color-scheme: dark)");
const appearance = () => (document.documentElement.dataset.theme = scheme.matches ? "dark" : "light");
appearance();
scheme.addEventListener("change", appearance);
const sections = [
  ["search", "搜索"],
  ["library", "我的知识库"],
  ["web", "公开专题"],
];
const guides = [
  ["transformer", "model", "读懂 Transformer"],
  ["recording", "media", "录制第一堂视频课"],
  ["books", "book", "创建数字书房"],
  ["space", "compass", "回到月球"],
];

export function navigation(kinds, getKind, choose) {
  let saved = [];
  const value = () => ({ title: $("q").value.trim(), kind: getKind() });
  function refresh() {
    const input = value();
    const visible = canSave(input.title);
    const on = visible && saved.some((v) => same(v, input));
    $("searchKey").hidden = !!input.title;
    $("pin").hidden = !visible;
    $("pin").setAttribute("aria-pressed", String(on));
    $("pin").title = $("pin").ariaLabel = t(on ? "取消保存搜索" : "保存搜索到本机");
  }
  function commit(next) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return toast(t("无法存储，请检查浏览器设置。"));
    }
    saved = next;
    if (!saved.length) $("pinDialog").close();
    draw();
  }
  function remove(v) {
    commit(saved.filter((p) => !same(v, p)));
  }
  function draw() {
    $("savedGroup").hidden = $("openPins").hidden = !saved.length;
    for (const name of ["pins", "mobilePins"]) {
      $(name).replaceChildren(
        ...saved.map((v) => {
          const line = el("div", "", "pinRow");
          const pick = el("button");
          pick.title = t(kinds[v.kind][0]) + " · " + v.title;
          pick.append(icon(v.kind, 17), el("span", v.title, "pickTitle"));
          pick.onclick = () => {
            $("pinDialog").close();
            if ($("finder").hidden) location.hash = "search";
            choose(v);
          };
          const clear = el("button", "", "icon");
          clear.title = clear.ariaLabel = t("移除") + " " + v.title;
          clear.append(icon("close", 14));
          clear.onclick = () => remove(v);
          line.append(pick, clear);
          return line;
        }),
      );
    }
    refresh();
  }
  function labels() {
    updatePane();
    document.querySelectorAll(".pages a").forEach((a, i) => {
      const [glyph, title] = sections[i];
      a.replaceChildren(icon(glyph, 21), el("span", t(title)));
    });
    $("guideList").replaceChildren(
      ...guides.map(([id, kind, title]) => {
        const a = el("a");
        a.href = "#topic/" + id;
        a.append(icon(kind, 17), el("span", t(title)));
        return a;
      }),
    );
    draw();
  }
  function read() {
    try {
      const data = JSON.parse(localStorage.getItem(key));
      saved = Array.isArray(data)
        ? data
            .filter(
              (v) => v && Object.hasOwn(kinds, v.kind) && typeof v.title === "string" && canSave(v.title),
            )
            .slice(0, 12)
        : [];
    } catch {}
  }
  read();
  labels();
  window.addEventListener("storage", (e) => {
    if (e.key === key || e.key === null) {
      read();
      draw();
    }
  });
  document.addEventListener("languagechange", labels);
  $("pin").onclick = () => {
    const v = value();
    if (!canSave(v.title)) return;
    if (saved.some((p) => same(p, v))) return remove(v);
    if (saved.length >= 12) {
      toast(t("最多保存 12 个搜索，请先移除一项。"));
      return;
    }
    commit([v, ...saved]);
  };
  return refresh;
}
