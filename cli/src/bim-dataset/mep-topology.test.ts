import { expect, it } from 'vitest';
import { mepTopology } from './mep-topology.js';
import { verifiedReferencePlan } from './pal-tools.js';
import { buildCandidateTrace } from './package.js';
import type { Candidate, GraphNode } from './project.js';

function port(id: number, owner: string, remote: number) {
  return { id, kind: 'End', domain: 'DomainHvac', classification: 'SupplyAir', direction: 'In',
    system: { status: 'observed', uid: 'private-system', typeUid: 'private-type' },
    connection: { status: 'connected', peers: [{ owner, port: remote }] } };
}

function network(change = '') {
  let next = 4;
  const aliases = new Map<string, string>();
  const topology = mepTopology(() => 'E' + next++, uid => {
    if (!aliases.has(uid)) aliases.set(uid, 'E' + next++);
    return aliases.get(uid)!;
  });
  const left: any = port(1, 'junction', 1);
  const right = port(1, 'junction', 2);
  if (change === 'open') left.connection = { status: 'open' };
  if (change === 'outside') left.connection.peers[0].owner = 'unknown';
  if (change === 'self') left.connection.peers[0].owner = 'left';
  if (change === 'logical') left.kind = 'Logical';
  if (change === 'domain') left.domain = 'DomainPiping';
  if (change === 'conflict') left.system.typeUid = 'private-other';
  if (change === 'unknown') left.system = { status: 'extraction-failed' };
  if (change === 'leak') left.classification = 'private-data';
  if (change === 'empty') left.connection.peers = [];
  for (const [uid, object, ports] of [
    ['left', 'E1', change === 'duplicate' ? [left, left] : [left]],
    ['junction', 'E2', [port(1, 'left', 1), port(2, 'right', 1)]],
    ['right', 'E3', [right]],
  ] as const) topology.observe({ revitUniqueId: uid, object: { table: object === 'E2' ? 'mep_node' : 'duct' },
    mep: { status: 'observed', excluded: 0, ports } }, object);
  const graph: GraphNode[] = [], candidates: Candidate[] = [];
  return { summary: topology.project(graph, candidates), graph, candidates };
}

it('projects reciprocal pairs and a same-system two-edge example with local port identifiers', () => {
  const result = network();
  expect(result.summary).toMatchObject({ ports: 4, pairs: 2, paths: 1, systems: 1 });
  for (const c of result.candidates) {
    verifiedReferencePlan(c);
    expect(JSON.stringify(buildCandidateTrace(c))).not.toContain('undefined');
  }
  const path = result.candidates.find(c => (c.evidence as any).nodes?.length === 4)!;
  expect(path.answer).toBe('E3');
  (path.evidence as any).nodes[1].edges.portSystem = 'E900';
  expect(() => verifiedReferencePlan(path)).toThrow();
  expect(JSON.stringify(network('leak'))).not.toContain('private-');
});
it.each(['self', 'logical', 'domain', 'conflict', 'empty', 'duplicate'])('rejects %s', change => {
  expect(() => network(change)).toThrow();
});
it('distinguishes open, missing peers, one-sided links and missing system evidence', () => {
  expect(network('open').summary).toMatchObject({ pairs: 1, open: 1, asymmetric: 1, paths: 0 });
  expect(network('outside').summary).toMatchObject({ outside: 1, open: 0, paths: 0 });
  expect(network('unknown').summary).toMatchObject({ pairs: 2, failedSystems: 1, paths: 0 });
});
