import { useEffect, useRef, useState } from 'react';
import { useDataSource } from 'bimdown-editor';
import { groupedCountProfiles, type GroupedCountRule } from './grouped-count-rule.js';
import { blankGroupedReview, blankGroupMember, blankReviewGroup, editGroupMember, editReviewGroup, getGroupedReview, groupedCheckLabels,
  groupedPasteHeader, parseGroupedMemberPaste, readGroupedReviewEvidence, saveGroupedReview,
  type GroupedReview, type GroupReview, type GroupMemberReview } from './grouped-review.js';

const pageSize = 20;
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
export function GroupedReviewFields({ rule, revision, busy, onSaved }: {
  rule: GroupedCountRule; revision: number; busy: boolean; onSaved: () => void;
}) {
  const ds = useDataSource();
  const config = groupedCountProfiles[rule.profile];
  const parking = rule.profile === 'ev-ready-fixed-parking';
  const [evidence, setEvidence] = useState<Awaited<ReturnType<typeof readGroupedReviewEvidence>>>();
  const [draft, setDraft] = useState(blankGroupedReview);
  const [selected, setSelected] = useState(0);
  const [page, setPage] = useState(0);
  const [paste, setPaste] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController>(undefined);
  const groupIndex = Math.min(selected, Math.max(0, draft.groups.length - 1));
  const group = draft.groups[groupIndex];
  const activePage = Math.min(page, Math.max(0, Math.ceil((group?.members.length ?? 0) / pageSize) - 1));
  const memberTotal = draft.groups.reduce((sum, entry) => sum + entry.members.length, 0);

  useEffect(() => {
    const load = new AbortController(); request.current = load;
    setEvidence(undefined); setDraft(blankGroupedReview); setSelected(0); setPage(0); setPaste(''); setDirty(false); setError(''); setNotice('');
    void readGroupedReviewEvidence(ds).then(snapshot => {
      if (load.signal.aborted) return;
      const loaded = getGroupedReview(snapshot, rule);
      setEvidence(snapshot); setDraft(loaded.draft);
      if (loaded.saved) setNotice('已读取保存的项目分组复核。');
    }).catch(reason => { if (!load.signal.aborted) setError(message(reason)); });
    return () => load.abort();
  }, [ds, rule, revision, reload]);

  function update(patch: Partial<GroupedReview>) {
    setDraft(previous => ({ ...previous, ...patch })); setDirty(true); setNotice('');
  }
  function editGroup(patch: Partial<GroupReview>) {
    const identity = Object.hasOwn(patch, 'scope') || Object.hasOwn(patch, 'id');
    update({ groups: draft.groups.map((entry, i) => i === groupIndex
      ? editReviewGroup(entry, patch) : entry), ...(identity && { complete: false }) });
  }
  function editMember(index: number, patch: Partial<GroupMemberReview>) {
    const identity = Object.hasOwn(patch, 'scope') || Object.hasOwn(patch, 'id');
    editGroup({ members: group.members.map((row, i) => i === index ? editGroupMember(row, patch) : row), ...(identity && { complete: false }) });
  }
  function append(rows: GroupMemberReview[]) {
    if (memberTotal + rows.length > 20_000) { setError('同一类核查最多 20,000 条成员记录。'); return; }
    editGroup({ members: [...group.members, ...rows], complete: false });
    setPage(Math.floor(group.members.length / pageSize)); setError('');
  }
  async function save() {
    if (!evidence || !dirty || busy || saving) return;
    const load = request.current; setSaving(true); setError('');
    try {
      const saved = await saveGroupedReview(ds, evidence, rule, draft);
      if (!load?.signal.aborted) {
        setEvidence(saved); setDraft(getGroupedReview(saved, rule).draft); setDirty(false);
        setNotice('已保存项目分组复核，请重新审核并运行核查。');
      }
      onSaved();
    } catch (reason) { if (!load?.signal.aborted) setError(message(reason)); }
    finally { setSaving(false); }
  }

  return <fieldset className="model-check-levels" disabled={busy || saving}>
    <legend>{rule.id} · {config.title}清单复核</legend>
    <small>{parking ? '逐固定车位复核已建或预留条件，同时核对配电容量及桥架余量。'
      : `每个设电梯的住宅单元至少 ${rule.minimum} 台同时满足轿厢、井道和开门净宽条件的电梯。`}</small>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!evidence && !error && <p role="status">正在读取项目分组证据…</p>}
    {evidence && <>
      <p>项目：{evidence.projectId} · 工程版本：{evidence.modelRevision}</p>
      <label>{config.title}条款适用性<select value={draft.decision} onChange={event => update({ decision: event.target.value as GroupedReview['decision'] })}>
        <option value="">待复核</option><option value="applies">适用</option><option value="does-not-apply">不适用</option>
      </select></label>
      {!!draft.decision && <label>分组核查适用性依据<input value={draft.applicabilitySource} onChange={event => update({ applicabilitySource: event.target.value })} /></label>}
      {draft.decision === 'applies' && <>
        <label>整项目覆盖范围依据<input value={draft.scopeSource} onChange={event => update({ scopeSource: event.target.value, complete: false })} /></label>
        <label>独立核定分组总数<input type="number" min="1" step="1" value={draft.expectedGroupCount}
          onChange={event => update({ expectedGroupCount: event.target.value, complete: false })} /></label>
        <label>分组总数来源<input value={draft.groupCountSource} onChange={event => update({ groupCountSource: event.target.value, complete: false })} /></label>
        <p>当前 {draft.groups.length} 组 · {memberTotal} 个{config.member}。总数须独立核定，不能以当前列表长度替代。</p>
        {!parking && <button type="button" disabled={draft.groups.length >= 20_000} onClick={() => {
          update({ groups: [...draft.groups, blankReviewGroup(rule.profile, evidence.projectId)], complete: false });
          setSelected(draft.groups.length); setPage(0); setPaste('');
        }}>添加住宅单元</button>}
        {parking && (draft.groups.length !== 1 || draft.groups[0]?.scope !== 'global' || draft.groups[0]?.id !== evidence.projectId) &&
          <button type="button" onClick={() => {
            update({ groups: [blankReviewGroup(rule.profile, evidence.projectId)], complete: false, expectedGroupCount: '' });
            setSelected(0); setPage(0); setPaste('');
          }}>重建整项目车位分组草稿（替换当前未保存清单）</button>}
        <label>复核分组<select value={group ? String(groupIndex) : ''} onChange={event => { setSelected(Number(event.target.value)); setPage(0); setPaste(''); }}>
          {!group && <option value="">请添加分组</option>}
          {draft.groups.map((entry, i) => <option key={i} value={i}>{entry.scope || '待填作用域'} / {entry.id || '待填编号'}</option>)}
        </select></label>
        {group && <>
          <label>{parking ? '整项目组作用域' : '住宅单元所在幢号'}<input value={group.scope} readOnly={parking} onChange={event => editGroup({ scope: event.target.value })} /></label>
          <label>{parking ? '整项目组编号' : '住宅单元编号'}<input value={group.id} readOnly={parking} onChange={event => editGroup({ id: event.target.value })} /></label>
          {!parking && <button type="button" onClick={() => { update({ groups: draft.groups.filter((_, i) => i !== groupIndex), complete: false }); setPage(0); setPaste(''); }}>移除此住宅单元</button>}
          <label>本组独立核定{config.member}总数<input type="number" min="0" step="1" value={group.expectedCount}
            onChange={event => editGroup({ expectedCount: event.target.value })} /></label>
          <label>本组成员总数来源<input value={group.countSource} onChange={event => editGroup({ countSource: event.target.value })} /></label>
          <small>确认没有{config.member}时，显式填写 0 并提供清单来源；空白表示尚未核定。</small>
          <details><summary>粘贴本组{config.member}清单</summary>
            <small>使用下列表头，各列以制表符分隔。工程条件填写“满足”“不满足”或“待核”，导入后须确认。</small>
            <label>本组成员清单文本<textarea rows={5} value={paste} placeholder={groupedPasteHeader(rule.profile)} onChange={event => setPaste(event.target.value)} /></label>
            <button type="button" disabled={!paste.trim()} onClick={() => {
              try { append(parseGroupedMemberPaste(paste, rule.profile)); } catch (reason) { setError(message(reason)); }
            }}>追加为待确认成员</button>
          </details>
          <button type="button" onClick={() => append([blankGroupMember(rule.profile)])}>添加{config.member}</button>{' '}
          <button type="button" disabled={!group.members.length} onClick={() => editGroup({ members: group.members.map(row => editGroupMember(row, { confirmed: true })) })}>
            确认本组已有标识及来源的成员记录
          </button>
          {group.members.slice(activePage * pageSize, (activePage + 1) * pageSize).map((row, offset) => {
            const index = activePage * pageSize + offset;
            return <fieldset key={index} className="model-check-storey"><legend>{config.member} {index + 1}</legend>
              <label>成员作用域<input value={row.scope} onChange={event => editMember(index, { scope: event.target.value })} /></label>
              <label>成员编号<input value={row.id} onChange={event => editMember(index, { id: event.target.value })} /></label>
              {config.checks.map(key => <label key={key}>{groupedCheckLabels[key]}<select value={row.checks[key] === null ? '' : String(row.checks[key])}
                onChange={event => editMember(index, { checks: { ...row.checks, [key]: event.target.value === '' ? null : event.target.value === 'true' } })}>
                <option value="">待核</option><option value="true">满足</option><option value="false">不满足</option>
              </select></label>)}
              <label>成员工程条件复核来源<input value={row.source} onChange={event => editMember(index, { source: event.target.value })} /></label>
              <label><input type="checkbox" checked={row.confirmed} disabled={!row.scope.trim() || !row.id.trim() || !row.source.trim()}
                onChange={event => editMember(index, { confirmed: event.target.checked })} />已复核此成员记录及来源</label>
              <button type="button" onClick={() => editGroup({ members: group.members.filter((_, i) => i !== index), complete: false })}>移除此成员</button>
            </fieldset>;
          })}
          {group.members.length > pageSize && <div>
            <button type="button" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>上一页成员</button>
            <span>第 {activePage + 1}/{Math.ceil(group.members.length / pageSize)} 页</span>
            <button type="button" disabled={(activePage + 1) * pageSize >= group.members.length} onClick={() => setPage(activePage + 1)}>下一页成员</button>
          </div>}
          <label><input type="checkbox" checked={group.complete} onChange={event => editGroup({ complete: event.target.checked })} />已核对本组完整清单与独立成员总数</label>
        </>}
        <label><input type="checkbox" checked={draft.complete} onChange={event => update({ complete: event.target.checked })} />已确认分组清单覆盖整项目并与独立分组总数一致</label>
        <small>成员待确认或必要条件待核可以保存，执行器按具体条件保留无法判断。空组须独立确认为零成员。</small>
      </>}
      {dirty && <small>当前修改待保存。</small>}
      <button type="button" disabled={!dirty || !draft.decision} onClick={() => void save()}>保存{config.title}复核</button>
    </>}
    <button type="button" onClick={() => setReload(value => value + 1)}>重新读取分组证据（放弃未保存修改）</button>
  </fieldset>;
}
