import {
  WINDOW_PROTECTION_TOOL,
  WINDOW_SILL_HEIGHT,
  validateWindowRuleVersion,
  type ConditionalRequirementRule,
} from './conditional-requirement.js';
import { diagnoseDependencies, type DependencyIssue, type FeasibilityNode } from './feasibility-graph.js';
import type { FeasibilityFinding } from './feasibility.js';
import type { ObjectRef } from './model-catalog.js';
import { validRef } from './reviewed-evidence.js';
import { textPresent } from './tool-recipes.js';

export type WindowType = 'regular' | 'floor-to-ceiling' | 'bay-window';
export type WindowSillBasis = 'finish-floor' | 'walkable-surface' | 'unknown';

export interface WindowSillEvidenceInput {
  value: number;
  unit: string;
  windowType: WindowType;
  sillBasis?: WindowSillBasis;
  confirmed: boolean;
  source: string;
  evidenceVersion?: string;
}

export interface WindowGuardEvidenceInput {
  hasGuard: boolean;
  sameLocationConfirmed: boolean;
  confirmed: boolean;
  source: string;
  evidenceVersion?: string;
}

export interface WindowApplicabilityInput {
  ruleId: string;
  ruleVersion: string;
  applicability: string;
  confirmed: boolean;
  excluded?: boolean;
  source: string;
}

export interface WindowFeasibilityInput {
  rule: ConditionalRequirementRule;
  modelVersion: string;
  /** Expected current evidence edition; evidence with a different version is flagged `stale-version`. */
  expectedEvidenceVersion?: string;
  object: ObjectRef;
  applicability?: WindowApplicabilityInput;
  sill?: WindowSillEvidenceInput;
  guard?: WindowGuardEvidenceInput;
}

function issue(state: DependencyIssue['state'], code: string, reason: string, ...fields: string[]): DependencyIssue {
  return { state, code, reason, fields };
}

function toMetres(value: number, unit: string): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  if (unit === 'm') return value;
  if (unit === 'mm') return value / 1000;
  return null;
}

function diagnoseSill(
  sill: WindowSillEvidenceInput | undefined,
  expectedEvidenceVersion: string | undefined,
): { sillHeightM: number | null; issue?: DependencyIssue } {
  if (!sill || !Number.isFinite(sill.value) || !textPresent(sill.unit) || sill.confirmed !== true || !textPresent(sill.source)) {
    return {
      sillHeightM: null,
      issue: issue('missing-data', 'incomplete-window-sill', '缺少已确认的窗台净高、单位或来源。', 'sill'),
    };
  }
  if (!['m', 'mm'].includes(sill.unit) || sill.value < 0) {
    return {
      sillHeightM: null,
      issue: issue('semantic-mismatch', 'invalid-sill-unit', '窗台净高必须为非负长度单位 m 或 mm。', 'sill.unit', 'sill.value'),
    };
  }
  if (expectedEvidenceVersion && textPresent(sill.evidenceVersion) && sill.evidenceVersion !== expectedEvidenceVersion) {
    return {
      sillHeightM: null,
      issue: issue('stale-version', 'stale-sill-evidence', '窗台净高量测属于旧版证据，须刷新复核。', 'sill.evidenceVersion'),
    };
  }
  if (!sill.sillBasis || sill.sillBasis === 'unknown') {
    return {
      sillHeightM: null,
      issue: issue('missing-data', 'missing-sill-basis', '未注明窗台净高起算面口径（完成面或可踏面）。', 'sill.sillBasis'),
    };
  }
  if (sill.windowType === 'bay-window' && sill.sillBasis !== 'walkable-surface') {
    return {
      sillHeightM: null,
      issue: issue('semantic-mismatch', 'bay-window-sill-basis', '飘窗须按可踏面（walkable-surface）起算窗台净高。', 'sill.windowType', 'sill.sillBasis'),
    };
  }
  return { sillHeightM: toMetres(sill.value, sill.unit) };
}

function diagnoseGuard(
  guard: WindowGuardEvidenceInput | undefined,
  expectedEvidenceVersion: string | undefined,
): DependencyIssue | undefined {
  if (!guard || guard.confirmed !== true || !textPresent(guard.source)) {
    return issue('missing-data', 'missing-window-guard', '窗台净高低于触发限值，缺少已确认的同部位防护证据。', 'guard');
  }
  if (expectedEvidenceVersion && textPresent(guard.evidenceVersion) && guard.evidenceVersion !== expectedEvidenceVersion) {
    return issue('stale-version', 'stale-guard-evidence', '外窗防护复核属于旧版证据，须刷新复核。', 'guard.evidenceVersion');
  }
  if (guard.sameLocationConfirmed !== true) {
    return issue('semantic-mismatch', 'guard-location-unconfirmed', '防护措施未确认位于与窗台净高相同的部位。', 'guard.sameLocationConfirmed');
  }
  return undefined;
}

/**
 * C2 conditional dependency graph diagnosis for JT-11 exterior window sill protection.
 * Only attaches the `guard` evidence dependency when sill height is strictly below `rule.sillThreshold`.
 * Returns a standard `FeasibilityFinding` plus validated `EvidenceGraph` compatible with cross-object impact analysis.
 */
export async function diagnoseWindowProtection(input: WindowFeasibilityInput) {
  const { rule, modelVersion, expectedEvidenceVersion, object, applicability, sill, guard } = input;
  await validateWindowRuleVersion(rule);

  const ruleIssue = !rule.reviewed
    ? issue('clarification-required', 'candidate-rule', '外窗防护规则待审核。', 'rule.reviewed')
    : undefined;
  const scopeIssue = !textPresent(modelVersion) || !validRef(object) || object.table !== 'window'
    ? issue('missing-data', 'window-binding', '需提供模型版本及带作用域的外窗引用。', 'modelVersion', 'object')
    : undefined;

  const staleApp = applicability?.ruleId === rule.id && textPresent(applicability.ruleVersion) &&
    applicability.ruleVersion !== rule.version;
  const excluded = applicability?.confirmed === true && applicability.excluded === true &&
    applicability.ruleId === rule.id && applicability.ruleVersion === rule.version &&
    textPresent(applicability.source);

  const appIssue = excluded
    ? undefined
    : staleApp
      ? issue('stale-version', 'stale-applicability', '外窗适用性复核属于旧规则版本。', 'applicability.ruleVersion')
      : applicability?.confirmed !== true || applicability.ruleId !== rule.id ||
          applicability.ruleVersion !== rule.version || applicability.applicability !== rule.applicability ||
          !textPresent(applicability.source)
        ? issue('applicability-unconfirmed', 'review-applicability', '需复核本外窗的适用范围及来源。', 'applicability')
        : undefined;

  if (excluded && !ruleIssue && !scopeIssue) {
    const nodes: FeasibilityNode[] = [
      { id: 'rule', kind: 'rule', inputs: ['object', 'applicability'] },
      { id: 'object', kind: 'evidence', inputs: [] },
      { id: 'applicability', kind: 'evidence', inputs: [] },
    ];
    const dependencies = diagnoseDependencies(modelVersion, nodes, 'rule');
    const finding: FeasibilityFinding = {
      ruleId: rule.id,
      ruleVersion: rule.version,
      object,
      phase: 'preflight',
      state: 'not-applicable',
      reason: '本外窗经复核确认不适用当前防护条款。',
      blockers: [],
    };
    return { ...dependencies, finding, guardTriggered: false, sillHeightM: null };
  }

  const sillCheck = diagnoseSill(sill, expectedEvidenceVersion);
  const guardTriggered = sillCheck.sillHeightM !== null && sillCheck.sillHeightM < rule.sillThreshold - 1e-9;

  const nodes: FeasibilityNode[] = [
    { id: 'rule', kind: 'rule', inputs: ['object', 'applicability', WINDOW_PROTECTION_TOOL], issue: ruleIssue },
    { id: 'object', kind: 'evidence', inputs: [], issue: scopeIssue },
    { id: 'applicability', kind: 'evidence', inputs: [], issue: appIssue },
    {
      id: WINDOW_PROTECTION_TOOL,
      kind: 'tool',
      inputs: guardTriggered ? [WINDOW_SILL_HEIGHT, 'guard'] : [WINDOW_SILL_HEIGHT],
    },
    { id: WINDOW_SILL_HEIGHT, kind: 'concept', inputs: ['sill'] },
    { id: 'sill', kind: 'evidence', inputs: [], issue: sillCheck.issue },
    ...(guardTriggered
      ? [{ id: 'guard', kind: 'evidence' as const, inputs: [], issue: diagnoseGuard(guard, expectedEvidenceVersion) }]
      : []),
  ];

  const dependencies = diagnoseDependencies(modelVersion, nodes, 'rule');
  const first = dependencies.blockers[0];
  const finding: FeasibilityFinding = {
    ruleId: rule.id,
    ruleVersion: rule.version,
    object: object ?? null,
    phase: 'preflight',
    state: first?.state ?? 'ready',
    reason: first?.reason ?? (guardTriggered
      ? '窗台净高低于触发限值且已具备同部位防护证据，可交 C3 执行判定。'
      : '窗台净高未低于触发限值，无需防护证据，可交 C3 执行判定。'),
    blockers: dependencies.blockers,
  };

  return { ...dependencies, finding, guardTriggered, sillHeightM: sillCheck.sillHeightM };
}
