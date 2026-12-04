import { describe, expect, it } from 'vitest';
import { STRUCTURAL_DESIGN_LIFE } from './core/index.js';
import { bindPalPlan, importJsonRules } from './check-import.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { validatePalResponse, type PalClause } from './pal-plan.js';
import { readProjectReviewEvidence } from './project-review-evidence.js';
import { getStructuralLifeReview, saveStructuralLifeReview, type StructuralLifeReview } from './structural-design-life.js';
import { compareModelCheckReports } from './report-comparison.js';
import { replayModelCheck, runModelCheckWithReplay } from './check-replay.js';

const clause: PalClause = { id: 'JG-01', target: '结构整体', attribute: '设计使用年限 DesignLife', condition: '低于 50 年 判FAIL',
  limit: '结构设计工作年限不应低于 50 年', applicability: '全部住宅结构', reference: '合成设计依据',
  note: '与建筑、防水、保温设计工作年限分别核查' };
const proposal = { id: clause.id, kind: 'scalar', concept: STRUCTURAL_DESIGN_LIFE,
  scope: 'project-residential-structures', operator: '>=', threshold: '50 年' };
const validate = (candidate = proposal, input = clause) => validatePalResponse(JSON.stringify({ rules: [candidate] }), [input])[0].plan;
const item = bindPalPlan({ id: clause.id, title: clause.target, clause,
  source: { document: '合成工作簿', locator: '第 38 行', text: clause.limit } }, validate());
const rule = item.rule!;
const draft: StructuralLifeReview = { decision: 'applies', applicabilitySource: '项目已确认适用', years: '50',
  source: '合成结构设计说明', coverageSource: '合成住宅结构清单', complete: true };
const metadata = 'project_metadata.json';
const sidecar = 'engineering_evidence.json';

function fixture() {
  const files = new Map([[metadata, JSON.stringify({ project_number: 'P1', engineering_revision: 'test-rev', units: 'mm' })]]);
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, text: string) => { files.set(path, text); } };
  const read = () => readProjectReviewEvidence(ds);
  const save = async (value: StructuralLifeReview, snapshot?: Awaited<ReturnType<typeof read>>) =>
    saveStructuralLifeReview(ds, snapshot ?? await read(), rule, value);
  const run = async () => runModelCheck(ds, [item], new Map(), (await readCheckLevels(ds)).raw);
  return { ds, files, read, save, run };
}

describe('structural design working life', () => {
  it('binds the original year threshold and explicit whole-structure scope', () => {
    expect(rule).toMatchObject({ unit: 'year', threshold: 50, targetTable: 'project', reviewed: false });
    expect(importJsonRules(JSON.stringify({ rules: [rule] }))[0].rule).toBeUndefined();
    expect(importJsonRules(JSON.stringify({ rules: [{ ...rule, reviewed: true }] }))[0].rule).toBeDefined();
    for (const candidate of [{ ...proposal, threshold: '50m' }, { ...proposal, operator: '<=' }, { ...proposal, threshold: '30年' }])
      expect(validate(candidate).kind).toBe('blocked');
    for (const input of [{ ...clause, applicability: '全部楼栋防水层' }, { ...clause, condition: '低于 49 年 判FAIL' },
      { ...clause, note: '部分住宅结构另行判定' }]) expect(validate(proposal, input).kind).toBe('blocked');
  });

  it('stores reviewed scope and source, then reruns a project rule at the threshold and below it', async () => {
    const f = fixture();
    expect((await f.run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-applicability'] } });
    await expect(f.save({ ...draft, complete: false })).rejects.toThrow('全部适用住宅结构');
    await expect(f.save({ ...draft, years: '49.5' })).rejects.toThrow('正整数');
    const saved = await f.save(draft);
    expect(getStructuralLifeReview(saved, rule)).toEqual(draft);
    const before = await f.run();
    expect(before.results[0]).toMatchObject({ status: 'pass', resultScope: 'project',
      object: { scope: 'global', table: 'project', id: 'P1' }, evidence: { normalizedValue: 50, unit: 'year',
        dataSource: '合成结构设计说明 · 覆盖依据 合成住宅结构清单' } });
    const replay = await runModelCheckWithReplay(f.ds, [item], new Map(), (await readCheckLevels(f.ds)).raw);
    expect(await replayModelCheck(JSON.stringify(replay.replay))).toMatchObject({ status: 'match',
      report: { results: [{ status: 'pass', evidence: { normalizedValue: 50, unit: 'year' } }] } });
    await f.save({ ...draft, years: '49' });
    const after = await f.run();
    expect(after.results[0]).toMatchObject({ status: 'fail', evidence: { normalizedValue: 49 } });
    expect(compareModelCheckReports(before, after).runs[0].changes).toEqual({ plan: false, evidence: true, review: false });
  });

  it('rejects bad dimensions, other design-life concepts, incomplete coverage and stale model revisions', async () => {
    const f = fixture();
    await f.save(draft);
    const stored = JSON.parse(f.files.get(sidecar)!);
    for (const patch of [{ unit: 'm' }, { concept: 'building.waterproofing-working-life' }, { complete: false },
      { projectId: 'another-project' }, { confirmed: false }, { coverageSource: '' }]) {
      f.files.set(sidecar, JSON.stringify({ ...stored, structuralDesignLife: { ...stored.structuralDesignLife, ...patch } }));
      const report = await f.run();
      expect(report.results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-structural-design-life'] } });
      expect(report.exportFeedback[0].fields).toContain('structuralDesignLife');
    }
    f.files.set(sidecar, JSON.stringify({ ...stored, modelRevision: 'previous' }));
    expect((await f.run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['invalid-evidence'] } });
  });

  it('preserves an exclusion without a measurement and refuses a competing write', async () => {
    const f = fixture();
    const initial = await f.read();
    const saved = await f.save({ ...draft, decision: 'does-not-apply', years: '', complete: false }, initial);
    expect(saved.parsed.structuralDesignLife).toBeUndefined();
    expect((await f.run()).results[0]).toMatchObject({ status: 'not-applicable', applicabilitySource: draft.applicabilitySource });
    await expect(f.save(draft, initial)).rejects.toThrow('工程证据已更新');
  });
});
