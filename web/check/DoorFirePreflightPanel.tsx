import { useEffect, useRef, useState } from 'react';
import type { DataSource } from 'bimdown-editor';
import { diagnoseDoorFireProjectText } from './core/door-fire-preflight.js';
import type { ObjectRef } from './core/model-catalog.js';

type Report = Awaited<ReturnType<typeof diagnoseDoorFireProjectText>>;
type Scan = { source: DataSource; revision: number } & (
  { status: 'reading' } | { status: 'error'; message: string } | { status: 'complete'; report: Report }
);

const PAGE_SIZE = 20;
const stateLabels = {
  'missing-data': '缺少证据',
  'semantic-mismatch': '输入项需复核',
  'stale-version': '工程证据过期',
  'applicability-unconfirmed': '待复核适用性',
} as const;
const actions = {
  'fireRating-missing': '补充耐火等级观测',
  'fireRating-conflict': '核对耐火等级的实例值和类型值',
  'selfClosing-missing': '补充自闭配置观测',
  'selfClosing-conflict': '核对自闭配置的实例值和类型值',
  'door-space-unbound': '核对门侧房间或 IFC 空间边界',
  'door-use-review-required': '复核项目阶段、空间用途及本条适用性',
} as const;
const label = <T extends Record<string, string>>(labels: T, key: string, fallback: string): string =>
  Object.hasOwn(labels, key) ? labels[key as keyof T] : fallback;

function showParameter(parameter?: { status?: string; value?: unknown } | null) {
  if (parameter?.status === 'invalid') return '无效';
  if (parameter?.status !== 'observed') return '缺项';
  if (typeof parameter.value === 'boolean') return parameter.value ? '是' : '否';
  return typeof parameter.value === 'string' && parameter.value.trim() ? parameter.value : '无效';
}

export function DoorFirePreflightPanel({ source, revision, enabled, levels, locate, saveReport }: {
  source: DataSource;
  revision: number;
  enabled: boolean;
  levels: readonly { id: string; name: string }[];
  locate: (object: ObjectRef) => void;
  saveReport: (report: Report, fileName: string) => void;
}) {
  const [scan, setScan] = useState<Scan>();
  const [scope, setScope] = useState('');
  const [page, setPage] = useState(0);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, [source, revision]);

  const current = scan?.source === source && scan.revision === revision && enabled ? scan : undefined;
  const report = current?.status === 'complete' ? current.report : undefined;
  const levelNames = new Map(levels.map(level => [level.id, level.name]));
  const scopes = report ? [...new Set(report.results.flatMap(row => row.object ? [row.object.scope] : []))] : [];
  const rows = report?.results.filter(row => !scope || row.object?.scope === scope) ?? [];

  async function run() {
    const id = ++request.current;
    setScan({ source, revision, status: 'reading' });
    setScope('');
    setPage(0);
    try {
      const report = await diagnoseDoorFireProjectText(path => source.fetchText(path));
      if (request.current === id) setScan({ source, revision, status: 'complete', report });
    } catch (error) {
      if (request.current === id) setScan({ source, revision, status: 'error',
        message: error instanceof Error ? error.message : '无法读取防火门证据。' });
    }
  }

  return <details>
    <summary>GG-12 防火门证据预检</summary>
    <p>查看耐火等级、自闭配置及相邻空间的原始观测，供逐门适用性复核。</p>
    <button type="button" disabled={!enabled || current?.status === 'reading'} onClick={() => void run()}>
      {current?.status === 'reading' ? '正在预检…' : '运行防火门预检'}
    </button>
    {scan && !current && enabled && <p role="status">项目数据已更新，请重新预检。</p>}
    {current?.status === 'error' && <p role="alert">{current.message}</p>}
    {report && <>
      <p role="status">{report.results.filter(row => row.object).length} 扇门，{report.results.length} 项诊断。</p>
      {scopes.length > 0 && <label>楼层 <select value={scope} onChange={event => {
        setScope(event.target.value);
        setPage(0);
      }}>
        <option value="">全部楼层</option>
        {scopes.map(id => <option key={id} value={id}>{levelNames.get(id) ?? id}</option>)}
      </select></label>}
      <ul className="model-check-list">{rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(row => {
        const { object, observation } = row;
        const facts = observation?.evidence.modelFacts;
        const fire = facts?.doorFireProtection;
        const relation = facts?.doorRoomRelation;
        return <li key={JSON.stringify(object ?? row.blockers[0]?.file)}>
          <strong>{object ? `${levelNames.get(object.scope) ?? object.scope} · ${object.id}` : '项目门表'}</strong>
          <small>{label(stateLabels, row.state, row.state)} · {row.reason}</small>
          {fire?.fireRating && <small>耐火等级 · 实例 {showParameter(fire.fireRating.instance)} · 类型 {showParameter(fire.fireRating.type)}
            {fire.fireRating.source && ` · ${fire.fireRating.source}`}</small>}
          {fire?.selfClosing && <small>自闭配置 · 实例 {showParameter(fire.selfClosing.instance)} · 类型 {showParameter(fire.selfClosing.type)}
            {fire.selfClosing.source && ` · ${fire.selfClosing.source}`}</small>}
          {typeof relation?.source === 'string' && <small>相邻空间来源 · {relation.source}</small>}
          {observation && <small>engineering_evidence.json · observations[{observation.index}]</small>}
          {row.blockers.map(blocker => <small key={blocker.code}>
            {label(actions, blocker.code, blocker.file ?? blocker.code)}
            {!!blocker.fields?.length && ` · ${blocker.fields.join('、')}`}
          </small>)}
          {object && levelNames.has(object.scope) && <button type="button" onClick={() => locate(object)}>定位门</button>}
        </li>;
      })}</ul>
      {rows.length > PAGE_SIZE && <div className="model-check-summary">
        <button type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)}>上一页</button>
        <span>第 {page + 1} / {Math.ceil(rows.length / PAGE_SIZE)} 页</span>
        <button type="button" disabled={(page + 1) * PAGE_SIZE >= rows.length} onClick={() => setPage(value => value + 1)}>下一页</button>
      </div>}
      <button type="button" onClick={() => saveReport(report, 'door-fire-preflight.json')}>下载完整预检报告</button>
    </>}
  </details>;
}
