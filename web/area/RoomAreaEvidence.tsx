import { useEffect, useMemo, useState } from 'react';
import { useDataSource, useEditorState } from 'bimdown-editor';
import { inspectRoomAreas, readRoomAreaFiles, type RoomArea } from './room-area-evidence.js';

const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function useRoomAreaEvidence(level: string, revision: number, roomId?: string) {
  const ds = useDataSource();
  const state = useEditorState();
  const [reload, setReload] = useState(0);
  const [files, setFiles] = useState<Awaited<ReturnType<typeof readRoomAreaFiles>> & { level: string; source: typeof ds }>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setFiles(undefined);
    if (!level) return;
    void readRoomAreaFiles(ds, level).then(result => {
      if (active) setFiles({ ...result, level, source: ds });
    }, reason => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [ds, level, revision, reload]);

  const evidence = useMemo(() => {
    if (files?.level !== level || files.source !== ds || !state.project) return undefined;
    try {
      return { rooms: inspectRoomAreas(state, level, files, roomId ? [roomId] : undefined), path: files.path };
    } catch (reason) { return { error: message(reason) }; }
  }, [files, ds, level, roomId, state.project, state.document]);
  return { rooms: evidence?.rooms, path: evidence?.path, error: error || evidence?.error,
    refresh: () => setReload(value => value + 1) };
}

function RoomAreaValues({ room, path }: { room: RoomArea; path?: string }) {
  return <dl className="area-room-evidence-values">
    <dt>墙中心线面积</dt>
    <dd>{room.status === 'unavailable' ? room.reason : `${format.format(room.areaM2)} m² · ${
      room.status === 'saved' ? `已保存于 ${path}` : '当前墙线推导'}`}</dd>
    <dt>模型记载净面积</dt>
    <dd>{room.netM2 === undefined ? '缺少 net_area 记录' : `${format.format(room.netM2)} m² · ${path} 的 net_area`}</dd>
    {room.originalOutline && <><dt>模型既有轮廓面积</dt>
      <dd>{format.format(room.originalOutline.areaM2)} m² · {room.originalOutline.basis ?? '边界口径未声明'}</dd></>}
  </dl>;
}

export function FloorRoomAreaEvidence({ level, revision, locate, openCheck }: {
  level: string; revision: number; locate: (roomId: string) => void; openCheck: (roomId: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const { rooms, path, error, refresh } = useRoomAreaEvidence(level, revision);
  const room = rooms?.find(entry => entry.elementId === selected);
  const saved = rooms?.filter(entry => entry.status === 'saved').length ?? 0;
  const derived = rooms?.filter(entry => entry.status === 'derived').length ?? 0;
  return <section aria-label="当前楼层房间面积证据">
    <button type="button" onClick={refresh}>刷新房间面积证据</button>
    {error && <p role="alert">{error}</p>}
    {!error && !rooms && <p role="status">正在读取房间面积证据…</p>}
    {rooms?.length === 0 && <p>当前楼层没有房间。</p>}
    {!!rooms?.length && <>
      <p>本层 {rooms.length} 间 · 已保存中心线 {saved} 间 · 可推导 {derived} 间 · 待处理 {rooms.length - saved - derived} 间</p>
      <label>查看房间<select value={room?.elementId ?? ''} onChange={event => setSelected(event.target.value)}>
        <option value="">请选择房间</option>
        {rooms.map(entry => <option key={entry.elementId} value={entry.elementId}>
          {entry.name} · {entry.elementId}{entry.status === 'unavailable' && '（待处理）'}
        </option>)}
      </select></label>
      {room && <><RoomAreaValues room={room} path={path} />
        <div className="area-actions">
          <button type="button" onClick={() => locate(room.elementId)}>定位测算房间</button>
          <button type="button" onClick={() => openCheck(room.elementId)}>打开净高复核</button>
        </div>
      </>}
    </>}
  </section>;
}

export function CheckRoomAreaEvidence({ level, roomId, revision }: { level: string; roomId: string; revision: number }) {
  const { rooms, path, error } = useRoomAreaEvidence(level, revision, roomId);
  return <>
    {error && <small>房间面积证据读取失败。{error}</small>}
    {!error && !rooms && <small>正在读取房间面积证据…</small>}
    {rooms?.[0] && <RoomAreaValues room={rooms[0]} path={path} />}
    <small>净高核查的使用面积及低净高面积请按同一净高分析边界复核。</small>
  </>;
}
