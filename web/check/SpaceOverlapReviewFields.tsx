import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { SpaceOverlapRule } from './space-overlap.js';
import { blankOverlapRoomReview, getOverlapPairReview, getOverlapRoomReview, overlapSpaceUses, readOverlapReview,
  saveOverlapPairReview, saveOverlapRoomReview, type OverlapPairReview, type OverlapRoomReview } from './space-overlap-review.js';

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
export function SpaceOverlapReviewFields({ rule, currentLevel, revision, busy, locate, onSaved }: {
  rule: SpaceOverlapRule; currentLevel: string; revision: number; busy: boolean;
  locate: (object: { scope: string; table: 'space'; id: string }) => void; onSaved: () => void;
}) {
  const ds = useDataSource();
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readOverlapReview>>>();
  const [floor, setFloor] = useState('');
  const [roomId, setRoomId] = useState('');
  const [upper, setUpper] = useState('');
  const [room, setRoom] = useState<Awaited<ReturnType<typeof getOverlapRoomReview>>>();
  const [pair, setPair] = useState<Awaited<ReturnType<typeof getOverlapPairReview>>>();
  const [roomDraft, setRoomDraft] = useState(blankOverlapRoomReview);
  const [pairDraft, setPairDraft] = useState<OverlapPairReview>({ upper: '', lower: '', frame: '', source: '', lowerInventoryConfirmed: false });
  const [roomDirty, setRoomDirty] = useState(false);
  const [pairDirty, setPairDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController>(undefined);
  const scope = floor || currentLevel;
  const upperScope = upper || currentLevel;
  const roomFloor = snapshot?.inventory.data.find(entry => entry.level.id === scope);
  const upperFloor = snapshot?.inventory.data.find(entry => entry.level.id === upperScope);
  const lowerFloor = snapshot?.inventory.data.find(entry => entry.level.id === pairDraft.lower);

  useEffect(() => {
    const load = new AbortController(); request.current = load;
    setSnapshot(undefined); setError(''); setNotice('');
    void readOverlapReview(ds).then(value => { if (!load.signal.aborted) setSnapshot(value); })
      .catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, revision, reload]);
  useEffect(() => {
    let active = true; setRoom(undefined); setRoomDraft(blankOverlapRoomReview); setRoomDirty(false);
    if (snapshot && roomFloor?.csvIds.has(roomId)) void getOverlapRoomReview(snapshot, scope, roomId, rule).then(loaded => {
      if (active) { setRoom(loaded); setRoomDraft(loaded.draft); }
    }).catch(reason => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [snapshot, roomFloor, scope, roomId, rule]);
  useEffect(() => {
    let active = true; setPair(undefined); setPairDirty(false);
    if (snapshot && upperFloor) void getOverlapPairReview(snapshot, upperScope).then(loaded => {
      if (active) { setPair(loaded); setPairDraft(loaded.draft); }
    }).catch(reason => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [snapshot, upperFloor, upperScope]);

  function editRoom(patch: Partial<OverlapRoomReview>) {
    setRoomDraft(previous => ({ ...previous, ...patch,
      ...((Object.hasOwn(patch, 'use') || Object.hasOwn(patch, 'frame') || Object.hasOwn(patch, 'source')) && { confirmed: false }) }));
    setRoomDirty(true); setNotice('');
  }
  function editPair(patch: Partial<OverlapPairReview>) {
    setPairDraft(previous => ({ ...previous, ...patch,
      ...((Object.hasOwn(patch, 'lower') || Object.hasOwn(patch, 'frame') || Object.hasOwn(patch, 'source')) && { lowerInventoryConfirmed: false }) }));
    setPairDirty(true); setNotice('');
  }
  async function save(kind: 'room' | 'pair') {
    if (!snapshot || busy || saving || (kind === 'room' ? !room || !roomDirty : !pair || !pairDirty)) return;
    // Saving one section refreshes the common snapshot; require the other draft to be saved separately.
    if (kind === 'room' ? pairDirty : roomDirty) { setError('另一部分有未保存修改，请先保存或重新读取后分项复核。'); return; }
    const load = request.current; setSaving(true); setError('');
    try {
      const updated = kind === 'room' ? await saveOverlapRoomReview(ds, snapshot, scope, roomId, rule, roomDraft)
        : await saveOverlapPairReview(ds, snapshot, pairDraft);
      if (!load?.signal.aborted) { setSnapshot(updated); setNotice('已保存跨层复核，请重新审核并运行核查。'); }
      onSaved();
    } catch (reason) { if (!load?.signal.aborted) setError(message(reason)); }
    finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{rule.id} · 跨层空间叠合复核</legend>
    <small>逐房间确认本条适用性、实际用途及轮廓坐标基准，再复核上下层关系和下层完整清单。</small>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!snapshot && !error && <p role="status">正在读取房间及关系证据…</p>}
    {snapshot && <>
      <details open><summary>房间适用性与用途</summary><fieldset disabled={pairDirty}>
        <label>叠合复核房间楼层<select value={scope} onChange={event => { setFloor(event.target.value); setRoomId(''); setError(''); }}>
          <option value="">请选择楼层</option>{snapshot.levelData.levels.map(level => <option key={level.id} value={level.id}>{level.name}</option>)}
        </select></label>
        <label>叠合复核房间<select value={roomFloor?.csvIds.has(roomId) ? roomId : ''} onChange={event => { setRoomId(event.target.value); setError(''); }}>
          <option value="">请选择房间</option>{[...(roomFloor?.csvIds ?? [])].map(id => <option key={id} value={id}>{roomFloor?.byId.get(id)?.name} · {id}</option>)}
        </select></label>
        {room && <>
          <button type="button" onClick={() => locate({ scope, table: 'space', id: roomId })}>定位叠合复核房间</button>
          {room.stale && <p>房间、轮廓、楼层或单位已变化，请重新复核。</p>}
          {room.saved && !room.stale && <small>已读取保存的房间复核。</small>}
          <label>本房间作为上层对象的适用性<select value={roomDraft.decision} onChange={event => editRoom({ decision: event.target.value as OverlapRoomReview['decision'] })}>
            <option value="">待复核</option><option value="applies">适用（上层卫生间）</option><option value="does-not-apply">不适用</option>
          </select></label>
          <label>房间适用性依据<input value={roomDraft.applicabilitySource} onChange={event => editRoom({ applicabilitySource: event.target.value })} /></label>
          <label>实际房间用途<select value={roomDraft.use} onChange={event => editRoom({ use: event.target.value as OverlapRoomReview['use'] })}>
            <option value="">不保存用途（清除本房间原用途记录）</option>
            {Object.entries(overlapSpaceUses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <small>下层房间也须逐一确认用途。作为上层对象不适用的房间，仍可参与其他楼层的下层清单。</small>
          {!!roomDraft.use && <>
            <label>房间轮廓坐标基准<input value={roomDraft.frame} onChange={event => editRoom({ frame: event.target.value })} /></label>
            <label>房间用途及轮廓来源<input value={roomDraft.source} onChange={event => editRoom({ source: event.target.value })} /></label>
            <label><input type="checkbox" checked={roomDraft.confirmed} onChange={event => editRoom({ confirmed: event.target.checked })} />已复核该房间用途、轮廓及坐标基准</label>
          </>}
          <button type="button" disabled={!roomDirty || !roomDraft.decision} onClick={() => void save('room')}>保存本房间叠合复核</button>
        </>}
      </fieldset></details>
      <details><summary>上下层配对与下层清单完整性</summary><fieldset disabled={roomDirty}>
        <label>叠合复核上层<select value={upperScope} onChange={event => { setUpper(event.target.value); setError(''); }}>
          <option value="">请选择上层</option>{snapshot.levelData.levels.map(level => <option key={level.id} value={level.id}>{level.name}</option>)}
        </select></label>
        {pair && <>
          {pair.stale && <p>配对、坐标基准或下层清单已变化，请重新确认。</p>}
          <label>已复核下层<select value={pairDraft.lower} onChange={event => editPair({ lower: event.target.value })}>
            <option value="">请选择下层</option>{snapshot.levelData.levels.filter(level => level.elevation !== undefined && upperFloor?.level.elevation !== undefined &&
              level.elevation < upperFloor.level.elevation).map(level => <option key={level.id} value={level.id}>{level.name}</option>)}
          </select></label>
          <small>下层模型清单：{lowerFloor?.csvIds.size ?? 0} 个房间。请核对实际覆盖，列表数量本身不能证明完整性。</small>
          <label>上下层公共平面坐标基准<input value={pairDraft.frame} onChange={event => editPair({ frame: event.target.value })} /></label>
          <label>配对及下层完整清单复核来源<input value={pairDraft.source} onChange={event => editPair({ source: event.target.value })} /></label>
          <label><input type="checkbox" checked={pairDraft.lowerInventoryConfirmed} onChange={event => editPair({ lowerInventoryConfirmed: event.target.checked })} />已核对上下层关系、公共坐标基准及下层全部房间清单</label>
          <button type="button" disabled={!pairDirty} onClick={() => void save('pair')}>保存上下层叠合配对</button>
        </>}
      </fieldset></details>
      {(roomDirty || pairDirty) && <small>当前修改待保存；保存当前分项后可编辑另一部分。</small>}
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取叠合证据（放弃未保存修改）</button>
  </fieldset>;
}
