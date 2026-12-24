/// <reference lib="webworker" />
import { FloodSim, LiveMeta, totalDamage, STEPS } from "./sim";

type Init = { type: "init"; ground: ArrayBuffer; meta: LiveMeta; bCell: Int32Array; bArea: Float32Array; valuePerM2: number; baseBlockage: number };
let sim: FloodSim; let meta: LiveMeta; let bCell: Int32Array; let bArea: Float32Array;
let valuePerM2 = 8000;
let drainOwner: Int32Array; // segment id per cell (-1 none)
let catchOwner: Int32Array; let catchDist: Int32Array; // nearest nala stretch for side drains
let runToken = 0;

function capFor(blockage: number[], planted: number[][]): Float32Array {
  const cap = new Float32Array(sim.n);
  const scale = 15 / meta.cellM / 1000;
  const street = (meta.streetMm ?? 1.2) / 1000, reach = Math.round((meta.catchM ?? 1200) / meta.cellM);
  for (let i = 0; i < sim.n; i++) {
    const o = catchOwner[i];
    if (o >= 0 && catchDist[i] <= reach) cap[i] = street * (1 - blockage[o]);
  }
  for (const s of meta.segments) {
    const c = s.capMm * scale * (1 - blockage[s.id]);
    for (const i of s.cells) cap[i] = Math.max(cap[i], c);
  }
  const { w, h } = sim; const R = 15;
  for (const p of planted) for (const i of p) {
    cap[i] = Math.max(cap[i], 40 * scale);
    const x0 = i % w, y0 = (i / w) | 0;
    for (let y = Math.max(0, y0 - R); y <= Math.min(h - 1, y0 + R); y++)
      for (let x = Math.max(0, x0 - R); x <= Math.min(w - 1, x0 + R); x++) cap[y * w + x] = Math.max(cap[y * w + x], street);
  }
  return cap;
}

function runHeadless(rain: number, blockage: number[], planted: number[][]) {
  sim.reset(rain, capFor(blockage, planted));
  sim.advance(STEPS);
  return { hmax: sim.hmax.slice(), ...totalDamage(sim.hmax, bCell, bArea, valuePerM2) };
}

function nearAvg(hmax: Float32Array, cells: number[], r: number) {
  const { w, h } = sim; let s = 0, n = 0;
  for (const i of cells) {
    const x0 = i % w, y0 = (i / w) | 0;
    for (let y = Math.max(0, y0 - r); y <= Math.min(h - 1, y0 + r); y++)
      for (let x = Math.max(0, x0 - r); x <= Math.min(w - 1, x0 + r); x++) {
        if (drainOwner[y * w + x] >= 0) continue; s += hmax[y * w + x]; n++;
      }
  }
  return n ? s / n : 0;
}

/** Cheapest route from a low spot to the nearest existing nala. Ground higher than the start costs more, because the drain must be dug deeper. */
function tracePath(start: number): number[] {
  const { w, h, z } = sim; const cost = new Float32Array(sim.n).fill(Infinity); const from = new Int32Array(sim.n).fill(-1);
  const buckets: number[][] = [[start]]; cost[start] = 0; let end = -1;
  for (let b = 0; b < buckets.length && end < 0; b++) for (const i of buckets[b] ?? []) {
    if (Math.floor(cost[i] * 4) !== b) continue; // a cheaper way was found since
    if (drainOwner[i] >= 0) { end = i; break; }
    const x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy; if ((!dx && !dy) || nx < 1 || ny < 1 || nx >= w - 1 || ny >= h - 1) continue;
      const j = ny * w + nx; const c = cost[i] + Math.hypot(dx, dy) * (1 + Math.max(0, z[j] - z[start]));
      if (c < cost[j]) { cost[j] = c; from[j] = i; (buckets[Math.floor(c * 4)] ??= []).push(j); }
    }
  }
  const path: number[] = []; for (let i = end; i >= 0; i = from[i]) path.push(i);
  return path.reverse();
}

function pathKm(path: number[]) {
  let c = 0; for (let k = 1; k < path.length; k++) { const d = Math.abs(path[k] - path[k - 1]); c += d === 1 || d === sim.w ? 1 : Math.SQRT2; }
  return c * meta.cellM / 1000;
}

function findPlantSpots(hmaxClean: Float32Array) {
  const { w, h } = sim;
  // distance (in cells) to nearest drain, via BFS
  const dist = new Int32Array(sim.n).fill(1e9); const qq: number[] = [];
  for (let i = 0; i < sim.n; i++) if (drainOwner[i] >= 0) { dist[i] = 0; qq.push(i); }
  for (let qi = 0; qi < qq.length; qi++) {
    const i = qq[qi], x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx; if (dist[j] > dist[i] + 1) { dist[j] = dist[i] + 1; qq.push(j); }
    }
  }
  // damage per cell under clean nalas
  const cellDmg = new Float32Array(sim.n);
  for (let j = 0; j < bCell.length; j++) {
    const d = hmaxClean[bCell[j]]; if (d > 0.05) cellDmg[bCell[j]] += d * bArea[j];
  }
  // score 7x7 windows far from drains
  const spots: { cell: number; score: number }[] = [];
  const R = 3;
  for (let y = R + 2; y < h - R - 2; y += 2) for (let x = R + 2; x < w - R - 2; x += 2) {
    const i = y * w + x; if (dist[i] < 5 || hmaxClean[i] < 0.25) continue;
    let s = 0; for (let yy = y - R; yy <= y + R; yy++) for (let xx = x - R; xx <= x + R; xx++) s += cellDmg[yy * w + xx];
    spots.push({ cell: i, score: s });
  }
  spots.sort((a, b) => b.score - a.score);
  const picked: number[] = [];
  for (const s of spots) {
    const x = s.cell % w, y = (s.cell / w) | 0;
    if (picked.every(p => Math.hypot((p % w) - x, ((p / w) | 0) - y) > 25)) picked.push(s.cell);
    if (picked.length >= 3) break;
  }
  return picked.map(c => ({ cell: c, path: tracePath(c) })).filter(s => s.path.length > 1);
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === "init") {
    const d = m as Init; meta = d.meta; bCell = d.bCell; bArea = d.bArea; valuePerM2 = d.valuePerM2;
    sim = new FloodSim(new Float32Array(d.ground), meta.w, meta.h);
    drainOwner = new Int32Array(sim.n).fill(-1);
    for (const s of meta.segments) for (const i of s.cells) drainOwner[i] = s.id;
    catchOwner = drainOwner.slice(); catchDist = new Int32Array(sim.n).fill(1e9);
    const q: number[] = []; for (let i = 0; i < sim.n; i++) if (drainOwner[i] >= 0) { catchDist[i] = 0; q.push(i); }
    for (let k = 0; k < q.length; k++) {
      const i = q[k], x = i % meta.w, y = (i / meta.w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= meta.w || ny >= meta.h) continue;
        const j = ny * meta.w + nx; if (catchDist[j] > catchDist[i] + 1) { catchDist[j] = catchDist[i] + 1; catchOwner[j] = catchOwner[i]; q.push(j); }
      }
    }
    (self as any).postMessage({ type: "ready" });
  } else if (m.type === "setValue") {
    valuePerM2 = m.valuePerM2;
  } else if (m.type === "analyze") {
    // Rank every nala stretch: rerun the rain with only that stretch cleaned.
    const rain: number = m.rain; const base: number[] = m.blockage; const planted: number[][] = m.planted ?? [];
    const baseRun = runHeadless(rain, base, planted);
    const clean = runHeadless(rain, base.map(() => 0), planted);
    const ranks: any[] = [];
    for (const s of meta.segments) {
      if (base[s.id] <= 0) { ranks.push({ id: s.id, saved: 0 }); continue; }
      const b = base.slice(); b[s.id] = 0;
      const r = runHeadless(rain, b, planted);
      ranks.push({ id: s.id, saved: baseRun.rs - r.rs, wetAfter: r.wet });
      (self as any).postMessage({ type: "progress", done: ranks.length, total: meta.segments.length });
    }
    // Mode B: flag stretches where water still stands next to a clean nala (too small) vs. only when choked
    const flags = meta.segments.map(s => {
      const nb = nearAvg(baseRun.hmax, s.cells, 3), nc = nearAvg(clean.hmax, s.cells, 3);
      return { id: s.id, depthBlocked: nb, depthClean: nc, verdict: nc > 0.3 ? "too_small" : nb > 0.2 && nc < nb * 0.7 ? "choked" : "ok" };
    });
    // Mode A: places where water collects but there is no nala
    const spots = findPlantSpots(clean.hmax);
    const plantResults = spots.map(sp => {
      const r = runHeadless(rain, base, [...planted, sp.path]);
      return { ...sp, saved: baseRun.rs - r.rs, lengthKm: pathKm(sp.path) };
    });
    (self as any).postMessage({ type: "analysis", base: { rs: baseRun.rs, wet: baseRun.wet }, clean: { rs: clean.rs, wet: clean.wet }, ranks, flags, plant: plantResults });
  } else if (m.type === "run") {
    // Animated run: posts water frames while the rain falls.
    const token = ++runToken;
    sim.reset(m.rain, capFor(m.blockage, m.planted ?? []));
    const perTick = m.fast ? 6 : 2;
    while (!sim.done && token === runToken) {
      sim.advance(perTick);
      const dmg = totalDamage(sim.hmax, bCell, bArea, valuePerM2);
      const frame = sim.water.slice(); const peak = sim.hmax.slice();
      (self as any).postMessage({ type: "frame", run: m.id, step: sim.step, water: frame, hmax: peak, rs: dmg.rs, wet: dmg.wet, done: sim.done }, [frame.buffer, peak.buffer]);
      await new Promise(r => setTimeout(r, 33));
    }
  } else if (m.type === "stop") {
    runToken++;
  }
};
