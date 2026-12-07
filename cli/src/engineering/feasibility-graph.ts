import { validateEvidenceGraph, type DependencyNode } from './evidence-graph.js';
import { feasibilityBlocker, type FeasibilityState } from './feasibility.js';

export interface DependencyIssue {
  state: Exclude<FeasibilityState, 'ready' | 'derivable' | 'not-applicable'>;
  code: string;
  reason: string;
  fields: string[];
  file?: string;
}

export interface FeasibilityNode extends DependencyNode {
  kind: 'rule' | 'concept' | 'evidence' | 'tool';
  issue?: DependencyIssue;
}

/** Inspect an object-local contract and return one shortest binding path to each blocker. */
export function diagnoseDependencies(modelVersion: string, nodes: FeasibilityNode[], root: string) {
  const graph = { version: 1 as const, modelVersion, nodes };
  validateEvidenceGraph(graph);
  const index = new Map(nodes.map(node => [node.id, node]));
  if (!index.has(root)) throw new Error(`诊断根节点不存在：${root}`);
  const parents = new Map<string, string | null>([[root, null]]);
  const queue = [root];
  const blockers = [];
  for (const id of queue) {
    const node = index.get(id)!;
    if (node.issue) {
      const { state, code, reason, fields, file } = node.issue;
      const path = [];
      for (let current: string | null = id; current !== null; current = parents.get(current)!) path.push(current);
      blockers.push({ ...feasibilityBlocker(state, code), state, reason, fields, ...(file && { file }), node: id, path: path.reverse() });
    }
    for (const input of node.inputs) {
      if (parents.has(input)) continue;
      parents.set(input, id);
      queue.push(input);
    }
  }
  return { graph, root, blockers };
}
