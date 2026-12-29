import test from "node:test";
import assert from "node:assert/strict";
import { driveCheck, parseTarget, requestCost } from "./drives.js";
import { classify } from "./checks.js";

const target = (type, host, path = "s/example") => ({ type, url: "https://" + host + "/" + path });
const q = { kind: "film", q: "Example", aliases: [] };
const baidu = target("baidu", "pan.baidu.com", "s/1example?pwd=test");
const quark = target("quark", "pan.quark.cn");
function stub(t, ...steps) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const step = steps.shift();
    calls.push({ url: new URL(url), init });
    if (step instanceof Response) return step;
    if (step instanceof Error) throw step;
    if (typeof step === "string") return new Response(step);
    return Response.json(step);
  });
  t.after(() => {
    assert.equal(steps.length, 0);
    for (const call of calls) assert.equal(call.init.redirect, "manual");
  });
  return calls;
}
test("allow only supported hosts and share paths, no requests for a mismatched type", async (t) => {
  const calls = stub(t);
  for (const v of [
    target("quark", "pan.quark.cn.evil.invalid"),
    target("quark", "pan.baidu.com"),
    target("quark", "user@pan.quark.cn"),
    target("quark", "pan.quark.cn", "s/foo%2f..%2fbar"),
    target("baidu", "pan.baidu.com", "share/init"),
  ]) {
    assert.equal(parseTarget(v), undefined);
    assert.equal((await driveCheck(v)).state, "unknown");
  }
  assert.equal(calls.length, 0);
});
for (const [type, host, api] of [
  ["quark", "pan.quark.cn", "drive-pc.quark.cn"],
  ["uc", "drive.uc.cn", "pc-api.uc.cn"],
]) {
  test(type + " checks the actual file inside a folder and never returns tokens", async (t) => {
    const calls = stub(
      t,
      { code: 0, data: { stoken: "session", title: "unsafe" } },
      { code: 0, data: { list: [{ fid: "dir", file_type: 0, file_name: "Example" }] } },
      { code: 0, data: { list: [{ file_type: 1, file_name: "01.mp4", size: 1024 }] } },
    );
    const v = await driveCheck(target(type, host));
    assert.equal(v.requests, 3);
    assert.equal(calls[2].url.searchParams.get("pdir_fid"), "dir");
    assert(calls.every((c) => c.url.host === api));
    assert.equal(v.files[0].size, "1024");
    assert(!JSON.stringify(v).includes("session"));
    assert.equal(classify(q, v).state, "file_match");
    assert.equal(classify({ ...q, q: "Different" }, v).state, "listed");
  });
}
test("explicit cancellation and infrastructure errors have distinct results", async (t) => {
  stub(
    t,
    Response.json({ code: 41011, message: "分享地址已失效" }, { status: 404 }),
    new Response("不存在", { status: 404 }),
    new Response("slow", { status: 429 }),
    new Response("TLS error", { status: 525 }),
    new Error("share url must never be logged"),
    Response.json({ message: "请输入提取码" }),
    new Response("x".repeat(350000)),
  );
  for (const state of ["expired", "unknown", "unknown", "unknown", "unknown", "locked", "unknown"]) {
    const v = await driveCheck(quark);
    assert.equal(v.state, state);
    assert(!JSON.stringify(v).includes("never"));
  }
});
test("115 uses only the supplied code, strips user details and handles a canceled link", async (t) => {
  const v = target("115", "115cdn.com", "s/example?password=xyz");
  const calls = stub(
    t,
    { state: true, data: { userinfo: { name: "secret" }, list: [{ cid: "321", n: "Example", fc: 0 }] } },
    { state: true, data: { list: [{ fid: "f", fc: 1, n: "A.mkv", s: 222 }] } },
    { state: false, errno: 4100010, error: "分享已取消" },
  );
  const r = await driveCheck(v);
  assert.equal(calls[0].url.searchParams.get("receive_code"), "xyz");
  assert.equal(calls[1].url.searchParams.get("cid"), "321");
  assert.equal(classify(q, r).state, "file_match");
  assert(!JSON.stringify(r).includes("secret"));
  assert.equal((await driveCheck(v)).state, "expired");
});
test("123 does not conflate wrong codes with nonexistent shares", async (t) => {
  const v = target("123", "www.123912.com");
  stub(
    t,
    { code: 5103, message: "提取码错误" },
    { code: 5103, message: "此分享不存在" },
    { code: 0, data: { InfoList: [{ FileId: 12, Type: 1, FileName: "Example" }] } },
    { code: 0, data: { InfoList: [{ Type: 0, FileName: "abc.mkv", Size: 1080 }] } },
  );
  assert.equal((await driveCheck(v)).state, "locked");
  assert.equal((await driveCheck(v)).state, "expired");
  assert.equal(classify(q, await driveCheck(v)).state, "file_match");
});
const redirect = () => Response.redirect("https://pan.baidu.com/share/init?surl=example", 302);
test("Baidu may return HTTP 200 for blocked and expired shares, an unrelated redirect is not followed", async (t) => {
  const calls = stub(
    t,
    'window.yunData={"errortype":3,"errno":115}',
    'window.yunData={"errortype":1,"errno":-7}',
    Response.redirect("https://bad.invalid/share/init?surl=example", 302),
    Response.redirect("https://pan.baidu.com/share/init?surl=different", 302),
    redirect(),
  );
  for (const state of ["blocked", "expired", "unknown", "unknown"])
    assert.equal((await driveCheck(baidu)).state, state);
  assert.equal((await driveCheck(target("baidu", "pan.baidu.com", "s/1example"))).state, "locked");
  assert.equal(calls.length, 5);
});
test("Baidu single-use share cookie stays within the share session, no eval of page scripts", async (t) => {
  const calls = stub(
    t,
    redirect(),
    "请输入提取码",
    Response.json({ errno: 0 }, { headers: { "Set-Cookie": "BDCLND=fake; Path=/; Secure" } }),
    'window.yunData={"errno":0,"file_list":[{"server_filename":"Example[1].mkv","isdir":0,"size":291}]}',
  );
  const d = await driveCheck(baidu);
  assert.equal(calls.length, 4);
  assert.equal(calls[2].init.body, "pwd=test");
  assert.equal(calls[3].init.headers.Cookie, "BDCLND=fake");
  assert(calls.every((c) => c.url.origin === "https://pan.baidu.com"));
  assert.equal(d.method, "http");
  assert.equal(classify(q, d).state, "file_match");
  assert(!JSON.stringify(d).includes("fake"));
});
test("Baidu never retries a security challenge or accesses files after failure", async (t) => {
  const calls = stub(t, redirect(), "提取码", { errno: -62 });
  assert.equal((await driveCheck(baidu)).state, "locked");
  assert.equal(calls.length, 3);
});
test("Tianyi protected and Aliyun folder shares cannot pass, empty Xunlei app shell is inconclusive", async (t) => {
  stub(
    t,
    "<shareVO><needAccessCode>1</needAccessCode><creator>private</creator></shareVO>",
    { share_id: "example", has_pwd: false, file_infos: [{ name: "Example.mp4", type: "folder" }] },
    "<script>const warning='分享已取消';</script><body>Loading</body>",
  );
  for (const [v, state] of [
    [target("tianyi", "cloud.189.cn", "t/example"), "locked"],
    [target("aliyun", "www.alipan.com"), "share_open"],
    [target("xunlei", "pan.xunlei.com"), "unknown"],
  ]) {
    const d = await driveCheck(v);
    assert.equal(classify(q, d).state, state);
    assert(d.requests <= requestCost[v.type]);
    assert(!JSON.stringify(d).includes("private"));
  }
});
test("Aliyun anonymous listings use file_name and keep session and owner fields out of evidence", async (t) => {
  const calls = stub(
    t,
    {
      has_pwd: false,
      file_infos: [{ type: "folder", file_name: "Example", file_id: "folderid" }],
      creator_name: "private",
    },
    { share_token: "share-session" },
    { items: [{ type: "file", name: "E01.mp4", size: 1024 }] },
  );
  const v = await driveCheck(target("aliyun", "www.alipan.com"));
  assert.equal(classify(q, v).state, "file_match");
  assert.equal(calls[2].init.headers["x-share-token"], "share-session");
  assert(!/private|share-session/.test(JSON.stringify(v)));
});
test("Baidu uses the share owner for nested directories, never the visiting user's id", async (t) => {
  const calls = stub(
    t,
    redirect(),
    "请输入提取码",
    Response.json({ errno: 0 }, { headers: { "Set-Cookie": "BDCLND=fake; Path=/; Secure" } }),
    'window.yunData={"uk":0,"share_uk":123,"shareid":"45","errno":0,"file_list":[{"server_filename":"Example","isdir":1,"path":"/Example"}]}',
    { errno: 0, list: [{ server_filename: "01.mp4", size: 500, isdir: 0 }] },
  );
  const v = await driveCheck(baidu);
  assert.equal(calls[4].url.searchParams.get("uk"), "123");
  assert.equal(calls[4].url.searchParams.get("dir"), "/Example");
  assert.equal(classify(q, v).state, "file_match");
});
test("only explicitly supplied 123 passcodes are retained", () => {
  assert.equal(parseTarget(target("123", "www.123865.com", "s/example?提取码:abcd")).code, "abcd");
  assert.equal(parseTarget(target("123", "www.123865.com", "s/example?example=abcd")).code, "");
});
