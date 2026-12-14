import { analyzeWallOpenings, computeWallOpeningRawAreaM2, lengthUnitToMetres, toMetres } from './deduction-core.js';
import { analyzeSlabOpenings, polygon2DToJsts } from './slab-deduction.js';
import type {
  Polygon2D,
  QtoDeductionDetail,
  QtoElementRecord,
  QtoElementTrace,
  QtoItemRule,
  QtoLengthUnit,
  QtoOpeningRecord,
} from './types.js';

function ringPerimeter(ring: readonly [number, number][]): number {
  if (ring.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    sum += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    sum += Math.hypot(first[0] - last[0], first[1] - last[1]);
  }
  return sum;
}

export function polygonPerimeterM(poly: Polygon2D, projectUnit: QtoLengthUnit): number {
  const scale = lengthUnitToMetres(poly.unit ?? projectUnit);
  const outerP = ringPerimeter(poly.outer);
  const holesP = (poly.holes ?? []).reduce((acc, h) => acc + ringPerimeter(h), 0);
  return (outerP + holesP) * scale;
}

/**
 * Compute explicit structural cross-section area in m².
 * Never silently falls back to default section dimensions; returns undefined when required dimensions are missing.
 */
export function computeExplicitSectionAreaM2(
  element: QtoElementRecord,
  projectUnit: QtoLengthUnit,
): { areaM2?: number; missingFields: string[] } {
  const shape = (element.sectionShape ?? 'rect').trim().toLowerCase();
  const sx = toMetres(element.sizeX, projectUnit);
  const sy = toMetres(element.sizeY, projectUnit);
  const fl = toMetres(element.flange, projectUnit);
  const wb = toMetres(element.web, projectUnit);
  const th = toMetres(element.sectionThickness, projectUnit);
  const r = toMetres(element.rootRadius, projectUnit) ?? 0;

  switch (shape) {
    case 'rect': {
      const missing: string[] = [];
      if (sx === undefined || sx <= 0) missing.push('size_x');
      if (sy === undefined || sy <= 0) missing.push('size_y');
      if (missing.length) return { missingFields: missing };
      return { areaM2: sx! * sy!, missingFields: [] };
    }
    case 'round': {
      if (sx === undefined || sx <= 0) return { missingFields: ['size_x'] };
      return { areaM2: Math.PI * (sx / 2) * (sx / 2), missingFields: [] };
    }
    case 'i_shape':
    case 'c_shape': {
      const missing: string[] = [];
      if (sx === undefined || sx <= 0) missing.push('size_x');
      if (sy === undefined || sy <= 0) missing.push('size_y');
      if (fl === undefined || fl <= 0) missing.push('flange');
      if (wb === undefined || wb <= 0) missing.push('web');
      if (missing.length) return { missingFields: missing };
      const fillets = (shape === 'i_shape' ? 4 : 2) * (1 - Math.PI / 4) * r * r;
      const area = 2 * sx! * fl! + Math.max(0, sy! - 2 * fl!) * wb! + fillets;
      return { areaM2: area, missingFields: [] };
    }
    case 'rect_hollow': {
      const missing: string[] = [];
      if (sx === undefined || sx <= 0) missing.push('size_x');
      if (sy === undefined || sy <= 0) missing.push('size_y');
      if (th === undefined || th <= 0) missing.push('thickness');
      if (missing.length) return { missingFields: missing };
      const innerX = Math.max(0, sx! - 2 * th!);
      const innerY = Math.max(0, sy! - 2 * th!);
      return { areaM2: sx! * sy! - innerX * innerY, missingFields: [] };
    }
    case 'round_hollow': {
      const missing: string[] = [];
      if (sx === undefined || sx <= 0) missing.push('size_x');
      if (th === undefined || th <= 0) missing.push('thickness');
      if (missing.length) return { missingFields: missing };
      const innerD = Math.max(0, sx! - 2 * th!);
      return { areaM2: (Math.PI / 4) * (sx! * sx! - innerD * innerD), missingFields: [] };
    }
    default:
      return { missingFields: [`sectionShape(${shape})`] };
  }
}

export function computeElementTrace(
  element: QtoElementRecord,
  rule: QtoItemRule,
  allOpenings: readonly QtoOpeningRecord[],
  projectUnit: QtoLengthUnit,
): QtoElementTrace {
  const factor = rule.conversionFactor ?? 1;
  const sources: string[] = [];
  const collectSource = (s?: { sourceRef: string }) => {
    if (s?.sourceRef && !sources.includes(s.sourceRef)) sources.push(s.sourceRef);
  };

  switch (rule.formulaId) {
    case 'model.net-volume': {
      const observed = element.observedVolume!;
      const netValue = observed.value * factor;
      return { elementRef: element.ref, scope: element.scope, table: element.table, ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup, boqCode: rule.boqCode, boqName: rule.boqName,
        formulaId: rule.formulaId, unit: rule.outputUnit, grossValue: netValue, netValue,
        observed, deductions: [], overlapAdjustment: 0, sources: [observed.sourceRef] };
    }
    case 'wall.net-volume':
    case 'wall.net-area': {
      const lengthM = toMetres(element.length, projectUnit)!;
      const heightM = toMetres(element.height, projectUnit)!;
      const thicknessM = rule.formulaId === 'wall.net-volume' ? toMetres(element.thickness, projectUnit)! : 1;
      collectSource(element.length);
      collectSource(element.height);
      if (rule.formulaId === 'wall.net-volume') collectSource(element.thickness);

      const hosted = allOpenings.filter(o => o.kind === 'wall-opening' && o.hostRef === element.ref);
      const analysis = rule.deductionPolicy
        ? analyzeWallOpenings(element, hosted, rule.deductionPolicy, projectUnit)
        : { details: [], netDeductedAreaM2: 0, overlapAdjustmentAreaM2: 0 };

      const scale = thicknessM * factor;
      const grossValue = lengthM * heightM * scale;
      const deductions: QtoDeductionDetail[] = analysis.details.map(d => ({
        ...d,
        deductedValue: d.applied ? d.deductedValue * scale : 0,
      }));
      const overlapAdjustment = analysis.overlapAdjustmentAreaM2 * scale;
      const netValue = (lengthM * heightM - analysis.netDeductedAreaM2) * scale;

      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions,
        overlapAdjustment,
        netValue,
        sources,
      };
    }

    case 'slab.net-volume':
    case 'slab.net-area': {
      const thicknessM = rule.formulaId === 'slab.net-volume' ? toMetres(element.thickness, projectUnit)! : 1;
      if (element.polygon?.sourceRef) sources.push(element.polygon.sourceRef);
      if (rule.formulaId === 'slab.net-volume') collectSource(element.thickness);

      const analysis = analyzeSlabOpenings(element, allOpenings, rule.deductionPolicy, projectUnit);
      const grossAreaM2 = analysis.slabGrossAreaM2!;
      const scale = thicknessM * factor;
      const grossValue = grossAreaM2 * scale;
      const deductions: QtoDeductionDetail[] = analysis.details.map(d => ({
        ...d,
        deductedValue: d.applied ? d.deductedValue * scale : 0,
      }));
      const overlapAdjustment = analysis.overlapAdjustmentAreaM2 * scale;
      const netValue = (grossAreaM2 - analysis.netDeductedAreaM2) * scale;

      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions,
        overlapAdjustment,
        netValue,
        sources,
      };
    }

    case 'column.gross-volume': {
      const section = computeExplicitSectionAreaM2(element, projectUnit);
      const heightM = toMetres(element.height, projectUnit)!;
      collectSource(element.sizeX);
      collectSource(element.sizeY);
      collectSource(element.height);
      const grossValue = section.areaM2! * heightM * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions: [],
        overlapAdjustment: 0,
        netValue: grossValue,
        sources,
      };
    }

    case 'beam.cut-volume': {
      const section = computeExplicitSectionAreaM2(element, projectUnit);
      const lenSource = element.cutLength ?? element.length;
      const lengthM = toMetres(lenSource, projectUnit)!;
      collectSource(element.sizeX);
      collectSource(element.sizeY);
      collectSource(lenSource);
      const grossValue = section.areaM2! * lengthM * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions: [],
        overlapAdjustment: 0,
        netValue: grossValue,
        sources,
      };
    }

    case 'member.steel-weight': {
      const section = computeExplicitSectionAreaM2(element, projectUnit);
      const spanSource = element.table === 'structure_column' ? element.height : (element.cutLength ?? element.length);
      const spanM = toMetres(spanSource, projectUnit)!;
      const density = element.densityKgPerM3!.value;
      collectSource(element.sizeX);
      collectSource(element.sizeY);
      collectSource(spanSource);
      collectSource(element.densityKgPerM3);
      const unitScale = rule.outputUnit === 't' ? 0.001 : 1;
      const grossValue = section.areaM2! * spanM * density * unitScale * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions: [],
        overlapAdjustment: 0,
        netValue: grossValue,
        sources,
      };
    }

    case 'space.floor-area':
    case 'space.ceiling-area': {
      if (element.polygon?.sourceRef) sources.push(element.polygon.sourceRef);
      const geom = polygon2DToJsts(element.polygon!, projectUnit)!;
      const areaM2 = geom.getArea() * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue: areaM2,
        deductions: [],
        overlapAdjustment: 0,
        netValue: areaM2,
        sources,
      };
    }

    case 'space.skirting-length': {
      if (element.polygon?.sourceRef) sources.push(element.polygon.sourceRef);
      collectSource(element.skirtingDeductLength);
      const perimM = polygonPerimeterM(element.polygon!, projectUnit);
      const deductM = toMetres(element.skirtingDeductLength, projectUnit) ?? 0;
      const grossValue = perimM * factor;
      const deductions: QtoDeductionDetail[] =
        deductM > 0
          ? [
              {
                openingRef: `${element.ref}:skirting-deduct`,
                rawAreaM2: deductM,
                applied: true,
                reason: `Confirmed door opening width deduction (${deductM.toFixed(4)} m)`,
                deductedValue: deductM * factor,
              },
            ]
          : [];
      const netValue = (perimM - deductM) * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions,
        overlapAdjustment: 0,
        netValue,
        sources,
      };
    }

    case 'space.wall-finish-area': {
      if (element.polygon?.sourceRef) sources.push(element.polygon.sourceRef);
      collectSource(element.height);
      collectSource(element.openingDeductAreaM2);
      const perimM = polygonPerimeterM(element.polygon!, projectUnit);
      const heightM = toMetres(element.height, projectUnit)!;
      const deductM2 = element.openingDeductAreaM2?.value ?? 0;
      const grossValue = perimM * heightM * factor;
      const deductions: QtoDeductionDetail[] =
        deductM2 > 0
          ? [
              {
                openingRef: `${element.ref}:wall-finish-deduct`,
                rawAreaM2: deductM2,
                applied: true,
                reason: `Confirmed wall finish opening deduction (${deductM2.toFixed(4)} m2)`,
                deductedValue: deductM2 * factor,
              },
            ]
          : [];
      const netValue = (perimM * heightM - deductM2) * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions,
        overlapAdjustment: 0,
        netValue,
        sources,
      };
    }

    case 'mep.run-length': {
      const lengthM = toMetres(element.length, projectUnit)!;
      collectSource(element.length);
      const grossValue = lengthM * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions: [],
        overlapAdjustment: 0,
        netValue: grossValue,
        sources,
      };
    }

    case 'mep.duct-surface-area': {
      const lengthM = toMetres(element.length, projectUnit)!;
      const sx = toMetres(element.sizeX, projectUnit)!;
      const sy = toMetres(element.sizeY, projectUnit);
      const shape = (element.sectionShape ?? (sy !== undefined ? 'rect' : 'round')).trim().toLowerCase();
      collectSource(element.length);
      collectSource(element.sizeX);
      collectSource(element.sizeY);
      const perimeterM = shape === 'round' ? Math.PI * sx : 2 * (sx + sy!);
      const grossValue = perimeterM * lengthM * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions: [],
        overlapAdjustment: 0,
        netValue: grossValue,
        sources,
      };
    }

    case 'mep.insulation-volume': {
      const lengthM = toMetres(element.length, projectUnit)!;
      const sx = toMetres(element.sizeX, projectUnit)!;
      const sy = toMetres(element.sizeY, projectUnit);
      const delta = toMetres(element.insulationThickness, projectUnit)!;
      const shape = (
        element.sectionShape ?? (element.table === 'pipe' || sy === undefined ? 'round' : 'rect')
      )
        .trim()
        .toLowerCase();
      collectSource(element.length);
      collectSource(element.sizeX);
      collectSource(element.sizeY);
      collectSource(element.insulationThickness);
      const crossSectionM2 =
        shape === 'round'
          ? Math.PI * (sx + delta) * delta
          : 2 * (sx + sy! + 2 * delta) * delta;
      const grossValue = crossSectionM2 * lengthM * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions: [],
        overlapAdjustment: 0,
        netValue: grossValue,
        sources,
      };
    }

    case 'mep.unit-count': {
      const grossValue = 1 * factor;
      return {
        elementRef: element.ref,
        scope: element.scope,
        table: element.table,
        ruleId: rule.ruleId,
        exclusiveGroup: rule.exclusiveGroup,
        boqCode: rule.boqCode,
        boqName: rule.boqName,
        formulaId: rule.formulaId,
        unit: rule.outputUnit,
        grossValue,
        deductions: [],
        overlapAdjustment: 0,
        netValue: grossValue,
        sources,
      };
    }

    default:
      throw new Error(`Formula ${rule.formulaId} is not supported for element ${element.ref}`);
  }
}

export function computeOpeningTrace(
  opening: QtoOpeningRecord,
  rule: QtoItemRule,
  projectUnit: QtoLengthUnit,
): QtoElementTrace {
  const factor = rule.conversionFactor ?? 1;
  const sources: string[] = [];
  if (opening.width?.sourceRef) sources.push(opening.width.sourceRef);
  if (opening.height?.sourceRef) sources.push(opening.height.sourceRef);

  let value = 0;
  if (rule.formulaId === 'opening.count') {
    value = 1 * factor;
  } else if (rule.formulaId === 'opening.area') {
    const w = toMetres(opening.width, projectUnit)!;
    const h = toMetres(opening.height, projectUnit)!;
    const raw = computeWallOpeningRawAreaM2(w, h, opening.shape ?? 'rect');
    value = raw.areaM2! * factor;
  } else {
    throw new Error(`Formula ${rule.formulaId} is not supported for opening ${opening.ref}`);
  }

  return {
    elementRef: opening.ref,
    scope: opening.scope,
    table: opening.table,
    ruleId: rule.ruleId,
    exclusiveGroup: rule.exclusiveGroup,
    boqCode: rule.boqCode,
    boqName: rule.boqName,
    formulaId: rule.formulaId,
    unit: rule.outputUnit,
    grossValue: value,
    deductions: [],
    overlapAdjustment: 0,
    netValue: value,
    sources,
  };
}
