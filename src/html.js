// 单文件 HTML 高亮报告：左变更清单、右 PCB 板图（自解析记录绘制）。
// 改过的器件高亮、移动画箭头、删除打叉、新增标绿；点清单条目图上闪烁。
// 无第三方依赖、无外部资源，离线可打开。

import { groupItems } from './groups.js';

const SEVERITY_LABEL = { high: '高', medium: '中', low: '低' };

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// 每个位号的板图状态：added / removed / moved / changed，及关联条目编号。
function componentStates(result) {
  const states = new Map();
  const rank = { changed: 1, moved: 2, added: 3, removed: 3 };
  const mark = (refdes, state, itemId) => {
    if (!refdes) return;
    const current = states.get(refdes) ?? { state: null, items: [] };
    if (!current.state || rank[state] > rank[current.state]) current.state = state;
    current.items.push(itemId);
    states.set(refdes, current);
  };
  for (const item of result.items) {
    if (item.category === 'pcb.added' || item.category === 'component.added') mark(item.subject, 'added', item.id);
    else if (item.category === 'pcb.removed' || item.category === 'component.removed') mark(item.subject, 'removed', item.id);
    else if (item.category === 'pcb.moved') mark(item.subject, 'moved', item.id);
    else if (['component.changed', 'pcb.rotated', 'pcb.layer-changed'].includes(item.category)) mark(item.subject, 'changed', item.id);
  }
  return states;
}

function renderBoardSvg(result) {
  const oldBoard = result.board?.old;
  const newBoard = result.board?.new;
  if (!oldBoard && !newBoard) {
    return '<p class="empty">两个版本都没有 PCB 文档，无法画板图。</p>';
  }
  const states = componentStates(result);
  const oldByRefdes = new Map((oldBoard?.components ?? []).map((c) => [c.refdes, c]));
  const newByRefdes = new Map((newBoard?.components ?? []).map((c) => [c.refdes, c]));

  const points = [
    ...(oldBoard?.outline ?? []),
    ...(newBoard?.outline ?? []),
    ...[...oldByRefdes.values(), ...newByRefdes.values()].map((c) => [c.x, c.y]),
  ];
  if (points.length === 0) return '<p class="empty">PCB 文档里没有板框和器件坐标。</p>';
  const margin = 160;
  const minX = Math.min(...points.map((p) => p[0])) - margin;
  const maxX = Math.max(...points.map((p) => p[0])) + margin;
  const minY = Math.min(...points.map((p) => p[1])) - margin;
  const maxY = Math.max(...points.map((p) => p[1])) + margin;
  // PCB 坐标 y 向上，SVG y 向下，翻转。
  const sx = (x) => (x - minX).toFixed(1);
  const sy = (y) => (maxY - y).toFixed(1);
  const fontSize = Math.max(28, (maxX - minX) / 55);

  const parts = [];
  parts.push(`<svg viewBox="0 0 ${(maxX - minX).toFixed(0)} ${(maxY - minY).toFixed(0)}" role="img" aria-label="PCB 板图">`);
  parts.push('<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#d97706"/></marker></defs>');

  const outline = newBoard?.outline?.length ? newBoard.outline : oldBoard.outline;
  if (outline.length > 1) {
    const polygon = outline.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ');
    parts.push(`<polygon class="outline" points="${polygon}"/>`);
  }

  const drawComponent = (component, state, ghost) => {
    const w = Math.max(component.width, 40);
    const h = Math.max(component.height, 30);
    const rotation = -(component.rotation ?? 0);
    const cls = ['comp', state ? `state-${state}` : '', ghost ? 'ghost' : ''].join(' ').trim();
    const itemIds = states.get(component.refdes)?.items.join(' ') ?? '';
    const group = [
      `<g class="${cls}" data-refdes="${escapeHtml(component.refdes)}" data-items="${escapeHtml(itemIds)}" transform="translate(${sx(component.x)} ${sy(component.y)}) rotate(${rotation})">`,
      `<rect x="${(-w / 2).toFixed(1)}" y="${(-h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6"/>`,
    ];
    if (state === 'removed') {
      group.push(`<line x1="${(-w / 2).toFixed(1)}" y1="${(-h / 2).toFixed(1)}" x2="${(w / 2).toFixed(1)}" y2="${(h / 2).toFixed(1)}"/>`);
      group.push(`<line x1="${(-w / 2).toFixed(1)}" y1="${(h / 2).toFixed(1)}" x2="${(w / 2).toFixed(1)}" y2="${(-h / 2).toFixed(1)}"/>`);
    }
    group.push('</g>');
    group.push(`<text class="refdes ${state ? `state-${state}` : ''}" data-refdes="${escapeHtml(component.refdes)}" x="${sx(component.x)}" y="${(Number(sy(component.y)) - h / 2 - fontSize * 0.35).toFixed(1)}" font-size="${fontSize.toFixed(0)}">${escapeHtml(component.refdes)}</text>`);
    return group.join('');
  };

  // 移动箭头先画，压在器件下面。
  for (const item of result.items) {
    if (item.category !== 'pcb.moved') continue;
    const before = oldByRefdes.get(item.subject);
    const after = newByRefdes.get(item.subject);
    if (!before || !after) continue;
    parts.push(`<line class="move-arrow" data-refdes="${escapeHtml(item.subject)}" x1="${sx(before.x)}" y1="${sy(before.y)}" x2="${sx(after.x)}" y2="${sy(after.y)}" marker-end="url(#arrow)"/>`);
    parts.push(drawComponent(before, 'moved', true));
  }

  for (const component of newByRefdes.values()) {
    parts.push(drawComponent(component, states.get(component.refdes)?.state ?? null, false));
  }
  // 删除的器件在旧位置打叉。
  for (const component of oldByRefdes.values()) {
    if (newByRefdes.has(component.refdes)) continue;
    parts.push(drawComponent(component, 'removed', true));
  }

  parts.push('</svg>');
  return parts.join('\n');
}

export function renderHtml(result) {
  const states = componentStates(result);
  const boardRefdes = new Set([
    ...(result.board?.old?.components ?? []).map((c) => c.refdes),
    ...(result.board?.new?.components ?? []).map((c) => c.refdes),
  ]);
  const renderItem = (item) => {
    const onBoard = boardRefdes.has(item.subject);
    return `<li class="item severity-${item.severity}${onBoard ? ' on-board' : ''}" data-refdes="${escapeHtml(item.subject)}" tabindex="0">
        <span class="badge">${item.id}</span><span class="sev">${SEVERITY_LABEL[item.severity]}</span>
        <span class="summary">${escapeHtml(item.summary)}</span>
        <span class="category">${escapeHtml(item.category)}</span>
      </li>`;
  };
  const itemRows = result.items.length === 0
    ? '<p class="empty">未发现语义变化。</p>'
    : groupItems(result.items).map((group) => {
      const hasHigh = group.items.some((item) => item.severity === 'high');
      const subgroups = group.subgroups.map((subgroup) => {
        const rows = `<ul class="items">${subgroup.items.map(renderItem).join('\n')}</ul>`;
        if (subgroup.items.length < 2) return rows;
        return `<details class="subgroup" open><summary>${escapeHtml(subgroup.subject)}（${subgroup.items.length} 项）</summary>${rows}</details>`;
      }).join('\n');
      return `<details class="group" ${hasHigh ? 'open' : ''}><summary>${escapeHtml(group.label)}（${group.items.length} 项）</summary>${subgroups}</details>`;
    }).join('\n');
  const checklist = result.checklist.map((entry) => `<li>${escapeHtml(entry)}</li>`).join('\n');
  const verificationText = result.verification.status === 'not-run'
    ? 'EDA CLI 复核：未运行'
    : `EDA CLI 复核：已完成（${escapeHtml(result.verification.source ?? '')}）`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>EPRJ3 Lens 语义 Diff 报告</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, "Noto Sans CJK SC", sans-serif; margin: 0; padding: 16px; background: #f6f3ec; color: #26221c; }
  @media (prefers-color-scheme: dark) { body { background: #1c1a17; color: #e8e2d6; } .item, .board { background: #26231f !important; border-color: #3d3830 !important; } }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { font-size: 13px; opacity: .75; margin-bottom: 14px; }
  .layout { display: flex; gap: 16px; align-items: flex-start; }
  .list { flex: 1 1 42%; min-width: 280px; }
  .board { flex: 1 1 58%; background: #fffdf8; border: 1px solid #ddd5c4; border-radius: 10px; padding: 10px; position: sticky; top: 16px; }
  .board svg { width: 100%; height: auto; display: block; }
  @media (max-width: 820px) { .layout { flex-direction: column; } .board { position: static; width: 100%; box-sizing: border-box; } }
  ul.items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .item { background: #fffdf8; border: 1px solid #ddd5c4; border-left: 4px solid #b8ab8f; border-radius: 8px; padding: 8px 10px; font-size: 14px; }
  .item.on-board { cursor: pointer; }
  .item.severity-high { border-left-color: #c0392b; }
  .item.severity-medium { border-left-color: #d97706; }
  .item.severity-low { border-left-color: #8a9a5b; }
  .badge { font-family: ui-monospace, monospace; font-weight: 700; margin-right: 6px; }
  .sev { font-size: 12px; border: 1px solid currentColor; border-radius: 4px; padding: 0 4px; margin-right: 6px; }
  .category { display: block; font-size: 12px; opacity: .6; font-family: ui-monospace, monospace; margin-top: 2px; }
  .legend { font-size: 13px; margin: 10px 0 0; display: flex; gap: 14px; flex-wrap: wrap; }
  .legend i { display: inline-block; width: 12px; height: 12px; border-radius: 3px; margin-right: 4px; vertical-align: -1px; }
  .outline { fill: #173a5e; stroke: #d8cfae; stroke-width: 6; }
  .comp rect { fill: #2e4a6b; stroke: #9db8d2; stroke-width: 3; }
  .comp.state-changed rect, .comp.state-moved:not(.ghost) rect { fill: #7a4a12; stroke: #f5a623; stroke-width: 6; }
  .comp.state-added rect { fill: #14532d; stroke: #22c55e; stroke-width: 6; }
  .comp.state-removed rect { fill: none; stroke: #ef4444; stroke-width: 5; stroke-dasharray: 14 8; }
  .comp.state-removed line { stroke: #ef4444; stroke-width: 7; }
  .comp.ghost { opacity: .55; }
  .move-arrow { stroke: #d97706; stroke-width: 7; stroke-dasharray: 18 10; }
  .refdes { fill: #e8e2d6; text-anchor: middle; font-family: ui-monospace, monospace; pointer-events: none; }
  .refdes.state-added { fill: #4ade80; font-weight: 700; }
  .refdes.state-removed { fill: #f87171; font-weight: 700; }
  .refdes.state-changed, .refdes.state-moved { fill: #fbbf24; font-weight: 700; }
  @keyframes flash { 0%, 100% { opacity: 1; } 50% { opacity: .15; } }
  .flash { animation: flash .45s ease-in-out 4; }
  .empty { opacity: .7; }
  details.group { margin-bottom: 10px; }
  details.group > summary { font-weight: 700; font-size: 15px; cursor: pointer; padding: 6px 2px; }
  details.subgroup { margin: 4px 0 8px 10px; }
  details.subgroup > summary { font-family: ui-monospace, monospace; font-size: 13px; cursor: pointer; padding: 3px 2px; opacity: .85; }
  details.subgroup ul.items { margin-top: 6px; }
  .checklist { font-size: 14px; }
</style>
</head>
<body>
<h1>EPRJ3 Lens 语义 Diff 报告</h1>
<div class="meta">旧工程：${escapeHtml(result.oldProject)} · 新工程：${escapeHtml(result.newProject)} ·
变更 ${result.summary.total} 项（高 ${result.summary.high} / 中 ${result.summary.medium} / 低 ${result.summary.low}）· ${verificationText}</div>
<div class="layout">
  <div class="list">
${itemRows}
    <h2>复核清单</h2>
    <ul class="checklist">
${checklist}
    </ul>
  </div>
  <div class="board">
${renderBoardSvg(result)}
    <p class="legend">
      <span><i style="background:#f5a623"></i>改动/移动</span>
      <span><i style="background:#22c55e"></i>新增</span>
      <span><i style="background:#ef4444"></i>删除（旧位置打叉）</span>
      <span>虚线箭头：移动方向</span>
    </p>
  </div>
</div>
<script>
  document.querySelectorAll('.item.on-board').forEach((row) => {
    const flash = () => {
      const refdes = row.dataset.refdes;
      document.querySelectorAll('[data-refdes]').forEach((el) => {
        if (el.dataset.refdes !== refdes || el === row) return;
        el.classList.remove('flash');
        void el.getBoundingClientRect();
        el.classList.add('flash');
      });
    };
    row.addEventListener('click', flash);
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter') flash(); });
  });
</script>
</body>
</html>
`;
}
