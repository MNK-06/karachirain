// Karachi Rain flood model. Same rules as scripts/prep.py (city view):
// rain falls on a grid of ground heights, water moves to lower neighbours,
// drain cells remove water up to their capacity, buildings lose value by peak depth.

export const CURVE_D = [0, 0.5, 1, 1.5, 2, 3, 4, 5, 6];
// EU JRC global depth-damage curve, Asia residential (approximate values)
export const CURVE_F = [0, 0.33, 0.49, 0.62, 0.72, 0.87, 0.93, 0.98, 1.0];

export function damageFraction(d: number): number {
  if (d <= 0.05) return 0;
  for (let i = 1; i < CURVE_D.length; i++) {
    if (d <= CURVE_D[i]) {
      const t = (d - CURVE_D[i - 1]) / (CURVE_D[i] - CURVE_D[i - 1]);
      return CURVE_F[i - 1] + t * (CURVE_F[i] - CURVE_F[i - 1]);
    }
  }
  return 1;
}

export type Segment = {
  id: number; name: string; part?: number; cls: string; src?: "osm" | "ned"; w?: number | null; d?: number | null; lengthKm: number; capMm: number;
  cells: number[]; coords: [number, number][];
};
export type LiveMeta = { bounds: [number, number, number, number]; w: number; h: number; cellM: number; streetMm?: number; catchM?: number; baseBlockage?: number; segments: Segment[] };

export const STEPS = 360;
export const RAIN_STEPS = 160;
const K = 0.25;
const INFIL = 0.1;

export class FloodSim {
  w: number; h: number; n: number;
  z: Float32Array; water: Float32Array; hmax: Float32Array; cap: Float32Array;
  private S: Float32Array; private tot: Float32Array; private q: Float32Array[];
  step = 0; rainMm = 0;

  constructor(z: Float32Array, w: number, h: number) {
    this.w = w; this.h = h; this.n = w * h; this.z = z;
    this.water = new Float32Array(this.n); this.hmax = new Float32Array(this.n);
    this.cap = new Float32Array(this.n); this.S = new Float32Array(this.n);
    this.tot = new Float32Array(this.n);
    this.q = [0, 1, 2, 3].map(() => new Float32Array(this.n));
  }

  /** capMetres: water (m) each drain cell can remove per step */
  reset(rainMm: number, capMetres: Float32Array) {
    this.water.fill(0); this.hmax.fill(0); this.step = 0; this.rainMm = rainMm;
    this.cap.set(capMetres);
  }

  get done() { return this.step >= STEPS; }

  advance(nSteps: number) {
    const { w, h, n, z, water, hmax, cap, S, tot, q } = this;
    const r = (this.rainMm / 1000) * (1 - INFIL) / RAIN_STEPS;
    const [qN, qS, qW, qE] = q;
    for (let k = 0; k < nSteps && this.step < STEPS; k++, this.step++) {
      if (this.step < RAIN_STEPS) for (let i = 0; i < n; i++) water[i] += r;
      for (let i = 0; i < n; i++) S[i] = z[i] + water[i];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x; const s = S[i];
          let a = 0, b = 0, c = 0, d = 0;
          if (y > 0) { const v = s - S[i - w]; if (v > 0) a = v * K; }
          if (y < h - 1) { const v = s - S[i + w]; if (v > 0) b = v * K; }
          if (x > 0) { const v = s - S[i - 1]; if (v > 0) c = v * K; }
          if (x < w - 1) { const v = s - S[i + 1]; if (v > 0) d = v * K; }
          let t = a + b + c + d;
          if (t > water[i]) { const sc = water[i] / t; a *= sc; b *= sc; c *= sc; d *= sc; t = water[i]; }
          qN[i] = a; qS[i] = b; qW[i] = c; qE[i] = d; tot[i] = t;
        }
      }
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          let v = water[i] - tot[i];
          if (y < h - 1) v += qN[i + w];
          if (y > 0) v += qS[i - w];
          if (x < w - 1) v += qW[i + 1];
          if (x > 0) v += qE[i - 1];
          v -= cap[i];
          if (v < 0) v = 0;
          if (y === 0 || y === h - 1 || x === 0 || x === w - 1) v = 0;
          water[i] = v;
          if (v > hmax[i]) hmax[i] = v;
        }
      }
    }
  }
}

export function totalDamage(hmax: Float32Array, bCell: Int32Array, bArea: Float32Array, valuePerM2: number) {
  let sum = 0, wet = 0;
  for (let j = 0; j < bCell.length; j++) {
    const f = damageFraction(hmax[bCell[j]]);
    if (f > 0) { sum += f * bArea[j] * valuePerM2; wet++; }
  }
  return { rs: sum, wet };
}
