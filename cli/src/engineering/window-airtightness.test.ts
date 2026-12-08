import { expect, it } from 'vitest';
import { objectId } from './model-catalog.js';
import { compileWindowAirtightness, evaluateWindowAirtightness, verifyWindowAirtightnessUpdate } from './window-airtightness.js';

const rule = { id: 'JN-02' as const, source: { document: '合成规则', locator: '用例 1', text: '适用住宅外窗的气密性不低于 6 级。' },
  minimumGrade: 6, basis: '合成分级规则 v1', applicability: '已复核外窗等级分支', reviewer: '合成审核' };
const scope = [1, 2, 3].map(id => ({ object: { scope: `lv-${id}`, table: 'window', id: 'w-1' },
  revitUniqueId: `window-${id}`, decision: id === 3 ? 'excluded' as const : 'applies' as const,
  source: '合成适用性复核', ownerRevitUniqueId: 'type-1', observationSource: `合成检测报告 ${id}`, observationGrade: id === 2 ? 5 : 6 }));
function evidence(revision: string, exported: boolean) {
  return { revision, windowKeys: scope.map(row => objectId(row.object)), document: { version: 1, modelRevision: revision,
    measurements: [], applicability: [], observations: scope.map(row => ({
      object: row.object, revitUniqueId: row.revitUniqueId, modelFacts: { typeRevitUniqueId: row.ownerRevitUniqueId,
        ...(exported && { windowAirtightness: { type: { status: 'observed', scope: 'type', ownerRevitUniqueId: row.ownerRevitUniqueId,
          grade: row.observationGrade, source: row.observationSource, basis: rule.basis } } }) },
    })) } };
}
const acceptance = { id: 'jn02-export', actor: '合成验收', time: '2026-12-08T00:00:00Z',
  references: scope.map((row, i) => ({ revitUniqueId: row.revitUniqueId, source: '独立合成判定',
    status: (['pass', 'fail', 'not-applicable'] as const)[i] })) };

it('以同一审核规则回放补导，产生台账并保留缺证、通过、不通过及排除', () => {
  const before = evidence('old', false), after = evidence('new', true);
  const result = verifyWindowAirtightnessUpdate(rule, scope, before, after, acceptance);
  expect(result.accepted).toBe(true);
  expect(result.baseline.rows.map(row => row.status)).toEqual(['indeterminate', 'indeterminate', 'not-applicable']);
  expect(result.candidate.rows.map(row => row.status)).toEqual(['pass', 'fail', 'not-applicable']);
  expect(result.ledger.events.map(row => row.kind)).toEqual(['request', 'change', 'observation']);
  expect(result.rollbackTarget).toBe(result.ledger.events[0].kind === 'request' && result.ledger.events[0].baseline);
});

it('拦截 PAL 错阈值、未审核规则、过期数据和有冲突的实例与类型', () => {
  expect(() => compileWindowAirtightness({ ...rule, minimumGrade: 7 })).toThrow(/一致/);
  const after = evidence('new', true);
  expect(evaluateWindowAirtightness({ ...rule, reviewer: undefined }, scope, after).rows[0].reason).toBe('rule-review-required');
  expect(evaluateWindowAirtightness(rule, scope, { ...after, revision: 'other' }).rows[0].reason).toBe('invalid-or-stale-evidence');
  const air = after.document.observations[0].modelFacts.windowAirtightness!;
  const conflict = { ...air, instance: { ...air.type, scope: 'instance', ownerRevitUniqueId: 'window-1', grade: 3 } };
  Object.assign(after.document.observations[0].modelFacts, { windowAirtightness: conflict });
  expect(evaluateWindowAirtightness(rule, scope, after).rows[0].reason).toBe('conflicting-instance-and-type');
  const result = verifyWindowAirtightnessUpdate(rule, scope, evidence('old', false), after, acceptance);
  expect(result.accepted).toBe(false);
  expect(result.ledger.events.map(row => row.kind)).toEqual(['request', 'reject']);
});

it('等级或依据与审核记录不同会要求复核', () => {
  const after = evidence('new', true);
  const value = after.document.observations[0].modelFacts.windowAirtightness!.type;
  value.grade = 7;
  expect(evaluateWindowAirtightness(rule, scope, after).rows[0].reason).toBe('observation-review-required');
  value.basis = '另一分级口径';
  expect(evaluateWindowAirtightness(rule, scope, after).rows[0].reason).toBe('incompatible-grading-basis');
});
