import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import { INDOOR_OUTDOOR_ELEVATION_DIFFERENCE } from './core/tool-recipes.js';
import type { CheckItem } from './check-import.js';
import { blankMeasurementReview, getMeasurementReview, measurementReviewContract, readMeasurementReview, saveMeasurementReview, slabModelCandidate,
  type MeasurementReview } from './measurement-review.js';

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
export function MeasurementReviewFields({ item, revision, currentLevel, busy, locate, onSaved }: {
  item: CheckItem; revision: number; currentLevel: string; busy: boolean;
  locate: (object: { scope: string; table: string; id: string }) => void; onSaved: () => void;
}) {
  const ds = useDataSource();
  const contract = measurementReviewContract(item);
  const gradeDifference = contract.recipe.concept === INDOOR_OUTDOOR_ELEVATION_DIFFERENCE;
  const difference = contract.recipe.operation === 'difference';
  const elevationLabels = gradeDifference ? ['室内完成地面高程', '室外设计地面高程'] : ['结构层顶面高程', '结构层底面高程'];
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readMeasurementReview>>>();
  const [floor, setFloor] = useState(''); const scope = floor || currentLevel;
  const [key, setKey] = useState('');
  const [review, setReview] = useState<ReturnType<typeof getMeasurementReview>>();
  const [draft, setDraft] = useState(blankMeasurementReview);
  const [dirty, setDirty] = useState(false); const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const request = useRef<AbortController>(undefined);
  const target = snapshot?.inventory.objects.get(key);
  const slabCandidate = difference && contract.recipe.concept === 'slab.cast-in-place-solid-structural-thickness' && snapshot && target
    ? slabModelCandidate(snapshot.parsed.observations.get(key)?.modelFacts) : undefined;
  useEffect(() => {
    const load = new AbortController(); request.current = load;
    setSnapshot(undefined); setError(''); setNotice('');
    void readMeasurementReview(ds, item).then(value => { if (!load.signal.aborted) setSnapshot(value); })
      .catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, item, revision, reload]);
  useEffect(() => {
    setReview(undefined); setDraft(blankMeasurementReview); setDirty(false);
    if (snapshot && target?.object.scope === scope) try {
      const loaded = getMeasurementReview(snapshot, key); setReview(loaded); setDraft(loaded.draft);
    } catch (reason) { setError(message(reason)); }
  }, [snapshot, target, key, scope]);
  function update(patch: Partial<MeasurementReview>) { setDraft(previous => ({ ...previous, ...patch })); setDirty(true); setNotice(''); }
  async function save() {
    if (!snapshot || !review || !dirty || !target || target.object.scope !== scope || busy || saving) return;
    const load = request.current; setSaving(true); setError('');
    try {
      const updated = await saveMeasurementReview(ds, snapshot, key, draft);
      if (!load?.signal.aborted) { setSnapshot(updated); setNotice('已保存量测复核，请重新审核并运行核查。'); }
      onSaved();
    } catch (reason) { if (!load?.signal.aborted) setError(message(reason)); }
    finally { setSaving(false); }
  }
  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{item.id} · {contract.profile.title}复核</legend>
    <small>{contract.profile.convention}</small>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!snapshot && !error && <p role="status">正在读取量测对象和工程证据…</p>}
    {snapshot && <>
      <label>量测复核楼层<select value={scope} onChange={event => { setFloor(event.target.value); setKey(''); setError(''); }}>
        <option value="">请选择楼层</option>{snapshot.levelData.levels.map(level => <option key={level.id} value={level.id}>{level.name}</option>)}
      </select></label>
      <label>复核量测对象<select value={target?.object.scope === scope ? key : ''} onChange={event => { setKey(event.target.value); setError(''); }}>
        <option value="">请选择对象</option>{[...snapshot.inventory.objects].filter(([, row]) => row.object.scope === scope).map(([id, row]) =>
          <option key={id} value={id} disabled={snapshot.inventory.ambiguous.has(id)}>{row.name} · {row.object.id}{snapshot.inventory.ambiguous.has(id) && '（编号重复）'}</option>)}
      </select></label>
      {!!snapshot.inventory.missingIds.size && <p>模型存在缺少编号的对象，需补齐后复核。</p>}
      {review && target && <>
        <button type="button" onClick={() => locate(target.object)}>定位量测复核对象</button>
        {review.stale && <p>构件、轮廓、楼层或单位已变化，请重新复核。</p>}
        {review.saved && !review.stale && <small>已读取保存的量测复核。</small>}
        <label>量测条款适用性<select value={draft.decision} onChange={event => update({ decision: event.target.value as MeasurementReview['decision'] })}>
          <option value="">待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
        </select></label>
        <label>量测适用性依据<input value={draft.applicabilitySource} onChange={event => update({ applicabilitySource: event.target.value })} /></label>
        {draft.decision === 'applies' && <>
          <small>{difference ? '由两份已复核高程计算差值。' : '读取已复核量测。'}</small>
          {slabCandidate?.status === 'candidate' && <p>
            {slabCandidate.sample ? 'Revit 同测点候选' : 'BIMDown 实体面候选'}：顶面 {slabCandidate.upper} m，底面 {slabCandidate.lower} m。
            <button type="button" disabled={contract.recipe.inputs.some(input => !!draft.measurements[input]?.value.trim())}
              onClick={() => {
                const source = `BIMDown engineering_evidence.json · ${target.object.scope}/${target.object.table}/${target.object.id} · ${slabCandidate.sample?.source ?? '单结构层实体面'}`;
                update({ group: slabCandidate.sample?.group ?? (draft.group || 'Revit 宿主内部坐标 · 同投影的水平顶底面'),
                  measurements: Object.fromEntries(contract.recipe.inputs.map((input, i) => [input, {
                    value: String(i === 0 ? slabCandidate.upper : slabCandidate.lower), unit: 'm', source,
                  }])) });
              }}>带入候选顶底高程</button>
          </p>}
          {slabCandidate?.status === 'missing' && (slabCandidate.diagnostics?.length
            ? <p>Revit 实体面提取诊断：{slabCandidate.diagnostics.join(' · ')}。可录入该板已有量测。</p>
            : <p>BIMDown 缺少可用的结构板实体面观测。请检查是否导出结构板及顶底面，或录入已有量测。</p>)}
          {slabCandidate?.status === 'ambiguous' && <p>{{
            'frame-or-unit': '实体面的坐标基准或单位需复核。',
            'structure-layer': '类型分层无法绑定到单一、定厚的结构层，请核对构造。',
            'face-count-or-status': '顶面或底面有多个面，或提取不完整，请选择量测部位。',
            'horizontal-elevation': '顶面或底面缺少可采用的水平面高程，请核对量测截面。',
            projection: '顶底面投影未能对应，请核对同一测点。',
            thickness: '顶底高程差与结构层配置厚度不一致，请核对量测口径。',
          }[slabCandidate.reason]} 有已复核的量测时，可在下方录入。</p>}
          {contract.recipe.inputs.map((input, index) => {
            const entry = draft.measurements[input] ?? { value: '', unit: 'm' as const, source: '' };
            const edit = (patch: Partial<typeof entry>) => update({ measurements: { ...draft.measurements, [input]: { ...entry, ...patch } } });
            const label = difference ? elevationLabels[index] : contract.profile.title;
            return <div key={input}>
              <label>{label}<input type="number" step="any" value={entry.value} onChange={event => edit({ value: event.target.value })} /></label>
              <label>{label}单位<select value={entry.unit} onChange={event => edit({ unit: event.target.value as 'm' | 'mm' })}><option value="m">m</option><option value="mm">mm</option></select></label>
              <label>{label}复核来源<input value={entry.source} onChange={event => edit({ source: event.target.value })} /></label>
            </div>;
          })}
          <label>{difference ? `${gradeDifference ? '共同断面' : '共同测点'}及高程基准编号（必填）` : '量测部位编号（可选）'}<input value={draft.group} onChange={event => update({ group: event.target.value })} /></label>
          {contract.recipe.concept === 'space.finished-minimum-clear-height' && <label>使用面积边界编号（与净高面积组合核查共用）<input value={draft.boundaryRef}
            onChange={event => update({ boundaryRef: event.target.value })} /></label>}
          <small>同一量测可能被其他条款复用；保存后请复跑相关条款。未登记的量测工具不能在此执行。</small>
        </>}
        {dirty && <small>当前修改待保存。</small>}
        <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>保存本对象已复核量测</button>
      </>}
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取量测证据（放弃未保存修改）</button>
  </fieldset>;
}
