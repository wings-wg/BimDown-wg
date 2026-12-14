import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { diagnoseDoorFireProjectText } from './door-fire-preflight.js';
import { diagnoseDoorFireProject } from './project-catalog.js';
import { buildFeasibilityWorklist } from './feasibility.js';

const door = (scope: string) => ({ scope, table: 'door', id: 'd-1' });
const space = (scope: string) => ({ status: 'bound', object: { scope, table: 'space', id: 's-1' } });
const parameter = (value: string | boolean | null) => ({ status: value === null ? 'missing' : 'observed', value });
const evidence = (scope: string, ifc = false) => ({
  object: door(scope),
  ...(ifc ? { ifcSourceObjects: [{ expressId: 12 }] } : { revitUniqueId: 'door-source' }),
  modelFacts: {
    doorFireProtection: {
      fireRating: { source: 'rating parameter', instance: parameter('EI30'), type: parameter(' EI30 '), conflict: false },
      selfClosing: { source: 'self closing parameter', instance: parameter(false), type: null, conflict: false },
    },
    doorRoomRelation: ifc
      ? { source: 'IfcRelSpaceBoundary', adjacentSpaces: [space(scope)] }
      : { source: 'Revit FromRoom(Phase) and ToRoom(Phase)', phases: [
        { phaseRevitUniqueId: 'phase-1', from: space(scope), to: { status: 'no-room' } },
      ] },
  },
});
const source = (observations: unknown[], revision = 'model-1') => new Map([
  ['project_metadata.json', JSON.stringify({ engineering_revision: 'model-1' })],
  ['global/level.csv', 'id,name\nlv-1,F1\nlv-2,F2\n'],
  ['lv-1/door.csv', 'id\nd-1\n'], ['lv-2/door.csv', 'id\nd-1\n'],
  ['lv-1/space.csv', 'id\ns-1\n'], ['lv-2/space.csv', 'id\ns-1\n'],
  ['engineering_evidence.json', JSON.stringify({ version: 1, modelRevision: revision, measurements: [], applicability: [], observations })],
]);
const diagnose = (files: Map<string, string>) => diagnoseDoorFireProjectText(path => files.get(path));

describe('GG-12 fire door preflight', () => {
  it('preserves raw Revit and IFC observations, including false, and keeps applicability pending', async () => {
    const report = await diagnose(source([evidence('lv-1'), evidence('lv-2', true)]));
    expect(report.results.map(row => [row.object, row.state, row.blockers.map(blocker => blocker.code)])).toEqual([
      [door('lv-1'), 'applicability-unconfirmed', ['door-use-review-required']],
      [door('lv-2'), 'applicability-unconfirmed', ['door-use-review-required']],
    ]);
    expect(report.results[0].observation).toMatchObject({ index: 0, evidence: { modelFacts: {
      doorFireProtection: { selfClosing: { instance: { value: false } } },
    } } });
    expect(report.results[1].observation).toMatchObject({ index: 1, evidence: { ifcSourceObjects: [{ expressId: 12 }] } });
    expect(buildFeasibilityWorklist(report).tasks.map(task => task.action)).toEqual(['review-applicability', 'review-applicability']);
  });

  it('locates missing and conflicting properties and rejects bindings to ambiguous spaces', async () => {
    const sample = evidence('lv-1');
    sample.modelFacts.doorFireProtection.fireRating.type = parameter('EI60');
    sample.modelFacts.doorFireProtection.selfClosing.instance = parameter(null);
    const files = source([sample]);
    files.set('lv-1/space.csv', 'id\ns-1\ns-1\n');
    const report = await diagnose(files);
    expect(report.results[0]).toMatchObject({ object: door('lv-1'), state: 'semantic-mismatch' });
    expect(report.results[0].blockers.map(blocker => blocker.code)).toEqual([
      'fireRating-conflict', 'selfClosing-missing', 'door-space-unbound', 'door-use-review-required',
    ]);
    expect(report.results[1]).toMatchObject({ object: door('lv-2'), state: 'missing-data',
      blockers: [{ code: 'missing-observation' }] });
  });

  it('withholds stale and ambiguous observations and reports door rows without IDs', async () => {
    const old = await diagnose(source([evidence('lv-1')], 'old'));
    expect(old.results[0]).toMatchObject({ state: 'stale-version', blockers: [{ action: 'refresh-binding' }] });
    expect(old.results[0]).not.toHaveProperty('observation');
    const files = source([evidence('lv-1'), evidence('lv-1')]);
    files.set('lv-2/door.csv', 'id,name\nd-1,one\nd-1,two\n,missing\n');
    const report = await diagnose(files);
    expect(report.results.map(row => row.blockers[0].code)).toEqual(['duplicate-observation', 'duplicate-door', 'door-id-missing']);
  });

  it('shares the async reader with the browser and rejects a changed snapshot', async () => {
    const files = source([evidence('lv-1')]);
    expect(await diagnoseDoorFireProjectText(async path => files.get(path) ?? null)).toEqual(await diagnose(files));
    let reads = 0;
    await expect(diagnoseDoorFireProjectText(async path => {
      if (path === 'lv-1/door.csv' && ++reads === 2) return 'id\nd-2\n';
      return files.get(path) ?? null;
    })).rejects.toThrow('项目文件在读取防火门预检期间发生变化');
  });

  it('produces the same report for directory and ZIP', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bimdown-door-fire-'));
    try {
      const files = source([evidence('lv-1'), evidence('lv-2', true)]);
      const project = join(root, 'project');
      for (const [path, value] of files) {
        const target = join(project, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, value);
      }
      const archive = join(root, 'project.zip');
      writeFileSync(archive, zipSync(Object.fromEntries([...files].map(([path, value]) => [path, strToU8(value)]))));
      expect(await diagnoseDoorFireProject(project)).toEqual(await diagnoseDoorFireProject(archive));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
