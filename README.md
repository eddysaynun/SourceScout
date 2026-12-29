# SourceScout

[在线搜索](https://sourcescout.heyedwardchen.com/) · [服务状态](https://sourcescout.heyedwardchen.com/health) · [部署与运维](docs/cloudflare.md) · [网盘检测实测](docs/http-checks.md)

用 SourceScout 搜索影视、图书、软件与操作系统、论文和 AI 模型，把找到的资料整理成自己的资源知识库。访客可以搜索和阅读公开专题，登录后可在不同设备上继续整理。

## 我的知识库

- 点击搜索结果旁的书签，或批量粘贴链接。用专题、标签和笔记整理资料，按关键词、类别或标签筛选。已检测的链接可查看近期状态。
- 新建专题默认私密。发布前可以预览，选择只分享链接，或让专题出现在站内目录与个人公开主页。后续编辑保留在草稿，主动更新后读者才能看到。
- 读者可以收藏单条资源，也可将整个专题复制到自己的知识库。编辑专题时可导出包含完整笔记的 Markdown。

登录使用本站独立的 Supabase Auth 项目。部署前请先看[账号与知识库配置](docs/library.md)，配置邮箱、GitHub 和 Google，更新 D1 表结构。

## 云端服务

- Cloudflare Workers 提供静态页面、搜索 API、来源并发查询、去重和结果排序。
- D1 保存资源索引、检测证据、任务队列、频道进度、搜索缓存和近七天热榜，也按账号保存私密草稿和单独发布的公开版本。
- Cron Triggers 轮转公开频道、回溯历史、更新目录并处理后台检测。优先通过 HTTP 和公开分享接口读取文件目录，Browser Run 在免费预算内补查部分动态页面。
- GitHub 的 main 分支通过 Workers Builds 发布。生产环境不依赖常驻电脑、容器或隧道。

## 搜索接口

```sh
curl -N https://sourcescout.heyedwardchen.com/search/stream \
  -H 'Content-Type: application/json' \
  -d '{"kind":"book","q":"动手学深度学习","channels":["official"],"verify":true}'
```

`kind` 支持 `film`、`book`、`software`、`paper`、`model`。可用 `aliases` 传入最多五个别名。官网用 `official`，其他可选渠道见 `/health` 的 `catalog_channels`。网页默认搜索影视全部渠道，其他分类默认官网与目录。

`POST /search/stream` 返回 SSE 事件，依次为来源列表 `start`、各来源的 `source`、可选的 `checked` 和最终快照 `done`。以最终快照为准。也可向 `/search` 提交相同请求获取 JSON。如有正在执行的检测，可将相同请求提交到 `/search/status`，直到 `pending` 为零。

文件名与格式匹配、文件开头可读或模型清单可见，均只表示对应证据成立。仅链接、目录可读、无法确认和需要登录均不计入检测通过。结果不保证完整下载或文件安全。请使用有权访问的内容，避免提交敏感信息。

自动检测开启时，点击结果中的「检测链接」可单独检测，「继续检测」会按当前来源追加一批。展开标题可查看检测方式、时间、文件名与大小。检测状态下拉框可按网盘 API、HTTP、浏览器或历史检测筛选。

`POST /search/check` 只接受尚未过期的搜索快照。在原请求上可加 `target` 指定该快照中的一个链接，也可传 `drive` 限定网盘。未命中快照或目标返回 404，登录或验证码要求不会被绕过。

## 开发

云端入口为 [cloudflare/worker.js](cloudflare/worker.js)，数据表见 [schema.sql](cloudflare/schema.sql)。在 Node 24 和 Python 3 环境运行 `npm ci`、`npm test` 可验证构建和 Worker 行为。测试使用内存数据库。仓库保留早期 Go 验证代码和[历史实验记录](docs/coverage.md)，其中的启动方式、来源和性能数据不代表当前生产环境。
