import type { DependencyNode, EvidenceGraph } from '../engineering/evidence-graph.js';
import type { FeasibilityFinding, FeasibilityReport, FeasibilityState } from '../engineering/feasibility.js';

export type ValueProvenance = 'observed' | 'derived' | 'confirmed';

export type QtoLengthUnit = 'm' | 'mm' | 'ft' | 'in';
export type QtoMeasureUnit = 'm' | 'mm' | 'ft' | 'in' | 'm2' | 'm3' | 'kg' | 't' | 'count';
export type QtoOutputUnit = 'm3' | 'm2' | 'm' | 'count' | 'kg' | 't';
export type QtoQuantityKind = 'volume' | 'area' | 'length' | 'count' | 'weight';

export type QtoElementTable =
  | 'wall'
  | 'structure_wall'
  | 'slab'
  | 'structure_slab'
  | 'structure_column'
  | 'beam'
  | 'space'
  | 'pipe'
  | 'duct'
  | 'cable_tray'
  | 'conduit'
  | 'equipment'
  | 'terminal'
  | 'mep_node'
  | 'foundation'
  | 'column';

export type QtoOpeningTable = 'door' | 'window' | 'opening';

export interface SourcedNumber {
  value: number;
  unit: QtoMeasureUnit;
  provenance: ValueProvenance;
  sourceRef: string;
}

export interface Polygon2D {
  /** Outer ring in project/model planar coordinates (will be normalised to metres). */
  outer: [number, number][];
  /** Optional interior hole rings in the same planar coordinates. */
  holes?: [number, number][][];
  unit?: QtoLengthUnit;
  provenance: ValueProvenance;
  sourceRef: string;
}

export interface QtoTypeLayer {
  seq: number;
  function: string;
  thickness: SourcedNumber;
  material?: string;
  name?: string;
}

export interface QtoElementRecord {
  /** Scoped unique identifier: "<scope>/<table>/<id>" */
  ref: string;
  scope: string;
  table: QtoElementTable;
  id: string;
  typeId?: string;
  baseScope?: string;
  material?: string;
  materialGrade?: string;
  zone?: string;
  pour?: string;
  system?: string;
  specification?: string;
  connection?: string;
  pressureClass?: string;
  finishes?: Partial<Record<'floor' | 'base' | 'ceiling' | 'wall', string>>;
  observedVolume?: SourcedNumber;
  observedArea?: SourcedNumber;
  openingLinks?: { ref: string; width?: number; height?: number; source?: string }[];
  function?: string;
  /** Optional explicit density in kg/m³ for steel/concrete weight calculations. */
  densityKgPerM3?: SourcedNumber;
  /** Geometric measures (undefined when missing; never silently defaulted). */
  length?: SourcedNumber;
  /** Optional trimmed cut length for beams framing into columns/girders. */
  cutLength?: SourcedNumber;
  height?: SourcedNumber;
  thickness?: SourcedNumber;
  sectionShape?: string;
  sizeX?: SourcedNumber;
  sizeY?: SourcedNumber;
  flange?: SourcedNumber;
  web?: SourcedNumber;
  sectionThickness?: SourcedNumber;
  rootRadius?: SourcedNumber;
  polygon?: Polygon2D;
  levelElevation?: SourcedNumber;
  topElevation?: SourcedNumber;
  /** Non-empty when wall top attaches to a roof/slab (unsupported in Phase 1). */
  topAttachId?: string;
  /** Room/space name (for space finish classification). */
  name?: string;
  /** True when a room seed is redundant in an already-occupied enclosed face. */
  redundant?: boolean;
  /** Optional confirmed door width deduction for room skirting length. */
  skirtingDeductLength?: SourcedNumber;
  /** Optional confirmed opening area deduction for room interior wall finish. */
  openingDeductAreaM2?: SourcedNumber;
  /** MEP system tag/id (e.g. supply_air, domestic_cold_water, fire_protection). */
  systemType?: string;
  /** MEP equipment_type or terminal_type. */
  subType?: string;
  /** MEP insulation thickness (m or project unit). */
  insulationThickness?: SourcedNumber;
  /** True for flexible ducts. */
  isFlexible?: boolean;
  /** Resolved compound layers from types/type_layer.csv (ordered by seq). */
  layers?: QtoTypeLayer[];
}

export interface QtoOpeningRecord {
  /** Scoped unique identifier: "<scope>/<table>/<id>" */
  ref: string;
  scope: string;
  table: QtoOpeningTable;
  id: string;
  /** Normalised host ref: "<scope>/<table>/<id>" when resolved. */
  hostRef?: string;
  /** Raw host_id from CSV before resolution, kept for diagnostics. */
  rawHostId?: string;
  kind: 'wall-opening' | 'slab-opening' | 'shaft';
  shape?: 'rect' | 'round' | 'arch';
  /** Distance from host wall start to opening center. */
  position?: SourcedNumber;
  /** Sill height above host base level (wall openings) or bottom offset (shaft). */
  baseOffset?: SourcedNumber;
  width?: SourcedNumber;
  height?: SourcedNumber;
  /** 2D polygon for slab openings and shafts. */
  polygon?: Polygon2D;
  /** Elevation range for shafts (bottom and top in metres or project units). */
  bottomElevation?: SourcedNumber;
  topElevation?: SourcedNumber;
  topLevelScope?: string;
}

export interface QtoModelSnapshot {
  modelVersion: string;
  modelDigest: string;
  projectUnit: QtoLengthUnit;
  elements: QtoElementRecord[];
  openings: QtoOpeningRecord[];
  /** Duplicate scoped IDs discovered during loading, surfaced in C2 diagnostics. */
  duplicateRefs?: string[];
}

export type QtoFormulaId =
  | 'model.net-volume'
  | 'wall.net-volume'
  | 'wall.net-area'
  | 'slab.net-volume'
  | 'slab.net-area'
  | 'column.gross-volume'
  | 'beam.cut-volume'
  | 'member.steel-weight'
  | 'opening.count'
  | 'opening.area'
  | 'space.floor-area'
  | 'space.ceiling-area'
  | 'space.skirting-length'
  | 'space.wall-finish-area'
  | 'mep.run-length'
  | 'mep.duct-surface-area'
  | 'mep.insulation-volume'
  | 'mep.unit-count';

export interface QtoDeductionPolicy {
  deductTables: QtoOpeningTable[];
  /** Openings with raw area <= minSingleOpeningAreaM2 are audited but not deducted. */
  minSingleOpeningAreaM2: number;
  overlapStrategy: 'merge-union' | 'reject';
  includeShafts?: boolean;
}

export interface QtoRuleMatch {
  materialIn?: string[];
  materialGradeIn?: string[];
  functionIn?: string[];
  zoneIn?: string[];
  pourIn?: string[];
  connectionIn?: string[];
  pressureClassIn?: string[];
  specificationIn?: string[];
  finishIn?: string[];
  typeIdPattern?: string;
  scopeIn?: string[];
  namePattern?: string;
  systemTypeIn?: string[];
  subTypeIn?: string[];
  /** Inclusive lower bound on normalised size_x in metres (e.g. DN50 = 0.05). */
  sizeXMinM?: number;
  /** Inclusive upper bound on normalised size_x in metres (e.g. DN100 = 0.1). */
  sizeXMaxM?: number;
}

export interface QtoItemRule {
  ruleId: string;
  boqCode: string;
  boqName: string;
  /** Each element may match at most one rule per exclusiveGroup (prevents double counting). */
  exclusiveGroup: string;
  targetTables: (QtoElementTable | QtoOpeningTable)[];
  match?: QtoRuleMatch;
  quantityKind: QtoQuantityKind;
  outputUnit: QtoOutputUnit;
  formulaId: QtoFormulaId;
  deductionPolicy?: QtoDeductionPolicy;
  requiresMaterialGrade?: boolean;
  /** Multiplier applied after base SI calculation (e.g. 0.001 for kg -> t). */
  conversionFactor?: number;
}

export interface QtoExclusionRule {
  ruleId: string;
  reason: string;
  targetTables: (QtoElementTable | QtoOpeningTable)[];
  match?: QtoRuleMatch;
}

export interface QtoRuleSetSource {
  document: string;
  edition: string;
  clauses: string[];
}

export interface QtoRuleSet {
  schemaVersion: 'qto-rule-set/v1';
  ruleSetId: string;
  version: string;
  reviewStatus: 'draft' | 'reviewed';
  conventionName: string;
  source: QtoRuleSetSource;
  rules: QtoItemRule[];
  exclusions?: QtoExclusionRule[];
}

export type QtoDiagnosticCode =
  | 'qto.ready'
  | 'qto.derivable'
  | 'qto.excluded'
  | 'qto.rule-unreviewed'
  | 'qto.duplicate-ref'
  | 'qto.missing-dimension'
  | 'qto.missing-material-grade'
  | 'qto.missing-density'
  | 'qto.unhosted-opening'
  | 'qto.opening-exceeds-host'
  | 'qto.overlapping-openings'
  | 'qto.invalid-geometry'
  | 'qto.unmapped-element'
  | 'qto.ambiguous-rule-match'
  | 'qto.top-attach-unsupported'
  | 'qto.redundant-room';

export interface QtoFeasibilityFinding extends FeasibilityFinding {
  comparison?: { observed: SourcedNumber; difference: number; reviewRequired: boolean };
  code: QtoDiagnosticCode;
  exclusiveGroup?: string;
}

export interface QtoFeasibilityReport extends FeasibilityReport<QtoFeasibilityFinding> {
  ruleSetId: string;
  ruleSetVersion: string;
  modelDigest: string;
  summary: Record<FeasibilityState, number>;
  canExecuteAll: boolean;
  worklist: ReturnType<typeof import('../engineering/feasibility.js').buildFeasibilityWorklist>;
}

export interface QtoDeductionDetail {
  openingRef: string;
  rawAreaM2: number;
  applied: boolean;
  reason: string;
  deductedValue: number;
}

export interface QtoElementTrace {
  baseScope?: string;
  observed?: SourcedNumber;
  difference?: number;
  reviewRequired?: boolean;
  zone?: string;
  pour?: string;
  system?: string;
  elementRef: string;
  scope: string;
  table: QtoElementTable | QtoOpeningTable;
  ruleId: string;
  exclusiveGroup: string;
  boqCode: string;
  boqName: string;
  formulaId: QtoFormulaId;
  unit: QtoOutputUnit;
  grossValue: number;
  deductions: QtoDeductionDetail[];
  overlapAdjustment: number;
  netValue: number;
  sources: string[];
}

export interface QtoBoqLine {
  boqCode: string;
  boqName: string;
  ruleId: string;
  unit: QtoOutputUnit;
  elementCount: number;
  grossTotal: number;
  deductedTotal: number;
  netTotal: number;
  elementRefs: string[];
}

export interface QtoConservationCheckItem {
  name: string;
  passed: boolean;
  detail: string;
  maxResidual?: number;
}

export interface QtoConservationResult {
  passed: boolean;
  tolerance: number;
  elementCoverage: {
    totalInScope: number;
    countedElements: number;
    excludedElements: number;
    blockedElements: number;
    passed: boolean;
  };
  checks: QtoConservationCheckItem[];
}

export interface QtoEvidenceNode extends DependencyNode {
  kind: 'rule-set' | 'rule' | 'element' | 'opening' | 'deduction' | 'trace' | 'boq-line' | 'conservation';
  label: string;
  ref?: string;
  data?: Record<string, unknown>;
}

export interface QtoReport {
  schemaVersion: 'qto-report/v1';
  status: 'success' | 'input-incomplete' | 'failed';
  toolVersion: string;
  modelVersion: string;
  modelDigest: string;
  ruleSetId: string;
  ruleSetVersion: string;
  conventionName: string;
  allowPartial: boolean;
  feasibility: QtoFeasibilityReport;
  boqSummary: QtoBoqLine[];
  byLevelSummary: Record<string, QtoBoqLine[]>;
  byConstructionSection?: { zone?: string; pour?: string; lines: QtoBoqLine[] }[];
  elementTraces: QtoElementTrace[];
  conservation: QtoConservationResult;
  evidenceGraph: EvidenceGraph<QtoEvidenceNode>;
}

export interface RunQtoOptions {
  /** If true, compute ready/derivable elements even when other elements are blocked. Default: false (strict). */
  allowPartial?: boolean;
  /** Conservation residual tolerance (default: 1e-6). */
  tolerance?: number;
}
