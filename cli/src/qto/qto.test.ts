import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateEvidenceGraph } from '../engineering/evidence-graph.js';
import {
  buildQtoSnapshotFromFiles,
  compareQtoStudies,
  compileQtoClauseCandidate,
  createQtoReplayBundle,
  diagnoseQto,
  diffQtoReports,
  formatQtoDiffMarkdown,
  formatQtoReportCsv,
  formatQtoReportMarkdown,
  loadQtoModelSnapshot,
  mergeReviewedClauseIntoRuleSet,
  replayQtoBundle,
  replayQtoStudy,
  runQto,
  runQtoStudy,
  unionAreaRects2D,
  validateQtoRuleSet,
  type QtoModelSnapshot,
  type QtoRuleSet,
  type QtoStudyManifest,
} from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const sampleModelDir = resolve(repoRoot, 'sample_data/qto-example/model');
const sampleRulesPath = resolve(repoRoot, 'sample_data/qto-example/qto-rules.json');

function baseRuleSet(): QtoRuleSet {
  return JSON.parse(readFileSync(sampleRulesPath, 'utf8')) as QtoRuleSet;
}

describe('QTO / BOQ Phase 1', () => {
  it('binds global bodies, explicit opening deductions on both sides and physical accessories', () => {
    const files = new Map([
      ['project_metadata.json', JSON.stringify({ engineering_revision: 'r1', units: 'm' })],
      ['global/level.csv', 'id,elevation\nL1,0\nL2,3'],
      ['global/wall.csv', 'id,type_id,base_level_id,top_level_id,length\nw,t,L1,L2,5'],
      ['global/wall_type.csv', 'id,thickness\nt,0.2'],
      ['L1/space.csv', 'id,name\na,A\nb,B'],
      ['L1/space.geojson', JSON.stringify({ features: ['a','b'].map(id => ({ properties: { id },
        geometry: { type: 'Polygon', coordinates: [[[0,0],[4,0],[4,3],[0,3],[0,0]]] } })) })],
      ['L1/door.csv', 'id,host_id,width,height\nd,w,1,2.2'],
      ['L1/mep_node.csv', 'id,kind,system_type\nv,valve,WS\nj,,WS'],
    ]);
    const roomRefs = ['a','b'].map(id => ({ scope: 'L1', table: 'space', id }));
    const observations = [
      { object: { scope: 'global', table: 'wall', id: 'w' }, qto: { function: 'exterior', zone: 'A',
        volume: { value: 2.5, unit: 'm3', source: 'HOST_VOLUME_COMPUTED' } } },
      ...roomRefs.map(object => ({ object, qto: { wallFinish: 'F', finishHeightM: 2.7,
        finishHeightSource: 'plan', openingInventory: '1' } })),
      { object: { scope: 'L1', table: 'door', id: 'd' }, qto: { deductionWidthM: 0.9, deductionHeightM: 2,
        deductionSource: 'D1', adjacentSpaces: roomRefs.map(object => ({ object, status: 'bound' })) } },
      { object: { scope: 'L1', table: 'mep_node', id: 'v' }, qto: { connection: 'flange', system: 'WS' } },
      { object: { scope: 'L1', table: 'mep_node', id: 'j' }, qto: { synthetic: true } },
    ];
    const load = (revision: string) => {
      files.set('engineering_evidence.json', JSON.stringify({ version: 1, modelRevision: revision, observations }));
      return buildQtoSnapshotFromFiles(files, 'fixture');
    };
    expect(() => load('old')).toThrow('版本');
    const snapshot = load('r1');
    expect(snapshot.openings[0].hostRef).toBe('global/wall/w');
    const rules = baseRuleSet();
    rules.rules = [
      { ruleId: 'w', boqCode: 'W', boqName: 'Wall', exclusiveGroup: 'body', targetTables: ['wall'],
        match: { functionIn: ['exterior'], zoneIn: ['A'] }, formulaId: 'wall.net-volume', outputUnit: 'm3', quantityKind: 'volume' },
      { ruleId: 'f', boqCode: 'F', boqName: 'Finish', exclusiveGroup: 'finish', targetTables: ['space'],
        match: { finishIn: ['F'] }, formulaId: 'space.wall-finish-area', outputUnit: 'm2', quantityKind: 'area' },
      { ruleId: 'v', boqCode: 'V', boqName: 'Valve', exclusiveGroup: 'accessory', targetTables: ['mep_node'],
        match: { connectionIn: ['flange'] }, formulaId: 'mep.unit-count', outputUnit: 'count', quantityKind: 'count' },
    ];
    const report = runQto(snapshot, rules);
    expect(report.status).toBe('success');
    expect(report.byLevelSummary.L1).toHaveLength(3);
    expect(report.feasibility.results.find(f => f.ruleId === 'w')?.comparison?.reviewRequired).toBe(true);
    expect(report.elementTraces.find(t => t.ruleId === 'w')).toMatchObject({ netValue: 3, difference: 0.5, reviewRequired: true });
    expect(report.elementTraces.filter(t => t.ruleId === 'v')).toHaveLength(1);
    const finishes = report.elementTraces.filter(t => t.ruleId === 'f');
    expect(finishes).toHaveLength(2);
    for (const trace of finishes) {
      expect(trace.netValue).toBeCloseTo(36);
      expect(trace.deductions[0].openingRef).toBe('L1/door/d');
    }
    rules.rules[0].formulaId = 'model.net-volume';
    expect(runQto(snapshot, rules).elementTraces.find(t => t.ruleId === 'w')?.netValue).toBe(2.5);
    observations.splice(3, 1);
    expect(runQto(load('r1'), rules).status).toBe('input-incomplete');
  });

  it('validates rule set schema and rejects invalid unit/formula combinations or duplicate ruleIds', () => {
    const valid = validateQtoRuleSet(baseRuleSet());
    expect(valid.ruleSetId).toBe('synthetic-qto-phase1');

    const badUnit = baseRuleSet();
    badUnit.rules[0].outputUnit = 'm2';
    expect(() => validateQtoRuleSet(badUnit)).toThrow(/does not support outputUnit/);

    const dupId = baseRuleSet();
    dupId.rules[1].ruleId = dupId.rules[0].ruleId;
    expect(() => validateQtoRuleSet(dupId)).toThrow(/Duplicate QTO ruleId/);
  });

  it('runs end-to-end on synthetic multi-level BIMDown model with exact hand-calculated quantities and conservation', () => {
    const snapshot = loadQtoModelSnapshot(sampleModelDir);
    const rules = baseRuleSet();
    const report = runQto(snapshot, rules);

    expect(report.status).toBe('success');
    expect(report.feasibility.canExecuteAll).toBe(true);
    expect(report.conservation.passed).toBe(true);
    expect(report.conservation.elementCoverage).toEqual({
      totalInScope: 7,
      countedElements: 7,
      excludedElements: 0,
      blockedElements: 0,
      passed: true,
    });
    expect(() => validateEvidenceGraph(report.evidenceGraph)).not.toThrow();

    const byCode = new Map(report.boqSummary.map(l => [l.boqCode, l]));
    // Masonry wall: lv-1 (18-2)*0.2=3.2 + lv-2 (12-2)*0.2=2.0 = 5.2 m3 (0.30 m2 window NOT deducted)
    expect(byCode.get('010401001')?.grossTotal).toBeCloseTo(6.0, 6);
    expect(byCode.get('010401001')?.deductedTotal).toBeCloseTo(0.8, 6);
    expect(byCode.get('010401001')?.netTotal).toBeCloseTo(5.2, 6);

    // Concrete wall: 5*3*0.25 = 3.75 m3
    expect(byCode.get('010504001')?.netTotal).toBeCloseTo(3.75, 6);

    // Concrete slabs: lv-1 (50-2-1)*0.12=5.64 + lv-2 (50-1)*0.12=5.88 = 11.52 m3
    expect(byCode.get('010505001')?.grossTotal).toBeCloseTo(12.0, 6);
    expect(byCode.get('010505001')?.deductedTotal).toBeCloseTo(0.48, 6);
    expect(byCode.get('010505001')?.netTotal).toBeCloseTo(11.52, 6);

    // Column: 0.5*0.5*3 = 0.75 m3; Beam: 0.3*0.6*4.5 (cut_length) = 0.81 m3
    expect(byCode.get('010502001')?.netTotal).toBeCloseTo(0.75, 6);
    expect(byCode.get('010503001')?.netTotal).toBeCloseTo(0.81, 6);

    // Door count: 2 (scoped lv-1/door/D-01 and lv-2/door/D-01)
    expect(byCode.get('010801001')?.netTotal).toBe(2);

    // Small window (0.30 m2) must be audited as applied=false on lv-1/wall/W-01
    const lv1Wall = report.elementTraces.find(t => t.elementRef === 'lv-1/wall/W-01');
    expect(lv1Wall?.deductions).toHaveLength(2);
    const smallWin = lv1Wall?.deductions.find(d => d.openingRef === 'lv-1/window/WN-SMALL');
    expect(smallWin?.applied).toBe(false);
    expect(smallWin?.rawAreaM2).toBeCloseTo(0.3, 6);
    expect(smallWin?.deductedValue).toBe(0);

    // Formatters produce non-empty output
    expect(formatQtoReportMarkdown(report)).toContain('010401001');
    expect(formatQtoReportCsv(report)).toContain('010505001');
  });

  it('produces identical net volumes for equivalent m and mm models', () => {
    const rules = baseRuleSet();
    const makeWallSnapshot = (unit: 'm' | 'mm', scale: number): QtoModelSnapshot => ({
      modelVersion: 'unit-test-1',
      modelDigest: 'digest',
      projectUnit: unit,
      elements: [
        {
          ref: 'lv-1/wall/W-1',
          scope: 'lv-1',
          table: 'wall',
          id: 'W-1',
          material: 'brick',
          length: { value: 6 * scale, unit, provenance: 'observed', sourceRef: 'test' },
          height: { value: 3 * scale, unit, provenance: 'observed', sourceRef: 'test' },
          thickness: { value: 0.2 * scale, unit, provenance: 'observed', sourceRef: 'test' },
        },
      ],
      openings: [
        {
          ref: 'lv-1/opening/OP-1',
          scope: 'lv-1',
          table: 'opening',
          id: 'OP-1',
          hostRef: 'lv-1/wall/W-1',
          kind: 'wall-opening',
          shape: 'rect',
          position: { value: 3 * scale, unit, provenance: 'observed', sourceRef: 'test' },
          baseOffset: { value: 1 * scale, unit, provenance: 'observed', sourceRef: 'test' },
          width: { value: 1 * scale, unit, provenance: 'observed', sourceRef: 'test' },
          height: { value: 1.5 * scale, unit, provenance: 'observed', sourceRef: 'test' },
        },
      ],
    });

    const mReport = runQto(makeWallSnapshot('m', 1), rules);
    const mmReport = runQto(makeWallSnapshot('mm', 1000), rules);
    expect(mReport.status).toBe('success');
    expect(mmReport.status).toBe('success');
    expect(mReport.boqSummary[0].netTotal).toBeCloseTo(3.3, 6);
    expect(mmReport.boqSummary[0].netTotal).toBeCloseTo(mReport.boqSummary[0].netTotal, 6);
  });

  it('handles overlapping wall openings under reject vs merge-union policies and preserves conservation', () => {
    // Two 2m x 2m openings overlapping by 1m x 2m -> raw sum 8 m2, union 6 m2, overlapAdj 2 m2
    expect(
      unionAreaRects2D([
        { ref: 'a', x0: 1, x1: 3, z0: 0, z1: 2 },
        { ref: 'b', x0: 2, x1: 4, z0: 0, z1: 2 },
      ]),
    ).toBeCloseTo(6, 6);

    const snapshot: QtoModelSnapshot = {
      modelVersion: 'overlap-1',
      modelDigest: 'digest',
      projectUnit: 'm',
      elements: [
        {
          ref: 'lv-1/wall/W-1',
          scope: 'lv-1',
          table: 'wall',
          id: 'W-1',
          material: 'brick',
          length: { value: 6, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          height: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          thickness: { value: 0.2, unit: 'm', provenance: 'observed', sourceRef: 'test' },
        },
      ],
      openings: [
        {
          ref: 'lv-1/opening/O-1',
          scope: 'lv-1',
          table: 'opening',
          id: 'O-1',
          hostRef: 'lv-1/wall/W-1',
          kind: 'wall-opening',
          shape: 'rect',
          position: { value: 2, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          baseOffset: { value: 0, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          width: { value: 2, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          height: { value: 2, unit: 'm', provenance: 'observed', sourceRef: 'test' },
        },
        {
          ref: 'lv-1/opening/O-2',
          scope: 'lv-1',
          table: 'opening',
          id: 'O-2',
          hostRef: 'lv-1/wall/W-1',
          kind: 'wall-opening',
          shape: 'rect',
          position: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          baseOffset: { value: 0, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          width: { value: 2, unit: 'm', provenance: 'observed', sourceRef: 'test' },
          height: { value: 2, unit: 'm', provenance: 'observed', sourceRef: 'test' },
        },
      ],
    };

    // Under reject policy -> blocked in C2
    const rejectRules = baseRuleSet();
    const rejectReport = runQto(snapshot, rejectRules);
    expect(rejectReport.status).toBe('input-incomplete');
    expect(rejectReport.feasibility.results.some(r => r.code === 'qto.overlapping-openings')).toBe(true);

    // Under merge-union policy -> succeeds with exact union deduction (18 - 6) * 0.2 = 2.4 m3
    const mergeRules = baseRuleSet();
    mergeRules.rules[0].deductionPolicy!.overlapStrategy = 'merge-union';
    const mergeReport = runQto(snapshot, mergeRules);
    expect(mergeReport.status).toBe('success');
    expect(mergeReport.conservation.passed).toBe(true);
    expect(mergeReport.elementTraces[0].overlapAdjustment).toBeCloseTo(0.4, 6);
    expect(mergeReport.elementTraces[0].netValue).toBeCloseTo(2.4, 6);
  });

  it('blocks missing thickness, missing material_grade, unhosted openings, draft rules, and unmapped elements without silent zero substitution', () => {
    const snapshot: QtoModelSnapshot = {
      modelVersion: 'diag-1',
      modelDigest: 'digest',
      projectUnit: 'm',
      elements: [
        {
          // Missing thickness
          ref: 'lv-1/wall/W-NO-THICK',
          scope: 'lv-1',
          table: 'wall',
          id: 'W-NO-THICK',
          material: 'brick',
          length: { value: 5, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 't' },
        },
        {
          // Missing material_grade required by concrete-wall-vol
          ref: 'lv-1/structure_wall/SW-NO-GRADE',
          scope: 'lv-1',
          table: 'structure_wall',
          id: 'SW-NO-GRADE',
          material: 'concrete',
          length: { value: 5, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 't' },
          thickness: { value: 0.25, unit: 'm', provenance: 'observed', sourceRef: 't' },
        },
        {
          // Unmapped material -> qto.unmapped-element
          ref: 'lv-1/wall/W-GLASS',
          scope: 'lv-1',
          table: 'wall',
          id: 'W-GLASS',
          material: 'glass',
          length: { value: 4, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 't' },
          thickness: { value: 0.05, unit: 'm', provenance: 'observed', sourceRef: 't' },
        },
        {
          // Valid wall to verify allowPartial behavior
          ref: 'lv-1/wall/W-OK',
          scope: 'lv-1',
          table: 'wall',
          id: 'W-OK',
          material: 'brick',
          length: { value: 4, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 't' },
          thickness: { value: 0.2, unit: 'm', provenance: 'observed', sourceRef: 't' },
        },
      ],
      openings: [
        {
          ref: 'lv-1/door/D-ORPHAN',
          scope: 'lv-1',
          table: 'door',
          id: 'D-ORPHAN',
          rawHostId: 'W-MISSING',
          kind: 'wall-opening',
          width: { value: 1, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 2, unit: 'm', provenance: 'observed', sourceRef: 't' },
        },
      ],
    };

    const rules = baseRuleSet();
    const diag = diagnoseQto(snapshot, rules);
    expect(diag.canExecuteAll).toBe(false);
    const codes = new Set(diag.results.map(r => r.code));
    expect(codes.has('qto.missing-dimension')).toBe(true);
    expect(codes.has('qto.missing-material-grade')).toBe(true);
    expect(codes.has('qto.unmapped-element')).toBe(true);
    expect(codes.has('qto.unhosted-opening')).toBe(true);

    // Strict mode: produces no element traces and returns input-incomplete
    const strictReport = runQto(snapshot, rules);
    expect(strictReport.status).toBe('input-incomplete');
    expect(strictReport.elementTraces).toHaveLength(0);
    expect(strictReport.conservation.passed).toBe(true);

    // Partial mode: computes W-OK (2.4 m3) while still marking report input-incomplete and conservation passed
    const partialReport = runQto(snapshot, rules, { allowPartial: true });
    expect(partialReport.status).toBe('input-incomplete');
    expect(partialReport.conservation.passed).toBe(true);
    expect(partialReport.conservation.elementCoverage.countedElements).toBe(1);
    expect(partialReport.conservation.elementCoverage.blockedElements).toBe(3);
    expect(partialReport.elementTraces.find(t => t.elementRef === 'lv-1/wall/W-OK')?.netValue).toBeCloseTo(2.4, 6);

    // Draft rule set: blocked even with allowPartial: true
    const draftRules = baseRuleSet();
    draftRules.reviewStatus = 'draft';
    const draftReport = runQto(snapshot, draftRules, { allowPartial: true });
    expect(draftReport.status).toBe('input-incomplete');
    expect(draftReport.elementTraces).toHaveLength(0);
    expect(draftReport.feasibility.results.some(r => r.code === 'qto.rule-unreviewed')).toBe(true);
  });

  it('blocks out-of-bounds wall openings and top_attach_id walls', () => {
    const snapshot: QtoModelSnapshot = {
      modelVersion: 'bounds-1',
      modelDigest: 'digest',
      projectUnit: 'm',
      elements: [
        {
          ref: 'lv-1/wall/W-1',
          scope: 'lv-1',
          table: 'wall',
          id: 'W-1',
          material: 'brick',
          length: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 't' },
          thickness: { value: 0.2, unit: 'm', provenance: 'observed', sourceRef: 't' },
        },
        {
          ref: 'lv-1/wall/W-ATTACH',
          scope: 'lv-1',
          table: 'wall',
          id: 'W-ATTACH',
          material: 'brick',
          length: { value: 4, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 3, unit: 'm', provenance: 'observed', sourceRef: 't' },
          thickness: { value: 0.2, unit: 'm', provenance: 'observed', sourceRef: 't' },
          topAttachId: 'ROOF-1',
        },
      ],
      openings: [
        {
          ref: 'lv-1/opening/O-BIG',
          scope: 'lv-1',
          table: 'opening',
          id: 'O-BIG',
          hostRef: 'lv-1/wall/W-1',
          kind: 'wall-opening',
          position: { value: 2.8, unit: 'm', provenance: 'observed', sourceRef: 't' },
          baseOffset: { value: 0, unit: 'm', provenance: 'observed', sourceRef: 't' },
          width: { value: 1.0, unit: 'm', provenance: 'observed', sourceRef: 't' },
          height: { value: 2.0, unit: 'm', provenance: 'observed', sourceRef: 't' },
        },
      ],
    };
    const diag = diagnoseQto(snapshot, baseRuleSet());
    expect(diag.results.some(r => r.code === 'qto.opening-exceeds-host')).toBe(true);
    expect(diag.results.some(r => r.code === 'qto.top-attach-unsupported')).toBe(true);
  });

  it('computes room finish quantities (floor, ceiling, skirting, wall finish) and blocks redundant rooms or missing finish height', () => {
    const rules: QtoRuleSet = {
      schemaVersion: 'qto-rule-set/v1',
      ruleSetId: 'synthetic-finish-v1',
      version: '1.0.0',
      reviewStatus: 'reviewed',
      conventionName: 'synthetic-room-finishes',
      source: { document: 'Synthetic Finish Demo', edition: '2026', clauses: ['FIN-01'] },
      rules: [
        {
          ruleId: 'room-floor-tile',
          boqCode: '011102001',
          boqName: 'Floor Tile',
          exclusiveGroup: 'floor-finish',
          targetTables: ['space'],
          match: { namePattern: 'Living|Bedroom' },
          quantityKind: 'area',
          outputUnit: 'm2',
          formulaId: 'space.floor-area',
        },
        {
          ruleId: 'room-skirting',
          boqCode: '011105001',
          boqName: 'Skirting Board',
          exclusiveGroup: 'skirting',
          targetTables: ['space'],
          match: { namePattern: 'Living|Bedroom' },
          quantityKind: 'length',
          outputUnit: 'm',
          formulaId: 'space.skirting-length',
        },
        {
          ruleId: 'room-wall-paint',
          boqCode: '011201001',
          boqName: 'Interior Wall Paint',
          exclusiveGroup: 'wall-finish',
          targetTables: ['space'],
          match: { namePattern: 'Living|Bedroom' },
          quantityKind: 'area',
          outputUnit: 'm2',
          formulaId: 'space.wall-finish-area',
        },
      ],
    };

    // 5m x 4m room => area 20 m2, perimeter 18 m, skirting deduct 1m => 17 m, finish height 2.8m, wall opening deduct 4 m2 => 18*2.8 - 4 = 46.4 m2
    const snapshot: QtoModelSnapshot = {
      modelVersion: 'finish-1',
      modelDigest: 'd-fin-1',
      projectUnit: 'm',
      elements: [
        {
          ref: 'lv-1/space/RM-101',
          scope: 'lv-1',
          table: 'space',
          id: 'RM-101',
          name: 'Living Room',
          height: { value: 2.8, unit: 'm', provenance: 'confirmed', sourceRef: 'finish-schedule' },
          skirtingDeductLength: { value: 1.0, unit: 'm', provenance: 'confirmed', sourceRef: 'door-schedule' },
          openingDeductAreaM2: { value: 4.0, unit: 'm2', provenance: 'confirmed', sourceRef: 'door-win-schedule' },
          polygon: {
            outer: [[0, 0], [5, 0], [5, 4], [0, 4], [0, 0]],
            provenance: 'derived',
            sourceRef: 'lv-1/space.geojson#RM-101',
          },
        },
      ],
      openings: [],
    };

    const report = runQto(snapshot, rules);
    expect(report.status).toBe('success');
    expect(report.conservation.passed).toBe(true);
    expect(() => validateEvidenceGraph(report.evidenceGraph)).not.toThrow();
    const byCode = new Map(report.boqSummary.map(l => [l.boqCode, l]));
    expect(byCode.get('011102001')?.netTotal).toBeCloseTo(20, 6);
    expect(byCode.get('011105001')?.netTotal).toBeCloseTo(17, 6);
    expect(byCode.get('011201001')?.netTotal).toBeCloseTo(46.4, 6);

    // Redundant room must be blocked in C2
    const redundantSnap: QtoModelSnapshot = {
      ...snapshot,
      elements: [{ ...snapshot.elements[0], ref: 'lv-1/space/RM-DUP', id: 'RM-DUP', redundant: true }],
    };
    const redDiag = diagnoseQto(redundantSnap, rules);
    expect(redDiag.canExecuteAll).toBe(false);
    expect(redDiag.results.some(r => r.code === 'qto.redundant-room')).toBe(true);
  });

  it('computes MEP pipe DN-tiered lengths, duct surface area, insulation volume, and equipment counts', () => {
    const mepRules: QtoRuleSet = {
      schemaVersion: 'qto-rule-set/v1',
      ruleSetId: 'synthetic-mep-v1',
      version: '1.0.0',
      reviewStatus: 'reviewed',
      conventionName: 'synthetic-mep-qto',
      source: { document: 'Synthetic MEP Demo', edition: '2026', clauses: ['MEP-01'] },
      rules: [
        {
          ruleId: 'pipe-dn50',
          boqCode: '031001001',
          boqName: 'Galvanized Steel Pipe <= DN50',
          exclusiveGroup: 'mep-run',
          targetTables: ['pipe'],
          match: { materialIn: ['galvanized_steel'], sizeXMaxM: 0.05 },
          quantityKind: 'length',
          outputUnit: 'm',
          formulaId: 'mep.run-length',
        },
        {
          ruleId: 'pipe-dn100',
          boqCode: '031001002',
          boqName: 'Galvanized Steel Pipe DN50-DN100',
          exclusiveGroup: 'mep-run',
          targetTables: ['pipe'],
          match: { materialIn: ['galvanized_steel'], sizeXMinM: 0.051, sizeXMaxM: 0.1 },
          quantityKind: 'length',
          outputUnit: 'm',
          formulaId: 'mep.run-length',
        },
        {
          ruleId: 'duct-sheet-area',
          boqCode: '030702001',
          boqName: 'Rectangular Sheet-Metal Duct',
          exclusiveGroup: 'mep-surface',
          targetTables: ['duct'],
          quantityKind: 'area',
          outputUnit: 'm2',
          formulaId: 'mep.duct-surface-area',
        },
        {
          ruleId: 'duct-insulation',
          boqCode: '031208001',
          boqName: 'Duct Thermal Insulation',
          exclusiveGroup: 'mep-insulation',
          targetTables: ['duct'],
          quantityKind: 'volume',
          outputUnit: 'm3',
          formulaId: 'mep.insulation-volume',
        },
        {
          ruleId: 'fcu-count',
          boqCode: '030701001',
          boqName: 'Fan Coil Unit (FCU)',
          exclusiveGroup: 'mep-unit',
          targetTables: ['equipment'],
          match: { subTypeIn: ['fcu'] },
          quantityKind: 'count',
          outputUnit: 'count',
          formulaId: 'mep.unit-count',
        },
      ],
    };

    const snapshot: QtoModelSnapshot = {
      modelVersion: 'mep-1',
      modelDigest: 'd-mep-1',
      projectUnit: 'm',
      elements: [
        {
          ref: 'lv-1/pipe/P-1',
          scope: 'lv-1',
          table: 'pipe',
          id: 'P-1',
          material: 'galvanized_steel',
          sizeX: { value: 0.05, unit: 'm', provenance: 'observed', sourceRef: 'p' },
          length: { value: 12.5, unit: 'm', provenance: 'derived', sourceRef: 'p' },
        },
        {
          ref: 'lv-1/pipe/P-2',
          scope: 'lv-1',
          table: 'pipe',
          id: 'P-2',
          material: 'galvanized_steel',
          sizeX: { value: 0.08, unit: 'm', provenance: 'observed', sourceRef: 'p' },
          length: { value: 8.0, unit: 'm', provenance: 'derived', sourceRef: 'p' },
        },
        {
          // 0.6m x 0.4m rect duct, length 10m, insulation 0.05m
          // surface area = 2*(0.6+0.4)*10 = 20 m2
          // insulation vol = 2*(0.6+0.4+0.1)*0.05*10 = 1.1 m3
          ref: 'lv-1/duct/DU-1',
          scope: 'lv-1',
          table: 'duct',
          id: 'DU-1',
          sectionShape: 'rect',
          sizeX: { value: 0.6, unit: 'm', provenance: 'observed', sourceRef: 'd' },
          sizeY: { value: 0.4, unit: 'm', provenance: 'observed', sourceRef: 'd' },
          length: { value: 10, unit: 'm', provenance: 'derived', sourceRef: 'd' },
          insulationThickness: { value: 0.05, unit: 'm', provenance: 'observed', sourceRef: 'd' },
        },
        {
          ref: 'lv-1/equipment/EQ-1',
          scope: 'lv-1',
          table: 'equipment',
          id: 'EQ-1',
          subType: 'fcu',
        },
      ],
      openings: [],
    };

    const report = runQto(snapshot, mepRules);
    expect(report.status).toBe('success');
    expect(report.conservation.passed).toBe(true);
    const byCode = new Map(report.boqSummary.map(l => [l.boqCode, l]));
    expect(byCode.get('031001001')?.netTotal).toBeCloseTo(12.5, 6);
    expect(byCode.get('031001002')?.netTotal).toBeCloseTo(8.0, 6);
    expect(byCode.get('030702001')?.netTotal).toBeCloseTo(20.0, 6);
    expect(byCode.get('031208001')?.netTotal).toBeCloseTo(1.1, 6);
    expect(byCode.get('030701001')?.netTotal).toBe(1);
  });

  it('diffs two QTO reports across rule conventions (0.3 m2 vs 0.2 m2 threshold) and formats Markdown', () => {
    const snapshot = loadQtoModelSnapshot(sampleModelDir);
    const rules03 = baseRuleSet();
    const rules02 = baseRuleSet();
    rules02.version = '1.1.0';
    rules02.conventionName = 'synthetic-boq-demo-0.2m2-threshold';
    rules02.rules[0].deductionPolicy!.minSingleOpeningAreaM2 = 0.2;

    const baseReport = runQto(snapshot, rules03);
    const candReport = runQto(snapshot, rules02);
    const diff = diffQtoReports(baseReport, candReport);

    expect(diff.mode).toBe('rule-convention');
    expect(diff.summary.boqChanged).toBe(1);
    const wallDiff = diff.boqDiffs.find(d => d.boqCode === '010401001');
    // Under 0.2 m2 threshold, the 0.30 m2 window is now deducted: -0.30 * 0.20 = -0.06 m3
    expect(wallDiff?.deltaNet).toBeCloseTo(-0.06, 6);
    expect(formatQtoDiffMarkdown(diff)).toContain('rule-convention');
  });

  it('creates and verifies offline replay bundles and detects tampering', () => {
    const snapshot = loadQtoModelSnapshot(sampleModelDir);
    const rules = baseRuleSet();
    const bundle = createQtoReplayBundle(snapshot, rules);

    // Untouched bundle verifies offline
    const ok = replayQtoBundle(bundle);
    expect(ok.status).toBe('verified');
    expect(ok.matched).toBe(true);
    expect(ok.mismatches).toHaveLength(0);

    // Tampering with snapshot dimension is rejected
    const tamperedSnap = structuredClone(bundle);
    tamperedSnap.snapshot.elements[0].length!.value = 999;
    const snapRes = replayQtoBundle(tamperedSnap);
    expect(snapRes.status).toBe('tampered');
    expect(snapRes.matched).toBe(false);
    expect(snapRes.mismatches.some(m => m.includes('Snapshot digest mismatch'))).toBe(true);

    // Tampering with stored BOQ netTotal is rejected
    const tamperedReport = structuredClone(bundle);
    tamperedReport.report.boqSummary[0].netTotal += 10;
    const repRes = replayQtoBundle(tamperedReport);
    expect(repRes.status).toBe('tampered');
    expect(repRes.matched).toBe(false);
    expect(repRes.mismatches.some(m => m.includes('Stored report digest mismatch'))).toBe(true);
  });

  it('compiles Chinese QTO clauses into C1 candidate rules, flags ambiguities, and merges after review', () => {
    const slabRes = compileQtoClauseCandidate(
      'C30 现浇混凝土楼板按净体积计算，扣除大于 0.3 平方米的板洞并重叠合并',
    );
    expect(slabRes.status).toBe('candidate');
    expect(slabRes.ambiguities).toHaveLength(0);
    expect(slabRes.candidate?.formulaId).toBe('slab.net-volume');
    expect(slabRes.candidate?.match?.materialGradeIn).toEqual(['C30']);
    expect(slabRes.candidate?.deductionPolicy?.minSingleOpeningAreaM2).toBe(0.3);
    expect(slabRes.candidate?.deductionPolicy?.overlapStrategy).toBe('merge-union');

    const pipeRes = compileQtoClauseCandidate('镀锌钢给水管 DN50-DN100 按延长米计算');
    expect(pipeRes.status).toBe('candidate');
    expect(pipeRes.candidate?.formulaId).toBe('mep.run-length');
    expect(pipeRes.candidate?.match?.materialIn).toEqual(['galvanized_steel']);
    expect(pipeRes.candidate?.match?.sizeXMinM).toBeCloseTo(0.05, 6);
    expect(pipeRes.candidate?.match?.sizeXMaxM).toBeCloseTo(0.1, 6);

    const ambigRes = compileQtoClauseCandidate('砌体墙按净体积计算，扣除门窗洞口');
    expect(ambigRes.status).toBe('candidate');
    expect(ambigRes.ambiguities.length).toBeGreaterThan(0);

    const unknownRes = compileQtoClauseCandidate('按现场签证计取措施费');
    expect(unknownRes.status).toBe('clarification-required');
    expect(unknownRes.candidate).toBeUndefined();

    const merged = mergeReviewedClauseIntoRuleSet(baseRuleSet(), pipeRes.candidate!, 'DEMO-MEP-01');
    expect(merged.rules.some(r => r.ruleId === pipeRes.candidate!.ruleId)).toBe(true);
    expect(merged.source.clauses).toContain('DEMO-MEP-01');
  });

  it('runs, replays, and compares the 6-case synthetic QTO benchmark study with 0 false passes and 0 regressions', () => {
    const manifestPath = resolve(repoRoot, 'research/benchmarks/qto-study.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as QtoStudyManifest;

    const run1 = runQtoStudy(manifest);
    expect(run1.passed).toBe(true);
    expect(run1.metrics.total).toBe(6);
    expect(run1.metrics.passed).toBe(6);
    expect(run1.metrics.falsePasses).toBe(0);
    expect(run1.metrics.falsePassRate).toBe(0);
    expect(run1.metrics.falseBlocks).toBe(0);
    expect(run1.metrics.falseBlockRate).toBe(0);
    expect(run1.metrics.correctCoverageRate).toBe(1);
    expect(run1.metrics.conservationPassRate).toBe(1);

    const replay = replayQtoStudy(run1);
    expect(replay.passed).toBe(true);
    expect(replay.verifiedCount).toBe(6);

    const cmp = compareQtoStudies(run1, run1);
    expect(cmp.passed).toBe(true);
    expect(cmp.historyRegressions).toHaveLength(0);
    expect(cmp.holdoutNetGain).toBe(0);
  });

  it('derives vertical_span height from GeoJSON offsets, sums type_layer thickness, inherits beam/column/door types, and computes in-memory beam cut_length', () => {
    const files = new Map<string, string>([
      ['project_metadata.json', JSON.stringify({ units: 'm', engineering_revision: 'adapter-v2-test' })],
      ['global/level.csv', 'id,name,elevation\nlv-1,F1,0\nlv-2,F2,3.2\n'],
      ['types/wall_type.csv', 'id,name,material\nWT-COMP,Compound Wall,brick\n'],
      [
        'types/type_layer.csv',
        'id,type_id,seq,function,thickness,material,name\nL1,WT-COMP,1,finish,0.02,plaster,Ext\nL2,WT-COMP,2,core,0.18,brick,Core\nL3,WT-COMP,3,finish,0.02,plaster,Int\n',
      ],
      ['types/column_type.csv', 'id,shape,size_x,size_y,material,material_grade\nCT-600,rect,0.6,0.6,concrete,C35\n'],
      ['types/beam_type.csv', 'id,shape,size_x,size_y,material,material_grade\nBT-300,rect,0.3,0.5,concrete,C30\n'],
      ['types/door_type.csv', 'id,width,height\nDT-100,1.0,2.0\n'],
      ['lv-1/wall.csv', 'id,type_id\nW-COMP,WT-COMP\n'],
      [
        'lv-1/wall.geojson',
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { id: 'W-COMP', base_offset: 0.1, top_offset: -0.2 },
              geometry: { type: 'LineString', coordinates: [[0, 0], [5, 0]] },
            },
          ],
        }),
      ],
      ['lv-1/door.csv', 'id,host_id,type_id,position\nD-INHERIT,W-COMP,DT-100,2.5\n'],
      ['lv-1/structure_column.csv', 'id,type_id\nC-1,CT-600\nC-2,CT-600\n'],
      [
        'lv-1/structure_column.geojson',
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            { type: 'Feature', properties: { id: 'C-1' }, geometry: { type: 'Point', coordinates: [0, 0] } },
            { type: 'Feature', properties: { id: 'C-2' }, geometry: { type: 'Point', coordinates: [6, 0] } },
          ],
        }),
      ],
      ['lv-1/beam.csv', 'id,type_id\nB-1,BT-300\n'],
      [
        'lv-1/beam.geojson',
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { id: 'B-1' },
              geometry: { type: 'LineString', coordinates: [[0, 0], [6, 0]] },
            },
          ],
        }),
      ],
    ]);

    const snap = buildQtoSnapshotFromFiles(files, 'test-digest');
    const wall = snap.elements.find(e => e.ref === 'lv-1/wall/W-COMP')!;
    // Height = (3.2 - 0.2) - (0 + 0.1) = 2.9 m
    expect(wall.height?.value).toBeCloseTo(2.9, 6);
    expect(wall.height?.provenance).toBe('derived');
    // Thickness = 0.02 + 0.18 + 0.02 = 0.22 m from type_layer.csv
    expect(wall.thickness?.value).toBeCloseTo(0.22, 6);
    expect(wall.layers).toHaveLength(3);

    // Door inherited 1.0 x 2.0 from door_type.csv
    const door = snap.openings.find(o => o.ref === 'lv-1/door/D-INHERIT')!;
    expect(door.width?.value).toBeCloseTo(1.0, 6);
    expect(door.height?.value).toBeCloseTo(2.0, 6);

    // Beam inherited 0.3 x 0.5 from beam_type.csv and trimmed at C-1 (0,0) & C-2 (6,0) => cutLength = 5.4 m
    const beam = snap.elements.find(e => e.ref === 'lv-1/beam/B-1')!;
    expect(beam.sizeX?.value).toBeCloseTo(0.3, 6);
    expect(beam.sizeY?.value).toBeCloseTo(0.5, 6);
    expect(beam.cutLength?.value).toBeCloseTo(5.4, 6);

    // Full QTO run succeeds with conservation!
    const report = runQto(snap, baseRuleSet());
    expect(report.status).toBe('success');
    expect(report.conservation.passed).toBe(true);
    const byCode = new Map(report.boqSummary.map(l => [l.boqCode, l]));
    // Wall: (5 * 2.9 - 2.0) * 0.22 = 12.5 * 0.22 = 2.75 m3
    expect(byCode.get('010401001')?.netTotal).toBeCloseTo(2.75, 6);
    // Beam: 0.3 * 0.5 * 5.4 = 0.81 m3
    expect(byCode.get('010503001')?.netTotal).toBeCloseTo(0.81, 6);
    // 2 Columns: 2 * (0.6 * 0.6 * 3.2) = 2.304 m3
    expect(byCode.get('010502001')?.netTotal).toBeCloseTo(2.304, 6);
  });
});
