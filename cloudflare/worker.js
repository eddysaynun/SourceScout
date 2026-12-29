import { topicPage } from "./topic-page.js";
import { settings } from "./auth.js";
import { allowed, catalog } from "./common.js";
import { info, record, search } from "./native.js";
import { library } from "./library.js";
import { tick } from "./feeds.js";

const api = new Map([
  ["/health", "GET"],
  ["/discover", "GET"],
  ["/quality", "GET"],
  ["/search/stream", "POST"],
  ["/search/status", "POST"],
  ["/search/check", "POST"],
  ["/search", "POST"],
]);
const noCache = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (value, status = 200) => Response.json(value, { status, headers: noCache });
const normalize = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const event = (name, v) => "event: " + name + "\ndata: " + JSON.stringify(v) + "\n\n";

function offline(path, q) {
  if (path === "/health")
    return json({
      ok: true,
      mode: "catalog",
      revision: catalog.revision,
      pansou_configured: false,
      catalog_channels: catalog.channels,
      indexes: catalog.counts,
      public: true,
    });
  if (path === "/discover")
    return json({ catalog_channels: catalog.channels, trending: [], ready: [], public: true, unavailable: true });
  if (path === "/quality") return json({});
  if (path === "/search/status" || path === "/search/check") return json({ error: "cache unavailable" }, 503);
  const now = Date.now();
  const channels = q.channels;
  const terms = [q.q, ...q.aliases].map(normalize).filter(Boolean);
  const results = new Map();
  const text = catalog.index[q.kind].map((b) => b.content).join("\n");
  for (const term of terms) {
    let cursor = 0;
    while (results.size < 80) {
      const i = text.indexOf(term, cursor);
      if (i === -1) break;
      const first = text.lastIndexOf("\n", i) + 1;
      const last = text.indexOf("\n", i);
      cursor = last === -1 ? text.length : last + 1;
      const [key, title, url, channel, source] = text.slice(first, cursor).trimEnd().split("\t");
      if (!key.includes(term) || !channels.includes(channel)) continue;
      const prev = results.get(url);
      if (prev) {
        if (!prev.sources.includes(source)) prev.sources.push(source);
        continue;
      }
      const official = channel === "official";
      results.set(url, {
        title,
        url,
        type: official ? "catalog" : channel,
        state: official ? "metadata" : "link",
        sources: [source],
      });
    }
  }
  if (q.kind === "software" && channels.includes("official")) {
    for (const [name, url] of Object.entries(catalog.systems)) {
      if (terms.some((t) => t.startsWith(normalize(name))))
        results.set(url, {
          title: name + " · 官方下载",
          url,
          type: "catalog",
          state: "metadata",
          sources: ["systems"],
        });
    }
  }
  const items = [...results.values()];
  const stat = { source: "cloud", count: items.length, ms: Date.now() - now };
  const result = {
    items,
    sources: [stat],
    ms: stat.ms,
    verified_groups: 0,
    unique_urls: items.length,
    pending: 0,
    mode: "catalog",
    query: q,
  };
  if (path === "/search") return json(result);
  return new Response(event("start", ["cloud"]) + event("done", result), {
    headers: { ...noCache, "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

async function parseQuery(req, manual) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return;
  if (Number(req.headers.get("content-length")) > 4096 || !req.body) return;
  let size = 0,
    body = "";
  const decoder = new TextDecoder();
  for await (const chunk of req.body) {
    size += chunk.length;
    if (size > 4096) return;
    body += decoder.decode(chunk, { stream: true });
  }
  const input = JSON.parse(body + decoder.decode());
  const { q, aliases = [], verify = false } = input;
  const kind = input.kind === "linux" ? "software" : input.kind;
  if (
    typeof kind !== "string" ||
    input.include_known ||
    !Object.hasOwn(catalog.index, kind) ||
    typeof q !== "string" ||
    !normalize(q) ||
    q.length > 240 ||
    !Array.isArray(aliases) ||
    aliases.length > 5 ||
    aliases.some((a) => typeof a !== "string" || !normalize(a) || a.length > 240)
  )
    return;
  const channels = input.channels?.length
    ? input.channels
    : input.channel
      ? [input.channel]
      : kind === "film"
        ? ["official", "quark"]
        : ["official"];
  if (!Array.isArray(channels) || channels.length > 16 || channels.some((c) => !allowed.includes(c))) return;
  const query = {
    kind,
    q: q.trim(),
    aliases,
    channels: [...new Set(channels)],
    verify: verify === true,
    async: true,
  };
  if (manual) {
    if (!query.verify) return;
    const { target, drive } = input;
    if (target !== undefined && (typeof target !== "string" || !target || target.length > 1200)) return;
    if (drive !== undefined && !channels.includes(drive)) return;
    query.selection = { target, drive };
  }
  return query;
}

async function handle(req, env, path, ctx) {
  if (req.method !== api.get(path)) return json({ error: "method not allowed" }, 405);
  const ip = req.headers.get("cf-connecting-ip") || "local";
  const isSearch = path === "/search/stream" || path === "/search";
  const manual = path === "/search/check";
  const limiter = isSearch || manual ? env.SEARCHES : env.POLLS;
  if (limiter && !(await limiter.limit({ key: ip })).success)
    return json({ error: "too many requests" }, 429);
  let query;
  if (req.method === "POST") {
    if (req.headers.has("origin") && req.headers.get("origin") !== new URL(req.url).origin)
      return json({ error: "invalid origin" }, 403);
    query = await parseQuery(req, manual).catch(() => null);
    if (!query) return json({ error: "invalid search" }, 400);
  }
  if (!env.DB) return offline(path, query);
  try {
    if (!query) return json(await info(env.DB, path));
    if (isSearch && req.headers.get("X-SourceScout") === "web") {
      const hit = record(env.DB, query);
      if (hit) ctx.waitUntil(hit);
    }
    if (path !== "/search/stream") {
      const { selection, ...q } = query;
      const result = await search(env, ctx, q, !isSearch, undefined, selection);
      return result ? json(result) : json({ error: "snapshot expired" }, 404);
    }
    const encoder = new TextEncoder();
    let stopped = false;
    const stream = new ReadableStream({
      start(controller) {
        const emit = (name, data) => {
          if (!stopped) controller.enqueue(encoder.encode(event(name, data)));
        };
        ctx.waitUntil(
          search(env, ctx, query, false, emit)
            .then((result) => emit("done", result))
            .catch(async () => {
              const result = await offline("/search", query).json();
              emit("start", ["cloud"]);
              emit("done", result);
            })
            .finally(() => {
              if (!stopped) controller.close();
            }),
        );
      },
      cancel() {
        stopped = true;
      },
    });
    return new Response(stream, {
      headers: { ...noCache, "Content-Type": "text/event-stream; charset=utf-8" },
    });
  } catch {
    return offline(path, query);
  }
}

export default {
  scheduled: tick,
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/api/")) return library(req, env);
    if (api.has(path)) return handle(req, env, path, ctx);
    if (!["GET", "HEAD"].includes(req.method)) return json({ error: "method not allowed" }, 405);
    const callback = path === "/auth/callback";
    const asset = /^\/(s|u)\//.test(path)
      ? await topicPage(req, env, path)
      : await env.ASSETS.fetch(callback ? new Request(new URL("/", req.url), req) : req);
    const authURL = settings(env, new URL(req.url))?.url;
    const response = new Response(asset.body, asset);
    if (callback) response.headers.set("Cache-Control", "no-store");
    response.headers.set(
      "Content-Security-Policy",
      "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; connect-src 'self'" +
        (authURL ? " " + authURL : ""),
    );
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Content-Type-Options", "nosniff");
    return response;
  },
};
