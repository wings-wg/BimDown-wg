import type { EngineeringDatum } from './index.js';
import type { ScalarEvidenceSet } from './rule-set.js';
import { evidenceEnvelopeStatus, objectId } from './model-catalog.js';
import { textPresent, type ToolMeasurement } from './tool-recipes.js';

export const TOOL_EVIDENCE_PATH = 'engineering_evidence.json';
export class StaleEvidenceError extends Error {}
type ObjectRef = EngineeringDatum['object'];
type Target = ScalarEvidenceSet['targets'][number];
type Applicable = Target['applicability'][number] & { object: ObjectRef; applicability: string;
  dwellingCountBasis?: unknown; windowKind?: unknown; roomReviewFingerprint?: unknown; windowReviewFingerprint?: unknown; doorReviewFingerprint?: unknown; stairReviewFingerprint?: unknown; overlapRoomFingerprint?: unknown; toolReviewFingerprint?: unknown };
type Fact = ToolMeasurement & { object: ObjectRef; concept: string; windowSillBasis?: unknown; boundaryRef?: unknown; toolReviewFingerprint?: unknown; windowReviewFingerprint?: unknown; doorReviewFingerprint?: unknown; stairReviewFingerprint?: unknown };
export const validRef = (value: ObjectRef | undefined) => value && [value.scope, value.table, value.id].every(textPresent) &&
  !/[/\\:\0]/.test(value.scope) && !['.', '..'].includes(value.scope);

/** Index reviewed evidence only. Optional exporter observations never supply a reviewed fact. */
export function indexReviewedEvidence(input: unknown, projectRevision?: string, additionalRecords = 0) {
  const facts = new Map<string, Map<string, Fact>>();
  const duplicate = new Set<string>();
  const applicability = new Map<string, Applicable>();
  const result = { facts, duplicate, applicability };
  if (input === undefined) return result;
  const value = input as { measurements?: Fact[]; applicability?: Applicable[] } | null;
  const envelope = evidenceEnvelopeStatus(value, projectRevision);
  if (envelope === 'invalid' || !Array.isArray(value?.measurements) || !Array.isArray(value.applicability) ||
      value.measurements.length + value.applicability.length + additionalRecords > 100_000)
    throw new Error(`${TOOL_EVIDENCE_PATH} 格式无效或超过限制。`);
  if (envelope === 'stale')
    throw new StaleEvidenceError('证据文件的 modelRevision 必须匹配 project_metadata.json 的 engineering_revision。');
  for (const fact of value.measurements) {
    if (!fact || !validRef(fact.object) || !textPresent(fact.concept) || !Number.isFinite(fact.value) ||
        !['m', 'mm'].includes(fact.unit) || !textPresent(fact.source) || typeof fact.confirmed !== 'boolean')
      throw new Error(`${TOOL_EVIDENCE_PATH} 包含无效的测量记录。`);
    const key = objectId(fact.object);
    const measurements = facts.get(key) ?? new Map<string, Fact>();
    if (measurements.has(fact.concept)) duplicate.add(JSON.stringify([key, fact.concept]));
    measurements.set(fact.concept, fact);
    facts.set(key, measurements);
  }
  for (const entry of value.applicability) {
    if (!entry || !validRef(entry.object) || ![entry.ruleId, entry.ruleVersion, entry.source, entry.applicability].every(textPresent) ||
        !['applies', 'does-not-apply'].includes(entry.decision))
      throw new Error(`${TOOL_EVIDENCE_PATH} 包含无效的适用性记录。`);
    const id = JSON.stringify([objectId(entry.object), entry.ruleId, entry.ruleVersion, entry.applicability]);
    if (applicability.has(id)) {
      duplicate.add(id);
    } else applicability.set(id, entry);
  }
  return result;
}
