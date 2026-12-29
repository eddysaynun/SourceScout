# Cloudflare 部署与运维

[公网首页](https://sourcescout.heyedwardchen.com/) · [健康检查](https://sourcescout.heyedwardchen.com/health)

## 发布流程

GitHub 仓库的 main 分支触发 Cloudflare Workers Builds。构建命令为 `npm test`，部署命令为 `npx wrangler deploy`。构建器用 Python 下载公开目录，打包过滤后的索引、频道配置和系统入口，用 [esbuild 打包脚本](../scripts/build_ui.js) 将站点生成到 `cloudflare/generated/site`。首页只需加载一个中文核心脚本，账号、知识库、搜索结果、比较表单独加载，英文词表和登录 SDK 也按需加载。保留旧版静态路径，便于已打开的标签页继续操作。部署配置见 [wrangler.jsonc](../wrangler.jsonc)。

**首次发布账号功能前**，请按[账号与知识库配置](library.md)建表并设置本站的 Supabase Auth。已有账号服务的环境只需新增头像表，原有账号、会话、专题和搜索索引保持不变。

```sh
npx wrangler d1 execute sourcescout --remote --command "$(sed -n '/^CREATE TABLE IF NOT EXISTS avatars(/,/);/p' cloudflare/schema.sql)"
```

生产 D1 名为 `sourcescout`，通过 `DB` 绑定。首次创建独立环境时需替换数据库 ID、域名与 Worker 名，先在目标账号执行建表，再发布 Worker。以下语句只创建缺失的表和索引。

```sh
npx wrangler d1 execute sourcescout --remote --file cloudflare/schema.sql
```

既有数据库可重复应用 schema 创建缺失的 recent_checks 等索引。首次增加全文索引时，应用 schema 后运行一次 `npx wrangler d1 execute sourcescout --remote --file cloudflare/reindex.sql`。新库先建表再导入即可。资源和目录通过 SQL 触发器维护 FTS5 三元组索引，少于三个字符的查询回退到子串搜索。

检查 `/health` 的 `revision` 与线上提交哈希前 12 位是否相同，确认 `mode=cloudflare`、`storage=D1`，并观察 `cron.at` 的 Unix 秒数是否持续更新。`mode=catalog` 表示降级到 Worker 包内的公开目录，此时没有实时检测。若发布需要回退，选择同样使用 D1 的版本，保留现有数据表。

构建时从 [Project Gutenberg 目录](https://www.gutenberg.org/ebooks/offline_catalogs.html)生成按词分片的书目。访问 `/health` 核对 `gutenberg_texts`。下载或解析失败时此值为零，其余目录仍可发布。静态分片由 ASSETS 提供，不计入 D1 的目录同步进度。手动刷新本地缓存时先移走 `.catalogs/pg_catalog.csv.gz`，下次构建会重新下载。

`/health` 的 `software_catalog.packages` 和 `software_catalog.projects` 分别为软件目录的包数量和已关联的去重上游仓库数。两类静态目录的更新都需要重新构建。单条标识符或包记录返回 404 可表示该来源没有收录，限流和超时会单独报告，其他来源仍可使用。

HTML 响应使用 `Cache-Control: no-transform` 减少代理自动插入脚本的情况。认证回调、专题预览仍使用 `no-store`，页面的脚本执行范围仍限同源。

## 首页推荐与搜索热榜

首页从 `/discover` 的 `catalog_channels` 读取各分类可选的网盘，不轮询 `/health`。搜索失败或仅能使用云端目录时，提示显示在当次搜索结果中。

首页直接展示当前分类的推荐。首次打开默认选中影视，切换后地址中的 `kind` 和 `tab` 保留分类与操作系统子栏。搜索词不写入地址。冷启动推荐来自[站内词表](../web/picks.js)，新收录和热榜由 `/discover` 返回。用户可在本机选择兴趣，具体排序见[搜索与推荐](search.md)。首页为新收录预留单行高度，加载、空数据和接口异常均不改变下方栏目的位置。

热榜按分类和规范化关键词合并最近 7 个 UTC 自然日的网页搜索，每个分类分别取前 6 名，页面只显示当前分类的排名和关键词。某一分类没有上榜词时，保持空榜。推荐词有一次真实搜索即可参与排名，使用词表中的标准标题。其他关键词仍需累计 3 次，带有敏感信息特征的输入不参与统计。只有带 `X-SourceScout: web` 的搜索请求计数，命中缓存也计一次。刷新页面、后台轮询、手动检测和不带标记的基准测试均不计数。

## 采集与检测

每分钟轮转一个公开频道，按消息编号保存增量进度。每三分钟另回溯一个频道，每个频道最多回溯 12 页。每 15 分钟轮转一项公开目录的近期条目。每次发布后，定时任务每轮最多同步 8 个完整目录分块至 D1。部分公开来源可能限流、改版或无结果。

查询按链接合并，优先展示有证据的条目。搜索快照保留 30 分钟，空结果和有来源异常的搜索保留 2 分钟。检测记录单独更新，常规结果有效 6 小时，无法确认保留 30 分钟，明确失效保留 24 小时。过期证据不再算通过。新查询会触发按需复检，定时任务也会抽样复检。

普通网盘检测由 Workers 直接发起匿名 HTTP 请求。夸克、UC、115、123、阿里和百度支持公开目录检测，部分服务可在分享只有一个文件夹时继续读取下一级。天翼可识别受限分享和单文件，迅雷公开页面可能只提供空白框架。不会猜测访问码或绕过验证码。网盘会话和匿名访问令牌只在单次检查内使用。

项目按 UTC 日给前台和后台 HTTP 检测分别设置 2,400、1,200 个名额。一次检查可能发出多个请求。每轮前台最多取 6 条且最坏不超过 20 个网盘请求，后台按时间分配预算，每分钟最多取 2 条。D1 的任务租约阻止并发重复检查。遇到 429 暂停该来源 10 分钟。仅部分动态页面无法判断时才尝试 Browser Run，每天至多 26 次。配额按 UTC 日期记录，实际可用次数受页面耗时与账号共享用量影响。没有登录态，无法保证进入子目录或打开受限分享。普通 HTTP 检测独立执行。详见 [Browser Run 计费](https://developers.cloudflare.com/browser-run/pricing/)、[D1 计费](https://developers.cloudflare.com/d1/platform/pricing/)和 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)。

### 调度与统计

`/health` 的 `checks.search`、`checks.background` 和 `checks.browser` 分别记录当天已分配的前台、后台和浏览器名额。`checks.providers` 按网盘统计当天完成并落库的 HTTP 检测。每条记录含检测量 `total`、请求量 `requests`、平均耗时 `avg_ms` 及各状态计数。零次的状态省略。浏览器补查结果不会覆盖这些统计。迁移前的检测不会回填。

- 同一分享可能对应多个检索词。网盘返回文件列表记为 `listed`，仅目录可见记为 `share_open`。每次查询会重新比较文件名、目录名和格式，只有匹配时才记为 `file_match`。
- 每个网盘当日有 5 条样本后，混合查询结合可读率和耗时调整检测顺序。至少 80% 无法判断的来源留到其他候选检测完后，仍可按网盘或单条指定。仅动态页面无法识别时才排队补查，网络错误与验证码不会触发浏览器。
- 每半小时基于最近 2,048 条证据更新来源质量。推荐从仍有效的近期证据出发，用类别和链接查询标题。后台预检测跳过队列已有项和未过期证据，每小时另外抽取最多 6 条曾读到目录或文件的过期记录进入复检队列。

## 排查

D1 控制台可用下列查询观察进度。检查 `feeds.error` 和 `jobs` 中的 `cron`、`build`。导出诊断时避免包含查询词、分享地址、访问码或环境凭据。

```sql
SELECT id, value, updated FROM jobs WHERE id IN ('cron','build') OR id GLOB 'browser-*' OR id GLOB 'search-*' OR id GLOB 'background-*';
SELECT kind, count(*) AS resources FROM resources GROUP BY kind;
SELECT state, count(*) AS fresh FROM evidence WHERE due > unixepoch() GROUP BY state;
SELECT name, latest, oldest, pages, synced, error FROM feeds ORDER BY attempted DESC;
```

生产构建不提交数据库、采集内容、缓存、日志或凭据。每个边缘节点对单 IP 每分钟限制 15 次搜索、180 次读取、10 次登录凭据交换和 30 次其他账号或知识库写入。定时任务每日清理过期会话、过期快照、旧热度统计、超过一天的排队任务、超过 90 天的搜索资源及过期超过 30 天的检测记录。个人专题不参与这些清理。
