import { evidenceEnvelopeStatus, objectId, type ObjectRef } from './model-catalog.js';
import { validRef } from './reviewed-evidence.js';
import { studyDigest } from './study.js';
import { appendEngineeringUpdate, type EngineeringUpdateEvent, type EngineeringUpdateLedger } from './updates.js';

type RuleInput = { id: 'JN-02'; source: { document: string; locator: string; text: string };
  basis: string; minimumGrade: number; reviewer?: string; applicability: string };
export type WindowAirtightnessScope = { object: ObjectRef; revitUniqueId: string; decision: 'applies' | 'excluded';
  source: string; observationSource?: string; ownerRevitUniqueId?: string; observationGrade?: number };
type Scope = WindowAirtightnessScope;
type Evidence = { revision?: string; document: unknown; windowKeys: string[] };
type Result = 'pass' | 'fail' | 'indeterminate' | 'not-applicable';
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const grade = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const tool = 'window.airtightness-minimum-grade@1';

export function compileWindowAirtightness(input: RuleInput) {
  const source = input?.source;
  if (input?.id !== 'JN-02' || ![source?.document, source?.locator, source?.text, input.basis, input.applicability].every(text) ||
    !grade(input.minimumGrade) || (input.reviewer !== undefined && !text(input.reviewer)))
    throw new Error('请提供 JN-02 的来源、适用条件、分级依据及正整数最低等级。');
  const limits = [...source.text.matchAll(/(?:不低于|不小于|至少|≥)\s*([1-9]\d*)\s*级/g)];
  if (limits.length !== 1 || Number(limits[0][1]) !== input.minimumGrade ||
    !source.text.includes('气密') || !source.text.includes('外窗'))
    throw new Error('原文须含一项明确的外窗气密性等级下限，候选阈值须与原文一致。');
  return { ...input, tool, version: studyDigest([tool, input.id, source, input.basis, input.minimumGrade, input.applicability]),
    reviewed: text(input.reviewer) };
}

type Candidate = { status?: unknown; scope?: unknown; ownerRevitUniqueId?: unknown; grade?: unknown; basis?: unknown; source?: unknown };
type Observation = { object?: ObjectRef; revitUniqueId?: string; modelFacts?: {
  typeRevitUniqueId?: string; windowAirtightness?: { instance?: Candidate | null; type?: Candidate | null } } };

export function evaluateWindowAirtightness(input: RuleInput, scope: Scope[], evidence: Evidence) {
  const rule = compileWindowAirtightness(input);
  if (!Array.isArray(scope) || !scope.length || scope.some(row => !validRef(row?.object) || row.object.table !== 'window' ||
    !text(row.revitUniqueId) || !text(row.source) || !['applies', 'excluded'].includes(row.decision)) ||
    new Set(scope.map(row => objectId(row.object))).size !== scope.length ||
    new Set(scope.map(row => row.revitUniqueId)).size !== scope.length)
    throw new Error('请提供唯一的逐窗作用域、Revit 标识及适用性复核。');
  const current = evidenceEnvelopeStatus(evidence.document, evidence.revision);
  const raw = evidence.document as { observations?: Observation[] } | null;
  const byObject = new Map<string, Observation[]>();
  for (const row of Array.isArray(raw?.observations) ? raw.observations : []) {
    if (row?.object?.table !== 'window' || !validRef(row.object)) continue;
    const key = objectId(row.object);
    const matches = byObject.get(key) ?? [];
    matches.push(row);
    byObject.set(key, matches);
  }
  const counts = new Map<string, number>();
  for (const key of evidence.windowKeys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const rows = scope.map(target => {
    const key = objectId(target.object);
    const result = (status: Result, reason: string, adopted?: { grade: number; scope: string; basis: string; source: string }) =>
      ({ object: target.object, revitUniqueId: target.revitUniqueId, status, reason, adopted });
    if (!rule.reviewed) return result('indeterminate', 'rule-review-required');
    if (counts.get(key) !== 1) return result('indeterminate', 'missing-or-ambiguous-window');
    if (current !== 'current') return result('indeterminate', 'invalid-or-stale-evidence');
    const observations = byObject.get(key) ?? [];
    if (observations.length !== 1 || observations[0].revitUniqueId !== target.revitUniqueId)
      return result('indeterminate', 'missing-or-conflicting-window-identity');
    if (target.decision === 'excluded') return result('not-applicable', 'reviewed-exclusion');
    const facts = observations[0].modelFacts;
    const air = facts?.windowAirtightness;
    const values = [['instance', air?.instance, target.revitUniqueId], ['type', air?.type, facts?.typeRevitUniqueId]] as const;
    const entries = values.filter(([, v]) => v != null);
    if (!entries.length) return result('indeterminate', 'missing-air-tightness-export');
    if (entries.some(([scope, value, owner]) => !text(owner) || value?.status !== 'observed' || value.scope !== scope ||
      value.ownerRevitUniqueId !== owner || !grade(value.grade) || !text(value.basis) || !text(value.source)))
      return result('indeterminate', 'invalid-exported-air-tightness');
    const [[from, value]] = entries;
    if (entries.some(([, other]) => other?.grade !== value?.grade || other?.basis !== value?.basis || other?.source !== value?.source))
      return result('indeterminate', 'conflicting-instance-and-type');
    if (value!.basis !== rule.basis) return result('indeterminate', 'incompatible-grading-basis');
    if (value!.source !== target.observationSource || value!.ownerRevitUniqueId !== target.ownerRevitUniqueId ||
      value!.grade !== target.observationGrade)
      return result('indeterminate', 'observation-review-required');
    const adopted = { grade: value!.grade as number, scope: from, basis: rule.basis, source: value!.source as string };
    return result(adopted.grade >= rule.minimumGrade ? 'pass' : 'fail', 'minimum-grade-comparison', adopted);
  });
  return { rule, revision: evidence.revision, rows };
}

export function verifyWindowAirtightnessUpdate(input: RuleInput, scope: Scope[], before: Evidence, after: Evidence,
  acceptance: { id: string; actor: string; time: string; references: { revitUniqueId: string; status: Result; source: string }[] }) {
  if (![acceptance?.id, acceptance?.actor].every(text) || !Number.isFinite(Date.parse(acceptance?.time)) ||
    !Array.isArray(acceptance.references) || acceptance.references.length !== scope.length ||
    new Set(acceptance.references.map(row => row.revitUniqueId)).size !== scope.length ||
    acceptance.references.some(row => !text(row.source) || !scope.some(target => target.revitUniqueId === row.revitUniqueId)))
    throw new Error('验收须为每个窗口提供独立的预期判定和来源。');
  const baseline = evaluateWindowAirtightness(input, scope, before);
  const candidate = evaluateWindowAirtightness(input, scope, after);
  const changes = candidate.rows.map((row, i) => ({ revitUniqueId: row.revitUniqueId, before: baseline.rows[i], after: row,
    reference: acceptance.references.find(ref => ref.revitUniqueId === row.revitUniqueId)! }));
  const improved = changes.filter(row => row.before.reason === 'missing-air-tightness-export' &&
    ['pass', 'fail'].includes(row.after.status));
  const accepted = text(before.revision) && text(after.revision) && before.revision !== after.revision && improved.length > 0 &&
    changes.every(row => row.after.status === row.reference.status &&
      (improved.includes(row) || studyDigest(row.before) === studyDigest(row.after)));
  const baselineVersion = studyDigest(before), candidateVersion = studyDigest(after);
  const base = { requestId: acceptance.id, actor: acceptance.actor, time: acceptance.time };
  const events: EngineeringUpdateEvent[] = [{ ...base, id: `${base.requestId}:request`, kind: 'request', channel: 'data',
    baseline: baselineVersion, trigger: 'JN-02 missing-air-tightness-export',
    acceptance: '目标窗与独立参考一致，既有判定保持一致。' }];
  if (accepted) events.push(
    { ...base, id: `${base.requestId}:change`, kind: 'change', version: candidateVersion, artifact: 'engineering_evidence.json',
      validation: '核对逐窗身份、分级依据、证据来源和独立参考判定。' },
    { ...base, id: `${base.requestId}:observation`, kind: 'observation', version: candidateVersion,
      report: studyDigest(candidate), result: `${improved.length} 个窗口从缺导出转为可比较。` });
  else events.push({ ...base, id: `${base.requestId}:reject`, kind: 'reject', reason: '版本、证据改善或配对参考未通过验收。' });
  const ledger = events.reduce(appendEngineeringUpdate, { version: 1, events: [] } as EngineeringUpdateLedger);
  return { accepted, baseline, candidate, changes, ledger, rollbackTarget: baselineVersion };
}
