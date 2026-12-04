import { describe, expect, it } from 'vitest';
import { comparePublishedPropertyResults, type PublishedPropertyResults } from './property-published-results.js';

const unit = { unitId: '2/201', internalM2: 142.96, sharedM2: 45.19, totalM2: 188.15, coefficient: '.316063' };
const published: PublishedPropertyResults = { buildingId: 'B', source: '显示精度算例', coverage: 'partial', sharedLedgerM2: 90, units: [unit] };
const roster = new Set(['1/201', '2/201']);

describe('公布成果对账', () => {
  it('在逐级复算前核对公布系数显示值，抽查时保留全幢台账比较待核', () => {
    const checked = comparePublishedPropertyResults(published, 'B', roster);
    expect(checked).toMatchObject({ status: 'differences', calculationAvailable: false, listedSharedM2: 45.19,
      rows: [{ byDisplayedCoefficient: { shareM2: 45.18, differenceM2: -0.01 } }] });
    expect(checked).not.toHaveProperty('ledgerDifferenceM2', -44.81);
  });

  it('识别错幢、重复单元、无效系数及全量覆盖缺户', () => {
    expect(comparePublishedPropertyResults(published, 'C', roster)).toMatchObject({ status: 'pending', rows: [] });
    expect(comparePublishedPropertyResults({ ...published, coverage: 'complete' }, 'B', roster))
      .toMatchObject({ status: 'pending', diagnostics: [expect.stringContaining('缺少本幢权属单元')] });
    expect(comparePublishedPropertyResults({ ...published, units: [{ ...unit, coefficient: ' ' }, unit] }, 'B', roster))
      .toMatchObject({ status: 'pending', diagnostics: [expect.stringContaining('无效'), expect.stringContaining('重复')] });
  });
});
