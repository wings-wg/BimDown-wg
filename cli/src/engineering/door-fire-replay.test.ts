import { describe, expect, it } from 'vitest';
import { evaluateDoorFireDesign, freezeDoorFireRule, type DoorFireReviews } from './door-fire-check.js';
import { captureDoorFireProjectText } from './door-fire-preflight.js';
import { createDoorFireReplay, replayDoorFireDesign, type DoorFireReplay } from './door-fire-replay.js';
import { fingerprint } from './fingerprint.js';

async function fixture() {
  const files = new Map([
    ['global/level.csv', 'id\nlv-1\n'],
    ['lv-1/door.csv', 'id\nd-1\n'],
    ['project_metadata.json', '{"engineering_revision":"synthetic"}'],
    ['door_fire_reviews.json', '{"test":"not part of the model snapshot"}'],
  ]);
  const capture = await captureDoorFireProjectText(path => files.get(path));
  const rule = await freezeDoorFireRule({ id: 'GG-12', ratingBasis: '合成', acceptedRatings: ['synthetic-A'],
    rejectedRatings: [], selfClosingRequired: true, applicability: '合成适用门', source: {
      document: '合成设计条件', edition: '合成版 1', locator: '测试',
      text: '合成门须配置自闭，合成等级 synthetic-A 可采用。',
    } }, '合成审核人');
  const reviews: DoorFireReviews = { modelVersion: capture.preflight.modelVersion, ruleVersion: rule.version, reviews: [{
    object: { scope: 'lv-1', table: 'door', id: 'd-1' },
    decision: 'applies', reviewer: '合成复核人', applicabilitySource: '合成平面',
    phase: '合成设计', adjacentSpaceUse: '合成楼梯间',
    fireRating: { value: 'synthetic-A', basis: '合成', source: '合成设计门表' },
    selfClosing: { value: false, source: '合成设计说明' },
  }] };
  const report = await evaluateDoorFireDesign(rule, reviews, capture.preflight);
  return { files, report, bundle: await createDoorFireReplay(capture, reviews, report) };
}

async function encode(packet: DoorFireReplay) {
  const { digest: _digest, ...body } = packet;
  return JSON.stringify({ ...body, digest: await fingerprint(body) });
}

describe('GG-12 offline replay', () => {
  it('reproduces an engineering failure independently of the original project', async () => {
    const { files, report, bundle } = await fixture();
    files.clear();
    expect(bundle.files).toContainEqual(['engineering_evidence.json', null]);
    expect(bundle.files.some(([path]) => path === 'door_fire_reviews.json')).toBe(false);
    expect(report.rows[0]).toMatchObject({ status: 'fail', checks: { selfClosing: 'fail' } });
    expect(await replayDoorFireDesign(JSON.stringify(bundle))).toMatchObject({
      status: 'match', validation: { gate: 'C3-08', status: 'validated' }, report,
    });
  });

  it('rejects altered data, incomplete and unused snapshots, and duplicate paths', async () => {
    const { bundle } = await fixture();
    const altered = structuredClone(bundle);
    altered.reviews.reviews.length = 0;
    await expect(replayDoorFireDesign(JSON.stringify(altered))).rejects.toThrow('摘要不一致');
    const missing = structuredClone(bundle);
    missing.files = missing.files.filter(([path]) => path !== 'engineering_evidence.json');
    await expect(replayDoorFireDesign(await encode(missing))).rejects.toThrow('缺少依赖');
    const unused = structuredClone(bundle);
    unused.files.push(['other/door.csv', null]);
    await expect(replayDoorFireDesign(await encode(unused))).rejects.toThrow('未使用');
    const duplicate = structuredClone(bundle);
    duplicate.files.push(duplicate.files[0]);
    await expect(replayDoorFireDesign(await encode(duplicate))).rejects.toThrow('重复');
    const invalid = structuredClone(bundle);
    invalid.files.push(['../door.csv', null]);
    await expect(replayDoorFireDesign(await encode(invalid))).rejects.toThrow('不支持');
  });

  it('reports a recomputed verdict digest that differs from the frozen report', async () => {
    const { bundle } = await fixture();
    bundle.expected.digest = '0'.repeat(64);
    expect(await replayDoorFireDesign(await encode(bundle))).toMatchObject({ status: 'different',
      validation: { gate: 'C3-08', code: 'replay-report-digest-mismatch' },
    });
  });
});
