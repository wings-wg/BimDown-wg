import { describe, expect, it } from 'vitest';
import type { CheckItem } from './check-import.js';
import { readCheckLevels, readCheckRooms, runModelCheck } from './check-model.js';
import { blankClearHeightDraft, clearHeightReviewDraft, clearHeightReviewKey, clearHeightRoomFingerprint,
  readClearHeightReviews, saveClearHeightReview } from './clear-height-review.js';
import type { ClearHeightRule } from './core/clear-height.js';
import { TOOL_EVIDENCE_PATH } from './tool-evidence.js';

const rule: ClearHeightRule = { id: 'JT-02', version: 'fixture-v1', kind: 'clear-height-with-local-exception', reviewed: true,
  source: { document: 'Synthetic check', locator: 'Fixture', text: 'Room clearance and limited low-height area' },
  applicability: 'Synthetic ordinary rooms', nominalHeight: 2.6, minimumHeight: 2.2,
  maxLowAreaFraction: { numerator: 1, denominator: 3 } };
const next = { ...rule, id: 'JT-other', nominalHeight: 2.7 };
const item = (clearHeightRule: ClearHeightRule): CheckItem => ({ id: clearHeightRule.id, title: clearHeightRule.id,
  source: clearHeightRule.source, clearHeightRule });
const object = { scope: 'lv-1', table: 'space' as const, id: 'r-1' };
const draft = { ...blankClearHeightDraft, decision: 'applies' as const, applicabilitySource: 'DWG-1 · bedroom',
  boundaryRef: 'NET-1/lv-1/r-1', minimumHeight: '2.2', usableArea: '12', lowArea: '4', source: 'Analysis Q-01' };

async function fixture() {
  const modelRevision = 'synthetic-v1';
  const metadata = JSON.stringify({ units: 'm', engineering_revision: modelRevision });
  const levelsFile = 'id,name,elevation\nlv-1,F1,0\nlv-2,F2,3';
  const roomFile = 'id,name,x,y\nr-1,Room,1,1';
  const sidecar = { version: 1, modelRevision, planarFrame: 'fixture', measurements: [], applicability: [],
    roomPlacement: [{ unrelated: true }] };
  const files = new Map([['project_metadata.json', metadata], ['global/level.csv', levelsFile],
    ['lv-1/space.csv', roomFile], ['lv-2/space.csv', roomFile], [TOOL_EVIDENCE_PATH, JSON.stringify(sidecar)]]);
  const writes: string[] = [];
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    listFiles: async () => [...files.keys()], saveFile: async (path: string, text: string) => { writes.push(path); files.set(path, text); } };
  const load = async (scope = 'lv-1') => {
    const levels = await readCheckLevels(ds);
    const floor = (await readCheckRooms(ds, levels.levels)).data.find(row => row.level.id === scope)!;
    return { modelRevision, snapshot: { modelRevision, evidence: files.get(TOOL_EVIDENCE_PATH) ?? null,
      modelFiles: new Map([['project_metadata.json', levels.raw[0]], ['global/level.csv', levels.raw[1]],
        [`${floor.path}.csv`, floor.raw[0]], [`${floor.path}.geojson`, floor.raw[1]]]) },
      digest: await clearHeightRoomFingerprint(floor.level, levels.unit, floor.byId.get(object.id)!) };
  };
  const save = async (input = draft) => {
    const { snapshot, digest } = await load();
    return saveClearHeightReview(ds, object, rule, digest, input, snapshot);
  };
  const run = async (rules = [rule]) => runModelCheck(ds, rules.map(item), new Map(), (await readCheckLevels(ds)).raw);
  return { ds, files, writes, sidecar, load, save, run };
}

describe('project room clear-height review', () => {
  it('saves and reloads scoped evidence for execution with its boundary, source and rule-specific fingerprint', async () => {
    const { ds, sidecar, load, save, run, writes } = await fixture();
    const before = await run([rule, next]);
    await save();
    const { modelRevision } = await load();
    const stored = await readClearHeightReviews(ds, modelRevision);
    expect(JSON.parse(stored.raw!)).toMatchObject(sidecar);
    expect(clearHeightReviewDraft(stored.entries.get(clearHeightReviewKey(object, rule))!)).toEqual(draft);
    const after = await run([rule, next]);
    expect(after.results.map(row => [row.ruleId, row.object?.scope, row.status])).toEqual([
      ['JT-02', 'lv-1', 'pass'], ['JT-02', 'lv-2', 'indeterminate'],
      ['JT-other', 'lv-1', 'indeterminate'], ['JT-other', 'lv-2', 'indeterminate'],
    ]);
    expect(after.results[0]).toMatchObject({ applicabilitySource: draft.applicabilitySource, clearHeightEvidence: {
      usableArea: 12, lowArea: 4, binding: { boundaryRef: draft.boundaryRef, minimum: { value: 2.2, unit: 'm', source: draft.source } },
    } });
    expect(after.clauseTrace[0].execution?.evidence).not.toBe(before.clauseTrace[0].execution?.evidence);
    expect(after.clauseTrace[1].execution?.evidence).toBe(before.clauseTrace[1].execution?.evidence);
    expect(writes).toEqual([TOOL_EVIDENCE_PATH]);
    await save({ ...draft, lowArea: '4.01' });
    expect((await run()).results[0]).toMatchObject({ status: 'fail', reason: expect.stringContaining('低净高面积占比') });
  });

  it('requires a common boundary and rejects contradictory input or competing file changes', async () => {
    const { ds, files, writes, save, load } = await fixture();
    await expect(save({ ...draft, boundaryRef: ' ' })).rejects.toThrow('使用面积边界编号');
    await expect(save({ ...draft, minimumHeight: '2.6' })).rejects.toThrow('最低净高达到常规限值');
    const { snapshot, digest } = await load();
    const saveFromSnapshot = () => saveClearHeightReview(ds, object, rule, digest, draft, snapshot);
    const changed = snapshot.evidence + '\n';
    files.set(TOOL_EVIDENCE_PATH, changed);
    await expect(saveFromSnapshot()).rejects.toThrow('工程证据已更新');
    files.set(TOOL_EVIDENCE_PATH, snapshot.evidence!);
    files.set('lv-1/space.csv', files.get('lv-1/space.csv')!.replace('Room', 'Replaced room'));
    await expect(saveFromSnapshot()).rejects.toThrow('房间或楼层记录已变化');
    expect(writes).toEqual([]);
  });

  it('blocks duplicate and stale reviews, including exclusions, and allows an explicit fresh review', async () => {
    const { ds, files, save, run, load } = await fixture();
    const exclusion = { ...blankClearHeightDraft, decision: 'sloped' as const, applicabilitySource: 'DWG-S1 · roof slope' };
    const { snapshot, digest } = await load();
    const saved = await saveClearHeightReview(ds, object, rule, digest, exclusion, snapshot);
    expect((await run()).results[0]).toMatchObject({ status: 'not-applicable', applicabilitySource: exclusion.applicabilitySource });
    const sidecar = JSON.parse(saved.raw);
    sidecar.roomClearHeightReviews.push(saved.review);
    files.set(TOOL_EVIDENCE_PATH, JSON.stringify(sidecar));
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['input-conflict'] } });
    await expect(save()).rejects.toThrow('重复的净高复核');
    files.set(TOOL_EVIDENCE_PATH, saved.raw);
    files.set('lv-1/space.geojson', JSON.stringify({ type: 'FeatureCollection', features: [
      { type: 'Feature', properties: { id: 'r-1' }, geometry: { type: 'Point', coordinates: [2, 1] } },
    ] }));
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-height-boundary'] } });
    await save();
    expect((await run()).results[0].status).toBe('pass');
    files.set('project_metadata.json', '{"units":"m","engineering_revision":"later"}');
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['invalid-evidence'] } });
  });
});
