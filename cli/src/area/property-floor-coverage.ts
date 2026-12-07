import { cents, squareMetres } from '../engineering/decimal.js';

export type PropertyFloorCoverage = {
  kind: 'property-floor-coverage';
  version: 1;
  buildingId: string;
  modelRevision?: string;
  source: string;
  floors: { id: string; label: string; aliases?: string[] }[];
  rows: { id: string; floorExpression: string; publishedCount: number; areaPerFloorM2: number; source: string; commonPartId?: string }[];
};
type Bindings = {
  buildingId: string; modelRevision: string; levels: ReadonlyMap<string, number[]>;
  common: { id: string; rawArea: number; geometry?: { level: string } }[];
};

const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const normalize = (value: string) => value.normalize('NFKC').replace(/\s/g, '').replace(/[—–−]/g, '-');
const key = (value: string) => normalize(value).replace(/层$/, '');

function expand(expression: string) {
  const labels = normalize(expression).split(/[,、]/);
  const output: string[] = [];
  for (const label of labels) {
    if (!label) throw new Error('层次表达含空项。');
    const range = /^(地下|地上)?(\d{1,4})层?-(地下|地上)?(\d{1,4})层?$/.exec(label);
    if (!range) {
      output.push(key(label));
      continue;
    }
    const [, prefix, startText, endPrefix, endText] = range;
    const start = Number(startText), end = Number(endText);
    if (endPrefix && prefix !== endPrefix || end < start || end - start >= 256)
      throw new Error('层段须使用同一地上或地下口径，并按有效升序填写。');
    for (let floor = start; floor <= end; floor++) output.push(`${prefix ?? ''}${floor}`);
  }
  if (output.length > 256) throw new Error('单项层数超出 256 层。');
  return output;
}

export function inspectPropertyFloorCoverage(input: PropertyFloorCoverage, bindings?: Bindings) {
  if (input?.kind !== 'property-floor-coverage' || input.version !== 1 || ![input.buildingId, input.source].every(hasText) ||
      !Array.isArray(input.floors) || !input.floors.length || input.floors.length > 2_000 ||
      !Array.isArray(input.rows) || !input.rows.length || input.rows.length > 2_000)
    throw new Error('请提供幢号、自然层清单、成果明细和来源。');
  if (bindings && (input.buildingId !== bindings.buildingId || input.modelRevision !== bindings.modelRevision))
    throw new Error('层次核对资料须匹配专项草稿的物理幢与模型版本。');
  const ids = new Set<string>();
  const labels = new Map<string, string>();
  for (const floor of input.floors) {
    if (!floor || ![floor.id, floor.label].every(hasText) || ids.has(floor.id) ||
        (floor.aliases !== undefined && (!Array.isArray(floor.aliases) || !floor.aliases.every(hasText))))
      throw new Error('自然层 ID 或层别名无效。');
    ids.add(floor.id);
    for (const label of [floor.label, ...(floor.aliases ?? [])]) {
      const normalized = key(label);
      const previous = labels.get(normalized);
      if (!normalized || previous !== undefined && previous !== floor.id)
        throw new Error(`层别名 ${label} 无法唯一对应自然层。`);
      labels.set(normalized, floor.id);
    }
  }
  const rowIds = new Set<string>();
  const usedParts = new Set<string>();
  const common = new Map(bindings?.common.map(part => [part.id, part]));
  const rows = input.rows.map((row, index) => {
    const diagnostics: string[] = [];
    const floorIds = new Set<string>();
    if (!row || ![row.id, row.floorExpression, row.source].every(hasText) || row.floorExpression.length > 512 || rowIds.has(row.id) ||
        (row.commonPartId !== undefined && !hasText(row.commonPartId)) ||
        !Number.isInteger(row.publishedCount) || row.publishedCount < 1 || row.publishedCount > 256 ||
        !Number.isFinite(row.areaPerFloorM2) || row.areaPerFloorM2 < 0 || row.areaPerFloorM2 > 1e9)
      return { id: `rows[${index}]`, diagnostics: ['分项编号重复，或层次、面积、倍数及来源无效。'] };
    rowIds.add(row.id);
    try {
      for (const label of expand(row.floorExpression)) {
        const floorId = labels.get(label);
        if (!floorId) diagnostics.push(`层次 ${label} 缺少已确认的自然层对应。`);
        else if (floorIds.has(floorId)) diagnostics.push(`重复引用自然层 ${floorId}。`);
        else floorIds.add(floorId);
      }
    } catch (error) { diagnostics.push((error as Error).message); }
    if (!diagnostics.length && floorIds.size !== row.publishedCount)
      diagnostics.push(`核对到 ${floorIds.size} 层，公布倍数为 ${row.publishedCount}。`);
    const adoptedM2 = diagnostics.length ? undefined
      : squareMetres(cents(Array.from(floorIds, () => row.areaPerFloorM2)));
    let commonPartM2: number | undefined;
    let differenceM2: number | undefined;
    if (bindings) {
      const elevations = new Set<number>();
      for (const id of floorIds) {
        const levels = bindings.levels.get(id);
        if (levels?.length !== 1 || !Number.isFinite(levels[0])) diagnostics.push(`模型中缺少唯一的有效楼层 ${id}。`);
        else if (elevations.has(levels[0])) diagnostics.push(`楼层 ${id} 与本分项的另一楼层标高重复，请复核自然层。`);
        else elevations.add(levels[0]);
      }
      const partId = row.commonPartId;
      const part = hasText(partId) ? common.get(partId) : undefined;
      if (!part || !partId) diagnostics.push('请关联专项草稿中的共有分项 ID。');
      else {
        if (usedParts.has(partId)) diagnostics.push(`共有分项 ${partId} 已被引用。`);
        usedParts.add(partId);
        commonPartM2 = squareMetres(cents([part.rawArea]));
        if (part.geometry && (floorIds.size !== 1 || !floorIds.has(part.geometry.level)))
          diagnostics.push('单层共有轮廓须与所选自然层一致。');
        if (adoptedM2 !== undefined) {
          differenceM2 = squareMetres(cents([adoptedM2, -commonPartM2]));
          if (differenceM2 !== 0) diagnostics.push(`核对面积减共有分项为 ${differenceM2.toFixed(2)} m²。`);
        }
      }
    }
    return { ...row, floorIds: [...floorIds], adoptedM2, commonPartM2, differenceM2, diagnostics };
  });
  return { status: rows.some(row => row.diagnostics.length) ? 'pending' as const : 'matched' as const,
    buildingId: input.buildingId, source: input.source, unit: 'm2' as const, rows };
}
