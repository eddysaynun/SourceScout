// Shared by the editor and Worker. Construct fresh documents at each boundary
// so search metadata, access codes and private fields never ride along.
export const categories = {
  film: "影视",
  book: "图书",
  software: "软件",
  paper: "论文",
  model: "AI 模型",
  media: "多媒体",
  web: "网页",
};
export const maxItems = 200;
export const maxBytes = 160 * 1024;

function field(value, max, name, required = false) {
  if (typeof value !== "string" || value.trim().length > max) throw Error(name + "最多 " + max + " 个字符。");
  const result = value.trim();
  if (required && !result) throw Error("请填写" + name + "。");
  return result;
}

export function link(raw) {
  const text = field(raw, 2048, "链接", true);
  let url;
  try {
    url = new URL(text);
  } catch {}
  if (!url || !/^https?:\/\//i.test(text) || url.username || url.password || url.href.length > 2048)
    throw Error("请填写有效的 HTTP 或 HTTPS 链接，不能包含用户名和密码。");
  return url.href;
}

export function resource(item) {
  if (!item || typeof item.kind !== "string" || !Object.hasOwn(categories, item.kind))
    throw Error("请选择资源类别。");
  const tags = item.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 10) throw Error("每条资源最多 10 个标签。");
  if (item.private !== undefined && typeof item.private !== "boolean") throw Error("可见范围无效。");
  return {
    title: field(item.title, 300, "资源名称", true),
    url: link(item.url),
    kind: item.kind,
    tags: [...new Set(tags.map((t) => field(t, 24, "标签", true)))],
    note: field(item.note ?? "", 2000, "笔记"),
    private: item.private === true,
  };
}

export function collection(data) {
  if (!Array.isArray(data?.items) || data.items.length > maxItems)
    throw Error("每个专题最多收录 " + maxItems + " 条资源。");
  const items = data.items.map(resource);
  if (new Set(items.map((i) => i.url)).size !== items.length) throw Error("该链接已在专题中。");
  const draft = {
    title: field(data.title, 60, "专题名称", true),
    description: field(data.description ?? "", 500, "专题简介"),
    items,
  };
  if (new TextEncoder().encode(JSON.stringify(draft)).length > maxBytes)
    throw Error("专题内容过长，请拆分成多个专题。");
  return draft;
}

// Keep only common content identifiers. Drop fragments, share codes,
// tracking parameters and signed download parameters even on hand-made links.
function publicLink(raw) {
  const url = new URL(raw);
  url.hash = "";
  for (const key of new Set(url.searchParams.keys())) {
    if (!/^(id|v|p|page|t|curid|doi|version|lang)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

export function snapshot(draft, notes) {
  const items = draft.items
    .filter((i) => !i.private)
    .map((i) => ({
      title: i.title,
      url: publicLink(i.url),
      kind: i.kind,
      tags: i.tags,
      note: notes ? i.note : "",
    }));
  if (!items.length) throw Error("请先添加至少一条允许公开的资源。");
  if (new Set(items.map((i) => i.url)).size !== items.length)
    throw Error("去掉链接参数后有重复资源，请将其中一条设为仅自己可见。");
  return { title: draft.title, description: draft.description, items };
}
