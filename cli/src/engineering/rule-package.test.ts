import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fingerprint } from './fingerprint.js';
import { compileRulePackageV1, verifyRulePackageV1, type RulePackageEntryV1 } from './rule-package.js';

const fixture = new URL('../../../research/benchmarks/', import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, fixture), 'utf8'));
const entries = (): RulePackageEntryV1[] => read('engineering-rule-package-source.json').entries
  .map(({ profile, sourceFile, reviewer }: { profile: RulePackageEntryV1['profile']; sourceFile: string; reviewer?: string }) =>
    ({ profile, source: read(sourceFile), reviewer }));

describe('mixed engineering rule package', () => {
  it('freezes all six profiles deterministically and preserves approval per entry', async () => {
    const input = entries();
    const packet = await compileRulePackageV1(input);
    expect(await compileRulePackageV1(input)).toEqual(packet);
    expect(packet.rules.map(({ id }) => id)).toEqual(['JT-11', 'JT-02', 'JG-03', 'JT-12', 'GG-07', 'GG-02']);
    expect(await verifyRulePackageV1(JSON.parse(JSON.stringify(packet)))).toMatchObject({ reviewed: 5, candidates: 1 });
    const approved = await compileRulePackageV1(input.map(entry => ({ ...entry, reviewer: '合成算例审核' })));
    expect(approved.digest).not.toBe(packet.digest);
    expect(approved.rules[5].version).not.toBe(packet.rules[5].version);
    expect(approved.rules.slice(0, -1)).toEqual(packet.rules.slice(0, -1));
    expect(await verifyRulePackageV1(approved)).toMatchObject({ reviewed: 6, candidates: 0 });
  });

  it('rejects package edits and also verifies individual candidates even if the package digest is recomputed', async () => {
    const packet = await compileRulePackageV1(entries());
    await expect(verifyRulePackageV1({ ...packet, rules: packet.rules.slice(1) })).rejects.toThrow('规则包摘要');
    await expect(verifyRulePackageV1({ ...packet, rules: [...packet.rules, packet.rules[0]] })).rejects.toThrow('规则编号重复');
    const { digest: _digest, ...body } = packet;
    body.rules[5] = { ...body.rules[5], applicability: '改动范围' };
    await expect(verifyRulePackageV1({ ...body, digest: await fingerprint(body) })).rejects.toThrow('GG-02：担架电梯规则内容与冻结版本不一致');
  });

  it('rejects ambiguous inventory and identifies the invalid clause in a batch', async () => {
    const input = entries();
    await expect(compileRulePackageV1([...input, input[0]])).rejects.toThrow('规则编号重复');
    const invalid: RulePackageEntryV1 = { ...input[2], profile: input[0].profile };
    await expect(compileRulePackageV1([...input.slice(0, 2), invalid])).rejects.toThrow('JG-03');
  });
});
