import { diagnose, executeRule, type Diagnostic, type EngineeringDatum, type EngineeringRule } from './index.js';
import { diagnoseAreaAllocation, executeAreaAllocation, type AreaAllocationCase } from './allocation.js';
import { diagnoseSpaceOverlap, executeSpaceOverlap, type SpaceOverlapCase } from './overlap.js';
import { hasSlabThicknessSource } from './slab-thickness-rule.js';

export type EngineeringCase = AreaAllocationCase | SpaceOverlapCase | {
  tool?: undefined;
  rule: EngineeringRule;
  datum?: EngineeringDatum;
};
export type EngineeringBatch = { cases: EngineeringCase[] };
export type EngineeringToolContract = {
  id: string;
  version: number;
  requires: readonly string[];
};

type Result = ReturnType<typeof executeRule> | ReturnType<typeof executeAreaAllocation> | ReturnType<typeof executeSpaceOverlap>;
type BoundTool = {
  contract: EngineeringToolContract;
  diagnose: () => Diagnostic;
  execute: () => Result;
};

function bindTool(item: EngineeringCase): BoundTool {
  if (!item || typeof item !== 'object') throw new Error('Invalid engineering case');
  switch (item.tool) {
    case 'area-allocation':
      return {
        contract: { id: 'area-allocation', version: 1, requires: ['modelVersion', 'unit', 'input'] },
        diagnose: () => diagnoseAreaAllocation(item),
        execute: () => executeAreaAllocation(item),
      };
    case 'space-overlap':
      return {
        contract: { id: 'space-overlap', version: 1, requires: ['rule', 'modelVersion', 'frame', 'unit', 'footprints'] },
        diagnose: () => diagnoseSpaceOverlap(item),
        execute: () => executeSpaceOverlap(item),
      };
    case undefined:
      if (hasSlabThicknessSource(item.rule)) throw new Error('楼板规则 v1 须通过 engineering-slab-thickness 执行顶底高程差计划。');
      return {
        contract: { id: 'scalar-threshold', version: 1, requires: ['rule', 'datum'] },
        diagnose: () => diagnose(item.rule, item.datum),
        execute: () => executeRule(item.rule, item.datum),
      };
    default: throw new Error('Unsupported engineering tool');
  }
}

function bindBatch(batch: EngineeringBatch) {
  if (!Array.isArray(batch?.cases)) throw new Error('Expected cases array');
  return batch.cases.map(bindTool);
}

export function diagnoseEngineeringBatch(batch: EngineeringBatch) {
  const results = bindBatch(batch).map(({ contract, diagnose: admission }) => {
    const { status, reason } = admission();
    return { tool: contract, status, reason };
  });
  return { version: 1 as const, results };
}

/** Only compiled tool implementations are callable. Each rechecks admission before calculating. */
export function runEngineeringBatch(batch: EngineeringBatch) {
  return { version: 1 as const, results: bindBatch(batch).map(tool => tool.execute()) };
}
