export type DependencyNode = { id: string; inputs: readonly string[] };

export type EvidenceGraph<Node extends DependencyNode = DependencyNode> = {
  version: 1;
  modelVersion: string;
  nodes: readonly Node[];
};

/** Check references and cycles without assuming nodes arrive in dependency order. */
export function validateEvidenceGraph(graph: EvidenceGraph): void {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  if (nodes.size !== graph.nodes.length) {
    const seen = new Set<string>();
    for (const { id } of graph.nodes) {
      if (seen.has(id)) throw new Error(`证据依赖图包含重复节点：${id}。`);
      seen.add(id);
    }
  }
  const remaining = new Map<string, number>();
  const downstream = new Map<string, string[]>();
  const ready: string[] = [];
  for (const node of graph.nodes) {
    const inputs = new Set(node.inputs);
    if (inputs.size !== node.inputs.length) throw new Error(`证据节点 ${node.id} 包含重复依赖。`);
    remaining.set(node.id, inputs.size);
    if (!inputs.size) ready.push(node.id);
    for (const input of inputs) {
      if (!nodes.has(input)) throw new Error(`证据节点 ${node.id} 缺少依赖 ${input}。`);
      const consumers = downstream.get(input);
      if (consumers) consumers.push(node.id);
      else downstream.set(input, [node.id]);
    }
  }
  for (const id of ready) {
    for (const consumer of downstream.get(id) ?? []) {
      const count = remaining.get(consumer)! - 1;
      remaining.set(consumer, count);
      if (count === 0) ready.push(consumer);
    }
  }
  if (ready.length !== nodes.size) {
    let current = graph.nodes.find(node => remaining.get(node.id)! > 0)!;
    const seen = new Map<string, number>();
    while (!seen.has(current.id)) {
      seen.set(current.id, seen.size);
      current = nodes.get(current.inputs.find(input => remaining.get(input)! > 0)!)!;
    }
    const cycle = [...seen.keys()].slice(seen.get(current.id)!);
    throw new Error(`证据依赖图存在循环：${[...cycle, current.id].join(' → ')}。`);
  }
}
