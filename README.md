# REA-Clack · Bingo & 键鼠同步桌宠

基于 [XMFTAHER/REA-Clack](https://github.com/XMFTAHER/REA-Clack)（源自对 [Chingyim/Clack-Clack v0.2.32](https://github.com/Chingyim/Clack-Clack) 的逆向重建成果）打造的**跨平台轻量级桌面陪伴宠物与 macOS 深度增强版**。

在完整保留原版黑猫、暹罗猫及 `reverse-analysis/` 逆向规范的基础上，本项目新增了原创软陶 **Bingo（冰狗）2D 骨骼动画系统**、**macOS 全局键鼠 / 触控板联动**、**推走抢座交互演出**、**Apple Liquid Glass 图标与状态托盘**、**Soft-Clay 设置面板** 以及 **macOS 持久化签名防掉权限工程管线**。

---

## 与原版相比的核心新增与改进

| 维度 | 原版（XMFTAHER/REA-Clack · v0.1.0/v1.0.0） | 本版改进与新增 |
|---|---|---|
| **角色模型与渲染引擎** | 仅支持程序化 Canvas 2D 黑猫 / 暹罗猫与几何占位角色 | 新增原创 **Bingo（冰狗）2D 骨骼蒙皮 + 网格形变运行时**（19 层独立 SVG 与图集、`src/bingo/` 离线 WebGL/Canvas 2D 双后端渲染器、10 状态机、奶油与脸颊次级弹簧物理、`window.Bingo` 扩展调试 API），并与原版双猫共用渲染协议 |
| **角色切换与交互演出** | 仅支持黑猫 ↔ 暹罗猫 `10,580ms` 对峙交接 | 新增 **Bingo ↔ 猫咪专属「推推搡搡 + 渐进挤压蓄压 → 狠劲一下弹飞」**软陶物理交接演出（`4,400ms`），并保留黑猫 ↔ 暹罗猫原版对峙演出与 `DuelVoice` |
| **macOS 全局输入同步** | 以 Windows `WH_KEYBOARD_LL` / Raw Input 为核心 | 新增完整 macOS 原生 `CGEventTap` + `AXIsProcessTrusted` + `CGPreflightListenEventAccess` 监听（`input_macos.rs`），支持 `IsSecureEventInputEnabled` 密码框静默；支持一键触发权限授权与跳转系统「输入监控」 |
| **触控板平滑与视角校准** | 仅围绕桌面物理鼠标活动盒映射 | 新增虚拟触控板识别与渲染（`trackpad.ts`）、两段式连续滚动 / 动量事件过滤与 EMA 轨迹平滑；校准桌面宠与用户面对面时的 **180° 镜像指针方向**，消除快速绕圈方向反转与抖动 |
| **鼠标抓握与穿模修复** | 固定视口绘制；切换敲键与鼠标易生硬跳转 | 扩大 Bingo 离屏渲染边距（`BINGO_RENDER_MARGIN = 320`），修复鼠标大幅度移动时手臂裁切穿模；实现独立左右臂弹性 IK：**移动鼠标时右手（屏幕左爪）持续贴握鼠标，敲击任意键瞬间收爪敲键盘** |
| **应用图标与系统托盘** | 基础静态应用/托盘图标 | 新增 **Bingo Apple Liquid Glass 分层 `.icon` 与 `Assets.car`**；新增彩色 / macOS 单色模板 / **8 种状态徽章**托盘图标，并在托盘菜单支持切换角色、单色模式及监听失活自动切为 `Alert` 提醒 |
| **设置面板（UI 重构）** | 早期紧凑表单风格设置页 | 按 **Soft-Clay Warm Studio** 视觉规范重构设置面板：3 栏角色形象卡片、分层滑条与分段音色切换、窄屏自适应顶部导航栏，并新增 **一键重启应用** 恢复授权入口 |
| **macOS 覆盖升级保权限** | 默认 ad-hoc 签名（`-`），每次重编变更 `cdhash` 导致 TCC 输入监控权限丢失 | 移除写死的 ad-hoc 签名，新增 `npm run setup:macos-signing` 与 `npm run build:macos` 自动使用固定代码签名证书，保持 Designated Requirement 稳定，**覆盖更新 `.app` 不再丢失权限** |

---

## 快速开始

### 1. 浏览器预览模式

```bash
cd app
npm install
npm run dev          # 启动 Vite 预览舞台 http://127.0.0.1:1420/
```

可在舞台下方直接切换 **Bingo（冰狗） / 黑猫 / 暹罗猫**、预览 Bingo 状态机与骨骼网格调试视图，或在控制台调用 `window.Bingo` API。

### 2. 测试与静态检查

```bash
cd app
npm test             # Vitest 单元测试（layout / engine / bingo）
npm run typecheck    # TypeScript 严格模式检查
npm run lint         # ESLint 检查
npm run build        # 生产前端产物打包

# Rust 后端单元测试
cargo test --manifest-path app/src-tauri/Cargo.toml --lib
```

### 3. macOS 桌面端构建（固定证书签名，推荐）

macOS 的「输入监控」权限校验与应用的签名指纹（Designated Requirement）强绑定。若使用临时签名（ad-hoc），每次重新编译都会变更二进制 `cdhash`，导致系统设置里即使仍勾选也无法真正监听键鼠。

首次构建前执行一次签名证书配置：

```bash
cd app
npm run setup:macos-signing   # 在登录钥匙串创建并信任 "REA Clack Pet Dev" 代码签名证书（仅需一次）
npm run build:macos           # 打包 REA Clack Pet.app 并校验证书锚定签名
```

更多说明（含 Universal 包与 Windows 构建）参见 [app/docs/BUILD_GUIDE.md](app/docs/BUILD_GUIDE.md)。

---

## macOS 覆盖升级与权限恢复说明

1. 升级到固定证书签名版本后，因签名锚点已从旧版 ad-hoc `cdhash` 切换为固定证书（`REA Clack Pet Dev`），**首次覆盖升级**时需要在 **系统设置 → 隐私与安全性 → 输入监控** 中先**取消勾选或移除旧的 `REA Clack Pet`**，再重新勾选并点击设置面板的 **重启应用**。
2. 完成这**一次**切换后，只要继续使用同一证书通过 `npm run build:macos` 打包覆盖，macOS TCC 权限会持续保留；若未来出现监听失效，托盘会自动切换为 `Alert` 提醒图标以便排查。

---

## 仓库目录结构

```text
REA-Clack/
├── README.md
├── app/                          Tauri 2 + Rust + TypeScript 桌面应用主体
│   ├── assets/bingo/             Bingo 19 层 SVG 源文件、分层 PNG 与动画数据
│   ├── public/assets/bingo/      离线运行图集 (bingo_atlas.png/.json) 与骨骼定义
│   ├── icons/                    Liquid Glass AppIcon (.icon) 与全套托盘图标导出脚本
│   ├── scripts/                  macOS 固定代码签名初始化与打包脚本
│   ├── src/
│   │   ├── bingo/                2D 骨骼蒙皮、WebGL/Canvas2D 渲染、次级物理与状态机
│   │   ├── animation/            键鼠/触控板姿态引擎、平滑滤波与 180° 视角映射
│   │   ├── renderer/             Bingo ↔ 猫推走抢座演出、双猫对峙交接与虚拟外设绘制
│   │   ├── settings/             Soft-Clay 设置窗口界面与样式
│   │   └── core/ & services/     主循环、Web Audio 程序化音效、IPC 桥接
│   ├── src-tauri/                Rust 后端（macOS CGEventTap / Windows Hook / 托盘 / 持久化）
│   └── tests/                    Vitest 单元测试（bingo / engine / layout）
├── reverse-analysis/             原 Clack-Clack v0.2.32 逆向分析规格（10 份文档）
└── artifacts/                    逆向反编译伪代码与扫描证据归档
```

---

## 隐私与安全边界

- **全离线运行**：无网络请求、不采集/上传任何用户行为或遥测数据。
- **零键史落盘**：全局键鼠与触控板事件仅在内存中实时映射为宠物姿态，不写入键盘历史、不读取剪贴板或文本内容。
- **密码框自动保护**：macOS 通过 `IsSecureEventInputEnabled()`、Windows 通过 `ES_PASSWORD` 检测自动屏蔽安全输入时的键盘响应。

---

## 附：原版 Clack-Clack v0.2.32 逆向分析归档

本仓库同时完整保留对原版目标应用（`Clack-Clack v0.2.32 Windows x64`，`dev.mossling.companion`）的系统性逆向文档，位于 [reverse-analysis/](reverse-analysis/) 与 [artifacts/](artifacts/)：

| 主题 | 原版核心结论 |
|---|---|
| 技术栈 | Tauri 2.12.7 + wry 0.57.3 + tao 0.37.3；前端为 Vite 原生 JS（纯 Canvas 2D 绘制） |
| Windows 键盘捕获 | `SetWindowsHookExW(0x0D / WH_KEYBOARD_LL)`，Set-1 扫描码 → `KeyboardEvent.code`，过滤 `LLKHF_INJECTED` |
| Windows 鼠标捕获 | `WH_MOUSE_LL`（按键/滚轮）+ Raw Input `RIDEV_INPUTSINK`（`usUsagePage=1 / usUsage=2`） |
| 窗口与点击穿透 | `WS_EX_TRANSPARENT \| WS_EX_LAYERED \| WS_EX_TOOLWINDOW \| WS_EX_NOACTIVATE` + `set_hit_regions` 动态热区 |
| 动画与交接 | 活跃 60 FPS / 空闲 24 FPS；双猫对峙交接时间线 `10,580ms`（对峙 `3,000ms` + 猫叫调度） |

> 逆向限制：动态捕获受限于 REA 工具链运行环境，详细文档索引与证据台账见 [reverse-analysis/PROJECT_OVERVIEW.md](reverse-analysis/PROJECT_OVERVIEW.md) 与 [reverse-analysis/EVIDENCE.md](reverse-analysis/EVIDENCE.md)。
