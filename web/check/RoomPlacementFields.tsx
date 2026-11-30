import { useEffect, useRef, useState } from 'react';
import type { DataSource } from 'bimdown-editor';
import type { readCheckLevels } from './check-model.js';
import { placementConditions, roomPositions, roomReviewFingerprint, roomUses, type PlacementConditionKey } from './room-placement.js';
import { blankPlacementReview, getPlacementReview, parsePlacementReviewEvidence,
  savePlacementReview, type RoomPlacementReview } from './room-placement-review.js';
import type { RoomPlacementRule } from './room-placement-rule.js';
import { readEngineeringEvidenceText, readScopedObjectRows, type ScopedObjectRow } from './tool-evidence.js';

const conditions = Object.entries(placementConditions) as [PlacementConditionKey, string][];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function RoomPlacementFields({ ds, levelData, revision, currentLevel, rule, busy, locate, onSaved }: {
  ds: DataSource;
  levelData?: Awaited<ReturnType<typeof readCheckLevels>>;
  revision: number;
  currentLevel?: string;
  rule: RoomPlacementRule;
  busy: boolean;
  locate: (object: ScopedObjectRow['object']) => void;
  onSaved: () => void;
}) {
  const [levelKey, setLevelKey] = useState(currentLevel ?? '');
  const [roomKey, setRoomKey] = useState('');
  const [snapshot, setSnapshot] = useState<{
    inventory: Awaited<ReturnType<typeof readScopedObjectRows>>;
    evidence: ReturnType<typeof parsePlacementReviewEvidence>;
  }>();
  const [review, setReview] = useState<ReturnType<typeof getPlacementReview>>();
  const [draft, setDraft] = useState(blankPlacementReview);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadedSource = useRef<AbortController>(undefined);
  const level = levelData?.levels.find(item => item.id === levelKey);
  const rooms = snapshot && [...snapshot.inventory.objects].filter(([, room]) => room.object.scope === levelKey);
  const room = snapshot?.inventory.objects.get(roomKey);

  useEffect(() => {
    const request = new AbortController();
    loadedSource.current = request;
    setSnapshot(undefined);
    setError('');
    setNotice('');
    if (levelData) void Promise.all([
      readScopedObjectRows(ds, levelData.levels, ['space']), readEngineeringEvidenceText(ds),
    ]).then(([inventory, raw]) => {
      if (!request.signal.aborted) setSnapshot({ inventory, evidence: parsePlacementReviewEvidence(raw, levelData.raw[0]) });
    }).catch(reason => { if (!request.signal.aborted) setError(message(reason)); });
    return () => request.abort();
  }, [ds, levelData, revision, reload]);

  useEffect(() => {
    let active = true;
    setReview(undefined);
    setDirty(false);
    setDraft(blankPlacementReview);
    if (snapshot && level && room && room.object.scope === level.id && !snapshot.inventory.ambiguous.has(roomKey)) {
      void roomReviewFingerprint(level, room.row).then(digest => {
        if (!active) return;
        const next = getPlacementReview(snapshot.evidence, room, rule, digest);
        setReview(next);
        setDraft(next.draft);
      }).catch(reason => { if (active) setError(message(reason)); });
    }
    return () => { active = false; };
  }, [snapshot, level, room, roomKey, rule.id, rule.version, rule.applicability]);

  function edit(patch: Partial<RoomPlacementReview>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setDirty(true);
    setNotice('');
  }

  async function save() {
    if (!review || !snapshot || !levelData || !level || !room || saving || !dirty) return;
    const request = loadedSource.current;
    setSaving(true);
    setError('');
    try {
      const evidence = await savePlacementReview(ds, level, room, rule, snapshot.evidence, levelData.raw, draft);
      if (!request?.signal.aborted) {
        setSnapshot({ ...snapshot, evidence });
        setNotice(`已保存 ${room.name} 的复核。可重新运行核查。`);
        onSaved();
      }
    } catch (reason) {
      if (!request?.signal.aborted) setError(message(reason));
    } finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{rule.id} 房间布置复核</legend>
    <small>按图纸确认每间房的适用性、用途和位置。确认的记录保存到项目工程证据，待复核的措施可留空。</small>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!snapshot && !error && <p role="status">正在读取房间与工程证据…</p>}
    {snapshot && !snapshot.inventory.objects.size && <p>项目没有可复核的房间记录。</p>}
    {!!snapshot?.inventory.missingIds.size && <p>部分房间缺少编号，请在模型中补齐后复核。</p>}
    {!!snapshot?.inventory.objects.size && <>
      <label>复核楼层<select value={levelKey} onChange={event => {
        setLevelKey(event.target.value); setRoomKey(''); setNotice(''); setError('');
      }}>
        <option value="">请选择楼层</option>
        {levelData?.levels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>复核房间<select value={roomKey} disabled={!rooms?.length} onChange={event => {
        setRoomKey(event.target.value); setNotice(''); setError('');
      }}>
        <option value="">{level && !rooms?.length ? '本层没有房间' : '请选择房间'}</option>
        {rooms?.map(([key, item]) => <option key={key} value={key} disabled={snapshot.inventory.ambiguous.has(key)}>
          {item.name} · {item.object.id}{snapshot.inventory.ambiguous.has(key) && '（编号重复）'}
        </option>)}
      </select></label>
      {room && <button type="button" onClick={() => locate(room.object)}>定位复核房间</button>}
    </>}
    {review && <>
      {review.stale && <p>房间或楼层记录已变化，请重新复核。</p>}
      {review.saved && !dirty && <small>已读取保存的复核记录。</small>}
      {dirty && <small>当前改动待保存。</small>}
      <label>布置条款适用性<select value={draft.decision}
        onChange={event => edit({ decision: event.target.value as RoomPlacementReview['decision'] })}>
        <option value="" disabled={review.saved}>待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
      </select></label>
      {!!draft.decision && <label>适用性依据<input value={draft.applicabilitySource} placeholder="如设计说明图号及适用范围"
        onChange={event => edit({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && <>
        <label>房间用途<select value={draft.use} onChange={event => edit({ use: event.target.value as RoomPlacementReview['use'] })}>
          <option value="">待复核</option>
          {Object.entries(roomUses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>房间位置<select value={draft.position}
          onChange={event => edit({ position: event.target.value as RoomPlacementReview['position'] })}>
          <option value="">待复核</option>
          {Object.entries(roomPositions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>用途与位置依据<input value={draft.source} placeholder="如建筑平面与剖面图号"
          onChange={event => edit({ source: event.target.value })} /></label>
        {draft.position === 'semi-basement' && draft.use && draft.use !== 'other' && conditions.map(([key, label]) => {
          const condition = draft.conditions[key] ?? { outcome: '', source: '' };
          const update = (patch: Partial<typeof condition>) => edit({ conditions: { ...draft.conditions, [key]: { ...condition, ...patch } } });
          return <div key={key} className="model-check-storey">
            <label>{label}<select value={condition.outcome} onChange={event => update({ outcome: event.target.value as typeof condition.outcome })}>
              <option value="">待复核</option><option value="provided">满足</option><option value="missing">不满足</option>
            </select></label>
            {!!condition.outcome && <label>{label}依据<input value={condition.source}
              onChange={event => update({ source: event.target.value })} /></label>}
          </div>;
        })}
      </>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>{saving ? '正在保存…' : '保存本房间复核'}</button>
    </>}
    {error && <button type="button" onClick={() => setReload(value => value + 1)}>重新读取房间证据</button>}
  </fieldset>;
}
