import { isShanghaiPropertyProfile, SHANGHAI_ENTRANCE_PROFILE, type ShanghaiPropertyPlan } from './shanghai-property.js';

export const propertyMeasurementHeaders = [
  '宗地编号', '物理幢号', '模型版本', '记录类别', '分项编号', '权属单元', '门栋', '面积（m²）', '来源',
] as const;
export const PROPERTY_MEASUREMENT_IMPORT_LIMIT = 512 * 1024;
const unitBases = { 套内中心线: 'unit-wall-centerline', 套内使用: 'unit-usable', 套内应计墙体: 'unit-wall-share' } as const;
const commonBases = { 共有中心线: 'common-wall-centerline', 共有外墙半墙: 'outer-half-wall' } as const;
const deductions = { 独立使用扣除: 'independent-use', 计入不分摊扣除: 'non-allocatable' } as const;
type Unit = ShanghaiPropertyPlan['units'][number];
type Part = Unit['parts'][number];
type Draft = Omit<ShanghaiPropertyPlan, 'gross'> & { gross: ShanghaiPropertyPlan['gross'] | { id: string; areaM2: null; source: string } };
type ImportRow = { line: number; category: string; partId: string; unitId: string; entranceId: string;
  area: string; source: string; message?: string; status: 'blocked' | 'new' | 'unchanged' };
const nonblank = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const get = <T>(values: Readonly<Record<string, T>>, key: string) => Object.hasOwn(values, key) ? values[key] : undefined;

/** Preview reviewed values against a single BIMDown export. The input draft is never written. */
export function previewPropertyMeasurementImport(draftText: string, table: string, modelRevision: unknown) {
  const rows: ImportRow[] = [];
  const blocked = (diagnostic: string) => ({ status: 'blocked' as const, diagnostic, rows });
  let draft: Draft | null;
  try { draft = JSON.parse(draftText); }
  catch { return blocked('请先读取或新建有效的专项草稿。'); }
  if (draft?.version !== 1 || !isShanghaiPropertyProfile(draft.profile) || !nonblank(draft.building?.id) ||
    !nonblank(draft.building.parcelId) || !draft.gross || typeof draft.gross !== 'object' ||
    !draft.review || !Array.isArray(draft.units) ||
    !Array.isArray(draft.common?.parts) || !Array.isArray(draft.deductions)) {
    return blocked('先在专项草稿填写宗地编号和物理幢号，保留幢总量、套内、共有、扣除及审核字段。');
  }
  if (!nonblank(modelRevision) || draft.modelRevision !== modelRevision)
    return blocked('专项草稿须绑定当前 BIMDown 导出的模型版本。');
  if (table.length > PROPERTY_MEASUREMENT_IMPORT_LIMIT ||
    new TextEncoder().encode(table).byteLength > PROPERTY_MEASUREMENT_IMPORT_LIMIT)
    return blocked('导入表最多支持 2,000 条记录和 512 KiB。');
  const lines = table.replace(/^\uFEFF/, '').replace(/[\r\n]+$/, '').split(/\r\n|\n|\r/);
  if (lines.length > 2001) return blocked('导入表最多支持 2,000 条记录和 512 KiB。');
  if (lines[0]?.trim() !== propertyMeasurementHeaders.join('\t'))
    return blocked('列名或列顺序与模板不一致，请使用制表符分隔的导入模板。');

  const units = new Map<string, Unit>();
  const existing = new Map<string, { part: Part; unitId: string; deduction?: string }>();
  function index(part: Part, unitId = '', deduction?: string) {
    if (!nonblank(part?.id) || existing.has(part.id)) return false;
    existing.set(part.id, { part, unitId, deduction });
    return true;
  }
  const gross = draft.gross;
  const grossEmpty = 'areaM2' in gross && gross.areaM2 === null && gross.source === '' &&
    !('geometry' in gross) && !('reviewedBoundary' in gross) && !('revitAreaPlan' in gross);
  if (!grossEmpty && !index(gross as Part)) return blocked('草稿中的幢总量分项编号无效。');
  for (const unit of draft.units) {
    if (!nonblank(unit?.id) || units.has(unit.id) || !Array.isArray(unit.parts) ||
      !unit.parts.every(part => index(part, unit.id))) return blocked('草稿中存在无效或重复的权属单元或面积分项。');
    units.set(unit.id, unit);
  }
  if (!draft.common.parts.every(part => index(part)) || !draft.deductions.every(part => index(part, '', part?.kind)))
    return blocked('草稿中存在无效或重复的共有或扣除分项。');

  const seen = new Set<string>();
  for (const [offset, value] of lines.slice(1).entries()) {
    if (!value.trim()) continue;
    const cells = value.split('\t').map(cell => cell.trim());
    const [parcel, building, revision, category = '', partId = '', unitId = '', entranceId = '', area = '', source = ''] = cells;
    const row: ImportRow = { line: offset + 2, category, partId, unitId, entranceId, area, source, status: 'blocked' };
    rows.push(row);
    const roster = category === '权属单元';
    const key = roster ? `unit:${unitId}` : `part:${partId}`;
    if (cells.length !== propertyMeasurementHeaders.length) row.message = '列数与模板不一致。';
    else if (parcel !== draft.building.parcelId || building !== draft.building.id || revision !== modelRevision)
      row.message = '宗地、物理幢或模型版本与当前草稿不一致。';
    else if (!source) row.message = '请填写权属登记或实测量测来源。';
    else if (roster ? !unitId || !!partId || !!area : !partId || !!entranceId)
      row.message = '请按记录类别填写权属单元、分项编号、门栋和面积。';
    else if (seen.has(key)) row.message = '导入表中记录编号重复。';
    else seen.add(key);
  }
  if (!rows.length) return blocked('请至少填写一条导入记录。');

  for (const row of rows.filter(row => row.category === '权属单元' && !row.message)) {
    if (draft.profile === SHANGHAI_ENTRANCE_PROFILE && !row.entranceId) {
      row.message = '门栋分摊的权属单元须明确门栋。';
      continue;
    }
    const prior = units.get(row.unitId);
    if (prior) {
      if (prior.ownershipSource === row.source && (prior.entranceId ?? '') === row.entranceId) row.status = 'unchanged';
      else row.message = '现有权属单元的来源或门栋不同。';
      continue;
    }
    const unit: Unit = { id: row.unitId, ownershipSource: row.source, parts: [],
      ...(row.entranceId && { entranceId: row.entranceId }) };
    units.set(unit.id, unit);
    draft.units.push(unit);
    row.status = 'new';
  }

  let grossAdded = false;
  for (const row of rows.filter(row => row.category !== '权属单元' && !row.message)) {
    const buildingTotal = row.category === '幢总量';
    const unitBasis = get(unitBases, row.category);
    const commonBasis = get(commonBases, row.category);
    const deduction = get(deductions, row.category);
    const basis = buildingTotal ? 'building-perimeter' : unitBasis ?? commonBasis ?? (deduction && 'deduction');
    const areaM2 = Number(row.area);
    const unit = units.get(row.unitId);
    if (!basis) row.message = '记录类别未识别。';
    else if (!/^\d+(\.\d+)?$/.test(row.area) || !Number.isFinite(areaM2)) row.message = '面积须为非负十进制平方米数值。';
    else if (unitBasis ? !unit : !!row.unitId) row.message = '套内分项须对应已登记权属单元，其他分项应留空。';
    if (row.message || !basis) continue;

    const prior = existing.get(row.partId);
    if (prior) {
      if (prior.unitId === row.unitId && prior.deduction === deduction && prior.part.basis === basis &&
        prior.part.areaM2 === areaM2 && prior.part.source === row.source && !prior.part.treatment)
        row.status = 'unchanged';
      else row.message = '分项编号已存在，面积、口径、位置或来源不同。';
      continue;
    }
    if (buildingTotal && (!grossEmpty || grossAdded)) {
      row.message = '专项草稿已有幢总量。';
      continue;
    }
    if (!buildingTotal && grossEmpty && row.partId === gross.id) {
      row.message = '分项编号已用于幢总量。';
      continue;
    }
    const part: Part = { id: row.partId, areaM2, source: row.source, basis };
    if (buildingTotal) {
      draft.gross = part;
      grossAdded = true;
    } else if (unit) unit.parts.push(part);
    else if (deduction) draft.deductions.push({ ...part, kind: deduction });
    else draft.common.parts.push(part);
    index(part, row.unitId, deduction);
    row.status = 'new';
  }

  if (rows.some(row => row.status === 'blocked')) return blocked('请处理所有待核行，再导入本批记录。');
  if (!rows.some(row => row.status === 'new')) return { status: 'unchanged' as const, rows };
  draft.review = { confirmed: false, source: '' };
  return { status: 'ready' as const, rows, draft };
}
