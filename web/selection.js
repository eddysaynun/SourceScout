import { t as tr } from "./i18n.js";
import { $, el, icon } from "./ui.js";
import { collectSelection, toast, user } from "./library-entry.js";

// Deliberately tab-local. Even selections across several searches live only
// in memory. Only an explicit save passes title, URL and type to the library.
const chosen = new Map();
const limit = 100;
let active = false,
  visible = [],
  dialog;
const dialogNode = $("comparison");

function set(v, checked) {
  if (checked && !chosen.has(v.url) && chosen.size >= limit) {
    toast(tr("一次最多选择 ") + limit + tr(" 条资源。"));
    return false;
  }
  if (checked) chosen.set(v.url, v);
  else chosen.delete(v.url);
  return true;
}

function draw() {
  $("selection").hidden = !active;
  $("finder").classList.toggle("selecting", active);
  $("selectMode").setAttribute("aria-pressed", String(active));
  $("selectMode").lastChild.textContent = tr(active ? "退出多选" : "多选对比");
  if (!active) return;
  const n = chosen.size;
  let checked = 0;
  for (const article of visible) {
    const item = article.choice;
    if (!item) continue;
    let toggle = article.querySelector(".choose");
    if (!toggle) {
      const label = el("label", "", "choice");
      toggle = el("input", "", "choose");
      toggle.type = "checkbox";
      toggle.setAttribute("aria-label", tr("选择 ") + item.title);
      toggle.onchange = () => {
        set(article.choice, toggle.checked);
        draw();
      };
      label.append(toggle);
      article.querySelector(".identity").prepend(label);
    }
    toggle.checked = chosen.has(item.url);
    article.classList.toggle("chosen", toggle.checked);
    if (toggle.checked) checked++;
  }
  $("review").replaceChildren(el("span", tr("已选 ")), String(n));
  $("review").ariaLabel = tr("已选 ") + n;
  $("review").title = tr("查看已选资源");
  $("review").disabled = !n;
  $("chooseAll").hidden = !visible.length;
  const allLabel = checked === visible.length ? tr("取消全选") : tr("全选");
  $("chooseAll").ariaLabel = $("chooseAll").title = allLabel;
  $("chooseAll").replaceChildren(icon("selectAll", 19), el("span", allLabel));
  $("chooseAll").setAttribute("aria-pressed", String(checked === visible.length));
  for (const name of ["copyBatch", "saveBatch"]) $(name).disabled = !n;
  $("compare").disabled = n < 2;
  $("compare").title = tr("并排对比 2 至 4 条资源");
}

function exit() {
  chosen.clear();
  active = false;
  if (dialogNode.open) dialogNode.close();
  draw();
}
$("selectMode").prepend(icon("compare", 16));
$("selectMode").onclick = () => {
  if (active) exit();
  else {
    active = true;
    draw();
  }
};
$("cancelSelection").append(icon("close", 18));
$("cancelSelection").onclick = exit;
$("chooseAll").onclick = () => {
  const on = $("chooseAll").getAttribute("aria-pressed") !== "true";
  for (const article of visible) if (article.choice && !set(article.choice, on)) break;
  draw();
};
$("copyBatch").append(icon("copy", 17));
$("copyBatch").onclick = async () => {
  const text = [...chosen.values()].map((v) => v.title.replace(/\s+/g, " ") + " " + v.url).join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast(tr("已复制所选标题和链接"));
  } catch {
    window.prompt(tr("复制所选标题和链接"), text);
  }
};

function save(items = [...chosen.values()]) {
  if (dialogNode.open) dialogNode.close();
  collectSelection(
    items.map(({ title, url, kind, private: privateOnly }) => ({ title, url, kind, private: privateOnly })),
  );
}
$("saveBatch").prepend(icon("bookmark", 17));
$("saveBatch").onclick = () => save();
document.addEventListener("selectionsaved", ({ detail }) => {
  for (const url of detail) chosen.delete(url);
  active = chosen.size > 0;
  draw();
});
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    !e.defaultPrevented &&
    active &&
    !document.querySelector("dialog[open]") &&
    !$("finder").hidden &&
    !e.target.matches("input, select, textarea")
  )
    exit();
});
window.addEventListener("hashchange", () => dialogNode.close());
document.addEventListener("accountchange", () => {
  if (active && !user) exit();
});

async function open(compare) {
  try {
    dialog ??= await import("./compare.js");
    if (!chosen.size || $("finder").hidden) return;
    dialog.show(
      [...chosen.values()],
      compare,
      (url) => {
        chosen.delete(url);
        draw();
        if (chosen.size) open(compare);
        else dialogNode.close();
      },
      save,
    );
  } catch {
    toast(tr("加载失败，请重试。"));
  }
}
$("review").onclick = () => open(false);
$("compare").onclick = () => open(true);

export function updateSelection(articles, rows, describe) {
  visible = articles.filter((a) => a.choice);
  $("selectMode").hidden = !visible.length;
  if (!active) return;
  let changed = false;
  for (const [url, v] of chosen) {
    const item = rows.get(url);
    if (item && item !== v.raw) {
      const fresh = describe(item);
      if (fresh?.kind === v.kind) {
        chosen.set(url, fresh);
        changed = true;
      }
    }
  }
  if (!visible.length && !chosen.size && !rows.size) active = false;
  draw();
  if (changed && dialogNode.open) open(dialogNode.dataset.mode === "compare");
}
