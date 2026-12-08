# EPRJ3 Lens：嘉立创EDA工程语义 Diff 与 AI 评审助手

改完工程，一条命令看清改了什么：器件参数、封装、BOM、网络改名/改接、PCB 位置变化，并自动跑 DRC、网表、BOM 复核。官方版本管理只能存/切版本，回答不了「这一版到底改了什么」，这个工具补上这一块。

#嘉立创EDA AI生态热身赛

## 特性

- 语义 Diff：器件增删、参数/封装/料号、BOM、网络改名/改接（引脚级判定）、PCB 移动/旋转/换层/删除
- 自动复核：采集两版 DRC、网表、BOM 交叉核对，报告标明复核状态，未运行不写成通过
- 确定性核心：不接大模型也能用；AI 评审是增强层，只基于带编号的结构化 Diff 解释风险
- 多种入口：CLI、本地网页 GUI、Tauri / Flutter 桌面 GUI（commit 树点选比对）、Git 联动、PR 自动评论、Agent Skill
- 报告形态：Markdown / JSON / 单文件 HTML 高亮报告（左清单右板图）

## 安装

环境要求：Node.js >= 18，无第三方依赖。免安装直接跑：

```bash
npx github:Kananosa/eprj3-lens init    # 首次：存基线快照
npx github:Kananosa/eprj3-lens review  # 之后每次改完工程
```

也可以 clone 后 `npm link` 把 `eprj3-lens` 命令装到 PATH：

```bash
git clone https://github.com/Kananosa/eprj3-lens
cd eprj3-lens
npm link
```

若 npm 配置禁用了 git 包（报 `EALLOWGIT`），给 npx 加上 `--allow-git=all`：`npx --allow-git=all github:Kananosa/eprj3-lens init`。

## 快速开始

前置：嘉立创EDA桌面版已运行并登录、工程已打开；MCP 没开时程序会自动拉起。

```bash
cd <工程目录>
eprj3-lens init    # 首次：记住当前打开的工程，存基线快照
eprj3-lens review  # 改完工程后：自动导出、比对、复核、出报告
```

评审通过后 `eprj3-lens review --update-baseline` 把当前版存为新基线。

工程已进 git 时也可直接 `eprj3-lens diff HEAD~1 HEAD` 比两个 commit，加 `--format html --out report.html` 出高亮报告。不想敲命令就 `eprj3-lens gui`，浏览器里点按钮操作；桌面版 GUI 有两个：`gui-flutter/`（Flutter + 官方 Material 3 + prism_ui NavigationDock 悬浮 nav bar，新主推）和 `gui-tauri/`（Tauri v2 + Material Design 3 界面）；都不打包 Node，调用系统 Node。Flutter 版构建见 [gui-flutter/README.md](gui-flutter/README.md)。

PR 自动评论示例 workflow 在 [examples/github-action/](examples/github-action/eprj3-lens-pr-comment.yml)。显式比对两个工程文件、验收表、模型记录等细节见 [docs/details.md](docs/details.md)。

桌面 GUI 安装包在 [GitHub Releases](https://github.com/Kananosa/eprj3-lens/releases) 下载（Windows / macOS universal / Linux，未签名）；下载后仍需系统 PATH 里有 Node.js 18+。发版方式：打 `v*` tag 即自动构建三平台包并发布 Release。

## 配置说明

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `EPRJ3_LENS_CLI` | 无 | Tauri GUI 指定 CLI 入口路径，开发期 resources 未就位时用 |

工程级配置在工程目录的 `.eprj3-lens.json`（`init` 自动生成），基线快照存在 `.eprj3-lens/`。

## 贡献与协议

欢迎提交 Issue 或 Pull Request。本项目基于 [AGPL-3.0-only](LICENSE) 开源。
