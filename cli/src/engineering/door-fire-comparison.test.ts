import { describe, expect, it } from 'vitest';
import { evaluateDoorFireDesign, freezeDoorFireRule, type DoorFireReviews } from './door-fire-check.js';
import { captureDoorFireProjectText } from './door-fire-preflight.js';
import { createDoorFireReplay } from './door-fire-replay.js';
import { compareDoorFireReplays } from './door-fire-comparison.js';
import { fingerprint } from './fingerprint.js';

const scoped = (id: string, scope = 'lv-1') => ({ id, scope, table: 'door' });
const criterion = {
  id: 'GG-12' as const, ratingBasis: 'synthetic', acceptedRatings: ['A'], rejectedRatings: ['B'],
  selfClosingRequired: true, applicability: '合成门',
  source: { document: '合成条文', locator: '1', edition: '合成版', text: '合成测试只采用 A，且需自闭。' },
};
const review = (object: ReturnType<typeof scoped>, value: boolean, source = '合成门表'): DoorFireReviews['reviews'][number] => ({
  object, reviewer: '合成复核', decision: 'applies', applicabilitySource: '合成平面',
  phase: '合成阶段', adjacentSpaceUse: '合成前室',
  fireRating: { basis: 'synthetic', value: 'A', source },
  selfClosing: { value, source },
});

function model(revision: string, ids: string[], observations: unknown[] = []) {
  return new Map([
    ['global/level.csv', 'id\nlv-1\nlv-2\n'],
    ['project_metadata.json', JSON.stringify({ engineering_revision: revision })],
    ['lv-1/door.csv', 'id\n' + ids.join('\n')],
    ['lv-2/door.csv', 'id\nd-1\n'],
    ['engineering_evidence.json', JSON.stringify({ version: 1, modelRevision: revision,
      observations, measurements: [], applicability: [] })],
  ]);
}

async function bundle(files: Map<string, string>, reviews: DoorFireReviews['reviews']) {
  const capture = await captureDoorFireProjectText(path => files.get(path));
  const rule = await freezeDoorFireRule(criterion, '合成审核');
  const packet = { modelVersion: capture.preflight.modelVersion, ruleVersion: rule.version, reviews };
  const report = await evaluateDoorFireDesign(rule, packet, capture.preflight);
  return createDoorFireReplay(capture, packet, report);
}
const json = JSON.stringify;

describe('GG-12 pairwise replay comparison', () => {
  it('distinguishes verdict and review-only changes within a frozen model', async () => {
    const files = model('synthetic-1', ['d-1', 'd-2']);
    const baseline = await bundle(files, [review(scoped('d-1'), true), review(scoped('d-2'), true)]);
    const candidate = await bundle(files, [
      review(scoped('d-1'), false), review(scoped('d-2'), true, '补充独立复核来源'), review(scoped('off-model'), true),
    ]);
    const report = await compareDoorFireReplays(json(baseline), json(candidate));
    expect(report.counts).toEqual({ paired: 3, changed: 2, verdictChanged: 1, added: 0, removed: 0, identityUnverified: 0 });
    expect(report.findings).toEqual([
      expect.objectContaining({ object: scoped('d-1'), changes: ['verdict', 'checks', 'review'],
        before: expect.objectContaining({ status: 'pass' }), after: expect.objectContaining({ status: 'fail' }) }),
      expect.objectContaining({ object: scoped('d-2'), changes: ['review'] }),
      expect.objectContaining({ object: scoped('d-1', 'lv-2'), changes: [] }),
    ]);
    expect(report.unresolved.candidate).toMatchObject([{ object: scoped('off-model'), reason: 'door-not-in-model' }]);
  });

  it('uses stable unique source identities across model versions and tracks additions and removals', async () => {
    const ifc = (id: string, globalId: string | null, expressId: number) => ({
      object: scoped(id), ifcSourceObjects: [{ globalId, expressId, ifcClass: 'IfcDoor' }],
    });
    const before = model('synthetic-1', ['d-1', 'd-2', 'd-3', 'old'], [
      ifc('d-1', 'stable', 10), ifc('d-2', 'wrong-identity-before', 15), ifc('d-3', null, 21),
    ]);
    const after = model('synthetic-2', ['d-1', 'd-2', 'd-3', 'new'], [
      ifc('d-1', 'stable', 11), ifc('d-2', 'wrong-identity-after', 15), ifc('d-3', null, 21),
    ]);
    const report = await compareDoorFireReplays(json(await bundle(before, [])), json(await bundle(after, [])));
    expect(report.counts).toEqual({ paired: 1, changed: 1, verdictChanged: 0, added: 1, removed: 1, identityUnverified: 3 });
    expect(report.findings.find(row => row.object.id === 'd-1' && row.object.scope === 'lv-1')).toMatchObject({
      kind: 'paired', changes: ['observation'],
    });
    expect(report.findings.find(row => row.object.id === 'd-2')).toMatchObject({ kind: 'identity-unverified', changes: [] });
    expect(report.findings.find(row => row.object.id === 'd-3')).toMatchObject({ kind: 'identity-unverified' });
  });

  it('refuses a broken bundle or a result digest that cannot be reproduced', async () => {
    const before = await bundle(model('one', ['d-1']), []);
    const invalid = structuredClone(before);
    invalid.files[0][1] = 'modified';
    await expect(compareDoorFireReplays(json(before), json(invalid))).rejects.toThrow('更新版复算包无效');
    const { digest: _digest, ...other } = before;
    other.expected.digest = '1'.repeat(64);
    const different = { ...other, digest: await fingerprint(other) };
    await expect(compareDoorFireReplays(json(different), json(different))).rejects.toThrow('基线复算与原报告不一致');
  });
});
