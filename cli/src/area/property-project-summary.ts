import { cents, squareMetres } from '../engineering/decimal.js';
import { inspectPropertySpecialUseLedger, type PropertySpecialUseLedger } from './property-special-use.js';

const fields = ['grossM2', 'aboveGroundM2', 'undergroundM2'] as const;
type Field = typeof fields[number];
type Areas = Partial<Record<Field, number>>;
export type PropertyProjectSummary = {
  version: 1;
  parcelId: string;
  source: string;
  buildingIds: string[];
  published: Areas & { source: string };
  buildings: (Areas & { buildingId: string; source: string; specialUseLedger?: PropertySpecialUseLedger })[];
};
type BuildingResult = PropertyProjectSummary['buildings'][number] & {
  ledgerReport?: ReturnType<typeof inspectPropertySpecialUseLedger>;
};

const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const validArea = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9;

export function reconcilePropertyProject(input: PropertyProjectSummary) {
  if (input?.version !== 1 || !hasText(input.parcelId) || !hasText(input.source) ||
      !Array.isArray(input.buildingIds) || !input.buildingIds.length || input.buildingIds.length > 2_000 ||
      !input.buildingIds.every(hasText) || new Set(input.buildingIds).size !== input.buildingIds.length ||
      !Array.isArray(input.buildings) || input.buildings.length > 2_000 || !hasText(input.published?.source) ||
      !fields.some(field => validArea(input.published[field])))
    throw new Error('请提供同一宗地的成果来源、完整幢清单及公布面积。');

  const diagnostics: { field: string; message: string }[] = [];
  function validateAreas(areas: Areas, field: string) {
    if (fields.some(key => areas[key] !== undefined && !validArea(areas[key]))) {
      diagnostics.push({ field, message: '面积须为有限非负平方米值。' });
      return false;
    }
    const { grossM2, aboveGroundM2, undergroundM2 } = areas;
    if (grossM2 !== undefined && (
      [aboveGroundM2, undergroundM2].some(value => value !== undefined && cents([value]) > cents([grossM2])) ||
      aboveGroundM2 !== undefined && undergroundM2 !== undefined && cents([aboveGroundM2, undergroundM2]) !== cents([grossM2])
    )) diagnostics.push({ field, message: '地上、地下与总建筑面积口径不平。' });
    return true;
  }
  const publishedValid = validateAreas(input.published, 'published');
  const roster = new Set(input.buildingIds);
  const seen = new Set<string>();
  const buildings = input.buildings.flatMap((building, index): BuildingResult[] => {
    const field = `buildings[${index}]`;
    if (!building || !roster.has(building.buildingId) || seen.has(building.buildingId) || !hasText(building.source)) {
      diagnostics.push({ field, message: '请核对幢号范围、重复记录和成果来源。' });
      return [];
    }
    seen.add(building.buildingId);
    if (!validateAreas(building, field)) return [];
    const ledger = building.specialUseLedger;
    if (ledger === undefined) return [{ ...building }];
    if (ledger?.parcelId !== input.parcelId || ledger.buildingId !== building.buildingId) {
      diagnostics.push({ field: `${field}.specialUseLedger`, message: '专项台账与项目记录须对应同一宗地和物理幢。' });
      return [{ ...building }];
    }
    const ledgerReport = inspectPropertySpecialUseLedger(ledger);
    if (ledgerReport.status === 'pending')
      diagnostics.push(...ledgerReport.diagnostics.map(issue => ({ field: `${field}.${issue.field}`, message: issue.message })));
    if ('listedM2' in ledgerReport) {
      for (const [reference, subtotal, complete] of [
        [building.grossM2, ledgerReport.listedM2, ledger.coverage === 'building'],
        [building.undergroundM2, ledgerReport.undergroundListedM2, ledger.coverage !== 'selected'],
      ] as const) {
        if (reference !== undefined && (cents([subtotal]) > cents([reference]) || complete && cents([subtotal]) !== cents([reference])))
          diagnostics.push({ field: `${field}.specialUseLedger`, message: '专项台账列示面积与同范围的幢面积不一致。' });
      }
    }
    return [{ ...building, ledgerReport }];
  });
  const totals = fields.map(field => {
    const present = buildings.filter(building => building[field] !== undefined);
    const available = new Set(present.map(building => building.buildingId));
    const missingBuildingIds = input.buildingIds.filter(id => !available.has(id));
    const subtotal = cents(present.map(building => building[field]!));
    const publishedM2 = publishedValid ? input.published[field] : undefined;
    const differenceM2 = !missingBuildingIds.length && publishedM2 !== undefined ? squareMetres(subtotal - cents([publishedM2])) : undefined;
    const status = publishedM2 === undefined ? 'unreferenced' as const : differenceM2 === undefined ? 'pending' as const
      : differenceM2 === 0 ? 'matched' as const : 'different' as const;
    return { field, publishedM2, listedM2: present.length ? squareMetres(subtotal) : undefined, missingBuildingIds, differenceM2, status };
  });
  const status = diagnostics.length || totals.some(total => total.status === 'pending') ? 'pending' as const
    : totals.some(total => total.status === 'different') ? 'differences' as const : 'matched' as const;
  return { status, unit: 'm2' as const, parcelId: input.parcelId, source: input.source, publishedSource: input.published.source,
    buildings, totals, diagnostics };
}
