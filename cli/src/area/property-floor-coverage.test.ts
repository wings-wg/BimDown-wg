import { describe, expect, it } from 'vitest';
import { inspectPropertyFloorCoverage, type PropertyFloorCoverage } from './property-floor-coverage.js';

const input: PropertyFloorCoverage = {
  kind: 'property-floor-coverage', version: 1, buildingId: 'B1', source: '合成层名表',
  floors: [{ id: 'lv-2', label: '2层' }, { id: 'lv-3', label: '3层' }, { id: 'lv-4', label: '5层', aliases: ['5(4)'] }],
  rows: [{ id: 'stair', floorExpression: '2-3，5（4）层', publishedCount: 3, areaPerFloorM2: 10.33, source: '合成共有表' }],
};

describe('房产成果层次核对', () => {
  it('展开非连续层和显式括号别名', () => {
    expect(inspectPropertyFloorCoverage(input)).toMatchObject({
      status: 'matched', rows: [{ floorIds: ['lv-2', 'lv-3', 'lv-4'], adoptedM2: 30.99 }],
    });
  });
  it('保留缺层、重复引用、错误倍数及歧义别名', () => {
    const [row] = input.rows;
    const checked = inspectPropertyFloorCoverage({ ...input, rows: [
      { ...row, floorExpression: '2-5层' },
      { ...row, id: 'duplicate', floorExpression: '5,5(4)' },
      { ...row, id: 'count', floorExpression: '2-3' },
    ] });
    expect(checked.status).toBe('pending');
    expect(checked.rows.map(entry => entry.diagnostics[0])).toEqual([
      expect.stringContaining('4 缺少'), expect.stringContaining('重复引用'), expect.stringContaining('公布倍数'),
    ]);
    expect(() => inspectPropertyFloorCoverage({ ...input, floors: [...input.floors, { id: 'other', label: '５层' }] }))
      .toThrow('无法唯一');
  });
});
