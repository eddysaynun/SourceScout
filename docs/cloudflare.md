# Cloudflare 部署与运维

[公网首页](https://sourcescout.heyedwardchen.com/) · [健康检查](https://sourcescout.heyedwardchen.com/health)

## 发布流程

GitHub 仓库的 main 分支触发 Cloudflare Workers Builds。构建命令为 `npm test`，部署命令为 `npx wrangler deploy`。构建器用 Python 下载公开目录，打包过滤后的索引、频道配置和系统入口。部署配置见 [wrangler.jsonc](../wrangler.jsonc)。没有 Go 服务、PanSou、外部数据库或 Tunnel 运行依赖。

生产 D1 名为 `sourcescout`，通过 `DB` 绑定。首次创建独立环境时需替换数据库 ID、域名与 Worker 名，先在目标账号执行建表，再发布 Worker。以下语句只创建缺失的表和索引。

```sh
npx wrangler d1 execute sourcescout --remote --file cloudflare/schema.sql
```

检查 `/health` 的 `revision` 与线上提交哈希前 12 位是否相同，确认 `mode=cloudflare`、`storage=D1`，并观察 `cron.at` 的 Unix 秒数是否持续更新。`mode=catalog` 表示降级到 Worker 包内的公开目录，此时没有实时检测。若发布需要回退，选择同样使用 D1 的版本，保留现有数据表。

## 采集与检测

每分钟轮转一个公开频道，按消息编号保存增量进度。每三分钟另回溯一个频道，每个频道最多回溯 12 页。每 15 分钟轮转一项公开目录的近期条目。每次发布后，定时任务每轮最多同步 8 个完整目录分块至 D1。部分公开来源可能限流、改版或无结果。

查询按链接合并，优先展示有证据的条目。热榜只统计带网页标记的短查询，近七天内至少出现三次才公开。搜索快照保留 30 分钟，空结果保留 2 分钟。检测记录单独更新，常规结果有效 6 小时，无法确认保留 30 分钟，明确失效保留 24 小时。过期证据不再算通过。新查询会触发按需复检，定时任务也会抽样复检。

Browser Run 只对允许的网盘域名执行匿名检测。项目每天最多尝试 26 次浏览器检测，前 6 次可用于预检测，优先处理搜索请求。配额按 UTC 日期记录，实际可用次数受页面耗时与账号共享用量影响。没有登录态，无法保证进入子目录或打开受限分享。普通 HTTP 检测独立执行。详见 [Browser Run 计费](https://developers.cloudflare.com/browser-run/pricing/)、[D1 计费](https://developers.cloudflare.com/d1/platform/pricing/)和 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)。

## 排查

D1 控制台可用下列查询观察进度。检查 `feeds.error` 和 `jobs` 中的 `cron`、`build`。导出诊断时避免包含查询词、分享地址、访问码或环境凭据。

```sql
SELECT id, value, updated FROM jobs WHERE id IN ('cron','build') OR id LIKE 'browser-%';
SELECT kind, count(*) AS resources FROM resources GROUP BY kind;
SELECT state, count(*) AS fresh FROM evidence WHERE due > unixepoch() GROUP BY state;
SELECT name, latest, oldest, pages, synced, error FROM feeds ORDER BY attempted DESC;
```

生产构建不提交数据库、采集内容、缓存、日志或凭据。每个边缘节点对单 IP 每分钟限制 15 次搜索与 180 次读取。定时任务每日清理过期快照、旧热度统计、超过一天的排队任务、超过 90 天的资源及过期超过 30 天的检测记录。
