import { picks } from "./picks.js";
import { compact, synonyms, keywords } from "./query.js";
import { titleFor } from "./suggest.js";

// Curated concepts connect different media without confusing a related work
// with an alias. Match whole concepts against normalized title variants.
const concepts = {
  太空探索:
    /星际穿越|太空|火星|三体|星球|宇宙|沙丘|时间简史|天文|航天|银河|流浪地球|地球脉动|黑洞|星际|阿波罗|星云|地球升起|月球|太阳系|日全食|spaceflight|apollo|moon|nasa|nebula|mars/,
  自然风光: /极光|海浪|大峡谷|海底|地球脉动|海洋|自然|纪录片|野生动物|wildlife|ocean|nature/,
  户外旅行: /现在就出发|旅行|户外|露营|徒步|大峡谷|极光|城市夜景|travel|camping|hiking/,
  科幻: /星际|三体|流浪地球|阿凡达|火星|科幻|沙丘|机器人|盗梦|海底两万里|星球|银河|黑客帝国|未来/,
  奇幻冒险:
    /魔戒|指环王|西游记|哈利波特|奇幻|阿凡达|千与千寻|哈尔|少年派|海底两万里|小王子|冒险|爱丽丝梦游仙境/,
  动画: /千与千寻|哈尔|机器人总动员|疯狂动物城|寻梦环游记|动画|动漫|宫崎骏|龙猫|哪吒/,
  悬疑: /悬疑|盗梦空间|漫长的季节|推理|死神来了|楚门的世界|肖申克|福尔摩斯|侦探|黑镜/,
  惊悚: /惊悚|恐怖|死神来了|瘴气营地|黑镜|horror|thriller/,
  剧情: /活着|平凡的世界|肖申克|楚门的世界|漫长的季节|甄嬛|大明王朝|剧情|追风筝|三体/,
  历史人文: /史记|大明王朝|红楼梦|三国|水浒|甄嬛|乡土中国|人类简史|西游记|历史|纪录片|地球脉动|人文/,
  文学: /红楼梦|活着|百年孤独|挪威的森林|苏菲的世界|小王子|傲慢与偏见|月亮与六便士|围城|局外人|平凡的世界|追风筝|呐喊|文学|novel|austen|爱丽丝梦游仙境/,
  影像创作:
    /obsstudio|blender|vlc|krita|inkscape|gimp|handbrake|iina|audacity|剪辑|录屏|视频|图像|摄影|夜景|街拍|绘画|adobe|ffmpeg|photography/,
  音乐与音频: /爵士乐|寻梦环游记|音乐|音频|录音|播客|混音|jazz|music|audio|podcast|audacity|ffmpeg/,
  开发工具:
    /visualstudiocode|iterm|docker|orbstack|git|wireshark|terminal|python|javascript|vscode|开发|编程|编辑器|vim/,
  阅读写作: /zotero|calibre|obsidian|notion|libreoffice|sublimetext|写作|笔记|读书|阅读|office|文献/,
  系统工具:
    /macos|linux|ubuntu|windows|raycast|orbstack|firefox|bravebrowser|iterm|wireshark|rocky|fedora|debian|suse|freebsd|操作系统|浏览器/,
  机器学习:
    /深度学习|机器学习|neural|deeplearning|adamamethod|learning|transformer|attention|bert|lora|qwen|deepseek|gemma|llama|generative|diffusion|mistral|bge|whisper|clip/,
  语言模型:
    /语言模型|大模型|transformer|attention|llm|bert|qwen|deepseek|gemma|llama|mistral|gpt|languagemodel|flant5|bartlarge|chainofthought|lora/,
  计算机视觉:
    /图像|视觉|vision|image|segmentanything|generativeadversarial|diffusion|clip|residuallearning|autoencoding|blender|识别/,
  语音识别: /whisper|语音|音频|speech|audacity|录音|字幕|转写/,
  向量检索: /embedding|minilm|bge|检索|向量|bert|sentence|rerank|搜索引擎|clip/,
};
export const interests = Object.keys(concepts);
export function tagsFor(kind, title) {
  const text = [title, ...synonyms(kind, title)]
    .map(compact)
    .join(" ")
    .replace(/(?:通义)?千问/g, "qwen")
    .replaceAll("深度求索", "deepseek");
  return interests.filter((tag) => concepts[tag].test(text));
}
const keyOf = (v) => {
  const title = titleFor(v.kind, v.title);
  return v.kind + ":" + compact(synonyms(v.kind, title)[0] || title);
};
const overlap = (a, b) => a.filter((t) => b.includes(t)).length;
const category = (type) => (type === "systems" ? "software" : type);
const seeds = Object.entries(picks).flatMap(([type, titles]) =>
  titles.map((title, order) => candidate({ title, kind: category(type), type, order })),
);
function candidate(v) {
  return { ...v, key: keyOf(v), tags: tagsFor(v.kind, v.title) };
}

// Only finite concept weights and IDs from the built-in shelf are retained.
// A free-form query, URL or library item is never saved to the profile.
export function profile(preferences = [], adaptive = true) {
  const weights = new Map(),
    visited = new Set();
  return {
    preferences,
    adaptive,
    weights,
    visited,
    learn(kind, text, strength = 1) {
      if (!adaptive) return;
      const tags = tagsFor(kind, text);
      for (const [tag, w] of weights) weights.set(tag, w * 0.82);
      for (const t of tags) weights.set(t, Math.min(4, (weights.get(t) || 0) + strength));
      const key = keyOf({ kind, title: text });
      if (seeds.some((s) => s.key === key)) visited.add(key);
    },
  };
}

function candidates(home, allowDynamic) {
  const byKey = new Map(seeds.map((s) => [s.key, { ...s }]));
  for (const field of ["trending", "ready"]) {
    for (const v of home?.[field] || []) {
      if (!Object.hasOwn(picks, v.kind) || !v.title || v.title.length > 100) continue;
      const key = keyOf(v);
      if (!byKey.has(key) && allowDynamic)
        byKey.set(key, candidate({ title: v.title, kind: v.kind, type: v.kind, order: 50 }));
      const row = byKey.get(key);
      if (row) {
        row[field] = field === "ready" ? 1 : Math.min(1, Math.log2(1 + (v.count || 1)) / 5);
        if (field === "ready" && row.order === 50) row.channel = v.channel;
      }
    }
  }
  return [...byKey.values()];
}

// Diversify with maximal marginal relevance. Choose one unseen batch at a
// time, then reset the exposure set only after exhausting the candidate pool.
function diverse(pool, count, crossCategory) {
  const out = [];
  while (out.length < count && pool.length) {
    let best = -Infinity,
      choice = 0;
    for (const [i, v] of pool.entries()) {
      let similarity = 0;
      for (const prev of out) {
        const common = overlap(prev.tags, v.tags);
        const jaccard = common / (prev.tags.length + v.tags.length - common || 1);
        const same = crossCategory && prev.kind === v.kind ? 1.5 : 0;
        similarity = Math.max(similarity, 2.4 * jaccard + same);
      }
      if (v.score - similarity > best) {
        best = v.score - similarity;
        choice = i;
      }
    }
    out.push(pool.splice(choice, 1)[0]);
  }
  return out;
}

export function recommend(type, state, home, page = 0) {
  const count = ["model", "paper"].includes(type) ? 6 : 8;
  const explicit = state.preferences;
  const seen = state.weights;
  const relevant = (t) => (explicit.includes(t) ? 3 : 0) + (seen.get(t) || 0);
  const seedsHere = seeds.filter((s) => s.type === type);
  // A visitor already sees these links in the two adjacent lists. Group
  // translated aliases and keep editorial rotation complete across pages.
  const visible = (rows, n) => (rows || []).filter((v) => v.kind === category(type) && v.title).slice(0, n);
  const elsewhere = new Set([...visible(home?.trending, 6), ...visible(home?.ready, 5)].map(keyOf));
  // Keep the editorial rotation stable for first-time visitors and categories
  // unrelated to their current interests.
  if (!seedsHere.some((v) => v.tags.some((t) => relevant(t) > 0.1))) {
    if (elsewhere.size) seedsHere.sort((a, b) => Number(elsewhere.has(a.key)) - Number(elsewhere.has(b.key)));
    const start = (page * count) % seedsHere.length;
    return Array.from(
      { length: Math.min(count, seedsHere.length) },
      (_, i) => seedsHere[(start + i) % seedsHere.length],
    );
  }
  const pool = candidates(home, true).filter(
    (s) => s.type === type && (s.order < 50 || s.tags.some(relevant)),
  );
  for (const v of pool) {
    const tags = v.tags.filter((t) => relevant(t) > 0.1).sort((a, b) => relevant(b) - relevant(a));
    const affinity = tags.reduce((n, tag, i) => n + relevant(tag) / (i + 1), 0);
    v.score =
      2.4 * affinity +
      (v.trending || 0) +
      (v.ready || 0) * 1.2 +
      0.9 / (1 + v.order / 8) -
      (elsewhere.has(v.key) ? 3 : 0) -
      (state.visited.has(v.key) ? 8 : 0);
    v.reason = tags[0];
  }
  const offset = page % Math.ceil(pool.length / count);
  const earlier = [];
  for (let i = 0; i < offset; i++) earlier.push(...diverse(pool, count, false));
  const selected = diverse(pool, count, false);
  return selected.concat(earlier.slice(0, count - selected.length));
}

export function related(kind, text, home, limit = 4) {
  const tags = tagsFor(kind, text),
    key = compact(text);
  const exclude = new Set([key, ...synonyms(kind, text).map(compact)]);
  if (key.length < 2) return [];
  const words = keywords(text).filter((t) => t.length >= 4);
  const pool = [];
  for (const v of candidates(home, false)) {
    const name = compact(v.title);
    if (exclude.has(name) && v.kind === kind) continue;
    const common = v.tags.filter((t) => tags.includes(t));
    const shared = words.filter((t) => name.includes(t)).length;
    if (!common.length && !shared && name !== key) continue;
    v.score =
      (name === key ? 12 : 0) +
      3 * common.length +
      shared * 2 +
      (v.kind === kind ? 0.8 : 0) +
      (v.ready || 0) +
      (v.trending || 0) -
      v.order / 50;
    v.reason = name === key ? "同名" : common[0];
    pool.push(v);
  }
  pool.sort((a, b) => b.score - a.score);
  const unique = new Map();
  for (const v of pool) {
    const title = compact(v.title);
    if (!unique.has(title)) unique.set(title, v);
  }
  return diverse([...unique.values()], limit, true);
}
