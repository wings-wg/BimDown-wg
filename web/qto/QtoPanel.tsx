import { useEffect, useState } from 'react';
import { useDataSource, useEditorDispatch, useEditorState } from 'bimdown-editor';
import {
  compileQtoClauseCandidate,
  mergeReviewedClauseIntoRuleSet,
  type QtoClauseCandidateResult,
} from './core/clause-compiler.js';
import { diagnoseQto } from './core/diagnose.js';
import { diffQtoReports, type QtoDiffReport } from './core/diff.js';
import { runQto } from './core/execute.js';
import { validateQtoRuleSet } from './core/rule-schema.js';
import type { QtoFeasibilityReport, QtoModelSnapshot, QtoReport, QtoRuleSet } from './core/types.js';
import {
  createBrowserQtoReplayBundle,
  DEFAULT_WEB_QTO_RULES,
  formatWebQtoCsv,
  formatWebQtoMarkdown,
  loadQtoSnapshotFromDataSource,
  verifyBrowserQtoReplayBundle,
  type BrowserQtoReplayBundle,
} from './qto-browser-adapter.js';
import './qto.css';

const STATUS_LABELS: Record<QtoReport['status'], string> = {
  success: '核算完成（守恒通过）',
  'input-incomplete': '存在 C2 阻断项',
  failed: '守恒/执行失败',
};

const STATE_LABELS: Record<string, string> = {
  ready: '就绪',
  derivable: '可派生',
  'missing-data': '缺数据',
  'semantic-mismatch': '口径/几何冲突',
  'applicability-unconfirmed': '未归类',
  'clarification-required': '规则待审核/冲突',
  'unsupported-tool': '工具不支持',
  'stale-version': '版本过期',
  'not-applicable': '已排除',
};

function downloadText(filename: string, content: string, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function QtoPanel({ open, close }: { open: boolean; close: () => void }) {
  const ds = useDataSource();
  const state = useEditorState();
  const dispatch = useEditorDispatch();

  const [rulesText, setRulesText] = useState(() => JSON.stringify(DEFAULT_WEB_QTO_RULES, null, 2));
  const [allowPartial, setAllowPartial] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [snapshot, setSnapshot] = useState<QtoModelSnapshot>();
  const [diagReport, setDiagReport] = useState<QtoFeasibilityReport>();
  const [report, setReport] = useState<QtoReport>();
  const [expandedCode, setExpandedCode] = useState<string>();
  const [diffReport, setDiffReport] = useState<QtoDiffReport>();
  const [replayStatus, setReplayStatus] = useState<string>();
  const [clauseInput, setClauseInput] = useState('');
  const [clauseCandidate, setClauseCandidate] = useState<QtoClauseCandidateResult>();

  useEffect(() => {
    setSnapshot(undefined);
    setDiagReport(undefined);
    setReport(undefined);
    setDiffReport(undefined);
    setReplayStatus(undefined);
    setError(undefined);
  }, [ds]);

  if (!open) return null;

  function parseRules(): QtoRuleSet {
    return validateQtoRuleSet(JSON.parse(rulesText));
  }

  function locateElement(scope: string, id: string) {
    if (scope && state.currentLevel !== scope) {
      dispatch({ type: 'SET_LEVEL', levelId: scope });
    }
    if (scope && id) {
      dispatch({ type: 'SELECT', ids: [`${scope}:${id}`], exact: true });
    }
  }

  function locateRef(ref: string) {
    const parts = ref.split('/');
    if (parts.length >= 3) locateElement(parts[0], parts.slice(2).join('/'));
  }

  async function ensureSnapshot(): Promise<QtoModelSnapshot> {
    const snap = await loadQtoSnapshotFromDataSource(path => ds.fetchText(path));
    setSnapshot(snap);
    return snap;
  }

  async function handleDiagnose() {
    setLoading(true);
    setError(undefined);
    setReplayStatus(undefined);
    try {
      const ruleSet = parseRules();
      const snap = await ensureSnapshot();
      const diag = diagnoseQto(snap, ruleSet);
      setDiagReport(diag);
      setReport(undefined);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function handleRun() {
    setLoading(true);
    setError(undefined);
    setReplayStatus(undefined);
    try {
      const ruleSet = parseRules();
      const snap = await ensureSnapshot();
      const res = runQto(snap, ruleSet, { allowPartial });
      setReport(res);
      setDiagReport(res.feasibility);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function handleImportRules(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      validateQtoRuleSet(JSON.parse(text));
      setRulesText(text);
      setError(undefined);
    } catch (err) {
      setError(`导入规则包失败：${(err as Error).message}`);
    }
  }

  async function handleCompareBaseline(file: File | undefined) {
    if (!file || !report) return;
    try {
      const baseline = JSON.parse(await file.text()) as QtoReport;
      if (baseline?.schemaVersion !== 'qto-report/v1') {
        throw new Error('基线文件不是有效的 qto-report/v1 JSON');
      }
      setDiffReport(diffQtoReports(baseline, report));
      setError(undefined);
    } catch (err) {
      setError(`基线对比失败：${(err as Error).message}`);
    }
  }

  async function handleExportReplay() {
    if (!snapshot) return;
    try {
      const ruleSet = parseRules();
      const bundle = await createBrowserQtoReplayBundle(snapshot, ruleSet, { allowPartial });
      downloadText(`qto-replay-${bundle.snapshot.modelVersion}.json`, JSON.stringify(bundle, null, 2));
      setReplayStatus(`已导出离线复算包（摘要 ${bundle.digests.bundleDigest.slice(0, 12)}）`);
    } catch (err) {
      setError(`导出复算包失败：${(err as Error).message}`);
    }
  }

  async function handleVerifyReplay(file: File | undefined) {
    if (!file) return;
    try {
      const bundle = JSON.parse(await file.text()) as BrowserQtoReplayBundle;
      const res = await verifyBrowserQtoReplayBundle(bundle);
      setReplayStatus(
        res.status === 'verified'
          ? '离线复算校验通过（摘要与计算结果完全一致）'
          : `离线复算未通过（${res.status}）：${res.mismatches.join('；')}`,
      );
      setError(undefined);
    } catch (err) {
      setError(`读取复算包失败：${(err as Error).message}`);
    }
  }

  function handleCompileClause() {
    const res = compileQtoClauseCandidate(clauseInput);
    setClauseCandidate(res);
    setError(undefined);
  }

  function handleApproveCandidate() {
    if (!clauseCandidate?.candidate) return;
    try {
      const current = parseRules();
      const merged = mergeReviewedClauseIntoRuleSet(
        current,
        clauseCandidate.candidate,
        `WEB-CLAUSE:${clauseCandidate.candidate.ruleId}`,
      );
      setRulesText(JSON.stringify(merged, null, 2));
      setReplayStatus(`已审核并合入规则 ${clauseCandidate.candidate.ruleId}（${clauseCandidate.candidate.boqCode}）`);
      setClauseCandidate(undefined);
      setClauseInput('');
      setError(undefined);
    } catch (err) {
      setError(`合入规则失败：${(err as Error).message}`);
    }
  }

  const activeFeasibility = report?.feasibility ?? diagReport;

  return (
    <aside id="qto-panel" className="area-panel qto-panel" aria-label="工程量清单与扣减核算">
      <div className="qto-header">
        <h2>工程量清单（QTO）</h2>
        <button type="button" onClick={close}>关闭</button>
      </div>

      <p className="qto-note">
        <small>
          基于 BIMDown 工程数据与 C1/C2/C3 链路执行算量、洞口扣减与守恒核验。内置规则为合成示例，不代表法定定额效力。
        </small>
      </p>

      <div className="area-actions qto-actions">
        <button type="button" disabled={loading} onClick={handleDiagnose}>
          {loading ? '处理中…' : 'C2 执行前诊断'}
        </button>
        <button type="button" className="qto-primary" disabled={loading} onClick={handleRun}>
          {loading ? '计算中…' : '执行工程量核算'}
        </button>
      </div>

      <label className="area-review qto-checkbox">
        <input
          type="checkbox"
          checked={allowPartial}
          onChange={e => setAllowPartial(e.target.checked)}
        />
        <span>允许局部核算（阻断构件单列，就绪构件正常汇总）</span>
      </label>

      {error && <p className="area-error" role="alert">{error}</p>}
      {replayStatus && <p className="qto-status" role="status">{replayStatus}</p>}

      {snapshot && (
        <p className="qto-meta">
          <small>
            模型版本：<code>{snapshot.modelVersion}</code> · 单位：<code>{snapshot.projectUnit}</code> ·
            构件 {snapshot.elements.length} 个 · 洞口 {snapshot.openings.length} 个
          </small>
        </p>
      )}

      <details>
        <summary>自然语言条款转译与审核（C1）</summary>
        <p className="qto-note">
          <small>输入算量口径原文（例：砌体墙按净体积计算，扣除大于 0.3 平方米的门窗洞口），先生成候选规则并标出歧义，经人工审核后再合入规则包。</small>
        </p>
        <textarea
          rows={3}
          placeholder="例如：C30 现浇混凝土楼板按净体积计算，扣除大于 0.3 平方米的板洞并重叠合并"
          value={clauseInput}
          onChange={e => setClauseInput(e.target.value)}
          aria-label="自然语言算量条款"
        />
        <div className="area-actions qto-rule-actions">
          <button type="button" onClick={handleCompileClause}>生成候选规则</button>
          {clauseCandidate?.candidate && (
            <button type="button" className="qto-primary" onClick={handleApproveCandidate}>
              审核并合入规则包
            </button>
          )}
        </div>
        {clauseCandidate && (
          <div className="qto-blocker-item">
            {clauseCandidate.extractedSummary.length > 0 && (
              <small>已识别：{clauseCandidate.extractedSummary.join('；')}</small>
            )}
            {clauseCandidate.ambiguities.map((a, idx) => (
              <small key={idx} className="qto-fields">待审核歧义：{a}</small>
            ))}
            {clauseCandidate.candidate && (
              <pre style={{ fontSize: '0.75rem', margin: '0.3rem 0 0', overflow: 'auto' }}>
                {JSON.stringify(clauseCandidate.candidate, null, 2)}
              </pre>
            )}
          </div>
        )}
      </details>

      <details>
        <summary>算量规则包（C1）</summary>
        <div className="area-actions qto-rule-actions">
          <label className="qto-file-btn">
            导入规则 JSON
            <input type="file" accept=".json" onChange={e => handleImportRules(e.target.files?.[0])} />
          </label>
          <button type="button" onClick={() => setRulesText(JSON.stringify(DEFAULT_WEB_QTO_RULES, null, 2))}>
            恢复默认规则
          </button>
        </div>
        <textarea
          rows={10}
          value={rulesText}
          onChange={e => setRulesText(e.target.value)}
          aria-label="QTO 规则包 JSON"
        />
      </details>

      {report && (
        <section className="qto-section">
          <div className="qto-badge-row">
            <span className={`qto-badge qto-badge-${report.status}`}>
              {STATUS_LABELS[report.status]}
            </span>
            <span className={`qto-badge ${report.conservation.passed ? 'qto-badge-success' : 'qto-badge-failed'}`}>
              守恒：{report.conservation.passed ? '通过' : '失败'}
            </span>
          </div>

          <h3>BOQ 清单汇总（点击展开构件明细）</h3>
          {report.boqSummary.length === 0 ? (
            <p><small>当前无已计入清单项（请查看下方 C2 阻断清单）。</small></p>
          ) : (
            <table className="qto-table">
              <thead>
                <tr>
                  <th>编码 / 名称</th>
                  <th>数</th>
                  <th>毛量</th>
                  <th>扣减</th>
                  <th>净量</th>
                </tr>
              </thead>
              <tbody>
                {report.boqSummary.map(line => {
                  const key = `${line.boqCode}::${line.ruleId}`;
                  const isOpen = expandedCode === key;
                  const traces = report.elementTraces.filter(
                    t => t.boqCode === line.boqCode && t.ruleId === line.ruleId,
                  );
                  return (
                    <tr
                      key={key}
                      className="qto-clickable-row"
                      onClick={() => setExpandedCode(isOpen ? undefined : key)}
                    >
                      <td>
                        <strong>{line.boqCode}</strong> {line.boqName} <small>({line.unit})</small>
                        {isOpen && traces.length > 0 && (
                          <ul className="qto-trace-list" onClick={e => e.stopPropagation()}>
                            {traces.map(t => (
                              <li key={`${t.elementRef}:${t.ruleId}`}>
                                <button
                                  type="button"
                                  className="qto-link-btn"
                                  onClick={() => locateRef(t.elementRef)}
                                >
                                  {t.elementRef}
                                </button>
                                <span>
                                  毛 {t.grossValue.toFixed(3)} → 净 <strong>{t.netValue.toFixed(3)}</strong> {t.unit}
                                </span>
                                {t.observed && <small>原生量 {t.observed.value.toFixed(4)} {t.observed.unit}
                                   {t.difference !== undefined && '· 差额 ' + t.difference.toFixed(4)} {t.reviewRequired && '· 需复核'}</small>}
                                {(t.zone || t.pour || t.system) && <small>{[t.zone, t.pour, t.system].filter(Boolean).join(' / ')}</small>}
                                {t.deductions.length > 0 && (
                                  <small className="qto-ded-note">
                                    扣减：{t.deductions.map(d =>
                                      `${d.openingRef}(${d.applied ? `-${d.deductedValue.toFixed(3)}` : '未超阈值跳过'})`
                                    ).join('、')}
                                  </small>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td>{line.elementCount}</td>
                      <td>{line.grossTotal.toFixed(3)}</td>
                      <td>{line.deductedTotal.toFixed(3)}</td>
                      <td><strong>{line.netTotal.toFixed(3)}</strong></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <div className="area-actions qto-export-bar">
            <button type="button" onClick={() => downloadText('qto-report.json', JSON.stringify(report, null, 2))}>
              导出 JSON
            </button>
            <button type="button" onClick={() => downloadText('qto-boq.csv', formatWebQtoCsv(report), 'text/csv')}>
              导出 CSV
            </button>
            <button type="button" onClick={() => downloadText('qto-report.md', formatWebQtoMarkdown(report), 'text/markdown')}>
              导出 Markdown
            </button>
            <button type="button" onClick={handleExportReplay}>
              导出离线复算包
            </button>
          </div>

          <details>
            <summary>守恒门禁校验（{report.conservation.checks.filter(c => c.passed).length}/{report.conservation.checks.length}）</summary>
            <ul className="qto-list">
              {report.conservation.checks.map(c => (
                <li key={c.name}>
                  <strong>{c.passed ? '✓' : '✗'} {c.name}</strong>：<small>{c.detail}</small>
                </li>
              ))}
            </ul>
          </details>

          <details>
            <summary>版本 / 口径对比（Diff）与离线复算校验</summary>
            <div className="area-actions qto-rule-actions">
              <label className="qto-file-btn">
                选择基线报告对比
                <input type="file" accept=".json" onChange={e => handleCompareBaseline(e.target.files?.[0])} />
              </label>
              <label className="qto-file-btn">
                校验离线复算包
                <input type="file" accept=".json" onChange={e => handleVerifyReplay(e.target.files?.[0])} />
              </label>
            </div>
            {diffReport && (
              <div className="qto-diff-box">
                <p><small>对比模式：<code>{diffReport.mode}</code></small></p>
                <table className="qto-table">
                  <thead>
                    <tr>
                      <th>清单项</th>
                      <th>基线</th>
                      <th>当前</th>
                      <th>差值</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diffReport.boqDiffs.map(d => (
                      <tr key={`${d.boqCode}:${d.unit}`}>
                        <td>{d.boqCode} {d.boqName}</td>
                        <td>{d.baselineNet.toFixed(3)}</td>
                        <td>{d.candidateNet.toFixed(3)}</td>
                        <td>{d.deltaNet >= 0 ? `+${d.deltaNet.toFixed(3)}` : d.deltaNet.toFixed(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </details>
        </section>
      )}

      {activeFeasibility && (
        <details open={activeFeasibility.worklist.tasks.length > 0}>
          <summary>
            C2 阻断与补证清单（{activeFeasibility.worklist.tasks.length} 项待处理）
          </summary>
          {activeFeasibility.worklist.tasks.length === 0 ? (
            <p><small>全部在范围构件均通过 C2 执行前准入检查。</small></p>
          ) : (
            <ul className="qto-list">
              {activeFeasibility.worklist.tasks.map((task, idx) => (
                <li key={`${task.ruleId}:${task.object?.id ?? idx}:${idx}`} className="qto-blocker-item">
                  <div className="qto-blocker-head">
                    <span className="qto-state-tag">{STATE_LABELS[task.state] ?? task.state}</span>
                    {task.object ? (
                      <button
                        type="button"
                        className="qto-link-btn"
                        onClick={() => locateElement(task.object!.scope, task.object!.id)}
                      >
                        {task.object.scope}/{task.object.table}/{task.object.id}
                      </button>
                    ) : (
                      <strong>{task.ruleId}</strong>
                    )}
                  </div>
                  <small>{task.reason}</small>
                  {task.fields.length > 0 && (
                    <small className="qto-fields">建议补充/复核字段：{task.fields.join(', ')}</small>
                  )}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </aside>
  );
}
