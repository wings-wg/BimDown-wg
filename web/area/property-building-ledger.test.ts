import { describe, expect, it } from 'vitest';
import { inspectPropertyModelEvidence } from './core/property-model-evidence.js';
import type { ProjectAreaConfig } from './core/project-input.js';
import { createBoundaryRecord, makeBoundaryScope, readBoundaryReview, storeBoundaryRecord } from './property-boundary-review.js';
import { adoptPropertyBuildingLedger, reconcilePropertyBuilding } from './property-building-ledger.js';
import { reviewPropertyRoomUse, type PropertyRoomUseInput } from './property-room-use.js';
import { executeShanghaiPropertyArea, readShanghaiDraftGross, SHANGHAI_LOCAL_PROFILE, SHANGHAI_PROFILE,
  SHANGHAI_ENTRANCE_PROFILE, SHANGHAI_TIERED_PROFILE, type ShanghaiPropertyPlan } from './core/shanghai-property.js';

const config: ProjectAreaConfig = {
  version: 1, confirmed: false, ruleSource: '合成算例', groups: [],
  nodes: [{ id: '101', type: 'unit', building: 'B1' }, { id: '201', type: 'unit', building: 'B1' },
    { id: 'B2-201', type: 'unit', building: 'B2' }],
  selections: [['lv-1', 'room', '101'], ['lv-2', 'room', '201'], ['lv-2', 'other', 'B2-201']]
    .map(([level, elementId, owner]) => ({ id: `${level}/${elementId}`, level, table: 'space', elementId,
      kind: 'usable', owner, factor: 1, source: '归户复核' })),
};
const input = { building: 'B1', levelIds: ['lv-1', 'lv-2'], scopeConfirmed: true,
  gross: { areaM2: 64, source: ' 独立量测报告 ' } };

const draft: ShanghaiPropertyPlan = {
  version: 1, profile: SHANGHAI_PROFILE, modelRevision: 'sample-1',
  building: { id: 'B1', parcelId: 'P1', scope: 'whole-residential-building', source: '合成栋界和宗地' },
  business: { type: 'new-survey', measuredOn: '2026-01-01', source: '合成新测算' },
  review: { confirmed: true, source: '旧复核记录' },
  gross: { id: 'gross', basis: 'building-perimeter', areaM2: 64, source: '独立依据' },
  units: [], common: { scope: 'whole-building', source: '', beneficiaryUnitIds: [], parts: [] }, deductions: [],
};

async function fixture(secondElevation = 3000, wholeBuilding = false, localResidential = false) {
  const projectConfig: ProjectAreaConfig = localResidential ? { ...config,
    nodes: config.nodes.map(node => node.id === 'B2-201' ? { ...node, id: '202', building: 'B1' } : node),
    selections: config.selections.map(item => item.owner === 'B2-201' ? { ...item, owner: '202' } : item),
  } : config;
  const files = new Map([
    ['project_metadata.json', JSON.stringify({ format_version: 2, units: 'mm', engineering_revision: 'sample-1' })],
    ['global/level.csv', `id,name,elevation\nlv-1,F1,0\nlv-2,F2,${secondElevation}`],
  ]);
  const floors = [
    { id: 'lv-1', rooms: [['room', 20], ['common', 5], ['deduction', 2]] as const },
    { id: 'lv-2', rooms: [['room', 30], ['common', 3], ['deduction', 4], ['other', 7]] as const },
  ];
  for (const { id, rooms } of floors) {
    files.set(`${id}/space.csv`, 'id,name\n' + rooms.map(([room]) => `${room},${room}`).join('\n'));
    files.set(`${id}/space.geojson`, JSON.stringify({
      type: 'FeatureCollection', features: rooms.map(([room, width], index) => {
        const x = index * 50000, right = x + width * 1000;
        return { type: 'Feature', properties: { id: room, boundary_basis: 'wall-centerline' },
          geometry: { type: 'Polygon', coordinates: [[[x, 0], [right, 0], [right, 1000], [x, 1000], [x, 0]]] } };
      }),
    }));
  }
  const evidence = await inspectPropertyModelEvidence(path => files.get(path));
  let file = readBoundaryReview(null);
  for (const level of evidence.levels) {
    const scope = await makeBoundaryScope(evidence, level, projectConfig);
    const first = level.id === 'lv-1';
    for (const room of scope.rooms.filter(room => localResidential || room.id !== 'other')) {
      const boundary = createBoundaryRecord(scope, file, room.id, 'keep', '边界复核', '');
      const kind = room.id === 'room' || room.id === 'other' ? 'private' : room.id === 'common' ? 'allocatable'
        : first ? 'independent-use' : 'non-allocatable';
      const use: PropertyRoomUseInput = { kind, building: 'B1', source: '用途复核',
        scope: kind !== 'allocatable' ? 'none' : first || wholeBuilding ? 'whole-building' : 'selected-units',
        recipients: kind === 'allocatable' && !first && !wholeBuilding ? localResidential ? ['101', '201'] : ['201'] : [] };
      file = storeBoundaryRecord(file, reviewPropertyRoomUse(boundary, projectConfig, use));
    }
  }
  return { evidence, files, projectConfig, file: readBoundaryReview(JSON.stringify(file)) };
}

describe('candidate building register', () => {
  it('reconciles two floors with reused short IDs, converted units and both deduction kinds', async () => {
    const { evidence, file } = await fixture();
    const result = await reconcilePropertyBuilding(evidence, file, config, input);
    expect(result.status).toBe('balanced');
    expect(result.issues).toEqual([]);
    expect(result.gross).toEqual({ areaM2: 64, source: '独立量测报告' });
    expect(result.unitAreas).toEqual([{ id: '101', areaM2: 20 }, { id: '201', areaM2: 30 }]);
    expect(result.totals).toEqual({ privateM2: 50, nonAllocatableM2: 4, independentUseM2: 2, commonM2: 8, selectedUnitCommonM2: 3 });
    expect(result.comparison).toEqual({ rawResidualM2: 8, residualM2: 8, commonM2: 8, differenceM2: 0 });
    expect(result.hasSelectedUnitCommon).toBe(true);
    expect(result.rows).toHaveLength(6);
    expect(result.rows.find(row => row.level === 'lv-2' && row.roomId === 'common')?.review.propertyUse.recipients).toEqual(['201']);
  });

  it('compares at 0.01 m² after summing and blocks negative or unequal residuals', async () => {
    const { evidence, file } = await fixture();
    const run = (areaM2: number) => reconcilePropertyBuilding(evidence, file, config, { ...input, gross: { ...input.gross, areaM2 } });
    expect((await run(64.004)).status).toBe('balanced');
    expect(await run(64.005)).toMatchObject({ status: 'conflict', comparison: { differenceM2: 0.01 } });
    expect(await run(55)).toMatchObject({ status: 'conflict', comparison: { differenceM2: -9 } });
  });

  it('keeps partial totals and reports missing evidence and omitted floors with their addresses', async () => {
    const { evidence, file } = await fixture();
    file.records = file.records.filter(record => record.roomId !== 'common');
    const result = await reconcilePropertyBuilding(evidence, file, config, {
      ...input, levelIds: ['lv-1'], scopeConfirmed: false, gross: { areaM2: 64, source: '  ' },
    });
    expect(result.status).toBe('pending');
    expect(result.comparison).toBeNull();
    expect(result.totals).toMatchObject({ privateM2: 20, commonM2: null, nonAllocatableM2: null });
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'unconfirmed-level-scope' }),
      expect.objectContaining({ code: 'missing-independent-gross' }),
      expect.objectContaining({ code: 'omitted-building-level', level: 'lv-2' }),
      expect.objectContaining({ code: 'unreviewed-room', level: 'lv-1', roomId: 'common' }),
      expect.objectContaining({ code: 'missing-private-parts', message: expect.stringContaining('201') }),
    ]));
  });

  it('rejects duplicate floor datums, invalidated rosters, and duplicate room assignments', async () => {
    const { evidence, file } = await fixture(0);
    const revised = { ...config, nodes: [...config.nodes, { id: '102', type: 'unit' as const, building: 'B1' }],
      selections: [...config.selections, config.selections[0]] };
    const result = await reconcilePropertyBuilding(evidence, file, revised, input);
    expect(result.status).toBe('pending');
    expect(result.rows).toEqual([]);
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'ambiguous-level-datum', level: 'lv-1' }),
      expect.objectContaining({ code: 'duplicate-assignment', level: 'lv-1', roomId: 'room' }),
      expect.objectContaining({ code: 'unreviewed-room', level: 'lv-2', roomId: 'common' }),
    ]));
  });

  it('withholds reconciliation when imported room reviews count the same geometry twice', async () => {
    const { evidence, file } = await fixture();
    const firstFloor = file.records.filter(record => record.level === 'lv-1');
    const common = firstFloor.find(record => record.roomId === 'common')!;
    common.reviewed = firstFloor.find(record => record.roomId === 'room')!.reviewed;
    const result = await reconcilePropertyBuilding(evidence, readBoundaryReview(JSON.stringify(file)), config, input);
    expect(result.status).toBe('pending');
    expect(result.comparison).toBeNull();
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'overlapping-reviewed-rooms', level: 'lv-1', roomId: 'common' }));
  });

  it('adopts a balanced whole-building ledger with both deductions and recalculates measured outlines', async () => {
    const { evidence, file, files } = await fixture(3000, true);
    const ledger = await reconcilePropertyBuilding(evidence, file, config, input);
    const plan = adoptPropertyBuildingLedger(draft, ledger, '本幢中心线、扣除及受益范围复核', false);
    expect(plan.review).toEqual({ confirmed: false, source: '' });
    expect(plan.units[1].parts[0]).toMatchObject({ basis: 'unit-wall-centerline', reviewedBoundary: {
      level: 'lv-2', id: 'room', unit: 'm', source: { path: 'lv-2/space.geojson', boundaryReview: '边界复核', useReview: '用途复核' },
    } });
    expect(plan.deductions.map(part => part.kind)).toEqual(['independent-use', 'non-allocatable']);
    const read = (path: string) => files.get(path);
    expect(await executeShanghaiPropertyArea(read, JSON.stringify(plan))).toMatchObject({ status: 'input-incomplete', diagnostics: [{ field: 'review' }] });
    plan.review = { confirmed: true, source: '最终复核' };
    expect(await executeShanghaiPropertyArea(read, JSON.stringify(plan))).toMatchObject({
      status: 'success', reconciliation: { shared: 8, adoptedDeductions: 6, denominator: 50 },
      units: [{ internalArea: 20, sharedArea: 3.2, totalArea: 23.2 }, { internalArea: 30, sharedArea: 4.8, totalArea: 34.8 }],
    });
  });

  it('reopens a saved survey comparison when the ledger replaces the measured parts', async () => {
    const { evidence, file } = await fixture(3000, true);
    const ledger = await reconcilePropertyBuilding(evidence, file, config, input);
    const scopeReview = { confirmed: true, source: '确认测算范围' };
    const plan: ShanghaiPropertyPlan = { ...draft, surveyChecks: [{
      id: 'survey', target: { kind: 'unit-total', id: '101' }, review: scopeReview,
      basis: { areaM2: 23.2, source: '复核基准' },
      reference: { id: 'one', areaM2: 23.2, source: '原测' },
      remeasurement: { id: 'two', areaM2: 23.21, source: '复测' },
    }] };
    const adopted = adoptPropertyBuildingLedger(plan, ledger, '采用范围依据', false);
    expect(adopted.surveyChecks?.[0].review).toEqual({ ...scopeReview, confirmed: false });
    expect(plan.surveyChecks?.[0].review.confirmed).toBe(true);
  });

  it('preserves the reviewed Revit gross revision and checks the complete natural-floor scope', async () => {
    const { evidence, file, files } = await fixture(3000, true);
    const areas = [{ levelId: 'lv-1', id: 'area', modelAreaM2: 27 }, { levelId: 'lv-2', id: 'area', modelAreaM2: 37 }];
    files.set('revit_area_plans.json', JSON.stringify({ version: 1, frame: 'revit-host-internal-xy', unit: 'm',
      modelRevision: draft.modelRevision, source: 'Revit test', areas: areas.map(({ levelId, id, modelAreaM2 }) =>
        ({ levelId, id, modelAreaM2, schemeId: 'scheme', grossScheme: true, sampling: 'linear', diagnostics: [],
          ringsM: [[[0, 0], [modelAreaM2, 0], [modelAreaM2, 1], [0, 1], [0, 0]]] })) }));
    const plan: ShanghaiPropertyPlan = { ...draft, gross: { id: 'gross', basis: 'building-perimeter', source: '幢总量复核',
      revitAreaPlan: { schemeId: 'scheme', areas: areas.map(({ levelId, id }) => ({ levelId, id })) } } };
    const read = (path: string) => files.get(path);
    const gross = await readShanghaiDraftGross(read, plan);
    const ledger = await reconcilePropertyBuilding(evidence, file, config,
      { ...input, gross: { source: gross.source, areaM2: gross.rawArea } });
    const adopted = adoptPropertyBuildingLedger(plan, ledger, '采用和受益依据', true);
    expect(adopted.gross).toEqual(plan.gross);
    adopted.review = { confirmed: true, source: '最终复核' };
    expect(await executeShanghaiPropertyArea(read, JSON.stringify(adopted))).toMatchObject({
      status: 'success', gross: { rawArea: 64, areaPlan: { parts: [{ levelId: 'lv-1' }, { levelId: 'lv-2' }] } },
    });
    if ('revitAreaPlan' in adopted.gross) adopted.gross.revitAreaPlan.areas.pop();
    expect(await executeShanghaiPropertyArea(read, JSON.stringify(adopted))).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'gross.revitAreaPlan', message: expect.stringContaining('自然层') }],
    });
  });

  it('prevents replacing the draft for selected-beneficiary, adjusted-boundary and stale ledgers', async () => {
    const partial = await fixture();
    const partialLedger = await reconcilePropertyBuilding(partial.evidence, partial.file, config, input);
    expect(() => adoptPropertyBuildingLedger(draft, partialLedger, '采用依据', false)).toThrow('部分户共有');
    const current = await fixture(3000, true);
    const ledger = await reconcilePropertyBuilding(current.evidence, current.file, config, input);
    expect(() => adoptPropertyBuildingLedger({ ...draft, modelRevision: 'old' }, ledger, '采用依据', false)).toThrow('导出版本');
    const adjusted = current.file.records.find(item => item.level === 'lv-1' && item.roomId === 'room')!;
    adjusted.decision = 'adjust';
    const adjustedLedger = await reconcilePropertyBuilding(current.evidence, current.file, config, input);
    expect(adjustedLedger.status).toBe('balanced');
    expect(() => adoptPropertyBuildingLedger(draft, adjustedLedger, '采用依据', false)).toThrow('中心线口径');
  });

  it.each([SHANGHAI_TIERED_PROFILE, SHANGHAI_ENTRANCE_PROFILE] as const)('reviews partial beneficiaries carried from the ledger for %s', async profile => {
    const { evidence, file, files } = await fixture();
    const ledger = await reconcilePropertyBuilding(evidence, file, config, input);
    const byEntrance = profile === SHANGHAI_ENTRANCE_PROFILE;
    const plan = adoptPropertyBuildingLedger({ ...draft, profile, building: {
      ...draft.building, scope: byEntrance ? 'whole-residential-building' : 'whole-single-use-nonresidential-building',
    } }, ledger, '已复核全幢范围', false);
    expect(plan.common.groups).toMatchObject([
      { id: 'whole-building', tier: 'whole-building', beneficiaryUnitIds: ['101', '201'], partIds: ['room:["lv-1","common"]'] },
      { id: 'partial-1', tier: null, parentId: null, source: '', beneficiaryUnitIds: ['201'], partIds: ['room:["lv-2","common"]'] },
    ]);
    plan.review = { confirmed: true, source: '最终复核' };
    const run = () => executeShanghaiPropertyArea(path => files.get(path), JSON.stringify(plan));
    if (byEntrance) {
      expect(await run()).toMatchObject({ status: 'input-incomplete', diagnostics: [{ field: 'building.entranceRosterSource' }] });
      plan.building.entranceRosterSource = '门栋名册复核';
      plan.units.forEach(unit => { unit.entranceId = unit.id === '101' ? 'A' : 'B'; });
    }
    expect(await run()).toMatchObject({ status: 'input-incomplete', diagnostics: [{ field: 'partial-1', kind: 'needs-review' }] });
    Object.assign(plan.common.groups![1], { tier: byEntrance ? 'entrance' : 'local', parentId: 'whole-building', source: '共有部位复核',
      ...(byEntrance && { entranceId: 'B' }) });
    expect(await run()).toMatchObject({
      status: 'success', reconciliation: { shared: 8, distributed: 8 },
      units: [{ id: '101', sharedArea: 1.89 }, { id: '201', sharedArea: 6.11 }],
    });
  });

  it('carries a non-suite local room from the ledger and requires all local and whole-building confirmations', async () => {
    const { evidence, file, files, projectConfig } = await fixture(3000, false, true);
    const ledger = await reconcilePropertyBuilding(evidence, file, projectConfig,
      { ...input, gross: { areaM2: 71, source: '独立量测报告' } });
    expect(ledger.status).toBe('balanced');
    const plan = adoptPropertyBuildingLedger({ ...draft, profile: SHANGHAI_LOCAL_PROFILE,
      building: { ...draft.building, scope: 'whole-non-suite-residential-building' } }, ledger, '采用分项依据', false);
    const review = plan.common.localEqual!;
    expect(review).toMatchObject({ householdBasis: null, wholeBuildingBasis: null,
      wholeBuildingPartIds: ['room:["lv-1","common"]'],
      groups: [{ spaceKind: null, source: '', beneficiaryUnitIds: ['101', '201'], partIds: ['room:["lv-2","common"]'] }],
    });
    plan.review = { confirmed: true, source: '最终复核' };
    const run = () => executeShanghaiPropertyArea(path => files.get(path), JSON.stringify(plan));
    expect(await run()).toMatchObject({ status: 'input-incomplete', diagnostics: [{ field: 'common.localEqual' }] });
    review.householdBasis = 'one-household-per-unit';
    review.householdSource = '核对户数证明';
    review.groups[0].spaceKind = 'kitchen';
    review.groups[0].source = '共用协议';
    expect(await run()).toMatchObject({ status: 'input-incomplete', diagnostics: [{ field: 'common.localEqual' }] });
    review.wholeBuildingBasis = 'unit-internal';
    review.wholeBuildingSource = '全幢共有复核';
    expect(await run()).toMatchObject({
      status: 'success', reconciliation: { shared: 8, distributed: 7.99, reportRoundingDifference: -0.01 },
      localEqualPools: [{ householdCount: 2, rawSharePerHouseholdM2: 1.5 }],
      units: [{ id: '101', sharedArea: 3.25 }, { id: '201', sharedArea: 4.13 }, { id: '202', sharedArea: 0.61 }],
    });
  });
});
