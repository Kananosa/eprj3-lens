// EDA CLI 复核结果接入：复核数据由嘉立创EDA桌面版 CLI（或 MCP invoke）
// 在真实工程上运行 DRC / 导出网表与 BOM 后生成 JSON，Lens 只做校验与交叉核对，
// 不自行编造复核结论。没有复核文件时报告仍标 not-run。

// 解析桌面版 getBomFile 导出的 BOM 文本。扩展名是 .csv，实际内容为
// 制表符分隔（2026-12-07 真实导出验证）；同时兼容逗号分隔与带引号字段。
export function parseBomCsv(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('BOM 导出内容为空');
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  const delimiter = rows[0].includes('\t') ? '\t' : ',';
  const splitRow = (row) => {
    if (delimiter === '\t') return row.split('\t').map((cell) => cell.trim());
    const cells = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < row.length; i += 1) {
      const ch = row[i];
      if (quoted && ch === '"' && row[i + 1] === '"') { current += '"'; i += 1; }
      else if (ch === '"') quoted = !quoted;
      else if (ch === ',' && !quoted) { cells.push(current.trim()); current = ''; }
      else current += ch;
    }
    cells.push(current.trim());
    return cells;
  };
  const header = splitRow(rows[0]).map((name) => name.toLowerCase());
  const column = (...names) => header.findIndex((name) => names.includes(name));
  const index = {
    quantity: column('quantity', '数量'),
    comment: column('comment', '注释'),
    designator: column('designator', '位号'),
    footprint: column('footprint', '封装'),
    value: column('value', '值'),
    manufacturerPart: column('manufacturer part', '制造商料号'),
    supplierPart: column('supplier part', '供应商料号', '立创料号'),
  };
  if (index.designator === -1) throw new Error('BOM 导出缺少 Designator 列，无法复核');
  const lines = [];
  for (const row of rows.slice(1)) {
    const cells = splitRow(row);
    const designators = (cells[index.designator] ?? '')
      .split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean).sort();
    if (designators.length === 0) continue;
    const quantity = index.quantity >= 0 ? Number.parseInt(cells[index.quantity], 10) : NaN;
    lines.push({
      quantity: Number.isInteger(quantity) ? quantity : designators.length,
      comment: index.comment >= 0 ? cells[index.comment] || null : null,
      designators,
      footprint: index.footprint >= 0 ? cells[index.footprint] || null : null,
      value: index.value >= 0 ? cells[index.value] || null : null,
      manufacturerPart: index.manufacturerPart >= 0 ? cells[index.manufacturerPart] || null : null,
      supplierPart: index.supplierPart >= 0 ? cells[index.supplierPart] || null : null,
    });
  }
  if (lines.length === 0) throw new Error('BOM 导出没有器件行');
  return lines;
}

function normalizeBom(raw, label) {
  if (raw === undefined || raw === null) return null;
  const rawLines = Array.isArray(raw) ? raw : raw.lines;
  if (!Array.isArray(rawLines)) throw new Error(`复核文件 ${label} BOM 必须是行数组或 { lines: [...] }`);
  const lines = rawLines.map((line, index) => {
    if (!isObject(line) || !Array.isArray(line.designators)
      || line.designators.some((item) => typeof item !== 'string')) {
      throw new Error(`复核文件 ${label} BOM 第 ${index + 1} 行缺少 designators 字符串数组`);
    }
    return {
      quantity: Number.isInteger(line.quantity) ? line.quantity : line.designators.length,
      comment: line.comment ?? null,
      designators: [...line.designators].sort(),
      footprint: line.footprint ?? null,
      value: line.value ?? null,
      manufacturerPart: line.manufacturerPart ?? null,
      supplierPart: line.supplierPart ?? null,
    };
  });
  return { lines };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDrc(raw, label) {
  if (!isObject(raw)) throw new Error(`复核文件缺少 ${label} DRC 结果`);
  const errors = raw.errors;
  const warnings = raw.warnings ?? 0;
  if (!Number.isInteger(errors) || errors < 0 || !Number.isInteger(warnings) || warnings < 0) {
    throw new Error(`复核文件 ${label} DRC 的 errors/warnings 必须是非负整数`);
  }
  return {
    errors,
    warnings,
    ...(isObject(raw.rules) ? { rules: raw.rules } : {}),
    ...(isObject(raw.groups) ? { groups: raw.groups } : {}),
  };
}

function normalizeSide(raw, label) {
  if (!isObject(raw)) throw new Error(`复核文件缺少 ${label} 工程复核数据`);
  const nets = raw.netlist?.nets;
  if (!isObject(nets)) throw new Error(`复核文件缺少 ${label} 工程网表（netlist.nets）`);
  const normalizedNets = {};
  for (const [name, endpoints] of Object.entries(nets)) {
    if (!Array.isArray(endpoints) || endpoints.some((endpoint) => typeof endpoint !== 'string')) {
      throw new Error(`复核文件 ${label} 网表网络 ${name} 的端点必须是字符串数组`);
    }
    normalizedNets[name] = [...endpoints].sort();
  }
  return {
    project: raw.project ?? null,
    projectUuid: raw.projectUuid ?? null,
    schDrc: normalizeDrc(raw.schDrc, `${label} 原理图`),
    pcbDrc: normalizeDrc(raw.pcbDrc, `${label} PCB`),
    netlist: {
      components: Number.isInteger(raw.netlist.components) ? raw.netlist.components : null,
      nets: normalizedNets,
    },
    bom: normalizeBom(raw.bom, label),
  };
}

export function normalizeVerification(raw) {
  if (!isObject(raw)) throw new Error('复核文件必须是 JSON 对象');
  return {
    schemaVersion: 1,
    source: typeof raw.source === 'string' ? raw.source : '嘉立创EDA CLI',
    checkedAt: typeof raw.checkedAt === 'string' ? raw.checkedAt : null,
    old: normalizeSide(raw.old, '旧'),
    new: normalizeSide(raw.new, '新'),
  };
}

function sameEndpoints(a, b) {
  return a.length === b.length && a.every((endpoint, index) => endpoint === b[index]);
}

// 用两版网表交叉核对 Diff 检出的网络变化，给出可核验结论。
export function crossCheckNets(items, verification) {
  const oldNets = verification.old.netlist.nets;
  const newNets = verification.new.netlist.nets;
  const checks = [];

  for (const item of items) {
    if (item.category === 'net.renamed') {
      const [before, after] = item.subject.split(' → ');
      const confirmed = oldNets[before] && newNets[after]
        && sameEndpoints(oldNets[before], newNets[after]) && !newNets[before];
      checks.push({
        itemId: item.id,
        claim: `网络 ${before} 改名为 ${after}`,
        status: confirmed ? 'confirmed' : 'contradicted',
        evidence: confirmed
          ? `网表中 ${after} 端点与旧版 ${before} 完全一致（${newNets[after].join(', ')}），且新版无 ${before}`
          : '网表端点与改名结论不一致，请人工核对',
      });
    } else if (['net.label-changed', 'net.rewired', 'net.added', 'net.removed'].includes(item.category)) {
      const name = item.subject;
      const before = oldNets[name];
      const after = newNets[name];
      if (before && !after) {
        const renamedTo = Object.keys(newNets).find(
          (candidate) => !oldNets[candidate] && sameEndpoints(before, newNets[candidate]),
        );
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 在新版网表中消失`,
          status: renamedTo ? 'confirmed' : 'unverified',
          evidence: renamedTo
            ? `新版网表新增 ${renamedTo}，端点与旧版 ${name} 完全一致（${before.join(', ')}），确认为改名`
            : `新版网表无端点一致的新网络，${name} 可能被删除或拆分，请人工核对`,
        });
      } else if (!before && after) {
        const renamedFrom = Object.keys(oldNets).find(
          (candidate) => !newNets[candidate] && sameEndpoints(oldNets[candidate], after),
        );
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 在新版网表中出现`,
          status: renamedFrom ? 'confirmed' : 'unverified',
          evidence: renamedFrom
            ? `端点与旧版 ${renamedFrom} 完全一致（${after.join(', ')}），确认为 ${renamedFrom} 改名而来`
            : `旧版网表无端点一致的网络，${name} 可能为新增或拆分结果，请人工核对`,
        });
      } else if (before && after && !sameEndpoints(before, after)) {
        const movedOut = before.filter((endpoint) => !after.includes(endpoint));
        const movedIn = after.filter((endpoint) => !before.includes(endpoint));
        const destinations = movedOut.map((endpoint) => {
          const dest = Object.keys(newNets).find((candidate) => newNets[candidate].includes(endpoint));
          return dest ? `${endpoint} → ${dest}` : `${endpoint} → (无)`;
        });
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 连接关系变化`,
          status: 'confirmed',
          evidence: `网表确认：移出 ${destinations.join(', ') || '(无)'}；移入 ${movedIn.join(', ') || '(无)'}；端点 ${before.length} → ${after.length}`,
        });
      } else if (before && after) {
        // Diff 检出的是 PCB 侧端点变化时，原理图网表不变是预期结果，不算矛盾
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 变化`,
          status: 'unverified',
          evidence: '两版原理图网表中该网络端点完全一致；变化在 PCB 侧（或尚未同步到原理图），请结合 PCB DRC 人工核对',
        });
      }
    }
  }
  return checks;
}

// 用两版导出 BOM 交叉核对 Diff 检出的 BOM 行增删/位号变化。
// 匹配以位号集合为准（导出 BOM 的分组与 Lens 语义模型分组口径可能不同，
// 位号集合一致才算确认；对不上标未确认，不硬凑）。
export function crossCheckBom(items, verification) {
  const checks = [];
  if (!verification.old.bom || !verification.new.bom) return checks;
  const oldLines = verification.old.bom.lines;
  const newLines = verification.new.bom.lines;
  const findByRefdes = (lines, refdes) => lines.find(
    (line) => sameEndpoints(line.designators, [...refdes].sort()),
  );
  // Lens 模型封装可能是 0603，导出 BOM 是 R0603/C0603，后缀一致视为相同
  const sameFootprint = (a, b) => !a || !b || a === b || a.endsWith(b) || b.endsWith(a);
  const describe = (line) => (line
    ? `${line.designators.join(', ')}（${line.value ?? line.comment ?? ''} / ${line.footprint ?? ''}${line.supplierPart ? ` / ${line.supplierPart}` : ''}）`
    : '(无)');

  // BOM 条目可能已合并进器件条目（mergedBom），一并交叉核对
  const bomItems = items.flatMap((item) => [
    ...(item.category.startsWith('bom.') ? [item] : []),
    ...(item.mergedBom ?? []).map((merged) => ({ ...merged, id: item.id })),
  ]);
  for (const item of bomItems) {
    if (item.category === 'bom.removed' && item.before) {
      const inOld = findByRefdes(oldLines, item.before.refdes);
      const inNew = findByRefdes(newLines, item.before.refdes);
      // 同位号分组在新版仍在但参数/封装已变，同样确认旧行被替换
      const replaced = inNew && (inNew.value !== (item.before.value ?? inNew.value)
        || !sameFootprint(inNew.footprint, item.before.footprint));
      checks.push({
        itemId: item.id,
        claim: `BOM 行删除：${item.subject}`,
        status: inOld && (!inNew || replaced) ? 'confirmed' : 'unverified',
        evidence: inOld && !inNew
          ? `导出 BOM 旧版有 ${describe(inOld)}，新版无此位号分组`
          : inOld && replaced
            ? `导出 BOM 旧版 ${describe(inOld)} → 新版同位号已变为 ${describe(inNew)}`
            : `导出 BOM 旧版${inOld ? '有' : '无'}此位号分组、新版${inNew ? '仍有' : '无'}，分组口径可能不同，请人工核对`,
      });
    } else if (item.category === 'bom.added' && item.after) {
      const inOld = findByRefdes(oldLines, item.after.refdes);
      const inNew = findByRefdes(newLines, item.after.refdes);
      const replaced = inOld && (inOld.value !== (item.after.value ?? inOld.value)
        || !sameFootprint(inOld.footprint, item.after.footprint));
      checks.push({
        itemId: item.id,
        claim: `BOM 行新增：${item.subject}`,
        status: inNew && (!inOld || replaced) ? 'confirmed' : 'unverified',
        evidence: inNew && !inOld
          ? `导出 BOM 新版有 ${describe(inNew)}，旧版无此位号分组`
          : inNew && replaced
            ? `导出 BOM 新版 ${describe(inNew)}，旧版同位号为 ${describe(inOld)}`
            : `导出 BOM 新版${inNew ? '有' : '无'}此位号分组、旧版${inOld ? '已有' : '无'}，分组口径可能不同，请人工核对`,
      });
    } else if (item.category === 'bom.changed' && item.before && item.after) {
      const inOld = findByRefdes(oldLines, item.before.refdes);
      const inNew = findByRefdes(newLines, item.after.refdes);
      checks.push({
        itemId: item.id,
        claim: `BOM 行位号变化：${item.subject}`,
        status: inOld && inNew ? 'confirmed' : 'unverified',
        evidence: inOld && inNew
          ? `导出 BOM 旧版 ${describe(inOld)} → 新版 ${describe(inNew)}`
          : '导出 BOM 位号分组与 Diff 结论对不上，分组口径可能不同，请人工核对',
      });
    }
  }
  return checks;
}

export function applyVerification(result, rawVerification) {
  const verification = normalizeVerification(rawVerification);
  const crossChecks = [
    ...crossCheckNets(result.items, verification),
    ...crossCheckBom(result.items, verification),
  ];
  result.verification = {
    status: 'done',
    source: verification.source,
    checkedAt: verification.checkedAt,
    old: verification.old,
    new: verification.new,
    crossChecks,
    note: '复核数据来自嘉立创EDA CLI 在真实工程上的 DRC、网表与 BOM 导出；交叉核对结论由 Lens 对比两版网表端点与 BOM 位号分组得出。',
  };
  return result;
}
