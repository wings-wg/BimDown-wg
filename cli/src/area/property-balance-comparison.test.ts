import { describe, expect, it } from 'vitest';
import { comparePropertyBalances } from './property-balance-comparison.js';

const gross = { id: 'gross', kind: 'gross', rawM2: 50, source: '幢总量' };
const unit = { id: 'unit', kind: 'unit', unitId: 'A/1', rawM2: 40, source: '套内量测' };
const common = { id: 'common', kind: 'common', rawM2: 9.93, source: '共有台账' };
const baseline = { parcelId: 'P', buildingId: 'B', modelRevision: 'V1', items: [gross, unit, common],
  rawDifferenceM2: 0.07, displayedDifferenceM2: 0.07, adoptedDifferenceM2: 0.07 };

describe('共有台账差额比较', () => {
  it('定位原值改动和仅来源变更，保留不同取位口径', () => {
    const after = { ...baseline, items: [gross, { ...unit, source: '套内复核' }, { ...common, rawM2: 10.004 }],
      rawDifferenceM2: -0.004, displayedDifferenceM2: 0, adoptedDifferenceM2: 0 };
    expect(comparePropertyBalances(baseline, { modelRevision: 'V2', commonBalanceEvidence: after })).toMatchObject({
      beforeRevision: 'V1', afterRevision: 'V2', rawDifference: { changeM2: -0.074 }, displayedDifference: { changeM2: -0.07 },
      changes: [{ id: 'unit', rawDifferenceImpactM2: 0 }, { id: 'common', rawDifferenceImpactM2: -0.074 }],
    });
  });
  it('按照测算符号比较新增、移除及跨范围错误', () => {
    const after = { ...baseline, items: [gross, unit, { ...common, id: 'different-part' }] };
    expect(comparePropertyBalances(baseline, after).changes).toMatchObject([
      { change: 'removed', rawDifferenceImpactM2: 9.93 }, { change: 'added', rawDifferenceImpactM2: -9.93 },
    ]);
    expect(() => comparePropertyBalances(baseline, { ...after, parcelId: 'other' })).toThrow('同一宗地');
    expect(() => comparePropertyBalances(baseline, { ...after, rawDifferenceM2: 0 })).toThrow('合计不一致');
  });
});
