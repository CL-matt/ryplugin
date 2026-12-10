# ryplugin

`ryplugin` 是面向 `Rhine-Music-Database` 的第三方音源插件独立仓库，用于在不修改主仓 Core-Only 源码的前提下开发、测试并打包 `.rhineplugin` 格式的音源插件。

## 插件列表

| 插件 ID | 版本 | 状态 | 核心能力 |
| --- | --- | --- | --- |
| `rymusic`（推荐） | `0.1.0` | 已实现 | **B 站 + YouTube 聚合插件**：双平台并行搜索、统一本地喜欢列表（不绑定 B 站默认收藏夹）、本地跨平台自建混排歌单 + B 站云收藏夹、双平台互为替代音源、YouTube `youtubei.js` + 代理转发 + 无头浏览器 PO Token + macOS AAC 优先、B 站 412 无头重试与防盗链闭区间 Range 代理 |
| `bilibili` | `0.2.2` | 已实现 | 单纯 B 站音源插件（含 WBI 搜索、扫码登录、收藏夹歌单、关联 MV 与防盗链代理） |

## 目录结构

```text
ryplugin/
├── package.json                # 依赖与构建/测试脚本
├── scripts/
│   └── build-plugin.mjs        # esbuild 单文件捆绑、manifest 哈希回写与 .rhineplugin 打包校验
├── bilibili/
│   ├── manifest.json           # B 站插件清单（schemaVersion: 2, apiVersion: 2.1）
│   ├── src/
│   │   ├── index.mjs           # 插件入口 create(host) 与 dispatchNative 分派
│   │   ├── api.mjs             # B 站 Web/Player/Space/Fav 接口封装
│   │   ├── wbi.mjs             # WBI 签名、匿名 buvid3/buvid4 与 GenWebTicket 票据缓存
│   │   ├── browser.mjs         # 412 风控时按需拉起本机 Edge/Chrome 获取 Cookie
│   │   ├── proxy.mjs           # 模块级单例 127.0.0.1 防盗链与 Range 代理
│   │   └── mapper.mjs          # 曲目、歌手、歌单、音频流、MV 与歌词数据映射
│   └── tests/
│       └── bilibili.test.mjs   # 单元测试与 Rhine models.cjs 校验测试
└── dist/                       # 构建与打包输出目录（不纳入版本控制）
```

## 环境要求

- Node.js 18 及以上版本（推荐 Node.js 22+）。
- 同级目录存在 `Rhine-Music-Database` 源码目录（`../Rhine-Music-Database`），打包与测试脚本会引用其中的 `MusicBridge/plugin-package.cjs` 与 `MusicBridge/plugins/sdk/models.cjs` 执行规范校验。

## 安装依赖与打包

在 `ryplugin` 根目录执行以下命令：

```powershell
npm install
```

运行全部单元测试（含 B 站与 `rymusic` 聚合插件）：

```powershell
npm test
```

捆绑并打包 `.rhineplugin` 安装包（推荐安装聚合插件 `rymusic`）：

```powershell
npm run build:rymusic
```

如需单独打包 B 站插件：

```powershell
npm run build:bilibili
```

构建完成后会在 `dist/` 目录生成 `rymusic-0.1.0.rhineplugin`（或 `bilibili-0.2.2.rhineplugin`），脚本会自动执行单文件 `esbuild` 捆绑、`sha256` 与 `files[]` 清单写入、依赖图检查及 ZIP32 包回读校验。

## 在 Rhine-Music-Database 中安装与使用

1. 打开 `Rhine-Music-Database` 桌面客户端，进入插件管理界面。
2. 选择导入本地插件，选中 `ryplugin/dist/bilibili-0.2.0.rhineplugin` 并确认启用。
3. 进入 **设置** -> **音乐来源**，点击切换当前来源为 **哔哩哔哩**。
4. 切换后即可在主面板中使用以下功能：
   - **扫码登录与收藏夹歌单**：点击登录使用哔哩哔哩 App 扫码确认，登录成功后「我的收藏夹」与「订阅收藏夹」栏会自动列出个人创建的收藏夹及订阅的收藏夹/合集（含私密收藏夹），点击即可当作歌单浏览和播放。
   - **搜索与链接解析**：在搜索框输入关键词、UP 主名称，或直接粘贴 BV 号、`bilibili.com/video/BV...`、UP 主空间链接与收藏夹链接。
   - **多 P 展开**：查看多 P 视频详情时，各分 P 会自动拆分为独立曲目加入列表。
   - **音质切换**：支持 `standard`（64k）、`hq`（132k）、`lossless`（192k）与 `hires`（Hi-Res / 无损），系统在缺失目标档位时自动选用最高可用音频流。
   - **关联 MV 与歌词**：播放 B 站曲目时可在 MV 窗口观看对应视频流（支持清晰度切换）；存在 CC 或 AI 字幕时自动转为时间轴歌词，无字幕时交由主程序跨平台歌词匹配补充。
   - **替代音源**：在设置中开启「可选替代音源」后，可将 `bilibili` 作为无版权或试听受限曲目的替代来源。

## 平台兼容与实现说明

- **B 站防盗链与 macOS AVPlayer 兼容**：`Rhine-Music-Database` 媒体传输层不向第三方插件开放自定义 `Referer` 请求头。`bilibili` 插件在 `MusicBridge` Worker 进程内维护模块级单例 HTTP 代理（监听 `127.0.0.1` 随机端口并调用 `server.unref()`），自动补齐 `Referer: https://www.bilibili.com/` 与浏览器 `User-Agent`，同时原样转发 `Range` / `If-Range` 并保留上游 `206 Partial Content`、`Content-Range` 与 `Accept-Ranges`，确保 Windows/Linux 的 FFmpeg 与 macOS 的 AVPlayer 均可正常播放与拖拽进度。
- **HTTP 412 风控处理与浏览器探测顺序**：请求默认自动补齐首页 `b_nut`、`/x/frontend/finger/spi` 的 `buvid3`/`buvid4`、`GenWebTicket` 的 `bili_ticket` 以及空间接口 `dm_img_*` 参数；若仍返回 HTTP 412，插件会通过 `puppeteer-core` 按需无头启动本机浏览器提取风控 Cookie 并立即关闭浏览器（Windows 依次查找 Edge、Chrome；macOS 依次查找 Chrome、Edge、Chromium；Linux 依次查找 Chrome、Chromium、Edge；也可通过环境变量 `RHINE_BROWSER_EXECUTABLE` 指定路径）。
