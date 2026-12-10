import type { CheckItem } from './check-import.js';
import { HEIGHT, ROOM_NET_AREA } from './pal-plan.js';
import { toolDataContract } from './tool-evidence.js';
import { blockerLabels, type Blocker } from './pal-readiness.js';
import { buildFeasibilityWorklist, permitsPlan, type FeasibilityReport } from './core/feasibility.js';
import { groupedCountProfiles } from './grouped-count-rule.js';
import { STRUCTURAL_DESIGN_LIFE } from './core/index.js';

export interface ExportFeedback {
  ruleId: string;
  affected: number;
  blockers: { kind: Blocker; count: number }[];
  files: string[];
  fields: string[];
  advice: string;
  scope?: { ruleId: string; ruleVersion: string; applicability: string };
}

export function buildModelCheckWorklist(report: FeasibilityReport, feedback: readonly ExportFeedback[]) {
  const hints = new Map(feedback.map(item => [item.ruleId, item]));
  return buildFeasibilityWorklist(report, ({ ruleId }) => hints.get(ruleId));
}

/** Use engineering evidence contracts; don't infer export instructions from provider prose. */
export function buildExportFeedback(items: CheckItem[], report: FeasibilityReport): ExportFeedback[] {
  const unresolved = new Map<string, { affected: number; counts: Map<Blocker, number> }>();
  for (const result of report.results) {
    if (result.phase === 'rule-binding' || permitsPlan(result.state) || result.state === 'not-applicable') continue;
    const entry = unresolved.get(result.ruleId) ?? { affected: 0, counts: new Map<Blocker, number>() };
    entry.affected++;
    for (const { code } of result.blockers) {
      if (!Object.hasOwn(blockerLabels, code)) continue;
      const kind = code as Blocker;
      entry.counts.set(kind, (entry.counts.get(kind) ?? 0) + 1);
    }
    unresolved.set(result.ruleId, entry);
  }
  return items.flatMap(item => {
    const entry = unresolved.get(item.id);
    if (!entry) return [];
    const base = { ruleId: item.id, affected: entry.affected,
      blockers: [...entry.counts].map(([kind, count]) => ({ kind, count })) };
    const toolRule = item.rule ?? item.doorWidthRule;
    if (item.libraryTool && toolRule) {
      const { recipe } = item.libraryTool;
      const contract = toolDataContract(recipe);
      return [{ ...base, files: contract.files, fields: [...contract.fields, 'applicability',
        ...(item.doorWidthRule ? ['doorUses.use', 'doorUses.openingAngleDeg', 'doorUses.measurementLine', 'doorUses.source'] : [])],
        advice: `${contract.advice} 适用性记录使用相同的对象 ID、规则版本和适用范围正文。`,
        scope: { ruleId: toolRule.id, ruleVersion: toolRule.version, applicability: toolRule.applicability } }];
    }
    if (item.rule?.concept === HEIGHT) return [{ ...base, files: ['global/level.csv', 'project_metadata.json'],
      fields: ['楼层 ID', '建筑完成面标高', '标高对应上层 ID', '楼层用途', '单位'],
      advice: '区分结构标高与建筑完成面标高。重导后需复核楼层用途、配对和适用范围。' }];
    if (item.rule?.concept === STRUCTURAL_DESIGN_LIFE) return [{ ...base, files: ['project_metadata.json', 'engineering_evidence.json'],
      fields: ['project_number', 'engineering_revision', 'structuralDesignLife', 'applicability'],
      advice: '核对覆盖全部适用住宅结构的设计说明或计算书，记录已复核的最短结构设计工作年限及独立范围依据。',
      scope: { ruleId: item.rule.id, ruleVersion: item.rule.version, applicability: item.rule.applicability } }];
    if (item.rule?.concept === ROOM_NET_AREA) return [{ ...base, files: ['<楼层>/space.csv', '<楼层>/space.geojson', 'project_metadata.json'],
      fields: ['房间 ID', '边界与洞口', 'properties.net_area', '面积边界口径', '模型单位'],
      advice: '导出与房间 ID 一一对应的轮廓及模型记载净面积，保留生成来源；种子点不可替代边界。' }];
    if (item.clearHeightRule) return [{ ...base, files: ['<楼层>/space.csv', '<楼层>/space.geojson',
      'engineering_evidence.json', 'project_metadata.json'],
      fields: ['房间用途与作用域', '使用面积 (m²)', '最低完成面净高 (m)',
        `低于 ${item.clearHeightRule.nominalHeight} m 的面积 (m²)`,
        ...(item.clearHeightRule.semantics ? ['roomClearHeightReviews.ruleVersion', 'roomClearHeightReviews.measurement.boundaryRef']
          : ['measurements.boundaryRef', 'clearHeightAreas.boundaryRef']),
        '净高分析来源', '逐对象适用性'],
      advice: item.clearHeightRule.semantics ? '在 Revit 补齐适用房间及净高分析实例参数后重导。按当前规则版本在网页带入匹配阈值的候选或手工录入，再确认逐房间适用性及共同使用面积边界。梁下、吊顶或包封限制留来源。'
        : '最低完成面净高和面积分析须引用同一已复核使用面积边界。梁下、吊顶或包封限制留来源。也可在网页保存同一边界下的逐房间净高复核。',
      scope: { ruleId: item.clearHeightRule.id, ruleVersion: item.clearHeightRule.version, applicability: item.clearHeightRule.applicability } }];
    if (item.overlapRule) return [{ ...base, files: ['global/level.csv', '<楼层>/space.csv', '<楼层>/space.geojson',
      'project_metadata.json', 'engineering_evidence.json'],
      fields: ['spaceRelations.levelPairs', 'spaceRelations.footprints', '逐对象适用性', '平面坐标基准', '有效闭合轮廓和洞口'],
      advice: '复核上下层对应关系、下层房间清单与用途的完整性、统一坐标和轮廓来源后重导。',
      scope: { ruleId: item.overlapRule.id, ruleVersion: item.overlapRule.version, applicability: item.overlapRule.applicability } }];
    if (item.componentMinimumRule) return [{ ...base, files: ['global/level.csv', '<楼层>/stair.csv', '<楼层>/stair_run.csv',
      '<楼层>/stair_landing.csv', 'project_metadata.json', 'engineering_evidence.json'],
      fields: ['楼层与构件 ID', 'host_id', '逐对象适用性', 'stair.flight-minimum-headroom', 'stair.landing-minimum-headroom',
        'stairHeadroomCoverage', 'measurementGroup / location', '量测单位及来源'],
      advice: '逐实体梯段和平台导出，同层绑定宿主楼梯。若是多层重复楼梯，需逐实例形成构件记录。提供从步行基面至上方限制面的最低垂直净高，并确认结构、风管和其他管线障碍覆盖。',
      scope: { ruleId: item.componentMinimumRule.id, ruleVersion: item.componentMinimumRule.version,
        applicability: item.componentMinimumRule.applicability } }];
    if (item.dwellingMinimumRule) return [{ ...base, files: ['project_metadata.json', 'engineering_evidence.json'],
      fields: ['project_number', 'dwellingInventory', 'applicability.dwellingCountBasis'],
      advice: '提供整项目范围与独立核定总户数，以幢号和户号逐户记录已确认的无障碍分类及来源。按规则版本复核适用的配建依据、最低套数和比例。',
      scope: { ruleId: item.dwellingMinimumRule.id, ruleVersion: item.dwellingMinimumRule.version,
        applicability: item.dwellingMinimumRule.applicability } }];
    if (item.groupedCountRule) {
      const rule = item.groupedCountRule;
      const profile = groupedCountProfiles[rule.profile];
      return [{ ...base, files: ['project_metadata.json', 'engineering_evidence.json'],
        fields: ['project_number', `countInventories.${rule.profile}`, 'expectedGroupCount', 'groups.expectedCount',
          ...profile.checks.map(check => `members.checks.${check}`), 'applicability', ...(rule.semantics ? ['ruleBinding'] : [])],
        advice: `确认整项目的${profile.group}范围及独立核定总数，逐组补齐${profile.member}清单和工程条件的复核来源。`,
        scope: { ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability } }];
    }
    if (item.conditionalRequirementRule) return [{ ...base, files: ['<楼层>/window.csv', 'project_metadata.json', 'engineering_evidence.json'],
      fields: ['逐外窗适用性和 windowKind', 'window.sill-clear-height', 'windowSillBasis', 'measurementGroup', 'windowGuards'],
      advice: '以室内完成地面为普通外窗和落地窗的起算面，飘窗核对可踏面。可在外窗窗台与防护复核中保存量测和同部位的防护状态及来源。',
      scope: { ruleId: item.conditionalRequirementRule.id, ruleVersion: item.conditionalRequirementRule.version,
        applicability: item.conditionalRequirementRule.applicability } }];
    if (item.roomPlacementRule) return [{ ...base, files: ['<楼层>/space.csv', 'project_metadata.json', 'engineering_evidence.json'],
      fields: ['roomPlacement.object', 'roomPlacement.use', 'roomPlacement.position', 'roomPlacement.source',
        'roomPlacement.provisions', '逐房间适用性'],
      advice: '用设计剖面和室外设计地面资料复核房间所处位置。对半地下室逐项核对布局、通风、防潮、排水和安全防护，并记录每项来源。',
      scope: { ruleId: item.roomPlacementRule.id, ruleVersion: item.roomPlacementRule.version,
        applicability: item.roomPlacementRule.applicability } }];
    return [];
  });
}
