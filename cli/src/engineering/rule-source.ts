import { fingerprint } from './fingerprint.js';
import type { EngineeringRule } from './index.js';

export type RuleSourceInputV1 = { id: string; source: EngineeringRule['source'] & { edition: string }; applicability: string };

export const named = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export const onlyFields = (value: object, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

export function readRuleSource(input: RuleSourceInputV1, reviewer?: string) {
  if (!named(input?.source?.text) || !named(input.source.edition) || reviewer !== undefined && !named(reviewer))
    throw new Error('规则原文、来源版次或审核人无效。');
  if (!onlyFields(input, ['id', 'source', 'applicability']) || !onlyFields(input.source, ['document', 'locator', 'text', 'edition']))
    throw new Error('规则来源含有未支持的字段，须先澄清附加条件或例外。');
  const { document, locator, text, edition } = input.source;
  return { source: { document, locator, text }, sourceEdition: edition, reviewed: reviewer !== undefined };
}

export async function freezeRuleVersion(prefix: string, body: object) {
  return prefix + await fingerprint(body);
}
