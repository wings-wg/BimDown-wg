import { groupedRuleBinding, inspectGroupedInventory, matchesGroupedRuleBinding } from './grouped-count.js';
import { groupedCountProfiles, validateGroupedCountRule, validateGroupedCountRuleVersion, type GroupedCountProfile, type GroupedCountRule } from './grouped-count-rule.js';
import { objectId, type parseEvidence } from './tool-evidence.js';
import { writeProjectReviewEvidence, type ProjectReviewEvidence, type ProjectReviewFiles } from './project-review-evidence.js';
export { readProjectReviewEvidence as readGroupedReviewEvidence } from './project-review-evidence.js';

export const groupedCheckLabels: Record<string, string> = {
  cabin: '轿厢条件', shaft: '井道条件', clearDoorWidth: '开门净宽条件', installed: '已建充电设施',
  reserved: '具备安装预留条件', powerCapacity: '配电容量条件', cableTraySpare: '桥架余量条件',
};
export type GroupMemberReview = { scope: string; id: string; checks: Record<string, boolean | null>; confirmed: boolean; source: string };
export type GroupReview = { scope: string; id: string; complete: boolean; expectedCount: string; countSource: string; members: GroupMemberReview[] };
export type GroupedReview = { decision: '' | 'applies' | 'does-not-apply'; applicabilitySource: string;
  complete: boolean; expectedGroupCount: string; scopeSource: string; groupCountSource: string; groups: GroupReview[] };
export const blankGroupedReview: GroupedReview = { decision: '', applicabilitySource: '', complete: false,
  expectedGroupCount: '', scopeSource: '', groupCountSource: '', groups: [] };
export function blankGroupMember(profile: GroupedCountProfile): GroupMemberReview {
  return { scope: '', id: '', checks: Object.fromEntries(groupedCountProfiles[profile].checks.map(key => [key, null])), confirmed: false, source: '' };
}
export function blankReviewGroup(profile: GroupedCountProfile, projectId: string): GroupReview {
  return { scope: profile === 'ev-ready-fixed-parking' ? 'global' : '', id: profile === 'ev-ready-fixed-parking' ? projectId : '',
    complete: false, expectedCount: '', countSource: '', members: [] };
}
const applicationKey = (object: Parameters<typeof objectId>[0], rule: Pick<GroupedCountRule, 'id' | 'version' | 'applicability'>) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);
type Applicability = NonNullable<ReturnType<ReturnType<typeof parseEvidence>['applicability']['get']>>;

export function editGroupMember(row: GroupMemberReview, patch: Partial<GroupMemberReview>): GroupMemberReview {
  const next = { ...row, ...patch };
  if (['scope', 'id', 'checks', 'source'].some(key => Object.hasOwn(patch, key))) next.confirmed = false;
  if (!next.scope.trim() || !next.id.trim() || !next.source.trim()) next.confirmed = false;
  return next;
}
export function editReviewGroup(group: GroupReview, patch: Partial<GroupReview>): GroupReview {
  const identity = Object.hasOwn(patch, 'scope') || Object.hasOwn(patch, 'id');
  const count = Object.hasOwn(patch, 'expectedCount') || Object.hasOwn(patch, 'countSource');
  return { ...group, ...patch, ...((identity || count) && { complete: false }),
    ...(identity && { members: (patch.members ?? group.members).map(row => ({ ...row, confirmed: false })) }) };
}
export const groupedPasteHeader = (profile: GroupedCountProfile) =>
  ['作用域', '编号', ...groupedCountProfiles[profile].checks.map(key => groupedCheckLabels[key]), '来源'].join('\t');
export function parseGroupedMemberPaste(text: string, profile: GroupedCountProfile): GroupMemberReview[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/(?:\r?\n)+$/, '').split(/\r?\n/);
  if (lines.shift()?.trim() !== groupedPasteHeader(profile)) throw new Error('表头须与当前核查类型的示例一致，以制表符分隔。');
  if (!lines.length || lines.length > 20_000) throw new Error('请提供 1 至 20,000 条成员记录。');
  const keys = groupedCountProfiles[profile].checks;
  return lines.map((line, index) => {
    const cells = line.split('\t').map(value => value.trim());
    if (cells.length !== keys.length + 3 || !cells[0] || !cells[1] ||
        cells.slice(2, -1).some(value => !['满足', '不满足', '待核'].includes(value)))
      throw new Error(`第 ${index + 2} 行须有作用域、编号、各项条件（满足/不满足/待核）及来源。`);
    return { scope: cells[0], id: cells[1], confirmed: false, source: cells.at(-1)!,
      checks: Object.fromEntries(keys.map((key, i) => [key, cells[i + 2] === '待核' ? null : cells[i + 2] === '满足'])) };
  });
}

export function getGroupedReview(evidence: ProjectReviewEvidence, rule: GroupedCountRule): { draft: GroupedReview; saved: boolean } {
  validateGroupedCountRule(rule);
  const object = { scope: 'global', table: 'project', id: evidence.projectId };
  const key = applicationKey(object, rule);
  if (evidence.parsed.duplicate.has(key)) throw new Error('项目的条款适用性记录重复，请先处理冲突。');
  const decision = evidence.parsed.applicability.get(key);
  const raw = evidence.parsed.countInventories?.[rule.profile] as Record<string, unknown> | undefined;
  let groups: GroupReview[] = [];
  if (raw !== undefined) {
    if (!raw || raw.projectId !== evidence.projectId || typeof raw.complete !== 'boolean' ||
        !Number.isSafeInteger(raw.expectedGroupCount) || (raw.expectedGroupCount as number) <= 0 ||
        typeof raw.scopeSource !== 'string' || typeof raw.groupCountSource !== 'string' || !Array.isArray(raw.groups) || raw.groups.length > 20_000)
      throw new Error('已保存的分组清单格式或项目编号无效，请核对证据文件。');
    let count = 0;
    groups = raw.groups.map((value: unknown) => {
      const group = value as Record<string, unknown> | null;
      if (!group || typeof group.scope !== 'string' || typeof group.id !== 'string' || typeof group.complete !== 'boolean' ||
          !Number.isSafeInteger(group.expectedCount) || (group.expectedCount as number) < 0 || typeof group.countSource !== 'string' ||
          !Array.isArray(group.members) || (count += group.members.length) > 20_000) throw new Error('已保存的分组或成员总数格式无效。');
      const members = group.members.map((value: unknown) => {
        const row = value as GroupMemberReview | null;
        if (!row || typeof row.scope !== 'string' || typeof row.id !== 'string' || typeof row.confirmed !== 'boolean' ||
            (row.source !== undefined && typeof row.source !== 'string') ||
            (row.checks !== undefined && (!row.checks || typeof row.checks !== 'object' || Array.isArray(row.checks))))
          throw new Error('已保存的成员或工程条件格式无效。');
        const checks = Object.fromEntries(groupedCountProfiles[rule.profile].checks.map(key => {
          const flag = row.checks?.[key];
          if (flag !== undefined && flag !== null && typeof flag !== 'boolean') throw new Error('成员工程条件须为布尔值或待核。');
          return [key, flag ?? null];
        }));
        return { ...row, checks: { ...row.checks, ...checks }, source: row.source ?? '' };
      });
      return { ...group, scope: group.scope, id: group.id, complete: group.complete, expectedCount: String(group.expectedCount), countSource: group.countSource, members };
    });
  } else if (rule.profile === 'ev-ready-fixed-parking') groups = [blankReviewGroup(rule.profile, evidence.projectId)];
  const saved = !!decision && (!rule.semantics || decision.decision === 'does-not-apply' || matchesGroupedRuleBinding(raw?.ruleBinding, rule));
  return { saved, draft: { ...blankGroupedReview, decision: decision?.decision ?? '', applicabilitySource: decision?.source ?? '',
    complete: raw?.complete === true, expectedGroupCount: raw ? String(raw.expectedGroupCount) : '',
    scopeSource: (raw?.scopeSource as string | undefined) ?? '', groupCountSource: (raw?.groupCountSource as string | undefined) ?? '', groups } };
}

function storeGroupedReview(evidence: ProjectReviewEvidence, rule: GroupedCountRule, draft: GroupedReview) {
  getGroupedReview(evidence, rule);
  if (!['applies', 'does-not-apply'].includes(draft.decision) || !draft.applicabilitySource.trim())
    throw new Error('请选择项目适用性并填写复核依据。');
  const value = evidence.raw === null
    ? { version: 1, modelRevision: evidence.modelRevision, measurements: [], applicability: [] } : JSON.parse(evidence.raw);
  const object = { scope: 'global', table: 'project', id: evidence.projectId };
  if (draft.decision === 'applies') {
    if (!draft.expectedGroupCount.trim() || draft.groups.some(group => !group.expectedCount.trim()))
      throw new Error('请独立填写分组总数及每组成员总数；确认没有成员时显式填写 0。');
    const inventory = { projectId: evidence.projectId, complete: draft.complete, expectedGroupCount: Number(draft.expectedGroupCount),
      ...(rule.semantics && { ruleBinding: groupedRuleBinding(rule) }),
      scopeSource: draft.scopeSource.trim(), groupCountSource: draft.groupCountSource.trim(), groups: draft.groups.map(group => ({
        ...group, scope: group.scope.trim(), id: group.id.trim(), expectedCount: Number(group.expectedCount), countSource: group.countSource.trim(),
        members: group.members.map(row => ({ ...row, scope: row.scope.trim(), id: row.id.trim(), source: row.source.trim() })),
      })) };
    const inspected = inspectGroupedInventory(inventory, evidence.projectId, rule.profile);
    if (!('inventory' in inspected)) throw new Error(inspected.problem);
    for (const group of inventory.groups) for (const row of group.members) {
      if (typeof row.confirmed !== 'boolean' || (row.confirmed && !row.source) || !row.checks ||
          groupedCountProfiles[rule.profile].checks.some(key => typeof row.checks[key] !== 'boolean' && row.checks[key] !== null))
        throw new Error('成员条件须为满足/不满足/待核，已确认成员须有复核来源。');
    }
    if (value.countInventories !== undefined && (!value.countInventories || typeof value.countInventories !== 'object' || Array.isArray(value.countInventories)))
      throw new Error('分组证据节格式无效，请先处理冲突。');
    value.countInventories = { ...value.countInventories, [rule.profile]: inventory };
  }
  value.applicability = [...(value.applicability as Applicability[]).filter(entry => applicationKey(entry.object, {
    id: entry.ruleId, version: entry.ruleVersion, applicability: entry.applicability,
  }) !== applicationKey(object, rule)), { object, ruleId: rule.id, ruleVersion: rule.version,
    applicability: rule.applicability, decision: draft.decision, source: draft.applicabilitySource.trim() }];
  return JSON.stringify(value, null, 2) + '\n';
}
export async function saveGroupedReview(ds: ProjectReviewFiles, evidence: ProjectReviewEvidence, rule: GroupedCountRule, draft: GroupedReview) {
  await validateGroupedCountRuleVersion(rule);
  if (rule.semantics && !rule.reviewed) throw new Error('担架电梯规则须先审核。');
  return writeProjectReviewEvidence(ds, evidence, () => storeGroupedReview(evidence, rule, draft));
}
