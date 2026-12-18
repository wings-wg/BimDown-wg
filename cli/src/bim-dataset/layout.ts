import { fixtureIfc, type FixtureWall, type FixtureDoor, type FixtureSpace } from '../ifc-import/fixture.test-util.js';

export function syntheticLayout(index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= 512) throw Error('布局索引超出范围');
  const walls: FixtureWall[] = [], doors: FixtureDoor[] = [];
  const spaces: (FixtureSpace & { wallIndices: number[]; doorIndices: number[] })[] = [];
  const neighbors: number[][] = [];
  const mode = ['chain', 'branch', 'loop'][Math.floor(index / 3) % 3];
  const columns = (mode === 'branch' ? 3 : 2) + index % 3;
  const width = columns * 3600 + 50 * (index % 13);
  const depth = 7000 + 75 * (index % 17);
  const height = 3200 + 100 * (index % 4);
  const thickness = 200;
  function floor(upper: boolean, xs: number[], ys: number[]) {
    const start = spaces.length, cols = xs.length - 1;
    for (let r = 0; r < ys.length - 1; r++) for (let c = 0; c < cols; c++) {
      const id = spaces.length;
      neighbors.push([]);
      spaces.push({ upper, footprintOnly: true, name: 'Room', number: String(101 + id),
        x0: xs[c] + 100, x1: xs[c+1] - 100, y0: ys[r] + 100, y1: ys[r+1] - 100,
        wallIndices: [], doorIndices: [] });
      function add(from: [number,number], to: [number,number], other?: number, connect = false) {
        const wall = walls.push({ from, to, upper, thickness }) - 1;
        spaces[id].wallIndices.push(wall);
        if (other === undefined) return;
        spaces[other].wallIndices.push(wall);
        if (!connect) return;
        const door = doors.push({ wall, at: Math.hypot(to[0]-from[0], to[1]-from[1])/2,
          width: 800 + 50*((index + id) % 6), height: 2100 }) - 1;
        spaces[id].doorIndices.push(door);
        spaces[other].doorIndices.push(door);
        neighbors[id].push(other);
        neighbors[other].push(id);
      }
      add([xs[c],ys[r]], [xs[c],ys[r+1]], c ? id-1 : undefined, !r || mode !== 'branch');
      add([xs[c],ys[r]], [xs[c+1],ys[r]], r ? id-cols : undefined,
        mode === 'branch' || c === cols-1 || (mode === 'loop' && c === 0));
      if (c === cols-1) add([xs[c+1],ys[r]], [xs[c+1],ys[r+1]]);
      if (r === ys.length-2) add([xs[c],ys[r+1]], [xs[c+1],ys[r+1]]);
    }
    return spaces.slice(start);
  }
  const lower = floor(false, Array.from({ length: columns+1 }, (_,i) => Math.round(i*width/columns)),
    [0, 3100 + 100*(index%8), depth]);
  const upper = floor(true, [0, Math.round(width/2) + 450, width], [0,depth]);
  const projections = lower.flatMap(a => upper.map(b =>
    Math.max(0, Math.min(a.x1,b.x1)-Math.max(a.x0,b.x0)) *
    Math.max(0, Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0)) / 1e6)).filter(n => n > 0);
  return { text: fixtureIfc({ walls, doors, spaces, upperStorey: height }), reference: {
    index, mode, columns, upperElevationMm: height, neighbors,
    originsMm: spaces.map(s => [s.x0 - 100, s.y0 - 100, s.upper ? height : 0]),
    doorRooms: doors.map((_,k) => spaces.flatMap((s,i) => s.doorIndices.includes(k) ? [i] : [])),
    footprintsM2: spaces.map(s => (s.x1-s.x0)*(s.y1-s.y0)/1e6),
    doorWidthsMm: doors.map(d => d.width), projectionsM2: projections,
  } };
}
