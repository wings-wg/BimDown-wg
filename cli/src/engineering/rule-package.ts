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

export type RuleSemanticConflictCode =
  | 'unreviewed-candidate'
  | 'duplicate-applicability-conflict'
  | 'mixed-source-edition';

export interface RuleSemanticAuditIssue {
  code: RuleSemanticConflictCode;
  ruleIds: string[];
  message: string;
}

export interface RuleSemanticSummary {
  id: string;
  profile: string;
  version: string;
  reviewed: boolean;
  applicability: string;
  sourceDocument: string;
  sourceEdition: string | null;
  sourceLocator: string;
}

/**
 * C1 package-level semantic audit: verifies the rule package first, then flags
 * unreviewed candidates (held in C1), conflicting rules sharing profile+applicability,
 * and mixed editions of the same source document.
 */
export async function auditRulePackageSemantics(value: unknown) {
  const verified = await verifyRulePackageV1(value);
  const packet = value as RulePackageV1;
  const issues: RuleSemanticAuditIssue[] = [];
  const summaries: RuleSemanticSummary[] = [];
  const byProfileApp = new Map<string, PackageRule[]>();
  const editionsByDoc = new Map<string, Map<string, string[]>>();

  for (const rule of packet.rules) {
    const profile = 'kind' in rule ? rule.kind : rule.concept;
    const sourceEdition = rule.semantics?.sourceEdition ?? null;
    summaries.push({
      id: rule.id,
      profile,
      version: rule.version,
      reviewed: rule.reviewed,
      applicability: rule.applicability,
      sourceDocument: rule.source.document,
      sourceEdition,
      sourceLocator: rule.source.locator,
    });

    if (!rule.reviewed) {
      issues.push({
        code: 'unreviewed-candidate',
        ruleIds: [rule.id],
        message: `规则 ${rule.id} 尚未通过审核，停留在 C1 候选态，禁止放行至 C3 执行。`,
      });
    }

    const appKey = `${profile}\0${rule.applicability.trim()}`;
    const list = byProfileApp.get(appKey);
    if (list) list.push(rule);
    else byProfileApp.set(appKey, [rule]);

    if (sourceEdition) {
      let docMap = editionsByDoc.get(rule.source.document);
      if (!docMap) { docMap = new Map(); editionsByDoc.set(rule.source.document, docMap); }
      const ids = docMap.get(sourceEdition);
      if (ids) ids.push(rule.id);
      else docMap.set(sourceEdition, [rule.id]);
    }
  }

  for (const [, group] of byProfileApp) {
    if (group.length < 2) continue;
    issues.push({
      code: 'duplicate-applicability-conflict',
      ruleIds: group.map(r => r.id),
      message: `规则 ${group.map(r => r.id).join('、')} 具有相同的类型与适用范围（${group[0].applicability}），需澄清是否存在条款冲突或细分例外。`,
    });
  }

  for (const [doc, editionMap] of editionsByDoc) {
    if (editionMap.size < 2) continue;
    const allIds = [...editionMap.values()].flat();
    issues.push({
      code: 'mixed-source-edition',
      ruleIds: allIds,
      message: `同一来源文档 ${doc} 在规则包内混用了多个版次（${[...editionMap.keys()].join('、')}）。`,
    });
  }

  return {
    digest: verified.digest,
    ok: issues.length === 0,
    readyForExecution: verified.candidates === 0 && !issues.some(i => i.code === 'duplicate-applicability-conflict'),
    summaries,
    issues,
  };
}

export type RuleBindingFreshnessStatus = 'fresh' | 'stale' | 'missing';

export interface RuleBindingCheckResult {
  ruleId: string;
  boundVersion: string;
  currentVersion: string | null;
  status: RuleBindingFreshnessStatus;
}

/**
 * Checks frozen execution/evidence rule bindings against a verified RulePackageV1.
 * Any version change invalidates old bindings (`stale`), while missing rules are flagged (`missing`).
 */
export function checkRuleBindingFreshness(
  pkg: RulePackageV1,
  bindings: readonly { ruleId: string; ruleVersion: string }[],
) {
  const byId = new Map(pkg.rules.map(r => [r.id, r]));
  const results: RuleBindingCheckResult[] = bindings.map(b => {
    const current = byId.get(b.ruleId);
    if (!current) {
      return { ruleId: b.ruleId, boundVersion: b.ruleVersion, currentVersion: null, status: 'missing' };
    }
    return {
      ruleId: b.ruleId,
      boundVersion: b.ruleVersion,
      currentVersion: current.version,
      status: current.version === b.ruleVersion ? 'fresh' : 'stale',
    };
  });
  return {
    allFresh: results.every(r => r.status === 'fresh'),
    freshCount: results.filter(r => r.status === 'fresh').length,
    staleCount: results.filter(r => r.status === 'stale').length,
    missingCount: results.filter(r => r.status === 'missing').length,
    results,
  };
}
