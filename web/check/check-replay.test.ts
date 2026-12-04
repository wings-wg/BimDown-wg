import { describe, expect, it } from 'vitest';
import { offlineModel, offlineRules } from './pal-offline-fixture.js';
import { readCheckLevels, readCheckRooms } from './check-model.js';
import { fingerprint } from './fingerprint.js';
import { readCheckReplay, replayModelCheck, runModelCheckWithReplay } from './check-replay.js';

async function fixture() {
  const files = offlineModel('complete');
  const ds = { fetchText: async (path: string) => files.get(path) ?? null };
  const { raw } = await readCheckLevels(ds);
  const capture = async () => {
    const result = await runModelCheckWithReplay(ds, offlineRules(), new Map(), raw);
    if (!result.replay) throw new Error('Synthetic fixture must produce a replay package');
    return { ...result, replay: result.replay };
  };
  return { files, ds, raw, capture };
}
async function resign(value: Awaited<ReturnType<typeof readCheckReplay>>) {
  for (const file of value.files) file.digest = await fingerprint(file.text);
  value.digest = await fingerprint({ kind: value.kind, version: value.version, inputs: value.inputs,
    files: value.files.map(({ path, text, digest }) => [path, text === null, digest]), expected: value.expected });
  return value;
}
describe('self-contained model-check replay', () => {
  it('captures six rules, active tools and all read dependencies and reproduces the complete report without the project', async () => {
    const f = await fixture(); const { replay, report } = await f.capture();
    expect(replay.files).toContainEqual(expect.objectContaining({ path: 'engineering_evidence.json', text: expect.any(String) }));
    expect(replay.files.some(file => file.path === 'lv-1/door.csv')).toBe(true);
    expect(replay.files.some(file => file.text === null)).toBe(true);
    f.files.clear();
    const restored = await replayModelCheck(JSON.stringify(replay));
    expect(restored.status).toBe('match');
    expect(await fingerprint(restored.report)).toBe(await fingerprint(report));
    expect(restored.report.results.some(row => row.status === 'fail')).toBe(true);
    expect(restored.report.results.some(row => row.status === 'indeterminate')).toBe(true);
    expect(restored.report.feasibility).toEqual(report.feasibility);
  });

  it('uses the old report projection for historical v1 snapshots', async () => {
    const f = await fixture(); const { replay, report } = await f.capture();
    const { feasibility: _feasibility, ...legacyReport } = report;
    delete replay.expected.reportSchema;
    replay.expected.reportDigest = await fingerprint(legacyReport);
    const result = await replayModelCheck(await resign(replay));
    expect(result.status).toBe('match');
    expect(result.report.feasibility).toEqual(report.feasibility);
  });

  it('retains pending clauses as data while replaying the executable rules', async () => {
    const f = await fixture();
    const pending = { id: 'PENDING-1', title: '尚无工具的合成条款', reason: '缺少已注册工具',
      plan: { kind: 'blocked', gap: 'missing-tool', reason: '缺少已注册工具' } as const,
      source: { document: '合成需求表', locator: '第2行', text: '合成不可执行需求' } };
    const captured = await runModelCheckWithReplay(f.ds, [offlineRules()[0], pending], new Map(), f.raw);
    const result = await replayModelCheck(captured.replay);
    expect(result.status).toBe('match');
    expect(result.report.pending).toMatchObject([{ id: pending.id, status: 'indeterminate', reason: pending.reason }]);
    expect(result.report.feasibility.results).toContainEqual(expect.objectContaining({
      ruleId: pending.id, state: 'unsupported-tool', phase: 'rule-binding', object: null,
      blockers: [{ code: 'missing-tool', action: 'supply-tool' }],
    }));
  });

  it('retains explicit session storey and temporary room review inputs', async () => {
    const f = await fixture();
    const { levels } = await readCheckLevels(f.ds); const rooms = await readCheckRooms(f.ds, levels);
    const packet = await runModelCheckWithReplay(f.ds, offlineRules().filter(item => ['JT-01', 'JT-02'].includes(item.id)),
      new Map([['lv-1', { mode: 'manual', height: '3.1', source: '合成建筑剖面' }]]), f.raw,
      { snapshot: rooms.snapshot, entries: new Map([[JSON.stringify(['lv-1', 'r-1']), { applicability: 'applies', minimumHeight: '2.2',
        usableArea: '12', lowAreas: { 2.6: '4' }, source: '合成复核' }]]) });
    expect((await replayModelCheck(packet.replay)).status).toBe('match');
  });

  it('rejects tampered file contents or execution inputs before replay', async () => {
    const f = await fixture(); const { replay } = await f.capture();
    const changed = structuredClone(replay); changed.files.find(file => file.path === 'engineering_evidence.json')!.text += ' ';
    await expect(replayModelCheck(changed)).rejects.toThrow('文件摘要不一致');
    const changedRule = structuredClone(replay); changedRule.inputs.items[0].rule!.threshold += 1;
    await expect(replayModelCheck(changedRule)).rejects.toThrow('输入或清单摘要不一致');
  });

  it('refuses missing dependencies, duplicate files and unsafe paths even when the manifest hash is recomputed', async () => {
    const f = await fixture(); const { replay } = await f.capture();
    const incomplete = structuredClone(replay); incomplete.files = incomplete.files.filter(file => file.path !== 'engineering_evidence.json');
    await expect(replayModelCheck(await resign(incomplete))).rejects.toThrow('缺少执行依赖');
    const duplicate = structuredClone(replay); duplicate.files.push(duplicate.files[0]);
    await expect(replayModelCheck(await resign(duplicate))).rejects.toThrow('重复');
    const unsafe = structuredClone(replay); unsafe.files[0].path = '../../private.csv';
    await expect(replayModelCheck(await resign(unsafe))).rejects.toThrow('文件路径');
  });

  it('allows only approved fixed primitives and rejects multiple rule bindings or duplicate review inputs', async () => {
    const f = await fixture(); const { replay } = await f.capture();
    const unknown = structuredClone(replay); const target = unknown.inputs.items.find(item => item.libraryTool)!;
    (target.libraryTool!.recipe as { operation: string }).operation = 'shell';
    await expect(replayModelCheck(await resign(unknown))).rejects.toThrow('未注册工具');
    const multiple = structuredClone(replay); multiple.inputs.items[0].clearHeightRule = multiple.inputs.items[1].clearHeightRule;
    await expect(replayModelCheck(await resign(multiple))).rejects.toThrow('多个执行绑定');
    const duplicate = structuredClone(replay); duplicate.inputs.choices = [['lv-1', { mode: 'pending' }], ['lv-1', { mode: 'excluded' }]];
    await expect(replayModelCheck(await resign(duplicate))).rejects.toThrow('楼层选择重复');
  });

  it('reports a different result digest without declaring compliance or mutating the source project', async () => {
    const f = await fixture(); const before = JSON.stringify([...f.files]); const { replay } = await f.capture();
    replay.expected.reportDigest = '0'.repeat(64);
    const result = await replayModelCheck(await resign(replay));
    expect(result.status).toBe('different'); expect(result.report.results.length).toBeGreaterThan(0);
    expect(JSON.stringify([...f.files])).toBe(before);
  });

  it('keeps ordinary checks available when an otherwise valid model exceeds snapshot file limits', async () => {
    const f = await fixture();
    const count = 2500;
    const levels = 'id,name,elevation\n' + Array.from({ length: count }, (_, i) => `L${i},F${i},${i * 3}`).join('\n');
    f.files.set('global/level.csv', levels);
    const { raw } = await readCheckLevels(f.ds);
    const result = await runModelCheckWithReplay(f.ds, offlineRules().filter(item => item.id === 'JT-02'), new Map(), raw);
    expect(result.replay).toBeUndefined(); expect(result.replayUnavailable).toContain('文件过多');
    expect(result.report.results).toMatchObject([{ object: null, status: 'indeterminate' }]);
  });

  it('detects source changes during capture rather than combining model versions', async () => {
    const f = await fixture(); let reads = 0;
    const moving = { fetchText: async (path: string) => {
      if (path === 'project_metadata.json' && ++reads > 1) return f.files.get(path)! + '\n';
      return f.ds.fetchText(path);
    } };
    await expect(runModelCheckWithReplay(moving, offlineRules(), new Map(), f.raw)).rejects.toThrow('核查期间变化');
  });
});
