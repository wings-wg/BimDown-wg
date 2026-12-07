import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileDoorWidthRuleV1, validateDoorWidthRuleVersion } from './door-width-rule.js';
import type { RuleSourceInputV1 } from './rule-source.js';

const input = (): RuleSourceInputV1 => JSON.parse(readFileSync(
  new URL('../../../research/benchmarks/jt12-door-width-rule-source.json', import.meta.url), 'utf8'));

describe('source-bound door width rule', () => {
  it('normalizes mixed units and verifies the full rule version', async () => {
    const source = input();
    const candidate = await compileDoorWidthRuleV1(source);
    const rule = await compileDoorWidthRuleV1(source, '合成审核');
    expect(candidate.reviewed).toBe(false);
    expect(rule).toMatchObject({ reviewed: true, thresholds: { entrance: 0.9, habitable: 0.8, kitchen: 0.8, bathroom: 0.7 },
      semantics: { quotes: { entrance: '900mm', habitable: '0.800m', kitchen: '800毫米', bathroom: '0.700m' } } });
    await expect(validateDoorWidthRuleVersion(rule)).resolves.toBeUndefined();
    await expect(validateDoorWidthRuleVersion({ ...rule, applicability: 'changed' })).rejects.toThrow('冻结版本');
    await expect(validateDoorWidthRuleVersion({ ...rule, thresholds: { ...rule.thresholds, kitchen: 0.7, bathroom: 0.8 } })).rejects.toThrow('与原文不一致');
    const equivalent = await compileDoorWidthRuleV1({ ...source, source: { ...source.source, text: source.source.text.replace('900 mm', '0.9 m') } }, '合成审核');
    expect(equivalent.thresholds).toEqual(rule.thresholds);
    expect(equivalent.version).not.toBe(rule.version);
  });

  it('withholds missing, repeated and unsupported branches', async () => {
    const source = input();
    const original = source.source.text;
    for (const text of [original.replace('；卫生间门有效通行净宽至少 0.700 m', ''), original.replace('卫生间门', '厨房门'),
      original.replace('户门有效通行净宽', '户门名义宽度'), `${original} 无障碍门另行核查。`]) {
      await expect(compileDoorWidthRuleV1({ ...source, source: { ...source.source, text } })).rejects.toThrow('门净宽原文');
    }
  });
});
