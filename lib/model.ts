// One area of the city with its drains. Used by the app (in a worker) and by scripts/precompute.ts.
import { FloodSim, damageFraction, totalDamage, STEPS, type LiveMeta } from "./sim";

/** What has been done to an area. `blockage` is 0 (clean) to 1 for each drain part, `nalas` are new drains as cell paths, `manholes` are cells. */
export type Works = { blockage: number[]; nalas: number[][]; manholes: number[] };
/** One street manhole with a grate takes in about 50 litres a second (assumption). One model step is 9 minutes and one cell is 225 m². */
const MANHOLE_M = 50 / 1000 * 540 / 225;

export class AreaModel {
  sim: FloodSim; owner: Int32Array; near: Int32Array; dist: Int32Array;
  constructor(ground: Float32Array, public meta: LiveMeta, public bCell: Int32Array, public bArea: Float32Array, public valuePerM2: number) {
    const { w, h } = meta; this.sim = new FloodSim(ground, w, h); const n = w * h;
    this.owner = new Int32Array(n).fill(-1); for (const s of meta.segments) for (const i of s.cells) this.owner[i] = s.id;
    this.near = this.owner.slice(); this.dist = new Int32Array(n).fill(1e9);
    const q: number[] = []; for (let i = 0; i < n; i++) if (this.owner[i] >= 0) { this.dist[i] = 0; q.push(i); }
    for (let k = 0; k < q.length; k++) {
      const i = q[k], x = i % w, y = (i / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx; if (this.dist[j] > this.dist[i] + 1) { this.dist[j] = this.dist[i] + 1; this.near[j] = this.near[i]; q.push(j); }
      }
    }
  }

  caps({ blockage, nalas, manholes }: Works): Float32Array {
    const { meta, sim } = this; const { w, h } = sim; const cap = new Float32Array(sim.n); const scale = 15 / meta.cellM / 1000;
    const street = (meta.streetMm ?? 1.2) / 1000, reach = Math.round((meta.catchM ?? 1200) / meta.cellM);
    for (let i = 0; i < sim.n; i++) { const o = this.near[i]; if (o >= 0 && this.dist[i] <= reach) cap[i] = street * (1 - blockage[o]); }
    for (const s of meta.segments) { const c = s.capMm * scale * (1 - blockage[s.id]); for (const i of s.cells) cap[i] = Math.max(cap[i], c); }
    const R = 15;
    for (const p of nalas) for (const i of p) {
      cap[i] = Math.max(cap[i], 40 * scale); const x0 = i % w, y0 = (i / w) | 0;
      for (let y = Math.max(0, y0 - R); y <= Math.min(h - 1, y0 + R); y++) for (let x = Math.max(0, x0 - R); x <= Math.min(w - 1, x0 + R); x++) cap[y * w + x] = Math.max(cap[y * w + x], street);
    }
    for (const i of manholes) cap[i] += MANHOLE_M;
    return cap;
  }

  start(rain: number, works: Works) { this.sim.reset(rain, this.caps(works)); }
  damage() { return totalDamage(this.sim.hmax, this.bCell, this.bArea, this.valuePerM2); }
  run(rain: number, works: Works) { this.start(rain, works); this.sim.advance(STEPS); return { peak: this.sim.hmax.slice(), ...this.damage() }; }

  /** Damage per cell for a given peak depth. */
  cellDamage(peak: Float32Array) {
    const d = new Float32Array(this.sim.n);
    for (let j = 0; j < this.bCell.length; j++) { const c = this.bCell[j]; d[c] += damageFraction(peak[c]) * this.bArea[j] * this.valuePerM2; }
    return d;
  }

  /** Cheapest route from a low spot to the nearest drain. Ground higher than the start costs more, because the nala must be dug deeper. */
  route(start: number): number[] {
    const { w, h, z } = this.sim; const cost = new Float32Array(this.sim.n).fill(Infinity), from = new Int32Array(this.sim.n).fill(-1);
    const buckets: number[][] = [[start]]; cost[start] = 0; let end = -1;
    for (let b = 0; b < buckets.length && end < 0; b++) for (const i of buckets[b] ?? []) {
      if (Math.floor(cost[i] * 4) !== b) continue; // a cheaper way was found since
      if (this.owner[i] >= 0) { end = i; break; }
      const x = i % w, y = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy; if ((!dx && !dy) || nx < 1 || ny < 1 || nx >= w - 1 || ny >= h - 1) continue;
        const j = ny * w + nx, c = cost[i] + Math.hypot(dx, dy) * (1 + Math.max(0, z[j] - z[start]));
        if (c < cost[j]) { cost[j] = c; from[j] = i; (buckets[Math.floor(c * 4)] ??= []).push(j); }
      }
    }
    const path: number[] = []; for (let i = end; i >= 0; i = from[i]) path.push(i);
    return path.reverse();
  }
  km(path: number[]) {
    let c = 0; for (let k = 1; k < path.length; k++) { const d = Math.abs(path[k] - path[k - 1]); c += d === 1 || d === this.sim.w ? 1 : Math.SQRT2; }
    return c * this.meta.cellM / 1000;
  }
}
