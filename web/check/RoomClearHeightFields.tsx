import { useEffect, useRef, useState } from 'react';
import { CheckRoomAreaEvidence } from '../area/RoomAreaEvidence.tsx';
import type { RoomEvidenceTarget } from '../area/model-qa-types.js';
import { roomCheckKey, type readCheckLevels, type readCheckRooms, type RoomClearHeightEntry } from './check-model.js';
import type { ClearHeightRule } from './core/clear-height.js';
import { ProjectClearHeightFields } from './ProjectClearHeightFields.tsx';

const blankRoom: RoomClearHeightEntry = { applicability: 'pending', minimumHeight: '', usableArea: '', lowAreas: {}, source: '' };
const applicabilityOptions = [
  ['pending', '待确认'],
  ['applies', '适用 · 普通卧室或起居室'],
  ['excluded', '不适用 · 不在本条范围'],
  ['sloped', '坡屋顶卧室或起居室 · 另行核查'],
] as const;

export function RoomClearHeightFields({ inventory, levelData, currentLevel, rules, roomTarget, entries, edit, revision, busy, onSaved, locate }: {
  inventory?: Awaited<ReturnType<typeof readCheckRooms>>;
  levelData?: Awaited<ReturnType<typeof readCheckLevels>>;
  currentLevel: string;
  rules: ClearHeightRule[];
  roomTarget?: RoomEvidenceTarget;
  entries: ReadonlyMap<string, RoomClearHeightEntry>;
  edit: (key: string, value: RoomClearHeightEntry) => void;
  revision: number;
  busy: boolean;
  onSaved: () => void;
  locate: (object: { scope: string; id: string; table: 'space' }) => void;
}) {
  const [level, setLevel] = useState<string>();
  const [selected, setSelected] = useState<{ scope: string; id: string }>();
  const [ruleId, setRuleId] = useState('');
  const fields = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (!roomTarget) return;
    setLevel(roomTarget.level);
    setSelected({ scope: roomTarget.level, id: roomTarget.elementId });
  }, [roomTarget]);
  const rooms = inventory?.rooms;
  const rule = rules.find(item => item.id === ruleId) ?? rules[0];
  const modelRevision: unknown = levelData?.raw[0] && JSON.parse(levelData.raw[0])?.engineering_revision;
  const canSave = typeof modelRevision === 'string' && !!modelRevision.trim();
  const scope = level ?? currentLevel;
  const floorRooms = rooms?.filter(room => room.scope === scope) ?? [];
  const room = selected?.scope === scope ? floorRooms.find(item => item.id === selected.id) : undefined;
  const floor = inventory?.data.find(item => item.level.id === scope);
  const key = room && roomCheckKey(room.scope, room.id);
  const entry = (key && entries.get(key)) || blankRoom;
  const update = (patch: Partial<RoomClearHeightEntry>) => { if (key) edit(key, { ...entry, ...patch }); };
  useEffect(() => {
    if (roomTarget && roomTarget.level === scope && roomTarget.elementId === room?.id)
      fields.current?.scrollIntoView({ block: 'nearest' });
  }, [roomTarget, scope, room?.id]);
  return <fieldset className="model-check-levels" ref={fields}>
    <legend>房间净高证据</legend>
    <small>核对新建住宅普通卧室和起居室的房间用途。按完成地面到上方限制面的垂直净距填写最低净高，计入梁、吊顶等限制。三项指标均按同一使用面积边界复核。</small>
    {!rooms && <p role="status">正在读取模型房间…</p>}
    {rooms?.length === 0 && <p>模型没有房间记录。</p>}
    {rooms && selected?.scope === scope && selected.id && !room && <p role="status">当前核查房间清单无法找到 {selected.id}。</p>}
    {!!rooms?.length && <>
      <label>净高复核楼层<select value={scope} onChange={event => { setLevel(event.target.value); setSelected(undefined); }}>
        <option value="">请选择楼层</option>
        {levelData?.levels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>净高复核房间<select value={room?.id ?? ''} disabled={!floorRooms.length} onChange={event => setSelected({ scope, id: event.target.value })}>
        <option value="">{scope && !floorRooms.length ? '本层没有房间' : '请选择房间'}</option>
        {floorRooms.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
    </>}
    {room && <>
        <button type="button" onClick={() => locate({ scope: room.scope, id: room.id, table: 'space' })}>定位净高复核房间</button>
        <CheckRoomAreaEvidence level={room.scope} roomId={room.id} revision={revision} />
    </>}
    {room && canSave && levelData && floor && rule && <>
      {rules.length > 1 && <label>净高复核条款<select value={rule.id} onChange={event => setRuleId(event.target.value)}>
        {rules.map(item => <option key={item.id} value={item.id}>{item.id} · {item.nominalHeight} m</option>)}
      </select></label>}
      <ProjectClearHeightFields key={JSON.stringify([room.scope, room.id, rule.id, rule.version])} id={room.id} floor={floor}
        levelData={levelData} revision={revision} modelRevision={modelRevision} rule={rule} busy={busy} onSaved={onSaved} />
    </>}
    {room && !canSave && rules.some(item => item.semantics) && <p>净高规则 v1 需要工程版本标识，补齐后可保存本版复核。</p>}
    {room && !canSave && rules.some(item => !item.semantics) && <>
        <p>项目缺少工程版本标识，本次录入用于临时核查。</p>
        <label>净高条款适用性<select aria-label="净高条款适用性" value={entry.applicability}
          onChange={event => update({ applicability: event.target.value as RoomClearHeightEntry['applicability'] })}>
          {applicabilityOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        {entry.applicability === 'applies' && <>
          <label>最低完成面净高（m）<input type="number" step="any" min="0" value={entry.minimumHeight}
            onChange={event => update({ minimumHeight: event.target.value })} /></label>
          <label>房间使用面积（m²）<input type="number" step="any" min="0" value={entry.usableArea}
            onChange={event => update({ usableArea: event.target.value })} /></label>
          {[...new Set(rules.filter(item => !item.semantics).map(item => item.nominalHeight))].map(threshold => <label key={threshold}>净高低于 {threshold} m 的面积（m²）
            <input type="number" step="any" min="0" value={entry.lowAreas[threshold] ?? ''}
              onChange={event => update({ lowAreas: { ...entry.lowAreas, [threshold]: event.target.value } })} />
          </label>)}
          <label>净高和面积证据来源<input type="text" value={entry.source} placeholder="如建筑剖面与净高分析图号"
            onChange={event => update({ source: event.target.value })} /></label>
        </>}
    </>}
  </fieldset>;
}
