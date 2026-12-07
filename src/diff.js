const SEVERITY_ORDER = { high: 3, medium: 2, low: 1 };
const POWER_NET = /(^|[_-])(GND|VCC|VDD|VSS|VBUS|VIN|VOUT|3V3|5V|12V|1V8|2V5)([_-]|$)/i;

function same(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function display(value) {
  if (value === null || value === undefined || value === '') return '(空)';
  return String(value);
}

function componentSubject(component) {
  return component.refdes ?? component.id ?? '(未知器件)';
}

function matchComponents(oldComponents, newComponents, items) {
  const pairs = [];
  const oldLeft = new Map(oldComponents.map((component, index) => [index, component]));
  const newLeft = new Map(newComponents.map((component, index) => [index, component]));

  const matchBy = (keyOf, reportAmbiguous = false) => {
    const oldGroups = new Map();
    const newGroups = new Map();
    for (const [index, component] of oldLeft) {
      const key = keyOf(component);
      if (!key) continue;
      if (!oldGroups.has(key)) oldGroups.set(key, []);
      oldGroups.get(key).push(index);
    }
    for (const [index, component] of newLeft) {
      const key = keyOf(component);
      if (!key) continue;
      if (!newGroups.has(key)) newGroups.set(key, []);
      newGroups.get(key).push(index);
    }
    for (const [key, oldIndexes] of oldGroups) {
      const newIndexes = newGroups.get(key) ?? [];
      if (oldIndexes.length === 1 && newIndexes.length === 1) {
        pairs.push([oldLeft.get(oldIndexes[0]), newLeft.get(newIndexes[0])]);
        oldLeft.delete(oldIndexes[0]);
        newLeft.delete(newIndexes[0]);
      } else if (reportAmbiguous && newIndexes.length > 0) {
        items.push({
          category: 'component.uncertain-match',
          severity: 'medium',
          subject: key,
          summary: `器件 ${key} 在两个版本中无法唯一匹配，未自动合并`,
          before: oldIndexes.map((index) => componentSubject(oldLeft.get(index))),
          after: newIndexes.map((index) => componentSubject(newLeft.get(index))),
        });
      }
    }
  };

  matchBy((component) => component.id ? `${component.documentId ?? component.document}\u0000${component.id}` : null);
  matchBy((component) => component.uniqueId ? `${component.documentKind}\u0000${component.uniqueId}` : null);
  matchBy(
    (component) => component.refdes ? `${component.documentId ?? component.document}\u0000${component.refdes}\u0000${component.partId ?? ''}` : null,
    true,
  );
  return {
    pairs,
    removed: [...oldLeft.values()],
    added: [...newLeft.values()],
  };
}

function diffComponents(oldModel, newModel, items) {
  const kinds = new Set([
    ...oldModel.components.map((component) => component.documentKind),
    ...newModel.components.map((component) => component.documentKind),
  ]);

  for (const kind of kinds) {
    const oldComponents = oldModel.components.filter((component) => component.documentKind === kind);
    const newComponents = newModel.components.filter((component) => component.documentKind === kind);
    const { pairs, removed, added } = matchComponents(oldComponents, newComponents, items);
    const label = kind === 'pcb' ? 'PCB 器件' : kind === 'schematic' ? '原理图器件' : `${kind} 器件`;

    for (const component of removed) {
      items.push({
        category: kind === 'pcb' ? 'pcb.removed' : 'component.removed',
        severity: 'medium',
        subject: componentSubject(component),
        summary: `${label} ${componentSubject(component)} 被删除`,
        before: component,
        after: null,
      });
    }
    for (const component of added) {
      items.push({
        category: kind === 'pcb' ? 'pcb.added' : 'component.added',
        severity: 'medium',
        subject: componentSubject(component),
        summary: `${label} ${componentSubject(component)} 被新增`,
        before: null,
        after: component,
      });
    }

    for (const [before, after] of pairs) {
      const subject = componentSubject(after);
      if (kind === 'pcb') {
        if (!same(before.x, after.x) || !same(before.y, after.y)) {
          items.push({
            category: 'pcb.moved',
            severity: 'low',
            subject,
            summary: `PCB 器件 ${subject} 位置从 (${display(before.x)}, ${display(before.y)}) 移动到 (${display(after.x)}, ${display(after.y)})`,
            before: { x: before.x, y: before.y },
            after: { x: after.x, y: after.y },
          });
        }
        if (!same(before.rotation, after.rotation)) {
          items.push({
            category: 'pcb.rotated',
            severity: 'low',
            subject,
            summary: `PCB 器件 ${subject} 旋转角度从 ${display(before.rotation)}° 变为 ${display(after.rotation)}°`,
            before: before.rotation,
            after: after.rotation,
          });
        }
        if (!same(before.layer, after.layer)) {
          items.push({
            category: 'pcb.layer-changed',
            severity: 'medium',
            subject,
            summary: `PCB 器件 ${subject} 从 ${display(before.layer)} 层变为 ${display(after.layer)} 层`,
            before: before.layer,
            after: after.layer,
          });
        }
      }

      const fields = ['refdes', 'value', 'name', 'footprint', 'device', 'supplierPart'];
      const changes = fields
        .filter((field) => !same(before[field], after[field]))
        .map((field) => ({ field, before: before[field], after: after[field] }));

      const attrKeys = new Set([...Object.keys(before.attributes), ...Object.keys(after.attributes)]);
      for (const key of attrKeys) {
        if ([
          'designator', 'refdes', 'reference', 'value', 'comment', 'footprint', 'package',
          'uniqueid', 'channelid', 'groupid', 'check', 'device', 'name', 'symbol', 'supplierpart',
          // 编辑器在 modify 时物化的默认属性，不是用户改动
          'devicename', 'footprintname', 'isswitchclose',
        ].includes(key)) continue;
        if (!same(before.attributes[key], after.attributes[key])) {
          changes.push({
            field: `attributes.${key}`,
            before: before.attributes[key] ?? null,
            after: after.attributes[key] ?? null,
          });
        }
      }

      if (changes.length > 0) {
        items.push({
          category: 'component.changed',
          severity: 'medium',
          subject,
          summary: `${label} ${subject} 发生变化：${changes.map((change) => `${change.field} ${display(change.before)} → ${display(change.after)}`).join('；')}`,
          before: Object.fromEntries(changes.map((change) => [change.field, change.before])),
          after: Object.fromEntries(changes.map((change) => [change.field, change.after])),
          changes,
        });
      }
    }
  }
}

function endpointKey(net) {
  return net.endpoints.join('\u0000');
}


// 原理图引脚级判定：用推断出的引脚->网络映射区分改名与改接。
// 返回已解释的网络名集合，标签计数/增删报告对这些网络不再重复报告。
function diffSchematicPins(oldModel, newModel, items) {
  const explained = new Set();
  const oldPins = oldModel.schPinNets ?? {};
  const newPins = newModel.schPinNets ?? {};
  if (Object.keys(oldPins).length === 0 && Object.keys(newPins).length === 0) return explained;

  const endpointsByNet = (pins) => {
    const map = new Map();
    for (const [endpoint, net] of Object.entries(pins)) {
      if (!map.has(net)) map.set(net, []);
      map.get(net).push(endpoint);
    }
    for (const list of map.values()) list.sort();
    return map;
  };
  const oldByNet = endpointsByNet(oldPins);
  const newByNet = endpointsByNet(newPins);

  // 改名：旧网络消失、新网络出现、引脚端点集合完全一致且候选唯一。
  const renameMap = new Map();
  const claimedNew = new Set();
  for (const [before, endpoints] of oldByNet) {
    if (newByNet.has(before) || endpoints.length === 0) continue;
    const candidates = [...newByNet.entries()]
      .filter(([after, list]) => !oldByNet.has(after) && !claimedNew.has(after)
        && list.join('\u0000') === endpoints.join('\u0000'));
    if (candidates.length !== 1) continue;
    const [after] = candidates[0];
    renameMap.set(before, after);
    claimedNew.add(after);
    explained.add(before);
    explained.add(after);
    items.push({
      category: 'net.renamed',
      severity: POWER_NET.test(before) || POWER_NET.test(after) ? 'high' : 'medium',
      subject: `${before} → ${after}`,
      summary: `网络 ${before} 改名为 ${after}，原理图引脚端点集合不变（${endpoints.join(', ')}）`,
      before: { name: before, schEndpoints: endpoints },
      after: { name: after, schEndpoints: endpoints },
    });
  }

  // 改接：同一引脚在两版连到不同网络（改名解释掉的不算）。
  const rewires = new Map();
  for (const [endpoint, before] of Object.entries(oldPins)) {
    const after = newPins[endpoint];
    if (!after || after === before) continue;
    if (renameMap.get(before) === after) continue;
    const key = `${before}\u0000${after}`;
    if (!rewires.has(key)) rewires.set(key, { before, after, endpoints: [] });
    rewires.get(key).endpoints.push(endpoint);
    explained.add(before);
    explained.add(after);
  }
  for (const { before, after, endpoints } of rewires.values()) {
    endpoints.sort();
    items.push({
      category: 'net.rewired',
      severity: POWER_NET.test(before) || POWER_NET.test(after) ? 'high' : 'medium',
      subject: `${before} → ${after}`,
      summary: `原理图引脚改接：${endpoints.join(', ')} 从 ${before} 改接到 ${after}`,
      before: { name: before, schEndpoints: endpoints },
      after: { name: after, schEndpoints: endpoints },
      changes: { movedEndpoints: endpoints, from: before, to: after },
    });
  }
  return explained;
}

function diffNets(oldModel, newModel, items, explainedSchNets = new Set()) {
  const oldNets = new Map(oldModel.nets.map((net) => [net.name, net]));
  const newNets = new Map(newModel.nets.map((net) => [net.name, net]));
  const removed = [...oldNets.values()].filter((net) => !newNets.has(net.name));
  const added = [...newNets.values()].filter((net) => !oldNets.has(net.name));
  const renamedRemoved = new Set();
  const renamedAdded = new Set();

  for (const before of removed) {
    if (before.endpoints.length === 0) continue;
    const candidates = added.filter((after) => !renamedAdded.has(after.name) && endpointKey(after) === endpointKey(before));
    if (candidates.length === 1) {
      const after = candidates[0];
      renamedRemoved.add(before.name);
      renamedAdded.add(after.name);
      items.push({
        category: 'net.renamed',
        severity: POWER_NET.test(before.name) || POWER_NET.test(after.name) ? 'high' : 'medium',
        subject: `${before.name} → ${after.name}`,
        summary: `网络 ${before.name} 改名为 ${after.name}，连接端点集合不变`,
        before,
        after,
      });
    }
  }

  for (const net of removed.filter((item) => !renamedRemoved.has(item.name) && !explainedSchNets.has(item.name))) {
    items.push({
      category: 'net.removed',
      severity: POWER_NET.test(net.name) ? 'high' : 'medium',
      subject: net.name,
      summary: `网络 ${net.name} 被删除`,
      before: net,
      after: null,
    });
  }
  for (const net of added.filter((item) => !renamedAdded.has(item.name) && !explainedSchNets.has(item.name))) {
    items.push({
      category: 'net.added',
      severity: POWER_NET.test(net.name) ? 'high' : 'medium',
      subject: net.name,
      summary: `网络 ${net.name} 被新增`,
      before: null,
      after: net,
    });
  }

  for (const [name, before] of oldNets) {
    const after = newNets.get(name);
    if (!after) continue;
    if (explainedSchNets.has(name) && (before.schEndpoints?.length || after.schEndpoints?.length)) continue;
    // 有 PCB 端点时按 PCB 端点比（原理图侧已由引脚推断判定，
    // 不能让原理图端点掩盖 PCB 未同步/器件删除造成的端点变化）。
    const usePcb = (before.pcbEndpoints?.length ?? 0) > 0 || (after.pcbEndpoints?.length ?? 0) > 0;
    const beforeEndpoints = usePcb ? (before.pcbEndpoints ?? []) : before.endpoints;
    const afterEndpoints = usePcb ? (after.pcbEndpoints ?? []) : after.endpoints;
    if (beforeEndpoints.join('\u0000') === afterEndpoints.join('\u0000')) continue;
    const beforeSet = new Set(beforeEndpoints);
    const afterSet = new Set(afterEndpoints);
    const addedEndpoints = afterEndpoints.filter((endpoint) => !beforeSet.has(endpoint));
    const removedEndpoints = beforeEndpoints.filter((endpoint) => !afterSet.has(endpoint));
    items.push({
      category: 'net.rewired',
      severity: POWER_NET.test(name) ? 'high' : 'medium',
      subject: name,
      summary: `网络 ${name} 连接关系变化：新增端点 ${addedEndpoints.join(', ') || '(无)'}；移除端点 ${removedEndpoints.join(', ') || '(无)'}`,
      before,
      after,
      changes: { addedEndpoints, removedEndpoints },
    });
  }

  // 原理图网络标签计数变化：抓改名/改接在原理图侧的痕迹
  // （PCB 未同步时 PAD_NET 仍是旧名，端点集合看不出变化）
  for (const [name, before] of oldNets) {
    const after = newNets.get(name);
    if (explainedSchNets.has(name)) continue;
    const beforeLabels = before.schLabels ?? 0;
    const afterLabels = after?.schLabels ?? 0;
    if (beforeLabels === afterLabels) continue;
    items.push({
      category: 'net.label-changed',
      severity: POWER_NET.test(name) ? 'high' : 'medium',
      subject: name,
      summary: `网络 ${name} 原理图标签数量从 ${beforeLabels} 变为 ${afterLabels}（可能改名或改接，请用网表复核）`,
      before: { schLabels: beforeLabels },
      after: { schLabels: afterLabels },
    });
  }
  for (const [name, after] of newNets) {
    if (oldNets.has(name) || !(after.schLabels > 0) || explainedSchNets.has(name)) continue;
    items.push({
      category: 'net.label-changed',
      severity: POWER_NET.test(name) ? 'high' : 'medium',
      subject: name,
      summary: `网络 ${name} 原理图标签数量从 0 变为 ${after.schLabels}（可能改名或改接，请用网表复核）`,
      before: { schLabels: 0 },
      after: { schLabels: after.schLabels },
    });
  }
}

function bomKey(line) {
  return [line.value ?? '', line.footprint ?? '', line.device ?? '', line.supplierPart ?? ''].join('\u0000');
}

function diffBom(oldModel, newModel, items) {
  const oldBom = new Map(oldModel.bom.map((line) => [bomKey(line), line]));
  const newBom = new Map(newModel.bom.map((line) => [bomKey(line), line]));
  for (const [key, before] of oldBom) {
    const after = newBom.get(key);
    if (!after) {
      items.push({
        category: 'bom.removed',
        severity: 'low',
        subject: `${display(before.value)} / ${display(before.footprint)}`,
        summary: `BOM 行被删除：${display(before.value)} / ${display(before.footprint)}，原位号 ${before.refdes.join(', ')}`,
        before,
        after: null,
      });
    } else if (!same(before.refdes, after.refdes)) {
      items.push({
        category: 'bom.changed',
        severity: 'low',
        subject: `${display(before.value)} / ${display(before.footprint)}`,
        summary: `BOM 行 ${display(before.value)} / ${display(before.footprint)} 位号从 ${before.refdes.join(', ')} 变为 ${after.refdes.join(', ')}`,
        before,
        after,
      });
    }
  }
  for (const [key, after] of newBom) {
    if (oldBom.has(key)) continue;
    items.push({
      category: 'bom.added',
      severity: 'low',
      subject: `${display(after.value)} / ${display(after.footprint)}`,
      summary: `BOM 行被新增：${display(after.value)} / ${display(after.footprint)}，位号 ${after.refdes.join(', ')}`,
      before: null,
      after,
    });
  }
}

function diffGenericRecords(oldModel, newModel, items) {
  const specialized = new Set(['COMPONENT', 'ATTR', 'PIN', 'PAD', 'PAD_NET', 'NET', 'NETLABEL', 'PORT', 'WIRE', 'LINE']);
  const groups = new Map();
  const add = (record, change) => {
    if (specialized.has(record.type)) return;
    const key = `${record.documentId ?? record.document}\u0000${record.type}`;
    if (!groups.has(key)) {
      groups.set(key, {
        document: record.document,
        type: record.type,
        added: [],
        removed: [],
        changed: [],
      });
    }
    groups.get(key)[change].push(record.id);
  };

  for (const [key, before] of oldModel.genericRecords) {
    const after = newModel.genericRecords.get(key);
    if (!after) add(before, 'removed');
    else if (!same(before.payload, after.payload)) add(before, 'changed');
  }
  for (const [key, after] of newModel.genericRecords) {
    if (!oldModel.genericRecords.has(key)) add(after, 'added');
  }

  for (const group of groups.values()) {
    const total = group.added.length + group.removed.length + group.changed.length;
    items.push({
      category: 'records.changed',
      severity: 'low',
      subject: `${group.document} / ${group.type}`,
      summary: `${group.document} 中 ${group.type} 记录变化 ${total} 条（新增 ${group.added.length}、删除 ${group.removed.length}、修改 ${group.changed.length}）`,
      before: null,
      after: null,
      changes: group,
    });
  }
}

function buildChecklist(items) {
  const checklist = [];
  const categories = new Set(items.map((item) => item.category));
  if ([...categories].some((category) => category.startsWith('net.'))) {
    checklist.push('逐项确认网络改名、改接与电源/地网络变化，并用嘉立创EDA导出的网表复核。');
  }
  if (categories.has('component.changed') || [...categories].some((category) => category.startsWith('bom.'))) {
    checklist.push('确认器件参数、封装和 BOM 分组与采购/贴片需求一致。');
  }
  if ([...categories].some((category) => category.startsWith('pcb.'))) {
    checklist.push('在 PCB 中确认器件位置、旋转、层和装配方向，并运行 PCB DRC。');
  }
  if (categories.has('component.uncertain-match')) {
    checklist.push('人工确认无法唯一匹配的器件身份，避免把新增/删除误判为改版。');
  }
  if (items.length === 0) checklist.push('未发现语义变化；仍建议在嘉立创EDA中打开工程做最终确认。');
  return checklist;
}

export function diffModels(oldModel, newModel) {
  const items = [];
  diffComponents(oldModel, newModel, items);
  const explainedSchNets = diffSchematicPins(oldModel, newModel, items);
  diffNets(oldModel, newModel, items, explainedSchNets);
  diffBom(oldModel, newModel, items);
  diffGenericRecords(oldModel, newModel, items);

  items.sort((a, b) => (
    SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]
    || a.category.localeCompare(b.category)
    || a.subject.localeCompare(b.subject)
  ));
  items.forEach((item, index) => {
    item.id = `D${String(index + 1).padStart(3, '0')}`;
  });

  return {
    schemaVersion: 1,
    oldProject: oldModel.project.name,
    newProject: newModel.project.name,
    summary: {
      total: items.length,
      high: items.filter((item) => item.severity === 'high').length,
      medium: items.filter((item) => item.severity === 'medium').length,
      low: items.filter((item) => item.severity === 'low').length,
    },
    items,
    checklist: buildChecklist(items),
    verification: {
      status: 'not-run',
      note: '尚未通过嘉立创EDA CLI 运行 DRC、网表和 BOM 复核。',
    },
  };
}
