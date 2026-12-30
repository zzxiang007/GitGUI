<p align="center">
  <img src="build/icon.png" alt="GitGUI" width="96">
</p>

<h1 align="center">GitGUI</h1>

<p align="center">轻量级 Git 客户端</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.2.0-0071e3" alt="version 0.2.0">
  <img src="https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20x64-6e6e73" alt="platform Windows 10 / 11 x64">
  <img src="https://img.shields.io/badge/language-简体中文-248a3d" alt="language 简体中文">
</p>

GitGUI 是一款面向 Windows 的轻量级 Git 客户端，全中文界面，默认浅色极简，可切换深色模式。只保留日常高频操作——暂存提交、查看历史与分支图、追溯文件改动、同步与合并分支——把自动拉取、提交前检查、冲突处理这些容易出错的环节放进后台。界面底层直接调用本机 Git 命令，不改变仓库原有的任何约定。

## 目录

- [功能特性](#功能特性)
  - [变更与提交](#变更与提交)
  - [提交前自动检查](#提交前自动检查)
  - [历史与分支图](#历史与分支图)
  - [文件与行级归属](#文件与行级归属)
  - [分支、对比与同步](#分支对比与同步)
  - [冲突解决](#冲突解决)
  - [仓库统计](#仓库统计)
  - [性能设计](#性能设计)
  - [自动更新](#自动更新)
- [界面预览](#界面预览)
- [下载安装](#下载安装)
- [使用说明](#使用说明)
  - [快捷键](#快捷键)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [本地开发](#本地开发)
- [构建与发布](#构建与发布)
- [常见问题](#常见问题)
- [声明](#声明)

## 功能特性

### 变更与提交

- 已暂存 / 未暂存分组展示改动，支持筛选、多选（`Ctrl` / `Shift` 点击）、整组暂存 / 取消暂存 / 全部丢弃，`空格` 或双击快速暂存
- 行内 / 并排两种 diff 视图，统一工具栏提供路径、改动数量、上 / 下箭头循环定位、布局切换与外部编辑器打开
- 按 Diff 块暂存 / 取消暂存，长行自动换行
- 提交框按 `类型(模块): 说明` 拼接标题：11 种提交类型前缀（`feat` 新功能、`docs` 文档、`refactor` 重构、`test` 测试、`ci` 持续集成、`revert` 回滚、`fix` 修复、`style` 样式、`perf` 性能、`build` 构建、`chore` 杂项），模块选填、说明必填、补充说明选填，占位符标明必填 / 选填
- 文件右键菜单：与分支对比、暂存 / 取消暂存、丢弃更改、加入 `.gitignore`、查看文件历史、复制路径、在资源管理器中显示

### 提交前自动检查

- 已关联远端的分支在提交前自动拉取；拉取遇到冲突会进入冲突面板并中止本次提交，解决后保留提交说明重新提交即可
- 按项目脚本依次执行 格式化 → 代码检查 → 类型检查：
  - Node 项目读取根 `package.json` 的 `format` / `format:fix` / `fmt` / `fmt:fix`、`lint`、`typecheck` / `type-check` / `check:type`，根据 lock 文件自动选择 pnpm / yarn / bun / npm
  - Flutter 项目（存在 `pubspec.yaml`）对暂存 `.dart` 文件执行 `dart format`，再执行 `flutter analyze`
- 格式化完成后自动重新暂存；任一步失败立即阻断提交，并在提交框内展示步骤与失败输出
- 项目未定义脚本、命令不可用或超时（格式化 120s / 检查 180s）自动跳过，不阻断提交
- 同一文件存在部分暂存时跳过自动格式化，避免把未暂存的改动带入提交

### 历史与分支图

- 三栏布局（提交列表 | 改动文件清单 | 单文件 diff）；提交列表用单张 SVG 连续绘制分支图，按自然日分组
- 两行行式：第一行按提交类型着色并突出说明与引用胶囊，第二行显示作者头像、作者与相对时间
- 提交筛选同时匹配说明、作者、hash 与引用名（`Ctrl+F` 聚焦），选中项被筛掉时自动回到首条匹配
- 提交详情顶部显示可复制的短 hash；文件 diff 可在改动与「完整文件内容」之间切换
- 提交列表与改动文件列可拖拽调宽，双击恢复默认，宽度本地持久化
- 大 diff 使用虚拟滚动，只渲染视口附近 ±10 行；超过 1.5MB 的未跟踪文件、超过 6MB 的 diff 不内联预览；未跟踪文本最多预览前 4000 行

### 文件与行级归属

- 文件树 + 搜索，中间栏在「历史」与「归属（blame）」之间切换，查看单个文件的提交历史
- 选择某次提交后可查看该文件当次改动的 diff 或完整文件内容
- 图片、PDF、音频、视频等二进制文件通过内置预览直接查看

### 分支、对比与同步

- 顶栏分支菜单分「本地 / 远程」两页，支持搜索、新建分支、检出、合并到当前分支、删除本地分支（仅已合并分支允许删除，未合并由 Git 拒绝）；远程分支可检出为本地分支或参与对比
- 切换分支时若未提交改动会导致冲突，弹窗提供「取消 / 放弃改动并切换 / 暂存并切换」
- 对比分支弹窗：选择基准与对比分支（基准可为 HEAD），展示领先 / 落后提交数、文件数与增删行数，按文件查看 diff，可交换对比方向；可将对比分支合并到当前分支，工作区有未提交改动时明确提示并禁用合并
- 与分支对比文件：在「变更」「文件」或「历史」提交详情的文件列表右键选择「与分支对比」，挑选本地或远程分支，对比工作区当前文件（含未提交改动）与该分支最新提交中的同名文件；记住上次选择的分支，支持并排 / 行内切换与改动定位，并明确标注分支无此文件、工作区已删除、二进制或内容一致
- 克隆后若停在 main、远端有 master 且本地没有 master，会直接询问是否「切到 master 并删除 main」；分支菜单也提供同样的一键整理
- 顶栏提供「拉取 / 推送」，拉取会先抓取远端再合并，没有更新时仅完成抓取；无 upstream 的分支显示「发布分支」并自动 `push -u origin`；推送前检查不落后远端且无未完成合并；常见 Git 英文报错会翻译为中文可执行提示，并可在提示条中展开原文
- 后台每 3 分钟静默抓取远端引用，窗口重新获得焦点时自动刷新本地状态，`F5` 手动刷新

### 冲突解决

- 合并分支、拉取、恢复本地改动等场景出现冲突时，统一进入冲突面板，逐块选择「本地 / 远端 / 智能合并 / 保留双方」，也可「全部用本地 / 全部用远端」
- 文本块标注本地 / 远端行号范围；根据 diff3 祖先内容自动识别「只有一边改动 / 两边相同」的块并自动预选；两边改动互不重叠（如相邻行各改各的）时按行智能合并双方修改，并在下方展示合并结果预览；同一行两边改成不同内容不臆测，包含关系只给建议不自动采用；支持「按建议预选」「下一处未选」，也可切到「编辑结果」直接修改完整合并文本
- 确认后自动完成合并提交或拉取，取消则完整回滚
- 覆盖文本冲突、整文件新增 / 删除与二进制冲突；命令行遗留的未完成合并也会在顶部显示状态条，可继续解决或放弃

### 仓库统计

- 通过「更多 → 仓库统计」打开弹窗：提交数、贡献者、净增行数、跟踪文件四项概览，近 26 周提交活跃度热力图与贡献者提交排行

### 性能设计

- 「变更 / 历史 / 文件」三个视图常驻切换，不销毁 DOM 与滚动位置
- Git 多查询并行执行；diff、提交详情按需加载并做 LRU 缓存，悬停文件行时预取 diff
- 暂存 / 取消暂存先乐观更新界面再落盘；自动刷新仅在状态真正变化时更新界面
- 使用软件渲染（`app.disableHardwareAcceleration()`）降低 GPU 进程内存占用

### 自动更新

- 基于 `electron-updater`，启动约 6 秒后及之后每 4 小时静默检查；发现新版本后台下载，顶栏显示「正在下载 vX.Y.Z · N%」，下载完成后变为「重启更新 vX.Y.Z」，点击后静默安装并重启；未点击时正常退出应用也会自动安装
- 更新源优先走 GitHub 加速镜像（`ghproxy.net`），失败自动回退 GitHub 直连；可用环境变量 `GITGUI_UPDATE_FEED` 指定自定义更新源（多个地址用逗号分隔，按顺序回退）
- 「更多 → 检查更新」可手动检查，并提示已是最新版本、正在下载或失败原因

## 界面预览

| 变更 | 历史 |
| --- | --- |
| ![变更页](docs/screenshots/readme-changes.png) | ![历史页](docs/screenshots/readme-history.png) |
| 暂存 / 未暂存分组、diff 与提交框 | 分支图、提交详情与完整文件内容 |

| 文件 | 仓库统计 |
| --- | --- |
| ![文件页](docs/screenshots/readme-explorer.png) | ![仓库统计](docs/screenshots/readme-stats.png) |
| 文件树、文件历史与逐行归属 | 提交活跃度热力图与贡献者排行 |

| 分支菜单 | 对比分支 |
| --- | --- |
| ![分支菜单](docs/screenshots/readme-branch.png) | ![对比分支](docs/screenshots/readme-compare.png) |
| 本地 / 远程分支、新建、检出、合并与删除 | 领先落后统计、文件 diff 与一键合并 |

![与分支对比](docs/screenshots/readme-file-compare.png)

文件与分支对比：右键任意文件，选择分支后对照工作区当前内容与分支最新提交。

![冲突解决](docs/screenshots/readme-conflict.png)

冲突解决：逐块选择本地 / 远端 / 保留双方，全部选定后完成合并，取消则回滚。

## 下载安装

1. 前往 [Releases](https://github.com/zzxiang007/GitGUI/releases) 下载最新安装包：
   - Windows：`GitGUI-<version>-win-x64-setup.exe`
   - Linux（AppImage）：`GitGUI-<version>-linux-x86_64.AppImage`，赋予可执行权限后直接运行
2. Windows 运行安装程序，选择安装目录（默认 `C:\Program Files\GitGUI`，所有用户可用）；Linux 后续版本通过 AppImage 内置更新器自动升级
3. 启动 GitGUI，通过「打开仓库」（`Ctrl+O`）或「克隆仓库」（`Ctrl+Shift+O`）开始使用

**系统要求**：Windows 10 / 11 x64，已安装 Git 并加入 `PATH`。

> 安装包未配置代码签名，Windows SmartScreen 可能提示未知发布者，选择「更多信息 → 仍要运行」即可。应用支持通过 GitHub Releases 自动更新。

## 使用说明

- 首次启动进入欢迎页：打开已有仓库、克隆远程仓库（支持 `https://` 与 `git@` 地址）或从最近仓库继续
- 顶栏左侧显示当前仓库与分支，居中切换「变更 / 历史 / 文件」三个视图，右侧为拉取 / 推送 / 更多菜单与窗口控制按钮
- 点击左上角 Logo 打开关于 GitGUI：名称、版本、检查更新、深色模式切换与重置偏好设置
- 更多菜单：抓取、仓库统计、在资源管理器中打开、关闭仓库
- 变更 / 历史 / 文件三个视图的分栏宽度均可拖拽调整，双击分隔线恢复默认
- 资源管理器与历史详情支持完整文件预览与语法高亮
- 所有确认操作（丢弃更改、删除本地分支、放弃改动并切换、放弃未完成合并）均使用应用内确认弹窗

### 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | 切换 变更 / 历史 / 文件 视图 |
| `Ctrl+O` / `Ctrl+Shift+O` | 打开仓库 / 克隆仓库 |
| `F5` | 刷新本地状态与当前列表 |
| `Ctrl+F` | 历史页聚焦提交筛选框（`↓` 回到列表，`Esc` 清空并返回） |
| `↑` / `↓`、`PageUp` / `PageDown`、`Home` / `End` | 在文件列表或提交列表中移动、翻页 |
| `空格` / 双击文件 | 暂存或取消暂存选中文件（支持多选） |
| `Ctrl+Enter` | 提交（需满足提交前提并通过检查） |
| `Esc` | 关闭弹层 / 弹窗 |
| `Ctrl` / `Shift` + 点击 | 多选文件 |

## 技术栈

| 类别 | 选型 |
| --- | --- |
| 桌面框架 | Electron 33 |
| 界面 | Vue 3 + TypeScript + Vite（electron-vite） |
| Git 能力 | 本机 git CLI，离线 diff3 合并冲突 |
| 文档预览 | pdfjs-dist（PDF）、原生标签（图片 / 音视频） |
| 自动更新 | electron-updater |
| 打包 | electron-builder + NSIS（自绘安装器脚本 `build/installer.nsi`） |
| 包管理 | pnpm |

界面字体使用内置的 Inter 与 Noto Sans SC，等宽内容使用内置的 Cascadia Code；完整文件预览由 highlight.js 提供语法高亮。

## 项目结构

```text
GitGUI/
├─ src/
│  ├─ main/            主进程：窗口与 IPC、git 命令封装、冲突合并、提交前检查、自动更新
│  ├─ preload/         预加载桥接（window.api）
│  ├─ renderer/        Vue 界面：视图、弹窗、菜单、状态管理、样式
│  └─ shared/          主进程与渲染进程共享类型
├─ build/              应用图标、NSIS 安装器脚本、安装器素材与文件夹选择器
├─ scripts/            安装器资源与文件图标生成脚本
├─ docs/screenshots/   README 界面截图
├─ electron.vite.config.ts
├─ package.json
└─ README.md
```

## 本地开发

环境要求：Windows、Node.js 18+、pnpm、Git。

```powershell
pnpm install
pnpm dev        # 开发模式
pnpm start      # 构建后预览
pnpm typecheck  # vue-tsc 类型检查
```

> 若首次安装时 Electron 下载失败：
> `$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'; pnpm rebuild electron`

调试用启动参数：`--repo=<路径>` 启动时打开仓库，`--view=changes|history|explorer|stats` 进入指定视图，`--ui=branch|compare|blame|type|more|open|conflict|confirm` 预先展开对应弹层，`--screenshot=<png>` 渲染后截图并退出（可配合 `--w=`、`--h=` 指定窗口尺寸）。

## 构建与发布

版本号遵循 SemVer（`主版本.次版本.补丁版本`，如 `0.1.0`、`0.1.1`）。每次出包默认递增补丁版本，并同步更新 README 顶部版本徽章；需要升次版本或主版本时使用 `node scripts/dist.mjs win --minor`（或 `--major`，`linux` 同理）；需要同版本重复构建时使用 `node scripts/dist.mjs win --no-bump`（或 `linux`）。

Windows（在 Windows 上执行）：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
pnpm dist          # 等价于 pnpm dist:win，先递增补丁版本再构建
```

Linux（在 Linux 环境执行）：

```bash
pnpm dist:linux    # 先递增补丁版本，再构建 AppImage
```

产物位于 `dist/`：

- `GitGUI-<version>-win-x64-setup.exe`：Windows NSIS 安装包
- `GitGUI-<version>-linux-x86_64.AppImage`：Linux AppImage
- `win-unpacked/`：Windows 免安装目录
- Windows 更新元数据 `latest.yml` + `.blockmap`；Linux 更新元数据 `latest-linux.yml` + `.blockmap`

发布新版本：

1. 执行 `pnpm dist`（或 `pnpm dist:linux`），脚本会自动把 `package.json` 的版本按 SemVer 递增（默认补丁版本，如 `0.1.0` → `0.1.1`）
2. 使用与 `package.json` 一致的版本打标签 `vX.Y.Z` 并推送
3. 创建 GitHub Release（必须正式发布，不能是草稿或预发布），上传该平台安装包与更新元数据：Windows 上传 `GitGUI-<version>-win-x64-setup.exe`、`latest.yml`（`.blockmap` 建议一并上传）；Linux 上传 `GitGUI-<version>-linux-x86_64.AppImage`、`latest-linux.yml`
4. 客户端通过 `releases/latest/download/latest.yml`（Linux 为 `latest-linux.yml`）检查更新，因此**每次新 Release 都必须带上对应平台的更新元数据**；只上传安装包不会触发自动升级

## 常见问题

**提交按钮一直不可用？**
需已暂存文件、提交说明非空、不在游离 HEAD 且没有未完成合并，提交框下方会提示具体原因；提交前自动拉取或检查失败也会阻断提交并在框内展示输出。

**不想让提交前检查阻断提交？**
检查步骤来自项目自身 `package.json` 脚本或 Flutter 工具链；脚本缺失、命令不可用或超时会被自动跳过。

**安装或更新时提示未知发布者？**
安装包未做代码签名，SmartScreen 提示属正常现象，点击「更多信息 → 仍要运行」。

**自动更新没有生效？**
确认对应 Release 已正式发布（非草稿、非预发布）、版本号高于当前安装版本，且已上传安装包与 `latest.yml`（Linux 为 `latest-linux.yml`）；也可在「左上角 Logo → 检查更新」查看失败原因。Linux 自动更新仅对 AppImage 生效。

**是否依赖单独安装的 Git？**
是，GitGUI 直接调用本机 Git，请确保 `git` 命令在 `PATH` 中可用。

## 声明

本项目为个人自用工具，仓库暂未附带开源许可证。Electron、Vue、electron-builder、electron-updater、pdfjs-dist、highlight.js、Inter、Cascadia Code、Noto Sans SC 等归各自作者所有（highlight.js 为 BSD-3-Clause，Inter、Cascadia Code、Noto Sans SC 为 SIL OFL 1.1）；文件图标由本项目 `scripts/sync-file-icons.mjs` 自行绘制生成。
