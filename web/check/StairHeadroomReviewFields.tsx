import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { readCheckLevels } from './check-room-model.js';
import { stairHeadroomBranches, stairHeadroomTables, type ComponentMinimumRule } from './component-minimum.js';
import { readStairHeadroomInventory } from './stair-headroom.js';
import { blankStairHeadroomReview, getStairHeadroomReview, readStairHeadroomReviewEvidence, saveStairHeadroomReview,
  type StairHeadroomReview, type StairReviewObject } from './stair-headroom-review.js';

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function StairHeadroomReviewFields({ levelData, currentLevel, rules, busy, locate, onSaved }: {
  levelData?: Awaited<ReturnType<typeof readCheckLevels>>;
  currentLevel: string;
  rules: ComponentMinimumRule[];
  busy: boolean;
  locate: (object: StairReviewObject['object']) => void;
  onSaved: () => void;
}) {
  const ds = useDataSource();
  const [floor, setFloor] = useState<string>();
  const [selected, setSelected] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [snapshot, setSnapshot] = useState<{
    inventory: Awaited<ReturnType<typeof readStairHeadroomInventory>>;
    evidence: Awaited<ReturnType<typeof readStairHeadroomReviewEvidence>>;
  }>();
  const [review, setReview] = useState<ReturnType<typeof getStairHeadroomReview>>();
  const [draft, setDraft] = useState(blankStairHeadroomReview);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController>(undefined);
  const level = levelData?.levels.find(entry => entry.id === (floor ?? currentLevel));
  const rule = rules.find(item => item.id === ruleId) ?? rules[0];
  const target = snapshot?.inventory.objects.get(selected);

  useEffect(() => {
    const load = new AbortController();
    request.current = load;
    setSnapshot(undefined);
    setError('');
    setNotice('');
    if (levelData && level) void Promise.all([readStairHeadroomInventory(ds, [level]),
      readStairHeadroomReviewEvidence(ds, levelData.raw[0])]).then(async ([inventory, evidence]) => {
      const files = await ds.listFiles?.();
      if (inventory.sources.some(source => source.text === null && files?.includes(`${level.id}/${source.table}.csv`) ||
          source.geometryText === null && files?.includes(`${level.id}/${source.table}.geojson`)))
        throw new Error('楼梯构件文件存在但无法读取。');
      if (!load.signal.aborted) setSnapshot({ inventory, evidence });
    }).catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, levelData, level, reload]);

  useEffect(() => {
    setReview(undefined);
    setDraft(blankStairHeadroomReview);
    setDirty(false);
    if (snapshot && level && target?.object.scope === level.id && !snapshot.inventory.duplicates.has(selected)) {
      try {
        const existing = getStairHeadroomReview(snapshot.evidence, target, rule);
        setReview(existing); setDraft(existing.draft);
      } catch (reason) { setError(message(reason)); }
    }
  }, [snapshot, level, target, selected, rule]);

  function update(patch: Partial<StairHeadroomReview>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setDirty(true);
    setNotice('');
  }

  async function save() {
    if (!target || !level || target.object.scope !== level.id || !levelData || !snapshot || !review || !dirty || saving || busy) return;
    const load = request.current;
    setSaving(true);
    setError('');
    try {
      const evidence = await saveStairHeadroomReview(ds, snapshot.inventory, selected, rule, snapshot.evidence, new Map([
        ['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
        ...snapshot.inventory.sources.flatMap(source => [
          [`${level.id}/${source.table}.csv`, source.text] as [string, string | null],
          [`${level.id}/${source.table}.geojson`, source.geometryText] as [string, string | null],
        ]),
      ]), draft);
      if (!load?.signal.aborted) {
        setSnapshot({ ...snapshot, evidence });
        setNotice(`已保存 ${target.name} 的楼梯净空复核。`);
      }
      onSaved();
    } catch (reason) {
      if (!load?.signal.aborted) setError(message(reason));
    } finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>楼梯分部位净空复核</legend>
    <small>按实际梯段或平台复核适用步行区域内的最低垂直净高，并确认结构、风管及其他管线障碍的覆盖范围。</small>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {level && !snapshot && !error && <p role="status">正在读取楼梯构件和工程证据…</p>}
    {rules.length > 1 && <label>楼梯净空条款<select value={rule.id} onChange={event => {
      setRuleId(event.target.value); setError(''); setNotice('');
    }}>
      {rules.map(item => <option key={item.id} value={item.id}>{item.id} · 楼梯净空</option>)}
    </select></label>}
    <label>楼梯复核楼层<select value={level?.id ?? ''} onChange={event => {
      setFloor(event.target.value); setSelected(''); setError(''); setNotice('');
    }}>
      <option value="">请选择楼层</option>
      {levelData?.levels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {snapshot && <>
      {!!snapshot.inventory.missingIds.size && <p>本层有楼梯构件缺少编号，请在模型补齐后复核。</p>}
      <label>复核楼梯构件<select value={target?.object.scope === level?.id ? selected : ''} disabled={!snapshot.inventory.objects.size}
        onChange={event => { setSelected(event.target.value); setError(''); setNotice(''); }}>
        <option value="">{snapshot.inventory.objects.size ? '请选择楼梯构件' : '本层没有楼梯构件记录'}</option>
        {[...snapshot.inventory.objects].map(([key, item]) => <option key={key} value={key} disabled={snapshot.inventory.duplicates.has(key)}>
          {item.name} · {item.object.table} / {item.object.id}{snapshot.inventory.duplicates.has(key) && '（编号重复）'}
        </option>)}
      </select></label>
      {target && <button type="button" onClick={() => locate(target.object)}>定位复核楼梯构件</button>}
    </>}
    {review && <>
      {review.stale && <p>楼梯构件、宿主或楼层记录已变化，请重新复核。</p>}
      {review.saved && !review.stale && !dirty && !notice && <small>已读取保存的楼梯净空复核。</small>}
      {dirty && <small>当前改动待保存。</small>}
      <label>楼梯净空条款适用性<select value={draft.decision} onChange={event => update({ decision: event.target.value as StairHeadroomReview['decision'] })}>
        <option value="" disabled={review.saved}>待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
      </select></label>
      {!!draft.decision && <label>楼梯适用性依据<input value={draft.applicabilitySource} placeholder="如楼梯详图、部位及条款适用范围"
        onChange={event => update({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && target && <>
        <small>当前部位：{stairHeadroomBranches[stairHeadroomTables[target.object.table]].label}，
          净高下限 {rule.thresholds[stairHeadroomTables[target.object.table]]} m。宿主编号：{target.host || '无（独立楼梯记录）'}。</small>
        {target.repeatedTo && <p>多层重复楼梯须逐实例导出，本条记录仍可能无法判断。</p>}
        <label>最低垂直净高<input type="number" min="0" step="any" value={draft.height}
          onChange={event => update({ height: event.target.value })} /></label>
        <label>楼梯净高单位<select value={draft.unit} onChange={event => update({ unit: event.target.value as StairHeadroomReview['unit'] })}>
          <option value="m">m</option><option value="mm">mm</option>
        </select></label>
        <label>最低净高测点编号<input value={draft.location} onChange={event => update({ location: event.target.value })} /></label>
        <label>净高量测来源<input value={draft.measurementSource} onChange={event => update({ measurementSource: event.target.value })} /></label>
        <label><input type="checkbox" checked={draft.coversStructure}
          onChange={event => update({ coversStructure: event.target.checked })} />已复核适用步行区域的结构障碍覆盖</label>
        <label><input type="checkbox" checked={draft.coversServices}
          onChange={event => update({ coversServices: event.target.checked })} />已复核适用步行区域的风管及其他管线障碍覆盖</label>
        <label>障碍覆盖复核依据<input value={draft.coverageSource} onChange={event => update({ coverageSource: event.target.value })} /></label>
        {(!draft.coversStructure || !draft.coversServices) && <small>障碍覆盖尚未全部确认，可保存当前复核，核查结果保留为无法判断。</small>}
      </>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>保存本构件复核</button>
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取楼梯构件证据（放弃未保存修改）</button>
  </fieldset>;
}
