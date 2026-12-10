# ryplugin

`ryplugin` 是面向 `Rhine-Music-Database` 的独立第三方社区音源插件仓库，与 `Rhine-Music-Database` 官方项目无隶属关系。本仓库用于开发、测试并打包 `.rhineplugin` 格式插件，不修改主仓 Core-Only 源码，且插件 ID（`rymusic`）可与官方市场其他插件共存。

## 快速安装（普通用户，无需 Node.js）

1. 前往本仓库的 **GitHub Releases** 页面，下载最新版本的 `rymusic-x.y.z.rhineplugin`（可按附带的 `.sha256` 文件校验完整性）。
2. 打开 `Rhine-Music-Database` 桌面客户端，进入插件管理界面，选择 **导入本地插件** 并选中刚下载的 `.rhineplugin` 文件启用。
3. 进入 **设置** -> **音乐来源**，切换为 **B站 & YouTube** 即可开始使用（同一页面下方可切换无头浏览器偏好）。

## 插件说明

| 插件 ID | 版本 | 状态 | 核心能力 |
| --- | --- | --- | --- |
| `rymusic` | `0.5.2` | 已实现 | **B 站 + YouTube 聚合插件**：双平台并行搜索、统一本地喜欢列表（仅记录播放器内点赞，不绑定 B 站默认收藏夹）、本地跨平台自建混排歌单 + B 站云收藏夹、网易云/QQ 公开歌单与单曲链接导入并自动匹配播放、播放栏优先音频流/版本策略切换 + 单曲多版本选择记忆、合集简介时间戳自动拼接歌词与本地缓存、双平台互为替代音源、B 站扫码登录与 YouTube TV 设备码授权、客户端内切换无头浏览器 |

## 目录结构

```text
ryplugin/
├── LICENSE                         # MIT 开源协议
├── package.json                    # 依赖与构建/测试脚本
├── .github/workflows/
│   └── release.yml                 # 打 v* 标签时自动测试、打包并发布 GitHub Release
├── scripts/
│   └── build-plugin.mjs            # esbuild 单文件捆绑、manifest 哈希回写与 .rhineplugin/.sha256 打包校验
├── rymusic/
│   ├── manifest.json               # B 站 + YouTube 聚合插件清单（schemaVersion: 2, apiVersion: 2.1）
│   ├── THIRD-PARTY-NOTICES.md      # 内嵌第三方开源组件许可声明
│   ├── sbom.cdx.json               # CycloneDX 1.5 软件物料清单
│   ├── src/
│   │   ├── index.mjs               # 聚合插件入口、双平台路由、多版本详情与互为替代音源
│   │   ├── youtube.mjs             # youtubei.js 实时流解析、代理转发、无头 PO Token 与 TV 设备码 OAuth
│   │   ├── external-links.mjs      # 网易云/QQ 公开歌单与单曲链接解析及音源匹配评分
│   │   ├── chapter-lyrics.mjs      # 合集简介时间戳解析、LRCLIB/网易云歌词拼接与磁盘缓存
│   │   ├── store.mjs               # 本地喜欢、跨平台自建歌单、单曲优先版本与 YouTube 令牌持久化
│   │   └── bilibili/               # 内置 B 站模块（API、WBI、防盗链 Range 代理、无头浏览器、映射器）
│   └── tests/
│       ├── rymusic.test.mjs        # 聚合插件单元测试与 Rhine models.cjs 校验测试
│       └── bilibili.test.mjs       # B 站子模块与本地代理单元测试
└── dist/                           # 构建与打包输出目录（不纳入版本控制）
```

## 开发者本地构建与打包

环境要求：
- Node.js 18 及以上版本（推荐 Node.js 22+）。
- 同级目录存在 `Rhine-Music-Database` 源码目录（`../Rhine-Music-Database`），或通过环境变量 `RHINE_ROOT` 指定其路径；打包与测试脚本会引用其中的 `MusicBridge/plugin-package.cjs` 与 `MusicBridge/plugins/sdk/models.cjs` 执行规范校验。

在 `ryplugin` 根目录执行以下命令：

```powershell
npm install
```

运行全部单元测试（同时覆盖 `rymusic` 聚合逻辑与 B 站子模块）：

```powershell
npm test
```

打包 B 站 + YouTube 聚合插件（输出 `dist/rymusic-0.5.2.rhineplugin` 与 `dist/rymusic-0.5.2.rhineplugin.sha256`）：

```powershell
npm run build
```

构建脚本会自动完成单文件 `esbuild` 捆绑、`sha256` 与 `files[]` 清单写入、静态依赖图检查、ZIP32 包回读校验与 `.sha256` 校验文件生成。推送 `v*` 标签（如 `git tag v0.5.2`）后，GitHub Actions 会自动执行测试、打包并发布 Release。

## 在 Rhine-Music-Database 中安装与使用

1. 打开 `Rhine-Music-Database` 桌面客户端，进入插件管理界面。
2. 选择导入本地插件，选中 `ryplugin/dist/rymusic-0.5.2.rhineplugin` 并启用。
3. 进入 **设置** -> **音乐来源**，点击切换当前来源为 **B站 & YouTube**；同一页面下方可直接切换无头浏览器偏好（`自动选择浏览器`、`Chrome`、`Edge`、`Brave`、`Chromium`）。
4. 切换后即可在主面板使用以下功能：
   - **双平台搜索与链接导入**：输入关键词可同时搜索 B 站与 YouTube；在检索框直接粘贴以下链接可自动解析展开：
     - B 站视频 BV 号 / `bilibili.com/video/BV...`、UP 主空间 `space.bilibili.com/<mid>`、收藏夹链接
     - YouTube 视频 `youtube.com/watch?v=...` / `youtu.be/...`、公开歌单 `playlist?list=...`
     - 网易云音乐公开歌单/单曲链接（`music.163.com`、`y.music.163.com`）与 QQ 音乐公开歌单/单曲链接（`y.qq.com`、`i.y.qq.com`），点播时自动匹配 B 站或 YouTube 音源播放
   - **统一喜欢列表与本地跨平台歌单**：在播放器中点击喜欢的 B 站、YouTube 或导入曲目统一保存在本机 `$dataDir/rymusic-store.json`（不修改 B 站默认收藏夹）；支持创建、重命名、删除本地混排歌单并自由增删两个平台的曲目。
   - **B 站扫码登录与 YouTube 设备授权**：在登录窗口可分别选择 **B 站扫码登录**（独立会话，不顶替日常浏览器登录态，解锁 B 站云收藏夹与高码率音频）或 **YouTube 设备授权**（扫码打开 `google.com/device` 确认，令牌自动保存并刷新；YouTube 日常公开内容默认免登录即可使用）。
   - **优先音频流与单曲多版本选择**：
     - 播放栏音质菜单支持切换 `B 站原版 · Hi-Res FLAC`、`B 站原版 · 杜比全景声`、`B 站原版 · 192K AAC`、`B 站原版 · 132K 高清`、`B 站 Live 现场优先`、`YouTube 音频流优先` 与 `标准 64K 省流`。
     - 打开导入单曲（网易云/QQ）详情时，自动列出 B 站（前 8 条）与 YouTube（前 3 条）候选版本供试听；点击播放任一候选版本后自动记住该版本，后续直接点播该曲目优先播放已选版本。
   - **合集简介时间戳歌词与本地缓存**：播放包含曲目时间戳简介（如 `00:00 晴天 - 周杰伦`、`[04:30] 夜曲`）的 B 站或 YouTube 合集长视频时，自动解析各曲区间并并发从 LRCLIB / 网易云拉取 LRC 歌词，按偏移拼接为单一时间轴歌词，并将结果缓存在 `$dataDir/lyrics-cache/`（30 天有效），下次播放直接从本地读取。
   - **关联 MV、字幕歌词与替代音源**：支持播放 B 站/YouTube 关联 MV 与字幕转歌词；开启设置中的「可选替代音源」后，B 站与 YouTube 任一平台播放失败会自动去另一平台检索替代流。

## 平台兼容与实现说明

- **B 站防盗链与闭区间 Range 代理**：`Rhine-Music-Database` 媒体传输层不向插件开放自定义 `Referer` 请求头，且 B 站部分 CDN 节点会拒绝无 `Range` 或开放式 `Range: bytes=0-` 并返回 HTTP 403。插件在 `MusicBridge` Worker 进程内维护模块级单例 HTTP 代理（监听 `127.0.0.1` 随机端口并调用 `server.unref()`），自动补齐 `Referer` 与 `User-Agent`，对开放式 `Range` 先以 `bytes=0-0` 探测总长度再改写为闭区间 `bytes=<start>-<total-1>`，并补齐 `.m4a`/`.flac`/`.mp4` 扩展名与 `Content-Type`，同时支持主/备用 CDN 节点切换，兼容 Windows/Linux FFmpeg 与 macOS AVPlayer。
- **macOS YouTube 音频兼容**：macOS 平台（AVPlayer 原生不支持 WebM/Opus）下自动优先筛选 YouTube 的 `mp4/m4a`（AAC）音频流。
- **无头浏览器探测与风控处理**：B 站请求默认补齐首页 `b_nut`、`buvid3`/`buvid4`、`GenWebTicket`（`bili_ticket`）与空间接口 `dm_img_*` 参数，遇到 HTTP 412 时按需拉起无头浏览器取 Cookie 后立即关闭；YouTube 遇到风控时按需拉起无头浏览器提取 PO Token。默认探测顺序为 Windows 优先 Edge、macOS/Linux 优先 Chrome，可在客户端 **设置** -> **音乐来源** 中切换，或通过环境变量 `RHINE_BROWSER_EXECUTABLE` 指定自定义浏览器路径。

## 致谢与开源依赖

- 宿主客户端：本插件基于 [Rhine-Music-Database](https://github.com/Rhine-Music-Database/Rhine-Music-Database) 插件 SDK v2.1 开发，需配合该桌面客户端使用。
- 内嵌第三方开源库：
  - [youtubei.js](https://github.com/LuanRT/YouTube.js)（MIT License）
  - [puppeteer-core](https://github.com/puppeteer/puppeteer)（Apache-2.0 License）
  - [undici](https://github.com/nodejs/undici)（MIT License）
- 开发构建工具：[esbuild](https://github.com/evanw/esbuild)（MIT License）。

## 独立声明与免责声明

- 本项目为独立社区第三方插件，与 `Rhine-Music-Database` 官方及 B 站、YouTube、网易云音乐、QQ 音乐均无任何隶属或授权关系。
- 插件仅在本地客户端调用各平台公开接口与用户自主授权的会话，不存储、不中转、不分发任何受版权保护的音视频文件；所有登录凭据与本地歌单数据均保存在用户本机。
- 请遵守各内容平台的服务条款与当地法律法规，仅限个人学习与合理试听使用。本项目按 [LICENSE](LICENSE)（MIT 协议）开源。
