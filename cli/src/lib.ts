/**
 * bimdown-cli library entry — for programmatic use by AI agents and scripts.
 *
 * Usage:
 *   import {
 *     readBimDownGeometry, writeBimDownGeometry,
 *     readFeatureCollection, writeFeatureCollection,
 *     geoJsonToJsts, jstsToGeoJson,
 *     GeometryFactory, Coordinate,
 *   } from 'bimdown-cli';
 */

export {
  readBimDownGeometry,
  writeBimDownGeometry,
  readFeatureCollection,
  writeFeatureCollection,
  geoJsonToJsts,
  jstsToGeoJson,
  type BimDownGeometry,
  type GeometryMap,
} from './geo/index.js';

// Re-export JSTS classes so consumers don't need a separate jsts dependency
export {
  Coordinate,
  GeometryFactory,
} from './geo/jsts-exports.js';

// Low-level GeoJSON parsing utilities
export {
  parseGeoJsonFile,
  stringifyFeatureCollection,
  extractLineGeometry,
  extractPointGeometry,
  extractPolygonGeometry,
  geometryBounds,
  featureId,
  type BimDownFeature,
  type BimDownFeatureCollection,
  type BimDownFeatureProperties,
  type GeoJsonGeometry,
  type PointGeometryJson,
  type LineStringGeometryJson,
  type PolygonGeometryJson,
  type Position,
  type ArcParams,
  type LineGeometry,
  type PointGeometry,
  type PolygonGeometry,
} from './utils/geojson.js';

// Element types: load a project's catalog, resolve effective params and layers
export {
  loadCatalog,
  catalogFromRows,
  effectiveRow,
  effectiveRows,
  resolvedLayers,
  projectElementLayers,
  typeValues,
  typeParamFields,
  layerTotal,
  type TypeCatalog,
  type ElementType,
  type TypeLayer,
  type ResolvedLayer,
  type ElementLayers,
} from './catalog/index.js';

// IFC → BimDown import (pass an initialised web-ifc IfcAPI; no file system)
export {
  importIfc,
  formatReport,
  sniffIfc,
  IfcImportError,
  type ImportIfcOptions,
  type ImportResult,
  type ImportReport,
  type ImportProgress,
  type ImportPhase,
  type ClassReport,
  type ImportErrorCode,
} from './ifc-import/index.js';

export { calculateAreas, polygonArea, type AreaInput, type AreaPart, type AllocationNode, type AllocationGroup } from "./area/index.js";

export { inferAreaFactor, type AreaFeatures, type FactorDecision } from "./area/factor.js";

export { calculateProjectAreas, calculateShanghaiPropertyProject, inspectPropertyModelProject, type ProjectAreaConfig } from "./area/project.js";
export { executeShanghaiPropertyArea, inspectShanghaiPropertyArea, SHANGHAI_ENTRANCE_PROFILE, type ShanghaiPropertyPlan } from './area/shanghai-property.js';
export { comparePublishedPropertyResults, type PublishedPropertyResults } from './area/property-published-results.js';
export { inspectPropertySpecialUseLedger, type PropertySpecialUseLedger } from './area/property-special-use.js';
export { reconcilePropertyProject, type PropertyProjectSummary } from './area/property-project-summary.js';
export { inspectPropertyFloorCoverage, type PropertyFloorCoverage } from './area/property-floor-coverage.js';
export { comparePropertyBalances } from './area/property-balance-comparison.js';
export { renderPropertySurveyDraft } from './area/property-survey-draft.js';
export { assembleParcelSurveys, packageParcelSurveys, type ParcelSurveyRoster } from './area/property-survey-bundle.js';
export { allocateParcelCommonArea, type ParcelAllocationPlan } from './area/parcel-allocation.js';
export { compareSurveyVersions, inspectSurveyVersion, parseSurveyHistory, type SurveyHistory } from './area/property-survey-history.js';
export { previewPropertyMeasurementImport, propertyMeasurementHeaders } from './area/property-measurement-import.js';
export { inspectPropertyModelEvidence, type PropertyModelEvidence } from './area/property-model-evidence.js';
export { freezeDoorFireRule, validateDoorFireRule, evaluateDoorFireDesign, mergeDoorFireReviews, type DoorFireReview, type DoorFireRule, type DoorFireReviews } from './engineering/door-fire-check.js';
export { DOOR_FIRE_REVIEW_PATH, parseDoorFireReviewStore, findDoorFireProjectReview,
  readDoorFireProjectReviews, saveDoorFireProjectReviews } from './engineering/door-fire-review-store.js';
export { verifyDoorFireReviewUpdate, type DoorFireReviewUpdate } from './engineering/door-fire-update.js';
export { compareDoorFireReplays } from './engineering/door-fire-comparison.js';
export { createDoorFireReplay, replayDoorFireDesign, type DoorFireReplay } from './engineering/door-fire-replay.js';
export { captureDoorFireProjectText, diagnoseDoorFireProjectText, type DoorFireFinding } from './engineering/door-fire-preflight.js';
export { runWindowProject } from './engineering/window-project.js';
export { validateEvidenceGraph, type DependencyNode, type EvidenceGraph } from './engineering/evidence-graph.js';
export { validateBoundPlan, validateExecutionPlan, type BoundPlan, type Plan, type PlanNode, type ToolContract, type ValidationResult } from './engineering/execution-plan.js';
export { validateExecutionOutputs, validateReportGraph, validateReplayDigest,
  type ExecutionRecord, type ExecutionPostValidation } from './engineering/execution-validation.js';
export type { WindowEvidenceGraph } from './engineering/window-sill-protection.js';
export { compileWindowRuleV1, validateWindowRuleVersion,
  type ConditionalRequirementRule, type WindowRuleSourceV1 } from './engineering/conditional-requirement.js';
export { compileClearHeightRuleV1, validateClearHeightRuleVersion, type ClearHeightRule } from './engineering/clear-height.js';
export { compileDoorWidthRuleV1, validateDoorWidthRuleVersion, type DoorWidthRule } from './engineering/door-width-rule.js';
export { compileStairHeadroomRuleV1, validateStairHeadroomRuleVersion, type ComponentMinimumRule } from './engineering/stair-headroom-rule.js';
export { compileStretcherElevatorRuleV1, validateGroupedCountRuleVersion, type GroupedCountRule } from './engineering/grouped-count-rule.js';
export type { RuleSourceInputV1 } from './engineering/rule-source.js';
export {
  auditRulePackageSemantics,
  checkRuleBindingFreshness,
  compileRulePackageV1,
  verifyRulePackageV1,
  type RuleBindingCheckResult,
  type RuleBindingFreshnessStatus,
  type RulePackageEntryV1,
  type RulePackageV1,
  type RuleSemanticAuditIssue,
  type RuleSemanticConflictCode,
  type RuleSemanticSummary,
} from './engineering/rule-package.js';

export { validateRule, diagnose, executeRule, STRUCTURAL_DESIGN_LIFE, type EngineeringRule, type EngineeringDatum, type Diagnostic } from './engineering/index.js';
export { executeAreaAllocation, type AreaAllocationCase } from './engineering/allocation.js';
export { executeSpaceOverlap, type SpaceOverlapCase } from './engineering/overlap.js';
export { diagnoseScalarRuleSet, runScalarRuleSet, type FeasibilityState, type ScalarRuleSet, type ScalarEvidenceSet } from './engineering/rule-set.js';
export { buildFeasibilityWorklist, permitsPlan, type FeasibilityAction, type FeasibilityBlocker, type FeasibilityFinding,
  type FeasibilityReport } from './engineering/feasibility.js';
export { readModelCatalog, type ObjectRef, type ScopedObjectRow } from './engineering/model-catalog.js';
export { readProjectCapabilities, type ProjectCapabilityContext } from './engineering/project-capabilities.js';
export { diagnoseDoorFireProject, inspectEngineeringProject, verifyScalarProjectInventory } from './engineering/project-catalog.js';
export { diagnoseEngineeringBatch, runEngineeringBatch, type EngineeringBatch, type EngineeringToolContract } from './engineering/batch.js';
export { runEngineeringStudy, replayEngineeringStudy, compareEngineeringStudies, type EngineeringStudy, type EngineeringStudyRun } from './engineering/study.js';
export { runWindowStudy, replayWindowStudy, compareWindowStudies, type WindowStudy, type WindowStudyRun } from './engineering/window-study.js';
export { appendEngineeringUpdate, readEngineeringUpdates, type EngineeringUpdateEvent, type EngineeringUpdateLedger } from './engineering/updates.js';
export { compileSlabCover, evaluateSlabCover, verifySlabCoverUpdate, type SlabCoverTarget } from './engineering/slab-cover.js';
export { compileSlabConcreteGrade, evaluateSlabConcreteGrade, verifySlabConcreteGradeUpdate } from './engineering/slab-concrete-grade.js';
export { verifyWindowGuardUpdate, type WindowGuardSupplement } from './engineering/window-guard-update.js';
export { checkInventoryCount, countClassifiedMembers } from './engineering/inventory-count.js';

export {
  analyzeCrossObjectImpact,
  diagnoseDependencies,
  rediagnoseAfterSupplement,
  type CrossObjectImpactItem,
  type DependencyIssue,
  type FeasibilityNode,
  type ObjectFeasibilityEntry,
  type RediagnosisDelta,
} from './engineering/feasibility-graph.js';
export {
  diagnoseWindowProtection,
  type WindowApplicabilityInput,
  type WindowFeasibilityInput,
  type WindowGuardEvidenceInput,
  type WindowSillBasis,
  type WindowSillEvidenceInput,
  type WindowType,
} from './engineering/window-feasibility-plan.js';
export { diagnoseSlabThickness, runSlabThicknessPlan, type SlabThicknessInput } from './engineering/slab-thickness-plan.js';
export { slabModelCandidate } from './engineering/slab-model-candidate.js';
export { compileSlabThicknessRuleV1, validateSlabThicknessRuleVersion, type SlabThicknessRuleV1 } from './engineering/slab-thickness-rule.js';

export {
  validateQtoRuleSet,
  compileQtoClauseCandidate,
  mergeReviewedClauseIntoRuleSet,
  loadQtoModelSnapshot,
  buildQtoSnapshotFromFiles,
  diagnoseQto,
  runQto,
  diffQtoReports,
  createQtoReplayBundle,
  replayQtoBundle,
  runQtoStudy,
  replayQtoStudy,
  compareQtoStudies,
  formatQtoReportMarkdown,
  formatQtoReportCsv,
  formatQtoDiffMarkdown,
  QTO_TOOL_VERSION,
  type QtoModelSnapshot,
  type QtoElementRecord,
  type QtoOpeningRecord,
  type QtoRuleSet,
  type QtoItemRule,
  type QtoFeasibilityReport,
  type QtoReport,
  type QtoBoqLine,
  type QtoElementTrace,
  type QtoConservationResult,
  type QtoDiffReport,
  type QtoReplayBundle,
  type QtoReplayVerification,
  type RunQtoOptions,
} from './qto/index.js';
export { buildProjectCandidates } from './bim-dataset/project.js';
export { buildCandidateTrace, packageProjectDataset, type DatasetSplit, type PackageOptions, type PackageView, type PackagedRow,
  type PreferenceRow, type RlvrRow } from './bim-dataset/package.js';
export { PROJECT_TOOLSET, executePlan, referencePlan, toolCatalog, verifiedReferencePlan, type PlanExecution, type PlanStep } from './bim-dataset/pal-tools.js';
export { REWARD_VERSION, projectMessages, scoreAnswer, scoreProjectResponse, type ProjectScore, type ProjectView } from './bim-dataset/project-reward.js';
export { buildPreferencePairs, type PreferencePair } from './bim-dataset/preference.js';
export { evaluateProjectSplit, loadProjectSplit, type ProjectEvalRow } from './bim-dataset/project-evaluate.js';
export { buildViewAlignment, type AlignedViewObject, type PixelBox, type ViewAlignmentCandidate, type ViewAlignmentResult } from './bim-dataset/view-alignment.js';
export { buildChangePairs, type ChangeCandidate, type ChangeEvent, type ChangeKind, type FieldDelta } from './bim-dataset/change-pairs.js';
export { replayAgentOperation, type AgentOperation, type SandboxOptions, type SandboxReplayResult } from './bim-dataset/agent-sandbox.js';
export { auditProjectReview, validateProjectSplits } from './bim-dataset/audit.js';
export { analyzeDatasetFailures } from './bim-dataset/failures.js';
export { buildCounterfactuals, evaluateCounterfactuals } from './bim-dataset/counterfactual.js';
export { auditGeometry } from './bim-dataset/geometry-audit.js';
export { syntheticRoom, generateSyntheticIfc } from './bim-dataset/synthetic-ifc.js';
export { buildSlabBatch } from './bim-dataset/slab-batch.js';
export { curateProject } from './bim-dataset/curate.js';
export {
  DEFAULT_VERTICAL_TOLERANCE_M,
  VERTICAL_INTERVAL_ALGORITHM_VERSION,
  classifySampleAgainstIntervals,
  convertIntervalsToMetres,
  intersectVerticalIntervals,
  normalizeIntervals,
  type IntervalIntersectionResult,
  type IntervalIntersectionStatus,
  type IntervalUnit,
  type MetricInterval,
  type NormalizedIntervalSet,
  type RawIntervalInput,
  type SampleIntervalClassification,
} from './bim-dataset/vertical-intervals.js';
export {
  SPATIAL_ADJUDICATION_DECISIONS,
  SPATIAL_CORRESPONDENCE_CONCEPTS,
  adjudicateSpatialChecklist,
  buildSpatialReviewChecklist,
  diagnoseSpatialCorrespondence,
  mergeSpatialAnnotations,
  scopedSpatialKey,
  validateAdjudicatedChecklistForRelease,
  type ChecklistReleaseValidationOptions,
  type ChecklistReleaseValidationReport,
  type CorrespondenceDirection,
  type ScopedSpatialRef,
  type SpatialAdjudicationDecision,
  type SpatialAdjudicationRecord,
  type SpatialAdjudicationSummary,
  type SpatialAnnotationMergeSummary,
  type SpatialAnnotationRecord,
  type SpatialConceptSpec,
  type SpatialCorrespondenceConcept,
  type SpatialCorrespondenceDiagnosis,
  type SpatialDiagnosisStatus,
  type SpatialDiagnosticFindingCode,
  type SpatialPairEvidenceInput,
  type SpatialReviewChecklist,
  type SpatialReviewChecklistItem,
  type SpatialReviewStatus,
} from './bim-dataset/spatial-correspondence.js';
export {
  compareVerticalRegression,
  formatVerticalRegressionMarkdown,
  type CandidateDiffSummary,
  type CompareVerticalRegressionOptions,
  type GraphDiffSummary,
  type PalPlanDiffSummary,
  type RegressionRunMetrics,
  type VerticalRegressionReport,
  type VerticalTerminalTotals,
} from './bim-dataset/regression-report.js';
export {
  CUBIC_FEET_TO_CUBIC_METRES,
  DEFAULT_VOLUME_TOLERANCE_M3,
  SOLID_VOLUME_ALGORITHM_VERSION,
  aabbsIntersect,
  crossCheckSpatialLayers,
  isValidAabb,
  screenSpatialBboxCandidates,
  transformAabbCorners,
  transformPoint3D,
  verifyMultiTargetUnionCoverage,
  verifyVolumeOverlapMetrics,
  type Aabb3D,
  type BboxScreeningResult,
  type CrossLayerConsistency,
  type MultiTargetUnionCheckResult,
  type RigidTransform3D,
  type ScreenedSpatialCandidate,
  type SolidCandidateSource,
  type SolidOverlapRelationClass,
  type SpatialBboxEntry,
  type Vec3,
  type VerifiedVolumeOverlap,
  type VolumeOverlapInput,
} from './bim-dataset/solid-overlap.js';
export {
  TOKEN_ESTIMATE_METHOD,
  checkCuratedDataset,
  estimateMessageTokens,
  type CheckCuratedOptions,
  type CuratedReadinessReport,
  type LengthStats,
} from './bim-dataset/train-readiness.js';
