import { describe, expect, it } from 'vitest';
import { offlineModel, offlineRules } from './pal-offline-fixture.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { blankStoreyHeightDraft, consecutiveStoreyPairs, getStoreyHeightDraft, indexStoreyHeightReviews, readStoreyHeightReview,
  saveConsecutiveStoreyReviews, saveStoreyHeightReview, type StoreyHeightDraft } from './storey-height-review.js';
import { TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { compareModelCheckReports } from './report-comparison.js';

const item = offlineRules().find(item => item.id === 'JT-01')!;
const rule = item.rule!;
const draft: StoreyHeightDraft = { ...blankStoreyHeightDraft, mode: 'upper', upperLevelId: 'lv-2', source: '合成建筑完成面标高配对与适用性复核' };
async function fixture() {
  const files = offlineModel('complete');
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, text: string) => { files.set(path, text); } };
  const read = () => readStoreyHeightReview(ds);
  const save = async (next = draft, id = 'lv-1', selectedRule = rule, snapshot?: Awaited<ReturnType<typeof read>>) =>
    saveStoreyHeightReview(ds, snapshot ?? await read(), id, selectedRule, next);
  const run = async (items = [item]) => runModelCheck(ds, items, new Map(), (await readCheckLevels(ds)).raw);
  const finding = async (id = 'lv-1') => (await run()).results.find(row => row.object?.id === id)!;
  return { files, ds, read, save, run, finding };
}

describe('project storey height review', () => {
  it('previews the A-F pair across an S-F datum and does not use it until reviewed', async () => {
    const f = await fixture();
    f.files.set('global/level.csv', 'id,name,elevation\nlv-1,A-F1（0.000）,0\nstructure,S-F2（2.730）,2.73\nlv-2,A-F2（2.800）,2.8\nroof,S-RF（5.000）,5');
    const snapshot = await f.read();
    expect(consecutiveStoreyPairs(snapshot, rule).map(({ lower, upper, heightM }) =>
      [lower.id, upper.id, heightM])).toEqual([['lv-1', 'lv-2', 2.8]]);
    expect(await f.finding()).toMatchObject({ status: 'indeterminate' });
    await saveConsecutiveStoreyReviews(f.ds, snapshot, rule, '合成建筑标高剖面复核');
    expect(await f.finding()).toMatchObject({ status: 'fail', evidence: { normalizedValue: 2.8 } });
    expect(await f.finding('structure')).toMatchObject({ status: 'indeterminate' });
  });

  it('批量保存明确的连续楼层，保留人工记录及中间标高待核', async () => {
    const f = await fixture();
    f.files.set('global/level.csv', 'id,name,elevation\nlv-1,F1,0\nlv-2,F2,3\nlv-3,F3,6\naux,夹层,7\nlv-4,F4,9\nlv-5,F5,12\nroof,屋顶,15');
    await f.save(draft);
    const snapshot = await f.read();
    expect(consecutiveStoreyPairs(snapshot, rule).map(({ lower, upper }) => [lower.id, upper.id]))
      .toEqual([['lv-2', 'lv-3'], ['lv-4', 'lv-5']]);
    const saved = await saveConsecutiveStoreyReviews(f.ds, snapshot, rule, '共同剖面依据');
    expect(await getStoreyHeightDraft(saved, 'lv-1', rule)).toMatchObject({ saved: true, draft: { source: draft.source } });
    expect(await f.finding('lv-2')).toMatchObject({ status: 'pass', evidence: { normalizedValue: 3 } });
    expect(await f.finding('lv-3')).toMatchObject({ status: 'indeterminate' });
    await expect(saveConsecutiveStoreyReviews(f.ds, snapshot, rule, '已过期预览')).rejects.toThrow('工程证据已更新');
  });
  it('keeps suggestions pending until saved and restores a rule-scoped architectural pair at equality', async () => {
    const f = await fixture();
    expect(await f.finding()).toMatchObject({ status: 'indeterminate' });
    const pending = await getStoreyHeightDraft(await f.read(), 'lv-1', rule);
    expect(pending).toMatchObject({ saved: false, draft: { mode: 'upper', upperLevelId: 'lv-2', source: '' } });
    const before = await f.run(); const saved = await f.save();
    expect(await getStoreyHeightDraft(saved, 'lv-1', rule)).toEqual({ saved: true, stale: false, draft });
    const after = await f.run();
    expect(await f.finding()).toMatchObject({ status: 'pass', evidence: { normalizedValue: 3, dataSource: draft.source } });
    expect(compareModelCheckReports(before, after).runs[0].changes?.evidence).toBe(true);
    expect(await f.finding('lv-2')).toMatchObject({ status: 'indeterminate' });
  });

  it('supports manual metres and explicit exclusions without replacing other evidence', async () => {
    const f = await fixture(); const original = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    await f.save({ ...blankStoreyHeightDraft, mode: 'manual', height: '2.99', source: '已复核建筑层高剖面' });
    expect(await f.finding()).toMatchObject({ status: 'fail', evidence: { normalizedValue: 2.99 } });
    await f.save({ ...blankStoreyHeightDraft, mode: 'excluded', source: '屋面标高点不在适用范围' }, 'lv-4');
    expect(await f.finding('lv-4')).toMatchObject({ status: 'not-applicable' });
    const stored = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    for (const key of ['measurements', 'applicability', 'spaceRelations', 'doorUses']) expect(stored[key]).toEqual(original[key]);
    expect(stored.storeyHeightReviews).toHaveLength(2);
  });

  it('binds rule versions separately and does not apply another rule’s floor decisions', async () => {
    const f = await fixture(); await f.save();
    const otherRule = { ...rule, id: 'OTHER', version: '2', threshold: 3.1 };
    const report = await f.run([item, { ...item, id: otherRule.id, rule: otherRule }]);
    expect(report.results.find(row => row.ruleId === rule.id && row.object?.id === 'lv-1')).toMatchObject({ status: 'pass' });
    expect(report.results.find(row => row.ruleId === otherRule.id && row.object?.id === 'lv-1')).toMatchObject({ status: 'indeterminate' });
    await f.save(draft, 'lv-1', otherRule);
    const updated = await f.run([item, { ...item, id: otherRule.id, rule: otherRule }]);
    expect(updated.results.find(row => row.ruleId === otherRule.id && row.object?.id === 'lv-1')).toMatchObject({ status: 'fail' });
    expect(await getStoreyHeightDraft(await f.read(), 'lv-1', { ...rule, version: 'new' })).toMatchObject({ saved: false });
  });

  it('invalidates paired reviews on level, unit or intermediate-datum changes and overrides ephemeral choices', async () => {
    for (const mode of ['upper', 'unit', 'insert']) {
      const f = await fixture(); await f.save();
      if (mode === 'upper') f.files.set('global/level.csv', f.files.get('global/level.csv')!.replace('lv-2,F2,2,3,', 'lv-2,F2,2,3.2,'));
      if (mode === 'insert') f.files.set('global/level.csv', f.files.get('global/level.csv')! + '\nintermediate,中间标高,10,1.5,other,architectural-finish,,剖面');
      if (mode === 'unit') { const value = JSON.parse(f.files.get('project_metadata.json')!); value.units = 'mm'; f.files.set('project_metadata.json', JSON.stringify(value)); }
      expect(await getStoreyHeightDraft(await f.read(), 'lv-1', rule)).toMatchObject({ stale: true, saved: false });
      const { raw } = await readCheckLevels(f.ds);
      const output = await runModelCheck(f.ds, [item], new Map([['lv-1', { mode: 'manual', height: '3.5', source: '会话输入' }]]), raw);
      expect(output.results.find(row => row.object?.id === 'lv-1')).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
    }
  });

  it('invalidates exclusions and manual reviews on the selected level change but keeps unrelated changes isolated', async () => {
    const f = await fixture(); await f.save({ ...blankStoreyHeightDraft, mode: 'manual', height: '3.1', source: '手工测量' });
    await f.save({ ...blankStoreyHeightDraft, mode: 'excluded', source: '排除机房顶' }, 'lv-4');
    f.files.set('global/level.csv', f.files.get('global/level.csv')!.replace('lv-4,屋顶,4,9,', 'lv-4,屋顶,4,9.1,'));
    expect(await f.finding()).toMatchObject({ status: 'pass' });
    expect(await f.finding('lv-4')).toMatchObject({ status: 'indeterminate' });
    f.files.set('global/level.csv', f.files.get('global/level.csv')!.replace('lv-1,F1,1,0,', 'lv-1,更新楼层,1,0,'));
    expect(await f.finding()).toMatchObject({ status: 'indeterminate' });
  });

  it('preserves the same exact height boundary for decimal metre and millimetre elevations', async () => {
    for (const [units, lower, upper] of [['m', 1.1, 4.1], ['mm', 1100, 4100]] as const) {
      const f = await fixture();
      const model = JSON.parse(f.files.get('project_metadata.json')!); model.units = units;
      f.files.set('project_metadata.json', JSON.stringify(model));
      f.files.set('global/level.csv', `id,name,elevation,elevation_basis\nlv-1,F1,${lower},architectural-finish\nlv-2,F2,${upper},architectural-finish`);
      await f.save();
      expect(await f.finding()).toMatchObject({ status: 'pass', evidence: { normalizedValue: 3, unit: 'm' } });
    }
  });

  it('rejects invalid pairs, numeric values, missing sources and concurrent model/evidence changes', async () => {
    const f = await fixture();
    for (const next of [{ ...draft, source: '' }, { ...draft, upperLevelId: 'lv-1' },
      ...['', '0', '-1', 'Infinity'].map(height => ({ ...blankStoreyHeightDraft, mode: 'manual' as const, height, source: '测试' }))])
      await expect(f.save(next)).rejects.toThrow();
    const old = await f.read(); await f.save();
    await expect(f.save(draft, 'lv-1', rule, old)).rejects.toThrow('工程证据已更新');
    const current = await f.read(); f.files.set('global/level.csv', f.files.get('global/level.csv')! + '\n');
    await expect(f.save(draft, 'lv-1', rule, current)).rejects.toThrow('楼层或单位已变化');
  });

  it('blocks duplicate/malformed persisted records rather than reverting to candidate elevations', async () => {
    const f = await fixture(); await f.save(); const value = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    value.storeyHeightReviews.push(value.storeyHeightReviews[0]); f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(value));
    await expect(f.save()).rejects.toThrow('重复');
    expect(await f.finding()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['input-conflict'] } });
    value.storeyHeightReviews[0].reviewFingerprint = 'invalid'; f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(value));
    expect(indexStoreyHeightReviews(value.storeyHeightReviews).invalid).toBe(true);
    expect(await f.finding()).toMatchObject({ status: 'indeterminate' });
  });
});
