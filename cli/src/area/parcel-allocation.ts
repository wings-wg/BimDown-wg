import { cents, squareMetres } from '../engineering/decimal.js';
import { assembleParcelSurveys, type ParcelSurveyRoster } from './property-survey-bundle.js';

export type ParcelAllocationPlan = {
  version: 1;
  parcelId: string;
  source: string;
  buildings: { buildingId: string; modelRevision: string }[];
  parts: {
    id: string; areaM2: number; areaSource: string; serviceSource: string; allocationSource: string;
    excludedFromBuildingBase: boolean;
    recipients: { buildingId: string; weight: number }[];
  }[];
  postings?: { partId: string; buildingId: string; modelRevision: string; areaM2: number; source: string }[];
  review: { confirmed: boolean; source: string };
};

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
const validArea = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9 &&
  squareMetres(cents([value])) === value;
const key = (partId: string, buildingId: string) => JSON.stringify([partId, buildingId]);

export function distributeParcelCents(area: bigint, weights: { id: string; weight: bigint }[]) {
  const denominator = weights.reduce((sum, row) => sum + row.weight, 0n);
  const shares = weights.map(({ id, weight }) => {
    const numerator = area * weight;
    return { id, share: numerator / denominator, remainder: numerator % denominator };
  });
  const left = Number(area - shares.reduce((sum, row) => sum + row.share, 0n));
  const ranked = [...shares].sort((a, b) => a.remainder === b.remainder
    ? (a.id < b.id ? -1 : 1) : a.remainder > b.remainder ? -1 : 1);
  for (const row of ranked.slice(0, left)) row.share += 1n;
  return { denominator, shares };
}

export function calculateParcelShares(plan: ParcelAllocationPlan, files?: Parameters<typeof assembleParcelSurveys>[1]) {
  if (plan?.version !== 1 || !text(plan.parcelId) || !text(plan.source) ||
      plan.review?.confirmed !== true || !text(plan.review.source) ||
      !Array.isArray(plan.buildings) || plan.buildings.length < 2 || plan.buildings.length > 50 ||
      !plan.buildings.every(row => text(row?.buildingId) && text(row.modelRevision)) ||
      !Array.isArray(plan.parts) || !plan.parts.length || plan.parts.length > 500)
    throw new Error('请填写已复核的宗地、物理幢及模型版本、跨幢共有部位和来源。');
  const buildings = new Map(plan.buildings.map(row => [row.buildingId, row]));
  if (buildings.size !== plan.buildings.length) throw new Error('物理幢编号重复。');
  const partIds = new Set<string>();
  for (const part of plan.parts) {
    if (!text(part?.id) || partIds.has(part.id)) throw new Error('共有部位编号缺失或重复。');
    partIds.add(part.id);
    if (!validArea(part.areaM2) || part.areaM2 <= 0 || !text(part.areaSource) ||
        !text(part.serviceSource) || !text(part.allocationSource) || part.excludedFromBuildingBase !== true ||
        !Array.isArray(part.recipients) || part.recipients.length < 2 || part.recipients.length > buildings.size ||
        !part.recipients.every(row => text(row?.buildingId) && buildings.has(row.buildingId) &&
          Number.isSafeInteger(row.weight) && row.weight > 0) ||
        new Set(part.recipients.map(row => row.buildingId)).size !== part.recipients.length)
      throw new Error(`共有部位 ${part.id} 的面积、去重确认、依据或受益幢权数无效。`);
  }
  if (files) {
    const roster: ParcelSurveyRoster = { version: 1, parcelId: plan.parcelId, source: plan.source, buildingIds: [...buildings.keys()] };
    const assembly = assembleParcelSurveys(roster, files);
    if (assembly.summary.buildings.some(row => row.parcelTransferIncluded))
      throw new Error('宗地分摊须使用转入前的单幢报告包。');
    const unresolved = assembly.summary.buildings.filter(row =>
      !['ready', 'review'].includes(row.status) || row.modelRevision !== buildings.get(row.buildingId)?.modelRevision);
    if (unresolved.length || assembly.summary.rejected.length) {
      const details = [...unresolved.map(row => `${row.buildingId}：${row.status === 'ready' || row.status === 'review' ? '模型版本不匹配' : row.status}`),
        ...assembly.summary.rejected.map(row => `${row.name}：${row.diagnostic}`)];
      throw new Error(`需要同一宗地、版本匹配且已复算的单幢报告。 ${details.join('、')}`);
    }
  }

  const expected = new Map<string, number>();
  const parts = plan.parts.map(part => {
    const area = cents([part.areaM2]);
    const result = distributeParcelCents(area, part.recipients.map(row => ({ id: row.buildingId, weight: BigInt(row.weight) })));
    const shares = result.shares.map(({ id: buildingId, share }, index) => {
      const areaM2 = squareMetres(share);
      expected.set(key(part.id, buildingId), areaM2);
      return { buildingId, weight: part.recipients[index].weight, areaM2 };
    });
    return { ...part, denominator: result.denominator.toString(), shares };
  });

  const postings = new Map<string, NonNullable<ParcelAllocationPlan['postings']>[number]>();
  if (plan.postings !== undefined && (!Array.isArray(plan.postings) || plan.postings.length > expected.size))
    throw new Error('回填清单格式或行数无效。');
  for (const row of plan.postings ?? []) {
    const id = key(row?.partId, row?.buildingId);
    if (!row || !expected.has(id) || postings.has(id) || !validArea(row.areaM2) || !text(row.source) ||
        buildings.get(row.buildingId)?.modelRevision !== row.modelRevision)
      throw new Error('回填记录重复、超出受益范围、来源缺失或模型版本不匹配。');
    postings.set(id, row);
  }
  const backfill = plan.buildings.map(building => {
    const items = parts.flatMap(part => part.shares.filter(share => share.buildingId === building.buildingId).map(share => {
      const posted = postings.get(key(part.id, share.buildingId));
      return { partId: part.id, expectedM2: share.areaM2, postedM2: posted?.areaM2, source: posted?.source,
        differenceM2: posted && squareMetres(cents([posted.areaM2, -share.areaM2])) };
    }));
    return { ...building, incomingM2: squareMetres(cents(items.map(row => row.expectedM2))), items };
  });
  const rows = backfill.flatMap(row => row.items);
  const missingCount = rows.filter(row => row.postedM2 === undefined).length;
  const mismatchCount = rows.filter(row => row.differenceM2 !== undefined && row.differenceM2 !== 0).length;
  const totalSource = cents(parts.map(part => part.areaM2));
  const totalAllocated = cents(backfill.map(row => row.incomingM2));
  return {
    kind: 'bimdown.parcel-allocation' as const, version: 1, parcelId: plan.parcelId,
    source: plan.source, review: plan.review, parts, backfill,
    total: { sourceM2: squareMetres(totalSource), allocatedM2: squareMetres(totalAllocated),
      differenceM2: squareMetres(totalAllocated - totalSource), missingCount, mismatchCount },
    status: mismatchCount ? 'mismatch' as const : missingCount ? 'pending-posting' as const : 'reconciled' as const,
  };
}

export function allocateParcelCommonArea(plan: ParcelAllocationPlan, files: Parameters<typeof assembleParcelSurveys>[1]) {
  return { ...calculateParcelShares(plan, files), inputs: plan };
}
