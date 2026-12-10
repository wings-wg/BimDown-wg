import { describe, expect, it } from 'vitest';
import { offlineModel, offlineRules } from './pal-offline-fixture.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { importJsonRules } from './check-import.js';
import { replayModelCheck, runModelCheckWithReplay } from './check-replay.js';
import { blankDoorWidthReview, doorClearWidthCandidate, doorReviewFingerprint, getDoorWidthReview, readDoorWidthReviewEvidence, saveDoorWidthReview,
  type DoorWidthReview } from './door-width-review.js';
import { compileDoorWidthRuleV1, DOOR_WIDTH, type DoorUse } from './door-width.js';
import { objectId, readScopedObjectRows, readScopedToolMeasurements, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { compareModelCheckReports } from './report-comparison.js';

async function fixture(empty = false) {
  const files = offlineModel('complete');
  files.set('lv-2/door.csv', 'id,name,width\nd-1,二层门,1');
  if (empty) files.delete(TOOL_EVIDENCE_PATH);
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, content: string) => { files.set(path, content); } };
  const data = await readCheckLevels(ds);
  const level = data.levels[0];
  const inventory = await readScopedObjectRows(ds, [level], ['door']);
  const target = inventory.objects.get(objectId({ scope: level.id, table: 'door', id: 'd-1' }))!;
  const item = offlineRules().find(item => item.id === 'JT-12')!;
  const rule = item.doorWidthRule!;
  const modelFiles = new Map([['project_metadata.json', data.raw[0]], ['global/level.csv', data.raw[1]],
    [`${level.id}/door.csv`, inventory.sources[0].text]]);
  const read = () => readDoorWidthReviewEvidence(ds, data.raw[0]);
  const run = () => runModelCheck(ds, [item], new Map(), data.raw);
  const draft: DoorWidthReview = { ...blankDoorWidthReview, decision: 'applies', applicabilitySource: '合成范围确认',
    use: 'entrance', width: '900', unit: 'mm', openingAngle: '90', measurementLine: '开启90度测线A',
    setupSource: '合成门表与开启详图（含五金）', widthSource: '合成实测记录' };
  const save = async (next = draft, evidence?: Awaited<ReturnType<typeof read>>) =>
    saveDoorWidthReview(ds, target, level, rule, evidence ?? await read(), modelFiles, next);
  return { files, ds, data, level, target, item, rule, modelFiles, read, run, save, draft };
}

describe('project door clear-width review', () => {
  it('uses only the complete matching Revit instance sample for prefill, leaving decisions unconfirmed', async () => {
    const f = await fixture(true);
    const observation = { object: f.target.object, revitUniqueId: 'test-door', modelFacts: {
      nominalWidthM: 0.9, doorClearWidthSample: { status: 'unreviewed', ownerRevitUniqueId: 'test-door',
        widthM: 0.865, openingAngleDeg: 90, measurementLine: 'A-01', sourceReference: '测量记录 DW1' },
    } };
    const document = { version: 1, modelRevision: JSON.parse(f.data.raw[0]!).engineering_revision,
      observations: [observation], measurements: [], applicability: [] };
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(document));
    const evidence = await f.read();
    expect(doorClearWidthCandidate(evidence, f.target)).toMatchObject({ width: '0.865', unit: 'm',
      openingAngle: '90', measurementLine: 'A-01', widthSource: expect.stringContaining('DW1') });
    expect(doorClearWidthCandidate(evidence, f.target)).not.toHaveProperty('decision');
    expect(evidence.parsed.facts.size).toBe(0);
    observation.modelFacts.doorClearWidthSample.ownerRevitUniqueId = 'another-door';
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(document));
    expect(doorClearWidthCandidate(await f.read(), f.target)).toBeUndefined();
  });

  it('applies four frozen branches only to version-matched reviews and replays their evidence', async () => {
    const f = await fixture();
    const input = { id: f.rule.id, applicability: f.rule.applicability,
      source: { document: '合成规则', edition: '001', locator: 'JT-12',
        text: '户门有效通行净宽不应小于900mm；居室门有效通行净宽至少0.8m；厨房门有效通行净宽不少于800毫米；卫生间门有效通行净宽至少0.7m。' } };
    const candidate = await compileDoorWidthRuleV1(input);
    const approved = await compileDoorWidthRuleV1(input, '合成审核');
    const checkItems = (rule: typeof approved, tools = [f.item.libraryTool!]) => importJsonRules(JSON.stringify({ rules: [rule] }), tools);
    expect(checkItems(candidate)[0].doorWidthRule).toBeUndefined();
    expect(checkItems(approved, [])[0].doorWidthRule).toBeUndefined();
    const items = checkItems(approved);
    const run = () => runModelCheck(f.ds, items, new Map(), f.data.raw);
    expect((await run()).feasibility.results[0]).toMatchObject({ state: 'stale-version' });
    const save = async (draft: DoorWidthReview) => saveDoorWidthReview(f.ds, f.target, f.level, approved, await f.read(), f.modelFiles, draft);
    for (const use of Object.keys(approved.thresholds) as DoorUse[]) {
      const limit = approved.thresholds[use];
      const exact = { ...f.draft, use, width: String(limit * 1000), unit: 'mm' as const };
      await save(exact);
      expect((await run()).results[0]).toMatchObject({ status: 'pass', threshold: limit,
        doorUse: { use, measurementLine: f.draft.measurementLine }, doorThresholdQuote: approved.semantics.quotes[use] });
      await save({ ...exact, width: String(limit * 1000 - 1) });
      expect((await run()).results[0]).toMatchObject({ status: 'fail', threshold: limit });
    }
    await save(f.draft);
    const captured = await runModelCheckWithReplay(f.ds, items, new Map(), f.data.raw);
    expect(await replayModelCheck(captured.replay)).toMatchObject({ status: 'match' });
    const otherFloor = captured.report.results.find(row => row.object?.scope === 'lv-2' && row.object.id === 'd-1');
    expect(otherFloor).toMatchObject({ status: 'indeterminate' });
    const evidence = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    const width = evidence.measurements.find((fact: { concept: string; object: { scope: string; id: string } }) =>
      fact.concept === DOOR_WIDTH && fact.object.scope === 'lv-1' && fact.object.id === 'd-1');
    const use = evidence.doorUses.find((record: { object: { scope: string; id: string } }) => record.object.scope === 'lv-1' && record.object.id === 'd-1');
    delete width.doorReviewFingerprint;
    delete use.doorReviewFingerprint;
    width.measurementGroup = '错测线';
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(evidence));
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('测线不一致') });
  });
  it('round trips reviewed width and setup without changing other evidence or another floor', async () => {
    const f = await fixture();
    const original = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    const before = await f.run();
    const evidence = await f.save();
    expect(getDoorWidthReview(evidence, f.target, f.rule, await doorReviewFingerprint(f.level, f.target.row)))
      .toEqual({ draft: f.draft, saved: true, stale: false });
    const stored = JSON.parse(evidence.raw);
    expect(stored.measurements.filter((fact: { concept: string }) => fact.concept !== DOOR_WIDTH))
      .toEqual(original.measurements.filter((fact: { concept: string }) => fact.concept !== DOOR_WIDTH));
    expect(stored.clearHeightAreas).toEqual(original.clearHeightAreas);
    const report = await f.run();
    expect(report.results[0]).toMatchObject({ status: 'pass', doorUse: { use: 'entrance', openingAngleDeg: 90,
      measurementLine: f.draft.measurementLine }, libraryInputs: [{ value: 900, unit: 'mm', source: f.draft.widthSource }] });
    expect(report.results.find(row => row.object?.scope === 'lv-2')).toMatchObject({ status: 'indeterminate' });
    expect(compareModelCheckReports(before, report).runs[0].changes?.evidence).toBe(true);
    expect((await readScopedToolMeasurements(f.ds, f.item.libraryTool!, [f.target.object]))[0].result).toMatchObject({ value: 0.9 });
  });

  it('uses the reviewed branch for each door use, including equality, and supports explicit exclusion', async () => {
    const f = await fixture(true);
    for (const [use, threshold] of Object.entries(f.rule.thresholds)) {
      const draft = { ...f.draft, use: use as DoorWidthReview['use'], width: String(threshold), unit: 'm' as const };
      await f.save(draft);
      expect((await f.run()).results[0]).toMatchObject({ status: 'pass', doorUse: { use } });
      await f.save({ ...draft, width: String(threshold - 0.001) });
      expect((await f.run()).results[0].status).toBe('fail');
    }
    await f.save({ ...blankDoorWidthReview, decision: 'does-not-apply', applicabilitySource: '合成范围排除' });
    expect((await f.run()).results[0]).toMatchObject({ status: 'not-applicable', applicabilitySource: '合成范围排除' });
  });

  it('rejects incomplete or invalid setup and preserves the evidence on failed saves', async () => {
    const f = await fixture(true);
    for (const patch of [{ width: '' }, { width: '0' }, { width: '-1' }, { width: 'Infinity' }, { openingAngle: '' },
      { openingAngle: '0' }, { openingAngle: '181' }, { measurementLine: ' ' }, { setupSource: ' ' }, { widthSource: '' },
      { use: '' }, { applicabilitySource: '' }]) {
      await expect(f.save({ ...f.draft, ...patch } as DoorWidthReview)).rejects.toThrow();
      expect(f.files.has(TOOL_EVIDENCE_PATH)).toBe(false);
    }
    expect((await f.run()).results[0].status).toBe('indeterminate');
  });

  it('blocks changed files and competing writes; stale decisions including exclusions cannot be reused', async () => {
    const f = await fixture();
    await f.save();
    const evidence = await f.read();
    f.files.set(TOOL_EVIDENCE_PATH, evidence.raw + '\n');
    await expect(f.save(f.draft, evidence)).rejects.toThrow('工程证据已更新');
    await f.save({ ...blankDoorWidthReview, decision: 'does-not-apply', applicabilitySource: '合成排除' });
    f.files.set('lv-1/door.csv', f.files.get('lv-1/door.csv')!.replace('户门', '变更户门'));
    await expect(f.save()).rejects.toThrow('门或楼层记录已变化');
    expect((await f.run()).results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
    expect((await readScopedToolMeasurements(f.ds, f.item.libraryTool!, [f.target.object]))[0].result)
      .toMatchObject({ reason: expect.stringContaining('已变化') });
    f.files.set('lv-1/door.csv', f.modelFiles.get('lv-1/door.csv')!);
    f.files.set('global/level.csv', f.files.get('global/level.csv')!.replace('F1', '变更楼层'));
    const updated = await readCheckLevels(f.ds);
    const report = await runModelCheck(f.ds, [f.item], new Map(), updated.raw);
    expect(report.results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
  });

  it('applies stale-width checks to scalar reuse of the same registered tool', async () => {
    const f = await fixture();
    await f.save();
    const evidence = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    evidence.measurements.find((fact: { concept: string; object: { id: string } }) =>
      fact.concept === DOOR_WIDTH && fact.object.id === 'd-1').doorReviewFingerprint = 'old';
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(evidence));
    const scalar = { ...f.item, doorWidthRule: undefined, rule: { ...f.rule, concept: DOOR_WIDTH,
      targetTable: 'door', operator: '>=' as const, unit: 'm' as const, threshold: 0.9 } };
    const report = await runModelCheck(f.ds, [scalar], new Map(), f.data.raw);
    expect(report.results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
  });

  it('does not release conflicting setup, measurement or duplicate records', async () => {
    const f = await fixture();
    await f.save();
    const stored = f.files.get(TOOL_EVIDENCE_PATH)!;
    for (const mode of ['line', 'width-stamp', 'use-stamp', 'duplicate-use', 'duplicate-width', 'duplicate-decision']) {
      const evidence = JSON.parse(stored);
      const width = evidence.measurements.find((fact: { concept: string; object: { id: string } }) => fact.concept === DOOR_WIDTH && fact.object.id === 'd-1');
      const use = evidence.doorUses.find((fact: { object: { id: string } }) => fact.object.id === 'd-1');
      if (mode === 'line') width.measurementGroup = '另一测线';
      if (mode === 'width-stamp') width.doorReviewFingerprint = 'old';
      if (mode === 'use-stamp') use.doorReviewFingerprint = 'old';
      if (mode === 'duplicate-use') evidence.doorUses.push(use);
      if (mode === 'duplicate-width') evidence.measurements.push(width);
      if (mode === 'duplicate-decision') evidence.applicability.push(evidence.applicability.find((entry: { object: { id: string }; ruleId: string }) => entry.object.id === 'd-1' && entry.ruleId === f.rule.id));
      f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(evidence));
      expect((await f.run()).results[0].status).toBe('indeterminate');
      if (mode.startsWith('duplicate')) await expect(f.save()).rejects.toThrow('重复');
    }
  });
});
