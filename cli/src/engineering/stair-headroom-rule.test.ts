import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RuleSourceInputV1 } from './rule-source.js';
import { compileStairHeadroomRuleV1, validateStairHeadroomRuleVersion } from './stair-headroom-rule.js';

const input = (): RuleSourceInputV1 => JSON.parse(readFileSync(
  new URL('../../../research/benchmarks/gg07-stair-headroom-rule-source.json', import.meta.url), 'utf8'));

describe('source-bound stair headroom rule', () => {
  it('freezes mixed-unit minimums and validates each branch against the same source', async () => {
    const source = input();
    const candidate = await compileStairHeadroomRuleV1(source);
    const reviewed = await compileStairHeadroomRuleV1(source, '合成审核');
    expect(candidate.reviewed).toBe(false);
    expect(reviewed).toMatchObject({ thresholds: { flight: 2.2, landing: 2 }, semantics: {
      executor: 'component-minimum@2', quotes: { flight: '2200mm', landing: '2.00m' },
    } });
    await expect(validateStairHeadroomRuleVersion(reviewed)).resolves.toBeUndefined();
    await expect(validateStairHeadroomRuleVersion({ ...reviewed, thresholds: { flight: 2, landing: 2.2 } })).rejects.toThrow('与原文不一致');
    await expect(validateStairHeadroomRuleVersion({ ...reviewed, source: { ...reviewed.source, locator: '改动位置' } })).rejects.toThrow('冻结版本');
    const equivalent = await compileStairHeadroomRuleV1({ ...source, source: { ...source.source, text: source.source.text.replace('2200 mm', '2.20 m') } }, '合成审核');
    expect(equivalent.thresholds).toEqual(reviewed.thresholds);
    expect(equivalent.version).not.toBe(reviewed.version);
  });

  it('rejects missing, repeated, inverted and extra clauses', async () => {
    const source = input();
    const text = source.source.text;
    for (const invalid of [text.split('；')[0], text.replace('楼梯平台', '楼梯梯段'), text.replace('净高不应低于', '净高不得超过'),
      text.replace('梯段净高', '梯段层高'), `${text} 特殊楼梯另查。`])
      await expect(compileStairHeadroomRuleV1({ ...source, source: { ...source.source, text: invalid } })).rejects.toThrow('楼梯净空原文');
  });
});
