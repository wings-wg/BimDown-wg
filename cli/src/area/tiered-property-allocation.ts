import { cents, halfUp, squareMetres } from '../engineering/decimal.js';

export const PROPERTY_TIERS = ['local', 'within-floor', 'partial-floors', 'function-zone', 'between-zones', 'whole-building'] as const;
export const RESIDENTIAL_ENTRANCE_TIERS = ['entrance', 'whole-building'] as const;
type Tier = typeof PROPERTY_TIERS[number] | typeof RESIDENTIAL_ENTRANCE_TIERS[number];
export type PropertyTierGroup = {
  id: string;
  tier: Tier | null;
  parentId: string | null;
  source: string;
  beneficiaryUnitIds: string[];
  partIds: string[];
  entranceId?: string;
  serviceScopeRef?: string;
  serviceScopeReview?: { buildingId: string; modelRevision: string; reference: string; source: string; beneficiaryUnitIds: string[] };
};

/** Compare a reviewed source roster with the recipients selected for allocation. */
export function inspectPropertyServiceScopes(groups: PropertyTierGroup[] | undefined, buildingId: string,
  modelRevision: string, unitIds: ReadonlySet<string>) {
  if (!Array.isArray(groups)) return undefined;
  const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
  const rows = groups.flatMap(group => {
    if (!group || group.serviceScopeReview === undefined) return [];
    const review = group.serviceScopeReview;
    const diagnostics: string[] = [];
    const selected = Array.isArray(group.beneficiaryUnitIds) ? group.beneficiaryUnitIds : [];
    const reviewed = review && Array.isArray(review.beneficiaryUnitIds) ? review.beneficiaryUnitIds : [];
    const selectedSet = new Set(selected);
    const reviewedSet = new Set(reviewed);
    if (!review || !text(review.source) || !text(group.serviceScopeRef) || review.reference !== group.serviceScopeRef ||
        review.buildingId !== buildingId || review.modelRevision !== modelRevision)
      diagnostics.push('请按当前物理幢、模型版本和服务对象编码复核，并填写来源。');
    if (!reviewed.length || reviewed.length !== reviewedSet.size || reviewed.some(id => !text(id) || !unitIds.has(id)))
      diagnostics.push('复核名册须使用本幢唯一的权属单元 ID。');
    if (!selected.length || selected.length !== selectedSet.size || selected.some(id => !text(id) || !unitIds.has(id)))
      diagnostics.push('分摊名单须使用本幢唯一的权属单元 ID。');
    const missingUnitIds = [...reviewedSet].filter(id => !selectedSet.has(id));
    const unexpectedUnitIds = [...selectedSet].filter(id => !reviewedSet.has(id));
    if (missingUnitIds.length || unexpectedUnitIds.length)
      diagnostics.push('分摊名单与来源复核名册不一致。');
    return [{ groupId: group.id, serviceScopeRef: group.serviceScopeRef, review,
      missingUnitIds, unexpectedUnitIds, diagnostics }];
  });
  if (!rows.length) return undefined;
  return { status: rows.some(row => row.diagnostics.length) ? 'pending' as const : 'matched' as const, rows };
}

export class PropertyTierError extends Error {
  constructor(readonly field: string, readonly kind: 'needs-review' | 'conflict', message: string) { super(message); }
}

/** Validate the reviewed hierarchy and calculate each lower-tier contribution before its parent. */
export function calculatePropertyTiers(groups: PropertyTierGroup[] | undefined,
  units: { id: string; adopted: bigint; entranceId?: string }[], parts: { id: string; rawArea: number }[], shared: bigint,
  residentialEntrances = false) {
  const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
  const fail = (field: string, message: string): never => { throw new PropertyTierError(field, 'conflict', message); };
  if (!Array.isArray(groups) || !groups.length || groups.length > 2_000)
    throw new PropertyTierError('common.groups', 'needs-review', '请提供已复核的分级共有范围。');
  const unitAreas = new Map(units.map(unit => [unit.id, unit.adopted]));
  const partAreas = new Map(parts.map(part => [part.id, part.rawArea]));
  const tiers: readonly Tier[] = residentialEntrances ? RESIDENTIAL_ENTRANCE_TIERS : PROPERTY_TIERS;
  const entranceRosters = new Map<string, Set<string>>();
  const usedEntrances = new Set<string>();
  if (residentialEntrances) {
    for (const { id, entranceId } of units) {
      if (!text(entranceId)) throw new PropertyTierError(id, 'needs-review', '请确认该户所属门栋。');
      const roster = entranceRosters.get(entranceId) ?? new Set<string>();
      roster.add(id);
      entranceRosters.set(entranceId, roster);
    }
  }
  const usedParts = new Set<string>();
  const index = new Map<string, { group: PropertyTierGroup; rank: number; units: Set<string>;
    own: bigint; descendants: bigint; childIds: string[] }>();
  let rootId: string | undefined;

  for (const group of groups) {
    const id = group?.id;
    if (!text(id) || index.has(id)) throw new PropertyTierError('common.groups', 'conflict', '分级共有编号须唯一。');
    const rank = tiers.findIndex(tier => tier === group.tier);
    if (rank < 0 || !text(group.source))
      throw new PropertyTierError(id, 'needs-review', '请确认分摊级别及范围依据。');
    if (!Array.isArray(group.beneficiaryUnitIds) || !group.beneficiaryUnitIds.length ||
      new Set(group.beneficiaryUnitIds).size !== group.beneficiaryUnitIds.length ||
      group.beneficiaryUnitIds.some(unit => !unitAreas.has(unit))) fail(id, '受益户须为本幢唯一且已量算的套。');
    if (group.serviceScopeRef !== undefined && !text(group.serviceScopeRef)) fail(id, '服务对象原始引用无效。');
    if (group.tier === 'entrance') {
      const entrance = group.entranceId;
      if (!text(entrance)) throw new PropertyTierError(id, 'needs-review', '请为该共有范围确认服务门栋。');
      const roster = entranceRosters.get(entrance);
      if (!roster || usedEntrances.has(entrance) || roster.size !== group.beneficiaryUnitIds.length ||
          group.beneficiaryUnitIds.some(unit => !roster.has(unit))) fail(id, '门栋共有须唯一对应一个门栋，受益户须与该门栋的已核定户清单一致。');
      usedEntrances.add(entrance);
    }
    if (group.tier === 'whole-building') {
      if (rootId !== undefined || group.parentId !== null || group.beneficiaryUnitIds.length !== units.length)
        fail(id, '全幢层级须唯一、没有上级，并覆盖本幢全部受益户。');
      rootId = id;
    } else if (!text(group.parentId)) {
      throw new PropertyTierError(id, 'needs-review', '请填写该范围的上级共有编号。');
    }
    if (!Array.isArray(group.partIds) || (group.tier !== 'whole-building' && !group.partIds.length))
      fail(id, '请关联本范围已量算的共有分项。');
    const values = group.partIds.map(partId => {
      const value = partAreas.get(partId);
      if (value === undefined || usedParts.has(partId))
        return fail(id, `共有分项 ${partId} 缺失或已被采用。`);
      usedParts.add(partId);
      return value;
    });
    index.set(id, { group, rank, units: new Set(group.beneficiaryUnitIds), own: cents(values),
      descendants: 0n, childIds: [] });
  }
  if (rootId === undefined) fail('common.groups', '缺少全幢范围。无全幢共有时可将其分项留空。');
  if (usedParts.size !== parts.length) fail('common.groups', '部分共有分项尚未关联到分摊范围。');
  const scopedShared = [...index.values()].reduce((sum, item) => sum + item.own, 0n);
  if (scopedShared !== shared)
    fail('common.groups', '各级共有分项取位合计与幢总量差额不一致，请复核分项与取位口径。');

  const siblingRecipients = new Map<string, Set<string>>();
  for (const node of index.values()) {
    const { id, parentId } = node.group;
    if (parentId === null) continue;
    const parent = index.get(parentId);
    if (!parent || parent.rank <= node.rank || [...node.units].some(unit => !parent.units.has(unit)))
      fail(id, '上级须存在、级别高于本级，且覆盖本级全部受益户。');
    const siblings = siblingRecipients.get(parentId) ?? new Set<string>();
    if ([...node.units].some(unit => siblings.has(unit))) fail(id, '同一上级下的受益范围重叠，请合并分项或复核层级。');
    for (const unit of node.units) siblings.add(unit);
    siblingRecipients.set(parentId, siblings);
    parent!.childIds.push(id);
  }

  const paths = new Map(units.map(unit => [unit.id, { numerator: 1n, denominator: 1n, groupIds: [] as string[] }]));
  const pools = [...index.values()].sort((a, b) => a.rank - b.rank).map(node => {
    const { group, own, descendants } = node;
    const unitBase = [...node.units].reduce((sum, id) => sum + unitAreas.get(id)!, 0n);
    const denominator = unitBase + descendants;
    if (denominator <= 0n) fail(group.id, '本级套内与下级共有的合计须为正。');
    const parent = group.parentId === null ? undefined : index.get(group.parentId);
    if (parent) parent.descendants += own + descendants;
    for (const id of node.units) {
      const path = paths.get(id)!;
      path.numerator *= denominator + own;
      path.denominator *= denominator;
      path.groupIds.push(group.id);
    }
    return { ...group, childIds: node.childIds, ownAreaM2: squareMetres(own),
      unitBaseM2: squareMetres(unitBase), lowerCommonM2: squareMetres(descendants),
      denominatorM2: squareMetres(denominator), factor: Number(denominator + own) / Number(denominator) };
  });
  const rows = new Map(units.map(unit => {
    const { numerator, denominator, groupIds } = paths.get(unit.id)!;
    const shareNumerator = unit.adopted * (numerator - denominator);
    return [unit.id, { share: halfUp(shareNumerator, denominator),
      rawShare: Number(shareNumerator) / Number(denominator) / 100,
      coefficient: Number(numerator - denominator) / Number(denominator), groupIds }] as const;
  }));
  const rawSum = [...rows.values()].reduce((sum, row) => sum + row.rawShare, 0);
  const expected = squareMetres(shared);
  if (!Number.isFinite(rawSum) || Math.abs(rawSum - expected) > Math.max(1e-6, Math.abs(expected) * 1e-12))
    fail('common.groups', '分级分摊原值未通过守恒检查。');
  return { pools, rows, rawSum };
}
