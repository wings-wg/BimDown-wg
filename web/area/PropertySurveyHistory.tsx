import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import { compareSurveyVersions, SURVEY_HISTORY_PATH, surveyVersionCanAccept, type SurveyHistory,
  type SurveyVersionReview } from './core/property-survey-history.js';
import { loadSurveyHistory, openSurveyVersion, saveSurveyVersion, saveSurveyVersionReview } from './property-survey-storage.js';
import { readBuildingSurvey } from './core/property-survey-bundle.js';
import { replayPropertySurvey } from './core/property-survey-replay.js';

const labels = { success: '已复算', 'input-incomplete': '证据待补', 'ready-for-review': '待复算',
  reviewed: '面积复核通过', returned: '已退回', added: '新增', removed: '移除', changed: '变化' };
const area = (value?: number) => value?.toFixed(2) ?? '—';

export function PropertySurveyHistory({ capture, busy, download }: {
  capture: () => Promise<Uint8Array>; busy: boolean;
  download: (name: string, value: BlobPart, type?: string) => void;
}) {
  const ds = useDataSource();
  const [history, setHistory] = useState<SurveyHistory>();
  const [selectedId, setSelectedId] = useState('');
  const [baselineId, setBaselineId] = useState('');
  const [compiler, setCompiler] = useState('');
  const [reason, setReason] = useState('');
  const [reviewer, setReviewer] = useState('');
  const [reviewSource, setReviewSource] = useState('');
  const [decision, setDecision] = useState<SurveyVersionReview['decision']>('returned');
  const [comparison, setComparison] = useState<ReturnType<typeof compareSurveyVersions>>();
  const [working, setWorking] = useState(false);
  const [replay, setReplay] = useState<{ id: string; result: Awaited<ReturnType<typeof replayPropertySurvey>> }>();
  const [error, setError] = useState('');
  const currentSource = useRef(ds);
  currentSource.current = ds;

  useEffect(() => {
    let sequence = 0;
    setHistory(undefined);
    setComparison(undefined);
    setReplay(undefined);
    setSelectedId('');
    setBaselineId('');
    setWorking(false);
    async function load() {
      const id = ++sequence;
      setError('');
      try {
        const next = await loadSurveyHistory(ds);
        if (id === sequence) setHistory(next);
      } catch (issue) {
        if (id === sequence) {
          setHistory(undefined);
          setError(issue instanceof Error ? issue.message : String(issue));
        }
      }
    }
    void load();
    const stop = ds.watchChanges(path => { if (path === SURVEY_HISTORY_PATH) void load(); });
    return () => { sequence++; stop(); };
  }, [ds]);

  async function run(action: (current: () => boolean) => Promise<void>) {
    const current = () => currentSource.current === ds;
    setWorking(true);
    setError('');
    try { await action(current); }
    catch (issue) { if (current()) setError(issue instanceof Error ? issue.message : String(issue)); }
    finally { if (current()) setWorking(false); }
  }

  const versions = [...(history?.entries ?? [])].reverse();
  const selected = versions.find(entry => entry.id === selectedId) ?? versions[0];
  const baselines = selected ? versions.filter(entry => entry.parcelId === selected.parcelId &&
    entry.buildingId === selected.buildingId && entry.id !== selected.id) : [];
  const baseline = baselines.find(entry => entry.id === baselineId);
  const disabled = busy || working;

  return <details>
    <summary>调查成果版本与复核</summary>
    <fieldset disabled={disabled || !history || !ds.saveBinary || !ds.fetchBinary}>
      <legend>归档当前成果</legend>
      <label>编制人 <input maxLength={256} value={compiler} onChange={event => setCompiler(event.target.value)} /></label>
      <label>归档依据或版本说明 <input maxLength={256} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <button type="button" disabled={!compiler.trim() || !reason.trim()} onClick={() => void run(async current => {
        const archive = await capture();
        if (!current()) return;
        const next = await saveSurveyVersion(ds, archive, compiler, reason);
        if (current()) {
          setHistory(next);
          setSelectedId(next.entries.at(-1)!.id);
          setComparison(undefined);
          setReason('');
          setReviewSource('');
          setDecision('returned');
        }
      })}>保存新版本</button>
    </fieldset>
    {selected && <>
      <label>成果版本 <select value={selected.id} disabled={disabled} onChange={event => {
        setSelectedId(event.target.value);
        setBaselineId('');
        setComparison(undefined);
        setReviewSource('');
        setDecision('returned');
      }}>
        {versions.map(entry => <option value={entry.id} key={entry.id}>
          {entry.parcelId} / {entry.buildingId} · {new Date(entry.at).toLocaleString()} · {entry.source}
        </option>)}
      </select></label>
      <p>模型版本 {selected.modelRevision} · {labels[selected.status]} · 编制人 {selected.author}</p>
      {selected.pending.length > 0 && <p>待补及复核项 {selected.pending.join('、')}</p>}
      <button type="button" disabled={disabled} onClick={() => void run(async current => {
        const archive = await openSurveyVersion(ds, selected);
        if (current()) download(`property-survey-${selected.id}.zip`, archive.bytes, 'application/zip');
      })}>下载归档报告及附件</button>{' '}
      <button type="button" onClick={() => download(SURVEY_HISTORY_PATH, JSON.stringify(history, null, 2))}>下载版本台账</button>
      <button type="button" disabled={disabled} onClick={() => void run(async current => {
        setReplay(undefined);
        const { bytes } = await openSurveyVersion(ds, selected);
        const { calculation } = readBuildingSurvey(new Uint8Array(bytes), true);
        const result = await replayPropertySurvey(calculation!);
        if (current()) setReplay({ id: selected.id, result });
      })}>验证离线复算</button>
      {replay?.id === selected.id && <p role="status">{replay.result.status === 'matched'
        ? '离线复算与归档记录一致。' : replay.result.status === 'unavailable' ? replay.result.diagnostic
          : `离线复算存在差异，涉及 ${[...replay.result.changedFields, ...replay.result.missing, ...replay.result.unused].join('、')}。`}</p>}
      {selected.review ? <p>{labels[selected.review.decision]} · {selected.review.author} · {new Date(selected.review.at).toLocaleString()} · {selected.review.source}</p>
        : <fieldset disabled={disabled || !ds.fetchBinary}>
          <legend>记录内部面积复核</legend>
          <label>复核人 <input maxLength={256} value={reviewer} onChange={event => setReviewer(event.target.value)} /></label>
          <label>依据或退回原因 <input maxLength={256} value={reviewSource} onChange={event => setReviewSource(event.target.value)} /></label>
          <label>结论 <select value={decision} onChange={event => setDecision(event.target.value as SurveyVersionReview['decision'])}>
            <option value="returned">退回补证</option>
            <option value="reviewed" disabled={!surveyVersionCanAccept(selected)}>面积复核通过</option>
          </select></label>
          <button type="button" disabled={!reviewer.trim() || !reviewSource.trim()} onClick={() => void run(async current => {
            const next = await saveSurveyVersionReview(ds, selected.id, {
              at: new Date().toISOString(), author: reviewer.trim(), source: reviewSource.trim(), decision,
            });
            if (current()) {
              setHistory(next);
              setReviewSource('');
            }
          })}>保存复核结论</button>
        </fieldset>}
      {baselines.length > 0 && <div className="area-actions">
        <label>对比基准 <select value={baseline?.id ?? ''} disabled={disabled} onChange={event => {
          setBaselineId(event.target.value);
          setComparison(undefined);
        }}>
          <option value="">选择版本</option>
          {baselines.map(entry => <option key={entry.id} value={entry.id}>{new Date(entry.at).toLocaleString()} · {entry.source}</option>)}
        </select></label>
        <button type="button" disabled={disabled || !baseline} onClick={() => {
          if (baseline) void run(async current => {
            setComparison(undefined);
            const [old, next] = await Promise.all([openSurveyVersion(ds, baseline), openSurveyVersion(ds, selected)]);
            if (current()) setComparison(compareSurveyVersions(baseline, selected, old.frozen, next.frozen));
          });
        }}>比较选中版本</button>
      </div>}
    </>}
    {comparison?.status === 'pending' && <p>两版须都完成复算后才能计算面积差异。</p>}
    {comparison?.status === 'compared' && <>
      <p>幢总建筑面积差 {area(comparison.gross.delta)} m² · 分摊合计差 {area(comparison.shared.delta)} m² · 变化 {comparison.rows.length} 户</p>
      {!!comparison.rows.length && <table>
        <thead><tr><th>权属单元</th><th>变化</th><th>套内前 / 后（m²）</th><th>分摊前 / 后（m²）</th><th>建筑面积差（m²）</th></tr></thead>
        <tbody>{comparison.rows.slice(0, 30).map(row => <tr key={row.id}>
          <td>{row.id}</td><td>{labels[row.status]}</td><td>{area(row.before?.internalArea)} / {area(row.after?.internalArea)}</td>
          <td>{area(row.before?.sharedArea)} / {area(row.after?.sharedArea)}</td><td>{area(row.deltaM2)}</td>
        </tr>)}</tbody>
      </table>}
      <button type="button" onClick={() => download('property-survey-version-diff.json', JSON.stringify(comparison, null, 2))}>下载完整版本对比</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
