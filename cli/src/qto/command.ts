import { readFileSync, writeFileSync } from 'node:fs';
import { diagnoseQto } from './diagnose.js';
import { diffQtoReports, formatQtoDiffMarkdown } from './diff.js';
import { runQto } from './execute.js';
import { loadQtoModelSnapshot } from './model-adapter.js';
import { createQtoReplayBundle, replayQtoBundle, type QtoReplayBundle } from './replay.js';
import { validateQtoRuleSet } from './rule-schema.js';
import {
  compareQtoStudies,
  replayQtoStudy,
  runQtoStudy,
  type QtoStudyManifest,
  type QtoStudyRun,
} from './study.js';
import type { QtoReport } from './types.js';

export function formatQtoReportMarkdown(report: QtoReport): string {
  const lines: string[] = [
    `# QTO / BOQ Report (${report.conventionName})`,
    '',
    `- **Status**: \`${report.status}\``,
    `- **Model Version**: \`${report.modelVersion}\` (digest: \`${report.modelDigest.slice(0, 12)}\`)`,
    `- **Rule Set**: \`${report.ruleSetId}@${report.ruleSetVersion}\``,
    `- **Conservation**: \`${report.conservation.passed ? 'PASSED' : 'FAILED'}\``,
    '',
    '## BOQ Summary',
    '',
    '| BOQ Code | Name | Unit | Count | Gross | Deducted | Net |',
    '|---|---|---|---:|---:|---:|---:|',
  ];
  for (const item of report.boqSummary) {
    lines.push(
      `| ${item.boqCode} | ${item.boqName} | ${item.unit} | ${item.elementCount} | ${item.grossTotal.toFixed(4)} | ${item.deductedTotal.toFixed(4)} | ${item.netTotal.toFixed(4)} |`,
    );
  }
  const discrepancies = report.elementTraces.filter(trace => trace.reviewRequired);
  if (discrepancies.length) {
    lines.push('', '## Native quantity differences requiring review', '');
    for (const trace of discrepancies)
      lines.push(`- ${trace.elementRef} (${trace.ruleId}) Δ ${trace.difference} ${trace.unit} · ${trace.observed?.sourceRef}`);
  }
  if (report.feasibility.worklist.tasks.length) {
    lines.push('', '## Diagnostic Blockers', '');
    for (const task of report.feasibility.worklist.tasks) {
      const target = task.object ? `${task.object.scope}/${task.object.table}/${task.object.id}` : 'rule-set';
      lines.push(`- \`${task.state}\` (${task.blocker.code}) on \`${target}\`: ${task.reason}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function formatQtoReportCsv(report: QtoReport): string {
  const header = 'boq_code,boq_name,rule_id,unit,element_count,gross_total,deducted_total,net_total';
  const rows = report.boqSummary.map(item =>
    [
      item.boqCode,
      `"${item.boqName.replace(/"/g, '""')}"`,
      item.ruleId,
      item.unit,
      item.elementCount,
      item.grossTotal.toFixed(6),
      item.deductedTotal.toFixed(6),
      item.netTotal.toFixed(6),
    ].join(','),
  );
  return [header, ...rows].join('\n') + '\n';
}

export function qtoDiagnoseCommand(
  modelPath: string,
  opts: { rules: string; output?: string },
): void {
  try {
    const snapshot = loadQtoModelSnapshot(modelPath);
    const ruleSet = validateQtoRuleSet(JSON.parse(readFileSync(opts.rules, 'utf8')));
    const report = diagnoseQto(snapshot, ruleSet);
    const json = JSON.stringify(report, null, 2) + '\n';
    if (opts.output) writeFileSync(opts.output, json);
    else console.log(json);
    if (!report.canExecuteAll) process.exitCode = 1;
  } catch (error) {
    console.error(`QTO diagnose failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

export function qtoDiffCommand(
  baselinePath: string,
  candidatePath: string,
  opts: { output?: string; format?: string },
): void {
  try {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as QtoReport;
    const candidate = JSON.parse(readFileSync(candidatePath, 'utf8')) as QtoReport;
    if (baseline?.schemaVersion !== 'qto-report/v1' || candidate?.schemaVersion !== 'qto-report/v1') {
      throw new Error('Both inputs to qto-diff must be qto-report/v1 JSON files');
    }
    const diff = diffQtoReports(baseline, candidate);
    const format = (opts.format ?? 'json').toLowerCase();
    const out = format === 'markdown' || format === 'md'
      ? formatQtoDiffMarkdown(diff)
      : JSON.stringify(diff, null, 2) + '\n';
    if (opts.output) writeFileSync(opts.output, out);
    else console.log(out);
  } catch (error) {
    console.error(`QTO diff failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

export function qtoRunCommand(
  modelPath: string,
  opts: { rules: string; output?: string; format?: string; allowPartial?: boolean; replayBundle?: string },
): void {
  try {
    const snapshot = loadQtoModelSnapshot(modelPath);
    const ruleSet = validateQtoRuleSet(JSON.parse(readFileSync(opts.rules, 'utf8')));
    const runOpts = { allowPartial: Boolean(opts.allowPartial) };
    let report: QtoReport;
    if (opts.replayBundle) {
      const bundle = createQtoReplayBundle(snapshot, ruleSet, runOpts);
      writeFileSync(opts.replayBundle, JSON.stringify(bundle, null, 2) + '\n');
      report = bundle.report;
    } else {
      report = runQto(snapshot, ruleSet, runOpts);
    }
    const format = (opts.format ?? 'json').toLowerCase();
    const out =
      format === 'markdown' || format === 'md'
        ? formatQtoReportMarkdown(report)
        : format === 'csv'
          ? formatQtoReportCsv(report)
          : JSON.stringify(report, null, 2) + '\n';
    if (opts.output) writeFileSync(opts.output, out);
    else console.log(out);
    if (report.status !== 'success') process.exitCode = 1;
  } catch (error) {
    console.error(`QTO run failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

export function qtoReplayCommand(
  bundlePath: string,
  opts: { output?: string },
): void {
  try {
    const bundle = JSON.parse(readFileSync(bundlePath, 'utf8')) as QtoReplayBundle;
    const verification = replayQtoBundle(bundle);
    const json = JSON.stringify(verification, null, 2) + '\n';
    if (opts.output) writeFileSync(opts.output, json);
    else console.log(json);
    if (verification.status !== 'verified') process.exitCode = 1;
  } catch (error) {
    console.error(`QTO replay failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

export function qtoStudyCommand(
  action: string,
  file: string,
  candidateFile: string | undefined,
  opts: { output?: string },
): void {
  try {
    let result: { passed: boolean };
    if (action === 'run') {
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as QtoStudyManifest;
      result = runQtoStudy(manifest);
    } else if (action === 'replay') {
      const studyRun = JSON.parse(readFileSync(file, 'utf8')) as QtoStudyRun;
      result = replayQtoStudy(studyRun);
    } else if (action === 'compare') {
      if (!candidateFile) throw new Error('qto-study compare requires both <baseline> and <candidate> files');
      const baseRun = JSON.parse(readFileSync(file, 'utf8')) as QtoStudyRun;
      const candRun = JSON.parse(readFileSync(candidateFile, 'utf8')) as QtoStudyRun;
      result = compareQtoStudies(baseRun, candRun);
    } else {
      throw new Error(`Unsupported qto-study action "${action}"; expected run | replay | compare`);
    }
    const json = JSON.stringify(result, null, 2) + '\n';
    if (opts.output) writeFileSync(opts.output, json);
    else console.log(json);
    if (!result.passed) process.exitCode = 1;
  } catch (error) {
    console.error(`QTO study failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
