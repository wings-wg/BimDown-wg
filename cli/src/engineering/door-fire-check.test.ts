import { describe, expect, it } from 'vitest';
import { diagnoseDoorFireProjectText } from './door-fire-preflight.js';
import { evaluateDoorFireDesign, freezeDoorFireRule, mergeDoorFireReviews, type DoorFireReviews } from './door-fire-check.js';

const criteria = {
  id: 'GG-12' as const,
  source: { document: '合成项目技术要求', locator: '合成条目 1', edition: '合成版 1',
    text: '合成适用门采用 FIXTURE-A 且具自闭配置。按本次合成分类，FIXTURE-B 明确不满足。' },
  applicability: '合成清单中经复核的户门',
  ratingBasis: 'synthetic-designation-basis',
  acceptedRatings: ['FIXTURE-A'], rejectedRatings: ['FIXTURE-B'], selfClosingRequired: true,
};
const object = (id: string, scope = 'lv-1') => ({ scope, id, table: 'door' });
const review = (id: string, rating = 'FIXTURE-A', selfClosing = true, scope = 'lv-1') => ({
  object: object(id, scope), decision: 'applies' as const, reviewer: '合成复核人', applicabilitySource: '合成平面图 A',
  phase: '合成设计阶段', adjacentSpaceUse: '合成楼梯间',
  fireRating: { value: rating, source: '合成设计门表', basis: criteria.ratingBasis },
  selfClosing: { value: selfClosing, source: '合成防火设计说明' },
});
function project(observations: unknown[] = []) {
  return new Map([
    ['project_metadata.json', '{"engineering_revision":"fixture-1"}'],
    ['global/level.csv', 'id\nlv-1\nlv-2\n'],
    ['lv-1/door.csv', 'id\nd-1\nd-2\nd-3\nd-4\nd-5\n'],
    ['lv-2/door.csv', 'id\nd-1\n'],
    ['engineering_evidence.json', JSON.stringify({ version: 1, modelRevision: 'fixture-1', observations,
      measurements: [], applicability: [] })],
  ]);
}
const read = (files: Map<string, string>) => diagnoseDoorFireProjectText(path => files.get(path));

describe('GG-12 reviewed design check', () => {
  it('uses reviewed applicability and independent design evidence with scoped doors', async () => {
    const rule = await freezeDoorFireRule(criteria, '合成审核');
    const preflight = await read(project());
    const input: DoorFireReviews = { modelVersion: preflight.modelVersion, ruleVersion: rule.version, reviews: [
      review('d-1'), review('d-2', 'FIXTURE-A', false), review('d-3', 'FIXTURE-B'), review('d-4', 'unclassified'),
      { ...review('d-5'), decision: 'excluded' },
      review('d-missing'),
    ] };
    const report = await evaluateDoorFireDesign(rule, input, preflight);
    expect(report.rows.map(row => [row.object, row.status, row.reason])).toEqual([
      [object('d-1'), 'pass', 'reviewed-design-comparison'],
      [object('d-2'), 'fail', 'reviewed-design-comparison'],
      [object('d-3'), 'fail', 'reviewed-design-comparison'],
      [object('d-4'), 'indeterminate', 'rating-designation-unclassified'],
      [object('d-5'), 'not-applicable', 'reviewed-exclusion'],
      [object('d-1', 'lv-2'), 'indeterminate', 'applicability-review-missing'],
      [object('d-missing'), 'indeterminate', 'door-not-in-model'],
    ]);
    expect(report.rows[1]).toMatchObject({ checks: { rating: 'pass', selfClosing: 'fail' } });
    expect(report.rows[2]).toMatchObject({ checks: { rating: 'fail', selfClosing: 'pass' } });
    expect(await evaluateDoorFireDesign(rule, input, await read(project()))).toEqual(report);
  });

  it('blocks candidate, changed rule and stale project reviews', async () => {
    const rule = await freezeDoorFireRule(criteria, '合成审核');
    const files = project();
    const preflight = await read(files);
    const input = { modelVersion: preflight.modelVersion, ruleVersion: rule.version, reviews: [review('d-1')] };
    const candidate = await freezeDoorFireRule(criteria);
    expect((await evaluateDoorFireDesign(candidate, input, preflight)).rows[0].reason).toBe('rule-review-required');
    await expect(evaluateDoorFireDesign({ ...rule, criteria: { ...criteria, selfClosingRequired: false } },
      input, preflight)).rejects.toThrow('冻结版本不一致');
    files.set('lv-1/door.csv', 'id,name\nd-1,changed\n');
    expect((await evaluateDoorFireDesign(rule, input, await read(files))).rows[0].reason).toBe('review-version-mismatch');
    await expect(freezeDoorFireRule({ ...criteria, rejectedRatings: criteria.acceptedRatings }, '合成审核')).rejects.toThrow();
    await expect(evaluateDoorFireDesign(rule, { ...input, reviews: [review('d-1'), review('d-1')] }, preflight))
      .rejects.toThrow('重复');
  });

  it('resumes a packet without overwriting conflicts or mixing doors with equal short IDs', async () => {
    const rule = await freezeDoorFireRule(criteria, '合成审核');
    const projectFiles = project();
    projectFiles.set('lv-1/door.csv', 'id\nd-1\nd-2\nd-3\nd-3\n');
    const findings = await read(projectFiles);
    const base = { modelVersion: findings.modelVersion, ruleVersion: rule.version };
    const current = { ...base, reviews: [review('d-1'), review('d-2')] };
    const equalWithDifferentOrdering = Object.fromEntries(Object.entries(review('d-2')).reverse()) as DoorFireReviews['reviews'][number];
    const incoming = { ...base, reviews: [
      review('d-1', 'FIXTURE-B'), equalWithDifferentOrdering, review('d-1', 'FIXTURE-A', false, 'lv-2'),
      review('d-3'), review('unknown'),
    ] };
    const merged = await mergeDoorFireReviews(current, incoming, findings);
    expect(merged).toEqual({ packet: { ...base, reviews: [...current.reviews, incoming.reviews[2]] },
      added: 1, unchanged: 1, conflicts: [object('d-1')], unbound: [object('d-3'), object('unknown')] });
    expect(current.reviews).toHaveLength(2);
    const repeated = await mergeDoorFireReviews(merged.packet, incoming, findings);
    expect(repeated.packet).toBe(merged.packet);
    expect(repeated).toMatchObject({ added: 0, unchanged: 2 });
    await expect(mergeDoorFireReviews(current, { ...incoming, ruleVersion: 'other' }, findings)).rejects.toThrow('不一致');
    await expect(mergeDoorFireReviews(current, { ...incoming, modelVersion: 'other' }, findings)).rejects.toThrow('不一致');
    await expect(mergeDoorFireReviews(current, { ...base, reviews: [review('d-1'), review('d-1')] }, findings)).rejects.toThrow('重复');
    const invalid = { ...review('d-1', 'FIXTURE-A', false, 'lv-2'),
      selfClosing: { value: 'false' as unknown as boolean, source: '错误类型' } };
    await expect(mergeDoorFireReviews(current, { ...base, reviews: [invalid] }, findings)).rejects.toThrow('无法载入表单');
  });

  it('requires a documented resolution when the adopted value differs from raw evidence', async () => {
    const rule = await freezeDoorFireRule(criteria, '合成审核');
    const findings = await read(project([{ object: object('d-1'), modelFacts: {
      doorFireProtection: {
        fireRating: { source: 'IFC', instance: { status: 'observed', value: 'FIXTURE-B' } },
        selfClosing: { source: 'IFC', instance: { status: 'observed', value: true } },
      },
    } }]));
    const saved = review('d-1');
    const execute = async () => (await evaluateDoorFireDesign(rule,
      { ruleVersion: rule.version, modelVersion: findings.modelVersion, reviews: [saved] }, findings)).rows[0];
    expect(await execute()).toMatchObject({ status: 'indeterminate', reason: 'observation-conflict-unresolved' });
    Object.assign(saved.fireRating, { conflictResolution: '采用经复核的设计门表替代旧模型候选。' });
    expect(await execute()).toMatchObject({ status: 'pass', observation: { file: 'engineering_evidence.json', index: 0 } });
    saved.fireRating.basis = 'incompatible-basis';
    expect(await execute()).toMatchObject({ status: 'indeterminate', reason: 'rating-basis-mismatch' });
    saved.fireRating.basis = criteria.ratingBasis;
    expect((await evaluateDoorFireDesign(rule, { ruleVersion: rule.version, modelVersion: findings.modelVersion,
      reviews: [{ ...saved, selfClosing: undefined }] }, findings)).rows[0]).toMatchObject({
      status: 'indeterminate', reason: 'self-closing-review-missing',
    });
  });
});
