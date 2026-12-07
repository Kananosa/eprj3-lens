// 从工程记录提取 PCB 板图数据（板框 + 器件位置/尺寸），供 HTML 高亮报告画板。
// 板框是 layerId=11（Board Outline Layer）的 POLY 记录，path 为
// [x, y, "L", x, y, ...] 坐标序列（mil）。器件尺寸取其 FOOTPRINT 文档
// 内 PAD/POLY/FILL 坐标的包围盒；拿不到封装文档时退回默认尺寸。

function pathPoints(path) {
  const points = [];
  const walk = (value) => {
    if (!Array.isArray(value)) return;
    for (let index = 0; index < value.length; index += 1) {
      if (typeof value[index] === 'number' && typeof value[index + 1] === 'number') {
        points.push([value[index], value[index + 1]]);
        index += 1;
      } else {
        walk(value[index]);
      }
    }
  };
  walk(path);
  return points;
}

function footprintSize(document) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const record of document.records) {
    if (record.type === 'PAD') {
      const { centerX, centerY, defaultPad } = record.payload;
      const halfW = (defaultPad?.width ?? 0) / 2;
      const halfH = (defaultPad?.height ?? 0) / 2;
      include(centerX - halfW, centerY - halfH);
      include(centerX + halfW, centerY + halfH);
    } else if (record.type === 'POLY' || record.type === 'FILL') {
      for (const [x, y] of pathPoints(record.payload.path)) include(x, y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  const width = maxX - minX;
  const height = maxY - minY;
  // 异常大的包围盒（坐标系不一致等）不可信，退回默认尺寸。
  if (width <= 0 || height <= 0 || width > 3000 || height > 3000) return null;
  return { width, height };
}

export function extractBoard(project, model) {
  const pcbDocuments = project.documents.filter((document) => document.kind === 'pcb');
  if (pcbDocuments.length === 0) return null;

  const footprintSizes = new Map();
  for (const document of project.documents) {
    if (document.docType === 'FOOTPRINT' && document.uuid) {
      footprintSizes.set(String(document.uuid), footprintSize(document));
    }
  }

  // 多块 PCB 时取器件最多的一块画。
  let best = null;
  for (const document of pcbDocuments) {
    const components = model.components.filter(
      (component) => component.documentKind === 'pcb'
        && component.document === document.path
        && Number.isFinite(component.x) && Number.isFinite(component.y),
    );
    if (!best || components.length > best.components.length) {
      best = { document, components };
    }
  }

  const outlineRecord = best.document.records.find(
    (record) => record.type === 'POLY' && record.payload.layerId === 11,
  );
  const outline = outlineRecord ? pathPoints(outlineRecord.payload.path) : [];

  return {
    title: best.document.title,
    outline,
    components: best.components.map((component) => {
      const size = component.footprintId
        ? footprintSizes.get(String(component.footprintId))
        : null;
      return {
        refdes: component.refdes ?? component.id ?? '(未知)',
        x: component.x,
        y: component.y,
        rotation: component.rotation ?? 0,
        layer: component.layer,
        width: size?.width ?? 80,
        height: size?.height ?? 50,
      };
    }),
  };
}
