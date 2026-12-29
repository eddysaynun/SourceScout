// Anonymous read-only sharing flows. No user-supplied fetch targets, account
// credentials, automatic retries, guessed passwords, transfers or downloads.
import { share } from "./common.js";

const failure = (state, reason) => ({ state, reason });
const unknown = (reason = "unrecognized share page") => failure("unknown", reason);
const expired = () => failure("expired", "share cancelled or invalid");
const locked = (reason = "login or challenge") => failure("locked", reason);
const blocked = () => failure("blocked", "share blocked");
const key = (s) => typeof s === "string" && /^[\w-]{1,160}$/.test(s);
const name = (s) =>
  typeof s === "string"
    ? s
        .replace(/[\x00-\x1f]/g, " ")
        .trim()
        .slice(0, 300)
    : "";
function file(text, dir, bytes, id) {
  return {
    name: name(text),
    size: dir ? "文件夹" : Number.isSafeInteger(+bytes) && +bytes > 0 ? String(+bytes) : "",
    id: dir ? id : undefined,
  };
}
function listing(rows, folder = "") {
  const files = rows
    .filter((v) => v.name)
    .slice(0, 40)
    .map(({ name, size }) => ({ name, size }));
  if (!files.length) return unknown();
  const directoryOnly = files.every((v) => v.size === "文件夹");
  return { state: directoryOnly ? "share_open" : "listed", reason: "directory visible", folder, files };
}
function message(data) {
  const text = String(data?.message || data?.msg || data?.error_description || data?.error || "").slice(
    0,
    200,
  );
  if (/违规|已被屏蔽|禁止访问|被封禁|违反|已屏蔽|内容.{0,16}无法访问/.test(text)) return blocked();
  if (
    /分享.{0,12}(失效|取消|删除|过期|不存在|已关闭)|已取消.{0,4}分享|链接(已)?(失效|取消|过期|不存在)/.test(
      text,
    )
  )
    return expired();
  if (/(提取码|访问码|密码)/.test(text))
    return locked(/错误|不正确|有误/.test(text) ? "incorrect code" : "code required");
  if (/验证|登录|登陆|captcha/i.test(text)) return locked();
  return unknown();
}
async function body(r) {
  const max = 320 * 1024;
  if (!r.body || +r.headers.get("content-length") > max) {
    await r.body?.cancel();
    throw Error("size");
  }
  let s = "",
    n = 0;
  const decoder = new TextDecoder();
  for await (const chunk of r.body) {
    n += chunk.length;
    if (n > max) throw Error("size");
    s += decoder.decode(chunk, { stream: true });
  }
  return s + decoder.decode();
}
const headers = (origin) => ({ Origin: origin, Referer: origin + "/" });
function transport(limit, signal) {
  let used = 0;
  async function request(url, init = {}) {
    if (used >= limit || signal.aborted) throw Error("limit");
    used++;
    const res = await fetch(url, { ...init, redirect: "manual", signal });
    if (res.status === 429 || res.status >= 500 || [401, 403].includes(res.status)) {
      await res.body?.cancel();
      throw Error("http" + res.status);
    }
    return res;
  }
  async function json(url, opts = {}, post) {
    const r = await request(url, {
      headers: {
        Accept: "application/json",
        ...opts,
        ...(post ? { "Content-Type": "application/json" } : {}),
      },
      method: post ? "POST" : "GET",
      body: post ? JSON.stringify(post) : undefined,
    });
    if (r.status >= 300 && r.status < 400) {
      await r.body?.cancel();
      throw Error("redirect");
    }
    const data = JSON.parse(await body(r));
    return { ok: r.ok, data };
  }
  return { json, request, left: () => limit - used, count: () => used };
}

async function quark({ type, id, code }, io) {
  const uc = type === "uc",
    origin = uc ? "https://drive.uc.cn" : "https://pan.quark.cn";
  const prefix =
    (uc ? "https://pc-api.uc.cn" : "https://drive-pc.quark.cn") + "/1/clouddrive/share/sharepage/";
  const query = uc ? "pr=UCBrowser&fr=pc" : "pr=ucpro&fr=pc";
  const h = headers(origin);
  const token = await io.json(prefix + "token?" + query, h, { pwd_id: id, passcode: code });
  const d = token.data;
  if (!token.ok || d.code !== 0 || !d.data?.stoken) {
    if ([41011, 41012].includes(d.code)) return expired();
    return message(d);
  }
  let parent = "0",
    result = { state: "share_open", reason: "directory visible" },
    folder = "";
  // Only descend into one unambiguous directory, never a file.
  while (io.left()) {
    const params = new URLSearchParams({
      pwd_id: id,
      stoken: d.data.stoken,
      pdir_fid: parent,
      _page: "1",
      _size: "40",
    });
    const response = await io.json(prefix + "detail?" + query + "&" + params, h);
    const info = response.data;
    if (!response.ok || info.code !== 0 || !Array.isArray(info.data?.list)) return message(info);
    const list = info.data.list.map((v) =>
      file(v.file_name, v.dir === true || v.file_type === 0, v.size, v.fid),
    );
    if (!list.length) break;
    result = listing(list, folder);
    if (list.length !== 1 || !key(list[0].id) || parent === list[0].id || Number(info.metadata?._total) > 1)
      break;
    parent = list[0].id;
    folder = [folder, list[0].name].filter(Boolean).join(" / ");
  }
  return result;
}

async function drive115({ id, code }, io) {
  let cid = "0",
    result = unknown(),
    folder = "";
  while (io.left()) {
    const params = new URLSearchParams({ share_code: id, receive_code: code, cid, limit: "40", offset: "0" });
    const r = await io.json("https://webapi.115.com/share/snap?" + params, { Referer: "https://115.com/" });
    const data = r.data;
    if (!r.ok || !data.state || !Array.isArray(data.data?.list)) return message(data);
    const list = data.data.list.map((v) =>
      file(v.n, v.fc === 0 || (!v.fid && !!v.cid), v.s, String(v.cid || "")),
    );
    if (!list.length) break;
    result = listing(list, folder);
    if (list.length !== 1 || !key(list[0].id) || cid === list[0].id || Number(data.data.count) > 1) break;
    cid = list[0].id;
    folder = [folder, list[0].name].filter(Boolean).join(" / ");
  }
  return result;
}

async function drive123({ id, code }, io) {
  let parent = "0",
    result = unknown(),
    folder = "";
  while (io.left()) {
    const params = new URLSearchParams({
      limit: "40",
      next: "0",
      orderBy: "file_name",
      orderDirection: "asc",
      shareKey: id,
      SharePwd: code,
      ParentFileId: parent,
      Page: "1",
    });
    const r = await io.json("https://www.123865.com/b/api/share/get?" + params);
    const d = r.data;
    // The same code (5103) is used for both a missing share and a wrong extraction code.
    if (!r.ok || d.code !== 0 || !Array.isArray(d.data?.InfoList)) return message(d);
    if (d.data.IsPaidPreview) return locked();
    const list = d.data.InfoList.filter((v) => !Number(v.PunishFlag)).map((v) =>
      file(v.FileName, Number(v.Type) === 1, v.Size, String(v.FileId || "")),
    );
    if (!list.length) break;
    result = listing(list, folder);
    if (list.length !== 1 || !key(list[0].id) || parent === list[0].id || Number(d.data.Len) > 1) break;
    parent = list[0].id;
    folder = [folder, list[0].name].filter(Boolean).join(" / ");
  }
  return result;
}

async function telecom({ id }, io) {
  const r = await io.request(
    "https://cloud.189.cn/api/open/share/getShareInfoByCodeV2.action?shareCode=" + id,
    { headers: { Accept: "application/json" } },
  );
  const xml = await body(r);
  // Use only fields from the share object. Never persist the owner or an access code.
  const read = (tag) => xml.match(new RegExp("<" + tag + ">([^<]{1,500})</" + tag + ">"))?.[1] || "";
  if (!r.ok || !xml.includes("<shareVO>")) return message({ message: read("message") || read("errorMsg") });
  if (read("needAccessCode") === "1") return locked("code required");
  if (!read("fileId") || !read("fileName") || !["true", "false"].includes(read("isFolder"))) return unknown();
  const title = read("fileName").replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
  return listing([file(title, read("isFolder") === "true", read("fileSize"))]);
}

async function aliyun({ id }, io) {
  const r = await io.json(
    "https://api.alipan.com/adrive/v3/share_link/get_share_by_anonymous",
    headers("https://www.alipan.com"),
    { share_id: id },
  );
  const d = r.data;
  if (!r.ok || d.code) {
    if (["ShareLink.Cancelled", "ShareLink.Expired", "ShareLink.NotFound"].includes(d.code)) return expired();
    if (d.code === "ShareLink.Forbidden") return blocked();
    return message(d);
  }
  if (d.share_id && d.share_id !== id) return unknown();
  if (d.has_pwd) return locked("code required");
  const files = d.file_infos?.filter((v) => v.type === "file" || v.type === "folder") || [];
  if (!files.length) return unknown();
  const mapFile = (v) => file(v.file_name || v.name, v.type === "folder", v.size);
  const result = listing(files.map(mapFile));
  if (files.length !== 1 || files[0].type !== "folder" || !key(files[0].file_id)) return result;
  // Only list a child of a public, password-free share.
  if (d.has_pwd !== false) return result;
  const api = "https://api.alipan.com",
    h = headers("https://www.alipan.com");
  try {
    const token = await io.json(api + "/v2/share_link/get_share_token", h, { share_id: id, share_pwd: "" });
    if (!token.ok || !token.data.share_token) return result;
    const listingResponse = await io.json(
      api + "/adrive/v2/file/list_by_share",
      { ...h, "x-share-token": token.data.share_token },
      { share_id: id, parent_file_id: files[0].file_id, limit: 40 },
    );
    const rows = listingResponse.data.items;
    if (listingResponse.ok && Array.isArray(rows) && rows.length)
      return listing(
        rows.filter((v) => v.type === "file" || v.type === "folder").map(mapFile),
        mapFile(files[0]).name,
      );
  } catch {
    /* A failed child lookup cannot invalidate a readable parent. */
  }
  return result;
}

function baiduList(list, folder) {
  return listing(
    list
      .filter((v) => v && !Number(v.isdelete) && [0, 1].includes(Number(v.isdir)))
      .map((v) => file(v.server_filename, Number(v.isdir) === 1, v.size)),
    folder,
  );
}

async function baidu({ id, code }, io) {
  const origin = "https://pan.baidu.com",
    url = origin + "/s/" + id;
  let r = await io.request(url),
    cookie;
  if (r.status === 302) {
    await r.body?.cancel();
    const to = new URL(r.headers.get("location"), origin);
    const surl = to.searchParams.get("surl");
    if (
      to.origin !== origin ||
      to.username ||
      to.password ||
      to.pathname !== "/share/init" ||
      !key(surl) ||
      (id !== "1" + surl && id !== surl)
    )
      return unknown();
    if (!code) return locked("code required");
    // Verify only the publicly embedded code, once. The share session is
    // scoped to this call and is never logged, cached or sent to the user.
    const landing = await io.request(origin + "/share/init?surl=" + surl);
    const page = await body(landing);
    if (!landing.ok || !page.includes("提取码")) return unknown();
    const verify = await io.request(origin + "/share/verify?web=1&surl=" + surl, {
      method: "POST",
      headers: {
        Origin: origin,
        Referer: origin + "/share/init?surl=" + surl,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ pwd: code }).toString(),
    });
    const data = JSON.parse(await body(verify));
    if (data.errno === -9) return locked("incorrect code");
    if (!verify.ok || data.errno !== 0) return locked();
    const cookies = verify.headers.getSetCookie?.() || verify.headers.getAll?.("Set-Cookie") || [];
    cookie = cookies.map((s) => s.split(";")[0]).find((s) => /^BDCLND=[^;\s,]{1,1024}$/.test(s));
    if (!cookie) return locked();
    r = await io.request(url, { headers: { Cookie: cookie } });
  }
  const html = await body(r);
  if (!r.ok || !html.includes("yunData")) return unknown();
  const errno = Number(html.match(/"errno"\s*:\s*(-?\d+)/)?.[1]);
  if (errno === 115 && /"errortype"\s*:\s*3\b/.test(html)) return blocked();
  if (errno === -7 && /"errortype"\s*:\s*1\b/.test(html)) return expired();
  // Parse only the JSON array. Never evaluate JS sent by the page.
  const data = html.match(/"file_list"\s*:\s*(\[(?:[^"\]]|"(?:[^"\\]|\\.)*")*\])/);
  if (!data || errno !== 0) return unknown();
  const list = JSON.parse(data[1]);
  const result = baiduList(list);
  const first = list[0],
    uk = html.match(/"share_uk"\s*:\s*"?(\d+)/)?.[1] || html.match(/"uk"\s*:\s*"?(\d+)/)?.[1],
    shareid = html.match(/"shareid"\s*:\s*"?(\d+)/)?.[1];
  if (
    !io.left() ||
    !uk ||
    !shareid ||
    list.length !== 1 ||
    +first.isdir !== 1 ||
    !first.path?.startsWith("/")
  )
    return result;
  const params = new URLSearchParams({ web: "1", shareid, uk, dir: first.path, num: "40", page: "1" });
  try {
    const more = await io.json(origin + "/share/list?" + params, {
      Referer: url,
      ...(cookie ? { Cookie: cookie } : {}),
    });
    if (more.ok && more.data.errno === 0 && more.data.list?.length)
      return baiduList(more.data.list, name(first.server_filename));
  } catch {
    /* Keep evidence that the top-level directory was visible. */
  }
  return result;
}

async function xunlei({ id }, io) {
  // The public landing page may be a client-only shell. Inspect only rendered
  // body text for an explicit denial. Do not use APIs requiring CAPTCHA tokens.
  const r = await io.request("https://pan.xunlei.com/s/" + id, { headers: { Accept: "text/html" } });
  if (!r.ok) {
    await r.body?.cancel();
    return unknown("share HTTP error");
  }
  const text = (await body(r))
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
  return message({ message: text.trim() });
}
const adapters = { quark, uc: quark, baidu, aliyun, xunlei, 115: drive115, 123: drive123, tianyi: telecom };
export const requestCost = { quark: 4, uc: 4, baidu: 5, aliyun: 3, xunlei: 1, 115: 3, 123: 3, tianyi: 1 };
export function parseTarget(v) {
  const t = share(v.url);
  if (!t || t.type !== v.type || !Object.hasOwn(adapters, t.type)) return;
  const u = new URL(t.url);
  const id = u.pathname.split("/")[2];
  const code = u.searchParams.get(t.type === "115" ? "password" : "pwd") || "";
  if (key(id)) return { type: t.type, id, code };
}
export async function driveCheck(v, { timeout = 8500 } = {}) {
  const target = parseTarget(v);
  if (!target) return { ...unknown("unsupported share URL"), requests: 0 };
  const { type } = target,
    start = Date.now(),
    signal = AbortSignal.timeout(timeout);
  const io = transport(requestCost[type], signal);
  let result;
  try {
    result = await adapters[type](target, io);
  } catch (e) {
    if (signal.aborted) result = unknown("TimeoutError");
    else if (e.message === "http429") result = unknown("rate limited");
    else if (["http401", "http403"].includes(e.message)) result = locked();
    else result = unknown(e instanceof SyntaxError ? "unrecognized share page" : "share HTTP error");
  }
  return {
    ...result,
    method: ["baidu", "xunlei"].includes(type) ? "http" : "api",
    requests: io.count(),
    check_ms: Date.now() - start,
  };
}
