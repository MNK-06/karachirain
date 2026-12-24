// For one area: finds the spots with the most damage and tests three fixes on each with the app's own flood model.
// Run for every area after changing the model or the data: npm run precompute
import { readFileSync, writeFileSync } from "fs";
import { MANHOLE_REACH_M, DEFAULTS } from "../lib/config";
import { AreaModel, type Works } from "../lib/model";
import { cellLngLat, frame, readBuildings, type AreaMeta, type Option, type Plan, type Spot, type Streets } from "../lib/area";

const RAIN = 223.5, R = 235, MAX_SPOTS = 8;
const dir = `public/data/areas/${process.argv[2]}/`;
const buf = (f: string) => { const b = readFileSync(dir + f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const meta: AreaMeta = JSON.parse(readFileSync(dir + "meta.json", "utf8")); const streets: Streets = JSON.parse(readFileSync(dir + "streets.json", "utf8"));
const b = readBuildings(buf("buildings.bin")); const m = new AreaModel(new Float32Array(buf("ground.bin")), meta, b.cell, b.area, DEFAULTS.valuePerM2);
const { w, h } = meta, n = w * h, F = frame(meta.bounds);
const none: Works = { blockage: meta.segments.map(() => DEFAULTS.baseBlockage), nalas: [], manholes: [] };

const base = m.run(RAIN, none), clean = m.run(RAIN, { ...none, blockage: none.blockage.map(() => 0) }), dmg = m.cellDamage(base.peak);
const ranks = meta.segments.map(s => ({ id: s.id, saved: Math.round(base.rs - m.run(RAIN, { ...none, blockage: none.blockage.map((x, i) => i === s.id ? 0 : x) }).rs) }));

// street cells, and which streets pass through each hexagon
const xy = Array.from({ length: n }, (_, i) => F.local(...cellLngLat(meta, i)));
const hex = ([x, y]: [number, number]) => { // flat-top hexagon coordinates
  const q = (2 / 3 * x) / R, r = (-1 / 3 * x + Math.sqrt(3) / 3 * y) / R, s = -q - r; let a = Math.round(q), c = Math.round(r); const d = Math.round(s);
  const da = Math.abs(a - q), dc = Math.abs(c - r), dd = Math.abs(d - s); if (da > dc && da > dd) a = -c - d; else if (dc > dd) c = -a - d; return `${a},${c}`;
};
const [bx0, by0, bx1, by1] = meta.bounds; const onStreet = new Uint8Array(n); const hexStreets = new Map<string, Map<string, number>>(), hexParts = new Map<string, number>();
for (const p of streets.parts) {
  const seen = new Set<string>();
  for (let k = 6; k + 3 < p.length; k += 2) {
    const [ax, ay, cx, cy] = [p[k] / 10, p[k + 1] / 10, p[k + 2] / 10, p[k + 3] / 10]; const st = Math.max(1, Math.ceil(Math.hypot(cx - ax, cy - ay) / 8));
    for (let t = 0; t <= st; t++) {
      const x = ax + (cx - ax) * t / st, y = ay + (cy - ay) * t / st; const [lon, lat] = F.lngLat(x, y);
      const c = Math.floor((lon - bx0) / (bx1 - bx0) * w), r = Math.floor((by1 - lat) / (by1 - by0) * h); if (c >= 0 && r >= 0 && c < w && r < h) onStreet[r * w + c] = 1;
      const H = hex([x, y]); seen.add(H); const nm = streets.names[p[0]]; if (nm) { const M = hexStreets.get(H) ?? new Map(); M.set(nm, (M.get(nm) ?? 0) + 8 * (p[1] < 5 ? 2 : 1)); hexStreets.set(H, M); }
    }
  }
  seen.forEach(H => hexParts.set(H, (hexParts.get(H) ?? 0) + 1));
}
const cells = new Map<string, number[]>(); xy.forEach((p, i) => { const x = i % w, y = (i / w) | 0; if (x < 3 || y < 3 || x > w - 4 || y > h - 4) return; const k = hex(p); (cells.get(k) ?? cells.set(k, []).get(k)!).push(i); });
const sum = (cs: number[], d: Float32Array) => cs.reduce((a, i) => a + d[i], 0);
const wetIn = (cs: number[], peak: Float32Array) => { const s = new Set(cs); let k = 0; for (let j = 0; j < b.n; j++) if (s.has(b.cell[j]) && peak[b.cell[j]] > 0.05) k++; return k; };
const top = [...cells].map(([k, cs]) => ({ k, cs, rs: sum(cs, dmg) })).filter(z => z.rs > base.rs * 0.012).sort((a, c) => c.rs - a.rs).slice(0, MAX_SPOTS);

const cost = (o: Option) => o.kind === "clean" ? o.clean!.reduce((a, i) => a + meta.segments[i].lengthKm, 0) * DEFAULTS.cleanCostPerKm : o.kind === "nala" ? o.km! * DEFAULTS.newDrainCostPerKm : o.manholes!.length * DEFAULTS.manholeCost;
const apply = (o: Option, on: Works): Works => ({ blockage: on.blockage.map((x, i) => o.clean?.includes(i) ? 0 : x), nalas: o.path ? [...on.nalas, o.path] : on.nalas, manholes: o.manholes ? [...on.manholes, ...o.manholes] : on.manholes });
const used = new Set<string>();
const spots: Spot[] = top.map(({ k, cs, rs }, id) => {
  const [q, r] = k.split(",").map(Number), cx = 1.5 * R * q, cy = R * Math.sqrt(3) * (r + q / 2);
  const own = new Map<number, number>(); cs.forEach(i => { const o = m.near[i]; if (o >= 0 && m.dist[i] * 15 <= 1200) own.set(o, (own.get(o) ?? 0) + 1); });
  const options: Option[] = [];
  const test = (o: Omit<Option, "saved" | "spotAfter">) => { const out = m.run(RAIN, apply(o as Option, none)); options.push({ ...o, saved: Math.round(base.rs - out.rs), spotAfter: Math.round(sum(cs, m.cellDamage(out.peak))), ...(o.km ? { km: +o.km.toFixed(2) } : {}) }); };
  const parts = [...own].filter(([, c]) => c > cs.length * 0.1).sort((a, c) => c[1] - a[1]).slice(0, 5).map(([i]) => i); if (parts.length) test({ kind: "clean", clean: parts });
  // a manhole every 60 m on the streets where water stands deepest
  const holes: number[] = []; for (const i of cs.filter(i => onStreet[i] && base.peak[i] > 0.2).sort((a, c) => base.peak[c] - base.peak[a])) { if (holes.length >= 14) break; if (holes.every(j => Math.hypot(xy[i][0] - xy[j][0], xy[i][1] - xy[j][1]) >= 60)) holes.push(i); }
  if (holes.length && Math.min(...cs.map(i => m.dist[i])) * 15 <= MANHOLE_REACH_M) test({ kind: "manhole", manholes: holes });
  let low = cs[0], bestScore = -1; for (const i of cs) { let s = 0; for (const d of [0, 1, -1, w, -w, 2, -2, 2 * w, -2 * w]) s += dmg[i + d] ?? 0; s *= base.peak[i]; if (s > bestScore) { bestScore = s; low = i; } }
  const path = m.route(low); if (path.length >= 6) test({ kind: "nala", path, km: m.km(path) });
  // best = most money left after paying for it in one such storm, as long as it really helps this spot
  const good = options.filter(o => o.spotAfter < rs * 0.7); const best = (good.length ? good : options).slice().sort((a, c) => good.length ? (c.saved - cost(c)) - (a.saved - cost(a)) : a.spotAfter - c.spotAfter)[0];
  const nm = [...(hexStreets.get(k) ?? [])].sort((a, c) => c[1] - a[1]).map(x => x[0]).find(x => !used.has(x)) ?? ""; if (nm) used.add(nm);
  const deep = cs.filter(i => dmg[i] > 0).map(i => base.peak[i]).sort((a, c) => a - c);
  return {
    id, ring: Array.from({ length: 7 }, (_, a) => F.lngLat(cx + R * .97 * Math.cos(Math.PI / 3 * a), cy + R * .97 * Math.sin(Math.PI / 3 * a)).map(v => +v.toFixed(6)) as [number, number]),
    at: F.lngLat(cx, cy).map(v => +v.toFixed(6)) as [number, number], name: nm, rs: Math.round(rs), wet: wetIn(cs, base.peak), depth: +(deep[Math.floor(deep.length * .9)] ?? 0).toFixed(2),
    drainM: Math.round(Math.min(...cs.map(i => m.dist[i])) * 15), streets: hexParts.get(k) ?? 0, best: best.kind, options,
  };
});
const all = spots.reduce((on, s) => apply(s.options.find(o => o.kind === s.best)!, on), none), allRun = m.run(RAIN, all);
const o = ({ rs, wet }: { rs: number; wet: number }) => ({ rs: Math.round(rs), wet });
const plan: Plan = { base: o(base), clean: o(clean), all: o(allRun), ranks, spots };
writeFileSync(dir + "plan.json", JSON.stringify(plan));
const cr = (x: number) => (x / 1e7).toFixed(1); const bill = spots.reduce((a, s) => a + cost(s.options.find(x => x.kind === s.best)!), 0);
console.log(meta.name, "base", cr(base.rs), "all drains clean", cr(clean.rs), "plan", cr(allRun.rs), "costs", cr(bill), "\n  " + spots.map(s => `${s.name || "-"} ${cr(s.rs)}cr ${s.depth}m drain ${s.drainM}m best ${s.best}: ` + s.options.map(x => `${x.kind}${x.manholes ? x.manholes.length : x.km ?? x.clean!.length} saves ${cr(x.saved)} left ${cr(x.spotAfter)} cost ${cr(cost(x))}`).join(" | ")).join("\n  "));
