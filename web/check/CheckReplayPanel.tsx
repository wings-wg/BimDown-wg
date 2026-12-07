import { useEffect, useRef, useState } from 'react';
import { REPLAY_MAX_BYTES, replayModelCheck, type CheckReplay } from './check-replay.js';

function download(value: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click(); URL.revokeObjectURL(url);
}
export function CheckReplayPanel({ packet, unavailable, busy }: { packet?: CheckReplay; unavailable?: string; busy: boolean }) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof replayModelCheck>>>();
  const [error, setError] = useState('');
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  async function replay(file: File) {
    const id = ++request.current; setRunning(true); setResult(undefined); setError('');
    try {
      if (file.size > REPLAY_MAX_BYTES) throw new Error('复算包超过 50 MiB，请缩小模型范围。');
      const value = await replayModelCheck(await file.text());
      if (id === request.current) setResult(value);
    } catch (reason) { if (id === request.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (id === request.current) setRunning(false); }
  }
  return <details className="model-check-levels">
    <summary>离线复算包</summary>
    <p>包内包含本次执行实际读取的模型文件、规则、工具及人工输入。导入只在内存复算，不修改当前项目或工具库。</p>
    {unavailable && <p role="status">本次普通核查已完成，复算包未生成：{unavailable}</p>}
    <button type="button" disabled={!packet || busy || running} onClick={() => packet && download(packet, 'model-check-replay.json')}>下载本次离线复算包</button>
    <label>导入并复算快照<input type="file" accept=".json" disabled={busy || running} onChange={event => {
      const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void replay(file);
    }} /></label>
    {running && <p role="status">正在检查快照和工具契约，并复算结果…</p>}
    {error && <p role="alert">{error}</p>}
    {result && <>
      <p role="status">{result.status === 'match' ? '快照复算与原报告指纹一致。' : '复算结果与原报告指纹不同，请核对执行器版本和结果。'}</p>
      <small>以下为导入快照的结果，与当前项目核查报告分别显示。</small>
      <p>{(['pass', 'fail', 'not-applicable', 'indeterminate'] as const).map((status, index) =>
        `${['通过', '不通过', '不适用', '无法判断'][index]} ${result.report.results.filter(row => row.status === status).length}`).join(' · ')}
        {` · 待处理 ${result.report.pending.length} 条`}</p>
      {result.validation.status !== 'validated' && <small>
        {result.validation.gate} · {result.validation.code === 'replay-model-version-mismatch' ? '模型快照版本不同' : '报告摘要不同'}
      </small>}
      <small>原结果指纹 {result.expectedDigest.slice(0, 12)} · 本次 {result.actualDigest.slice(0, 12)}</small>
      <button type="button" onClick={() => download(result, 'model-check-replay-result.json')}>下载快照复算结果</button>
    </>}
  </details>;
}
