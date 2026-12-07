import { useState } from 'react';
import { assembleParcelSurveys, packageParcelSurveys, parcelSurveyStatusLabels, PARCEL_BUILDING_LIMIT,
  PARCEL_BUNDLE_LIMIT, SURVEY_BUNDLE_LIMIT } from './core/property-survey-bundle.js';

export function ParcelSurveyAssembly({ download }: { download: (name: string, value: BlobPart, type?: string) => void }) {
  const [roster, setRoster] = useState<File>();
  const [bundles, setBundles] = useState<File[]>([]);
  const [preview, setPreview] = useState<ReturnType<typeof assembleParcelSurveys>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function reset() {
    setPreview(undefined);
    setError('');
  }

  async function inspect(file: File) {
    reset();
    setBusy(true);
    try {
      if (file.size > 1024 * 1024) throw new Error('幢清单不能超过 1 MiB。');
      if (bundles.length > PARCEL_BUILDING_LIMIT || bundles.some(bundle => bundle.size > SURVEY_BUNDLE_LIMIT) ||
        bundles.reduce((sum, bundle) => sum + bundle.size, 0) > PARCEL_BUNDLE_LIMIT)
        throw new Error('每次汇编最多 50 个单幢包，单包 55 MiB，合计 150 MiB。');
      const input = JSON.parse(await file.text());
      const files = await Promise.all(bundles.map(async bundle => ({ name: bundle.name, archive: new Uint8Array(await bundle.arrayBuffer()) })));
      setPreview(assembleParcelSurveys(input, files));
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : String(issue));
    } finally {
      setBusy(false);
    }
  }

  return <details>
    <summary>多幢调查成果汇编</summary>
    <p>选择同一宗地的幢清单和各幢导出的报告及附件 ZIP。</p>
    <div className="area-actions">
      <button type="button" onClick={() => download('parcel-survey-roster.json', JSON.stringify({
        version: 1, parcelId: '', source: '', buildingIds: [],
      }, null, 2))}>下载幢清单模板</button>
      <label className="area-file">幢清单 JSON<input type="file" accept=".json" disabled={busy} onChange={event => {
        setRoster(event.currentTarget.files?.[0]);
        reset();
      }} /></label>
      <label className="area-file">单幢报告 ZIP（可多选）<input type="file" accept=".zip" multiple disabled={busy} onChange={event => {
        setBundles(Array.from(event.currentTarget.files ?? []));
        reset();
      }} /></label>
      <button type="button" disabled={!roster || busy} onClick={() => { if (roster) void inspect(roster); }}>预览宗地汇编</button>
      {preview && <button type="button" disabled={busy} onClick={() => {
        try { download('parcel-survey-draft.zip', new Uint8Array(packageParcelSurveys(preview)).buffer, 'application/zip'); }
        catch (issue) { setError(issue instanceof Error ? issue.message : String(issue)); }
      }}>下载宗地成果 ZIP</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {preview && <>
      <p>宗地 {preview.summary.parcelId} · 已复算 {preview.summary.total.calculatedBuildings} / {preview.summary.total.expectedBuildings} 幢
        {preview.summary.total.listedGrossM2 !== undefined &&
          ` · 已复算总建筑面积小计 ${preview.summary.total.listedGrossM2.toFixed(2)} m²`}</p>
      {preview.summary.total.publishedGrossM2 !== undefined && <p>公布总建筑面积 {preview.summary.total.publishedGrossM2.toFixed(2)} m² · 差额{' '}
        {preview.summary.total.differenceM2 === undefined ? '待复算齐全' : `${preview.summary.total.differenceM2.toFixed(2)} m²`}</p>}
      <table><thead><tr><th>物理幢</th><th>状态</th><th>模型版本</th><th>总建筑面积（m²）</th><th>待补及复核</th></tr></thead>
        <tbody>{preview.summary.buildings.map(row => <tr key={row.buildingId}>
          <td>{row.buildingId}</td><td>{parcelSurveyStatusLabels[row.status]}</td><td>{row.modelRevision}</td>
          <td>{row.grossM2?.toFixed(2)}</td><td>{row.pending?.join('、') ?? row.inputFiles.join('、')}</td>
        </tr>)}</tbody>
      </table>
      {preview.summary.rejected.length > 0 && <ul>{preview.summary.rejected.map((row, i) =>
        <li key={i}>{row.name} · {row.diagnostic}</li>)}</ul>}
    </>}
  </details>;
}
