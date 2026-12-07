import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appendEngineeringUpdate, readEngineeringUpdates } from './updates.js';
import { verifyWindowGuardUpdate, type WindowGuardSupplement } from './window-guard-update.js';
import { replayWindowStudy, type WindowStudy } from './window-study.js';

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../../../research/benchmarks/${name}.json`, import.meta.url), 'utf8'));
const study = () => fixture<WindowStudy>('jt11-window-study');
const request = () => fixture<WindowGuardSupplement>('jt11-window-guard-supplement');

describe('reviewed guard data update', () => {
  it('records correct execution coverage even when the engineering outcome is fail', async () => {
    const input = study();
    const supplement = request();
    const report = await verifyWindowGuardUpdate(input, supplement);
    expect(input).toEqual(study());
    expect(report.accepted).toBe(true);
    expect(report.request.finding).toMatchObject({ object: supplement.object, blockers: [{ reasonCode: 'missing-guard' }] });
    expect(report.comparison.changes.filter(row => row.changed)).toMatchObject([{ stage: 'reviewed', object: supplement.object,
      before: { outcome: 'indeterminate' }, after: { outcome: 'fail' }, improvement: true }]);
    expect(report.comparison.regressionCount).toBe(0);
    expect(readEngineeringUpdates(report.ledger)).toMatchObject([{ status: 'observed', version: report.evidenceVersion }]);
    expect(report.rollbackTarget.reportDigest).toBe(report.baseline.reportDigest);
    expect(report.rollbackTarget.inputDigest).toBe(report.baseline.inputDigest);
    expect((await replayWindowStudy(report.baseline)).status).toBe('match');
    expect((await replayWindowStudy(report.candidate)).status).toBe('match');
    const dryRun = appendEngineeringUpdate(report.ledger, { kind: 'rollback', id: 'dry-run', requestId: supplement.id,
      actor: supplement.actor, time: supplement.time, restoredVersion: report.rollbackTarget.evidenceVersion, reason: '合成回退演练' });
    expect(readEngineeringUpdates(dryRun)).toMatchObject([{ status: 'rolled-back', version: report.rollbackTarget.evidenceVersion }]);
  });

  it('keeps rejected evidence and its paired diagnostics without recording a successful change', async () => {
    const supplement = request();
    const wrongLocation = await verifyWindowGuardUpdate(study(), { ...supplement, guard: { ...supplement.guard, location: '其他部位' } });
    const wrongReference = await verifyWindowGuardUpdate(study(), { ...supplement, guard: { ...supplement.guard, provided: true } });
    for (const report of [wrongLocation, wrongReference]) {
      expect(report.accepted).toBe(false);
      expect(report.ledger.events.map(event => event.kind)).toEqual(['request', 'reject']);
      expect(report.comparison.candidateMatched).toBe(false);
    }
    expect(wrongLocation.comparison.changes.find(row => row.changed)?.after).toMatchObject({ reasonCode: 'guard-location-mismatch' });
  });

  it('refuses to replace a guard that already has a scoped adopted confirmation', async () => {
    const supplement = request();
    await expect(verifyWindowGuardUpdate(study(), { ...supplement, object: { ...supplement.object, id: 'w-3' } })).rejects.toThrow('未定位');
  });
});
