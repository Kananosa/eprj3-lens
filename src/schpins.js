// 原理图引脚级端点推断。
//
// 真实 .epru/.esch2 记录结构（2026-12-07 用 555 工程导出文件验证）：
// - SYMBOL 文档：PIN 记录带符号局部坐标，ATTR（parentId=PIN id）给出
//   Pin Number / Pin Name；PIN 的 partId 与原理图 COMPONENT 的 partId 对应。
// - SCH_PAGE 文档：COMPONENT 带 x/y/rotation/isMirror，ATTR 给出
//   Designator 与 Symbol（符号文档 uuid）。
// - 导线由 LINE 段组成，payload.lineGroup 指向 WIRE 记录 id；
//   网络名是 ATTR key=NET、parentId=WIRE id，标签坐标在同一 ATTR 上。
//
// 推断原则：引脚坐标（符号局部坐标经镜像/旋转/平移）与导线段端点
// 精确重合才算连接；只落在段中间（T 形搭接）作为次级证据。
// 多条不同网络的导线在同一引脚处相交、或引脚无导线时，标不确定，
// 不静默猜测。注意标签短线可能与相邻短线共线重叠，因此不能用
// “点在线段上”把不同 WIRE 合并成同一网络，只能按 WIRE 自身的
// NET 标签定名；无标签导线靠与有标签导线共享段端点传播网络名，
// 传播出多个候选时同样标不确定。

const EPS = 0.01;

function pointKey(x, y) {
  return `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`;
}

function samePoint(a, b) {
  return Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS;
}

function onSegment(point, segment) {
  const { start, end } = segment;
  const cross = (point.x - start.x) * (end.y - start.y)
    - (point.y - start.y) * (end.x - start.x);
  if (Math.abs(cross) > EPS) return false;
  return point.x >= Math.min(start.x, end.x) - EPS
    && point.x <= Math.max(start.x, end.x) + EPS
    && point.y >= Math.min(start.y, end.y) - EPS
    && point.y <= Math.max(start.y, end.y) + EPS;
}

function attrsByParent(document) {
  const byParent = new Map();
  for (const record of document.records) {
    if (record.type !== 'ATTR' || !record.payload || typeof record.payload !== 'object') continue;
    const parentId = record.payload.parentId;
    const key = record.payload.key;
    if (!parentId || !key) continue;
    if (!byParent.has(parentId)) byParent.set(parentId, {});
    byParent.get(parentId)[key] = record.payload.value;
  }
  return byParent;
}

// 从 SYMBOL 文档提取引脚定义：uuid -> [{partId, number, name, x, y}]
export function collectSymbolPins(documents) {
  const symbols = new Map();
  for (const document of documents) {
    if (document.docType !== 'SYMBOL' || !document.uuid) continue;
    const attrs = attrsByParent(document);
    const pins = [];
    for (const record of document.records) {
      if (record.type !== 'PIN' || !record.payload || typeof record.payload !== 'object') continue;
      const pinAttrs = attrs.get(record.id) ?? {};
      const number = pinAttrs['Pin Number'] ?? pinAttrs['Pin Name'] ?? null;
      if (number === null || number === '') continue;
      if (!Number.isFinite(record.payload.x) || !Number.isFinite(record.payload.y)) continue;
      pins.push({
        partId: record.payload.partId ?? null,
        number: String(number),
        name: pinAttrs['Pin Name'] ?? null,
        x: record.payload.x,
        y: record.payload.y,
      });
    }
    if (pins.length > 0) symbols.set(String(document.uuid), pins);
  }
  return symbols;
}

function transformPin(component, pin) {
  let { x, y } = pin;
  if (component.isMirror) x = -x;
  const rotation = component.rotation ?? 0;
  if (rotation) {
    const theta = (rotation * Math.PI) / 180;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    [x, y] = [x * cos - y * sin, x * sin + y * cos];
  }
  return { x: component.x + x, y: component.y + y };
}

// 对一个原理图文档做引脚推断。
// components: model 已提取的该文档器件（带 refdes/id/partId/x/y/rotation）
// 返回 { pinNets: Map<endpoint, net>, uncertain: [{endpoint, reason, candidates}] }
export function inferSchematicPinNets(document, components, symbols) {
  const attrs = attrsByParent(document);

  // 导线组：lineGroup(WIRE id) -> {segments, net}
  const wireGroups = new Map();
  const ensureGroup = (id) => {
    if (!wireGroups.has(id)) wireGroups.set(id, { id, segments: [], net: null });
    return wireGroups.get(id);
  };
  for (const record of document.records) {
    if (record.type === 'LINE' && record.payload && typeof record.payload === 'object') {
      const p = record.payload;
      if (![p.startX, p.startY, p.endX, p.endY].every(Number.isFinite)) continue;
      ensureGroup(p.lineGroup ?? record.id).segments.push({
        start: { x: p.startX, y: p.startY },
        end: { x: p.endX, y: p.endY },
      });
    }
    if (record.type === 'ATTR' && record.payload?.key === 'NET' && record.payload.parentId) {
      const group = ensureGroup(record.payload.parentId);
      if (record.payload.value) group.net = String(record.payload.value);
    }
  }

  // 无标签导线组靠共享段端点向有标签组传播网络名（并查集只合并
  // 端点精确重合的组；共线重叠/交叉不合并，避免标签短线误连）。
  const parent = new Map();
  const find = (id) => {
    if (!parent.has(id)) parent.set(id, id);
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    parent.set(id, root);
    return root;
  };
  // 两组都已带不同网络名时不合并：标签短线端点可能在几何上相接，
  // 但网络身份以各自 NET 标签为准（555 工程 LED_A/LED_K 短线即如此）。
  const rootNets = new Map();
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const netsA = rootNets.get(ra) ?? new Set();
    const netsB = rootNets.get(rb) ?? new Set();
    const merged = new Set([...netsA, ...netsB]);
    if (merged.size > 1) return;
    parent.set(ra, rb);
    rootNets.set(rb, merged);
  };
  const groupsAtPoint = new Map();
  for (const group of wireGroups.values()) {
    find(group.id);
    if (group.net) rootNets.set(group.id, new Set([group.net]));
    for (const segment of group.segments) {
      for (const point of [segment.start, segment.end]) {
        const key = pointKey(point.x, point.y);
        if (!groupsAtPoint.has(key)) groupsAtPoint.set(key, new Set());
        groupsAtPoint.get(key).add(group.id);
      }
    }
  }
  for (const groupIds of groupsAtPoint.values()) {
    const ids = [...groupIds];
    for (let i = 1; i < ids.length; i += 1) union(ids[0], ids[i]);
  }
  const netsOfRoot = new Map();
  for (const group of wireGroups.values()) {
    if (!group.net) continue;
    const root = find(group.id);
    if (!netsOfRoot.has(root)) netsOfRoot.set(root, new Set());
    netsOfRoot.get(root).add(group.net);
  }
  const groupNets = (group) => netsOfRoot.get(find(group.id)) ?? new Set();

  const pinNets = new Map();
  const uncertain = [];

  for (const component of components) {
    if (!component.refdes) continue;
    const symbolUuid = attrs.get(component.id)?.Symbol;
    const symbolPins = symbolUuid ? symbols.get(String(symbolUuid)) : null;
    if (!symbolPins) continue;
    if (!Number.isFinite(component.x) || !Number.isFinite(component.y)) continue;

    for (const pin of symbolPins) {
      if (pin.partId && component.partId && pin.partId !== component.partId) continue;
      const endpoint = `${component.refdes}.${pin.number}`;
      const point = transformPin(
        { x: component.x, y: component.y, rotation: component.rotation, isMirror: component.isMirror },
        pin,
      );

      const endpointGroups = [];
      const interiorGroups = [];
      for (const group of wireGroups.values()) {
        let atEndpoint = false;
        let onInterior = false;
        for (const segment of group.segments) {
          if (samePoint(point, segment.start) || samePoint(point, segment.end)) atEndpoint = true;
          else if (onSegment(point, segment)) onInterior = true;
        }
        if (atEndpoint) endpointGroups.push(group);
        else if (onInterior) interiorGroups.push(group);
      }
      const candidates = endpointGroups.length > 0 ? endpointGroups : interiorGroups;
      const nets = new Set();
      for (const group of candidates) {
        for (const net of groupNets(group)) nets.add(net);
      }

      if (nets.size === 1) {
        pinNets.set(endpoint, [...nets][0]);
      } else if (candidates.length === 0) {
        uncertain.push({ endpoint, reason: 'no-wire', candidates: [] });
      } else if (nets.size === 0) {
        uncertain.push({ endpoint, reason: 'unlabeled-wire', candidates: [] });
      } else {
        uncertain.push({ endpoint, reason: 'multiple-nets', candidates: [...nets].sort() });
      }
    }
  }

  return { pinNets, uncertain };
}
