import { useState } from 'react';
import { allocateParcelCommonArea, type ParcelAllocationPlan } from './core/parcel-allocation.js';
import { PARCEL_BUILDING_LIMIT, PARCEL_BUNDLE_LIMIT, SURVEY_BUNDLE_LIMIT } from './core/property-survey-bundle.js';

const template: ParcelAllocationPlan = {
  version: 1, parcelId: '', source: '', buildings: [
    { buildingId: '', modelRevision: '' }, { buildingId: '', modelRevision: '' },
  ],
  parts: [{ id: '', areaM2: 0, areaSource: '', serviceSource: '', allocationSource: '',
    excludedFromBuildingBase: false, recipients: [{ buildingId: '', weight: 1 }, { buildingId: '', weight: 1 }] }],
  postings: [], review: { confirmed: false, source: '' },
};

export function ParcelAllocationPanel({ download }: { download: (name: string, value: BlobPart, type?: string) => void }) {
  const [plan, setPlan] = useState<File>();
  const [bundles, setBundles] = useState<File[]>([]);
  const [preview, setPreview] = useState<ReturnType<typeof allocateParcelCommonArea>>();
  const [postingPlan, setPostingPlan] = useState<object>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function reset() {
    setPreview(undefined);
    setPostingPlan(undefined);
    setError('');
  }

  async function run(file: File) {
    reset();
    setBusy(true);
    try {
      if (file.size > 1024 * 1024 || bundles.length > PARCEL_BUILDING_LIMIT ||
          bundles.some(bundle => bundle.size > SURVEY_BUNDLE_LIMIT) ||
          bundles.reduce((sum, bundle) => sum + bundle.size, 0) > PARCEL_BUNDLE_LIMIT)
        throw new Error('分摊清单最多 1 MiB，单幢包最多 50 个，单包 55 MiB，合计 150 MiB。');
      const input: ParcelAllocationPlan = JSON.parse(await file.text());
      const files = await Promise.all(bundles.map(async bundle => ({ name: bundle.name, archive: new Uint8Array(await bundle.arrayBuffer()) })));
      const report = allocateParcelCommonArea(input, files);
      setPreview(report);
      setPostingPlan({ ...input, postings: [
        ...(input.postings ?? []),
        ...report.backfill.flatMap(row => row.items.filter(item => item.postedM2 === undefined).map(item => ({
          partId: item.partId, buildingId: row.buildingId, modelRevision: row.modelRevision, areaM2: null, source: '',
        }))),
      ] });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : String(issue));
    } finally {
      setBusy(false);
    }
  }

  return <details>
    <summary>宗地级共有分摊</summary>
    <p>按已复核的受益幢和整数权数试算。下载清单后逐幢核对入账，填写实际回填面积及来源，再导入对账。</p>
    <div className="area-actions">
      <button type="button" onClick={() => download('parcel-allocation-plan.json', JSON.stringify(template, null, 2))}>下载分摊清单模板</button>
      <label className="area-file">分摊清单 JSON<input type="file" accept=".json" disabled={busy} onChange={event => {
        setPlan(event.currentTarget.files?.[0]);
        reset();
      }} /></label>
      <label className="area-file">已复算的单幢报告 ZIP<input type="file" accept=".zip" multiple disabled={busy} onChange={event => {
        setBundles(Array.from(event.currentTarget.files ?? []));
        reset();
      }} /></label>
      <button type="button" disabled={!plan || !bundles.length || busy} onClick={() => { if (plan) void run(plan); }}>试算并对账</button>
      {preview && <button type="button" onClick={() =>
        download('parcel-allocation-report.json', JSON.stringify(preview, null, 2))}>下载逐幢回填及对账清单</button>}
      {postingPlan && <button type="button" onClick={() =>
        download('parcel-allocation-postings.json', JSON.stringify(postingPlan, null, 2))}>下载回填模板</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {preview && <>
      <p role="status">共有 {preview.total.sourceM2.toFixed(2)} m² · 分出 {preview.total.allocatedM2.toFixed(2)} m² ·
        守恒差 {preview.total.differenceM2.toFixed(2)} m² · 待回填 {preview.total.missingCount} 项 · 有差额 {preview.total.mismatchCount} 项</p>
      <table><thead><tr><th>物理幢</th><th>共有部位</th><th>应转入（m²）</th><th>实回填（m²）</th><th>差额（m²）</th></tr></thead>
        <tbody>{preview.backfill.flatMap(row => row.items.length ? row.items.map(item => <tr key={JSON.stringify([row.buildingId, item.partId])}>
          <td>{row.buildingId}</td><td>{item.partId}</td><td>{item.expectedM2.toFixed(2)}</td>
          <td>{item.postedM2?.toFixed(2) ?? '待回填'}</td><td>{item.differenceM2?.toFixed(2) ?? '—'}</td>
        </tr>) : <tr key={row.buildingId}><td>{row.buildingId}</td><td>无受益部位</td><td>0.00</td><td>—</td><td>—</td></tr>)}</tbody>
      </table>
    </>}
  </details>;
}
