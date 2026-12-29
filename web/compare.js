import { t as tr, locale, count } from "./i18n.js";
import { $, el, icon } from "./ui.js";

const dialog = $("comparison");
const subset = new Set();
let comparingSubset = false;
function removeButton(v, remove) {
  const b = el("button", "", "icon");
  b.append(icon("close", 15));
  b.title = tr("移出清单");
  b.setAttribute("aria-label", tr("移出 ") + v.title);
  b.onclick = () => remove(v.url);
  return b;
}
function title(v) {
  const link = el(v.tone === "fail" ? "span" : "a", v.title, "comparedTitle");
  link.title = v.title;
  if (link.tagName === "A") {
    link.href = v.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.append(icon("open", 13));
  }
  return link;
}

export function show(all, compare, remove, save) {
  const many = compare && all.length > 4;
  const picking = many && !comparingSubset;
  const items = many && comparingSubset ? all.filter((v) => subset.has(v.url)) : all;
  const wide = compare && items.length >= 2 && items.length <= 4;
  dialog.dataset.mode = compare ? "compare" : "review";
  const head = el("div", "", "dialogHead");
  const heading = el("h2", wide ? tr("资源对比") : tr("已选资源 ") + items.length);
  heading.id = "comparisonTitle";
  const close = el("button", "", "icon");
  close.append(icon("close", 20));
  close.setAttribute("aria-label", tr("关闭"));
  close.onclick = () => dialog.close();
  head.append(heading, close);
  const scroll = el("div", "", "comparisonBody");
  const foot = el("div", "", "dialogFoot");
  const collect = el("button", tr("全部收藏"), "submit");
  collect.prepend(icon("bookmark", 16));
  collect.onclick = () => save(items);
  const previous = dialog.querySelector(".comparisonBody");
  const wasWide = dialog.classList.contains("comparing");
  const focused = [...dialog.querySelectorAll("button,input")].indexOf(document.activeElement);
  const diff = el("input");
  diff.type = "checkbox";
  diff.checked = Boolean(dialog.querySelector(".dialogFoot input:checked"));
  if (wide) {
    const table = el("table");
    table.setAttribute("aria-label", tr("资源对比"));
    const top = table.createTHead().insertRow();
    top.append(el("th", tr("资源")));
    for (const v of items) {
      const cell = el("th");
      cell.scope = "col";
      if (!many) cell.append(removeButton(v, remove));
      cell.append(title(v));
      top.append(cell);
    }
    const body = table.createTBody();
    function field(name, read, render) {
      const values = items.map(read);
      if (values.every((value) => !value || value === "—")) return;
      const row = body.insertRow();
      const key = el("th", tr(name));
      key.scope = "row";
      row.append(key);
      row.classList.toggle("same", new Set(values).size === 1);
      for (const [i, v] of items.entries()) {
        const cell = row.insertCell();
        if (render) render(cell, v);
        else cell.textContent = values[i] || "—";
      }
    }
    field(tr("来源"), (v) => v.origin);
    field(
      tr("检测"),
      (v) => v.label,
      (cell, v) => cell.append(el("span", v.label, v.tone)),
    );
    field("作者", (v) => v.raw.author);
    field("标识符", (v) => v.reference);
    field("语言", (v) => v.raw.language?.toUpperCase());
    for (const key of new Set(items.flatMap((v) => Object.keys(v.specs))))
      field(key, (v) =>
        v.specs[key]
          ?.split(" / ")
          .map((value) => tr(value))
          .join(" / "),
      );
    field(tr("格式"), (v) => v.format);
    field(tr("大小"), (v) => v.size);
    field(tr("方式"), (v) => v.method);
    field(tr("时间"), (v) => v.raw.checked_at && new Date(v.raw.checked_at * 1000).toLocaleString(locale()));
    field(tr("目录"), (v) => v.raw.folder);
    field(
      tr("预览"),
      (v) => v.preview?.join("\n"),
      (cell, v) => {
        const files = v.preview || [];
        if (!files.length) cell.textContent = "—";
        for (const f of files.slice(0, 3)) cell.append(el("div", f, "previewItem"));
        if (files.length > 3) {
          const details = el("details");
          details.append(el("summary", tr("另有 ") + count(files.length - 3, " 个文件")));
          for (const f of files.slice(3)) details.append(el("div", f, "previewItem"));
          cell.append(details);
        }
      },
    );
    field("SHA-256", (v) => v.raw.reported_sha256);
    field(tr("网址"), (v) => v.url);
    scroll.append(table);
    const label = el("label", tr("只看差异"));
    diff.onchange = () => table.classList.toggle("differences", diff.checked);
    diff.onchange();
    label.prepend(diff);
    foot.append(label);
    if (many) {
      const change = el("button", tr("重新选择"));
      change.onclick = () => {
        comparingSubset = false;
        show(all, true, remove, save);
      };
      foot.append(change);
    }
  } else if (picking) {
    // The comparison columns are independent from the full, cross-query selection.
    const checks = [];
    scroll.append(el("p", tr("选择 2 至 4 条资源进行对比。")));
    const refresh = () => {
      for (const c of checks) c.disabled = !c.checked && subset.size >= 4;
      collect.disabled = subset.size < 2;
      collect.textContent = tr("对比") + " (" + subset.size + ")";
    };
    for (const v of items) {
      const label = el("label", "", "reviewLine compareChoice");
      const toggle = el("input");
      toggle.type = "checkbox";
      toggle.checked = subset.has(v.url);
      toggle.onchange = () => {
        if (toggle.checked) subset.add(v.url);
        else subset.delete(v.url);
        refresh();
      };
      const body = el("span");
      body.append(
        el("strong", v.title),
        el("small", [v.origin, v.format, v.size, v.label].filter((t) => t && t !== "—").join(" · ")),
      );
      label.append(toggle, body);
      scroll.append(label);
      checks.push(toggle);
    }
    const cancel = el("button", tr("取消"));
    cancel.onclick = () => dialog.close();
    foot.append(cancel);
    collect.onclick = () => {
      comparingSubset = true;
      show(all, true, remove, save);
    };
    refresh();
  } else {
    for (const v of items) {
      const row = el("div", "", "reviewLine");
      const body = el("div");
      body.append(
        title(v),
        el("small", [v.origin, v.format, v.size, v.label].filter((t) => t !== "—").join(" · ")),
      );
      row.append(icon(v.kind), body, removeButton(v, remove));
      scroll.append(row);
    }
    const back = el("button", tr("继续选择"));
    back.onclick = () => dialog.close();
    foot.append(back);
  }
  foot.append(collect);
  dialog.classList.toggle("comparing", wide);
  dialog.replaceChildren(head, scroll, foot);
  if (!dialog.open) dialog.showModal();
  if (previous && wasWide !== wide) close.focus({ preventScroll: true });
  if (previous && wasWide === wide) {
    scroll.scrollTo(previous.scrollLeft, previous.scrollTop);
    const targets = dialog.querySelectorAll("button,input");
    if (focused !== -1) targets[Math.min(focused, targets.length - 1)].focus({ preventScroll: true });
  }
}
dialog.onclose = () => {
  if (dialog.open) return;
  dialog.replaceChildren();
  subset.clear();
  comparingSubset = false;
};
