import catalog from "./generated/index.json" with { type: "json" };

const api = new Map([
  ["/health", "GET"], ["/discover", "GET"], ["/quality", "GET"],
  ["/search/stream", "POST"], ["/search/status", "POST"], ["/search", "POST"],
]);
const noCache = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (value, status = 200) => Response.json(value, { status, headers: noCache });
const normalize = s => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const event = (name, v) => "event: " + name + "\ndata: " + JSON.stringify(v) + "\n\n";

function offline(path, q) {
  if (path === "/health") return json({ ok: true, mode: "catalog", revision: catalog.revision, pansou_configured: false,
    catalog_channels: catalog.channels, indexes: catalog.counts, public: true });
  if (path === "/discover") return json({ trending: [], ready: [], public: true });
  if (path === "/quality") return json({});
  if (path === "/search/status") return json({error:"origin unavailable"}, 503);
  const now = Date.now();
  const channels = q.channels;
  const terms = [q.q, ...q.aliases].map(normalize).filter(Boolean);
  const results = new Map();
  const text = catalog.index[q.kind] || "";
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
      results.set(url, { title, url, type: official ? "catalog" : channel,
        state: official ? "metadata" : "link", sources: [source] });
    }
  }
  if (q.kind === "software" && channels.includes("official")) {
    for (const [name, url] of Object.entries(catalog.systems)) {
      if (terms.some(t => t.startsWith(normalize(name)))) results.set(url,
        {title:name+" · 官方下载", url, type:"catalog", state:"metadata",sources:["systems"]});
    }
  }
  const items = [...results.values()];
  const stat = {source:"cloud", count:items.length, ms: Date.now() - now};
  const result = {items, sources:[stat], ms:stat.ms, verified_groups:0, unique_urls:items.length,
    pending:0, mode:"catalog", query:q};
  if (path === "/search") return json(result);
  return new Response(event("start", ["cloud"]) + event("done", result), {
    headers: { ...noCache, "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

async function parseQuery(req) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return;
  if (Number(req.headers.get("content-length")) > 4096 || !req.body) return;
  let size = 0, body = "";
  const decoder = new TextDecoder();
  for await (const chunk of req.body) {
    size += chunk.length;
    if (size > 4096) return;
    body += decoder.decode(chunk, {stream:true});
  }
  const input = JSON.parse(body + decoder.decode());
  const {q, aliases = [], verify = false} = input;
  const kind = input.kind === "linux" ? "software" : input.kind;
  if (input.include_known || !Object.hasOwn(catalog.index,kind) || typeof q !== "string" ||
      !normalize(q) || q.length > 240 || !Array.isArray(aliases) || aliases.length > 5 ||
      aliases.some(a => typeof a !== "string" || !normalize(a) || a.length > 240)) return;
  const channels = input.channels?.length ? input.channels : input.channel ? [input.channel] :
    kind === "film" ? ["official","quark"] : ["official"];
  if (!Array.isArray(channels) || channels.length>16 || channels.some(c=>typeof c!=="string")) return;
  return {kind, q:q.trim(), aliases, channels, verify:verify===true, async:true};
}

async function handle(req, env, path) {
  if (req.method!==api.get(path)) return json({error:"method not allowed"},405);
  const ip = req.headers.get("cf-connecting-ip") || "local";
  const isSearch = path === "/search/stream" || path === "/search";
  const limiter = isSearch ? env.SEARCHES : env.POLLS;
  if (limiter && !(await limiter.limit({key:ip})).success) return json({error:"too many requests"},429);
  let query;
  if (req.method === "POST") {
    if (req.headers.has("origin") && req.headers.get("origin") !== new URL(req.url).origin)
      return json({error:"invalid origin"},403);
    query = await parseQuery(req).catch(()=>null);
    if (!query) return json({error:"invalid search"},400);
  }
  if (!env.ORIGIN) return offline(path,query);
  const headers = {"Content-Type":"application/json"};
  if (isSearch && req.headers.get("X-SourceScout")==="web") headers["X-SourceScout"]="web";
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), path === "/search" ? 50000 : 6000);
  try {
    // Only forward a validated payload to a fixed VPC binding. Never forward cookies or user URLs.
    const upstream = await env.ORIGIN.fetch("http://sourcescout-origin"+path, {
      method:req.method, headers, body:query && JSON.stringify(query), redirect:"manual",
      signal:controller.signal
    });
    if (upstream.status >= 400 && upstream.status < 500) return json({error:"invalid request"},upstream.status);
    if (!upstream.ok) return offline(path,query);
    const contentType = upstream.headers.get("Content-Type") || "";
    if (path === "/search/stream" && contentType.startsWith("text/event-stream")) {
      return new Response(upstream.body,{headers:{...noCache,"Content-Type":contentType}});
    }
    if (!contentType.startsWith("application/json")) return offline(path,query);
    if (path === "/health") {
      const {ok,pansou_configured,catalog_channels,indexes}=await upstream.json();
      return json({ok,pansou_configured,catalog_channels,indexes,mode:"live",revision:catalog.revision,public:true});
    }
    if (path === "/discover") {
      const {trending,ready}=await upstream.json();
      return json({public:true,trending:(trending||[]).filter(x=>x.count>=3),ready});
    }
    return new Response(upstream.body,{headers:{...noCache,"Content-Type":contentType}});
  } catch {
    return offline(path,query);
  } finally {
    clearTimeout(deadline);
  }
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (api.has(path)) return handle(req,env,path);
    if (!["GET","HEAD"].includes(req.method)) return json({error:"method not allowed"},405);
    const asset = await env.ASSETS.fetch(req);
    const response = new Response(asset.body,asset);
    response.headers.set("Content-Security-Policy","default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'");
    response.headers.set("Referrer-Policy","no-referrer");
    response.headers.set("X-Content-Type-Options","nosniff");
    return response;
  }
};
