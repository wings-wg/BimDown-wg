import {
  buildFeasibilityWorklist,
  feasibilityBlocker,
  permitsPlan,
  type FeasibilityState,
} from '../engineering/feasibility.js';
import { analyzeWallOpenings, computeWallOpeningRawAreaM2, toMetres } from './deduction-core.js';
import { computeElementTrace, computeExplicitSectionAreaM2, polygonPerimeterM } from './quantity-core.js';
import { finishKey, matchElementRules, matchOpeningRules, validateQtoRuleSet } from './rule-schema.js';
import { analyzeSlabOpenings, polygon2DToJsts } from './slab-deduction.js';
import type {
  QtoDiagnosticCode,
  QtoElementRecord,
  QtoFeasibilityFinding,
  QtoFeasibilityReport,
  QtoItemRule,
  QtoModelSnapshot,
  QtoOpeningRecord,
  QtoRuleSet,
} from './types.js';

function makeFinding(params: {
  ruleId: string;
  ruleVersion: string | null;
  object: { scope: string; table: string; id: string } | null;
  state: FeasibilityState;
  code: QtoDiagnosticCode;
  reason: string;
  fields?: string[];
  exclusiveGroup?: string;
}): QtoFeasibilityFinding {
  const blockers =
    permitsPlan(params.state) || params.state === 'not-applicable'
      ? []
      : [{ ...feasibilityBlocker(params.state, params.code), fields: params.fields }];
  return {
    ruleId: params.ruleId,
    ruleVersion: params.ruleVersion,
    object: params.object,
    phase: 'preflight',
    state: params.state,
    code: params.code,
    reason: params.reason,
    blockers,
    exclusiveGroup: params.exclusiveGroup,
  };
}

function diagnoseElementRuleBinding(
  element: QtoElementRecord,
  rule: QtoItemRule,
  snapshot: QtoModelSnapshot,
  ruleSetVersion: string,
): QtoFeasibilityFinding {
  const obj = { scope: element.scope, table: element.table, id: element.id };
  const unit = snapshot.projectUnit;

  if (rule.requiresMaterialGrade && !element.materialGrade?.trim()) {
    return makeFinding({
      ruleId: rule.ruleId,
      ruleVersion: ruleSetVersion,
      object: obj,
      state: 'missing-data',
      code: 'qto.missing-material-grade',
      reason: `Element ${element.ref} is missing required material_grade for rule ${rule.ruleId}`,
      fields: ['material_grade'],
      exclusiveGroup: rule.exclusiveGroup,
    });
  }

  let usesDerived = false;

  switch (rule.formulaId) {
    case 'model.net-volume':
      if (!element.observedVolume) return makeFinding({
        ruleId: rule.ruleId, ruleVersion: ruleSetVersion, object: obj, state: 'missing-data',
        code: 'qto.missing-dimension', reason: `${element.ref} 缺少模型原生净体积`,
        fields: ['qto.volume'], exclusiveGroup: rule.exclusiveGroup,
      });
      break;
    case 'wall.net-volume':
    case 'wall.net-area': {
      if (element.topAttachId?.trim()) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'unsupported-tool',
          code: 'qto.top-attach-unsupported',
          reason: `Wall ${element.ref} has top_attach_id (${element.topAttachId}); Phase 1 does not trim sloped/attached tops`,
          fields: ['top_attach_id', 'height'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      const missing: string[] = [];
      const len = toMetres(element.length, unit);
      const h = toMetres(element.height, unit);
      const t = toMetres(element.thickness, unit);
      if (len === undefined || len <= 0) missing.push('length');
      if (h === undefined || h <= 0) missing.push('height');
      if (rule.formulaId === 'wall.net-volume' && (t === undefined || t <= 0)) missing.push('thickness');
      if (missing.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `Wall ${element.ref} missing required positive dimensions: ${missing.join(', ')}`,
          fields: missing,
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      if (
        element.length?.provenance === 'derived' ||
        element.height?.provenance === 'derived' ||
        element.thickness?.provenance === 'derived'
      ) {
        usesDerived = true;
      }

      if (rule.deductionPolicy) {
        const hosted = snapshot.openings.filter(o => o.kind === 'wall-opening' && o.hostRef === element.ref);
        if (hosted.length) usesDerived = true;
        const analysis = analyzeWallOpenings(element, hosted, rule.deductionPolicy, unit);
        if (analysis.invalidOpenings.length) {
          return makeFinding({
            ruleId: rule.ruleId,
            ruleVersion: ruleSetVersion,
            object: obj,
            state: 'missing-data',
            code: 'qto.missing-dimension',
            reason: `Hosted opening issue on ${element.ref}: ${analysis.invalidOpenings.map(i => `${i.ref} (${i.reason})`).join('; ')}`,
            fields: ['width', 'height'],
            exclusiveGroup: rule.exclusiveGroup,
          });
        }
        if (analysis.outOfBoundsOpenings.length) {
          return makeFinding({
            ruleId: rule.ruleId,
            ruleVersion: ruleSetVersion,
            object: obj,
            state: 'semantic-mismatch',
            code: 'qto.opening-exceeds-host',
            reason: `Hosted opening exceeds wall bounds on ${element.ref}: ${analysis.outOfBoundsOpenings.map(o => `${o.ref}: ${o.reason}`).join('; ')}`,
            fields: ['position', 'width', 'height', 'base_offset'],
            exclusiveGroup: rule.exclusiveGroup,
          });
        }
        if (analysis.overlappingPairs.length && rule.deductionPolicy.overlapStrategy === 'reject') {
          return makeFinding({
            ruleId: rule.ruleId,
            ruleVersion: ruleSetVersion,
            object: obj,
            state: 'semantic-mismatch',
            code: 'qto.overlapping-openings',
            reason: `Overlapping openings on ${element.ref} rejected by policy: ${analysis.overlappingPairs.map(([a, b]) => `${a} <-> ${b}`).join(', ')}`,
            fields: ['position', 'width', 'height'],
            exclusiveGroup: rule.exclusiveGroup,
          });
        }
      }
      break;
    }

    case 'slab.net-volume':
    case 'slab.net-area': {
      const missing: string[] = [];
      if (!element.polygon) missing.push('polygon');
      const t = toMetres(element.thickness, unit);
      if (rule.formulaId === 'slab.net-volume' && (t === undefined || t <= 0)) missing.push('thickness');
      if (missing.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `Slab ${element.ref} missing required geometry/dimension: ${missing.join(', ')}`,
          fields: missing,
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      usesDerived = true;
      const analysis = analyzeSlabOpenings(element, snapshot.openings, rule.deductionPolicy, unit);
      if (analysis.invalidGeometryReasons.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'semantic-mismatch',
          code: 'qto.invalid-geometry',
          reason: `Slab ${element.ref} geometry error: ${analysis.invalidGeometryReasons.join('; ')}`,
          fields: ['polygon'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      if (
        analysis.overlappingPairs.length &&
        rule.deductionPolicy?.overlapStrategy === 'reject'
      ) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'semantic-mismatch',
          code: 'qto.overlapping-openings',
          reason: `Overlapping slab openings on ${element.ref}: ${analysis.overlappingPairs.map(([a, b]) => `${a} <-> ${b}`).join(', ')}`,
          fields: ['polygon'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      break;
    }

    case 'column.gross-volume': {
      const section = computeExplicitSectionAreaM2(element, unit);
      const h = toMetres(element.height, unit);
      const missing = [...section.missingFields];
      if (h === undefined || h <= 0) missing.push('height');
      if (missing.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `Column ${element.ref} missing explicit section/height fields: ${missing.join(', ')}`,
          fields: missing,
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      break;
    }

    case 'beam.cut-volume': {
      const section = computeExplicitSectionAreaM2(element, unit);
      const len = toMetres(element.cutLength ?? element.length, unit);
      const missing = [...section.missingFields];
      if (len === undefined || len <= 0) missing.push('length');
      if (missing.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `Beam ${element.ref} missing explicit section/length fields: ${missing.join(', ')}`,
          fields: missing,
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      if (element.cutLength) usesDerived = true;
      break;
    }

    case 'member.steel-weight': {
      const section = computeExplicitSectionAreaM2(element, unit);
      const span = toMetres(
        element.table === 'structure_column' ? element.height : (element.cutLength ?? element.length),
        unit,
      );
      const missing = [...section.missingFields];
      if (span === undefined || span <= 0) missing.push(element.table === 'structure_column' ? 'height' : 'length');
      if (missing.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `Member ${element.ref} missing explicit dimensions for weight: ${missing.join(', ')}`,
          fields: missing,
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      if (!element.densityKgPerM3 || !Number.isFinite(element.densityKgPerM3.value) || element.densityKgPerM3.value <= 0) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-density',
          reason: `Member ${element.ref} missing explicit material density (kg/m3) for weight calculation`,
          fields: ['densityKgPerM3'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      if (element.cutLength) usesDerived = true;
      break;
    }

    case 'space.floor-area':
    case 'space.ceiling-area':
    case 'space.skirting-length':
    case 'space.wall-finish-area': {
      const finish = finishKey(rule.formulaId);
      const missing = [];
      if (element.finishes && !element.finishes[finish]) missing.push(finish + 'Finish');
      if (element.finishes && rule.formulaId === 'space.skirting-length' && !element.skirtingDeductLength)
        missing.push('skirting_deduct_length');
      if (element.finishes && rule.formulaId === 'space.wall-finish-area' && !element.openingDeductAreaM2)
        missing.push('opening_deduct_area');
      if (missing.length) return makeFinding({
        ruleId: rule.ruleId, ruleVersion: ruleSetVersion, object: obj, state: 'missing-data',
        code: 'qto.missing-dimension', reason: `${element.ref} 缺少装修证据 ${missing.join(', ')}`,
        fields: missing, exclusiveGroup: rule.exclusiveGroup,
      });
      if (element.redundant) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'semantic-mismatch',
          code: 'qto.redundant-room',
          reason: `Space ${element.ref} is marked redundant (overlapping enclosed room); excluded from counting until resolved`,
          fields: ['redundant'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      if (!element.polygon) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `Space ${element.ref} is missing 2D boundary polygon`,
          fields: ['polygon'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      const geom = polygon2DToJsts(element.polygon, unit);
      if (!geom || !geom.isValid() || geom.isEmpty()) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'semantic-mismatch',
          code: 'qto.invalid-geometry',
          reason: `Space ${element.ref} has an invalid or empty 2D boundary polygon`,
          fields: ['polygon'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      usesDerived = true;
      if (rule.formulaId === 'space.skirting-length') {
        const perimM = polygonPerimeterM(element.polygon, unit);
        const deductM = toMetres(element.skirtingDeductLength, unit) ?? 0;
        if (deductM > perimM + 1e-4) {
          return makeFinding({
            ruleId: rule.ruleId,
            ruleVersion: ruleSetVersion,
            object: obj,
            state: 'semantic-mismatch',
            code: 'qto.opening-exceeds-host',
            reason: `Space ${element.ref} skirting deduction (${deductM.toFixed(3)}m) exceeds perimeter (${perimM.toFixed(3)}m)`,
            fields: ['skirting_deduct_length'],
            exclusiveGroup: rule.exclusiveGroup,
          });
        }
      }
      if (rule.formulaId === 'space.wall-finish-area') {
        const h = toMetres(element.height, unit);
        if (h === undefined || h <= 0) {
          return makeFinding({
            ruleId: rule.ruleId,
            ruleVersion: ruleSetVersion,
            object: obj,
            state: 'missing-data',
            code: 'qto.missing-dimension',
            reason: `Space ${element.ref} requires explicit interior finish height for wall-finish-area`,
            fields: ['height'],
            exclusiveGroup: rule.exclusiveGroup,
          });
        }
        const grossM2 = polygonPerimeterM(element.polygon, unit) * h;
        const deductM2 = element.openingDeductAreaM2?.value ?? 0;
        if (deductM2 > grossM2 + 1e-4) {
          return makeFinding({
            ruleId: rule.ruleId,
            ruleVersion: ruleSetVersion,
            object: obj,
            state: 'semantic-mismatch',
            code: 'qto.opening-exceeds-host',
            reason: `Space ${element.ref} wall finish deduction (${deductM2.toFixed(3)} m2) exceeds gross wall finish (${grossM2.toFixed(3)} m2)`,
            fields: ['opening_deduct_area'],
            exclusiveGroup: rule.exclusiveGroup,
          });
        }
      }
      break;
    }

    case 'mep.run-length': {
      const len = toMetres(element.length, unit);
      if (len === undefined || len <= 0) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `MEP run ${element.ref} missing positive length`,
          fields: ['length'],
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      if (element.length?.provenance === 'derived') usesDerived = true;
      break;
    }

    case 'mep.duct-surface-area': {
      const len = toMetres(element.length, unit);
      const sx = toMetres(element.sizeX, unit);
      const sy = toMetres(element.sizeY, unit);
      const shape = (element.sectionShape ?? (sy !== undefined ? 'rect' : 'round')).trim().toLowerCase();
      const missing: string[] = [];
      if (len === undefined || len <= 0) missing.push('length');
      if (sx === undefined || sx <= 0) missing.push('size_x');
      if (shape !== 'round' && (sy === undefined || sy <= 0)) missing.push('size_y');
      if (missing.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `Duct ${element.ref} missing explicit dimensions for surface area: ${missing.join(', ')}`,
          fields: missing,
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      usesDerived = true;
      break;
    }

    case 'mep.insulation-volume': {
      const len = toMetres(element.length, unit);
      const sx = toMetres(element.sizeX, unit);
      const sy = toMetres(element.sizeY, unit);
      const delta = toMetres(element.insulationThickness, unit);
      const shape = (
        element.sectionShape ?? (element.table === 'pipe' || sy === undefined ? 'round' : 'rect')
      )
        .trim()
        .toLowerCase();
      const missing: string[] = [];
      if (len === undefined || len <= 0) missing.push('length');
      if (sx === undefined || sx <= 0) missing.push('size_x');
      if (shape !== 'round' && (sy === undefined || sy <= 0)) missing.push('size_y');
      if (delta === undefined || delta <= 0) missing.push('insulation_thickness');
      if (missing.length) {
        return makeFinding({
          ruleId: rule.ruleId,
          ruleVersion: ruleSetVersion,
          object: obj,
          state: 'missing-data',
          code: 'qto.missing-dimension',
          reason: `MEP element ${element.ref} missing dimensions for insulation volume: ${missing.join(', ')}`,
          fields: missing,
          exclusiveGroup: rule.exclusiveGroup,
        });
      }
      usesDerived = true;
      break;
    }

    case 'mep.unit-count': {
      break;
    }

    default:
      break;
  }

  return makeFinding({
    ruleId: rule.ruleId,
    ruleVersion: ruleSetVersion,
    object: obj,
    state: usesDerived ? 'derivable' : 'ready',
    code: usesDerived ? 'qto.derivable' : 'qto.ready',
    reason: usesDerived
      ? `Element ${element.ref} is derivable under rule ${rule.ruleId}`
      : `Element ${element.ref} is ready under rule ${rule.ruleId}`,
    exclusiveGroup: rule.exclusiveGroup,
  });
}

function diagnoseOpeningRuleBinding(
  opening: QtoOpeningRecord,
  rule: QtoItemRule,
  snapshot: QtoModelSnapshot,
  ruleSetVersion: string,
): QtoFeasibilityFinding {
  const obj = { scope: opening.scope, table: opening.table, id: opening.id };
  if (rule.formulaId === 'opening.area') {
    const w = toMetres(opening.width, snapshot.projectUnit);
    const h = toMetres(opening.height, snapshot.projectUnit);
    if (w === undefined || h === undefined) {
      return makeFinding({
        ruleId: rule.ruleId,
        ruleVersion: ruleSetVersion,
        object: obj,
        state: 'missing-data',
        code: 'qto.missing-dimension',
        reason: `Opening ${opening.ref} missing width or height for area calculation`,
        fields: ['width', 'height'],
        exclusiveGroup: rule.exclusiveGroup,
      });
    }
    const raw = computeWallOpeningRawAreaM2(w, h, opening.shape ?? 'rect');
    if (raw.error) {
      return makeFinding({
        ruleId: rule.ruleId,
        ruleVersion: ruleSetVersion,
        object: obj,
        state: 'semantic-mismatch',
        code: 'qto.invalid-geometry',
        reason: `Opening ${opening.ref} invalid geometry: ${raw.error}`,
        fields: ['width', 'height', 'shape'],
        exclusiveGroup: rule.exclusiveGroup,
      });
    }
  }
  return makeFinding({
    ruleId: rule.ruleId,
    ruleVersion: ruleSetVersion,
    object: obj,
    state: 'ready',
    code: 'qto.ready',
    reason: `Opening ${opening.ref} is ready under rule ${rule.ruleId}`,
    exclusiveGroup: rule.exclusiveGroup,
  });
}

export function diagnoseQto(snapshot: QtoModelSnapshot, rawRuleSet: QtoRuleSet, tolerance = 1e-6): QtoFeasibilityReport {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('Invalid QTO tolerance');
  const ruleSet = validateQtoRuleSet(rawRuleSet);
  const results: QtoFeasibilityFinding[] = [];
  const elementRefSet = new Set(snapshot.elements.map(e => e.ref));

  if (ruleSet.reviewStatus !== 'reviewed') {
    results.push(
      makeFinding({
        ruleId: ruleSet.ruleSetId,
        ruleVersion: ruleSet.version,
        object: null,
        state: 'clarification-required',
        code: 'qto.rule-unreviewed',
        reason: `QTO rule set ${ruleSet.ruleSetId}@${ruleSet.version} has reviewStatus="${ruleSet.reviewStatus}"; only reviewed rule sets may execute`,
        fields: ['reviewStatus'],
      }),
    );
  }

  for (const dup of snapshot.duplicateRefs ?? []) {
    const [scope = '', table = '', id = dup] = dup.split('/');
    results.push(
      makeFinding({
        ruleId: ruleSet.ruleSetId,
        ruleVersion: ruleSet.version,
        object: { scope, table, id },
        state: 'semantic-mismatch',
        code: 'qto.duplicate-ref',
        reason: `Duplicate scoped object identifier detected: ${dup}`,
        fields: ['id'],
      }),
    );
  }

  // Check host integrity of openings
  for (const opening of snapshot.openings) {
    if (opening.kind !== 'shaft') {
      if (!opening.hostRef || !elementRefSet.has(opening.hostRef)) {
        results.push(
          makeFinding({
            ruleId: ruleSet.ruleSetId,
            ruleVersion: ruleSet.version,
            object: { scope: opening.scope, table: opening.table, id: opening.id },
            state: 'missing-data',
            code: 'qto.unhosted-opening',
            reason: `Opening ${opening.ref} has missing or unresolved host_id (${opening.rawHostId ?? 'empty'})`,
            fields: ['host_id'],
          }),
        );
      }
    }
  }

  // Diagnose elements
  for (const element of snapshot.elements) {
    const { matchedRules, matchedExclusion } = matchElementRules(element, ruleSet, snapshot.projectUnit);
    const obj = { scope: element.scope, table: element.table, id: element.id };

    if (matchedExclusion) {
      results.push(
        makeFinding({
          ruleId: matchedExclusion.ruleId,
          ruleVersion: ruleSet.version,
          object: obj,
          state: 'not-applicable',
          code: 'qto.excluded',
          reason: matchedExclusion.reason,
        }),
      );
      continue;
    }

    if (!matchedRules.length) {
      results.push(
        makeFinding({
          ruleId: ruleSet.ruleSetId,
          ruleVersion: ruleSet.version,
          object: obj,
          state: 'applicability-unconfirmed',
          code: 'qto.unmapped-element',
          reason: `Element ${element.ref} (${element.table}, material=${element.material ?? 'none'}) did not match any BOQ item rule or exclusion rule`,
          fields: ['material', 'material_grade', 'type_id'],
        }),
      );
      continue;
    }

    if (!element.function && (element.table === 'wall' || element.table === 'structure_wall') &&
        ruleSet.rules.some(rule => rule.targetTables.includes(element.table) && rule.match?.functionIn?.length &&
          !matchedRules.some(matched => matched.exclusiveGroup === rule.exclusiveGroup))) {
      results.push(makeFinding({ ruleId: ruleSet.ruleSetId, ruleVersion: ruleSet.version, object: obj,
        state: 'applicability-unconfirmed', code: 'qto.unmapped-element',
        reason: `${element.ref} 缺少明确的内外墙属性`, fields: ['function'] }));
      continue;
    }

    // Group matched rules by exclusiveGroup to prevent double counting
    const byGroup = new Map<string, QtoItemRule[]>();
    for (const rule of matchedRules) {
      const list = byGroup.get(rule.exclusiveGroup);
      if (list) list.push(rule);
      else byGroup.set(rule.exclusiveGroup, [rule]);
    }

    for (const [group, groupRules] of byGroup) {
      if (groupRules.length > 1) {
        results.push(
          makeFinding({
            ruleId: groupRules.map(r => r.ruleId).join('+'),
            ruleVersion: ruleSet.version,
            object: obj,
            state: 'clarification-required',
            code: 'qto.ambiguous-rule-match',
            reason: `Element ${element.ref} matched multiple rules in exclusiveGroup "${group}": ${groupRules.map(r => r.ruleId).join(', ')}`,
            fields: ['match'],
            exclusiveGroup: group,
          }),
        );
        continue;
      }
      const rule = groupRules[0];
      const finding = diagnoseElementRuleBinding(element, rule, snapshot, ruleSet.version);
      const observed = rule.outputUnit === 'm3' ? element.observedVolume : rule.outputUnit === 'm2' ? element.observedArea : undefined;
      if (observed && permitsPlan(finding.state) && ruleSet.reviewStatus === 'reviewed' &&
          /^(wall|slab|beam|column)\./.test(rule.formulaId)) {
        const derived = computeElementTrace(element, rule, snapshot.openings, snapshot.projectUnit);
        const difference = derived.netValue - observed.value * (rule.conversionFactor ?? 1);
        finding.comparison = { observed, difference, reviewRequired: Math.abs(difference) > tolerance };
        if (finding.comparison.reviewRequired)
          finding.reason += `。推导量与原生量差额 ${difference} ${rule.outputUnit}，需复核计量口径。`;
      }
      results.push(finding);
    }
  }

  // Diagnose openings targeted directly by BOQ opening rules (e.g. door/window count or area)
  const openingTargetedTables = new Set(
    ruleSet.rules.flatMap(r => r.targetTables).filter(t => t === 'door' || t === 'window' || t === 'opening'),
  );
  for (const opening of snapshot.openings) {
    if (!openingTargetedTables.has(opening.table)) continue;
    const { matchedRules, matchedExclusion } = matchOpeningRules(opening, ruleSet);
    const obj = { scope: opening.scope, table: opening.table, id: opening.id };
    if (matchedExclusion) {
      results.push(
        makeFinding({
          ruleId: matchedExclusion.ruleId,
          ruleVersion: ruleSet.version,
          object: obj,
          state: 'not-applicable',
          code: 'qto.excluded',
          reason: matchedExclusion.reason,
        }),
      );
      continue;
    }
    const byGroup = new Map<string, QtoItemRule[]>();
    for (const rule of matchedRules) {
      const list = byGroup.get(rule.exclusiveGroup);
      if (list) list.push(rule);
      else byGroup.set(rule.exclusiveGroup, [rule]);
    }
    for (const [group, groupRules] of byGroup) {
      if (groupRules.length > 1) {
        results.push(
          makeFinding({
            ruleId: groupRules.map(r => r.ruleId).join('+'),
            ruleVersion: ruleSet.version,
            object: obj,
            state: 'clarification-required',
            code: 'qto.ambiguous-rule-match',
            reason: `Opening ${opening.ref} matched multiple rules in exclusiveGroup "${group}": ${groupRules.map(r => r.ruleId).join(', ')}`,
            fields: ['match'],
            exclusiveGroup: group,
          }),
        );
        continue;
      }
      results.push(diagnoseOpeningRuleBinding(opening, groupRules[0], snapshot, ruleSet.version));
    }
  }

  const baseReport = {
    version: 1 as const,
    modelVersion: snapshot.modelVersion,
    results,
  };
  const worklist = buildFeasibilityWorklist(baseReport);
  const canExecuteAll = worklist.tasks.length === 0;

  return {
    ...baseReport,
    ruleSetId: ruleSet.ruleSetId,
    ruleSetVersion: ruleSet.version,
    modelDigest: snapshot.modelDigest,
    summary: worklist.states,
    canExecuteAll,
    worklist,
  };
}
