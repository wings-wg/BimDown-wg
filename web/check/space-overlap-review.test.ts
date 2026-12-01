import { describe, expect, it } from 'vitest';
import { offlineModel, offlineRules } from './pal-offline-fixture.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { blankOverlapRoomReview, getOverlapPairReview, getOverlapRoomReview, readOverlapReview,
  saveOverlapPairReview, saveOverlapRoomReview, type OverlapRoomReview } from './space-overlap-review.js';
import { TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { compareModelCheckReports } from './report-comparison.js';

const item = offlineRules().find(item => item.id === 'JT-08')!;
const rule = item.overlapRule!;
const pair = { upper: 'lv-2', lower: 'lv-1', frame: 'local-xy', source: '合成上下层配对及完整清单复核', lowerInventoryConfirmed: true };
const roomDraft = (use: OverlapRoomReview['use'], applies = false): OverlapRoomReview => ({ ...blankOverlapRoomReview,
  use, decision: applies ? 'applies' : 'does-not-apply', applicabilitySource: '合成房间适用范围复核',
  frame: 'local-xy', source: '合成房间用途及轮廓复核', confirmed: true });
async function fixture(baseline = false) {
  const files = offlineModel(baseline ? 'baseline' : 'complete');
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, text: string) => { files.set(path, text); } };
  const read = () => readOverlapReview(ds);
  const saveRoom = async (scope: string, id: string, draft = roomDraft('bathroom', true), snapshot?: Awaited<ReturnType<typeof read>>) =>
    saveOverlapRoomReview(ds, snapshot ?? await read(), scope, id, rule, draft);
  const savePair = async (next = pair, snapshot?: Awaited<ReturnType<typeof read>>) => saveOverlapPairReview(ds, snapshot ?? await read(), next);
  const run = async () => runModelCheck(ds, [item], new Map(), (await readCheckLevels(ds)).raw);
  const finding = async (scope = 'lv-2', id = 'r-1') => (await run()).results.find(row => row.object?.scope === scope && row.object.id === id)!;
  return { files, ds, read, saveRoom, savePair, run, finding };
}

describe('project space overlap review', () => {
  it('builds a missing evidence file through reviewed rooms and pairing, preserves scoped IDs and reruns geometry', async () => {
    const f = await fixture(true);
    await f.saveRoom('lv-1', 'r-1', roomDraft('bedroom'));
    await f.saveRoom('lv-1', 'r-2', roomDraft('living'));
    const saved = await f.saveRoom('lv-2', 'r-1');
    expect(await getOverlapRoomReview(saved, 'lv-2', 'r-1', rule)).toEqual({ saved: true, stale: false, draft: roomDraft('bathroom', true) });
    const before = await f.run();
    expect(await f.finding()).toMatchObject({ status: 'indeterminate' });
    const paired = await f.savePair();
    expect(await getOverlapPairReview(paired, 'lv-2')).toMatchObject({ saved: true, stale: false, draft: pair });
    const after = await f.run();
    expect(await f.finding()).toMatchObject({ status: 'fail', overlap: { pair: { upper: 'lv-2', lower: 'lv-1' }, lowerInventory: 2 } });
    expect(await f.finding('lv-1', 'r-1')).toMatchObject({ status: 'not-applicable' });
    expect(compareModelCheckReports(before, after).runs[0].changes?.evidence).toBe(true);
  });

  it('retains pending uses and prevents a pass when a lower room becomes unresolved', async () => {
    const f = await fixture();
    await f.savePair();
    await f.saveRoom('lv-2', 'r-3');
    expect(await f.finding('lv-2', 'r-3')).toMatchObject({ status: 'pass' });
    await f.saveRoom('lv-1', 'r-1', { ...roomDraft('other'), confirmed: false });
    expect(await f.finding('lv-2', 'r-3')).toMatchObject({ status: 'indeterminate' });
    await f.saveRoom('lv-1', 'r-1', roomDraft('other'));
    expect(await f.finding('lv-2', 'r-3')).toMatchObject({ status: 'pass' });
  });

  it('invalidates saved room use and exclusions after room geometry changes', async () => {
    const f = await fixture();
    await f.saveRoom('lv-1', 'r-1', roomDraft('bedroom'));
    const geometry = JSON.parse(f.files.get('lv-1/space.geojson')!);
    geometry.features[0].geometry.coordinates[0][1][0] += 0.5;
    f.files.set('lv-1/space.geojson', JSON.stringify(geometry));
    const updated = await f.read();
    expect(await getOverlapRoomReview(updated, 'lv-1', 'r-1', rule)).toMatchObject({ stale: true, saved: false });
    expect(await f.finding('lv-1', 'r-1')).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
    expect(await f.finding('lv-2', 'r-3')).toMatchObject({ status: 'indeterminate' });
  });

  it('invalidates pair completeness after adding lower rooms or changing floor elevations and units', async () => {
    for (const mode of ['add-room', 'elevation', 'unit']) {
      const f = await fixture(); await f.savePair();
      if (mode === 'add-room') f.files.set('lv-1/space.csv', f.files.get('lv-1/space.csv')! + '\nr-new,新增房间');
      if (mode === 'elevation') f.files.set('global/level.csv', f.files.get('global/level.csv')!.replace('lv-1,F1,1,0,', 'lv-1,F1,1,-1,'));
      if (mode === 'unit') { const metadata = JSON.parse(f.files.get('project_metadata.json')!); metadata.units = 'mm'; f.files.set('project_metadata.json', JSON.stringify(metadata)); }
      expect(await getOverlapPairReview(await f.read(), 'lv-2')).toMatchObject({ stale: true, draft: { lowerInventoryConfirmed: false } });
      expect(await f.finding('lv-2', 'r-3')).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
    }
  });

  it('rejects incomplete or reversed pairing, invalid use and concurrent or changed-file saves', async () => {
    const f = await fixture(true);
    for (const patch of [{ lowerInventoryConfirmed: false }, { lower: 'lv-2' }, { upper: 'lv-1', lower: 'lv-2' }, { frame: '' }, { source: ' ' }])
      await expect(f.savePair({ ...pair, ...patch })).rejects.toThrow();
    await expect(f.saveRoom('lv-2', 'r-1', roomDraft('bedroom', true))).rejects.toThrow('上层卫生间');
    await expect(f.saveRoom('lv-2', 'r-1', { ...roomDraft('bathroom', true), source: '' })).rejects.toThrow('来源');
    const snapshot = await f.read(); await f.savePair();
    await expect(f.saveRoom('lv-2', 'r-1', undefined, snapshot)).rejects.toThrow('工程证据已更新');
    const fresh = await f.read(); f.files.set('lv-1/space.csv', f.files.get('lv-1/space.csv')! + '\n');
    await expect(f.savePair(pair, fresh)).rejects.toThrow('已变化');
  });

  it('preserves other evidence and permits explicit removal of a lower room use without a silent pass', async () => {
    const f = await fixture();
    const original = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    await f.saveRoom('lv-1', 'r-1', { ...blankOverlapRoomReview, decision: 'does-not-apply', applicabilitySource: '合成排除' });
    const stored = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    for (const key of ['measurements', 'doorUses', 'clearHeightAreas']) expect(stored[key]).toEqual(original[key]);
    expect(stored.spaceRelations.levelPairs).toEqual(original.spaceRelations.levelPairs);
    expect(await f.finding('lv-2', 'r-3')).toMatchObject({ status: 'indeterminate' });
  });

  it('reuses the same reviewed polygons in millimetres and preserves holes and touching edges', async () => {
    const f = await fixture();
    const metadata = JSON.parse(f.files.get('project_metadata.json')!); metadata.units = 'mm';
    f.files.set('project_metadata.json', JSON.stringify(metadata));
    for (const scope of ['lv-1', 'lv-2']) {
      const path = `${scope}/space.geojson`; const data = JSON.parse(f.files.get(path)!);
      for (const feature of data.features) for (const ring of feature.geometry.coordinates) for (const point of ring) {
        point[0] *= 1000; point[1] *= 1000;
      }
      f.files.set(path, JSON.stringify(data));
    }
    await f.savePair();
    await f.saveRoom('lv-2', 'r-1'); await f.saveRoom('lv-2', 'r-2'); await f.saveRoom('lv-2', 'r-3');
    const report = await f.run();
    const statuses = report.results.filter(row => row.object?.scope === 'lv-2').map(row => row.status);
    expect(statuses).toEqual(['fail', 'pass', 'pass', 'pass']);
    const violation = report.results.find(row => row.object?.scope === 'lv-2' && row.object.id === 'r-1');
    expect(violation).toMatchObject({ overlap: { violations: [{ evidence: { area: 1, inputUnit: 'mm' } }] } });
  });

  it('rejects conflicting relation records and stale model revisions', async () => {
    const f = await fixture(); const stored = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    stored.spaceRelations.footprints.push(stored.spaceRelations.footprints[0]);
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(stored));
    await expect(f.read()).rejects.toThrow('重复');
    expect(await f.finding('lv-2', 'r-3')).toMatchObject({ status: 'indeterminate' });
    stored.spaceRelations.footprints.pop(); stored.modelRevision = 'old'; f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(stored));
    await expect(f.read()).rejects.toThrow('modelRevision');
  });
});
