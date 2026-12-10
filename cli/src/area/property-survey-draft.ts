import { isShanghaiPropertyProfile, type executeShanghaiPropertyArea, type inspectShanghaiPropertyArea } from './shanghai-property.js';
import { surveyAttachmentKinds, type SurveyAttachmentInspection } from './property-survey-attachments.js';

type SurveyResult = Awaited<ReturnType<typeof executeShanghaiPropertyArea | typeof inspectShanghaiPropertyArea>>;
export const surveyAreaReviewLabels = { published: '公布成果对账', verification: '复测限差' } as const;
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value: unknown) => String(value ?? '待补').replace(/[&<>"']/g, char => entities[char]);
const area = (value: number) => value.toFixed(2);
const table = (headers: string[], rows: unknown[][]) =>
  `<table><thead><tr>${headers.map(header => `<th>${esc(header)}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(row => `<tr>${row.map(cell => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

export function readSurveyProjectName(metadata?: string | null) {
  if (!metadata) return undefined;
  try {
    const name: unknown = JSON.parse(metadata)?.project_name;
    return typeof name === 'string' ? name.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

export function propertySurveyScope(result: SurveyResult, planText?: string | null) {
  const scope = {
    modelRevision: result.modelRevision,
    buildingId: result.status === 'success' ? result.plan.building.id
      : result.status === 'ready-for-review' ? result.buildingId : result.commonBalanceEvidence?.buildingId,
    parcelId: result.status === 'success' ? result.plan.building.parcelId : result.commonBalanceEvidence?.parcelId,
  };
  if (!scope.buildingId && scope.modelRevision && planText) {
    try {
      const plan = JSON.parse(planText);
      if (plan?.version === 1 && isShanghaiPropertyProfile(plan.profile) && plan.modelRevision === scope.modelRevision) {
        const { id, parcelId } = plan.building ?? {};
        if (typeof id === 'string' && id.trim() && typeof parcelId === 'string' && parcelId.trim()) {
          scope.buildingId = id;
          scope.parcelId = parcelId;
        }
      }
    } catch { /* The result already carries the malformed-plan diagnostic. */ }
  }
  return scope;
}

export function propertySurveyPending(result: SurveyResult, attachments?: SurveyAttachmentInspection) {
  const pending = result.status === 'input-incomplete' ? result.diagnostics.map(row => [row.field, row.message])
    : result.status === 'ready-for-review' ? [['复算成果', '证据已通过预检，待确认并执行复算。']] : [];
  if (result.publishedComparison && result.publishedComparison.status !== 'matched')
    pending.push([surveyAreaReviewLabels.published, '公布成果存在差异或有项目待核，详见复算及对账报告。']);
  if (result.surveyVerification && result.surveyVerification.status !== 'within-limit')
    pending.push([surveyAreaReviewLabels.verification, '复测限差有项目待核或超限，详见复算报告。']);
  const verifiedKinds = new Set(attachments?.rows.filter(row => row.status === 'verified').map(row => row.kind));
  for (const [kind, label] of Object.entries(surveyAttachmentKinds)) {
    if (!verifiedKinds.has(kind as keyof typeof surveyAttachmentKinds)) pending.push([label, '待补可核验的附件。']);
  }
  if (attachments?.diagnostic) pending.push(['调查附件', attachments.diagnostic]);
  if (attachments?.rows.some(row => row.status !== 'verified'))
    pending.push(['附件复核', '有登记文件缺失或内容变化，详见附件目录。']);
  return pending;
}

export function renderPropertySurveyDraft(result: SurveyResult, projectName?: string, options?: {
  attachments: SurveyAttachmentInspection; includeAttachmentLinks?: boolean;
  scope?: ReturnType<typeof propertySurveyScope>;
}) {
  const execution = result.status === 'success' ? result : undefined;
  const balance = result.commonBalanceEvidence;
  const scope = options?.scope ?? propertySurveyScope(result);
  const identity = table(['项目', '内容'], [
    ['项目名称', projectName], ['宗地', scope.parcelId],
    ['物理幢', scope.buildingId],
    ['模型版本', result.modelRevision], ['测算日期', execution?.plan.business.measuredOn],
    ['测算依据', execution?.plan.business.source ?? result.ruleSource], ['复核依据', execution?.plan.review.source],
  ]);
  const summary = execution ? table(['房屋状况', '数值', '依据'], [
    ['幢总建筑面积（m²）', area(execution.reconciliation.adoptedGross), execution.gross.source],
    ['已复核套数', execution.units.length, execution.plan.building.source],
    ['套内建筑面积合计（m²）', area(execution.reconciliation.denominator), execution.plan.review.source],
    ['扣除项合计（m²）', area(execution.reconciliation.adoptedDeductions), execution.deductions.map(part => part.id).join('、')],
    [execution.parcelTransfer ? '本幢共有分摊合计（m²）' : '分户分摊合计（m²）', area(execution.reconciliation.distributed), execution.plan.common.source],
    ...(execution.parcelTransfer ? [
      ['跨幢转入分摊合计（m²）', area(execution.parcelTransfer.distributedM2), execution.parcelTransfer.reviewSource],
      ['跨幢转入尾差（m²）', area(execution.parcelTransfer.differenceM2), '转入逐户取位合计减核定转入份额'],
    ] : []),
    ['分摊尾差（m²）', area(execution.reconciliation.reportRoundingDifference), '逐户取位合计减待分摊面积'],
  ]) : '<p>房屋状况成果待复算。</p>';
  const auditLabels: Record<string, string> = { gross: '幢总建筑面积', units: '套内合计', deductions: '扣除项合计',
    balance: '待分摊差额', common: '独立共有台账' };
  const reconciliation = balance ? table(['对账项', '原值（m²）', '取位值（m²）'],
    balance.totals.map(row => [auditLabels[row.label], row.rawM2, area(row.roundedM2)])) : '';
  const common = execution?.common.length ? table(['共有分项 ID', '面积原值（m²）', '分摊范围', '来源'], execution.common.map(part => {
    const scopes = execution.tieredPools?.filter(group => group.partIds.includes(part.id));
    return [part.id, part.rawArea, scopes ? scopes.map(scope => scope.serviceScopeRef ?? scope.id).join('、')
      : execution.localEqualPools ? '见局部与全幢共有范围' : '全幢', part.source];
  })) : execution ? '<p>已复核的共有分项清单为空。</p>' : '<p>共有分项成果待复算。</p>';
  const tierDetails = execution?.tieredPools?.length ? table(['分摊范围', '受益权属单元', '本级共有（m²）', '分母（m²）', '乘数'],
    execution.tieredPools.map(group => [group.id, group.beneficiaryUnitIds.join('、'), area(group.ownAreaM2),
      area(group.denominatorM2), group.factor.toPrecision(10)])) : '';
  const attachments = execution?.specialUseReconciliation;
  const local = execution?.localEqualPools?.length ? table(['局部共有范围', '受益权属单元', '面积（m²）'],
    execution.localEqualPools.map(pool => [pool.id, pool.beneficiaryUnitIds.join('、'), area(pool.areaM2)])) : '';
  const transfer = execution?.parcelTransfer;
  const transferParts = transfer?.parts.length ? '<h2>跨幢转入共有分项</h2>' +
    table(['部位', '转入份额（m²）', '套内分母（m²）', '受益户及份额（m²）', '受益依据', '入账来源'],
      transfer.parts.map(part => [part.partId, area(part.incomingM2), area(part.denominatorM2),
        part.units.map(unit => `${unit.unitId} ${area(unit.areaM2)}`).join('、'), part.source, part.postingSource])) : '';
  const units = execution ? table(['权属单元', '门栋', '套内（m²）', transfer ? '本幢分摊系数' : '分摊系数',
    ...(transfer ? ['本幢共有（m²）', '跨幢转入（m²）'] : []), '分摊（m²）', '建筑面积（m²）', '权属来源'],
    execution.units.map(unit => [unit.id, unit.entranceId ?? '—', area(unit.internalArea),
      (unit.allocation?.coefficient ?? execution.reconciliation.coefficient)?.toPrecision(10) ?? '—',
      ...(transfer ? [area(unit.buildingSharedArea ?? 0), area(unit.parcelSharedArea ?? 0)] : []), area(unit.sharedArea),
      area(unit.totalArea), unit.ownershipSource])) : '<p>分套建筑面积待复算。</p>';
  const underground = attachments && 'unitAttachments' in attachments && attachments.unitAttachments.length
    ? '<h2>套属独用地下列示</h2>' + table(['权属单元', '套属独用地下（m²）'],
      attachments.unitAttachments.map(row => [row.unitId, area(row.areaM2)])) : '';
  const registered = options?.attachments;
  const pending = propertySurveyPending(result, registered);
  const attachmentStatus = { verified: '文件与登记一致', missing: '文件缺失', changed: '文件与登记不一致' };
  const directory = registered?.rows.length ? table(['类别', '文件名', '来源', '核对结果', '附件编号'],
    registered.rows.map(row => [surveyAttachmentKinds[row.kind], row.name, row.source, attachmentStatus[row.status],
      row.path])) : '<p>暂无可列示的附件记录。</p>';
  const attachmentLinks = options?.includeAttachmentLinks && registered
    ? registered.rows.filter(row => row.status === 'verified')
      .map(row => `<li><a href="./${row.path.split('/').map(encodeURIComponent).join('/')}" download>${esc(row.name)}</a></li>`).join('') : '';
  const scopeNote = registered?.buildingId && !scope.buildingId
    ? `<p>附件登记幢号为 ${esc(registered.buildingId)}，测算幢号待复核。</p>` : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>房屋土地权属调查报告草稿</title>
  <style>
  @page{size:A4;margin:16mm} body{font:14px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#192434;max-width:960px;margin:32px auto;padding:0 16px}
  h1{font-size:25px;margin:0 0 6px} h2{font-size:18px;margin:24px 0 8px;break-after:avoid} p{margin:6px 0 12px}
  table{border-collapse:collapse;width:100%;margin-bottom:12px} th,td{border:1px solid #b7c0cd;padding:5px 8px;text-align:left;overflow-wrap:anywhere}
  th{background:#eef2f6} thead{display:table-header-group} tr{break-inside:avoid} @media print{body{margin:0;padding:0}}
  </style></head><body><h1>房屋土地权属调查报告草稿</h1>
  <p>${execution ? '本幢面积已复算。' : '本幢分摊成果待复算。'}</p>
  ${identity}<h2>房屋状况汇总</h2>${summary}${reconciliation}
  <h2>共有部位建筑面积分摊说明</h2>${common}${tierDetails}${local}${transferParts}
  <h2>房屋分套建筑面积成果表</h2>${units}${underground}
  <h2>调查与图件附件目录</h2>${scopeNote}${directory}${attachmentLinks ? `<ul>${attachmentLinks}</ul>` : ''}
  <h2>待补资料与复核事项</h2>${table(['项目', '待办内容'], pending)}
  </body></html>`;
}
