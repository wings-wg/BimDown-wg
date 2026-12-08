import { expect, it } from 'vitest';
import { objectId } from './model-catalog.js';
import { compileSlabCover, evaluateSlabCover, verifySlabCoverUpdate, type SlabCoverTarget } from './slab-cover.js';

const rule = { id: 'JG-07' as const, source: { document: '合成设计说明', locator: '算例一', text: '所选楼板面的保护层设计值不小于 20 mm。' },
  minimumMm: 20, reviewer: '合成审核', applicability: '合成环境类别、楼板及指定面' };
const object = { scope: 'lv-1', table: 'structure_slab', id: 'ss-1' };
const targets: SlabCoverTarget[] = (['top', 'bottom', 'other'] as const).map(face => ({
  object, revitUniqueId: 'synthetic-slab', source: '合成逐面复核', face, decision: face === 'other' ? 'excluded' : 'applies',
}));
const top = { status: 'observed', distanceMm: 20, coverTypeUniqueId: 'cover-top', source: 'CLEAR_COVER_TOP' };
const bottom = { status: 'observed', distanceMm: 19.99, coverTypeUniqueId: 'cover-bottom', source: 'CLEAR_COVER_BOTTOM' };
function snapshot(revision: string, reinforcementCover?: { top: object; bottom: object }) {
  return { revision, objectKeys: [objectId(object)], document: { version: 1, modelRevision: revision, measurements: [], applicability: [],
    observations: [{ object, revitUniqueId: 'synthetic-slab', modelFacts: { reinforcementCover } }] } };
}
const acceptance = { id: 'synthetic-jg07', actor: '合成验收', time: '2026-12-08T00:00:00Z',
  references: targets.map((row, i) => ({ revitUniqueId: row.revitUniqueId, face: row.face, source: '独立合成对照',
    status: (['pass', 'fail', 'not-applicable'] as const)[i] })) };

it('补导后按同一板的不同面判定，保留排除并生成更新事件', () => {
  const result = verifySlabCoverUpdate(rule, targets, snapshot('old'), snapshot('new', { top, bottom }), acceptance);
  expect(result.accepted).toBe(true);
  expect(result.baseline.rows.map(row => row.reason)).toEqual(['missing-cover-export', 'missing-cover-export', 'reviewed-exclusion']);
  expect(result.candidate.rows.map(row => row.status)).toEqual(['pass', 'fail', 'not-applicable']);
  expect(result.ledger.events.map(row => row.kind)).toEqual(['request', 'change', 'observation']);
});

it('保持过期、无设置、无效类型和来源错配为无法判断，错误更新入账为拒绝', () => {
  const updated = snapshot('new', { top: { status: 'missing' }, bottom: { ...bottom, source: 'CLEAR_COVER_TOP' } });
  expect(evaluateSlabCover(rule, targets, updated).rows.map(row => row.reason)).toEqual([
    'missing-revit-cover-setting', 'unresolved-cover-type', 'reviewed-exclusion',
  ]);
  expect(evaluateSlabCover(rule, targets, { ...updated, revision: 'stale' }).rows[0].reason).toBe('invalid-or-stale-evidence');
  expect(verifySlabCoverUpdate(rule, targets, snapshot('old'), updated, acceptance).ledger.events.map(row => row.kind))
    .toEqual(['request', 'reject']);
  expect(() => compileSlabCover({ ...rule, minimumMm: 25 })).toThrow(/一致/);
});
