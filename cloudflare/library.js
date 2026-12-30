import { withAvatar, maxAvatar } from "./avatars.js";
import { settings, auth, currentUser, confirmCatalog, confirmedCatalog } from "./auth.js";
import { catalogKinds, catalogPicks, catalogProfile } from "./catalog-profile.js";
import { searchTerm } from "../web/restricted-query.js";
import { restrictedSearch } from "./restricted.js";
import { categories, collection, maxBytes, snapshot } from "../web/collection.js";
import { now } from "./common.js";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const privateFields = "id,revision,updated,public_id,published_at,published_revision,listed,notes";
const reply = (data, status = 200, headers = {}) =>
  Response.json(data, {
    status,
    headers: { ...headers, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
const error = (status, message) => reply({ error: message }, status);
const missing = () => error(404, "专题不存在或已撤回。");
const conflict = () => error(409, "专题已在其他页面更改，请刷新后重试。");

// Both frames belong to the same authorized request and consume one search.
// Non-streaming clients continue to receive a single JSON response.
function streamSearch(search) {
  const encoder = new TextEncoder();
  let cancelled = false;
  const body = new ReadableStream({
    async start(controller) {
      const send = (frame) => {
        if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
      };
      try {
        const result = await search((partial) => send({ partial }));
        send({ result });
      } catch {
        send({ error: true });
      } finally {
        if (!cancelled) controller.close();
      }
    },
    cancel() {
      cancelled = true;
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function input(req, limit = maxBytes + 1024) {
  if (!/^application\/json(?:;|$)/i.test(req.headers.get("content-type")) || !req.body) return;

  if (Number(req.headers.get("content-length")) > limit) return;
  let size = 0,
    body = "";
  const decoder = new TextDecoder();
  for await (const chunk of req.body) {
    if ((size += chunk.length) > limit) return;
    body += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(body + decoder.decode());
}

// Move one resource without a window in which a partial save can lose it.
// Both owner and revision checks apply to both drafts in the same SQL write.
async function move(db, owner, data) {
  const { id, revision, index, destination, item } = data;
  if (
    !Number.isSafeInteger(index) ||
    typeof destination?.id !== "string" ||
    !uuid.test(destination.id) ||
    id === destination.id ||
    !Number.isSafeInteger(destination.revision)
  )
    return error(400, "移动目标无效。");
  const condition = "owner=? AND ((id=? AND revision=?) OR (id=? AND revision=?))";
  const args = [owner, id, revision, destination.id, destination.revision];
  const { results } = await db
    .prepare("SELECT id,draft FROM collections WHERE " + condition)
    .bind(...args)
    .all();
  if (results.length !== 2) return conflict();
  const drafts = new Map(results.map((row) => [row.id, JSON.parse(row.draft)]));
  const from = drafts.get(id),
    to = drafts.get(destination.id);
  if (!from.items[index]) return error(400, "资源不存在。");
  from.items.splice(index, 1);
  to.items.unshift(item);
  let target;
  try {
    target = collection(to);
  } catch (e) {
    return error(400, e.message);
  }
  const updated = await db
    .prepare(
      `UPDATE collections SET draft=CASE WHEN id=? THEN ? ELSE ? END,revision=revision+1,updated=?
     WHERE owner=? AND id IN (?,?) AND (SELECT count(*) FROM collections WHERE ${condition})=2
     RETURNING ${privateFields}`,
    )
    .bind(id, JSON.stringify(from), JSON.stringify(target), now(), owner, id, destination.id, ...args)
    .all();
  if (updated.results.length !== 2) return conflict();
  return reply(updated.results.map((row) => ({ ...row, draft: row.id === id ? from : target })));
}

async function write(db, user, action, data) {
  const owner = user.id;
  const { id, revision, listed = false, notes = false } = data;
  const time = now();
  if (action === "save") {
    let draft;
    try {
      draft = collection(data.draft);
    } catch (e) {
      return error(400, e.message);
    }
    if (id === undefined && revision === undefined) {
      const row = await db
        .prepare(
          `INSERT INTO collections(id,owner,revision,draft,updated)
         SELECT ?,?,1,?,? WHERE (SELECT count(*) FROM collections WHERE owner=?) < 30
         RETURNING ${privateFields}`,
        )
        .bind(crypto.randomUUID(), owner, JSON.stringify(draft), time, owner)
        .first();
      return row ? reply({ ...row, draft }, 201) : error(409, "每个知识库最多创建 30 个专题。");
    }
    if (typeof id !== "string" || !uuid.test(id) || !Number.isSafeInteger(revision))
      return error(400, "专题参数无效。");
    const row = await db
      .prepare(
        `UPDATE collections SET draft=?,updated=?,revision=revision+1 WHERE id=? AND owner=? AND revision=?
       RETURNING ${privateFields}`,
      )
      .bind(JSON.stringify(draft), time, id, owner, revision)
      .first();
    return row ? reply({ ...row, draft }) : conflict();
  }

  if (typeof id !== "string" || !uuid.test(id) || !Number.isSafeInteger(revision))
    return error(400, "专题参数无效。");
  if (action === "move") return move(db, owner, data);
  const args = [id, owner, revision];
  if (action === "delete") {
    const row = await db
      .prepare("DELETE FROM collections WHERE id=? AND owner=? AND revision=? RETURNING id")
      .bind(...args)
      .first();
    return row ? reply(row) : conflict();
  }
  if (action === "unpublish") {
    const row = await db
      .prepare(
        `UPDATE collections SET public_id=NULL,published=NULL,published_at=NULL,published_revision=NULL,
       listed=0,notes=0,summary=NULL,searchable=NULL,revision=revision+1 WHERE id=? AND owner=? AND revision=?
       RETURNING ${privateFields}`,
      )
      .bind(...args)
      .first();
    return row ? reply(row) : conflict();
  }
  if (action !== "publish") return missing();
  if (typeof listed !== "boolean" || typeof notes !== "boolean") return error(400, "发布选项无效。");
  const source = await db
    .prepare("SELECT draft FROM collections WHERE id=? AND owner=? AND revision=?")
    .bind(...args)
    .first();
  if (!source) return conflict();
  let published;
  try {
    published = snapshot(JSON.parse(source.draft), notes);
  } catch (e) {
    return error(400, e.message);
  }
  published.author = user.name;
  if (listed) published.shelf_id = user.shelf_id;
  const { title, description, items } = published;
  const summary = {
    author: user.name,
    title,
    description,
    count: items.length,
    kinds: [...new Set(items.map((i) => i.kind))],
    tags: [...new Set(items.flatMap((i) => i.tags))].slice(0, 5),
  };
  // Only a listed snapshot contributes terms. Never search private drafts,
  // resource URLs, or the author's account address.
  const searchable = listed
    ? [
        title,
        description,
        user.name,
        ...summary.kinds.map((k) => categories[k]),
        ...items.flatMap((i) => [i.title, ...i.tags]),
      ]
        .join("\n")
        .toLowerCase()
    : null;
  // Compare-and-swap binds publication to exactly what the owner previewed.
  const row = await db
    .prepare(
      `UPDATE collections SET public_id=coalesce(public_id,?),published=?,published_at=?,
     published_revision=revision+1,revision=revision+1,listed=?,notes=?,summary=?,searchable=?
     WHERE id=? AND owner=? AND revision=? RETURNING ${privateFields}`,
    )
    .bind(
      crypto.randomUUID(),
      JSON.stringify(published),
      time,
      +listed,
      +notes,
      JSON.stringify(summary),
      searchable,
      ...args,
    )
    .first();
  return row ? reply(row) : conflict();
}

const summaryEntry = ({ public_id, published_at, summary }) => ({
  id: public_id,
  published_at,
  ...JSON.parse(summary),
});

// The public shelf is built exclusively from listed, published summaries.
// There are at most 30 per owner. No profile data is exposed by an empty shelf.
async function shelf(db, id) {
  const absent = () => error(404, "此知识库暂无公开专题。");
  if (!uuid.test(id)) return absent();
  const { results } = await db
    .prepare(
      `SELECT public_id,published_at,summary FROM collections
     WHERE owner=(SELECT id FROM users WHERE shelf_id=?) AND listed=1
     ORDER BY published_at DESC,public_id DESC`,
    )
    .bind(id)
    .all();
  if (!results.length) return absent();
  const entries = results.map(summaryEntry);
  return reply({ title: entries[0].author + "的知识库", entries });
}

async function topics(db, url, term = "") {
  const cursor = url.searchParams.get("before");
  const [ts, id] = cursor?.split(":") ?? [];
  if (cursor && (!/^\d{1,12}$/.test(ts) || typeof id !== "string" || !uuid.test(id)))
    return error(400, "分页参数无效。");
  const { results } = await db
    .prepare(
      `SELECT public_id,published_at,summary FROM collections WHERE listed=1
     ${term ? "AND instr(searchable,?)>0" : ""}
     ${cursor ? "AND (published_at,public_id)<(?,?)" : ""}
     ORDER BY published_at DESC,public_id DESC LIMIT 25`,
    )
    .bind(...(term ? [term] : []), ...(cursor ? [Number(ts), id] : []))
    .all();
  const more = results.length > 24;
  const entries = results.slice(0, 24).map(summaryEntry);
  const last = entries.at(-1);
  return reply({ entries, before: more ? last.published_at + ":" + last.id : null });
}

// Restrict evidence to existing records for this exact saved document.
// No private URLs are sent to providers, added to the queue or recorded as searches.
async function evidence(db, doc) {
  const { results } = await db
    .prepare(
      `SELECT i.key AS idx,e.state,e.checked,e.due FROM json_each(?) i
     CROSS JOIN evidence e ON e.url=i.value WHERE e.due>?`,
    )
    .bind(JSON.stringify(doc.items.map((i) => i.url)), now())
    .all();
  return results;
}

async function handle(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;
  const reading = req.method === "GET";
  const restricted =
    path === "/api/restricted/open" ||
    path === "/api/restricted/confirm" ||
    path === "/api/restricted/search";
  if (!reading && req.method !== "POST") return error(405, "请求方式无效。");
  if (restricted && reading) return error(405, "请求方式无效。");
  if ((!reading || req.headers.has("origin")) && req.headers.get("origin") !== url.origin)
    return error(403, "请求来源无效。");
  const limiter =
    reading || path === "/api/topics" || path === "/api/restricted/open"
      ? env.POLLS
      : path === "/api/auth/exchange"
        ? env.LOGINS
        : path === "/api/restricted/search"
          ? env.SEARCHES
          : env.LIBRARY_WRITES;
  if (limiter && !(await limiter.limit({ key: req.headers.get("cf-connecting-ip") || "local" })).success)
    return error(429, "操作频繁，请稍后再试。");
  const db = env.DB;
  if (reading && path.startsWith("/api/shelves/")) return shelf(db, path.slice("/api/shelves/".length));
  if (path === "/api/topics") {
    if (reading) return topics(db, url);
    const body = await input(req, 1024).catch(() => null);
    if (typeof body?.q !== "string" || body.q.length > 100) return error(400, "查询内容无效。");
    return topics(db, url, body.q.trim().toLowerCase());
  }
  if (reading && path.startsWith("/api/topics/")) {
    const id = path.slice("/api/topics/".length);
    if (typeof id !== "string" || !uuid.test(id)) return missing();
    const row = await db
      .prepare("SELECT published,published_at,listed FROM collections WHERE public_id=?")
      .bind(id)
      .first();
    if (!row) return missing();
    const doc = JSON.parse(row.published);
    return reply({
      ...doc,
      listed: !!row.listed,
      published_at: row.published_at,
      evidence: await evidence(db, doc),
    });
  }
  const config = settings(env, url);
  if (reading && path === "/api/auth/session")
    return reply({ user: await withAvatar(db, await currentUser(req, db, config)), config });
  if (!reading && path.startsWith("/api/auth/")) {
    const limit = ["/api/auth/profile", "/api/auth/exchange"].includes(path) ? 9000 + maxAvatar : 9000;
    const data = await input(req, limit).catch(() => null);
    if (!data || typeof data !== "object") return error(400, "请求无效。");
    return auth(req, db, config, path.slice("/api/auth/".length), data, reply);
  }
  const user = await currentUser(req, db, config);
  if (!user) return error(401, "请先登录。");
  const owner = user.id;
  if ((restricted || req.headers.get("X-Account")) && req.headers.get("X-Account") !== owner)
    return error(409, "已切换账号，请刷新页面。");
  if (restricted) {
    const data = await input(req, 2048).catch(() => null);
    if (!data || typeof data !== "object" || Array.isArray(data) || url.search)
      return error(400, "请求无效。");
    const profile = catalogProfile(env.CATALOG_PROFILE, env.CATALOG_RULES, env.CATALOG_SOURCES);
    if (!profile || data.entry !== profile.entry) return error(404, "页面不存在。");
    if (path === "/api/restricted/open") return reply({ title: profile.title, accept: profile.accept });
    if (path === "/api/restricted/confirm") {
      if (data.confirmed !== true) return error(403, "请先确认访问条件。");
      return reply({
        ...(await confirmCatalog(req, profile)),
        video: profile.video,
        picks: catalogPicks(profile),
      });
    }
    if (!(await confirmedCatalog(req, profile, data.grant))) return error(403, "请先确认访问条件。");
    if (!catalogKinds.includes(data.kind) || !searchTerm(data.q))
      return error(400, "请填写作品名或编号，不要输入链接。");
    const offset = data.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2490 || offset % 30 !== 0)
      return error(400, "请求无效。");
    const search = (preview) => restrictedSearch(profile, data.kind, data.q, env, preview, offset);
    if (req.headers.get("Accept") === "application/x-ndjson" && profile.rules && env.CATALOG_DIRECTORY)
      return streamSearch(search);
    return reply(await search());
  }
  if (reading && path === "/api/library/marks") {
    // Aggregate per collection to avoid thousands of rows or one large D1 cell.
    // Search results don't need the user's titles, notes, tags or drafts.
    const { results } = await db
      .prepare(
        `SELECT (SELECT json_group_array(json_extract(item.value,'$.url'))
       FROM json_each(c.draft,'$.items') item) AS urls FROM collections c WHERE owner=?`,
      )
      .bind(owner)
      .all();
    return reply(results.flatMap((row) => JSON.parse(row.urls)));
  }
  if (reading && path === "/api/library") {
    const { results } = await db
      .prepare(`SELECT ${privateFields},draft FROM collections WHERE owner=? ORDER BY updated DESC,id`)
      .bind(owner)
      .all();
    return reply(results.map((row) => ({ ...row, draft: JSON.parse(row.draft) })));
  }
  if (reading && path.startsWith("/api/library/evidence/")) {
    const id = path.slice("/api/library/evidence/".length);
    if (typeof id !== "string" || !uuid.test(id)) return missing();
    const row = await db
      .prepare("SELECT draft,revision FROM collections WHERE owner=? AND id=?")
      .bind(owner, id)
      .first();
    return row
      ? reply({ revision: row.revision, evidence: await evidence(db, JSON.parse(row.draft)) })
      : missing();
  }
  if (!reading && path.startsWith("/api/library/")) {
    const body = await input(req).catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return error(400, "提交内容无效或过长。");
    return write(db, user, path.slice("/api/library/".length), body);
  }
  return missing();
}

export async function library(req, env) {
  try {
    return await handle(req, env);
  } catch {
    return error(503, "知识库暂时不可用，请稍后重试。");
  }
}
