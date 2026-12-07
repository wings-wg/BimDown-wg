import type { ObjectRef } from './model-catalog.js';

export type FeasibilityState = 'ready' | 'derivable' | 'missing-data' | 'semantic-mismatch' |
  'applicability-unconfirmed' | 'clarification-required' | 'unsupported-tool' | 'stale-version' | 'not-applicable';

export interface FeasibilityBlocker {
  code: string;
  reasonCode?: string;
  action: 'supplement-evidence' | 'review-applicability' | 'review-rule' | 'supply-tool' | 'refresh-binding' | 'review-input';
  file?: string;
  fields?: readonly string[];
}

export type FeasibilityAction = FeasibilityBlocker['action'];

export interface FeasibilityFinding {
  ruleId: string;
  ruleVersion: string | null;
  object: ObjectRef | null;
  phase: 'preflight' | 'rule-binding' | 'result-adapter';
  state: FeasibilityState;
  reason: string;
  blockers: FeasibilityBlocker[];
}

export interface FeasibilityReport<T extends FeasibilityFinding = FeasibilityFinding> {
  version: 1;
  modelVersion: string;
  results: T[];
}

export function feasibilityBlocker(state: FeasibilityState, code: string): FeasibilityBlocker {
  const action = state === 'missing-data' ? 'supplement-evidence'
    : state === 'applicability-unconfirmed' ? 'review-applicability'
    : state === 'clarification-required' ? 'review-rule'
    : state === 'unsupported-tool' ? 'supply-tool'
    : state === 'stale-version' ? 'refresh-binding' : 'review-input';
  return { code, action };
}

export function permitsPlan(state: FeasibilityState) {
  return state === 'ready' || state === 'derivable';
}

type EvidenceHint = { files?: readonly string[]; fields?: readonly string[] };
type FeasibilityTask = Omit<FeasibilityFinding, 'blockers'> & {
  action: FeasibilityAction;
  blocker: FeasibilityBlocker;
  files: string[];
  fields: string[];
};

/** One immediate action per stopped binding. Detailed requirements on the blocker take precedence over rule-level hints. */
export function buildFeasibilityWorklist(report: FeasibilityReport,
  hintFor?: (finding: FeasibilityFinding) => EvidenceHint | undefined) {
  const states: Record<FeasibilityState, number> = {
    ready: 0, derivable: 0, 'missing-data': 0, 'semantic-mismatch': 0, 'applicability-unconfirmed': 0,
    'clarification-required': 0, 'unsupported-tool': 0, 'stale-version': 0, 'not-applicable': 0,
  };
  const tasks: FeasibilityTask[] = [];
  for (const finding of report.results) {
    const { blockers, object, phase, reason, ruleId, ruleVersion, state } = finding;
    states[state]++;
    if (permitsPlan(state) || state === 'not-applicable') continue;
    const next = feasibilityBlocker(state, state);
    const blocker = blockers.find(item => item.action === next.action) ?? next;
    const usesEvidence = next.action !== 'review-rule' && next.action !== 'supply-tool';
    const hint = usesEvidence ? hintFor?.(finding) : undefined;
    const files = (blocker.file ? [blocker.file] : hint?.files ?? []).map(path =>
      object ? path.replace('<楼层>', () => object.scope) : path);
    tasks.push({ object, phase, reason, ruleId, ruleVersion, state, action: next.action, blocker,
      files: [...new Set(files)], fields: [...new Set(blocker.fields ?? hint?.fields ?? [])] });
  }
  return { version: 1 as const, modelVersion: report.modelVersion, states, tasks };
}
