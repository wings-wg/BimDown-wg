import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { readCheckLevels, readCheckRooms } from './check-model.js';
import type { ClearHeightRule } from './core/clear-height.js';
import { blankClearHeightDraft, clearHeightReviewDraft, clearHeightReviewKey, clearHeightRoomFingerprint,
  readClearHeightReviews, readRevitClearHeightDraft, resolveClearHeightReview, saveClearHeightReview,
  type ClearHeightDraft } from './clear-height-review.js';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
type Floor = Awaited<ReturnType<typeof readCheckRooms>>['data'][number];

export function ProjectClearHeightFields({ id, floor, levelData, revision, modelRevision, rule, busy, onSaved }: {
  id: string;
  floor: Floor;
  levelData: Awaited<ReturnType<typeof readCheckLevels>>;
  revision: number;
  modelRevision: string;
  rule: ClearHeightRule;
  busy: boolean;
  onSaved: () => void;
}) {
  const ds = useDataSource();
  const object = { scope: floor.level.id, table: 'space' as const, id };
  const key = clearHeightReviewKey(object, rule);
  const [draft, setDraft] = useState(blankClearHeightDraft);
  const [loaded, setLoaded] = useState<{ raw: string | null; digest: string; saved: boolean; stale: boolean;
    revitDraft: ReturnType<typeof readRevitClearHeightDraft> }>();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController>(undefined);

  useEffect(() => {
    const load = new AbortController();
    request.current = load;
    setLoaded(undefined);
    setDraft(blankClearHeightDraft);
    setDirty(false);
    setError('');
    setNotice('');
    void Promise.all([readClearHeightReviews(ds, modelRevision),
      clearHeightRoomFingerprint(floor.level, levelData.unit, floor.byId.get(id)!)]).then(async ([evidence, digest]) => {
      const resolved = await resolveClearHeightReview(evidence, key, async () => digest);
      if (load.signal.aborted) return;
      if (resolved.status === 'duplicate') throw new Error(resolved.reason);
      setLoaded({ raw: evidence.raw, digest, saved: resolved.status === 'verified', stale: resolved.status === 'stale',
        revitDraft: readRevitClearHeightDraft(evidence, object, rule.nominalHeight) });
      if (resolved.status === 'verified') setDraft(clearHeightReviewDraft(resolved.review));
    }).catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, floor, id, levelData, key, modelRevision, rule.nominalHeight, revision, reload]);

  function update(patch: Partial<ClearHeightDraft>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setDirty(true);
    setNotice('');
  }

  async function save() {
    if (!loaded || !dirty || saving || busy) return;
    const active = request.current;
    setSaving(true);
    setError('');
    try {
      const result = await saveClearHeightReview(ds, object, rule, loaded.digest, draft, {
        modelRevision, evidence: loaded.raw, modelFiles: new Map([
          ['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
          [`${floor.path}.csv`, floor.raw[0]], [`${floor.path}.geojson`, floor.raw[1]],
        ]),
      });
      if (!active?.signal.aborted) {
        setLoaded({ ...loaded, raw: result.raw, saved: true, stale: false });
        setDirty(false);
        setNotice('已保存本房间净高复核。可重新运行核查。');
      }
      onSaved();
    } catch (reason) {
      if (!active?.signal.aborted) setError(message(reason));
    } finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{rule.id} 项目净高复核</legend>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!loaded && !error && <p role="status">正在读取净高复核…</p>}
    {loaded?.stale && <p>房间或楼层记录已变化，请重新填写净高复核。</p>}
    {loaded?.saved && !dirty && !notice && <small>已读取项目保存的复核记录。</small>}
    {loaded && <>
      {dirty && <small>当前改动待保存。</small>}
      <label>净高条款适用性<select value={draft.decision}
        onChange={event => update({ decision: event.target.value as ClearHeightDraft['decision'] })}>
        <option value="" disabled={loaded.saved}>待复核</option>
        <option value="applies">适用 · 普通卧室或起居室</option>
        <option value="excluded">不适用 · 不在本条范围</option>
        <option value="sloped">坡屋顶卧室或起居室 · 另行核查</option>
      </select></label>
      {!!draft.decision && <label>适用性依据<input value={draft.applicabilitySource} placeholder="如建筑平面及房间用途确认记录"
        onChange={event => update({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && <>
        {rule.reviewed && loaded.revitDraft && !loaded.saved &&
          ![draft.minimumHeight, draft.usableArea, draft.lowArea, draft.boundaryRef, draft.source].some(Boolean) &&
          <button type="button" onClick={() => update(loaded.revitDraft!)}>带入 Revit 净高分析待复核</button>}
        <label>使用面积边界编号<input value={draft.boundaryRef} placeholder="填写已复核的净高分析边界编号"
          onChange={event => update({ boundaryRef: event.target.value })} /></label>
        <label>最低完成面净高（m）<input type="number" step="any" min="0" value={draft.minimumHeight}
          onChange={event => update({ minimumHeight: event.target.value })} /></label>
        <label>房间使用面积（m²）<input type="number" step="any" min="0" value={draft.usableArea}
          onChange={event => update({ usableArea: event.target.value })} /></label>
        <label>净高低于 {rule.nominalHeight} m 的面积（m²）<input type="number" step="any" min="0" value={draft.lowArea}
          onChange={event => update({ lowArea: event.target.value })} /></label>
        <label>净高和面积证据来源<input value={draft.source} placeholder="如建筑剖面与净高分析图号"
          onChange={event => update({ source: event.target.value })} /></label>
      </>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>{saving ? '正在保存…' : '保存本房间净高复核'}</button>
    </>}
    {error && <button type="button" onClick={() => setReload(value => value + 1)}>重新读取净高复核</button>}
  </fieldset>;
}
