import { useEffect, useMemo, useState } from 'react';
import { useDataSource, useEditorState } from 'bimdown-editor';
import { inspectRoomAreas, readRoomAreaFiles, readRoomAreaClearHeightEvidence, type RoomArea } from './room-area-evidence.js';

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
  return { rooms: evidence?.rooms, path: evidence?.path, error: error || evidence?.error, reload,
    refresh: () => setReload(value => value + 1) };
}

function RoomClearHeightEvidence({ level, roomId }: { level: string; roomId: string }) {
  const ds = useDataSource();
  const [result, setResult] = useState<{ source: typeof ds; evidence: Awaited<ReturnType<typeof readRoomAreaClearHeightEvidence>> }>();
  useEffect(() => {
    let active = true;
    void readRoomAreaClearHeightEvidence(ds, level, roomId).then(evidence => {
      if (active) setResult({ source: ds, evidence });
    }, error => { if (active) setResult({ source: ds, evidence: { diagnostic: message(error) } }); });
    return () => { active = false; };
  }, [ds, level, roomId]);

  const evidence = result?.source === ds ? result.evidence : undefined;
  return <details>
    <summary>JT-02 已保存净高复核</summary>
    {!evidence && <p role="status">正在读取净高复核…</p>}
    {evidence?.diagnostic && <p>{evidence.diagnostic}</p>}
    {evidence?.records?.map(({ ruleVersion, belowHeightMetres, resolution }, index) => {
      const review = resolution.status === 'verified' ? resolution.review : undefined;
      return <dl className="area-room-evidence-values" key={index}>
        <dt>规则版本与常规限值</dt><dd>{ruleVersion} · {belowHeightMetres} m</dd>
        {review?.decision === 'applies' ? <>
          <dt>复核使用面积边界</dt><dd>{review.measurement.boundaryRef}</dd>
          <dt>使用面积与低净高面积</dt><dd>{review.measurement.usableAreaM2} m² / {review.measurement.lowAreaM2} m²</dd>
          <dt>最低完成面净高</dt><dd>{review.measurement.minimumHeightM} m</dd>
          <dt>量测来源</dt><dd>{review.measurement.source}</dd>
        </> : <><dt>复核状态</dt><dd>{review ? `${review.decision === 'sloped' ? '坡屋顶，另行核查' : '不适用'} · ${review.applicabilitySource}`
          : resolution.reason ?? '复核记录缺失。'}</dd></>}
      </dl>;
    })}
    {evidence?.records && evidence.total > evidence.records.length && <p>共 {evidence.total} 条，显示前 {evidence.records.length} 条。</p>}
  </details>;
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
  const { rooms, path, error, refresh, reload } = useRoomAreaEvidence(level, revision);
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
        <RoomClearHeightEvidence key={JSON.stringify([level, room.elementId, revision, reload])} level={level} roomId={room.elementId} />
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
