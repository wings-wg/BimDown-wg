import { expect, it } from 'vitest';
import { objectId } from './model-catalog.js';
import { compileSlabConcreteGrade, evaluateSlabConcreteGrade, verifySlabConcreteGradeUpdate } from './slab-concrete-grade.js';

const object = { scope: 'lv-1', table: 'structure_slab', id: 'ss-1' };
const rule = { id: 'JG-07' as const, minimumGrade: 'C30', basis: '合成 C 等级体系',
  applicability: '合成结构板适用性', reviewer: '合成审核',
  source: { document: '合成说明', locator: '算例', text: '结构楼板的混凝土强度等级不低于 C30。' } };
const target = { object, revitUniqueId: 'slab-1', decision: 'applies' as const, source: '合成适用性复核',
  materialUniqueId: 'material-1', gradeSource: '结构设计说明 M-1' };
const candidate = { status: 'observed', grade: 'C30', basis: rule.basis, materialUniqueId: target.materialUniqueId,
  source: target.gradeSource, layerIndex: 0, binding: 'designated-layer', structuralAssetClass: 'Concrete' };
function snapshot(revision: string, grade?: object) {
  return { revision, objectKeys: [objectId(object)], document: { version: 1, modelRevision: revision, measurements: [], applicability: [],
    observations: [{ object, revitUniqueId: target.revitUniqueId, modelFacts: { structuralConcreteGrade: grade } }] } };
}

it('补导结构材料等级后通过配对验收并保留原版本摘要', () => {
  const result = verifySlabConcreteGradeUpdate(rule, [target], snapshot('old'), snapshot('new', candidate),
    { id: 'grade-jg07', actor: '合成验收', time: '2026-12-08T00:00:00Z',
      references: [{ revitUniqueId: target.revitUniqueId, status: 'pass', source: '独立参考' }] });
  expect(result.accepted).toBe(true);
  expect(result.baseline.rows[0].reason).toBe('missing-grade-export');
  expect(result.candidate.rows[0]).toMatchObject({ status: 'pass', evidence: { grade: 'C30' } });
  expect(result.ledger.events.map(row => row.kind)).toEqual(['request', 'change', 'observation']);
  expect(evaluateSlabConcreteGrade(rule, [target], snapshot('new', { ...candidate, grade: 'C25' })).rows[0].status).toBe('fail');
});

it('缺设计等级时保留缺口，并拦截分级依据、非混凝土和材料来源冲突', () => {
  const reason = (fact: object) => evaluateSlabConcreteGrade(rule, [target], snapshot('new', fact)).rows[0].reason;
  expect(reason({ status: 'missing-grade', concreteCompressionInternal: 30 })).toBe('missing-revit-material-grade');
  expect(reason({ ...candidate, basis: '另一分级体系' })).toBe('incompatible-grading-basis');
  expect(reason({ ...candidate, structuralAssetClass: 'Metal' })).toBe('invalid-structural-concrete-grade');
  expect(reason({ ...candidate, materialUniqueId: 'incorrect' })).toBe('material-review-required');
  expect(() => compileSlabConcreteGrade({ ...rule, minimumGrade: 'C25' })).toThrow(/一致/);
});

it('跨板、梁、柱和墙按表及楼层独立配对，校验各自的材料绑定', () => {
  const targets = ['structure_slab', 'beam', 'structure_column', 'structure_wall'].map(table => ({
    ...target, object: { ...object, table }, revitUniqueId: table,
  }));
  const observations = targets.map((row, index) => ({
    object: row.object, revitUniqueId: row.revitUniqueId,
    modelFacts: { structuralConcreteGrade: index === 1 || index === 2
      ? { ...candidate, binding: 'instance-structural-material', layerIndex: null, grade: index === 1 ? 'C25' : 'C30' }
      : candidate },
  }));
  const capture = (revision: string, include: boolean) => ({ revision, objectKeys: targets.map(row => objectId(row.object)),
    document: { version: 1, modelRevision: revision, measurements: [], applicability: [],
      observations: include ? observations : observations.map(row => ({ ...row, modelFacts: {} })) } });
  const results = verifySlabConcreteGradeUpdate(rule, targets, capture('old', false), capture('new', true), {
    id: 'grade-mixed', actor: '合成验收', time: '2026-12-08T00:00:00Z',
    references: targets.map(row => ({ revitUniqueId: row.revitUniqueId, status: row.object.table === 'beam' ? 'fail' : 'pass', source: '独立参考' })),
  });
  expect(results.accepted).toBe(true);
  expect(results.candidate.rows.map(row => row.status)).toEqual(['pass', 'fail', 'pass', 'pass']);
  observations[1].modelFacts.structuralConcreteGrade = candidate;
  expect(evaluateSlabConcreteGrade(rule, targets, capture('new', true)).rows[1].reason).toBe('invalid-structural-concrete-grade');
});
