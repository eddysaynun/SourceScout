// The avatar is private account data. It never participates in a published
// collection, search record, Supabase token or client-provided provider URL.
export const maxAvatar = 46000;
const prefix = "data:image/jpeg;base64,";

// The browser exports a square JPEG. Check the encoding, size and frame
// dimensions again on the Worker before allowing the value into a profile.
export function validAvatar(value) {
  if (typeof value !== "string" || !value.startsWith(prefix) || value.length > maxAvatar) return false;
  const base64 = value.slice(prefix.length);
  if (base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return false;
  let data;
  try {
    data = atob(base64);
  } catch {
    return false;
  }
  const word = (n) => (data.charCodeAt(n) << 8) | data.charCodeAt(n + 1);
  if (word(0) !== 0xffd8 || word(data.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let at = 2; at + 4 < data.length; ) {
    const marker = word(at),
      length = word(at + 2);
    if (marker < 0xff00 || length < 2 || at + 2 + length >= data.length - 2) return false;
    if (marker === 0xffc0 || marker === 0xffc2) {
      if (frame || length < 11 || word(at + 5) !== 192 || word(at + 7) !== 192) return false;
      frame = true;
    }
    if (marker === 0xffda) return frame && length >= 8;
    at += length + 2;
  }
  return false;
}

function providerURL(value, provider) {
  if (typeof value !== "string" || value.length > 1024) return;
  let u;
  try {
    u = new URL(value);
  } catch {
    return;
  }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return;
  if (
    provider === "github" &&
    u.hostname === "avatars.githubusercontent.com" &&
    /^\/u\/\d+$/.test(u.pathname)
  ) {
    const version = u.searchParams.get("v");
    u.search = "?s=192";
    if (/^\d+$/.test(version)) u.searchParams.set("v", version);
    return u.origin + u.pathname + u.search;
  }
  if (
    provider === "google" &&
    u.hostname === "lh3.googleusercontent.com" &&
    /^\/(?:a-|a|photo)\/[\w./=+-]+$/.test(u.pathname)
  )
    return u.origin + u.pathname.replace(/=s\d+(?:-[\w-]+)?$/, "=s192-c");
}

export function providerAvatar(profile) {
  const identities = Array.isArray(profile.identities) ? profile.identities.slice() : [];
  identities.sort((a, b) => String(b?.last_sign_in_at || "").localeCompare(String(a?.last_sign_in_at || "")));
  const providers = new Set([profile.app_metadata?.provider]);
  if (Array.isArray(profile.app_metadata?.providers))
    for (const p of profile.app_metadata.providers) providers.add(p);
  for (const identity of identities) {
    const provider = identity?.provider;
    if (provider !== "github" && provider !== "google") continue;
    providers.add(provider);
    const data = identity.identity_data;
    const url = providerURL(data?.avatar_url, provider) || providerURL(data?.picture, provider);
    if (url) return url;
  }
  for (const provider of providers) {
    const meta = profile.user_metadata;
    const url = providerURL(meta?.avatar_url, provider) || providerURL(meta?.picture, provider);
    if (url) return url;
  }
}

export async function withAvatar(db, user) {
  if (!user) return null;
  const row = await db.prepare("SELECT provider,custom FROM avatars WHERE owner=?").bind(user.id).first();
  if (row?.provider) user.provider_avatar = row.provider;
  if (row?.custom || row?.provider) {
    user.avatar = row.custom || row.provider;
    user.custom_avatar = !!row.custom;
  }
  return user;
}
