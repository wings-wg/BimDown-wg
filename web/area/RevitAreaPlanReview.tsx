import { useState } from 'react';
import type { PropertyModelEvidence } from './core/property-model-evidence.js';
import type { RevitGrossAreaSelection } from './core/revit-area-plans.js';

const formatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
const squareMetres = (area: number | null) => area === null ? '缺失' : `${formatter.format(area)} m²`;

export function RevitAreaPlanReview({ evidence, busy, onUse }: {
  evidence: PropertyModelEvidence; busy: boolean;
  onUse: (selection: RevitGrossAreaSelection, source: string) => void;
}) {
  const [scheme, setScheme] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [source, setSource] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const inventory = evidence.revitAreaPlans;
  if (inventory.status === 'unavailable') return <p>{inventory.message}</p>;
  if (!inventory.areas.length) return <p>本次导出没有 Revit 面积方案对象。</p>;
  const schemes = new Map(inventory.areas.filter(area => area.schemeId).map(area =>
    [area.schemeId!, { name: area.schemeName ?? area.schemeId!, gross: area.grossScheme }]));
  const activeScheme = scheme || (schemes.size === 1 ? schemes.keys().next().value ?? '' : '');
  const rows = inventory.areas.filter(area => area.schemeId === (activeScheme || null));
  const keyOf = (row: typeof rows[number]) => JSON.stringify([row.levelId, row.id]);
  const areas = rows.flatMap(row => row.levelId && selected.includes(keyOf(row)) ? [{ levelId: row.levelId, id: row.id }] : []);
  const levels = new Map(evidence.levels.map(level => [level.id, level.name]));

  return <details>
    <summary>Revit 面积方案与幢总量</summary>
    <label>面积方案<select value={activeScheme} onChange={event => {
      setScheme(event.target.value);
      setSelected([]);
      setConfirmed(false);
    }}>
      <option value="">选择方案</option>
      {[...schemes].map(([id, item]) => <option key={id} value={id}>{item.name}{item.gross ? ' · 总建筑面积' : ''}</option>)}
    </select></label>
    {!!rows.length && <ul className="area-room-preview">{rows.map(row => {
      const key = keyOf(row);
      const selectable = row.grossScheme && row.levelId !== null && levels.has(row.levelId) &&
        row.modelAreaM2 !== null && row.polygonAreaM2 !== null && row.sampling === 'linear' && !row.diagnostics.length;
      return <li key={key}>
        <label className="area-review"><input type="checkbox" checked={selected.includes(key)} disabled={busy || !selectable}
          onChange={event => {
            setSelected(event.target.checked ? [...selected, key] : selected.filter(id => id !== key));
            setConfirmed(false);
          }} />{row.levelId ? levels.get(row.levelId) ?? row.levelId : '缺楼层绑定'} ·
          {' '}{[row.number, row.name].filter(Boolean).join(' · ') || row.id}
        </label>
        <small>Revit {squareMetres(row.modelAreaM2)} · 轮廓 {squareMetres(row.polygonAreaM2)}
          {row.sampling === 'revit-curve-tessellation' && ' · 曲线离散'}
          {row.diagnostics.length > 0 && ` · ${row.diagnostics.join(' / ')}`}
        </small>
      </li>;
    })}</ul>}
    {schemes.get(activeScheme)?.gross && <>
      <label>幢外围和自然层范围复核依据<input value={source} disabled={busy} onChange={event => {
        setSource(event.target.value);
        setConfirmed(false);
      }} /></label>
      <label className="area-review"><input type="checkbox" checked={confirmed} disabled={!areas.length || !source.trim() || busy}
        onChange={event => setConfirmed(event.target.checked)} />已确认所选面积对象覆盖本幢的测算范围</label>
      <button type="button" disabled={busy || !confirmed || !source.trim() || !areas.length}
        onClick={() => onUse({ schemeId: activeScheme, areas }, source.trim())}>核对并带入专项草稿</button>
    </>}
    <small>{inventory.path}</small>
  </details>;
}
