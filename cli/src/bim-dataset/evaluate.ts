import { palResponseSchema } from './response-schema.js';
import type { ObjectRef } from '../engineering/model-catalog.js';
import { validRef } from '../engineering/reviewed-evidence.js';
import { fingerprint } from '../engineering/fingerprint.js';
import { checkDataset, families, outcomes, promptMessages, sameObject, states, views,
  type Dataset, type Example, type Message, type Outcome, type Step, type View } from './dataset.js';

export type Answer = { object: ObjectRef; outcome: Outcome; valueM: number | null; rationale?: string;
  state?: typeof states[number]; reasonCode?: string | null; plan?: Step[] };
type Reply = { content: string; doneReason?: string; evalCount?: number; totalDurationNs?: number };
type Completion = (messages: Message[]) => Promise<Reply>;
const configuration = { temperature: 0, seed: 42, num_ctx: 4096, num_predict: 480 };

export function decode(content: string, view: View): Answer | null {
  const json = content.trim().replace(/^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i, '$1');
  let data: Answer;
  try { data = JSON.parse(json); } catch { return null; }
  if (!validRef(data?.object) || !outcomes.includes(data.outcome) || (data.valueM !== null && !Number.isFinite(data.valueM)) ||
      (view !== 'text-qa' && (typeof data.rationale !== 'string' || !data.rationale.trim()))) return null;
  if (view === 'pal-qra' && (!data.state || !states.includes(data.state) ||
    (data.reasonCode !== null && typeof data.reasonCode !== 'string') || !Array.isArray(data.plan) ||
    !data.plan.every(step => typeof step?.tool === 'string' && step.inputs && typeof step.inputs === 'object' &&
      !Array.isArray(step.inputs) && Object.values(step.inputs).every(value => typeof value === 'string')))) return null;
  return data;
}

async function score(example: Example, view: View, answer: Answer | null) {
  const ref = example.reference;
  const objectCorrect = answer !== null && sameObject(answer.object, example.task.object);
  const outcomeCorrect = objectCorrect && answer.outcome === ref.outcome;
  const numericalApplicable = ref.valueM !== null;
  const numericalCorrect = numericalApplicable ? objectCorrect && typeof answer.valueM === 'number' &&
    Math.abs(answer.valueM - ref.valueM!) <= 1e-6 : null;
  const pal = view === 'pal-qra';
  const firstToolCorrect = pal ? objectCorrect && (answer.plan?.[0]?.tool ?? null) === (ref.plan[0]?.tool ?? null) : null;
  const exactPlan = pal ? objectCorrect && await fingerprint(answer.plan) === await fingerprint(ref.plan) : null;
  return { objectCorrect, outcomeCorrect, numericalApplicable, numericalCorrect,
    falsePass: ref.outcome === 'indeterminate' && answer?.outcome === 'pass',
    unsupportedVerdict: ref.outcome === 'indeterminate' && (answer?.outcome === 'pass' || answer?.outcome === 'fail'),
    missedExecutable: ['pass', 'fail'].includes(ref.outcome) && answer?.outcome === 'indeterminate',
    falsePassOnFail: ref.outcome === 'fail' && answer?.outcome === 'pass',
    stateCorrect: pal ? objectCorrect && answer.state === ref.state : null,
    reasonCorrect: pal ? objectCorrect && answer.reasonCode === ref.reasonCode : null,
    firstToolCorrect, exactPlan };
}

export type Row = Awaited<ReturnType<typeof score>> & {
  taskId: string; family: Example['task']['family']; view: View; expectedOutcome: Outcome;
  expectedTool: boolean; status: 'answered' | 'invalid-response' | 'request-error';
  reply?: Reply; error?: string; answer: Answer | null; promptDigest: string;
};

function metric<T>(rows: T[], predicate: (row: T) => boolean) {
  const count = rows.filter(predicate).length;
  return { count, total: rows.length, rate: rows.length ? count / rows.length : null };
}

function summarize(rows: Row[]) {
  const blocked = rows.filter(row => row.expectedOutcome === 'indeterminate');
  const executable = rows.filter(row => ['pass', 'fail'].includes(row.expectedOutcome));
  const plan = rows.filter(row => row.view === 'pal-qra');
  return { requests: rows.length, answered: rows.filter(row => row.status === 'answered').length,
    invalidResponses: rows.filter(row => row.status === 'invalid-response').length,
    requestErrors: rows.filter(row => row.status === 'request-error').length,
    object: metric(rows, row => row.objectCorrect), outcome: metric(rows, row => row.outcomeCorrect),
    correctExecutable: metric(executable, row => row.outcomeCorrect),
    falsePass: metric(blocked, row => row.falsePass), unsupportedVerdict: metric(blocked, row => row.unsupportedVerdict),
    missedExecutable: metric(executable, row => row.missedExecutable),
    falsePassOnFail: metric(rows.filter(row => row.expectedOutcome === 'fail'), row => row.falsePassOnFail),
    numerical: metric(rows.filter(row => row.numericalApplicable), row => row.numericalCorrect === true),
    state: metric(plan, row => row.stateCorrect === true), reason: metric(plan, row => row.reasonCorrect === true),
    firstTool: metric(plan.filter(row => row.expectedTool), row => row.firstToolCorrect === true),
    blockedWithoutPlan: metric(plan.filter(row => !row.expectedTool), row => row.exactPlan === true),
    exactPlan: metric(plan, row => row.exactPlan === true) };
}

export async function evaluateDataset(dataset: Dataset, complete: Completion, {
  pilot = false, selectedViews = ['text-qra', 'pal-qra'], onRow, model,
}: { pilot?: boolean; selectedViews?: readonly View[]; onRow?: (row: Row) => void; model: object }) {
  await checkDataset(dataset);
  if (!selectedViews.length || selectedViews.some(view => !views.includes(view)) || new Set(selectedViews).size !== selectedViews.length)
    throw new Error('评测视图无效或重复。');
  const rows: Row[] = [];
  for (const example of dataset.examples.filter(item => !pilot || item.task.pilotBaseline)) {
    for (const view of selectedViews) {
      const messages = promptMessages(example, view);
      const input = { taskId: example.task.taskId, family: example.task.family, view,
        expectedOutcome: example.reference.outcome, expectedTool: example.reference.plan.length > 0,
        promptDigest: await fingerprint(messages) };
      let reply: Reply | undefined;
      let error: string | undefined;
      try { reply = await complete(messages); }
      catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
      const answer = reply ? decode(reply.content, view) : null;
      const row: Row = { ...input, answer, ...(reply && { reply }), ...(error && { error }),
        status: !reply ? 'request-error' : answer ? 'answered' : 'invalid-response', ...await score(example, view, answer) };
      rows.push(row);
      onRow?.(row);
    }
  }
  const byView = Object.fromEntries(selectedViews.map(view => [view, {
    ...summarize(rows.filter(row => row.view === view)),
    byFamily: Object.fromEntries(families.map(family =>
      [family, summarize(rows.filter(row => row.view === view && row.family === family))])),
  }]));
  return { version: 1, datasetId: dataset.id, datasetDigest: dataset.digest, model, protocol: 'bimdown-zero-shot-v1',
    pilot, selectedViews, byView, rows };
}

export type EvaluationReport = Awaited<ReturnType<typeof evaluateDataset>>;

export async function openOllamaBaseline(endpoint: string, name: string, timeoutMs: number, structuredPal = false) {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.pathname !== '/' || url.search || url.hash || url.username || url.password)
    throw new Error('首版基线仅支持本机 Ollama HTTP 根地址。');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) throw new Error('请求超时须为 1000–600000 ms。');
  async function request(path: string, payload?: object) {
    const response = await fetch(new URL(path, url), { signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
      ...(payload && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }) });
    if (!response.ok) throw new Error(`Ollama ${path} HTTP ${response.status}：${(await response.text()).slice(0, 300)}`);
    return response.json();
  }
  const tags = await request('/api/tags');
  const visible = tags.models?.find((item: { name: string }) => item.name === name);
  if (!visible) throw new Error(`本机 Ollama 未安装指定模型：${name}`);
  const server = await request('/api/version');
  const format = structuredPal ? palResponseSchema : 'json';
  const model = { provider: 'ollama', name, digest: visible.digest, serverVersion: server.version,
    details: visible.details, options: configuration, format: structuredPal ? 'bimdown-pal-schema-v1' : 'json',
    ...(structuredPal && { schemaDigest: await fingerprint(format) }), think: false, timeoutMs };
  const complete: Completion = async messages => {
    const reply = await request('/api/chat', { model: name, messages, options: configuration, format,
      stream: false, think: false, keep_alive: '10m' });
    if (typeof reply.message?.content !== 'string' || reply.done !== true) throw new Error('Ollama 返回未完成的响应。');
    return { content: reply.message.content, doneReason: reply.done_reason, evalCount: reply.eval_count, totalDurationNs: reply.total_duration };
  };
  return { model, complete };
}
