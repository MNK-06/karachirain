// Runs precompute.ts for every area, a few at a time.
import { readFileSync, writeFileSync } from "fs"; import { spawn } from "child_process";
const ids = JSON.parse(readFileSync("public/data/city/meta.json", "utf8")).areas.map(a => a.id); let bad = 0;
const run = id => new Promise(res => { const p = spawn("npx --yes tsx scripts/precompute.ts " + id, { shell: true, stdio: "inherit" }); p.on("exit", c => { if (c) bad++; res(); }); });
await Promise.all(Array.from({ length: 6 }, async () => { while (ids.length) await run(ids.shift()); })); 
// The city list shows the same damage as the area does once it rains there.
const file = "public/data/city/meta.json", city = JSON.parse(readFileSync(file, "utf8"));
if (!bad) { for (const a of city.areas) { const { base } = JSON.parse(readFileSync(`public/data/areas/${a.id}/plan.json`, "utf8")); a.rs = Math.round(base.rs); a.wet = base.wet; } writeFileSync(file, JSON.stringify(city)); }
process.exit(bad ? 1 : 0);
