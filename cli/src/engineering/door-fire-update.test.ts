import { describe, expect, it } from 'vitest';
import { freezeDoorFireRule, evaluateDoorFireDesign, type DoorFireReviews } from './door-fire-check.js';
import { createDoorFireReplay } from './door-fire-replay.js';
import { captureDoorFireProjectText } from './door-fire-preflight.js';
import { verifyDoorFireReviewUpdate, type DoorFireReviewUpdate } from './door-fire-update.js';
import { appendEngineeringUpdate, readEngineeringUpdates } from './updates.js';

const object = (id: string) => ({ scope: 'lv-1', table: 'door', id });
const request: DoorFireReviewUpdate = {
  id: 'test-gg12', actor: '合成验收人', time: '2026-12-14T03:00:00Z', object: object('d-target'),
  reference: { outcome: 'fail', source: '独立合成设计复核，目标门明确未配置自闭' },
};
const review = (id: string, closing: boolean): DoorFireReviews['reviews'][number] => ({
  object: object(id), reviewer: '合成证据审核', applicabilitySource: '合成平面图', decision: 'applies',
  phase: '合成阶段', adjacentSpaceUse: '合成楼梯间', fireRating: { value: 'A', basis: 'synthetic', source: '合成门表' },
  selfClosing: { value: closing, source: '合成设计说明' },
});

async function bundle(reviews: DoorFireReviews['reviews'], inModel = 'synthetic-1', edition = 'synthetic-1') {
  const files = new Map([
    ['global/level.csv', 'id\nlv-1\n'], ['lv-1/door.csv', 'id\nd-target\nd-other\n'],
    ['project_metadata.json', JSON.stringify({ engineering_revision: inModel })],
  ]);
  const snapshot = await captureDoorFireProjectText(path => files.get(path));
  const rule = await freezeDoorFireRule({ id: 'GG-12', ratingBasis: 'synthetic', acceptedRatings: ['A'],
    rejectedRatings: [], selfClosingRequired: true, applicability: '合成门',
    source: { document: '合成设计依据', locator: '1', edition, text: '合成 A 等级须配置自闭。' } }, '合成规则审核');
  const packet = { modelVersion: snapshot.preflight.modelVersion, ruleVersion: rule.version, reviews };
  const report = await evaluateDoorFireDesign(rule, packet, snapshot.preflight);
  return createDoorFireReplay(snapshot, packet, report);
}
const json = JSON.stringify;

describe('GG-12 reviewed data update', () => {
  it('records validated acceptance even when the independent engineering verdict is fail and retains the rollback anchor', async () => {
    const baseline = await bundle([review('d-other', true)]);
    const candidate = await bundle([review('d-target', false), review('d-other', true)]);
    const result = await verifyDoorFireReviewUpdate(json(baseline), json(candidate), request);
    expect(result).toMatchObject({ accepted: true, issues: [], target: { before: { status: 'indeterminate' },
      after: { status: 'fail' } }, rollbackTarget: { bundleDigest: baseline.digest, reportDigest: baseline.expected.digest } });
    expect(result.ledger.events.map(event => event.kind)).toEqual(['request', 'change', 'observation']);
    expect(readEngineeringUpdates(result.ledger)[0]).toMatchObject({ status: 'observed', version: candidate.digest });
    const rollback = appendEngineeringUpdate(result.ledger, { id: 'test-rollback', requestId: request.id,
      actor: '合成验收人', time: request.time, kind: 'rollback', restoredVersion: result.rollbackTarget.bundleDigest,
      reason: '合成回退演练' });
    expect(readEngineeringUpdates(rollback)[0]).toMatchObject({ status: 'rolled-back', version: baseline.digest });
  });

  it('records rejection for reference mismatch or unrelated review changes, preserving a previous ledger', async () => {
    const baseline = await bundle([review('d-other', true)]);
    const candidate = await bundle([review('d-target', false), review('d-other', true)]);
    const first = await verifyDoorFireReviewUpdate(json(baseline), json(candidate), request);
    const changed = await bundle([review('d-target', true), review('d-other', true), review('absent', true)]);
    const result = await verifyDoorFireReviewUpdate(json(baseline), json(changed), { ...request, id: 'test-reject' }, first.ledger);
    expect(result).toMatchObject({ accepted: false, issues: [
      { code: 'target-reference-mismatch', object: request.object },
      { code: 'other-door-changed', object: object('absent') },
      { code: 'unresolved-changed' },
    ] });
    expect(result.ledger.events.map(event => event.kind)).toEqual(['request', 'change', 'observation', 'request', 'reject']);
    expect(first.ledger.events).toHaveLength(3);
  });

  it('rejects a rule replacement and a target that was already determinate', async () => {
    const baseline = await bundle([review('d-target', true)]);
    const candidate = await bundle([review('d-target', false)], 'synthetic-1', 'revised');
    const rejected = await verifyDoorFireReviewUpdate(json(baseline), json(candidate), request);
    expect(rejected).toMatchObject({ accepted: false, issues: [
      { code: 'rule-changed' }, { code: 'target-not-pending', object: request.object },
    ] });
    expect(rejected.ledger.events.map(event => event.kind)).toEqual(['request', 'reject']);
    await expect(verifyDoorFireReviewUpdate(json(baseline), json(candidate), {
      ...request, reference: { ...request.reference, source: '' },
    })).rejects.toThrow('独立参考');
  });
});
