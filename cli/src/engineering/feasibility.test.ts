import { describe, expect, it } from 'vitest';
import { buildFeasibilityWorklist, feasibilityBlocker, permitsPlan, type FeasibilityAction, type FeasibilityFinding,
  type FeasibilityState } from './feasibility.js';

const routes = {
  ready: null, derivable: null, 'not-applicable': null, 'missing-data': 'supplement-evidence',
  'semantic-mismatch': 'review-input', 'applicability-unconfirmed': 'review-applicability',
  'clarification-required': 'review-rule', 'unsupported-tool': 'supply-tool', 'stale-version': 'refresh-binding',
} satisfies Record<FeasibilityState, FeasibilityAction | null>;

const object = { scope: 'lv-1', table: 'door', id: 'd-1' };

describe('feasibility worklist', () => {
  it('routes all nine states and emits actions only for stopped bindings', () => {
    const results = (Object.keys(routes) as FeasibilityState[]).map((state): FeasibilityFinding => ({
      state, ruleId: state, ruleVersion: 'one', object, phase: 'preflight', reason: state,
      blockers: routes[state] ? [feasibilityBlocker(state, 'diagnostic')] : [],
    }));
    const worklist = buildFeasibilityWorklist({ version: 1, modelVersion: 'example', results });
    expect(Object.values(worklist.states)).toEqual(Array(9).fill(1));
    expect(worklist.tasks.map(({ state, action }) => [state, action])).toEqual(Object.entries(routes).filter(([, action]) => action));
    expect(results.filter(({ state }) => permitsPlan(state)).map(row => row.state)).toEqual(['ready', 'derivable']);
    expect(worklist.tasks.map(task => task.blocker.code)).toEqual(Array(6).fill('diagnostic'));
  });

  it('keeps scoped identity, prioritizes specific blocker requirements, and avoids unrelated export hints', () => {
    const missing: FeasibilityFinding = { ruleId: 'rule', ruleVersion: '2', object, phase: 'preflight',
      state: 'missing-data', reason: 'missing width', blockers: [
        feasibilityBlocker('clarification-required', 'rule-clarification'),
        { ...feasibilityBlocker('missing-data', 'missing-width'), file: '<楼层>/door.csv', fields: ['width'] },
      ] };
    const results: FeasibilityFinding[] = [missing, { ...missing, object: { ...object, scope: 'lv-2' }, blockers: [] },
      { ...missing, object: null, phase: 'rule-binding', state: 'unsupported-tool', blockers: [] }];
    const hints = () => ({ files: ['<楼层>/geometry.geojson'], fields: ['other', 'other'] });
    const { tasks } = buildFeasibilityWorklist({ version: 1, modelVersion: 'example', results }, hints);
    expect(tasks).toMatchObject([
      { object, action: 'supplement-evidence', blocker: { code: 'missing-width' }, files: ['lv-1/door.csv'], fields: ['width'] },
      { object: { scope: 'lv-2', id: 'd-1' }, files: ['lv-2/geometry.geojson'], fields: ['other'] },
      { object: null, action: 'supply-tool', files: [], fields: [] },
    ]);
  });
});
