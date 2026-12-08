# EPRJ3 Lens：嘉立创EDA工程语义 Diff 与 AI 评审助手

改完工程，一条命令看清改了什么：器件参数、封装、BOM、网络改名/改接、PCB 位置变化，并自动跑 DRC、网表、BOM 复核。确定性 Diff 为核心，不接大模型也能用；AI 评审是增强层，只基于带编号的结构化 Diff 解释风险。

#嘉立创EDA AI生态热身赛

## 安装

需要 Node.js 18+，无第三方依赖。免安装直接跑：

```bash
npx github:Kananosa/eprj3-lens init    # 首次：存基线快照
npx github:Kananosa/eprj3-lens review  # 之后每次改完工程
```

也可以 clone 后 `npm link` 把 `eprj3-lens` 命令装到 PATH。

若 npm 配置禁用了 git 包（报 `EALLOWGIT`），给 npx 加上 `--allow-git=all`：`npx --allow-git=all github:Kananosa/eprj3-lens init`。

## 用法

前置：嘉立创EDA桌面版已运行并登录、工程已打开；MCP 没开时程序会自动拉起。

在工程目录里，首次运行一次：

```bash
eprj3-lens init
```

它记住当前打开的工程并存一份基线快照。之后每次改完：

```bash
eprj3-lens review
```

自动导出当前工程、与基线比对、采集 DRC/网表/BOM、出报告。评审通过后 `eprj3-lens review --update-baseline` 把当前版存为新基线。

工程已进 git 时也可直接 `eprj3-lens diff HEAD~1 HEAD` 比两个 commit。加 `--format html --out report.html` 出单文件高亮报告（左清单右板图）。不想敲命令就 `eprj3-lens gui`，浏览器里点按钮操作。

工程进 git 后还能让 GitHub Action 在 PR 里自动贴语义 Diff 评论，示例 workflow 在 [examples/github-action/](examples/github-action/eprj3-lens-pr-comment.yml)。

没装到 PATH 时把 `eprj3-lens` 换成 `node ./src/cli.js`。显式比对两个工程文件、验收表、模型记录等细节见 [docs/details.md](docs/details.md)。

## 桌面 GUI（Tauri）

`gui-tauri/` 是 Tauri v2 桌面壳子：选工程目录后点按钮存基线/评审/更新基线；也能填 git 仓库地址（https/ssh/本地路径）拉取 commit 树，点两个 commit 直接比对。HTML 报告嵌在窗口里。它**不打包 Node**（打包会让安装包涨到几十 MB），运行时调用系统 PATH 里的 Node.js 18+ 跑随包附带的 CLI，所以机器上要有 Node。构建需要 Rust 工具链：

```bash
cd gui-tauri
npm install
npm run dev     # 开发运行
npm run build   # 打包安装包
```

## License

AGPL-3.0-only，见 [LICENSE](LICENSE)。
