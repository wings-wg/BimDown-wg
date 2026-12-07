import { describe, expect, it } from 'vitest';
import { validateExecutionOutputs, validateReplayDigest, validateReportGraph, type ExecutionRecord } from './execution-validation.js';
import { verifyWindowOutput } from './window-sill-protection.js';

const object = { scope: 'lv-1', table: 'window', id: 'w-1' };
const verify = (value: unknown) => value === 0.9 ? undefined : 'invalid-height';
const input = { id: 'measurement', object, dependencies: [], verify };
const dependent = { id: 'comparison', object, dependencies: [input.id], verify };
const record = (node: string, value = 0.9): ExecutionRecord => ({ node, object, status: 'completed', value });

describe('post-execution validation', () => {
  it('validates dependent outputs in graph order and withholds dependent adoption after a failure', () => {
    expect(validateExecutionOutputs([dependent, input], [record(dependent.id), record(input.id)]))
      .toEqual([{ gate: 'C3-07', status: 'validated' }]);
    const failed = { node: input.id, object, status: 'failed', reason: 'fixture tool error' } as const;
    expect(validateExecutionOutputs([dependent, input], [record(dependent.id), failed])).toMatchObject([
      { gate: 'C3-07', status: 'execution-failed', node: input.id, object },
      { gate: 'C3-07', status: 'verification-failed', node: dependent.id, code: 'dependency-output-unverified' },
    ]);
    expect(validateExecutionOutputs([input], [record(input.id, Infinity)])).toMatchObject([{ code: 'invalid-height' }]);
    expect(validateExecutionOutputs([input], [])).toMatchObject([{ code: 'missing-output' }]);
    expect(validateExecutionOutputs([input], [record(input.id), record(input.id)])).toMatchObject([{ code: 'duplicate-output' }]);
    expect(validateExecutionOutputs([{ ...input, dependencies: [dependent.id] }, dependent], []))
      .toMatchObject([{ code: 'invalid-output-dependencies' }]);
  });

  it('independently checks window conversion, the strict boundary and a valid engineering failure', () => {
    const sill = { valueM: 0.9, inputValue: 900, inputUnit: 'mm', kind: 'ordinary', basis: 'finished-floor',
      location: 'A', source: 'fixture' } as const;
    const equal = { sill, threshold: 0.9, triggered: false } as const;
    expect(verifyWindowOutput(equal, 0.9, { heightM: 0.9, triggered: false, status: 'pass' })).toBeUndefined();
    expect(verifyWindowOutput(equal, 0.9, { heightM: 900, triggered: false, status: 'pass' })).toBe('window-height-mismatch');
    expect(verifyWindowOutput(equal, 0.9, { heightM: 0.9, triggered: true, status: 'pass' })).toBe('window-trigger-mismatch');
    const low = { ...equal, triggered: true, sill: { ...sill, inputValue: 850, valueM: 0.85 },
      guard: { object, provided: false, confirmed: true, location: 'A', source: 'fixture' } } as const;
    expect(verifyWindowOutput(low, 0.9, { heightM: 0.85, triggered: true, status: 'fail' })).toBeUndefined();
    expect(verifyWindowOutput(low, 0.9, { heightM: 0.85, triggered: true, status: 'pass' })).toBe('window-verdict-mismatch');
    expect(verifyWindowOutput({ ...low, guard: { ...low.guard, location: 'B' } }, 0.9,
      { heightM: 0.85, triggered: true, status: 'fail' })).toBe('window-guard-binding-mismatch');
  });

  it('detects report omissions, broken references, incorrect statuses and replay differences', () => {
    const result = { id: 'result', status: 'fail', inputs: ['admission'] };
    const graph = { version: 1 as const, modelVersion: 'model-a', nodes: [{ id: 'admission', inputs: [] }, result] };
    expect(validateReportGraph(graph, 'model-a', [result], [result])).toEqual({ gate: 'C3-08', status: 'validated' });
    expect(validateReportGraph(graph, 'model-b', [result], [result])).toMatchObject({ code: 'report-model-version-mismatch' });
    expect(validateReportGraph(graph, 'model-a', [result], [])).toMatchObject({ code: 'report-result-inventory-mismatch' });
    expect(validateReportGraph(graph, 'model-a', [result], [{ ...result, status: 'pass' }])).toMatchObject({ code: 'report-result-binding-mismatch' });
    expect(validateReportGraph({ ...graph, nodes: [result] }, 'model-a', [result], [result])).toMatchObject({ code: 'invalid-report-graph' });
    expect(validateReplayDigest({ digest: 'before' }, { digest: 'after' })).toMatchObject({ code: 'replay-report-digest-mismatch' });
  });
});
