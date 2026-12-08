# EPRJ3 Lens 细节

## 当前状态

这是赛事期间新开发的项目，目前完成离线语义 Diff MVP：

- 解析 `.eprj3` 工程目录及其中多文档日志式记录；
- 归一化记录顺序、ticket、删除记录和冲突记录；
- 识别原理图/PCB 器件增删与参数、封装、器件、供应商料号变化；
- 原理图引脚级端点推断（符号引脚坐标 + 导线段 + NET 标签），按引脚判定网络改名与改接并列出受影响引脚，无法可靠推断的引脚标不确定；网络新增/删除、电源/地高风险标记；
- 识别 PCB 器件移动、旋转、换层和删除；
- 汇总 BOM 变化；
- 输出 Markdown、JSON 或单文件 HTML 高亮报告（左变更清单、右自解析记录绘制的 PCB 板图，改动高亮/移动箭头/删除打叉/新增标绿，点清单条目板图闪烁）；
- 接受嘉立创EDA CLI 复核结果 JSON（`--verify`），报告呈现两版原理图/PCB DRC、网表与 BOM 规模，并用网表端点和导出 BOM 位号分组交叉核对网络改名/改接与 BOM 增删结论；无复核数据时明确标未运行；
- Git 联动：`diff <ref1> <ref2>` 直接从 git 取两版工程（自动发现仓库内唯一工程，`--project` 或 `ref:路径` 指定），`review --git` 比基线 commit（配置记录，缺省 HEAD）与工作区；init/snapshot/更新基线时在 git 仓库内自动记录当前 commit；
- 一键复核 `review` 命令：经桌面版 MCP 自动采集两版 DRC/网表/BOM（可选自动导出两版工程文件），与语义 Diff 一起出报告；
- 异常记录返回带文件和行号的结构化错误，不编造 Diff。

555 呼吸灯板受控改版验证已完成（见验收表），演示视频已录制并剪辑。尚未完成：另一块真实小板综合验证。

日常入口是 `init` + 无参数 `review`（配置 `.eprj3-lens.json` + 基线快照 `.eprj3-lens/`）；下面的显式用法不依赖配置。

## 环境

- Node.js 18 或更高版本
- 无第三方运行时依赖

## 显式用法（不依赖配置）

运行内置最小样例：

```bash
npm run demo
```

对两个真实工程目录运行：

```bash
node ./src/cli.js diff <旧工程目录> <新工程目录>
```

输出 JSON：

```bash
node ./src/cli.js diff <旧工程目录> <新工程目录> --format json --out report.json
```

查看单个工程的语义模型摘要：

```bash
node ./src/cli.js inspect <工程目录>
```

带 EDA CLI 复核结果运行（复核 JSON 由桌面版 CLI 运行 DRC、导出网表与 BOM 后生成）：

```bash
node ./src/cli.js diff <旧工程> <新工程> --verify <复核结果.json>
```

一键复核（前置：桌面版已运行并登录；MCP 连不上时自动 spawn 本机 `lceda-pro --mcp http --port <配置端口>`，国际版 `easyeda-pro` fallback，`--no-autostart` 可关）：

```bash
# 已有两版工程文件，只自动采集复核数据
node ./src/cli.js review <旧工程> <新工程> --old-uuid <旧工程uuid> --new-uuid <新工程uuid> --verify-out verify.json
# 自动导出两版工程文件 + 采集复核 + Diff + 报告，一步完成
node ./src/cli.js review --old-uuid <旧工程uuid> --new-uuid <新工程uuid> --export-dir ./review-export --out report.md
```

在 CI 中按风险等级失败：

```bash
node ./src/cli.js diff <旧工程目录> <新工程目录> --fail-on high
```

退出码：

- `0`：运行成功，且未达到 `--fail-on` 指定等级；
- `1`：达到 `--fail-on` 指定等级；
- `2`：参数或工程解析错误。

## 测试

先 clone 仓库并进入目录（需要 Node.js 18+，无第三方依赖）：

```bash
git clone https://github.com/Kananosa/eprj3-lens.git
cd eprj3-lens
```

### 案例 1：内置样例语义 Diff

```bash
npm run demo
```

预期：输出 Markdown 报告，变更总数 8（高 2 / 中 4 / 低 2），包含网络改名、R7.2 改接到 GND、器件参数/封装变化（BOM 行变化合并说明）、PCB 移动/旋转/换层/删除；报告按器件与 PCB 布局/网络等分组；EDA CLI 复核标为未运行。

### 案例 2：查看单个工程语义模型

```bash
node ./src/cli.js inspect examples/base
```

预期：输出 JSON，工程名为 `DemoBoard`，包含原理图与 PCB 文档、器件和网络摘要。

### 案例 3：生成 HTML 高亮报告

```bash
node ./src/cli.js diff examples/base examples/changed --format html --out report.html
```

预期：生成单文件 `report.html`，浏览器离线打开可见左侧变更清单和右侧 PCB 板图，改动高亮、移动箭头、删除打叉、新增标绿。

### 自动化测试

```bash
npm test
```

预期：23 个测试全部通过，覆盖器件/BOM/网络/PCB Diff、记录噪声过滤、异常报错、引脚级推断、DRC/网表/BOM 复核、Git 联动、MCP 自动拉起、HTML 报告和本地网页 GUI。

## 目标验收表

| 目标 | 当前状态 | 验证方式 |
| --- | --- | --- |
| `.eprj3` 多文档解析与归一化 | 已完成 MVP | 内置样例测试；官方 H610 样例 inspect 与自 Diff |
| 原理图器件与 BOM 语义 Diff | 已完成 MVP | 内置样例测试 |
| 网络改名/改接识别 | 已完成 | 原理图引脚级推断；555 真实工程 69/69 已连接引脚推断与网表一致，TIMING 改名与 LED1.2 改接 GND 均按引脚判定 |
| PCB 位置/旋转/层/删除 Diff | 已完成 MVP | 内置样例测试 |
| AI 风险解释引用 Diff 条目 | Skill 已定义工作流 | 待真实工程评审记录 |
| 嘉立创EDA CLI DRC/网表复核 | 已完成 | 555 练习板与受控改版副本真实运行：原工程原理图 DRC 0 error/2 warning、PCB DRC 0/0；副本 PCB DRC 17 error；网表交叉核对确认 TIMING 改名与 LED_K 改接 GND |
| BOM 导出复核 | 已完成 | 555 原工程与副本真实导出 BOM（各 16 行/21 器件），交叉核对确认 R7 100kΩ→47kΩ 的 BOM 行增删；C3 仅改 Supplier Footprint 属性，导出 BOM 未变，如实未报 |
| 异常与无语义变化处理 | 已完成 MVP | 自动化测试 |
| 日常入口与报告形态 | 已完成 | `init` 存基线 + 无参数 `review`；HTML 高亮报告；本地网页 GUI 按钮操作 |
| 可运行测试案例 | 已完成 | 上面 3 个案例可直接运行；`npm test` 24/24 通过 |
| PR 自动评论 | 已完成（示例 workflow） | 复制到工程仓库后，PR 改动工程文件即贴语义 Diff 评论并原地更新；YAML 已本地解析校验，未在真实仓库跑过 |
| 桌面 GUI（Tauri） | 已实机编译运行；git 树比对待复验 | `gui-tauri/` Tauri v2 + Material Design 3 前端（esbuild 离线打包）+ Rust 白名单命令，调用系统 Node 跑打包的 CLI；2026-12-08 在 ThinkCentre（CachyOS）上 `npm run dev` 编译运行成功，窗口/深色/折叠说明正常；其后新增填 git 仓库地址拉 commit 树、点两个 commit 自动比对，待实机复验 |

## 模型记录

开发与评审工作流使用的模型：Meta Muse Spark 1.3。

AI 只接收结构化 Diff。报告中的每条变更都有 `D001` 形式的编号，AI 结论应引用对应编号；未运行 EDA CLI 复核时，报告会明确写明未运行，不把未验证结果写成通过。

## 隐私

工程默认只在本机解析。发送给模型的应仅是结构化 Diff，并可按需隐藏工程名和本地路径。

## License


AGPL-3.0-only，见 [LICENSE](LICENSE)。

## Git 联动

工程文件（`.eprj3` 目录、`.epru`、`.epro2`）已进 git 仓库时，不用手动导出：

```bash
eprj3-lens diff HEAD~1 HEAD            # 自动发现仓库内唯一工程
eprj3-lens diff v1.0 HEAD --project board
eprj3-lens diff HEAD~1:board HEAD:board
eprj3-lens review --git                # 基线 commit（缺省 HEAD） vs 工作区
```

`review --git` 不经桌面版，EDA CLI 复核标未运行。ref 不存在、路径不在仓库、仓库内多个工程未指定时明确报错。

## HTML 高亮报告

`diff` / `review` 加 `--format html --out report.html` 生成单文件 HTML（无外部资源，离线可打开）：左侧变更清单，右侧 PCB 板图——板框取 layerId=11 的 POLY 记录，器件位置/旋转取 PCB COMPONENT 记录，尺寸取对应 FOOTPRINT 文档坐标包围盒（拿不到时用默认尺寸）。改过的器件橙色高亮，移动画虚线箭头并保留旧位置幽灵框，删除在旧位置打叉，新增标绿；点左侧条目，板图上对应器件闪烁。原理图侧板图未做。已用内置样例和真实 555 两版（原工程 vs Lens 验证副本）验证生成。

## 本地网页 GUI

```bash
eprj3-lens gui            # 起本地服务并打开浏览器，Ctrl+C 停止
eprj3-lens gui --port 3210 --no-open
```

在工程目录运行。页面三个按钮：首次存基线（init）、评审当前版（review，报告用 HTML 高亮呈现在页面下方）、更新基线（snapshot，覆盖前确认）。服务只绑 `127.0.0.1`，按钮复用现有 CLI 命令；POST 带页面内随机 token，防止其他网站借浏览器向本地服务发请求。同一时间只跑一个操作。

## 桌面 GUI（Tauri）

`gui-tauri/` 是 Tauri v2 桌面壳子，前端用 Material Design 3 Web Components（[appoxy/material](https://github.com/appoxy/material)，Apache-2.0，material-web 的 fork）：按钮/卡片/文本框/对话框/进度条为 md-* 组件，commit 树保留自定义渲染套 M3 颜色 token，深色跟随系统，字体用系统字体栈。组件依赖在 `gui-tauri/package.json`（固定 commit），构建时 esbuild 打包成 `ui/material.bundle.js`（约 350KB，gzip 约 62KB，不入库），运行时离线加载、不走 CDN；`npm run dev`/`npm run build` 经 Tauri beforeDev/beforeBuildCommand 自动打包，Rust 后端只暴露白名单命令：选工程目录、读状态（`.eprj3-lens.json` + 基线时间 + 是否有报告）、读报告、跑 init/review/snapshot、列 git 仓库 commits、比对两个 commit。选好工程目录后点按钮即可，review 的 HTML 报告嵌在窗口下方。Git 比对：填仓库地址（https/ssh URL 或本地路径）点「拉取」，远程仓库 clone 到临时目录并缓存（同地址复用、地址变化重新 clone，本地路径直接读），下方展示 `git log --graph` 风格的 commit 树（短 SHA/提交信息/时间/作者/refs，最近 100 条）；点第一个 commit 选中、再点第二个即自动按旧→新比对出 HTML 报告，点已选中的取消；也可展开「手动填 ref」填 HEAD~1/HEAD 之类比对。地址与 ref 都做字符集校验防 git 参数注入（拒绝以 `-` 开头、ext:: 等传输协议）。

取舍：**不打包 Node**。把 Node 二进制塞进安装包会让包涨到几十 MB、装完 130MB+；壳子改为运行时 spawn 系统 PATH 里的 `node`，跑随包附带（Tauri resources）的 `src/cli.js`。代价是机器上必须有 Node.js 18+ 且在 PATH 里，没有时界面会明确报错。图标目前是占位图，正式发布前用 `npm run tauri icon <源图>` 生成全套。

构建需要 Rust 工具链（Linux 还需 webkit2gtk 等系统库，见 Tauri 官方前置要求）：

```bash
cd gui-tauri
npm install
npm run dev     # 开发运行
npm run build   # 打包安装包
```

当前状态：2026-12-08 已在 ThinkCentre（CachyOS）实机编译运行；git 树比对与 Material Design 3 界面为其后新增，待实机复验。

发版：`.github/workflows/release.yml` 在 push `v*` tag 时自动构建 Windows / macOS（universal）/ Linux 三平台 GUI 安装包并发布到 GitHub Release；也可手动 workflow_dispatch 只构建、产物进 workflow artifacts。仓库不入库 `package-lock.json`/`Cargo.lock`，CI 用 `npm install`。安装包未签名（macOS 未公证），且不打包 Node，下载后需系统 PATH 里有 Node.js 18+。

## 桌面 GUI（Flutter）

`gui-flutter/` 是 Flutter 版桌面 GUI，与 Tauri 版并存、功能对等，为新主推：界面组件用 Flutter 官方 Material 3（`useMaterial3` + `ColorScheme.fromSeed`），底部悬浮 nav bar 用 [prism_ui](https://github.com/chen08209/prism_ui)（GPL-3.0，固定 0.1.3）的 `NavigationDock`，四页：评审、Git 比对、设置（主题跟随系统/浅/深并持久化、Node 检测）、关于。后端逻辑移植自 Tauri 版 Rust 白名单命令：Dart 直接 spawn 系统 Node 跑 CLI、git clone/log/diff、地址/ref 校验防注入（规则一致）。CLI 附带方式：构建前 `dart tool/copy_cli.dart` 把 `src/*.js` 拷进 `assets/cli/` 打进 Flutter assets（不入库），运行时释放到临时目录执行，开发期 assets 未就位时回退仓库 `../src/cli.js`，也可用 `EPRJ3_LENS_CLI` 指定。HTML 报告写临时文件并在系统浏览器打开（不用 webview 插件，三平台可靠）。桌面 runner（linux/windows/macos 目录）不入库，首次 `flutter create --platforms=linux,windows,macos .` 生成，见 gui-flutter/README.md。发版：`.github/workflows/release-flutter.yml` 与 Tauri 版并行，打 `v*` tag 构建三平台包附到同一 Release。当前状态：2026-12-08 新增，VM 无 Flutter 工具链，未实机编译，待 ThinkCentre 首编复验。

## GitHub Action：PR 自动评论

工程仓库里放一份 workflow，PR 改动工程文件时自动把语义 Diff 贴到 PR 评论：

```bash
mkdir -p .github/workflows
cp examples/github-action/eprj3-lens-pr-comment.yml .github/workflows/
```

它比对 PR 的 base 与 head 两个 commit（`eprj3-lens diff <base> <head> --format markdown`），同一 PR 只维护一条评论、推送新 commit 时原地更新，报告超长自动截断。前提是工程文件已进 git 且仓库内只有一个工程（多个时给 diff 加 `--project <仓库内路径>`）；fork 的 PR 没有写权限会直接跳过。CI 里没有嘉立创EDA桌面版，报告中 EDA CLI 复核如实标未运行。基线 commit 里尚无工程文件（工程在 PR 里首次加入）时 diff 会报错，workflow 随之失败——这种 PR 本身就是新增工程，不需要 Diff 评论。
