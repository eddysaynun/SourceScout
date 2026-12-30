// Direct share URLs are handled on the user's device. They must never be
// used as search keywords or sent to a link-preview service.
export const externalDrives = {
  gdrive: "Google Drive",
  onedrive: "OneDrive",
  dropbox: "Dropbox",
  mega: "MEGA",
  mediafire: "MediaFire",
  box: "Box",
};
// Film search starts with these drives even before discovery returns.
export const filmDrives = [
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
];
// MEGA links can be pasted locally but are never indexed.
export const shares = [...filmDrives, ...Object.keys(externalDrives).filter((id) => id !== "mega")];
export const mediaSources = { archive: "Internet Archive", commons: "Wikimedia Commons", nasa: "NASA" };
export const linkProviders = {
  ...externalDrives,
  ...mediaSources,
  youtube: "YouTube",
  vimeo: "Vimeo",
  soundcloud: "SoundCloud",
  docs: "Google Docs",
  pypi: "PyPI",
  npm: "npm",
};

// Recognize a pasted host even when a browser omitted the protocol. Avoid
// sending address-like inputs, including unrecognized hosts, to providers.
const bare = /^(?:(?:www|m)\.)?(?:[\w-]+\.)+[a-z]{2,}\/\S+/i;
export function looksLikeLink(text) {
  const value = text.normalize("NFKC").trim();
  return /(?:https?:|^\/\/|^(?:magnet|ed2k|ftp):)/i.test(value) || bare.test(value);
}

export function sharedLink(raw, publicIndex = false) {
  if (typeof raw === "string" && !publicIndex && bare.test(raw)) raw = "https://" + raw;
  if (typeof raw !== "string" || raw.length > 2048 || !/^https:\/\//i.test(raw)) return;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return;
  }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return;
  const path = u.pathname,
    host = u.hostname.replace(/^www\./, "");
  const valid = (text) => /^[A-Za-z0-9_-]{8,160}$/.test(text || "");
  let type, id;
  if (host === "drive.google.com" || host === "docs.google.com") {
    id = path.match(
      /^\/(?:(?:file|document|spreadsheets|presentation|forms)\/d|drive\/(?:u\/\d+\/)?folders)\/([\w-]+)(?:\/|$)/,
    )?.[1];
    if (path === "/open" && valid(u.searchParams.get("id"))) {
      id = u.searchParams.get("id");
      u.pathname = "/file/d/" + id + "/view";
      u.searchParams.delete("id");
    }
    if (valid(id)) type = "gdrive";
  } else if (host === "1drv.ms" && /^\/(?:[a-z]\/)?[a-zA-Z0-9!_-]{5,}/.test(path)) type = "onedrive";
  else if (host === "onedrive.live.com" && (u.searchParams.has("resid") || u.searchParams.has("id")))
    type = "onedrive";
  else if (host === "dropbox.com" && /^\/(?:s|sh|scl\/(?:fi|fo))\/[\w-]{5,}/.test(path)) type = "dropbox";
  else if (host === "mega.nz" && /^\/(?:file|folder)\/[\w-]{6,}/.test(path)) type = "mega";
  else if (host === "mediafire.com" && /^\/(?:file|folder)\/[\w-]{5,}/.test(path)) type = "mediafire";
  else if (["app.box.com", "box.com"].includes(host) && /^\/s\/[\w-]{5,}/.test(path)) type = "box";
  if (type) {
    // Never collect access parameters, fragments or personal share tokens
    // from feeds. Preserve them in a user's private, local paste only.
    if (
      publicIndex &&
      (u.hash ||
        host === "onedrive.live.com" ||
        type === "mega" ||
        [...u.searchParams.keys()].some((key) => !["usp", "dl", "id", "utm_source"].includes(key)))
    )
      return;
    if (publicIndex) u.search = "";
    for (const key of ["dl", "raw", "download", "utm_source", "utm_medium", "utm_campaign", "usp"])
      u.searchParams.delete(key);
    return { type, url: u.href, private: true };
  }
  if (publicIndex) return;
  if (["youtube.com", "m.youtube.com", "youtu.be"].includes(host)) {
    const clip =
      host === "youtu.be"
        ? path.slice(1)
        : path === "/watch"
          ? u.searchParams.get("v")
          : path.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1];
    if (!/^[\w-]{11}$/.test(clip || "")) return;
    return { type: "youtube", url: "https://www.youtube.com/watch?v=" + clip, kind: "media" };
  }
  if (host === "vimeo.com" && /^\/\d+\/?$/.test(path)) type = "vimeo";
  if (host === "soundcloud.com" && /^\/[\w-]+\/[\w-]+\/?$/.test(path)) type = "soundcloud";
  if (host === "archive.org" && /^\/details\/[\w.-]+\/?$/.test(path)) type = "archive";
  if (host === "images.nasa.gov" && /^\/details\/[\w.-]+\/?$/.test(path)) type = "nasa";
  if (host === "commons.wikimedia.org" && /^\/wiki\/File:.+/.test(path)) type = "commons";
  if (type) return { type, url: u.origin + path, kind: "media" };
}
