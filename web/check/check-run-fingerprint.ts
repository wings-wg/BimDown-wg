import type { CheckItem } from './check-import.js';
import { WINDOW_PROTECTION_TOOL } from './conditional-requirement.js';
import { GROUPED_COUNT_TOOL } from './grouped-count-rule.js';
import { ROOM_PLACEMENT_TOOL } from './room-placement-rule.js';
import { STAIR_HEADROOM_EXECUTOR } from './component-minimum.js';
import { fingerprint } from './fingerprint.js';
export { fingerprint } from './fingerprint.js';

export const CLEAR_HEIGHT_EXECUTOR = 'clear-height-with-local-exception@4';
export const CHECK_EVIDENCE_VERSION = 2;

export type CheckRunFingerprint = {
  ruleVersion: string;
  executor: string;
  tool?: { id: string; version: number };
  plan: string;
  evidence: string;
  evidenceVersion?: number;
  review: string;
};

export function checkRule(item: CheckItem) {
  return item.rule ?? item.clearHeightRule ?? item.doorWidthRule ?? item.overlapRule ?? item.componentMinimumRule ??
    item.dwellingMinimumRule ?? item.conditionalRequirementRule ?? item.groupedCountRule ?? item.roomPlacementRule;
}

export async function runFingerprint(item: CheckItem, evidence: string, review: string): Promise<CheckRunFingerprint | undefined> {
  const rule = checkRule(item);
  if (!rule) return undefined;
  const library = item.libraryTool;
  const tool = library ? { id: library.id, version: library.version } : undefined;
  const executor = item.clearHeightRule ? CLEAR_HEIGHT_EXECUTOR
    : item.overlapRule ? 'space-overlap@2' : item.doorWidthRule ? 'door-clear-width-by-use@2'
      : item.componentMinimumRule ? STAIR_HEADROOM_EXECUTOR
        : item.dwellingMinimumRule ? 'dwelling-count-minimum@1'
          : item.conditionalRequirementRule ? WINDOW_PROTECTION_TOOL
            : item.groupedCountRule ? GROUPED_COUNT_TOOL
              : item.roomPlacementRule ? ROOM_PLACEMENT_TOOL : item.rule?.concept === 'storey.architectural-height' ? 'storey-height-review@2' : item.libraryTool ? 'tool-scalar-threshold@2' : 'scalar-threshold@1';
  return {
    ruleVersion: rule.version, executor, tool, evidence, evidenceVersion: CHECK_EVIDENCE_VERSION, review,
    plan: await fingerprint({ rule: { ...rule, reviewed: true }, executor, tool, recipe: library?.recipe }),
  };
}
