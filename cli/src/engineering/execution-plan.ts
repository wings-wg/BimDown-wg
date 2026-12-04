import type { EngineeringDatum } from './index.js';
import { objectId } from './model-catalog.js';

type ObjectRef = EngineeringDatum['object'];
export type PlanRule = { id: string; version: string; digest: string };
export type PlanNode = { id: string; object: ObjectRef; tool: string; inputs: Readonly<Record<string, string>>; output: string };
export type Plan = { version: 1; modelVersion: string; rule: PlanRule; nodes: readonly PlanNode[] };
export type ToolContract = {
  id: string;
  targetTable: string;
  inputs: Readonly<Record<string, { kind: string; optional?: boolean }>>;
  output: string;
};
type Binding = { id: string; inputs: PlanNode['inputs'] };
type Context = {
  rule: PlanRule & { reviewed: boolean };
  modelVersion: string;
  contract: ToolContract;
  evidence: ReadonlyMap<string, { kind: string }>;
  bindings: ReadonlyMap<string, Binding>;
};
type Gate = 'C3-01' | 'C3-02' | 'C3-03' | 'C3-04' | 'C3-05' | 'C3-06';
export type ValidationResult = { status: 'validated' } |
  { status: 'rejected'; gate: Gate; code: string; node?: string; object?: ObjectRef };

/** Validate against the current reviewed rule, registered tool and trusted C2 bindings. */
export function validateExecutionPlan(plan: Plan, { rule, modelVersion, contract, evidence, bindings }: Context): ValidationResult {
  function reject(gate: Gate, code: string, node?: PlanNode): ValidationResult {
    return { status: 'rejected', gate, code, ...(node && { node: node.id, object: node.object }) };
  }
  if (plan?.version !== 1 || !rule.reviewed || plan.rule?.id !== rule.id ||
      plan.rule.version !== rule.version || plan.rule.digest !== rule.digest) return reject('C3-01', 'rule-mismatch');
  if (plan.modelVersion !== modelVersion) return reject('C3-02', 'model-version-mismatch');
  if (!Array.isArray(plan.nodes)) return reject('C3-06', 'invalid-nodes');
  const seen = new Set<string>();
  for (const node of plan.nodes) {
    if (node?.tool !== contract.id) return reject('C3-03', 'unregistered-tool-version', node);
    if (!node.inputs || typeof node.inputs !== 'object' || Array.isArray(node.inputs) || node.output !== contract.output)
      return reject('C3-04', 'invalid-ports', node);
    const ports = Object.keys(node.inputs);
    if (ports.some(port => !Object.hasOwn(contract.inputs, port)) || Object.entries(contract.inputs).some(([port, input]) =>
      Object.hasOwn(node.inputs, port) ? evidence.get(node.inputs[port])?.kind !== input.kind : !input.optional))
      return reject('C3-04', 'invalid-input-type-or-reference', node);
    const key = node.object?.table === contract.targetTable ? objectId(node.object) : undefined;
    const binding = key && bindings.get(key);
    if (!binding) return reject('C3-05', 'object-not-admitted', node);
    if (seen.has(binding.id)) return reject('C3-06', 'duplicate-node', node);
    if (node.id !== binding.id || ports.length !== Object.keys(binding.inputs).length ||
        ports.some(port => node.inputs[port] !== binding.inputs[port])) return reject('C3-06', 'dependency-mismatch', node);
    seen.add(binding.id);
  }
  if (seen.size !== bindings.size) return reject('C3-06', 'missing-plan-node');
  return { status: 'validated' };
}
