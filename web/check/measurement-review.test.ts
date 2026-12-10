import { runModelCheckWithReplay, replayModelCheck } from './check-replay.js';
import { describe, expect, it } from 'vitest';
import { offlineModel, offlineRules } from './pal-offline-fixture.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { blankMeasurementReview, getMeasurementReview, readMeasurementReview, saveMeasurementReview, slabModelCandidate, type MeasurementReview } from './measurement-review.js';
import { objectId, readScopedToolMeasurements, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { INDOOR_OUTDOOR_ELEVATION_DIFFERENCE, TOOL_PROFILES, toolId, verifyToolRecipe, type ToolEntry, type ToolRecipe } from './core/tool-recipes.js';
import { compareModelCheckReports } from './report-comparison.js';
import { validatePalResponse, type PalClause } from './pal-plan.js';
import { bindPalPlan, importJsonRules } from './check-import.js';
import { compileSlabThicknessRuleV1 } from './core/slab-thickness-rule.js';

const slab = 'slab.cast-in-place-solid-structural-thickness';
const height = 'space.finished-minimum-clear-height';
const allItems = offlineRules();
const slabItem = allItems.find(item => item.id === 'JG-03')!;
const heightItem = allItems.find(item => item.id === 'JT-03')!;
const slabKey = objectId({ scope: 'lv-1', table: 'structure_slab', id: 's-1' });

it('仅从相同投影的恒厚单一结构层提取顶底面候选', () => {
  const face = (z: number, x = 2) => ({ kind: 'horizontal', horizontalElevationM: z,
    loopsM: [[[0, 0, z], [x, 0, z], [x, 2, z], [0, 2, z]]] });
  const side = (value: ReturnType<typeof face>) => ({ status: 'available', faces: [value] });
  const physicalSurfaces = { unit: 'm', frame: 'revit-host-internal-xyz', top: side(face(0.1)), bottom: side(face(0)) };
  const facts = { layers: [{ function: 'Structure', typeLayerWidthM: 0.1 }], variableLayerIndex: -1, physicalSurfaces };
  expect(slabModelCandidate(facts)).toMatchObject({ status: 'candidate', upper: 0.1, lower: 0 });
  expect(slabModelCandidate(undefined)).toEqual({ status: 'missing' });
  expect(slabModelCandidate({ ...facts, variableLayerIndex: 0 })).toEqual({ status: 'ambiguous', reason: 'structure-layer' });
  expect(slabModelCandidate({ ...facts, physicalSurfaces: { ...physicalSurfaces, bottom: side(face(0, 1)) } }))
    .toEqual({ status: 'ambiguous', reason: 'projection' });
  const sample = { status: 'unreviewed', unit: 'm', frame: 'revit-host-internal-xyz',
    method: 'vertical-segment-through-single-fixed-structural-layer', continuousSolid: true,
    pointXYM: [0.5, 0.5], upperM: 0.1, lowerM: 0, sampledThicknessM: 0.1, typeLayerWidthM: 0.1,
    measurementGroup: 'XY 0.5,0.5', source: 'Revit cut test' };
  const differentProjection = { ...facts, physicalSurfaces: { ...physicalSurfaces, bottom: side(face(0, 1)) } };
  expect(slabModelCandidate({ ...differentProjection, structuralThicknessSample: sample }))
    .toMatchObject({ status: 'candidate', upper: 0.1, lower: 0, sample: { group: sample.measurementGroup } });
  expect(slabModelCandidate({ ...differentProjection, structuralThicknessSample: { ...sample, continuousSolid: false } }))
    .toEqual({ status: 'ambiguous', reason: 'projection' });
});
const roomKey = objectId({ scope: 'lv-1', table: 'space', id: 'r-1' });
const draft = (concept = slab, value = '100'): MeasurementReview => ({ ...blankMeasurementReview, decision: 'applies',
  applicabilitySource: '合成适用性复核', measurements: { [concept]: { value, unit: 'mm', source: '合成量测复核记录' } } });
const differenceRecipe: ToolRecipe = { concept: slab, operation: 'difference', inputs: ['slab.structural-top-elevation', 'slab.structural-bottom-elevation'] };
const differenceItem = { ...slabItem, libraryTool: { ...slabItem.libraryTool!, id: toolId(differenceRecipe), recipe: differenceRecipe,
  verification: verifyToolRecipe(differenceRecipe) } };
async function fixture(item = slabItem, baseline = false) {
  const files = offlineModel(baseline ? 'baseline' : 'complete');
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, text: string) => { files.set(path, text); } };
  const read = () => readMeasurementReview(ds, item);
  const save = async (key = slabKey, next = draft(), snapshot?: Awaited<ReturnType<typeof read>>) => saveMeasurementReview(ds, snapshot ?? await read(), key, next);
  const run = async (items = [item]) => runModelCheck(ds, items, new Map(), (await readCheckLevels(ds)).raw);
  const finding = async (key = slabKey) => (await run()).results.find(row => row.object && objectId(row.object) === key)!;
  return { files, ds, item, read, save, run, finding };
}

describe('registered scalar measurement review', () => {
  it('binds a reviewed slab rule package to the registered difference tool, current scope and replay', async () => {
    const source = { id: slabItem.id, applicability: '合成非悬挑现浇实心板', source: { edition: '合成-1', document: '合成规则',
      locator: 'JG-03', text: '非悬挑现浇实心楼板的有效结构层厚度不应小于 100 mm。' } };
    const rule = await compileSlabThicknessRuleV1(source, '审核人');
    const candidate = await compileSlabThicknessRuleV1(source);
    const packet = (value: typeof rule) => JSON.stringify({ rules: [value] });
    expect(importJsonRules(packet(candidate), [differenceItem.libraryTool])[0].rule).toBeUndefined();
    expect(importJsonRules(packet(rule), [slabItem.libraryTool!])[0].rule).toBeUndefined();
    const [item] = importJsonRules(packet(rule), [differenceItem.libraryTool]);
    const f = await fixture(item);
    expect((await f.run()).feasibility.results[0]).toMatchObject({ state: 'stale-version' });
    const [upper, lower] = differenceRecipe.inputs;
    await f.save(slabKey, { ...draft(), group: '剖面 A/基准 A', measurements: {
      [upper]: { value: '-100', unit: 'mm', source: '顶面' }, [lower]: { value: '-0.2', unit: 'm', source: '底面' },
    } });
    const captured = await runModelCheckWithReplay(f.ds, [item], new Map(), (await readCheckLevels(f.ds)).raw);
    expect(captured.report.results[0]).toMatchObject({ status: 'pass', evidence: { normalizedValue: 0.1 } });
    expect(captured.report.slabExecutions?.[0].execution.plan.rule.version).toBe(rule.version);
    expect(await replayModelCheck(captured.replay)).toMatchObject({ status: 'match' });
    await expect(f.run([{ ...item, rule: { ...rule, source: { ...rule.source, locator: '改动位置' } } }])).rejects.toThrow('冻结版本');
  });
  it('compiles a scoped grade difference with the original minimum and executes reviewed negative and zero results', async () => {
    const clause: PalClause = { id: 'ZT-06', target: '首层室内地面', attribute: '相对标高 Elevation',
      condition: '首层室内地面 低于 室外设计地面 +0.15m 判FAIL',
      limit: '室内地面高出室外地面不少于 0.15m(常规 0.15~0.45m)', reference: '复核依据',
      applicability: '底层住宅、架空层住户', note: '与散水、台阶、坡道做法联动核对' };
    const concept = INDOOR_OUTDOOR_ELEVATION_DIFFERENCE;
    const { upper, lower } = TOOL_PROFILES[concept].inputs;
    const recipe: ToolRecipe = { concept, operation: 'difference', inputs: [upper, lower] };
    const proposal = { id: clause.id, kind: 'tool-draft', recipe, operator: '>=', threshold: '0.15m' };
    const planFor = (candidate: object, input = clause) => validatePalResponse(JSON.stringify({ rules: [candidate] }), [input])[0].plan;
    const plan = planFor(proposal);
    expect(plan).toMatchObject({ kind: 'tool-draft', threshold: 0.15, operator: '>=' });
    for (const changed of [{ ...proposal, operator: '<=' }, { ...proposal, threshold: '0.45m' },
      { ...proposal, recipe: { ...recipe, inputs: [lower, upper] } }]) expect(planFor(changed).kind).toBe('blocked');
    for (const change of [{ note: '某类房间另判' }, { limit: '室内地面高出室外地面不少于 0.20m' },
      { limit: '室内地面高出室外地面不少于 0.15m(常规 0.10~0.45m)' },
      { limit: '室内地面高出室外地面不少于 0.15m且不得超过0.45m' }])
      expect(planFor(proposal, { ...clause, ...change }).kind).toBe('blocked');
    const item = { clause, id: clause.id, title: clause.target,
      source: { document: '合成表', locator: '第 7 行', text: [clause.condition, clause.limit].join('；') } };
    const tool: ToolEntry = { id: toolId(recipe), recipe, status: 'active', version: 1, createdAt: 'synthetic',
      approvedAt: 'synthetic', origin: { model: 'synthetic', clauseId: clause.id }, verification: verifyToolRecipe(recipe) };
    expect(bindPalPlan(item, plan, [{ ...tool, status: 'draft' }]).rule).toBeUndefined();
    const bound = bindPalPlan(item, plan, [tool]);
    expect(bound.rule?.applicability).toContain(clause.note);
    const f = await fixture(bound, true);
    const reviewed: MeasurementReview = { ...draft(), group: '合成断面/基准A', measurements: {
      [upper]: { value: '4150', unit: 'mm', source: '完成面复核' }, [lower]: { value: '4', unit: 'm', source: '室外设计剖面' },
    } };
    await expect(f.save(roomKey, { ...reviewed, group: '' })).rejects.toThrow('复核断面');
    expect(await f.finding(roomKey)).toMatchObject({ status: 'indeterminate' });
    for (const [value, status, normalizedValue] of [['4150', 'pass', 0.15], ['4149', 'fail', 0.149],
      ['4000', 'fail', 0], ['3950', 'fail', -0.05]] as const) {
      await f.save(roomKey, { ...reviewed, measurements: { ...reviewed.measurements, [upper]: { ...reviewed.measurements[upper], value } } });
      expect(await f.finding(roomKey)).toMatchObject({ status, evidence: { normalizedValue },
        libraryInputs: [{ source: '完成面复核' }, { source: '室外设计剖面' }] });
    }
    expect(await f.finding(objectId({ scope: 'lv-2', table: 'space', id: 'r-1' }))).toMatchObject({ status: 'indeterminate' });
    const query = await readScopedToolMeasurements(f.ds, tool, [{ scope: 'lv-1', table: 'space', id: 'r-1' }]);
    expect(query[0].result).toMatchObject({ value: -0.05 });
  });
  it('records a reviewed scalar without inferring nominal model values and reruns a boundary comparison', async () => {
    const f = await fixture(slabItem, true);
    const initial = await f.read();
    expect(getMeasurementReview(initial, slabKey).draft.measurements[slab].value).toBe('');
    const saved = await f.save();
    expect(getMeasurementReview(saved, slabKey)).toEqual({ saved: true, stale: false, draft: draft() });
    const passed = await f.run();
    expect(await f.finding()).toMatchObject({ status: 'pass', libraryInputs: [{ value: 100, unit: 'mm', source: '合成量测复核记录' }] });
    await f.save(slabKey, draft(slab, '99'));
    const failed = await f.run();
    expect(await f.finding()).toMatchObject({ status: 'fail' });
    expect(compareModelCheckReports(passed, failed).changes).toContainEqual(expect.objectContaining({ before: 'pass', after: 'fail' }));
    const otherFloor = objectId({ scope: 'lv-2', table: 'structure_slab', id: 's-1' });
    expect(await f.finding(otherFloor)).toMatchObject({ status: 'indeterminate' });
  });

  it('derives structural thickness from sourced mixed-unit elevations on one common datum', async () => {
    const f = await fixture(differenceItem);
    const [upper, lower] = differenceRecipe.inputs;
    const next: MeasurementReview = { ...draft(), group: '合成结构层测点/基准A', measurements: {
      [upper]: { value: '100', unit: 'mm', source: '结构层顶标高' }, [lower]: { value: '0', unit: 'm', source: '结构层底标高' },
    } };
    await expect(f.save(slabKey, { ...next, group: '' })).rejects.toThrow('同一测点');
    const saved = await f.save(slabKey, next);
    expect(getMeasurementReview(saved, slabKey).draft).toEqual(next);
    expect(await f.finding()).toMatchObject({ status: 'pass', evidence: { normalizedValue: 0.1 } });
    await expect(f.save(slabKey, { ...next, measurements: { ...next.measurements, [lower]: { ...next.measurements[lower], value: '1' } } })).rejects.toThrow('正的有限长度');
    const query = await readScopedToolMeasurements(f.ds, differenceItem.libraryTool!, [{ scope: 'lv-1', table: 'structure_slab', id: 's-1' }]);
    expect(query[0].result).toMatchObject({ value: 0.1 });
    const { raw } = await readCheckLevels(f.ds);
    const captured = await runModelCheckWithReplay(f.ds, [differenceItem], new Map(), raw);
    expect(captured.replay?.expected.reportSchema).toBe('slab-plan-v1');
    expect(captured.report.slabExecutions).toMatchObject([{ object: { scope: 'lv-1', id: 's-1' },
      execution: { intermediate: [{ value: { value: 0.1, unit: 'm' } }], records: [{ value: { status: 'pass' } }] } }]);
    expect((await replayModelCheck(captured.replay)).status).toBe('match');
    const content = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    const top = content.measurements.find((row: { concept: string }) => row.concept === upper);
    top.value = -1;
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(content));
    const invalid = await runModelCheckWithReplay(f.ds, [differenceItem], new Map(), raw);
    expect(invalid.report.results.find(row => row.object?.scope === 'lv-1' && row.object.id === 's-1')?.status).toBe('indeterminate');
    expect(invalid.report.slabExecutions?.[0].execution.records).toEqual([]);
  });

  it('binds reusable height to a boundary and withholds JT-02 when the same stamped measurement becomes stale', async () => {
    const f = await fixture(heightItem);
    const original = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    const boundary = original.clearHeightAreas[0].boundaryRef;
    await f.save(roomKey, { ...draft(height, '2200'), boundaryRef: boundary });
    const rules = allItems.filter(item => ['JT-02', 'JT-03'].includes(item.id));
    const before = await f.run(rules);
    expect(before.results.find(row => row.ruleId === 'JT-02' && row.object?.scope === 'lv-1' && row.object.id === 'r-1'))
      .toMatchObject({ status: 'pass' });
    f.files.set('lv-1/space.csv', f.files.get('lv-1/space.csv')!.replace('下层卧室', '修改后房间'));
    const changed = await f.run(rules);
    for (const id of ['JT-02', 'JT-03']) expect(changed.results.find(row => row.ruleId === id && row.object?.scope === 'lv-1' && row.object.id === 'r-1'))
      .toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
    const query = await readScopedToolMeasurements(f.ds, heightItem.libraryTool!, [{ scope: 'lv-1', table: 'space', id: 'r-1' }]);
    expect(query[0].result).toMatchObject({ reason: expect.stringContaining('已变化') });
  });

  it('invalidates excluded and applicable objects after geometry, elevation or unit changes', async () => {
    for (const mode of ['geometry', 'elevation', 'unit']) {
      const f = await fixture(); await f.save(slabKey, { ...blankMeasurementReview, decision: 'does-not-apply', applicabilitySource: '合成排除' });
      const before = await f.run();
      if (mode === 'geometry') {
        const data = JSON.parse(f.files.get('lv-1/structure_slab.geojson')!); data.features[0].geometry.coordinates[0][0][0] += 1;
        f.files.set('lv-1/structure_slab.geojson', JSON.stringify(data));
      }
      if (mode === 'elevation') f.files.set('global/level.csv', f.files.get('global/level.csv')!.replace('lv-1,F1,1,0,', 'lv-1,F1,1,-1,'));
      if (mode === 'unit') { const model = JSON.parse(f.files.get('project_metadata.json')!); model.units = 'mm'; f.files.set('project_metadata.json', JSON.stringify(model)); }
      expect(getMeasurementReview(await f.read(), slabKey)).toMatchObject({ saved: false, stale: true });
      const after = await f.run();
      expect(await f.finding()).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化'), diagnosis: { blockers: ['confirm-applicability'] } });
      expect(compareModelCheckReports(before, after).runs[0].changes?.evidence).toBe(true);
    }
  });

  it('rejects missing, nonfinite and nonpositive values, missing sources and competing writes', async () => {
    const f = await fixture();
    for (const patch of [{ value: '' }, { value: 'Infinity' }, { value: '0' }, { value: '-1' }, { source: '' }]) {
      const next = draft(); next.measurements[slab] = { ...next.measurements[slab], ...patch };
      await expect(f.save(slabKey, next)).rejects.toThrow();
    }
    const snapshot = await f.read(); await f.save();
    await expect(f.save(slabKey, draft(), snapshot)).rejects.toThrow('工程证据已更新');
    const fresh = await f.read(); f.files.set('lv-1/structure_slab.csv', f.files.get('lv-1/structure_slab.csv')! + '\n');
    await expect(f.save(slabKey, draft(), fresh)).rejects.toThrow('已变化');
  });

  it('retains a diagnostic for missing model IDs instead of dropping those rows from the report', async () => {
    const f = await fixture(); await f.save();
    f.files.set('lv-1/structure_slab.csv', f.files.get('lv-1/structure_slab.csv')! + '\n,未编号楼板,0.3');
    const report = await f.run();
    expect(report.results).toContainEqual(expect.objectContaining({ object: null, status: 'indeterminate',
      reason: expect.stringContaining('缺少编号'), diagnosis: { blockers: ['input-conflict'] } }));
  });

  it('preserves unrelated records and rejects duplicate or mismatched/inactive tool contracts', async () => {
    const f = await fixture(); const original = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    await f.save(); const stored = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    for (const key of ['doorUses', 'clearHeightAreas', 'spaceRelations']) expect(stored[key]).toEqual(original[key]);
    stored.measurements.push(stored.measurements.find((fact: { concept: string; object: { scope: string } }) => fact.concept === slab && fact.object.scope === 'lv-1'));
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(stored));
    await expect(f.save()).rejects.toThrow('重复');
    await expect(readMeasurementReview(f.ds, { ...slabItem, libraryTool: { ...slabItem.libraryTool!, status: 'draft' } })).rejects.toThrow('已启用');
    await expect(readMeasurementReview(f.ds, { ...slabItem, libraryTool: heightItem.libraryTool })).rejects.toThrow('匹配');
  });
});
