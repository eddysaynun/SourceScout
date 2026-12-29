# Cloudflare 部署

[公网首页](https://sourcescout.heyedwardchen.com/) · [运行状态](https://sourcescout.heyedwardchen.com/health)

GitHub 的 main 分支推送触发生产构建，其他分支关闭预览。核对 /health 返回的 revision 与 git rev-parse --short=12 HEAD，可以确认公网实际运行的 Worker 版本。

## 服务边界

公网 Worker 托管 web 目录，按固定路径转发搜索、进度、热榜和来源评分。VPC Service 只连接专用 Tunnel 对应的 127.0.0.1:18778。公网端不转发浏览器 Cookie、身份凭据、清空热榜或 include_known 查询。每个 IP 在单个边缘节点每分钟最多发起 15 次搜索、180 次读取。公网数据库独立于 18770 的本地数据库，浏览器主动搜索可能计入本站近 7 天热榜，公网展示至少出现 3 次的词。请勿在搜索框输入敏感信息。

- `mode=live` 使用 Go、SQLite、独立 PanSou 和无账号浏览器。公开分享中的访问码可能随搜索结果返回。
- `mode=catalog` 表示源站暂不可用，Worker 仍能查询发布时打包的公开目录和系统入口。离线目录只保留允许的域名和路径，不包含链接参数、片段、个人搜索记录或检测数据库。此模式没有实时检测和热榜。

## 发布

仓库根目录运行 `npm ci` 和 `npm test`，使用 Node 24 与 Python 3。Workers Builds 生产分支为 main，构建命令 `npm test`，部署命令 `npx wrangler deploy`。Wrangler 的 build.command 会运行 scripts/cloud_index.py。首次从干净仓库构建时下载公开目录，已有 .catalogs 时重用本地目录。若缺少任一大类则停止发布。手动刷新可先执行 `python3 scripts/sync_catalogs.py`，再执行 `npm run deploy`。Wrangler 发布只更新云端页面、目录和网关。Go、浏览器脚本等源站变更需单独更新。

## 源站

本机生产服务使用 .data/production 下的独立二进制、数据库、目录和隧道令牌，目录权限 0700。Mac 用户登录后，两个 LaunchAgent 维护服务和隧道。Docker 引擎运行时会恢复独立的 sourcescout-production 容器。关机、睡眠、注销、上游断网或 Docker 不可用会影响实时来源。云端目录随 Worker 发布更新，源站的频道和目录由后台任务单独更新。

仅在生产容器不存在时执行以下命令。

```sh
PAN_PERSIST=1 PAN_NAME=sourcescout-production PAN_PORT=18889 ./scripts/pansou.sh
```

源站升级时，在项目根目录测试并替换二进制。保留数据库和令牌。

```sh
go test -race ./...
go build -o .data/production/sourcescout.new . &&
  mv .data/production/sourcescout.new .data/production/sourcescout &&
  launchctl kickstart -k "gui/$(id -u)/com.heyedwardchen.sourcescout.origin"
curl -fsS https://sourcescout.heyedwardchen.com/health
```

隧道任务名称为 com.heyedwardchen.sourcescout.tunnel。排查时检查 .data/production/origin.log 和 tunnel.log。避免发布日志、数据库、分享码、OAuth 凭据和隧道令牌。不要将 VPC 指向本机个人服务或 Docker 管理接口。
