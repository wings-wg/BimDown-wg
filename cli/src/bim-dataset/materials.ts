import type { Candidate } from './project.js';

const record = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
const nonnegative = (v: any) => Number.isFinite(v) && v >= 0;
const optional = (v: any) => v === null || nonnegative(v);
const key = (v: any) => typeof v === 'string' && v.trim().length > 0;
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-8;

export type SolidLayer = { widthM: number; conductivityWmK: number };
export function validSolids(layers: unknown): layers is SolidLayer[] {
  return Array.isArray(layers) && layers.length > 0 && layers.every(l => record(l) &&
    Number.isFinite(l.widthM) && l.widthM > 0 && Number.isFinite(l.conductivityWmK) && l.conductivityWmK > 0);
}

export function seriesResistance(layers: SolidLayer[]) {
  const value = layers.reduce((sum, l) => sum + l.widthM / l.conductivityWmK, 0);
  if (!Number.isFinite(value)) throw new Error('构造层热阻溢出');
  return Number(value.toFixed(6));
}

/** One catalog per document placement. Raw names and source IDs stay private. */
export function materialProjection(catalog: any, alias: (id: string) => string, candidates: Candidate[]) {
  if (!record(catalog?.materials) || !record(catalog.assemblies)) throw new Error('材料目录无效');
  const { materials, assemblies } = catalog;
  const seenTypes = new Set<string>();
  const seenMaterials = new Set<string>();
  const summary = { materials: Object.keys(materials).length, thermalAssets: 0, observedAssemblies: 0,
    layers: 0, missingMaterials: 0, bodyRows: 0, paintRows: 0, failedLists: 0, missingMeasures: 0,
    seriesCalculations: 0, comparisons: [] as { object: string; seriesM2KW: number; analyticalM2KW: number; differenceM2KW: number }[] };
  const hasMaterial = (id: any) => key(id) && Object.hasOwn(materials, id);
  for (const [id, material] of Object.entries(materials) as [string, any][]) {
    const t = material?.thermal;
    if (!key(id) || !['unassigned', 'unresolved', 'extraction-failed', 'observed'].includes(t?.status))
      throw new Error('材料热工状态无效');
    if (t.status === 'observed') {
      if (!key(t.asset) || !key(t.medium) || !key(t.behavior) ||
          ![t.conductivityWmK, t.densityKgM3, t.specificHeatJKgK].every(optional)) throw new Error('材料热工值无效');
      summary.thermalAssets++;
    }
  }
  for (const [id, a] of Object.entries(assemblies) as [string, any][]) {
    if (!key(id) || hasMaterial(id) || !['unavailable', 'extraction-failed', 'observed'].includes(a?.status)) throw new Error('构造状态无效');
    if (a.status !== 'observed') continue;
    if (typeof a.vertical !== 'boolean' || !nonnegative(a.widthM) || !Array.isArray(a.layers) || !a.layers.length)
      throw new Error('构造层清单无效');
    summary.observedAssemblies++;
    let width = 0;
    for (const [i, l] of a.layers.entries()) {
      if (l?.index !== i || !key(l.function) || ![l.core, l.variable, l.deck, l.byCategory].every(b => typeof b === 'boolean') ||
          !nonnegative(l.widthFeet) || !nonnegative(l.widthM) || !near(l.widthFeet * 0.3048, l.widthM) ||
          (l.material !== null && (!hasMaterial(l.material) || l.byCategory))) throw new Error('构造层顺序、材料或厚度无效');
      width += l.widthM;
      summary.layers++;
      if (!l.material) summary.missingMaterials++;
    }
    if (!a.vertical && !a.layers.some((l: any) => l.deck || l.variable) && !near(width, a.widthM))
      throw new Error('构造层总厚度不一致');
  }

  function quantity(object: string, label: string, quantity: string, value: number, unit: string, extra: object = {}) {
    candidates.push({ kind: 'attribute', evidence: { object, quantity, value, unit, materialObservation: label, ...extra },
      question: object + ' 的' + label + '是多少（' + unit + '）？', answer: value });
  }
  function material(id: string) {
    const object = alias(id);
    const t = materials[id].thermal;
    if (!seenMaterials.has(id) && t.status === 'observed') {
      seenMaterials.add(id);
      if (t.densityKgM3 > 0) quantity(object, '热工资产密度', 'density', t.densityKgM3, 'kg/m3');
      if (t.specificHeatJKgK > 0) quantity(object, '热工资产比热容', 'specificHeat', t.specificHeatJKgK, 'J/(kg·K)');
      if (t.behavior === 'Isotropic' && t.conductivityWmK > 0)
        quantity(object, '热工资产导热系数', 'conductivity', t.conductivityWmK, 'W/(m·K)');
    }
    return object;
  }
  function observe(row: any, object: string, edges: Record<string, string>) {
    const use = row.materialUse;
    const type = row.relations.instanceOf;
    if (hasMaterial(row.revitUniqueId) || hasMaterial(type)) throw new Error('材料与对象标识冲突');
    if (!record(use) || use.assembly !== (type && Object.hasOwn(assemblies, type) ? type : null))
      throw new Error('构造类型绑定无效');
    for (const part of ['body', 'paint'] as const) {
      const list = use[part];
      if (list?.status === 'extraction-failed' && list.rows === undefined) { summary.failedLists++; continue; }
      if (list?.status !== 'observed' || !Array.isArray(list.rows)) throw new Error('材料用量清单无效');
      const seen = new Set<string>();
      for (const item of list.rows) {
        if (!record(item) || (item.material !== null && (!hasMaterial(item.material) || seen.has(item.material))) ||
            !optional(item.areaM2) || !optional(item.volumeM3) || (part === 'paint' && item.volumeM3 !== null))
          throw new Error('材料用量或绑定无效');
        summary[part === 'body' ? 'bodyRows' : 'paintRows']++;
        if (item.areaM2 === null) summary.missingMeasures++;
        if (part === 'body' && item.volumeM3 === null) summary.missingMeasures++;
        if (!item.material) { summary.missingMaterials++; continue; }
        seen.add(item.material);
        const target = material(item.material);
        edges[part + seen.size] = target;
        const evidence = { material: target, part };
        if (item.areaM2 !== null) quantity(object, target + (part === 'body' ? ' 本体材料面积' : ' 涂装面积'), 'area', item.areaM2, 'm2', evidence);
        if (item.volumeM3 !== null) quantity(object, target + ' 本体材料体积', 'volume', item.volumeM3, 'm3', evidence);
      }
    }
    if (!use.assembly) return;
    const a = assemblies[type];
    if (a.status !== 'observed') return;
    for (const l of a.layers) if (l.material) edges['layer' + l.index] = alias(l.material);
    if (seenTypes.has(type)) return;
    seenTypes.add(type);
    const typeObject = alias(type);
    const solids: SolidLayer[] = [];
    for (const l of a.layers) {
      const target = l.material ? material(l.material) : null;
      const t = l.material ? materials[l.material].thermal : null;
      if (!a.vertical && !l.variable && !l.deck)
        quantity(typeObject, '第 ' + (l.index + 1) + ' 层名义厚度', 'layerWidth', l.widthM, 'm',
          { index: l.index, material: target, core: l.core });
      if (!a.vertical && !l.variable && !l.deck && t?.status === 'observed' &&
          t.medium === 'Solid' && t.behavior === 'Isotropic')
        solids.push({ widthM: l.widthM, conductivityWmK: t.conductivityWmK });
    }
    if (solids.length !== a.layers.length || !validSolids(solids)) return;
    const rawResistance = solids.reduce((sum, layer) => sum + layer.widthM / layer.conductivityWmK, 0);
    const answer = Number(rawResistance.toFixed(6));
    if (!Number.isFinite(answer)) throw new Error('构造层热阻溢出');
    summary.seriesCalculations++;
    candidates.push({ kind: 'attribute', evidence: { object: typeObject, quantity: 'seriesResistance', layers: solids, unit: 'm2K/W' },
      question: typeObject + ' 按各层厚度除以导热系数求和，忽略表面热阻及热桥，串联热阻是多少（m²K/W，六位小数）？', answer });
    const analytical = row.parameters.find((p: any) => p.key === 'ANALYTICAL_THERMAL_RESISTANCE' && p.owner === 'type' && p.status === 'present');
    if (analytical) summary.comparisons.push({ object: typeObject, seriesM2KW: rawResistance, analyticalM2KW: analytical.value,
      differenceM2KW: rawResistance - analytical.value });
  }
  return { observe, summary };
}
