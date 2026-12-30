import { validAvatar, providerAvatar, withAvatar } from "./avatars.js";
import { now } from "./common.js";

const cookieName = "__Host-ss_session";
const lifetime = 30 * 86400;
const loopback = (host) => ["localhost", "127.0.0.1", "[::1]"].includes(host);

function publicKey(key) {
  if (typeof key !== "string") return false;
  if (/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key)) return true;
  // Only allow legacy keys explicitly labelled anon. Never expose a
  // service role or a secret key accidentally entered in the public slot.
  try {
    return JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role === "anon";
  } catch {
    return false;
  }
}
export function settings(env, site) {
  const key = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
  if (!env.SUPABASE_URL || !publicKey(key)) return null;
  let url;
  try {
    url = new URL(env.SUPABASE_URL);
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== "/" || url.hash || url.search) return null;
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && loopback(url.hostname) && loopback(site.hostname))
  )
    return null;
  const enabled = String(env.SUPABASE_PROVIDERS || "email")
    .split(",")
    .map((v) => v.trim());
  return {
    url: url.origin,
    key,
    providers: ["email", "github", "google"].filter((p) => enabled.includes(p)),
  };
}
const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
const digest = async (token) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
const cookie = (value, age) =>
  cookieName + "=" + value + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + age;
function sessionToken(req) {
  const value = req.headers
    .get("Cookie")
    ?.split(/;\s*/)
    .find((c) => c.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  return /^[0-9a-f]{64}$/.test(value) ? value : null;
}
export async function currentUser(req, db, config) {
  const token = sessionToken(req);
  if (!token || !config) return null;
  return (
    (await db
      .prepare(
        `SELECT u.id,u.name,u.email,u.shelf_id FROM sessions s JOIN users u ON s.user_id=u.id
     WHERE s.digest=? AND s.expires>? AND u.issuer=?`,
      )
      .bind(await digest(token), now(), config.url)
      .first()) || null
  );
}

// A short-lived proof of a separate, explicit action in this login session.
// The random session cookie stays HttpOnly. Only the proof goes to the page.
const grantLifetime = 30 * 60;
const grantText = (profile, expires) =>
  new TextEncoder().encode(JSON.stringify(["sourcescout:catalog", profile.entry, profile.accept, expires]));
function grantKey(req) {
  const token = sessionToken(req);
  if (!token) throw Error("Missing session");
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function confirmCatalog(req, profile) {
  const expires = now() + grantLifetime;
  const signature = await crypto.subtle.sign("HMAC", await grantKey(req), grantText(profile, expires));
  return { grant: { expires, signature: hex(signature) }, lifetime: grantLifetime };
}

export async function confirmedCatalog(req, profile, grant) {
  const { expires, signature } = grant || {};
  const time = now();
  if (
    !Number.isSafeInteger(expires) ||
    expires <= time ||
    expires > time + grantLifetime ||
    typeof signature !== "string" ||
    !/^[0-9a-f]{64}$/.test(signature)
  )
    return false;
  const bytes = Uint8Array.from(signature.match(/../g), (s) => parseInt(s, 16));
  return crypto.subtle.verify("HMAC", await grantKey(req), bytes, grantText(profile, expires));
}

const validName = (s) => typeof s === "string" && /^[\p{L}\p{N}_ -]{2,32}$/u.test(s.trim());
function displayName(profile) {
  const meta = profile.user_metadata || {};
  const name = [meta.username, meta.full_name, meta.name, meta.user_name].find(validName);
  return name?.trim() || "资源整理者";
}

export async function auth(req, db, config, action, data, reply) {
  const fail = (status, error) => reply({ error }, status);
  const previous = sessionToken(req);
  if (action === "logout") {
    if (previous)
      await db
        .prepare("DELETE FROM sessions WHERE digest=?")
        .bind(await digest(previous))
        .run();
    return reply({ user: null }, 200, { "Set-Cookie": cookie("", 0) });
  }
  if (!config) return fail(503, "本站尚未配置登录服务。");
  if (action !== "exchange") {
    const user = await currentUser(req, db, config);
    if (!user) return fail(401, "请先登录。");
    if (req.headers.has("X-Account") && req.headers.get("X-Account") !== user.id)
      return fail(409, "已切换账号，请刷新页面。");
    if (action === "logout-all") {
      await db.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id).run();
      return reply({ user: null }, 200, { "Set-Cookie": cookie("", 0) });
    }
    if (action === "profile") {
      if (!validName(data.name))
        return fail(400, "昵称需为 2 至 32 个字，可使用汉字、字母、数字、空格、横线和下划线。");
      user.name = data.name.trim();
      const changes = [db.prepare("UPDATE users SET name=? WHERE id=?").bind(user.name, user.id)];
      if (data.avatar !== undefined) {
        if (data.avatar !== null && !validAvatar(data.avatar))
          return fail(400, "头像格式无效，请重新选择图片。");
        changes.push(
          db
            .prepare(
              "INSERT INTO avatars(owner,custom) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET custom=excluded.custom",
            )
            .bind(user.id, data.avatar),
        );
      }
      await db.batch(changes);
      return reply({ user: await withAvatar(db, user) });
    }
    return fail(404, "操作不存在。");
  }
  if (data.avatar !== undefined && !validAvatar(data.avatar))
    return fail(400, "头像格式无效，请重新选择图片。");
  const token = data.access_token;
  if (!token || typeof token !== "string" || /\s/.test(token) || token.length > 8192)
    return fail(400, "登录凭据无效。");
  const result = await fetch(config.url + "/auth/v1/user", {
    headers: { apikey: config.key, Authorization: "Bearer " + token },
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  if (!result.ok) return result.status >= 500 ? fail(503, "登录服务暂时不可用。") : fail(401, "请重新登录。");
  const profile = await result.json();
  if (
    typeof profile?.id !== "string" ||
    !profile.id ||
    profile.is_anonymous ||
    !profile.email ||
    !profile.email_confirmed_at
  )
    return fail(403, "请先完成邮箱验证。");
  // A verified provider subject, never a client field or an email address,
  // determines ownership. Preserve a nickname edited in SourceScout.
  const user = await db
    .prepare(
      `INSERT INTO users(id,issuer,subject,email,name,shelf_id) VALUES(?,?,?,?,?,?)
     ON CONFLICT(issuer,subject) DO UPDATE SET email=excluded.email RETURNING id,email,name,shelf_id`,
    )
    .bind(
      crypto.randomUUID(),
      config.url,
      profile.id,
      profile.email,
      displayName(profile),
      crypto.randomUUID(),
    )
    .first();
  const session = hex(crypto.getRandomValues(new Uint8Array(32)));
  const stmt = db
    .prepare("INSERT INTO sessions(digest,user_id,expires) VALUES(?,?,?)")
    .bind(await digest(session), user.id, now() + lifetime);
  const changes = [stmt];
  const provider = providerAvatar(profile);
  if (provider || data.avatar) {
    // Never overwrite a custom image on re-login or a replayed confirmation.
    changes.push(
      db
        .prepare(
          `INSERT INTO avatars(owner,provider,custom) VALUES(?,?,?)
       ON CONFLICT(owner) DO UPDATE SET provider=coalesce(excluded.provider,avatars.provider)`,
        )
        .bind(user.id, provider || null, data.avatar || null),
    );
  }
  if (data.reset === true) changes.unshift(db.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id));
  if (previous)
    changes.unshift(db.prepare("DELETE FROM sessions WHERE digest=?").bind(await digest(previous)));
  await db.batch(changes);
  return reply({ user: await withAvatar(db, user) }, 200, { "Set-Cookie": cookie(session, lifetime) });
}
