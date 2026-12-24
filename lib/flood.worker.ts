/// <reference lib="webworker" />
import { AreaModel } from "./model";
import { RAIN_STEPS } from "./sim";

let model: AreaModel; let token = 0;
const post = (m: any, move: Transferable[] = []) => (self as any).postMessage(m, move);

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === "init") {
    model = new AreaModel(new Float32Array(m.ground), m.meta, m.bCell, m.bArea, m.valuePerM2); post({ type: "ready" });
  } else if (m.type === "value") {
    model.valuePerM2 = m.valuePerM2;
  } else if (m.type === "rain") {
    // Plays the rain. It sends the deepest water so far, so what you see only ever rises.
    const t = ++token; model.start(m.rain, m.works);
    while (!model.sim.done && t === token) {
      const falling = model.sim.step < RAIN_STEPS; model.sim.advance(falling ? 2 : 50);
      const peak = model.sim.hmax.slice(), d = model.damage();
      post({ type: "frame", id: m.id, step: model.sim.step, peak, rs: d.rs, wet: d.wet, done: model.sim.done }, [peak.buffer]);
      if (falling) await new Promise(r => setTimeout(r, 70));
    }
  } else if (m.type === "solve") {
    // Works out the same rain with new works in one go. The app then sinks the water to this level.
    token++; const r = model.run(m.rain, m.works);
    post({ type: "solved", id: m.id, peak: r.peak, rs: r.rs, wet: r.wet }, [r.peak.buffer]);
  } else if (m.type === "route") {
    const path = model.route(m.cell); post({ type: "route", id: m.id, path, km: model.km(path) });
  } else if (m.type === "stop") token++;
};
