import { cents, squareMetres } from '../engineering/decimal.js';
import { type allocateParcelCommonArea, calculateParcelShares, distributeParcelCents } from './parcel-allocation.js';

export type ParcelUnitTransfer = {
  report: ReturnType<typeof allocateParcelCommonArea>;
  review: { confirmed: boolean; source: string };
  scopes: { partId: string; beneficiaryUnitIds: string[]; source: string }[];
};

const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function calculateParcelUnitTransfer(transfer: ParcelUnitTransfer, building: {
  parcelId: string; buildingId: string; modelRevision: string;
}, units: { id: string; adopted: bigint }[], commonIds: Set<string>) {
  const report = transfer?.report;
  if (transfer?.review?.confirmed !== true || !nonempty(transfer.review.source) ||
      report?.kind !== 'bimdown.parcel-allocation' || report.version !== 1 || report.status !== 'reconciled' ||
      report.parcelId !== building.parcelId || !Array.isArray(transfer.scopes))
    throw new Error('请导入新版已对账的本宗地分摊报告，并确认本幢转入复核依据。');
  const checked = calculateParcelShares(report.inputs);
  const incoming = checked.backfill.find(row => row.buildingId === building.buildingId);
  const recorded = Array.isArray(report.backfill) && report.backfill.find(row => row?.buildingId === building.buildingId);
  if (checked.status !== 'reconciled' || checked.parcelId !== building.parcelId || incoming?.modelRevision !== building.modelRevision)
    throw new Error('转入报告的权数、入账或物理幢及模型版本未通过复算。');
  if (!recorded || recorded.modelRevision !== incoming.modelRevision || recorded.incomingM2 !== incoming.incomingM2 ||
      !Array.isArray(recorded.items) || recorded.items.length !== incoming.items.length ||
      incoming.items.some((item, index) => {
        const stated = recorded.items[index];
        return stated?.partId !== item.partId || stated.expectedM2 !== item.expectedM2 ||
          stated.postedM2 !== item.postedM2 || stated.source !== item.source;
      }))
    throw new Error('报告列示的本幢转入与复算结果不一致。');
  const items = incoming.items.filter(item => item.expectedM2 > 0);
  const scopes = new Map(transfer.scopes.map(scope => [scope?.partId, scope]));
  if (scopes.size !== transfer.scopes.length || scopes.size !== items.length ||
      items.some(item => commonIds.has(item.partId)))
    throw new Error('转入部位须逐项确认受益户，且不得与本幢已采用共有分项重复。');

  const totals = new Map<string, bigint>();
  const adoptedUnits = new Map(units.map(unit => [unit.id, unit.adopted]));
  const parts = items.map(item => {
    const scope = scopes.get(item.partId);
    if (!scope || !nonempty(scope.source) || !Array.isArray(scope.beneficiaryUnitIds) || !scope.beneficiaryUnitIds.length ||
        new Set(scope.beneficiaryUnitIds).size !== scope.beneficiaryUnitIds.length ||
        scope.beneficiaryUnitIds.some(id => !nonempty(id) || (adoptedUnits.get(id) ?? 0n) <= 0n))
      throw new Error(`转入部位 ${item.partId} 缺少有效且唯一的本幢受益户及来源。`);
    const { denominator, shares } = distributeParcelCents(cents([item.expectedM2]),
      scope.beneficiaryUnitIds.map(id => ({ id, weight: adoptedUnits.get(id)! })));
    return { partId: item.partId, incomingM2: item.expectedM2, source: scope.source, postingSource: item.source,
      denominatorM2: squareMetres(denominator), units: shares.map(({ id, share }) => {
        totals.set(id, (totals.get(id) ?? 0n) + share);
        return { unitId: id, areaM2: squareMetres(share) };
      }) };
  });
  const distributed = squareMetres([...totals.values()].reduce((sum, share) => sum + share, 0n));
  return { totals, details: { incomingM2: incoming.incomingM2, distributedM2: distributed,
    differenceM2: squareMetres(cents([distributed, -incoming.incomingM2])), parts, reviewSource: transfer.review.source } };
}
