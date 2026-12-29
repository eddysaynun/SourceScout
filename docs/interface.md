# SourceScout 界面与验证

目标是让读者用标题、别名、标识符或现成链接找到资源，判断资源能否使用，再选择收藏、对比或打开来源。

初版首页在手机上把导航、主题、账号挤在同一行，部分控制不足 36 像素。结果列表有大量低对比度的小字。单独增加横幅会把搜索结果和来源信息继续推到屏幕外。保留双筒望远镜作为搜索页标识。推荐采用纯文字列表，不使用与条目无关的装饰封面。

## 布局

宽屏用可折叠侧栏管理导航、常用搜索和专题，窄屏用底部三项导航，搜索与结果共用一个输入框。来源与检测选项按需展开。

```
宽屏                              窄屏
┌────────────┬─────────────────┐    ┌──────────────────┐
│SourceScout │ ◧      语言 账号 │    │标识   收藏 语言 账号│
│搜索        │       望远镜     │    │       望远镜      │
│知识库      │       分类       │    │       分类        │
│公开专题    │    搜索框  搜索   │    │   搜索框  搜索    │
│            │    新收录        │    │   新收录          │
│已存搜索    │                 │    │   推荐            │
│            │    推荐    热榜   │    │   热榜            │
│精选专题    │                 │    │搜索  知识库  公开专题│
└────────────┴─────────────────┘    └──────────────────┘
```

## 视觉约定

使用系统字体栈与站内自绘线性图标。页面标题 2.125rem，区段标题 1.375rem，窄屏正文 1.0625rem，宽屏正文 0.9375rem，辅助内容 0.8125rem。数字使用等宽数字特性。间距采用 4、8、12、16、20、24 和 32 像素。只给浮动导航和操作栏使用半透明材质。减少透明度时改用实色，减少动态效果时关闭过渡。界面随系统外观切换。

导航、搜索与选择栏参考 [Apple HIG 的 Materials](https://developer.apple.com/design/human-interface-guidelines/materials) 和 [WWDC25 了解 Liquid Glass](https://developer.apple.com/cn/videos/play/wwdc2025/219/)。功能层使用 Liquid Glass 常规变体的 CSS 近似效果，采用有限区域的模糊、饱和度调整、浅深色填充和边缘高光。网页没有原生渲染的动态透镜效果。内容层、表单和比较表使用实色。浏览器不支持背景模糊、降低透明度、提高对比度或强制颜色时，相关控件使用实色。

账号表单采用单列，邮箱和密码使用单行输入和细分隔线。需要注册时才展示昵称、可选头像和确认密码。不显示示例、装饰背景和常驻说明。密码显隐、关闭、第三方入口使用图标和可访问名称。错误与确认提示随操作出现。窄屏用底部表单，桌面端使用居中对话框。

参考 [Apple Design Skill](https://github.com/dickwu/apple-design-skill/tree/1a49b2289d23e34be196334786c8d176827586a5) 的 web-build、tokens 和 cross-platform。900px 断点和全字号 4.5∶1 为该技能的建议。Apple HIG 对应章节包括 [Searching › Best practices](https://developer.apple.com/design/human-interface-guidelines/searching)、[Search fields › Scope bars and tokens](https://developer.apple.com/design/human-interface-guidelines/search-fields)、[Sidebars › Best practices](https://developer.apple.com/design/human-interface-guidelines/sidebars)、[Tab bars › Best practices](https://developer.apple.com/design/human-interface-guidelines/tab-bars)、[Accessibility › Vision 和 Mobility](https://developer.apple.com/design/human-interface-guidelines/accessibility) 以及 [Dark Mode › Best practices](https://developer.apple.com/design/human-interface-guidelines/dark-mode)。

## 验收记录

构建后运行 `SCOUT_WEB=cloudflare/generated/site python3 scripts/audit_ui.py` 检查发布产物，省略 `SCOUT_WEB` 可以检查源码版。本次在 Chrome 自动检查中文和英文、浅色和深色、320、375、390、768、899、900、1024、1440 像素宽度，覆盖搜索、筛选、选择、对比、专题、登录、找回密码、注册和部分宽度下的双倍字号。480 个界面状态未发现脚本覆盖的横向溢出、无名称按钮、小于 44 × 44 CSS 像素的移动端交互区域或低于 4.5∶1 的文字配色。另有浏览器回归测试覆盖减少透明度、强制颜色、减少动态效果和键盘焦点。模拟视口不能替代真机键盘或读屏测试。

### 大列表性能

`python3 scripts/benchmark_ui.py` 使用本地模拟 SSE、100 条结果和每条 40 个文件。Chrome 设置 4 倍 CPU 降速，预热一次后取 7 次中位数。就绪时间从提交到最终列表完成布局，筛选耗时为依次切换 MKV、MP4 和全部三次布局之和，校验可见数量分别为 50、50、100。基线为 `efe0ecd`。这些时间不含真实远程来源的等待。

| 屏幕宽度 | 就绪时间变化 | 三次筛选变化 | 结果区元素数量变化 |
| --- | --- | --- | --- |
| 390px | 59.2 → 51.3 ms | 69.1 → 28.2 ms | 15,100 → 2,800 |
| 1440px | 59.1 → 53.0 ms | 63.1 → 29.9 ms | 15,100 → 2,800 |

### 冷启动与首次搜索

构建后依次运行以下命令，比较相同代码的开发目录与部署目录。每次使用新的 Chrome 浏览器上下文。模拟 100 ms 网络延迟、每秒 800,000 字节下载和 4 倍 CPU 降速。服务端在本机用 gzip 压缩静态文件，搜索用固定的 8 条结果，每条 3 个文件。取 7 次中位数。

```sh
python3 scripts/benchmark_ui.py --startup --rows 8 --files 3 --web web
python3 scripts/benchmark_ui.py --startup --rows 8 --files 3 --web cloudflare/generated/site
```

在 `0479984` 的测试中，中文首页的脚本请求从 10 个降至 1 个，脚本响应体合计从 29,821 降至 19,881 字节。首页用时从导航开始到推荐按钮可见的第一帧，首次搜索从提交到第一条结果可见。真实搜索还取决于网络、目录和上游服务。

| 屏幕宽度 | 首页 | 首次搜索 |
| --- | --- | --- |
| 390px | 421.0 → 357.2 ms | 283.3 → 167.7 ms |
| 1440px | 423.4 → 356.4 ms | 281.5 → 167.6 ms |

### 打开登录表单

`python3 scripts/benchmark_ui.py --account` 在本机 Chrome 中为每次测试创建新浏览器上下文，模拟 100 ms 网络延迟和已取得的访客会话。取 7 次测量的中位数。从点击事件计时，到邮箱输入框有宽度且可以输入的第一个动画帧结束。窄屏直接点按，宽屏先悬停 200 ms，悬停时间不计入结果。以 `b22f9d1` 版为基线，拆分知识库依赖并按用户意图预加载表单后，390px 从 460.0 ms 降至 181.6 ms，1440px 从 445.3 ms 降至 18.4 ms。结果不包含打开软键盘和身份服务响应的时间。

另用 Playwright 的 WebKit 和 Firefox 在 320、390 和 1024 像素宽度检查了表单交互。没有使用真实第三方账号或发送邮件。

### 跨浏览器回归

安装对应的 Playwright 浏览器并构建后执行以下命令。Chrome 额外通过 DevTools 模拟减少透明度、提高对比度和强制颜色。WebKit 和 Firefox 跳过这一项，仍检查中英文、输入法、焦点还原、减少动态效果、图书语言筛选和多选对比。Firefox 使用窄视口和触摸事件。

```sh
for browser in chromium webkit firefox; do
  SCOUT_BROWSER=$browser SCOUT_WEB=cloudflare/generated/site python3 -m unittest discover -s scripts -p test_discovery.py -v
done
```

### 文字配色

下表列出采样状态下浏览器计算出的不同前景色、合成背景色和对比度。半透明表面分别以纯黑与纯白为衬底估计边界。该算法从 CSS 计算颜色，不读取截图像素，未覆盖所有图片、交互瞬间或设备。比值经过四舍五入。

| 浅色前景 / 背景 | 比值 | 深色前景 / 背景 | 比值 |
| --- | ---: | --- | ---: |
| `#0054b2 / #d6d6d6` | 4.98 | `#54d6a1 / #182737` | 8.32 |
| `#0054b2 / #e3f0ff` | 6.24 | `#54d6a1 / #1c1c1e` | 9.33 |
| `#0054b2 / #e7f1ff` | 6.33 | `#7ac3ff / #000000` | 11.08 |
| `#0054b2 / #f2f7ff` | 6.71 | `#7ac3ff / #15304a` | 7.13 |
| `#0054b2 / #fdfdfd` | 7.11 | `#7ac3ff / #17171b` | 9.40 |
| `#0054b2 / #ffffff` | 7.21 | `#7ac3ff / #182737` | 8.00 |
| `#08744a / #f2f7ff` | 5.41 | `#7ac3ff / #1a2737` | 7.97 |
| `#08744a / #ffffff` | 5.82 | `#7ac3ff / #1c1c1e` | 8.98 |
| `#151519 / #d1d1d1` | 11.93 | `#7ac3ff / #242426` | 8.17 |
| `#151519 / #d6d6d6` | 12.57 | `#7ac3ff / #39393d` | 6.03 |
| `#151519 / #e8e8ea` | 14.88 | `#bfc1c9 / #000000` | 11.69 |
| `#151519 / #f2f7ff` | 16.93 | `#bfc1c9 / #0c0c0d` | 10.88 |
| `#151519 / #f5f5f7` | 16.72 | `#bfc1c9 / #161618` | 10.06 |
| `#151519 / #fdfdfd` | 17.95 | `#bfc1c9 / #17171b` | 9.91 |
| `#151519 / #ffffff` | 18.21 | `#bfc1c9 / #17171b` | 9.98 |
| `#54545b / #d1d1d1` | 4.92 | `#bfc1c9 / #182737` | 8.44 |
| `#54545b / #ffffff` | 7.51 | `#bfc1c9 / #1c1c1e` | 9.47 |
| `#56565c / #d1d1d1` | 4.77 | `#bfc1c9 / #242426` | 8.62 |
| `#56565c / #d6d6d6` | 5.03 | `#bfc1c9 / #39393d` | 6.36 |
| `#56565c / #f2f7ff` | 6.78 | `#bfc1c9 / #404044` | 5.77 |
| `#56565c / #f5f5f7` | 6.69 | `#f5f5f7 / #000000` | 19.29 |
| `#56565c / #fdfdfd` | 7.18 | `#f5f5f7 / #161618` | 16.60 |
| `#56565c / #ffffff` | 7.29 | `#f5f5f7 / #17171b` | 16.36 |
| `#b32f2a / #ffffff` | 6.26 | `#f5f5f7 / #17171b` | 16.47 |
| `#ffffff / #0067d9` | 5.33 | `#f5f5f7 / #182737` | 13.93 |
|  |  | `#f5f5f7 / #1c1c1e` | 15.63 |
|  |  | `#f5f5f7 / #232325` | 14.41 |
|  |  | `#f5f5f7 / #242426` | 14.23 |
|  |  | `#f5f5f7 / #39393d` | 10.50 |
|  |  | `#f5f5f7 / #404044` | 9.53 |
|  |  | `#ff8880 / #000000` | 9.09 |
|  |  | `#ffffff / #076ad1` | 5.26 |
