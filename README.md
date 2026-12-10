# ryplugin

`ryplugin` 是面向 `Rhine-Music-Database` 的第三方音源插件独立仓库，用于在不修改主仓 Core-Only 源码的前提下开发、测试并打包 `.rhineplugin` 格式的音源插件。

## 插件列表

| 插件 ID | 版本 | 状态 | 核心能力 |
| --- | --- | --- | --- |
| `bilibili` | `0.1.0` | 已实现 | WBI 搜索、直接粘贴 BV 号、多 P 拆分、UP 主投稿与公开收藏夹展开、DASH 多档位音频流、本地防盗链代理（支持 `Range` 与 `206 Partial Content`）、关联 MV、CC/AI 字幕转歌词、替代音源 |
| `youtube` | 规划中 | 待开发 | `youtubei.js` 实时流解析、系统代理转发、macOS AAC 兼容、本地无头浏览器 PO Token |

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
│   │   ├── wbi.mjs             # WBI 签名与匿名 buvid3/buvid4 缓存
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

运行 B 站插件单元测试（包含 WBI 签名、本地代理 `Range`/`206` 响应及宿主数据模型校验）：

```powershell
npm run test:bilibili
```

捆绑并打包 `.rhineplugin` 安装包：

```powershell
npm run build:bilibili
```

构建完成后会在 `dist/` 目录生成 `bilibili-0.1.0.rhineplugin`，脚本会自动执行单文件 `esbuild` 捆绑、`sha256` 与 `files[]` 清单写入、依赖图检查及 ZIP32 包回读校验。

## 在 Rhine-Music-Database 中安装与使用

1. 打开 `Rhine-Music-Database` 桌面客户端，进入插件管理界面。
2. 选择导入本地插件，选中 `ryplugin/dist/bilibili-0.1.0.rhineplugin` 并确认启用。
3. 启用后即可在主面板中使用以下功能：
   - **搜索与链接解析**：在搜索框输入关键词、UP 主名称，或直接粘贴 BV 号、`bilibili.com/video/BV...`、UP 主空间链接与公开收藏夹链接。
   - **多 P 展开**：查看多 P 视频详情时，各分 P 会自动拆分为独立曲目加入列表。
   - **音质切换**：支持 `standard`（64k）、`hq`（132k）、`lossless`（192k）与 `hires`（Hi-Res / 无损），系统在缺失目标档位时自动选用最高可用音频流。
   - **关联 MV 与歌词**：播放 B 站曲目时可在 MV 窗口观看对应视频流（支持清晰度切换）；存在 CC 或 AI 字幕时自动转为时间轴歌词，无字幕时交由主程序跨平台歌词匹配补充。
   - **替代音源**：在设置中开启「可选替代音源」后，可将 `bilibili` 作为无版权或试听受限曲目的替代来源。

## 平台兼容与实现说明

- **B 站防盗链与 macOS AVPlayer 兼容**：`Rhine-Music-Database` 媒体传输层不向第三方插件开放自定义 `Referer` 请求头。`bilibili` 插件在 `MusicBridge` Worker 进程内维护模块级单例 HTTP 代理（监听 `127.0.0.1` 随机端口并调用 `server.unref()`），自动补齐 `Referer: https://www.bilibili.com/` 与浏览器 `User-Agent`，同时原样转发 `Range` / `If-Range` 并保留上游 `206 Partial Content`、`Content-Range` 与 `Accept-Ranges`，确保 Windows/Linux 的 FFmpeg 与 macOS 的 AVPlayer 均可正常播放与拖拽进度。
- **权限与账号范围**：当前 `bilibili@0.1.0` 为免登录模式，仅访问公开视频、公开 UP 主投稿与公开收藏夹，不包含扫码登录或个人私有收藏夹读写。
