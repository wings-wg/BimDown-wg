// Independent arithmetic replay for locally generated, validated simple polygons.
// Run with node scripts/check-dataset-geometry.mjs <review-dir>.
import assert from 'node:assert/strict';
import { createReadStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

function segments(rings) {
  return rings.flatMap(ring => {
    assert.deepEqual(ring[0], ring.at(-1));
    return ring.slice(1).flatMap(([x2, y2], i) => {
      const [x1, y1] = ring[i];
      if (x1 === x2) return [];
      const slope = (y2 - y1) / (x2 - x1);
      return [{ left: Math.min(x1, x2), right: Math.max(x1, x2), slope, y: x => y1 + slope * (x - x1) }];
    });
  });
}

// Even-odd intervals on a vertical line account for holes regardless of winding.
function intervals(edges, x) {
  const cuts = edges.filter(e => e.left < x && x < e.right).map(e => e.y(x)).sort((a, b) => a - b);
  assert.equal(cuts.length % 2, 0, 'odd number of crossings');
  return cuts.filter((_, i) => i % 2 === 0).map((lo, i) => [lo, cuts[2 * i + 1]]);
}

function area(left, right) {
  const a = segments(left), b = right ? segments(right) : [];
  const events = new Set([...a, ...b].flatMap(e => [e.left, e.right]));
  for (const u of a) for (const v of b) {
    const start = Math.max(u.left, v.left), end = Math.min(u.right, v.right);
    if (start >= end || u.slope === v.slope) continue;
    const x = start + (v.y(start) - u.y(start)) / (u.slope - v.slope);
    if (start < x && x < end) events.add(x);
  }
  // Between consecutive vertices and intersections the common section length is linear.
  const xs = [...events].sort((x, y) => x - y);
  let sum = 0;
  for (let i = 1; i < xs.length; i++) {
    const x = (xs[i - 1] + xs[i]) / 2;
    if (x === xs[i - 1] || x === xs[i]) continue;
    const ranges = right ? intervals(b, x) : [[-Infinity, Infinity]];
    for (const [lo, hi] of intervals(a, x)) for (const [min, max] of ranges)
      sum += Math.max(0, Math.min(hi, max) - Math.max(lo, min)) * (xs[i] - xs[i - 1]);
  }
  return sum;
}

const dir = process.argv[2];
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
assert.ok(['revit-room-finish-xy@1', 'ifc-space-footprint-xy@1'].includes(manifest.geometry.method),
  'unsupported geometry method: ' + manifest.geometry.method);
const counts = { 'footprint-area': 0, 'projection-area': 0, 'higher-level': 0 };
let maxError = 0;
const lines = createInterface({ input: createReadStream(join(dir, 'candidates.jsonl')), crlfDelay: Infinity });
for await (const line of lines) {
  const { kind, evidence, answer, question } = JSON.parse(line);
  if (!Object.hasOwn(counts, kind)) continue;
  counts[kind]++;
  if (kind === 'higher-level') {
    const [a, b] = evidence.pair;
    assert.ok(Number.isFinite(a.projectElevationM) && Number.isFinite(b.projectElevationM));
    assert.notEqual(a.projectElevationM, b.projectElevationM);
    assert.equal(answer, a.projectElevationM > b.projectElevationM ? a.room : b.room, question);
    continue;
  }
  const result = kind === 'footprint-area' ? area(evidence.ringsM) :
    area(evidence.footprints[0].ringsM, evidence.footprints[1].ringsM);
  assert.ok(Number.isFinite(answer) && Math.abs(result - answer) <= 5.01e-7, question + ' ' + result + ' vs ' + answer);
  maxError = Math.max(maxError, Math.abs(result - answer));
}
for (const [key, count] of Object.entries(counts)) assert.equal(count, manifest.byKind[key] ?? 0);
assert.ok(counts['footprint-area'] > 0, 'No room geometry to verify');
console.log({ counts, maxErrorM2: maxError });
