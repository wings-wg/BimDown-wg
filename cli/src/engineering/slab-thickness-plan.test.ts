import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { diagnoseSlabThickness, runSlabThicknessPlan, type SlabThicknessInput } from './slab-thickness-plan.js';
import { compileSlabThicknessRuleV1 } from './slab-thickness-rule.js';
import { runEngineeringBatch } from './batch.js';
import { fingerprint } from './fingerprint.js';
import type { RuleSourceInputV1 } from './rule-source.js';

const input = (): SlabThicknessInput =>
  JSON.parse(readFileSync(new URL('../../../research/benchmarks/jg03-slab-thickness.json', import.meta.url), 'utf8'));
const source = (): RuleSourceInputV1 =>
  JSON.parse(readFileSync(new URL('../../../research/benchmarks/jg03-slab-thickness-rule-source.json', import.meta.url), 'utf8'));

describe('two-stage slab thickness', () => {
  it('carries a source-bound rule into the verified height-difference plan and requires current applicability', async () => {
    const data = input();
    const candidate = await compileSlabThicknessRuleV1(source());
    const rule = await compileSlabThicknessRuleV1(source(), '合成复核');
    expect(rule).toMatchObject({ threshold: 0.1, operator: '>=', semantics: { quote: '100mm' } });
    expect(await runSlabThicknessPlan({ ...data, rule: candidate })).toMatchObject({ status: 'indeterminate' });
    expect(await runSlabThicknessPlan({ ...data, rule })).toMatchObject({ status: 'indeterminate' });
    const current = { ...data, rule, applicability: { ...data.applicability, ruleVersion: rule.version } };
    expect(await runSlabThicknessPlan(current)).toMatchObject({ status: 'pass', execution: { plan: { rule: {
      version: rule.version, digest: await fingerprint(rule),
    } }, evidenceGraph: { nodes: expect.arrayContaining([expect.objectContaining({ id: 'rule', rule })]) } } });
    expect(await runSlabThicknessPlan({ ...current, upper: { ...data.upper, value: -101 } })).toMatchObject({ status: 'fail' });
    await expect(runSlabThicknessPlan({ ...current, rule: { ...rule, threshold: 0.09 } })).rejects.toThrow('与原文不一致');
    await expect(runSlabThicknessPlan({ ...current, rule: { ...rule, source: { ...rule.source, locator: '改动位置' } } })).rejects.toThrow('冻结版本');
    expect(() => runEngineeringBatch({ cases: [{ rule }] })).toThrow('engineering-slab-thickness');
  });

  it('preserves the scope of the source and rejects additional slab branches', async () => {
    const input = source();
    const equivalent = await compileSlabThicknessRuleV1({ ...input, source: { ...input.source, text: input.source.text.replace('100 mm', '0.100 m') } });
    expect(equivalent.threshold).toBe(0.1);
    for (const text of [input.source.text.replace('非悬挑', ''), input.source.text.replace('有效结构层厚度', '名义板厚'),
      `${input.source.text} 悬挑板另判。`, input.source.text.replace('不应小于', '不应超过')])
      await expect(compileSlabThicknessRuleV1({ ...input, source: { ...input.source, text } })).rejects.toThrow('楼板原文');
  });
  it('derives the hand-calculated 100 mm from mixed units below datum and verifies the threshold', async () => {
    const data = input();
    const report = await runSlabThicknessPlan(data);
    expect(report).toMatchObject({ status: 'pass', value: 0.1, unit: 'm', execution: {
      plan: { nodes: [{ id: 'thickness' }, { id: 'verdict', inputs: { thickness: 'thickness' } }] },
      intermediate: [{ value: { unit: 'm', value: 0.1 } }],
      checks: [{ gate: 'C3-07', status: 'validated' }, { gate: 'C3-08', status: 'validated' }],
    } });
    data.upper.value = -101;
    expect(await runSlabThicknessPlan(data)).toMatchObject({ status: 'fail', value: 0.099,
      execution: { checks: [{ status: 'validated' }, { status: 'validated' }] } });
  });

  it('requires current reviewed scope, confirmed operands and one datum', async () => {
    for (const data of [
      { ...input(), rule: { ...input().rule, reviewed: false } },
      { ...input(), applicability: { ...input().applicability, ruleVersion: 'stale' } },
      { ...input(), upper: { ...input().upper, confirmed: false } },
      { ...input(), lower: { ...input().lower, measurementGroup: 'another datum' } },
    ]) {
      const report = await runSlabThicknessPlan(data);
      expect(report.status).toBe('indeterminate');
      expect(report).not.toHaveProperty('execution');
    }
  });

  it('records a reversed elevation failure and never runs the dependent comparison', async () => {
    const data = input();
    data.upper.value = -201;
    expect(await runSlabThicknessPlan(data)).toMatchObject({ status: 'indeterminate', execution: {
      records: [], intermediate: [{ status: 'failed' }], checks: [
        { gate: 'C3-07', status: 'execution-failed', node: 'thickness' },
        { gate: 'C3-07', code: 'dependency-output-unverified', node: 'verdict' },
        { gate: 'C3-08', status: 'validated' },
      ],
    } });
  });
});

describe('object-scoped thickness dependency diagnosis', () => {
  it('locates a missing operand, then rechecks only the supplemented floor', async () => {
    const slab = input();
    const other = { ...slab, object: { ...slab.object, scope: 'lv-2' } };
    const first = await diagnoseSlabThickness({ ...slab, lower: undefined });
    expect(first.finding).toMatchObject({ state: 'missing-data', object: slab.object, blockers: [{
      action: 'supplement-evidence', fields: ['lower'], path: ['rule', slab.rule.concept, expect.any(String), 'lower'],
    }] });
    const baseline = await runSlabThicknessPlan(other);
    expect((await diagnoseSlabThickness(slab)).finding).toMatchObject({ state: 'derivable', blockers: [] });
    expect((await runSlabThicknessPlan(slab)).status).toBe('pass');
    expect(await runSlabThicknessPlan(other)).toEqual(baseline);
  });

  it('keeps stale applicability and conflicting measurement groups separately actionable', async () => {
    const slab = input();
    const report = await diagnoseSlabThickness({ ...slab, applicability: { ...slab.applicability, ruleVersion: 'old' },
      lower: { ...slab.lower, measurementGroup: 'other' } });
    expect(report.finding).toMatchObject({ state: 'stale-version', blockers: [
      { node: 'applicability', action: 'refresh-binding' },
      { state: 'semantic-mismatch', fields: ['upper.measurementGroup', 'lower.measurementGroup'] },
    ] });
  });
});
