import { cents, decimalSum, squareMetres } from '../engineering/decimal.js';

const roles = ['independent-use', 'non-allocatable', 'unit-attachment', 'unit-private', 'allocatable-common', 'separately-reported'] as const;
type Role = typeof roles[number];
export type PropertySpecialUseLedger = {
  version: 1;
  parcelId: string;
  buildingId: string;
  source: string;
  coverage: 'selected' | 'underground' | 'building';
  publishedTotals?: { buildingM2?: number; undergroundM2?: number; source: string };
  items: {
    id: string; label: string; location: 'above-ground' | 'underground'; floorRef: string; role: Role;
    areaM2: number; source: string; unitId?: string; partId?: string;
  }[];
};

export type PropertySpecialUseBindings = {
  parcelId: string; buildingId: string; grossM2: number;
  parts: { id: string; role: Exclude<Role, 'separately-reported' | 'unit-attachment'>; areaM2: number; unitId?: string }[];
};

const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const validArea = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9;

export function inspectPropertySpecialUseLedger(ledger: PropertySpecialUseLedger, bindings?: PropertySpecialUseBindings) {
  const diagnostics: { field: string; message: string }[] = [];
  const message = (field: string, value: string) => diagnostics.push({ field, message: value });
  if (ledger?.version !== 1 || ![ledger.parcelId, ledger.buildingId, ledger.source].every(hasText) ||
      !['selected', 'underground', 'building'].includes(ledger.coverage) ||
      !Array.isArray(ledger.items) || !ledger.items.length || ledger.items.length > 2_000) {
    return { status: 'pending' as const, unit: 'm2' as const,
      diagnostics: [{ field: 'specialUseLedger', message: '请填写台账版本、宗地、幢、来源、覆盖范围及分项。' }] };
  }
  const allocation = bindings && bindings.buildingId === ledger.buildingId && bindings.parcelId === ledger.parcelId ? bindings : undefined;
  if (bindings && !allocation)
    message('specialUseLedger', '台账与专项证据须对应同一宗地及物理幢。');

  const published = ledger.publishedTotals;
  const validPublished = published === undefined || (published && hasText(published.source) &&
    (validArea(published.buildingM2) || validArea(published.undergroundM2)) &&
    (published.buildingM2 === undefined || validArea(published.buildingM2)) &&
    (published.undergroundM2 === undefined || validArea(published.undergroundM2)));
  if (!validPublished) message('specialUseLedger.publishedTotals', '公布总量须提供有效面积及同范围的成果来源。');
  if (validPublished && published?.buildingM2 !== undefined && published.undergroundM2 !== undefined &&
      cents([published.undergroundM2]) > cents([published.buildingM2]))
    message('specialUseLedger.publishedTotals', '公布地下建筑面积大于公布幢总面积。');

  const seen = new Set<string>();
  const usedParts = new Set<string>();
  const measured = new Map(allocation?.parts.map(part => [part.id, part]));
  const items = ledger.items.flatMap((item, index) => {
    const field = `specialUseLedger.items[${index}]`;
    if (!item || ![item.id, item.label, item.floorRef, item.source].every(hasText) || seen.has(item.id) ||
        !roles.includes(item.role) || !['above-ground', 'underground'].includes(item.location) ||
        !validArea(item.areaM2) || item.areaM2 === 0 || (item.partId !== undefined && !hasText(item.partId))) {
      message(field, '分项编号重复，或面积、楼层、类别及来源无效。');
      return [];
    }
    seen.add(item.id);
    const unitPart = item.role === 'unit-attachment' || item.role === 'unit-private';
    if ((unitPart ? !hasText(item.unitId) : item.unitId !== undefined) ||
        (item.role === 'unit-attachment' && item.location !== 'underground'))
      message(field, '套内分项须明确权属单元。附属于套的地下分项须登记于地下。');
    if (ledger.coverage === 'underground' && item.location !== 'underground')
      message(field, '地下全量台账须仅列地下分项。');
    if (item.partId) {
      if (usedParts.has(item.partId)) message(field, '同一采用分项已在本台账引用。');
      usedParts.add(item.partId);
    }
    if (allocation) {
      const part = item.partId && measured.get(item.partId);
      const role = item.role === 'unit-attachment' ? 'unit-private' : item.role;
      if (!part || part.role !== role || part.unitId !== item.unitId)
        message(field, '请关联同幢、分类及权属一致的采用分项。');
      else if (cents([part.areaM2]) !== cents([item.areaM2]))
        message(field, `台账与采用分项相差 ${squareMetres(cents([item.areaM2]) - cents([part.areaM2])).toFixed(2)} m²。`);
    }
    return [item];
  });
  const underground = items.filter(item => item.location === 'underground');
  const sum = (rows: typeof items) => squareMetres(cents(rows.map(row => row.areaM2)));
  const listedM2 = sum(items);
  const undergroundListedM2 = sum(underground);
  const totals = [
    { kind: 'building' as const, listedM2, publishedM2: validPublished ? published?.buildingM2 : undefined,
      comparable: ledger.coverage === 'building' },
    { kind: 'underground' as const, listedM2: undergroundListedM2, publishedM2: validPublished ? published?.undergroundM2 : undefined,
      comparable: ledger.coverage !== 'selected' },
  ].map(total => ({ ...total,
    differenceM2: total.comparable && total.publishedM2 !== undefined
      ? squareMetres(cents([total.listedM2, -total.publishedM2])) : undefined }));
  for (const total of totals) {
    if (total.differenceM2) message(`specialUseLedger.publishedTotals.${total.kind}`,
      `台账合计与公布值相差 ${total.differenceM2.toFixed(2)} m²。`);
  }
  if (allocation && ledger.coverage === 'building' && cents([listedM2]) !== cents([allocation.grossM2]))
    message('specialUseLedger', `全幢台账与已核定幢总量相差 ${squareMetres(cents([listedM2]) - cents([allocation.grossM2])).toFixed(2)} m²。`);
  if (allocation && ledger.coverage === 'building') {
    const missing = allocation.parts.filter(part => part.areaM2 > 0 && !usedParts.has(part.id));
    if (missing.length) message('specialUseLedger', `全幢台账缺少已采用分项 ${missing.map(part => part.id).join('、')}。`);
  }

  const attachedByUnit = new Map<string, number[]>();
  for (const item of items) {
    if (item.role !== 'unit-attachment' || !hasText(item.unitId) || item.location !== 'underground') continue;
    const values = attachedByUnit.get(item.unitId) ?? [];
    values.push(item.areaM2);
    attachedByUnit.set(item.unitId, values);
  }
  const checked = !!allocation || totals.some(total => total.differenceM2 !== undefined);
  return { status: diagnostics.length ? 'pending' as const : checked ? 'reconciled' as const : 'recorded' as const, unit: 'm2' as const,
    parcelId: ledger.parcelId, buildingId: ledger.buildingId, source: ledger.source, coverage: ledger.coverage, items,
    allocationLinked: allocation !== undefined, listedM2, undergroundListedM2, totals,
    ...(validPublished && published && { publishedSource: published.source }),
    roleTotals: roles.map(role => ({ role, areaM2: sum(items.filter(item => item.role === role)) })),
    unitAttachments: [...attachedByUnit].map(([unitId, values]) => ({
      unitId, rawM2: decimalSum(values).raw, areaM2: squareMetres(cents(values)),
    })), diagnostics };
}
