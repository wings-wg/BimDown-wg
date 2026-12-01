import { describe, expect, it } from 'vitest';
import { offlineModel, offlineRules } from './pal-offline-fixture.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { blankMeasurementReview, getMeasurementReview, readMeasurementReview, saveMeasurementReview, type MeasurementReview } from './measurement-review.js';
import { objectId, readScopedToolMeasurements, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { toolId, verifyToolRecipe, type ToolRecipe } from './core/tool-recipes.js';
import { compareModelCheckReports } from './report-comparison.js';

const slab = 'slab.cast-in-place-solid-structural-thickness';
const height = 'space.finished-minimum-clear-height';
const allItems = offlineRules();
const slabItem = allItems.find(item => item.id === 'JG-03')!;
const heightItem = allItems.find(item => item.id === 'JT-03')!;
const slabKey = objectId({ scope: 'lv-1', table: 'structure_slab', id: 's-1' });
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
