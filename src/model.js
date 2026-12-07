import { collectSymbolPins, inferSchematicPinNets } from './schpins.js';

const VOLATILE_KEYS = new Set([
  'ticket',
  'client',
  'timestamp',
  'updatedAt',
  'createdAt',
  'selected',
  'locked',
  'visible',
  'zIndex',
]);

// 文档身份：优先 DOCHEAD uuid；无 uuid 时用段序号（.epru 内 path 形如
// 文件名#段号），避免两版文件名不同把同一文档拆成两份。
function documentIdentity(document) {
  if (document.uuid) return document.uuid;
  const hash = document.path.lastIndexOf('#');
  return hash >= 0 ? document.path.slice(hash) : document.path;
}

function firstValue(object, keys) {
  for (const key of keys) {
    if (object?.[key] !== undefined && object?.[key] !== null && object?.[key] !== '') {
      return object[key];
    }
  }
  return null;
}

function normalizeAttrKey(key) {
  return String(key ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function parentIdOf(payload) {
  return firstValue(payload, ['parentId', 'componentId', 'ownerId', 'targetId', 'parent']);
}

function collectAttributes(document) {
  const byParent = new Map();
  for (const record of document.records) {
    if (record.type !== 'ATTR') continue;
    const parentId = parentIdOf(record.payload);
    const key = firstValue(record.payload, ['key', 'name', 'attrName']);
    if (!parentId || !key) continue;
    if (!byParent.has(parentId)) byParent.set(parentId, {});
    byParent.get(parentId)[normalizeAttrKey(key)] = firstValue(record.payload, ['value', 'attrValue', 'text']);
  }
  return byParent;
}

function normalizeAngle(value) {
  if (!Number.isFinite(value)) return value ?? null;
  return ((value % 360) + 360) % 360;
}

function extractComponent(document, record, attributesByParent, library) {
  const payload = record.payload;
  const attrs = attributesByParent.get(record.id) ?? {};
  const embeddedAttrs = {};
  if (payload.attrs && typeof payload.attrs === 'object' && !Array.isArray(payload.attrs)) {
    for (const [key, value] of Object.entries(payload.attrs)) {
      embeddedAttrs[normalizeAttrKey(key)] = value;
    }
  }
  const allAttrs = { ...embeddedAttrs, ...attrs };

  const refdes = firstValue(allAttrs, ['designator', 'refdes', 'reference'])
    ?? firstValue(payload, ['designator', 'refDes', 'refdes', 'reference'])
    ?? (/^[A-Za-z]+[0-9]+[A-Za-z]?$/.test(payload.name ?? '') ? payload.name : null);
  const deviceId = firstValue(allAttrs, ['device'])
    ?? firstValue(payload, ['deviceId', 'deviceUuid', 'libraryUuid', 'uuid']);
  const footprintId = firstValue(allAttrs, ['footprint'])
    ?? firstValue(payload, ['footprintId']);
  const deviceEntry = deviceId ? library.get(String(deviceId)) : null;
  const footprintEntry = footprintId ? library.get(String(footprintId)) : null;
  const deviceAttrs = deviceEntry?.meta?.attributes ?? {};
  const normalizedDeviceAttrs = Object.fromEntries(
    Object.entries(deviceAttrs).map(([key, value]) => [normalizeAttrKey(key), value]),
  );

  return {
    document: document.path,
    documentId: documentIdentity(document),
    documentKind: document.kind,
    id: record.id,
    uniqueId: firstValue(allAttrs, ['uniqueid']),
    partId: payload.partId ?? null,
    refdes: refdes === null ? null : String(refdes),
    value: firstValue(allAttrs, ['value', 'comment'])
      ?? normalizedDeviceAttrs.lcscpartname
      ?? firstValue(allAttrs, ['name'])
      ?? firstValue(payload, ['value', 'comment', 'deviceName', 'name']),
    name: firstValue(allAttrs, ['name']) ?? deviceEntry?.title ?? null,
    footprint: footprintEntry?.title
      ?? normalizedDeviceAttrs.supplierfootprint
      ?? firstValue(payload, ['footprint', 'footprintName', 'package'])
      ?? footprintId,
    footprintId,
    device: deviceEntry?.title ?? firstValue(payload, ['deviceName']) ?? deviceId,
    deviceId,
    supplierPart: firstValue(allAttrs, ['supplierpart']) ?? normalizedDeviceAttrs.supplierpart ?? null,
    x: firstValue(payload, ['x', 'centerX', 'positionX']),
    y: firstValue(payload, ['y', 'centerY', 'positionY']),
    rotation: normalizeAngle(firstValue(payload, ['rotation', 'angle', 'rotate'])),
    isMirror: payload.isMirror === true,
    layer: firstValue(payload, ['layer', 'layerName', 'layerId']),
    attributes: allAttrs,
  };
}

function netNameOf(payload) {
  const value = firstValue(payload, ['padNet', 'net', 'netName', 'netname', 'label', 'name']);
  return value === null ? null : String(value);
}

function parseTupleId(id) {
  if (typeof id !== 'string' || !id.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(id);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function endpointLabel(component, payload, fallbackOwner = null, fallbackPin = null) {
  const pin = firstValue(payload, ['pinNumber', 'number', 'num', 'pin', 'pinName', 'name']) ?? fallbackPin ?? '?';
  const owner = component?.refdes ?? fallbackOwner ?? parentIdOf(payload) ?? 'unknown';
  return `${owner}.${pin}`;
}

export function buildModel(project) {
  const components = [];
  const nets = new Map();
  const genericRecords = new Map();
  const library = new Map();

  for (const document of project.documents) {
    if (document.uuid && document.meta) {
      library.set(String(document.uuid), {
        docType: document.docType,
        title: document.title,
        meta: document.meta,
      });
    }
  }

  const ensureNet = (name, documentPath) => {
    if (!name) return null;
    if (!nets.has(name)) {
      nets.set(name, { name, endpoints: new Set(), schEndpoints: new Set(), pcbEndpoints: new Set(), documents: new Set(), schLabels: 0 });
    }
    const net = nets.get(name);
    net.documents.add(documentPath);
    return net;
  };

  for (const document of project.documents) {
    if (!['schematic', 'pcb', 'panel'].includes(document.kind)) continue;
    const attributesByParent = collectAttributes(document);
    const componentsById = new Map();

    for (const record of document.records) {
      if (record.type !== 'COMPONENT') continue;
      const component = extractComponent(document, record, attributesByParent, library);
      components.push(component);
      if (record.id) componentsById.set(record.id, component);

      if (Array.isArray(record.payload.pins)) {
        for (const pin of record.payload.pins) {
          const net = ensureNet(netNameOf(pin), document.path);
          if (net) {
            const label = endpointLabel(component, pin);
            net.endpoints.add(label);
            if (document.kind === 'schematic') net.schEndpoints.add(label);
            if (document.kind === 'pcb') net.pcbEndpoints.add(label);
          }
        }
      }
    }

    for (const record of document.records) {
      if (record.type === 'ATTR' && normalizeAttrKey(record.payload.key) === 'net') {
        const net = ensureNet(record.payload.value ? String(record.payload.value) : null, document.path);
        if (net && document.kind === 'schematic') net.schLabels += 1;
      }

      if (['NETLABEL', 'PORT', 'WIRE', 'LINE', 'VIA'].includes(record.type)) {
        ensureNet(netNameOf(record.payload), document.path);
      }

      if (record.type === 'NET') {
        const tuple = parseTupleId(record.id);
        ensureNet(tuple?.[1] ? String(tuple[1]) : netNameOf(record.payload), document.path);
      }

      if (['PIN', 'PAD'].includes(record.type)) {
        const net = ensureNet(netNameOf(record.payload), document.path);
        if (net) {
          const label = endpointLabel(componentsById.get(parentIdOf(record.payload)), record.payload);
          net.endpoints.add(label);
          if (document.kind === 'schematic') net.schEndpoints.add(label);
          if (document.kind === 'pcb') net.pcbEndpoints.add(label);
        }
      }

      if (record.type === 'PAD_NET') {
        const tuple = parseTupleId(record.id);
        const componentId = tuple?.[1] ?? parentIdOf(record.payload);
        const padNumber = tuple?.[2] ?? null;
        const net = ensureNet(netNameOf(record.payload), document.path);
        if (net) {
          const label = endpointLabel(
            componentsById.get(componentId),
            record.payload,
            componentId,
            padNumber,
          );
          net.endpoints.add(label);
          net.pcbEndpoints.add(label);
        }
      }

      if (!['DOCHEAD', 'META'].includes(record.type) && record.id) {
        const payload = Object.fromEntries(
          Object.entries(record.payload).filter(([key]) => !VOLATILE_KEYS.has(key)),
        );
        genericRecords.set(`${documentIdentity(document)}\u0000${record.type}\u0000${record.id}`, {
          document: document.path,
          documentId: documentIdentity(document),
          documentKind: document.kind,
          type: record.type,
          id: record.id,
          payload,
        });
      }
    }
  }

  // 原理图引脚级端点推断：符号引脚坐标 + 导线段 + NET 标签。
  // 推断结果并入 schEndpoints；无法可靠推断的引脚进 schPinUncertain。
  const schPinNets = new Map();
  const schPinUncertain = [];
  const symbols = collectSymbolPins(project.documents);
  for (const document of project.documents) {
    if (document.kind !== 'schematic') continue;
    const docComponents = components.filter(
      (component) => component.documentKind === 'schematic'
        && (component.documentId === documentIdentity(document)),
    );
    const inferred = inferSchematicPinNets(document, docComponents, symbols);
    for (const [endpoint, netName] of inferred.pinNets) {
      schPinNets.set(endpoint, netName);
      const net = ensureNet(netName, document.path);
      net.endpoints.add(endpoint);
      net.schEndpoints.add(endpoint);
    }
    schPinUncertain.push(...inferred.uncertain);
  }
  // PIN 记录直接带网络名时（部分导出格式）同样计入引脚映射。
  for (const net of nets.values()) {
    for (const endpoint of net.schEndpoints) {
      if (!schPinNets.has(endpoint)) schPinNets.set(endpoint, net.name);
    }
  }

  const bomMap = new Map();
  for (const component of components.filter((item) => item.documentKind === 'schematic' && item.refdes)) {
    const addIntoBom = String(component.attributes.addintobom ?? '').toLowerCase();
    if (['no', 'false', '0'].includes(addIntoBom)) continue;
    const key = [component.value ?? '', component.footprint ?? '', component.device ?? '', component.supplierPart ?? ''].join('\u0000');
    if (!bomMap.has(key)) {
      bomMap.set(key, {
        value: component.value,
        footprint: component.footprint,
        device: component.device,
        supplierPart: component.supplierPart,
        refdes: new Set(),
      });
    }
    bomMap.get(key).refdes.add(component.refdes);
  }
  const bom = [...bomMap.values()]
    .map((line) => {
      const refdes = [...line.refdes].sort();
      return { ...line, refdes, quantity: refdes.length };
    })
    .sort((a, b) => `${a.value}|${a.footprint}`.localeCompare(`${b.value}|${b.footprint}`));

  return {
    project: { name: project.name, root: project.root, warnings: project.warnings },
    documents: project.documents.map(({ path, sourcePath, kind, title, docType, uuid, records }) => ({
      path,
      sourcePath,
      kind,
      title,
      docType,
      uuid,
      recordCount: records.length,
    })),
    components,
    nets: [...nets.values()]
      .map((net) => ({
        name: net.name,
        endpoints: [...net.endpoints].sort(),
        schEndpoints: [...net.schEndpoints].sort(),
        pcbEndpoints: [...net.pcbEndpoints].sort(),
        documents: [...net.documents].sort(),
        schLabels: net.schLabels,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    schPinNets: Object.fromEntries([...schPinNets.entries()].sort()),
    schPinUncertain: schPinUncertain.sort((a, b) => a.endpoint.localeCompare(b.endpoint)),
    bom,
    genericRecords,
  };
}
