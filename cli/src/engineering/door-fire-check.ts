import type { DoorFireFinding } from './door-fire-preflight.js';
import type { FeasibilityReport } from './feasibility.js';
import { fingerprint } from './fingerprint.js';
import { objectId, type ObjectRef } from './model-catalog.js';
import { validRef } from './reviewed-evidence.js';
import { freezeRuleVersion, named, onlyFields, readRuleSource, type RuleSourceInputV1 } from './rule-source.js';

const tool = 'door.fire-design-settings@1';

type DoorFireRuleInput = RuleSourceInputV1 & {
  id: 'GG-12';
  ratingBasis: string;
  acceptedRatings: string[];
  rejectedRatings: string[];
  selfClosingRequired: boolean;
};
export type DoorFireRule = Awaited<ReturnType<typeof freezeDoorFireRule>>;
type Evidence<T> = { value: T; source: string; conflictResolution?: string };
export type DoorFireReview = {
  object: ObjectRef;
  reviewer: string;
  applicabilitySource: string;
} & ({ decision: 'excluded' } | {
  decision: 'applies';
  phase: string;
  adjacentSpaceUse: string;
  fireRating?: Evidence<string> & { basis: string };
  selfClosing?: Evidence<boolean>;
});
export type DoorFireReviews = { modelVersion: string; ruleVersion: string; reviews: DoorFireReview[] };

function ratings(values: unknown): values is string[] {
  return Array.isArray(values) && values.every(value => named(value) && value === value.trim()) &&
    new Set(values).size === values.length;
}

/** Freeze criteria explicitly interpreted by an engineering reviewer for this project. */
export async function freezeDoorFireRule(input: DoorFireRuleInput, reviewer?: string) {
  if (input?.id !== 'GG-12' || !named(input.applicability) || !named(input.source?.document) ||
      !named(input.source?.locator) || !named(input.ratingBasis) ||
      !ratings(input.acceptedRatings) || input.acceptedRatings.length === 0 || !ratings(input.rejectedRatings) ||
      input.rejectedRatings.some(value => input.acceptedRatings.includes(value)) ||
      typeof input.selfClosingRequired !== 'boolean' ||
      !onlyFields(input, ['id', 'source', 'applicability', 'ratingBasis', 'acceptedRatings', 'rejectedRatings', 'selfClosingRequired']))
    throw new Error('GG-12 须提供项目采用的等级依据、明确的认可及排除等级和自闭要求。');
  const { id, source, applicability, ratingBasis, acceptedRatings, rejectedRatings, selfClosingRequired } = input;
  const { reviewed } = readRuleSource({ id, source, applicability }, reviewer);
  const criteria = { id, source: { ...source }, applicability, ratingBasis,
    acceptedRatings: [...acceptedRatings], rejectedRatings: [...rejectedRatings], selfClosingRequired };
  const body = { criteria, reviewed, ...(reviewer !== undefined && { reviewer }), tool };
  return { ...body, version: await freezeRuleVersion('door-fire-rule-v1-', body) };
}

export function indexDoorFireReviews(packet: DoorFireReviews) {
  if (!named(packet?.modelVersion) || !named(packet.ruleVersion) || !Array.isArray(packet.reviews))
    throw new Error('逐门复核须填写预检模型指纹、冻结规则版本和复核记录。');
  const reviews = new Map<string, DoorFireReview>();
  for (const entry of packet.reviews) {
    if (!validRef(entry?.object) || entry.object.table !== 'door' || !named(entry.reviewer) ||
        !named(entry.applicabilitySource) || !['applies', 'excluded'].includes(entry.decision) ||
        (entry.decision === 'applies' && (!named(entry.phase) || !named(entry.adjacentSpaceUse))))
      throw new Error('逐门复核须明确对象、审核人、适用性依据及适用门的阶段和相邻空间用途。');
    const key = objectId(entry.object);
    if (reviews.has(key)) throw new Error('存在重复的逐门复核记录。');
    reviews.set(key, entry);
  }
  return reviews;
}

/** Merge a portable review packet into the editor without replacing any saved review. */
export async function mergeDoorFireReviews(current: DoorFireReviews, incoming: DoorFireReviews,
  preflight: FeasibilityReport<DoorFireFinding>) {
  const existing = indexDoorFireReviews(current);
  const additions = indexDoorFireReviews(incoming);
  if (current.modelVersion !== preflight.modelVersion || incoming.modelVersion !== current.modelVersion ||
      incoming.ruleVersion !== current.ruleVersion)
    throw new Error('复核包的模型指纹或规则版本与当前复核不一致，不能载入编辑。');
  const doors = new Set(preflight.results.flatMap(finding => finding.object &&
    !finding.blockers.some(blocker => blocker.code === 'duplicate-door') ? [objectId(finding.object)] : []));
  const conflicts: ObjectRef[] = [];
  const unbound: ObjectRef[] = [];
  let added = 0;
  let unchanged = 0;
  for (const [key, entry] of additions) {
    if (!doors.has(key)) {
      unbound.push(entry.object);
      continue;
    }
    const saved = existing.get(key);
    if (saved) {
      const [before, after] = await Promise.all([fingerprint(saved), fingerprint(entry)]);
      if (before === after) unchanged++;
      else conflicts.push(entry.object);
      continue;
    }
    if (entry.decision === 'applies') {
      const { fireRating, selfClosing } = entry;
      if ((fireRating != null && (typeof fireRating !== 'object' || Array.isArray(fireRating) ||
          [fireRating.value, fireRating.basis, fireRating.source, fireRating.conflictResolution]
            .some(value => value != null && typeof value !== 'string'))) ||
          (selfClosing != null && (typeof selfClosing !== 'object' || Array.isArray(selfClosing) ||
          (selfClosing.value != null && typeof selfClosing.value !== 'boolean') ||
          [selfClosing.source, selfClosing.conflictResolution].some(value => value != null && typeof value !== 'string'))))
        throw new Error('复核包包含无法载入表单的耐火等级或自闭字段。');
    }
    existing.set(key, entry);
    added++;
  }
  const packet = added ? { ...current, reviews: [...existing.values()] } : current;
  return { packet, added, unchanged, conflicts, unbound };
}

function conflictsWithObservation(finding: DoorFireFinding, field: 'fireRating' | 'selfClosing', value: string | boolean) {
  const raw = finding.observation?.evidence.modelFacts?.doorFireProtection?.[field];
  const normalize = (input: unknown) => typeof input === 'string' ? input.trim() : input;
  return finding.blockers.some(item => item.code === `${field}-conflict`) ||
    [raw?.instance, raw?.type].some(parameter => parameter?.status === 'observed' && normalize(parameter.value) !== normalize(value));
}

function resolveDesignReview(review: Extract<DoorFireReview, { decision: 'applies' }>, finding: DoorFireFinding,
  criteria: DoorFireRuleInput) {
  const { fireRating, selfClosing } = review;
  if (!named(fireRating?.value) || !named(fireRating.source)) return { blocker: 'rating-review-missing' } as const;
  if (fireRating.basis !== criteria.ratingBasis) return { blocker: 'rating-basis-mismatch' } as const;
  if (criteria.selfClosingRequired && (typeof selfClosing?.value !== 'boolean' || !named(selfClosing.source)))
    return { blocker: 'self-closing-review-missing' } as const;
  if ((conflictsWithObservation(finding, 'fireRating', fireRating.value) && !named(fireRating.conflictResolution)) ||
      (criteria.selfClosingRequired && selfClosing &&
        conflictsWithObservation(finding, 'selfClosing', selfClosing.value) && !named(selfClosing.conflictResolution)))
    return { blocker: 'observation-conflict-unresolved' } as const;
  const designation = fireRating.value.trim();
  const rating = criteria.acceptedRatings.includes(designation) ? 'pass' : criteria.rejectedRatings.includes(designation) ? 'fail' : null;
  if (rating === null) return { blocker: 'rating-designation-unclassified' } as const;
  const closing = criteria.selfClosingRequired ? selfClosing?.value === true ? 'pass' : 'fail' : 'not-required';
  return { checks: { rating, selfClosing: closing } } as const;
}

export async function validateDoorFireRule(rule: DoorFireRule) {
  const frozen = await freezeDoorFireRule(rule?.criteria, rule?.reviewer);
  if (rule.version !== frozen.version || rule.reviewed !== frozen.reviewed || rule.tool !== frozen.tool)
    throw new Error('防火门规则内容与冻结版本不一致。');
  return frozen;
}

/** Evaluate reviewed design settings in scope, retaining missing doors and stale reviews as unresolved. */
export async function evaluateDoorFireDesign(rule: DoorFireRule, packet: DoorFireReviews,
  preflight: FeasibilityReport<DoorFireFinding>) {
  const frozen = await validateDoorFireRule(rule);
  const reviews = indexDoorFireReviews(packet);
  const current = packet.modelVersion === preflight.modelVersion && packet.ruleVersion === frozen.version;
  type Status = 'pass' | 'fail' | 'indeterminate' | 'not-applicable';
  const row = (object: ObjectRef | null, status: Status, reason: string, review?: DoorFireReview) =>
    ({ object, status, reason, ...(review && { review }) });
  const rows = preflight.results.map(finding => {
    const object = finding.object;
    if (!object) return row(null, 'indeterminate', finding.blockers[0]?.code ?? 'missing-door');
    const key = objectId(object);
    const review = reviews.get(key);
    reviews.delete(key);
    if (finding.blockers.some(blocker => blocker.code === 'duplicate-door'))
      return row(object, 'indeterminate', 'duplicate-door');
    if (!frozen.reviewed) return row(object, 'indeterminate', 'rule-review-required');
    if (!current) return row(object, 'indeterminate', 'review-version-mismatch');
    if (!review) return row(object, 'indeterminate', 'applicability-review-missing');
    if (review.decision === 'excluded') return row(object, 'not-applicable', 'reviewed-exclusion', review);
    if (finding.blockers.some(blocker => blocker.code === 'duplicate-observation' ||
      blocker.code === 'evidence-stale' || blocker.code === 'evidence-invalid'))
      return row(object, 'indeterminate', 'invalid-project-evidence', review);
    const evaluated = resolveDesignReview(review, finding, frozen.criteria);
    if (evaluated.blocker !== undefined) return row(object, 'indeterminate', evaluated.blocker, review);
    const { checks } = evaluated;
    const status = checks.rating === 'fail' || checks.selfClosing === 'fail' ? 'fail' : 'pass';
    return { ...row(object, status, 'reviewed-design-comparison', review), checks,
      ...(finding.observation && { observation: { file: 'engineering_evidence.json', index: finding.observation.index } }) };
  });
  for (const review of reviews.values()) rows.push(row(review.object, 'indeterminate', 'door-not-in-model'));
  return { version: 1 as const, modelVersion: preflight.modelVersion, rule: frozen, rows };
}
