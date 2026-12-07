import { compileClearHeightRuleV1, validateClearHeightRuleVersion, type ClearHeightRule } from './clear-height.js';
import { compileWindowRuleV1, validateWindowRuleVersion, type ConditionalRequirementRule } from './conditional-requirement.js';
import { compileDoorWidthRuleV1, validateDoorWidthRuleVersion, type DoorWidthRule } from './door-width-rule.js';
import { fingerprint } from './fingerprint.js';
import { compileStretcherElevatorRuleV1, validateGroupedCountRuleVersion, type GroupedCountRule } from './grouped-count-rule.js';
import { named, onlyFields, type RuleSourceInputV1 } from './rule-source.js';
import { compileSlabThicknessRuleV1, validateSlabThicknessRuleVersion, STRUCTURAL_THICKNESS, type SlabThicknessRuleV1 } from './slab-thickness-rule.js';
import { compileStairHeadroomRuleV1, validateStairHeadroomRuleVersion, type ComponentMinimumRule } from './stair-headroom-rule.js';

export const RULE_PACKAGE_KIND = 'bimdown-engineering-rule-package';
const compilers = {
  'window-sill-protection': compileWindowRuleV1,
  'clear-height-with-local-exception': compileClearHeightRuleV1,
  [STRUCTURAL_THICKNESS]: compileSlabThicknessRuleV1,
  'door-clear-width-by-use': compileDoorWidthRuleV1,
  'stair-headroom': compileStairHeadroomRuleV1,
  'stretcher-elevators': compileStretcherElevatorRuleV1,
};
export type RulePackageEntryV1 = { profile: keyof typeof compilers; source: RuleSourceInputV1; reviewer?: string };
type PackageRule = ConditionalRequirementRule | ClearHeightRule | SlabThicknessRuleV1 | DoorWidthRule | ComponentMinimumRule | GroupedCountRule;
export type RulePackageV1 = { kind: typeof RULE_PACKAGE_KIND; version: 1; rules: PackageRule[]; digest: string };

function validateInventory<T>(rows: unknown, idOf: (row: T) => unknown): asserts rows is T[] {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new Error('规则包须包含 1 至 500 条规则。');
  const ids = new Set<string>();
  for (const row of rows) {
    const value = idOf(row);
    if (!named(value)) throw new Error('规则编号缺失或无效。');
    if (ids.has(value.trim())) throw new Error(`规则编号重复：${value}`);
    ids.add(value.trim());
  }
}

/** Freeze each source using its explicitly selected profile, preserving package order. */
export async function compileRulePackageV1(entries: readonly RulePackageEntryV1[]): Promise<RulePackageV1> {
  validateInventory<RulePackageEntryV1>(entries, entry => entry?.source?.id);
  const rules: PackageRule[] = [];
  for (const entry of entries) {
    if (!onlyFields(entry, ['profile', 'source', 'reviewer']) || !named(entry.profile) || !Object.hasOwn(compilers, entry.profile))
      throw new Error(`${entry.source.id} 的规则类型未知或输入字段不受支持。`);
    try { rules.push(await compilers[entry.profile](entry.source, entry.reviewer)); }
    catch (error) { throw new Error(`${entry.source.id}：${error instanceof Error ? error.message : String(error)}`); }
  }
  const body = { kind: RULE_PACKAGE_KIND, version: 1, rules } satisfies Omit<RulePackageV1, 'digest'>;
  return { ...body, digest: await fingerprint(body) };
}

/** Verify both aggregate integrity and each profile's deterministic source and version rules. */
export async function verifyRulePackageV1(value: unknown) {
  const packet = value as RulePackageV1 | null;
  if (packet?.kind !== RULE_PACKAGE_KIND || packet.version !== 1 || !named(packet.digest) ||
      !onlyFields(packet, ['kind', 'version', 'rules', 'digest'])) throw new Error('规则包版本或摘要格式无效。');
  validateInventory<PackageRule>(packet.rules, rule => rule?.id);
  const { digest, ...body } = packet;
  if (digest !== await fingerprint(body)) throw new Error('规则包摘要不一致。');
  const entries = await Promise.all(packet.rules.map(async rule => {
    try {
      if (rule.semantics?.schemaVersion !== 1) throw new Error('缺少来源绑定的规则 v1 语义。');
      if ('kind' in rule) switch (rule.kind) {
        case 'conditional-requirement': await validateWindowRuleVersion(rule); break;
        case 'clear-height-with-local-exception': await validateClearHeightRuleVersion(rule); break;
        case 'door-clear-width-by-use': await validateDoorWidthRuleVersion(rule); break;
        case 'component-minimum': await validateStairHeadroomRuleVersion(rule); break;
        case 'grouped-count-minimum': await validateGroupedCountRuleVersion(rule); break;
        default: throw new Error('规则类型不受支持。');
      } else {
        if (rule.concept !== STRUCTURAL_THICKNESS) throw new Error('规则类型不受支持。');
        await validateSlabThicknessRuleVersion(rule);
      }
      return { id: rule.id, version: rule.version, reviewed: rule.reviewed };
    } catch (error) { throw new Error(`${rule.id}：${error instanceof Error ? error.message : String(error)}`); }
  }));
  const reviewed = entries.filter(entry => entry.reviewed).length;
  return { digest, entries, reviewed, candidates: entries.length - reviewed };
}
