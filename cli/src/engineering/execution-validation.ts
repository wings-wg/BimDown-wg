import { validateEvidenceGraph, type EvidenceGraph } from './evidence-graph.js';
import { objectId, type ObjectRef } from './model-catalog.js';

export type ExecutionRecord<Value = unknown> = {
  node: string;
  object: ObjectRef;
} & ({ status: 'completed'; value: Value } | { status: 'failed'; reason: string });

export type ExecutionPostValidation = { gate: 'C3-07' | 'C3-08'; status: 'validated' } | {
  gate: 'C3-07' | 'C3-08';
  status: 'execution-failed' | 'verification-failed';
  code: string;
  node?: string;
  object?: ObjectRef;
  reason?: string;
};

type OutputContract = {
  id: string;
  object: ObjectRef;
  /** Other execution nodes whose outputs must validate before this output can be adopted. */
  dependencies: readonly string[];
  verify: (value: unknown) => string | undefined;
};

/** Check the entire output inventory before adopting any result. Verify in dependency order. */
export function validateExecutionOutputs(contracts: readonly OutputContract[], records: readonly ExecutionRecord[]): ExecutionPostValidation[] {
  const verified = new Map<string, boolean>();
  const outcomes: ExecutionPostValidation[] = [];
  const reject = (code: string, node?: string, object?: ObjectRef): ExecutionPostValidation =>
    ({ gate: 'C3-07', status: 'verification-failed', code, node, object });
  try {
    validateEvidenceGraph({ version: 1, modelVersion: '', nodes: contracts.map(({ id, dependencies }) => ({ id, inputs: dependencies })) });
  } catch (error) {
    return [{ gate: 'C3-07', status: 'verification-failed', code: 'invalid-output-dependencies', reason: String(error) }];
  }
  const expected = new Map(contracts.map(contract => [contract.id, contract]));
  const seen = new Map<string, ExecutionRecord>();
  for (const record of records) {
    const contract = expected.get(record.node);
    if (!contract) return [reject('unexpected-output', record.node, record.object)];
    if (seen.has(record.node)) return [reject('duplicate-output', record.node, contract.object)];
    seen.set(record.node, record);
  }
  const downstream = new Map<string, OutputContract[]>();
  const remaining = new Map<string, number>();
  const ready = contracts.filter(contract => !contract.dependencies.length);
  for (const contract of contracts) {
    remaining.set(contract.id, contract.dependencies.length);
    for (const dependency of contract.dependencies) {
      const consumers = downstream.get(dependency) ?? [];
      consumers.push(contract);
      downstream.set(dependency, consumers);
    }
  }
  for (const contract of ready) {
    const { id, object, dependencies } = contract;
    const record = seen.get(id);
    let issue: ExecutionPostValidation | undefined;
    if (dependencies.some(dependency => !verified.get(dependency))) issue = reject('dependency-output-unverified', id, object);
    else if (!record) issue = reject('missing-output', id, object);
    else if (!record.object || objectId(record.object) !== objectId(object)) issue = reject('output-object-mismatch', id, object);
    else if (record.status === 'failed')
      issue = { gate: 'C3-07', status: 'execution-failed', code: 'tool-execution-failed', node: id, object, reason: record.reason };
    else {
      try {
        const code = contract.verify(record.value);
        if (code) issue = reject(code, id, object);
      } catch (error) {
        issue = { gate: 'C3-07', status: 'verification-failed', code: 'output-verifier-error', node: id, object, reason: String(error) };
      }
    }
    verified.set(id, !issue);
    if (issue) outcomes.push(issue);
    for (const consumer of downstream.get(id) ?? []) {
      const count = remaining.get(consumer.id)! - 1;
      remaining.set(consumer.id, count);
      if (!count) ready.push(consumer);
    }
  }
  return outcomes.length ? outcomes : [{ gate: 'C3-07', status: 'validated' }];
}

export function validateReportGraph(graph: EvidenceGraph, modelVersion: string,
  expected: readonly { id: string; status: string; inputs: readonly string[] }[],
  results: readonly { id: string; status: string; inputs: readonly string[] }[]): ExecutionPostValidation {
  const reject = (code: string, node?: string): ExecutionPostValidation =>
    ({ gate: 'C3-08', status: 'verification-failed', code, node });
  if (graph.modelVersion !== modelVersion) return reject('report-model-version-mismatch');
  try { validateEvidenceGraph(graph); }
  catch (error) { return { gate: 'C3-08', status: 'verification-failed', code: 'invalid-report-graph', reason: String(error) }; }
  const indexed = new Map(results.map(row => [row.id, row]));
  const graphNodes = new Set(graph.nodes.map(row => row.id));
  if (expected.length !== results.length || indexed.size !== results.length || new Set(expected.map(row => row.id)).size !== expected.length)
    return reject('report-result-inventory-mismatch');
  for (const row of expected) {
    const actual = indexed.get(row.id);
    if (!actual || !graphNodes.has(row.id) || actual.status !== row.status ||
        actual.inputs.length !== row.inputs.length || row.inputs.some(input => !actual.inputs.includes(input)))
      return reject('report-result-binding-mismatch', row.id);
  }
  return { gate: 'C3-08', status: 'validated' };
}

export function validateReplayDigest(expected: { modelVersion?: string; digest: string },
  actual: { modelVersion?: string; digest: string }): ExecutionPostValidation {
  if (expected.modelVersion !== actual.modelVersion)
    return { gate: 'C3-08', status: 'verification-failed', code: 'replay-model-version-mismatch' };
  if (expected.digest !== actual.digest)
    return { gate: 'C3-08', status: 'verification-failed', code: 'replay-report-digest-mismatch' };
  return { gate: 'C3-08', status: 'validated' };
}
