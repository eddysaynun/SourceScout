# 搜索与推荐

## 从输入到结果

1. [解析输入](../web/query.js)统一全角字符和大小写，区分标题、标识符、仓库和现成的分享地址。ISBN 校验通过后查对应版本。识别出的 DOI、arXiv 编号和受支持的仓库地址会转换为公开标识再搜索。输入法组词时不触发补全。拼写建议支持相邻字母换位、增删和替换，由用户决定是否采用。
2. [扩展检索词](../cloudflare/relevance.js)按分类使用经过筛选的中英文同名词。标题和规格分开处理，保留型号与版本。一次最多使用 10 个变体，每个最多 8 个检索词。D1 用 FTS5 三元组查找候选分块，短词使用子串匹配。命中的分块需要逐条复核，避免把不同资源的词拼成一条命中。
3. [查询来源](../cloudflare/native.js)并发执行，可能先看到部分结果。查询结果按链接合并，检测证据独立保存。状态更新后使用相同的相关性函数重新排序。无可用 D1 时可以检索包内核心目录，此时页面会标明降级。
4. [排序](../cloudflare/relevance.js)使用当前候选集的词频与逆文档频率，按标题长度归一化。另计完整标题、作者、短语、词序、覆盖率、版本和标识符。精确的规格约束排除冲突型号，未标规格不算已确认。检测可用性、历史来源质量和多源佐证单独加权。前 16 位对相同标题和重复来源施加有限降权，保留其他版本。
5. [筛选和比较](../web/results.js)在本机完成。文件详情展开后才生成节点，未展开也能筛选文件名。跨次搜索最多暂选 100 条，比较时选择其中 2 至 4 条。重新选择比较对象不会清空其余条目。批量收藏按链接去重，写入前可检查可见性。

## 数据范围

| 入口 | 处理方式 |
| --- | --- |
| 图书 | 通过 [Project Gutenberg 的公开元数据](https://www.gutenberg.org/ebooks/offline_catalogs.html)生成 512 个静态分片。每次最多按 4 个定位词读取书名和作者候选，支持中文双字和拉丁变音符号。另通过 Open Library 和 Internet Archive 检索书目。给出 ISBN 时核对版本。完整人名命中作者时，作者本人的作品排在同名传记前。目录记录不保证可以直接阅读全文。 |
| 软件与模型 | 按输入匹配系统官网、GitHub 仓库与发布页、Homebrew、PyPI、npm、Hugging Face、ModelScope 和 Ollama。使用 [Homebrew 公开元数据](https://formulae.brew.sh/docs/api/)构建 64 个静态分片，按包名、应用名或完整仓库名查询。短包名按单词边界匹配，完整仓库名还需核对所有者。即使实时接口暂时不可用，仍能提供部分项目的上游入口。 |
| 论文 | 识别 DOI、arXiv 编号和标题。结合 Crossref、[DataCite](https://support.datacite.org/docs/api-get-doi)、OpenAlex 和 arXiv 等来源。Zenodo DOI 优先查询 DataCite，其他 DOI 优先查询 Crossref。注册机构返回 404 时才查询另一家。arXiv API 使用共享 D1 租约串行访问，结束后继续保留冷却期，遵循 [API 使用条款](https://info.arxiv.org/help/api/tou.html)。 |
| 影视与媒体 | 影视结合已有目录、公开分享和 Internet Archive。媒体分类只请求 Internet Archive、Wikimedia Commons、NASA 的元数据，不下载媒体文件。Commons 先查[文件名前缀索引](https://www.mediawiki.org/wiki/API:Allimages)，没有合适结果时再查全文。上游繁忙或限流时跳过重试。 |
| 粘贴分享地址 | [地址识别](../web/links.js)在浏览器运行。支持 Google Drive、OneDrive、Dropbox、Box、MEGA、MediaFire 和部分媒体页。原始分享地址不会当作搜索词发送。主动收藏或发起收藏后的登录续接可能暂存地址，保存时会写入私密草稿。 |
| 前往其他站点搜索 | 展开后按当前分类生成原站入口，用户点击后才跳转。YouTube、Vimeo、SoundCloud 等没有提供站内实时索引。粘贴分享链接时隐藏这组入口。 |

### 按版本语言筛选图书

图书结果和对比表使用 Project Gutenberg 与 Internet Archive 提供的版本语言。[语言处理](../web/languages.js)按 [ISO 639 代码表](https://www.loc.gov/standards/iso639-2/php/code_list.php)合并同一种语言的不同代码，如 `fre`、`fra` 和 `fr`。多语版本在每种语言中各计一次。多选语言时显示任一语言命中的版本，切换界面语言会保留选择。未标注语言的记录保留在全部结果中，不根据标题或作者猜测。筛选在本地完成，超过 8 项可展开。

### 区分同名论文

[学术查询](../cloudflare/research.js)按 DOI 去重，保留标识符不同的同名作品。[Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/) 等来源提供元数据时展示首位作者和年份。详情与对比表可以查阅标识符。明确指定的 arXiv 版本不会按同名论文扩展。18 个推荐标题关联了 16 条 [arXiv 原始记录](../cloudflare/arxiv.js)、[Nature 的综述](https://doi.org/10.1038/nature14539)和[图解 Transformer 原文](https://jalammar.github.io/illustrated-transformer/)。arXiv 年份为初次提交年。

对于带记录号的 Zenodo DOI，先请求 DataCite。800 ms 内尚未命中时再查询 [Zenodo 的公开记录元数据](https://developers.zenodo.org/)。确认 DOI 一致后取消其余等待，整个查询共用 5 秒时限。不同版本不能相互替代。外部服务不可用时仍可从“在其他站点搜索”打开 DOI 或 arXiv 原始地址。

## 推荐和隐私

[推荐模块](../web/recommend.js)使用初始精选列表，结合用户选择的兴趣、当前页面内的搜索、新收录和热榜。每次学习将旧权重乘以 0.82，只在内存保留有限的主题权重和已看过的内置标题标识。首次访问时，当前热榜和新收录中已显示的条目移至推荐轮换的后段，中英文别名按同一标题处理。个性化排序优先考虑用户兴趣，同时降低首页相邻区域重复条目的分数。按最大边际相关性依次选取，降低同类主题重复出现的频率。关联推荐额外考虑跨类别的共同主题，并排除当前标题及其已知别名。

[自动测试](../cloudflare/discovery.test.js)逐一检查内置标题的关联结果，并按分类检查有匹配内容的兴趣能否排在首位、前两批推荐是否重复。

兴趣开关、主动选择的主题和最多 12 个主动保存的搜索保存在当前浏览器。关闭个性化不会关闭正常搜索所需的服务端处理。服务端仍需接收普通查询以检索、缓存和统计热榜，见[部署与运维](cloudflare.md#首页推荐与搜索热榜)。

## 可复现实验

先运行 `npm ci` 和 `npm run build`。以下脚本使用 Node 24 的本地 SQLite，不请求在线来源。

```sh
node scripts/benchmark_relevance.js
node scripts/benchmark_catalog.js
SAMPLE_SEED=20261229 node scripts/benchmark_catalog.js
```

从本次构建的五类核心公开目录中每类抽取 80 个不重复的查询。完整查询使用标题，截短查询保留首尾两个符合条件的词。统计目标标题进入前五条的次数。基线复现原目录分支的连续子串筛选与上限。两组使用同一份目录，随机种子不同，样本可能重合。重新下载目录后数据会变化。

| 随机种子 | 查询 | 原目录匹配 | 本版前五 | 本版首位 |
| --- | --- | ---: | ---: | ---: |
| 74131 | 完整 | 400/400 | 400/400 | 400/400 |
| 74131 | 截短 | 80/400 | 367/400 | 323/400 |
| 20261229 | 完整 | 400/400 | 400/400 | 400/400 |
| 20261229 | 截短 | 78/400 | 371/400 | 329/400 |

另有 30 组手工分级的小样本用于开发调参和回归检查。其 nDCG@5 从 0.533 提高至 0.991。这组数据参与了调参。两项实验都只衡量受控条件下的检索效果，不能反映真实用户满意度、来源可用性或全网覆盖。
