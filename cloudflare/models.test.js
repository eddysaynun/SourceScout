import test from "node:test";
import assert from "node:assert/strict";
import { official } from "./providers.js";
import { fileCheck } from "./checks.js";

const q = { kind: "model", q: "Example/Family3.5", aliases: [] };
const scope = () => official(q).modelscope();
test("ModelScope uses anonymous GET and filters returned IDs before reading the public weight manifest", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = new URL(url);
    calls.push(u);
    assert.equal(init.method || "GET", "GET");
    assert.equal(init.redirect, "manual");
    assert.equal(init.body, undefined);
    assert.equal(new Headers(init.headers).has("Authorization"), false);
    if (u.pathname.endsWith("/models"))
      return Response.json({
        success: true,
        data: {
          models: [
            { id: "Example/Family3.5-9B" },
            { id: "Example/Family3.5-Hidden", private: true },
            { id: "Example/Family3.5-Restricted", gated: true },
            { id: "Other/Family3.5" },
            { id: "Example/Family4" },
            { id: "Example/Family3.5/bad" },
          ],
        },
      });
    return Response.json({
      Data: {
        Files: [
          { Name: "config.json", Size: 500 },
          { Name: "weights.safetensors", Size: 380 },
          { Name: "more.gguf", Size: 220 },
          { Name: "empty.gguf", Size: 0 },
          { Name: "dir.gguf", Size: 68, Type: "tree" },
        ],
      },
    });
  });
  const results = await scope();
  assert.equal(results.length, 1);
  assert.equal(results[0].url, "https://modelscope.cn/models/Example/Family3.5-9B");
  assert.equal(calls[0].pathname, "/openapi/v1/models");
  assert.equal(calls[0].searchParams.get("owner"), "Example");
  assert.equal(calls[0].searchParams.get("search"), "Family3.5");
  const manifest = await fileCheck(results[0]);
  assert.equal(calls[1].pathname, "/api/v1/models/Example/Family3.5-9B/repo/files");
  assert.equal(manifest.state, "manifest");
  assert.equal(manifest.size_bytes, 600);
  assert.equal(manifest.files.length, 2);
});
test("ModelScope falls back once on service failure and respects HTTP 429", async (t) => {
  const hosts = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    hosts.push(new URL(url).host);
    if (hosts.length === 1) return new Response("", { status: 503 });
    if (hosts.length === 2) return Response.json({ success: true, data: { models: [] } });
    return new Response("", { status: 429 });
  });
  assert.deepEqual(await scope(), []);
  assert.deepEqual(hosts, ["www.modelscope.ai", "www.modelscope.cn"]);
  await assert.rejects(scope, /HTTP 429/);
  assert.equal(hosts.length, 3);
});
