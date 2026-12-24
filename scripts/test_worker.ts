// Checks the flood worker the way the app uses it, for every area: npm run test:model
import { readFileSync } from "fs";
import { DEFAULTS } from "../lib/config"; import { readBuildings } from "../lib/area";
const out: any[] = []; (globalThis as any).self = { postMessage: (m: any) => { out.push(m); } };
const ok = (name: string, t: boolean) => { console.log(t ? "ok  " : "FAIL", name); if (!t) process.exitCode = 1; };
async function main() {
  await import("../lib/flood.worker"); const on = (globalThis as any).self.onmessage; const root = "public/data/areas/";
  const only = process.argv.slice(2); // area ids, or nothing for all of them
  for (const { id } of JSON.parse(readFileSync("public/data/city/meta.json", "utf8")).areas) {
    if (only.length && !only.includes(id)) continue;
    const raw = (f: string) => { const b = readFileSync(root + id + "/" + f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
    const meta = JSON.parse(readFileSync(root + id + "/meta.json", "utf8")), plan = JSON.parse(readFileSync(root + id + "/plan.json", "utf8")), b = readBuildings(raw("buildings.bin"));
    await on({ data: { type: "init", ground: raw("ground.bin"), meta, bCell: b.cell, bArea: b.area, valuePerM2: DEFAULTS.valuePerM2 } });
    const works = { blockage: meta.segments.map(() => DEFAULTS.baseBlockage), nalas: [] as number[][], manholes: [] as number[] };
    out.length = 0; await on({ data: { type: "rain", id: 1, rain: 223.5, works } }); const f = out.filter(m => m.type === "frame"), end = f[f.length - 1];
    ok(`${id}: rain gives the same damage as the saved plan`, Math.abs(end.rs - plan.base.rs) < 10 && end.wet === plan.base.wet);
    let rises = true; for (let k = 1; k < f.length; k += 9) for (let i = 0; i < end.peak.length; i++) if (f[k].peak[i] < f[k - 1].peak[i]) rises = false; ok(`${id}: water only rises while it rains`, rises);
    const all = structuredClone(works); let one: any;
    for (const s of plan.spots) { const o = s.options.find((x: any) => x.kind === s.best); const w = { blockage: works.blockage.map((x: number, i: number) => o.clean?.includes(i) ? 0 : x), nalas: o.path ? [o.path] : [], manholes: o.manholes ?? [] }; if (!one) one = { w, o }; o.clean?.forEach((i: number) => { all.blockage[i] = 0; }); if (o.path) all.nalas.push(o.path); if (o.manholes) all.manholes.push(...o.manholes); }
    await on({ data: { type: "solve", id: 2, rain: 223.5, works: one.w } }); const s1 = out[out.length - 1]; ok(`${id}: first fix saves what the card says`, Math.abs(plan.base.rs - s1.rs - one.o.saved) < 10);
    await on({ data: { type: "solve", id: 3, rain: 223.5, works: all } }); const s2 = out[out.length - 1]; ok(`${id}: every fix together matches the plan`, Math.abs(s2.rs - plan.all.rs) < 10);
    let up = 0; for (let i = 0; i < end.peak.length; i++) up = Math.max(up, s2.peak[i] - end.peak[i]); ok(`${id}: water does not rise anywhere after the fixes (${up.toFixed(4)} m)`, up < 0.02);
  }
}
main();
