import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import type { ScalarRuleSet } from './core/rule-set.js';
import { readProjectReviewEvidence, type ProjectReviewEvidence } from './project-review-evidence.js';
import { blankStructuralLifeReview, getStructuralLifeReview, saveStructuralLifeReview, type StructuralLifeReview } from './structural-design-life.js';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function StructuralLifeReviewFields({ rule, revision, busy, onSaved }: {
  rule: ScalarRuleSet['rules'][number]; revision: number; busy: boolean; onSaved: () => void;
}) {
  const ds = useDataSource();
  const [snapshot, setSnapshot] = useState<ProjectReviewEvidence>();
  const [draft, setDraft] = useState(blankStructuralLifeReview);
  const [reload, setReload] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController>(undefined);

  useEffect(() => {
    const load = new AbortController();
    request.current = load;
    setSnapshot(undefined); setDraft(blankStructuralLifeReview); setDirty(false); setError(''); setNotice('');
    void readProjectReviewEvidence(ds).then(value => {
      if (load.signal.aborted) return;
      const saved = getStructuralLifeReview(value, rule);
      setSnapshot(value); setDraft(saved);
    }).catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, rule, revision, reload]);

  function update(patch: Partial<StructuralLifeReview>) {
    setDraft(value => ({ ...value, ...patch })); setDirty(true); setNotice('');
  }

  async function save() {
    if (!snapshot || !dirty || saving || busy) return;
    const load = request.current;
    setSaving(true); setError('');
    try {
      const saved = await saveStructuralLifeReview(ds, snapshot, rule, draft);
      if (!load?.signal.aborted) {
        setSnapshot(saved); setDraft(getStructuralLifeReview(saved, rule));
        setDirty(false); setNotice('已保存结构年限复核，请重新审核并运行核查。');
      }
      onSaved();
    } catch (reason) { if (!load?.signal.aborted) setError(message(reason)); }
    finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{rule.id} · 结构设计工作年限复核</legend>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!snapshot && !error && <p role="status">正在读取项目证据…</p>}
    {snapshot && <>
      <small>项目 {snapshot.projectId} · 工程版本 {snapshot.modelRevision}</small>
      <label>条款适用性<select value={draft.decision} onChange={event => update({ decision: event.target.value as StructuralLifeReview['decision'] })}>
        <option value="">待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
      </select></label>
      {draft.decision && <label>适用性依据<input value={draft.applicabilitySource}
        onChange={event => update({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && <>
        <label>最短结构设计工作年限（年）<input type="number" min="1" step="1" value={draft.years}
          onChange={event => update({ years: event.target.value, complete: false })} /></label>
        <label>设计说明或计算书来源<input value={draft.source} onChange={event => update({ source: event.target.value, complete: false })} /></label>
        <label>住宅结构覆盖范围依据<input value={draft.coverageSource}
          onChange={event => update({ coverageSource: event.target.value, complete: false })} /></label>
        <label><input type="checkbox" checked={draft.complete} onChange={event => update({ complete: event.target.checked })} />
          已核对全部适用住宅结构，采用其中最短的设计工作年限</label>
      </>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>保存结构年限复核</button>
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取项目证据（放弃未保存修改）</button>
  </fieldset>;
}
