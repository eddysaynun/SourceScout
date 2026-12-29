// Fixed, hand-graded retrieval examples, not production traffic. Score both
// algorithms against the same pools of titles and mock availability states.
// 3 = intended result, 2 = useful alternative, 1 = related, 0 = irrelevant.
// Use node scripts/benchmark_relevance.js --details to inspect every miss.
import { matchesTitle, ranked } from "../cloudflare/relevance.js";

const cases = [
  [
    "film",
    "星际穿越",
    [
      ["星际穿越 制作特辑", 1],
      ["星际穿越", 3],
      ["Interstellar (2014)", 2],
      ["星际迷航", 0],
    ],
  ],
  [
    "film",
    "流浪地球",
    [
      ["流浪地球", 3, "file_match"],
      ["流浪地球 2", 2],
      ["流浪地球", 0, "expired"],
    ],
  ],
  [
    "film",
    "Planet Earth 4K",
    [
      ["Planet Earth 1080p", 0],
      ["地球脉动 2160p", 3],
      ["Planet Earth II 4K", 2],
    ],
  ],
  [
    "film",
    "千與千尋",
    [
      ["千与千寻", 3],
      ["Spirited Away", 3],
      ["千与千寻 幕后花絮", 1],
    ],
  ],
  [
    "film",
    "Dune 2021",
    [
      ["Dune 1984", 0],
      ["Dune Part Two 2024", 0],
      ["沙丘 IMAX 2021", 3],
      ["Dune 2021 interview", 1],
    ],
  ],
  [
    "film",
    "Interstellar HEVC",
    [
      ["Interstellar 1080p x265", 3],
      ["Interstellar AVC", 0],
      ["星际穿越 4K HEVC", 3],
    ],
  ],
  [
    "film",
    "The Matrix",
    [
      ["The Matrix Reloaded", 2],
      ["The Matrix", 3],
      ["The Matrix trailer", 1],
    ],
  ],
  [
    "film",
    "大明王朝1566",
    [
      ["大明王朝1566", 0, "missing"],
      ["大明王朝1566", 3, "file_match"],
      ["王朝", 0],
    ],
  ],
  [
    "book",
    "红楼梦",
    [
      ["红楼梦研究", 1],
      ["紅樓夢", 3],
      ["红楼梦", 3],
      ["三国演义", 0],
    ],
  ],
  [
    "book",
    "The Little Prince",
    [
      ["The Little Prince", 3],
      ["小王子", 3],
      ["Le Petit Prince", 3],
    ],
  ],
  [
    "book",
    "Pride Prejudice",
    [
      ["Pride and Prejudice", 3],
      ["Pride and Prejudice study guide", 1],
      ["Prejudice", 0],
    ],
  ],
  [
    "book",
    "水浒传",
    [
      ["Water Margin", 3],
      ["水滸傳", 3],
      ["水浒传人物小传", 1],
    ],
  ],
  [
    "book",
    "活着",
    [
      ["活着", 3],
      ["To Live", 3],
      ["To Live and Die", 0],
    ],
  ],
  [
    "software",
    "Firefox",
    [
      ["Firefox Developer Edition", 2],
      ["firefox", 3],
      ["firefox-beta", 2],
      ["Flame", 0],
    ],
  ],
  [
    "software",
    "OBS Studio",
    [
      ["OBS Studio", 3],
      ["obsproject/obs-studio", 3],
      ["OBS Studio theme pack", 1],
    ],
  ],
  [
    "software",
    "VS Code arm64",
    [
      ["VSCodium-x64.exe", 0],
      ["visual-studio-code-darwin-aarch64.dmg", 3],
      ["VS Code x86_64", 0],
    ],
  ],
  [
    "software",
    "Blender Windows",
    [
      ["Blender 4.3 win64.msi", 3],
      ["blender-macos.dmg", 0],
      ["blender-windows.zip", 3],
    ],
  ],
  [
    "software",
    "Python 3.12",
    [
      ["Python 3.12.0", 3],
      ["Python 3.1.2", 0],
      ["Python 3.12 documentation", 2],
    ],
  ],
  [
    "paper",
    "Attention Is All You Need",
    [
      ["Attention Is All You Need revisited", 1],
      ["Attention Is All You Need", 3],
      ["Attention is not all you need", 0],
    ],
  ],
  [
    "paper",
    "residual learning recognition",
    [
      ["Deep Residual Learning for Image Recognition", 3],
      ["Learning Recognition", 0],
    ],
  ],
  [
    "paper",
    "LoRA",
    [
      ["Flora of North America", 0],
      ["LoRA: Low-Rank Adaptation of Large Language Models", 3],
      ["LoRA fine tuning", 2],
    ],
  ],
  [
    "paper",
    "ResNet",
    [
      ["Deep Residual Learning for Image Recognition", 3],
      ["ResNet in practice", 2],
      ["Research network", 0],
    ],
  ],
  [
    "model",
    "Qwen2.5-7B",
    [
      ["Qwen/Qwen2.5-7B", 3],
      ["Qwen/Qwen2.5-7B-Instruct", 3],
      ["Qwen-2.5-17B", 0],
    ],
  ],
  [
    "model",
    "Qwen 7B",
    [
      ["Qwen-17B", 0],
      ["Qwen-0.7B", 0],
      ["Qwen2.5-7B-Instruct", 3],
      ["Qwen-7B", 3],
    ],
  ],
  [
    "model",
    "千问 3.5 7B",
    [
      ["Qwen3.5-7B", 3],
      ["Qwen3.5-17B", 0],
      ["Qwen3.0-7B", 0],
    ],
  ],
  [
    "model",
    "BGE M3",
    [
      ["BAAI/bge-m3", 3],
      ["BAAI/bge-small-en", 0],
      ["BAAI/bge-m3-v1.5", 2],
    ],
  ],
  [
    "model",
    "whisper large v3",
    [
      ["openai/whisper-large-v3", 3],
      ["openai/whisper-large-v2", 0],
      ["whisper-large-v3-turbo", 2],
    ],
  ],
  [
    "media",
    "极光",
    [
      ["Aurora Borealis", 3],
      ["极光", 3],
      ["Aurora Borealis from orbit", 3],
    ],
  ],
  [
    "media",
    "Apollo 11",
    [
      ["Apollo 11 crew", 3],
      ["Apollo 12", 0],
      ["Apollo 11", 3],
      ["Apollo 110", 0],
    ],
  ],
  [
    "media",
    "Mars rover",
    [
      ["Mars rover", 3],
      ["Mars Perseverance rover", 3],
      ["Mars probe", 1],
    ],
  ],
];

// Reproduce the old title matching and evidence/quality sort at efe0ecd.
// All examples use equal source weights. Break ties by input order.
const oldNorm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function oldScore(v) {
  if (["file_match", "bytes", "manifest", "readable"].includes(v.state)) return 300;
  if (v.state === "listed") return 150;
  return ["expired", "blocked", "missing"].includes(v.state) ? -200 : 0;
}
const old = (q, pool) =>
  pool.filter((v) => oldNorm(v.title).includes(oldNorm(q.q))).sort((a, b) => oldScore(b) - oldScore(a));
const current = (q, pool) =>
  ranked(
    q,
    pool.filter((v) => matchesTitle(q, v.title)),
  );

function dcg(rows) {
  return rows.slice(0, 5).reduce((sum, v, i) => sum + (2 ** v.grade - 1) / Math.log2(i + 2), 0);
}
function evaluate(search) {
  const metrics = { Hit3: 0, MRR5: 0, nDCG5: 0, returned: 0, irrelevant: 0 };
  for (const [kind, text, entries] of cases) {
    const pool = entries.map(([title, grade, state = "metadata"], i) => ({
      title,
      grade,
      state,
      url: "https://example.org/" + i,
      type: "catalog",
      sources: ["one"],
    }));
    const results = search({ kind, q: text, aliases: [] }, pool);
    const i = results.slice(0, 5).findIndex((v) => v.grade === 3);
    metrics.Hit3 += Number(i >= 0 && i < 3);
    metrics.MRR5 += i >= 0 ? 1 / (i + 1) : 0;
    metrics.nDCG5 += dcg(results) / dcg([...pool].sort((a, b) => b.grade - a.grade));
    metrics.returned += results.length;
    metrics.irrelevant += results.filter((v) => v.grade === 0).length;
    if (process.argv.includes("--details") && (i !== 0 || results.some((v) => !v.grade)))
      console.log(
        search.name,
        text,
        results.map((v) => [v.title, v.grade]),
      );
  }
  const round = (n) => Number((n / cases.length).toFixed(3));
  return { ...metrics, Hit3: round(metrics.Hit3), MRR5: round(metrics.MRR5), nDCG5: round(metrics.nDCG5) };
}
console.log({ cases: cases.length, old: evaluate(old), current: evaluate(current) });
