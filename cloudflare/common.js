import { externalDrives, mediaSources, sharedLink } from "../web/links.js";
import catalog from "./generated/index.json" with { type: "json" };
export { catalog };
export const now = () => Math.floor(Date.now() / 1000);
import { compact as norm } from "../web/query.js";
export { norm };
const terms = (q) => [q.q, ...q.aliases].map(norm);
export const matches = (q, title) => terms(q).some((k) => norm(title).includes(k));
export const checked = (v) => ["file_match", "bytes", "manifest", "readable"].includes(v.state);
export const shares = [
  "quark",
  "baidu",
  "aliyun",
  "xunlei",
  "115",
  "uc",
  "123",
  "tianyi",
  "mobile",
  "pikpak",
  ...Object.keys(externalDrives).filter((id) => id !== "mega"),
];
export const allowed = ["official", ...shares, ...Object.keys(mediaSources)];
export const names = new Map(Object.entries(catalog.hosts));
export function share(raw) {
  try {
    const u = new URL(raw),
      type = names.get(u.host);
    if (!type) return sharedLink(raw, true);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return;
    if (
      !/^\/s\/[\w-]{3,128}\/?$/.test(u.pathname) &&
      !(type === "tianyi" && /^\/t\/[\w-]{3,128}$/.test(u.pathname)) &&
      !(type === "mobile" && /^\/share/.test(u.pathname))
    )
      return;
    u.protocol = "https:";
    const key = type === "115" ? "password" : "pwd",
      code =
        u.searchParams.get(key) ||
        (type === "123" ? decodeURI(u.search.slice(1)).match(/^提取码[:：]([a-zA-Z0-9]{4})$/u)?.[1] : "");
    if (type !== "mobile") {
      u.search = "";
      u.hash = "";
      if (code && /^[\w-]{1,32}$/.test(code)) u.searchParams.set(key, code);
    }
    return { type, url: u.href };
  } catch {
    return;
  }
}
export function identity(v) {
  if (!shares.includes(v.type) || v.type === "mobile" || Object.hasOwn(externalDrives, v.type)) return v.url;
  return v.type + ":" + new URL(v.url).pathname.replace(/\/$/, "");
}
export function merge(list, max = 120) {
  const seen = new Map();
  for (const v of list) {
    if (!v.url?.startsWith("https://") || !v.title) continue;
    const key = identity(v),
      prev = seen.get(key);
    if (!prev) {
      if (seen.size < max) seen.set(key, { ...v });
      continue;
    }
    const sources = [...new Set([...prev.sources, ...v.sources])];
    if (
      checked(v) ||
      (!checked(prev) && (v.checked_at || v.url.includes("?pwd=") || v.url.includes("?password=")))
    )
      Object.assign(prev, v);
    if (v.id_match) prev.id_match = true;
    for (const field of ["author", "year", "language", "format", "media"])
      if (!prev[field] && v[field]) prev[field] = v[field];
    prev.sources = sources;
  }
  return [...seen.values()];
}
export const item = (title, url, type = "catalog", state = "metadata") => ({ title, url, type, state });
export async function download(url, init = {}, max = 1500000) {
  const r = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(6500),
    headers: { "User-Agent": "SourceScout/1.0 (+https://sourcescout.heyedwardchen.com/)" },
    ...init,
  });
  if (!r.ok || +r.headers.get("content-length") > max) {
    await r.body?.cancel();
    throw Error("HTTP " + r.status);
  }
  const raw = await r.text();
  if (raw.length > max) throw Error("too large");
  return raw;
}
export const readJSON = async (...args) => JSON.parse(await download(...args));
// Official anonymous ModelScope endpoints. Retry one other region only on
// transport errors or 5xx responses, never on an authorization or rate limit.
export async function modelScope(path) {
  for (const origin of ["https://www.modelscope.ai", "https://www.modelscope.cn"]) {
    try {
      return await readJSON(origin + path, { signal: AbortSignal.timeout(2000) });
    } catch (error) {
      if (/^HTTP [234]/.test(error.message) || error instanceof SyntaxError) throw error;
    }
  }
  throw Error("ModelScope unavailable");
}
export const repo = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;
export const files = {
  media: /\.(jpe?g|png|webp|og[agv]|mp3|mp4|wav|webm|mov|tiff)$/i,
  film: /\.(mp4|mkv|avi|mov|m4v|webm|ts)$/i,
  book: /\.(pdf|epub|mobi|azw3|djvu)$/i,
  paper: /\.pdf$/i,
  software: /\.(dmg|pkg|exe|deb|rpm|msi|appimage|iso|torrent)$/i,
  model: /\.(gguf|safetensors)$/i,
};
