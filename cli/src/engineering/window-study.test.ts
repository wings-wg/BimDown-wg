import * as outputValidation from './execution-validation.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { studyDigest } from './study.js';
import { compareWindowStudies, replayWindowStudy, runWindowStudy } from './window-study.js';
import { compileWindowRuleV1 } from './conditional-requirement.js';
import { runWindowProjectText } from './window-project.js';
import { fingerprint } from './fingerprint.js';

const input = () => JSON.parse(readFileSync(new URL('../../../research/benchmarks/jt11-window-study.json', import.meta.url), 'utf8'));
const ruleSource = () => JSON.parse(readFileSync(new URL('../../../research/benchmarks/jt11-window-rule-source.json', import.meta.url), 'utf8'));

describe('frozen seven-window benchmark', () => {
  it('binds a source-frozen rule to the actual plan and requires fresh applicability after a source change', async () => {
    const study = input();
    const source = ruleSource();
    const review = study.evidence.reviewed;
    const read = (path: string) => path === 'engineering_evidence.json' ? JSON.stringify(review) : study.model[path];
    const candidate = await compileWindowRuleV1(source);
    expect(await runWindowProjectText(read, candidate, true)).toMatchObject({ results: [{ state: 'clarification-required' }] });
    const rule = await compileWindowRuleV1(source, '合成算例审核');
    review.applicability.forEach((entry: { ruleVersion: string }) => { entry.ruleVersion = rule.version; });
    study.rule = rule;
    const anchored = await runWindowStudy(study);
    expect(anchored.report.matched).toBe(true);
    expect(anchored.report.stages[2].execution.executionPlans?.[0].plan.rule).toEqual({
      id: rule.id, version: rule.version, digest: await fingerprint(rule),
    });
    const next = await compileWindowRuleV1({ ...source, source: { ...source.source,
      text: '外窗窗台净高小于 0.900 m 时，同一部位须设置防护。' } }, '合成算例审核');
    expect(next.sillThreshold).toBe(rule.sillThreshold);
    expect(next.version).not.toBe(rule.version);
    expect(await runWindowProjectText(read, next, true)).toMatchObject({ results: [
      expect.objectContaining({ state: 'stale-version', blockers: [expect.objectContaining({ reasonCode: 'stale-rule-applicability' })] }),
      ...Array.from({ length: 6 }, () => expect.objectContaining({ state: 'stale-version' })),
    ] });
    expect((await replayWindowStudy(anchored)).status).toBe('match');
    await expect(runWindowProjectText(read, { ...rule, source: { ...rule.source, locator: '改动位置' } })).rejects.toThrow('冻结版本');
    await expect(runWindowProjectText(read, { ...rule, sillThreshold: 0.8 })).rejects.toThrow('限值与原文');
  });

  it('activates the same-location guard dependency only below the reviewed threshold', async () => {
    const study = input();
    const evidence = study.evidence.reviewed;
    const read = (path: string) => path === 'engineering_evidence.json' ? JSON.stringify(evidence) : study.model[path];
    const diagnose = async (targets?: { scope: string; table: string; id: string }[]) => {
      const result = await runWindowProjectText(read, study.rule, true, targets);
      if (result.mode !== 'preflight') throw new Error('Expected preflight');
      return result.dependencyDiagnoses;
    };
    const [equal, missing, guarded, wrongBasis, excluded, noSill, sameIdUpstairs] = await diagnose();
    expect(equal.condition).toMatchObject({ heightM: 0.9, triggered: false });
    for (const row of [equal, wrongBasis, excluded, noSill])
      expect(row.graph.nodes.map(node => node.id)).not.toContain('windowGuards');
    expect(excluded.graph.nodes.map(node => node.id)).not.toContain('measurements');
    expect(wrongBasis.blockers[0]).toMatchObject({ code: 'wrong-sill-basis', node: 'measurements' });
    expect(missing).toMatchObject({ state: 'missing-data', condition: { heightM: 0.899, triggered: true },
      blockers: [{ node: 'windowGuards', path: ['rule', study.tool, 'windowGuards'], file: 'engineering_evidence.json',
        code: 'missing-guard', fields: ['windowGuards', 'windowGuards.location'] }] });
    for (const row of [guarded, sameIdUpstairs]) {
      expect(row.state).toBe('ready');
      expect(row.graph.nodes.map(node => node.id)).toContain('windowGuards');
    }
    const target = missing.object!;
    const guard = { ...evidence.windowGuards[0], object: target, location: 'other' };
    evidence.windowGuards.push(guard);
    expect(await diagnose([target])).toMatchObject([{ blockers: [{ node: 'windowGuards', code: 'guard-location-mismatch' }] }]);
    guard.location = missing.condition!.location;
    expect(await diagnose([target])).toMatchObject([{ object: target, state: 'ready', blockers: [] }]);
  });

  it('rejects unsupported exceptions, inclusive comparisons and omitted requirements at compilation', async () => {
    const input = ruleSource();
    for (const text of [
      '外窗窗台净高低于 900 毫米时须设置防护，固定窗除外。',
      '外窗窗台净高不高于 900 毫米时须设置防护。',
      '外窗窗台净高低于 900 毫米。',
    ]) await expect(compileWindowRuleV1({ ...input, source: { ...input.source, text } })).rejects.toThrow('规则原文');
    await expect(compileWindowRuleV1({ ...input, exceptions: ['固定窗'] })).rejects.toThrow('未支持的字段');
  });
  it('matches all four stages and replays the captured plans and diagnostics', async () => {
    const baseline = await runWindowStudy(input());
    expect(baseline.report.matched).toBe(true);
    expect(baseline.report.stages.map(stage => [stage.id, stage.rows.length, stage.execution.executionPlans?.[0].plan.nodes.length]))
      .toEqual([['base', 7, 0], ['observed', 7, 0], ['reviewed', 7, 3], ['stale', 7, 0]]);
    expect(baseline.report.pairs.map(pair => pair.changes.filter(row => row.changed).length)).toEqual([0, 7, 7]);
    const replay = await replayWindowStudy(JSON.parse(JSON.stringify(baseline)));
    expect(replay.status).toBe('match');
    expect(replay.current.report).toEqual(baseline.report);
    expect(replay.validation).toEqual({ gate: 'C3-08', status: 'validated' });
    for (const stage of baseline.report.stages) expect(stage.execution.executionValidations?.[0].checks)
      .toEqual([{ gate: 'C3-07', status: 'validated' }, { gate: 'C3-08', status: 'validated' }]);
    const historical = structuredClone(baseline);
    for (const stage of historical.report.stages) delete (stage.execution as { executionValidations?: unknown }).executionValidations;
    historical.reportDigest = studyDigest(historical.report);
    expect((await replayWindowStudy(historical)).status).toBe('match');
    const multi = baseline.report.stages[2].execution.executionValidations?.[0].compound;
    expect(multi?.plan.nodes).toHaveLength(6);
    expect(multi?.intermediate).toHaveLength(3);
    expect(multi?.intermediate).toContainEqual(expect.objectContaining({
      status: 'completed', value: { heightM: 0.9, triggered: false, unit: 'm' },
    }));
    const previous = structuredClone(baseline);
    for (const stage of previous.report.stages) for (const validation of stage.execution.executionValidations ?? []) delete validation.compound;
    previous.reportDigest = studyDigest(previous.report);
    expect((await replayWindowStudy(previous)).status).toBe('match');
  });

  it('withholds the protection tool when its actual upstream output fails unit validation', async () => {
    const validate = outputValidation.validateExecutionOutputs;
    const spy = vi.spyOn(outputValidation, 'validateExecutionOutputs').mockImplementation((contracts, records) => {
      const corrupted = records.map(record => {
        const value = record.status === 'completed' ? record.value as { unit?: string } : undefined;
        return record.status === 'completed' && value?.unit === 'm' && record.object.id === 'w-3'
          ? { ...record, value: { ...value, unit: 'mm' } } : record;
      });
      return validate(contracts, corrupted);
    });
    try {
      const run = await runWindowStudy(input());
      const reviewed = run.report.stages.find(stage => stage.id === 'reviewed')!;
      const [entry] = reviewed.execution.executionValidations!;
      expect(entry.records.some(record => record.object.id === 'w-3')).toBe(false);
      expect(entry.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ gate: 'C3-07', code: 'window-result-unit-mismatch' }),
        expect.objectContaining({ gate: 'C3-07', code: 'dependency-output-unverified' }),
      ]));
      expect(reviewed.execution.results.find(row => row.object?.id === 'w-3')).toMatchObject({ status: 'indeterminate' });
      expect(run.report.matched).toBe(false);
    } finally { spy.mockRestore(); }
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
