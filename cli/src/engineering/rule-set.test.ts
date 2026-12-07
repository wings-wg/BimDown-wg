import { describe, expect, it } from 'vitest';
import { diagnoseScalarRuleSet, runScalarRuleSet, type ScalarEvidenceSet, type ScalarRuleSet } from './rule-set.js';

const rule: ScalarRuleSet['rules'][number] = {
  id: 'synthetic-height', version: '1', reviewed: true, targetTable: 'level',
  source: { document: 'synthetic', locator: 'height', text: 'Synthetic height threshold' },
  applicability: 'Confirmed synthetic residential storeys',
  concept: 'storey.architectural-height', unit: 'm', operator: '>=', threshold: 3,
};
const target: ScalarEvidenceSet['targets'][number] = {
  object: { scope: 'building-a', table: 'level', id: 'lv-1' },
  applicability: [{ ruleId: rule.id, ruleVersion: rule.version, decision: 'applies', source: 'Fixture review' }],
  measurements: [{ concept: rule.concept, value: 3000, unit: 'mm', source: 'Fixture measurement', confirmed: true }],
};
const run = (rules: ScalarRuleSet['rules'], targets: ScalarEvidenceSet['targets'] = [target]) =>
  runScalarRuleSet({ rules }, { modelVersion: 'fixture-v1', targets }).results;

describe('scalar rule set', () => {
  it('reports the first scalar prerequisite and distinguishes stale review from missing applicability', () => {
    const targets = [
      { ...target, object: { ...target.object, id: 'stale' }, applicability: [{ ...target.applicability[0], ruleVersion: 'old' }] },
      { ...target, object: { ...target.object, id: 'unconfirmed-scope' }, applicability: [] },
      { ...target, object: { ...target.object, id: 'missing-measurement' }, measurements: [] },
      { ...target, object: { ...target.object, id: 'unconfirmed-measurement' }, measurements: [{ ...target.measurements[0], confirmed: false }] },
      { ...target, object: { ...target.object, id: 'wrong-unit' }, measurements: [{ ...target.measurements[0], unit: 'm2' as const }] },
      target,
    ];
    const report = diagnoseScalarRuleSet({ rules: [rule] }, { modelVersion: 'fixture', targets });
    expect(report.results.map(row => [row.state, row.blockers[0]?.reasonCode])).toEqual([
      ['stale-version', 'scalar-applicability-stale'], ['applicability-unconfirmed', 'scalar-applicability-missing'],
      ['missing-data', 'scalar-measurement-missing'], ['missing-data', 'scalar-measurement-unconfirmed'],
      ['semantic-mismatch', 'scalar-measurement-unit-mismatch'], ['ready', undefined],
    ]);
    expect(report.results[0].blockers[0]).toMatchObject({ action: 'refresh-binding', fields: expect.arrayContaining(['targets[].applicability[].ruleVersion']) });
    const draft = diagnoseScalarRuleSet({ rules: [{ ...rule, reviewed: false }] }, { modelVersion: 'fixture', targets: [] });
    expect(draft.results[0]).toMatchObject({ state: 'clarification-required', blockers: [{ action: 'review-rule' }] });
  });
  it('evaluates different configured thresholds using the same measurement', () => {
    const variant = { ...rule, id: 'stricter-height', threshold: 3.1 };
    const applicability = [...target.applicability, { ...target.applicability[0], ruleId: variant.id }];
    expect(run([rule, variant], [{ ...target, applicability }])).toMatchObject([
      { status: 'pass', evidence: { normalizedValue: 3, threshold: 3, modelVersion: 'fixture-v1' } },
      { status: 'fail', evidence: { normalizedValue: 3, threshold: 3.1, modelVersion: 'fixture-v1' } },
    ]);
  });

  it('requires applicability for the current revision and confirmed evidence of the right concept', () => {
    expect(run([{ ...rule, version: '2' }])[0]).toMatchObject({
      status: 'indeterminate', diagnostic: { status: 'clarification-required' },
    });
    expect(run([rule], [{ ...target, measurements: [{ ...target.measurements[0], concept: 'room.clear-height' }] }])[0])
      .toMatchObject({ status: 'indeterminate', diagnostic: { status: 'missing-data' } });
    const excluded = { ...target, applicability: [{ ...target.applicability[0], decision: 'does-not-apply' as const }] };
    expect(run([rule], [excluded])[0].status).toBe('not-applicable');
    expect(run([{ ...rule, reviewed: false }], [excluded])[0].status).toBe('indeterminate');
    expect(run([rule], [])[0].status).toBe('indeterminate');
  });

  it('accepts repeated short IDs in different scopes and rejects ambiguous evidence', () => {
    const otherScope = { ...target, object: { ...target.object, scope: 'building-b' } };
    expect(run([rule], [target, otherScope]).map(item => item.object?.scope)).toEqual(['building-a', 'building-b']);
    expect(() => run([rule], [target, target])).toThrow('Duplicate scoped target');
    expect(() => run([rule, rule])).toThrow('Duplicate rule ID');
    expect(() => run([rule], [{ ...target, measurements: [...target.measurements, ...target.measurements] }]))
      .toThrow('Duplicate measurement concept');
  });
});
