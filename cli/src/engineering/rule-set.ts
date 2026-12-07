import { diagnose, executeRule, validateRule, type Diagnostic, type EngineeringDatum, type EngineeringRule } from './index.js';
import { objectId } from './model-catalog.js';
import { feasibilityBlocker, permitsPlan, type FeasibilityFinding, type FeasibilityReport, type FeasibilityState } from './feasibility.js';
export type { FeasibilityState } from './feasibility.js';

export interface ScalarRuleSet {
  rules: Array<EngineeringRule & { targetTable: string }>;
}

export interface ScalarEvidenceSet {
  modelVersion: string;
  targets: Array<{
    object: EngineeringDatum['object'];
    applicability: Array<{
      ruleId: string;
      ruleVersion: string;
      decision: 'applies' | 'does-not-apply';
      source: string;
    }>;
    measurements: Array<Omit<EngineeringDatum, 'object' | 'modelVersion'>>;
  }>;
}

const hasText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function uniqueIndex<T>(items: T[], key: (item: T) => string, label: string): Map<string, T> {
  const index = new Map<string, T>();
  for (const item of items) {
    const id = key(item);
    if (index.has(id)) throw new Error(`Duplicate ${label}: ${id}`);
    index.set(id, item);
  }
  return index;
}

function bindScalarRuleSet(ruleSet: ScalarRuleSet, evidenceSet: ScalarEvidenceSet): Binding[] {
  if (!Array.isArray(ruleSet?.rules) || !ruleSet.rules.length)
    throw new Error('Expected a non-empty rules array');
  if (!hasText(evidenceSet?.modelVersion) || !Array.isArray(evidenceSet.targets))
    throw new Error('Expected a model version and a target inventory');

  const rules = uniqueIndex(ruleSet.rules, rule => {
    validateRule(rule);
    if (!hasText(rule.targetTable)) throw new Error('Expected a target table for each scalar rule');
    return rule.id;
  }, 'rule ID');

  const targets = evidenceSet.targets.map(target => {
    if (!target?.object || ![target.object.scope, target.object.table, target.object.id].every(hasText) ||
        !Array.isArray(target.applicability) || !Array.isArray(target.measurements))
      throw new Error('Expected a scoped target with applicability and measurements arrays');
    const decisions = uniqueIndex(target.applicability, item => {
      if (!item || ![item.ruleId, item.ruleVersion, item.source].every(hasText) ||
          !['applies', 'does-not-apply'].includes(item.decision))
        throw new Error('Invalid applicability evidence');
      return JSON.stringify([item.ruleId, item.ruleVersion]);
    }, 'applicability decision');
    const measurements = uniqueIndex(target.measurements, item => {
      if (!item || !hasText(item.concept) || typeof item.source !== 'string' || typeof item.confirmed !== 'boolean')
        throw new Error('Invalid scalar measurement evidence');
      return item.concept;
    }, 'measurement concept');
    return { object: target.object, decisions, measurements };
  });
  uniqueIndex(targets, ({ object }) => objectId(object), 'scoped target');

  return [...rules.values()].flatMap((rule): Binding[] => {
    const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source,
      targetTable: rule.targetTable, applicability: rule.applicability, concept: rule.concept,
      threshold: rule.threshold, unit: rule.unit, operator: rule.operator };
    const matchingTargets = targets.filter(target => target.object.table === rule.targetTable);
    if (!matchingTargets.length) return [{ base: { ...base, object: null }, rule, state: 'missing-data', reason: 'No supplied target for the rule table' }];

    return matchingTargets.map(({ object, decisions, measurements }): Binding => {
      const target = { ...base, object };
      if (!rule.reviewed) return { base: target, rule, state: 'clarification-required',
        reason: 'Candidate rule requires review', diagnostic: diagnose(rule) };
      const decision = decisions.get(JSON.stringify([rule.id, rule.version]));
      if (!decision) return { base: target, rule, state: 'applicability-unconfirmed',
        reason: 'Applicability for this rule revision requires confirmation',
        priorApplicability: [...decisions.values()].some(entry => entry.ruleId === rule.id) };
      const withDecision = { ...target, applicabilitySource: decision.source };
      if (decision.decision === 'does-not-apply')
        return { base: withDecision, rule, state: 'not-applicable', reason: decision.source };

      const measurement = measurements.get(rule.concept);
      const datum = measurement && { ...measurement, object, modelVersion: evidenceSet.modelVersion };
      const diagnostic = diagnose(rule, datum);
      const state = diagnostic.status === 'unsupported' ? 'semantic-mismatch' : diagnostic.status;
      return { base: withDecision, rule, datum, state, reason: diagnostic.reason, diagnostic };
    });
  });
}

type Rule = ScalarRuleSet['rules'][number];
type Binding = {
  base: Pick<Rule, 'source' | 'targetTable' | 'applicability' | 'concept' | 'threshold' | 'operator' | 'unit'> &
    { ruleId: string; ruleVersion: string; object: EngineeringDatum['object'] | null; applicabilitySource?: string };
  rule: Rule;
  state: FeasibilityState;
  reason: string;
  diagnostic?: Diagnostic;
  datum?: EngineeringDatum;
  priorApplicability?: boolean;
};

function scalarPrerequisite({ base, rule, state, reason, datum, priorApplicability }: Binding) {
  if (!rule.reviewed) return { state: 'clarification-required' as const, reason: 'Candidate rule requires review',
    code: 'scalar-rule-unreviewed', fields: ['rules[].reviewed', 'rules[].source'] };
  if (!base.object) return { state, reason, code: 'scalar-target-missing', fields: ['targets[].object'] };
  if (state === 'applicability-unconfirmed') {
    const fields = ['targets[].applicability[].ruleVersion', 'targets[].applicability[].decision', 'targets[].applicability[].source'];
    return priorApplicability
      ? { state: 'stale-version' as const, reason: 'Applicability review is for a previous rule revision', code: 'scalar-applicability-stale', fields }
      : { state, reason, code: 'scalar-applicability-missing', fields };
  }
  if (state === 'clarification-required') return { state: 'missing-data' as const, reason,
    code: 'scalar-measurement-unconfirmed', fields: ['targets[].measurements[].confirmed', 'targets[].measurements[].source'] };
  if (state === 'semantic-mismatch') return { state, reason, code: 'scalar-measurement-unit-mismatch', fields: ['targets[].measurements[].unit'] };
  return { state, reason, code: datum ? 'scalar-measurement-invalid' : 'scalar-measurement-missing',
    fields: datum ? ['targets[].measurements[].value'] : ['targets[].measurements[].concept'] };
}

/** C2 reports admission and its evidence requirements without evaluating a threshold. */
export function diagnoseScalarRuleSet(ruleSet: ScalarRuleSet, evidenceSet: ScalarEvidenceSet):
  FeasibilityReport<FeasibilityFinding & Binding['base'] & { measurementSource: string | null }> {
  const results = bindScalarRuleSet(ruleSet, evidenceSet).map(binding => {
    const { state, reason, code, fields } = scalarPrerequisite(binding);
    return { ...binding.base, state, phase: 'preflight' as const, reason, measurementSource: binding.datum?.source ?? null,
      blockers: permitsPlan(state) || state === 'not-applicable' ? [] : [{ ...feasibilityBlocker(state, state), reasonCode: code, fields }] };
  });
  return { version: 1, modelVersion: evidenceSet.modelVersion, results };
}

/** C3 executes only admitted bindings and preserves the existing rule-set report format. */
export function runScalarRuleSet(ruleSet: ScalarRuleSet, evidenceSet: ScalarEvidenceSet) {
  const results = bindScalarRuleSet(ruleSet, evidenceSet).map(({ base, rule, state, reason, diagnostic, datum }) => {
    if (state === 'ready') return { ...base, ...executeRule(rule, datum) };
    if (state === 'not-applicable') return { ...base, status: 'not-applicable' as const };
    if (diagnostic) return { ...base, tool: 'scalar-threshold@1', diagnostic, status: 'indeterminate' as const };
    return { ...base, status: 'indeterminate' as const,
      diagnostic: { status: state === 'applicability-unconfirmed' ? 'clarification-required' : state, reason } };
  });
  return { version: 1, modelVersion: evidenceSet.modelVersion, results };
}
