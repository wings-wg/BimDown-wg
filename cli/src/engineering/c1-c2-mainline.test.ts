import { describe, expect, it } from 'vitest';
import { compileWindowRuleV1 } from './conditional-requirement.js';
import { analyzeCrossObjectImpact, rediagnoseAfterSupplement, type ObjectFeasibilityEntry } from './feasibility-graph.js';
import { buildFeasibilityWorklist } from './feasibility.js';
import { auditRulePackageSemantics, checkRuleBindingFreshness, compileRulePackageV1 } from './rule-package.js';
import { STRUCTURAL_THICKNESS } from './slab-thickness-rule.js';
import { diagnoseWindowProtection, type WindowFeasibilityInput } from './window-feasibility-plan.js';

const windowSource = (id: string, edition = 'GB 55038-2025', applicability = '住宅外窗') => ({
  id,
  applicability,
  source: {
    document: 'GB 55038',
    edition,
    locator: '4.1.6',
    text: '住宅外窗窗台净高严格低于900mm时，同一部位应设置防护措施。',
  },
});

const slabSource = (id: string, edition = 'GB 55008-2021') => ({
  id,
  applicability: '现浇实心楼板',
  source: {
    document: 'GB 55008',
    edition,
    locator: '4.2.1',
    text: '非悬挑现浇实心楼板的有效结构层厚度不应小于 100 mm。',
  },
});

describe('C1 rule package semantic audit & version freshness', () => {
  it('passes reviewed non-conflicting packages and flags unreviewed candidates, conflicts, mixed editions and stale bindings', async () => {
    const cleanPkg = await compileRulePackageV1([
      { profile: 'window-sill-protection', source: windowSource('JT-11'), reviewer: 'rev-1' },
      { profile: STRUCTURAL_THICKNESS, source: slabSource('JG-03'), reviewer: 'rev-1' },
    ]);
    const cleanAudit = await auditRulePackageSemantics(cleanPkg);
    expect(cleanAudit.ok).toBe(true);
    expect(cleanAudit.readyForExecution).toBe(true);
    expect(cleanAudit.summaries).toHaveLength(2);

    // Unreviewed candidate + duplicate applicability conflict + mixed source editions
    const noisyPkg = await compileRulePackageV1([
      { profile: 'window-sill-protection', source: windowSource('JT-11-A', '2025'), reviewer: 'rev-1' },
      { profile: 'window-sill-protection', source: windowSource('JT-11-B', '2026') }, // unreviewed + same applicability + different edition
    ]);
    const noisyAudit = await auditRulePackageSemantics(noisyPkg);
    expect(noisyAudit.ok).toBe(false);
    expect(noisyAudit.readyForExecution).toBe(false);
    const codes = noisyAudit.issues.map(i => i.code);
    expect(codes).toContain('unreviewed-candidate');
    expect(codes).toContain('duplicate-applicability-conflict');
    expect(codes).toContain('mixed-source-edition');

    // Binding freshness check
    const jt11 = cleanPkg.rules[0];
    const freshness = checkRuleBindingFreshness(cleanPkg, [
      { ruleId: jt11.id, ruleVersion: jt11.version },
      { ruleId: jt11.id, ruleVersion: 'window-rule-v1-outdated' },
      { ruleId: 'UNKNOWN-99', ruleVersion: 'v1' },
    ]);
    expect(freshness.allFresh).toBe(false);
    expect(freshness.freshCount).toBe(1);
    expect(freshness.staleCount).toBe(1);
    expect(freshness.missingCount).toBe(1);
  });
});

describe('C2 JT-11 conditional dependency graph & cross-object impact rediagnosis', () => {
  async function baseWindowInput(): Promise<WindowFeasibilityInput> {
    const rule = await compileWindowRuleV1(windowSource('JT-11'), 'rev-1');
    return {
      rule,
      modelVersion: 'model-v1',
      expectedEvidenceVersion: 'ev-v2',
      object: { scope: 'lv-1', table: 'window', id: 'w-1' },
      applicability: {
        ruleId: rule.id,
        ruleVersion: rule.version,
        applicability: rule.applicability,
        confirmed: true,
        source: 'review-sheet-1',
      },
      sill: {
        value: 899,
        unit: 'mm',
        windowType: 'regular',
        sillBasis: 'finish-floor',
        confirmed: true,
        source: 'revit-measure-1',
        evidenceVersion: 'ev-v2',
      },
    };
  }

  it('conditionally attaches guard dependency only when sill < threshold and catches bay-window basis / stale / excluded states', async () => {
    const input = await baseWindowInput();

    // 899 mm < 900 mm -> guard triggered, missing guard blocks on ['rule', 'conditional-requirement@2', 'guard']
    const missingGuard = await diagnoseWindowProtection(input);
    expect(missingGuard.guardTriggered).toBe(true);
    expect(missingGuard.finding.state).toBe('missing-data');
    expect(missingGuard.blockers[0].node).toBe('guard');
    expect(missingGuard.blockers[0].path).toEqual(['rule', 'conditional-requirement@2', 'guard']);

    // Exactly 900 mm (not strictly below) -> guard not triggered, ready without guard evidence
    const equalSill = await diagnoseWindowProtection({
      ...input,
      sill: { ...input.sill!, value: 900 },
    });
    expect(equalSill.guardTriggered).toBe(false);
    expect(equalSill.finding.state).toBe('ready');
    expect(equalSill.blockers).toEqual([]);

    // Bay window measured from finish-floor instead of walkable-surface -> semantic-mismatch
    const badBayBasis = await diagnoseWindowProtection({
      ...input,
      sill: { ...input.sill!, windowType: 'bay-window', sillBasis: 'finish-floor' },
    });
    expect(badBayBasis.finding.state).toBe('semantic-mismatch');
    expect(badBayBasis.blockers[0].code).toBe('bay-window-sill-basis');

    // Stale evidence version -> stale-version
    const staleSill = await diagnoseWindowProtection({
      ...input,
      sill: { ...input.sill!, evidenceVersion: 'ev-v1' },
    });
    expect(staleSill.finding.state).toBe('stale-version');

    // Confirmed excluded -> not-applicable
    const excluded = await diagnoseWindowProtection({
      ...input,
      applicability: { ...input.applicability!, excluded: true },
    });
    expect(excluded.finding.state).toBe('not-applicable');
    expect(excluded.blockers).toEqual([]);

    // Integrates cleanly with buildFeasibilityWorklist
    const worklist = buildFeasibilityWorklist({
      version: 1,
      modelVersion: 'model-v1',
      results: [missingGuard.finding, equalSill.finding, excluded.finding],
    });
    expect(worklist.tasks).toHaveLength(1);
    expect(worklist.tasks[0].action).toBe('supplement-evidence');
  });

  it('traces cross-object impact and rediagnoses only impacted objects after evidence supplementation', async () => {
    const w1Input = await baseWindowInput();
    const w2Input: WindowFeasibilityInput = {
      ...w1Input,
      object: { scope: 'lv-1', table: 'window', id: 'w-2' },
      sill: { ...w1Input.sill!, value: 950 }, // already ready, no guard needed
    };

    const diagW1 = await diagnoseWindowProtection(w1Input);
    const diagW2 = await diagnoseWindowProtection(w2Input);

    const beforeEntries: ObjectFeasibilityEntry[] = [
      { objectKey: 'lv-1/window/w-1', root: diagW1.root, graph: diagW1.graph, finding: diagW1.finding },
      { objectKey: 'lv-1/window/w-2', root: diagW2.root, graph: diagW2.graph, finding: diagW2.finding },
    ];

    // Supplement guard only for w-1 -> only w-1 is re-diagnosed, w-2 is skipped
    const rediagnosedKeys: string[] = [];
    const rediag = await rediagnoseAfterSupplement(
      beforeEntries,
      ['lv-1/window/w-1::guard'],
      async key => {
        rediagnosedKeys.push(key);
        const after = await diagnoseWindowProtection({
          ...w1Input,
          guard: {
            hasGuard: true,
            sameLocationConfirmed: true,
            confirmed: true,
            source: 'site-photo-1',
            evidenceVersion: 'ev-v2',
          },
        });
        return { objectKey: key, root: after.root, graph: after.graph, finding: after.finding };
      },
    );

    expect(rediagnosedKeys).toEqual(['lv-1/window/w-1']);
    expect(rediag.skippedUnchangedCount).toBe(1);
    expect(rediag.resolvedObjects).toEqual(['lv-1/window/w-1']);
    expect(rediag.stillBlockedObjects).toEqual([]);
    expect(rediag.deltas[0]).toMatchObject({
      objectKey: 'lv-1/window/w-1',
      beforeState: 'missing-data',
      afterState: 'ready',
      transition: 'resolved',
    });

    // Global `sill` change hits both windows and traces paths up to `rule`
    const globalImpact = analyzeCrossObjectImpact(beforeEntries, ['sill']);
    expect(globalImpact.impactedCount).toBe(2);
    expect(globalImpact.impacted[0].rootImpactPath).toEqual(['sill', 'window.sill-clear-height', 'conditional-requirement@2', 'rule']);

    // Cyclic graph is rejected with cycle detection
    const cyclic: ObjectFeasibilityEntry = {
      objectKey: 'lv-1/window/cyclic',
      root: 'a',
      graph: {
        version: 1,
        modelVersion: 'model-v1',
        nodes: [
          { id: 'a', inputs: ['b'] },
          { id: 'b', inputs: ['a'] },
        ],
      },
      finding: diagW2.finding,
    };
    expect(() => analyzeCrossObjectImpact([cyclic], ['a'])).toThrow(/环/);
  });
});
