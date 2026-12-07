import { describe, expect, it } from 'vitest';
import { validateBoundPlan, validateExecutionPlan, type Plan, type ToolContract } from './execution-plan.js';
import { objectId } from './model-catalog.js';

const rule = { id: 'JT-11', version: 'reviewed-1', digest: 'reviewed-rule-digest', reviewed: true };
const object = { scope: 'lv-1', table: 'window', id: 'w-1' };
const contract: ToolContract = { id: 'conditional-requirement@2', targetTable: 'window',
  inputs: { height: { kind: 'evidence' }, guard: { kind: 'evidence', optional: true } }, output: 'window.protection-verdict' };
const node = { id: 'verdict-f1', object, tool: contract.id, inputs: { height: 'height-f1', guard: 'guard-f1' }, output: contract.output };
const plan: Plan = { version: 1, modelVersion: 'snapshot-1', rule, nodes: [node] };
const context = { rule, modelVersion: 'snapshot-1', contract,
  evidence: new Map(['height-f1', 'guard-f1', 'height-f2'].map(id => [id, { kind: 'evidence' }])),
  bindings: new Map([[objectId(object), { id: node.id, inputs: node.inputs }]]) };
const checkNode = (change: Partial<typeof node> | { inputs: Record<string, string> }) =>
  validateExecutionPlan({ ...plan, nodes: [{ ...node, ...change }] }, context);

describe('shared execution plan', () => {
  it('validates the trusted plan and rejects an unreviewed or changed rule and stale model', () => {
    expect(validateExecutionPlan(plan, context)).toEqual({ status: 'validated' });
    expect(validateExecutionPlan(plan, { ...context, rule: { ...rule, reviewed: false } })).toMatchObject({ gate: 'C3-01' });
    expect(validateExecutionPlan({ ...plan, rule: { ...rule, digest: 'changed-threshold' } }, context))
      .toMatchObject({ gate: 'C3-01', code: 'rule-mismatch' });
    expect(validateExecutionPlan({ ...plan, modelVersion: 'old' }, context)).toMatchObject({ gate: 'C3-02' });
  });

  it('rejects an old tool, malformed ports, another floor or substituted evidence', () => {
    expect(checkNode({ tool: 'conditional-requirement@1' })).toMatchObject({ gate: 'C3-03', node: node.id });
    expect(checkNode({ inputs: { invented: 'height-f1' } })).toMatchObject({ gate: 'C3-04' });
    expect(checkNode({ object: { ...object, scope: 'lv-2' } })).toMatchObject({ gate: 'C3-05' });
    expect(checkNode({ inputs: { ...node.inputs, height: 'height-f2' } }))
      .toMatchObject({ gate: 'C3-06', code: 'dependency-mismatch' });
    expect(checkNode({ inputs: { height: 'height-f1' } })).toMatchObject({ gate: 'C3-06', code: 'dependency-mismatch' });
    expect(validateExecutionPlan({ ...plan, nodes: [node, node] }, context)).toMatchObject({ gate: 'C3-06', code: 'duplicate-node' });
    expect(validateExecutionPlan({ ...plan, nodes: [] }, context)).toMatchObject({ gate: 'C3-06', code: 'missing-plan-node' });
  });
});

it('validates a two-tool plan and rejects cross-object outputs, wrong ports and cycles', () => {
  const comparison: ToolContract = { id: 'comparison@1', targetTable: 'window',
    inputs: { height: { kind: 'evidence' } }, output: 'height-m' };
  const protection: ToolContract = { ...contract, inputs: { height: { kind: 'height-m' } } };
  const upstream = { id: 'compare', object, tool: comparison.id, inputs: { height: 'height-f1' }, output: comparison.output };
  const downstream = { ...node, inputs: { height: upstream.id } };
  const contracts = new Map([comparison, protection].map(value => [value.id, value]));
  const verify = (nodes: Plan['nodes'], admitted = nodes) => validateBoundPlan({ ...plan, nodes }, {
    ...context, contracts, bindings: new Map(admitted.map(value => [value.id, value])),
  });
  expect(verify([downstream, upstream])).toEqual({ status: 'validated' });
  expect(verify([downstream, { ...upstream, object: { ...object, scope: 'lv-2' } }]))
    .toMatchObject({ gate: 'C3-05', code: 'cross-object-output' });
  expect(verify([{ ...downstream, inputs: { height: 'height-f1' } }, upstream]))
    .toMatchObject({ gate: 'C3-04' });
  expect(verify([upstream, downstream], [upstream])).toMatchObject({ gate: 'C3-05' });
  const relay = { ...protection, output: 'height-m' };
  const self = { ...downstream, output: relay.output, inputs: { height: downstream.id } };
  expect(validateBoundPlan({ ...plan, nodes: [self] }, { ...context,
    contracts: new Map([[relay.id, relay]]), bindings: new Map([[self.id, self]]) }))
    .toMatchObject({ gate: 'C3-06', code: 'invalid-plan-dependencies' });
});
