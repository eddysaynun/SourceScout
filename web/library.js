import { t as tr, locale, count as quantity, english } from "./i18n.js";
import { $, el, icon } from "./ui.js";
import { request, getSession, user, toast, bookmark, syncBookmarks } from "./library-entry.js";
import { account } from "./account.js";
import { readLibrary, mutate } from "./library-store.js";
import {
  editCollection,
  editResource,
  collectBatch,
  publish,
  button,
  anchor,
  external,
  iconButton,
  topicURL,
  copy,
} from "./editor.js";
import { categories } from "./collection.js";
export { account, finishLogin } from "./account.js";

const root = $("workspace");
const localURL = (id) => "#library/" + id;
let navigation = 0;
const date = (seconds) => new Date(seconds * 1000).toLocaleDateString(locale());
const glyph = (key, n = 21) => {
  const span = el("span", "", "bookIcon");
  span.dataset.kind = key;
  span.append(icon(key, n));
  return span;
};

export async function addResource(item) {
  await account(() => editResource(item), item);
}

export async function addResources(items) {
  await account(async () => collectBatch(items, await readLibrary()), { items });
}

function update() {
  if (!root.hidden) renderPage();
  else if (!$("results").hidden) syncBookmarks();
}
document.addEventListener("librarychange", update);
document.addEventListener("accountchange", () => {
  if (location.hash.startsWith("#library")) update();
  else if (document.querySelector(".bookmark")) syncBookmarks();
});
window.addEventListener("hashchange", () => {
  if ($("editor").open) $("editor").close();
});

function empty(title, detail, ...actions) {
  const body = el("div", "", "shelfEmpty");
  const art = el("div", "", "miniShelf");
  art.setAttribute("aria-hidden", "true");
  for (const kind of ["paper", "book", "film"]) art.append(glyph(kind, 26));
  const row = el("div", "", "inline");
  row.append(...actions);
  body.append(art, el("h2", title), el("p", detail), row);
  return body;
}
export async function renderPage() {
  const visit = ++navigation,
    url = location.href;
  const [route, id] = location.hash
    ? location.hash.slice(1).split("/")
    : [location.pathname.startsWith("/u/") ? "shelf" : "topic", location.pathname.slice(3)];
  const active = () => visit === navigation && url === location.href && !root.hidden;
  if (!active()) return;
  try {
    let content, title;
    if (route === "library") {
      title = tr("我的知识库");
      await getSession();
      if (!active()) return;
      if (!user) {
        content = empty(
          tr("我的知识库"),
          tr("登录后即可收藏资源、记录笔记，在不同设备上整理专题。"),
          button(tr("登录或注册"), () => account(), "btn primary"),
          anchor(tr("浏览公开专题"), "#topics", "btn"),
        );
      } else {
        const rows = await readLibrary();
        if (!active()) return;
        const row = rows.find((c) => c.id === id);
        if (id && !row) {
          history.replaceState(null, "", "#library");
          return renderPage();
        }
        content = libraryView(rows, row);
        title = row?.draft.title || title;
      }
    } else if (route === "topics") {
      title = tr("公开专题");
      content = directory(await request("topics"));
    } else if (route === "topic" || route === "shelf") {
      const initial = $("sharedTopic");
      const doc = initial
        ? JSON.parse(initial.content.textContent)
        : route === "shelf"
          ? await request("shelves/" + encodeURIComponent(id))
          : guides.has(id)
            ? guide(id)
            : await request("topics/" + encodeURIComponent(id));
      initial?.remove();
      if (doc.error) throw Error(tr(doc.error));
      if (route === "shelf" && english && doc.entries?.[0]?.author)
        doc.title = doc.entries[0].author + "’s Library";
      title = doc.title;
      content = route === "shelf" ? shelf(doc, id) : publicView(doc, id);
    } else return;
    if (active()) {
      document.title = title + " · SourceScout";
      root.replaceChildren(content);
    }
  } catch (e) {
    if (active()) {
      document.title = "SourceScout";
      root.replaceChildren(
        empty(e.message, "", button(tr("重试"), renderPage, "btn"), anchor(tr("公开专题"), "#topics", "btn")),
      );
    }
  }
}

function rail(rows, selected) {
  const aside = el("aside", "", "rail");
  aside.setAttribute("aria-label", tr("知识库目录"));
  function choice(label, key, count, symbol) {
    const a = anchor("", key ? localURL(key) : "#library", "railItem");
    a.title = label;
    if (key === selected?.id) a.setAttribute("aria-current", "page");
    a.append(icon(symbol, 17), el("span", label), el("small", String(count)));
    aside.append(a);
  }
  choice(
    tr("全部资源"),
    undefined,
    rows.reduce((n, r) => n + r.draft.items.length, 0),
    "library",
  );
  const head = el("div", "", "railHead");
  head.append(
    tr("我的专题"),
    iconButton(tr("新建专题"), "plus", () => editCollection()),
  );
  aside.append(head);
  for (const r of rows) choice(r.draft.title, r.id, r.draft.items.length, r.public_id ? "web" : "folder");
  return aside;
}
function libraryView(rows, row) {
  const shell = el("div", "", "libraryLayout");
  const page = el("section", "", "reading");
  const head = el("div", "", "shelfHead");
  const name = el("div", "", "headingLine");
  const controls = el("div", "", "inline actions");
  const add = () => editResource(null, row);
  name.append(el("h1", row ? row.draft.title : tr("全部资源")));
  if (row) {
    name.append(iconButton(tr("编辑专题"), "edit", () => editCollection(row)));
    controls.append(
      button(
        !row.public_id
          ? tr("发布")
          : row.published_revision !== row.revision
            ? tr("更新发布")
            : tr("管理发布"),
        () => publish(row),
        "btn",
        "share",
      ),
    );
  } else if (rows.some((c) => c.listed)) {
    const home = anchor(tr("公开主页"), "#shelf/" + user.shelf_id, "btn");
    home.prepend(icon("web", 16));
    controls.append(home);
  }
  controls.append(button(tr("添加资源"), add, "btn primary", "plus"));
  head.append(name, controls);
  page.append(head);
  if (row) {
    if (row.draft.description) page.append(el("p", row.draft.description, "intro"));
    const state = el("div", "", "inline publishState");
    if (row.public_id) {
      const a = anchor(row.listed ? tr("查看公开专题") : tr("查看链接分享页"), "#topic/" + row.public_id);
      a.prepend(icon("web", 15));
      state.append(
        a,
        iconButton(tr("复制分享链接"), "copy", () => copy(topicURL(row.public_id))),
      );
      if (row.published_revision !== row.revision) state.append(el("span", tr("有未发布的更改"), "warn"));
    } else state.append(icon("lock", 14), tr("仅自己可见"));
    page.append(state);
  }
  const entries = (row ? [row] : rows).flatMap((c) =>
    c.draft.items.map((item, index) => ({ item, row: c, index })),
  );
  if (!entries.length) {
    page.append(
      empty(
        row ? tr("专题里还没有资源") : tr("从第一条资源开始"),
        tr("在搜索结果中点击书签，也可以直接添加链接。"),
        anchor(tr("去搜索"), "#search", "btn"),
        anchor(tr("浏览公开专题"), "#topics", "btn"),
      ),
    );
  } else {
    // Keep filters and expanded result count when editing the current view.
    // Navigation replaces the workspace first, so a different topic starts clean.
    const view = resourceList(
      entries,
      row ? "collection" : "all",
      [],
      root.querySelector(".reading .resourceList"),
    );
    page.append(view.container);
    if (row)
      request("library/evidence/" + row.id, null, user.id)
        .then((data) => {
          if (row.revision === data.revision && data.evidence.length && view.container.isConnected)
            view.evidence(data.evidence);
        })
        .catch(() => {});
  }
  const aside = rail(rows, row);
  shell.append(aside, page);
  requestAnimationFrame(() => {
    if (aside.scrollWidth > aside.clientWidth)
      aside.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  return shell;
}

const states = {
  expired: "链接已失效",
  missing: "链接已失效",
  blocked: "链接已屏蔽",
  locked: "访问受限",
  bytes: "文件可读",
  readable: "页面可读",
  listed: "目录可读",
  share_open: "分享可读",
  manifest: "清单可见",
};
const broken = (state) => ["expired", "missing", "blocked"].includes(state);
function resourceList(entries, mode, checks = [], previous = null) {
  const container = el("div", "", "resourceList");
  const filter = el("div", "", "libraryFilters");
  const find = el("label", "", "librarySearch");
  const q = el("input");
  q.type = "search";
  q.placeholder = mode === "all" ? tr("搜索全部资源、标签和笔记") : tr("搜索此专题");
  q.setAttribute("aria-label", q.placeholder);
  find.append(icon("search", 18), q);
  const kind = el("select");
  kind.setAttribute("aria-label", tr("按类别筛选"));
  kind.add(new Option(tr("全部类别"), ""));
  const tag = el("select");
  tag.setAttribute("aria-label", tr("按标签筛选"));
  tag.add(new Option(tr("全部标签"), ""));
  const tags = new Set(),
    kinds = new Set();
  for (const e of entries) {
    const i = e.item;
    e.host = new URL(i.url).hostname.replace(/^www\./, "");
    e.key = [i.title, i.note, ...i.tags, i.url, tr(categories[i.kind]), e.row?.draft.title]
      .join(" ")
      .toLowerCase();
    kinds.add(i.kind);
    i.tags.forEach((t) => tags.add(t));
  }
  for (const k of kinds) kind.add(new Option(tr(categories[k]), k));
  for (const t of [...tags].sort((a, b) => a.localeCompare(b, locale()))) tag.add(new Option(t, t));
  tag.hidden = !tags.size;
  const count = el("span", "", "meta");
  count.setAttribute("role", "status");
  const status = el("div", "", "inline listStatus");
  const clear = button(
    tr("清除筛选"),
    () => {
      q.value = kind.value = tag.value = "";
      failed = false;
      draw();
    },
    "linkButton",
  );
  let failed = false;
  const dead = button(
    "",
    () => {
      failed = !failed;
      draw();
    },
    "linkButton",
  );
  status.append(count, dead, clear);
  filter.append(find, kind, tag);
  const list = el("div", "", "entries");
  const more = button(tr("显示更多"), () => draw(limit + 40), "linkButton loadMore");
  container.append(filter, status, list, more);
  let limit = 40;
  if (previous) {
    const [oldKind, oldTag] = previous.querySelectorAll("select");
    q.value = previous.querySelector("input").value;
    if (kinds.has(oldKind.value)) kind.value = oldKind.value;
    if (tags.has(oldTag.value)) tag.value = oldTag.value;
    limit = Math.max(40, previous.querySelectorAll(".resource").length);
  }
  function choose(t) {
    tag.value = t === tag.value ? "" : t;
    draw();
  }
  function draw(n = 40) {
    limit = n;
    const terms = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const subset = entries.filter(
      (e) =>
        (!kind.value || kind.value === e.item.kind) &&
        (!tag.value || e.item.tags.includes(tag.value)) &&
        (!failed || broken(e.check?.state)) &&
        terms.every((t) => e.key.includes(t)),
    );
    const filtered = terms.length || kind.value || tag.value || failed;
    clear.hidden = !filtered;
    count.textContent = (filtered ? subset.length + " / " : "") + quantity(entries.length, " 条资源");
    list.replaceChildren(...subset.slice(0, limit).map((e) => entryView(e, mode, choose)));
    if (!subset.length) list.append(el("p", tr("没有匹配的资源"), "noMatches"));
    more.hidden = subset.length <= limit;
    dead.setAttribute("aria-pressed", String(failed));
  }
  function evidence(data) {
    for (const c of data) {
      if (!entries[c.idx] || c.due * 1000 <= Date.now()) continue;
      entries[c.idx].check = c;
    }
    const bad = entries.filter((e) => broken(e.check?.state)).length;
    dead.textContent = bad + tr(" 条链接不可用");
    dead.hidden = !bad;
    draw(limit);
  }
  q.oninput = kind.onchange = tag.onchange = () => draw();
  evidence(checks);
  return { container, evidence };
}

function entryView({ item, row, index, host, check }, mode, choose) {
  const entry = el("article", "", "resource");
  const body = el("div", "", "resourceBody");
  const title = external(item.title, item.url, "resourceTitle");
  title.append(icon("open", 14));
  const meta = el("div", "", "inline meta");
  meta.append(el("span", tr(categories[item.kind])), el("span", host));
  if (mode === "all") meta.append(anchor(row.draft.title, localURL(row.id), "inCollection"));
  if (item.private) {
    const lock = el("span", tr("仅自己可见"));
    lock.prepend(icon("lock", 13));
    meta.append(lock);
  }
  if (check && tr(states[check.state])) {
    const label = el("span", tr(states[check.state]), broken(check.state) ? "fail" : "");
    label.title = tr("上次检测 ") + new Date(check.checked * 1000).toLocaleString(locale());
    meta.append(label);
  }
  body.append(title, meta);
  if (item.note) {
    const note = el("p", item.note, "note");
    body.append(note);
    if (item.note.length > 240 || item.note.split("\n").length > 4) {
      const toggle = button(
        tr("展开笔记"),
        () => {
          const folded = note.classList.toggle("folded");
          toggle.textContent = folded ? tr("展开笔记") : tr("收起笔记");
          toggle.setAttribute("aria-expanded", String(!folded));
        },
        "linkButton",
      );
      note.classList.add("folded");
      toggle.setAttribute("aria-expanded", "false");
      body.append(toggle);
    }
  }
  if (item.tags.length) {
    const labels = el("div", "", "tags");
    for (const tag of item.tags) labels.append(button("#" + tag, () => choose(tag), "tag"));
    body.append(labels);
  }
  if (broken(check?.state) && item.kind !== "web") {
    body.append(
      button(
        tr("找替代资源"),
        () => {
          location.hash = "#search";
          document.dispatchEvent(new CustomEvent("findresource", { detail: item }));
        },
        "linkButton",
        "search",
      ),
    );
  }
  const actions = el("div", "", "entryActions");
  if (mode === "collection" && index > 0)
    actions.append(
      iconButton(tr("移到最前"), "arrow", async () => {
        const items = row.draft.items.slice();
        items.splice(index, 1);
        items.unshift(item);
        try {
          await mutate("save", row, { draft: { ...row.draft, items } });
          update();
          toast(tr("已移到最前"));
        } catch (e) {
          toast(e.message);
        }
      }),
    );
  actions.append(iconButton(tr("复制链接"), "copy", () => copy(item.url)));
  if (mode === "public")
    actions.append(bookmark(item.url, item.title, item.kind, { note: item.note, tags: item.tags }));
  else actions.append(iconButton(tr("编辑资源"), "edit", () => editResource(item, row, index)));
  entry.append(glyph(item.kind), body, actions);
  return entry;
}

const guides = new Map([
  [
    "books",
    {
      title: "创建数字书房",
      description: "从开放书目选书，在本机整理电子书和阅读笔记。",
      items: [
        [
          "book",
          "Project Gutenberg",
          "https://www.gutenberg.org/",
          "先按作者或书名找一个版本，核对语言和格式。",
          "图书",
        ],
        [
          "software",
          "calibre",
          "https://calibre-ebook.com/",
          "把书导入本地书库，按作者、系列或标签整理。",
          "书库",
        ],
        [
          "software",
          "Zotero",
          "https://www.zotero.org/",
          "记录书目、版本和引用页码，方便写作时查找。",
          "文献",
        ],
      ],
    },
  ],
  [
    "space",
    {
      title: "回到月球",
      description: "从一张地球升起的照片出发，查找任务档案和月球地图。",
      items: [
        [
          "media",
          "Earthrise",
          "https://images.nasa.gov/details/AS08-14-2383",
          "观察月面边缘和地球的相对位置。",
          "摄影",
        ],
        [
          "media",
          "Apollo 11",
          "https://www.nasa.gov/mission/apollo-11/",
          "沿着任务时间线查找登月时的影像和记录。",
          "航天",
        ],
        [
          "web",
          "Moon Trek",
          "https://trek.nasa.gov/moon/",
          "在月球地形图上寻找静海和阿波罗 11 号着陆点。",
          "月球",
        ],
      ],
    },
  ],
  [
    "transformer",
    {
      title: "读懂 Transformer",
      description: "先跟着教材动手，再对照原论文，最后用一个预训练模型做实验。",
      items: [
        [
          "book",
          "动手学深度学习",
          "https://zh.d2l.ai/",
          "从注意力机制一章开始，试着画出查询、键和值的形状。",
          "深度学习",
        ],
        [
          "paper",
          "Attention Is All You Need",
          "https://arxiv.org/abs/1706.03762",
          "对照第一张结构图，追踪一个词在编码器里的变化。",
          "Transformer",
        ],
        [
          "model",
          "google-bert/bert-base-uncased",
          "https://huggingface.co/google-bert/bert-base-uncased",
          "试试填空任务，改变上下文，观察同一个空位的预测结果。",
          "BERT",
        ],
      ],
    },
  ],
  [
    "recording",
    {
      title: "录制第一堂视频课",
      description: "从录屏、修整声音到压缩视频，三个开源工具就能上手。",
      items: [
        [
          "software",
          "OBS Studio",
          "https://obsproject.com/",
          "先录一小段，检查屏幕文字是否清晰，麦克风和系统声是否平衡。",
          "录屏",
        ],
        [
          "software",
          "Audacity",
          "https://www.audacityteam.org/",
          "单独处理旁白，保留一段环境底噪供对照。",
          "音频",
        ],
        [
          "software",
          "HandBrake",
          "https://handbrake.fr/",
          "用同一段样片比较不同压缩参数下的文件大小和字幕清晰度。",
          "转码",
        ],
      ],
    },
  ],
]);
function guide(id) {
  const data = guides.get(id);
  return {
    ...data,
    title: tr(data.title),
    description: tr(data.description),
    author: "SourceScout",
    items: data.items.map(([kind, title, url, note, tag]) => ({
      kind,
      title: tr(title),
      url,
      note: tr(note),
      tags: [tr(tag)],
    })),
  };
}
export async function copyTopic(id, doc) {
  await account(
    async () => {
      const source = doc || (guides.has(id) ? guide(id) : await request("topics/" + encodeURIComponent(id)));
      await readLibrary();
      editCollection(null, source);
    },
    { topicId: id },
  );
}
function publicView(doc, id) {
  const page = el("section", "", "publicReader");
  const back = anchor(tr("公开专题"), "#topics", "back");
  back.prepend(icon("back", 16));
  const head = el("div", "", "shelfHead");
  const actions = el("div", "", "inline actions");
  actions.append(
    button(tr("分享"), () => copy(topicURL(id)), "btn", "share"),
    button(
      tr("收藏整个专题"),
      async () => {
        try {
          await copyTopic(id, doc);
        } catch (e) {
          toast(e.message);
        }
      },
      "btn primary",
      "bookmark",
    ),
  );
  head.append(el("h1", doc.title), actions);
  const meta = el("p", "", "meta");
  const author = doc.shelf_id ? anchor(doc.author, "#shelf/" + doc.shelf_id, "author") : doc.author;
  meta.append(author, doc.published_at ? tr("　更新于 ") + date(doc.published_at) : tr("　站点精选"));
  page.append(back, head, meta);
  if (doc.description) page.append(el("p", doc.description, "intro"));
  const entries = doc.items.map((item, index) => ({ item, index }));
  page.append(resourceList(entries, "public", doc.evidence).container);
  syncBookmarks();
  return page;
}
function topicLink(e, withAuthor = true) {
  const a = anchor("", "#topic/" + e.id, "topicLink");
  const details = el("div");
  const meta =
    (withAuthor ? e.author + "　" : "") +
    quantity(e.count, " 条资源　") +
    (e.published_at ? date(e.published_at) : tr("站点精选"));
  details.append(el("h2", e.title), el("p", meta, "meta"));
  if (e.description) details.append(el("p", e.description, "intro"));
  if (e.tags.length) details.append(el("p", e.tags.map((t) => "#" + t).join("　"), "tags"));
  a.append(glyph(e.kinds[0], 25), details);
  return a;
}
function shelf(doc, id) {
  const page = el("section", "", "publicReader");
  const back = anchor(tr("公开专题"), "#topics", "back");
  back.prepend(icon("back", 16));
  const head = el("div", "", "shelfHead");
  const share = button(tr("分享主页"), () => copy(location.origin + "/u/" + id), "btn", "share");
  head.append(el("h1", doc.title), share);
  const list = el("div", "", "topicsList");
  for (const entry of doc.entries) list.append(topicLink(entry, false));
  page.append(back, head, list);
  return page;
}
function directory(batch) {
  const page = el("section", "", "directory publicReader");
  const head = el("div", "", "shelfHead");
  const q = el("input");
  q.type = "search";
  q.placeholder = tr("搜索专题、作者、标签或资源");
  q.maxLength = 100;
  q.setAttribute("aria-label", q.placeholder);
  head.append(el("h1", tr("公开专题")), q);
  const list = el("div", "", "topicsList");
  const first = batch;
  let entries = batch.entries.slice(),
    timer,
    requestId = 0;
  async function fetchPage(id, append) {
    const term = q.value.trim();
    const path = append ? "topics?before=" + encodeURIComponent(batch.before) : "topics";
    more.disabled = true;
    try {
      const data = await request(path, term ? { q: term } : null);
      if (id !== requestId) return;
      batch = data;
      entries = append ? [...entries, ...batch.entries] : batch.entries.slice();
      draw();
    } catch (e) {
      if (id === requestId) toast(e.message);
    } finally {
      if (id === requestId) more.disabled = false;
    }
  }
  const more = button(tr("加载更多专题"), () => fetchPage(++requestId, true), "btn loadMore");
  function draw() {
    const term = q.value.trim().toLowerCase();
    const shown = entries.slice();
    for (const id of guides.keys()) {
      const doc = guide(id);
      const match = [
        doc.title,
        doc.author,
        doc.description,
        ...doc.items.flatMap((i) => [i.title, ...i.tags, tr(categories[i.kind])]),
      ]
        .join("\n")
        .toLowerCase()
        .includes(term);
      if (match)
        shown.push({
          ...doc,
          id,
          count: doc.items.length,
          kinds: [doc.items[0].kind],
          tags: doc.items.flatMap((i) => i.tags),
        });
    }
    list.replaceChildren();
    for (const e of shown) list.append(topicLink(e));
    if (!shown.length) list.append(el("p", tr("没有匹配的专题"), "noMatches"));
    more.hidden = !batch.before;
  }
  q.oninput = () => {
    clearTimeout(timer);
    const id = ++requestId;
    if (!q.value.trim()) {
      batch = first;
      entries = first.entries.slice();
      more.disabled = false;
      draw();
    } else {
      more.hidden = true;
      timer = setTimeout(() => {
        if (page.isConnected) fetchPage(id, false);
      }, 250);
    }
  };
  draw();
  page.append(head, list, more);
  return page;
}
