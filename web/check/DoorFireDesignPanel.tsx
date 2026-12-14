import { useEffect, useRef, useState } from 'react';
import type { DataSource } from 'bimdown-editor';
import { evaluateDoorFireDesign, mergeDoorFireReviews, validateDoorFireRule, type DoorFireReview, type DoorFireReviews, type DoorFireRule } from './core/door-fire-check.js';
import { findDoorFireProjectReview, readDoorFireProjectReviews, saveDoorFireProjectReviews } from './core/door-fire-review-store.js';
import { createDoorFireReplay } from './core/door-fire-replay.js';
import { captureDoorFireProjectText, diagnoseDoorFireProjectText } from './core/door-fire-preflight.js';
import { objectId, type ObjectRef } from './core/model-catalog.js';
import { DoorFireReviewEditor } from './DoorFireReviewEditor.js';
import { DoorFireReplayPanel } from './DoorFireReplayPanel.js';

type Report = Awaited<ReturnType<typeof evaluateDoorFireDesign>>;
type ResultStatus = Report['rows'][number]['status'];
type ReviewInput = File | DoorFireReviews;
type ReviewSession = { source: DataSource; revision: number; rule: File; frozen: DoorFireRule;
  snapshot: Awaited<ReturnType<typeof diagnoseDoorFireProjectText>>; packet: DoorFireReviews;
  storageRaw: string | null; persisted?: DoorFireReviews; archivedCount: number;
  merge?: Omit<Awaited<ReturnType<typeof mergeDoorFireReviews>>, 'packet'> };
type Run = { source: DataSource; revision: number; rule: File; review: ReviewInput } & (
  { status: 'running' } | { status: 'error'; message: string } |
  { status: 'complete'; report: Report; capture: Awaited<ReturnType<typeof captureDoorFireProjectText>>; reviews: DoorFireReviews }
);

const PAGE_SIZE = 20;
const labels: Record<ResultStatus, string> = { pass: '通过', fail: '不通过', indeterminate: '无法判断', 'not-applicable': '不适用' };
const reasons: Readonly<Record<string, string>> = {
  'reviewed-design-comparison': '按已复核设计配置比较',
  'reviewed-exclusion': '已复核排除',
  'rule-review-required': '冻结规则待审核',
  'review-version-mismatch': '复核包的模型指纹或规则版本与当前输入不一致',
  'applicability-review-missing': '缺少该门的适用性复核',
  'invalid-project-evidence': '工程证据过期、无效或观测重复',
  'rating-review-missing': '缺少耐火等级复核值或来源',
  'rating-basis-mismatch': '耐火等级依据与规则不一致',
  'self-closing-review-missing': '缺少自闭配置复核值或来源',
  'observation-conflict-unresolved': '原始观测与复核采用值存在冲突，缺少采用依据',
  'rating-designation-unclassified': '此等级未在规则中明确归类',
  'duplicate-door': '同层门编号重复',
  'door-not-in-model': '复核对象不在当前门目录内',
  'door-id-missing': '门表存在缺少 ID 的记录',
  'no-doors': '当前项目缺少可核查的门',
};

async function readJson<T>(file: File, label: string): Promise<T> {
  try {
    return JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${label}无法读取，请选择有效的 JSON 文件。`);
  }
}

export function DoorFireDesignPanel({ source, revision, enabled, levels, locate, saveReport }: {
  source: DataSource;
  revision: number;
  enabled: boolean;
  levels: readonly { id: string; name: string }[];
  locate: (object: ObjectRef) => void;
  saveReport: (report: unknown, fileName: string) => void;
}) {
  const [rule, setRule] = useState<File>();
  const [review, setReview] = useState<File>();
  const [run, setRun] = useState<Run>();
  const [session, setSession] = useState<ReviewSession>();
  const [dirty, setDirty] = useState(false);
  const [storageWrite, setStorageWrite] = useState<{ source: DataSource; packet: DoorFireReviews; error?: string }>();
  const [opening, setOpening] = useState<{ source: DataSource; revision: number; rule: File; error?: string }>();
  const openSequence = useRef(0);
  const [filter, setFilter] = useState<ResultStatus | 'all'>('all');
  const [page, setPage] = useState(0);
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current++; }, [source, revision, rule, review]);

  useEffect(() => () => { openSequence.current++; }, [source, revision, rule]);

  const activeSession = enabled && session?.source === source && session.revision === revision && session.rule === rule ? session : undefined;
  const previousSession = session?.source === source && !activeSession ? session : undefined;
  const openState = opening?.source === source && opening.revision === revision && opening.rule === rule ? opening : undefined;
  const importing = !!openState && !openState.error;
  const write = storageWrite?.source === source && storageWrite.packet === activeSession?.packet ? storageWrite : undefined;
  const saving = !!write && !write.error;
  const current = enabled && run?.source === source && run.revision === revision && run.rule === rule &&
    (run.review === review || run.review === activeSession?.packet) ? run : undefined;
  const report = current?.status === 'complete' ? current.report : undefined;
  const rows = report?.rows.filter(row => filter === 'all' || row.status === filter) ?? [];
  const levelNames = new Map(levels.map(level => [level.id, level.name]));

  async function startReview(file?: File) {
    if (!enabled || !rule || (activeSession && dirty)) return;
    const request = ++openSequence.current;
    const tag = { source, revision, rule };
    setOpening(tag);
    try {
      const frozen = await validateDoorFireRule(await readJson<DoorFireRule>(rule, '冻结规则'));
      if (!frozen.reviewed) throw new Error('逐门复核须使用已经审核的冻结规则。');
      const snapshot = await diagnoseDoorFireProjectText(path => source.fetchText(path));
      let baseline = activeSession;
      if (!baseline) {
        const { raw, store } = await readDoorFireProjectReviews(source);
        const empty = { modelVersion: snapshot.modelVersion, ruleVersion: frozen.version, reviews: [] };
        const persisted = findDoorFireProjectReview(store, snapshot.modelVersion, frozen.version);
        if (persisted && (await mergeDoorFireReviews(empty, persisted, snapshot)).unbound.length)
          throw new Error('项目复核包包含无法唯一定位的门，请先检查已存文件。');
        baseline = { ...tag, frozen, snapshot, packet: persisted ?? empty, storageRaw: raw, persisted,
          archivedCount: store.packets.length - Number(!!persisted) };
      }
      const imported = file ? await mergeDoorFireReviews(baseline.packet, await readJson<DoorFireReviews>(file, '逐门复核包'), snapshot) : undefined;
      if (openSequence.current !== request) return;
      if (imported) {
        const { packet, ...merge } = imported;
        setSession({ ...baseline, packet, merge });
      } else setSession(baseline);
      setDirty(false);
      setOpening(undefined);
    } catch (error) {
      if (openSequence.current === request)
        setOpening({ ...tag, error: error instanceof Error ? error.message : '无法读取当前门目录。' });
    }
  }

  function saveReview(entry: DoorFireReview) {
    setSession(previous => {
      if (!previous || previous.source !== source || previous.revision !== revision || previous.rule !== rule) return previous;
      const key = objectId(entry.object);
      const reviews = previous.packet.reviews.filter(item => objectId(item.object) !== key);
      return { ...previous, packet: { ...previous.packet, reviews: [...reviews, entry] } };
    });
  }

  async function persistReview() {
    if (!activeSession || dirty || saving || importing) return;
    const { packet, storageRaw } = activeSession;
    const request = { source, packet };
    setStorageWrite(request);
    try {
      const next = await saveDoorFireProjectReviews(source, packet, storageRaw);
      setSession(previous => previous === activeSession ? { ...previous, storageRaw: next, persisted: packet } : previous);
      setStorageWrite(previous => previous === request ? undefined : previous);
    } catch (error) {
      setStorageWrite(previous => previous === request ? { ...request,
        error: error instanceof Error ? error.message : '无法保存项目复核。' } : previous);
    }
  }

  async function execute(input: ReviewInput | undefined) {
    if (!enabled || !rule || !input) return;
    const request = ++sequence.current;
    const tag = { source, revision, rule, review: input };
    setRun({ ...tag, status: 'running' });
    setFilter('all');
    setPage(0);
    try {
      const [frozen, reviews] = await Promise.all([
        readJson<DoorFireRule>(rule, '冻结规则'), input instanceof File ? readJson<DoorFireReviews>(input, '逐门复核包') : input,
      ]);
      const capture = await captureDoorFireProjectText(path => source.fetchText(path));
      const report = await evaluateDoorFireDesign(frozen, reviews, capture.preflight);
      if (sequence.current === request) setRun({ ...tag, status: 'complete', report, capture, reviews });
    } catch (error) {
      if (sequence.current === request) setRun({ ...tag, status: 'error',
        message: error instanceof Error ? error.message : '无法执行 GG-12 核查。' });
    }
  }

  return <details>
    <summary>GG-12 设计配置核查</summary>
    <DoorFireReplayPanel
      capture={current?.status === 'complete' ? () => createDoorFireReplay(current.capture, current.reviews, current.report) : undefined}
      saveReport={saveReport} />
    <p>载入已审核规则，可在本页逐门复核，也可使用已有复核包。</p>
    <label className="model-check-file-picker">
      <span>选择冻结规则 JSON</span><small>{rule?.name ?? '未载入'}</small>
      <input type="file" accept=".json" disabled={saving} aria-label="选择冻结规则 JSON" onChange={event => {
        setRule(event.currentTarget.files?.[0]);
        event.currentTarget.value = '';
      }} />
    </label>
    <label className="model-check-file-picker">
      <span>选择逐门复核包 JSON</span><small>{review?.name ?? '未载入'}</small>
      <input type="file" accept=".json" disabled={importing} aria-label="选择逐门复核包 JSON" onChange={event => {
        setReview(event.currentTarget.files?.[0]);
        event.currentTarget.value = '';
      }} />
    </label>
    <details>
      <summary>在本页逐门复核</summary>
      {!activeSession && <>
        {previousSession && <p role="status">工程快照或规则已变更。请按当前项目重新复核。</p>}
        {!!previousSession?.packet.reviews.length && <button type="button" onClick={() => saveReport(previousSession.packet,
          'door-fire-reviews-previous.json')}>下载上一版复核包</button>}
        <button type="button" disabled={!enabled || !rule || importing} onClick={() => void startReview()}>开始逐门复核</button>
      </>}
      <button type="button" disabled={!enabled || !rule || !review || importing || saving || (!!activeSession && dirty)}
        onClick={() => void startReview(review)}>{activeSession ? '合并已选复核包' : '载入已选复核包续审'}</button>
      {importing && <p role="status">正在核对项目和复核包…</p>}
      {openState?.error && <p role="alert">{openState.error}</p>}
      {activeSession && dirty && <small>保存或撤销当前门的修改后可合并。</small>}
      {activeSession?.merge && <div role="status">
        <p>新增 {activeSession.merge.added} 条 · 相同 {activeSession.merge.unchanged} 条 · 冲突 {activeSession.merge.conflicts.length} 条 · 未定位 {activeSession.merge.unbound.length} 条</p>
        {!!activeSession.merge.conflicts.length && <small>保留本页记录 · {
          activeSession.merge.conflicts.map(object => `${object.scope}/${object.id}`).join('、')}</small>}
        {!!activeSession.merge.unbound.length && <small>未载入 · {
          activeSession.merge.unbound.map(object => `${object.scope}/${object.id}`).join('、')}</small>}
      </div>}
      {activeSession && <>
        <DoorFireReviewEditor key={activeSession.snapshot.modelVersion + activeSession.frozen.version}
          findings={activeSession.snapshot.results} rule={activeSession.frozen} packet={activeSession.packet}
          levels={levels} locate={locate} save={saveReview} onDirtyChange={setDirty} disabled={importing || saving} />
        <p role="status">已保存 {activeSession.packet.reviews.length} 扇门的复核。本页记录可下载留存。</p>
        {activeSession.archivedCount > 0 && <small>项目另有 {activeSession.archivedCount} 份其他版本复核包。</small>}
        {activeSession.persisted === activeSession.packet && <p role="status">本版复核已存入项目。ZIP 项目请导出新的项目 ZIP。</p>}
        {write?.error && <p role="alert">{write.error}</p>}
        <button type="button" disabled={!activeSession.packet.reviews.length || dirty || importing || saving ||
          activeSession.persisted === activeSession.packet} onClick={() => void persistReview()}>
          {saving ? '正在保存项目复核…' : '保存复核到项目'}
        </button>
        <button type="button" disabled={!activeSession.packet.reviews.length}
          onClick={() => saveReport(activeSession.packet, 'door-fire-reviews.json')}>下载本页复核包</button>
        <button type="button" disabled={!activeSession.packet.reviews.length || current?.status === 'running'}
          onClick={() => void execute(activeSession.packet)}>运行本页复核</button>
      </>}
    </details>
    <button type="button" disabled={!enabled || !rule || !review || current?.status === 'running'} onClick={() => void execute(review)}>
      {current?.status === 'running' ? '正在核查…' : '运行 GG-12 核查'}
    </button>
    {run && !current && enabled && <p role="status">项目或输入已更新，请重新运行核查。</p>}
    {current?.status === 'error' && <p role="alert">{current.message}</p>}
    {report && <>
      <p role="status">{Object.entries(labels).map(([status, label]) =>
        `${label} ${report.rows.filter(row => row.status === status).length}`).join(' · ')}</p>
      <small>复核来源 · {current?.review instanceof File ? current.review.name : '本页逐门复核'}</small>
      <small>{report.rule.criteria.source.document} · {report.rule.criteria.source.edition} · {report.rule.criteria.source.locator}
        {report.rule.reviewer && ` · 审核人 ${report.rule.reviewer}`}</small>
      <label>结果 <select value={filter} onChange={event => {
        setFilter(event.target.value as ResultStatus | 'all');
        setPage(0);
      }}>
        <option value="all">全部结果</option>
        {Object.entries(labels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
      </select></label>
      {!rows.length && <p>没有此状态的结果。</p>}
      <ul className="model-check-list">{rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((row, index) => {
        const { object, review } = row;
        const unknownDoor = row.reason === 'door-not-in-model';
        return <li key={JSON.stringify([object, page, index])} className={row.status === 'fail' ? 'model-check-fail' : undefined}>
          <strong>{object ? `${levelNames.get(object.scope) ?? object.scope} · ${object.id}` : '项目门表'} · {labels[row.status]}</strong>
          <small>{Object.hasOwn(reasons, row.reason) ? reasons[row.reason] : row.reason}</small>
          {review && <small>适用性依据 · {review.applicabilitySource}</small>}
          {'checks' in row && <small>耐火等级 {labels[row.checks.rating]} · 自闭配置 {
            row.checks.selfClosing === 'not-required' ? '规则未要求' : labels[row.checks.selfClosing]}</small>}
          {object && !unknownDoor && levelNames.has(object.scope) && <button type="button" onClick={() => locate(object)}>定位核查门</button>}
        </li>;
      })}</ul>
      {rows.length > PAGE_SIZE && <div className="model-check-summary">
        <button type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)}>上一页</button>
        <span>第 {page + 1} / {Math.ceil(rows.length / PAGE_SIZE)} 页</span>
        <button type="button" disabled={(page + 1) * PAGE_SIZE >= rows.length} onClick={() => setPage(value => value + 1)}>下一页</button>
      </div>}
      <button type="button" onClick={() => saveReport(report, 'door-fire-report.json')}>下载 GG-12 核查报告</button>
    </>}
  </details>;
}
