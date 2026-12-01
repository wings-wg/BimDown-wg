import { describe, expect, it } from 'vitest';
import { importJsonRules } from './check-import.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { blankDwellingReview, editDwellingReviewRow, getDwellingReview, parseDwellingReviewPaste,
  readDwellingReviewEvidence, saveDwellingReview, type DwellingReview } from './dwelling-review.js';
import { TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { compareModelCheckReports } from './report-comparison.js';

const item = importJsonRules(JSON.stringify({ rules: [{ id: 'ZT-08', version: 'synthetic-1', reviewed: true,
  kind: 'dwelling-count-minimum', profile: 'accessible-dwellings', minimumCount: 1, minimumFraction: { numerator: 2, denominator: 100 },
  applicability: '合成整项目住宅范围', source: { document: '合成验收规则', locator: '第1项', text: '至少1套且不少于总户数2%' } }] }))[0];
const rule = item.dwellingMinimumRule!;
const rows = (total = 51) => Array.from({ length: total }, (_, index) => ({ building: index % 2 ? 'B2' : 'B1',
  id: String(Math.floor(index / 2) + 1), accessible: index === 0, confirmed: true, source: '合成套型逐户复核' }));
const draft = (): DwellingReview => ({ ...blankDwellingReview, decision: 'applies', applicabilitySource: '合成项目适用性复核',
  minimumCount: '1', numerator: '2', denominator: '100', basisConfirmed: true, basisSource: '合成项目批准条件及版本',
  complete: true, expectedCount: '51', scopeSource: '合成整项目范围确认', countSource: '独立核定户数表', dwellings: rows() });

async function fixture() {
  const files = new Map([['project_metadata.json', JSON.stringify({ units: 'm', project_number: 'P-1', engineering_revision: 'housing-1' })]]);
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, text: string) => { files.set(path, text); } };
  const read = () => readDwellingReviewEvidence(ds);
  const save = async (next = draft(), evidence?: Awaited<ReturnType<typeof read>>) => saveDwellingReview(ds, evidence ?? await read(), rule, next);
  const run = async () => runModelCheck(ds, [item], new Map(), (await readCheckLevels(ds)).raw);
  return { files, ds, read, save, run };
}

describe('project dwelling review', () => {
  it('persists and restores independent totals, scoped household IDs and reviewed basis; reruns exact rounding', async () => {
    const f = await fixture();
    const pending = await f.run();
    const saved = await f.save();
    expect(getDwellingReview(saved, rule)).toEqual({ saved: true, draft: draft() });
    const failed = await f.run();
    expect(failed.results[0]).toMatchObject({ status: 'fail', dwellingCount: { total: 51, required: 2, accessible: 1, shortfall: 1 } });
    const next = draft(); next.dwellings[1].accessible = true;
    await f.save(next);
    const passed = await f.run();
    expect(passed.results[0]).toMatchObject({ status: 'pass', dwellingCount: { total: 51, required: 2, accessible: 2 } });
    expect(compareModelCheckReports(failed, passed).changes).toContainEqual(expect.objectContaining({ before: 'fail', after: 'pass' }));
    expect(compareModelCheckReports(pending, passed).runs[0].changes?.evidence).toBe(true);
    const equivalent = { ...next, numerator: '1', denominator: '50' };
    await f.save(equivalent);
    expect((await f.run()).results[0].status).toBe('pass');
  });

  it('keeps unresolved classifications indeterminate and allows completing them later', async () => {
    const f = await fixture();
    const next = draft();
    next.dwellings[0] = { ...next.dwellings[0], accessible: null, confirmed: false, source: '' };
    await f.save(next);
    expect((await f.run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-dwelling-classification'] } });
    next.dwellings[0] = { ...next.dwellings[0], accessible: true, confirmed: true, source: '后补复核图' };
    await f.save(next);
    expect((await f.run()).results[0].status).toBe('fail');
  });

  it('never replaces the independent total with list length or releases duplicate or unreviewed scope', async () => {
    const f = await fixture();
    for (const next of [
      { ...draft(), expectedCount: '50' }, { ...draft(), expectedCount: '' }, { ...draft(), complete: false },
      { ...draft(), dwellings: [rows()[0], rows()[0]], expectedCount: '2' },
      { ...draft(), scopeSource: '' }, { ...draft(), countSource: ' ' }, { ...draft(), expectedCount: '0', dwellings: [] },
    ]) {
      await expect(f.save(next)).rejects.toThrow();
      expect(f.files.has(TOOL_EVIDENCE_PATH)).toBe(false);
    }
  });

  it('requires independently confirmed matching basis and sources', async () => {
    const f = await fixture();
    for (const patch of [{ minimumCount: '' }, { minimumCount: '2' }, { numerator: '3' }, { denominator: '0' },
      { basisConfirmed: false }, { basisSource: ' ' }, { applicabilitySource: '' }])
      await expect(f.save({ ...draft(), ...patch })).rejects.toThrow();
    const invalidRow = draft(); invalidRow.dwellings[0].source = '';
    await expect(f.save(invalidRow)).rejects.toThrow('已确认住户');
    expect(f.files.has(TOOL_EVIDENCE_PATH)).toBe(false);
  });

  it('preserves other evidence and explicitly excludes the project without requiring a list', async () => {
    const f = await fixture();
    const excluded = { ...blankDwellingReview, decision: 'does-not-apply' as const, applicabilitySource: '合成排除依据' };
    await f.save(excluded);
    expect((await f.run()).results[0]).toMatchObject({ status: 'not-applicable' });
    const value = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    value.observations = [{ preserve: true }]; value.countInventories = { preserve: true };
    value.applicability.push({ object: { scope: 'lv-1', table: 'door', id: 'd-1' }, ruleId: 'other', ruleVersion: '1',
      applicability: '其他条款', decision: 'applies', source: '其他适用性依据' });
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(value));
    await f.save();
    const saved = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    expect(saved).toMatchObject({ observations: value.observations, countInventories: value.countInventories,
      applicability: expect.arrayContaining([value.applicability[1]]) });
    const inventory = saved.dwellingInventory;
    await f.save(excluded);
    expect(JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!).dwellingInventory).toEqual(inventory);
  });

  it('refuses stale metadata, stale revisions, competing saves and duplicate decisions', async () => {
    const f = await fixture(); await f.save();
    const snapshot = await f.read();
    f.files.set(TOOL_EVIDENCE_PATH, snapshot.raw + '\n');
    await expect(f.save(draft(), snapshot)).rejects.toThrow('工程证据已更新');
    const current = await f.read();
    f.files.set('project_metadata.json', current.metadata + '\n');
    await expect(f.save(draft(), current)).rejects.toThrow('项目资料已变化');
    const value = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    value.applicability.push(value.applicability[0]);
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(value));
    await expect(f.save()).rejects.toThrow('适用性记录重复');
    value.modelRevision = 'old'; f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(value));
    await expect(f.read()).rejects.toThrow('modelRevision');
    expect((await f.run()).results[0].status).toBe('indeterminate');
  });

  it('imports paste as candidates including a pending row with an empty source; rejects ambiguous input', () => {
    const imported = parseDwellingReviewPaste('幢号\t户号\t无障碍分类\t来源\nB1\t101\t是\t图纸\nB2\t101\t待核\t');
    expect(imported).toEqual([{ building: 'B1', id: '101', accessible: true, source: '图纸', confirmed: false },
      { building: 'B2', id: '101', accessible: null, source: '', confirmed: false }]);
    for (const text of ['B1\t101\t是\t图纸', '幢号\t户号\t无障碍分类\t来源\nB1\t101\t疑似\t图纸',
      '幢号\t户号\t无障碍分类\t来源\nB1\t101\t是']) expect(() => parseDwellingReviewPaste(text)).toThrow();
    for (const patch of [{ building: 'B2' }, { id: '102' }, { accessible: false }, { source: '修改来源' }])
      expect(editDwellingReviewRow(rows()[0], patch).confirmed).toBe(false);
    expect(editDwellingReviewRow(imported[0], { confirmed: true }).confirmed).toBe(true);
    expect(editDwellingReviewRow(imported[1], { confirmed: true }).confirmed).toBe(false);
  });

  it('requires project identity and readable evidence; a new rule version requires a new applicability review', async () => {
    const f = await fixture();
    f.files.set('project_metadata.json', JSON.stringify({ engineering_revision: 'housing-1' }));
    await expect(f.read()).rejects.toThrow('project_number');
    f.files.set('project_metadata.json', JSON.stringify({ project_number: 'P-1', engineering_revision: 'housing-1' }));
    f.files.set(TOOL_EVIDENCE_PATH, '');
    await expect(f.read()).rejects.toThrow('无法读取');
    f.files.delete(TOOL_EVIDENCE_PATH);
    await f.save();
    const changed = getDwellingReview(await f.read(), { ...rule, version: 'synthetic-2' });
    expect(changed).toMatchObject({ saved: false, draft: { decision: '', basisConfirmed: false, dwellings: rows() } });
    f.files.set('project_metadata.json', JSON.stringify({ project_number: 'P-2', engineering_revision: 'housing-1' }));
    await expect(f.save()).rejects.toThrow('项目范围无效');
    expect((await f.run()).results[0].status).toBe('indeterminate');
  });

  it('loads incomplete and duplicated inventories for correction without approving them', async () => {
    const f = await fixture(); await f.save();
    const value = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    value.dwellingInventory.complete = false;
    value.dwellingInventory.dwellings[1] = value.dwellingInventory.dwellings[0];
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(value));
    const loaded = getDwellingReview(await f.read(), rule);
    expect(loaded.draft.complete).toBe(false);
    await expect(f.save(loaded.draft)).rejects.toThrow('重复户号');
    expect((await f.run()).results[0].status).toBe('indeterminate');
  });
});
