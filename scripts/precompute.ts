// Runs the same flood model as the app over every nala stretch and saves the ranking,
// so the app opens with it ready. Rerun after changing the model or data: npm run precompute
import { readFileSync, writeFileSync } from "fs";
import { DEFAULTS } from "../lib/config";
const out: any[] = [];
(globalThis as any).self = { postMessage: (m: any) => { out.push(m); } };
async function main() {
  await import("../lib/flood.worker");
  const on = (globalThis as any).self.onmessage;
  const dir = "public/data/live/";
  const meta = JSON.parse(readFileSync(dir + "meta.json", "utf8"));
  const gb = readFileSync(dir + "ground.bin");
  const bj = JSON.parse(readFileSync(dir + "buildings.geojson", "utf8"));
  const bCell = Int32Array.from(bj.features.map((f: any) => f.properties.c));
  const bArea = Float32Array.from(bj.features.map((f: any) => f.properties.a));
  const base = meta.baseBlockage ?? DEFAULTS.baseBlockage;
  await on({ data: { type: "init", ground: gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength), meta, bCell, bArea, valuePerM2: DEFAULTS.valuePerM2, baseBlockage: base } });
  await on({ data: { type: "analyze", rain: 223.5, blockage: meta.segments.map(() => base), planted: [] } });
  const a = out.find(m => m.type === "analysis");
  writeFileSync(dir + "analysis.json", JSON.stringify({ ...a, valuePerM2: DEFAULTS.valuePerM2 }));
  console.log("saved", Math.round(a.base.rs / 1e7), "crore base,", Math.round(a.clean.rs / 1e7), "crore if all cleaned");
}
main();
