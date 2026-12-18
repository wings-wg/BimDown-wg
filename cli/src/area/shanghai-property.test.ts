import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { executeShanghaiPropertyArea, inspectShanghaiDraftSurvey, inspectShanghaiPropertyArea, SHANGHAI_LOCAL_PROFILE, SHANGHAI_TIERED_PROFILE,
  type ShanghaiPropertyPlan } from './shanghai-property.js';
import { calculateShanghaiPropertyProject } from './project.js';
import { calculateAreas } from './index.js';
import { measurePropertyBoundaryLengths } from './property-boundary-lengths.js';
import { renderPropertySurveyDraft } from './property-survey-draft.js';

const dir = fileURLToPath(new URL('../../../sample_data/shanghai-property-example/', import.meta.url));
const files = () => new Map(['project_metadata.json', 'property_area.json', 'lv-1/property_boundary.geojson']
  .map(path => [path, readFileSync(join(dir, path), 'utf8')]));
const parse = (data: Map<string, string>): ShanghaiPropertyPlan => JSON.parse(data.get('property_area.json')!);
const run = (data: Map<string, string>, input?: object, reviewed = true) =>
  executeShanghaiPropertyArea(path => data.get(path), input && JSON.stringify(input), reviewed);

function areaPlanFixture() {
  const data = files();
  const input = parse(data);
  const rect = (x: number, y: number, w: number, h: number) =>
    [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
  const area = (levelId: string, modelAreaM2: number, ringsM: number[][][]) => ({
    levelId, id: 'area', grossScheme: true, schemeId: 'gross-scheme', modelAreaM2, ringsM, sampling: 'linear', diagnostics: [],
  });
  const inventory = { version: 1, modelRevision: input.modelRevision, unit: 'm', frame: 'revit-host-internal-xy',
    source: 'Revit Area.GetBoundarySegments', areas: [
      area('lv-1', 140, [rect(0, 0, 20, 8), rect(2, 1, 4, 5)]),
      area('lv-2', 120, [rect(0, 0, 12, 10)]),
    ],
  };
  const selection = { schemeId: 'gross-scheme', areas: inventory.areas.map(({ id, levelId }) => ({ id, levelId })) };
  input.gross = { id: 'gross', basis: 'building-perimeter', source: '合成自然层及外围复核', revitAreaPlan: selection };
  data.set('global/level.csv', 'id,elevation\nlv-1,0\nlv-2,3');
  data.set('revit_area_plans.json', JSON.stringify(inventory));
  return { data, input, inventory, selection };
}

function tieredFixture() {
  const data = files();
  const plan = parse(data);
  const source = '合成范围复核';
  plan.profile = SHANGHAI_TIERED_PROFILE;
  plan.building.scope = 'whole-single-use-nonresidential-building';
  plan.gross = { id: 'gross', basis: 'building-perimeter', source, areaM2: 273 };
  plan.units = [['A', 60], ['B', 40], ['C', 100]].map(([id, value]) => ({
    id: String(id), ownershipSource: source,
    parts: [{ id: `unit-${id}`, source, basis: 'unit-wall-centerline', areaM2: Number(value) }],
  }));
  plan.common = { source, scope: 'tiered', beneficiaryUnitIds: ['A', 'B', 'C'], parts: [
    { id: 'p-local', source, basis: 'common-wall-centerline', areaM2: 10 },
    { id: 'p-floor', source, basis: 'common-wall-centerline', areaM2: 20 },
    { id: 'p-root', source, basis: 'common-wall-centerline', areaM2: 23 },
  ], groups: [
    { id: 'building', tier: 'whole-building', parentId: null, source, beneficiaryUnitIds: ['A', 'B', 'C'], partIds: ['p-root'] },
    { id: 'inner', tier: 'local', parentId: 'floor', source, beneficiaryUnitIds: ['A'], partIds: ['p-local'] },
    { id: 'floor', tier: 'within-floor', parentId: 'building', source, beneficiaryUnitIds: ['A', 'B'], partIds: ['p-floor'] },
  ] };
  return { data, plan };
}

function entranceFixture() {
  const folder = new URL('../../../sample_data/shanghai-property-entrance-example/', import.meta.url);
  const data = new Map(['project_metadata.json', 'property_area.json']
    .map(path => [path, readFileSync(new URL(path, folder), 'utf8')]));
  return { data, plan: parse(data) };
}

describe('成套住宅门栋分摊', () => {
  it('在调查报告草稿中列明分户成果，证据冲突时改为补证事项', async () => {
    const { data, plan } = entranceFixture();
    const projectName = '<script>alert(1)</script>';
    const draft = renderPropertySurveyDraft(await run(data, plan), projectName);
    expect(draft).toContain('房屋分套建筑面积成果表');
    expect(draft).toContain('A/201');
    expect(draft).toContain('79.20');
    expect(draft).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(draft).not.toContain('<script>');

    plan.gross = { id: 'gross', basis: 'building-perimeter', source: '合成复核', areaM2: 260.07 };
    const incomplete = renderPropertySurveyDraft(await run(data, plan));
    expect(incomplete).toContain('分套建筑面积待复算');
    expect(incomplete).toContain('差额减台账为 0.07 m²');
    expect(incomplete).not.toContain('79.20');
  });

  it('核对服务对象来源名册并定位同室号的跨门栋差异', async () => {
    const { data, plan } = entranceFixture();
    const group = plan.common.groups![1];
    group.serviceScopeReview = { buildingId: plan.building.id, modelRevision: plan.modelRevision,
      reference: group.serviceScopeRef!, source: '合成测绘分户名册', beneficiaryUnitIds: ['A/202', 'A/201'] };
    expect(await run(data, plan)).toMatchObject({ status: 'success', reconciliation: { distributed: 53 },
      serviceScopeVerification: { status: 'matched' } });
    group.serviceScopeReview.beneficiaryUnitIds[1] = 'B/201';
    expect(await inspectShanghaiPropertyArea(path => data.get(path), JSON.stringify(plan))).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'entrance-a' }],
      serviceScopeVerification: { rows: [{ missingUnitIds: ['B/201'], unexpectedUnitIds: ['A/201'] }] },
    });
    group.serviceScopeReview.beneficiaryUnitIds[1] = 'A/201';
    group.serviceScopeReview.modelRevision = 'old';
    expect(await run(data, plan)).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'entrance-a', message: expect.stringContaining('模型版本') }],
    });
  });

  it('按物理幢及模型楼层关联共有分项，差额和过期版本进入待核', async () => {
    const { data, plan } = entranceFixture();
    data.set('global/level.csv', 'id,elevation\nlv-1,0\nlv-2,3');
    plan.commonFloorCoverage = {
      kind: 'property-floor-coverage', version: 1, buildingId: plan.building.id, modelRevision: plan.modelRevision,
      source: '合成复核', floors: [{ id: 'lv-1', label: '1层' }, { id: 'lv-2', label: '2层' }],
      rows: [{ id: 'doc-line', source: '合成共有表', floorExpression: '1-2层', publishedCount: 2,
        areaPerFloorM2: 10, commonPartId: 'pool-a' }],
    };
    expect(await run(data, plan)).toMatchObject({ status: 'success', reconciliation: { distributed: 53 },
      commonFloorReconciliation: { status: 'matched', rows: [{ commonPartM2: 20, differenceM2: 0 }] } });
    const row = plan.commonFloorCoverage.rows[0];
    row.areaPerFloorM2 = 10.01;
    expect(await inspectShanghaiPropertyArea(path => data.get(path), JSON.stringify(plan))).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'pool-a' }],
      commonFloorReconciliation: { rows: [{ differenceM2: 0.02 }] },
    });
    row.areaPerFloorM2 = 10;
    data.set('global/level.csv', 'id,elevation\nlv-1,0\nlv-2,0');
    expect(await run(data, plan)).toMatchObject({ status: 'input-incomplete',
      diagnostics: [{ field: 'pool-a', message: expect.stringContaining('标高重复') }] });
    data.set('global/level.csv', 'id,elevation\nlv-1,0');
    expect(await run(data, plan)).toMatchObject({ status: 'input-incomplete',
      diagnostics: [{ field: 'pool-a', message: expect.stringContaining('lv-2') }] });
    plan.commonFloorCoverage.modelRevision = 'old';
    expect(await run(data, plan)).toMatchObject({ status: 'input-incomplete', diagnostics: [{ field: 'commonFloorCoverage' }] });
  });

  it('按同幢门栋分别计费并将下级共有纳入全幢分母', async () => {
    const { data, plan } = entranceFixture();
    expect(await inspectShanghaiPropertyArea(path => data.get(path), JSON.stringify(plan))).toMatchObject({
      status: 'ready-for-review', tierCount: 3,
    });
    const report = await run(data, plan);
    expect(report.status).toBe('success');
    if (report.status !== 'success') return;
    expect(report.tieredPools).toMatchObject([
      { id: 'entrance-a', serviceScopeRef: '35:A/*/*', denominatorM2: 100 },
      { id: 'entrance-b', denominatorM2: 100 },
      { id: 'root', lowerCommonM2: 30, denominatorM2: 230 },
    ]);
    expect(report.units.map(unit => [unit.id, unit.entranceId, unit.sharedArea, unit.allocation?.coefficient])).toEqual([
      ['A/201', 'A', 19.2, 0.32], ['A/202', 'A', 12.8, 0.32], ['B/201', 'B', 4.2, 0.21], ['B/202', 'B', 16.8, 0.21],
    ]);
    expect(report.reconciliation).toMatchObject({ adoptedGross: 260, adoptedDeductions: 7, shared: 53,
      distributed: 53, ledgerRoundingDifference: 0, reportRoundingDifference: 0 });
  });

  it('拒绝门栋资料缺失、同室号串门栋和错用非住宅层级', async () => {
    const { data, plan } = entranceFixture();
    delete plan.building.entranceRosterSource;
    expect(await run(data, plan)).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'building.entranceRosterSource', kind: 'needs-review' }],
    });
    plan.building.entranceRosterSource = '复核户名册';
    plan.common.groups![1].beneficiaryUnitIds[0] = 'B/201';
    expect(await run(data, plan)).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'entrance-a', kind: 'conflict' }],
    });
    plan.common.groups![1].beneficiaryUnitIds[0] = 'A/201';
    plan.common.groups![1].tier = 'function-zone';
    expect(await run(data, plan)).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'entrance-a' }],
    });
  });

  it('列出幢总量差额与共有台账的差值，保留待核状态', async () => {
    const { data, plan } = entranceFixture();
    plan.gross = { id: 'gross', basis: 'building-perimeter', source: '合成复核', areaM2: 260.07 };
    expect(await run(data, plan)).toMatchObject({ status: 'input-incomplete', commonBalanceEvidence: {
      rawDifferenceM2: 0.07, displayedDifferenceM2: 0.07, adoptedDifferenceM2: 0.07,
      totals: [{ label: 'gross', rawM2: 260.07 }, { label: 'units', rawM2: 200 }, { label: 'deductions', rawM2: 7 },
        { label: 'balance', rawM2: 53.07 }, { label: 'common', rawM2: 53 }],
    }, diagnostics: [{
      field: 'common', kind: 'conflict', message: expect.stringContaining('差额减台账为 0.07 m²'),
    }] });
  });

  it('区分原值差与各合计取位后的差值', async () => {
    const { data, plan } = entranceFixture();
    const common = plan.common.parts[0];
    plan.common.parts[0] = { id: common.id, source: common.source, basis: common.basis, areaM2: 20.004 };
    expect(await inspectShanghaiPropertyArea(path => data.get(path), JSON.stringify(plan))).toMatchObject({
      status: 'ready-for-review', commonBalanceEvidence: {
        rawDifferenceM2: -0.004, displayedDifferenceM2: 0, adoptedDifferenceM2: 0,
        items: expect.arrayContaining([expect.objectContaining({ id: 'pool-a', rawM2: 20.004 })]),
      },
    });
  });

  it('对照公布值并在分摊被阻断时保留表内与台账差异', async () => {
    const { data, plan } = entranceFixture();
    const published = new URL('../../../sample_data/shanghai-property-entrance-example/published_results.example.json', import.meta.url);
    const reference = JSON.parse(readFileSync(published, 'utf8')) as NonNullable<ShanghaiPropertyPlan['publishedResults']>;
    plan.publishedResults = reference;
    expect(await run(data, plan)).toMatchObject({
      status: 'success', publishedComparison: { status: 'matched', calculationAvailable: true, ledgerDifferenceM2: 0 },
    });
    reference.units[2].sharedM2 = 4.21;
    reference.units[2].totalM2 = 24.21;
    const changed = await run(data, plan);
    expect(changed).toMatchObject({ status: 'success', reconciliation: { distributed: 53 },
      publishedComparison: { status: 'differences', ledgerDifferenceM2: 0.01 } });
    expect(changed.publishedComparison?.rows[2]).toMatchObject({
      delta: { sharedM2: -0.01, totalM2: -0.01 }, byDisplayedCoefficient: { shareM2: 4.2, differenceM2: -0.01 },
    });
    plan.gross = { id: 'gross', basis: 'building-perimeter', source: '合成复核', areaM2: 260.07 };
    expect(await inspectShanghaiPropertyArea(path => data.get(path), JSON.stringify(plan))).toMatchObject({
      status: 'input-incomplete', publishedComparison: { status: 'differences', calculationAvailable: false, ledgerDifferenceM2: 0.01 },
    });
  });

  it('核验独立车库与套属地下引用，保持分摊守恒', async () => {
    const { data, plan } = entranceFixture();
    const sample = new URL('../../../sample_data/shanghai-property-entrance-example/special_use.example.json', import.meta.url);
    const ledger = JSON.parse(readFileSync(sample, 'utf8')) as NonNullable<ShanghaiPropertyPlan['specialUseLedger']>;
    plan.specialUseLedger = ledger;
    expect(await run(data, plan)).toMatchObject({
      status: 'success', reconciliation: { adoptedDeductions: 7, distributed: 53 },
      specialUseReconciliation: { allocationLinked: true, status: 'reconciled', undergroundListedM2: 67,
        unitAttachments: [{ unitId: 'A/201', areaM2: 60 }] },
    });
    ledger.items[1].unitId = 'B/201';
    expect(await run(data, plan)).toMatchObject({ status: 'input-incomplete',
      specialUseReconciliation: { status: 'pending' }, diagnostics: [{ field: 'specialUseLedger.items[1]' }] });
    ledger.items[1].unitId = 'A/201';
    ledger.items[0].areaM2 = 7.01;
    expect(await run(data, plan)).toMatchObject({ status: 'input-incomplete',
      diagnostics: [{ field: 'specialUseLedger.items[0]', message: expect.stringContaining('0.01 m²') }] });
  });
});

function localResidentialFixture() {
  const data = files();
  const plan = parse(data);
  const source = '合成核定';
  plan.profile = SHANGHAI_LOCAL_PROFILE;
  plan.building.scope = 'whole-non-suite-residential-building';
  plan.gross = { id: 'gross', basis: 'building-perimeter', source, areaM2: 122 };
  plan.units = [['A', 20], ['B', 30], ['C', 50]].map(([id, value]) => ({ id: String(id), ownershipSource: source,
    parts: [{ id: `unit-${id}`, basis: 'unit-wall-centerline', source, areaM2: Number(value) }] }));
  plan.deductions = [{ id: 'deduction', kind: 'non-allocatable', basis: 'deduction', source, areaM2: 5 }];
  plan.common = { scope: 'residential-local-equal', source, beneficiaryUnitIds: ['A', 'B', 'C'],
    parts: [{ id: 'p-local', basis: 'common-wall-centerline', source, areaM2: 9 },
      { id: 'p-whole', basis: 'common-wall-centerline', source, areaM2: 8 }],
    localEqual: { householdBasis: 'one-household-per-unit', householdSource: source, wholeBuildingBasis: 'unit-internal',
      wholeBuildingSource: source, wholeBuildingPartIds: ['p-whole'],
      groups: [{ id: 'kitchen', spaceKind: 'kitchen', source, beneficiaryUnitIds: ['A', 'C'], partIds: ['p-local'] }] } };
  return { data, plan };
}

describe('Shanghai 2022 reviewed single-building difference method', () => {
  it('rounds horizontal segments exactly at half-centimetre boundaries in source units', () => {
    const [[x, y], [right, top]] = [[5_000_000, 6_000_000], [5_000_603, 6_000_804]];
    const [{ segments }] = measurePropertyBoundaryLengths([[[x, y], [right, top], [right, top],
      [right + 4, top], [x, y]]], 0.001);
    expect(segments[0]).toMatchObject({ segment: 1, startXYM: [5000, 6000], endXYM: [5000.603, 6000.804],
      rawLengthM: 1.005, adoptedLengthM: 1.01, roundingDifferenceM: 0.005, status: 'measured' });
    expect(segments[1]).toMatchObject({ rawLengthM: 0, status: 'zero-length' });
    expect(segments[2]).toMatchObject({ rawLengthM: 0.004, adoptedLengthM: 0, roundingDifferenceM: -0.004, status: 'rounds-to-zero' });
    const [{ segments: inFeet }] = measurePropertyBoundaryLengths([[[0, 0], [1, 0], [0, 1], [0, 0]]], 0.3048);
    expect(inFeet[0]).toMatchObject({ rawLengthM: 0.3048, adoptedLengthM: 0.3 });
  });

  it('adds optional scoped boundary details for reviewed parts and Revit gross outlines with holes', async () => {
    const { data, input } = areaPlanFixture();
    const baseline = await run(data, input);
    const boundaryPath = 'lv-1/property_boundary.geojson';
    const property = JSON.parse(data.get(boundaryPath)!);
    property.features[1].properties.boundary_approximation = 'revit-curve-tessellation';
    data.set(boundaryPath, JSON.stringify(property));
    input.includeBoundaryLengths = true;
    const result = await run(data, input);
    expect(result).toMatchObject({ status: 'success', boundaryLengths: { unit: 'm', incrementM: 0.01 } });
    if (result.status !== 'success' || baseline.status !== 'success') return;
    expect(result.reconciliation).toEqual(baseline.reconciliation);
    expect(result.units).toEqual(baseline.units);
    const details = result.boundaryLengths!.items;
    expect(details.filter(item => item.field === 'gross')).toMatchObject([
      { status: 'measured', geometry: { level: 'lv-1', id: 'area', path: 'revit_area_plans.json' }, rings: [
        { role: 'outer', segments: [{ rawLengthM: 20 }, { rawLengthM: 8 }, { rawLengthM: 20 }, { rawLengthM: 8 }] },
        { role: 'hole', segments: [{ rawLengthM: 4 }, { rawLengthM: 5 }, { rawLengthM: 4 }, { rawLengthM: 5 }] },
      ] },
      { status: 'measured', geometry: { level: 'lv-2', id: 'area' } },
    ]);
    expect(details).toEqual(expect.arrayContaining([
      expect.objectContaining({ partId: 'a-1', status: 'measured' }),
      expect.objectContaining({ partId: 'a-2', status: 'unavailable', reason: 'tessellated-curve' }),
      expect.objectContaining({ partId: 'b-1', status: 'unavailable', reason: 'area-only' }),
    ]));
    expect(baseline).not.toHaveProperty('boundaryLengths');
  });

  it('uses the unrounded survey difference and accepts equality without altering allocation or tail', async () => {
    const data = files();
    const plan = parse(data);
    plan.surveyChecks = [100.59, 99.4, 100.60000000000002].map((areaM2, index) => ({
      id: `survey-${index}`, target: { kind: 'unit-total', id: 'A' }, basis: { areaM2: 100, source: '独立基准面积' },
      reference: { id: 'first', areaM2: 100, source: '原测成果' },
      remeasurement: { id: `second-${index}`, areaM2, source: '复测成果' },
      review: { confirmed: true, source: '确认同范围、同口径及独立性' },
    }));
    const read = (path: string) => data.get(path);
    const result = await run(data, plan);
    expect(result).toMatchObject({ status: 'success', reconciliation: { shared: 40, reportRoundingDifference: 0 },
      units: [{ totalArea: 96 }, { totalArea: 144 }],
      surveyVerification: { status: 'over-limit', checks: [
        { status: 'within-limit', differenceM2: 0.59, limitM2: 0.6 },
        { status: 'within-limit', signedDifferenceM2: -0.6, differenceM2: 0.6, limitM2: 0.6 },
        { status: 'over-limit', differenceM2: 0.60000000000002, limitM2: 0.6 },
      ] },
    });
    const ready = await inspectShanghaiPropertyArea(read, JSON.stringify(plan));
    expect(ready).toMatchObject({ status: 'ready-for-review', surveyVerification: { status: 'over-limit' } });
    expect(ready).not.toHaveProperty('units');
    await expect(inspectShanghaiDraftSurvey(read, { ...plan, units: [] })).resolves.toMatchObject({ status: 'pending' });
    await expect(inspectShanghaiDraftSurvey(read, { ...plan, modelRevision: 'old' })).rejects.toThrow('导出版本');
  });

  it('reports a pending quality check when evidence lacks an independent result, basis or confirmation', async () => {
    const data = files();
    const plan = parse(data);
    const source = '合成复测依据';
    const original = {
      id: 'survey', target: { kind: 'building-gross' as const, id: plan.building.id },
      basis: { areaM2: 100, source }, reference: { id: 'primary', areaM2: 100, source },
      remeasurement: { id: 'second', areaM2: 100.5, source }, review: { confirmed: true, source },
    };
    plan.surveyChecks = [
      { ...original, id: 'wrong-asset', target: { kind: 'building-gross', id: 'other' } },
      { ...original, id: 'duplicate-artifact', remeasurement: { ...original.reference } },
      { ...original, id: 'missing-basis', basis: { areaM2: null, source: '' } },
      { ...original, id: 'unconfirmed', review: { confirmed: false, source } },
      { ...original, id: 'duplicate-check' }, { ...original, id: 'duplicate-check' },
    ];
    expect(await run(data, plan)).toMatchObject({ status: 'success', surveyVerification: { status: 'pending', checks: [],
      diagnostics: plan.surveyChecks.map(item => ({ id: item.id })) } });
    delete plan.surveyChecks;
    expect(await run(data, plan)).not.toHaveProperty('surveyVerification');
  });

  it('splits a non-suite local room equally for unequal households and measures a separate whole-building pool', async () => {
    const { data, plan } = localResidentialFixture();
    expect(await inspectShanghaiPropertyArea(path => data.get(path), JSON.stringify(plan)))
      .toMatchObject({ status: 'ready-for-review', localEqualCount: 1 });
    expect(await run(data, plan, false)).toMatchObject({ diagnostics: [{ field: 'review' }] });
    expect(await run(data, plan)).toMatchObject({
      status: 'success', tool: 'shanghai-local-equal-allocation@1', localEqualRawDistributedM2: 17,
      reconciliation: { adoptedGross: 122, adoptedDeductions: 5, shared: 17, distributed: 17, coefficient: null },
      localEqualPools: [{ spaceKind: 'kitchen', areaM2: 9, householdCount: 2, rawSharePerHouseholdM2: 4.5 }],
      wholeBuildingPool: { areaM2: 8, denominatorM2: 100, coefficient: 0.08 },
      units: [
        { id: 'A', sharedArea: 6.1, localAllocation: { localRawM2: 4.5, wholeBuildingRawM2: 1.6 } },
        { id: 'B', sharedArea: 2.4, localAllocation: { localRawM2: 0, wholeBuildingRawM2: 2.4 } },
        { id: 'C', sharedArea: 8.5, localAllocation: { localRawM2: 4.5, wholeBuildingRawM2: 4 } },
      ],
    });
  });

  it('blocks inapplicable household and building evidence, repeated parts, and incomplete coverage', async () => {
    const { data, plan } = localResidentialFixture();
    const scope = plan.common.localEqual!;
    const pool = scope.groups[0];
    const pending = (kind: string, field: string) => ({ status: 'input-incomplete', diagnostics: [{ kind, field }] });
    plan.building.scope = 'whole-residential-building';
    expect(await run(data, plan)).toMatchObject(pending('needs-review', 'building'));
    plan.building.scope = 'whole-non-suite-residential-building';
    scope.householdBasis = null;
    expect(await run(data, plan)).toMatchObject(pending('needs-review', 'common.localEqual'));
    scope.householdBasis = 'one-household-per-unit';
    pool.spaceKind = null;
    expect(await run(data, plan)).toMatchObject(pending('needs-review', 'kitchen'));
    pool.spaceKind = 'kitchen';
    for (const ids of [['A'], ['A', 'A'], ['A', 'external'], ['A', 'B', 'C']]) {
      pool.beneficiaryUnitIds = ids;
      expect(await run(data, plan)).toMatchObject(pending('conflict', 'kitchen'));
    }
    pool.beneficiaryUnitIds = ['A', 'C'];
    scope.wholeBuildingBasis = null;
    expect(await run(data, plan)).toMatchObject(pending('needs-review', 'common.localEqual'));
    scope.wholeBuildingBasis = 'unit-internal';
    scope.wholeBuildingPartIds = ['p-local', 'p-whole'];
    expect(await run(data, plan)).toMatchObject(pending('conflict', 'common.localEqual'));
    scope.wholeBuildingPartIds = [];
    expect(await run(data, plan)).toMatchObject(pending('conflict', 'common.localEqual'));
  });

  it('adds exact fractional local shares before rounding each household and reports residue', async () => {
    const { data, plan } = localResidentialFixture();
    plan.deductions = [];
    plan.units = ['A', 'B', 'C', 'D'].map(id => ({ id, ownershipSource: '测试户',
      parts: [{ id, source: '复核部分', basis: 'unit-wall-centerline', areaM2: 1 }] }));
    plan.gross = { id: 'gross', basis: 'building-perimeter', source: '测试幢', areaM2: 4.01 };
    plan.common.beneficiaryUnitIds.push('D');
    plan.common.parts = [{ id: 'local-1', basis: 'common-wall-centerline', source: '测试局部', areaM2: 0.01 }];
    const scope = plan.common.localEqual!;
    scope.wholeBuildingPartIds = [];
    scope.wholeBuildingBasis = null;
    scope.groups[0].partIds = ['local-1'];
    expect(await run(data, plan)).toMatchObject({ status: 'success',
      reconciliation: { shared: 0.01, distributed: 0.02, reportRoundingDifference: 0.01 },
      units: [{ sharedArea: 0.01 }, { sharedArea: 0 }, { sharedArea: 0.01 }, { sharedArea: 0 }],
    });
    plan.gross.areaM2 = 4.02;
    plan.common.parts.push({ id: 'local-2', basis: 'common-wall-centerline', source: '测试局部', areaM2: 0.01 });
    scope.groups.push({ id: 'hall', spaceKind: 'hall', source: '确认共用户', partIds: ['local-2'], beneficiaryUnitIds: ['A', 'B', 'C'] });
    expect(await run(data, plan)).toMatchObject({ status: 'success',
      reconciliation: { shared: 0.02, distributed: 0.02, reportRoundingDifference: 0 },
      units: [{ sharedArea: 0.01 }, { sharedArea: 0 }, { sharedArea: 0.01 }, { sharedArea: 0 }],
    });
  });

  it('calculates lower common shares before upper factors and preserves the scoped paths', async () => {
    const { data, plan } = tieredFixture();
    const check = await inspectShanghaiPropertyArea(path => data.get(path), JSON.stringify(plan));
    expect(check).toMatchObject({ status: 'ready-for-review', tierCount: 3 });
    expect(check).not.toHaveProperty('units');
    const result = await run(data, plan);
    expect(result).toMatchObject({ status: 'success', tool: 'shanghai-tiered-allocation@1',
      reconciliation: { adoptedGross: 273, shared: 53, distributed: 53, reportRoundingDifference: 0, coefficient: null },
      tieredPools: [
        { id: 'inner', unitBaseM2: 60, lowerCommonM2: 0, denominatorM2: 60, ownAreaM2: 10 },
        { id: 'floor', unitBaseM2: 100, lowerCommonM2: 10, denominatorM2: 110, ownAreaM2: 20 },
        { id: 'building', unitBaseM2: 200, lowerCommonM2: 30, denominatorM2: 230, ownAreaM2: 23 },
      ],
      units: [
        { id: 'A', sharedArea: 31, totalArea: 91, allocation: { groupIds: ['inner', 'floor', 'building'] } },
        { id: 'B', sharedArea: 12, totalArea: 52, allocation: { groupIds: ['floor', 'building'] } },
        { id: 'C', sharedArea: 10, totalArea: 110, allocation: { groupIds: ['building'] } },
      ],
    });
    if (result.status !== 'success') return;
    expect(result.tieredRawDistributedM2).toBeCloseTo(53, 10);
    const running = new Map([['A', 60], ['B', 40], ['C', 100]]);
    for (const pool of result.tieredPools!) {
      const recipients = pool.beneficiaryUnitIds.map(id => ({ id }));
      const comparison = calculateAreas({
        version: 1, confirmed: true, ruleSource: '合成分摊对照',
        nodes: [{ id: pool.id, building: 'B', type: 'pool' },
          ...recipients.map(({ id }) => ({ id, building: 'B', type: 'unit' as const }))],
        parts: [{ id: 'shared', owner: pool.id, area: pool.ownAreaM2, kind: 'common', factor: 1, source: '合成面积' },
          ...recipients.map(({ id }) => ({ id, owner: id, area: running.get(id)!, kind: 'usable' as const,
            factor: 1 as const, source: '上一步基数' }))],
        groups: [{ id: 'g', pool: pool.id, recipients, method: 'area', source: '合成比例' }],
      });
      expect(comparison.allocations.reduce((sum, part) => sum + part.basis, 0)).toBeCloseTo(pool.denominatorM2, 10);
      for (const unit of comparison.units) running.set(unit.id, unit.totalArea);
    }
    for (const unit of result.units) expect(unit.totalAreaRaw).toBeCloseTo(running.get(unit.id)!, 10);
  });

  it('blocks unreviewed, cyclic, overlapping or incomplete tier evidence and residential relabelling', async () => {
    const { data, plan } = tieredFixture();
    const [root, local, floor] = plan.common.groups!;
    const pending = (kind: string, field: string) => ({ status: 'input-incomplete', diagnostics: [{ kind, field }] });
    plan.building.scope = 'whole-residential-building';
    expect(await run(data, plan)).toMatchObject(pending('needs-review', 'building'));
    plan.building.scope = 'whole-single-use-nonresidential-building';
    local.tier = null;
    expect(await run(data, plan)).toMatchObject(pending('needs-review', 'inner'));
    local.tier = 'local';
    floor.parentId = 'inner';
    expect(await run(data, plan)).toMatchObject(pending('conflict', 'floor'));
    floor.parentId = root.id;
    local.parentId = root.id;
    expect(await run(data, plan)).toMatchObject(pending('conflict', 'floor'));
    local.parentId = floor.id;
    floor.beneficiaryUnitIds = ['B'];
    expect(await run(data, plan)).toMatchObject(pending('conflict', 'inner'));
    floor.beneficiaryUnitIds = ['A', 'B'];
    root.partIds.push(local.partIds[0]);
    expect(await run(data, plan)).toMatchObject(pending('conflict', 'inner'));
    root.partIds = [];
    expect(await run(data, plan)).toMatchObject(pending('conflict', 'common.groups'));
  });

  it('holds group rounding conflicts and reports per-unit rounding residue separately', async () => {
    const { data, plan } = tieredFixture();
    const unitParts = plan.units.flatMap(unit => unit.parts);
    for (const part of unitParts) part.areaM2 = 1;
    plan.deductions = [];
    plan.gross = { id: 'gross', basis: 'building-perimeter', source: '测试幢', areaM2: 3.01 };
    plan.common.parts.forEach(part => { part.areaM2 = part.id === 'p-root' ? 0.01 : 0; });
    expect(await run(data, plan)).toMatchObject({ status: 'success',
      reconciliation: { shared: 0.01, distributed: 0, reportRoundingDifference: -0.01 } });
    plan.common.parts[0].areaM2 = 0.005;
    plan.common.parts[1].areaM2 = 0.005;
    plan.common.parts[2].areaM2 = 0;
    expect(await run(data, plan)).toMatchObject({ status: 'input-incomplete',
      diagnostics: [{ field: 'common.groups', message: expect.stringContaining('取位') }] });
  });

  it('remeasures embedded metric room outlines and rejects duplicate scope even in millimetre projects', async () => {
    const { data, input } = areaPlanFixture();
    const metadata = JSON.parse(data.get('project_metadata.json')!);
    data.set('project_metadata.json', JSON.stringify({ ...metadata, units: 'mm' }));
    data.delete('lv-1/property_boundary.geojson');
    input.frame = 'bimdown-project-xy';
    input.includeBoundaryLengths = true;
    const source = { path: 'space.geojson', snapshot: 'snapshot', boundaryReview: '中心线复核', useReview: '套内复核' };
    const outline = (width: number) => ({ type: 'Polygon' as const,
      coordinates: [[[0, 0], [width, 0], [width, 10], [0, 10], [0, 0]]] as [number, number][][] });
    for (const [index, width] of [8, 12].entries()) input.units[index].parts = [{
      id: `room-${index}`, basis: 'unit-wall-centerline', source: source.useReview,
      reviewedBoundary: { level: `lv-${index + 1}`, id: 'room', unit: 'm', frame: input.frame, source, outline: outline(width) },
    }];
    const expected = { status: 'success', units: [{ totalArea: 96 }, { totalArea: 144 }] };
    expect(await run(data, input)).toMatchObject({ ...expected, boundaryLengths: { items: expect.arrayContaining([
      expect.objectContaining({ partId: 'room-0', status: 'measured',
        geometry: { path: 'property_area.json#reviewedBoundary', level: 'lv-1', id: 'room', frame: input.frame },
        rings: expect.arrayContaining([expect.objectContaining({ segments: expect.arrayContaining([
          expect.objectContaining({ segment: 1, rawLengthM: 8, adoptedLengthM: 8 }),
        ]) })]),
      }),
    ]) } });
    data.set('property_area.json', JSON.stringify(input));
    const scratch = mkdtempSync(join(tmpdir(), 'bimdown-linked-ledger-'));
    try {
      const archive = join(scratch, 'project.bimdown');
      writeFileSync(archive, zipSync(Object.fromEntries([...data].map(([key, value]) => [key, strToU8(value)]))));
      expect(await calculateShanghaiPropertyProject(archive)).toMatchObject(expected);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
    const boundary = input.units[1].parts[0].reviewedBoundary!;
    boundary.level = 'lv-1';
    expect(await run(data, input)).toMatchObject({ status: 'input-incomplete', diagnostics: [{ kind: 'conflict', field: 'room-1' }] });
    boundary.level = 'lv-2';
    data.set('global/level.csv', 'id,elevation\nlv-1,0\nlv-2,0');
    expect(await run(data, input)).toMatchObject({ status: 'input-incomplete',
      diagnostics: [{ kind: 'conflict', message: expect.stringContaining('同标高') }] });
  });

  it('recomputes a reviewed two-level Revit gross inventory with a hole and allocates in directory and archive', async () => {
    const { data, input } = areaPlanFixture();
    const report = await run(data, input);
    expect(report).toMatchObject({ status: 'success', reconciliation: { adoptedGross: 260, shared: 40 },
      gross: { rawArea: 260, areaPlan: { path: 'revit_area_plans.json', schemeId: 'gross-scheme',
        parts: [{ levelId: 'lv-1', rawArea: 140, modelAreaM2: 140 }, { levelId: 'lv-2', rawArea: 120, modelAreaM2: 120 }] } },
      units: [{ totalArea: 96 }, { totalArea: 144 }] });
    expect(await run(data, input, false)).toMatchObject({ diagnostics: [{ field: 'review' }] });
    data.set('property_area.json', JSON.stringify(input));
    const scratch = mkdtempSync(join(tmpdir(), 'bimdown-area-plan-'));
    try {
      const directory = join(scratch, 'model');
      for (const [name, contents] of data) {
        const target = join(directory, name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, contents, 'utf8');
      }
      expect(await calculateShanghaiPropertyProject(directory)).toEqual(report);
      const path = join(scratch, 'project.bimdown');
      writeFileSync(path, zipSync(Object.fromEntries([...data].map(([key, value]) => [key, strToU8(value)]))));
      expect(await calculateShanghaiPropertyProject(path)).toEqual(report);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });

  it('blocks duplicate, stale, overlapping, wrong-scheme and inconsistent Revit gross evidence', async () => {
    const { data, input, inventory, selection } = areaPlanFixture();
    const check = async (kind: string) => expect(await run(data, input)).toMatchObject({
      status: 'input-incomplete', diagnostics: [{ field: 'gross.revitAreaPlan', kind }],
    });
    selection.areas.push(selection.areas[0]);
    await check('conflict');
    selection.areas.pop();
    data.set('global/level.csv', 'id,elevation\nlv-1,0\nlv-2,0');
    await check('conflict');
    data.set('global/level.csv', 'id,elevation\nlv-1,0\nlv-2,3');
    data.set('revit_area_plans.json', JSON.stringify({ ...inventory, modelRevision: 'older' }));
    await check('conflict');
    const republish = () => data.set('revit_area_plans.json', JSON.stringify(inventory));
    inventory.areas[0].grossScheme = false;
    republish();
    await check('conflict');
    inventory.areas[0].grossScheme = true;
    inventory.areas[0].modelAreaM2 = 141;
    republish();
    await check('conflict');
    inventory.areas[0].modelAreaM2 = 140;
    inventory.areas[0].sampling = 'revit-curve-tessellation';
    republish();
    await check('needs-review');
    inventory.areas[0].sampling = 'linear';
    const overlap = { ...inventory.areas[0], id: 'overlap' };
    inventory.areas.push(overlap);
    selection.areas.push({ levelId: overlap.levelId, id: overlap.id });
    republish();
    await check('conflict');
  });

  it('deducts the independent space, includes balcony eligible area and preserves directory and ZIP results', async () => {
    const data = files();
    const directory = await calculateShanghaiPropertyProject(dir);
    expect(directory).toMatchObject({ status: 'success',
      reconciliation: { adoptedGross: 260, adoptedDeductions: 20, denominator: 200, shared: 40, coefficient: 0.2,
        reportRoundingDifference: 0 },
      units: [{ id: 'A', internalArea: 80, sharedArea: 16, totalArea: 96,
        parts: [{ rawArea: 77 }, { rawArea: 6, countedArea: 3 }] },
      { id: 'B', internalArea: 120, sharedArea: 24, totalArea: 144 }],
    });
    const scratch = mkdtempSync(join(tmpdir(), 'bimdown-sh-property-'));
    try {
      const path = join(scratch, 'project.bimdown');
      writeFileSync(path, zipSync(Object.fromEntries([...data].map(([key, value]) => [key, strToU8(value)]))));
      expect(await calculateShanghaiPropertyProject(path)).toEqual(directory);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });

  it('leaves missing evidence, out-of-date data and historical business branches pending', async () => {
    const data = files();
    const input = parse(data);
    data.delete('property_area.json');
    expect(await run(data)).toMatchObject({ status: 'input-incomplete', diagnostics: [
      { field: 'property_area.json' }, { field: 'gross / units' }, { field: 'common / deductions' },
    ] });
    expect(await run(data, { ...input, modelRevision: 'old' })).toMatchObject({ diagnostics: [{ field: 'modelRevision' }] });
    expect(await run(data, { ...input, business: { ...input.business, type: 'historical-prediction' } }))
      .toMatchObject({ diagnostics: [{ kind: 'unsupported', field: 'business' }] });
    expect(await run(data, input, false)).toMatchObject({ diagnostics: [{ kind: 'needs-review', field: 'review' }] });
  });

  it('checks the same evidence and ledger before approval without producing any allocation', async () => {
    const data = files();
    const read = (path: string) => data.get(path);
    const draft = { ...parse(data), review: { confirmed: false, source: '' } };
    const check = (input: object) => inspectShanghaiPropertyArea(read, JSON.stringify(input));
    const ready = await check(draft);
    expect(ready).toMatchObject({ status: 'ready-for-review', unitCount: 2, hasReviewSource: false });
    expect(ready).not.toHaveProperty('units');
    expect(ready).not.toHaveProperty('reconciliation');
    expect(await run(data, draft)).toMatchObject({ status: 'input-incomplete', diagnostics: [{ field: 'review' }] });
    expect(await check({ ...draft, deductions: [] })).toMatchObject({ diagnostics: [{ kind: 'conflict', field: 'common' }] });
    expect(await check({ ...draft, modelRevision: 'old' })).toMatchObject({ diagnostics: [{ field: 'modelRevision' }] });
    data.delete('lv-1/property_boundary.geojson');
    expect(await check(draft)).toMatchObject({ diagnostics: [{ kind: 'missing-data', field: 'lv-1/property_boundary.geojson' }] });
    data.delete('property_area.json');
    expect(await inspectShanghaiPropertyArea(read)).toMatchObject({ diagnostics: [{ field: 'property_area.json' }, {}, {}] });
  });

  it('rejects conflicting ledger, beneficiary scope and reuse of a boundary', async () => {
    const data = files();
    const input = parse(data);
    expect(await run(data, { ...input, deductions: [] })).toMatchObject({ diagnostics: [{ field: 'common' }] });
    expect(await run(data, { ...input, common: { ...input.common, beneficiaryUnitIds: ['A', 'A'] } }))
      .toMatchObject({ diagnostics: [{ field: 'common.beneficiaryUnitIds' }] });
    input.units[0].parts.push({ ...input.units[0].parts[0], id: 'a-duplicate' });
    expect(await run(data, input)).toMatchObject({ diagnostics: [{ field: 'a-duplicate', kind: 'conflict' }] });
  });

  it('rejects a scope with overlapping, incompatible or invalid polygons', async () => {
    const data = files();
    const path = 'lv-1/property_boundary.geojson';
    const original = data.get(path)!;
    for (const conflict of ['overlap', 'frame', 'hole', 'revision']) {
      const geo = JSON.parse(original);
      if (conflict === 'overlap') geo.features[1].geometry.coordinates[0] = [[7,0],[9,0],[9,3],[7,3],[7,0]];
      if (conflict === 'frame') geo.features[1].properties.frame = 'other-frame';
      if (conflict === 'hole') geo.features[0].geometry.coordinates[1] = [[20,20],[20,21],[21,21],[21,20],[20,20]];
      if (conflict === 'revision') geo.modelRevision = 'stale-boundary';
      data.set(path, JSON.stringify(geo));
      expect((await run(data)).status).toBe('input-incomplete');
    }
  });

  it('reports rounding residue separately and rounds a half-cent ratio upward', async () => {
    const data = files();
    const input = parse(data);
    input.units = ['A', 'B', 'C'].map(id => ({ id, ownershipSource: '合成权属', parts: [
      { id: `p-${id}`, basis: 'unit-wall-centerline', areaM2: 1, source: '合成面积' },
    ] }));
    input.gross.areaM2 = 3.01;
    input.deductions = [];
    input.common.parts = [{ id: 'shared-1', basis: 'common-wall-centerline', source: '合成台账', areaM2: 0.01 }];
    input.common.beneficiaryUnitIds = ['A', 'B', 'C'];
    expect(await run(data, input)).toMatchObject({ status: 'success',
      reconciliation: { shared: 0.01, distributed: 0, reportRoundingDifference: -0.01 } });
    input.units.pop();
    input.gross.areaM2 = 2.01;
    input.common.beneficiaryUnitIds.pop();
    expect(await run(data, input)).toMatchObject({ status: 'success',
      reconciliation: { shared: 0.01, distributed: 0.02, reportRoundingDifference: 0.01 } });
  });
});
