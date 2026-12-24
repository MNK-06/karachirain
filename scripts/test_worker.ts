import { readFileSync } from "fs";
const out: any[] = [];
(globalThis as any).self = { postMessage: (m: any) => { out.push(m); } };
const root = "public/data";
async function main() {
  await import("../lib/flood.worker");
  const on = (globalThis as any).self.onmessage;
  const meta = JSON.parse(readFileSync(root + "/live/meta.json", "utf8"));
  const gb = readFileSync(root + "/live/ground.bin");
  const bj = JSON.parse(readFileSync(root + "/live/buildings.geojson", "utf8"));
  const bCell = Int32Array.from(bj.features.map((f: any) => f.properties.c));
  const bArea = Float32Array.from(bj.features.map((f: any) => f.properties.a));
  await on({ data: { type: "init", ground: gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength), meta, bCell, bArea, valuePerM2: 8000, baseBlockage: 0.85 } });
  const bl = meta.segments.map(() => 0.85);
  const t = Date.now();
  await on({ data: { type: "analyze", rain: 223.5, blockage: bl, planted: [] } });
  const a = out.find(m => m.type === "analysis");
  console.log("analyze ms", Date.now() - t);
  console.log("base", Math.round(a.base.rs / 1e7), "cr", a.base.wet, "clean", Math.round(a.clean.rs / 1e7), "cr", a.clean.wet);
  const ranks = a.ranks.map((r: any) => ({ id: r.id, saved: Math.round(r.saved / 1e5), ratio: Math.round(r.saved / (meta.segments[r.id].lengthKm * 3e6)) })).sort((x: any, y: any) => y.ratio - x.ratio);
  console.log("top", ranks.slice(0, 6));
  console.log("flags", a.flags.map((f: any) => f.verdict).join(","));
  console.log("plant", a.plant.map((p: any) => ({ cell: p.cell, len: p.path.length, km: p.lengthKm.toFixed(2), saved_cr: (p.saved / 1e7).toFixed(1) })));
  // 100mm baseline via headless analyze for sanity
  out.length = 0;
  await on({ data: { type: "analyze", rain: 100, blockage: bl, planted: [] } });
  const b = out.find(m => m.type === "analysis"); console.log("100mm base", Math.round(b.base.rs / 1e7), "cr", b.base.wet);
}
main();
