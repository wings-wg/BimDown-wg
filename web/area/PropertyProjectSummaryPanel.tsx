import { useRef, useState } from 'react';
import { reconcilePropertyProject } from './core/property-project-summary.js';
import { inspectPropertyFloorCoverage, type PropertyFloorCoverage } from './core/property-floor-coverage.js';

const labels = { grossM2: '总建筑面积', aboveGroundM2: '地上建筑面积', undergroundM2: '地下建筑面积' };
const status = { pending: '待核', matched: '一致', different: '有差额', unreferenced: '待提供公布值' };
const format = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const area = (value: number | undefined) => value === undefined ? '—' : format.format(value);

export function PropertyProjectSummaryPanel({ download, draft, linked, onAttach, onRemove, busy }: {
  download: (name: string, text: string) => void; busy: boolean;
  draft?: { buildingId: string; modelRevision: string; hasFloorCoverage: boolean };
  linked?: ReturnType<typeof inspectPropertyFloorCoverage>;
  onAttach: (input: PropertyFloorCoverage) => void;
  onRemove: () => void;
}) {
  const current = useRef(0);
  const [report, setReport] = useState<ReturnType<typeof reconcilePropertyProject>>();
  const [candidate, setCandidate] = useState<PropertyFloorCoverage>();
  const [preview, setPreview] = useState<ReturnType<typeof inspectPropertyFloorCoverage>>();
  const [error, setError] = useState('');
  const floorReport = preview ?? linked;
  const attachable = candidate && draft && candidate.buildingId === draft.buildingId && candidate.modelRevision === draft.modelRevision;
  return <details>
    <summary>项目成果对账</summary>
    <label className="area-file">读取项目汇总或层次核对 JSON<input type="file" accept=".json" onChange={async event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file) return;
      const generation = ++current.current;
      setError('');
      setReport(undefined);
      setCandidate(undefined);
      setPreview(undefined);
      try {
        if (file.size > 4 * 1024 * 1024) throw new Error('项目面积汇总不能超过 4 MB。');
        const input = JSON.parse(await file.text());
        if (current.current !== generation) return;
        if (input?.kind === 'property-floor-coverage') {
          setPreview(inspectPropertyFloorCoverage(input));
          setCandidate(input);
        }
        else setReport(reconcilePropertyProject(input));
      } catch (issue) {
        if (current.current === generation) setError(issue instanceof Error ? issue.message : '项目汇总无法读取。');
      }
    }} /></label>
    {error && <p role="alert">{error}</p>}
    {attachable && <button type="button" disabled={busy || preview?.status === 'pending'} onClick={() => {
      onAttach(candidate);
      setCandidate(undefined);
      setPreview(undefined);
    }}>关联共有分项</button>}
    {candidate && draft && !attachable && <small>关联共有分项须匹配草稿的幢号及模型版本。</small>}
    {draft?.hasFloorCoverage && <button type="button" disabled={busy} onClick={onRemove}>移除共有层次证据</button>}
    {draft?.hasFloorCoverage && !floorReport && <p>点击检查复算条件，核对共有分项的自然层及面积。</p>}
    {floorReport && <>
      <p>{floorReport.buildingId} 幢 · {floorReport.source} · {status[floorReport.status]}</p>
      <table><thead><tr><th>分项</th><th>成果层次</th><th>对应自然层</th><th>公布倍数</th><th>核对面积（m²）</th>
        {floorReport === linked && <th>共有分项 · 面积差（m²）</th>}</tr></thead>
        <tbody>{floorReport.rows.map(row => {
          const details = 'floorIds' in row ? row : undefined;
          return <tr key={row.id}><th>{row.id}<small>{row.diagnostics.join(' · ')}</small></th>
            <td>{details?.floorExpression}</td><td>{details?.floorIds.join('、')}</td><td>{details?.publishedCount}</td>
            <td>{area(details?.adoptedM2)}</td>
            {floorReport === linked && <td>{details?.commonPartId} · {area(details?.differenceM2)}</td>}
          </tr>;
        })}</tbody></table>
      <button type="button" onClick={() => download('property-floor-coverage-report.json', JSON.stringify(floorReport, null, 2))}>下载层次核对</button>
    </>}
    {report && <>
      <p>宗地 {report.parcelId} · {report.source} · 公布值来源 {report.publishedSource}</p>
      <table><thead><tr><th>面积（m²）</th><th>已列幢合计</th><th>公布值</th><th>差额</th><th>状态</th></tr></thead>
        <tbody>{report.totals.map(row => <tr key={row.field}><th>{labels[row.field]}</th><td>{area(row.listedM2)}</td>
          <td>{area(row.publishedM2)}</td><td>{area(row.differenceM2)}</td><td>{status[row.status]}
            {row.missingBuildingIds.length > 0 && <small>缺 {row.missingBuildingIds.join('、')} 幢资料</small>}</td>
        </tr>)}</tbody></table>
      <details><summary>逐幢成果及来源</summary>
        <ul>{report.buildings.map(row => <li key={row.buildingId}>
          {row.buildingId} 幢 · 总面积 {area(row.grossM2)} m² · 地上 {area(row.aboveGroundM2)} m² · 地下 {area(row.undergroundM2)} m²
          <small>{row.source}{row.ledgerReport && 'undergroundListedM2' in row.ledgerReport &&
            ` · 专项台账列示地下 ${area(row.ledgerReport.undergroundListedM2)} m²`}</small>
        </li>)}</ul>
      </details>
      {report.diagnostics.length > 0 && <ul>{report.diagnostics.map((row, index) =>
        <li key={index}>{row.field} · {row.message}</li>)}</ul>}
      <button type="button" onClick={() => download('property-project-summary-report.json', JSON.stringify(report, null, 2))}>下载项目面积对账</button>
    </>}
  </details>;
}
