import { useRef, useState } from 'react';
import { inspectPropertySpecialUseLedger, type PropertySpecialUseLedger } from './core/property-special-use.js';

type Report = ReturnType<typeof inspectPropertySpecialUseLedger>;
const area = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const labels = { 'independent-use': '独立使用', 'non-allocatable': '计入但不分摊', 'unit-attachment': '套属独用地下',
  'unit-private': '套内专有', 'allocatable-common': '可分摊共有', 'separately-reported': '成果单列，分类待核' };
const status = { pending: '待核', reconciled: '已对账', recorded: '已列示' };
const coverage = { selected: '选取部位', underground: '本幢地下全量', building: '本幢全量' };

export function PropertySpecialUsePanel({ busy, draft, linked, modelRevision, onAttach, onRemove, download }: {
  busy: boolean; draft?: { parcelId: string; buildingId: string; hasLedger: boolean };
  linked?: Report; modelRevision?: string;
  onAttach: (ledger: PropertySpecialUseLedger) => void; onRemove: () => void;
  download: (name: string, text: string) => void;
}) {
  const [candidate, setCandidate] = useState<PropertySpecialUseLedger>();
  const [error, setError] = useState('');
  const readGeneration = useRef(0);
  const report = candidate ? inspectPropertySpecialUseLedger(candidate) : linked;
  const attachable = candidate && draft && candidate.buildingId === draft.buildingId && candidate.parcelId === draft.parcelId;
  return <details>
    <summary>地下及特殊用途面积台账</summary>
    <div className="area-actions">
      <label className="area-file">读取分类台账 JSON<input type="file" accept=".json" disabled={busy} onChange={async event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        const generation = ++readGeneration.current;
        setError('');
        setCandidate(undefined);
        try {
          if (file.size > 4 * 1024 * 1024) throw new Error('分类台账不能超过 4 MB。');
          const next = JSON.parse(await file.text());
          if (!next || typeof next !== 'object' || Array.isArray(next)) throw new Error('分类台账须为 JSON 对象。');
          if (generation === readGeneration.current) setCandidate(next);
        } catch (issue) {
          if (generation === readGeneration.current) setError(issue instanceof Error ? issue.message : '分类台账无法读取。');
        }
      }} /></label>
      {attachable && <button type="button" disabled={busy || report?.status === 'pending'} onClick={() => {
        onAttach(candidate);
        setCandidate(undefined);
      }}>带入本幢专项草稿</button>}
      {candidate && draft && !attachable && <small>带入草稿须匹配宗地及物理幢。</small>}
      {draft?.hasLedger && <button type="button" disabled={busy} onClick={onRemove}>从草稿移除分类台账</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {draft?.hasLedger && !report && <p>点击检查复算条件，核对采用分项和台账。</p>}
    {report && <>
      <p>{status[report.status]}{'buildingId' in report && ` · ${report.buildingId} 幢 · ${coverage[report.coverage]} · ${report.source}`}</p>
      {'items' in report && <>
        <p>已列面积 {area.format(report.listedM2)} m² · 已列地下 {area.format(report.undergroundListedM2)} m²</p>
        {report.totals.map(row => row.publishedM2 !== undefined && <p key={row.kind}>
          {row.kind === 'building' ? '公布幢总建面' : '公布地下总建面'} {area.format(row.publishedM2)} m² ·
          {row.differenceM2 === undefined ? '覆盖范围待核' : `台账减公布 ${area.format(row.differenceM2)} m²`}
        </p>)}
        <table><thead><tr><th>部位</th><th>楼层</th><th>分类</th><th>面积（m²）</th><th>权属单元及采用分项</th></tr></thead>
          <tbody>{report.items.map(item => <tr key={item.id}>
            <th>{item.label}<small>{item.source}</small></th><td>{item.floorRef}</td><td>{labels[item.role]}</td>
            <td>{area.format(item.areaM2)}</td><td>{[item.unitId, item.partId].filter(Boolean).join(' · ') || '—'}</td>
          </tr>)}</tbody></table>
        {report.unitAttachments.length > 0 && <ul>{report.unitAttachments.map(unit =>
          <li key={unit.unitId}>{unit.unitId} 套属独用地下 {area.format(unit.areaM2)} m²</li>)}</ul>}
      </>}
      {report.diagnostics.length > 0 && <ul>{report.diagnostics.map((row, i) => <li key={i}>{row.field} · {row.message}</li>)}</ul>}
      <button type="button" onClick={() => download('property-special-use-report.json',
        JSON.stringify({ modelRevision: candidate ? undefined : modelRevision, ...report }, null, 2))}>下载分类台账核对</button>
    </>}
  </details>;
}
