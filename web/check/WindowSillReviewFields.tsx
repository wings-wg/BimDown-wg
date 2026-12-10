import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { readCheckLevels } from './check-room-model.js';
import type { ConditionalRequirementRule } from './conditional-requirement.js';
import { readScopedObjectRows, type ScopedObjectRow } from './tool-evidence.js';
import { sillBases, windowKinds, windowReviewFingerprint, windowSillBasis } from './window-sill-protection.js';
import { blankWindowSillReview, getWindowSillReview, readWindowSillReviewEvidence, saveWindowSillReview,
  triggersWindowGuard, windowSillCandidate, type WindowSillReview } from './window-sill-review.js';

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function WindowSillReviewFields({ levelData, currentLevel, rules, busy, locate, onSaved }: {
  levelData?: Awaited<ReturnType<typeof readCheckLevels>>;
  currentLevel: string;
  rules: ConditionalRequirementRule[];
  busy: boolean;
  locate: (object: ScopedObjectRow['object']) => void;
  onSaved: () => void;
}) {
  const ds = useDataSource();
  const [floor, setFloor] = useState<string>();
  const [selected, setSelected] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [snapshot, setSnapshot] = useState<{
    inventory: Awaited<ReturnType<typeof readScopedObjectRows>>;
    evidence: Awaited<ReturnType<typeof readWindowSillReviewEvidence>>;
  }>();
  const [review, setReview] = useState<ReturnType<typeof getWindowSillReview>>();
  const [draft, setDraft] = useState(blankWindowSillReview);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController>(undefined);
  const level = levelData?.levels.find(entry => entry.id === (floor ?? currentLevel));
  const rule = rules.find(item => item.id === ruleId) ?? rules[0];
  const window = snapshot?.inventory.objects.get(selected);
  const candidate = snapshot && window && draft.kind && level?.id === window.object.scope && !snapshot.inventory.ambiguous.has(selected)
    ? windowSillCandidate(snapshot.evidence, window, draft.kind) : undefined;

  useEffect(() => {
    const load = new AbortController();
    request.current = load;
    setSnapshot(undefined);
    setError('');
    setNotice('');
    if (levelData && level) void Promise.all([readScopedObjectRows(ds, [level], ['window']),
      readWindowSillReviewEvidence(ds, levelData.raw[0])]).then(async ([inventory, evidence]) => {
      const path = `${level.id}/window.csv`;
      if (inventory.sources[0]?.text === null && (await ds.listFiles?.())?.includes(path)) throw new Error(`无法读取 ${path}。`);
      if (!load.signal.aborted) setSnapshot({ inventory, evidence });
    }).catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, levelData, level, reload]);

  useEffect(() => {
    let active = true;
    setReview(undefined);
    setDraft(blankWindowSillReview);
    setDirty(false);
    if (snapshot && level && window?.object.scope === level.id && !snapshot.inventory.ambiguous.has(selected)) {
      void windowReviewFingerprint(level, window.row).then(digest => {
        if (!active) return;
        const existing = getWindowSillReview(snapshot.evidence, window, rule, digest);
        setReview(existing);
        setDraft(existing.draft);
      }).catch(reason => { if (active) setError(message(reason)); });
    }
    return () => { active = false; };
  }, [snapshot, level, window, selected, rule]);

  function update(patch: Partial<WindowSillReview>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setDirty(true);
    setNotice('');
  }

  async function save() {
    if (!window || !level || window.object.scope !== level.id || !levelData || !snapshot || !review || !dirty || saving || busy) return;
    const load = request.current;
    setSaving(true);
    setError('');
    try {
      const evidence = await saveWindowSillReview(ds, window, level, rule, snapshot.evidence, new Map([
        ['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
        [`${level.id}/window.csv`, snapshot.inventory.sources[0].text],
      ]), draft);
      if (!load?.signal.aborted) {
        setSnapshot({ ...snapshot, evidence });
        setNotice(`已保存 ${window.name} 的外窗防护复核。`);
      }
      onSaved();
    } catch (reason) {
      if (!load?.signal.aborted) setError(message(reason));
    } finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>外窗窗台与防护复核</legend>
    <small>按复核图纸或实测记录填写外窗适用性、窗口范围内最低窗台净高及防护依据。</small>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {level && !snapshot && !error && <p role="status">正在读取外窗和工程证据…</p>}
    {rules.length > 1 && <label>外窗防护条款<select value={rule.id} onChange={event => {
      setRuleId(event.target.value); setError(''); setNotice('');
    }}>
      {rules.map(item => <option key={item.id} value={item.id}>{item.id} · {item.sillThreshold} m</option>)}
    </select></label>}
    <label>外窗复核楼层<select value={level?.id ?? ''} onChange={event => {
      setFloor(event.target.value); setSelected(''); setError(''); setNotice('');
    }}>
      <option value="">请选择楼层</option>
      {levelData?.levels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {snapshot && <>
      {!!snapshot.inventory.missingIds.size && <p>本层有外窗缺少编号，请在模型补齐后复核。</p>}
      <label>复核外窗<select value={window?.object.scope === level?.id ? selected : ''} disabled={!snapshot.inventory.objects.size}
        onChange={event => { setSelected(event.target.value); setError(''); setNotice(''); }}>
        <option value="">{snapshot.inventory.objects.size ? '请选择外窗' : '本层没有窗记录'}</option>
        {[...snapshot.inventory.objects].map(([key, item]) => <option key={key} value={key} disabled={snapshot.inventory.ambiguous.has(key)}>
          {item.name} · {item.object.id}{snapshot.inventory.ambiguous.has(key) && '（编号重复）'}
        </option>)}
      </select></label>
      {window && <button type="button" onClick={() => locate(window.object)}>定位复核外窗</button>}
    </>}
    {review && <>
      {review.stale && <p>外窗或楼层记录已变化，请重新复核。</p>}
      {review.saved && !review.stale && !dirty && !notice && <small>已读取保存的外窗复核。</small>}
      {dirty && <small>当前改动待保存。</small>}
      <label>外窗防护条款适用性<select value={draft.decision} onChange={event => update({ decision: event.target.value as WindowSillReview['decision'] })}>
        <option value="" disabled={review.saved}>待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
      </select></label>
      {!!draft.decision && <label>外窗适用性依据<input value={draft.applicabilitySource} placeholder="如建筑窗表、平面及条款适用范围"
        onChange={event => update({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && <>
        <label>复核窗型<select value={draft.kind} onChange={event => update({ kind: event.target.value as WindowSillReview['kind'],
          height: '', sillSource: '', guard: '', guardSource: '' })}>
          <option value="">请选择窗型</option>
          {Object.entries(windowKinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select></label>
        {draft.kind && <small>由已复核的{sillBases[windowSillBasis(draft.kind)]}起算。净高低于 {rule.sillThreshold} m 时复核同部位的防护。</small>}
        {candidate && <button type="button" disabled={!!(draft.height || draft.location || draft.sillSource || draft.guard)}
          onClick={() => update(candidate)}>带入 Revit 窗台净高及量测部位</button>}
        <label>最低窗台净高<input type="number" min="0" step="any" value={draft.height} onChange={event => update({ height: event.target.value })} /></label>
        <label>窗台净高单位<select value={draft.unit} onChange={event => update({ unit: event.target.value as WindowSillReview['unit'] })}>
          <option value="m">m</option><option value="mm">mm</option>
        </select></label>
        <label>窗台量测部位编号<input value={draft.location} placeholder="如窗台详图位置编号"
          onChange={event => update({ location: event.target.value, guard: '', guardSource: '' })} /></label>
        <label>窗台量测来源<input value={draft.sillSource} onChange={event => update({ sillSource: event.target.value })} /></label>
        {triggersWindowGuard(draft, rule) && <>
          <label>同部位防护状态<select value={draft.guard} onChange={event => update({ guard: event.target.value as WindowSillReview['guard'] })}>
            <option value="">待复核</option><option value="provided">已设防护</option><option value="missing">未设防护</option>
          </select></label>
          {!!draft.guard && <label>外窗防护依据<input value={draft.guardSource} onChange={event => update({ guardSource: event.target.value })} /></label>}
        </>}
      </>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>保存本窗复核</button>
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取外窗证据（放弃未保存修改）</button>
  </fieldset>;
}
