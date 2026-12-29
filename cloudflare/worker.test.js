import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import catalog from "./generated/index.json" with { type: "json" };
const base = "https://sourcescout.heyedwardchen.com";
const request = (path, body, extra = {}) => new Request(base + path, {
  method: "POST", body: JSON.stringify(body), headers: {"content-type":"application/json",...extra},
});
const film = {q:"星际穿越",kind:"film",channels:["quark","baidu"]};

test("fallback searches without exposing credentials",async()=>{
  const down = {ORIGIN:{fetch:async()=>{throw Error("offline");}}};
  const health = await (await worker.fetch(new Request(base+"/health"),down)).json();
  assert.equal(health.mode,"catalog");
  assert.equal(health.revision,catalog.revision);
  const first = catalog.index.film.split("\n",1)[0].split("\t");
  const query = {...film,q:first[1],channels:[first[3]]};
  const r = await worker.fetch(request("/search/stream",query),down);
  const text = await r.text();
  assert.match(text,/event: start/);
  const result = JSON.parse(text.split("event: done\ndata: ")[1]);
  assert(result.items.length);
  assert(result.items.every(i=>i.type===first[3] && !i.url.includes("?") && i.state==="link"));
  assert.equal(result.verified_groups,0);
  const os = await (await worker.fetch(request("/search",{kind:"software",q:"Debian"}),{})).json();
  assert(os.items.some(v=>v.url.includes("debian.org")));
});

test("reject local administration, oversized searches and cross-site requests",async()=>{
  const env = {};
  for (const [req,status] of [
    [new Request(base+"/discover",{method:"DELETE"}),405],
    [request("/search",{...film,include_known:true}),400],
    [request("/search",{...film,q:"x".repeat(5000)}),400],
    [request("/search",film,{origin:"https://bad.example"}),403],
  ]) assert.equal((await worker.fetch(req,env)).status,status);
  assert.equal((await worker.fetch(request("/search",film),{SEARCHES:{limit:async()=>({success:false})}})).status,429);
});

test("fixed upstream, no browser credentials or private health details",async()=>{
  const env={ORIGIN:{fetch:async(url,init)=>{
    assert.equal(url,"http://sourcescout-origin/health");
    assert(!init.headers.cookie);
    return Response.json({ok:true,database:{},reference_count:100});
  }}};
  const data=await (await worker.fetch(new Request(base+"/health",{headers:{cookie:"test"}}),env)).json();
  assert.deepEqual(data,{ok:true,mode:"live",revision:catalog.revision,public:true});
});
