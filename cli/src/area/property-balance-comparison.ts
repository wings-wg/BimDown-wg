import { decimalSum } from '../engineering/decimal.js';

type BalanceItem = {
  kind: 'gross' | 'unit' | 'common' | 'independent-use' | 'non-allocatable';
  id: string; unitId?: string; source: string; rawM2: number;
};
type Balance = {
  parcelId: string; buildingId: string;
  rawDifferenceM2: number; displayedDifferenceM2: number; adoptedDifferenceM2: number;
  items: BalanceItem[];
};
type Snapshot = Balance & { modelRevision: string };
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const kinds = ['gross', 'unit', 'common', 'independent-use', 'non-allocatable'];
const contribution = (item?: BalanceItem) => item ? (item.kind === 'gross' ? item.rawM2 : -item.rawM2) : 0;
const delta = (before: number, after: number) => decimalSum([after, -before]).raw;

function snapshot(input: unknown): Snapshot {
  const report = input as Snapshot & { commonBalanceEvidence?: Balance };
  const balance = report?.commonBalanceEvidence ?? report;
  if (!balance || ![balance.parcelId, balance.buildingId, report.modelRevision].every(hasText) ||
      ![balance.rawDifferenceM2, balance.displayedDifferenceM2, balance.adoptedDifferenceM2].every(Number.isFinite) ||
      !Array.isArray(balance.items) || !balance.items.length || balance.items.length > 2_001)
    throw new Error('请提供含宗地、物理幢及模型版本的共有台账差额报告。');
  const ids = new Set<string>();
  for (const item of balance.items) {
    if (!item || !hasText(item.id) || !hasText(item.source) || !kinds.includes(item.kind) ||
        !Number.isFinite(item.rawM2) || item.rawM2 < 0 || item.rawM2 > 1e9 || ids.has(item.id) ||
        (item.kind === 'unit' ? !hasText(item.unitId) : item.unitId !== undefined))
      throw new Error('差额报告含无效或重复的分项。');
    ids.add(item.id);
  }
  if (balance.items.filter(item => item.kind === 'gross').length !== 1 ||
      decimalSum(balance.items.map(contribution)).raw !== balance.rawDifferenceM2)
    throw new Error('差额报告中的原值与来源分项合计不一致。');
  return { ...balance, modelRevision: report.modelRevision };
}

export function comparePropertyBalances(beforeInput: unknown, afterInput: unknown) {
  const before = snapshot(beforeInput), after = snapshot(afterInput);
  if (before.parcelId !== after.parcelId || before.buildingId !== after.buildingId)
    throw new Error('只能比较同一宗地及物理幢的共有台账差额。');
  const prior = new Map(before.items.map(item => [item.id, item]));
  const next = new Map(after.items.map(item => [item.id, item]));
  const changes = [...new Set([...prior.keys(), ...next.keys()])].flatMap(id => {
    const previous = prior.get(id), current = next.get(id);
    if (previous && current && previous.kind === current.kind && previous.unitId === current.unitId &&
        previous.source === current.source && previous.rawM2 === current.rawM2) return [];
    return [{ id, change: previous ? current ? 'modified' as const : 'removed' as const : 'added' as const,
      before: previous, after: current, rawDifferenceImpactM2: delta(contribution(previous), contribution(current)) }];
  });
  return { parcelId: before.parcelId, buildingId: before.buildingId, beforeRevision: before.modelRevision, afterRevision: after.modelRevision,
    rawDifference: { beforeM2: before.rawDifferenceM2, afterM2: after.rawDifferenceM2, changeM2: delta(before.rawDifferenceM2, after.rawDifferenceM2) },
    displayedDifference: { beforeM2: before.displayedDifferenceM2, afterM2: after.displayedDifferenceM2,
      changeM2: delta(before.displayedDifferenceM2, after.displayedDifferenceM2) },
    adoptedDifference: { beforeM2: before.adoptedDifferenceM2, afterM2: after.adoptedDifferenceM2,
      changeM2: delta(before.adoptedDifferenceM2, after.adoptedDifferenceM2) }, changes };
}
