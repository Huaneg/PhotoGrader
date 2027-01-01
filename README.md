# PhotoGrader

**把照片的评分与提示词写进照片自己身上** —— 一个本地优先的 PNG / JPEG / WebP 图片筛选与重复清理工具。

基于 .NET 8 + WPF + WebView2，界面参照 Lightroom 的筛选工作流：星级、旗标、彩色标签三个维度正交打分，配合目录树、快速审阅、多维排序和内容级重复检测，用来快速过一遍成百上千张图。

**当前版本：v1.1.0** · [下载最新版](https://github.com/Huaneg/PhotoGrader/releases/latest) · [查看更新日志](#更新日志)

![主界面](docs/screenshot.png)

---

## 核心特性

### 评分直接存进图片文件，不依赖任何数据库

这是它与多数同类工具最大的区别。每张图的星级 / 旗标 / 标签被序列化成 JSON，
写进图片文件自身。三种容器各有自己的私有装载位置，像素数据一律不动、不做任何重编码：

| 容器 | 评分位置 | 提示词位置 |
| --- | --- | --- |
| PNG | 尾部自定义 `iTXt` 块（keyword = `PhotoGrader`） | 评分块紧前方的私有块 `pGpX`（可变长） |
| JPEG | 首个 `SOS` 之前的私有 `APP15` 段（标签 `PGGR`，定长 520 字节） | 同区私有 `APP15` 段（标签 `PGPR`） |
| WebP | RIFF 私有块（FourCC `PGGR`） | RIFF 私有块（FourCC `PGPR`） |

- **零外部依赖** —— 没有 sidecar 文件、没有 SQLite、没有隐藏目录。把图片单独拷走，评分和提示词跟着走。
- **其他软件照常打开** —— 私有块/段都放在标准容器允许「未知数据」的位置，标准解码器直接跳过；实测 Windows 图像解码器写入前后解码出的像素哈希完全一致。
- **写入可校验** —— 每个块都带 CRC-32；被截断或损坏时能识别出来，不会静默读出脏数据。
- **PNG 仍是定长** —— 评分块固定 512 字节，位置恒等于「文件长度 − 536」，读与覆盖都是一次定位；提示词块的字节数记在评分 JSON 的 `pl` 字段里，读取同样只需两次定位，不扫描整个文件。
- **不二次压缩** —— JPEG / WebP 的评分与提示词写入只搬字节：JPEG 首次写入会在 `SOS` 前插入段并整文件重写一次（不重编码），之后定长原地覆盖；WebP 在 RIFF 末尾追加块并修正总长度。

### 导入 gpt-image-playground 备份包

顶栏「导入备份」按钮可以一次选中多卷 zip：

- 自动从第 1 卷的 `manifest.json` 读取全部任务提示词（该导出格式只有第 1 卷带 `tasks`，图片按卷分散）；
- 按清单的「输出标识 → 包内路径」把提示词写进对应图片自身（清单里的标识并非包内文件的 SHA-256，实测对不上，因此以路径为准）；
- 图片落到 `<图库根>/导入`，保留原始 `task-<id>.png` 文件名，同名不同内容自动追加「 (2)」；重复导入会按任务号跳过已导入的文件；
- 只导任务输出图，参考图与 `thumbnails/` 不保存；文件时间设为任务生成时间；
- 导入期间界面弹出进度面板（阶段、第几卷、已扫描 / 已导入、百分比），完成后显示导入 / 跳过 / 失败 / 缺失的汇总；
- 完成后在目标目录写一份 `import-report.json`（导入数、跳过数、缺失输出等）。

### 在展示模式里看提示词

双击图片打开展示模式，如果这张图里带私有提示词，右侧会出现「生图提示词」面板：
全文可滚动、可一键复制，底部标注模型、任务号与生成时间。没有提示词的图片不会出现这个面板。

### 内容级重复检测

按 MD5 找出内容完全相同的文件（不是靠文件名或体积猜测），逐个比对后可选：

| 操作 | 效果 |
| --- | --- |
| **移除本张** | 把当前这张移出，自动顺势看下一张 |
| **移除重复** | 保留当前这张，把其余重复件全部移出 |

被移出的文件落到图库根下的 `_duplicates_MD5/`，**该目录不参与后续扫描**，避免归档件被反复检测出来。

### 三维正交评分（对齐 Lightroom）

| 维度 | 取值 | 快捷键 |
| --- | --- | --- |
| **星级** | 0 ~ 5 星，0 = 未评分 | `1` ~ `5` 定星，`0` 清除 |
| **旗标** | 留用 / 未标记 / 排除 | `P` 留用，`X` 排除，`U` 清除所有标记 |
| **彩色标签** | 红 / 黄 / 绿 / 蓝 / 紫 | `R` `Y` `G` `B` `V` |

三者互相独立，可自由组合筛选。

### 顺手的浏览与筛选

- **两种布局**：自适应流式图片墙（保持原始宽高比）／紧凑对齐网格，缩略图尺寸 120–320px 无级调节
- **多维排序**：支持按文件系统真实创建时间（`CreationTimeUtc`，默认降序最新优先，支持升序）、文件名、文件大小与扫描默认顺序排列
- **目录树**：按真实目录层级呈现，父子关系一目了然，选中某目录会一并纳入其所有子目录
- **快速审阅**：留用 / 排除 / 未审阅 / 重复组，一键切换
- **灯箱**：双击大图预览，`←` `→` 或滚轮连续翻页，翻页时同步刷新重复检测结果；全屏平滑弹性过渡与退场安全防护
- **多选与内部拖放**：`Ctrl` 点选、`Shift` 范围选择，支持批量打分与拖拽到左侧目录/彩色标签归类（具备会话代世代次隔离与宿主安全防御）
- **排除即灰显**：被标记为排除的图片在墙上直接降饱和度显示，一眼可辨

### 为大批量图库做的性能取舍

首次扫描 7000+ 张 4~5 MB 的 PNG 是重活，因此分三层处理：

- **索引缓存** —— 先只取文件的修改时间与大小（不打开文件），与 `.pgcache/index.bin` 比对，只有新增或被改动的文件才真正去读尾部 536 字节。创建时间由文件系统枚举实时提供，不依赖亦不写入缓存文件。二次启动几乎瞬时完成。
- **缩略图按需解码** —— 用 WIC 的 `DecodePixelWidth` 直接按目标宽度解码，避免先解出全分辨率位图再缩放。
- **两级缩略图缓存** —— 落盘到 `.pgcache/thumbs`，内存再压一层 512 张的 LRU。

缓存都是**可丢弃数据**，删掉只会导致下次重新生成，不影响任何评分。

---

## 技术栈

| 层 | 技术 |
| --- | --- |
| 运行时 | .NET 8（`net8.0-windows`）· C# 12 |
| 界面宿主 | WPF + WebView2（`Microsoft.Web.WebView2` 1.0.4191.47） |
| 前端界面 | React 19 + TypeScript + Vite + Arc 设计系统组件与物理动效令牌 |
| 核心逻辑 | 独立的 `PhotoGrader.Core` 类库，不依赖 WPF |
| 测试体系 | xUnit（Core 业务测试）+ Python WebView2 真实端到端自动化 + PowerShell 发布门禁套件 |

### 前端与构建体系说明

- **源码与产物分层**：
  - 前端源代码位于 `src/PhotoGrader.App/ClientApp`，基于 React 19、TypeScript 与 Vite 开发；
  - `ClientApp/dist` 为 Vite 生产构建产物；
  - `wwwroot/` 为程序集内嵌资源与回环 HTTP 服务的逻辑命名空间。
- **依赖与运行要求**：
  - **编译阶段**：需要 Node.js (>=20) 与 npm。MSBuild 在编译项目时会自动执行 `npm ci`、`npm run build`，并通过 `verify-dist.mjs` 门禁脚本严格校验 HTML 真实引用的 JS/CSS bundle、字体与 Arc MIT 许可证完整性，若引用缺失或文件为空将立即终止构建或触发自愈；
  - **发行与运行阶段**：生成的前端静态产物被完整内嵌进 `PhotoGrader.App.exe`，启动时由本地回环服务在内存中直接提供，**最终发行运行完全不需要 Node.js 或 npm 环境**。

### Arc UI 库集成说明

PhotoGrader 接入并遵循 [arc-library](https://github.com/kuratlielia/arc-library)（Commit `fff39c0`，MIT License）：
1. **直接复用原生组件**：
   - `Button`：具备 Arc 弹簧按压微交互、加载中状态平滑过渡、多种尺寸与视觉变体；
   - `SegmentedControl`：采用 Motion `LayoutGroup` 与 `motionTokens.spring.morph` 打造流动背景滑块。
2. **物理动效令牌深度适配**：
   - 采用 Arc `motion-tokens.ts` 物理动效参数（弹簧系数与缓动曲线），原生适配到照片打标微弹动效、上下文菜单手势拦截与退场门禁、全屏灯箱进出与快捷键速查模态面板。
3. **减弱动效（prefers-reduced-motion）无障碍响应**：
   - 宿主与前端全面支持系统级减弱动效偏好，消除位移与缩放，保持 0 残余变换。

---

## 项目结构

```
PhotoGrader/
├── src/
│   ├── PhotoGrader.Core/          # 纯业务逻辑，无 UI 依赖，可单独测试
│   │   ├── PhotoLibrary.cs        #   图库扫描、索引比对、重复检测、归档
│   │   ├── ImageContainers.cs     #   PNG / JPEG / WebP 容器识别与扩展名白名单
│   │   ├── PngMetadataStore.cs    #   PNG 的评分与提示词读写
│   │   ├── JpegMetadataStore.cs   #   JPEG（APP15 段）的评分与提示词读写
│   │   ├── WebpMetadataStore.cs   #   WebP（RIFF 块）的评分与提示词读写
│   │   ├── GradeStore.cs          #   评分读写入口（按容器分发）
│   │   ├── PromptStore.cs         #   提示词读写入口（按容器分发）
│   │   ├── PngTailCodec.cs        #   PNG 尾部 iTXt 块的编解码
│   │   ├── PngPromptCodec.cs      #   PNG 私有提示词块 pGpX 的编解码
│   │   ├── GradeJsonCodec.cs      #   评分 JSON（v/r/f/l/t/p/pl）
│   │   ├── PromptRecord.cs        #   提示词数据模型
│   │   ├── BackupImporter.cs      #   多卷备份包导入
│   │   ├── GradeRecord.cs         #   评分数据模型
│   │   ├── GradeIndexFile.cs      #   索引缓存的落盘格式
│   │   ├── PhotoEntry.cs          #   单张图运行时模型（含创建时间与修改时间）
│   │   ├── FileHasher.cs          #   MD5
│   │   ├── FileMover.cs           #   归档移动
│   │   ├── FileDeleter.cs         #   删除（走系统回收站）
│   │   ├── AppSettings.cs         #   应用设置的读写（记住图库路径）
│   │   └── Crc32.cs
│   └── PhotoGrader.App/           # WPF 宿主工程
│       ├── MainWindow.xaml(.cs)   #   窗口、消息通道与通信门禁
│       ├── Services/
│       │   ├── MiniHttpServer.cs  #   回环 HTTP 服务
│       │   ├── EmbeddedWebAssets.cs #  内嵌前端资源的内存读取（单文件发布用）
│       │   └── ThumbnailService.cs#   缩略图生成与两级缓存
│       └── ClientApp/             # 前端工程源码（React 19 + Arc + Vite）
│           ├── src/               #   React 组件、状态、Arc 令牌与组件
│           │   └── components/
│           │       ├── Lightbox.tsx       # 展示模式（含右侧提示词面板）
│           │       └── ImportOverlay.tsx  # 备份包导入进度/结果面板
│           ├── scripts/           #   verify-dist.mjs 前端产物完整性构建门禁
│           ├── index.html         #   正式单页入口
│           ├── package.json
│           └── vite.config.ts
├── tests/PhotoGrader.Core.Tests/  # xUnit 测试套件（121 项测试）
├── tools/                         # 开发与自动化验收工具
│   ├── PhotoGrader.Import/         #   命令行导入与解码校验（import / verify / smoke / scan）
│   ├── test_stage2_ui.py          #   真实 WebView2 运行时端到端验收与全量交互回归
│   └── test_regression_suite.ps1  #   构建门禁、产物恢复与发布全量验证集
├── dn.sh                          # dotnet 构建包装脚本
└── publish.sh                     # 单文件 exe 发布脚本
```

---

## 快速开始

### 直接下载（普通用户）

前往 [Releases](https://github.com/Huaneg/PhotoGrader/releases) 页面下载最新的 `PhotoGrader.App.exe`（v1.1.0，约 10.3 MB，单文件 exe，无需安装）。

运行前请确认机器已安装：

- [.NET 8 桌面运行时](https://dotnet.microsoft.com/download/dotnet/8.0)（Desktop Runtime，**不是** SDK）
- WebView2 Runtime（Windows 11 及较新的 Windows 10 已预装）

### 环境要求

- **操作系统**：Windows 10 / 11 (x64)
- **开发与构建依赖**：
  - **.NET 8 SDK**（或更高版本，能构建 `net8.0-windows` 目标）
  - **Node.js >= 20**（仅用于前端构建阶段）
- **目标运行依赖（最终用户机器）**：
  - **.NET 8 Desktop Runtime**（[.NET 8 桌面运行时](https://dotnet.microsoft.com/download/dotnet/8.0)）
  - **WebView2 Runtime**（Win11 及较新的 Win10 已随系统预装；若缺失可从微软官网获取）

### 构建与运行

```bash
git clone https://github.com/Huaneg/PhotoGrader.git
cd PhotoGrader

dotnet build
dotnet run --project src/PhotoGrader.App
```

> MSBuild 会在编译时自动触发 `src/PhotoGrader.App/ClientApp` 的前端构建，
> 并将产物动态内嵌进程序集。也可以单独在 ClientApp 目录下运行 `npm run build` 或 `npm run typecheck`。
>
> 在 Git Bash 里若遇到 NuGet 报 `Value cannot be null. (Parameter 'path1')`，
> 是因为会话缺少部分 Windows 环境变量。用仓库里的包装脚本代替 `dotnet` 即可：
> `./dn.sh build` / `./dn.sh test`

### 自动化测试与质量验收

```bash
# 1. 核心业务单元测试（121 项全部通过）
dotnet test

# 2. 真实 WebView2 运行时端到端验收与全量交互回归
python tools/test_stage2_ui.py

# 3. 构建门禁、产物恢复与单文件发布全量验证集
pwsh -NoProfile -ExecutionPolicy Bypass -File tools/test_regression_suite.ps1
```

---

## 发布成单个 exe

```bash
./publish.sh
```

产物：`src/PhotoGrader.App/bin/Release/net8.0-windows/win-x64/publish/PhotoGrader.App.exe`

**目录里只有这一颗 exe**，没有任何附属文件 —— 前端资源（HTML / CSS / JS / 字体 / Arc 许可证）
已内嵌进程序集，启动时直接从内存提供给内置的 Web 服务，不再依赖外部的 `wwwroot` 目录。

| 方式 | 体积 | 目标机器要求 |
| --- | --- | --- |
| **默认（当前配置）** | 约 **10.3 MB** | 需已安装 [.NET 8 桌面运行时](https://dotnet.microsoft.com/download/dotnet/8.0) 与 WebView2 Runtime |
| 自包含 | 约 150 MB | 内置 .NET 运行时，仅需系统具备 WebView2 Runtime |

---

## 命令行参数

| 参数 | 说明 |
| --- | --- |
| `--root <路径>` | 临时指定图库根目录（调试用，**不会被记住**） |

省略 `--root` 时，按以下优先级决定加载哪个目录：

1. **上次选择过的目录** —— 记在 `%APPDATA%\PhotoGrader\settings.json`
2. **系统「图片」文件夹** —— 走 Windows API 解析，不写死路径，换机器、换用户名都成立
3. 用户主目录下的 `Pictures`（极少数情况下的兜底）

### 调试与自动化参数

这些参数用于自动化测试与界面调试，日常使用不需要：

| 参数 | 说明 |
| --- | --- |
| `--capture <png>` | 启动后等待界面稳定，用 WebView2 的截图接口保存为 PNG（不受窗口遮挡影响） |
| `--lightbox <索引>` | 截图前先打开指定索引的灯箱 |
| `--eval "<js>"` | 截图前执行一段 JS，可重复传入多次，按顺序执行。**必须是单行** |
| `--region x,y,w,h,scale` | 只导出指定区域并放大，便于核对细节 |
| `--exit-on-capture` | 截图完成后自动退出，便于自动化脚本流水线 |
| `--reduced-motion` | 启用 prefers-reduced-motion 浏览器级仿真 |

示例：

```bash
PhotoGrader.App.exe --root "E:\Photos" --capture shot.png --lightbox 0
```

---

## 快捷键

| 分类 | 按键 | 作用 |
| --- | --- | --- |
| **评分** | `1` ~ `5` | 设置 1~5 星 |
| | `0` | 清除星级 |
| | `P` / `X` / `U` | 标记留用 / 排除 / 清除所有标记 |
| | `R` `Y` `G` `B` `V` | 红 / 黄 / 绿 / 蓝 / 紫标签 |
| **筛选** | `Shift+1~5` | 按星级筛选 |
| | `Shift+P` / `Shift+X` / `Shift+U` | 按旗标筛选 |
| | `Shift+R/Y/G/B/V` | 按彩色标签筛选 |
| | `Ctrl+F` | 聚焦搜索框 |
| | `Shift+A` | 清除全部筛选 |
| | `Ctrl+A` | 全选当前视图 |
| **浏览** | `双击` | 打开灯箱 |
| | `←` `→` | 上一张 / 下一张 |
| | `滚轮` | 灯箱内切换图片 |
| | `Ctrl` / `Shift` + 点击 | 多选 / 范围选择 |
| | `右键` | 上下文菜单 |
| | `Esc` | 关闭灯箱 / 菜单 |

界面右上角有快捷键速查面板，随时可查。

---

## 数据存放位置

全部落在图库根目录下，**不会污染系统其他位置**：

```
<图库根>/
├── .pgcache/              # 缓存，可随时删除
│   ├── index.bin          #   索引缓存（mtime + 大小 + 像素尺寸 + MD5 + 已读到的评分；注：创建时间不存入 index.bin，始终由文件系统枚举实时提供）
│   └── thumbs/            #   缩略图
├── _duplicates_MD5/       # 归档的重复文件，不参与扫描
└── 你的照片...
```

评分与提示词本身**不在**这些目录里 —— 它们在每张图片文件自己的私有块/段里。删掉 `.pgcache/` 只是让下次启动慢一点。

另有少量应用级数据放在 `%APPDATA%\PhotoGrader\`：

| 文件 | 说明 |
| --- | --- |
| `settings.json` | 记住你上次选的图库目录 |
| `photograder.log` | 运行日志。放在这里而不是 exe 旁边，是因为单文件分发时 exe 可能被放进没有写权限的目录 |

---

## 已知限制

- **支持 PNG / JPEG / WebP**，TIFF / HEIC 等不会被载入。
- JPEG 的评分首次写入需要整文件重写一次（在 `SOS` 前插入段，不重编码）；之后同一文件再改评分是定长原地覆盖。示例图库 4.8 万张 JPEG 若逐张首次打分，I/O 量会明显大于 PNG。
- WebP 的缩略图依赖系统 WebP 解码器（Windows 10/11 通常已含；缺失时该图无法显示缩略图，但读写仍然可用）。
- 窗口当前为桌面端固定布局，未做手机小屏适配。

---

## 更新日志

### v1.1.0（2027-01-01）

**新功能**

- **导入 gpt-image-playground 备份包**：顶栏「导入备份」支持一次选中多卷 zip，自动从第 1 卷的 `manifest.json` 提取全部任务提示词并写入对应的输出图；图片落盘到 `<图库根>/导入`，跳过参考图与 `thumbnails/`，保留原始文件名
- **JPEG / WebP 原生私有写入**：评分与提示词不再局限于 PNG —— JPEG 写入 `APP15` 私有段，WebP 写入 RIFF 私有块；不转码、不重编码，其他看图软件照常打开
- **导入进度面板**：导入期间显示当前阶段、第几卷、已扫描 / 已导入、百分比，完成后给出导入 / 跳过 / 失败 / 缺失的汇总
- **展示模式「生图提示词」面板**：双击打开展示模式后，带提示词的图片会在右侧显示完整提示词（可滚动、可一键复制，底部标注模型 / 任务号 / 生成时间）
- **前端工程重构**：界面迁移到 React 19 + TypeScript + Vite（`ClientApp`），前端产物在构建时内嵌进程序集
- **命令行工具 `PhotoGrader.Import`**：提供 `import` / `verify` / `smoke` / `scan` 子命令，便于批量导入与校验

**修复与优化**

- 单元测试扩充到 121 项，覆盖提示词私有块读写、JPEG / WebP 容器写入与备份包导入

### v1.0.0

首个发行版。

- 评分直接写入 PNG 尾部 `iTXt` 块，无外部数据库
- 星级 / 旗标 / 彩色标签三维正交打分
- MD5 内容级重复检测与归档
- 目录树、快速审阅、灯箱、多选批量打分
- 单文件 exe 发布（依赖 .NET 8 桌面运行时）

---

## 许可

本软件包含第三方开源组件：
- **Arc UI Library**：[arc-library](https://github.com/kuratlielia/arc-library)，遵循 MIT License（详见 `src/PhotoGrader.App/ClientApp/src/arc/LICENSE` 及程序集内嵌副本）。
- **MiSans 字体**：`MiSansVF.subset.woff2` 为小米 MiSans 可变字体中文子集，遵循其开源免费商用许可协议。
