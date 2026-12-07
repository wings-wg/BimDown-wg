import { checkInventoryCount, countClassifiedMembers } from './core/inventory-count.js';
import { textPresent } from './core/tool-recipes.js';
import { GROUPED_COUNT_TOOL, groupedCountProfiles, validateGroupedCountRule,
  type GroupedCountProfile, type GroupedCountRule } from './grouped-count-rule.js';
import type { Blocker } from './pal-readiness.js';
import { objectId, type parseEvidence } from './tool-evidence.js';

type Member = { scope: string; id: string; confirmed: boolean; source?: string; checks?: Record<string, unknown> };
type Group = { scope: string; id: string; complete: boolean; expectedCount: number; countSource: string; members: Member[] };
type RuleBinding = { ruleId: string; ruleVersion: string; applicability: string };
type Inventory = { projectId: string; complete: boolean; expectedGroupCount: number;
  scopeSource: string; groupCountSource: string; groups: Group[]; ruleBinding?: unknown };
const scopedKey = ({ scope, id }: { scope: string; id: string }) => JSON.stringify([scope.trim(), id.trim()]);

export const groupedRuleBinding = ({ id, version, applicability }: GroupedCountRule): RuleBinding =>
  ({ ruleId: id, ruleVersion: version, applicability });

export function matchesGroupedRuleBinding(value: unknown, rule: GroupedCountRule) {
  const binding = value as RuleBinding | undefined;
  return binding?.ruleId === rule.id && binding.ruleVersion === rule.version && binding.applicability === rule.applicability;
}

export function inspectGroupedInventory(value: unknown, projectId: string | undefined, profile: GroupedCountProfile) {
  const missing = (problem: string) => ({ problem, blocker: 'confirm-group-inventory' as const });
  const conflict = (problem: string) => ({ problem, blocker: 'input-conflict' as const });
  if (!projectId || !value) return missing('请补充项目编号和对应的经复核分组清单。');
  const { complete, expectedGroupCount, groupCountSource, groups, scopeSource, projectId: inventoryId, ruleBinding } = value as Partial<Inventory>;
  if (inventoryId !== projectId) return conflict('清单项目编号与当前 BIMDown 模型不一致。');
  if (complete !== true || !textPresent(scopeSource) || !textPresent(groupCountSource) ||
      !Array.isArray(groups) || !groups.length || groups.length > 20_000 ||
      groups.some(group => !group || ![group.scope, group.id].every(textPresent)))
    return missing('需确认项目分组覆盖范围、独立分组总数和各组作用域。');
  const groupProblem = checkInventoryCount(groups.map(scopedKey), expectedGroupCount);
  if (groupProblem === 'duplicate') return conflict('同一作用域存在重复分组。');
  if (groupProblem) return missing('分组清单与独立核定的分组总数不一致。');
  if (profile === 'ev-ready-fixed-parking' && (groups.length !== 1 || groups[0].scope !== 'global' || groups[0].id !== projectId))
    return conflict('固定车位应归入整项目的唯一清单。');

  const memberKeys: string[] = [];
  for (const group of groups) {
    if (group.complete !== true || !textPresent(group.countSource) || !Array.isArray(group.members) ||
        group.members.length + memberKeys.length > 20_000 ||
        group.members.some(member => !member || ![member.scope, member.id].every(textPresent)))
      return missing(`分组 ${group.scope}/${group.id} 缺少完整清单、成员作用域或独立总数来源。`);
    const keys = group.members.map(scopedKey);
    const memberProblem = checkInventoryCount(keys, group.expectedCount);
    if (memberProblem === 'duplicate') return conflict(`分组 ${group.scope}/${group.id} 内的成员重复。`);
    if (memberProblem) return missing(`分组 ${group.scope}/${group.id} 的清单与独立核定总数不一致。`);
    memberKeys.push(...keys);
  }
  if (checkInventoryCount(memberKeys, memberKeys.length)) return conflict('同一作用域成员归入多个分组。');
  return { inventory: { groups, scopeSource, groupCountSource, ruleBinding }, memberCount: memberKeys.length };
}

function assessMember(member: Member, profile: GroupedCountProfile) {
  const keys = groupedCountProfiles[profile].checks;
  const checks = Object.fromEntries(keys.map(key => {
    const value = member.checks?.[key];
    return [key, typeof value === 'boolean' ? value : null];
  }));
  const confirmed = member.confirmed === true && textPresent(member.source);
  const chargingReady = checks.installed === true || checks.reserved === true ? true
    : checks.installed === false && checks.reserved === false ? false : null;
  const required = profile === 'stretcher-elevators' ? Object.values(checks)
    : [chargingReady, checks.powerCapacity, checks.cableTraySpare];
  const qualifies = !confirmed ? null : required.includes(false) ? false : required.includes(null) ? null : true;
  return { scope: member.scope.trim(), id: member.id.trim(), source: textPresent(member.source) ? member.source : undefined,
    checks, confirmed, qualifies };
}

export function checkGroupedCount(rule: GroupedCountRule, projectId: string | undefined,
  inspection: ReturnType<typeof inspectGroupedInventory>, modelVersion: string,
  evidence?: ReturnType<typeof parseEvidence>, evidenceError?: string) {
  validateGroupedCountRule(rule);
  const object = projectId ? { scope: 'global', table: 'project', id: projectId } : null;
  const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, modelVersion, tool: GROUPED_COUNT_TOOL,
    resultScope: 'project' as const, object, name: groupedCountProfiles[rule.profile].title };
  const pending = (reason: string, blocker: Blocker) => ({ ...base, status: 'indeterminate' as const, reason, blocker });
  if (evidenceError) return pending(evidenceError, 'invalid-evidence');
  if (!object) return pending('请补充项目编号及分组清单。', 'confirm-group-inventory');
  const key = JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);
  if (evidence?.duplicate.has(key)) return pending('项目适用性证据重复。', 'input-conflict');
  const decision = evidence?.applicability.get(key);
  if (!decision && rule.semantics && [...evidence?.applicability.values() ?? []].some(entry =>
    entry.ruleId === rule.id && entry.ruleVersion !== rule.version && objectId(entry.object) === objectId(object)))
    return pending('项目适用性复核属于旧规则版本，请按本版重新确认。', 'stale-grouped-rule');
  if (!rule.reviewed || !decision) return pending('请确认本规则版本及适用范围。', 'confirm-applicability');
  if (decision.decision === 'does-not-apply') return { ...base, status: 'not-applicable' as const, reason: decision.source };
  if (!('inventory' in inspection)) return pending(inspection.problem, inspection.blocker);

  const { groups, scopeSource, groupCountSource, ruleBinding } = inspection.inventory;
  if (rule.semantics && !matchesGroupedRuleBinding(ruleBinding, rule))
    return pending('住宅单元及电梯清单未绑定本规则版本，请按本版复核并保存清单。', 'stale-grouped-rule');
  const summaries = groups.map(group => {
    const members = group.members.map(member => assessMember(member, rule.profile));
    const count = countClassifiedMembers(members.map(member => member.qualifies));
    const required = rule.profile === 'stretcher-elevators' && count.total > 0 ? rule.minimum : count.total;
    const status = !count.total ? 'not-applicable' : count.unresolved ? 'indeterminate'
      : count.qualifying < required ? 'fail' : 'pass';
    return { scope: group.scope.trim(), id: group.id.trim(), countSource: group.countSource, ...count, required, status, members } as const;
  });
  const details = { scopeSource, groupCountSource, applicabilitySource: decision.source, profile: rule.profile, groups: summaries,
    ...(rule.semantics && { ruleBinding: groupedRuleBinding(rule), minimumQuote: rule.semantics.quote }) };
  if (summaries.some(group => group.status === 'indeterminate'))
    return { ...pending('部分成员的工程条件或复核来源尚未确认。', 'confirm-group-classification'), groupedCount: details };
  const status = summaries.some(group => group.status === 'fail') ? 'fail' : summaries.some(group => group.status === 'pass') ? 'pass' : 'not-applicable';
  return { ...base, status, groupedCount: details } as const;
}
