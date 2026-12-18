import { routeKinds } from './routes.js';
import type { Message } from './dataset.js';
import { executePlan, referencePlan, sameAnswer, toolCatalog, type PlanExecution } from './pal-tools.js';
import type { Candidate } from './project.js';

export const projectViews = ['text-qa', 'text-qra', 'pal-qra'] as const;
export type ProjectView = typeof projectViews[number];
export const REWARD_VERSION = 'bim-project-reward@1';

/** Status codes that keep a missing room binding explicit. Anything else asserts a binding. */
export const ROOM_STATUS_CODES = ['no-room', 'not-exported', 'missing-level-scope', 'ambiguous', 'outside-context',
  'no-space-boundary'] as const;
const ABSTAIN = ['unknown', 'indeterminate', 'insufficient-evidence', 'cannot-determine'];
const NUMERIC_KINDS = new Set<Candidate['kind']>(['attribute', 'conversion', 'count', 'filtered-count', 'boundary-count',
  'door-distance', 'room-components', 'neighbor-count', 'footprint-area', 'projection-area', 'link-offset', 'vertical-overlap',
  'change-impact', 'change-count']);
const CHANGE_KINDS = new Set<Candidate['kind']>(['change-kind', 'change-field', 'change-impact', 'change-count']);
const CHANGE_TOOL_IDS = new Set(['read_change_kind@1', 'read_change_after@1', 'count_change_kind@1']);
const LOCATION_KINDS = new Set<Candidate['kind']>(['relation', 'two-hop', 'room-side', 'room-chain', 'higher-level']);

export const SYSTEM_PROMPTS: Record<ProjectView, string> = {
  'text-qa': '你是 BIM 工程数据核查助手。仅依据提供的局部结构化证据回答问题，不要推断未给出的建筑意图或规范合规结论。' +
    '无法绑定时回答证据中的状态码。以 JSON 返回 {"answer": ...}。',
  'text-qra': '你是 BIM 工程数据核查助手。仅依据提供的局部结构化证据逐步推演并回答问题，缺证时返回显式状态码。' +
    '以 JSON 返回 {"answer": ..., "trace": ["..."], "rationale": "..."}。',
  'pal-qra': '你是 BIM 工程数据核查助手。不要直接计算，改为从下列已注册工具中选择并给出执行计划。' +
    'inputs 的每个端口值必须是指向证据的 JSON Pointer（如 "/ringsM"、"/edges/hostedBy"，根为 ""），' +
    'args 只填写工具声明的字面参数。系统只执行通过契约校验的计划，以执行结果作为答案。' +
    '以 JSON 返回 {"plan": [{"tool": "...", "inputs": {...}, "args": {...}}], "rationale": "..."}。\n工具：' +
    JSON.stringify(toolCatalog().filter(t => !('graph' in t.inputs) && !('sourceIntervals' in t.inputs) && !CHANGE_TOOL_IDS.has(t.id))),
};

export function projectMessages(candidate: Pick<Candidate, 'kind' | 'question' | 'evidence'>, view: ProjectView): Message[] {
  const route = routeKinds.some(kind => kind === candidate.kind);
  const vertical = candidate.kind === 'vertical-overlap';
  const change = CHANGE_KINDS.has(candidate.kind);
  const content = view === 'pal-qra' && route
    ? SYSTEM_PROMPTS[view] + '\n门网络工具：' + JSON.stringify(toolCatalog().filter(t => 'graph' in t.inputs))
    : view === 'pal-qra' && vertical
      ? SYSTEM_PROMPTS[view] + '\n竖向区间工具：' + JSON.stringify(toolCatalog().filter(t => 'sourceIntervals' in t.inputs))
      : view === 'pal-qra' && change
        ? SYSTEM_PROMPTS[view] + '\n变更分析工具：' + JSON.stringify(toolCatalog().filter(t => CHANGE_TOOL_IDS.has(t.id)))
        : SYSTEM_PROMPTS[view];
  return [
    { role: 'system', content },
    { role: 'user', content: JSON.stringify({ kind: candidate.kind, question: candidate.question, evidence: candidate.evidence }) },
  ];
}

function parse(content: string): Record<string, unknown> | null {
  const json = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  try {
    const data = JSON.parse(json);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch { return null; }
}

export type ProjectScore = {
  view: ProjectView;
  format: boolean;
  /** Answer adopted for scoring. PAL adopts only the executed result, never the model's claim. */
  adopted: unknown;
  correct: boolean;
  /** Missing-evidence item answered with an asserted binding instead of a status code. */
  falseBinding: boolean;
  abstained: boolean;
  execution?: PlanExecution;
  reward: number;
};

/** Score an already-decoded answer value against the frozen reference. */
export function scoreAnswer(candidate: Pick<Candidate, 'kind' | 'answer'>, adopted: unknown) {
  const correct = sameAnswer(adopted, candidate.answer);
  const missing = candidate.kind === 'missing-room';
  const falseBinding = missing && !correct && adopted !== undefined && adopted !== null &&
    !(typeof adopted === 'string' && ((ROOM_STATUS_CODES as readonly string[]).includes(adopted.trim()) || ABSTAIN.includes(adopted.trim())));
  const abstained = !missing && candidate.kind !== 'text-attribute' &&
    (adopted === null || (typeof adopted === 'string' && ABSTAIN.includes(adopted.trim())));
  return { correct, falseBinding, abstained };
}

/**
 * Verifiable reward v1: correct 1, false binding on missing evidence -1, format failure -0.5,
 * otherwise 0. PAL rewards only the executed result of a contract-validated plan.
 */
export function scoreProjectResponse(candidate: Candidate, content: string, view: ProjectView): ProjectScore {
  const data = parse(content);
  let format = !!data;
  let adopted: unknown;
  let execution: PlanExecution | undefined;
  if (data && view === 'pal-qra') {
    format = Array.isArray(data.plan) && typeof data.rationale === 'string';
    if (format) {
      execution = executePlan(candidate.evidence, data.plan);
      if (execution.status === 'executed' && routeKinds.some(kind => kind === candidate.kind)) {
        // Coincidentally equal answers for a different door or pair are not evidence for this query.
        const [expected] = referencePlan(candidate);
        const [step] = execution.steps;
        const matches = (port: string, path: string) => step.inputs[port]?.path === path;
        const direct = Object.entries(expected.inputs).every(([port, path]) => matches(port, path));
        const reversed = matches('start', '/end') && matches('end', '/start') &&
          Object.entries(expected.inputs).every(([port, path]) => port === 'start' || port === 'end' || matches(port, path));
        if (execution.steps.length !== 1 || step.tool !== expected.tool || !(direct || reversed))
          execution = { status: 'rejected', gate: 'C3-04', code: 'route-query-mismatch' };
      }
      if (execution.status === 'executed') adopted = execution.result;
    }
  } else if (data) {
    format = Object.hasOwn(data, 'answer') && (view === 'text-qa' ||
      (Array.isArray(data.trace) && data.trace.every(s => typeof s === 'string') &&
       typeof data.rationale === 'string' && !!data.rationale.trim()));
    if (format) adopted = data.answer;
  }
  if (!format) return { view, format, adopted: undefined, correct: false, falseBinding: false, abstained: false, reward: -0.5 };
  const result = scoreAnswer(candidate, adopted);
  return { view, format, adopted, ...result, ...(execution && { execution }),
    reward: result.correct ? 1 : result.falseBinding ? -1 : 0 };
}

export const isNumericKind = (kind: Candidate['kind']) => NUMERIC_KINDS.has(kind);
export const isLocationKind = (kind: Candidate['kind']) => LOCATION_KINDS.has(kind);
