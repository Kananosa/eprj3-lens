# EPRJ3 Lens Flutter GUI

桌面 GUI 的 Flutter 版：官方 Material 3 组件 + [prism_ui](https://github.com/chen08209/prism_ui) 的 `NavigationDock` 悬浮 nav bar（评审 / Git 比对 / 设置 / 关于四页）。与 `gui-tauri/` 并存，功能对等：选工程目录存基线/评审/更新基线、git 仓库地址拉 commit 树点选两个比对。

不打包 Node：运行时 spawn 系统 PATH 里的 `node`（需 Node.js 18+），跑随包附带的 CLI。CLI 的 `src/*.js` 构建前拷进 `assets/cli/` 打进 Flutter assets，运行时释放到临时目录执行；HTML 报告写临时文件并在系统浏览器打开。

## 构建运行

桌面 runner（linux/windows/macos 目录）不入库，首次先生成：

```bash
cd gui-flutter
flutter create --platforms=linux,windows,macos --project-name eprj3_lens_gui .
dart tool/copy_cli.dart
flutter pub get
flutter run -d linux   # 或 -d windows / -d macos
```

打包：`flutter build linux --release`（或 windows/macos）。

注意：`flutter create` 若覆盖 `lib/main.dart`/`pubspec.yaml`，用 git 恢复这两个文件再继续。
