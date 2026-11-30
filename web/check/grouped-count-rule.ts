import type { EngineeringRule } from './core/index.js';
import { textPresent } from './core/tool-recipes.js';

export const GROUPED_COUNT_TOOL = 'grouped-count-minimum@1';
export const groupedCountProfiles = {
  'stretcher-elevators': { title: '担架电梯配置', group: '住宅单元', member: '电梯',
    checks: ['cabin', 'shaft', 'clearDoorWidth'] },
  'ev-ready-fixed-parking': { title: '固定车位充电条件', group: '整项目', member: '固定车位',
    checks: ['installed', 'reserved', 'powerCapacity', 'cableTraySpare'] },
} as const;
export type GroupedCountProfile = keyof typeof groupedCountProfiles;
export type GroupedCountRule = Pick<EngineeringRule, 'id' | 'version' | 'reviewed' | 'source' | 'applicability'> & {
  kind: 'grouped-count-minimum';
  profile: GroupedCountProfile;
  minimum: number;
};

export function validateGroupedCountRule(rule: GroupedCountRule) {
  if (rule?.kind !== 'grouped-count-minimum' || !Object.hasOwn(groupedCountProfiles, rule.profile) ||
      !Number.isSafeInteger(rule.minimum) || rule.minimum <= 0 ||
      (rule.profile === 'ev-ready-fixed-parking' && rule.minimum !== 100) || typeof rule.reviewed !== 'boolean' ||
      ![rule.id, rule.version, rule.applicability, rule.source?.document, rule.source?.locator, rule.source?.text].every(textPresent))
    throw new Error('分组计数规则缺少有效的审核范围、依据或限值。');
}
