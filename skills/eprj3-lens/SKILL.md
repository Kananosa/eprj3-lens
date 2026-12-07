---
name: eprj3-lens
description: 对两个嘉立创EDA .eprj3 工程版本运行语义 Diff，并基于带编号的结构化结果做 AI 评审。适用于工程改版、投板前复核和 Pull Request 评审。
---

# EPRJ3 Lens

## 工作流

1. 确认旧工程和新工程路径。默认只读，不修改原工程。
2. 运行确定性 Diff：

   ```bash
   node ./src/cli.js diff <旧工程目录> <新工程目录> --format json --out report.json
   ```

3. 读取 JSON 报告。只根据 `items` 中的结构化变更做解释，不猜测工程中不存在的器件、网络或连接。
4. 每条 AI 风险判断都引用对应 Diff 编号，例如 `[D001]`。
5. 按高、中、低风险汇总，并给出可执行的复核清单。
6. 如果报告的 `verification.status` 是 `not-run`，明确说明尚未运行嘉立创EDA CLI 的 DRC、网表和 BOM 复核，不得声称已经通过。
7. 解析失败时，报告文件、行号和错误代码，不编造 Diff。

## EDA CLI 复核

需要复核时，先查看本机安装版本的帮助和内置文档，再决定具体命令：

```bash
lceda-pro --help
```

国际版可执行文件名为 `easyeda-pro`。不要写死未经本机版本确认的命令参数或扩展 API 签名。

工程已进 git 时可用 `node ./src/cli.js diff HEAD~1 HEAD` 直接比两个 commit。用户工程目录已有 `.eprj3-lens.json` 时直接运行无参数 `node ./src/cli.js review`（自动导出当前工程与基线比对）；否则优先用一键复核（桌面版已运行并登录、MCP 可达时）：

```bash
node ./src/cli.js review --old-uuid <旧工程uuid> --new-uuid <新工程uuid> --export-dir ./review-export --verify-out verify.json --out report.md
```

它自动导出两版工程、运行原理图/PCB DRC、导出网表与 BOM、生成复核 JSON 并出报告；采集结束切回旧工程。MCP 不可达时明确报错，不要编造复核结论。

手动流程：用 CLI 在两版工程上分别运行原理图 DRC、PCB DRC 并导出网表与 BOM（BOM 导出要求原理图页处于打开状态），整理成复核 JSON（`old`/`new` 各含 `schDrc`、`pcbDrc` 的 errors/warnings、`netlist.nets` 网络端点与 `bom.lines` 位号分组），再以 `--verify <复核结果.json>` 运行 Diff。报告会呈现 DRC 结果并用网表端点和 BOM 分组交叉核对；引用复核结论时注明其状态（已确认/未确认）。

## 隐私

工程默认只在本机解析。发送给模型的仅是结构化 Diff；除非用户明确要求，不上传整个工程，不在报告中暴露本地绝对路径。
