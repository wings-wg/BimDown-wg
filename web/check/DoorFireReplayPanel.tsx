import { useState } from 'react';
import { compareDoorFireReplays } from './core/door-fire-comparison.js';
import { DOOR_FIRE_REPLAY_MAX_BYTES, replayDoorFireDesign, type DoorFireReplay } from './core/door-fire-replay.js';

export function DoorFireReplayPanel({ capture, saveReport }: {
  capture?: () => Promise<DoorFireReplay>;
  saveReport: (value: unknown, fileName: string) => void;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<typeof replayDoorFireDesign>>>();
  const [baseline, setBaseline] = useState<File>();
  const [candidate, setCandidate] = useState<File>();
  const [comparisonError, setComparisonError] = useState('');
  const [comparison, setComparison] = useState<Awaited<ReturnType<typeof compareDoorFireReplays>>>();
  const differences = comparison?.findings.filter(row => row.kind !== 'paired' || row.changes.length) ?? [];

  async function work(action: () => Promise<void>, reportError = setError) {
    setRunning(true);
    reportError('');
    try { await action(); }
    catch (reason) { reportError(reason instanceof Error ? reason.message : '无法处理 GG-12 离线复算包。'); }
    finally { setRunning(false); }
  }

  function compare() {
    if (!baseline || !candidate) return;
    setComparison(undefined);
    void work(async () => {
      if (baseline.size > DOOR_FIRE_REPLAY_MAX_BYTES || candidate.size > DOOR_FIRE_REPLAY_MAX_BYTES)
        throw new Error('GG-12 离线复算包超过 50 MiB。');
      const [before, after] = await Promise.all([baseline.text(), candidate.text()]);
      setComparison(await compareDoorFireReplays(before, after));
    }, setComparisonError);
  }

  return <details className="model-check-levels">
    <summary>GG-12 离线复算包</summary>
    <p>复算只读取包内模型文件、冻结规则和逐门复核。</p>
    <button type="button" disabled={!capture || running} onClick={() => capture && void work(async () => {
      saveReport(await capture(), 'door-fire-replay.json');
    })}>下载 GG-12 离线复算包</button>
    <label className="model-check-file-picker">
      <span>导入 GG-12 复算包</span>
      <input type="file" accept=".json" aria-label="导入 GG-12 复算包" disabled={running} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        setResult(undefined);
        void work(async () => {
          if (file.size > DOOR_FIRE_REPLAY_MAX_BYTES) throw new Error('GG-12 离线复算包超过 50 MiB。');
          setResult(await replayDoorFireDesign(await file.text()));
        });
      }} />
    </label>
    {running && <p role="status">正在处理 GG-12 复算包…</p>}
    {error && <p role="alert">{error}</p>}
    {result && <>
      <p role="status">{result.status === 'match' ? 'GG-12 复算与原报告指纹一致。' : 'GG-12 复算与原报告指纹不同。'}</p>
      <small>原报告 {result.expected.digest.slice(0, 12)} · 复算报告 {result.actual.digest.slice(0, 12)}</small>
      <button type="button" onClick={() => saveReport(result, 'door-fire-replay-result.json')}>下载 GG-12 复算结果</button>
    </>}
    <details>
      <summary>比较两版 GG-12 报告</summary>
      <label className="model-check-file-picker">
        <span>选择基线复算包</span><small>{baseline?.name ?? '未载入'}</small>
        <input type="file" accept=".json" aria-label="选择基线复算包" disabled={running} onChange={event => {
          setBaseline(event.currentTarget.files?.[0]);
          event.currentTarget.value = '';
          setComparison(undefined);
          setComparisonError('');
        }} />
      </label>
      <label className="model-check-file-picker">
        <span>选择更新版复算包</span><small>{candidate?.name ?? '未载入'}</small>
        <input type="file" accept=".json" aria-label="选择更新版复算包" disabled={running} onChange={event => {
          setCandidate(event.currentTarget.files?.[0]);
          event.currentTarget.value = '';
          setComparison(undefined);
          setComparisonError('');
        }} />
      </label>
      <button type="button" disabled={!baseline || !candidate || running} onClick={compare}>复算并比较两版</button>
      {comparisonError && <p role="alert">{comparisonError}</p>}
      {comparison && <>
        <p role="status">配对 {comparison.counts.paired} 扇 · 有差异 {comparison.counts.changed} 扇 · 判定变化 {comparison.counts.verdictChanged} 扇 · 新增 {
          comparison.counts.added} 扇 · 移除 {comparison.counts.removed} 扇 · 身份待核 {comparison.counts.identityUnverified} 扇</p>
        {(comparison.unresolved.baseline.length > 0 || comparison.unresolved.candidate.length > 0) &&
          <small>未定位到门的结果 · 基线 {comparison.unresolved.baseline.length} 项 · 更新版 {comparison.unresolved.candidate.length} 项</small>}
        {comparison.baseline.modelVersion !== comparison.candidate.modelVersion && <small>模型快照已变化。</small>}
        {comparison.baseline.ruleVersion !== comparison.candidate.ruleVersion && <small>冻结规则版本已变化。</small>}
        {!differences.length && <p>没有逐门差异。</p>}
        <ul className="model-check-list">{differences.slice(0, 20).map(({ object, kind, before, after, changes }) => {
          const status = { pass: '通过', fail: '不通过', indeterminate: '无法判断', 'not-applicable': '不适用' } as const;
          const change = { verdict: '判定', reason: '原因', checks: '分项检查', review: '复核记录', observation: '门观测' } as const;
          return <li key={JSON.stringify(object)}>
            <strong>{object.scope}/{object.id}</strong>
            {kind === 'identity-unverified' ? <small>两版源对象身份待复核</small>
              : <small>{before ? status[before.status] : '未列入基线'} → {after ? status[after.status] : '未列入更新版'}</small>}
            {!!changes.length && <small>变更 · {changes.map(item => change[item]).join('、')}</small>}
          </li>;
        })}</ul>
        {differences.length > 20 && <small>页面显示前 20 项，完整差异见下载报告。</small>}
        <button type="button" onClick={() => saveReport(comparison, 'door-fire-comparison.json')}>下载 GG-12 对比报告</button>
      </>}
    </details>
  </details>;
}
