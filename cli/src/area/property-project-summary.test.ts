import { describe, expect, it } from 'vitest';
import { reconcilePropertyProject, type PropertyProjectSummary } from './property-project-summary.js';

const source = '独立合成成果';
const sample: PropertyProjectSummary = {
  version: 1, parcelId: 'P', source, buildingIds: ['A', 'B'],
  published: { source, grossM2: 200, aboveGroundM2: 120, undergroundM2: 80 },
  buildings: [
    { buildingId: 'A', source, grossM2: 120, aboveGroundM2: 120, undergroundM2: 0 },
    { buildingId: 'B', source, grossM2: 80, undergroundM2: 80, aboveGroundM2: 0 },
  ],
};

describe('项目面积汇总', () => {
  it('区分明确的零值与缺项，并按口径分别比较', () => {
    expect(reconcilePropertyProject(sample)).toMatchObject({ status: 'matched',
      totals: [{ differenceM2: 0 }, { differenceM2: 0 }, { differenceM2: 0 }] });
    const partial = structuredClone(sample);
    delete partial.buildings[0].undergroundM2;
    expect(reconcilePropertyProject(partial)).toMatchObject({ status: 'pending', totals: [
      { status: 'matched' }, { status: 'matched' }, { status: 'pending', missingBuildingIds: ['A'] },
    ] });
    delete partial.buildings[1].undergroundM2;
    expect(reconcilePropertyProject(partial).totals[2].listedM2).toBeUndefined();
    expect(reconcilePropertyProject({ ...sample, published: { source, grossM2: 200.01 } })).toMatchObject({
      status: 'differences', totals: [{ differenceM2: -0.01 }, { status: 'unreferenced' }, { status: 'unreferenced' }],
    });
  });

  it('拦截重复幢和跨宗地台账，选列地下部位保留独立来源', () => {
    const input = structuredClone(sample);
    input.buildings.push(input.buildings[0]);
    expect(reconcilePropertyProject(input)).toMatchObject({ status: 'pending', diagnostics: [{ field: 'buildings[2]' }] });
    input.buildings.pop();
    const ledger = input.buildings[1].specialUseLedger = {
      version: 1, parcelId: 'P', buildingId: 'B', source, coverage: 'selected',
      items: [{ id: 'garage', label: '车库', floorRef: '地下1层', location: 'underground',
        role: 'separately-reported', areaM2: 70, source }],
    };
    expect(reconcilePropertyProject(input)).toMatchObject({ status: 'matched',
      buildings: [{}, { ledgerReport: { undergroundListedM2: 70, coverage: 'selected' } }] });
    ledger.parcelId = 'other';
    expect(reconcilePropertyProject(input)).toMatchObject({ status: 'pending',
      diagnostics: [{ field: 'buildings[1].specialUseLedger' }] });
  });
});
