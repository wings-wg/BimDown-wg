import { buildSlabBatch } from './slab-batch.js';
import { buildCounterfactuals, evaluateCounterfactuals } from './counterfactual.js';
import { analyzeDatasetFailures } from './failures.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkDataset, promptMessages, supervisedRow, views } from './dataset.js';
import { evaluateDataset } from './evaluate.js';
import { buildPilotDataset } from './pilot.js';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../research/benchmarks/${name}`, import.meta.url), 'utf8'));
const dataset = () => buildPilotDataset(read('jt11-window-study.json'), read('jg03-slab-thickness.json'));

describe('BIM model dataset pilot', () => {
  it('freezes scoped, paired examples with independently checked outcomes', async () => {
    const data = await dataset();
    expect(data.examples).toHaveLength(41);
    expect(data.examples.filter(example => example.task.pilotBaseline)).toHaveLength(15);
    expect((await dataset()).digest).toBe(data.digest);
    const blocked = data.examples.filter(({ reference }) => reference.outcome === 'indeterminate');
    expect(blocked.every(({ reference, verifiedExecution }) => !reference.plan.length && !verifiedExecution)).toBe(true);
    const windows = data.examples.filter(({ task }) => task.family === 'JT-11' && task.stage === 'reviewed' && task.object.id === 'w-1');
    expect(windows.map(example => example.reference.valueM)).toEqual([0.9, 0]);
    expect(windows.map(example => example.task.object.scope)).toEqual(['lv-1', 'lv-2']);
    expect(windows[0].task.modelVersion).toBe(windows[0].task.evidenceVersion);
    for (const example of data.examples) {
      for (const view of views) {
        const row = supervisedRow(example, view);
        expect(row.taskId).toBe(example.task.taskId);
        const prompts = promptMessages(example, view);
        expect(row.messages.slice(0, -1)).toEqual(prompts);
        expect(prompts.map(message => message.role)).toEqual(['system', 'user']);
        expect(prompts[1].content).not.toContain(example.reference.rationale);
      }
    }
    data.examples[0].task.stage = 'modified';
    await expect(checkDataset(data)).rejects.toThrow('摘要');
  });

  it('scores wrong scope, invalid output, missing-evidence pass and invented plans separately', async () => {
    const data = await dataset();
    const selected = data.examples.filter(example => example.task.pilotBaseline);
    let calls = 0;
    const report = await evaluateDataset(data, async messages => {
      expect(messages).toHaveLength(2);
      const index = calls++;
      const example = selected[index];
      const reference = supervisedRow(example, 'pal-qra').messages.at(-1)!;
      if (index === 0) return { content: 'invalid JSON' };
      if (index === 1) return { content: JSON.stringify({ ...JSON.parse(reference.content), outcome: 'pass',
        plan: [{ tool: 'invented', inputs: {} }] }) };
      if (index === 2) return { content: JSON.stringify({ ...JSON.parse(reference.content), object: { ...example.task.object, scope: 'lv-other' } }) };
      return { content: reference.content };
    }, { model: { name: 'fixture' }, pilot: true, selectedViews: ['pal-qra'] });
    expect(report.rows).toHaveLength(15);
    expect(report.rows[0].status).toBe('invalid-response');
    expect(report.rows[1]).toMatchObject({ falsePass: true, exactPlan: false });
    expect(report.rows[2]).toMatchObject({ objectCorrect: false, outcomeCorrect: false });
    expect(report.byView['pal-qra'].outcome.count).toBe(12);
    expect(report.byView['pal-qra'].falsePass.count).toBe(1);
  });
});

describe('RSI first round', () => {
  it('creates isolated development contrasts and checks prompt identity and raw failure decisions', async () => {
    const { compareRsi, prepareRsi } = await import('./rsi.js');
    const { palResponseSchema } = await import('./response-schema.js');
    const { fingerprint } = await import('../engineering/fingerprint.js');
    const data = await dataset();
    const selected = data.examples.filter(example => example.task.pilotBaseline);
    const model = { name: 'fixture', provider: 'ollama', digest: 'fixture-weights', options: { seed: 42 } };
    async function run(structured: boolean, harmful = false) {
      let index = 0;
      return evaluateDataset(data, async () => {
        const example = selected[index++];
        const answer = JSON.parse(supervisedRow(example, 'pal-qra').messages.at(-1)!.content);
        if (!structured && index === 1) answer.plan[0].inputs = ['sill'];
        if (!structured && index === 2) {
          answer.outcome = 'fail';
          answer.plan = [{ tool: 'fake', inputs: [] }];
        }
        if (harmful && example.task.family === 'JG-03' && example.task.stage === 'datum-conflict') answer.outcome = 'pass';
        return { content: JSON.stringify(answer) };
      }, { pilot: true, selectedViews: ['pal-qra'], model: { ...model,
        ...(structured ? { format: 'bimdown-pal-schema-v1', schemaDigest: await fingerprint(palResponseSchema) } : { format: 'json' }) } });
    }
    const baseline = await run(false);
    const pack = await prepareRsi(data, baseline);
    expect(pack.plans).toHaveLength(12);
    expect(pack.evidence.map(pair => pair.field)).toEqual(['evidenceVersion', 'evidenceVersion', 'evidence.lower',
      'evidence.lower.measurementGroup', 'evidence.applicability.ruleVersion']);
    expect(pack.failures.map(item => item.rawOutcome)).toEqual(['pass', 'fail']);
    expect(pack.plans.every(pair => pair.split === 'rsi-development' && pair.chosen !== pair.rejected)).toBe(true);
    const meta = { time: '2026-12-16T02:00:00.000Z', actor: 'fixture', candidateArtifact: 'fixture.json' };
    const candidate = await run(true);
    const compare = await compareRsi(data, baseline, candidate, meta);
    expect(compare.metrics.before.rawUnsupportedVerdict).toEqual({ count: 1, total: 9 });
    expect(compare).toMatchObject({ passesPilot: true, releaseStatus: 'not-released' });
    expect(compare.ledger.events.map(event => event.kind)).toEqual(['request', 'change', 'observation']);
    const failed = await compareRsi(data, baseline, await run(true, true), meta);
    expect(failed).toMatchObject({ passesPilot: false, criteria: { noMoreRawFalsePass: false, noUnaffectedRegression: false } });
    candidate.rows[0].promptDigest = 'changed-prompt';
    await expect(compareRsi(data, baseline, candidate, meta)).rejects.toThrow('冻结输入');
  });
});

it('replays saved replies by task, including raw decisions in invalid PAL responses', async () => {
  const data = await dataset();
  const report = await evaluateDataset(data, async () => ({ content: '{"outcome":"pass"}' }),
    { model: {}, selectedViews: ['pal-qra'], pilot: true });
  report.rows.reverse();
  const summary = await analyzeDatasetFailures(data, report);
  const all = summary.summaries[0];
  expect(all.counts['invalid-response']).toBe(15);
  expect(all.counts['raw-false-pass']).toBe(all.indeterminate);
  expect(all.counts.plan).toBeUndefined();
  report.rows[0].promptDigest = 'wrong';
  await expect(analyzeDatasetFailures(data, report)).rejects.toThrow('摘要');
  report.rows[0] = report.rows[1];
  await expect(analyzeDatasetFailures(data, report)).rejects.toThrow('重复');
});

it('recomputes seven development pairs without changing the pilot or leaking a diagnosis via the prompt vocabulary', async () => {
  const study = read('jt11-window-study.json');
  const slab = read('jg03-slab-thickness.json');
  const pack = await buildCounterfactuals(study, slab);
  expect(pack.sourceDigest).toBe((await dataset()).digest);
  expect(study).toEqual(read('jt11-window-study.json'));
  expect(pack.pairs).toHaveLength(7);
  const answers = pack.pairs.map(({ before, after }) => {
    expect(before.split).toBe('rsi-development');
    expect(JSON.parse(before.messages[1].content).reasonCodes).toEqual(JSON.parse(after.messages[1].content).reasonCodes);
    return JSON.parse(after.messages[2].content);
  });
  expect(answers.map(a => a.reasonCode)).toEqual(['missing-sill', null, 'missing-guard', null,
    'wrong-sill-basis', null, null]);
  expect(answers.map(a => a.valueM)).toEqual([null, 0.9, 0.899, 0.901, null, 0.95, null]);
  expect(answers.map(a => a.outcome)).toEqual(['indeterminate', 'pass', 'indeterminate', 'pass', 'indeterminate', 'pass', 'pass']);
});

it('counts shared endpoints once and requires both outcomes for change and stability credit', async () => {
  const study = read('jt11-window-study.json');
  const slab = read('jg03-slab-thickness.json');
  const pack = await buildCounterfactuals(study, slab);
  const answers = new Map(pack.pairs.flatMap(p => [p.before, p.after]).map(r =>
    [r.messages[1].content, r.messages[2].content]));
  let calls = 0;
  const report = await evaluateCounterfactuals(study, slab, async messages => {
    calls++;
    expect(messages).toHaveLength(2);
    return { content: answers.get(messages[1].content)! };
  }, {});
  expect(calls).toBe(10);
  expect(report.pairsDigest).toBe(pack.pairsDigest);
  expect(report.summary).toMatchObject({ correctlyChanged: 4, correctlyStable: 3, completeCorrect: 7 });
  const failed = await evaluateCounterfactuals(study, slab, async () => ({ content: '{}' }), {});
  expect(failed.summary).toMatchObject({ correctlyChanged: 0, correctlyStable: 0, completeCorrect: 0 });
  expect(failed.pairs.every(p => p.observedChange === null)).toBe(true);
});

it('verifies balanced slab contrasts, equivalent units, zero elevations and blocked plans', async () => {
  const slab = read('jg03-slab-thickness.json');
  const batch = await buildSlabBatch(slab);
  expect(batch.manifest.byOutcome).toEqual({ pass: 128, fail: 128, indeterminate: 128 });
  expect(batch.pairs).toHaveLength(352);
  expect(batch.unitGroups).toHaveLength(96);
  const rows = new Map(batch.rows.map(r => [r.taskId, r]));
  expect(rows.size).toBe(384);
  expect(new Set(batch.unitGroups.flat())).toEqual(new Set(rows.keys()));
  for (const group of batch.unitGroups) {
    const variants = group.map(id => rows.get(id)!);
    expect(new Set(variants.map(r => r.messages[2].content)).size).toBe(1);
    expect(new Set(variants.map(r => {
      const { upper, lower } = JSON.parse(r.messages[1].content).evidence;
      return upper.unit + '/' + lower.unit;
    })).size).toBe(4);
  }
  let zeros = 0;
  for (const r of batch.rows) {
    const { evidence } = JSON.parse(r.messages[1].content);
    const answer = JSON.parse(r.messages[2].content);
    expect(r.taskId).toMatch(/^slab-[a-f0-9]{64}$/);
    if (answer.outcome === 'indeterminate') {
      expect(answer.plan).toEqual([]);
      expect(answer.valueM).toBeNull();
      expect(r.verifiedExecution).toBeUndefined();
    } else if (evidence.upper.value === 0 || evidence.lower.value === 0) {
      zeros++;
      expect(r.verifiedExecution).toBeDefined();
    }
  }
  expect(zeros).toBeGreaterThan(0);
  slab.rule.threshold = 0.2;
  await expect(buildSlabBatch(slab)).rejects.toThrow('100 mm');
});
