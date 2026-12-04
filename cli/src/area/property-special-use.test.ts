import { describe, expect, it } from 'vitest';
import { inspectPropertySpecialUseLedger, type PropertySpecialUseLedger } from './property-special-use.js';

const selected: PropertySpecialUseLedger = { version: 1, parcelId: 'P1', buildingId: 'B5', source: '合成分类', coverage: 'selected',
  publishedTotals: { undergroundM2: 100, source: '独立地下总量' },
  items: [{ id: 'garage', label: '车库', location: 'underground', floorRef: '地下2层', role: 'separately-reported',
    areaM2: 75, source: '实测明细' }] };

describe('地下及特殊用途面积台账', () => {
  it('保留选列范围并仅在声明覆盖时核对对应总量', () => {
    expect(inspectPropertySpecialUseLedger(selected)).toMatchObject({
      status: 'recorded', undergroundListedM2: 75, totals: [{ comparable: false }, { comparable: false, publishedM2: 100 }],
    });
    expect(inspectPropertySpecialUseLedger({ ...selected, coverage: 'underground' })).toMatchObject({
      status: 'pending', totals: [{ comparable: false }, { comparable: true, differenceM2: -25 }],
    });
  });

  it('拒绝重复采用分项及跨宗地绑定，单列成果须先复核分类', () => {
    const item = { ...selected.items[0], partId: 'deduction' };
    const ledger = { ...selected, items: [item, { ...item, id: 'other' }] };
    expect(inspectPropertySpecialUseLedger(ledger)).toMatchObject({
      status: 'pending', diagnostics: [{ field: 'specialUseLedger.items[1]' }],
    });
    const bindings = { parcelId: 'P1', buildingId: 'B5', grossM2: 75,
      parts: [{ id: 'deduction', role: 'independent-use' as const, areaM2: 75 }] };
    expect(inspectPropertySpecialUseLedger({ ...selected, items: [item] }, bindings)).toMatchObject({
      status: 'pending', diagnostics: [{ field: 'specialUseLedger.items[0]' }],
    });
    expect(inspectPropertySpecialUseLedger(selected, { ...bindings, parcelId: 'P2' })).toMatchObject({
      status: 'pending', allocationLinked: false, diagnostics: [{ field: 'specialUseLedger' }],
    });
  });
});
