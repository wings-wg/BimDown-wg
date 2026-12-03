import { cents, decimalSum } from '../engineering/decimal.js';
import { parseCsvText } from '../utils/csv-text.js';
import { readPropertyPolygon, roomOutlinesOverlap } from './property-room-evidence.js';

export const REVIT_AREA_PLANS_PATH = 'revit_area_plans.json';
export type RevitAreaRef = { levelId: string; id: string };
export type RevitGrossAreaSelection = { schemeId: string; areas: RevitAreaRef[] };
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const scopedKey = (levelId: string | null, id: string) => JSON.stringify([levelId, id]);

type AreaRecord = {
  id: string;
  levelId: string | null;
  schemeId: string | null;
  schemeName: string | null;
  grossScheme: boolean;
  number: string | null;
  name: string | null;
  modelAreaM2: number | null;
  ringsM: unknown;
  sampling: unknown;
  diagnostics: string[];
};

export class RevitAreaPlanError extends Error {
  constructor(readonly kind: 'missing-data' | 'invalid' | 'conflict' | 'needs-review', message: string) { super(message); }
}

function readInventory(raw: string | null | undefined, revision: string | null | undefined) {
  if (!raw?.trim()) throw new RevitAreaPlanError('missing-data', '缺少 Revit 面积方案导出文件。');
  let inventory;
  try { inventory = JSON.parse(raw); }
  catch { throw new RevitAreaPlanError('invalid', 'Revit 面积方案文件无法解析。'); }
  if (inventory?.version !== 1 || inventory.frame !== 'revit-host-internal-xy' ||
      inventory.unit !== 'm' || !hasText(inventory.source) || !Array.isArray(inventory.areas))
    throw new RevitAreaPlanError('invalid', 'Revit 面积方案的版本、坐标基准、单位或记录无效。');
  if (!revision || inventory.modelRevision !== revision)
    throw new RevitAreaPlanError('conflict', 'Revit 面积方案与当前 BIMDown 导出版本不匹配。');
  const areas = new Map<string, AreaRecord>();
  for (const entry of inventory.areas) {
    if (!hasText(entry?.id) || !(entry.levelId === null || hasText(entry.levelId)) ||
        !Array.isArray(entry.diagnostics) || !entry.diagnostics.every((message: unknown) => typeof message === 'string'))
      throw new RevitAreaPlanError('invalid', 'Revit 面积方案记录缺少标识、楼层或诊断。');
    const key = scopedKey(entry.levelId, entry.id);
    if (areas.has(key)) throw new RevitAreaPlanError('conflict', 'Revit 面积方案含重复的楼层和对象标识。');
    const textOrNull = (value: unknown) => hasText(value) ? value : null;
    areas.set(key, {
      id: entry.id, levelId: entry.levelId, schemeId: textOrNull(entry.schemeId), schemeName: textOrNull(entry.schemeName),
      grossScheme: entry.grossScheme === true, number: textOrNull(entry.number), name: textOrNull(entry.name),
      modelAreaM2: Number.isFinite(entry.modelAreaM2) && entry.modelAreaM2 > 0 ? entry.modelAreaM2 : null,
      ringsM: entry.ringsM, sampling: entry.sampling, diagnostics: entry.diagnostics,
    });
  }
  return { areas, source: inventory.source as string };
}

function measureOutline(area: AreaRecord) {
  try {
    const rings = area.ringsM;
    if (!Array.isArray(rings) || !rings.every(ring => Array.isArray(ring) &&
      ring.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)) &&
      ring[0]?.every((value: number, axis: number) => value === ring.at(-1)?.[axis]))) return null;
    return readPropertyPolygon({ type: 'Polygon', coordinates: rings }, 1);
  } catch { return null; }
}

export function inspectRevitAreaPlans(raw: string | null | undefined, revision: string | null) {
  try {
    const { areas, source } = readInventory(raw, revision);
    return { status: 'available' as const, path: REVIT_AREA_PLANS_PATH, source, areas: [...areas.values()].map(entry => {
      const { ringsM: _rings, ...area } = entry;
      return { ...area, polygonAreaM2: measureOutline(entry)?.polygon.getArea() ?? null };
    }) };
  } catch (error) {
    return { status: 'unavailable' as const, path: REVIT_AREA_PLANS_PATH,
      message: error instanceof Error ? error.message : '无法读取 Revit 面积方案。' };
  }
}

export function readLevelElevations(csv: string) {
  const levels = new Map<string, number[]>();
  for (const row of parseCsvText(csv).rows) {
    if (hasText(row.id)) levels.set(row.id, [...(levels.get(row.id) ?? []), hasText(row.elevation) ? Number(row.elevation) : NaN]);
  }
  return levels;
}

/** Recompute the explicitly reviewed subset, retaining Revit values as an independent consistency check. */
export function measureRevitGrossAreas(raw: string | null | undefined, revision: string, levelsCsv: string | null | undefined,
  selection: RevitGrossAreaSelection, onOutline?: (ref: RevitAreaRef, ringsM: number[][][]) => void) {
  if (!hasText(selection?.schemeId) || !Array.isArray(selection.areas) || !selection.areas.length ||
      selection.areas.length > 2_000)
    throw new RevitAreaPlanError('needs-review', '请选择一个总建筑面积方案和本幢明确复核的面积对象。');
  const inventory = readInventory(raw, revision);
  if (!levelsCsv) throw new RevitAreaPlanError('missing-data', '缺少 global/level.csv，无法核对所选面积的楼层。');
  const levels = readLevelElevations(levelsCsv);
  const seen = new Set<string>();
  const elevationLevels = new Map<number, string>();
  const polygons = new Map<string, NonNullable<ReturnType<typeof measureOutline>>['polygon'][]>();
  const parts = [];
  for (const ref of selection.areas) {
    if (!hasText(ref?.levelId) || !hasText(ref.id))
      throw new RevitAreaPlanError('invalid', '所选面积对象须同时提供楼层与 Revit 对象标识。');
    const key = scopedKey(ref.levelId, ref.id);
    if (seen.has(key)) throw new RevitAreaPlanError('conflict', '同一楼层面积对象被重复选入幢总量。');
    seen.add(key);
    const entry = inventory.areas.get(key);
    if (!entry) throw new RevitAreaPlanError('missing-data', `找不到面积对象 ${ref.levelId}/${ref.id}。`);
    if (!entry.grossScheme || entry.schemeId !== selection.schemeId)
      throw new RevitAreaPlanError('conflict', '所选对象须来自同一个 Revit 总建筑面积方案。');
    const elevations = levels.get(ref.levelId);
    if (elevations?.length !== 1 || !Number.isFinite(elevations[0]))
      throw new RevitAreaPlanError('conflict', `面积对象的楼层 ${ref.levelId} 无法唯一绑定有效标高。`);
    const elevation = elevations[0];
    const existingLevel = elevationLevels.get(elevation);
    if (existingLevel && existingLevel !== ref.levelId)
      throw new RevitAreaPlanError('conflict', `楼层 ${ref.levelId} 与 ${existingLevel} 同标高，请确认自然层归属。`);
    elevationLevels.set(elevation, ref.levelId);
    const geometry = measureOutline(entry);
    if (!geometry || entry.modelAreaM2 === null || entry.diagnostics.length)
      throw new RevitAreaPlanError('missing-data', `面积对象 ${ref.levelId}/${ref.id} 缺完整边界或 Revit 原值。`);
    if (entry.sampling !== 'linear')
      throw new RevitAreaPlanError('needs-review', `面积对象 ${ref.levelId}/${ref.id} 含曲线离散或未知边界，请独立核定幢总面积。`);
    const { polygon, outline } = geometry;
    const rawArea = polygon.getArea();
    if (cents([rawArea]) !== cents([entry.modelAreaM2]))
      throw new RevitAreaPlanError('conflict', `面积对象 ${ref.levelId}/${ref.id} 的轮廓复算与 Revit 原值取至 0.01 m² 后不一致。`);
    const onLevel = polygons.get(ref.levelId) ?? [];
    if (onLevel.some(other => roomOutlinesOverlap(other, polygon)))
      throw new RevitAreaPlanError('conflict', `楼层 ${ref.levelId} 的所选面积对象存在正面积重叠。`);
    onLevel.push(polygon);
    polygons.set(ref.levelId, onLevel);
    onOutline?.(ref, outline.coordinates);
    parts.push({ ...ref, rawArea, modelAreaM2: entry.modelAreaM2, number: entry.number, name: entry.name });
  }
  return { path: REVIT_AREA_PLANS_PATH, source: inventory.source, schemeId: selection.schemeId,
    parts, rawArea: decimalSum(parts.map(part => part.rawArea)).raw };
}
