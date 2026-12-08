// 报告分组：先按大类（器件与 PCB 布局 / 网络 / BOM / 其他记录），
// 组内同位号（或同网络）的多条再归到一个子组，标题带计数。
const GROUP_DEFS = [
  {
    key: 'components',
    label: '器件与 PCB 布局',
    match: (category) => category.startsWith('component.') || category.startsWith('pcb.'),
  },
  { key: 'nets', label: '网络变化', match: (category) => category.startsWith('net.') },
  { key: 'bom', label: 'BOM', match: (category) => category.startsWith('bom.') },
  { key: 'records', label: '其他记录', match: () => true },
];

export function groupItems(items) {
  const groups = GROUP_DEFS.map((def) => ({ ...def, items: [] }));
  for (const item of items) {
    groups.find((group) => group.match(item.category)).items.push(item);
  }
  return groups
    .filter((group) => group.items.length > 0)
    .map((group) => {
      const subgroups = [];
      const bySubject = new Map();
      for (const item of group.items) {
        if (!bySubject.has(item.subject)) {
          const subgroup = { subject: item.subject, items: [] };
          bySubject.set(item.subject, subgroup);
          subgroups.push(subgroup);
        }
        bySubject.get(item.subject).items.push(item);
      }
      return { key: group.key, label: group.label, items: group.items, subgroups };
    });
}
