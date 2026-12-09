import { describe, expect, it } from 'vitest';
import { parseCsvText } from '../utils/csv-text.js';
import { parseProjectCapabilityContext, readProjectCapabilities } from './project-capabilities.js';
import { slabThicknessToolId, STRUCTURAL_THICKNESS } from './slab-thickness-rule.js';
import { TOOL_PROFILES, toolId } from './tool-recipes.js';

describe('PAL project capability summary', () => {
  const directId = toolId({ concept: STRUCTURAL_THICKNESS, operation: 'read', inputs: [STRUCTURAL_THICKNESS] });
  const { upper, lower } = TOOL_PROFILES[STRUCTURAL_THICKNESS].inputs;
  const object = (scope: string, id = 's1') => ({ scope, table: 'structure_slab', id });
  const fact = (scope: string, concept: string, value: number, measurementGroup = 'point-a', id?: string) =>
    ({ object: object(scope, id), concept, value, unit: 'mm', confirmed: true, source: 'Private source', measurementGroup });

  it('separates direct, paired, raw, conflicting and stale slab inputs without sharing evidence contents', async () => {
    const files = new Map([
      ['project_metadata.json', JSON.stringify({ engineering_revision: 'rev-local' })],
      ['global/level.csv', 'id\nlv-1\nlv-2'],
      ['lv-1/structure_slab.csv', 'id\ns1\ns2\ns3'],
      ['lv-2/structure_slab.csv', 'id\ns1'],
    ]);
    const doc = { version: 1, modelRevision: 'rev-local', applicability: [],
      measurements: [
        fact('lv-1', STRUCTURAL_THICKNESS, 120),
        fact('lv-2', upper, 110), fact('lv-2', lower, 0),
        fact('lv-1', upper, 110, 'point-a', 's3'), fact('lv-1', lower, 0, 'point-b', 's3'),
      ],
      observations: [{ object: object('lv-1', 's2'), modelFacts: {
        physicalSurfaces: { top: { faces: [{}] }, bottom: { faces: [{}] } },
      } }],
    };
    const read = () => readProjectCapabilities(async path => files.get(path) ?? null, text => parseCsvText(text).rows);
    const old = await read();
    expect(old.context).toMatchObject({ evidence: 'missing', coverage: { [directId]: { missingInputs: 4, reviewedInputs: 0 } } });
    files.set('engineering_evidence.json', JSON.stringify(doc));
    const current = await read();
    expect(current.inputDigest).not.toBe(old.inputDigest);
    expect(current.context.coverage[directId]).toEqual({
      objects: 4, reviewedInputs: 1, conflicts: 0, missingInputs: 3, observedSurfaces: 1,
    });
    expect(current.context.coverage[slabThicknessToolId]).toEqual({
      objects: 4, reviewedInputs: 1, conflicts: 1, missingInputs: 2, observedSurfaces: 1,
    });
    const forwarded = parseProjectCapabilityContext({ ...current.context, revision: 'rev-local' });
    expect(forwarded).toEqual(current.context);
    expect(JSON.stringify(forwarded)).not.toMatch(/lv-1|rev-local|Private source/);
    files.set('project_metadata.json', JSON.stringify({ engineering_revision: 'new-revision' }));
    expect((await read()).context).toMatchObject({ evidence: 'stale',
      coverage: { [slabThicknessToolId]: { reviewedInputs: 0, missingInputs: 4, observedSurfaces: 0 } } });
  });
});
