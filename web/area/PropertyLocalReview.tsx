import type { ShanghaiPropertyPlan } from './core/shanghai-property.js';
import { LOCAL_RESIDENTIAL_SPACES, type LocalResidentialReview, type LocalResidentialGroup } from './core/local-residential-allocation.js';

export const localSpaceLabels = { hall: '厅堂', 'box-room': '箱子间', 'wall-cupboard': '壁柜', kitchen: '灶间', toilet: '卫生间' };

export function PropertyLocalReview({ plan, busy, onDraft }: {
  plan: ShanghaiPropertyPlan; busy: boolean; onDraft: (text: string) => void;
}) {
  const review = plan.common?.localEqual;
  if (!review || !Array.isArray(review.groups) || !review.groups.length)
    return <p>从整幢台账带入部分户共有分项，或在专项证据中填写局部共有范围。</p>;
  if (review.groups.some(group => !group || !Array.isArray(group.beneficiaryUnitIds) || !Array.isArray(group.partIds)) ||
      !Array.isArray(review.wholeBuildingPartIds)) return null;
  const update = (patch: Partial<LocalResidentialReview>) => onDraft(JSON.stringify({
    ...plan, review: { ...plan.review, confirmed: false },
    common: { ...plan.common, localEqual: { ...review, ...patch } },
  }, null, 2));
  const updateGroup = (id: string, patch: Partial<LocalResidentialGroup>) =>
    update({ groups: review.groups.map(group => group.id === id ? { ...group, ...patch } : group) });
  return <details>
    <summary>复核非成套住宅局部共有（{review.groups.length} 个范围）</summary>
    <fieldset disabled={busy}>
      <legend>户数与全幢共有</legend>
      <label className="area-review"><input type="checkbox" checked={review.householdBasis === 'one-household-per-unit'}
        onChange={event => update({ householdBasis: event.target.checked ? 'one-household-per-unit' : null })} />
        已核对权属单元与住户一一对应，每户只列一次
      </label>
      <label>户数核定依据<input value={review.householdSource ?? ''}
        onChange={event => update({ householdSource: event.target.value })} /></label>
      {!!review.wholeBuildingPartIds.length && <>
        <label className="area-review"><input type="checkbox" checked={review.wholeBuildingBasis === 'unit-internal'}
          onChange={event => update({ wholeBuildingBasis: event.target.checked ? 'unit-internal' : null })} />
          已独立确认 {review.wholeBuildingPartIds.length} 个全幢共有分项及按各套套内面积比例分摊的基数
        </label>
        <label>全幢共有分摊依据<input value={review.wholeBuildingSource ?? ''}
          onChange={event => update({ wholeBuildingSource: event.target.value })} /></label>
      </>}
    </fieldset>
    {review.groups.map(group => <fieldset key={group.id} disabled={busy}>
      <legend>{group.id}</legend>
      <p>共用户 {group.beneficiaryUnitIds.join('、')} · {group.partIds.length} 个分项</p>
      <label>局部共用部位<select value={group.spaceKind ?? ''} onChange={event => updateGroup(group.id, {
        spaceKind: LOCAL_RESIDENTIAL_SPACES.find(kind => kind === event.target.value) ?? null,
      })}>
        <option value="">选择部位类型</option>
        {LOCAL_RESIDENTIAL_SPACES.map(kind => <option key={kind} value={kind}>{localSpaceLabels[kind]}</option>)}
      </select></label>
      <label>共用部位及受益户依据<input value={group.source ?? ''}
        onChange={event => updateGroup(group.id, { source: event.target.value })} /></label>
    </fieldset>)}
  </details>;
}
