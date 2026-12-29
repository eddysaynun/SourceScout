# SourceScout

[在线搜索](https://sourcescout.heyedwardchen.com/) · [Cloudflare 部署说明](docs/cloudflare.md)

多源搜索，支持影视、图书、软件（含操作系统）、论文和 AI 模型。网页由 Go 嵌入提供，不需要额外的前端服务器。

## 网页试搜

启动后打开 [SourceScout](http://127.0.0.1:18770/)，选择类别，输入关键词或点击示例。点搜索框旁的调节图标可多选来源、关闭检测、填写别名。影视默认查询全部已配置的来源，其他类别默认只查官网与目录。切换类别时恢复该类别的默认选择。点击结果标题展开来源、文件列表和检测说明。按「停止」取消当前检索。切换搜索或关闭页面后，已入队的任务仍会在服务运行期间继续。

结果支持来源、格式、大小、检测状态组合筛选，不会重新请求上游。开启自动检测时，待检项先显示数量，检测完成后逐条展示。默认隐藏已失效或被平台屏蔽的分享，选择「全部状态」「已失效」或「已屏蔽」可查看。

大小未知时显示「—」。HTTP 206 按 Content-Range 的总量展示，不能用响应片段长度。网盘展示主文件大小，模型在各个权重文件大小都已知时求和。「检测通过」包括文件名及类型匹配、文件开头可读、阅读页可访问和权重清单可见，不保证完整下载或文件安全。

### 流式接口

`POST /search/stream` 与 `POST /search` 接受相同 JSON。网页用 fetch 读取 SSE。每次请求返回 start（本轮来源）、source（单个来源的 stat 和 items）、可选的 checked（在其他来源返回前也可发送已检测项）和 done（本次请求的去重排序结果）。按 url 覆盖，完成后以 done 为准。命中快照时 source 只回放统计，完整条目在 done 中。

```sh
curl -N http://127.0.0.1:18770/search/stream -H 'Content-Type: application/json' \
  -d '{"kind":"book","q":"动手学深度学习","verify":true}'
```

[测试词与验收目标](testdata/cases.json) · [扩源调研与前后对比](docs/coverage.md) · [首次和重复搜索实测](docs/cache.md)

Go 标准库负责 HTTP 服务、并发检索、去重、排序及直链探测。Python Playwright 子进程仅在需要检查网盘目录时启动，用无账号的临时浏览器读取目录。Go 适合这类并发等待上游、需要超时与取消的服务。现有浏览器自动化直接复用 Python。当前数据不能证明某门语言绝对最快。CPU 微基准和联网搜索分开测量。

## 启动

在本项目根目录执行。实测环境为 macOS ARM64、Go 1.26.1、Python 3.11、Playwright 1.52.0、Chrome 和 Docker。SQLite 驱动依赖 CGO 和 C 编译器。纯目录和官方来源检索执行 `go run .` 即可。完整复跑如下。

```sh
# 终端一。仅首次需要拉取固定摘要的 PanSou 镜像
./scripts/pansou.sh
```

```sh
# 终端二。若本机已安装 Playwright，可直接用 python3
python3 -m venv .venv
.venv/bin/python -m pip install playwright==1.52.0
python3 scripts/sync_catalogs.py   # 可选，仅同步公开标题和链接
go build -o .server .
./.server -python .venv/bin/python -pansou http://127.0.0.1:18888
```

启动时加载 `.catalogs/` 下的 8 份公开索引。目录缺失或到期时自动运行 `scripts/sync_catalogs.py`，按来源原子替换，失败保留旧文件。单来源下载预算为 90 秒，按数据块检查，单次网络等待最长 20 秒。服务在后台重新载入，查询快照失效，检测证据保留。默认每轮完成后等 12 小时。传 `-index-interval 6h` 调整间隔，`-index-interval 0` 仅加载本地文件并停用系统预取，`-catalogs ""` 禁用目录。同步脚本只使用 Python 标准库，无需 GitHub 账号。索引和资源库可能含公开分享码，请勿提交。

已有旧版 PanSou 容器的情况下，重新运行脚本前需先停止旧容器。脚本默认启用 17 个插件和 29 个频道。可用 `PAN_CHANNELS` 和 `PAN_PLUGINS` 传逗号分隔的名单覆盖，用 `PAN_NAME` 和 `PAN_PORT` 隔离测试实例。图书和软件使用各自的频道名单。通过 `/api/health` 检查实际加载数。模型、图书等类别默认查询官网与目录，需要查询网盘时请在调节面板勾选网盘。

若有私有历史分享清单，可另加 `-reference testdata/reference.json`，格式为 `[{"title":"片名","ids":["分享ID"]}]`。历史 ID、reports/ 和 .server 仅在本地保留。

默认使用已安装的 Chrome。没有 Chrome 可用 `.venv/bin/python -m playwright install chromium` 后设置 `export CHROME_CHANNEL=""` 再启动服务。两个服务只监听本机，没有安装开机启动项。已有进程运行时无需重复启动。以前台运行时按 Ctrl+C 停止 Go 服务，用 `docker stop resource-search-pansou` 结束临时容器。

## 本地资源库和异步检测

默认数据库为 `.data/sourcescout.sqlite`，启动时自动建表。用 `-db 路径` 切换数据库，或用 `-db ""` 禁用持久化和后台队列。单个数据库建议只运行一个服务进程。停止服务后可将整个 `.data/` 目录移到其他位置，下一次启动会创建空库。

- **本地检索**　搜索过的标题、链接和来源持久化。网盘类搜索会按资源类型、所选渠道和规范化标题匹配本地库，最多返回 800 条，再与实时来源合并。仅来自本地的条目标记为 `local_only`，不计入实时发现。模型库同样支持本地检索，其他官网结果按查询快照复用。
- **搜索快照**　关键词、类型、别名、检测开关、渠道集合相同的查询复用 30 分钟。空结果或某个来源失败时只缓存 2 分钟。缓存命中时 `cached=true`，`at` 和来源统计对应首次查询，`ms` 为本次请求处理时间。状态查询可在快照生成后 24 小时内读取，过期记录在后续写入时清理。
- **检测队列**　开启自动检测时，全部可检测目标去重入队。浏览器和 HTTP 探测分别运行。最近 48 小时入队的目标到期后会自动复检，冷门条目等下次检索再激活。没有完成过首检的任务会持续排队。进程中断时已领取的任务最多在 180 秒后重新可领取。
- **缓存证据**　网盘按清理过的分享地址区分提取码，复用原始目录，按本次题名、别名和类型重算匹配。正常结果缓存 12 小时，失效 24 小时，访问受限或被屏蔽 6 小时，无法确认从 30 分钟开始退避至最多 8 小时。过期证据不计入有效数。每条结果带有 Unix 秒时间戳 `checked_at` 和 `expires_at`（仅已检测项）。
- **本地隐私**　检索会向所选来源发送关键词。本地库可能含搜索词、分享地址、提取码和目录文件名，未加密。目录和临时文件已忽略，请勿提交或公开。显式使用 `include_known` 的对照测试绕过本地库及队列。

网页使用 `verify=true` 和 `async=true`，先显示已确认结果，待检测链接可从状态筛选查看。页面会自动查询进度。也可向以下两个接口提交相同请求，第二个接口只读本地状态，不会重新搜索。读取 `pending` 了解余量，`verified_groups` 为当前通过的资源组数。

```sh
query='{"kind":"film","q":"星际穿越","channels":["quark","baidu"],"verify":true,"async":true}'
curl -sS http://127.0.0.1:18770/search -H 'Content-Type: application/json' -d "$query"
curl -sS http://127.0.0.1:18770/search/status -H 'Content-Type: application/json' -d "$query"
```

## 请求

```sh
curl -sS http://127.0.0.1:18770/health

curl -sS http://127.0.0.1:18770/search -H 'Content-Type: application/json' \
  -d '{"kind":"film","q":"瘴气营地的青春性事与死亡","aliases":["Teenage Sex and Death at Camp Miasma"],"channel":"quark","verify":true}' | python3 -m json.tool --no-ensure-ascii

curl -sS http://127.0.0.1:18770/search -H 'Content-Type: application/json' \
  -d '{"kind":"software","q":"obsproject/obs-studio","aliases":["obs"],"verify":true}'
```

| 字段 | 意义 |
|---|---|
| q / kind | 必填。类别为 film、book、paper、software、linux、model |
| channels | 来源数组，例如 `["quark","baidu","115"]`。可选 official（官网与目录）、quark、baidu、aliyun、xunlei、115、123、uc、tianyi、mobile、pikpak、magnet、ed2k |
| channel | 兼容单来源写法，与 channels 二选一。两者均省略时保留原 API 行为，影视查 official 和 quark，其他类别只查 official |
| aliases | 最多 5 个别名，用于名称匹配。当前需要调用方提供译名。软件指定 owner/repo 时首个别名作为 Homebrew token |
| verify | 默认 false，返回候选及上游已有的元数据。true 增加目录或文件探测，公开频道和插件首次为空时分别延迟 2 秒和 10 秒复查一次 |
| async | 网页默认 true。API 省略时最多等待优先样本和 HTTP 检测 96 秒，其余任务继续在后台运行。仅在启用数据库并开启检测时生效 |
| include_known | 默认 false。仅用于电影回归，将配置文件中的历史分享加入复核并标 reference。历史独有链接不进入 live_urls 或 live_verified_groups |

`GET /health` 返回本进程配置、各目录通过校验的行数，以及 database 下的资源记录数、已同步频道数、历史页数、主动采集数、待检数和未过期检测数。未过期结果包括失效和未知。`POST /search` 返回 sources 的记录数、耗时和异常，某一路失败不会中止其他来源。空结果需结合 error 判断。raw 含所有记录，unique_urls 按规范 URL 合并，groups 合并同摘要或疑似镜像，items 保留全部独立链接供审计。默认按证据强弱排序，镜像降权。真正在库内去重可用 possible_mirrors 的对应关系。时间单位为毫秒。

### 接入范围

| kind | 适配器 | 范围 |
|---|---|---|
| film | PanSou 频道和插件、三个本地目录、网页搜索及 Wikidata | 选中 official 时查询 Wikidata。使用内置的频道和插件配置，未接通用商业搜索 API |
| book | Open Library、中文维基文库、古登堡计划、动手学深度学习官网 | 书目和阅读页按规范化题名匹配。作者站适配器只覆盖该教材 |
| software | GitHub Releases、Homebrew Cask、公开项目频道、系统官网 | 支持仓库全名或名称检索。GitHub 至多 6 个安装包，探测限制为配置的可信主机 |
| software 下的操作系统 | Ubuntu、Debian、Arch Linux、Fedora 等 | 旧版 linux 参数继续兼容。前三者提供部分版本的官方种子，Fedora 提供 x86_64 ISO 发布信息。其余系统提供官方下载入口。详见[采集与覆盖率实测](docs/scale.md) |
| paper | OpenAlex、Crossref、arXiv、每日论文目录和频道 | 标题匹配，保留不同 DOI；从标准 arXiv DOI 推导 PDF 并探测。基准另核对论文编号 |
| model | Hugging Face、ModelScope、Ollama、模型热门及更新目录和频道 | 前两站精确查询返回 401 或 404 时按组织和系列检索，每站最多 6 个候选。Ollama 按模型系列列出最多 8 个规模标签，仅查清单 |

### 证据与限制

- 夸克、百度、阿里、迅雷、115 和 UC 支持公开分享页检测。指定 `"channels":["baidu","aliyun","xunlei","115","uc"]` 和 `"verify":true` 可只测新增五家。检测器只访问已支持域名的标准 `/s/` 分享路径。百度和 115 只确认已由分享页自动填入且与链接一致的提取码。遇到登录、验证码或错误码即停止，不猜测密码。
- `link` 表示仅链接。其余网盘、磁力和电驴暂不检测。磁力、电驴仅供复制。
- `blocked` 表示平台明确禁止访问，`locked` 表示需要提取码、登录或安全验证。仅有 HTTP 200 不视为有效。检测只确认当前公开页面上的证据，`share_open` 表示分享目录可见但未能确认其中的文件类型。
- `file_match` 代表目录内有目标扩展名，且文件名、目录名或同目录 NFO 文件名中能匹配题名或别名。`listed` 表示「目录可读」，仅确定文件类型，未确认名称，不计入通过。未识别缩写时宁可降权。尚无法判定正片、预告片、伪装文件或同名作品。
- `bytes` 代表读取最多前 1024 字节，检查 PDF 标志、种子结构，或安装包的二进制响应。`readable` 检查阅读页标题与正文标记。`manifest` 代表可见权重文件名，`metadata` 仅书目或作品条目。无完整性、可执行安全或可分发性保证。
- `expired`、`missing` 为明确失效，`locked` 需要权限或验证，`wrong_type` 为所检查目录中不含目标类型。`unknown` 为超时、未识别响应或目录检查不全。`unchecked` 未做探测。浏览器不登录、不下载、不执行附件，只展开单一路径，夸克最多 3 层，其他网盘最多 2 层。按来源质量、题名及多来源佐证选出优先样本，并对同一渠道和发布者的重复候选降权。禁用数据库时，最多检测 32 条，每个平台最多 16 条。多级或虚拟滚动目录可能漏项。
- 同一分享 ID 合并来源。安装包使用发布方报告的 SHA-256，未自行计算。无哈希的单文件分享仅在文件名、展示大小和修改时间均相同的情况下判为疑似镜像。多文件集合不按第一项合并。
- 查询并发上限 8。后台网盘检测动态补位，最多 6 个浏览器页面，其中 2 个名额留给近期搜索的优先候选。HTTP 检测并发 5。普通来源预算 15 秒，插件 36 秒，整体 140 秒。适合本机实验。实际请求可能命中 PanSou 缓存，实时发现指当次由适配器返回，未把本地历史记录当作发现。没有公共鉴权或生产限流。不要向公网开放。公网展示需要另核数据使用权和内容授权。

## 来源质量、增量采集与首页

[主动采集扩容与首搜对照](docs/scale.md) · [首条有效资源速度对照](docs/first-hit.md) · [上一次全量检测结果](docs/cache.md)

- **优先检测**　异步请求收到首个非空实时网盘批次后即送检优先项，不必等其他站点。浏览器逐条释放名额，新搜索前两条优先候选在 45 秒内可用预留位置，闲置约 20 秒回收浏览器。
- **来源评分**　`GET /quality` 返回最近 30 天每个来源的检测样本数、列出目录的数量和分数。每个来源和分享检测地址只计最近一次。目录可列得 1，能打开分享但未列出完整目录得 0.5，其他得 0。按 `100 × (总得分 + 2) / (样本数 + 4)` 四舍五入，未知来源初始 50。分数描述公开目录可读性，不能保证具体搜索词匹配。点击结果标题可查看有样本的来源分数。
- **频道**　启用数据库后，默认采集 40 个公开频道，涵盖 28 个影视、5 个图书与学习资料、3 个软件、2 个论文和 2 个模型频道。每轮先拉取最新消息，跨页缺口最多补 3 页，再独立回溯历史。最多并发 3 路，单个频道抓取失败保留进度。每个频道的增量批次最多预检 3 个新地址，每个历史页最多预检 1 个。只读公开页面，不登录、不转存。用 `-feeds "film:qukanmovie,book:BooksRealm"` 替换列表，`-feeds ""` 停用采集，不删除已入库的资源。
- **历史同步**　默认 `-feed-interval 30m -history-batch 2 -history-pages 12`，每轮结束后等 30 分钟，每个频道每轮回溯 2 页、累计最多 12 页。提高总页数从断点继续，设 `-history-pages 0` 只做增量。服务退出时采集和定时同步暂停。
- **首页**　点击分类后显示该类推荐和新收录，软件可切换应用与操作系统。新收录来自近 7 天采集、仍有新鲜匹配证据的资源。热榜仅统计带 `X-SourceScout: web` 请求头的本站主动搜索，按类别和关键词归并，展示近 7 天前六名。状态查询、测速和采集不计入。数据留在本机，首次启用没有历史排名。热榜右侧可清空统计，此操作保留资源库和查询快照。`GET /discover` 读取热榜和新收录。

## 验证与复跑

```sh
go test -race ./...
go vet ./...
python3 scripts/test_web.py  # 离线浏览器测试，需要 Playwright 和 Chrome
python3 scripts/test_drives.py  # 离线分享页解析测试
python3 scripts/test_catalogs.py  # 离线目录解析测试
python3 scripts/benchmark_cache.py  # 联网对比首次、立即重复、后台检测后的搜索
python3 scripts/coverage.py  # 联网复测六盘和模型库，只输出统计
go test -run '^$' -bench=. -benchmem

python3 scripts/check_drives.py  # 联网测试五家网盘，仅输出统计，不保存链接或提取码
# 全部联网用例。写入 reports/，覆盖同名旧记录
python3 scripts/run.py
# 仅重跑指定测试时可改用 python3 scripts/run.py film film-title-only cloudbook
python3 scripts/report.py
```

报告生成只用 Python 标准库，可以离线读取提交的 JSON。每题分别规定目标，论文要求正确 arXiv 编号，《三体》要求对应 Open Library 作品 ID。只查中文名的电影作为单独对照。没有把空白网页、传送门文档、未知或历史独有分享算作实时命中。

样本用于验证实现，来源和策略曾根据这些题调整。不能将结果解释为全网覆盖率、盲测准确率或吞吐 SLA。下一轮建议冻结规则后，用独立保留集分品类评估 Top 5 命中、错误类型与每个源的独有贡献。
