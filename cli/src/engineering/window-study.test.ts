import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareWindowStudies, replayWindowStudy, runWindowStudy } from './window-study.js';

const input = () => JSON.parse(readFileSync(new URL('../../../research/benchmarks/jt11-window-study.json', import.meta.url), 'utf8'));

describe('frozen seven-window benchmark', () => {
  it('matches all four stages and replays the captured plans and diagnostics', async () => {
    const baseline = await runWindowStudy(input());
    expect(baseline.report.matched).toBe(true);
    expect(baseline.report.stages.map(stage => [stage.id, stage.rows.length, stage.execution.executionPlans?.[0].plan.nodes.length]))
      .toEqual([['base', 7, 0], ['observed', 7, 0], ['reviewed', 7, 3], ['stale', 7, 0]]);
    expect(baseline.report.pairs.map(pair => pair.changes.filter(row => row.changed).length)).toEqual([0, 7, 7]);
    const replay = await replayWindowStudy(JSON.parse(JSON.stringify(baseline)));
    expect(replay.status).toBe('match');
    expect(replay.current.report).toEqual(baseline.report);
  });

  it('locates a withdrawn guard to the same window, preserving the frozen reference', async () => {
    const baseline = await runWindowStudy(input());
    const changed = input();
    changed.evidence.reviewed.windowGuards.shift();
    const candidate = await runWindowStudy(changed);
    const comparison = compareWindowStudies(baseline, candidate);
    expect(comparison.candidateMatched).toBe(false);
    expect(comparison.regressionCount).toBe(1);
    expect(comparison.changes.filter(row => row.changed)).toMatchObject([{ stage: 'reviewed', object: { scope: 'lv-1', id: 'w-3' },
      before: { outcome: 'pass' }, after: { state: 'missing-data', outcome: 'indeterminate', reasonCode: 'missing-guard' }, regression: true }]);
    const relabeled = input();
    relabeled.annotations[0].source = 'changed label';
    const relabeledRun = await runWindowStudy(relabeled);
    expect(() => compareWindowStudies(baseline, relabeledRun)).toThrow('冻结参考标注');
    baseline.report.matched = false;
    await expect(replayWindowStudy(baseline)).rejects.toThrow('摘要不一致');
  });
});
