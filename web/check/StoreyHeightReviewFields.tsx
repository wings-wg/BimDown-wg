import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { EngineeringRule } from './core/index.js';
import { isStoreyPair, storeyHeightMetres } from './storey-height.js';
import { blankStoreyHeightDraft, consecutiveStoreyPairs, getStoreyHeightDraft, readStoreyHeightReview,
  saveConsecutiveStoreyReviews, saveStoreyHeightReview, type StoreyHeightDraft } from './storey-height-review.js';
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
export function StoreyHeightReviewFields({ rule, revision, currentLevel, busy, onSaved }: {
  rule: EngineeringRule; revision: number; currentLevel: string; busy: boolean; onSaved: () => void;
}) {
  const ds = useDataSource();
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readStoreyHeightReview>>>();
  const [selected, setSelected] = useState(''); const id = selected || currentLevel;
  const [review, setReview] = useState<Awaited<ReturnType<typeof getStoreyHeightDraft>>>();
  const [draft, setDraft] = useState(blankStoreyHeightDraft);
  const [batchSource, setBatchSource] = useState('');
  const [dirty, setDirty] = useState(false); const [saving, setSaving] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [reload, setReload] = useState(0);
  const request = useRef<AbortController>(undefined);
  const level = snapshot?.levelData.levels.find(level => level.id === id);
  const upper = snapshot?.levelData.levels.find(level => level.id === draft.upperLevelId);
  const pairs = snapshot ? consecutiveStoreyPairs(snapshot, rule) : [];
  const delta = level && upper && isStoreyPair(level, upper) ? storeyHeightMetres(level.elevation, upper.elevation, snapshot?.levelData.scale) : undefined;
  useEffect(() => {
    const load = new AbortController(); request.current = load; setSnapshot(undefined); setError(''); setNotice(''); setBatchSource('');
    void readStoreyHeightReview(ds).then(value => { if (!load.signal.aborted) setSnapshot(value); })
      .catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, rule, revision, reload]);
  useEffect(() => {
    let active = true; setReview(undefined); setDraft(blankStoreyHeightDraft); setDirty(false);
    if (snapshot && level) void getStoreyHeightDraft(snapshot, id, rule).then(value => {
      if (active) { setReview(value); setDraft(value.draft); }
    }).catch(reason => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [snapshot, level, id, rule]);
  function update(patch: Partial<StoreyHeightDraft>) { setDraft(previous => ({ ...previous, ...patch })); setDirty(true); setNotice(''); }
  async function save(batch = false) {
    if (!snapshot || saving || busy || (batch ? dirty || !batchSource.trim() : !level || !review || !dirty)) return;
    const load = request.current; setSaving(true); setError('');
    try {
      const updated = batch ? await saveConsecutiveStoreyReviews(ds, snapshot, rule, batchSource)
        : await saveStoreyHeightReview(ds, snapshot, id, rule, draft);
      if (!load?.signal.aborted) {
        setSnapshot(updated);
        setNotice(batch ? `已保存 ${pairs.length} 层建筑层高复核，请重新审核并运行核查。` : '已保存本楼层建筑层高复核，请重新审核并运行核查。');
      }
      onSaved();
    } catch (reason) { if (!load?.signal.aborted) setError(message(reason)); }
    finally { setSaving(false); }
  }
  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{rule.id} · 建筑层高项目复核</legend>
    <small>自动配对仅为候选。按本条适用范围复核建筑完成面标高或录入已复核层高，填写依据后保存。</small>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!snapshot && !error && <p role="status">正在读取层高复核…</p>}
    {pairs.length > 0 && <details>
      <summary>批量复核连续楼层（{pairs.length} 层）</summary>
      <ul>{pairs.map(({ lower, upper, heightM }) => <li key={lower.id}>{lower.name} → {upper.name} · {heightM} m</li>)}</ul>
      <label>以上楼层共同的适用性及建筑标高依据<input value={batchSource} onChange={event => setBatchSource(event.target.value)} /></label>
      <button type="button" disabled={dirty || !batchSource.trim()} onClick={() => void save(true)}>确认并保存以上 {pairs.length} 层</button>
    </details>}
    {snapshot && <label>建筑层高复核楼层<select value={level?.id ?? ''} onChange={event => { setSelected(event.target.value); setError(''); setNotice(''); }}>
      <option value="">请选择楼层</option>{snapshot.levelData.levels.map(level => <option key={level.id} value={level.id}>{level.name} · {level.elevation ?? '缺标高'} {snapshot.levelData.unit}</option>)}
    </select></label>}
    {review && level && <>
      {review.stale && <p>楼层、单位或配对范围已变化，请重新复核。</p>}
      {!review.saved && <small>尚未保存本条款版本的复核；候选配对不会自动用于判定。</small>}
      {review.saved && <small>已读取保存的层高复核。</small>}
      <label>本楼层层高复核方式<select value={draft.mode} onChange={event => update({ mode: event.target.value as StoreyHeightDraft['mode'], source: '' })}>
        <option value="">待复核</option><option value="upper">确认上方建筑标高</option><option value="manual">手工录入建筑层高</option><option value="excluded">确认不适用</option>
      </select></label>
      {draft.mode === 'upper' && <>
        <label>已复核上方建筑标高<select value={draft.upperLevelId} onChange={event => update({ upperLevelId: event.target.value, source: '' })}>
          <option value="">请选择上方标高</option>{snapshot?.levelData.levels.filter(upper => isStoreyPair(level, upper)).map(upper => <option key={upper.id} value={upper.id}>{upper.name} · {upper.elevation} {snapshot?.levelData.unit}</option>)}
        </select></label>
        <small>{delta === undefined ? '当前配对缺少有效单位或标高。' : `候选建筑层高 ${delta} m`}</small>
      </>}
      {draft.mode === 'manual' && <label>已复核建筑层高（m）<input type="number" min="0" step="any" value={draft.height} onChange={event => update({ height: event.target.value })} /></label>}
      {!!draft.mode && <label>本楼层适用性及层高取数依据<input value={draft.source} onChange={event => update({ source: event.target.value })} placeholder="建筑剖面、建筑标高口径或排除依据" /></label>}
      {dirty && <small>当前修改待保存。切换楼层前请先保存。</small>}
      <button type="button" disabled={!dirty || !draft.mode} onClick={() => void save()}>保存本楼层层高复核</button>
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取层高复核（放弃未保存修改）</button>
  </fieldset>;
}
