const SEVERITY_LABEL = { high: '高', medium: '中', low: '低' };

export function renderMarkdown(result) {
  const lines = [
    '# EPRJ3 Lens 语义 Diff 报告',
    '',
    `- 旧工程：${result.oldProject}`,
    `- 新工程：${result.newProject}`,
    `- 变更总数：${result.summary.total}（高 ${result.summary.high} / 中 ${result.summary.medium} / 低 ${result.summary.low}）`,
    `- EDA CLI 复核：${result.verification.status === 'not-run' ? '未运行' : result.verification.status}`,
    '',
    '## 变更明细',
    '',
  ];

  if (result.items.length === 0) {
    lines.push('未发现语义变化。', '');
  } else {
    for (const item of result.items) {
      lines.push(`- **[${item.id}] [${SEVERITY_LABEL[item.severity]}] ${item.summary}**`);
      lines.push(`  - 类型：\`${item.category}\``);
    }
    lines.push('');
  }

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
