import { expect, it } from 'vitest';
import { routeCandidates, solveRoute, type Network } from './routes.js';
import { executePlan, referencePlan, verifiedReferencePlan } from './pal-tools.js';
import { projectMessages, scoreProjectResponse } from './project-reward.js';
import { buildPreferencePairs } from './preference.js';
import { buildCandidateTrace } from './package.js';

const graph: Network = {
  rooms: ['E1', 'E2', 'E3'],
  doors: ['E4', 'E5', 'E6'],
  edges: [
    { door: 'E4', rooms: ['E1', 'E2'] },
    { door: 'E5', rooms: ['E2', 'E1'] },
    { door: 'E6', rooms: ['E2', 'E3'] },
  ],
};

it('counts door hops, preserves parallel edges and includes isolated rooms after removal', () => {
  const q = { graph, start: 'E1', end: 'E3' };
  expect(solveRoute('door-distance', q).answer).toBe(2);
  for (const door of graph.doors) {
    const bridge = door === 'E6';
    expect(solveRoute('mandatory-door', { ...q, door }).answer).toBe(bridge ? '是' : '否');
    expect(solveRoute('door-reachable', { ...q, door }).answer).toBe(bridge ? '否' : '是');
    expect(solveRoute('room-components', { graph, door }).answer).toBe(bridge ? 2 : 1);
  }
  const isolated = { ...graph, rooms: [...graph.rooms, 'E7'] };
  expect(solveRoute('room-components', { graph: isolated, door: 'E6' }).answer).toBe(3);
  expect(() => solveRoute('mandatory-door', { ...q, graph: isolated, door: 'E6', end: 'E7' })).toThrow('no-original-path');
});

it('rejects missing or ambiguous edges and a foreign endpoint', () => {
  const plan = [{ tool: 'door_distance@1', inputs: { graph: '/graph', start: '/start', end: '/end' } }];
  for (const edges of [graph.edges.slice(1), [graph.edges[0], graph.edges[0], graph.edges[2]],
    [...graph.edges.slice(1), { door: 'E4', rooms: ['E1', 'E9'] }]]) {
    expect(executePlan({ graph: { ...graph, edges }, start: 'E1', end: 'E2' }, plan))
      .toMatchObject({ status: 'rejected', gate: 'C3-04' });
  }
});

it('cross-checks reference labels, scores preferences and rejects a lucky wrong-door answer', () => {
  const rows = routeCandidates(graph, 0);
  for (const row of rows) {
    expect(verifiedReferencePlan(row).execution.status).toBe('executed');
    expect(buildPreferencePairs(row, buildCandidateTrace(row))).toHaveLength(2);
    expect(projectMessages(row, 'pal-qra')[0].content).toContain('door_distance@1');
  }
  const item = rows.find(r => r.kind === 'door-reachable')!;
  const plan = referencePlan(item);
  const score = () => scoreProjectResponse(item, JSON.stringify({ plan, rationale: '复算' }), 'pal-qra');
  expect(score().correct).toBe(true);
  Object.assign(plan[0].inputs, { start: '/end', end: '/start' });
  expect(score().correct).toBe(true);
  plan[0].inputs.door = '/graph/doors/1';
  expect(executePlan(item.evidence, plan)).toMatchObject({ result: item.answer });
  expect(score()).toMatchObject({ correct: false, execution: { code: 'route-query-mismatch' } });
});
