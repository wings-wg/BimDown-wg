import type { EngineeringDatum } from './index.js';
import { textPresent } from './tool-recipes.js';
import { feasibilityBlocker, type FeasibilityBlocker, type FeasibilityFinding, type FeasibilityState } from './feasibility.js';
import { WINDOW_PROTECTION_TOOL, WINDOW_SILL_HEIGHT, validateWindowRuleVersion,
  type ConditionalRequirementRule } from './conditional-requirement.js';
import { objectId, type readModelCatalog } from './model-catalog.js';
import { TOOL_EVIDENCE_PATH, indexReviewedEvidence, StaleEvidenceError, validRef } from './reviewed-evidence.js';
import { fingerprint } from './fingerprint.js';
import { validateEvidenceGraph, type DependencyNode, type EvidenceGraph } from './evidence-graph.js';
import { validateBoundPlan, validateExecutionPlan, type Plan, type PlanNode, type ToolContract } from './execution-plan.js';

import { validateExecutionOutputs, validateReportGraph, type ExecutionRecord, type ExecutionPostValidation } from './execution-validation.js';
import { diagnoseDependencies, type FeasibilityNode } from './feasibility-graph.js';
import { decimalParts } from './decimal.js';

type Blocker = 'confirm-applicability' | 'confirm-window-sill' | 'confirm-window-guard' | 'input-conflict' | 'invalid-evidence' | 'missing-object';
type ModelLevel = { id: string; name: string; elevation?: number };

export const windowKinds = { ordinary: '普通外窗', 'full-height': '落地窗', bay: '飘窗' } as const;
export const sillBases = { 'finished-floor': '室内完成地面', 'walkable-surface': '可踏面' } as const;
export type WindowKind = keyof typeof windowKinds;
export const windowSillBasis = (kind: WindowKind) => kind === 'bay' ? 'walkable-surface' : 'finished-floor';
export const windowSillMetres = (value: number, unit: 'm' | 'mm') => unit === 'mm' ? value / 1000 : value;
export const windowApplicabilityKey = (object: EngineeringDatum['object'], rule: ConditionalRequirementRule) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);
export const windowReviewFingerprint = ({ id, name, elevation }: ModelLevel, row: Record<string, string>) =>
  fingerprint([id, name, elevation, row]);

type WindowGuard = { object: EngineeringDatum['object']; provided: boolean; location: string; source: string; confirmed: boolean;
  windowReviewFingerprint?: unknown };
type Sill = { valueM: number; inputValue: number; inputUnit: 'm' | 'mm'; kind: WindowKind;
  basis: keyof typeof sillBases; location: string; source: string };
type WindowProtection = { threshold: number; applicabilitySource?: string } &
  ({ sill?: undefined; triggered?: undefined; guard?: undefined } | { sill: Sill; triggered: boolean; guard?: WindowGuard });
type BoundWindowProtection = WindowProtection & { sill: Sill } &
  ({ triggered: false } | { triggered: true; guard: WindowGuard });
type Application = { decision: 'applies' | 'does-not-apply'; source: string; windowKind?: WindowKind };
type ObjectRef = EngineeringDatum['object'];
type WindowVerdict = 'pass' | 'fail' | 'indeterminate' | 'not-applicable';
type WindowEvidenceNode = DependencyNode & (
  | { kind: 'rule'; rule: ConditionalRequirementRule }
  | { kind: 'tool'; tool: typeof WINDOW_PROTECTION_TOOL }
  | { kind: 'object'; object: ObjectRef; file: string; available?: false }
  | { kind: 'evidence'; object: ObjectRef; file: string; section: 'applicability'; record: Application }
  | { kind: 'evidence'; object: ObjectRef; file: string; section: 'measurements'; concept: typeof WINDOW_SILL_HEIGHT; record: Sill }
  | { kind: 'evidence'; object: ObjectRef; file: string; section: 'windowGuards'; record: WindowGuard }
  | { kind: 'derived'; operator: '<'; heightM: number; thresholdM: number; triggered: boolean }
  | { kind: 'admission'; finding: FeasibilityFinding }
  | { kind: 'result'; status: WindowVerdict }
);
export type WindowEvidenceGraph = EvidenceGraph<WindowEvidenceNode>;

const windowThresholdTool = 'window-sill-threshold@1';
const windowToolContract = {
  id: WINDOW_PROTECTION_TOOL, targetTable: 'window', output: 'window.protection-verdict',
  inputs: { rule: { kind: 'rule' }, object: { kind: 'object' }, admission: { kind: 'admission' },
    sill: { kind: 'evidence' }, threshold: { kind: 'derived' }, guard: { kind: 'evidence', optional: true } },
} as const satisfies ToolContract;

async function prepareWindowExecution(rule: ConditionalRequirementRule, graph: WindowEvidenceGraph, admissions: WindowAdmission[]) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const bindings = new Map<string, { id: string; inputs: PlanNode['inputs'] }>();
  const tasks = admissions.flatMap((admission): PlanNode[] => {
    const { object } = admission;
    if (admission.state !== 'ready' || !object) return [];
    const nodeId = (name: string) => windowNodeId(object, name);
    const id = nodeId('result');
    const inputs = { rule: 'rule', object: nodeId('object'), admission: nodeId('admission'),
      sill: nodeId('sill'), threshold: nodeId('threshold'),
      ...(admission.windowProtection.triggered && { guard: nodeId('guard') }) };
    bindings.set(objectId(object), { id, inputs });
    return [{ id, object, tool: windowToolContract.id, inputs: { ...inputs }, output: windowToolContract.output }];
  });
  const ruleNode = nodes.get('rule');
  if (ruleNode?.kind !== 'rule') throw new Error('外窗证据图缺少规则绑定。');
  const ruleBinding = { id: rule.id, version: rule.version, digest: await fingerprint(ruleNode.rule) };
  const plan: Plan = { version: 1, modelVersion: graph.modelVersion, rule: ruleBinding, nodes: tasks };
  const validation = validateExecutionPlan(plan, { rule: { ...ruleBinding, reviewed: rule.reviewed }, modelVersion: graph.modelVersion,
    contract: windowToolContract, evidence: nodes, bindings });
  if (validation.status === 'rejected') throw new Error(`外窗执行计划被拒绝（${validation.gate} / ${validation.code}）。`);
  const approved = new Map(admissions.flatMap(admission => admission.state === 'ready'
    ? [[windowNodeId(admission.object, 'result'), admission.windowProtection] as const] : []));
  const compareTool = { id: windowThresholdTool, targetTable: 'window', output: 'window.sill-threshold-m',
    inputs: { rule: { kind: 'rule' }, sill: { kind: 'evidence' } } } satisfies ToolContract;
  const verdictTool = { ...windowToolContract,
    inputs: { ...windowToolContract.inputs, threshold: { kind: compareTool.output } } };
  const pairs = tasks.map((task): { compare: PlanNode; verdict: PlanNode } => {
    const compare: PlanNode = { id: windowNodeId(task.object, 'threshold-output'), object: task.object,
      tool: compareTool.id, inputs: { rule: task.inputs.rule, sill: task.inputs.sill }, output: compareTool.output };
    return { compare, verdict: { ...task, inputs: { ...task.inputs, threshold: compare.id } } };
  });
  const compound: Plan = { ...plan, nodes: pairs.flatMap(({ compare, verdict }) => [compare, verdict]) };
  const compoundValidation = validateBoundPlan(compound, {
    rule: { ...ruleBinding, reviewed: rule.reviewed }, modelVersion: graph.modelVersion,
    contracts: new Map<string, ToolContract>([[compareTool.id, compareTool], [verdictTool.id, verdictTool]]),
    evidence: nodes, bindings: new Map(compound.nodes.map(node => [node.id, node])),
  });
  if (compoundValidation.status === 'rejected')
    throw new Error(`外窗多工具计划被拒绝（${compoundValidation.gate} / ${compoundValidation.code}）。`);

  type Comparison = { heightM: number; triggered: boolean; unit: 'm' };
  type Verdict = Omit<Comparison, 'unit'> & { status: 'pass' | 'fail' };
  const intermediate: ExecutionRecord<Comparison>[] = pairs.map(({ compare }) => {
    const sill = nodes.get(compare.inputs.sill);
    const boundRule = nodes.get(compare.inputs.rule);
    if (boundRule?.kind !== 'rule' || sill?.kind !== 'evidence' || sill.section !== 'measurements')
      return { node: compare.id, object: compare.object, status: 'failed', reason: '缺少已绑定的规则或净高量测。' };
    const heightM = windowSillMetres(sill.record.inputValue, sill.record.inputUnit);
    return { node: compare.id, object: compare.object, status: 'completed',
      value: { heightM, triggered: heightM < boundRule.rule.sillThreshold, unit: 'm' } };
  });
  const compareChecks = pairs.map(({ compare, verdict }) => ({
    id: compare.id, object: compare.object, dependencies: [],
    verify: (value: unknown) => verifyWindowComparison(approved.get(verdict.id)!, rule.sillThreshold, value),
  }));
  const beforeVerdict = validateExecutionOutputs(compareChecks, intermediate);
  const invalid = new Set(beforeVerdict.flatMap(check => check.status === 'validated' ? [] : [check.node]));
  const records = pairs.flatMap<ExecutionRecord<Verdict>>(({ compare, verdict }, index) => {
    if (invalid.has(undefined) || invalid.has(compare.id)) return [];
    const compared = intermediate[index];
    if (compared.status !== 'completed') return [];
    const { heightM, triggered } = compared.value;
    const guard = nodes.get(verdict.inputs.guard);
    const binding = { node: verdict.id, object: verdict.object };
    if (triggered && (guard?.kind !== 'evidence' || guard.section !== 'windowGuards'))
      return [{ ...binding, status: 'failed' as const, reason: '缺少已绑定的防护记录。' }];
    const provided = guard?.kind === 'evidence' && guard.section === 'windowGuards' && guard.record.provided;
    return [{ ...binding, status: 'completed' as const, value: { heightM, triggered,
      status: !triggered || provided ? 'pass' as const : 'fail' as const } }];
  });
  const post = validateExecutionOutputs([...compareChecks, ...pairs.map(({ compare, verdict }) => ({
    id: verdict.id, object: verdict.object, dependencies: [compare.id],
    verify: (value: unknown) => verifyWindowOutput(approved.get(verdict.id)!, rule.sillThreshold, value),
  }))], [...intermediate, ...records]);
  const verdicts = new Map(records.flatMap(record => record.status === 'completed' ? [[record.node, record.value.status] as const] : []));
  return { executionPlan: { plan, validation }, verdicts, post, records,
    compound: { plan: compound, validation: compoundValidation, intermediate } };

}

// Recompute conversion and strict threshold from the sourced value rather than the derived node.
function verifyWindowComparison(input: BoundWindowProtection, threshold: number, value: unknown, requireUnit = true) {
  const output = value as { heightM?: unknown; triggered?: unknown; unit?: unknown } | null;
  if (requireUnit && output?.unit !== 'm') return 'window-result-unit-mismatch';
  const { coefficient, exponent } = decimalParts(input.sill.inputValue);
  const heightM = Number(`${coefficient}e${exponent - (input.sill.inputUnit === 'mm' ? 3 : 0)}`);
  if (!output || typeof output.heightM !== 'number' || !Number.isFinite(output.heightM) || output.heightM < 0 ||
      Math.abs(output.heightM - heightM) > Number.EPSILON * heightM) return 'window-height-mismatch';
  if (output.triggered !== (heightM < threshold)) return 'window-trigger-mismatch';
}

export function verifyWindowOutput(input: BoundWindowProtection, threshold: number, value: unknown) {
  const issue = verifyWindowComparison(input, threshold, value, false);
  if (issue) return issue;
  const output = value as { triggered: boolean; status: unknown };
  const { triggered } = output;
  if (triggered && (!input.guard?.confirmed || input.guard.location !== input.sill.location)) return 'window-guard-binding-mismatch';
  if (output.status !== (!triggered || input.guard?.provided ? 'pass' : 'fail')) return 'window-verdict-mismatch';
}

export function readWindowGuards(value: unknown) {
  const records = new Map<string, WindowGuard>();
  const repeated = new Set<string>();
  if (value === undefined) return { records, repeated };
  if (!Array.isArray(value) || value.length > 100_000)
    return { records, repeated, error: '外窗防护证据格式无效。' };
  for (const entry of value as (WindowGuard | null)[]) {
    if (!entry?.object || entry.object.table !== 'window' ||
        ![entry.object.scope, entry.object.id, entry.location, entry.source].every(textPresent) ||
        typeof entry.provided !== 'boolean' || typeof entry.confirmed !== 'boolean')
      return { records, repeated, error: '外窗防护记录须包含外窗标识、部位、防护状态及复核来源。' };
    const key = objectId(entry.object);
    if (records.has(key)) repeated.add(key);
    else {
      const { scope, id } = entry.object;
      const { provided, confirmed, location, source } = entry;
      records.set(key, { object: { scope, table: 'window', id }, provided, confirmed, location, source,
        ...(entry.windowReviewFingerprint !== undefined && { windowReviewFingerprint: entry.windowReviewFingerprint }) });
    }
  }
  return { records, repeated };
}

export function readWindowReviewEvidence(raw: string | null, projectRevision?: string) {
  try {
    const value = raw ? JSON.parse(raw) : undefined;
    const evidence = indexReviewedEvidence(value, projectRevision);
    return { evidence, guards: readWindowGuards(value?.windowGuards) };
  } catch (error) {
    return { guards: readWindowGuards(undefined),
      issue: { reason: error instanceof Error ? error.message : '工程证据文件无法读取。',
        stale: error instanceof StaleEvidenceError } };
  }
}

export async function checkWindowSillProtection(rule: ConditionalRequirementRule,
  inventory: Awaited<ReturnType<typeof readModelCatalog>>, guards: ReturnType<typeof readWindowGuards>,
  modelVersion: string, levels: ReadonlyMap<string, ModelLevel>, evidence?: ReturnType<typeof indexReviewedEvidence>,
  evidenceIssue?: { reason: string; stale: boolean }) {
  const admissions = await diagnoseWindowSillProtection(rule, inventory, guards, levels, evidence, evidenceIssue);
  const { feasibility, evidenceGraph } = traceWindowAdmissions(rule, modelVersion, admissions);
  const execution = rule.reviewed ? await prepareWindowExecution(rule, evidenceGraph, admissions) : undefined;
  const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, modelVersion, tool: WINDOW_PROTECTION_TOOL };
  const failures = new Map<string | undefined, Exclude<ExecutionPostValidation, { status: 'validated' }>>();
  for (const check of execution?.post ?? []) if (check.status !== 'validated') failures.set(check.node, check);
  const results = admissions.map(admission => {
    const { object, name, state, reason, windowProtection } = admission;
    const row = { ...base, object, name, ...(windowProtection && { windowProtection }) };
    if (state === 'not-applicable') return { ...row, status: 'not-applicable' as const, reason };
    if (state !== 'ready') return { ...row, status: 'indeterminate' as const, reason, blocker: admission.blocker };
    const node = windowNodeId(object, 'result');
    const failure = failures.get(node) ?? failures.get(undefined);
    if (failure) return { ...row, status: 'indeterminate' as const,
      reason: `外窗执行后核验失败（${failure.gate} / ${failure.code}）。` };
    const status = execution?.verdicts.get(node);
    if (!status) throw new Error('已准入外窗缺少经过验证的执行结果。');
    return { ...row, status };
  });
  const resultNodes = results.map(({ object, status }, index): WindowEvidenceNode => ({
    id: windowNodeId(object, 'result'), kind: 'result', status,
    inputs: [windowNodeId(object, 'admission'), ...(admissions[index].state === 'ready' ? ['tool'] : [])],
  }));
  const graph = { ...evidenceGraph, nodes: [...evidenceGraph.nodes, ...resultNodes] };
  const reportValidation = validateReportGraph(graph, modelVersion, results.map(({ object, status }, index) => ({
    id: windowNodeId(object, 'result'), status,
    inputs: [windowNodeId(object, 'admission'), ...(admissions[index].state === 'ready' ? ['tool'] : [])],
  })), graph.nodes.filter(node => node.kind === 'result'));
  if (reportValidation.status !== 'validated') throw new Error(`外窗报告校验失败（${reportValidation.gate} / ${reportValidation.code}）。`);
  return { results, feasibility, evidenceGraph: graph, executionPlan: execution?.executionPlan,
    executionValidation: { ruleId: rule.id, ruleVersion: rule.version, records: execution?.records ?? [], ...(execution && { compound: execution.compound }), checks: [...(execution?.post ?? []), reportValidation] } };

}

type WindowBinding = 'rule' | 'object' | 'evidence-package' | 'applicability' | 'measurements' | 'windowGuards';

type WindowAdmission = {
  object: EngineeringDatum['object'] | null;
  name: string | undefined;
  reason: string;
  blockers: FeasibilityBlocker[];
  applicability?: Application;
  missingObject?: true;
} & (
  | { state: 'ready'; windowProtection: BoundWindowProtection }
  | { state: 'not-applicable'; windowProtection: WindowProtection }
  | { state: Exclude<FeasibilityState, 'ready' | 'not-applicable' | 'derivable'>; windowProtection?: WindowProtection; blockedAt: WindowBinding; blocker: Blocker }
);

const windowNodeId = (object: ObjectRef | null, kind: string) => JSON.stringify([kind, object && objectId(object)]);

/** Preserve the adopted inputs and the exact dependency that blocked each object. */
export function traceWindowAdmissions(rule: ConditionalRequirementRule, modelVersion: string, admissions: WindowAdmission[]) {
  const { id, version, kind, reviewed, source, applicability, profile, sillThreshold, semantics } = rule;
  const nodes: WindowEvidenceNode[] = [
    { id: 'rule', kind: 'rule', rule: { id, version, kind, reviewed, source, applicability, profile, sillThreshold,
      ...(semantics && { semantics }) }, inputs: [] },
    { id: 'tool', kind: 'tool', tool: WINDOW_PROTECTION_TOOL, inputs: [] },
  ];
  const feasibility = admissions.map((admission): FeasibilityFinding => {
    const { object, state, reason, blockers, windowProtection, applicability } = admission;
    const finding = { ruleId: id, ruleVersion: version, object, phase: 'preflight' as const, state, reason, blockers };
    const nodeId = (name: string) => windowNodeId(object, name);
    let inputs = ['rule'];
    if (object) {
      const file = TOOL_EVIDENCE_PATH;
      nodes.push({ id: nodeId('object'), kind: 'object', object, file: `${object.scope}/${object.table}.csv`, inputs: [],
        ...(admission.missingObject && { available: false }) });
      inputs.push(nodeId('object'));
      if (applicability) {
        nodes.push({ id: nodeId('applicability'), kind: 'evidence', section: 'applicability', object, file, record: applicability, inputs });
        inputs = [nodeId('applicability')];
      }
      if (windowProtection?.sill) {
        const { sill, triggered, guard } = windowProtection;
        nodes.push({ id: nodeId('sill'), kind: 'evidence', section: 'measurements', concept: WINDOW_SILL_HEIGHT, object, file,
          record: sill, inputs });
        nodes.push({ id: nodeId('threshold'), kind: 'derived', operator: '<', heightM: sill.valueM, thresholdM: sillThreshold,
          triggered, inputs: [nodeId('sill'), 'rule', 'tool'] });
        inputs = [nodeId('threshold')];
        if (guard) {
          nodes.push({ id: nodeId('guard'), kind: 'evidence', section: 'windowGuards', object, file, record: guard, inputs });
          inputs = [nodeId('guard')];
        }
      }
    }
    nodes.push({ id: nodeId('admission'), kind: 'admission', finding, inputs });
    return finding;
  });
  const evidenceGraph: WindowEvidenceGraph = { version: 1, modelVersion, nodes };
  validateEvidenceGraph(evidenceGraph);
  return { feasibility, evidenceGraph };
}
/** Describe only the prerequisites reached by this binding, including its first unmet requirement. */
export function windowDependencyDiagnosis(rule: ConditionalRequirementRule, modelVersion: string, admission: WindowAdmission) {
  const stopped = 'blockedAt' in admission ? admission : undefined;
  const protection = admission.windowProtection;
  const nodes: FeasibilityNode[] = [];
  let prerequisite: string | undefined;
  const append = (id: string, kind: FeasibilityNode['kind']) => {
    const blocker = stopped?.blockedAt === id ? stopped.blockers[0] : undefined;
    nodes.push({ id, kind, inputs: prerequisite ? [prerequisite] : [], ...(blocker && stopped && { issue: {
      state: stopped.state, code: blocker.reasonCode ?? blocker.code, reason: stopped.reason,
      fields: [...(blocker.fields ?? [])], ...(blocker.file && { file: blocker.file }),
    } }) });
    prerequisite = id;
  };
  if (stopped?.blockedAt !== 'rule') {
    for (const id of ['object', 'evidence-package', 'applicability'] as const) {
      append(id, 'evidence');
      if (stopped?.blockedAt === id) break;
    }
    if (prerequisite === 'applicability' && stopped?.blockedAt !== 'applicability' && admission.state !== 'not-applicable') {
      append('measurements', 'evidence');
      append(WINDOW_SILL_HEIGHT, 'concept');
      append(windowThresholdTool, 'tool');
      if (protection?.triggered) append('windowGuards', 'evidence');
      append(WINDOW_PROTECTION_TOOL, 'tool');
    }
  }
  append('rule', 'rule');
  return { ruleId: rule.id, ruleVersion: rule.version, object: admission.object, state: admission.state,
    ...(protection?.sill && { condition: { operator: '<' as const, heightM: protection.sill.valueM,
      thresholdM: protection.threshold, triggered: protection.triggered, location: protection.sill.location } }),
    ...diagnoseDependencies(modelVersion, nodes, 'rule') };
}

const applicabilityFields = ['applicability', 'applicability.windowKind'];
const sillFields = ['measurements', 'measurements.windowSillBasis', 'measurements.measurementGroup'];
const guardFields = ['windowGuards', 'windowGuards.location'];
const fieldsByBlocker: Partial<Record<Blocker, readonly string[]>> = {
  'confirm-applicability': applicabilityFields, 'confirm-window-sill': sillFields, 'confirm-window-guard': guardFields,
};

/** Bind reviewed evidence for each window before checking its guard requirement. */
export async function diagnoseWindowSillProtection(rule: ConditionalRequirementRule,
  inventory: Awaited<ReturnType<typeof readModelCatalog>>, guards: ReturnType<typeof readWindowGuards>,
  levels: ReadonlyMap<string, ModelLevel>, evidence?: ReturnType<typeof indexReviewedEvidence>,
  evidenceIssue?: { reason: string; stale: boolean }, targets?: readonly ObjectRef[]): Promise<WindowAdmission[]> {
  await validateWindowRuleVersion(rule);
  if (targets && (!targets.length || targets.some(target => !validRef(target) || target.table !== 'window') ||
    new Set(targets.map(objectId)).size !== targets.length)) throw new Error('预检外窗范围无效或包含重复对象。');
  if (!rule.reviewed) return [{
    object: null, name: undefined, state: 'clarification-required', reason: '外窗防护规则须先审核。',
    blockedAt: 'rule', blocker: 'confirm-applicability', blockers: [feasibilityBlocker('clarification-required', 'unreviewed-rule')],
  }];
  const { sillThreshold: threshold } = rule;
  const criterion: WindowProtection = { threshold };
  const selection = targets ?? [...inventory.objects.values()].map(({ object }) => object);
  const priorReviews = new Set<string>();
  if (rule.semantics) for (const entry of evidence?.applicability.values() ?? []) {
    if (entry.ruleId === rule.id && entry.ruleVersion !== rule.version) priorReviews.add(objectId(entry.object));
  }
  const results = await Promise.all(selection.map(async (object): Promise<WindowAdmission> => {
    const key = objectId(object);
    const entry = inventory.objects.get(key);
    if (!entry) return { object, name: undefined, state: 'missing-data', reason: '当前模型找不到指定外窗。',
      blockedAt: 'object', blocker: 'missing-object', missingObject: true, blockers: [{ ...feasibilityBlocker('missing-data', 'missing-object'),
        reasonCode: 'target-window-not-found', file: `${object.scope}/window.csv`, fields: ['id'] }] };
    const { name, row } = entry;
    let applicability: Application | undefined;
    const admitted = (reason: string, windowProtection: BoundWindowProtection): WindowAdmission =>
      ({ object, name, state: 'ready', reason, windowProtection, applicability, blockers: [] });
    const pending = (blockedAt: WindowBinding, reason: string, blocker: Blocker, state: Exclude<FeasibilityState, 'ready' | 'not-applicable' | 'derivable'>,
      reasonCode: string, windowProtection: WindowProtection = criterion, fields = fieldsByBlocker[blocker], file = TOOL_EVIDENCE_PATH): WindowAdmission =>
      ({ object, name, windowProtection, applicability, blockedAt, blocker, state, reason,
        blockers: [{ ...feasibilityBlocker(state, blocker), reasonCode, file, fields }] });
    if (inventory.ambiguous.has(key)) return pending('object', '同一楼层外窗编号重复。', 'input-conflict', 'semantic-mismatch',
      'duplicate-object', criterion, ['id'], `${object.scope}/window.csv`);
    if (evidenceIssue) return pending('evidence-package', evidenceIssue.reason, 'invalid-evidence', evidenceIssue.stale ? 'stale-version' : 'semantic-mismatch',
      evidenceIssue.stale ? 'model-revision-mismatch' : 'invalid-evidence', criterion,
      evidenceIssue.stale ? ['modelRevision'] : undefined);
    const scopeKey = windowApplicabilityKey(object, rule);
    if (evidence?.duplicate.has(scopeKey)) return pending('applicability', '同一外窗的规则适用性记录重复。', 'input-conflict',
      'semantic-mismatch', 'duplicate-applicability', criterion, applicabilityFields);
    const decision = evidence?.applicability.get(scopeKey);
    if (!decision && priorReviews.has(key)) return pending('applicability', '已有适用性复核对应旧规则版本，请按当前规则重新确认。',
      'confirm-applicability', 'stale-version', 'stale-rule-applicability');
    if (!decision) return pending('applicability', '请确认窗的外窗属性及本条适用性。', 'confirm-applicability',
      'applicability-unconfirmed', 'missing-applicability');
    const level = levels.get(object.scope);
    let digest: Promise<string> | undefined;
    const current = async (stored: unknown) => stored === undefined ||
      (!!level && stored === await (digest ??= windowReviewFingerprint(level, row)));
    if (!await current(decision.windowReviewFingerprint))
      return pending('applicability', '外窗或楼层记录已变化，请重新复核适用性。', 'confirm-applicability', 'stale-version', 'stale-applicability');
    const kind = decision.windowKind;
    const windowKind = typeof kind === 'string' && Object.hasOwn(windowKinds, kind) ? kind as WindowKind : undefined;
    applicability = { decision: decision.decision, source: decision.source, windowKind };
    if (decision.decision === 'does-not-apply')
      return { object, name, state: 'not-applicable', reason: decision.source, windowProtection: criterion, applicability, blockers: [] };
    if (!windowKind)
      return pending('applicability', '请确认普通外窗、落地窗或飘窗类型。', 'confirm-window-sill', 'missing-data',
        'missing-window-kind', criterion, ['applicability.windowKind']);

    if (evidence?.duplicate.has(JSON.stringify([key, WINDOW_SILL_HEIGHT])))
      return pending('measurements', '同一外窗的窗台净高记录重复。', 'input-conflict', 'semantic-mismatch', 'duplicate-sill', criterion, sillFields);
    const datum = evidence?.facts.get(key)?.get(WINDOW_SILL_HEIGHT);
    const basis = windowSillBasis(windowKind);
    if (!datum?.confirmed || datum.value < 0 || !textPresent(datum.measurementGroup))
      return pending('measurements', '请补充带量测部位的已复核窗台净高。', 'confirm-window-sill', 'missing-data', 'missing-sill');
    if (!await current(datum.windowReviewFingerprint))
      return pending('measurements', '外窗或楼层记录已变化，请重新复核窗台净高。', 'confirm-window-sill', 'stale-version', 'stale-sill');
    if (datum.windowSillBasis === undefined)
      return pending('measurements', `窗台净高须从已复核的${sillBases[basis]}起算。`, 'confirm-window-sill', 'missing-data',
        'missing-sill-basis', criterion, ['measurements.windowSillBasis']);
    if (datum.windowSillBasis !== basis)
      return pending('measurements', `窗台净高须从已复核的${sillBases[basis]}起算。`, 'confirm-window-sill', 'semantic-mismatch',
        'wrong-sill-basis', criterion, ['measurements.windowSillBasis']);

    const sill: Sill = { valueM: windowSillMetres(datum.value, datum.unit),
      inputValue: datum.value, inputUnit: datum.unit, source: datum.source,
      kind: windowKind, basis, location: datum.measurementGroup };
    const triggered = sill.valueM < threshold;
    const details = { threshold, sill, triggered, applicabilitySource: decision.source };
    if (!triggered) return admitted('已绑定外窗适用性与窗台净高。', { ...details, triggered: false });
    if (guards.error) return pending('windowGuards', guards.error, 'confirm-window-guard', 'semantic-mismatch', 'invalid-guard', details);
    if (guards.repeated.has(key)) return pending('windowGuards', '同一外窗的防护确认记录重复。', 'input-conflict',
      'semantic-mismatch', 'duplicate-guard', details, guardFields);
    const guard = guards.records.get(key);
    if (!guard?.confirmed) return pending('windowGuards', '窗台净高低于限值，需复核该部位是否设有防护。', 'confirm-window-guard',
      'missing-data', 'missing-guard', details);
    if (!await current(guard.windowReviewFingerprint))
      return pending('windowGuards', '外窗或楼层记录已变化，请重新复核防护措施。', 'confirm-window-guard', 'stale-version', 'stale-guard', details);
    if (guard.location !== sill.location)
      return pending('windowGuards', '防护证据与窗台净高须绑定同一外窗部位。', 'input-conflict',
        'semantic-mismatch', 'guard-location-mismatch', details, guardFields);
    return admitted('已绑定外窗适用性、窗台净高及同部位防护证据。', { ...details, triggered: true, guard });
  }));
  if (targets) return results;
  const missing = inventory.missingIds.size
    ? { reason: `外窗表存在缺少编号的记录：${[...inventory.missingIds].join('、')}。`, blocker: 'input-conflict' as const }
    : !results.length ? { reason: '当前模型未导出可绑定的外窗。', blocker: 'missing-object' as const } : undefined;
  if (missing) {
    const state = inventory.missingIds.size ? 'semantic-mismatch' : 'missing-data';
    results.push({ name: undefined, blockedAt: 'object', blocker: missing.blocker, object: null, state, reason: missing.reason,
      blockers: [{ ...feasibilityBlocker(state, missing.blocker), file: '<楼层>/window.csv', fields: ['id'] }] });
  }
  return results;
}
