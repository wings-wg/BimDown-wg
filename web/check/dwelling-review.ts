import { inspectDwellingInventory } from './dwelling-minimum.js';
import { validateDwellingMinimumRule, type DwellingMinimumRule } from './dwelling-minimum-rule.js';
import { sameDwellingMinimum, validDwellingMinimum, type MinimumDwellingCount } from './core/dwelling-count.js';
import { objectId, parseEvidence } from './tool-evidence.js';
import { writeProjectReviewEvidence, type ProjectReviewFiles, type ProjectReviewEvidence } from './project-review-evidence.js';

export type DwellingReviewRow = { building: string; id: string; accessible: boolean | null; confirmed: boolean; source: string };
export type DwellingReview = {
  decision: '' | 'applies' | 'does-not-apply'; applicabilitySource: string;
  minimumCount: string; numerator: string; denominator: string; basisSource: string; basisConfirmed: boolean;
  complete: boolean; expectedCount: string; scopeSource: string; countSource: string; dwellings: DwellingReviewRow[];
};
export const blankDwellingReview: DwellingReview = { decision: '', applicabilitySource: '', minimumCount: '', numerator: '', denominator: '',
  basisSource: '', basisConfirmed: false, complete: false, expectedCount: '', scopeSource: '', countSource: '', dwellings: [] };
export const blankDwellingRow: DwellingReviewRow = { building: '', id: '', accessible: null, confirmed: false, source: '' };
export { readProjectReviewEvidence as readDwellingReviewEvidence } from './project-review-evidence.js';
type Files = ProjectReviewFiles;
type Parsed = ReturnType<typeof parseEvidence>;
type Applicability = NonNullable<ReturnType<Parsed['applicability']['get']>>;
const applicationKey = (object: Parameters<typeof objectId>[0], rule: Pick<DwellingMinimumRule, 'id' | 'version' | 'applicability'>) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);

type ReviewEvidence = ProjectReviewEvidence;

/** Paste is candidate data. Even explicit classifications require confirmation after import. */
export function parseDwellingReviewPaste(text: string): DwellingReviewRow[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/(?:\r?\n)+$/, '').split(/\r?\n/);
  if (lines.shift()?.trim() !== '幢号\t户号\t无障碍分类\t来源') throw new Error('表头须为：幢号、户号、无障碍分类、来源，以制表符分隔。');
  if (!lines.length || lines.length > 20_000) throw new Error('请提供 1 至 20,000 户记录。');
  return lines.map((line, index) => {
    const cells = line.split('\t').map(cell => cell.trim());
    if (cells.length !== 4 || !cells[0] || !cells[1] || !['是', '否', '待核'].includes(cells[2]))
      throw new Error(`第 ${index + 2} 行须有幢号、户号、分类（是/否/待核）和来源四列。`);
    return { building: cells[0], id: cells[1], accessible: cells[2] === '待核' ? null : cells[2] === '是', source: cells[3], confirmed: false };
  });
}

export function editDwellingReviewRow(row: DwellingReviewRow, patch: Partial<DwellingReviewRow>): DwellingReviewRow {
  const next = { ...row, ...patch };
  if (['building', 'id', 'accessible', 'source'].some(key => Object.hasOwn(patch, key))) next.confirmed = false;
  if (!next.building.trim() || !next.id.trim() || next.accessible === null || !next.source.trim()) next.confirmed = false;
  return next;
}

export function getDwellingReview(evidence: ReviewEvidence, rule: DwellingMinimumRule): { draft: DwellingReview; saved: boolean } {
  validateDwellingMinimumRule(rule);
  const object = { scope: 'global', table: 'project', id: evidence.projectId };
  const key = applicationKey(object, rule);
  if (evidence.parsed.duplicate.has(key)) throw new Error('项目的条款适用性记录重复，请先处理冲突。');
  const decision = evidence.parsed.applicability.get(key);
  const basis = decision?.dwellingCountBasis as (MinimumDwellingCount & { source?: string }) | undefined;
  const raw = evidence.parsed.dwellingInventory as Record<string, unknown> | undefined;
  let rows: DwellingReviewRow[] = [];
  if (raw !== undefined) {
    if (!raw || raw.projectId !== evidence.projectId || raw.scope !== 'whole-residential-project' ||
        typeof raw.complete !== 'boolean' || !Array.isArray(raw.dwellings) || raw.dwellings.length > 20_000 ||
        !Number.isSafeInteger(raw.expectedCount) || (raw.expectedCount as number) <= 0 ||
        typeof raw.scopeSource !== 'string' || typeof raw.countSource !== 'string')
      throw new Error('已保存的住房清单格式或项目范围无效，请核对证据文件。');
    rows = raw.dwellings.map((value: unknown) => {
      const row = value as DwellingReviewRow | null;
      if (!row || typeof row.building !== 'string' || typeof row.id !== 'string' ||
          (typeof row.accessible !== 'boolean' && row.accessible !== null) || typeof row.confirmed !== 'boolean' ||
          (row.source !== undefined && typeof row.source !== 'string')) throw new Error('已保存的逐户记录格式无效。');
      return { ...row, building: row.building, id: row.id, accessible: row.accessible, confirmed: row.confirmed, source: row.source ?? '' };
    });
  }
  const matchingBasis = basis && validDwellingMinimum(basis) &&
    sameDwellingMinimum(basis, rule) && !!basis.source?.trim();
  return { saved: !!decision, draft: { ...blankDwellingReview, decision: decision?.decision ?? '', applicabilitySource: decision?.source ?? '',
    minimumCount: String(basis?.minimumCount ?? rule.minimumCount), numerator: String(basis?.minimumFraction?.numerator ?? rule.minimumFraction.numerator),
    denominator: String(basis?.minimumFraction?.denominator ?? rule.minimumFraction.denominator), basisSource: basis?.source ?? '',
    basisConfirmed: !!matchingBasis, complete: raw?.complete === true, expectedCount: raw ? String(raw.expectedCount) : '',
    scopeSource: (raw?.scopeSource as string | undefined) ?? '', countSource: (raw?.countSource as string | undefined) ?? '', dwellings: rows } };
}

function storeReview(evidence: ReviewEvidence, rule: DwellingMinimumRule, draft: DwellingReview) {
  getDwellingReview(evidence, rule);
  if (!['applies', 'does-not-apply'].includes(draft.decision) || !draft.applicabilitySource.trim())
    throw new Error('请选择项目适用性并填写依据。');
  const value = evidence.raw === null
    ? { version: 1, modelRevision: evidence.modelRevision, measurements: [], applicability: [] } : JSON.parse(evidence.raw);
  const object = { scope: 'global', table: 'project', id: evidence.projectId };
  const decision: Applicability = { object, ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability,
    decision: draft.decision as 'applies' | 'does-not-apply', source: draft.applicabilitySource.trim() };
  if (draft.decision === 'applies') {
    const basis = { minimumCount: Number(draft.minimumCount), minimumFraction: { numerator: Number(draft.numerator), denominator: Number(draft.denominator) },
      source: draft.basisSource.trim() };
    if (![draft.minimumCount, draft.numerator, draft.denominator].every(text => !!text.trim()) || !draft.basisConfirmed ||
        !basis.source || !validDwellingMinimum(basis) || !sameDwellingMinimum(basis, rule))
      throw new Error('请复核配建依据、最低套数及比例，数值须与当前条款一致。');
    const inventory = { projectId: evidence.projectId, scope: 'whole-residential-project', complete: draft.complete,
      expectedCount: Number(draft.expectedCount), scopeSource: draft.scopeSource.trim(), countSource: draft.countSource.trim(),
      dwellings: draft.dwellings.map(row => ({ ...row, building: row.building.trim(), id: row.id.trim(), source: row.source.trim() })) };
    const inspected = inspectDwellingInventory(inventory, evidence.projectId);
    if (!inspected.inventory) throw new Error(inspected.problem);
    if (inventory.dwellings.some(row => row.confirmed && (row.accessible === null || !row.source)))
      throw new Error('已确认住户须有明确分类和复核来源。');
    decision.dwellingCountBasis = basis;
    value.dwellingInventory = inventory;
  }
  value.applicability = [...(value.applicability as Applicability[]).filter(entry => applicationKey(entry.object, {
    id: entry.ruleId, version: entry.ruleVersion, applicability: entry.applicability,
  }) !== applicationKey(object, rule)), decision];
  const text = JSON.stringify(value, null, 2) + '\n';
  parseEvidence(text, evidence.modelRevision);
  return text;
}

export async function saveDwellingReview(ds: Files, evidence: ReviewEvidence, rule: DwellingMinimumRule, draft: DwellingReview) {
  return writeProjectReviewEvidence(ds, evidence, () => storeReview(evidence, rule, draft));
}
