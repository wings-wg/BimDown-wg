import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { DwellingMinimumRule } from './dwelling-minimum-rule.js';
import { blankDwellingReview, blankDwellingRow, editDwellingReviewRow, getDwellingReview, parseDwellingReviewPaste,
  readDwellingReviewEvidence, saveDwellingReview, type DwellingReview, type DwellingReviewRow } from './dwelling-review.js';

const pageSize = 20;
const message = (value: unknown) => value instanceof Error ? value.message : String(value);

export function DwellingReviewFields({ rule, busy, revision, onSaved }: {
  rule: DwellingMinimumRule; busy: boolean; revision: number; onSaved: () => void;
}) {
  const ds = useDataSource();
  const [evidence, setEvidence] = useState<Awaited<ReturnType<typeof readDwellingReviewEvidence>>>();
  const [draft, setDraft] = useState(blankDwellingReview);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [paste, setPaste] = useState('');
  const [page, setPage] = useState(0);
  const request = useRef<AbortController>(undefined);
  const activePage = Math.min(page, Math.max(0, Math.ceil(draft.dwellings.length / pageSize) - 1));

  useEffect(() => {
    const load = new AbortController();
    request.current = load;
    setEvidence(undefined); setDraft(blankDwellingReview); setDirty(false); setError(''); setNotice(''); setPaste(''); setPage(0);
    void readDwellingReviewEvidence(ds).then(snapshot => {
      if (load.signal.aborted) return;
      const loaded = getDwellingReview(snapshot, rule);
      setEvidence(snapshot); setDraft(loaded.draft);
      if (loaded.saved) setNotice('已读取本项目的住房复核。');
    }).catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, rule, revision, reload]);

  function update(patch: Partial<DwellingReview>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setDirty(true); setNotice('');
  }
  function editRow(index: number, patch: Partial<DwellingReviewRow>) {
    update({ dwellings: draft.dwellings.map((row, i) => i === index ? editDwellingReviewRow(row, patch) : row),
      ...((Object.hasOwn(patch, 'building') || Object.hasOwn(patch, 'id')) && { complete: false }) });
  }
  function append(rows: DwellingReviewRow[]) {
    if (draft.dwellings.length + rows.length > 20_000) { setError('住房清单最多 20,000 户。'); return; }
    update({ dwellings: [...draft.dwellings, ...rows], complete: false });
    setPage(Math.floor(draft.dwellings.length / pageSize)); setError('');
  }
  async function save() {
    if (!evidence || !dirty || saving || busy) return;
    const load = request.current;
    setSaving(true); setError('');
    try {
      const saved = await saveDwellingReview(ds, evidence, rule, draft);
      if (!load?.signal.aborted) {
        setEvidence(saved); setDraft(getDwellingReview(saved, rule).draft); setDirty(false); setNotice('已保存整项目住房复核，请重新审核并运行核查。');
      }
      onSaved();
    } catch (reason) { if (!load?.signal.aborted) setError(message(reason)); }
    finally { setSaving(false); }
  }

  const unresolved = draft.dwellings.filter(row => !row.confirmed || row.accessible === null || !row.source.trim()).length;
  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{rule.id} · 整项目无障碍住房复核</legend>
    <small>当前条款：至少 {rule.minimumCount} 套，且不少于总户数的 {rule.minimumFraction.numerator}/{rule.minimumFraction.denominator}（向上取整）。</small>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!evidence && !error && <p role="status">正在读取项目住房证据…</p>}
    {evidence && <>
      <p>项目：{evidence.projectId} · 工程版本：{evidence.modelRevision}</p>
      <label>住房配建条款适用性<select value={draft.decision} onChange={event => update({ decision: event.target.value as DwellingReview['decision'] })}>
        <option value="">待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
      </select></label>
      {!!draft.decision && <label>项目适用性依据<input value={draft.applicabilitySource} onChange={event => update({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && <>
        <label>已复核最低配建套数<input type="number" min="0" step="1" value={draft.minimumCount}
          onChange={event => update({ minimumCount: event.target.value, basisConfirmed: false })} /></label>
        <label>已复核比例分子<input type="number" min="1" step="1" value={draft.numerator}
          onChange={event => update({ numerator: event.target.value, basisConfirmed: false })} /></label>
        <label>已复核比例分母<input type="number" min="1" step="1" value={draft.denominator}
          onChange={event => update({ denominator: event.target.value, basisConfirmed: false })} /></label>
        <label>配建依据及采用版本<input value={draft.basisSource} onChange={event => update({ basisSource: event.target.value, basisConfirmed: false })} /></label>
        <label><input type="checkbox" checked={draft.basisConfirmed} onChange={event => update({ basisConfirmed: event.target.checked })} />已核对配建依据及以上限值在本项目的适用性</label>
        <label>整项目覆盖范围依据<input value={draft.scopeSource} onChange={event => update({ scopeSource: event.target.value, complete: false })} /></label>
        <label>独立核定住宅总户数<input type="number" min="1" step="1" value={draft.expectedCount}
          onChange={event => update({ expectedCount: event.target.value, complete: false })} /></label>
        <label>总户数核定来源<input value={draft.countSource} onChange={event => update({ countSource: event.target.value, complete: false })} /></label>
        <details><summary>粘贴逐户清单</summary>
          <small>四列以制表符分隔，首行为“幢号、户号、无障碍分类、来源”。分类填“是”“否”或“待核”。导入的分类须再确认。</small>
          <label>住房清单文本<textarea rows={5} value={paste} onChange={event => setPaste(event.target.value)}
            placeholder={'幢号\t户号\t无障碍分类\t来源\n1号楼\t101\t是\t已复核套型图'} /></label>
          <button type="button" disabled={!paste.trim()} onClick={() => {
            try { const rows = parseDwellingReviewPaste(paste); append(rows); }
            catch (reason) { setError(message(reason)); }
          }}>将粘贴记录追加为待确认住户</button>
        </details>
        <p>当前清单 {draft.dwellings.length} 户 · 分类或来源待确认 {unresolved} 户。</p>
        <button type="button" onClick={() => append([{ ...blankDwellingRow }])}>添加住户</button>{' '}
        <button type="button" disabled={!draft.dwellings.length} onClick={() => update({ dwellings: draft.dwellings.map(row =>
          editDwellingReviewRow(row, { confirmed: true })) })}>确认全清单中已有分类及来源的住户</button>
        {draft.dwellings.slice(activePage * pageSize, (activePage + 1) * pageSize).map((row, offset) => {
          const index = activePage * pageSize + offset;
          return <fieldset key={index} className="model-check-storey"><legend>住户 {index + 1}</legend>
            <label>幢号<input value={row.building} onChange={event => editRow(index, { building: event.target.value })} /></label>
            <label>户号<input value={row.id} onChange={event => editRow(index, { id: event.target.value })} /></label>
            <label>无障碍住房分类<select value={row.accessible === null ? '' : String(row.accessible)} onChange={event =>
              editRow(index, { accessible: event.target.value === '' ? null : event.target.value === 'true' })}>
              <option value="">待核</option><option value="true">是</option><option value="false">否</option>
            </select></label>
            <label>逐户分类来源<input value={row.source} onChange={event => editRow(index, { source: event.target.value })} /></label>
            <label><input type="checkbox" checked={row.confirmed} disabled={row.accessible === null || !row.source.trim() || !row.building.trim() || !row.id.trim()}
              onChange={event => editRow(index, { confirmed: event.target.checked })} />已复核该户分类</label>
            <button type="button" onClick={() => update({ dwellings: draft.dwellings.filter((_, i) => i !== index), complete: false })}>移除此住户</button>
          </fieldset>;
        })}
        {draft.dwellings.length > pageSize && <div>
          <button type="button" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>上一页住户</button>
          <span>第 {activePage + 1}/{Math.ceil(draft.dwellings.length / pageSize)} 页</span>
          <button type="button" disabled={(activePage + 1) * pageSize >= draft.dwellings.length} onClick={() => setPage(activePage + 1)}>下一页住户</button>
        </div>}
        <label><input type="checkbox" checked={draft.complete} onChange={event => update({ complete: event.target.checked })} />已核对清单覆盖整项目且与独立核定总户数一致</label>
        {!!unresolved && <small>分类待核的住户可以保存，核查结果仍为无法判断。</small>}
      </>}
      {dirty && <small>当前修改待保存。修改住户标识或清单后，需重新确认整项目覆盖。</small>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>保存整项目住房复核</button>
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取住房证据（放弃未保存修改）</button>
  </fieldset>;
}
