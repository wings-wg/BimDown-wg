import type { CheckItem } from './check-import.js';
import { HEIGHT } from './pal-plan.js';
import { STRUCTURAL_DESIGN_LIFE } from './core/index.js';
import { fingerprint } from './check-run-fingerprint.js';
import { stairHeadroomBranches, stairHeadroomTables } from './component-minimum.js';
import { WINDOW_SILL_HEIGHT } from './conditional-requirement.js';
import { groupedCountProfiles } from './grouped-count-rule.js';
import { TOOL_PROFILES } from './core/tool-recipes.js';
import type { parseEvidence } from './tool-evidence.js';
import { indexStoreyHeightReviews } from './storey-height-review.js';
import { indexRoomPlacement } from './room-placement.js';
import { indexClearHeightReviews } from './clear-height-review.js';

const minimumHeight = 'space.finished-minimum-clear-height';
const measurements = (table: string, concept: string) => JSON.stringify(['measurements', table, concept]);
const applicability = (table: string, ruleId: string) => JSON.stringify(['applicability', table, ruleId]);
const observations = (table: string) => JSON.stringify(['observations', table]);
const heightReviewSection = (id: string, version: string, applicability: string, limit: number) =>
  JSON.stringify(['room-clear-height-review', id, version, applicability, limit]);

/** Hash the evidence contracts separately from the rule thresholds and tool recipes. */
export function indexCheckEvidence(evidence: ReturnType<typeof parseEvidence> | undefined, error: string | undefined,
  revision: string | undefined) {
  const sections = new Map<string, [string, unknown][]>();
  function add(section: string, key: string, value: unknown) {
    const rows = sections.get(section);
    if (rows) rows.push([key, value]);
    else sections.set(section, [[key, value]]);
  }
  if (evidence) {
    for (const [key, facts] of evidence.facts) {
      for (const [concept, fact] of facts) {
        const { object, boundaryRef, windowSillBasis, windowReviewFingerprint, doorReviewFingerprint, stairReviewFingerprint, toolReviewFingerprint, value, unit, source, confirmed, measurementGroup } = fact;
        add(measurements(object.table, concept), key, [value, unit, source, confirmed, measurementGroup,
          windowSillBasis, evidence.duplicate.has(JSON.stringify([key, concept])),
          ...(windowReviewFingerprint === undefined ? [] : [windowReviewFingerprint]),
          ...(doorReviewFingerprint === undefined ? [] : [doorReviewFingerprint]),
          ...(stairReviewFingerprint === undefined ? [] : [stairReviewFingerprint]),
          ...(toolReviewFingerprint === undefined ? [] : [toolReviewFingerprint])]);
        if (object.table === 'space' && concept === minimumHeight && boundaryRef !== undefined)
          add('clear-height-boundaries', key, boundaryRef);
      }
    }
    for (const [key, decision] of evidence.applicability)
      add(applicability(decision.object.table, decision.ruleId), key, [decision, evidence.duplicate.has(key)]);
    for (const [key, record] of evidence.observations)
      add(observations(record.object.table), key, record);
    for (const [key, record] of evidence.classifications)
      add('door-uses', key, [record, evidence.duplicate.has(key)]);
    for (const [key, record] of evidence.clearHeightAreas)
      add('clear-height-areas', key, [record, evidence.duplicate.has(key)]);
    const storeys = indexStoreyHeightReviews(evidence.storeyHeightReviews);
    if (storeys.invalid) add('invalid-storey-reviews', 'invalid', evidence.storeyHeightReviews);
    else for (const [key, record] of storeys.entries) add(`storey-reviews:${record.ruleId}`, key,
      storeys.duplicates.has(key) ? 'duplicate' : record);
    const heightReviews = indexClearHeightReviews(evidence.roomClearHeightReviews);
    if (heightReviews.invalid) add('invalid-room-clear-height-review', 'invalid', evidence.roomClearHeightReviews);
    else for (const [key, review] of heightReviews.entries) {
      add(heightReviewSection(review.ruleId, review.ruleVersion, review.applicability, review.belowHeightMetres),
        key, heightReviews.duplicates.has(key) ? 'duplicate' : review);
      add(`room-clear-height-versions:${review.ruleId}`, key, review.ruleVersion);
    }
    for (const field of ['spaceRelations', 'stairHeadroomCoverage', 'dwellingInventory', 'windowGuards', 'structuralDesignLife'] as const) {
      if (evidence[field] !== undefined) add(field, field, evidence[field]);
    }
    for (const profile of Object.keys(groupedCountProfiles)) {
      const inventory = evidence.countInventories?.[profile];
      if (inventory !== undefined) add(`count-inventory:${profile}`, profile, inventory);
    }
    if (evidence.roomPlacement !== undefined) {
      const placement = indexRoomPlacement(evidence.roomPlacement);
      if (placement.invalid) add('room-placement', 'invalid', evidence.roomPlacement);
      else for (const [key, entry] of placement.entries)
        add('room-placement', key, placement.duplicates.has(key) ? 'duplicate' : entry);
    }
  }

  const hashes = new Map<string, Promise<string>>();
  function hashSection(section: string) {
    const rows = sections.get(section);
    if (!rows) return null;
    const existing = hashes.get(section);
    if (existing) return existing;
    const hash = fingerprint([revision, rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);
    hashes.set(section, hash);
    return hash;
  }

  return function evidenceParts(item: CheckItem) {
    const id = item.id;
    let selected: string[];
    if (item.clearHeightRule) {
      const { version, applicability: scope, nominalHeight, semantics } = item.clearHeightRule;
      const reviews = ['invalid-room-clear-height-review', heightReviewSection(id, version, scope, nominalHeight)];
      selected = semantics ? [...reviews, `room-clear-height-versions:${id}`]
        : [applicability('space', id), measurements('space', minimumHeight), 'clear-height-areas', 'clear-height-boundaries',
          observations('space'), ...reviews];
    }
    else if (item.rule?.concept === HEIGHT) selected = [observations('level'),
      ...(sections.has(`storey-reviews:${id}`) ? [`storey-reviews:${id}`] : []),
      ...(sections.has('invalid-storey-reviews') ? ['invalid-storey-reviews'] : [])];
    else if (item.overlapRule) selected = [applicability('space', id), 'spaceRelations', observations('space')];
    else if (item.roomPlacementRule) selected = [applicability('space', id), 'room-placement'];
    else if (item.conditionalRequirementRule) selected = [applicability('window', id),
      measurements('window', WINDOW_SILL_HEIGHT), 'windowGuards'];
    else if (item.dwellingMinimumRule) selected = [applicability('project', id), 'dwellingInventory'];
    else if (item.rule?.concept === STRUCTURAL_DESIGN_LIFE) selected = [applicability('project', id), 'structuralDesignLife'];
    else if (item.groupedCountRule) selected = [applicability('project', id), `count-inventory:${item.groupedCountRule.profile}`];
    else if (item.componentMinimumRule) selected = ['stairHeadroomCoverage', ...Object.entries(stairHeadroomTables)
      .flatMap(([table, branch]) => [applicability(table, id), measurements(table, stairHeadroomBranches[branch].concept)])];
    else if (item.libraryTool) {
      const profile = TOOL_PROFILES[item.libraryTool.recipe.concept];
      selected = [applicability(profile.table, id), observations(profile.table),
        ...Object.values(profile.inputs).map(concept => measurements(profile.table, concept))];
      if (item.doorWidthRule) selected.push('door-uses');
    } else {
      return Promise.all([hashSection(observations(item.rule?.concept === HEIGHT ? 'level' : 'space'))]);
    }
    return Promise.all([error ? [revision, error] : null, ...selected.map(hashSection)]);
  };
}
