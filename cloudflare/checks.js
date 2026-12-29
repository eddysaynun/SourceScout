import { now, files, matches, repo, share, readJSON, shares, modelScope } from "./common.js";

const selectors = {
  quark: "tr[data-row-key] .filename-text",
  uc: "tr[data-row-key] .filename-text",
  baidu: ".JS-list-view-item .filename",
  aliyun: '[class*="node-card--"] p[class^="title--"]',
  xunlei: '[class*="SourceListItem__name--"] .highlight-text',
  115: ".file-list-item .file-name-responsive",
};
export function classify(q, v) {
  if (v.state !== "listed") return v;
  const names = (v.files || []).filter(
    (f) => f.size !== "文件夹" && !f.size?.endsWith("项") && files[q.kind].test(f.name),
  );
  if (names.length && (matches(q, v.folder || "") || names.some((f) => matches(q, f.name))))
    return { ...v, state: "file_match", reason: "" };
  return v;
}
// Unlike snapshots, active work and evidence are shared across all queries.
// A pending lease is never a positive check and disappears if its Worker exits.
export async function applyChecks(db, q, items) {
  if (!q.verify || !items.length) return items;
  const t = now();
  const { results } = await db
    .prepare(
      `SELECT input.value AS url,e.details,e.checked,e.due,
    CASE WHEN tasks.priority<20 AND tasks.lease>? THEN 1 ELSE 0 END AS pending
    FROM json_each(?) AS input
    LEFT JOIN evidence AS e ON e.url=input.value AND e.due>?
    LEFT JOIN queue AS tasks ON tasks.url=input.value`,
    )
    .bind(t, JSON.stringify(items.map((v) => v.url)), t)
    .all();
  const byURL = new Map(results.map((v) => [v.url, v]));
  return items.map((v) => {
    const e = byURL.get(v.url);
    if (!e?.details) return e?.pending ? { ...v, checking: true, state: "unchecked", reason: "queued" } : v;
    const details = JSON.parse(e.details);
    return classify(q, {
      ...v,
      method: shares.includes(v.type) ? "legacy" : "http",
      ...details,
      checked_at: e.checked,
      expires_at: e.due,
    });
  });
}

export async function saveCheck(db, v, details, metric) {
  const t = now(),
    due =
      t +
      (["expired", "blocked"].includes(details.state) ? 86400 : details.state === "unknown" ? 1800 : 21600);
  const write = db
    .prepare("INSERT OR REPLACE INTO evidence VALUES (?,?,?,?,?,?)")
    .bind(v.url, v.sources[0], details.state, JSON.stringify(details), t, due);
  if (metric) await db.batch([write, metric]);
  else await write.run();
  return { ...v, ...details, checked_at: t, expires_at: due };
}

export async function fileCheck(v) {
  const u = new URL(v.url);
  if (v.type === "model" && u.host === "huggingface.co" && repo.test(u.pathname.slice(1))) {
    const meta = await readJSON("https://huggingface.co/api/models" + u.pathname + "?blobs=true");
    if (meta.id?.toLowerCase() !== u.pathname.slice(1).toLowerCase()) return;
    const weights = (meta.siblings || []).filter((f) => files.model.test(f.rfilename) && f.size > 0);
    if (weights.length)
      return {
        state: "manifest",
        size_bytes: weights.reduce((n, f) => n + f.size, 0),
        files: weights.slice(0, 10).map((f) => ({ name: f.rfilename, size: String(f.size) })),
      };
    return;
  }
  if (
    v.type === "model" &&
    u.host === "modelscope.cn" &&
    u.pathname.startsWith("/models/") &&
    repo.test(u.pathname.slice(8))
  ) {
    const r = await modelScope("/api/v1" + u.pathname + "/repo/files?Revision=master&Recursive=true");
    const weights = (r.Data?.Files || []).filter(
      (f) => f.Type !== "tree" && files.model.test(f.Name) && Number.isSafeInteger(+f.Size) && +f.Size > 0,
    );
    if (weights.length)
      return {
        state: "manifest",
        size_bytes: weights.reduce((n, f) => n + Number(f.Size), 0),
        files: weights.slice(0, 10).map((f) => ({ name: f.Name, size: String(f.Size) })),
      };
    return;
  }
  if (
    v.type === "model" &&
    u.host === "ollama.com" &&
    /^\/library\/[a-z0-9_.-]+:[a-z0-9.]+$/.test(u.pathname)
  ) {
    const meta = await readJSON("https://registry.ollama.ai/v2" + u.pathname.replace(":", "/manifests/"));
    const layers = (meta.layers || []).filter((x) => x.mediaType?.endsWith(".model") && x.size > 0);
    if (layers.length) return { state: "manifest", size_bytes: layers.reduce((n, f) => n + f.size, 0) };
    return;
  }
  if (
    !["arxiv.org", "zh.d2l.ai", "archlinux.org", "cdimage.debian.org", "releases.ubuntu.com"].includes(
      u.host,
    ) ||
    !["torrent", "pdf"].includes(v.type)
  )
    return;
  const res = await fetch(v.url, {
    headers: { Range: "bytes=0-1023" },
    redirect: "manual",
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) {
    await res.body?.cancel();
    return { state: [404, 410].includes(res.status) ? "missing" : "unknown" };
  }
  const reader = res.body.getReader();
  let head = "";
  try {
    while (head.length < 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      head += new TextDecoder().decode(value.subarray(0, 1024 - head.length));
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const ok =
    v.type === "pdf"
      ? head.startsWith("%PDF-")
      : head.startsWith("d") &&
        (head.includes("8:announce") ||
          (head.includes("4:infod") && head.includes("6:pieces") && head.includes("12:piece length")));
  const size = +(
    res.headers.get("content-range")?.split("/")[1] ||
    (res.status === 200 ? res.headers.get("content-length") : 0)
  );
  return { state: ok ? "bytes" : "unknown", size_bytes: ok ? size : 0 };
}

function safeShare(v) {
  const target = share(v.url);
  return !!selectors[v.type] && target?.type === v.type && target.url === v.url;
}
export async function scrape(browser, v) {
  if (!safeShare(v)) return { state: "unknown" };
  const res = await browser.quickAction("scrape", {
    url: v.url,
    elements: [{ selector: selectors[v.type] }, { selector: "body" }],
    gotoOptions: { waitUntil: "domcontentloaded", timeout: 10000 },
    waitForTimeout: 4000,
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw Error("browser " + res.status);
  }
  const data = await res.json(),
    rows = data.result || data;
  const names = (rows[0]?.results || []).map((r) => r.text?.trim()).filter(Boolean);
  if (names.length)
    return {
      state: "listed",
      files: names.slice(0, 40).map((name) => ({ name: name.slice(0, 200), size: "" })),
    };
  const text = rows[1]?.results?.[0]?.text || "";
  if (/(分享|文件|链接|资源)(地址|链接)?(已被|已经|已)?(取消|过期|删除|失效|不存在)/.test(text))
    return { state: "expired" };
  if (/请输入.*(提取码|访问码)|请先登录|安全验证|验证码/.test(text)) return { state: "locked" };
  return { state: "unknown" };
}
