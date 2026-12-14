import { describe, expect, it } from 'vitest';
import { importJsonRules, type CheckItem } from './check-import.js';
import { readCheckLevels, readCheckRooms, runModelCheck } from './check-model.js';
import { replayModelCheck, runModelCheckWithReplay } from './check-replay.js';
import { blankClearHeightDraft, clearHeightReviewDraft, clearHeightReviewKey, clearHeightRoomFingerprint,
  readClearHeightReviews, readRevitClearHeightDraft, saveClearHeightReview } from './clear-height-review.js';
import { compileClearHeightRuleV1, type ClearHeightRule } from './core/clear-height.js';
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
  it('prefills matching Revit analysis and keeps it out of execution until the user saves a review', async () => {
    const { ds, files, writes, sidecar, run, save } = await fixture();
    const revitUniqueId = 'revit-room-1';
    const sample = { status: 'unreviewed', ownerRevitUniqueId: revitUniqueId, belowHeightMetres: 2.6,
      minimumHeightM: 2.6, usableAreaM2: 12, lowAreaM2: 0, boundaryRef: 'CH-01', sourceReference: 'Q-01' };
    const observation = { object, revitUniqueId, modelFacts: { roomClearHeightSample: sample, revitUnboundedHeightM: 3 } };
    const load = (observations: unknown[]) => {
      files.set(TOOL_EVIDENCE_PATH, JSON.stringify({ ...sidecar, observations }));
      return readClearHeightReviews(ds, sidecar.modelRevision);
    };
    const ifc = await load([{ object, ifcSourceObjects: [{ expressId: 17 }], modelFacts: {
      roomClearHeightSample: { ...sample, ownerRevitUniqueId: undefined, ownerExpressId: 17 },
    } }]);
    expect(readRevitClearHeightDraft(ifc, object, 2.6)?.lowArea).toBe('0');
    const evidence = await load([observation]);
    const candidate = readRevitClearHeightDraft(evidence, object, 2.6);
    expect(candidate).toEqual({ minimumHeight: '2.6', usableArea: '12', lowArea: '0', boundaryRef: 'CH-01', source: 'Q-01' });
    expect(readRevitClearHeightDraft(evidence, object, 2.7)).toBeUndefined();
    expect(readRevitClearHeightDraft(evidence, { ...object, scope: 'lv-2' }, 2.6)).toBeUndefined();
    expect((await run()).results[0].status).toBe('indeterminate');
    expect(writes).toEqual([]);
    await save({ ...draft, ...candidate });
    expect((await run()).results[0]).toMatchObject({ status: 'pass', clearHeightEvidence: { lowArea: 0 } });
    for (const invalid of [undefined, { ...sample, ownerRevitUniqueId: 'other-room' }, { ...sample, lowAreaM2: 1 }]) {
      const untrusted = await load([{ ...observation, modelFacts: { ...observation.modelFacts, roomClearHeightSample: invalid } }]);
      expect(readRevitClearHeightDraft(untrusted, object, 2.6)).toBeUndefined();
    }
    expect(readRevitClearHeightDraft(await load([observation, observation]), object, 2.6)).toBeUndefined();
  });
  it('imports a source-bound ruleset and requires a review bound to the exact rule version and usage boundary', async () => {
    const { ds, load, save, run } = await fixture();
    const source = { ...rule.source, edition: 'synthetic-v1', text: '普通卧室和起居室的完成面净高不应低于2.60m。局部净高不应低于2.20m，净高低于2.60m的面积不应超过该房间使用面积的1/3。坡屋顶房间另行核查。' };
    const input = { id: rule.id, source, applicability: rule.applicability };
    const packet = (value: ClearHeightRule) => JSON.stringify({ rules: [value] });
    const candidate = await compileClearHeightRuleV1(input);
    expect(importJsonRules(packet(candidate))[0].clearHeightRule).toBeUndefined();
    const adopted = await compileClearHeightRuleV1(input, '合成审核');
    const items = importJsonRules(packet(adopted));
    const { raw, levels } = await readCheckLevels(ds);
    const inventory = await readCheckRooms(ds, levels);
    const temporary = { snapshot: inventory.snapshot, entries: new Map([[JSON.stringify(['lv-1', 'r-1']), {
      applicability: 'applies' as const, minimumHeight: '2.2', usableArea: '12', lowAreas: { '2.6': '4' }, source: '临时输入',
    }]]) };
    expect((await runModelCheck(ds, items, new Map(), raw, temporary)).results[0].status).toBe('indeterminate');
    await save();
    expect((await run([adopted])).results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('旧规则版本') });
    const { digest, snapshot } = await load();
    await saveClearHeightReview(ds, object, adopted, digest, draft, snapshot);
    const upper = await load('lv-2');
    await saveClearHeightReview(ds, { ...object, scope: 'lv-2' }, adopted, upper.digest,
      { ...blankClearHeightDraft, decision: 'sloped', applicabilitySource: '合成坡屋顶剖面' }, upper.snapshot);
    const captured = await runModelCheckWithReplay(ds, items, new Map(), raw);
    expect(captured.report.results[0]).toMatchObject({ status: 'pass', clearHeightEvidence: { binding: { boundaryRef: draft.boundaryRef } } });
    expect(captured.report.results[1]).toMatchObject({ status: 'not-applicable', reason: expect.stringContaining('另行核查') });
    expect(captured.report.clauseTrace[0]).toMatchObject({ rule: adopted, execution: { ruleVersion: adopted.version } });
    expect(await replayModelCheck(captured.replay)).toMatchObject({ status: 'match' });
    const changed = await compileClearHeightRuleV1({ ...input, source: { ...source, edition: 'synthetic-v2' } }, '合成审核');
    const changedReport = await run([changed]);
    expect(changedReport.results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('旧规则版本') });
    expect(changedReport.feasibility.results[0]).toMatchObject({ state: 'stale-version', blockers: [{ action: 'refresh-binding' }] });
    await expect(run([{ ...adopted, applicability: 'tampered' }])).rejects.toThrow('冻结版本');
  });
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
