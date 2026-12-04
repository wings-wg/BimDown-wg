import type { EngineeringDatum } from './core/index.js';
import { textPresent } from './core/tool-recipes.js';
import { feasibilityBlocker, type FeasibilityBlocker, type FeasibilityFinding, type FeasibilityState } from './core/feasibility.js';
import { WINDOW_PROTECTION_TOOL, WINDOW_SILL_HEIGHT, validateConditionalRequirement,
  type ConditionalRequirementRule } from './conditional-requirement.js';
import type { Blocker } from './pal-readiness.js';
import { objectId, TOOL_EVIDENCE_PATH, type parseEvidence, type readScopedObjectRows } from './tool-evidence.js';
import { fingerprint } from './check-run-fingerprint.js';
import type { ModelLevel } from './storey-height.js';

export const windowKinds = { ordinary: '普通外窗', 'full-height': '落地窗', bay: '飘窗' } as const;
export const sillBases = { 'finished-floor': '室内完成地面', 'walkable-surface': '可踏面' } as const;
export type WindowKind = keyof typeof windowKinds;
export const windowSillBasis = (kind: WindowKind) => kind === 'bay' ? 'walkable-surface' : 'finished-floor';
export const windowSillMetres = (value: number, unit: 'm' | 'mm') => unit === 'mm' ? value / 1000 : value;
export const windowApplicabilityKey = (object: EngineeringDatum['object'], rule: ConditionalRequirementRule) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);
export const windowReviewFingerprint = ({ id, name, elevation }: ModelLevel, row: Record<string, string>) =>
  fingerprint([id, name, elevation, row]);

type WindowGuard = { object: EngineeringDatum['object']; provided: boolean; location: string; source: string; confirmed: boolean;
  windowReviewFingerprint?: unknown };
type Sill = { valueM: number; inputValue: number; inputUnit: 'm' | 'mm'; kind: WindowKind;
  basis: keyof typeof sillBases; location: string; source: string };
type WindowProtection = { threshold: number; sill?: Sill; triggered?: boolean; guard?: WindowGuard; applicabilitySource?: string };
type BoundWindowProtection = WindowProtection & { sill: Sill } &
  ({ triggered: false } | { triggered: true; guard: WindowGuard });

export function readWindowGuards(value: unknown) {
  const records = new Map<string, WindowGuard>();
  const repeated = new Set<string>();
  if (value === undefined) return { records, repeated };
  if (!Array.isArray(value) || value.length > 100_000)
    return { records, repeated, error: '外窗防护证据格式无效。' };
  for (const entry of value as (WindowGuard | null)[]) {
    if (!entry?.object || entry.object.table !== 'window' ||
        ![entry.object.scope, entry.object.id, entry.location, entry.source].every(textPresent) ||
        typeof entry.provided !== 'boolean' || typeof entry.confirmed !== 'boolean')
      return { records, repeated, error: '外窗防护记录须包含外窗标识、部位、防护状态及复核来源。' };
    const key = objectId(entry.object);
    if (records.has(key)) repeated.add(key);
    else {
      const { scope, id } = entry.object;
      const { provided, confirmed, location, source } = entry;
      records.set(key, { object: { scope, table: 'window', id }, provided, confirmed, location, source,
        ...(entry.windowReviewFingerprint !== undefined && { windowReviewFingerprint: entry.windowReviewFingerprint }) });
    }
  }
  return { records, repeated };
}

export async function checkWindowSillProtection(rule: ConditionalRequirementRule,
  inventory: Awaited<ReturnType<typeof readScopedObjectRows>>, guards: ReturnType<typeof readWindowGuards>,
  modelVersion: string, levels: ReadonlyMap<string, ModelLevel>, evidence?: ReturnType<typeof parseEvidence>,
  evidenceIssue?: { reason: string; stale: boolean }) {
  const admissions = await diagnoseWindowSillProtection(rule, inventory, guards, levels, evidence, evidenceIssue);
  const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, modelVersion, tool: WINDOW_PROTECTION_TOOL };
  const results = admissions.map(admission => {
    const { object, name, state, reason, windowProtection } = admission;
    const row = { ...base, object, name, ...(windowProtection && { windowProtection }) };
    if (state === 'not-applicable') return { ...row, status: 'not-applicable' as const, reason };
    if (state !== 'ready') return { ...row, status: 'indeterminate' as const, reason, blocker: admission.blocker };
    return { ...row, status: !admission.windowProtection.triggered || admission.windowProtection.guard.provided
      ? 'pass' as const : 'fail' as const };
  });
  const feasibility = admissions.map(({ object, state, reason, blockers }): FeasibilityFinding =>
    ({ ruleId: rule.id, ruleVersion: rule.version, object, phase: 'preflight', state, reason, blockers }));
  return { results, feasibility };
}

type WindowAdmission = {
  object: EngineeringDatum['object'] | null;
  name: string | undefined;
  reason: string;
  blockers: FeasibilityBlocker[];
} & (
  | { state: 'ready'; windowProtection: BoundWindowProtection }
  | { state: 'not-applicable'; windowProtection: WindowProtection }
  | { state: Exclude<FeasibilityState, 'ready' | 'not-applicable' | 'derivable'>; windowProtection?: WindowProtection; blocker: Blocker }
);
const applicabilityFields = ['applicability', 'applicability.windowKind'];
const sillFields = ['measurements', 'measurements.windowSillBasis', 'measurements.measurementGroup'];
const guardFields = ['windowGuards', 'windowGuards.location'];
const fieldsByBlocker: Partial<Record<Blocker, readonly string[]>> = {
  'confirm-applicability': applicabilityFields, 'confirm-window-sill': sillFields, 'confirm-window-guard': guardFields,
};

/** Bind reviewed evidence for each window before checking its guard requirement. */
export async function diagnoseWindowSillProtection(rule: ConditionalRequirementRule,
  inventory: Awaited<ReturnType<typeof readScopedObjectRows>>, guards: ReturnType<typeof readWindowGuards>,
  levels: ReadonlyMap<string, ModelLevel>, evidence?: ReturnType<typeof parseEvidence>,
  evidenceIssue?: { reason: string; stale: boolean }): Promise<WindowAdmission[]> {
  validateConditionalRequirement(rule);
  if (!rule.reviewed) return [{
    object: null, name: undefined, state: 'clarification-required', reason: '外窗防护规则须先审核。',
    blocker: 'confirm-applicability', blockers: [feasibilityBlocker('clarification-required', 'unreviewed-rule')],
  }];
  const { sillThreshold: threshold } = rule;
  const criterion: WindowProtection = { threshold };
  const results = await Promise.all([...inventory.objects].map(async ([key, { object, name, row }]): Promise<WindowAdmission> => {
    const admitted = (reason: string, windowProtection: BoundWindowProtection): WindowAdmission =>
      ({ object, name, state: 'ready', reason, windowProtection, blockers: [] });
    const pending = (reason: string, blocker: Blocker, state: Exclude<FeasibilityState, 'ready' | 'not-applicable' | 'derivable'>,
      reasonCode: string, windowProtection = criterion, fields = fieldsByBlocker[blocker], file = TOOL_EVIDENCE_PATH): WindowAdmission =>
      ({ object, name, windowProtection, blocker, state, reason,
        blockers: [{ ...feasibilityBlocker(state, blocker), reasonCode, file, fields }] });
    if (inventory.ambiguous.has(key)) return pending('同一楼层外窗编号重复。', 'input-conflict', 'semantic-mismatch',
      'duplicate-object', criterion, ['id'], `${object.scope}/window.csv`);
    if (evidenceIssue) return pending(evidenceIssue.reason, 'invalid-evidence', evidenceIssue.stale ? 'stale-version' : 'semantic-mismatch',
      evidenceIssue.stale ? 'model-revision-mismatch' : 'invalid-evidence', criterion,
      evidenceIssue.stale ? ['modelRevision'] : undefined);
    const scopeKey = windowApplicabilityKey(object, rule);
    if (evidence?.duplicate.has(scopeKey)) return pending('同一外窗的规则适用性记录重复。', 'input-conflict',
      'semantic-mismatch', 'duplicate-applicability', criterion, applicabilityFields);
    const decision = evidence?.applicability.get(scopeKey);
    if (!decision) return pending('请确认窗的外窗属性及本条适用性。', 'confirm-applicability',
      'applicability-unconfirmed', 'missing-applicability');
    const level = levels.get(object.scope);
    let digest: Promise<string> | undefined;
    const current = async (stored: unknown) => stored === undefined ||
      (!!level && stored === await (digest ??= windowReviewFingerprint(level, row)));
    if (!await current(decision.windowReviewFingerprint))
      return pending('外窗或楼层记录已变化，请重新复核适用性。', 'confirm-applicability', 'stale-version', 'stale-applicability');
    if (decision.decision === 'does-not-apply')
      return { object, name, state: 'not-applicable', reason: decision.source, windowProtection: criterion, blockers: [] };
    const kind = decision.windowKind;
    if (typeof kind !== 'string' || !Object.hasOwn(windowKinds, kind))
      return pending('请确认普通外窗、落地窗或飘窗类型。', 'confirm-window-sill', 'missing-data',
        'missing-window-kind', criterion, ['applicability.windowKind']);

    if (evidence?.duplicate.has(JSON.stringify([key, WINDOW_SILL_HEIGHT])))
      return pending('同一外窗的窗台净高记录重复。', 'input-conflict', 'semantic-mismatch', 'duplicate-sill', criterion, sillFields);
    const datum = evidence?.facts.get(key)?.get(WINDOW_SILL_HEIGHT);
    const basis = windowSillBasis(kind as WindowKind);
    if (!datum?.confirmed || datum.value < 0 || !textPresent(datum.measurementGroup))
      return pending('请补充带量测部位的已复核窗台净高。', 'confirm-window-sill', 'missing-data', 'missing-sill');
    if (!await current(datum.windowReviewFingerprint))
      return pending('外窗或楼层记录已变化，请重新复核窗台净高。', 'confirm-window-sill', 'stale-version', 'stale-sill');
    if (datum.windowSillBasis === undefined)
      return pending(`窗台净高须从已复核的${sillBases[basis]}起算。`, 'confirm-window-sill', 'missing-data',
        'missing-sill-basis', criterion, ['measurements.windowSillBasis']);
    if (datum.windowSillBasis !== basis)
      return pending(`窗台净高须从已复核的${sillBases[basis]}起算。`, 'confirm-window-sill', 'semantic-mismatch',
        'wrong-sill-basis', criterion, ['measurements.windowSillBasis']);

    const sill: Sill = { valueM: windowSillMetres(datum.value, datum.unit),
      inputValue: datum.value, inputUnit: datum.unit, source: datum.source,
      kind: kind as WindowKind, basis, location: datum.measurementGroup };
    const triggered = sill.valueM < threshold;
    const details = { threshold, sill, triggered, applicabilitySource: decision.source };
    if (!triggered) return admitted('已绑定外窗适用性与窗台净高。', { ...details, triggered: false });
    if (guards.error) return pending(guards.error, 'confirm-window-guard', 'semantic-mismatch', 'invalid-guard', details);
    if (guards.repeated.has(key)) return pending('同一外窗的防护确认记录重复。', 'input-conflict',
      'semantic-mismatch', 'duplicate-guard', details, guardFields);
    const guard = guards.records.get(key);
    if (!guard?.confirmed) return pending('窗台净高低于限值，需复核该部位是否设有防护。', 'confirm-window-guard',
      'missing-data', 'missing-guard', details);
    if (!await current(guard.windowReviewFingerprint))
      return pending('外窗或楼层记录已变化，请重新复核防护措施。', 'confirm-window-guard', 'stale-version', 'stale-guard', details);
    if (guard.location !== sill.location)
      return pending('防护证据与窗台净高须绑定同一外窗部位。', 'input-conflict',
        'semantic-mismatch', 'guard-location-mismatch', details, guardFields);
    return admitted('已绑定外窗适用性、窗台净高及同部位防护证据。', { ...details, triggered: true, guard });
  }));
  const missing = inventory.missingIds.size
    ? { reason: `外窗表存在缺少编号的记录：${[...inventory.missingIds].join('、')}。`, blocker: 'input-conflict' as const }
    : !results.length ? { reason: '当前模型未导出可绑定的外窗。', blocker: 'missing-object' as const } : undefined;
  if (missing) {
    const state = inventory.missingIds.size ? 'semantic-mismatch' : 'missing-data';
    results.push({ name: undefined, blocker: missing.blocker, object: null, state, reason: missing.reason,
      blockers: [{ ...feasibilityBlocker(state, missing.blocker), file: '<楼层>/window.csv', fields: ['id'] }] });
  }
  return results;
}
