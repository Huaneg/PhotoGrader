# Arc UI 库上游适配与动效集成记录

本文档记录 PhotoGrader 项目中引入与适配 Arc 设计系统组件的来源、许可、直接复用组件与本地化动效适配说明。

---

## 1. 上游来源与版本信息

- **上游代码仓库**：[arc-library](https://github.com/kuratlielia/arc-library)
- **适配基准 Commit**：`fff39c044c6e3b86006e3a6acc9a32a821a80d99`
- **原作者与版权**：Copyright (c) 2026 Elia Kuratli
- **开源许可证**：MIT License（完整许可文本保留在 [`src/arc/LICENSE`](./LICENSE)，构建时由 Vite 插件自动同步至 `dist/arc/LICENSE`，并作为独立内嵌资源 `PhotoGrader.App.wwwroot.arc.LICENSE` 打包进入单文件可执行程序）

---

## 2. Arc 组件直接复用与动效深度适配

为保持工作台紧凑的工作流布局与高密度交互，PhotoGrader 采用“精准复用核心控件 + 物理动效令牌深度适配”的设计策略，杜绝外部冗余样式库与无端抽象：

### 2.1 直接复用的 Arc 原生组件
1. **`button`** (`button/button.tsx`, `button/button.module.css`)
   - 包含 Arc 的物理弹簧微交互（基于 `motion/react`）。
   - 保留按键缩放阻尼（基于按钮宽度的动态 push 深度）。
   - 保留尺寸变体（`sm`, `md`, `lg`）与视觉变体（`primary`, `secondary`, `ghost`, `danger`）。
   - 保留平滑加载过渡（Loading spinner 与 SwapText 状态切换）。
2. **`segmented-control`** (`segmented-control/segmented-control.tsx`, `segmented-control/segmented-control.module.css`)
   - 使用 Motion `LayoutGroup` 与 `motionTokens.spring.morph` 实现平滑流动的背景滑块动效。
   - 保留无障碍键盘焦点与方向键导航。

### 2.2 物理动效令牌与工作台适配
- **`motion-tokens.ts`**
  - 提取 Arc 物理动效参数：弹簧配置（`responsive`, `gentle`, `snappy`, `smooth`, `morph`）、过渡时长（`instant`, `fast`, `standard`）与缓动贝塞尔曲线。
- **工作台核心交互适配**：
  - **照片卡片状态反馈**：打星时触发专属弹簧微动效（`ratingChanged` 触发五星弹性微弹），照片本体与缩略图保持静止，大图库虚拟滚动挂载时绝不重复回放。
  - **右键上下文菜单**：遵循 Arc Snappy 弹簧曲线呈现平滑入退场，配备顶层外部手势拦截机制（无论普通模式还是减弱动效均完整消费外部点击，绝不穿透误触底层卡片）。
  - **全屏灯箱**：双击平滑弹性过渡，退场阶段通过内部状态门禁彻底禁止旧控件下发业务指令，全屏遮罩保持事件拦截，支持 30ms 快速重开后的焦点和鼠标正常交互。
  - **快捷键速查面板**：结合 Radix Dialog 原语实现弹簧缩放、模态遮罩、焦点锁定与关闭后焦点精准恢复。

### 2.3 减弱动效（prefers-reduced-motion）无障碍规范
- 全面接入原生 `prefers-reduced-motion: reduce`，在系统或浏览器开启减弱动效时自动关闭所有缩放与位移过渡，回归纯淡入淡出与即时切换，保证 0 残余变换。

---

## 3. 本地化与单文件适配

1. **完全离线字体系统**：
   - 彻底移除上游在线 Web Font 引用，首选 PhotoGrader 本地内置的 `MiSansVF.subset.woff2` 可变字体（8 MB 中文子集），离线单文件运行时无需任何网络请求。
2. **业务配色继承**：
   - 强调色（Accent / Primary）对齐标准蓝（`#2563eb` / `#1d4ed8`）。
   - 严格继承 PhotoGrader 专业筛选配色：留用绿/红、排除灰、星级黄及五色彩色标签。
3. **单文件分发合规**：
   - 编译期构建门禁（`scripts/verify-dist.mjs`）严格校验 Arc LICENSE 存在性与版权声明，确保合规分发。
