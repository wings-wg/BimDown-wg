import { cents, halfUp, squareMetres } from '../engineering/decimal.js';

export const LOCAL_RESIDENTIAL_SPACES = ['hall', 'box-room', 'wall-cupboard', 'kitchen', 'toilet'] as const;
export type LocalResidentialSpace = typeof LOCAL_RESIDENTIAL_SPACES[number];
export type LocalResidentialGroup = {
  id: string; spaceKind: LocalResidentialSpace | null; source: string;
  beneficiaryUnitIds: string[]; partIds: string[];
};
export type LocalResidentialReview = {
  householdBasis: 'one-household-per-unit' | null;
  householdSource: string;
  groups: LocalResidentialGroup[];
  wholeBuildingPartIds: string[];
  wholeBuildingBasis: 'unit-internal' | null;
  wholeBuildingSource: string;
};

export class LocalResidentialError extends Error {
  constructor(readonly field: string, readonly kind: 'needs-review' | 'conflict', message: string) { super(message); }
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/** Split reviewed local parts by households, separately from any confirmed building-wide pool. */
export function calculateLocalResidentialAllocation(review: LocalResidentialReview | undefined,
  units: { id: string; adopted: bigint }[], parts: { id: string; rawArea: number }[], shared: bigint) {
  const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
  const fail = (field: string, message: string): never => { throw new LocalResidentialError(field, 'conflict', message); };
  const field = 'common.localEqual';
  if (!review || review.householdBasis !== 'one-household-per-unit' || !text(review.householdSource))
    throw new LocalResidentialError(field, 'needs-review', '须确认权属单元与住户一一对应，并提供户数核定依据。');
  if (!Array.isArray(review.groups) || !review.groups.length || review.groups.length > 2_000)
    throw new LocalResidentialError(field, 'needs-review', '请提供已复核的非成套住宅局部共有范围。');
  const partAreas = new Map(parts.map(part => [part.id, part.rawArea]));
  const unitAreas = new Map(units.map(unit => [unit.id, unit.adopted]));
  const used = new Set<string>();
  const groupIds = new Set<string>();
  function measure(ids: string[], owner: string) {
    if (!Array.isArray(ids)) return fail(owner, '请列出采用的共有分项。');
    return cents(ids.map(id => {
      const value = partAreas.get(id);
      if (value === undefined || used.has(id)) return fail(owner, `共有分项 ${id} 缺失或已采用。`);
      used.add(id);
      return value;
    }));
  }
  const shares = new Map(units.map(unit => [unit.id,
    { numerator: 0n, denominator: 1n, localRawM2: 0, groupIds: [] as string[] }]));
  let localTotal = 0n;
  const pools = review.groups.map(group => {
    const id = group?.id;
    if (!text(id) || groupIds.has(id)) return fail(field, '局部共有编号须唯一。');
    groupIds.add(id);
    if (!LOCAL_RESIDENTIAL_SPACES.some(kind => kind === group.spaceKind) || !text(group.source))
      throw new LocalResidentialError(id, 'needs-review', '请确认非成套住宅局部共用部位类型及受益依据。');
    const recipients = group.beneficiaryUnitIds;
    if (!Array.isArray(recipients) || recipients.length < 2 || recipients.length >= units.length ||
        recipients.length !== new Set(recipients).size || recipients.some(unit => !unitAreas.has(unit)))
      return fail(id, '局部共有须明确至少两个本幢共用户，且受益范围为本幢部分住户。');
    if (!Array.isArray(group.partIds) || !group.partIds.length) return fail(id, '请关联该局部共有的已量算分项。');
    const own = measure(group.partIds, id);
    const count = BigInt(recipients.length);
    const rawShare = squareMetres(own) / recipients.length;
    localTotal += own;
    for (const unit of recipients) {
      const share = shares.get(unit)!;
      const den = share.denominator * count;
      const num = share.numerator * count + own * share.denominator;
      const divisor = gcd(num, den);
      share.numerator = num / divisor;
      share.denominator = den / divisor;
      share.localRawM2 += rawShare;
      share.groupIds.push(id);
    }
    return { ...group, householdCount: recipients.length, areaM2: squareMetres(own), rawSharePerHouseholdM2: rawShare };
  });
  const whole = measure(review.wholeBuildingPartIds, field);
  if (review.wholeBuildingPartIds.length && (review.wholeBuildingBasis !== 'unit-internal' || !text(review.wholeBuildingSource)))
    throw new LocalResidentialError(field, 'needs-review', '有全幢共有时须独立确认全幢受益范围及按套内面积比例分摊的依据。');
  if (used.size !== parts.length) fail(field, '部分共有分项尚未明确列入局部或全幢范围。');
  if (whole + localTotal !== shared) fail(field, '局部与全幢共有取位合计和幢总量差额不一致，请复核面积。');
  const buildingBase = units.reduce((sum, unit) => sum + unit.adopted, 0n);
  if (buildingBase <= 0n) fail(field, '全幢套内分摊基数须为正。');
  const rows = new Map(units.map(unit => {
    const { numerator, denominator, localRawM2, groupIds: localGroupIds } = shares.get(unit.id)!;
    const wholeNumerator = whole * unit.adopted;
    const wholeRawM2 = Number(wholeNumerator) / Number(buildingBase) / 100;
    const share = halfUp(numerator * buildingBase + wholeNumerator * denominator, denominator * buildingBase);
    return [unit.id, { share, rawShare: localRawM2 + wholeRawM2, localRawM2, wholeRawM2, localGroupIds }] as const;
  }));
  const rawSum = [...rows.values()].reduce((sum, row) => sum + row.rawShare, 0);
  if (!Number.isFinite(rawSum) || Math.abs(rawSum - squareMetres(shared)) > Math.max(1e-6, squareMetres(shared) * 1e-12))
    fail(field, '分摊原值未通过面积守恒检查。');
  return { pools, rows, rawSum, localTotalM2: squareMetres(localTotal),
    wholeBuilding: { partIds: review.wholeBuildingPartIds, source: review.wholeBuildingSource,
      areaM2: squareMetres(whole), denominatorM2: squareMetres(buildingBase), coefficient: Number(whole) / Number(buildingBase) } };
}
