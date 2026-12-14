import { useState, type FormEvent } from 'react';
import type { DoorFireReview, DoorFireReviews, DoorFireRule } from './core/door-fire-check.js';
import type { DoorFireFinding } from './core/door-fire-preflight.js';
import { objectId, type ObjectRef } from './core/model-catalog.js';

export function DoorFireReviewEditor({ findings, rule, packet, levels, locate, save, onDirtyChange, disabled }: {
  findings: DoorFireFinding[];
  rule: DoorFireRule;
  packet: DoorFireReviews;
  levels: readonly { id: string; name: string }[];
  locate: (object: ObjectRef) => void;
  save: (entry: DoorFireReview) => void;
  onDirtyChange: (dirty: boolean) => void;
  disabled: boolean;
}) {
  const doors = findings.flatMap(finding => finding.object && !finding.blockers.some(blocker => blocker.code === 'duplicate-door')
    ? [{ object: finding.object, observation: finding.observation }] : []);
  const scopes = [...new Set(doors.map(door => door.object.scope))];
  const [scope, setScope] = useState(scopes[0] ?? '');
  const scoped = doors.filter(door => door.object.scope === scope);
  const [id, setId] = useState('');
  const [formVersion, setFormVersion] = useState(0);
  const door = scoped.find(door => door.object.id === id) ?? scoped[0];
  const key = door && objectId(door.object);
  const saved = packet.reviews.find(review => objectId(review.object) === key);
  const levelNames = new Map(levels.map(level => [level.id, level.name]));

  if (!door) return <p>没有可逐门复核的唯一门对象。</p>;
  return <fieldset className="model-check-levels" disabled={disabled}>
    <legend>逐门复核</legend>
    <label>复核楼层 <select value={scope} onChange={event => {
      setScope(event.target.value);
      setId('');
      onDirtyChange(false);
    }}>
      {scopes.map(scope => <option key={scope} value={scope}>{levelNames.get(scope) ?? scope}</option>)}
    </select></label>
    <label>复核门 <select value={door.object.id} onChange={event => { setId(event.target.value); onDirtyChange(false); }}>
      {scoped.map(({ object }) => <option key={object.id} value={object.id}>{object.id}</option>)}
    </select></label>
    {levelNames.has(scope) && <button type="button" onClick={() => locate(door.object)}>定位复核门</button>}
    <ReviewForm key={JSON.stringify([key, saved, formVersion])} rule={rule} door={door} saved={saved} save={save}
      onDirtyChange={onDirtyChange} reset={() => { setFormVersion(value => value + 1); onDirtyChange(false); }} />
  </fieldset>;
}

function ReviewForm({ rule, door, saved, save, onDirtyChange, reset }: {
  rule: DoorFireRule;
  door: { object: ObjectRef; observation?: DoorFireFinding['observation'] };
  saved?: DoorFireReview;
  save: (review: DoorFireReview) => void;
  onDirtyChange: (dirty: boolean) => void;
  reset: () => void;
}) {
  const [decision, setDecision] = useState(saved?.decision ?? '');
  const [message, setMessage] = useState('');
  const [dirty, setDirty] = useState(false);
  const applies = saved?.decision === 'applies' ? saved : undefined;
  const facts = door.observation?.evidence.modelFacts;
  const fire = facts?.doorFireProtection;
  const display = (value: unknown) => typeof value === 'string' ? value : value === true ? '是' : value === false ? '否' : '缺项';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const reviewer = text('reviewer');
    const applicabilitySource = text('applicabilitySource');
    const phase = text('phase');
    const adjacentSpaceUse = text('adjacentSpaceUse');
    if (!reviewer || !applicabilitySource || (decision !== 'excluded' && (decision !== 'applies' || !phase || !adjacentSpaceUse))) {
      setMessage('请填写审核人、适用性依据，以及适用门的阶段和相邻空间用途。');
      return;
    }
    const base = { object: door.object, reviewer, applicabilitySource };
    if (decision === 'excluded') {
      save({ ...base, decision });
    } else {
      const rating = text('rating');
      const closing = text('closing');
      const ratingResolution = text('ratingResolution');
      const closingResolution = text('closingResolution');
      save({ ...base, decision, phase, adjacentSpaceUse,
        ...(rating && { fireRating: { value: rating, basis: text('basis'), source: text('ratingSource'),
          ...(ratingResolution && { conflictResolution: ratingResolution }) } }),
        ...(closing && { selfClosing: { value: closing === 'yes', source: text('closingSource'),
          ...(closingResolution && { conflictResolution: closingResolution }) } }),
      });
    }
    setDirty(false);
    onDirtyChange(false);
    setMessage('本门复核已存入本页复核包。');
  }

  return <form onSubmit={submit} onChange={() => { setMessage(''); setDirty(true); onDirtyChange(true); }}>
    {fire?.fireRating && <small>原始耐火等级 · 实例 {display(fire.fireRating.instance?.value)} · 类型 {display(fire.fireRating.type?.value)}</small>}
    {fire?.selfClosing && <small>原始自闭配置 · 实例 {display(fire.selfClosing.instance?.value)} · 类型 {display(fire.selfClosing.type?.value)}</small>}
    {typeof facts?.doorRoomRelation?.source === 'string' && <small>相邻空间观测来源 · {facts.doorRoomRelation.source}</small>}
    <label>适用性 <select required value={decision} onChange={event => setDecision(event.target.value as typeof decision)}>
      <option value="">请选择</option><option value="applies">适用</option><option value="excluded">不适用</option>
    </select></label>
    <label>审核人 <input name="reviewer" required defaultValue={saved?.reviewer} /></label>
    <label>适用性依据 <input name="applicabilitySource" required defaultValue={saved?.applicabilitySource} /></label>
    {decision === 'applies' && <>
      <label>项目阶段 <input name="phase" required defaultValue={applies?.phase} /></label>
      <label>相邻空间用途 <input name="adjacentSpaceUse" required defaultValue={applies?.adjacentSpaceUse} /></label>
      <label>确认的耐火等级 <input name="rating" defaultValue={applies?.fireRating?.value} /></label>
      <label>等级依据 <input name="basis" defaultValue={applies?.fireRating?.basis} /></label>
      <small>规则采用的等级依据 · {rule.criteria.ratingBasis}</small>
      <label>耐火等级来源 <input name="ratingSource" defaultValue={applies?.fireRating?.source} /></label>
      <label>耐火等级冲突处理依据 <input name="ratingResolution" defaultValue={applies?.fireRating?.conflictResolution} /></label>
      {rule.criteria.selfClosingRequired && <>
        <label>确认的自闭配置 <select name="closing" defaultValue={typeof applies?.selfClosing?.value === 'boolean' ? applies.selfClosing.value ? 'yes' : 'no' : ''}>
          <option value="">待复核</option><option value="yes">是</option><option value="no">否</option>
        </select></label>
        <label>自闭配置来源 <input name="closingSource" defaultValue={applies?.selfClosing?.source} /></label>
        <label>自闭配置冲突处理依据 <input name="closingResolution" defaultValue={applies?.selfClosing?.conflictResolution} /></label>
      </>}
    </>}
    <button type="submit">保存本门复核</button>
    {dirty && <button type="button" onClick={reset}>撤销未保存修改</button>}
    {message && <small role="status">{message}</small>}
  </form>;
}
