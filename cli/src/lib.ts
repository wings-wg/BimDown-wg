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
export { inspectPropertyModelEvidence, type PropertyModelEvidence } from './area/property-model-evidence.js';
export { runWindowProject } from './engineering/window-project.js';
export { validateEvidenceGraph, type DependencyNode, type EvidenceGraph } from './engineering/evidence-graph.js';
export { validateExecutionPlan, type Plan, type PlanNode, type ToolContract, type ValidationResult } from './engineering/execution-plan.js';
export type { WindowEvidenceGraph } from './engineering/window-sill-protection.js';
export type { ConditionalRequirementRule } from './engineering/conditional-requirement.js';

export { validateRule, diagnose, executeRule, STRUCTURAL_DESIGN_LIFE, type EngineeringRule, type EngineeringDatum, type Diagnostic } from './engineering/index.js';
export { executeAreaAllocation, type AreaAllocationCase } from './engineering/allocation.js';
export { executeSpaceOverlap, type SpaceOverlapCase } from './engineering/overlap.js';
export { diagnoseScalarRuleSet, runScalarRuleSet, type FeasibilityState, type ScalarRuleSet, type ScalarEvidenceSet } from './engineering/rule-set.js';
export { permitsPlan, type FeasibilityBlocker, type FeasibilityFinding, type FeasibilityReport } from './engineering/feasibility.js';
export { readModelCatalog, type ObjectRef, type ScopedObjectRow } from './engineering/model-catalog.js';
export { inspectEngineeringProject, verifyScalarProjectInventory } from './engineering/project-catalog.js';
export { diagnoseEngineeringBatch, runEngineeringBatch, type EngineeringBatch, type EngineeringToolContract } from './engineering/batch.js';
export { runEngineeringStudy, replayEngineeringStudy, compareEngineeringStudies, type EngineeringStudy, type EngineeringStudyRun } from './engineering/study.js';
export { runWindowStudy, replayWindowStudy, compareWindowStudies, type WindowStudy, type WindowStudyRun } from './engineering/window-study.js';
export { appendEngineeringUpdate, readEngineeringUpdates, type EngineeringUpdateEvent, type EngineeringUpdateLedger } from './engineering/updates.js';
export { checkInventoryCount, countClassifiedMembers } from './engineering/inventory-count.js';
