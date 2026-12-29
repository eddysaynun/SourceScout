// Shared with the Worker so single searches can only surface these public titles.
export const picks = {
  film: [
    "星际穿越", "现在就出发", "流浪地球", "死神来了", "西游记", "指环王", "哈尔的移动城堡", "盗梦空间",
    "肖申克的救赎", "千与千寻", "阿凡达", "三体", "楚门的世界", "大明王朝1566", "疯狂动物城", "火星救援",
    "瘴气营地的青春性事与死亡", "沙丘", "宇宙探索编辑部", "寻梦环游记", "机器人总动员", "漫长的季节", "甄嬛传", "地球脉动",
  ],
  book: [
    "动手学深度学习", "红楼梦", "三体", "活着", "百年孤独", "挪威的森林", "西游记", "史记",
    "水浒传", "三国演义", "小王子", "傲慢与偏见", "人类简史", "追风筝的人", "围城", "局外人",
    "月亮与六便士", "呐喊", "乡土中国", "平凡的世界", "苏菲的世界", "海底两万里", "时间简史", "Pride and Prejudice",
  ],
  software: [
    "obsproject/obs-studio", "firefox", "vlc", "iterm2", "blender", "krita", "visual-studio-code", "docker-desktop",
    "gimp", "inkscape", "libreoffice", "zotero", "calibre", "handbrake", "iina", "audacity",
    "orbstack", "raycast", "obsidian", "wireshark", "brave-browser", "git-credential-manager", "notion", "sublime-text",
  ],
  systems: [
    "Debian", "Arch Linux", "Fedora", "Ubuntu 24.04 desktop", "Windows 11", "macOS", "Linux Mint", "openSUSE",
    "FreeBSD", "AlmaLinux", "Rocky Linux", "Windows 10", "Ubuntu 24.04 server", "Fedora Server", "Ubuntu 22.04 desktop", "Ubuntu 22.04 server",
  ],
  paper: [
    "Attention Is All You Need", "Deep Residual Learning for Image Recognition", "Denoising Diffusion Probabilistic Models",
    "Generative Adversarial Nets", "Adam: A Method for Stochastic Optimization", "Language Models are Few-Shot Learners",
    "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale",
    "Auto-Encoding Variational Bayes", "Playing Atari with Deep Reinforcement Learning", "Deep Learning", "Scaling Laws for Neural Language Models",
    "Chain-of-Thought Prompting Elicits Reasoning in Large Language Models", "LoRA: Low-Rank Adaptation of Large Language Models",
    "Learning Transferable Visual Models From Natural Language Supervision", "The Illustrated Transformer",
    "Segment Anything", "Neural Ordinary Differential Equations",
  ],
  model: [
    "Qwen/Qwen3.5", "openai/whisper-small", "deepseek-ai/DeepSeek-R1", "Qwen/Qwen2.5-7B-Instruct",
    "google/gemma-2-2b-it", "BAAI/bge-m3", "Qwen/Qwen3-8B", "openai/whisper-large-v3",
    "google-bert/bert-base-uncased", "openai/clip-vit-base-patch32", "FacebookAI/roberta-base", "mistralai/Mistral-7B-Instruct-v0.3",
    "Qwen/Qwen3-Embedding-0.6B", "deepseek-ai/DeepSeek-V3", "sentence-transformers/all-MiniLM-L6-v2",
    "facebook/bart-large-cnn", "google/flan-t5-base", "BAAI/bge-small-zh-v1.5",
  ],
};
