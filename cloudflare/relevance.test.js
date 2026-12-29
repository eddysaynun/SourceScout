import test from "node:test";
import assert from "node:assert/strict";
import { database, sqlite } from "./test-db.js";
import { norm, item } from "./common.js";
import { identifier, modelName } from "../web/query.js";
import { attributes } from "../web/attributes.js";
import { matchesTitle, plan, ranked } from "./relevance.js";
import { catalogItems, indexed, queries } from "./index.js";
import { classify } from "./checks.js";
import { saveResources } from "./feeds.js";
import { official } from "./providers.js";
import { search } from "./native.js";
import worker from "./worker.js";

const query = (kind, q, options) => ({ kind, q, aliases: [], channels: ["quark"], ...options });
const entry = (title, n, source = "demo", state = "link", type = "quark") => ({
  ...item(title, "https://pan.quark.cn/s/sample" + n, type, state),
  sources: [source],
});
const line = (v) => [norm(v.title), v.title, v.url, v.type, v.sources[0]].join("\t");

test("recognizes public IDs locally, discards tracking fields, checks both ISBN checksums", () => {
  for (const [raw, kind, type, q] of [
    [
      "https://github.com/obsproject/obs-studio.git?ref=abc#private",
      "software",
      "repo",
      "obsproject/obs-studio",
    ],
    ["https://huggingface.co/Qwen/Qwen3-8B/tree/main", "model", "repo", "Qwen/Qwen3-8B"],
    ["https://modelscope.cn/models/A/B/files?name=gguf", "model", "repo", "A/B"],
    ["https://arxiv.org/pdf/1706.03762v7.pdf", "paper", "arxiv", "1706.03762v7"],
    ["10.48550/arXiv.1706.03762", "paper", "arxiv", "1706.03762"],
    ["https://doi.org/10.1000/182?a=b", "paper", "doi", "10.1000/182"],
    ["ISBN-13: 978-0-14-143951-8", "book", "isbn", "9780141439518"],
    ["0-8044-2957-X", "book", "isbn", "080442957X"],
  ])
    assert.deepEqual(identifier(raw), { kind, type, q });
  for (const text of [
    "9780141439517",
    "0804429570",
    "arxiv:2313.1456",
    "https://user@github.com/d/e",
    "https://github.com.invalid/d/e",
    "https://huggingface.co/datasets/demo/x",
    "https://example.com/books/9780141439518",
  ])
    assert.equal(identifier(text), undefined, text);
});

test("versions, units, platforms and bilingual phrases must refer to the same edition", () => {
  for (const [kind, text, yes, no] of [
    ["film", "星际穿越 4K", ["Interstellar 2014 2160p", "星際穿越 UHD 4K"], ["星际穿越 1080p", "4K"]],
    ["film", "星际穿越 2014", ["Interstellar (2014)"], ["Interstellar (2024)"]],
    ["model", "Qwen 7B", ["Qwen2.5-7B", "Qwen/Qwen-7B-Q4_K_M"], ["Qwen-17B", "Qwen2.5-0.7B"]],
    ["model", "千问 3.5 7B", ["Qwen/Qwen3.5-7B"], ["Qwen3.0-5B", "Qwen3.5-17B"]],
    ["model", "Qwen 3.5", ["Qwen/Qwen3.5-9B"], ["Qwen-35B", "Qwen-13.5"]],
    ["software", "Blender ARM64", ["blender-darwin-aarch64.dmg"], ["Blender-x86_64"]],
    ["software", "VS Code macOS", ["Visual Studio Code.dmg"], ["VS Code.exe"]],
    ["book", "紅樓夢", ["石头记", "红楼梦 上册"], ["西游记"]],
    ["paper", "attention need", ["Attention Is All You Need"], ["In Need of Learning"]],
  ]) {
    const q = query(kind, text);
    for (const title of yes) assert.ok(matchesTitle(q, title), text + " → " + title);
    for (const title of no) assert.ok(!matchesTitle(q, title), text + " ⇏ " + title);
  }
  assert.equal(modelName("通义千问 2.5 7B"), "Qwen2.5-7B");
  assert.equal(modelName("https://example.org"), "");
  assert.deepEqual(attributes("film", "Movie 2020 2160p HDR10+ x265"), {
    分辨率: "4K",
    编码: "HEVC",
    画面: "HDR10+",
    年份: "2020",
  });
});

test("expansion never turns an unrelated file into a verified hit", () => {
  const q = query("film", "星际穿越");
  const checked = (name) => classify(q, { state: "listed", files: [{ name }] }).state;
  assert.ok(matchesTitle(q, "Interstellar"));
  assert.equal(checked("Interstellar.mkv"), "listed");
  assert.equal(checked("星际穿越.txt"), "listed");
  assert.equal(checked("星际穿越.mkv"), "file_match");
});

test(
  "fragmented terms match through FTS and scan, without crossing catalog rows",
  { skip: !sqlite },
  async () => {
    const db = database();
    const rows = ["Interstellar 2014 2160P", "星际穿越高清 4K", "星际穿越", "另一部 4K"].map((s, i) =>
      entry(s, i),
    );
    const request = query("film", "星际穿越 4k");
    await saveResources(db, "film", rows);
    const titles = (rows) => rows.map((r) => r.title).sort();
    assert.deepEqual(titles(await indexed(db, request)), titles(rows.slice(0, 2)));
    await db.prepare("DELETE FROM resources").run();
    const content = rows.map(line).join("\n");
    await db.prepare("INSERT INTO catalogs VALUES('demo','film',0,?,0)").bind(content).run();
    assert.deepEqual(titles(await indexed(db, request)), titles(rows.slice(0, 2)));
    assert.deepEqual(titles(catalogItems(request, [{ content }], 10)), titles(rows.slice(0, 2)));
    assert.deepEqual(titles(await indexed(db, query("film", "星际 4k"))), [rows[1].title]);
    const max = {
      ...request,
      aliases: Array.from({ length: 5 }, (_, i) => "ab cd ef gh ij kl mn " + (90 + i)),
    };
    assert.ok(plan(max).length <= 10);
    assert.ok(queries(max).every(([, params]) => params.length <= 100));
    assert.deepEqual(titles(await indexed(db, max)), titles(rows.slice(0, 2)));
  },
);

test("lexical precision, verified tier and diversity all affect ranking", () => {
  const q = query("film", "星际穿越");
  const rows = [
    entry("星际穿越 影评", 1, "strong"),
    entry("Interstellar", 2),
    entry("星际穿越", 3),
    entry("星际穿越", 4),
    entry("星际穿越", 5, "strong", "expired"),
    entry("4K 星际穿越", 6, "other", "file_match"),
  ];
  const result = ranked(q, rows, { strong: { score: 100 } });
  assert.deepEqual(
    result.slice(0, 3).map((v) => v.url),
    [rows[5].url, rows[2].url, rows[1].url],
  );
  assert.equal(result[2].matched_by, "alias");
  assert.equal(result.at(-1).state, "expired");
  assert.equal(new Set(result.map((v) => v.url)).size, rows.length);
  const gaps = ranked(query("paper", "attention need"), [entry("Attention Is All You Need", 1)]);
  assert.equal(gaps[0].matched_by, "terms");
  assert.equal(rows[1].matched_by, undefined);
});

test(
  "cache and status preserve the cold order without a new upstream request",
  { skip: !sqlite },
  async (t) => {
    const DB = database(),
      ctx = { waitUntil() {} };
    const request = query("film", "星际穿越");
    const rows = ["星际穿越 4K", "星际穿越", "Interstellar", "星际穿越"].map((s, i) => entry(s, i));
    await saveResources(DB, "film", rows);
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return new Response("");
    });
    const run = (status) => search({ DB }, ctx, request, status);
    const first = await run(false),
      n = calls;
    assert.equal(first.cached, false);
    for (const next of [await run(false), await run(true)]) {
      assert.equal(next.cached, true);
      assert.deepEqual(next.items, first.items);
      assert.equal(calls, n);
    }
  },
);

test("identifier providers validate metadata and keep the correct edition", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    if (url.includes("openlibrary.org"))
      return Response.json({ "ISBN:9780141439518": { key: "/books/OL123M", title: "Pride and Prejudice" } });
    if (url.includes("api.crossref.org"))
      return Response.json({ message: { title: ["Example paper"], DOI: "10.1000/182" } });
    if (url.includes("huggingface.co"))
      return Response.json([
        { id: "Qwen/Qwen-17B" },
        { id: "Qwen/Qwen2.5-7B" },
        { id: "Qwen/Qwen-7B", private: true },
        { id: "test/Other" },
      ]);
    if (url.endsWith("/releases/latest")) return new Response("", { status: 404 });
    return Response.json({ full_name: "owner/example" });
  });
  const books = await official(query("book", "9780141439518")).openlibrary();
  assert.equal(books[0].url, "https://openlibrary.org/books/OL123M");
  assert.equal(books[0].id_match, true);
  const doi = (text) => official(query("paper", text)).doi();
  assert.equal((await doi("10.1000/182"))[0].url, "https://doi.org/10.1000/182");
  assert.deepEqual(await doi("10.1000/183"), []);
  const models = await official(query("model", "千问 7B")).huggingface();
  assert.deepEqual(
    models.map((v) => v.title),
    ["Qwen/Qwen2.5-7B"],
  );
  assert.equal(new URL(calls.at(-1)).searchParams.get("search"), "Qwen");
  const projects = await official(query("software", "owner/example")).github();
  assert.equal(projects[0].url, "https://github.com/owner/example");
});

test("API accepts known public identifiers, rejects unknown web URLs and drops query strings", async () => {
  const request = (q) =>
    worker.fetch(
      new Request("https://example.org/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "paper", q }),
      }),
      {},
    );
  const response = await request("https://arxiv.org/abs/1706.03762?ref=private");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).query.q, "1706.03762");
  for (const text of ["https://github.com/owner/repo", "https://test.example.org/abs/1706.03762"])
    assert.equal((await request(text)).status, 400);
});

test("short names, numbers, complete titles and related clips are distinct", () => {
  for (const [kind, title, other] of [
    ["media", "Apollo 11", "Apollo 110"],
    ["film", "Mission 42", "Mission 142"],
    ["paper", "LoRA", "Flora of the Americas"],
    ["paper", "Attention Is All You Need", "Attention is not all you need"],
  ])
    assert.equal(matchesTitle(query(kind, title), other), false);
  assert.equal(matchesTitle(query("paper", "LoRA"), "QLoRA: Efficient Finetuning"), true);
  const film = query("film", "Dune 2021");
  assert.equal(ranked(film, [entry("Dune 2021 trailer", 1), entry("沙丘 2021", 2)])[0].title, "沙丘 2021");
  const repo = query("model", "Example large v1");
  assert.equal(
    ranked(repo, [entry("example-large-v1-turbo", 3), entry("org/example-large-v1", 4)])[0].title,
    "org/example-large-v1",
  );
});

test("short software tokens cannot match an unrelated name or owner", () => {
  for (const [text, good, bad] of [
    ["gh", ["cli/gh", "gh 2.80", "gh@beta"], ["Ghostty", "light", "Night Shift", "loghost"]],
    ["git", ["git/git", "Git LFS", "Git-2.4.dmg"], ["digital", "gitbook", "digit"]],
    [
      "OBS",
      ["OBS 33", "obs@beta OBS", "OBSStudio", "obsproject/obs-studio"],
      ["Obsidian", "jobs", "lobster"],
    ],
    [
      "obsproject/obs-studio",
      ["OBSProject/OBS-Studio", "obs OBS", "obs-studio"],
      ["clone/obs-studio", "obsidian"],
    ],
    ["VS Code", ["microsoft/vscode", "Visual Studio Code"], ["Microsoft Visual Studio"]],
  ]) {
    const q = query("software", text);
    for (const title of good) assert.ok(matchesTitle(q, title), text + " → " + title);
    for (const title of bad) assert.ok(!matchesTitle(q, title), text + " ⇏ " + title);
  }
  const rows = ["Obsidian", "obs Studio", "OBS 33", "obsidian@beta"].map((v, i) => entry(v, i));
  const q = query("software", "obsproject/obs-studio", { aliases: ["obs"] });
  assert.deepEqual(
    catalogItems(q, [{ content: rows.map(line).join("\n") }], 8).map((v) => v.title),
    ["obs Studio", "OBS 33"],
  );
});

test("exact author queries prefer their books to eponymous biographies", () => {
  for (const text of ["Jane Austen", "简·奥斯汀", "Austen Jane"]) {
    const rankedBooks = ranked(query("book", text), [
      { ...entry("Jane Austen", 1), author: "Another Author" },
      { ...entry("Persuasion", 2), author: "Jane Austen" },
    ]);
    assert.equal(rankedBooks[0].title, "Persuasion");
    assert.equal(rankedBooks[0].matched_by, "author");
  }
});

test("exact paper IDs never fan out into unrelated editions with the same title", () => {
  assert.deepEqual(
    plan(query("paper", "1706.03762v7")).map((v) => v.text),
    ["1706.03762v7"],
  );
  assert.deepEqual(
    plan(query("paper", "10.1038/nature14539")).map((v) => v.text),
    ["10.1038/nature14539"],
  );
  const q = query("paper", "LoRA");
  const list = ranked(q, [
    entry("Lora", 1, "crossref", "metadata", "catalog"),
    entry("LoRA: Low-Rank Adaptation of Large Language Models", 2, "arxiv", "metadata", "pdf"),
  ]);
  assert.equal(list[0].type, "pdf");
});
