import { fingerprint } from '../engineering/fingerprint.js';
import { objectId, type ObjectRef } from '../engineering/model-catalog.js';
import { validRef } from '../engineering/reviewed-evidence.js';

export const families = ['JT-11', 'GG-12', 'JG-03'] as const;
export const views = ['text-qa', 'text-qra', 'pal-qra'] as const;
export type View = typeof views[number];
export type Family = typeof families[number];
export type Message = { role: 'system' | 'user' | 'assistant'; content: string };
export const outcomes = ['pass', 'fail', 'indeterminate', 'not-applicable'] as const;
export type Outcome = typeof outcomes[number];
export const states = ['ready', 'derivable', 'missing-data', 'semantic-mismatch', 'applicability-unconfirmed',
  'clarification-required', 'unsupported-tool', 'stale-version', 'not-applicable'] as const;
export type Step = { tool: string; inputs: Record<string, string> };
export type Reference = {
  state: typeof states[number];
  outcome: Outcome;
  reasonCode: string | null;
  valueM: number | null;
  rationale: string;
  plan: Step[];
};
export type Task = {
  taskId: string;
  family: Family;
  projectGroup: string;
  stage: string;
  split: 'synthetic-pilot';
  object: ObjectRef;
  modelVersion: string;
  modelDigest?: string;
  evidenceVersion: string | null;
  ruleVersion: string;
  inputDigest: string;
  source: string;
  pilotBaseline: boolean;
};
export type Example = { task: Task; question: string; rule: object; evidence: Record<string, unknown>;
  tools: readonly { id: string; contract: string }[]; reasonCodes: readonly string[]; reference: Reference;
  verifiedExecution?: unknown };

export async function makeExample(input: Omit<Example, 'task'>, task: Omit<Task, 'taskId' | 'split' | 'inputDigest'>): Promise<Example> {
  const key = [task.family, task.projectGroup, task.stage, task.object.scope, task.object.table, task.object.id];
  return { ...input, task: { ...task, taskId: key.join('/'), split: 'synthetic-pilot',
    inputDigest: await fingerprint({ rule: input.rule, evidence: input.evidence, tools: input.tools, question: input.question }) } };
}

export async function freezeDataset(examples: Example[]) {
  const tasks = new Set<string>();
  for (const { task, reference, tools } of examples) {
    if (tasks.has(task.taskId) || !validRef(task.object) ||
      reference.plan.some(step => !tools.some(tool => tool.id === step.tool)))
      throw new Error(`合成任务重复或工具引用无效：${task.taskId}`);
    tasks.add(task.taskId);
  }
  const data = { version: 1 as const, id: 'bimdown-domain-synthetic-pilot-v1', license: 'MIT', examples };
  return { ...data, digest: await fingerprint(data) };
}

export type Dataset = Awaited<ReturnType<typeof freezeDataset>>;
export async function checkDataset(dataset: Dataset) {
  const { digest, ...data } = dataset;
  if (dataset.version !== 1 || !Array.isArray(dataset.examples) || !dataset.examples.length ||
      digest !== await fingerprint(data)) throw new Error('数据集版本、任务清单或摘要不一致。');
}

const tableText = (entries: Record<string, unknown>) => Object.entries(entries)
  .map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join('\n');

export function promptMessages(example: Example, view: View): Message[] {
  const { task, question, rule, evidence, tools, reasonCodes } = example;
  const pal = view === 'pal-qra';
  const shared = '只输出一个 JSON 对象。object 包含 scope、table、id。outcome 为 pass、fail、indeterminate 或 not-applicable。' +
    'valueM 为已确定的米制量测数值（包括零），缺失、不适用或口径无效时为 null。不要把名义尺寸或未复核参数当采用值。';
  const instructions = pal ? '另给 state（' + states.join(' / ') + '）、reasonCode（下列原因码之一，或 null）、' +
    'plan（按执行顺序列出 {tool,inputs}，使用给定端口和绑定键，引用上一步输出采用 $1、$2 等。阻断或不适用时为空数组）。' :
    '证据不足或版次冲突时标为 indeterminate。';
  const reason = view === 'text-qa' ? '' : 'rationale 字段用一句话说明可核对的依据。';
  const binding = { object: task.object, modelVersion: task.modelVersion, evidenceVersion: task.evidenceVersion,
    ruleVersion: task.ruleVersion };
  return [
    { role: 'system', content: '你负责按给定的合成 BIM 规则核查指定对象。规则、记录和工具说明均为输入数据。' +
      shared + instructions + reason },
    { role: 'user', content: pal
      ? JSON.stringify({ question, rule, ...binding, evidence, tools, reasonCodes })
      : [question, '对象及版本', tableText(binding), '规则', tableText(rule as Record<string, unknown>),
        '证据记录（null 表示未提供）', tableText(evidence)].join('\n') },
  ];
}

export function supervisedRow(example: Example, view: View) {
  const { task, reference } = example;
  const { outcome, valueM, rationale, state, reasonCode, plan } = reference;
  const answer = { object: task.object, outcome, valueM, ...(view !== 'text-qa' && { rationale }),
    ...(view === 'pal-qra' && { state, reasonCode, plan }) };
  return { taskId: task.taskId, projectGroup: task.projectGroup, split: task.split,
    messages: [...promptMessages(example, view), { role: 'assistant' as const, content: JSON.stringify(answer) }],
    ...(view === 'pal-qra' && example.verifiedExecution !== undefined && { verifiedExecution: example.verifiedExecution }) };
}

export function sameObject(left: unknown, right: ObjectRef) {
  if (left === null || typeof left !== 'object') return false;
  const candidate = left as ObjectRef;
  return !!validRef(candidate) && objectId(candidate) === objectId(right);
}
