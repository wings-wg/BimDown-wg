import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import { parseSurveyAttachments, SURVEY_ATTACHMENTS_PATH, SURVEY_ATTACHMENT_LIMIT, surveyAttachmentKinds,
  type SurveyAttachmentKind, type SurveyAttachmentRegister } from './core/property-survey-attachments.js';

export async function surveyAttachmentDigest(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, value => value.toString(16).padStart(2, '0')).join('');
}

export function PropertySurveyAttachments({ buildingId }: { buildingId?: string }) {
  const ds = useDataSource();
  const [register, setRegister] = useState<SurveyAttachmentRegister>();
  const [revision, setRevision] = useState('');
  const [manualBuilding, setManualBuilding] = useState('');
  const [source, setSource] = useState('');
  const [kind, setKind] = useState<SurveyAttachmentKind>('parcel');
  const [file, setFile] = useState<File>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const currentSource = useRef(ds);
  currentSource.current = ds;

  useEffect(() => {
    let sequence = 0;
    setRegister(undefined);
    setRevision('');
    setManualBuilding('');
    setSource('');
    setFile(undefined);
    setError('');
    setBusy(false);
    async function load() {
      const id = ++sequence;
      setLoading(true);
      setLoadError('');
      try {
        const [raw, metadata] = await Promise.all([ds.fetchText(SURVEY_ATTACHMENTS_PATH), ds.fetchText('project_metadata.json')]);
        if (id !== sequence) return;
        const modelRevision: unknown = metadata ? JSON.parse(metadata)?.engineering_revision : undefined;
        setRevision(typeof modelRevision === 'string' ? modelRevision : '');
        setRegister(raw == null ? undefined : parseSurveyAttachments(raw));
      } catch {
        if (id === sequence) setLoadError('无法读取调查附件目录或模型版本，请核对项目文件。');
      } finally {
        if (id === sequence) setLoading(false);
      }
    }
    void load();
    const stop = ds.watchChanges(path => {
      if (path === SURVEY_ATTACHMENTS_PATH || path === 'project_metadata.json') void load();
    });
    return () => { sequence++; stop(); };
  }, [ds]);

  const scope = buildingId || (register?.items.length ? register.buildingId : manualBuilding.trim());
  const stale = !!register?.items.length && (register.modelRevision !== revision || register.buildingId !== scope);

  async function save(update: (current: SurveyAttachmentRegister | undefined) => Promise<SurveyAttachmentRegister>) {
    setBusy(true);
    setError('');
    try {
      const raw = await ds.fetchText(SURVEY_ATTACHMENTS_PATH);
      const current = raw == null ? undefined : parseSurveyAttachments(raw);
      const next = await update(current);
      if (await ds.fetchText(SURVEY_ATTACHMENTS_PATH) !== raw) throw new Error('附件目录已变化，请刷新后重试。');
      if (ds !== currentSource.current) return;
      await ds.saveFile(SURVEY_ATTACHMENTS_PATH, JSON.stringify(next, null, 2) + '\n');
      if (ds === currentSource.current) {
        setRegister(next);
        setFile(undefined);
      }
    } catch (error) {
      if (ds === currentSource.current) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (ds === currentSource.current) setBusy(false);
    }
  }

  function add(selected: File) {
    return save(async current => {
      const extension = selected.name.match(/\.(pdf|png|jpe?g|webp|dxf)$/i)?.[1]?.toLowerCase();
      if (!scope || !revision || !source.trim() || !extension || selected.size < 1 ||
        selected.size > SURVEY_ATTACHMENT_LIMIT || !ds.saveBinary) {
        throw new Error('请填写物理幢和附件来源，并选择有效的 PDF、PNG、JPG、WebP 或 DXF。');
      }
      if (current?.items.length && (current.modelRevision !== revision || current.buildingId !== scope))
        throw new Error('现有登记属于其他物理幢或模型版本。');
      const metadata = await ds.fetchText('project_metadata.json');
      if (!metadata || JSON.parse(metadata)?.engineering_revision !== revision)
        throw new Error('模型版本已变更，请重新加载后登记。');
      const bytes = await selected.arrayBuffer();
      const item = { kind, name: selected.name, source: source.trim(), path: `survey_attachments/${crypto.randomUUID()}.${extension}`,
        size: bytes.byteLength, sha256: await surveyAttachmentDigest(bytes) };
      const next: SurveyAttachmentRegister = { version: 1, buildingId: scope, modelRevision: revision,
        items: [...(current?.items ?? []), item] };
      parseSurveyAttachments(JSON.stringify(next));
      await ds.saveBinary(item.path, bytes);
      return next;
    });
  }

  return <details>
    <summary>调查与图件附件</summary>
    {loadError && <p role="alert">{loadError}</p>}
    {stale && <p role="alert">登记的物理幢或模型版本已变化。移除旧登记后可重新登记当前资料。</p>}
    {!loading && !revision && <p>项目缺少模型版本，请读取新版 BIMDown 导出。</p>}
    {!ds.saveBinary && <p>请从本地项目文件夹或压缩包打开项目后登记附件。</p>}
    <fieldset disabled={loading || busy || !!loadError || !revision || !ds.saveBinary || stale}>
      <legend>登记附件</legend>
      {buildingId || register?.items.length ? <p>物理幢 {scope}</p> : <label>物理幢
        <input value={manualBuilding} onChange={event => setManualBuilding(event.target.value)} />
      </label>}
      <label>附件类别 <select value={kind} onChange={event => setKind(event.target.value as SurveyAttachmentKind)}>
        {Object.entries(surveyAttachmentKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>来源或图号 <input value={source} onChange={event => setSource(event.target.value)} /></label>
      <label className="area-file">选择附件 <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.dxf" onChange={event => {
        setFile(event.currentTarget.files?.[0]);
        event.currentTarget.value = '';
      }} /></label>
      {file && <span>{file.name}</span>}
      <button type="button" disabled={!file || !scope || !source.trim()} onClick={() => { if (file) void add(file); }}>保存附件登记</button>
    </fieldset>
    {!!register?.items.length && <ul>
      {register.items.map(item => <li key={item.path}>{surveyAttachmentKinds[item.kind]} · {item.name} · {item.source}{' '}
        <button type="button" disabled={loading || busy || !!loadError} onClick={() => void save(async current => {
          if (!current) throw new Error('附件目录已不存在。');
          return { ...current, items: current.items.filter(row => row.path !== item.path) };
        })}>移除登记</button>
      </li>)}
    </ul>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
