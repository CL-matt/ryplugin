# ryplugin

`ryplugin` 是面向 `Rhine-Music-Database` 的第三方音源插件独立仓库，用于在不修改主仓 Core-Only 源码的前提下开发、测试并打包 `.rhineplugin` 格式的音源插件。

## 插件列表

| 插件 ID | 版本 | 状态 | 核心能力 |
| --- | --- | --- | --- |
| `rymusic`（推荐） | `0.5.0` | 已实现 | **B 站 + YouTube 聚合插件**：双平台并行搜索、统一本地喜欢列表（仅记录播放器内点赞，不绑定 B 站默认收藏夹）、本地跨平台自建混排歌单 + B 站云收藏夹、网易云/QQ 公开歌单与单曲链接导入并自动匹配播放、播放栏优先音频流/版本策略切换 + 单曲多版本选择记忆、合集简介时间戳自动拼接歌词与本地缓存、双平台互为替代音源、B 站扫码登录与 YouTube TV 设备码授权、客户端内切换无头浏览器 |
| `bilibili` | `0.2.3` | 已实现 | 独立 B 站音源插件（WBI 搜索、直接粘贴 BV 号、多 P 展开、UP 主投稿与收藏夹歌单、B 站音乐榜/综合热门、扫码登录、本地防盗链与闭区间 Range 代理、412 无头浏览器刷新与客户端切换浏览器、关联 MV 与字幕转歌词） |

## 目录结构

```text
ryplugin/
├── package.json                    # 依赖与构建/测试脚本
├── scripts/
│   └── build-plugin.mjs            # esbuild 单文件捆绑、manifest 哈希回写与 .rhineplugin 打包校验
├── rymusic/
│   ├── manifest.json               # B 站 + YouTube 聚合插件清单（schemaVersion: 2, apiVersion: 2.1）
│   ├── src/
│   │   ├── index.mjs               # 聚合插件入口、双平台路由、多版本详情与互为替代音源
│   │   ├── youtube.mjs             # youtubei.js 实时流解析、代理转发、无头 PO Token 与 TV 设备码 OAuth
│   │   ├── external-links.mjs      # 网易云/QQ 公开歌单与单曲链接解析及音源匹配评分
│   │   ├── chapter-lyrics.mjs      # 合集简介时间戳解析、LRCLIB/网易云歌词拼接与磁盘缓存
│   │   └── store.mjs               # 本地喜欢、跨平台自建歌单、单曲优先版本与 YouTube 令牌持久化
│   └── tests/
│       └── rymusic.test.mjs        # 聚合插件单元测试与 Rhine models.cjs 校验测试
├── bilibili/
│   ├── manifest.json               # 独立 B 站插件清单
│   ├── src/
│   │   ├── index.mjs               # B 站插件入口 create(host) 与 dispatchNative 分派
│   │   ├── api.mjs                 # B 站 Web/Player/Space/Fav/Ranking 接口封装
│   │   ├── wbi.mjs                 # WBI 签名、匿名 buvid3/buvid4 与 GenWebTicket 票据缓存
│   │   ├── browser.mjs             # 按用户偏好探测并拉起本机 Edge/Chrome/Brave/Chromium
│   │   ├── proxy.mjs               # 模块级单例 127.0.0.1 防盗链与闭区间 Range 代理
│   │   └── mapper.mjs              # 曲目、歌手、歌单、DASH 音频流、MV 与歌词映射
│   └── tests/
│       └── bilibili.test.mjs       # B 站插件单元测试与 Rhine models.cjs 校验测试
└── dist/                           # 构建与打包输出目录（不纳入版本控制）
```

## 环境要求

- Node.js 18 及以上版本（推荐 Node.js 22+）。
- 同级目录存在 `Rhine-Music-Database` 源码目录（`../Rhine-Music-Database`），打包与测试脚本会引用其中的 `MusicBridge/plugin-package.cjs` 与 `MusicBridge/plugins/sdk/models.cjs` 执行规范校验。

## 安装依赖、测试与打包

在 `ryplugin` 根目录执行以下命令：

```powershell
npm install
```

运行全部单元测试（同时覆盖 `bilibili` 与 `rymusic` 全部核心功能与 `models.cjs` 校验）：

```powershell
npm test
```

打包推荐的 B 站 + YouTube 聚合插件（输出 `dist/rymusic-0.5.0.rhineplugin`）：

```powershell
npm run build:rymusic
```

如需单独打包 B 站插件（输出 `dist/bilibili-0.2.3.rhineplugin`）：

```powershell
npm run build:bilibili
```

构建脚本会自动完成单文件 `esbuild` 捆绑、`sha256` 与 `files[]` 清单写入、静态依赖图检查及 ZIP32 包回读校验。

## 在 Rhine-Music-Database 中安装与使用

1. 打开 `Rhine-Music-Database` 桌面客户端，进入插件管理界面。
2. 选择导入本地插件，选中 `ryplugin/dist/rymusic-0.5.0.rhineplugin`（或 `bilibili-0.2.3.rhineplugin`）并启用。
3. 进入 **设置** -> **音乐来源**，点击切换当前来源为 **B站 & YouTube**（或 **哔哩哔哩**）；同一页面下方可直接切换无头浏览器偏好（`自动选择浏览器`、`Chrome`、`Edge`、`Brave`、`Chromium`）。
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
