import { executeRule, type EngineeringRule } from './index.js';
import { compareDecimalProducts, decimalParts } from './decimal.js';
import { fingerprint } from './fingerprint.js';
import { validateBoundPlan, type Plan, type PlanNode, type ToolContract } from './execution-plan.js';
import { validateExecutionOutputs, validateReportGraph, type ExecutionRecord } from './execution-validation.js';
import { validRef } from './reviewed-evidence.js';
import { executeToolRecipe, textPresent, TOOL_PROFILES, type ToolMeasurement } from './tool-recipes.js';
import { diagnoseDependencies, type DependencyIssue, type FeasibilityNode } from './feasibility-graph.js';
import type { FeasibilityFinding } from './feasibility.js';
import type { ObjectRef } from './model-catalog.js';
import { STRUCTURAL_THICKNESS, slabThicknessRecipe, slabThicknessToolId, validateSlabThicknessRuleVersion } from './slab-thickness-rule.js';

export { STRUCTURAL_THICKNESS } from './slab-thickness-rule.js';
const profile = TOOL_PROFILES[STRUCTURAL_THICKNESS];
const measure = { id: slabThicknessToolId, targetTable: profile.table, output: 'slab.structural-thickness-m',
  inputs: { upper: { kind: profile.inputs.upper }, lower: { kind: profile.inputs.lower } } } satisfies ToolContract;
const compare = { id: 'scalar-threshold@1', targetTable: profile.table, output: 'scalar.verdict',
  inputs: { thickness: { kind: measure.output }, rule: { kind: 'rule' } } } satisfies ToolContract;

export type SlabThicknessInput = {
  rule: EngineeringRule;
  modelVersion: string;
  object: ObjectRef;
  applicability: { ruleId: string; ruleVersion: string; applicability: string; confirmed: true; source: string };
  upper: ToolMeasurement;
  lower: ToolMeasurement;
};
type Thickness = { value: number; unit: 'm' };
type Verdict = Thickness & { status: 'pass' | 'fail' };

// Align the signed decimal elevations before rounding the reference result once.
function referenceThickness(upper: ToolMeasurement, lower: ToolMeasurement) {
  const top = decimalParts(upper.value);
  const bottom = decimalParts(lower.value);
  const upperExponent = top.exponent - (upper.unit === 'mm' ? 3 : 0);
  const lowerExponent = bottom.exponent - (lower.unit === 'mm' ? 3 : 0);
  const exponent = Math.min(upperExponent, lowerExponent);
  const units = top.coefficient * 10n ** BigInt(upperExponent - exponent) -
    bottom.coefficient * 10n ** BigInt(lowerExponent - exponent);
  return Number(`${units}e${exponent}`);
}

type SlabDiagnosisInput = Omit<SlabThicknessInput, 'upper' | 'lower' | 'applicability'> &
  Partial<Pick<SlabThicknessInput, 'upper' | 'lower' | 'applicability'>>;

function issue(state: DependencyIssue['state'], code: string, reason: string, ...fields: string[]): DependencyIssue {
  return { state, code, reason, fields };
}

function elevationIssue(port: 'upper' | 'lower', row?: ToolMeasurement) {
  const label = port === 'upper' ? '顶面' : '底面';
  if (!row || !Number.isFinite(row.value) || !textPresent(row.unit) || row.confirmed !== true || !textPresent(row.source))
    return issue('missing-data', 'incomplete-elevation', `缺少已确认的${label}高程、单位或来源。`, port);
  if (!['m', 'mm'].includes(row.unit))
    return issue('semantic-mismatch', 'elevation-unit', `${label}高程需要长度单位 m 或 mm。`, `${port}.unit`);
  if (!textPresent(row.measurementGroup))
    return issue('missing-data', 'missing-measurement-group', `${label}高程须标记同一测点和高程基准。`, `${port}.measurementGroup`);
}

function datumIssue(upper?: ToolMeasurement, lower?: ToolMeasurement) {
  if (textPresent(upper?.measurementGroup) && textPresent(lower?.measurementGroup) &&
      upper?.measurementGroup !== lower?.measurementGroup)
    return issue('semantic-mismatch', 'datum-conflict', '顶底量测须属于同一测点和高程基准。', 'upper.measurementGroup', 'lower.measurementGroup');
}

export function slabElevationIssue(upper?: ToolMeasurement, lower?: ToolMeasurement) {
  return (elevationIssue('upper', upper) ?? elevationIssue('lower', lower) ?? datumIssue(upper, lower))?.reason;
}

export async function diagnoseSlabThickness(input: SlabDiagnosisInput) {
  const { rule, modelVersion, object, applicability, upper, lower } = input;
  await validateSlabThicknessRuleVersion(rule);
  const ruleIssue = !rule.reviewed ? issue('clarification-required', 'candidate-rule', '结构层厚度规则待审核。', 'rule.reviewed')
    : rule.concept !== STRUCTURAL_THICKNESS || rule.unit !== 'm'
      ? issue('semantic-mismatch', 'rule-concept', '需要米制结构层厚度规则。', 'rule.concept', 'rule.unit') : undefined;
  const scopeIssue = !textPresent(modelVersion) || !validRef(object) || object.table !== profile.table
    ? issue('missing-data', 'slab-binding', '需提供模型版本及带作用域的楼板引用。', 'modelVersion', 'object') : undefined;
  const stale = applicability?.ruleId === rule.id && textPresent(applicability.ruleVersion) && applicability.ruleVersion !== rule.version;
  const reviewIssue = stale ? issue('stale-version', 'stale-applicability', '逐板适用性属于旧规则版本。', 'applicability.ruleVersion')
    : applicability?.confirmed !== true || applicability.ruleId !== rule.id || applicability.ruleVersion !== rule.version ||
      applicability.applicability !== rule.applicability || !textPresent(applicability.source)
      ? issue('applicability-unconfirmed', 'review-applicability', '需复核本板适用范围及来源。', 'applicability') : undefined;
  const nodes: FeasibilityNode[] = [
    { id: 'rule', kind: 'rule', inputs: ['object', 'applicability', STRUCTURAL_THICKNESS], issue: ruleIssue },
    { id: 'object', kind: 'evidence', inputs: [], issue: scopeIssue },
    { id: 'applicability', kind: 'evidence', inputs: [], issue: reviewIssue },
    { id: STRUCTURAL_THICKNESS, kind: 'concept', inputs: [measure.id] },
    { id: measure.id, kind: 'tool', inputs: ['upper', 'lower'], issue: datumIssue(upper, lower) },
    { id: 'upper', kind: 'evidence', inputs: [], issue: elevationIssue('upper', upper) },
    { id: 'lower', kind: 'evidence', inputs: [], issue: elevationIssue('lower', lower) },
  ];
  const dependencies = diagnoseDependencies(modelVersion, nodes, 'rule');
  const first = dependencies.blockers[0];
  const finding = { ruleId: rule.id, ruleVersion: rule.version, object: object ?? null, phase: 'preflight',
    state: first?.state ?? 'derivable', reason: first?.reason ?? '可由已登记的顶底高程差工具派生厚度。',
    blockers: dependencies.blockers } satisfies FeasibilityFinding;
  return { ...dependencies, finding };
}

export async function runSlabThicknessPlan(input: SlabThicknessInput) {
  const { rule, modelVersion, object, applicability, upper, lower } = input;
  const diagnosis = await diagnoseSlabThickness(input);
  const pending = (reason: string): { status: 'indeterminate'; reason: string; execution?: never } =>
    ({ status: 'indeterminate', reason });
  if (diagnosis.blockers.length) return pending(diagnosis.finding.reason);

  const measureNode = { id: 'thickness', object, tool: measure.id, output: measure.output, inputs: { upper: 'top', lower: 'bottom' } };
  const compareNode = { id: 'verdict', object, tool: compare.id, output: compare.output, inputs: { thickness: measureNode.id, rule: 'rule' } };
  const nodes: PlanNode[] = [measureNode, compareNode];
  const evidence = [{ id: 'top', kind: profile.inputs.upper, object, record: upper, inputs: [] },
    { id: 'bottom', kind: profile.inputs.lower, object, record: lower, inputs: [] },
    { id: 'rule', kind: 'rule', rule, inputs: [] },
    { id: 'applicability', kind: 'applicability', object, record: applicability, inputs: ['rule'] }];
  const binding = { id: rule.id, version: rule.version, digest: await fingerprint(rule) };
  const plan: Plan = { version: 1, modelVersion, rule: binding, nodes };
  const validation = validateBoundPlan(plan, { rule: { ...binding, reviewed: rule.reviewed }, modelVersion,
    contracts: new Map<string, ToolContract>([[measure.id, measure], [compare.id, compare]]),
    evidence: new Map(evidence.map(row => [row.id, row])), bindings: new Map(nodes.map(node => [node.id, node])) });
  if (validation.status !== 'validated') return { ...pending('楼板厚度执行计划被拒绝。'), plan, validation };

  const measured = executeToolRecipe(slabThicknessRecipe, new Map([[profile.inputs.upper, upper], [profile.inputs.lower, lower]]));
  const intermediate: ExecutionRecord<Thickness> = measured.value === undefined
    ? { node: measureNode.id, object, status: 'failed', reason: measured.reason }
    : { node: measureNode.id, object, status: 'completed', value: { value: measured.value, unit: measured.unit } };
  const expected = referenceThickness(upper, lower);
  const verifyThickness = (value: unknown) => {
    const result = value as Thickness | null;
    if (result?.unit !== 'm') return 'thickness-unit-mismatch';
    if (!Number.isFinite(result.value) || result.value <= 0 || result.value !== expected) return 'thickness-value-mismatch';
  };
  const first = { id: measureNode.id, object, dependencies: [], verify: verifyThickness };
  const gate = validateExecutionOutputs([first], [intermediate]);
  const records: ExecutionRecord<Verdict>[] = [];
  if (gate.every(check => check.status === 'validated') && intermediate.status === 'completed') {
    const { value, unit } = intermediate.value;
    const result = executeRule(rule, { concept: STRUCTURAL_THICKNESS, value, unit,
      object, modelVersion, confirmed: true, source: `${upper.source}；${lower.source}` });
    if (result.status === 'indeterminate') records.push({ node: compareNode.id, object, status: 'failed', reason: result.diagnostic.reason });
    else records.push({ node: compareNode.id, object, status: 'completed', value: { value, unit, status: result.status } });
  }
  const checks = validateExecutionOutputs([first, { id: compareNode.id, object, dependencies: [measureNode.id], verify: value => {
    const result = value as Verdict;
    const numericIssue = verifyThickness(result);
    if (numericIssue) return numericIssue;
    const comparison = compareDecimalProducts(expected, 1, rule.threshold, 1);
    const pass = rule.operator === '>=' ? comparison >= 0n : comparison <= 0n;
    if (result.status !== (pass ? 'pass' : 'fail')) return 'thickness-verdict-mismatch';
  } }], [intermediate, ...records]);
  const verified = checks.every(check => check.status === 'validated') && records[0]?.status === 'completed' ? records[0].value : undefined;
  const status = verified?.status ?? 'indeterminate';
  const terminal = { id: compareNode.id, inputs: [measureNode.id, 'rule', 'applicability'], status };
  const reportNodes = [{ ...terminal, record: records[0] }];
  const evidenceGraph = { version: 1 as const, modelVersion, nodes: [...evidence,
    { id: measureNode.id, inputs: ['top', 'bottom'], record: intermediate }, ...reportNodes] };
  const reportCheck = validateReportGraph(evidenceGraph, modelVersion, [terminal], reportNodes);
  const execution = { plan, validation, intermediate: [intermediate], records, checks: [...checks, reportCheck], evidenceGraph };
  if (!verified || reportCheck.status !== 'validated')
    return { ...pending(measured.reason ?? '结构层厚度执行后核验未通过。'), execution };
  return { status: verified.status, value: verified.value, unit: verified.unit, execution };
}
