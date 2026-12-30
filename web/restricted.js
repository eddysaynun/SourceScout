import { t, count, english } from "./i18n.js";
import { $, el, icon } from "./ui.js";
import { button } from "./forms.js";
import { channelNames } from "./picks.js";
import { request, user } from "./library-entry.js";
import { maxTitleLength, searchTerm } from "./restricted-query.js";

const categories = {
  video: ["视频", "人名、片名或编号"],
  image: ["图片", "图名或作者"],
  photo: ["写真", "写真集或摄影师"],
  doujin: ["同人", "作品名或作者"],
  film: ["影视", "电影或剧集名"],
  game: ["游戏", "游戏名称"],
  book: ["图书", "书名"],
  magnet: ["磁力", "文件名或编号"],
  drive: ["网盘", "资源名或编号"],
};

const driveName = (key) => t(channelNames.get(key) || key);

function sourceLink({ source, url, rating, error, drive }) {
  const label = drive
    ? driveName(drive)
    : rating?.startsWith(source + " ")
      ? rating
      : [source, rating].filter(Boolean).join(" · ");
  const link = el("a", label);
  if (error) link.title = source + " · " + t(error);
  if (drive) link.title = source;
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer nofollow";
  link.append(icon("open", 15));
  return link;
}

async function readResults(body, preview) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let result = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return result;
    const frames = (buffer + value).split("\n");
    buffer = frames.pop();
    for (const frame of frames) {
      const data = JSON.parse(frame);
      if (data.partial) preview(data.partial);
      if (data.result) result = data.result;
    }
  }
}

function magnetButton(hash) {
  const value = "magnet:?xt=urn:btih:" + hash;
  const copy = button(
    t("复制磁力链接"),
    async () => {
      try {
        await navigator.clipboard.writeText(value);
        copy.replaceChildren(icon("check", 15), t("链接已复制"));
      } catch {
        if (!copy.isConnected) return;
        const field = el("input");
        field.readOnly = true;
        field.autocomplete = "off";
        field.setAttribute("aria-label", t("复制磁力链接"));
        field.value = value;
        copy.replaceWith(field);
        field.select();
      }
    },
    "linkButton inline",
    "copy",
  );
  return copy;
}

// All state belongs to this visit. The regular search form, recommendations,
// bookmarks and saved searches never see this input or these results.
export function mount(root, signal) {
  const entry = location.hash.slice(1);
  const localized = (labels) => labels[english ? 1 : 0];
  let notice, videoLabel, picks, grant, timer, expiresAt, pending, result, message;
  let kind = "video";
  let filter = "";
  const panel = el("section", "", "publicReader restricted");
  const form = el("form");
  form.setAttribute("role", "search");
  form.autocomplete = "off";
  const input = el("input");
  input.type = "search";
  input.maxLength = maxTitleLength;
  input.required = true;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("autocorrect", "off");
  const submit = button("", null, "submit");
  submit.type = "submit";
  const bar = el("div", "", "bar");
  bar.append(icon("search", 22), input, submit);
  const choices = el("div", "", "restrictedKinds");
  choices.setAttribute("role", "group");
  const suggestions = el("div", "", "restrictedPicks");
  suggestions.setAttribute("role", "group");
  const status = el("p", "", "restrictedStatus");
  status.setAttribute("role", "status");
  const sites = el("div", "", "inline restrictedSites");
  const list = el("div", "", "restrictedList");
  form.append(choices, bar);

  function clear(resetInput = true) {
    pending?.abort();
    pending = result = message = null;
    filter = "";
    if (resetInput) input.value = "";
    input.setCustomValidity("");
    list.replaceChildren();
    sites.replaceChildren();
    status.textContent = "";
  }

  function lock() {
    clearTimeout(timer);
    clear();
    grant = videoLabel = picks = null;
    suggestions.replaceChildren();
    choices.replaceChildren();
    kind = "video";
    panel.replaceChildren();
    if (signal.aborted) root.replaceChildren();
    else draw();
  }

  function open() {
    notice = null;
    lock();
    if (user && !signal.aborted) run("open", {});
  }

  function leave() {
    lock();
    location.replace("#search");
  }

  async function run(action, body) {
    if (pending || !user) return;
    const task = new AbortController();
    pending = task;
    filter = "";
    const previous = body.offset ? result : null;
    message = null;
    result = previous;
    if (grant) showResults();
    else draw();
    try {
      const stream =
        action === "search" && typeof TextDecoderStream !== "undefined"
          ? (body) =>
              readResults(body, (partial) => {
                if (task.signal.aborted) return;
                result = partial;
                showResults();
              })
          : undefined;
      const data = await request("restricted/" + action, { entry, ...body }, user.id, task.signal, stream);
      if (task.signal.aborted) return;
      if (action === "open") notice = data;
      else if (action === "confirm") {
        videoLabel = data.video;
        picks = data.picks;
        grant = data.grant;
        expiresAt = Date.now() + data.lifetime * 1000;
        timer = setTimeout(lock, data.lifetime * 1000);
      } else if (previous) {
        if (data.failed) message = "服务暂时不可用，请稍后重试。";
        else result = { ...data, items: [...previous.items, ...data.items] };
      } else result = data;
    } catch (error) {
      if (task.signal.aborted) return;
      if (error.status === 404) return leave();
      if (error.status === 403 && action === "search") return lock();
      if (error.status === 409) return location.reload();
      message = error.message;
    } finally {
      if (!task.signal.aborted) {
        pending = null;
        if (action !== "search") draw();
        else showResults();
      }
    }
  }

  function showResults() {
    submit.textContent = t(pending ? "停止" : "搜索");
    for (const b of suggestions.querySelectorAll("button")) {
      if (b.textContent === input.value && (pending || result)) b.setAttribute("aria-current", "true");
      else b.removeAttribute("aria-current");
    }
    list.replaceChildren();
    sites.replaceChildren();
    status.textContent = pending ? t("搜索中…") : t(message || "");
    if (!result) return;
    const { unavailable, failed } = result;
    const byDrive = kind === "drive";
    const field = byDrive ? "drive" : "source";
    const values = new Set(
      result.items.flatMap((item) => item.links.map((link) => link[field])).filter(Boolean),
    );
    if (!values.has(filter)) filter = "";
    const visible = (link) => !filter || link[field] === filter;
    const items = filter ? result.items.filter((item) => item.links.some(visible)) : result.items;
    const shortcuts = result.sites || [];
    if (shortcuts.length) {
      sites.append(
        t("在其他站点搜索"),
        ...shortcuts.map((site) => sourceLink(unavailable.find((v) => v.url === site.url) || site)),
      );
    }
    status.textContent = items.length
      ? count(items.length, " 条")
      : t(
          failed
            ? "所有来源查询失败，请稍后重试。"
            : unavailable.length
              ? "部分来源查询失败，暂未找到结果。"
              : "没有匹配的资源",
        );
    if (!items.length && result.scope) {
      status.textContent = t("当前目录暂无匹配");
      status.append(
        button(
          t("搜索全部来源"),
          () => {
            const query = input.value.normalize("NFKC").trim().slice(result.scope.length).trim();
            clear();
            input.value = query;
            form.requestSubmit();
          },
          "linkButton",
        ),
      );
    }
    if (items.length && result.indexed) status.append(" · " + t("目录收录"));
    if (items.length && (kind === "magnet" || kind === "drive")) status.append(" · " + t("未检测"));
    if (values.size > 1) {
      const picker = el("select");
      picker.setAttribute("aria-label", t(byDrive ? "筛选网盘" : "筛选来源"));
      picker.append(new Option(t(byDrive ? "全部网盘" : "全部来源"), ""));
      for (const key of values) picker.append(new Option(byDrive ? driveName(key) : key, key));
      picker.value = filter;
      picker.onchange = () => {
        filter = picker.value;
        showResults();
        status.querySelector("select").focus({ preventScroll: true });
      };
      status.append(picker);
    }
    if (pending || message) status.append(" · " + t(pending ? "搜索中…" : message));
    const missing = unavailable.filter((v) => !shortcuts.some((site) => site.url === v.url));
    if (missing.length) {
      const fallback = el("span", t("来源异常，前往原站"), "inline");
      fallback.append(...missing.map(sourceLink));
      status.append(fallback);
    }
    for (const item of items) {
      const row = el("article");
      const info = el("div");
      info.append(el("h2", item.title));
      const code = item.code && !item.title.toUpperCase().includes(item.code.toUpperCase()) ? item.code : "";
      const details = [code, item.author, item.year, item.size].filter(Boolean);
      if (details.length) info.append(el("small", details.join(" · ")));
      const links = el("div", "", "inline");
      if (kind === "magnet" && /^[a-f0-9]{40}$/.test(item.infoHash))
        links.append(magnetButton(item.infoHash));
      links.append(...item.links.filter(visible).map(sourceLink));
      row.append(info, links);
      list.append(row);
    }
    if (result.next && !pending) {
      const more = button(
        t("加载更多"),
        () => run("search", { kind, q: input.value, grant, offset: result.next }),
        "btn plain",
      );
      list.append(more);
    }
  }

  function showPicks() {
    suggestions.replaceChildren();
    const rows = picks?.[kind];
    if (!rows?.length) return;
    const title = el("span", t("热门推荐"));
    title.prepend(icon("rising", 17));
    suggestions.setAttribute("aria-label", title.textContent);
    const terms = el("div");
    for (const labels of rows) {
      const term = localized(labels);
      terms.append(
        button(
          term,
          () => {
            if (pending && input.value === term) return;
            clear();
            input.value = term;
            form.requestSubmit();
          },
          "pickTerm",
        ),
      );
    }
    suggestions.append(title, terms);
  }

  function select(next) {
    // Reuse a title when looking for its files. Submission stays explicit.
    if (kind !== next) clear(next !== "magnet" && next !== "drive");
    kind = next;
    for (const b of choices.children) b.setAttribute("aria-pressed", String(b.dataset.kind === kind));
    input.placeholder = t(categories[kind][1]);
    input.setAttribute("aria-label", input.placeholder);
    showPicks();
    showResults();
  }

  function draw() {
    panel.replaceChildren();
    if (!grant) {
      const gate = el("div", "", "shelfEmpty");
      const heading = !user
        ? t("登录后继续")
        : notice
          ? localized(notice.title)
          : t(pending ? "正在打开…" : "加载失败，请重试。");
      const title = el("h1", heading);
      const actions = el("div", "", "inline");
      const enter = button(
        !user ? t("登录或注册") : notice ? localized(notice.accept) : t("重试"),
        () => {
          if (!user) $("account").click();
          else if (notice) run("confirm", { confirmed: true });
          else open();
        },
        "btn primary",
      );
      enter.disabled = !!pending;
      actions.append(button(t("返回搜索"), leave));
      if (notice || !pending) actions.append(enter);
      gate.append(icon("lock", 34), title);
      if (notice) gate.append(el("p", t("搜索词会发送到对应的站外目录，不参与本站热榜和推荐。")));
      status.textContent = t(message || "");
      gate.append(actions, status);
      panel.append(gate);
      return;
    }
    const heading = el("div", "", "inline");
    const title = el("h1", localized(notice.title));
    title.prepend(icon("lock", 20));
    heading.append(title, button(t("退出"), leave, "linkButton"));
    choices.setAttribute("aria-label", t("资源类别"));
    choices.replaceChildren(
      ...Object.entries(categories).map(([key, [label]]) => {
        const b = button(key === "video" ? localized(videoLabel) : t(label), () => select(key), "btn plain");
        b.dataset.kind = key;
        return b;
      }),
    );
    panel.append(heading, form, suggestions, sites, status, list);
    select(kind);
    if (matchMedia("(pointer:fine)").matches) input.focus({ preventScroll: true });
  }

  input.oninput = () => {
    input.setCustomValidity("");
    if (pending || result || message) {
      clear(false);
      showResults();
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (pending) {
      pending.abort();
      pending = null;
      message = "已停止";
      return showResults();
    }
    const q = searchTerm(input.value);
    if (!q) {
      input.setCustomValidity(t("请填写作品名或编号，不要输入链接。"));
      return input.reportValidity();
    }
    if (matchMedia("(pointer:coarse)").matches) input.blur();
    run("search", { kind, q, grant });
  };
  document.addEventListener("accountchange", open, { signal });
  document.addEventListener("languagechange", draw, { signal });
  // A suspended background tab may not run its expiration timer on time.
  document.addEventListener(
    "visibilitychange",
    () => {
      if (grant && Date.now() >= expiresAt) lock();
    },
    { signal },
  );
  signal.addEventListener("abort", lock, { once: true });
  root.replaceChildren(panel);
  open();
}
