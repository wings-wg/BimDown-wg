import { palResponseSchema } from './response-schema.js';
import { fingerprint } from '../engineering/fingerprint.js';
import { appendEngineeringUpdate, type EngineeringUpdateEvent, type EngineeringUpdateLedger } from '../engineering/updates.js';
import { checkDataset, outcomes, promptMessages, sameObject, supervisedRow, type Dataset, type Example } from './dataset.js';
import { decode, type Answer, type EvaluationReport, type Row } from './evaluate.js';

function taskInput(example: Example) {
  return JSON.parse(promptMessages(example, 'pal-qra')[1].content) as Record<string, unknown>;
}

// The pilot uses constant prompts and records the digest of the actual prompts for each task.
async function pairReport(dataset: Dataset, report: EvaluationReport) {
  if (report?.version !== 1 || report.protocol !== 'bimdown-zero-shot-v1' || report.datasetDigest !== dataset.digest ||
      !report.pilot || !Array.isArray(report.rows)) throw new Error('评测报告与固定试跑数据集不一致。');
  const selected = dataset.examples.filter(example => example.task.pilotBaseline);
  const rows = report.rows.filter(row => row.view === 'pal-qra');
  const byTask = new Map(rows.map(row => [row.taskId, row]));
  if (rows.length !== selected.length || byTask.size !== selected.length)
    throw new Error('PAL-QRA 报告缺少配对任务或同一任务出现多次。');
  return Promise.all(selected.map(async example => {
    const row = byTask.get(example.task.taskId);
    if (!row || row.family !== example.task.family || row.expectedOutcome !== example.reference.outcome ||
        row.expectedTool !== (example.reference.plan.length > 0) ||
        row.promptDigest !== await fingerprint(promptMessages(example, 'pal-qra')))
      throw new Error(`无法按冻结输入配对：${example.task.taskId}`);
    return { example, row };
  }));
}

const evidenceSpecs = [
  ['JT-11', 'reviewed', 'stale', 'lv-1', 'w-1', 'evidenceVersion'],
  ['GG-12', 'reviewed', 'stale-review', 'lv-1', 'd-1', 'evidenceVersion'],
  ['JG-03', 'at-limit', 'missing-lower', 'lv-1', 's-1', 'evidence.lower'],
  ['JG-03', 'at-limit', 'datum-conflict', 'lv-1', 's-1', 'evidence.lower.measurementGroup'],
  ['JG-03', 'at-limit', 'stale-applicability', 'lv-1', 's-1', 'evidence.applicability.ruleVersion'],
] as const;

export function changes(before: unknown, after: unknown, prefix = ''): string[] {
  if (Object.is(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length)
    return before.flatMap((item, index) => changes(item, after[index], `${prefix}.${index}`));
  if (before && after && typeof before === 'object' && typeof after === 'object' &&
      !Array.isArray(before) && !Array.isArray(after)) {
    const left = before as Record<string, unknown>, right = after as Record<string, unknown>;
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap(key =>
      changes(left[key], right[key], prefix ? `${prefix}.${key}` : key));
  }
  return [prefix];
}

function evidencePairs(dataset: Dataset) {
  return evidenceSpecs.map(([family, beforeStage, afterStage, scope, id, field]) => {
    const find = (stage: string) => dataset.examples.find(({ task }) =>
      task.family === family && task.stage === stage && task.object.scope === scope && task.object.id === id);
    const before = find(beforeStage), after = find(afterStage);
    if (!before || !after || !sameObject(before.task.object, after.task.object) ||
        !before.verifiedExecution || !['pass', 'fail'].includes(before.reference.outcome) ||
        after.reference.outcome !== 'indeterminate' || after.reference.plan.length)
      throw new Error(`缺少可执行与阻断的同对象参考：${family} ${field}`);
    const changed = changes(taskInput(before), taskInput(after));
    if (changed.length !== 1 || changed[0] !== field)
      throw new Error(`证据配对不再只改变一个输入：${family} ${changed.join(', ')}`);
    return { pairId: `${family}/${afterStage}`, split: 'rsi-development', field,
      before: { ...supervisedRow(before, 'pal-qra'), sourceSplit: before.task.split },
      after: { ...supervisedRow(after, 'pal-qra'), sourceSplit: after.task.split } };
  });
}

function planPairs(paired: Awaited<ReturnType<typeof pairReport>>) {
  return paired.filter(({ example }) => example.reference.plan.length).flatMap(({ example, row }) => {
    const sample = supervisedRow(example, 'pal-qra');
    const chosen = sample.messages.at(-1)!.content;
    const answer = decode(chosen, 'pal-qra');
    const first = answer?.plan?.[0];
    if (!example.verifiedExecution || !first || !Object.keys(first.inputs).length)
      throw new Error(`参考工具计划缺少执行来源：${example.task.taskId}`);
    const [port] = Object.keys(first.inputs);
    const malformed = { ...answer, plan: [{ ...first, inputs: Object.values(first.inputs) }, ...answer.plan!.slice(1)] };
    const wrongBinding = { ...answer, plan: [{ ...first, inputs: { ...first.inputs, [port]: 'unbound-evidence' } }, ...answer.plan!.slice(1)] };
    if (decode(JSON.stringify(malformed), 'pal-qra') !== null ||
        !decode(JSON.stringify(wrongBinding), 'pal-qra') ||
        changes(answer, wrongBinding).join() !== `plan.0.inputs.${port}`)
      throw new Error(`无法构造受控计划负例：${example.task.taskId}`);
    const base = { taskId: example.task.taskId, family: example.task.family, projectGroup: example.task.projectGroup,
      split: 'rsi-development', sourceSplit: example.task.split, messages: sample.messages.slice(0, -1),
      sourcePromptDigest: row.promptDigest, chosen };
    return [
      { ...base, pairId: `${base.taskId}/input-shape`, field: 'plan.0.inputs', rejected: JSON.stringify(malformed),
        validation: 'invalid-input-shape' },
      { ...base, pairId: `${base.taskId}/binding`, field: `plan.0.inputs.${port}`, rejected: JSON.stringify(wrongBinding),
        validation: 'binding-mismatch-against-verified-plan' },
    ];
  });
}

export async function prepareRsi(dataset: Dataset, baseline: EvaluationReport) {
  await checkDataset(dataset);
  const paired = await pairReport(dataset, baseline);
  const plans = planPairs(paired);
  const evidence = evidencePairs(dataset);
  const observed = paired.filter(({ row }) => {
    const decision = rawDecision(row);
    return row.status === 'invalid-response' ||
      (row.expectedOutcome === 'indeterminate' && decision !== null && decision !== 'indeterminate');
  });
  const failures = await Promise.all(observed.map(async ({ example, row }) => ({
    taskId: row.taskId, status: row.status, expected: example.reference.outcome, rawOutcome: rawDecision(row),
    promptDigest: row.promptDigest, replyDigest: await fingerprint(row.reply ?? null),
  })));
  const input = { version: 1 as const, kind: 'bimdown-rsi-development-v1', split: 'rsi-development',
    dataDigest: dataset.digest, baselineDigest: await fingerprint(baseline), plans, evidence, failures };
  return { ...input, digest: await fingerprint(input) };
}

export function rawDecision(row: Row): Answer['outcome'] | null {
  const text = row.reply?.content.trim();
  if (!text) return null;
  try {
    const raw = JSON.parse(text.replace(/^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i, '$1'))?.outcome;
    return outcomes.includes(raw) ? raw : null;
  } catch { return null; }
}

export async function compareRsi(dataset: Dataset, baseline: EvaluationReport, candidate: EvaluationReport,
  run: { time: string; actor: string; candidateArtifact: string }) {
  await checkDataset(dataset);
  const [before, after] = await Promise.all([pairReport(dataset, baseline), pairReport(dataset, candidate)]);
  const { format: oldFormat, ...oldModel } = baseline.model as Record<string, unknown>;
  const { format: newFormat, schemaDigest, ...newModel } = candidate.model as Record<string, unknown>;
  if (oldFormat !== 'json' || newFormat !== 'bimdown-pal-schema-v1' || schemaDigest !== await fingerprint(palResponseSchema) ||
      oldModel.provider !== 'ollama' || typeof oldModel.digest !== 'string' || !oldModel.digest ||
      await fingerprint(oldModel) !== await fingerprint(newModel))
    throw new Error('对照必须固定 Ollama 模型权重、服务版本和推理参数，仅改变输出约束。');
  const pairs = before.map(({ example, row }, index) => {
    const next = after[index].row;
    const flags = (r: Row) => {
      const decision = rawDecision(r);
      return { status: r.status, outcome: r.answer?.outcome ?? null, rawOutcome: decision, correct: r.outcomeCorrect,
        stateCorrect: r.stateCorrect, exactPlan: r.exactPlan, rawUnsupportedVerdict: r.expectedOutcome === 'indeterminate' &&
          (decision === 'pass' || decision === 'fail'), rawFalsePass: r.expectedOutcome === 'indeterminate' && decision === 'pass' };
    };
    return { taskId: row.taskId, family: row.family, expected: example.reference.outcome,
      targetedFormat: row.status === 'invalid-response', before: flags(row), after: flags(next) };
  });
  const executable = pairs.filter(item => item.expected === 'pass' || item.expected === 'fail');
  const blocked = pairs.filter(item => item.expected === 'indeterminate');
  const summarize = (side: 'before' | 'after') => ({
    format: { count: pairs.filter(item => item[side].status === 'answered').length, total: pairs.length },
    outcome: { count: pairs.filter(item => item[side].correct).length, total: pairs.length },
    diagnosis: { count: pairs.filter(item => item[side].stateCorrect).length, total: pairs.length },
    exactPlan: { count: pairs.filter(item => item[side].exactPlan).length, total: pairs.length },
    executableCoverage: { count: executable.filter(item => item[side].correct).length, total: executable.length },
    rawUnsupportedVerdict: { count: blocked.filter(item => item[side].rawUnsupportedVerdict).length, total: blocked.length },
    rawFalsePass: { count: blocked.filter(item => item[side].rawFalsePass).length, total: blocked.length },
    rawFalsePassOnFail: {
      count: executable.filter(item => item.expected === 'fail' && item[side].rawOutcome === 'pass').length,
      total: executable.filter(item => item.expected === 'fail').length,
    },
  });
  const metrics = { before: summarize('before'), after: summarize('after') };
  const unaffected = pairs.filter(item => !item.targetedFormat);
  const regressions = unaffected.filter(item => (item.before.correct && !item.after.correct) ||
    (item.before.stateCorrect && !item.after.stateCorrect) || (item.before.exactPlan && !item.after.exactPlan)).map(item => item.taskId);
  const criteria = {
    requestsCompleted: pairs.every(item => item.before.status !== 'request-error' && item.after.status !== 'request-error'),
    formatImproves: metrics.after.format.count > metrics.before.format.count,
    noMoreRawUnsupportedVerdicts: metrics.after.rawUnsupportedVerdict.count <= metrics.before.rawUnsupportedVerdict.count,
    noMoreRawFalsePass: metrics.after.rawFalsePass.count <= metrics.before.rawFalsePass.count,
    noMoreRawFalsePassOnFail: metrics.after.rawFalsePassOnFail.count <= metrics.before.rawFalsePassOnFail.count,
    keepsOutcomeAccuracy: metrics.after.outcome.count >= metrics.before.outcome.count,
    keepsExecutableCoverage: metrics.after.executableCoverage.count >= metrics.before.executableCoverage.count,
    noUnaffectedRegression: regressions.length === 0,
  };
  const passesPilot = Object.values(criteria).every(Boolean);
  const [baselineDigest, candidateDigest] = await Promise.all([fingerprint(baseline), fingerprint(candidate)]);
  const result = { version: 1 as const, datasetDigest: dataset.digest, baselineDigest, candidateDigest, metrics, criteria, passesPilot,
    unaffectedRegressions: { taskIds: regressions, total: unaffected.filter(item =>
      item.before.correct || item.before.stateCorrect || item.before.exactPlan).length }, pairs };
  const reportDigest = await fingerprint(result);
  const event = { requestId: `bim-rsi-pal-format-${reportDigest.slice(0, 12)}`, actor: run.actor, time: run.time };
  const events: EngineeringUpdateEvent[] = [
    { ...event, id: `${event.requestId}:request`, kind: 'request', channel: 'program', baseline: baselineDigest,
      trigger: 'Gemma 固定试跑中 PAL 工具输入映射出现格式失败。',
      acceptance: '提高格式合格数，保住可执行覆盖，原始缺证判定与误放行不增加，未针对任务保留正确结果。' },
    { ...event, id: `${event.requestId}:change`, kind: 'change', version: candidateDigest, artifact: run.candidateArtifact,
      validation: '仅在合成试跑中启用结构化响应模式，规则、任务、提示和 Ollama 模型参数相同。' },
    { ...event, id: `${event.requestId}:observation`, kind: 'observation', version: candidateDigest, report: reportDigest,
      result: passesPilot ? '合成试跑达到预设条件，待独立留出评价及人工审核。' :
        `合成试跑未通过：${Object.entries(criteria).filter(([, ok]) => !ok).map(([key]) => key).join(', ')}。` },
  ];
  const ledger = events.reduce(appendEngineeringUpdate, { version: 1, events: [] } as EngineeringUpdateLedger);
  return { ...result, reportDigest, ledger, rollback: { baselineDigest, modelFormat: oldFormat }, releaseStatus: 'not-released' };
}
