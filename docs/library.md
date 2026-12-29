# SourceScout 账号与知识库

搜索和公开阅读可匿名使用。账号采用本站独立的 Supabase Auth，私密内容与发布版本保存在 Cloudflare D1。无需给 Supabase 配置业务表。生产入口是 [Worker](../cloudflare/worker.js)，本地联调也用 Wrangler。

## 上线顺序

### 1. 配置本站的 Supabase Auth

创建独立项目，启用邮箱密码注册和邮件确认。面向公众开放注册前，配置能向目标用户发信的 SMTP 服务，分别验证注册邮件和重设密码邮件。参见 [Supabase 邮件投递](https://supabase.com/docs/guides/auth/auth-smtp)。

在 Auth 的 URL Configuration 中设置站点和允许跳转的地址。使用其他域名时需同时更新站点地址和回调地址。参见 [Supabase Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)。

| 位置 | 地址 |
| --- | --- |
| Site URL | `https://sourcescout.heyedwardchen.com` |
| Redirect URLs 生产 | `https://sourcescout.heyedwardchen.com/auth/callback` |
| Redirect URLs 本地联调 | `http://127.0.0.1:8787/auth/callback` |

在 GitHub OAuth App 和 Google OAuth Web 客户端中，填写 **Supabase 控制台给出的回调地址**，通常为 `https://<project-ref>.supabase.co/auth/v1/callback`。各自的客户端 ID 和密钥只填入 Supabase 对应的 Provider 并启用。Supabase 完成授权后才会跳回本站的 `/auth/callback`。参见 [GitHub 登录](https://supabase.com/docs/guides/auth/social-sign-in/auth-github)和 [Google 登录](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)。

### 2. 更新 D1

在仓库根目录确认 [wrangler.jsonc](../wrangler.jsonc) 的账号、域名与目标数据库，再执行下列命令。请在触发 main 分支自动发布前完成。

```sh
npm ci
npx wrangler d1 execute sourcescout --remote --file cloudflare/schema.sql
```

[表结构](../cloudflare/schema.sql) 可重复应用。账号使用 `users`、`sessions`、`collections`、`avatars` 及相关索引。已有账号表的环境可[单独补建头像表](cloudflare.md#发布流程)。已经运行搜索服务的数据库无需重新导入目录或重建全文索引。

### 3. 账号和头像

可以直达[登录](https://sourcescout.heyedwardchen.com/?lang=zh#login)或[注册](https://sourcescout.heyedwardchen.com/?lang=zh#register)，将 `lang=zh` 改为 `lang=en` 即为英文。访客关闭表单后回到搜索，已有会话时进入知识库。表单独立加载，打开时无需下载知识库编辑器和第三方身份 SDK。

邮箱注册开启确认时，Supabase 返回未登录状态，页面显示验证提示和重发入口。关闭邮件自动确认不能保证投递。使用自定义 SMTP 或发信 Hook，并用可验证的收件地址实际验收。密码显隐和注册时两次密码比对在浏览器内完成，确认密码不提交。

- GitHub 或 Google 登录时，Worker 只读取已校验身份中的受支持头像地址。自定义头像优先，移除后可恢复第三方头像。没有头像或加载失败时显示昵称首字。
- 支持不超过 8 MiB 的 JPEG、PNG 和 WebP。浏览器裁剪后提交 192 × 192 像素的 JPEG 数据地址，上限 46,000 字符。Worker 检查格式和帧尺寸。不会上传原文件。
- 等待邮箱确认时，浏览器用用户标识临时关联裁剪结果，最长使用 24 小时。兑换成功或下次检查时发现过期就清除。换设备可在账号设置重新上传。公开专题和个人公开页不包含邮箱或头像。

### 4. 设置 Worker 运行时变量

在 Cloudflare 的 SourceScout Worker 设置中添加以下变量。仅设置构建环境变量不会传给运行时。配置中的 `keep_vars` 保留控制台变量。

```dotenv
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_替换为本站公开密钥
SUPABASE_PROVIDERS=email,github,google
```

- URL 使用项目根地址。公开密钥会随 `GET /api/auth/session` 返回浏览器。旧项目可改用 `SUPABASE_ANON_KEY` 的 `anon` 密钥。不要填写 `service_role`、`sb_secret_…` 或 OAuth 客户端密钥。参见 [Supabase API 密钥](https://supabase.com/docs/guides/getting-started/api-keys)。
- `SUPABASE_PROVIDERS` 控制前端入口，省略时只显示邮箱登录。各入口仍需在 Supabase 启用。缺少有效项目地址或公开密钥时，登录面板提示尚未配置，访客仍可搜索和阅读已发布的专题。
- 账号以项目地址和 Supabase 用户 ID 共同标识。切换到另一个项目会形成独立账号，即使邮箱相同也不会自动合并知识库。

### 5. 构建和验收

沿用 [Cloudflare 发布流程](cloudflare.md)。部署后按以下顺序用测试账号检查，避免在公开专题中添加真实私密资料。

1. 用邮箱注册，在发起流程的同一浏览器打开确认邮件。退出后分别验证邮箱登录、重设密码、GitHub 和 Google 登录。回调完成后地址栏应已移除授权参数。若验证码无法兑换，检查域名、允许跳转的地址和浏览器存储。参见 [PKCE 流程](https://supabase.com/docs/guides/auth/sessions/pkce-flow)。
2. 在搜索结果点书签，创建专题，加入一条普通链接和一条「仅自己可见」的资源。刷新后核对笔记。在另一浏览器以第二个账号登录，检查知识库各自独立。
3. 首次发布保留默认选项，用无痕窗口打开分享链接。检查只有普通资源可见，笔记未展示，站内目录无此专题。编辑草稿后复查旧页面仍显示原版本。
4. 更新发布时勾选「在公开专题中展示」，确认目录能按标签找到专题，点击作者能访问公开主页。复制专题后撤回原发布，原链接应返回 404，读者副本仍可编辑。撤回最后一个公开专题后，主页也应返回 404。

## 使用与数据边界

| 操作 | 其他人能看到的内容 |
| --- | --- |
| 保存、添加、移动、删除单条资源 | 只改私密草稿。已发布的专题保留原版本，直到更新或撤回 |
| 发布分享链接 `/s/<随机标识>` | 任何持链接者可阅读预览中的公开版本。默认不收录到站内目录，默认不含笔记 |
| 勾选目录展示 | 目录和个人主页 `/u/<独立随机标识>` 收录该专题，读者可通过作者名访问主页 |
| 更新发布 | 沿用原专题地址，用本次预览替换线上内容。昵称随版本保存，主页采用最近一次公开发布的昵称 |
| 撤回或删除专题 | 旧专题链接失效。撤回保留草稿，再发布生成新链接。读者已保存的副本和外部缓存无法收回 |

发布会排除私密资源，去掉链接片段以及内容标识白名单之外的查询参数。链接路径、标题、简介、标签以及勾选公开的笔记仍可能包含个人信息。请核对预览中的实际文字和地址，确认清理后的链接可以使用。导出 Markdown 使用完整私密草稿，包含原始链接和笔记。

每个账号可维护 30 个专题，每个专题上限 200 条资源、160 KiB。批量添加支持每行一条网址、`标题 网址` 或 `[标题](网址)`。知识库按链接读取已有且未过期的检测结果，不把个人链接加入检测队列或热榜。「找替代资源」仅预填可编辑的搜索词，由用户决定是否发起搜索。

Worker 向 Supabase 校验已验证的身份后签发有效期 30 天的本站 HttpOnly 会话，D1 保存会话摘要。退出所有设备和通过本站完成密码重设会注销旧的本站会话。外部直接停用 Supabase 账户时，还需在 D1 撤销该用户已有的本站会话。跨页面写入通过版本号检查，发现冲突时请先保留未提交的文字，再刷新并重新编辑。

## 本地开发

使用 Node 24 和 Python 3。在仓库根目录的 `.dev.vars` 填写同名参数，该文件已忽略。本地回调必须与浏览器实际打开的协议、主机和端口完全一致。

```sh
npm ci
npx wrangler d1 execute sourcescout --local --file cloudflare/schema.sql
npm run dev
```

打开 [本地站点](http://127.0.0.1:8787/)。本地命令固定使用随仓库 Wrangler 版本支持的兼容日期，生产日期独立配置。构建会生成目录索引和 `web/generated/auth.js`，前端只在执行登录等操作时加载 Auth SDK。

```sh
npm test
python3 -m unittest discover -s scripts -p 'test_*.py' -v
npx wrangler deploy --dry-run
```

浏览器测试需要 Python Playwright 和 Chrome。可设置 `CHROME_CHANNEL=` 选用 Playwright 安装的 Chromium。账号浏览器测试使用临时本地 D1、真实前端 SDK 和本地身份响应，覆盖回调和收藏续接。实际第三方授权、邮件投递仍需在自己的 Supabase 项目中验收。
