// File formats of one detailed area (written by scripts/prep.py and scripts/precompute.ts).
import type { LiveMeta } from "./sim";

export type Buildings = { n: number; area: Float32Array; cell: Int32Array; pts: Int16Array; count: Uint8Array; height: Uint8Array };
export function readBuildings(b: ArrayBuffer): Buildings {
  const n = new Uint32Array(b, 0, 1)[0]; const nPts = (b.byteLength - 4 - n * 10) / 2; let o = 4;
  const area = new Float32Array(b, o, n); o += n * 4; const cell = new Int32Array(b, o, n); o += n * 4;
  const pts = new Int16Array(b, o, nPts); o += nPts * 2; const count = new Uint8Array(b, o, n); o += n;
  return { n, area, cell, pts, count, height: new Uint8Array(b, o, n) };
}
/** One street part: name index, class index, length m, fall cm, nearest drain part, distance to it m, then x,y points in decimetres from the middle, running downhill. */
export type Streets = { names: string[]; classes: string[]; parts: number[][] };
export type FixKind = "clean" | "nala" | "manhole";
export type Option = { kind: FixKind; saved: number; spotAfter: number; clean?: number[]; path?: number[]; km?: number; manholes?: number[] };
export type Spot = {
  id: number; ring: [number, number][]; at: [number, number]; name: string; rs: number; wet: number; depth: number; drainM: number; streets: number;
  best: FixKind; options: Option[];
};
export type Plan = { base: { rs: number; wet: number }; clean: { rs: number; wet: number }; all: { rs: number; wet: number }; ranks: { id: number; saved: number }[]; spots: Spot[] };
export type AreaMeta = LiveMeta & { id: string; name: string };

const RE = 6371008.8, rad = Math.PI / 180;
/** Metres east and north of the middle of an area, and back. Must match prep.py. */
export function frame([x0, y0, x1, y1]: [number, number, number, number]) {
  const lon0 = (x0 + x1) / 2, lat0 = (y0 + y1) / 2, k = Math.cos(lat0 * rad), my = (la: number) => Math.asinh(Math.tan(la * rad)), m0 = my(lat0);
  return {
    local: (lon: number, lat: number): [number, number] => [(lon - lon0) * rad * RE * k, (my(lat) - m0) * RE * k],
    lngLat: (x: number, y: number): [number, number] => [lon0 + x / (rad * RE * k), Math.atan(Math.sinh(y / (RE * k) + m0)) / rad],
  };
}
export function cellAt(m: LiveMeta, lon: number, lat: number) {
  const [x0, y0, x1, y1] = m.bounds; const c = Math.floor((lon - x0) / (x1 - x0) * m.w), r = Math.floor((y1 - lat) / (y1 - y0) * m.h);
  return c < 1 || r < 1 || c >= m.w - 1 || r >= m.h - 1 ? -1 : r * m.w + c;
}
export function cellLngLat(m: LiveMeta, i: number): [number, number] {
  const [x0, y0, x1, y1] = m.bounds; return [x0 + ((i % m.w) + 0.5) * (x1 - x0) / m.w, y1 - (Math.floor(i / m.w) + 0.5) * (y1 - y0) / m.h];
}
