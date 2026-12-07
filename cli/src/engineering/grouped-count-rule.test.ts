import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileStretcherElevatorRuleV1, validateGroupedCountRuleVersion } from './grouped-count-rule.js';
import type { RuleSourceInputV1 } from './rule-source.js';

const input = (): RuleSourceInputV1 => JSON.parse(readFileSync(
  new URL('../../../research/benchmarks/gg02-stretcher-elevator-rule-source.json', import.meta.url), 'utf8'));

describe('source-bound stretcher elevator rule', () => {
  it('freezes the per-unit quantifier, minimum and review status', async () => {
    const source = input();
    const candidate = await compileStretcherElevatorRuleV1(source);
    const rule = await compileStretcherElevatorRuleV1(source, '合成复核');
    expect(candidate.reviewed).toBe(false);
    expect(rule).toMatchObject({ profile: 'stretcher-elevators', minimum: 1, semantics: { scope: 'each-residential-unit-with-elevators', quote: '1' } });
    await expect(validateGroupedCountRuleVersion(rule)).resolves.toBeUndefined();
    await expect(validateGroupedCountRuleVersion({ ...rule, minimum: 2 })).rejects.toThrow('与原文不一致');
    await expect(validateGroupedCountRuleVersion({ ...rule, applicability: '另一个范围' })).rejects.toThrow('冻结版本');
    const equivalent = await compileStretcherElevatorRuleV1({ ...source, source: { ...source.source, text: source.source.text.replace('至少 1', '不少于 １') } }, '合成复核');
    expect(equivalent.minimum).toBe(rule.minimum);
    expect(equivalent.version).not.toBe(rule.version);
  });

  it('rejects unclear grouping, whole-project substitution, additional exceptions and nonpositive counts', async () => {
    const source = input();
    const original = source.source.text;
    for (const text of [original.replace('每个设电梯的住宅单元', '每单元'), original.replace('每个设电梯的住宅单元', '整项目'),
      `${original} 特殊项目另计。`, original.replace('1 台', '0 台'), original.replace('1 台', '1.5 台')])
      await expect(compileStretcherElevatorRuleV1({ ...source, source: { ...source.source, text } })).rejects.toThrow('担架电梯原文');
  });
});
