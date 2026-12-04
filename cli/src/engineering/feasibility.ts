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
