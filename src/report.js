import { groupItems } from './groups.js';

const SEVERITY_LABEL = { high: '高', medium: '中', low: '低' };
const CHECK_STATUS_LABEL = { confirmed: '已确认', contradicted: '与网表不一致', unverified: '未确认' };

function drcText(drc) {
  const detail = drc.rules
    ? Object.entries(drc.rules).map(([rule, count]) => `${rule}×${count}`).join('、')
    : drc.groups
      ? Object.entries(drc.groups).map(([group, count]) => `${group}×${count}`).join('、')
      : '';
  return `error ${drc.errors} / warning ${drc.warnings}${detail ? `（${detail}）` : ''}`;
}

function renderVerification(verification) {
  if (verification.status !== 'done') return [];
  const lines = ['## EDA CLI 复核', ''];
  lines.push(`- 来源：${verification.source}${verification.checkedAt ? `，${verification.checkedAt}` : ''}`);
  for (const [label, side] of [['旧工程', verification.old], ['新工程', verification.new]]) {
    const netCount = Object.keys(side.netlist.nets).length;
    const endpointCount = Object.values(side.netlist.nets).reduce((sum, pins) => sum + pins.length, 0);
    const bomText = side.bom
      ? `；BOM ${side.bom.lines.length} 行 / ${side.bom.lines.reduce((sum, line) => sum + line.quantity, 0)} 个器件`
      : '；BOM 未导出';
    lines.push(`- ${label}${side.project ? `（${side.project}）` : ''}：原理图 DRC ${drcText(side.schDrc)}；PCB DRC ${drcText(side.pcbDrc)}；网表 ${netCount} 个网络 / ${endpointCount} 个端点${side.netlist.components !== null ? ` / ${side.netlist.components} 个器件` : ''}${bomText}`);
  }
  lines.push('');
  if (verification.crossChecks.length > 0) {
    lines.push('### 网表 / BOM 交叉核对', '');
    for (const check of verification.crossChecks) {
      lines.push(`- [${check.itemId}] ${check.claim}：**${CHECK_STATUS_LABEL[check.status] ?? check.status}**。${check.evidence}`);
    }
    lines.push('');
  }
  return lines;
}

export function renderMarkdown(result) {
  const lines = [
    '# EPRJ3 Lens 语义 Diff 报告',
    '',
    `- 旧工程：${result.oldProject}`,
    `- 新工程：${result.newProject}`,
    `- 变更总数：${result.summary.total}（高 ${result.summary.high} / 中 ${result.summary.medium} / 低 ${result.summary.low}）`,
    `- EDA CLI 复核：${result.verification.status === 'not-run' ? '未运行' : '已完成'}`,
    '',
    '## 变更明细',
    '',
  ];

  if (result.items.length === 0) {
    lines.push('未发现语义变化。', '');
  } else {
    for (const group of groupItems(result.items)) {
      lines.push(`### ${group.label}（${group.items.length} 项）`, '');
      for (const subgroup of group.subgroups) {
        if (subgroup.items.length > 1) lines.push(`#### ${subgroup.subject}（${subgroup.items.length} 项）`, '');
        for (const item of subgroup.items) {
          lines.push(`- **[${item.id}] [${SEVERITY_LABEL[item.severity]}] ${item.summary}**`);
          lines.push(`  - 类型：\`${item.category}\``);
        }
        lines.push('');
      }
    }
  }

  lines.push(...renderVerification(result.verification));

  lines.push('## 复核清单', '');
  for (const entry of result.checklist) lines.push(`- [ ] ${entry}`);
  lines.push('', `> ${result.verification.note}`, '');
  return lines.join('\n');
}

export function renderParseErrors(errors) {
  const lines = ['# EPRJ3 Lens 解析错误', ''];
  for (const error of errors) {
    lines.push(`- \`${error.file}${error.line ? `:${error.line}` : ''}\` [${error.code}] ${error.message}`);
  }
  lines.push('');
  return lines.join('\n');
}
