export * from './types.js';
export { validateQtoRuleSet, matchElementRules, matchOpeningRules } from './rule-schema.js';
export {
  compileQtoClauseCandidate,
  mergeReviewedClauseIntoRuleSet,
  type QtoClauseCandidateResult,
  type CompileQtoClauseOptions,
} from './clause-compiler.js';
export {
  lengthUnitToMetres,
  toMetres,
  computeWallOpeningRawAreaM2,
  unionAreaRects2D,
  analyzeWallOpenings,
  type Rect2D,
  type WallOpeningAnalysis,
} from './deduction-core.js';
export {
  polygon2DToJsts,
  shaftIntersectsSlabElevation,
  analyzeSlabOpenings,
  type SlabOpeningAnalysis,
} from './slab-deduction.js';
export {
  computeExplicitSectionAreaM2,
  polygonPerimeterM,
  computeElementTrace,
  computeOpeningTrace,
} from './quantity-core.js';
export {
  diffQtoReports,
  formatQtoDiffMarkdown,
  type QtoDiffMode,
  type QtoBoqLineDiff,
  type QtoElementDiff,
  type QtoDiffReport,
} from './diff.js';
export {
  DEFAULT_CONSERVATION_TOLERANCE,
  aggregateBoqLines,
  aggregateByLevel,
  verifyQtoConservation,
} from './conservation.js';
export { diagnoseQto } from './diagnose.js';
export { QTO_TOOL_VERSION, runQto } from './execute.js';
export { loadQtoModelSnapshot } from './model-adapter.js';
export {
  buildQtoSnapshotFromFiles,
  QTO_ELEMENT_TABLES,
  QTO_OPENING_TABLES,
  QTO_TYPE_FILES,
} from './snapshot-builder.js';
export {
  canonicalDigest,
  createQtoReplayBundle,
  replayQtoBundle,
  type QtoReplayDigests,
  type QtoReplayBundle,
  type QtoReplayVerification,
} from './replay.js';
export {
  runQtoStudy,
  replayQtoStudy,
  compareQtoStudies,
  type QtoStudySplit,
  type QtoStudyBoqCheck,
  type QtoStudyCase,
  type QtoStudyManifest,
  type QtoStudyCaseResult,
  type QtoStudyMetrics,
  type QtoStudyRun,
  type QtoStudyReplayResult,
  type QtoStudyComparison,
} from './study.js';
export {
  formatQtoReportMarkdown,
  formatQtoReportCsv,
  qtoDiagnoseCommand,
  qtoRunCommand,
  qtoDiffCommand,
  qtoReplayCommand,
  qtoStudyCommand,
} from './command.js';
