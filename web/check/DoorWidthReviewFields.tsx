import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { readCheckLevels } from './check-room-model.js';
import { doorUses, type DoorWidthRule } from './door-width.js';
import { readScopedObjectRows, type ScopedObjectRow } from './tool-evidence.js';
import { blankDoorWidthReview, getDoorWidthReview, readDoorWidthReviewEvidence, saveDoorWidthReview,
  doorClearWidthCandidate, doorReviewFingerprint, type DoorWidthReview } from './door-width-review.js';

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function DoorWidthReviewFields({ levelData, currentLevel, rules, busy, locate, onSaved }: {
  levelData?: Awaited<ReturnType<typeof readCheckLevels>>;
  currentLevel: string;
  rules: DoorWidthRule[];
  busy: boolean;
  locate: (object: ScopedObjectRow['object']) => void;
  onSaved: () => void;
}) {
  const ds = useDataSource();
  const [floor, setFloor] = useState<string>();
  const [selected, setSelected] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [snapshot, setSnapshot] = useState<{
    inventory: Awaited<ReturnType<typeof readScopedObjectRows>>;
    evidence: Awaited<ReturnType<typeof readDoorWidthReviewEvidence>>;
  }>();
  const [review, setReview] = useState<ReturnType<typeof getDoorWidthReview>>();
  const [draft, setDraft] = useState(blankDoorWidthReview);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController>(undefined);
  const level = levelData?.levels.find(entry => entry.id === (floor ?? currentLevel));
  const rule = rules.find(item => item.id === ruleId) ?? rules[0];
  const door = snapshot?.inventory.objects.get(selected);
  const candidate = snapshot && door && level?.id === door.object.scope && !snapshot.inventory.ambiguous.has(selected)
    ? doorClearWidthCandidate(snapshot.evidence, door) : undefined;

  useEffect(() => {
    const load = new AbortController();
    request.current = load;
    setSnapshot(undefined);
    setError('');
    setNotice('');
    if (levelData && level) void Promise.all([readScopedObjectRows(ds, [level], ['door']),
      readDoorWidthReviewEvidence(ds, levelData.raw[0])]).then(async ([inventory, evidence]) => {
      const path = `${level.id}/door.csv`;
      if (inventory.sources[0]?.text === null && (await ds.listFiles?.())?.includes(path)) throw new Error(`无法读取 ${path}。`);
      if (!load.signal.aborted) setSnapshot({ inventory, evidence });
    }).catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, levelData, level, reload]);

  useEffect(() => {
    let active = true;
    setReview(undefined);
    setDraft(blankDoorWidthReview);
    setDirty(false);
    if (snapshot && level && door?.object.scope === level.id && !snapshot.inventory.ambiguous.has(selected)) {
      void doorReviewFingerprint(level, door.row).then(digest => {
        if (!active) return;
        const existing = getDoorWidthReview(snapshot.evidence, door, rule, digest);
        setReview(existing);
        setDraft(existing.draft);
      }).catch(reason => { if (active) setError(message(reason)); });
    }
    return () => { active = false; };
  }, [snapshot, level, door, selected, rule]);

  function update(patch: Partial<DoorWidthReview>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setDirty(true);
    setNotice('');
  }

  async function save() {
    if (!door || !level || door.object.scope !== level.id || !levelData || !snapshot || !review || !dirty || saving || busy) return;
    const load = request.current;
    setSaving(true);
    setError('');
    try {
      const evidence = await saveDoorWidthReview(ds, door, level, rule, snapshot.evidence, new Map([
        ['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
        [`${level.id}/door.csv`, snapshot.inventory.sources[0].text],
      ]), draft);
      if (!load?.signal.aborted) {
        setSnapshot({ ...snapshot, evidence });
        setNotice(`已保存 ${door.name} 的门净宽复核。`);
      }
      onSaved();
    } catch (reason) {
      if (!load?.signal.aborted) setError(message(reason));
    } finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>门有效通行净宽复核</legend>
    <small>按图纸或实测复核门用途、开启状态与实际通行净宽，并考虑门框、门扇和五金侵入。</small>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {level && !snapshot && !error && <p role="status">正在读取门和工程证据…</p>}
    {rules.length > 1 && <label>门净宽条款<select value={rule.id} onChange={event => {
      setRuleId(event.target.value); setError(''); setNotice('');
    }}>
      {rules.map(item => <option key={item.id} value={item.id}>{item.id} · 门有效通行净宽</option>)}
    </select></label>}
    <label>门复核楼层<select value={level?.id ?? ''} onChange={event => {
      setFloor(event.target.value); setSelected(''); setError(''); setNotice('');
    }}>
      <option value="">请选择楼层</option>
      {levelData?.levels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {snapshot && <>
      {!!snapshot.inventory.missingIds.size && <p>本层有门缺少编号，请在模型补齐后复核。</p>}
      <label>复核门<select value={door?.object.scope === level?.id ? selected : ''} disabled={!snapshot.inventory.objects.size}
        onChange={event => { setSelected(event.target.value); setError(''); setNotice(''); }}>
        <option value="">{snapshot.inventory.objects.size ? '请选择门' : '本层没有门记录'}</option>
        {[...snapshot.inventory.objects].map(([key, item]) => <option key={key} value={key} disabled={snapshot.inventory.ambiguous.has(key)}>
          {item.name} · {item.object.id}{snapshot.inventory.ambiguous.has(key) && '（编号重复）'}
        </option>)}
      </select></label>
      {door && <button type="button" onClick={() => locate(door.object)}>定位复核门</button>}
    </>}
    {review && <>
      {review.stale && <p>门或楼层记录已变化，请重新复核。</p>}
      {review.saved && !review.stale && !dirty && !notice && <small>已读取保存的门复核。</small>}
      {dirty && <small>当前改动待保存。</small>}
      <label>门净宽条款适用性<select value={draft.decision} onChange={event => update({ decision: event.target.value as DoorWidthReview['decision'] })}>
        <option value="" disabled={review.saved}>待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
      </select></label>
      {!!draft.decision && <label>门适用性依据<input value={draft.applicabilitySource} placeholder="如建筑门表、平面及条款适用范围"
        onChange={event => update({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && <>
        {candidate && <button type="button" disabled={!!(draft.width || draft.openingAngle || draft.measurementLine ||
          draft.setupSource || draft.widthSource)} onClick={() => update(candidate)}>带入 Revit 净宽、开启角及测线</button>}
        <label>复核门用途<select value={draft.use} onChange={event => update({ use: event.target.value as DoorWidthReview['use'] })}>
          <option value="">请选择门用途</option>
          {Object.entries(doorUses).map(([use, label]) => <option key={use} value={use}>{label}</option>)}
        </select></label>
        {draft.use && <small>本条款{doorUses[draft.use]}净宽下限 {rule.thresholds[draft.use]} m。</small>}
        <label>有效通行净宽<input type="number" min="0" step="any" value={draft.width} onChange={event => update({ width: event.target.value })} /></label>
        <label>门净宽单位<select value={draft.unit} onChange={event => update({ unit: event.target.value as DoorWidthReview['unit'] })}>
          <option value="m">m</option><option value="mm">mm</option>
        </select></label>
        <label>复核开启角（度）<input type="number" min="0" max="180" step="any" value={draft.openingAngle}
          onChange={event => update({ openingAngle: event.target.value })} /></label>
        <label>实际净宽测线编号<input value={draft.measurementLine} onChange={event => update({ measurementLine: event.target.value })} /></label>
        <label>门用途与开启状态依据<input value={draft.setupSource} onChange={event => update({ setupSource: event.target.value })} /></label>
        <label>净宽量测来源<input value={draft.widthSource} onChange={event => update({ widthSource: event.target.value })} /></label>
      </>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>保存本门复核</button>
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取门证据（放弃未保存修改）</button>
  </fieldset>;
}
