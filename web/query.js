// Only short catalog aliases are eligible. Never submit arbitrary URL fragments.
export const catalogEntry = /^[a-zA-Z0-9_-]{1,32}\+$/;

// Shared by the browser and the Worker. Query expansion only uses reviewed
// equivalents in the same category. Related works belong in discovery instead.
export const repo = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;
export const compact = (s) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

const names = {
  media: [
    ["阿波罗 11 号", "Apollo 11"],
    ["星云", "Nebula"],
    ["极光", "Aurora Borealis"],
    ["地球升起", "Earthrise"],
    ["爵士乐", "Jazz"],
    ["火星探测车", "Mars rover"],
    ["海浪", "Ocean waves"],
    ["月球", "Moon"],
    ["大峡谷", "Grand Canyon"],
    ["黑白摄影", "Black and white photography"],
    ["太阳系", "Solar System"],
    ["城市夜景", "City lights"],
    ["日全食", "Solar eclipse"],
    ["自然纪录片", "Nature documentary"],
    ["海底世界", "Underwater"],
    ["野生动物", "Wildlife"],
  ],
  film: [
    ["现在就出发", "Natural High"],
    ["死神来了", "Final Destination"],
    ["西游记", "Journey to the West"],
    ["阿凡达", "Avatar"],
    ["三体", "Three-Body"],
    ["大明王朝1566", "Ming Dynasty 1566"],
    ["疯狂动物城", "Zootopia"],
    ["沙丘", "Dune"],
    ["宇宙探索编辑部", "Journey to the West (2021)"],
    ["漫长的季节", "The Long Season"],
    ["甄嬛传", "Empresses in the Palace"],
    ["星际穿越", "Interstellar", "星際穿越"],
    ["盗梦空间", "Inception", "盜夢空間"],
    ["千与千寻", "千與千尋", "Spirited Away"],
    ["哈尔的移动城堡", "Howl's Moving Castle"],
    ["流浪地球", "The Wandering Earth"],
    ["肖申克的救赎", "The Shawshank Redemption"],
    ["楚门的世界", "The Truman Show"],
    ["地球脉动", "Planet Earth"],
    ["指环王", "The Lord of the Rings", "魔戒"],
    ["机器人总动员", "WALL-E"],
    ["寻梦环游记", "Coco"],
    ["火星救援", "The Martian"],
    ["瘴气营地的青春性事与死亡", "Teenage Sex and Death at Camp Miasma"],
  ],
  book: [
    ["活着", "To Live"],
    ["百年孤独", "One Hundred Years of Solitude"],
    ["挪威的森林", "Norwegian Wood"],
    ["史记", "Records of the Grand Historian"],
    ["人类简史", "Sapiens"],
    ["追风筝的人", "The Kite Runner"],
    ["围城", "Fortress Besieged"],
    ["局外人", "The Stranger"],
    ["月亮与六便士", "The Moon and Sixpence"],
    ["呐喊", "Call to Arms"],
    ["乡土中国", "From the Soil"],
    ["平凡的世界", "Ordinary World"],
    ["苏菲的世界", "Sophie's World"],
    ["时间简史", "A Brief History of Time"],
    ["简·奥斯汀", "Jane Austen"],
    ["莎士比亚", "William Shakespeare"],
    ["狄更斯", "Charles Dickens"],
    ["红楼梦", "紅樓夢", "石头记", "Dream of the Red Chamber"],
    ["西游记", "西遊記", "Journey to the West"],
    ["三国演义", "三國演義", "Romance of the Three Kingdoms"],
    ["水浒传", "水滸傳", "Water Margin"],
    ["小王子", "The Little Prince"],
    ["傲慢与偏见", "Pride and Prejudice"],
    ["三体", "The Three-Body Problem"],
    ["动手学深度学习", "Dive into Deep Learning", "d2l"],
    ["海底两万里", "Twenty Thousand Leagues Under the Sea"],
    ["爱丽丝梦游仙境", "Alice's Adventures in Wonderland", "爱丽丝漫游奇境", "Alice in Wonderland"],
  ],
  software: [
    ["visual-studio-code", "VS Code", "Visual Studio Code", "microsoft/vscode"],
    ["obsproject/obs-studio", "OBS Studio", "obs"],
    ["firefox", "火狐浏览器"],
    ["docker-desktop", "Docker Desktop"],
    ["Arch Linux", "Arch"],
    ["Windows 11", "win11"],
    ["Windows 10", "win10"],
    ["Ubuntu", "乌班图"],
  ],
  paper: [
    ["Attention Is All You Need", "arXiv:1706.03762"],
    ["Deep Residual Learning for Image Recognition", "ResNet", "arXiv:1512.03385"],
    ["Denoising Diffusion Probabilistic Models", "DDPM", "arXiv:2006.11239"],
    ["Generative Adversarial Nets", "Generative Adversarial Networks", "GAN", "arXiv:1406.2661"],
    ["Adam: A Method for Stochastic Optimization", "arXiv:1412.6980"],
    ["Language Models are Few-Shot Learners", "GPT-3", "arXiv:2005.14165"],
    [
      "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
      "BERT",
      "arXiv:1810.04805",
    ],
    ["An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale", "ViT", "arXiv:2010.11929"],
    ["Auto-Encoding Variational Bayes", "VAE", "arXiv:1312.6114"],
    ["Playing Atari with Deep Reinforcement Learning", "arXiv:1312.5602"],
    ["Deep Learning", "10.1038/nature14539"],
    ["Scaling Laws for Neural Language Models", "arXiv:2001.08361"],
    [
      "Chain-of-Thought Prompting Elicits Reasoning in Large Language Models",
      "Chain-of-Thought Prompting",
      "arXiv:2201.11903",
    ],
    [
      "LoRA: Low-Rank Adaptation of Large Language Models",
      "Low-Rank Adaptation of Large Language Models",
      "LoRA",
      "arXiv:2106.09685",
    ],
    ["Learning Transferable Visual Models From Natural Language Supervision", "CLIP", "arXiv:2103.00020"],
    ["The Illustrated Transformer"],
    ["Segment Anything", "arXiv:2304.02643"],
    ["Neural Ordinary Differential Equations", "Neural ODE", "arXiv:1806.07366"],
  ],
  model: [
    ["Qwen", "通义千问", "千问"],
    ["DeepSeek", "深度求索"],
  ],
};
export const paperTitles = names.paper.map(([title]) => title);
const equivalents = new Map();
for (const [kind, groups] of Object.entries(names)) {
  for (const group of groups) for (const name of group) equivalents.set(kind + ":" + compact(name), group);
}
export const synonyms = (kind, text) => equivalents.get(kind + ":" + compact(text)) || [];

export function keywords(text) {
  const tokens =
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/(?<=\d)\.(?=\d)/g, "")
      .replace(/([\p{Script=Han}]+)/gu, " $1 ")
      .match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(tokens)];
}

// Accept ordinary names with a space between the family, version and size.
// A repository ID is kept intact, including the owner.
export function modelName(text) {
  const name = text
    .normalize("NFKC")
    .trim()
    .replace(/^(?:通义)?千问/, "Qwen")
    .replace(/^深度求索/, "DeepSeek")
    .replace(/^(qwen|llama|gemma|mistral)\s+(?=\d+(?:\.\d+)?(?:$|\s|-))/i, "$1")
    .replace(/\s+/g, "-");
  return /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(name) ? name : "";
}

// Identify pasted public identifiers locally. Never reuse a pasted host,
// query string, URL fragment, or credentials to make a provider request.
export function identifier(value) {
  let text = value.trim().normalize("NFKC");
  if (
    /^(?:www\.)?(?:arxiv\.org|doi\.org|dx\.doi\.org|github\.com|huggingface\.co|modelscope\.(?:cn|ai))\//i.test(
      text,
    )
  )
    text = "https://" + text;
  if (/^https?:\/\//i.test(text)) {
    let u;
    try {
      u = new URL(text);
    } catch {
      return;
    }
    if (u.username || u.password || u.port) return;
    const path = u.pathname.slice(1);
    const host = u.hostname.replace(/^www\./, "");
    if (host === "arxiv.org") {
      if (!/^(abs|pdf)\//i.test(path)) return;
      text = path.replace(/^(abs|pdf)\//i, "").replace(/\.pdf$/i, "");
    } else if (host === "doi.org" || host === "dx.doi.org") {
      text = path;
    } else {
      const kind =
        host === "github.com"
          ? "software"
          : ["huggingface.co", "modelscope.cn", "modelscope.ai"].includes(host)
            ? "model"
            : "";
      if (!kind) return;
      const name = host.startsWith("modelscope.") ? path.replace(/^models\//, "") : path;
      if (host === "huggingface.co" && /^(spaces|datasets|collections|docs)\//.test(name)) return;
      const id = name.match(/^([\w-][\w.-]*\/[\w-][\w.-]*)(?:\/|$)/)?.[1];
      if (id) return { kind, type: "repo", q: id.replace(/\.git$/i, "") };
      return;
    }
  }
  const preprint = text.match(
    /^(?:arxiv:\s*|(?:doi:\s*)?10\.48550\/arxiv\.)?(\d{4}\.\d{4,5}(?:v[1-9]\d*)?)$/i,
  );
  if (preprint && /^(0[1-9]|1[0-2])$/.test(preprint[1].slice(2, 4)))
    return { kind: "paper", type: "arxiv", q: preprint[1].toLowerCase() };
  const doi = text.match(/^(?:doi:\s*)?(10\.\d{4,9}\/[-._;()/:a-z0-9]+)$/i);
  if (doi) return { kind: "paper", type: "doi", q: doi[1] };
  const isbn = text
    .replace(/^isbn(?:-1[03])?:?\s*/i, "")
    .replace(/[\s-]/g, "")
    .toUpperCase();
  if (/^(?:97[89]\d{10}|\d{9}[\dX])$/.test(isbn)) {
    const long = isbn.length === 13;
    const sum = [...isbn].reduce(
      (s, c, i) => s + (c === "X" ? 10 : +c) * (long ? (i % 2 ? 3 : 1) : 10 - i),
      0,
    );
    if (!(sum % (long ? 10 : 11))) return { kind: "book", type: "isbn", q: isbn };
  }
}
