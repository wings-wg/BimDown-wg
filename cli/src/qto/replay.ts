import { createHash } from 'node:crypto';
import { diffQtoReports, type QtoDiffReport } from './diff.js';
import { QTO_TOOL_VERSION, runQto } from './execute.js';
import { validateQtoRuleSet } from './rule-schema.js';
import type { QtoModelSnapshot, QtoReport, QtoRuleSet, RunQtoOptions } from './types.js';

export interface QtoReplayDigests {
  snapshotDigest: string;
  ruleSetDigest: string;
  reportDigest: string;
  bundleDigest: string;
}

export interface QtoReplayBundle {
  schemaVersion: 'qto-replay/v1';
  toolVersion: string;
  snapshot: QtoModelSnapshot;
  ruleSet: QtoRuleSet;
  options: RunQtoOptions;
  report: QtoReport;
  digests: QtoReplayDigests;
}

export interface QtoReplayVerification {
  schemaVersion: 'qto-replay-verification/v1';
  status: 'verified' | 'mismatch' | 'tampered';
  matched: boolean;
  storedToolVersion: string;
  currentToolVersion: string;
  mismatches: string[];
  replayedReport?: QtoReport;
  diff?: QtoDiffReport;
}

export function canonicalDigest(value: unknown): string {
  const canonical = JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : entry,
  );
  return createHash('sha256').update(canonical).digest('hex');
}

export function createQtoReplayBundle(
  snapshot: QtoModelSnapshot,
  rawRuleSet: QtoRuleSet,
  options: RunQtoOptions = {},
): QtoReplayBundle {
  const ruleSet = validateQtoRuleSet(rawRuleSet);
  const normalizedOptions: RunQtoOptions = {
    allowPartial: Boolean(options.allowPartial),
    ...(options.tolerance !== undefined ? { tolerance: options.tolerance } : {}),
  };
  const report = runQto(snapshot, ruleSet, normalizedOptions);
  const snapshotDigest = canonicalDigest(snapshot);
  const ruleSetDigest = canonicalDigest(ruleSet);
  const reportDigest = canonicalDigest(report);
  const bundleDigest = canonicalDigest({
    schemaVersion: 'qto-replay/v1',
    toolVersion: QTO_TOOL_VERSION,
    snapshotDigest,
    ruleSetDigest,
    reportDigest,
    options: normalizedOptions,
  });

  return {
    schemaVersion: 'qto-replay/v1',
    toolVersion: QTO_TOOL_VERSION,
    snapshot,
    ruleSet,
    options: normalizedOptions,
    report,
    digests: {
      snapshotDigest,
      ruleSetDigest,
      reportDigest,
      bundleDigest,
    },
  };
}

export function replayQtoBundle(bundle: QtoReplayBundle): QtoReplayVerification {
  if (!bundle || typeof bundle !== 'object' || bundle.schemaVersion !== 'qto-replay/v1') {
    return {
      schemaVersion: 'qto-replay-verification/v1',
      status: 'tampered',
      matched: false,
      storedToolVersion: 'unknown',
      currentToolVersion: QTO_TOOL_VERSION,
      mismatches: ['Invalid or unsupported QTO replay bundle schemaVersion'],
    };
  }

  const mismatches: string[] = [];
  const actualSnapshotDigest = canonicalDigest(bundle.snapshot);
  const actualRuleSetDigest = canonicalDigest(bundle.ruleSet);
  const actualReportDigest = canonicalDigest(bundle.report);
  const actualBundleDigest = canonicalDigest({
    schemaVersion: bundle.schemaVersion,
    toolVersion: bundle.toolVersion,
    snapshotDigest: actualSnapshotDigest,
    ruleSetDigest: actualRuleSetDigest,
    reportDigest: actualReportDigest,
    options: bundle.options ?? {},
  });

  if (actualSnapshotDigest !== bundle.digests?.snapshotDigest) {
    mismatches.push('Snapshot digest mismatch (bundle snapshot was modified)');
  }
  if (actualRuleSetDigest !== bundle.digests?.ruleSetDigest) {
    mismatches.push('Rule set digest mismatch (bundle ruleSet was modified)');
  }
  if (actualReportDigest !== bundle.digests?.reportDigest) {
    mismatches.push('Stored report digest mismatch (bundle report was modified)');
  }
  if (actualBundleDigest !== bundle.digests?.bundleDigest) {
    mismatches.push('Bundle envelope digest mismatch');
  }

  if (mismatches.length > 0) {
    return {
      schemaVersion: 'qto-replay-verification/v1',
      status: 'tampered',
      matched: false,
      storedToolVersion: bundle.toolVersion,
      currentToolVersion: QTO_TOOL_VERSION,
      mismatches,
    };
  }

  // Re-run completely offline from embedded snapshot & ruleSet
  const replayedReport = runQto(bundle.snapshot, bundle.ruleSet, bundle.options ?? {});
  const diff = diffQtoReports(bundle.report, replayedReport, bundle.options?.tolerance);

  if (replayedReport.status !== bundle.report.status) {
    mismatches.push(`Status changed: stored=${bundle.report.status}, replayed=${replayedReport.status}`);
  }
  if (replayedReport.conservation.passed !== bundle.report.conservation.passed) {
    mismatches.push(
      `Conservation changed: stored=${bundle.report.conservation.passed}, replayed=${replayedReport.conservation.passed}`,
    );
  }
  if (diff.summary.boqAdded || diff.summary.boqRemoved || diff.summary.boqChanged) {
    mismatches.push(
      `BOQ summary drifted: added=${diff.summary.boqAdded}, removed=${diff.summary.boqRemoved}, changed=${diff.summary.boqChanged}`,
    );
  }
  if (
    diff.summary.elementsAdded ||
    diff.summary.elementsRemoved ||
    diff.summary.elementsReclassified ||
    diff.summary.elementsQuantityChanged
  ) {
    mismatches.push(
      `Element traces drifted: added=${diff.summary.elementsAdded}, removed=${diff.summary.elementsRemoved}, reclassified=${diff.summary.elementsReclassified}, qtyChanged=${diff.summary.elementsQuantityChanged}`,
    );
  }

  const matched = mismatches.length === 0;
  return {
    schemaVersion: 'qto-replay-verification/v1',
    status: matched ? 'verified' : 'mismatch',
    matched,
    storedToolVersion: bundle.toolVersion,
    currentToolVersion: QTO_TOOL_VERSION,
    mismatches,
    replayedReport,
    diff,
  };
}
