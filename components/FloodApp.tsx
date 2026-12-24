"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MLMap } from "maplibre-gl";
import { cellAt, cellLngLat, frame, readBuildings, type AreaMeta, type Buildings, type FixKind, type Option, type Plan, type Spot, type Streets } from "@/lib/area";
import type { Works } from "@/lib/model";
import { RAIN_STEPS } from "@/lib/sim";
import { loadStyle } from "@/lib/basemap";
import { DEFAULTS, MANHOLE_REACH_M, RAIN_PRESETS, num, rs, rsCounter } from "@/lib/config";
import { createScene, type Scene } from "@/lib/scene";
import { FixIcon } from "./FixIcon";
import Assistant from "./Assistant";
import { useAssistant } from "@/lib/useAssistant";
import { About, Money, PlanSheet, type Costs, type PlanArea } from "./Sheets";
import Rain from "./Rain";

type Box = [number, number, number, number];
type CityArea = { id: string; name: string; bounds: Box; rs: number; wet: number; buildings: number; streetKm: number; drainKm: number };
type City = { bounds: Box; totalRs: number; wetBuildings: number; buildings: number; rainMm: number; areas: CityArea[]; streets: number; drainKm: number; surveyKm: number };
type Outcome = { rs: number; wet: number };
type Item = { title: string; where: string; cost: number; saved: number; spot?: number };
/** Everything that happened in one area. It is kept when you move to the next one. */
type Work = { works: Works; done: Record<number, FixKind>; items: Item[]; rain: number; first: Outcome | null; now: Outcome | null; aug: Outcome | null; firstPeak: Float32Array | null; peak: Float32Array | null };
type Loaded = { meta: AreaMeta; b: Buildings; streets: Streets; plan: Plan; ground: ArrayBuffer; scene: Scene; worker: Worker; near: Float32Array };
type StreetHit = { kind: "street"; name: string; cls: string; len: number; fall: number; drain: string; drainM: number; cells: number[] };
type Hit = StreetHit | { kind: "drain"; id: number };
type PhotoResult = { is_drain: boolean; blockage_percent: number; main_material: string; confidence: string; reason_en: string };
type Tool = "manhole" | "nala" | null;

// The bundler moves maplibre, so tell it where its worker file is (copied to /public by "npm run copyworker").
maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

// Inside an area our own 3D covers most of the street map, so only these of its 100 layers are drawn. That keeps it smooth.
const AREA_KEEPS = /^(background|park|landcover_(grass|wood)|landuse_(cemetery|pitch)|water|(road|bridge)_(minor|secondary_tertiary|trunk_primary|motorway)|label_(town|village|other))$/;
const value = DEFAULTS.valuePerM2, costs: Costs = { clean: DEFAULTS.cleanCostPerKm, build: DEFAULTS.newDrainCostPerKm, manhole: DEFAULTS.manholeCost };
const AUG = 223.5; // the plan is always for this rain; the smaller one is only to look at
const CITY_PAD = { left: 470, right: 60, top: 40, bottom: 40 };
const AREA_PAD = { left: 330, right: 350, top: 170, bottom: 30 };
const NEED = { clean: "Clean the drains", nala: "Build a nala", manhole: "Add manholes" } as const;
const NEED_COLOR: any = ["match", ["get", "need"], "clean", "#0a9ab4", "build", "#7b52d6", "#e08a00"];
const CLASS_NAME: Record<string, string> = { motorway: "Motorway", trunk: "Main road", primary: "Main road", secondary: "Main road", tertiary: "Road", residential: "Street", unclassified: "Street", living_street: "Street", service: "Lane", pedestrian: "Lane" };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

function useAnimatedNumber(target: number, ms: number) {
  const [v, setV] = useState(target); const shown = useRef(target);
  useEffect(() => {
    const from = shown.current, t0 = performance.now(); let raf = 0;
    const tick = (t: number) => { const k = Math.min(1, Math.max(0, (t - t0) / ms)); shown.current = from + (target - from) * (1 - Math.pow(1 - k, 3)); setV(shown.current); if (k < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}
/** A number that counts to its target. On its own, so only this text redraws while it runs. */
const Count = ({ to, ms, show }: { to: number; ms: number; show: (n: number) => string }) => <>{show(useAnimatedNumber(to, ms))}</>;

/** Phone photos are huge, so send a smaller JPEG. */
async function shrink(file: File): Promise<Blob> {
  try {
    const img = await createImageBitmap(file); const k = Math.min(1, 1568 / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.round(img.width); c.height = Math.round(img.height);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>(res => c.toBlob(b => res(b ?? file), "image/jpeg", 0.88));
  } catch { return file; }
}

const optionCost = (o: Option, meta: AreaMeta, c: Costs) => o.kind === "clean" ? o.clean!.reduce((a, i) => a + meta.segments[i].lengthKm, 0) * c.clean : o.kind === "nala" ? o.km! * c.build : o.manholes!.length * c.manhole;
/** The part of a fix that is still to do. Neighbouring spots can share a drain, and nobody should pay to clean it twice. */
const todo = (o: Option, w: Works): Option => ({ ...o, clean: o.clean?.filter(i => w.blockage[i] > 0), manholes: o.manholes?.filter(c => !w.manholes.includes(c)) });
const optionText = (o: Option, meta: AreaMeta) => o.kind === "clean" ? !o.clean!.length ? "Drain already clean" : `Clean ${num(o.clean!.reduce((a, i) => a + meta.segments[i].lengthKm, 0) * 1000)} m of drain` : o.kind === "nala" ? `Build a ${num(o.km! * 1000)} m nala` : `Add ${o.manholes!.length} manholes`;
const add = (w: Works, o: Option): Works => ({ blockage: w.blockage.map((x, i) => o.clean?.includes(i) ? 0 : x), nalas: o.path ? [...w.nalas, o.path] : w.nalas, manholes: o.manholes ? [...w.manholes, ...o.manholes.filter(c => !w.manholes.includes(c))] : w.manholes });
const lower = (t: string) => t[0].toLowerCase() + t.slice(1);
const spotName = (s: Spot) => s.name || `Spot ${s.id + 1}`;
function why(s: Spot, o: Option) {
  if (o.kind === "clean") return "The drain here is blocked, so rain cannot leave.";
  if (o.kind === "nala") return s.drainM > 100 ? `The nearest drain is ${num(s.drainM)} m away, so rain has nowhere to go.` : "The drain here is too small for this much rain.";
  return s.drainM > 100 ? `Water sits on the streets, ${num(s.drainM)} m from the nearest drain.` : "Water sits on the streets and cannot get down into the drain.";
}

export default function FloodApp() {
  const mapDiv = useRef<HTMLDivElement>(null); const map = useRef<MLMap | null>(null);
  const live = useRef<Loaded | null>(null); const files = useRef(new Map<string, Promise<any>>());
  const spotMarks = useRef<maplibregl.Marker[]>([]); const cityMarks = useRef<maplibregl.Marker[]>([]);
  const job = useRef(0); const onMsg = useRef<(m: any) => void>(() => {}); const visit = useRef(0); const voice = useAssistant(); const baseLayers = useRef<string[]>([]);

  const [city, setCity] = useState<City | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [layer, setLayer] = useState<"flood" | "needs">("flood");
  const [need, setNeed] = useState<{ name: string; need: "clean" | "build" | "manhole"; rs: number; clean: number; wet: number } | null>(null);
  const [current, setCurrent] = useState<string | null>(null); // the area on screen, or null for the whole city
  const [ready, setReady] = useState(false);
  const [work, setWork] = useState<Record<string, Work>>({}); const workRef = useRef(work); workRef.current = work;
  const [phase, setPhase] = useState<"idle" | "rain" | "fix">("idle");
  const [step, setStep] = useState(0);
  const [counter, setCounter] = useState<Outcome>({ rs: 0, wet: 0 });
  const [spot, setSpot] = useState<number | null>(null);
  const [choice, setChoice] = useState<FixKind | null>(null);
  const [tool, setTool] = useState<Tool>(null);
  const [hit, setHit] = useState<Hit | null>(null);
  const [flash, setFlash] = useState<number | null>(null); // money saved by the last fix
  const [photo, setPhoto] = useState<{ url: string; busy: boolean; result?: PhotoResult; error?: string } | null>(null);
  const [sheet, setSheet] = useState<"about" | "plan" | "money" | null>(null);
  const [note, setNote] = useState("");

  const area = city?.areas.find(a => a.id === current) ?? null;
  const w = current ? work[current] : undefined;
  const L = ready ? live.current : null;
  const spots = L?.plan.spots ?? [];
  const left = spots.filter(s => !w?.done[s.id]);
  const sel = spot !== null ? spots[spot] : null;
  const busy = phase !== "idle";
  const raining = phase === "rain" && step < RAIN_STEPS;
  const touring = picked.length > 0 ? picked : current ? [current] : [];
  const nextArea = touring.find(id => id !== current && !work[id]?.aug);
  const setW = (id: string, f: (x: Work) => Work) => setWork(all => ({ ...all, [id]: f(all[id]) }));

  // ---------- map ----------
  useEffect(() => {
    if (!mapDiv.current || map.current) return; let dead = false;
    (async () => {
      const [style, cm] = await Promise.all([loadStyle(), fetch("/data/city/meta.json").then(r => r.json() as Promise<City>)]); if (dead) return;
      const m = new maplibregl.Map({ container: mapDiv.current!, style, center: [67.08, 24.92], zoom: 9.8, maxPitch: 75, canvasContextAttributes: { antialias: true }, attributionControl: { compact: true, customAttribution: "Overture Maps, Copernicus DEM (ESA), NED University" } });
      map.current = m; m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
      m.once("style.load", () => {
        m.setSky({ "sky-color": "#8cc8ee", "horizon-color": "#e3f1f8", "fog-color": "#e3eef4", "sky-horizon-blend": 0.8, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.8 });
        baseLayers.current = m.getStyle().layers.map(l => l.id);
        const label = m.getStyle().layers.find(l => l.type === "symbol")?.id; const [x0, y0, x1, y1] = cm.bounds;
        m.addSource("flood", { type: "image", url: "/data/city/flood.png", coordinates: [[x0, y1], [x1, y1], [x1, y0], [x0, y0]] });
        m.addLayer({ id: "flood", type: "raster", source: "flood", paint: { "raster-opacity": 0, "raster-opacity-transition": { duration: 900, delay: 0 }, "raster-fade-duration": 0 } }, label);
        m.addSource("needs", { type: "geojson", data: "/data/city/needs.geojson" });
        m.addLayer({ id: "needs", type: "fill", source: "needs", layout: { visibility: "none" }, paint: { "fill-color": NEED_COLOR, "fill-opacity": ["interpolate", ["linear"], ["get", "rs"], 7.5e6, 0.35, 1.1e8, 0.75] } }, label);
        m.addLayer({ id: "needs-line", type: "line", source: "needs", layout: { visibility: "none" }, paint: { "line-color": "#fff", "line-width": 1 } }, label);
        m.addSource("drains", { type: "geojson", data: "/data/city/drains.geojson" });
        m.addLayer({ id: "drains", type: "line", source: "drains", paint: { "line-color": "#0b4fa8", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 14, 3], "line-opacity": 0.75 } }, label);
        m.addSource("boxes", { type: "geojson", promoteId: "id", data: { type: "FeatureCollection", features: cm.areas.map(a => ({ type: "Feature", properties: { id: a.id }, geometry: { type: "Polygon", coordinates: [ringOf(a.bounds)] } })) } });
        const on: any = ["boolean", ["feature-state", "on"], false];
        m.addLayer({ id: "boxes", type: "fill", source: "boxes", paint: { "fill-color": "#0f6fe0", "fill-opacity": ["case", on, 0.2, 0.05] } }, label);
        m.addLayer({ id: "boxes-line", type: "line", source: "boxes", paint: { "line-color": ["case", on, "#0f6fe0", "#14304d"], "line-width": ["case", on, 4, 1.6] } });
        m.on("click", "needs", e => { const p = e.features?.[0]?.properties; if (p && m.queryRenderedFeatures(e.point, { layers: ["boxes"] }).length === 0) setNeed(p as any); });
        m.on("click", "boxes", e => toggleRef.current(String(e.features![0].properties!.id)));
        for (const l of ["boxes", "needs"]) { m.on("mouseenter", l, () => { m.getCanvas().style.cursor = "pointer"; }); m.on("mouseleave", l, () => { m.getCanvas().style.cursor = ""; }); }
        m.on("click", e => tapRef.current(e.lngLat));
        voice.say("Hello, I am your AI assistant.", `One day of rain like August 2020 could cost Karachi ${rs(cm.totalRs)}.`, "Pick the areas you want to fix, then start the rain."); setCity(cm); cityView(m, cm, 2200); setTimeout(() => map.current === m && m.setPaintProperty("flood", "raster-opacity", 0.9), 300);
      });
    })().catch(() => !dead && setError("The map did not load. Check the internet connection, then refresh the page."));
    return () => { dead = true; live.current?.worker.terminate(); live.current = null; map.current?.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cityView = (m: MLMap, c: City, ms: number) => {
    const xs = c.areas.flatMap(a => [a.bounds[0], a.bounds[2]]), ys = c.areas.flatMap(a => [a.bounds[1], a.bounds[3]]);
    m.fitBounds([[Math.min(...xs) - .012, Math.min(...ys) - .012], [Math.max(...xs) + .012, Math.max(...ys) + .012]], { padding: CITY_PAD, pitch: 0, bearing: 0, duration: ms, essential: true });
  };
  const toggle = (id: string) => { if (current) return; const a = city?.areas.find(x => x.id === id); if (a && !picked.includes(id)) voice.say(`${a.name}. This rain gets into ${num(a.wet)} buildings here and costs ${rs(a.rs)}.`); setNeed(null); setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]); };
  const toggleRef = useRef(toggle); toggleRef.current = toggle;

  useEffect(() => { const m = map.current; if (!m || !city) return; city.areas.forEach(a => m.setFeatureState({ source: "boxes", id: a.id }, { on: picked.includes(a.id) })); }, [picked, city]);

  // numbers on the city map
  useEffect(() => {
    const m = map.current; if (!m || !city || current) return;
    cityMarks.current = city.areas.map((a, i) => {
      const el = document.createElement("button"); el.className = `area-pin${picked.includes(a.id) ? " on" : ""}`; el.setAttribute("aria-label", a.name); el.setAttribute("aria-pressed", String(picked.includes(a.id)));
      const s = document.createElement("span"); s.textContent = picked.includes(a.id) ? "✓" : String(i + 1); el.append(s); el.onclick = e => { e.stopPropagation(); toggleRef.current(a.id); };
      return new maplibregl.Marker({ element: el }).setLngLat([(a.bounds[0] + a.bounds[2]) / 2, (a.bounds[1] + a.bounds[3]) / 2]).addTo(m);
    });
    return () => cityMarks.current.forEach(x => x.remove());
  }, [city, current, picked]);

  // what is drawn under the city view
  useEffect(() => {
    const m = map.current; if (!m || !city) return; const inCity = !current;
    const vis = (id: string, on: boolean) => m.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    vis("flood", inCity && layer === "flood"); vis("needs", inCity && layer === "needs"); vis("needs-line", inCity && layer === "needs"); vis("boxes", inCity); vis("boxes-line", inCity); vis("drains", inCity); for (const l of baseLayers.current) if (!AREA_KEEPS.test(l)) vis(l, inCity);
  }, [city, current, layer]);

  // ---------- opening an area ----------
  const loadFiles = (id: string) => {
    let p = files.current.get(id);
    if (!p) {
      const get = async (f: string) => { const r = await fetch(`/data/areas/${id}/${f}`); if (!r.ok) throw new Error(f); return r; };
      p = Promise.all([get("meta.json").then(r => r.json()), get("ground.bin").then(r => r.arrayBuffer()), get("buildings.bin").then(r => r.arrayBuffer()), get("streets.json").then(r => r.json()), get("plan.json").then(r => r.json())]);
      p.catch(() => files.current.delete(id)); files.current.set(id, p);
    }
    return p;
  };
  useEffect(() => { if (picked[0] && !current) loadFiles(picked[0]).catch(() => {}); }, [picked, current]); // have the first one ready

  const closeArea = () => { const o = live.current, m = map.current; job.current++; o?.worker.terminate(); if (o && m?.getLayer("scene")) m.removeLayer("scene"); if (m?.getLayer("names")) { m.removeLayer("names"); m.removeSource("names"); } live.current = null; setReady(false); setPhase("idle"); setSpot(null); setHit(null); setTool(null); setPhoto(null); setFlash(null); };

  const areaView = (b: Box) => ({ center: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] as [number, number], zoom: 14.7, pitch: 58, bearing: -24, padding: AREA_PAD });

  const openArea = async (id: string) => {
    const m = map.current, a = city?.areas.find(x => x.id === id); if (!m || !a) return;
    const v = ++visit.current; closeArea(); setCurrent(id); setNeed(null); setSheet(null); setError("");
    const before = workRef.current[id]; voice.say(before?.now ? `Back to ${a.name}.` : `We are going to ${a.name}. Now watch the rain.`); setCounter(before?.now ?? { rs: 0, wet: 0 });
    const fly = new Promise<void>(res => { m.once("moveend", () => res()); setTimeout(res, 4500); }); m.flyTo({ ...areaView(a.bounds), duration: 3400, essential: true });
    try {
      const [meta, ground, bin, streets, plan] = await loadFiles(id); if (v !== visit.current) return;
      const b = readBuildings(bin), scene = createScene(m, meta, b, streets); m.addLayer(scene.layer, m.getStyle().layers.find(l => l.type === "symbol")?.id); addNames(m, meta, streets);
      const worker = new Worker(new URL("../lib/flood.worker.ts", import.meta.url)); const g = ground.slice(0);
      const ok = new Promise<void>((res, rej) => { worker.onmessage = e => e.data.type === "ready" ? res() : onMsg.current(e.data); worker.onerror = () => rej(new Error("worker")); });
      worker.postMessage({ type: "init", ground: g, meta, bCell: b.cell, bArea: b.area, valuePerM2: value }, [g]);
      live.current = { meta, b, streets, plan, ground, scene, worker, near: new Float32Array(0) };
      const start: Work = before ?? { works: { blockage: meta.segments.map(() => DEFAULTS.baseBlockage), nalas: [], manholes: [] }, done: {}, items: [], rain: 223.5, first: null, now: null, aug: null, firstPeak: null, peak: null };
      if (!before) setWork(all => ({ ...all, [id]: start }));
      scene.blockage(start.works.blockage); scene.nalas(start.works.nalas, false); scene.manholes(start.works.manholes); if (start.peak) { scene.water(start.peak, 1); scene.saved(start.firstPeak, start.peak); }
      scene.show(true); await ok; if (v !== visit.current) return; setReady(true);
      await fly; if (v !== visit.current) return;
      if (!before?.now) { await wait(500); if (v === visit.current) playRain(id, start, AUG, true); }
    } catch { if (v === visit.current) setError("This area did not load. Go back to the city and try again."); }
  };
  const backToCity = () => { visit.current++; voice.say("This is the whole city again. Pick other areas, or look at your plan inside an area."); closeArea(); setCurrent(null); setError(""); if (map.current && city) cityView(map.current, city, 2400); };

  // ---------- rain and fixes ----------
  const playRain = (id: string, from: Work, mm: number, arriving = false) => {
    const o = live.current, m = map.current, a = city?.areas.find(x => x.id === id); if (!o || !m || !a) return;
    (arriving ? voice.then : voice.say)(`It is raining on ${a.name}. Blue is water. Buildings turn orange, then red, as it gets deeper.`);
    const me = ++job.current; setPhase("rain"); setStep(0); setCounter({ rs: 0, wet: 0 }); setSpot(null); setHit(null); setTool(null); setFlash(null);
    o.scene.saved(null, null); o.scene.water(new Float32Array(o.meta.w * o.meta.h), 1);
    const c = areaView(a.bounds); m.easeTo({ ...c, zoom: 15.2, pitch: 64, bearing: c.bearing + 26, padding: { left: 0, right: 0, top: 130, bottom: 0 }, duration: 7500, essential: true, easing: t => t * (2 - t) });
    onMsg.current = msg => {
      if (msg.type !== "frame" || msg.id !== me || me !== job.current) return;
      o.scene.water(msg.peak, 95); setStep(msg.step); setCounter({ rs: msg.rs, wet: msg.wet });
      if (!msg.done) return;
      const out = { rs: msg.rs, wet: msg.wet }; const untouched = !from.items.length && mm === AUG;
      setW(id, x => ({ ...x, rain: mm, now: out, aug: mm === AUG ? out : x.aug, peak: msg.peak, first: untouched ? out : x.first, firstPeak: untouched ? msg.peak : x.firstPeak })); setPhase("idle");
      m.easeTo({ ...areaView(a.bounds), duration: 2200, essential: true });
      voice.then(mm === AUG ? `Look, the rain has stopped. Water is inside ${num(msg.wet)} buildings.` : `This smaller rain gets into ${num(msg.wet)} buildings.`, mm === AUG ? `What people lose inside those buildings adds up to ${rs(msg.rs)}.` : `It costs ${rs(msg.rs)}. Your plan stays on the August 2020 rain.`);
      const first = o.plan.spots.find(s => !from.done[s.id]); if (first && mm === AUG) setTimeout(() => me === job.current && pickSpot(first.id, true), 2500);
    };
    o.worker.postMessage({ type: "rain", id: me, rain: mm, works: from.works });
  };

  /** Runs the same rain with new works, then sinks the water to its new level where it stands. */
  const build = (next: Works, done: (saved: number, out: Outcome) => Partial<Work>) => new Promise<number>(res => {
    const o = live.current, id = current, now = id ? workRef.current[id] : null; if (!o || !id || !now?.now || busy || now.rain !== AUG) return res(0);
    voice.say("Working on it. Watch the water go down."); const me = ++job.current; setPhase("fix"); setFlash(null); setHit(null);
    if (next.blockage !== now.works.blockage) o.scene.blockage(next.blockage);
    if (next.nalas.length > now.works.nalas.length) o.scene.nalas(next.nalas, true); if (next.manholes.length !== now.works.manholes.length) o.scene.manholes(next.manholes);
    const t0 = performance.now();
    onMsg.current = async msg => {
      if (msg.type !== "solved" || msg.id !== me) return;
      await wait(Math.max(0, (next.nalas.length > now.works.nalas.length ? 1700 : 900) - (performance.now() - t0))); if (me !== job.current) return;
      const out = { rs: msg.rs, wet: msg.wet }, saved = now.now!.rs - out.rs;
      o.scene.water(msg.peak, 3200); o.scene.saved(now.firstPeak, msg.peak); setCounter(out);
      setW(id, x => ({ ...x, works: next, now: out, aug: out, peak: msg.peak, ...done(saved, out) }));
      await wait(2600); if (me !== job.current) return; setFlash(saved); setPhase("idle"); res(saved);
      const dry = now.now!.wet - out.wet; voice.say(...(saved >= 1e5 ? [`Look, the water went down. ${dry > 0 ? `The green buildings are dry now, ${num(dry)} more than before.` : ""}`.trim(), `This saves ${rs(saved)} every time it rains like this. The damage here is now ${rs(out.rs)}.`] : ["This hardly changes the water. Try a different place or a different fix."]));
    };
    o.worker.postMessage({ type: "solve", id: me, rain: now.rain, works: next });
  });

  const pickSpot = (id: number, wait = false) => {
    const o = live.current, m = map.current; if (!o || !m || (current && workRef.current[current]?.now && workRef.current[current].rain !== AUG)) return; const s = o.plan.spots[id];
    const best = todo(s.options.find(x => x.kind === s.best)!, workRef.current[current ?? ""]?.works ?? { blockage: o.meta.segments.map(() => 1), nalas: [], manholes: [] });
    const lines = current && workRef.current[current]?.done[id] ? [`${spotName(s)} is already fixed.`] : [`Look at spot ${id + 1}, ${spotName(s)}. Water reaches ${s.depth.toFixed(1)} m and gets into ${num(s.wet)} buildings.`, why(s, best), `The best fix: ${lower(optionText(best, o.meta))}. It costs ${rs(optionCost(best, o.meta, costs))} and saves about ${rs(best.saved)}.`];
    if (wait) voice.then(...lines); else voice.say(...lines);
    setSpot(id); setChoice(s.best); setHit(null); setTool(null); setFlash(null); setPhoto(null); o.scene.select(null);
    m.flyTo({ center: s.at, zoom: 16.1, pitch: 60, bearing: m.getBearing() + 12, padding: AREA_PAD, duration: 1900, essential: true });
  };
  const fixSpot = async () => {
    if (!L || !w || !sel || busy) return; const o = todo(sel.options.find(x => x.kind === choice) ?? sel.options[0], w.works);
    await build(add(w.works, o), saved => ({ done: { ...w.done, [sel.id]: o.kind }, items: [...w.items, { title: optionText(o, L.meta), where: spotName(sel), cost: optionCost(o, L.meta, costs), saved, spot: sel.id }] }));
  };
  const fixRest = async () => {
    if (!L || !w || busy || !area) return; let sofar = w.works; const list = left.map(s => { const o = todo(s.options.find(x => x.kind === s.best)!, sofar); sofar = add(sofar, o); return { s, o }; });
    setSpot(null); map.current?.flyTo({ ...areaView(area.bounds), duration: 1800, essential: true });
    // the saving belongs to the whole set, so share it out by what each fix saves alone
    const alone = list.reduce((a, { o }) => a + Math.max(o.saved, 1), 0);
    await build(sofar, saved => ({ done: { ...w.done, ...Object.fromEntries(list.map(({ s, o }) => [s.id, o.kind])) }, items: [...w.items, ...list.map(({ s, o }) => ({ title: optionText(o, L.meta), where: spotName(s), cost: optionCost(o, L.meta, costs), saved: saved * Math.max(o.saved, 1) / alone, spot: s.id }))] }));
  };
  const cleanDrain = async (id: number) => {
    if (!L || !w) return; const s = L.meta.segments[id];
    await build({ ...w.works, blockage: w.works.blockage.map((x, i) => i === id ? 0 : x) }, saved => ({ items: [...w.items, { title: `Clean ${num(s.lengthKm * 1000)} m of drain`, where: `${s.name}, part ${s.part ?? id + 1}`, cost: s.lengthKm * costs.clean, saved }] }));
  };
  const reset = () => {
    if (!L || !current || busy) return; const fresh: Work = { works: { blockage: L.meta.segments.map(() => DEFAULTS.baseBlockage), nalas: [], manholes: [] }, done: {}, items: [], rain: 223.5, first: null, now: null, aug: null, firstPeak: null, peak: null };
    L.scene.blockage(fresh.works.blockage); L.scene.nalas([], false); L.scene.manholes([]); setWork(all => ({ ...all, [current]: fresh })); playRain(current, fresh, 223.5);
  };

  // ---------- tapping the map ----------
  const streetAt = (lon: number, lat: number): { m: number; part: number[] } | null => {
    if (!L) return null; const [x, y] = frame(L.meta.bounds).local(lon, lat); let best = { m: 1e9, part: [] as number[] };
    for (const p of L.streets.parts) for (let i = 6; i + 3 < p.length; i += 2) { const ax = p[i] / 10, ay = p[i + 1] / 10, dx = p[i + 2] / 10 - ax, dy = p[i + 3] / 10 - ay; const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); const d = Math.hypot(x - ax - dx * t, y - ay - dy * t); if (d < best.m) best = { m: d, part: p }; }
    return best.m < 1e9 ? best : null;
  };
  const drainAt = (lon: number, lat: number) => {
    if (!L) return null; const F = frame(L.meta.bounds), [x, y] = F.local(lon, lat); let best = { m: 1e9, id: -1 };
    for (const s of L.meta.segments) for (let i = 0; i + 1 < s.coords.length; i++) { const [ax, ay] = F.local(...s.coords[i]), [bx, by] = F.local(...s.coords[i + 1]); const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); const d = Math.hypot(x - ax - dx * t, y - ay - dy * t); if (d < best.m) best = { m: d, id: s.id }; }
    return best;
  };
  const partCells = (p: number[]) => { const F = frame(L!.meta.bounds), out = new Set<number>(); for (let i = 6; i + 3 < p.length; i += 2) for (let t = 0; t <= 4; t++) { const c = cellAt(L!.meta, ...F.lngLat((p[i] + (p[i + 2] - p[i]) * t / 4) / 10, (p[i + 1] + (p[i + 3] - p[i + 1]) * t / 4) / 10)); if (c >= 0) out.add(c); } return [...out]; };
  const tap = async ({ lng, lat }: { lng: number; lat: number }) => {
    if (!L || !w || busy || !current) return; const cell = cellAt(L.meta, lng, lat); if (cell < 0) return; const s = streetAt(lng, lat);
    const say = (t: string) => { voice.say(t); setNote(t); setTimeout(() => setNote(""), 3200); };
    if (tool && looking) return;
    if (tool === "manhole") {
      if (!w.now) return; if (!s || s.m > 25) return say("Tap on a street. Manholes go in the road.");
      if (w.works.manholes.includes(cell)) return say("There is already a manhole here.");
      const col = L.meta.w, nearNala = w.works.nalas.some(p => p.some(c => Math.hypot(c % col - cell % col, Math.floor(c / col) - Math.floor(cell / col)) * L.meta.cellM <= MANHOLE_REACH_M));
      if (s.part[5] > MANHOLE_REACH_M && !nearNala) return say(`No drain within ${MANHOLE_REACH_M} m. Build a nala here first.`);
      const name = L.streets.names[s.part[0]] || "Unnamed street"; await build({ ...w.works, manholes: [...w.works.manholes, cell] }, saved => ({ items: [...w.items, { title: "Add 1 manhole", where: name, cost: costs.manhole, saved }] })); return;
    }
    if (tool === "nala") {
      if (!w.now) return; const me = ++job.current; onMsg.current = async msg => {
        if (msg.type !== "route" || msg.id !== me) return; if (msg.path.length < 4) return say("A drain already runs here. Tap further away from it.");
        const name = (s && L.streets.names[s.part[0]]) || "Your own route"; await build({ ...w.works, nalas: [...w.works.nalas, msg.path] }, saved => ({ items: [...w.items, { title: `Build a ${num(msg.km * 1000)} m nala`, where: name, cost: msg.km * costs.build, saved }] }));
      }; L.worker.postMessage({ type: "route", id: me, cell }); return;
    }
    const d = drainAt(lng, lat); setSpot(null); setFlash(null); setPhoto(null);
    if (d && d.m < 16) { setHit({ kind: "drain", id: d.id }); L.scene.select(d.id); return; }
    L.scene.select(null); if (!s || s.m > 25) { setHit(null); return; } const p = s.part, g = L.meta.segments[p[4]];
    setHit({ kind: "street", name: L.streets.names[p[0]], cls: L.streets.classes[p[1]], len: p[2], fall: p[3], drain: g?.name ?? "", drainM: p[5], cells: partCells(p) });
  };
  const tapRef = useRef(tap); tapRef.current = tap;
  useEffect(() => { const c = map.current?.getCanvas(); if (c) c.style.cursor = tool ? "crosshair" : ""; }, [tool]);
  useEffect(() => { live.current?.scene.rain(raining ? ((w?.rain ?? 223.5) > 150 ? 1 : 0.5) : 0); }, [raining, w?.rain]);

  // marked spots: a fence on the ground and a sign above it
  const showSpots = !!L && !!w?.now && phase !== "rain";
  useEffect(() => {
    const m = map.current; if (!L || !m) return; L.scene.fences(showSpots ? spots.map(s => ({ ring: s.ring, done: !!w!.done[s.id], on: s.id === spot })) : []); if (!showSpots) return;
    spotMarks.current = spots.map((s, i) => {
      const done = !!w!.done[s.id], el = document.createElement("button"); el.className = `spot-pin${done ? " done" : ""}${s.id === spot ? " on" : ""}`; el.style.animationDelay = `${i * 60}ms`; el.setAttribute("aria-label", `${spotName(s)}: ${done ? "fixed" : NEED[s.best]}`);
      const t = document.createElement("span"); t.textContent = done ? "✓" : String(i + 1); el.append(t); if (s.id === spot && !done) { const b = document.createElement("b"); b.textContent = NEED[s.best]; el.append(b); }
      el.onclick = e => { e.stopPropagation(); pickRef.current(s.id); }; return new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat(s.at).addTo(m);
    });
    return () => spotMarks.current.forEach(x => x.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L, showSpots, w?.done, spot]);
  const pickRef = useRef(pickSpot); pickRef.current = id => { if (!busy) pickSpot(id); };

  /** Kilometres of street with more than ankle-deep water. */
  const allCells = useMemo(() => L ? L.streets.parts.map(p => ({ km: p[2] / 1000, cells: partCells(p) })) : [], [L]); // eslint-disable-line react-hooks/exhaustive-deps
  const streetKm = useMemo(() => { const p = w?.peak; return p ? allCells.reduce((a, s) => a + (s.cells.some(c => p[c] > 0.15) ? s.km : 0), 0) : 0; }, [w?.peak, allCells]);
  const totalKm = useMemo(() => allCells.reduce((a, s) => a + s.km, 0), [allCells]);

  const uploadPhoto = async (id: number, file: File) => {
    if (!w || !L) return; const url = URL.createObjectURL(file); setPhoto({ url, busy: true });
    try {
      const fd = new FormData(); fd.append("photo", await shrink(file), "photo.jpg"); const r = await fetch("/api/photo", { method: "POST", body: fd }); const j = await r.json();
      if (!r.ok) throw new Error(j.error || "AI could not read the photo. Try again."); setPhoto({ url, busy: false, result: j });
      if (j.is_drain) { await build({ ...w.works, blockage: w.works.blockage.map((x, i) => i === id ? j.blockage_percent / 100 : x) }, () => ({})); setFlash(null); setHit({ kind: "drain", id }); }
    } catch (e: any) { setPhoto({ url, busy: false, error: e.message }); }
  };

  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setSheet(null); setTool(null); setHit(null); } }; addEventListener("keydown", esc); return () => removeEventListener("keydown", esc); }, []);

  const openPlan = () => {
    setSheet("plan"); const sum = (f: (a: PlanArea) => number) => planAreas.reduce((x, a) => x + f(a), 0), cost = sum(a => a.items.reduce((x, i) => x + i.cost, 0));
    voice.say(...(cost ? [`Here is your plan. Spend ${rs(cost)}, and one such rain costs ${rs(sum(a => a.now.rs))} in place of ${rs(sum(a => a.first.rs))}.`, "You can print it or save it."] : ["Your plan is empty. Fix a spot first."]));
  };
  const openMoney = () => { setSheet("money"); voice.say("This is what people lose when water gets inside their building.", `For example, knee deep water in a home of 100 square metres costs about ${rs(33 * value)}.`, "We work that out for every building, then add them all up."); };
  const planAreas: PlanArea[] = (city?.areas ?? []).filter(a => work[a.id]?.aug).map(a => ({ id: a.id, name: a.name, first: work[a.id].first!, now: work[a.id].aug!, items: work[a.id].items }));
  const option = sel ? sel.options.find(o => o.kind === choice) ?? sel.options[0] : null;
  const isDone = sel ? !!w?.done[sel.id] : false;
  const pickedRs = (city?.areas ?? []).filter(a => picked.includes(a.id)).reduce((a, x) => a + x.rs, 0);
  const savedHere = w?.first && w.aug ? w.first.rs - w.aug.rs : 0;
  const looking = !!w?.now && w.rain !== AUG; // watching the smaller rain, so nothing can be fixed

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-paper text-ink">
      <div className="absolute inset-0 isolate"><div ref={mapDiv} className="h-full w-full" /></div>
      <Rain on={raining} heavy={(w?.rain ?? 223.5) > 150} />

      {error && <div role="alert" className="card absolute left-1/2 top-24 z-30 -translate-x-1/2 px-5 py-3">{error}{current && <button onClick={backToCity} className="link ml-3">Back to the city</button>}</div>}
      {!city && !error && <div className="absolute inset-0 grid place-items-center text-lg text-dim">Loading the map of Karachi</div>}

      {/* CITY: pick areas */}
      {city && !current && (
        <>
          <main className="card rise absolute bottom-5 left-5 top-5 flex w-[410px] max-w-[calc(100vw-40px)] flex-col">
            <div className="px-6 pt-5">
              <div className="flex items-center justify-between"><span className="text-xl font-extrabold tracking-tight">Karachi Rain</span><button onClick={() => setSheet("about")} className="link text-sm">About the numbers</button></div>
              <p className="mt-5 text-[15px] text-dim">One day of rain like August 2020 can cost Karachi</p>
              <h1 className="big mt-1 text-[clamp(38px,5.6vh,54px)] text-damage"><Count to={city.totalRs} ms={1800} show={rs} /></h1>
              <p className="mt-2 text-sm text-dim num">Our estimate. Water gets inside {num(city.wetBuildings)} of {num(city.buildings)} buildings. <button onClick={() => openMoney()} className="link">Where does this money come from?</button></p>
              <h2 className="mt-5 text-lg font-bold">Which areas do you want to fix?</h2>
            </div>
            <div className="scroll-thin mt-2 min-h-0 flex-1 overflow-auto px-3">
              {city.areas.map((a, i) => { const on = picked.includes(a.id); return (
                <button key={a.id} aria-pressed={on} onClick={() => toggle(a.id)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${on ? "bg-sky" : "hover:bg-wash"}`}>
                  <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold ${on ? "bg-blue text-white" : "bg-wash text-dim"}`}>{on ? "✓" : i + 1}</span>
                  <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{a.name}</span><span className="block text-[13px] text-dim num">{num(a.wet)} buildings get water inside</span></span>
                  <span className="num shrink-0 text-sm font-semibold text-damage">{rs(a.rs)}</span>
                </button>); })}
            </div>
            <div className="border-t border-line p-4">
              <button disabled={!picked.length} onClick={() => openArea(picked[0])} className="primary w-full py-3.5 text-lg">{picked.length ? `Start the rain in ${picked.length === 1 ? city.areas.find(a => a.id === picked[0])!.name : `${picked.length} areas`}` : "Pick one or more areas"}</button>
              <p className="mt-2 text-center text-[13px] text-dim num">{picked.length ? `${rs(pickedRs)} at risk in what you picked` : "Tap the list or the boxes on the map"}</p>
            </div>
          </main>
          <div className="card absolute right-5 top-5 p-1 text-sm">
            <div className="flex">{([["flood", "Where water stands"], ["needs", "What each place needs"]] as const).map(([v, t]) => <button key={v} aria-pressed={layer === v} onClick={() => { setLayer(v); setNeed(null); }} className={`rounded-lg px-3.5 py-2 font-semibold ${layer === v ? "bg-ink text-white" : "text-dim hover:text-ink"}`}>{t}</button>)}</div>
            {layer === "needs" && <div className="space-y-1.5 px-3 pb-2 pt-3">{([["#0a9ab4", "Clean the drains"], ["#7b52d6", "Build a new nala"], ["#e08a00", "Add manholes or a bigger drain"]] as const).map(([c, t]) => <div key={t} className="flex items-center gap-2"><i className="h-3 w-3 rounded-sm" style={{ background: c }} />{t}</div>)}</div>}
          </div>
          {need && <div className="card rise absolute right-5 top-52 w-[290px] p-4" role="status">
            <div className="flex justify-between gap-2"><h3 className="text-lg font-bold leading-tight">{need.name}</h3><button onClick={() => setNeed(null)} aria-label="Close" className="text-dim hover:text-ink">✕</button></div>
            <p className="mt-2 font-semibold">{need.need === "clean" ? "Clean the drains" : need.need === "build" ? "Build a new nala" : "Add manholes or a bigger drain"}</p>
            <p className="mt-1 text-sm text-dim">{need.need === "clean" ? `Cleaning the drains cuts the damage from ${rs(need.rs)} to ${rs(need.clean)}.` : need.need === "build" ? `The known drains are too far away. Even with all of them clean, ${rs(need.clean)} of ${rs(need.rs)} stays.` : `A drain is close, but clean drains still leave ${rs(need.clean)} of ${rs(need.rs)}.`}</p>
            <p className="mt-2 text-sm text-dim num">{num(need.wet)} buildings get water inside.</p>
          </div>}
        </>
      )}

      {/* AREA: top */}
      {area && (
        <>
          <header className="absolute inset-x-5 top-5 z-10 flex items-start justify-between pointer-events-none">
            <nav className="card pointer-events-auto flex max-w-[60vw] items-center gap-1 overflow-x-auto p-1 text-sm">
              <button onClick={backToCity} className="shrink-0 rounded-lg px-3 py-2 font-semibold hover:bg-wash">← City</button>
              {touring.map(id => { const a = city!.areas.find(x => x.id === id)!; return <button key={id} disabled={busy} onClick={() => id !== current && openArea(id)} aria-current={id === current} className={`shrink-0 rounded-lg px-3 py-2 font-semibold ${id === current ? "bg-ink text-white" : "text-dim hover:text-ink"}`}>{work[id]?.items.length ? "✓ " : ""}{a.name}</button>; })}
            </nav>
            <div className="card pointer-events-auto flex gap-1 p-1 text-sm">
              <button onClick={() => setSheet("about")} className="rounded-lg px-3 py-2 font-semibold text-dim hover:text-ink">About the numbers</button>
              <button onClick={() => openPlan()} disabled={!planAreas.length || busy} className="rounded-lg bg-blue px-3.5 py-2 font-semibold text-white disabled:bg-wash disabled:text-dim">Your plan</button>
            </div>
          </header>
          <section className={`pointer-events-none absolute left-1/2 z-[5] -translate-x-1/2 text-center transition-all duration-700 ${phase === "rain" ? "top-20" : "top-5"}`}>
            <div className={`card inline-block px-7 py-3 ${phase === "rain" ? "scale-110" : ""} transition-transform duration-700`}>
              <p className="text-sm font-semibold text-dim">{phase === "rain" ? (raining ? `It is raining on ${area.name}` : "The rain has stopped") : phase === "fix" ? "Water is going down" : looking ? "This smaller rain costs" : w?.items.length ? "Damage now" : w?.now ? "This rain costs" : area.name}</p>
              <p className={`big text-[clamp(34px,3.6vw,52px)] ${w?.items.length && phase !== "rain" ? "text-saved" : "text-damage"}`}>{counter.rs > 0 ? <Count to={counter.rs} ms={phase === "fix" ? 3000 : 260} show={rsCounter} /> : ready || phase === "rain" ? "Rs 0" : "Getting ready"}</p>
              <p className="num text-[13px] text-dim">{flash && flash > 0 ? <b className="drop inline-block text-saved">{rs(flash)} saved</b> : counter.wet ? <>Water inside {num(counter.wet)} buildings{phase === "idle" && streetKm > 0 && `, ${num(streetKm)} of ${num(totalKm)} km of streets`}</> : `${num(area.buildings)} buildings, ${num(area.streetKm)} km of streets`}</p>
              {phase === "idle" && w?.now && <button onClick={() => openMoney()} className="link pointer-events-auto text-[13px]">Where does this money come from?</button>}
              {phase === "rain" && <div className="mt-2 h-1.5 overflow-hidden rounded bg-wash"><div className="h-full bg-blue transition-[width] duration-100" style={{ width: `${Math.min(100, step / RAIN_STEPS * 100)}%` }} /></div>}
            </div>
          </section>
        </>
      )}

      {/* AREA: what each spot needs */}
      {area && L && w?.now && phase !== "rain" && (
        <aside className="card rise absolute bottom-5 left-5 top-[84px] flex w-[300px] flex-col">
          <div className="px-4 pt-4"><h2 className="text-lg font-bold leading-tight">{left.length ? `${left.length} ${left.length === 1 ? "spot needs" : "spots need"} work` : "Every spot is fixed"}</h2><p className="mt-0.5 text-[13px] text-dim">{savedHere > 0 ? `${rs(savedHere)} saved here so far` : "Worst first"}</p></div>
          <div className="scroll-thin mt-2 min-h-0 flex-1 overflow-auto px-2">
            {spots.map((s, i) => { const done = w.done[s.id]; return (
              <button key={s.id} disabled={busy || looking} onClick={() => pickSpot(s.id)} aria-pressed={spot === s.id} className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left ${spot === s.id ? "bg-sky" : "hover:bg-wash"}`}>
                <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${done ? "bg-saved text-white" : "bg-wash text-ink"}`}><FixIcon kind={done ?? s.best} /></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold"><span className="text-dim num">{i + 1}</span> {spotName(s)}</span><span className={`block text-[13px] ${done ? "font-semibold text-saved" : "text-dim"}`}>{done ? "Fixed" : NEED[s.best]}</span></span>
                {!done && <span className="num shrink-0 text-[13px] font-semibold text-damage">{rs(s.rs).replace("Rs ", "")}</span>}
              </button>); })}
          </div>
          {looking && <div className="px-3 pb-2 pt-2"><p className="px-1 text-[13px] text-dim">You are looking at a smaller rain. Your plan stays on August 2020.</p><button disabled={busy} onClick={() => playRain(current!, w, AUG)} className="primary mt-2 w-full py-2.5">Back to August 2020</button></div>}
          {!looking && Object.keys(w.done).length > 0 && left.length > 1 && <div className="px-3 pb-1 pt-2"><button disabled={busy} onClick={fixRest} className="secondary w-full py-2 text-sm">Fix the other {left.length} at once</button></div>}
          {!looking && !left.length && !sel && <div className="px-3 pb-2 pt-2"><button disabled={busy} onClick={() => nextArea ? openArea(nextArea) : openPlan()} className="primary w-full py-3">{nextArea ? `Go to ${city!.areas.find(a => a.id === nextArea)!.name}` : "See your plan"}</button></div>}
          <div className="mt-1 border-t border-line p-3">
            <p className="text-[13px] font-semibold text-dim">Try your own idea</p>
            <div className="mt-1.5 flex gap-2">{(["manhole", "nala"] as const).map(t => <button key={t} disabled={busy || looking} aria-pressed={tool === t} onClick={() => { setTool(tool === t ? null : t); setSpot(null); setHit(null); setFlash(null); }} className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border py-2 text-[13px] font-semibold ${tool === t ? "border-blue bg-blue text-white" : "border-line hover:bg-wash"}`}><FixIcon kind={t} size={16} />{t === "manhole" ? "Manhole" : "Nala"}</button>)}</div>
            <div className="mt-2.5 flex items-center justify-between text-[13px]"><span className="flex gap-3">{RAIN_PRESETS.map(p => <button key={p.mm} disabled={busy} title={p.sub} onClick={() => playRain(current!, w, p.mm)} className={w.rain === p.mm ? "font-bold" : "link"}>{p.label}</button>)}</span><button onClick={reset} disabled={busy} className="link">Start again</button></div>
          </div>
        </aside>
      )}

      {/* AREA: one spot and its fixes */}
      {area && L && w?.now && sel && option && phase !== "rain" && (
        <aside key={sel.id} className="card rise scroll-thin absolute right-5 top-[84px] max-h-[calc(100vh-104px)] w-[330px] overflow-auto p-5" aria-live="polite">
          <p className="text-[13px] font-semibold text-dim">Spot {sel.id + 1} of {spots.length}</p>
          <h2 className="text-xl font-bold leading-tight">{spotName(sel)}</h2>
          {isDone ? (
            <>
              <p className="mt-3 text-[15px]"><b className="text-saved">Fixed.</b> {w.items.filter(i => i.spot === sel.id).map(i => `${i.title} for ${rs(i.cost)}`).join(", ")}.</p>
              <p className="mt-1 text-[15px] text-dim num">Saves {rs(w.items.filter(i => i.spot === sel.id).reduce((a, i) => a + i.saved, 0))} every time it rains like this.</p>
              {left.length ? <button disabled={busy} onClick={() => pickSpot(left[0].id)} className="primary mt-4 w-full py-3 text-lg">Next spot</button>
                : nextArea ? <button disabled={busy} onClick={() => openArea(nextArea)} className="primary mt-4 w-full py-3 text-lg">Go to {city!.areas.find(a => a.id === nextArea)!.name}</button>
                : <button disabled={busy} onClick={() => openPlan()} className="primary mt-4 w-full py-3 text-lg">See your plan</button>}
            </>
          ) : (
            <>
              <p className="mt-2 text-[15px] leading-snug">Water reaches <b>{sel.depth.toFixed(1)} m</b> and gets into <b className="num">{num(sel.wet)}</b> buildings. {why(sel, option)}</p>
              <h3 className="mt-4 text-sm font-bold">How to fix it</h3>
              <div role="radiogroup" className="mt-1.5 space-y-2">
                {[...sel.options].sort((a, b) => (a.kind === sel.best ? -1 : b.kind === sel.best ? 1 : 0)).map(x => todo(x, w.works)).map(o => { const on = o.kind === option.kind; return (
                  <button key={o.kind} role="radio" aria-checked={on} disabled={busy} onClick={() => setChoice(o.kind)} className={`flex w-full items-start gap-3 rounded-xl border-2 p-3 text-left transition-colors ${on ? "border-blue bg-sky" : "border-line hover:border-dim"}`}>
                    <span className="mt-0.5 text-blue"><FixIcon kind={o.kind} size={24} /></span>
                    <span className="min-w-0 flex-1"><span className="block font-semibold leading-tight">{optionText(o, L.meta)}</span><span className="mt-0.5 block text-[13px] text-dim num">Costs {rs(optionCost(o, L.meta, costs))}</span><span className="block text-[13px] font-semibold text-saved num">{o.saved >= 1e5 ? `Saves ${rs(o.saved)}` : "Hardly helps here"}</span></span>
                    {o.kind === sel.best && <span className="rounded-md bg-ink px-1.5 py-0.5 text-[11px] font-bold text-white">Best</span>}
                  </button>); })}
              </div>
              <button disabled={busy} onClick={fixSpot} className="primary mt-4 w-full py-3 text-lg">{busy ? "Working on it" : option.kind === "clean" ? "Clean it" : option.kind === "nala" ? "Build it" : "Put them in"}</button>
              <p className="mt-2 text-xs leading-snug text-dim">Estimates for one rain like August 2020. Survey the site before spending.</p>
            </>
          )}
        </aside>
      )}

      {/* AREA: a street or a drain you tapped */}
      {area && L && w && hit && phase !== "rain" && !sel && (
        <aside className="card rise scroll-thin absolute right-5 top-[84px] max-h-[calc(100vh-104px)] w-[310px] overflow-auto p-5">
          <button onClick={() => { setHit(null); L.scene.select(null); }} aria-label="Close" className="float-right text-dim hover:text-ink">✕</button>
          {hit.kind === "street" ? (() => { const d = w.peak ? Math.max(0, ...hit.cells.map(c => w.peak![c])) : 0; return (
            <>
              <p className="text-[13px] font-semibold text-dim">{CLASS_NAME[hit.cls] ?? "Street"}, {hit.len} m</p><h2 className="text-lg font-bold leading-tight">{hit.name || "Unnamed street"}</h2>
              <p className={`mt-3 text-[15px] font-semibold ${d > 0.15 ? "text-damage" : "text-saved"}`}>{!w.peak ? "No rain yet" : d > 0.15 ? `${d.toFixed(1)} m of water` : d > 0.03 ? "Only a little water" : "Stays dry"}</p>
              <p className="mt-2 text-sm leading-snug text-dim">Its gutter should run {hit.fall < 5 ? "almost flat, so water moves slowly," : `downhill, dropping ${hit.fall} cm,`} towards {hit.drain || "the nearest drain"}, {num(hit.drainM)} m away.</p>
              {d > 0.15 && w.now && !looking && <button disabled={busy} onClick={() => { setTool(hit.drainM > MANHOLE_REACH_M ? "nala" : "manhole"); setHit(null); }} className="primary mt-4 w-full py-2.5">{hit.drainM > MANHOLE_REACH_M ? "Build a nala here" : "Add a manhole here"}</button>}
              <p className="mt-3 text-xs leading-snug text-dim">Gutters are worked out from the street and the slope of the ground. No public map of them exists.</p>
            </>); })() : (() => { const s = L.meta.segments[hit.id], b = w.works.blockage[hit.id]; return (
            <>
              <p className="text-[13px] font-semibold text-dim">Drain, part {s.part ?? s.id + 1}, {num(s.lengthKm * 1000)} m</p><h2 className="text-lg font-bold leading-tight">{s.name}</h2>
              {s.w && s.d ? <p className="mt-1 text-sm text-dim">{s.w} ft wide and {s.d} ft deep in the NED University survey</p> : null}
              <div className="mt-3 flex justify-between text-sm"><span>Blocked{b === DEFAULTS.baseBlockage ? " (assumed)" : ""}</span><b className="num">{Math.round(b * 100)}%</b></div>
              <div className="mt-1.5 h-2 overflow-hidden rounded bg-wash"><div className="h-full bg-damage transition-all duration-700" style={{ width: `${b * 100}%` }} /></div>
              <p className="mt-3 text-sm text-dim num">Cleaning costs {rs(s.lengthKm * costs.clean)}{(L.plan.ranks[s.id]?.saved ?? 0) > 1e5 ? ` and saves about ${rs(L.plan.ranks[s.id].saved)}` : ""}.</p>
              <button disabled={busy || looking || b === 0 || !w.now} onClick={() => cleanDrain(s.id)} className="primary mt-3 w-full py-2.5">{b === 0 ? "Clean" : "Clean this part"}</button>
              <label className={`secondary mt-2 grid w-full cursor-pointer place-items-center py-2.5 text-sm focus-within:border-blue ${busy || looking || photo?.busy ? "pointer-events-none opacity-40" : ""}`}>Check a photo with AI<input type="file" accept="image/*" className="sr-only" onChange={e => { const f = e.target.files?.[0]; if (f) uploadPhoto(s.id, f); e.target.value = ""; }} /></label>
              {photo && <div className="mt-3 flex items-start gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.url} alt="Your photo of the drain" className="h-20 w-20 rounded-lg object-cover" />
                <div className="flex-1 text-[13px] leading-snug">{photo.busy && "AI is reading the photo"}{photo.error && <span className="text-damage">{photo.error}</span>}{photo.result && (photo.result.is_drain ? <><b>{photo.result.blockage_percent}% blocked, {photo.result.main_material}</b><div className="text-dim">{photo.result.reason_en} Confidence: {photo.result.confidence}.</div></> : "This does not look like a drain, so nothing changed.")}</div>
              </div>}
            </>); })()}
        </aside>
      )}

      {(tool || note) && area && <div className="card rise absolute left-1/2 top-[178px] z-10 flex -translate-x-1/2 items-center gap-4 px-5 py-3 font-semibold" role="status">{note || (busy ? "Working out where the water goes" : tool === "manhole" ? `Tap a flooded street. One manhole costs ${rs(costs.manhole)}.` : "Tap a flooded place. The nala finds its own way to the nearest drain.")}{tool && !busy && <button onClick={() => setTool(null)} className="link text-sm">Done</button>}</div>}

      {sheet === "money" && city && <Money place={area?.name ?? "Karachi"} damage={area ? w?.now?.rs ?? 0 : city.totalRs} wet={area ? w?.now?.wet ?? 0 : city.wetBuildings} value={value} costs={costs} items={w?.items ?? []} onClose={() => setSheet(null)} />}
      {city && <Assistant a={voice} small={!!sheet} className={sheet ? "bottom-5 right-5" : !current ? "bottom-5 left-[450px]" : phase === "rain" ? "bottom-8 left-1/2 -translate-x-1/2" : "bottom-10 left-[340px]"} />}
      {sheet === "about" && city && <About value={value} city={city} onClose={() => setSheet(null)} />}
      {sheet === "plan" && <PlanSheet areas={planAreas} next={nextArea ? { name: city!.areas.find(a => a.id === nextArea)!.name, go: () => openArea(nextArea) } : null} onClose={() => setSheet(null)} />}
    </div>
  );
}

function ringOf([a, b, c, d]: Box): [number, number][] { return [[a, b], [c, b], [c, d], [a, d], [a, b]]; }

/** Street and drain names, repeated every 350 m or so. The background map drops most of them once it is tilted. */
function addNames(m: MLMap, meta: AreaMeta, streets: Streets) {
  const F = frame(meta.bounds), used = new Map<string, [number, number][]>(), features: any[] = [];
  const put = (name: string, x: number, y: number, rank: number, drain: boolean) => {
    const at = used.get(name) ?? []; if (at.some(p => Math.hypot(p[0] - x, p[1] - y) < 350)) return; at.push([x, y]); used.set(name, at);
    features.push({ type: "Feature", properties: { name, rank, drain }, geometry: { type: "Point", coordinates: F.lngLat(x, y) } });
  };
  for (const g of meta.segments) { const c = g.coords[Math.floor(g.coords.length / 2)]; put(g.name, ...F.local(c[0], c[1]), 0, true); }
  for (const p of streets.parts) { const name = streets.names[p[0]], n = (p.length - 6) / 2, i = 6 + 2 * Math.floor((n - 1) / 2); if (name) put(name, (p[i] + p[i + 2]) / 20, (p[i + 1] + p[i + 3]) / 20, p[1] + 1, false); }
  m.addSource("names", { type: "geojson", data: { type: "FeatureCollection", features } });
  m.addLayer({ id: "names", type: "symbol", source: "names", minzoom: 14, filter: ["any", ["get", "drain"], ["<=", ["get", "rank"], ["step", ["zoom"], 5, 15.5, 20]]],
    layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": ["case", ["get", "drain"], 13, ["<", ["get", "rank"], 5], 12.5, 11], "text-max-width": 9, "text-padding": 6, "symbol-sort-key": ["get", "rank"] },
    paint: { "text-color": ["case", ["get", "drain"], "#0a4fa3", "#10243a"], "text-halo-color": "#fff", "text-halo-width": 1.8 } });
}
