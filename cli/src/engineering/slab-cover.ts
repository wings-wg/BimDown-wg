import { evidenceEnvelopeStatus, objectId, type ObjectRef } from './model-catalog.js';
import { validRef } from './reviewed-evidence.js';
import { studyDigest } from './study.js';
import { appendEngineeringUpdate, type EngineeringUpdateEvent, type EngineeringUpdateLedger } from './updates.js';

const faceParameter = { top: 'CLEAR_COVER_TOP', bottom: 'CLEAR_COVER_BOTTOM', other: 'CLEAR_COVER_OTHER' } as const;
type Face = keyof typeof faceParameter;
type Rule = { id: 'JG-07'; source: { document: string; locator: string; text: string };
  minimumMm: number; applicability: string; reviewer?: string };
export type SlabCoverTarget = { object: ObjectRef; revitUniqueId: string; face: Face;
  decision: 'applies' | 'excluded'; source: string };
type Snapshot = { revision?: string; document: unknown; objectKeys: string[] };
type Outcome = 'pass' | 'fail' | 'indeterminate' | 'not-applicable';
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const mm = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const keyOf = (target: Pick<SlabCoverTarget, 'revitUniqueId' | 'face'>) => JSON.stringify([target.revitUniqueId, target.face]);
const tool = 'slab.design-cover-minimum@1';

export function compileSlabCover(input: Rule) {
  const source = input?.source;
  if (input?.id !== 'JG-07' || ![source?.document, source?.locator, source?.text, input.applicability].every(hasText) ||
    !mm(input.minimumMm) || input.minimumMm === 0 || (input.reviewer !== undefined && !hasText(input.reviewer)))
    throw new Error('请提供 JG-07 楼板保护层设计值的条文来源、适用条件及正数下限。');
  const limits = [...source.text.matchAll(/(?:不(?:应|得)?小于|不(?:应|得)?低于|至少|≥)\s*(\d+(?:\.\d+)?)\s*(?:mm|毫米)/gi)];
  if (!source.text.includes('保护层') || limits.length !== 1 || Number(limits[0][1]) !== input.minimumMm)
    throw new Error('保护层下限须与已选条文中的唯一毫米下限一致。');
  return { ...input, tool, reviewed: hasText(input.reviewer),
    version: studyDigest([tool, input.id, source, input.applicability, input.minimumMm]) };
}

type Observation = { object?: ObjectRef; revitUniqueId?: string; modelFacts?: {
  reinforcementCover?: Partial<Record<Face, { status?: unknown; source?: unknown; distanceMm?: unknown; coverTypeUniqueId?: unknown }>>;
} };

export function evaluateSlabCover(input: Rule, targets: SlabCoverTarget[], snapshot: Snapshot) {
  const rule = compileSlabCover(input);
  if (!Array.isArray(targets) || !targets.length || targets.some(row => !validRef(row?.object) ||
    row.object.table !== 'structure_slab' || !hasText(row.revitUniqueId) || !hasText(row.source) ||
    !hasText(row.face) || !Object.hasOwn(faceParameter, row.face) || !['applies', 'excluded'].includes(row.decision)) ||
    new Set(targets.map(keyOf)).size !== targets.length) throw new Error('请提供唯一的结构楼板面及其适用性复核。');
  const envelope = evidenceEnvelopeStatus(snapshot.document, snapshot.revision);
  const raw = snapshot.document as { observations?: Observation[] } | null;
  const observations = new Map<string, Observation[]>();
  for (const row of Array.isArray(raw?.observations) ? raw.observations : []) {
    if (row?.object?.table !== 'structure_slab' || !validRef(row.object)) continue;
    const key = objectId(row.object);
    const matches = observations.get(key) ?? [];
    matches.push(row);
    observations.set(key, matches);
  }
  const counts = new Map<string, number>();
  for (const key of snapshot.objectKeys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const rows = targets.map(target => {
    const key = objectId(target.object);
    const finding = (status: Outcome, reason: string, evidence?: { distanceMm: number; coverTypeUniqueId: string; source: string }) =>
      ({ object: target.object, revitUniqueId: target.revitUniqueId, face: target.face, applicabilitySource: target.source, status, reason, evidence });
    if (!rule.reviewed) return finding('indeterminate', 'rule-review-required');
    if (counts.get(key) !== 1) return finding('indeterminate', 'missing-or-ambiguous-slab');
    if (envelope !== 'current') return finding('indeterminate', 'invalid-or-stale-evidence');
    const matches = observations.get(key) ?? [];
    if (matches.length !== 1 || matches[0].revitUniqueId !== target.revitUniqueId)
      return finding('indeterminate', 'missing-or-conflicting-slab-identity');
    if (target.decision === 'excluded') return finding('not-applicable', 'reviewed-exclusion');
    const cover = matches[0].modelFacts?.reinforcementCover?.[target.face];
    if (!cover) return finding('indeterminate', 'missing-cover-export');
    if (cover.status === 'missing') return finding('indeterminate', 'missing-revit-cover-setting');
    if (cover.status !== 'observed' || cover.source !== faceParameter[target.face] ||
      !mm(cover.distanceMm) || !hasText(cover.coverTypeUniqueId)) return finding('indeterminate', 'unresolved-cover-type');
    return finding(cover.distanceMm >= rule.minimumMm ? 'pass' : 'fail', 'model-design-cover-comparison',
      { distanceMm: cover.distanceMm, coverTypeUniqueId: cover.coverTypeUniqueId, source: faceParameter[target.face] });
  });
  return { rule, revision: snapshot.revision, rows };
}

export function verifySlabCoverUpdate(rule: Rule, targets: SlabCoverTarget[], before: Snapshot, after: Snapshot,
  acceptance: { id: string; actor: string; time: string; references: { revitUniqueId: string; face: Face; status: Outcome; source: string }[] }) {
  const baseline = evaluateSlabCover(rule, targets, before);
  const candidate = evaluateSlabCover(rule, targets, after);
  return verifySlabExportPairs(before, after, baseline, candidate, acceptance, keyOf, 'missing-cover-export');
}

export function verifySlabExportPairs<Row extends { status: Outcome; reason: string },
  Reference extends { status: Outcome; source: string }, Report extends { rows: Row[] }>(
  before: Snapshot, after: Snapshot, baseline: Report, candidate: Report,
  acceptance: { id: string; actor: string; time: string; references: Reference[] },
  key: (row: Report['rows'][number] | Reference) => string, missingReason: string,
) {
  if (![acceptance?.id, acceptance?.actor].every(hasText) || !Number.isFinite(Date.parse(acceptance?.time)) ||
    !Array.isArray(acceptance.references) || acceptance.references.length !== candidate.rows.length ||
    acceptance.references.some(row => !row || !hasText(row.source) || !['pass', 'fail', 'indeterminate', 'not-applicable'].includes(row.status)))
    throw new Error('请提供每块板每个选定面的独立参考判定和来源。');
  const refs = new Map(acceptance.references.map(row => [key(row), row]));
  if (refs.size !== candidate.rows.length || candidate.rows.some(row => !refs.has(key(row)))) throw new Error('参考判定与楼板核查范围不一致。');
  const changes = candidate.rows.map((row, i) => {
    const previous = baseline.rows[i];
    const reference = refs.get(key(row))!;
    const improvement = previous.reason === missingReason && ['pass', 'fail'].includes(row.status);
    return { before: previous, after: row, reference, improvement };
  });
  const improved = changes.filter(row => row.improvement).length;
  const accepted = hasText(before.revision) && hasText(after.revision) && before.revision !== after.revision && improved > 0 &&
    changes.every(row => row.after.status === row.reference.status && (row.improvement || studyDigest(row.before) === studyDigest(row.after)));
  const rollbackTarget = studyDigest(before), version = studyDigest(after);
  const base = { requestId: acceptance.id, actor: acceptance.actor, time: acceptance.time };
  const events: EngineeringUpdateEvent[] = [{ ...base, id: `${base.requestId}:request`, kind: 'request', channel: 'data',
    baseline: rollbackTarget, trigger: `JG-07 ${missingReason}`, acceptance: '补导结果与独立参考一致，保留既有结果。' }];
  if (accepted) events.push(
    { ...base, id: `${base.requestId}:change`, kind: 'change', version, artifact: 'engineering_evidence.json',
      validation: '复核板面身份、保护层类型及独立判定。' },
    { ...base, id: `${base.requestId}:observation`, kind: 'observation', version, report: studyDigest(candidate),
      result: `${improved} 个板面从缺导出转为可核算。` });
  else events.push({ ...base, id: `${base.requestId}:reject`, kind: 'reject', reason: '版本、补导结果或对照判定未通过验收。' });
  const ledger = events.reduce(appendEngineeringUpdate, { version: 1, events: [] } as EngineeringUpdateLedger);
  return { accepted, baseline, candidate, changes, ledger, rollbackTarget };
}
