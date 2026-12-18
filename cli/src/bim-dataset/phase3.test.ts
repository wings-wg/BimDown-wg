import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Candidate } from './project.js';
import { executePlan, resolvePointer, verifiedReferencePlan } from './pal-tools.js';
import { scoreProjectResponse } from './project-reward.js';
import { buildPreferencePairs } from './preference.js';
import { buildCandidateTrace, packageProjectDataset } from './package.js';
import { evaluateProjectSplit, loadProjectSplit } from './project-evaluate.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

const allKindCandidates: Candidate[] = [
  { kind: 'attribute', evidence: { object: 'E1', category: '门', owner: 'instance', key: 'DOOR_WIDTH', metres: 0.9 },
    question: 'E1 实例参数 DOOR_WIDTH 的值是多少米？', answer: 0.9 },
  { kind: 'conversion', evidence: { object: 'E1', category: '门', owner: 'type', key: 'DOOR_WIDTH', feet: 2 },
    question: 'E1 类型参数 DOOR_WIDTH 换算为毫米是多少？', answer: 609.6 },
  { kind: 'conversion', evidence: { object: 'E2', category: '门', owner: 'instance', key: 'IFC_NOMINAL_WIDTH', metres: 0.9 },
    question: 'E2 实例参数 IFC_NOMINAL_WIDTH 换算为毫米是多少？', answer: 900 },
  { kind: 'relation', evidence: { object: 'E1', category: '门', edges: { instanceOf: 'E10', hostedBy: 'E3' } },
    question: 'E1 的宿主标识是什么？', answer: 'E3' },
  { kind: 'two-hop', evidence: { nodes: [{ object: 'E1', category: '门', edges: { hostedBy: 'E3' } },
      { object: 'E3', category: '墙', edges: { belongsToLevel: 'E4' } }] },
    question: 'E1 的宿主所属楼层标识是什么？', answer: 'E4' },
  { kind: 'count', evidence: { category: '门', objects: ['E1', 'E2'] },
    question: '本清单列出了多少个不同的门实例？', answer: 2 },
  { kind: 'filtered-count', evidence: { rows: [
      { object: 'E1', category: '门', level: 'E4' },
      { object: 'E2', category: '门', level: 'E5' },
      { object: 'E3', category: '墙', level: 'E4' },
    ] },
    question: '在所列对象中，所属楼层为 E4 且类别为“门”的对象有几个？', answer: 1 },
  { kind: 'room-side', evidence: { kind: 'opening', phase: 'P1', object: 'E1', category: '门',
      from: { status: 'bound', room: 'E6' }, to: { status: 'bound', room: 'E7' } },
    question: 'P1 阶段，E1 的 FromRoom 对应哪个房间？无法绑定时回答状态码。', answer: 'E6' },
  { kind: 'missing-room', evidence: { kind: 'opening', phase: 'P1', object: 'E1', category: '门',
      from: { status: 'bound', room: 'E6' }, to: { status: 'no-room' } },
    question: 'P1 阶段，E1 的 ToRoom 对应哪个房间？无法绑定时回答状态码。', answer: 'no-room' },
  { kind: 'missing-room', evidence: { object: 'E2', category: '门', status: 'no-space-boundary' },
    question: 'E2 的相邻房间空间边界绑定状态是什么？', answer: 'no-space-boundary' },
  { kind: 'boundary-count', evidence: { room: 'E6', walls: ['E3', 'E8'] },
    question: '所列记录中，房间 E6 的边界引用了几个不同的墙对象？', answer: 2 },
  { kind: 'neighbor-count', evidence: { edges: [
      { kind: 'adjacency', phase: 'P1', door: 'E1', rooms: ['E6', 'E7'] },
      { kind: 'adjacency', phase: 'P1', door: 'E2', rooms: ['E7', 'E6'] },
    ] },
    question: 'P1 阶段，按所列门的两侧绑定，E6 与几个不同的房间直接相邻？', answer: 1 },
  { kind: 'room-chain', evidence: { edges: [
      { kind: 'adjacency', phase: 'unphased', door: 'E2', rooms: ['E7', 'E9'] },
      { kind: 'adjacency', phase: 'unphased', door: 'E1', rooms: ['E6', 'E7'] },
    ] },
    question: '在所列无向邻接图中，从 E6 依次沿门 E1 和 E2 对应的边，终点房间标识是什么？', answer: 'E9' },
  { kind: 'footprint-area', evidence: { room: 'E6', approximation: 'body-derived', ringsM: [
      [[0, 0], [5, 0], [5, 4], [0, 4], [0, 0]],
      [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]],
    ] },
    question: 'E6 的 IFC 空间轮廓以米为单位，第一环为外环，其余为孔洞。水平投影面积是多少平方米？保留六位小数。', answer: 16 },
  { kind: 'projection-area', evidence: { footprints: [
      { room: 'E6', level: 'E4', elevationM: 0, approximation: 'linear', ringsM: [[[0, 0], [3, 0], [3, 4], [0, 4], [0, 0]]] },
      { room: 'E7', level: 'E5', elevationM: 3.5, approximation: 'linear', ringsM: [
        [[0, 0], [5, 0], [5, 4], [0, 4], [0, 0]],
        [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]],
      ] },
    ] },
    question: 'E6 与 E7 的完成面轮廓使用同一局部米制坐标，首环外其余为孔洞。水平投影交集面积是多少平方米？保留六位小数。', answer: 8 },
  { kind: 'higher-level', evidence: { pair: [{ room: 'E6', projectElevationM: 0 }, { room: 'E7', projectElevationM: 3.5 }],
      projectedIntersectionM2: 8 },
    question: '这两个投影重叠的房间中，哪个房间的所属标高更高？回答房间标识。', answer: 'E7' },
];

describe('Phase 3: C3 registered tools, verifiable rewards, preference pairs and frozen split evaluation', () => {
  it('executes verified reference plans for all 14 candidate kinds and enforces C3 gates', () => {
    for (const candidate of allKindCandidates) {
      const { execution } = verifiedReferencePlan(candidate);
      expect(execution.status).toBe('executed');
    }

    // Prototype keys are rejected by JSON pointer resolution
    expect(resolvePointer({ a: 1 }, '/__proto__/toString')).toEqual({ found: false });

    // C3-03 unregistered tool version
    expect(executePlan({ metres: 1 }, [{ tool: 'read_length_m@0', inputs: { value: '/metres' } }]))
      .toMatchObject({ status: 'rejected', gate: 'C3-03' });
    // C3-04 invalid pointer or type
    expect(executePlan({ metres: 'bad' }, [{ tool: 'read_length_m@1', inputs: { value: '/metres' } }]))
      .toMatchObject({ status: 'rejected', gate: 'C3-04' });
    // C3-06 empty plan
    expect(executePlan({ metres: 1 }, []))
      .toMatchObject({ status: 'rejected', gate: 'C3-06' });
    // C3-07 runtime tool failure (equal elevations)
    expect(executePlan({ pair: [{ room: 'E1', projectElevationM: 3 }, { room: 'E2', projectElevationM: 3 }] },
      [{ tool: 'higher_room@1', inputs: { pair: '/pair' } }]))
      .toMatchObject({ status: 'execution-failed', gate: 'C3-07', code: 'equal-elevations' });
  });

  it('scores text-qa, text-qra and pal-qra with verifiable rewards and false-binding penalties', () => {
    const missing = allKindCandidates.find(c => c.kind === 'missing-room' && c.answer === 'no-space-boundary')!;
    expect(scoreProjectResponse(missing, '{"answer":"no-space-boundary"}', 'text-qa'))
      .toMatchObject({ format: true, correct: true, falseBinding: false, reward: 1 });
    expect(scoreProjectResponse(missing, '{"answer":"E9"}', 'text-qa'))
      .toMatchObject({ format: true, correct: false, falseBinding: true, reward: -1 });
    expect(scoreProjectResponse(missing, 'not-json', 'text-qa'))
      .toMatchObject({ format: false, reward: -0.5 });

    const area = allKindCandidates.find(c => c.kind === 'footprint-area')!;
    expect(scoreProjectResponse(area, '{"answer":"indeterminate"}', 'text-qa'))
      .toMatchObject({ format: true, correct: false, abstained: true, reward: 0 });
    // PAL adopts only the executed result of a contract-validated plan
    expect(scoreProjectResponse(area, JSON.stringify({
      plan: [{ tool: 'polygon_area@1', inputs: { rings: '/ringsM' } }],
      rationale: '计算轮廓面积',
    }), 'pal-qra')).toMatchObject({ format: true, correct: true, adopted: 16, reward: 1 });
  });

  it('generates reward-verified preference pairs across candidate kinds', () => {
    const perturbations = new Set<string>();
    for (const candidate of allKindCandidates) {
      const trace = buildCandidateTrace(candidate);
      const pairs = buildPreferencePairs(candidate, trace);
      expect(pairs.length).toBeGreaterThanOrEqual(1);
      for (const pair of pairs) {
        expect(pair.chosenReward).toBe(1);
        expect(pair.rejectedReward).toBeLessThan(1);
        perturbations.add(pair.perturbation);
      }
    }
    expect(perturbations.has('unit-confusion')).toBe(true);
    expect(perturbations.has('holes-not-subtracted')).toBe(true);
    expect(perturbations.has('stopped-after-one-hop')).toBe(true);
    expect(perturbations.has('inferred-exterior')).toBe(true);
    expect(perturbations.has('wrong-evidence-pointer')).toBe(true);
  });

  it('packages frozen v2 splits, refuses train/tampered splits and evaluates models with C3 execution', async () => {
    const reviewDir = mkdtempSync(join(tmpdir(), 'bim-p3-review-'));
    const pkgDir = mkdtempSync(join(tmpdir(), 'bim-p3-pkg-'));
    roots.push(reviewDir, pkgDir);

    writeFileSync(join(reviewDir, 'manifest.json'), JSON.stringify({
      version: 4, source: 'ifc-import', projectGroup: sha('group-test'), trainingPermission: 'approved',
      split: 'review-only', candidates: allKindCandidates.length,
    }));
    writeFileSync(join(reviewDir, 'candidates.jsonl'), allKindCandidates.map(c => JSON.stringify(c)).join('\n') + '\n');

    const packaged = packageProjectDataset([reviewDir], {
      approvedGroups: ['group-test'],
      groupSplits: { 'group-test': 'test' },
    });
    expect(packaged.manifest.version).toBe(2);
    expect(packaged.splits.test['pal-qra']).toHaveLength(allKindCandidates.length);
    expect(packaged.rlvr.test).toHaveLength(allKindCandidates.length);
    expect(packaged.preference.test.length).toBeGreaterThan(allKindCandidates.length);

    const rlvrText = packaged.rlvr.test.map(r => JSON.stringify(r)).join('\n') + '\n';
    writeFileSync(join(pkgDir, 'test.rlvr.jsonl'), rlvrText);
    writeFileSync(join(pkgDir, 'manifest.json'), JSON.stringify({
      ...packaged.manifest,
      files: { 'test.rlvr.jsonl': sha(rlvrText) },
    }));

    // Train split is refused
    expect(() => loadProjectSplit(pkgDir, 'train')).toThrow('训练集不能用于独立评测');

    const { rows, datasetDigest } = loadProjectSplit(pkgDir, 'test');
    expect(rows).toHaveLength(allKindCandidates.length);

    // Evaluate with deterministic mock model responses
    let call = 0;
    const report = await evaluateProjectSplit(rows.slice(0, 4), async messages => {
      call++;
      const isPal = messages[0].content.includes('JSON Pointer');
      const payload = JSON.parse(messages[1].content);
      if (isPal && payload.kind === 'attribute') {
        return { content: JSON.stringify({ plan: [{ tool: 'read_length_m@1', inputs: { value: '/metres' } }], rationale: 'ok' }) };
      }
      if (isPal && payload.kind === 'relation') {
        return { content: JSON.stringify({ plan: [{ tool: 'read_edge@0', inputs: { target: '/edges/hostedBy' } }], rationale: 'bad ver' }) };
      }
      if (!isPal && payload.kind === 'attribute') {
        return { content: JSON.stringify({ answer: 0.9, trace: ['read'], rationale: '0.9 m' }) };
      }
      return { content: 'not valid json' };
    }, { views: ['text-qra', 'pal-qra'], model: { name: 'mock' }, datasetDigest, split: 'test' });

    expect(call).toBe(8);
    expect(report.byView['text-qra'].correct).toEqual({ count: 1, total: 4, rate: 0.25 });
    expect(report.byView['text-qra'].formatFailures).toEqual({ count: 3, total: 4, rate: 0.75 });
    expect(report.byView['pal-qra'].planExecuted).toEqual({ count: 1, total: 4, rate: 0.25 });
    expect(report.byView['pal-qra'].planRejectedByGate?.['C3-03']).toBe(1);

    // Tampered rlvr file is rejected
    writeFileSync(join(pkgDir, 'test.rlvr.jsonl'), rlvrText + ' ');
    expect(() => loadProjectSplit(pkgDir, 'test')).toThrow('摘要');
  });
});
