import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { inspectEngineeringProject, verifyScalarProjectInventory } from './project-catalog.js';
import { diagnoseEngineeringBatch } from './batch.js';
import { compareEngineeringStudies, replayEngineeringStudy, runEngineeringStudy, type EngineeringStudy } from './study.js';
import { appendEngineeringUpdate, readEngineeringUpdates, type EngineeringUpdateEvent } from './updates.js';
import { diagnoseScalarRuleSet } from './rule-set.js';
import ruleSet from '../../../research/benchmarks/scalar-rule-set.json';
import evidenceSet from '../../../research/benchmarks/scalar-evidence-set.json';
import fixture from '../../../research/benchmarks/engineering-study.json';

const study = fixture as EngineeringStudy;

describe('shared engineering foundation', () => {
  it('reads a directory and ZIP as the same scoped catalog and keeps observations separate', async () => {
    const path = await mkdtemp(join(tmpdir(), 'bimdown-catalog-'));
    const window = { scope: 'lv-1', table: 'window', id: 'w-1' };
    const entries = {
      'project_metadata.json': JSON.stringify({ units: 'm', engineering_revision: 'r1' }),
      'engineering_evidence.json': JSON.stringify({
        version: 1, modelRevision: 'r1', observations: [{ object: window }], measurements: [],
        applicability: [{ object: { ...window, scope: 'lv-2' } }, { object: { ...window, id: 'missing' } }],
      }),
      'lv-1/window.csv': 'id,name\nw-1,Window A\n',
      'lv-2/window.csv': 'id,name\nw-1,Window B\nw-1,Duplicate\n',
    };
    try {
      await mkdir(join(path, 'lv-1'));
      await mkdir(join(path, 'lv-2'));
      await Promise.all(Object.entries(entries).map(([name, value]) => writeFile(join(path, name), value)));
      const zip = join(path, 'model.zip');
      await writeFile(zip, zipSync(Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, strToU8(value)]))));
      const catalog = await inspectEngineeringProject(path, ['lv-1', 'lv-2'], ['door', 'window']);
      expect(await inspectEngineeringProject(zip, ['lv-2', 'lv-1'], ['window', 'door'])).toEqual(catalog);
      expect(catalog.objects).toEqual([window]);
      expect(catalog.inputs).toContainEqual({ path: 'lv-2/door.csv', digest: null });
      expect(catalog.evidence.references.map(entry => [entry.section, entry.binding])).toEqual([
        ['observations', 'bound'], ['applicability', 'ambiguous-object'], ['applicability', 'missing-object'],
      ]);
      const inventory = { modelVersion: 'r1', targets: [{ object: window, measurements: [], applicability: [] }] };
      expect(await verifyScalarProjectInventory(zip, inventory)).toMatchObject({ modelRevision: 'r1' });
      await expect(verifyScalarProjectInventory(zip, { ...inventory, targets: [
        { ...inventory.targets[0], object: { ...window, scope: 'lv-2' } },
      ] })).rejects.toThrow('absent or ambiguous');
      await writeFile(join(path, 'project_metadata.json'), JSON.stringify({ engineering_revision: 'r2' }));
      await expect(verifyScalarProjectInventory(path, inventory)).rejects.toThrow('does not match');
      expect((await inspectEngineeringProject(path, ['lv-1'], ['window'])).evidence).toEqual({ status: 'stale', references: [] });
      await rm(join(path, 'engineering_evidence.json'));
      expect((await inspectEngineeringProject(path, ['lv-1'], ['window'])).evidence.status).toBe('missing');
      await expect(inspectEngineeringProject(path, ['..'], ['window'])).rejects.toThrow('Invalid project scope');
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  });

  it('diagnoses each scalar target before evaluation, including exclusion and missing applicability', () => {
    const rules = ruleSet as Parameters<typeof diagnoseScalarRuleSet>[0];
    const evidence = evidenceSet as Parameters<typeof diagnoseScalarRuleSet>[1];
    const absentDecision = { ...evidence.targets[0], object: { scope: 'lv-2', table: 'level', id: 'lv-1' }, applicability: [] };
    const report = diagnoseScalarRuleSet(rules, { ...evidence, targets: [...evidence.targets, absentDecision] });
    expect(report.results.map(row => row.state)).toEqual(['ready', 'missing-data', 'not-applicable', 'applicability-unconfirmed']);
    expect(report.results[1]).toMatchObject({ phase: 'preflight', blockers: [{ code: 'missing-data', action: 'supplement-evidence' }] });
    expect(report.results[3]).toMatchObject({ phase: 'preflight', blockers: [{ code: 'applicability-unconfirmed', action: 'review-applicability' }] });
    expect(report.results.every(row => !('status' in row))).toBe(true);
  });

  it('diagnoses mixed tools with explicit versions and rejects out-of-registry tools', () => {
    const batch = { cases: study.cases.map(row => row.input) };
    const diagnostics = diagnoseEngineeringBatch(batch).results;
    expect(new Set(diagnostics.map(row => row.tool.id))).toEqual(new Set(['scalar-threshold', 'space-overlap', 'area-allocation']));
    expect(diagnostics.some(row => row.status === 'semantic-mismatch')).toBe(true);
    const invalid = { cases: [{ tool: 'unknown' }] } as unknown as typeof batch;
    expect(() => diagnoseEngineeringBatch(invalid)).toThrow('Unsupported engineering tool');
  });

  it('freezes labels and execution, verifies numerical references and detects changed history', () => {
    const baseline = runEngineeringStudy(study);
    expect(baseline.report.metrics).toMatchObject({
      falseAdmission: { count: 0, total: 1 }, correctExecution: { count: 3, total: 3 },
      withinTolerance: { count: 3, total: 3 },
    });
    expect(replayEngineeringStudy(JSON.parse(JSON.stringify(baseline))).status).toBe('match');
    expect(() => replayEngineeringStudy({ ...baseline, reportDigest: 'tampered' })).toThrow('checksum mismatch');
    const changed = structuredClone(study);
    const history = changed.cases.find(row => row.split === 'history')!;
    if (history.input.tool !== 'space-overlap' || !history.input.footprints) throw new Error('Expected overlap fixture');
    // Shift one ring edge while retaining the same fail decision.
    history.input.footprints[1].rings[0][2][1] = 2.4;
    history.input.footprints[1].rings[0][3][1] = 2.4;
    const comparison = compareEngineeringStudies(baseline, runEngineeringStudy(changed));
    expect(comparison.historicalRegression).toEqual({ count: 1, total: 1, rate: 1 });
    const relabelled = structuredClone(study);
    relabelled.cases[0].reference.source = 'Different annotation';
    expect(() => compareEngineeringStudies(baseline, runEngineeringStudy(relabelled))).toThrow('frozen annotations');
  });

  it('requires project and rule family separation for a holdout', () => {
    const shared = structuredClone(study);
    shared.cases.find(row => row.split === 'holdout')!.projectGroup = shared.cases[0].projectGroup;
    expect(() => runEngineeringStudy(shared)).toThrow('Holdout shares a project group or rule family');
  });

  it('links a request, approved change, measured observation and rollback to their versions', () => {
    const base = { requestId: 'request-1', actor: 'fixture reviewer', time: '2026-12-04T00:00:00Z' };
    const request: EngineeringUpdateEvent = { ...base, id: '1', kind: 'request', channel: 'data',
      baseline: 'rev-1', trigger: 'Window evidence missing', acceptance: 'Paired evidence benchmark' };
    let ledger = appendEngineeringUpdate({ version: 1, events: [] }, request);
    const change: EngineeringUpdateEvent = { ...base, id: '2', kind: 'change', version: 'rev-2',
      artifact: 'Reviewed record rev-2', validation: 'Reviewed benchmark run' };
    const report = runEngineeringStudy(study);
    const observation: EngineeringUpdateEvent = { ...base, id: '3', kind: 'observation', version: 'rev-2',
      report: report.reportDigest, result: 'Paired run complete' };
    expect(() => appendEngineeringUpdate(ledger, observation)).toThrow('Invalid update transition');
    ledger = appendEngineeringUpdate(appendEngineeringUpdate(ledger, change), observation);
    expect(() => appendEngineeringUpdate(ledger, { ...observation, id: '4', version: 'rev-1' })).toThrow('Invalid update transition');
    const rolled = appendEngineeringUpdate(ledger, { ...base, id: '4', kind: 'rollback', restoredVersion: 'rev-1', reason: 'Regression' });
    expect(readEngineeringUpdates(rolled)).toMatchObject([{ channel: 'data', status: 'rolled-back', version: 'rev-1' }]);
    expect(readEngineeringUpdates(ledger)).toMatchObject([{ status: 'observed', version: 'rev-2' }]);
  });
});
