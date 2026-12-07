import { parseCsvText } from '../utils/csv-text.js';
import { openProjectText } from '../utils/project-package.js';
import type { ConditionalRequirementRule } from './conditional-requirement.js';
import { fingerprintText } from './fingerprint.js';
import { readModelCatalog, safeScopeSegment, type ObjectRef } from './model-catalog.js';
import { TOOL_EVIDENCE_PATH } from './reviewed-evidence.js';
import { checkWindowSillProtection, diagnoseWindowSillProtection, readWindowReviewEvidence, traceWindowAdmissions, windowDependencyDiagnosis } from './window-sill-protection.js';

// Match the editor's trimming before parsing, so old saved window fingerprints remain valid.
const reviewRows = (text: string) => parseCsvText(text.trim().split(/\r?\n/).map((line, index) =>
  index === 0 ? line : line.trim()).join('\n')).rows;

/** Evaluate JT-11 against an independently enumerated directory or archive inventory. */
export async function runWindowProject(project: string, rule: ConditionalRequirementRule, preflight?: boolean, targets?: readonly ObjectRef[]) {
  const readPackage = openProjectText(project);
  return runWindowProjectText(readPackage, rule, preflight, targets);
}

/** Use the same project adapter for on-disk packages and frozen text snapshots. */
export async function runWindowProjectText(readText: (path: string) => string | null | undefined,
  rule: ConditionalRequirementRule, preflight?: boolean, targets?: readonly ObjectRef[]) {
  if (targets && !preflight) throw new Error('指定外窗范围仅用于预检。');
  const read = (path: string) => readText(path)?.replace(/^\uFEFF/, '');
  const metadata = read('project_metadata.json') ?? null;
  const levelCsv = read('global/level.csv') ?? null;
  const rawEvidence = read(TOOL_EVIDENCE_PATH) ?? null;
  const revision = metadata ? JSON.parse(metadata)?.engineering_revision : undefined;
  const levels = reviewRows(levelCsv ?? '').map(row => ({
    id: row.id, name: row.name || row.number || row.id,
    elevation: row.elevation?.trim() && Number.isFinite(Number(row.elevation)) ? Number(row.elevation) : undefined,
    usage: row.usage || undefined, elevationBasis: row.elevation_basis || undefined,
    elevationSource: row.elevation_source || undefined, upperLevelId: row.upper_level_id || undefined,
  }));
  if (levels.some(level => !safeScopeSegment(level.id)) || new Set(levels.map(level => level.id)).size !== levels.length)
    throw new Error('楼层表有缺失、无效或重复的楼层 ID。');
  const inventory = await readModelCatalog(async path => read(path) ?? null, levels, ['window'], reviewRows);
  if (inventory.objects.size > 20_000) throw new Error('外窗对象超过 20,000 项。');
  // This is the editor snapshot layout when only a window rule is selected.
  const modelVersion = await fingerprintText(JSON.stringify([[metadata, levelCsv], null, null, rawEvidence, { windows: inventory.sources }]));
  const levelIndex = new Map(levels.map(level => [level.id, level]));
  const { evidence, guards, issue } = readWindowReviewEvidence(rawEvidence, revision);
  const base = { version: 1 as const, modelVersion };
  if (preflight) {
    const admissions = await diagnoseWindowSillProtection(rule, inventory, guards, levelIndex, evidence, issue, targets);
    const { feasibility, evidenceGraph } = traceWindowAdmissions(rule, modelVersion, admissions);
    return { mode: 'preflight' as const, ...base, ...(targets && { targets }), results: feasibility, evidenceGraphs: [evidenceGraph],
      dependencyDiagnoses: admissions.map(admission => windowDependencyDiagnosis(rule, modelVersion, admission)) };
  }
  const { results, feasibility, evidenceGraph, executionPlan, executionValidation } = await checkWindowSillProtection(rule, inventory, guards, modelVersion, levelIndex, evidence, issue);
  return { mode: 'execution' as const, ...base, results, feasibility: { ...base, results: feasibility }, evidenceGraphs: [evidenceGraph], executionValidations: [executionValidation],
    ...(executionPlan && { executionPlans: [executionPlan] }) };
}
