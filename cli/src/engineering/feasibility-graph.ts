import { validateEvidenceGraph, type DependencyNode, type EvidenceGraph } from './evidence-graph.js';
import { feasibilityBlocker, permitsPlan, type FeasibilityFinding, type FeasibilityState } from './feasibility.js';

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

export interface ObjectFeasibilityEntry {
  /** Scoped object identifier (e.g. `lv-1/window/w-1`). */
  objectKey: string;
  root: string;
  graph: EvidenceGraph;
  finding: FeasibilityFinding;
}

export interface CrossObjectImpactItem {
  objectKey: string;
  /** Changed node IDs (either global or scoped `<objectKey>::<nodeId>`) that hit this object. */
  triggeredBy: string[];
  /** All nodes in this object's graph transitively impacted up to root. */
  impactedNodes: string[];
  /** Shortest dependency path from a changed node up to root (null if root itself is unreachable). */
  rootImpactPath: string[] | null;
}

/**
 * C2 cross-object change impact analysis: given per-object validated dependency graphs
 * and a list of changed/supplemented evidence node IDs (global node ID or `<objectKey>::<nodeId>`),
 * traces reverse dependency edges to identify exactly which objects and nodes require re-diagnosis.
 */
export function analyzeCrossObjectImpact(
  entries: readonly ObjectFeasibilityEntry[],
  changedNodeIds: readonly string[],
) {
  const globalChanged = new Set<string>();
  const scopedChanged = new Map<string, Set<string>>();
  for (const raw of changedNodeIds) {
    const sep = raw.indexOf('::');
    if (sep > 0) {
      const obj = raw.slice(0, sep);
      const nodeId = raw.slice(sep + 2);
      let set = scopedChanged.get(obj);
      if (!set) { set = new Set(); scopedChanged.set(obj, set); }
      set.add(nodeId);
    } else if (raw.trim()) {
      globalChanged.add(raw.trim());
    }
  }

  const impacted: CrossObjectImpactItem[] = [];
  const unaffectedObjectKeys: string[] = [];

  for (const entry of entries) {
    validateEvidenceGraph(entry.graph);
    const nodeIds = new Set(entry.graph.nodes.map(n => n.id));
    const dependents = new Map<string, string[]>();
    for (const node of entry.graph.nodes) {
      for (const dep of node.inputs) {
        const list = dependents.get(dep);
        if (list) list.push(node.id);
        else dependents.set(dep, [node.id]);
      }
    }

    const triggers: string[] = [];
    for (const id of globalChanged) if (nodeIds.has(id)) triggers.push(id);
    for (const id of scopedChanged.get(entry.objectKey) ?? []) {
      if (nodeIds.has(id) && !triggers.includes(id)) triggers.push(id);
    }

    if (!triggers.length) {
      unaffectedObjectKeys.push(entry.objectKey);
      continue;
    }

    const prev = new Map<string, string | null>();
    const queue: string[] = [];
    for (const t of triggers) {
      prev.set(t, null);
      queue.push(t);
    }
    for (const cur of queue) {
      for (const next of dependents.get(cur) ?? []) {
        if (prev.has(next)) continue;
        prev.set(next, cur);
        queue.push(next);
      }
    }

    let rootImpactPath: string[] | null = null;
    if (prev.has(entry.root)) {
      const path: string[] = [];
      for (let cur: string | null = entry.root; cur !== null; cur = prev.get(cur) ?? null) path.push(cur);
      rootImpactPath = path.reverse();
    }

    impacted.push({
      objectKey: entry.objectKey,
      triggeredBy: triggers,
      impactedNodes: [...prev.keys()],
      rootImpactPath,
    });
  }

  return {
    totalObjects: entries.length,
    impactedCount: impacted.length,
    unaffectedCount: unaffectedObjectKeys.length,
    impacted,
    unaffectedObjectKeys,
  };
}

export interface RediagnosisDelta {
  objectKey: string;
  triggeredBy: string[];
  beforeState: FeasibilityState;
  afterState: FeasibilityState;
  beforeBlockerCount: number;
  afterBlockerCount: number;
  transition: 'resolved' | 'newly-blocked' | 'state-changed' | 'unchanged';
}

/**
 * Re-diagnoses only the objects impacted by `changedNodeIds`, leaving unaffected objects untouched,
 * and reports which objects transitioned from blocked to executable (`resolved`) or became newly blocked.
 */
export async function rediagnoseAfterSupplement(
  beforeEntries: readonly ObjectFeasibilityEntry[],
  changedNodeIds: readonly string[],
  rediagnoseObject: (objectKey: string) => Promise<ObjectFeasibilityEntry> | ObjectFeasibilityEntry,
) {
  const impact = analyzeCrossObjectImpact(beforeEntries, changedNodeIds);
  const beforeByKey = new Map(beforeEntries.map(e => [e.objectKey, e]));
  const updatedEntries: ObjectFeasibilityEntry[] = [];
  const deltas: RediagnosisDelta[] = [];
  const impactedMap = new Map(impact.impacted.map(i => [i.objectKey, i]));

  for (const entry of beforeEntries) {
    const hit = impactedMap.get(entry.objectKey);
    if (!hit) {
      updatedEntries.push(entry);
      continue;
    }
    const after = await rediagnoseObject(entry.objectKey);
    validateEvidenceGraph(after.graph);
    updatedEntries.push(after);

    const beforeState = beforeByKey.get(entry.objectKey)!.finding.state;
    const afterState = after.finding.state;
    const wasBlocked = !permitsPlan(beforeState) && beforeState !== 'not-applicable';
    const isBlocked = !permitsPlan(afterState) && afterState !== 'not-applicable';

    const transition: RediagnosisDelta['transition'] =
      wasBlocked && !isBlocked ? 'resolved'
        : !wasBlocked && isBlocked ? 'newly-blocked'
          : beforeState !== afterState ? 'state-changed'
            : 'unchanged';

    deltas.push({
      objectKey: entry.objectKey,
      triggeredBy: hit.triggeredBy,
      beforeState,
      afterState,
      beforeBlockerCount: entry.finding.blockers.length,
      afterBlockerCount: after.finding.blockers.length,
      transition,
    });
  }

  return {
    impact,
    updatedEntries,
    deltas,
    resolvedObjects: deltas.filter(d => d.transition === 'resolved').map(d => d.objectKey),
    newlyBlockedObjects: deltas.filter(d => d.transition === 'newly-blocked').map(d => d.objectKey),
    stillBlockedObjects: deltas.filter(d => !permitsPlan(d.afterState) && d.afterState !== 'not-applicable').map(d => d.objectKey),
    skippedUnchangedCount: impact.unaffectedCount,
  };
}
