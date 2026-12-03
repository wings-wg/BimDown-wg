import type { ShanghaiPropertyPlan } from './core/shanghai-property.js';
import type { inspectPropertySurveyTolerance, PropertySurveyCheck } from './core/property-survey-tolerance.js';

type Verification = NonNullable<ReturnType<typeof inspectPropertySurveyTolerance>>;
const statusLabels = { 'within-limit': '限差内', 'over-limit': '超限，待复核', pending: '复测证据待核' };
const targetLabel = (target: PropertySurveyCheck['target']) =>
  `${target.kind === 'building-gross' ? '幢' : '套'} ${target.id}`;

export function PropertySurveyResult({ verification }: { verification: Verification }) {
  return <details open>
    <summary>复测限差核验 · {statusLabels[verification.status]}</summary>
    <p>按复测差值原值与限差比较 · {verification.ruleSource}</p>
    {!!verification.checks.length && <table>
      <thead><tr><th>核验对象</th><th>原测与复测（m²）</th><th>S（m²）</th><th>差值绝对值（m²）</th><th>限差（m²）</th><th>结果</th></tr></thead>
      <tbody>{verification.checks.map(check => <tr key={check.id}>
        <th>{targetLabel(check.target)} · {check.id}</th>
        <td>{check.reference.areaM2} / {check.remeasurement.areaM2}<small> {check.reference.id} / {check.remeasurement.id}</small></td>
        <td>{check.basis.areaM2}</td><td>{check.differenceM2}</td><td>{Number(check.limitM2.toPrecision(12))}</td>
        <td>{statusLabels[check.status]}</td>
      </tr>)}</tbody>
    </table>}
    {!!verification.diagnostics.length && <ul>{verification.diagnostics.map((issue, i) =>
      <li key={i}>{issue.id} · {issue.message}</li>)}</ul>}
  </details>;
}

export function PropertySurveyReview({ plan, busy, onDraft, onCheck, verification }: {
  plan: ShanghaiPropertyPlan; busy: boolean; onDraft: (text: string) => void;
  onCheck: () => void; verification?: Verification;
}) {
  const targets: PropertySurveyCheck['target'][] = [
    ...(plan.building?.id ? [{ kind: 'building-gross' as const, id: plan.building.id }] : []),
    ...(Array.isArray(plan.units) ? plan.units.flatMap(unit => unit?.id ? [{ kind: 'unit-total' as const, id: unit.id }] : []) : []),
  ];
  const update = (surveyChecks: PropertySurveyCheck[]) => onDraft(JSON.stringify({
    ...plan, review: { ...plan.review, confirmed: false }, surveyChecks: surveyChecks.length ? surveyChecks : undefined,
  }, null, 2));
  const checks = plan.surveyChecks ?? [];
  if (!Array.isArray(checks) || checks.some(check => !check?.target || !check.reference || !check.remeasurement ||
      !check.basis || !check.review)) return null;
  function add() {
    let number = checks.length + 1;
    while (checks.some(check => check.id === `survey-${number}`)) number++;
    update([...checks, { id: `survey-${number}`, target: targets[0], review: { confirmed: false, source: '' },
      reference: { id: '', areaM2: null, source: '' }, remeasurement: { id: '', areaM2: null, source: '' },
      basis: { areaM2: null, source: '' } }]);
  }
  const keyOf = (target: PropertySurveyCheck['target']) => JSON.stringify([target.kind, target.id]);
  return <details>
    <summary>复测限差复核（可选）</summary>
    <p>对照两份独立的房屋建筑面积成果，并记录公式采用的基准面积 S。</p>
    <button type="button" disabled={busy || !targets.length || checks.length >= 2_000} onClick={add}>添加复测对照</button>
    {checks.map((check, index) => {
      const replace = (patch: Partial<PropertySurveyCheck>) => update(checks.map((row, rowIndex) => rowIndex === index
        ? { ...row, ...patch, review: patch.review ?? { ...row.review, confirmed: false } } : row));
      return <fieldset key={`${check.id}/${index}`} disabled={busy}>
        <legend>{check.id}</legend>
        <label>核验对象<select value={keyOf(check.target)} onChange={event => {
          const target = targets.find(item => keyOf(item) === event.target.value);
          if (target) replace({ target });
        }}>
          {!targets.some(item => keyOf(item) === keyOf(check.target)) && <option value={keyOf(check.target)}>对象待核</option>}
          {targets.map(item => <option key={keyOf(item)} value={keyOf(item)}>{targetLabel(item)}</option>)}
        </select></label>
        {(['reference', 'remeasurement'] as const).map(field => {
          const label = field === 'reference' ? '原测' : '复测';
          return <div key={field}>
            <label>{label}成果编号<input value={check[field].id} onChange={event =>
              replace({ [field]: { ...check[field], id: event.target.value } })} /></label>
            <label>{label}面积（m²）<input type="number" min="0" step="any" value={check[field].areaM2 ?? ''} onChange={event =>
              replace({ [field]: { ...check[field], areaM2: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : null } })} /></label>
            <label>{label}来源<input value={check[field].source} onChange={event =>
              replace({ [field]: { ...check[field], source: event.target.value } })} /></label>
          </div>;
        })}
        <label>基准面积 S（m²）<input type="number" min="0" step="any" value={check.basis.areaM2 ?? ''} onChange={event =>
          replace({ basis: { ...check.basis, areaM2: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : null } })} /></label>
        <label>基准面积依据<input value={check.basis.source} onChange={event =>
          replace({ basis: { ...check.basis, source: event.target.value } })} /></label>
        <label>复测复核依据<input value={check.review.source} onChange={event =>
          replace({ review: { confirmed: false, source: event.target.value } })} /></label>
        <label className="area-review"><input type="checkbox" checked={check.review.confirmed} onChange={event =>
          replace({ review: { ...check.review, confirmed: event.target.checked } })} />
          已确认两份成果独立，且对象、范围和测算口径一致，S 适用于该对象
        </label>
        <button type="button" onClick={() => update(checks.filter((_, i) => i !== index))}>删除复测对照</button>
      </fieldset>;
    })}
    {!!checks.length && <button type="button" disabled={busy} onClick={onCheck}>核验复测成果</button>}
    {verification && <PropertySurveyResult verification={verification} />}
  </details>;
}
