import { cents, decimalParts, halfUp, squareMetres } from '../engineering/decimal.js';

export type PublishedPropertyResults = {
  buildingId: string;
  source: string;
  coverage: 'complete' | 'partial';
  sharedLedgerM2?: number;
  units: {
    unitId: string; source?: string; internalM2: number; sharedM2: number; totalM2: number; coefficient?: string;
  }[];
};

type RecomputedUnit = { id: string; internalArea: number; sharedArea: number; totalArea: number; coefficient: number };
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const area = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1e9 && decimalParts(value).exponent >= -2;
const coefficient = (value: unknown): value is string => typeof value === 'string' && /^(?:\d{1,6}(?:\.\d{1,12})?|\.\d{1,12})$/.test(value);
const differenceM2 = (actual: number, reference: number) => squareMetres(cents([actual, -reference]));

function roundCoefficient(value: number, digits: number) {
  const { coefficient, exponent } = decimalParts(value);
  const scale = exponent + digits;
  return scale >= 0 ? coefficient * 10n ** BigInt(scale) : halfUp(coefficient, 10n ** BigInt(-scale));
}

/** Compare the figures reported for the same building and scoped units. Leave the allocation inputs intact. */
export function comparePublishedPropertyResults(published: PublishedPropertyResults | undefined, buildingId: string,
  unitIds: ReadonlySet<string>, recomputed?: readonly RecomputedUnit[]) {
  if (published === undefined) return undefined;
  const base = { calculationAvailable: recomputed !== undefined };
  if (published?.buildingId !== buildingId || !text(published.source) ||
      !['complete', 'partial'].includes(published.coverage) || !Array.isArray(published.units) ||
      !published.units.length || published.units.length > 2_000 ||
      (published.sharedLedgerM2 !== undefined && !area(published.sharedLedgerM2))) {
    return { ...base, status: 'pending' as const, rows: [],
      diagnostics: ['请提供与本幢对应的公布成果、成果来源、覆盖范围及有效面积。'] };
  }
  const diagnostics: string[] = [];
  const seen = new Set<string>();
  const actualUnits = new Map(recomputed?.map(unit => [unit.id, unit]));
  const rows = published.units.flatMap(reference => {
    if (!reference || !text(reference.unitId) || !unitIds.has(reference.unitId) || seen.has(reference.unitId)) {
      diagnostics.push(`公布成果存在缺失、重复或无法对应本幢的权属单元（${reference?.unitId ?? '空编号'}）。`);
      return [];
    }
    seen.add(reference.unitId);
    if (![reference.internalM2, reference.sharedM2, reference.totalM2].every(area) ||
        (reference.coefficient !== undefined && !coefficient(reference.coefficient)) ||
        (reference.source !== undefined && !text(reference.source))) {
      diagnostics.push(`${reference.unitId} 的公布面积、系数或来源无效。`);
      return [];
    }
    const actual = actualUnits.get(reference.unitId);
    const summed = squareMetres(cents([reference.internalM2, reference.sharedM2]));
    let byDisplayedCoefficient: { shareM2: number; differenceM2: number } | undefined;
    let coefficientMatch: boolean | undefined;
    if (reference.coefficient !== undefined) {
      const digits = reference.coefficient.split('.')[1]?.length ?? 0;
      const scaled = BigInt(reference.coefficient.replace('.', ''));
      const shareM2 = squareMetres(halfUp(cents([reference.internalM2]) * scaled, 10n ** BigInt(digits)));
      byDisplayedCoefficient = { shareM2, differenceM2: differenceM2(shareM2, reference.sharedM2) };
      if (actual) coefficientMatch = roundCoefficient(actual.coefficient, digits) === scaled;
    }
    const delta = actual && { internalM2: differenceM2(actual.internalArea, reference.internalM2),
      sharedM2: differenceM2(actual.sharedArea, reference.sharedM2), totalM2: differenceM2(actual.totalArea, reference.totalM2) };
    return [{ reference, actual, delta, coefficientMatch, byDisplayedCoefficient,
      publishedTotalDifferenceM2: differenceM2(summed, reference.totalM2) }];
  });
  if (published.coverage === 'complete' && seen.size !== unitIds.size)
    diagnostics.push('标为全幢覆盖的公布成果缺少本幢权属单元。');
  const listedSharedM2 = squareMetres(cents(rows.map(row => row.reference.sharedM2)));
  const ledgerDifferenceM2 = published.coverage === 'complete' && !diagnostics.length && published.sharedLedgerM2 !== undefined
    ? differenceM2(listedSharedM2, published.sharedLedgerM2) : undefined;
  const differences = rows.some(row => row.publishedTotalDifferenceM2 !== 0 || !!row.byDisplayedCoefficient?.differenceM2 ||
    row.coefficientMatch === false || (row.delta && Object.values(row.delta).some(value => value !== 0))) || !!ledgerDifferenceM2;
  return { ...base, buildingId, source: published.source, coverage: published.coverage, rows, diagnostics,
    listedSharedM2, publishedLedgerM2: published.sharedLedgerM2, ledgerDifferenceM2,
    status: diagnostics.length ? 'pending' as const : differences ? 'differences' as const : recomputed ? 'matched' as const : 'pending' as const };
}
