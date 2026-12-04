import { describe, expect, it } from 'vitest';
import { validateEvidenceGraph, type DependencyNode } from './evidence-graph.js';

const check = (nodes: DependencyNode[]) => validateEvidenceGraph({ version: 1, modelVersion: 'fixture', nodes });

describe('evidence dependencies', () => {
  it('accepts unordered acyclic dependencies and shared inputs', () => {
    expect(() => check([
      { id: 'result', inputs: ['rule', 'measurement'] },
      { id: 'measurement', inputs: ['rule'] },
      { id: 'rule', inputs: [] },
    ])).not.toThrow();
  });

  it('rejects missing nodes, duplicate identities and cyclic chains', () => {
    expect(() => check([{ id: 'result', inputs: ['missing'] }])).toThrow('result 缺少依赖 missing');
    expect(() => check([{ id: 'rule', inputs: [] }, { id: 'rule', inputs: [] }])).toThrow('重复节点');
    expect(() => check([{ id: 'rule', inputs: [] }, { id: 'result', inputs: ['rule', 'rule'] }])).toThrow('重复依赖');
    expect(() => check([{ id: 'result', inputs: ['first'] }, { id: 'first', inputs: ['second'] },
      { id: 'second', inputs: ['first'] }])).toThrow('循环：first → second → first');
  });
});
