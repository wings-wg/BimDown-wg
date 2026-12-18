import { createHash } from 'node:crypto';
import {
  DEFAULT_VERTICAL_TOLERANCE_M,
  VERTICAL_INTERVAL_ALGORITHM_VERSION,
  classifySampleAgainstIntervals,
  intersectVerticalIntervals,
  type MetricInterval,
} from './vertical-intervals.js';

/**
 * V26 C1: Four strictly separated engineering concepts for linked spatial correspondence.
 * Discrete point sampling and vertical line intervals must never be converted into
 * 2D area ratios, 3D volume ratios, or confirmed correspondence / compliance conclusions.
 */
export type SpatialCorrespondenceConcept =
  | 'point-containment'
  | 'vertical-line-overlap'
  | 'solid-volume-overlap'
  | 'human-confirmed-correspondence';

export type CorrespondenceDirection = 'host-to-link' | 'link-to-host' | 'bidirectional';

export type SpatialConceptSpec = {
  readonly concept: SpatialCorrespondenceConcept;
  readonly unit: 'none' | 'm' | 'm3';
  readonly allowsAreaOrVolumeRatio: boolean;
  readonly requiresNativeSolid: boolean;
  readonly requiresHumanAdjudication: boolean;
  readonly description: string;
};

export const SPATIAL_CORRESPONDENCE_CONCEPTS: Readonly<Record<SpatialCorrespondenceConcept, SpatialConceptSpec>> = {
  'point-containment': {
    concept: 'point-containment',
    unit: 'none',
    allowsAreaOrVolumeRatio: false,
    requiresNativeSolid: false,
    requiresHumanAdjudication: false,
    description: 'v21–v23 离散点位包含观测，仅描述采样点，不推算面积/体积比例或整体对应。',
  },
  'vertical-line-overlap': {
    concept: 'vertical-line-overlap',
    unit: 'm',
    allowsAreaOrVolumeRatio: false,
    requiresNativeSolid: true,
    requiresHumanAdjudication: false,
    description: 'v24 固定 XY 竖向直线与空间实体的同轴交段长度（m），不推算三维交叠体积。',
  },
  'solid-volume-overlap': {
    concept: 'solid-volume-overlap',
    unit: 'm3',
    allowsAreaOrVolumeRatio: true,
    requiresNativeSolid: true,
    requiresHumanAdjudication: false,
    description: 'v25 三维实体布尔交叠体积（m³）及双向体积占比，需要独立实体求交证据。',
  },
  'human-confirmed-correspondence': {
    concept: 'human-confirmed-correspondence',
    unit: 'none',
    allowsAreaOrVolumeRatio: false,
    requiresNativeSolid: false,
    requiresHumanAdjudication: true,
    description: '经独立人工审核与裁决确认的空间对应（含拆分、合并、用途或规范适用性结论）。',
  },
};

export type ScopedSpatialRef = {
  placementPath: readonly string[];
  documentId: string;
  revision: string;
  phaseId: string;
  kind: 'room' | 'mep-space';
  objectId: string;
};

export type SpatialDiagnosticFindingCode =
  | 'one-to-many'
  | 'many-to-one'
  | 'one-way-hit'
  | 'geometry-conflict'
  | 'near-boundary'
  | 'missing-phase-map'
  | 'invalid-transform'
  | 'document-mismatch'
  | 'missing-solid'
  | 'ratio-from-samples-forbidden'
  | 'human-review-required';

export type SpatialDiagnosisStatus =
  | 'ready'
  | 'missing-data'
  | 'semantic-mismatch'
  | 'applicability-unconfirmed'
  | 'conflict'
  | 'indeterminate';

export type SpatialPairEvidenceInput = {
  source: ScopedSpatialRef;
  target: ScopedSpatialRef;
  direction: CorrespondenceDirection;
  phaseMapped: boolean;
  transformValid: boolean;
  documentMatched: boolean;
  /** Number of distinct targets hit by source in the same host phase (for one-to-many detection). */
  sourceDistinctTargetCount: number;
  /** Number of distinct sources hitting target in the same host phase (for many-to-one detection). */
  targetDistinctSourceCount: number;
  /** Whether a matching reverse-direction hit exists for the same pair. */
  hasReverseHit?: boolean;
  /** Discrete v23 sample observations at fixed XY (if any). */
  v23Samples?: ReadonlyArray<{ zM: number; sourceInside: boolean; targetInside: boolean }>;
  /** Optional v24 vertical line-interval evidence. */
  v24Vertical?: {
    status: 'not-requested' | 'unavailable' | 'extraction-failed' | 'completed';
    toleranceM?: number;
    sourceSegmentsM?: readonly MetricInterval[];
    targetSegmentsM?: readonly MetricInterval[];
  };
  /** Optional v25 3D solid volume evidence (not available from v21–v24). */
  v25Volume?: {
    status: 'unavailable' | 'extraction-failed' | 'completed';
    overlapM3?: number;
    sourceVolumeM3?: number;
    targetVolumeM3?: number;
  };
  /** Optional human review / adjudication record. */
  humanReview?: {
    confirmed: boolean;
    adjudication?: 'match' | 'split' | 'merge' | 'no-correspondence';
    reviewerId?: string;
  };
};

export type SpatialCorrespondenceDiagnosis = {
  concept: SpatialCorrespondenceConcept;
  direction: CorrespondenceDirection;
  sourceScopeKey: string;
  targetScopeKey: string;
  status: SpatialDiagnosisStatus;
  canEmitDefiniteAnswer: boolean;
  findings: SpatialDiagnosticFindingCode[];
  recomputedOverlapM?: number;
};

/**
 * Builds a collision-free scoped key so same-name rooms, same-number objects,
 * and repeated placements of the same linked document are never conflated.
 */
export function scopedSpatialKey(ref: ScopedSpatialRef): string {
  return JSON.stringify([
    [...ref.placementPath],
    ref.documentId,
    ref.revision,
    ref.phaseId,
    ref.kind,
    ref.objectId,
  ]);
}

/**
 * V26 C2: Diagnoses whether a linked spatial pair has sufficient, consistent evidence
 * to support a specific C1 concept. Missing evidence or conflicts always set
 * `canEmitDefiniteAnswer = false`.
 */
export function diagnoseSpatialCorrespondence(
  input: SpatialPairEvidenceInput,
  requestedConcept: SpatialCorrespondenceConcept,
  options?: { requestAreaOrVolumeRatio?: boolean },
): SpatialCorrespondenceDiagnosis {
  const findings: SpatialDiagnosticFindingCode[] = [];
  const addFinding = (code: SpatialDiagnosticFindingCode) => {
    if (!findings.includes(code)) findings.push(code);
  };

  const sourceScopeKey = scopedSpatialKey(input.source);
  const targetScopeKey = scopedSpatialKey(input.target);

  // Structural / integrity preconditions (negative-case gates)
  if (!input.phaseMapped) addFinding('missing-phase-map');
  if (!input.transformValid) addFinding('invalid-transform');
  if (!input.documentMatched) addFinding('document-mismatch');

  // Cardinality & directional diagnostics
  if (input.sourceDistinctTargetCount > 1) addFinding('one-to-many');
  if (input.targetDistinctSourceCount > 1) addFinding('many-to-one');
  if (input.hasReverseHit === false) addFinding('one-way-hit');

  // C1 semantic guard: never convert discrete sampling or 1D line segments into area/volume ratios
  const spec = SPATIAL_CORRESPONDENCE_CONCEPTS[requestedConcept];
  if (options?.requestAreaOrVolumeRatio && !spec.allowsAreaOrVolumeRatio) {
    addFinding('ratio-from-samples-forbidden');
  }

  let recomputedOverlapM: number | undefined;
  let verticalIndeterminate = false;

  if (requestedConcept === 'vertical-line-overlap') {
    const v24 = input.v24Vertical;
    if (!v24 || v24.status !== 'completed' || !v24.sourceSegmentsM || !v24.targetSegmentsM) {
      addFinding('missing-solid');
    } else {
      const tol = v24.toleranceM ?? DEFAULT_VERTICAL_TOLERANCE_M;
      const res = intersectVerticalIntervals(v24.sourceSegmentsM, v24.targetSegmentsM, tol);
      recomputedOverlapM = Number(res.totalOverlapM.toFixed(6));
      if (res.nearBoundary) addFinding('near-boundary');
      if (res.status === 'indeterminate') verticalIndeterminate = true;

      for (const sample of input.v23Samples ?? []) {
        const srcClass = classifySampleAgainstIntervals(sample.zM, res.source, tol);
        const tgtClass = classifySampleAgainstIntervals(sample.zM, res.target, tol);
        const srcConflict = (srcClass === 'inside' && !sample.sourceInside) ||
          (srcClass === 'outside' && sample.sourceInside);
        const tgtConflict = (tgtClass === 'inside' && !sample.targetInside) ||
          (tgtClass === 'outside' && sample.targetInside);
        if (srcConflict || tgtConflict) addFinding('geometry-conflict');
        else if (srcClass === 'near-boundary' || tgtClass === 'near-boundary') addFinding('near-boundary');
      }
    }
  } else if (requestedConcept === 'solid-volume-overlap') {
    const v25 = input.v25Volume;
    if (!v25 || v25.status !== 'completed' ||
        typeof v25.overlapM3 !== 'number' || !Number.isFinite(v25.overlapM3) || v25.overlapM3 < 0 ||
        typeof v25.sourceVolumeM3 !== 'number' || v25.sourceVolumeM3 <= 0 ||
        typeof v25.targetVolumeM3 !== 'number' || v25.targetVolumeM3 <= 0) {
      addFinding('missing-solid');
    }
  } else if (requestedConcept === 'human-confirmed-correspondence') {
    if (!input.humanReview?.confirmed || !input.humanReview.adjudication) {
      addFinding('human-review-required');
    }
  } else if (requestedConcept === 'point-containment') {
    if (!input.v23Samples || input.v23Samples.length === 0) {
      addFinding('missing-solid');
    }
  }

  let status: SpatialDiagnosisStatus = 'ready';
  if (findings.includes('ratio-from-samples-forbidden')) {
    status = 'semantic-mismatch';
  } else if (findings.includes('document-mismatch') || findings.includes('invalid-transform') ||
      findings.includes('geometry-conflict')) {
    status = 'conflict';
  } else if (findings.includes('missing-phase-map') || findings.includes('missing-solid')) {
    status = 'missing-data';
  } else if (findings.includes('human-review-required')) {
    status = 'applicability-unconfirmed';
  } else if (verticalIndeterminate) {
    status = 'indeterminate';
  }

  return {
    concept: requestedConcept,
    direction: input.direction,
    sourceScopeKey,
    targetScopeKey,
    status,
    canEmitDefiniteAnswer: status === 'ready',
    findings,
    ...(recomputedOverlapM !== undefined && status === 'ready' ? { recomputedOverlapM } : {}),
  };
}

export type SpatialAdjudicationDecision =
  | 'match'
  | 'split'
  | 'merge'
  | 'no-correspondence'
  | 'insufficient-evidence';

export const SPATIAL_ADJUDICATION_DECISIONS: readonly SpatialAdjudicationDecision[] = [
  'match',
  'split',
  'merge',
  'no-correspondence',
  'insufficient-evidence',
] as const;

export type SpatialAnnotationRecord = {
  pairDigest: string;
  reviewerId: string;
  decision: SpatialAdjudicationDecision;
  note?: string;
};

export type SpatialAdjudicationRecord = {
  pairDigest: string;
  adjudicatorId: string;
  decision: SpatialAdjudicationDecision;
  resolvedDisagreement: boolean;
  rationale: string;
};

export type SpatialReviewStatus =
  | 'pending-human-review'
  | 'in-review'
  | 'needs-adjudication'
  | 'adjudicated';

export type SpatialReviewChecklistItem = {
  pairDigest: string;
  concept: SpatialCorrespondenceConcept;
  direction: CorrespondenceDirection;
  status: SpatialDiagnosisStatus;
  canEmitDefiniteAnswer: boolean;
  findings: SpatialDiagnosticFindingCode[];
  recomputedOverlapM: number | null;
  reviewerA: SpatialAnnotationRecord | null;
  reviewerB: SpatialAnnotationRecord | null;
  adjudication: SpatialAdjudicationRecord | null;
};

export type SpatialReviewChecklist = {
  schemaVersion: 'v26-review-checklist@1';
  projectGroup: string;
  algorithmVersion: typeof VERTICAL_INTERVAL_ALGORITHM_VERSION;
  reviewStatus: SpatialReviewStatus;
  totalPairs: number;
  byStatus: Record<SpatialDiagnosisStatus, number>;
  items: SpatialReviewChecklistItem[];
};

/**
 * Builds a de-identified review checklist for independent dual-annotator adjudication.
 * Raw UniqueIds, names, paths, and coordinates are hashed into `pairDigest` and never copied out.
 */
export function buildSpatialReviewChecklist(
  projectGroup: string,
  diagnoses: readonly SpatialCorrespondenceDiagnosis[],
): SpatialReviewChecklist {
  if (!projectGroup.trim()) throw new Error('项目组标识不能为空');
  const byStatus: Record<SpatialDiagnosisStatus, number> = {
    ready: 0,
    'missing-data': 0,
    'semantic-mismatch': 0,
    'applicability-unconfirmed': 0,
    conflict: 0,
    indeterminate: 0,
  };
  const items: SpatialReviewChecklistItem[] = diagnoses.map(d => {
    byStatus[d.status]++;
    const pairDigest = createHash('sha256')
      .update(JSON.stringify([d.concept, d.direction, d.sourceScopeKey, d.targetScopeKey]))
      .digest('hex')
      .slice(0, 16);
    return {
      pairDigest,
      concept: d.concept,
      direction: d.direction,
      status: d.status,
      canEmitDefiniteAnswer: d.canEmitDefiniteAnswer,
      findings: [...d.findings],
      recomputedOverlapM: d.canEmitDefiniteAnswer && d.recomputedOverlapM !== undefined ? d.recomputedOverlapM : null,
      reviewerA: null,
      reviewerB: null,
      adjudication: null,
    };
  });
  return {
    schemaVersion: 'v26-review-checklist@1',
    projectGroup,
    algorithmVersion: VERTICAL_INTERVAL_ALGORITHM_VERSION,
    reviewStatus: 'pending-human-review',
    totalPairs: items.length,
    byStatus,
    items,
  };
}

const isDecision = (v: unknown): v is SpatialAdjudicationDecision =>
  typeof v === 'string' && (SPATIAL_ADJUDICATION_DECISIONS as readonly string[]).includes(v);

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

function assertChecklistSchema(checklist: SpatialReviewChecklist) {
  if (!checklist || checklist.schemaVersion !== 'v26-review-checklist@1' || !Array.isArray(checklist.items)) {
    throw new Error('复核清单格式或版本无效');
  }
}

export type SpatialAnnotationMergeSummary = {
  totalPairs: number;
  bothAnnotated: number;
  agreed: number;
  disagreed: number;
  pending: number;
  agreementRate: number | null;
  disagreedPairs: string[];
};

/**
 * Merges independent annotations from Reviewer A and Reviewer B into a checklist
 * without mutating the input. Enforces distinct reviewer IDs and reports disagreements.
 */
export function mergeSpatialAnnotations(
  checklist: SpatialReviewChecklist,
  reviewerABatch: readonly SpatialAnnotationRecord[],
  reviewerBBatch: readonly SpatialAnnotationRecord[],
): { checklist: SpatialReviewChecklist; summary: SpatialAnnotationMergeSummary } {
  assertChecklistSchema(checklist);
  const items: SpatialReviewChecklistItem[] = checklist.items.map(item => ({
    ...item,
    findings: [...item.findings],
    reviewerA: item.reviewerA ? { ...item.reviewerA } : null,
    reviewerB: item.reviewerB ? { ...item.reviewerB } : null,
    adjudication: item.adjudication ? { ...item.adjudication } : null,
  }));
  const byDigest = new Map<string, SpatialReviewChecklistItem>(items.map(i => [i.pairDigest, i]));

  const applyBatch = (batch: readonly SpatialAnnotationRecord[], slot: 'reviewerA' | 'reviewerB') => {
    const seen = new Set<string>();
    for (const rec of batch) {
      if (!rec || !nonEmpty(rec.pairDigest) || !nonEmpty(rec.reviewerId) || !isDecision(rec.decision)) {
        throw new Error(`标注记录无效（${slot}）`);
      }
      if (seen.has(rec.pairDigest)) throw new Error(`标注批次中存在重复配对：${rec.pairDigest}`);
      seen.add(rec.pairDigest);
      const item = byDigest.get(rec.pairDigest);
      if (!item) throw new Error(`标注记录指向未知配对：${rec.pairDigest}`);
      item[slot] = {
        pairDigest: rec.pairDigest,
        reviewerId: rec.reviewerId.trim(),
        decision: rec.decision,
        ...(rec.note !== undefined ? { note: rec.note } : {}),
      };
    }
  };

  applyBatch(reviewerABatch, 'reviewerA');
  applyBatch(reviewerBBatch, 'reviewerB');

  let bothAnnotated = 0;
  let agreed = 0;
  let disagreed = 0;
  let pending = 0;
  let anyAnnotated = false;
  const disagreedPairs: string[] = [];

  for (const item of items) {
    if (item.reviewerA || item.reviewerB) anyAnnotated = true;
    if (item.reviewerA && item.reviewerB) {
      if (item.reviewerA.reviewerId === item.reviewerB.reviewerId) {
        throw new Error(`配对 ${item.pairDigest} 的双人标注不能由同一审阅人完成`);
      }
      bothAnnotated++;
      if (item.reviewerA.decision === item.reviewerB.decision) {
        agreed++;
      } else {
        disagreed++;
        disagreedPairs.push(item.pairDigest);
      }
    } else {
      pending++;
    }
  }

  const allAdjudicated = items.length > 0 && items.every(i => i.adjudication !== null);
  const reviewStatus: SpatialReviewStatus = allAdjudicated
    ? 'adjudicated'
    : !anyAnnotated
      ? 'pending-human-review'
      : disagreed > 0
        ? 'needs-adjudication'
        : 'in-review';

  return {
    checklist: {
      ...checklist,
      reviewStatus,
      items,
    },
    summary: {
      totalPairs: items.length,
      bothAnnotated,
      agreed,
      disagreed,
      pending,
      agreementRate: bothAnnotated > 0 ? Number((agreed / bothAnnotated).toFixed(6)) : null,
      disagreedPairs,
    },
  };
}

export type SpatialAdjudicationSummary = {
  totalPairs: number;
  adjudicatedCount: number;
  remainingCount: number;
  resolvedDisagreements: number;
  overriddenDiagnostics: number;
  readyForRelease: boolean;
};

/**
 * Applies adjudication records onto a dual-annotated checklist.
 * Blocks adjudication if either annotator is missing, rejects semantic-mismatch -> match,
 * and requires non-empty rationale for disagreements or diagnostic overrides.
 */
export function adjudicateSpatialChecklist(
  checklist: SpatialReviewChecklist,
  adjudications: readonly SpatialAdjudicationRecord[],
): { checklist: SpatialReviewChecklist; summary: SpatialAdjudicationSummary } {
  assertChecklistSchema(checklist);
  const items: SpatialReviewChecklistItem[] = checklist.items.map(item => ({
    ...item,
    findings: [...item.findings],
    reviewerA: item.reviewerA ? { ...item.reviewerA } : null,
    reviewerB: item.reviewerB ? { ...item.reviewerB } : null,
    adjudication: item.adjudication ? { ...item.adjudication } : null,
  }));
  const byDigest = new Map<string, SpatialReviewChecklistItem>(items.map(i => [i.pairDigest, i]));
  const seen = new Set<string>();

  for (const adj of adjudications) {
    if (!adj || !nonEmpty(adj.pairDigest) || !nonEmpty(adj.adjudicatorId) ||
        !isDecision(adj.decision) || typeof adj.resolvedDisagreement !== 'boolean' ||
        typeof adj.rationale !== 'string') {
      throw new Error('裁决记录格式无效');
    }
    if (seen.has(adj.pairDigest)) throw new Error(`裁决批次中存在重复配对：${adj.pairDigest}`);
    seen.add(adj.pairDigest);
    const item = byDigest.get(adj.pairDigest);
    if (!item) throw new Error(`裁决记录指向未知配对：${adj.pairDigest}`);
    if (!item.reviewerA || !item.reviewerB) {
      throw new Error(`配对 ${adj.pairDigest} 尚未完成双人独立标注，不能裁决`);
    }
    if (item.reviewerA.reviewerId === item.reviewerB.reviewerId) {
      throw new Error(`配对 ${adj.pairDigest} 的双人标注不能由同一审阅人完成`);
    }
    const hasDisagreement = item.reviewerA.decision !== item.reviewerB.decision;
    if (hasDisagreement && (!adj.resolvedDisagreement || !adj.rationale.trim())) {
      throw new Error(`配对 ${adj.pairDigest} 存在双人分歧，必须标记 resolvedDisagreement 并填写裁决理由`);
    }
    if (item.status === 'semantic-mismatch' && adj.decision === 'match') {
      throw new Error(`配对 ${adj.pairDigest} 存在 C1 语义不匹配，禁止裁决为 match`);
    }
    if ((item.status === 'missing-data' || item.status === 'conflict') && adj.decision === 'match' && !adj.rationale.trim()) {
      throw new Error(`配对 ${adj.pairDigest} 存在缺证或冲突诊断，覆写为 match 必须填写裁决理由`);
    }
    item.adjudication = {
      pairDigest: adj.pairDigest,
      adjudicatorId: adj.adjudicatorId.trim(),
      decision: adj.decision,
      resolvedDisagreement: adj.resolvedDisagreement,
      rationale: adj.rationale.trim(),
    };
  }

  let adjudicatedCount = 0;
  let resolvedDisagreements = 0;
  let overriddenDiagnostics = 0;
  let unresolvedDisagreements = 0;

  for (const item of items) {
    if (item.adjudication) {
      adjudicatedCount++;
      if (item.adjudication.resolvedDisagreement) resolvedDisagreements++;
      if ((item.status === 'missing-data' || item.status === 'conflict') && item.adjudication.decision === 'match') {
        overriddenDiagnostics++;
      }
    } else if (item.reviewerA && item.reviewerB && item.reviewerA.decision !== item.reviewerB.decision) {
      unresolvedDisagreements++;
    }
  }

  const remainingCount = items.length - adjudicatedCount;
  const readyForRelease = items.length > 0 && remainingCount === 0;
  const reviewStatus: SpatialReviewStatus = readyForRelease
    ? 'adjudicated'
    : unresolvedDisagreements > 0
      ? 'needs-adjudication'
      : 'in-review';

  return {
    checklist: {
      ...checklist,
      reviewStatus,
      items,
    },
    summary: {
      totalPairs: items.length,
      adjudicatedCount,
      remainingCount,
      resolvedDisagreements,
      overriddenDiagnostics,
      readyForRelease,
    },
  };
}

const CHECKLIST_LEAK_PATTERNS: readonly { name: string; regex: RegExp }[] = [
  { name: 'host-path', regex: /(?:\/Users\/|\/home\/|[A-Za-z]:\\\\)/ },
  { name: 'source-extension', regex: /\.(?:rvt|ifc|dwg)\b/i },
  { name: 'raw-uuid', regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
];

export type ChecklistReleaseValidationOptions = {
  /** Optional mapping from projectGroup -> split for cross-split isolation verification. */
  groupSplits?: Record<string, 'train' | 'val' | 'test'>;
  /** Extra forbidden substrings that must fail de-identification audit. */
  forbidPatterns?: readonly string[];
};

export type ChecklistReleaseValidationReport = {
  ok: boolean;
  totalChecklists: number;
  totalPairs: number;
  adjudicatedPairs: number;
  issues: string[];
  byDecision: Record<SpatialAdjudicationDecision, number>;
  byGroup: Record<string, number>;
};

/**
 * Release gate for adjudicated V26 spatial review checklists:
 * verifies completeness, distinct dual annotators, semantic-mismatch guards,
 * de-identification, and optional cross-split project-group / pair isolation.
 */
export function validateAdjudicatedChecklistForRelease(
  checklists: readonly SpatialReviewChecklist[],
  options?: ChecklistReleaseValidationOptions,
): ChecklistReleaseValidationReport {
  const issues: string[] = [];
  const byDecision: Record<SpatialAdjudicationDecision, number> = {
    match: 0,
    split: 0,
    merge: 0,
    'no-correspondence': 0,
    'insufficient-evidence': 0,
  };
  const byGroup: Record<string, number> = {};
  let totalPairs = 0;
  let adjudicatedPairs = 0;

  if (!checklists.length) {
    issues.push('至少需要一份复核清单');
  }

  const groupSplitMap = options?.groupSplits ?? {};
  const splitPairDigests = new Map<string, Set<string>>();

  for (const [idx, checklist] of checklists.entries()) {
    if (!checklist || checklist.schemaVersion !== 'v26-review-checklist@1' || !Array.isArray(checklist.items)) {
      issues.push(`清单 #${idx + 1} 格式或版本无效`);
      continue;
    }
    if (!nonEmpty(checklist.projectGroup)) {
      issues.push(`清单 #${idx + 1} 缺少项目组标识`);
    } else {
      byGroup[checklist.projectGroup] = (byGroup[checklist.projectGroup] ?? 0) + checklist.items.length;
    }

    const serialized = JSON.stringify(checklist);
    for (const pat of CHECKLIST_LEAK_PATTERNS) {
      if (pat.regex.test(serialized)) {
        issues.push(`清单 #${idx + 1} 脱敏检查失败（命中 ${pat.name}）`);
      }
    }
    for (const token of options?.forbidPatterns ?? []) {
      if (token && serialized.includes(token)) {
        issues.push(`清单 #${idx + 1} 脱敏检查失败（命中禁用词）`);
      }
    }

    if (checklist.reviewStatus !== 'adjudicated') {
      issues.push(`清单 #${idx + 1} 状态为 ${checklist.reviewStatus}，尚未完成全部裁决`);
    }

    const split = groupSplitMap[checklist.projectGroup];
    if (options?.groupSplits && !split) {
      issues.push(`清单 #${idx + 1} 的项目组未在 groupSplits 中声明切分集合`);
    }

    for (const item of checklist.items) {
      totalPairs++;
      if (!item.reviewerA || !item.reviewerB) {
        issues.push(`清单 #${idx + 1} 配对 ${item.pairDigest} 缺少双人标注`);
      } else if (item.reviewerA.reviewerId === item.reviewerB.reviewerId) {
        issues.push(`清单 #${idx + 1} 配对 ${item.pairDigest} 双人标注为同一审阅人`);
      }
      if (!item.adjudication) {
        issues.push(`清单 #${idx + 1} 配对 ${item.pairDigest} 缺少裁决记录`);
      } else {
        adjudicatedPairs++;
        byDecision[item.adjudication.decision]++;
        if (item.status === 'semantic-mismatch' && item.adjudication.decision === 'match') {
          issues.push(`清单 #${idx + 1} 配对 ${item.pairDigest} 语义不匹配但被裁决为 match`);
        }
        if (item.reviewerA && item.reviewerB && item.reviewerA.decision !== item.reviewerB.decision &&
            (!item.adjudication.resolvedDisagreement || !item.adjudication.rationale.trim())) {
          issues.push(`清单 #${idx + 1} 配对 ${item.pairDigest} 分歧未提供有效仲裁说明`);
        }
      }
      if (split) {
        for (const [otherSplit, digests] of splitPairDigests.entries()) {
          if (otherSplit !== split && digests.has(item.pairDigest)) {
            issues.push(`配对 ${item.pairDigest} 跨集合重复出现（${otherSplit} 与 ${split}）`);
          }
        }
        if (!splitPairDigests.has(split)) splitPairDigests.set(split, new Set());
        splitPairDigests.get(split)!.add(item.pairDigest);
      }
    }
  }

  return {
    ok: issues.length === 0,
    totalChecklists: checklists.length,
    totalPairs,
    adjudicatedPairs,
    issues,
    byDecision,
    byGroup,
  };
}
