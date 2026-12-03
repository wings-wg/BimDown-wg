import { decimalParts, decimalSum } from '../engineering/decimal.js';

export const SURVEY_TOLERANCE_RULE = '沪房市场〔2022〕49号附件 1.2.3';

type AreaRecord = { id: string; areaM2: number | null; source: string };
export type PropertySurveyCheck = {
  id: string;
  target: { kind: 'building-gross' | 'unit-total'; id: string };
  reference: AreaRecord;
  remeasurement: AreaRecord;
  basis: { areaM2: number | null; source: string };
  review: { confirmed: boolean; source: string };
};

const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const positiveArea = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1e9;

function compareLimit(reference: number, remeasurement: number, basis: number) {
  const difference = decimalSum([remeasurement, -reference]);
  const base = decimalParts(basis);
  const exponent = Math.min(0, base.exponent, difference.exponent);
  const scale = 10n ** BigInt(-exponent);
  const basisScaled = base.coefficient * 10n ** BigInt(base.exponent - exponent);
  const differenceScaled = (difference.coefficient < 0n ? -difference.coefficient : difference.coefficient) *
    10n ** BigInt(difference.exponent - exponent);
  // 500 × difference <= S + 20 × sqrt(S). Square only a positive remainder.
  const remainder = 500n * differenceScaled - basisScaled;
  const exceeds = remainder > 0n && remainder * remainder > 400n * basisScaled * scale;
  return { signedDifferenceM2: difference.raw, differenceM2: Math.abs(difference.raw),
    limitM2: (basis + 20 * Math.sqrt(basis)) / 500, exceeds };
}

/** Compare supplied independent survey records. Allocation output is independent of this review. */
export function inspectPropertySurveyTolerance(input: unknown, buildingId: string, unitIds: Iterable<string>) {
  if (input === undefined || (Array.isArray(input) && input.length === 0)) return undefined;
  const base = { ruleSource: SURVEY_TOLERANCE_RULE, unit: 'm2' as const };
  if (!Array.isArray(input) || input.length > 2_000) return { ...base, status: 'pending' as const,
    checks: [], diagnostics: [{ id: 'surveyChecks', message: '复测核验须为有效的成果对照清单。' }] };
  const units = new Set(unitIds);
  const duplicated = new Set<string>();
  const seen = new Set<string>();
  for (const row of input) {
    if (!hasText(row?.id)) continue;
    if (seen.has(row.id)) duplicated.add(row.id);
    seen.add(row.id);
  }
  const diagnostics: { id: string; message: string }[] = [];
  const checks = (input as (PropertySurveyCheck | null)[]).flatMap((row, index) => {
    const id = row?.id;
    const issue = (message: string) => { diagnostics.push({ id: hasText(id) ? id : `surveyChecks[${index}]`, message }); return []; };
    if (!row || !hasText(id) || duplicated.has(id)) return issue('复测核验编号须唯一。');
    const { target, reference, remeasurement, basis, review } = row;
    if (!target || !hasText(target.id) || !(target.kind === 'building-gross' ? target.id === buildingId :
      target.kind === 'unit-total' && units.has(target.id))) return issue('请选择当前专项中的幢总建筑面积或套建筑面积。');
    if (!reference || !remeasurement || !hasText(reference.id) || !hasText(remeasurement.id) || reference.id.trim() === remeasurement.id.trim() ||
        !hasText(reference.source) || !hasText(remeasurement.source) || !positiveArea(reference.areaM2) ||
        !positiveArea(remeasurement.areaM2)) return issue('须提供两份不同编号、带来源的独立房屋建筑面积成果。');
    if (!basis || !positiveArea(basis.areaM2) || !hasText(basis.source))
      return issue('须确认限差公式采用的房屋建筑面积 S 及其依据。');
    if (review?.confirmed !== true || !hasText(review.source))
      return issue('请复核两份成果的独立性、相同测算范围与口径，并记录依据。');
    const { exceeds, ...comparison } = compareLimit(reference.areaM2, remeasurement.areaM2, basis.areaM2);
    return [{ id, target, reference, remeasurement, basis, review, ...comparison,
      status: exceeds ? 'over-limit' as const : 'within-limit' as const }];
  });
  const status = checks.some(check => check.status === 'over-limit') ? 'over-limit' as const
    : diagnostics.length ? 'pending' as const : 'within-limit' as const;
  return { ...base, status, checks, diagnostics };
}
