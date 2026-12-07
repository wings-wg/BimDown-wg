import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import { previewPropertyMeasurementImport, propertyMeasurementHeaders, PROPERTY_MEASUREMENT_IMPORT_LIMIT } from './core/property-measurement-import.js';

const labels = { new: '新增', unchanged: '已登记', blocked: '待核' };

export function PropertyMeasurementImport({ draft, scope, busy, onDraft, download }: {
  draft: string; scope?: { parcelId: string; id: string; modelRevision: string }; busy: boolean;
  onDraft: (value: string) => void; download: (name: string, value: string, type?: string) => void;
}) {
  const ds = useDataSource();
  const [table, setTable] = useState('');
  const [preview, setPreview] = useState<{
    draft: string; table: string; ds: typeof ds; result: ReturnType<typeof previewPropertyMeasurementImport>;
  }>();
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const latest = useRef({ draft, ds });
  latest.current = { draft, ds };
  const result = preview?.draft === draft && preview.table === table && preview.ds === ds ? preview.result : undefined;
  const disabled = busy || working;

  useEffect(() => {
    setTable('');
    setPreview(undefined);
    setMessage('');
  }, [ds]);

  async function run(action: () => Promise<void>) {
    setWorking(true);
    setMessage('');
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setWorking(false); }
  }

  async function inspect(apply = false) {
    setPreview(undefined);
    const raw = await ds.fetchText('project_metadata.json');
    if (latest.current.draft !== draft || latest.current.ds !== ds) return;
    const metadata = raw ? JSON.parse(raw) : null;
    const checked = previewPropertyMeasurementImport(draft, table, metadata?.engineering_revision);
    if (apply && checked.status === 'ready') {
      onDraft(JSON.stringify(checked.draft, null, 2));
      setPreview(undefined);
      setMessage(`已带入 ${checked.rows.filter(row => row.status === 'new').length} 条记录，请检查复算条件并重新复核。`);
    } else setPreview({ draft, table, ds, result: checked });
  }

  return <details>
    <summary>批量导入权属与量测分项</summary>
    <p>先在专项草稿填写宗地编号和物理幢号，再按模板粘贴工作表或读取 TSV。每条记录填写来源。</p>
    {scope?.parcelId && scope.id && <p>宗地 {scope.parcelId} · 物理幢 {scope.id} · 模型版本 {scope.modelRevision}</p>}
    <div className="area-actions">
      <button type="button" onClick={() => {
        const header = propertyMeasurementHeaders.join('\t');
        download('property-measurement-template.tsv', `\uFEFF${header}\r\n`, 'text/tab-separated-values;charset=utf-8');
      }}>下载导入模板</button>
      <label className="area-file">读取 TSV<input type="file" accept=".tsv,.txt" disabled={disabled} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void run(async () => {
          if (file.size > PROPERTY_MEASUREMENT_IMPORT_LIMIT) throw new Error('导入表不能超过 512 KiB。');
          const value = await file.text();
          if (latest.current.ds === ds) {
            setTable(value);
            setPreview(undefined);
          }
        });
      }} /></label>
    </div>
    <label>粘贴带表头的记录<textarea rows={5} value={table} disabled={disabled} onChange={event => {
      setTable(event.target.value);
      setPreview(undefined);
      setMessage('');
    }} /></label>
    <div className="area-actions">
      <button type="button" disabled={disabled || !draft.trim() || !table.trim()} onClick={() => void run(() => inspect())}>预览导入</button>
      {result?.status === 'ready' && <button type="button" disabled={disabled} onClick={() => void run(() => inspect(true))}>带入专项草稿</button>}
      {result && <button type="button" onClick={() => {
        const { status, rows } = result;
        download('property-measurement-preview.json', JSON.stringify({ status, rows,
          ...('diagnostic' in result && { diagnostic: result.diagnostic }) }, null, 2));
      }}>下载逐行核对记录</button>}
    </div>
    {message && <p role="status">{message}</p>}
    {result?.status === 'blocked' && <p role="alert">{result.diagnostic}</p>}
    {result?.status === 'unchanged' && <p>这些记录已登记。</p>}
    {!!result?.rows.length && <>
      <p>新增 {result.rows.filter(row => row.status === 'new').length} 条 · 待核 {result.rows.filter(row => row.status === 'blocked').length} 条</p>
      <table><thead><tr><th>行</th><th>类别</th><th>分项 / 单元</th><th>面积（m²）</th><th>状态</th></tr></thead>
        <tbody>{result.rows.slice(0, 30).map(row => <tr key={row.line}><td>{row.line}</td><td>{row.category}</td>
          <td>{[row.partId, row.unitId, row.entranceId].filter(Boolean).join(' · ')}<small>{row.source}</small></td><td>{row.area}</td>
          <td>{labels[row.status]}{row.message && <small>{row.message}</small>}</td></tr>)}</tbody>
      </table>
      {result.rows.length > 30 && <p>此处显示前 30 行，逐行核对记录包含全部结果。</p>}
    </>}
  </details>;
}
