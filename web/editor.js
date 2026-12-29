import { $, el, icon } from "./ui.js";
import { toast, user } from "./library-entry.js";
import { categories, link, snapshot } from "./collection.js";
import { markdown, parseLines } from "./transfer.js";
import { readLibrary, mutate } from "./library-store.js";

export function button(label, fn, cls = "btn", glyph) {
  const b = el("button", label, cls);
  b.type = "button";
  if (glyph) b.prepend(icon(glyph, 17));
  b.onclick = fn;
  return b;
}
export function iconButton(text, glyph, fn) {
  const b = button("", fn, "icon", glyph);
  b.title = text;
  b.setAttribute("aria-label", text);
  return b;
}
export function anchor(title, href, cls) {
  const a = el("a", title, cls);
  a.href = href;
  return a;
}
export function external(title, url, cls) {
  const a = anchor(title, link(url), cls);
  a.target = "_blank";
  a.rel = "noopener noreferrer nofollow ugc";
  a.title = a.href;
  return a;
}
export function topicURL(id) {
  return location.origin + (id.length === 36 ? "/s/" : "/#topic/") + id;
}
export async function copy(text, label = "链接已复制") {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    window.prompt("复制内容", text);
    return;
  }
  if (!$("editor").open) toast(label);
}

const dialog = $("editor");
dialog.addEventListener("close", () => {
  if (!dialog.open) dialog.replaceChildren();
});
export function modal(title, submitText, submitAction) {
  const form = el("form", "", "sheet");
  const top = el("div", "", "sheetHead");
  const heading = el("h2", title);
  heading.id = "modalTitle";
  const body = el("div", "", "fields");
  const foot = el("div", "", "sheetFoot");
  const error = el("div", "", "alert");
  error.setAttribute("role", "alert");
  const cancel = () => dialog.close();
  const ok = button(submitText, null, "btn primary");
  ok.type = "submit";
  top.append(heading, iconButton("关闭", "close", cancel));
  foot.append(button("取消", cancel, "btn plain"), ok);
  form.append(top, body, error, foot);
  form.autocomplete = "off";
  dialog.replaceChildren(form);
  dialog.className = "";
  dialog.oncancel = (e) => {
    if (form.inert) e.preventDefault();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    error.textContent = "";
    form.inert = true;
    ok.setAttribute("aria-busy", "true");
    try {
      if ((await submitAction()) === false) return;
      if (form.isConnected) dialog.close();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      form.inert = false;
      ok.removeAttribute("aria-busy");
    }
  };
  return {
    body,
    foot,
    ok,
    heading,
    error,
    show() {
      if (!dialog.open) dialog.showModal();
      else (form.querySelector("[autofocus]") || form.querySelector("input,textarea,button"))?.focus();
    },
  };
}
export function field(label, value = "", max, placeholder = "", type = "text") {
  const wrap = el("label", label, "field");
  const input = el(type === "textarea" ? "textarea" : type === "select" ? "select" : "input");
  if (input.tagName === "INPUT") input.type = type;
  if (max) input.maxLength = max;
  input.placeholder = placeholder;
  input.setAttribute("aria-label", label);
  input.value = value;
  wrap.append(input);
  return { input, wrap };
}
function toggle(label, checked = false) {
  const wrap = el("label", label, "toggle");
  const input = el("input");
  input.type = "checkbox";
  input.checked = checked;
  wrap.prepend(input);
  return { input, wrap };
}
const hint = (text) => el("p", text, "hint");
function changed(hash) {
  if (hash && hash !== location.hash) location.hash = hash;
  else document.dispatchEvent(new Event("librarychange"));
}

export function editCollection(row, source) {
  const draft = row?.draft || source;
  const name = field("专题名称", draft?.title, 60, "例如，机器学习入门");
  const intro = field("简介", draft?.description, 500, "写下选材思路或建议的阅读顺序", "textarea");
  name.input.required = true;
  name.input.autofocus = true;
  const m = modal(
    row ? "编辑专题" : source ? "复制到我的知识库" : "新建专题",
    row ? "保存" : "创建",
    async () => {
      const saved = await mutate("save", row, {
        draft: {
          title: name.input.value,
          description: intro.input.value,
          items: draft?.items || [],
        },
      });
      changed("#library/" + saved.id);
      toast(row ? "专题已保存" : "已创建私密专题");
    },
  );
  m.body.append(name.wrap, intro.wrap);
  if (source) m.body.append(hint("将复制 " + source.items.length + " 条资源，后续更改互不影响。"));

  if (row) {
    m.foot.prepend(button("删除专题", () => remove(row), "btn danger plain"));
    const download = button(
      "导出 Markdown",
      () => {
        const url = URL.createObjectURL(new Blob([markdown(draft)], { type: "text/markdown;charset=utf-8" }));
        const a = anchor("", url);
        a.download = draft.title.replace(/[\\/:*?"<>|]/g, "_") + ".md";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      "btn",
      "download",
    );
    m.body.append(download, hint("文件包含已保存的私密资源、完整链接和笔记。"));
  }
  m.show();
}
function remove(row, index) {
  const whole = index === undefined;
  const title = whole ? row.draft.title : row.draft.items[index].title;
  const m = modal(whole ? "删除专题" : "移除资源", whole ? "删除" : "移除", async () => {
    if (whole) await mutate("delete", row);
    else
      await mutate("save", row, {
        draft: { ...row.draft, items: row.draft.items.filter((_, i) => i !== index) },
      });
    changed(whole ? "#library" : null);
    toast(whole ? "专题已删除" : row.public_id ? "已移除，更新发布后公开页生效" : "资源已移除");
  });
  m.body.append(
    el(
      "p",
      whole
        ? "删除「" +
            title +
            "」及其中 " +
            row.draft.items.length +
            " 条资源？" +
            (row.public_id ? "公开链接也会立即失效。" : "删除后无法恢复。")
        : "从「" +
            row.draft.title +
            "」中移除「" +
            title +
            "」？" +
            (row.public_id ? "公开版本在更新发布前保持不变。" : ""),
    ),
  );
  m.ok.className = "btn destructive";
  m.show();
}

export async function editResource(seed, owner, index, another = false) {
  let rows;
  try {
    rows = await readLibrary();
  } catch (error) {
    toast(error.message);
    return;
  }
  if (owner && !rows.some((row) => row.id === owner.id && row.revision === owner.revision)) {
    changed();
    toast("专题已更新，请重新选择资源。");
    return;
  }
  const editing = index !== undefined;
  const raw = seed?.url && link(seed.url);
  const includes = (r) => r.draft.items.some((i) => i.url === raw);
  const existing = raw && !editing && !another && rows.find(includes);
  if (existing) {
    const i = existing.draft.items.findIndex((v) => v.url === raw);
    const pick = modal("已收藏", "编辑资源", () => editResource(existing.draft.items[i], existing, i));
    pick.body.append(
      el("p", "「" + existing.draft.items[i].title + "」已在「" + existing.draft.title + "」中。"),
    );
    const selectOther = button("另存到…", () => editResource(seed, null, undefined, true));
    pick.foot.replaceChildren(selectOther, pick.ok);
    pick.show();
    return;
  }
  const row = owner;
  const target = field("收录到", "", "", "", "select");
  for (const c of rows) {
    if (!another || !includes(c)) target.input.add(new Option(c.draft.title, c.id));
  }
  if (!editing) target.input.add(new Option("＋ 新建专题", ""));
  if (row) target.input.value = row.id;
  const newTitle = field("新专题名称", rows.length ? "" : "我的收藏", 60, "输入专题名称");
  const url = field("资源链接", seed?.url, 2048, "https://", "url");
  const title = field("资源名称", seed?.title?.slice(0, 300), 300, "给资源起个名字");
  const kind = field("类别", "", "", "", "select");
  for (const [id, text] of Object.entries(categories)) kind.input.add(new Option(text, id));
  kind.input.value = seed?.kind || "web";
  const tags = field("标签", seed?.tags?.join("，"), 260, "用逗号分隔");
  const note = field("笔记", seed?.note, 2000, "为什么值得收藏？", "textarea");
  const hidden = toggle("仅自己可见，发布专题时排除这条资源", seed?.private);
  url.input.required = true;
  title.input.required = !!seed?.url;
  (seed?.url ? note : url).input.autofocus = true;
  if (!seed?.url)
    url.input.onchange = () => {
      if (!title.input.value.trim() && url.input.validity.valid && url.input.value)
        title.input.placeholder = new URL(url.input.value).hostname;
    };
  const meta = el("div", "", "inline");
  meta.append(kind.wrap, tags.wrap);
  const batch = field(
    "链接清单",
    "",
    160000,
    "每行一条链接，也支持标题加空格加链接，或 Markdown 链接。",
    "textarea",
  );
  batch.wrap.hidden = true;
  const summary = hint("");
  const destination = () => rows.find((c) => c.id === target.input.value);
  const parse = () => parseLines(batch.input.value, destination()?.draft.items || []);
  function count() {
    if (batch.wrap.hidden || !batch.input.value) {
      summary.textContent = "";
      return;
    }
    try {
      const { items, duplicates } = parse();
      summary.textContent =
        "将添加 " + items.length + " 条" + (duplicates ? "，跳过 " + duplicates + " 个重复链接" : "");
    } catch (e) {
      summary.textContent = e.message;
    }
  }
  batch.input.oninput = count;
  const m = modal(editing ? "编辑资源" : "收藏到知识库", "保存", async () => {
    const dest = destination();
    const draft = dest?.draft || { title: newTitle.input.value, items: [] };
    const fields = {
      kind: kind.input.value,
      tags: tags.input.value
        .split(/[，,、]/)
        .map((t) => t.trim())
        .filter(Boolean),
      note: batch.wrap.hidden ? note.input.value : "",
      private: hidden.input.checked,
    };
    if (!batch.wrap.hidden) {
      const added = parse().items.map((i) => ({ ...i, ...fields }));
      if (!added.length) throw Error("没有可新增的链接。");
      const saved = await mutate("save", dest, { draft: { ...draft, items: [...added, ...draft.items] } });
      changed("#library/" + saved.id);
      toast("已添加 " + added.length + " 条资源" + (saved.public_id ? "，公开版未变" : ""));
      return;
    }
    const href = link(url.input.value);
    const item = { ...fields, title: title.input.value.trim() || new URL(href).hostname, url: href };
    if (editing && dest.id !== row.id) {
      await mutate("move", row, { index, item, destination: { id: dest.id, revision: dest.revision } });
      changed();
      toast(
        "已移至「" + dest.draft.title + "」" + (dest.public_id || row.public_id ? "，公开版未变" : ""),
        "查看",
        "#library/" + dest.id,
      );
      return;
    }
    const items = draft.items.slice();
    if (editing) items[index] = item;
    else items.unshift(item);
    const saved = await mutate("save", dest, { draft: { ...draft, items } });
    const here = location.hash.startsWith("#library");
    if (here) changed(dest ? null : "#library/" + saved.id);
    toast(
      saved.public_id ? "已保存为草稿，公开版未变" : "已保存到「" + saved.draft.title + "」",
      here ? "" : "查看",
      "#library/" + saved.id,
    );
  });
  function select() {
    newTitle.wrap.hidden = !!target.input.value;
    newTitle.input.required = !target.input.value;
    count();
  }
  target.input.onchange = select;
  select();
  if (target.input.options.length > 1) m.body.append(target.wrap);
  if (!editing) m.body.append(newTitle.wrap);
  m.body.append(url.wrap, title.wrap, batch.wrap, summary, meta, note.wrap, hidden.wrap);
  if (!seed) {
    const switcher = button(
      "批量添加",
      () => {
        const many = batch.wrap.hidden;
        switcher.textContent = many ? "单条添加" : "批量添加";
        batch.wrap.hidden = batch.input.disabled = !many;
        batch.input.required = many;
        title.wrap.hidden = url.wrap.hidden = url.input.disabled = many;
        note.wrap.hidden = many;
        m.heading.textContent = many ? "批量添加" : "收藏到知识库";
        m.error.textContent = "";
        (many ? batch.input : url.input).focus();
        count();
      },
      "linkButton switcher",
    );
    m.foot.prepend(switcher);
  }
  if (editing) m.foot.prepend(button("移除", () => remove(row, index), "btn danger plain"));
  m.show();
}

export function publish(row) {
  const live = !!row.public_id;
  const listed = toggle("在公开专题中展示", !!row.listed);
  const notes = toggle("同时公开笔记", !!row.notes);
  const preview = el("div", "", "preview");
  const m = modal("发布预览", live ? "更新发布" : "确认发布", async () => {
    const saved = await mutate("publish", row, { listed: listed.input.checked, notes: notes.input.checked });
    changed();
    const url = topicURL(saved.public_id);
    const done = modal(live ? "公开版已更新" : "专题已发布", "复制链接", async () => {
      await copy(url);
      toast("链接已复制");
    });
    done.body.append(anchor(url, url, "publicUrl"));
    done.foot.replaceChildren(anchor("查看公开页", "#topic/" + saved.public_id, "btn"), done.ok);
    done.show();
  });
  function render() {
    const published = snapshot(row.draft, notes.input.checked);
    const selected = row.draft.items.filter((i) => !i.private);
    const removed = published.items.filter((i, n) => i.url !== selected[n].url).length;
    const excluded = row.draft.items.length - selected.length;
    const scope = listed.input.checked
      ? "将在公开专题和你的公开主页展示。"
      : "任何获得链接的人都能查看此专题。";
    preview.replaceChildren(hint(scope + (excluded ? "已排除 " + excluded + " 条私密资源。" : "")));
    if (removed)
      preview.append(el("p", "已清理 " + removed + " 条链接中的参数或片段，请检查下方地址。", "warn"));
    preview.append(el("h3", published.title), hint(user.name + " · " + selected.length + " 条资源"));
    if (published.description) preview.append(el("p", published.description));
    for (const item of published.items) {
      const part = el("div", "", "sample");
      part.append(external(item.title, item.url), hint(item.url));
      if (item.tags.length) part.append(hint(item.tags.map((t) => "#" + t).join(" ")));
      if (item.note) part.append(el("p", item.note));
      preview.append(part);
    }
  }
  m.body.append(listed.wrap, notes.wrap, preview);
  notes.input.onchange = listed.input.onchange = render;
  if (live) m.foot.prepend(button("撤回发布", () => unpublish(row), "btn plain danger"));
  try {
    render();
  } catch (e) {
    m.body.replaceChildren(hint(e.message));
    m.ok.hidden = true;
  }
  m.show();
}
function unpublish(row) {
  const m = modal("撤回发布", "确认撤回", async () => {
    await mutate("unpublish", row);
    changed();
    toast("已撤回，原链接已失效");
  });
  m.body.append(el("p", "原链接将立即失效，知识库里的资源和笔记会保留。"));
  m.ok.className = "btn destructive";
  m.show();
}
