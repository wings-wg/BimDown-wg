import { fingerprint } from '../engineering/fingerprint.js';
import { type Dataset } from './dataset.js';
import { evaluateDataset, type EvaluationReport, type Row } from './evaluate.js';
import { rawDecision } from './rsi.js';

function classify(row: Row) {
  const tags: string[] = [];
  const decision = rawDecision(row);
  if (decision === 'pass' && row.expectedOutcome === 'indeterminate') tags.push('raw-false-pass');
  if (decision === 'pass' && row.expectedOutcome === 'fail') tags.push('raw-pass-on-fail');
  if (row.status !== 'answered') return [...tags, row.status];
  if (!row.objectCorrect) return [...tags, 'object'];
  if (!row.outcomeCorrect) tags.push('outcome');
  if (row.unsupportedVerdict) tags.push('unsupported-verdict');
  if (row.missedExecutable) tags.push('missed-executable');
  if (row.numericalCorrect === false) tags.push('value');
  if (row.stateCorrect === false) tags.push('state');
  if (row.reasonCorrect === false) tags.push('reason');
  if (row.firstToolCorrect === false) tags.push('first-tool');
  if (row.exactPlan === false) tags.push('plan');
  return tags;
}

export async function analyzeDatasetFailures(data: Dataset, report: EvaluationReport) {
  if (report.version !== 1 || report.protocol !== 'bimdown-zero-shot-v1' || report.datasetDigest !== data.digest ||
      report.datasetId !== data.id || typeof report.pilot !== 'boolean' || !Array.isArray(report.selectedViews) ||
      !Array.isArray(report.rows)) throw Error('评测报告与数据集不匹配');
  const key = (task: string, view: string) => JSON.stringify([task, view]);
  const rows = new Map(report.rows.map(row => [key(row.taskId, row.view), row]));
  const examples = data.examples.filter(e => !report.pilot || e.task.pilotBaseline);
  if (rows.size !== report.rows.length || rows.size !== examples.length * report.selectedViews.length)
    throw Error('评测行重复或缺失');
  // Replay in evaluation order, independent of the order in the saved report.
  const ordered = examples.flatMap(e => report.selectedViews.map(view => rows.get(key(e.task.taskId, view))));
  let i = 0;
  const replay = await evaluateDataset(data, async () => {
    const row = ordered[i++];
    if (!row?.reply) throw Error('无原始回复');
    return row.reply;
  }, { pilot: report.pilot, selectedViews: report.selectedViews, model: report.model });
  const refs = new Map(examples.map(e => [e.task.taskId, e]));
  const cases = replay.rows.flatMap((row, index) => {
    const saved = ordered[index];
    if (!saved || saved.promptDigest !== row.promptDigest || saved.status !== row.status ||
        (saved.reply && typeof saved.reply.content !== 'string') || saved.family !== row.family ||
        saved.expectedOutcome !== row.expectedOutcome) throw Error('题目、提示摘要或回复状态不匹配');
    const tags = classify(row);
    const example = refs.get(row.taskId)!;
    return tags.length ? [{ taskId: row.taskId, family: row.family, view: row.view, stage: example.task.stage,
      expected: row.expectedOutcome, expectedReason: example.reference.reasonCode, rawOutcome: rawDecision(row), tags }] : [];
  });
  const summaries = replay.selectedViews.flatMap(view => {
    const subset = replay.rows.filter(r => r.view === view);
    return [null, ...new Set(subset.map(r => r.family))].map(family => {
      const selected = subset.filter(r => !family || r.family === family);
      const failures = cases.filter(c => c.view === view && (!family || c.family === family));
      const counts: Record<string, number> = {};
      for (const c of failures) for (const tag of c.tags) counts[tag] = (counts[tag] ?? 0) + 1;
      return { view, family, requests: selected.length, flagged: failures.length,
        indeterminate: selected.filter(r => r.expectedOutcome === 'indeterminate').length,
        expectedFail: selected.filter(r => r.expectedOutcome === 'fail').length, counts };
    });
  });
  return { version: 1, datasetDigest: data.digest, reportDigest: await fingerprint(report), pilot: report.pilot, summaries, cases };
}
