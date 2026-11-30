# BUILD_GUIDE — 构建指南

## macOS Universal 安装包

在 macOS 上安装 Xcode（或 Xcode Command Line Tools）、Node.js 22 或更新的 LTS 版本，以及 Rust stable（含 rustup）。从仓库根目录执行以下命令。

```bash
cd app
npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri build -- --target universal-apple-darwin
```

Tauri 编译并合并 `arm64` 和 `x86_64`，同一个 DMG 可用于 Apple Silicon 和 Intel Mac。构建产物位于 `app/src-tauri/target/universal-apple-darwin/release/bundle/` 下的 `dmg/` 和 `macos/` 目录。

在 `app/` 目录执行以下命令，确认应用内含两种架构。

```bash
lipo -archs "src-tauri/target/universal-apple-darwin/release/bundle/macos/REA Clack Pet.app/Contents/MacOS/rea-clack-pet"
```

本地构建若未指定正式证书，会回落使用临时签名（ad-hoc），导致每次重新构建或覆盖 `.app` 后二进制 `cdhash` 变化、macOS TCC「输入监控 / 辅助功能」权限失效（即使系统设置里仍显示已勾选）。推荐一次性配置本机固定自签名证书后再构建：

```bash
cd app
npm run setup:macos-signing   # 生成并在登录钥匙串信任 "REA Clack Pet Dev" 证书（仅需一次）
npm run build:macos           # 自动选用稳定证书签出 REA Clack Pet.app，并校验 Designated Requirement
```

公开分发可用 `APPLE_SIGNING_IDENTITY` 指定 Developer ID 并配置 Apple 公证凭据。通过菜单栏图标打开「设置 → 隐私」可开启全局输入同步。需要授权时，在 macOS「系统设置 → 隐私与安全性 → 输入监控」中允许 REA Clack Pet。

桌宠根据带设备特征的指针或滚动事件切换外设。部分鼠标和触控板会产生相同的滚动事件，遇到这类事件时继续显示最近识别出的设备。

若 Tauri 在卸载临时磁盘时遇到 `Resource busy`，可用 `npm run tauri build -- --target universal-apple-darwin --bundles app` 只生成应用，再从 `app/` 目录使用系统工具生成拖放安装的 DMG。

```bash
bundle=src-tauri/target/universal-apple-darwin/release/bundle
stage=$(mktemp -d)
ditto "$bundle/macos/REA Clack Pet.app" "$stage/REA Clack Pet.app"
ln -s /Applications "$stage/Applications"
mkdir -p "$bundle/dmg"
hdiutil create -format UDZO -fs HFS+ -volname "REA Clack Pet" \
  -srcfolder "$stage" "$bundle/dmg/REA Clack Pet_1.0.0_universal.dmg"
```

## Windows 安装包

### 前置条件

见 DEVELOPMENT_GUIDE.md「环境要求」;激活工具链:

```bash
source E:/rea-clack/work/env.sh
```

### 构建发布产物

```powershell
cd E:\rea-clack\app
npm install          # 首次
npm run tauri build
```

产物:

| 产物 | 路径 |
|---|---|
| 主程序 EXE(release,strip+lto) | `app/src-tauri/target/release/rea-clack-pet.exe` |
| NSIS 安装包 | `app/src-tauri/target/release/bundle/nsis/REA Clack Pet_0.1.0_x64-setup.exe` |
| WebView2 引导 | 安装包内置 downloadBootstrapper(缺运行时首次启动联网安装) |

## 慢网络注意事项(重要)

`tauri build` 的捆绑阶段会从 GitHub 下载 NSIS 工具(约 2.3MB)与
`nsis_tauri_utils.dll` 插件;直连超时会报 `timeout: global`。
预置方法(已在本机完成):

```
%LOCALAPPDATA%\tauri\NSIS\nsis-3.13.zip                     ← 官方 nsis zip
%LOCALAPPDATA%\tauri\NSIS\NSIS\                             ← 解压内容(makensis.exe 等)
%LOCALAPPDATA%\tauri\NSIS\NSIS\Plugins\x86-unicode\nsis_tauri_utils.dll
```

下载源(可走 gh-proxy):

- https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip
- https://github.com/tauri-apps/nsis-tauri-utils/releases(取 x86-unicode dll)

## 安装包配置(app/src-tauri/tauri.conf.json)

- productName:REA Clack Pet;identifier:com.xmftaher.reaclackpet
- installMode:currentUser(免管理员,装到 %LOCALAPPDATA%\Programs)
- 语言:SimpChinese
- WebView2 缺失时自动下载引导安装
- **签名状态:未签名**(构建环境无代码签名证书;首次运行可能触发 SmartScreen 提示,属预期)

## 构建自检清单

- [x] `npm run build` 通过(tsc 严格 + vite)
- [x] `cargo clippy` 零警告
- [x] `cargo test` 通过(settings 模型)
- [x] release EXE 可直接运行(免安装验证:`target\release\rea-clack-pet.exe`)
- [x] NSIS 安装包生成
