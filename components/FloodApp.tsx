"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MLMap } from "maplibre-gl";
import type { LiveMeta, Segment } from "@/lib/sim";
import { BASE_STYLE } from "@/lib/basemap";
import { DEFAULTS, RAIN_PRESETS, perRupee, rs, rsCounter } from "@/lib/config";
import Rain from "./Rain";

type CityMeta = {
  bounds: [number, number, number, number]; totalRs: number; wetBuildings: number; buildings: number; rainMm: number;
  hotspots: { name: string; lon: number; lat: number; rs: number; wet: number }[]; live: [number, number, number, number];
};
type Outcome = { rs: number; wet: number };
type Rank = { id: number; saved: number; wetAfter?: number };
type Flag = { id: number; depthBlocked: number; depthClean: number; verdict: "too_small" | "choked" | "ok" };
type Plant = { cell: number; path: number[]; saved: number; lengthKm: number };
type Analysis = { valuePerM2: number; base: Outcome; clean: Outcome; ranks: Rank[]; flags: Flag[]; plant: Plant[] };
type Bill = { title: string; before: Outcome; after: Outcome; cost: number; kind: "fix" | "plant" | "photo"; note?: string; rain: number };
type PhotoResult = { is_drain: boolean; blockage_percent: number; main_material: string; confidence: string; reason_en: string; reason_ur: string };
type Mode = "rain" | "fix";

// The bundler moves maplibre, so tell it where its worker file is (copied to /public by "npm run copyworker").
maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

const LIVE_LAYERS = ["water", "segs-glow", "segs", "bld", "plant"];
const CITY_VIEW = { center: [67.09, 24.925] as [number, number], zoom: 10.7, pitch: 30, bearing: 0, padding: { left: 440, right: 200, top: 40, bottom: 0 } };
const LIVE_PAD = { left: 360, right: 0, top: 130, bottom: 60 };
const NALA_COLOR: any = (base: number) => ["interpolate", ["linear"], ["coalesce", ["feature-state", "b"], base], 0, "#62dfa0", 0.5, "#ffb84d", 0.85, "#ff4d6d"];
const SOURCES = [
  ["Ground heights: Copernicus GLO-30 DEM (ESA, on AWS Open Data)", "https://registry.opendata.aws/copernicus-dem/"],
  ["Buildings and nalas: Overture Maps (OpenStreetMap, Microsoft and others)", "https://docs.overturemaps.org/getting-data/"],
  ["Aug 2020 rain record (223.5 mm in a day) and impacts", "https://en.wikipedia.org/wiki/2020_Karachi_floods"],
  ["PMD Monsoon 2020 rainfall report", "https://cdpc.pmd.gov.pk/Monsoon%202020%20Rainfall%20Report.pdf"],
  ["IBA survey of the 2020 monsoon (knee-deep water, worst areas)", "https://economics.iba.edu.pk/files/priliminary-survey-on-monsoon-rain.pdf"],
  ["Damage by water depth: EU JRC global depth-damage functions", "https://publications.jrc.ec.europa.eu/repository/handle/JRC105688"],
  ["Nala costs: Orangi Rs 15 bn, Gujjar Rs 14.85 bn (Dawn, 2022)", "https://www.dawn.com/news/1698537"],
  ["2020 emergency nala cleaning under the World Bank SWEEP project (Dawn)", "https://dawn.com/news/1568038/pre-drone-survey-of-38-storm-water-drains-in-city-conducted-under-wb-project-meeting-told"],
] as const;

/** Counts smoothly from the shown value to the target. */
function useAnimatedNumber(target: number, ms: number) {
  const [v, setV] = useState(0);
  const shown = useRef(0);
  useEffect(() => {
    const from = shown.current, t0 = performance.now(); let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms)); const e = 1 - Math.pow(1 - k, 3);
      shown.current = from + (target - from) * e; setV(shown.current);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

/** Claude answers in light markdown; show headings, bullets and Urdu lines properly. */
function BriefText({ text }: { text: string }) {
  return (
    <div className="mt-5 text-[15px] leading-relaxed">
      {text.replace(/\*\*/g, "").split("\n").map((raw, i) => {
        const line = raw.trim(); if (!line || /^-{3,}$/.test(line)) return null;
        const urdu = /[\u0600-\u06FF]/.test(line);
        const cls = urdu ? "urdu" : ""; const dir = urdu ? "rtl" : "ltr";
        const h = line.match(/^#+\s*(.*)/); if (h) return <h3 key={i} dir={dir} className={`mt-5 mb-1 text-lg font-bold ${cls}`}>{h[1]}</h3>;
        const b = line.match(/^[-*•]\s+(.*)/);
        if (b) return <div key={i} dir={dir} className={`mt-1.5 flex gap-2.5 ${cls}`}><span className="text-water">•</span><span>{b[1]}</span></div>;
        return <p key={i} dir={dir} className={`mt-2.5 ${cls}`}>{line}</p>;
      })}
    </div>
  );
}

/** Phone photos are huge, so send a smaller JPEG. */
async function shrink(file: File): Promise<Blob> {
  try {
    const img = await createImageBitmap(file); const k = Math.min(1, 1568 / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>(res => c.toBlob(b => res(b ?? file), "image/jpeg", 0.88));
  } catch { return file; }
}

export default function FloodApp() {
  const mapDiv = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const simWorker = useRef<Worker | null>(null);
  const rankWorker = useRef<Worker | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const live = useRef<{ meta: LiveMeta; ground: ArrayBuffer; bCell: Int32Array; bArea: Float32Array; nB: number; lastBucket: Uint8Array; dry: number[] } | null>(null);
  const liveLoad = useRef<Promise<void> | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const plantMarkers = useRef<maplibregl.Marker[]>([]);
  const runId = useRef(0);
  const onFrame = useRef<(msg: any) => void>(() => {});
  const lastPeak = useRef<Float32Array | null>(null);
  const segClick = useRef<(id: number) => void>(() => {});

  const [city, setCity] = useState<CityMeta | null>(null);
  const [stage, setStage] = useState<"city" | "live">("city");
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [rain, setRain] = useState(223.5);
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState<Mode>("rain");
  const [step, setStep] = useState(0);
  const [now, setNow] = useState<Outcome>({ rs: 0, wet: 0 });
  const [last, setLast] = useState<{ rain: number; out: Outcome } | null>(null);
  const [blockage, setBlockage] = useState<number[]>([]);
  const [planted, setPlanted] = useState<number[][]>([]);
  const [rawAnalysis, setRawAnalysis] = useState<Analysis | null>(null);
  const [stale, setStale] = useState(false); // drains changed since the ranking was made
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [bill, setBill] = useState<Bill | null>(null);
  const [photo, setPhoto] = useState<{ url: string; busy: boolean; result?: PhotoResult; error?: string } | null>(null);
  const [brief, setBrief] = useState<{ busy: boolean; text?: string; error?: string } | null>(null);
  const [showSources, setShowSources] = useState(false);
  const [draft, setDraft] = useState<{ value: number; clean: number; build: number } | null>(null);
  const [valuePerM2, setValuePerM2] = useState(DEFAULTS.valuePerM2);
  const [cleanCostPerKm, setCleanCostPerKm] = useState(DEFAULTS.cleanCostPerKm);
  const [newDrainCostPerKm, setNewDrainCostPerKm] = useState(DEFAULTS.newDrainCostPerKm);

  const segments = live.current?.meta.segments ?? [];
  const shownDmg = useAnimatedNumber(now.rs, bill ? 1800 : 250);
  const cityRs = city ? city.totalRs * valuePerM2 / DEFAULTS.valuePerM2 : 0;
  const shownCity = useAnimatedNumber(cityRs, 2400);
  const cinema = running && mode === "rain";

  // Damage is proportional to the value per m2, so the ranking can be rescaled without rerunning the model.
  const analysis = useMemo(() => {
    if (!rawAnalysis) return null;
    const k = valuePerM2 / rawAnalysis.valuePerM2;
    return {
      ...rawAnalysis,
      base: { ...rawAnalysis.base, rs: rawAnalysis.base.rs * k }, clean: { ...rawAnalysis.clean, rs: rawAnalysis.clean.rs * k },
      ranks: rawAnalysis.ranks.map(r => ({ ...r, saved: r.saved * k })), plant: rawAnalysis.plant.map(p => ({ ...p, saved: p.saved * k })),
    };
  }, [rawAnalysis, valuePerM2]);

  // ---------- map ----------
  useEffect(() => {
    if (!mapDiv.current || map.current) return;
    const m = new maplibregl.Map({
      container: mapDiv.current, style: BASE_STYLE, ...CITY_VIEW, zoom: 9.7, pitch: 0, maxPitch: 75,
      attributionControl: { compact: true, customAttribution: "Overture Maps, Copernicus DEM (ESA)" },
    });
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
    map.current = m;
    m.once("style.load", async () => {
      const cm: CityMeta = await (await fetch("/data/city/meta.json")).json();
      if (map.current !== m) return;
      const [x0, y0, x1, y1] = cm.bounds;
      m.addSource("cityflood", { type: "image", url: "/data/city/flood.png", coordinates: [[x0, y1], [x1, y1], [x1, y0], [x0, y0]] });
      m.addLayer({ id: "cityflood", type: "raster", source: "cityflood", paint: { "raster-opacity": 0, "raster-opacity-transition": { duration: 1800, delay: 0 }, "raster-fade-duration": 0, "raster-resampling": "linear" } }, "places");
      m.addSource("citydrains", { type: "geojson", data: "/data/city/drains.geojson" });
      m.addLayer({ id: "citydrains", type: "line", source: "citydrains", paint: { "line-color": "#a7dcf5", "line-opacity": 0.4, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 14, 2] } }, "places");
      const [lx0, ly0, lx1, ly1] = cm.live;
      m.addSource("livebox", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[lx0, ly0], [lx1, ly0], [lx1, ly1], [lx0, ly1], [lx0, ly0]]] } } });
      m.addLayer({ id: "livebox", type: "line", source: "livebox", paint: { "line-color": "#eef3f4", "line-width": 1.5 } });
      setCity(cm);
      m.easeTo({ ...CITY_VIEW, duration: 3200, essential: true });
      setTimeout(() => map.current === m && m.setPaintProperty("cityflood", "raster-opacity", 0.95), 300);
      setTimeout(() => map.current === m && prepareLive(cm).catch(() => {}), 1500); // have 3D ready before anyone asks
    });
    return () => {
      m.remove(); map.current = null; live.current = null; liveLoad.current = null;
      simWorker.current?.terminate(); rankWorker.current?.terminate(); simWorker.current = rankWorker.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") closeModals(); };
    addEventListener("keydown", esc); return () => removeEventListener("keydown", esc);
  });

  // hotspot markers in city view
  useEffect(() => {
    const m = map.current; if (!m || !city) return;
    markers.current.forEach(mk => mk.remove()); markers.current = [];
    if (stage !== "city") return;
    city.hotspots.slice(0, 8).forEach((h, i) => {
      const el = document.createElement("button");
      el.className = "hot"; el.title = h.name; el.setAttribute("aria-label", h.name);
      const dot = document.createElement("span"); dot.textContent = String(i + 1); el.append(dot);
      el.onclick = () => focusHotspot(h);
      markers.current.push(new maplibregl.Marker({ element: el }).setLngLat([h.lon, h.lat]).addTo(m));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city, stage]);

  const inLive = (lon: number, lat: number) => !!city && lon >= city.live[0] - 0.01 && lon <= city.live[2] + 0.01 && lat >= city.live[1] - 0.01 && lat <= city.live[3] + 0.01;
  const focusHotspot = (h: CityMeta["hotspots"][number]) => {
    if (inLive(h.lon, h.lat)) { enterLive(); return; }
    map.current?.flyTo({ center: [h.lon, h.lat], zoom: 13.5, pitch: 40, duration: 1800, essential: true });
  };

  // ---------- painting ----------
  const paintWater = (water: Float32Array) => {
    const c = canvas.current; const L = live.current; if (!c || !L) return;
    const ctx = c.getContext("2d")!; const { w, h } = L.meta;
    const img = ctx.createImageData(w, h); const d = img.data;
    for (let i = 0; i < w * h; i++) {
      const v = water[i]; const o = i * 4;
      if (v < 0.03) continue;
      const t = Math.min(1, v / 1.2);
      d[o] = 40 + 70 * t; d[o + 1] = 130 + 85 * t; d[o + 2] = 215 + 40 * t; d[o + 3] = Math.min(245, 90 + 230 * Math.sqrt(t));
    }
    ctx.putImageData(img, 0, 0);
  };

  const paintBuildings = (hmax: Float32Array) => {
    const m = map.current; const L = live.current; if (!m || !L || !m.getSource("bld")) return;
    for (let j = 0; j < L.nB; j++) {
      const v = hmax[L.bCell[j]];
      const b = v < 0.05 ? 0 : Math.min(40, 1 + Math.floor(v / 0.05));
      if (b !== L.lastBucket[j]) { L.lastBucket[j] = b; m.setFeatureState({ source: "bld", id: j }, { d: b * 0.05 }); }
    }
  };

  const clearDry = () => {
    const m = map.current; const L = live.current; if (!m || !L) return;
    L.dry.forEach(j => m.setFeatureState({ source: "bld", id: j }, { g: false })); L.dry = [];
  };
  /** Light up buildings that had water inside before the fix and stay dry after it. */
  const paintDry = (before: Float32Array, after: Float32Array) => {
    const m = map.current; const L = live.current; if (!m || !L) return;
    for (let j = 0; j < L.nB; j++) if (before[L.bCell[j]] > 0.05 && after[L.bCell[j]] <= 0.05) { L.dry.push(j); m.setFeatureState({ source: "bld", id: j }, { g: true }); }
  };

  // ---------- live area ----------
  const cellLngLat = (i: number): [number, number] => {
    const L = live.current!; const [x0, y0, x1, y1] = L.meta.bounds; const { w, h } = L.meta;
    return [x0 + ((i % w) + 0.5) * (x1 - x0) / w, y1 - (Math.floor(i / w) + 0.5) * (y1 - y0) / h];
  };

  const newWorker = (onMsg: (m: any) => void) => {
    const L = live.current!; const g = L.ground.slice(0);
    const w = new Worker(new URL("../lib/flood.worker.ts", import.meta.url));
    w.onmessage = e => onMsg(e.data);
    w.postMessage({ type: "init", ground: g, meta: L.meta, bCell: L.bCell, bArea: L.bArea, valuePerM2, baseBlockage: DEFAULTS.baseBlockage }, [g]);
    return w;
  };

  /** Rank every stretch again in its own worker, so the rain never has to wait for it. */
  const rerank = (bl: number[], pl: number[][]) => {
    rankWorker.current?.terminate();
    setProgress({ done: 0, total: live.current!.meta.segments.length });
    const value = valuePerM2;
    const w = newWorker(msg => {
      if (msg.type === "progress") setProgress({ done: msg.done, total: msg.total });
      if (msg.type === "analysis") {
        // keep the same new-nala spots, so ones already built stay marked as built
        setRawAnalysis(prev => ({ ...msg, valuePerM2: value, plant: prev ? prev.plant.map(p => ({ ...p, saved: p.saved * value / prev.valuePerM2 })) : msg.plant }));
        setProgress(null); setStale(false); w.terminate(); rankWorker.current = null;
      }
    });
    rankWorker.current = w;
    w.postMessage({ type: "analyze", rain: 223.5, blockage: bl, planted: pl });
  };

  const prepareLive = (cm: CityMeta) => {
    if (liveLoad.current) return liveLoad.current;
    const m = map.current!;
    const job = (async () => {
      const get = async (u: string) => { const r = await fetch(u); if (!r.ok) throw new Error(u); return r; };
      const [meta, ground, bj, saved] = await Promise.all([
        get("/data/live/meta.json").then(r => r.json() as Promise<LiveMeta>),
        get("/data/live/ground.bin").then(r => r.arrayBuffer()),
        get("/data/live/buildings.geojson").then(r => r.json()),
        get("/data/live/analysis.json").then(r => r.json() as Promise<Analysis>).catch(() => null),
      ]);
      if (map.current !== m) return;
      const nB = bj.features.length;
      const bCell = new Int32Array(nB), bArea = new Float32Array(nB);
      bj.features.forEach((f: any, j: number) => { bCell[j] = f.properties.c; bArea[j] = f.properties.a; });
      live.current = { meta, ground, bCell, bArea, nB, lastBucket: new Uint8Array(nB), dry: [] };
      const base = meta.baseBlockage ?? DEFAULTS.baseBlockage;
      const bl = meta.segments.map(() => base); setBlockage(bl);
      const c = document.createElement("canvas"); c.width = meta.w; c.height = meta.h; canvas.current = c;
      const [bx0, by0, bx1, by1] = meta.bounds; const hidden = { visibility: "none" as const };
      m.addSource("water", { type: "canvas", canvas: c, animate: true, coordinates: [[bx0, by1], [bx1, by1], [bx1, by0], [bx0, by0]] } as any);
      m.addLayer({ id: "water", type: "raster", source: "water", layout: hidden, paint: { "raster-opacity": 0.95, "raster-resampling": "linear", "raster-fade-duration": 0 } }, "places");
      m.addSource("segs", { type: "geojson", promoteId: "id", data: { type: "FeatureCollection", features: meta.segments.map(s => ({ type: "Feature", properties: { id: s.id, name: s.name }, geometry: { type: "LineString", coordinates: s.coords } })) } });
      m.addLayer({ id: "segs-glow", type: "line", source: "segs", layout: { "line-cap": "round", ...hidden }, paint: { "line-color": NALA_COLOR(base), "line-width": ["case", ["boolean", ["feature-state", "sel"], false], 28, 16], "line-blur": 9, "line-opacity": 0.5 } }, "places");
      m.addLayer({ id: "segs", type: "line", source: "segs", layout: { "line-cap": "round", ...hidden }, paint: { "line-color": NALA_COLOR(base), "line-width": ["case", ["boolean", ["feature-state", "sel"], false], 9, 5] } }, "places");
      m.addSource("bld", { type: "geojson", data: bj });
      m.addLayer({
        id: "bld", type: "fill-extrusion", source: "bld", layout: hidden,
        paint: {
          "fill-extrusion-height": ["get", "h"], "fill-extrusion-base": 0, "fill-extrusion-opacity": 0.93,
          "fill-extrusion-color": ["case", ["boolean", ["feature-state", "g"], false], "#62dfa0",
            ["interpolate", ["linear"], ["coalesce", ["feature-state", "d"], 0], 0, "#3a474e", 0.06, "#ffd08a", 0.4, "#ff9a5c", 0.8, "#f4533a", 1.6, "#a3182b"]] as any,
        },
      }, "places");
      m.addSource("plant", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({ id: "plant", type: "line", source: "plant", layout: { "line-cap": "round", ...hidden }, paint: { "line-color": ["case", ["==", ["get", "built"], 1], "#62dfa0", "#eef3f4"], "line-width": 4, "line-dasharray": [1.2, 1.6] } }, "places");
      ["segs", "segs-glow"].forEach(l => {
        m.on("click", l, e => { const f = e.features?.[0]; if (f) segClick.current(Number(f.properties!.id)); });
        m.on("mouseenter", l, () => { m.getCanvas().style.cursor = "pointer"; }); m.on("mouseleave", l, () => { m.getCanvas().style.cursor = ""; });
      });
      meta.segments.forEach(s => m.setFeatureState({ source: "segs", id: s.id }, { b: base }));
      simWorker.current = newWorker(msg => { if (msg.type === "ready") setReady(true); else if (msg.type === "frame") onFrame.current(msg); });
      if (saved) setRawAnalysis(saved); else rerank(bl, []);
    })();
    liveLoad.current = job;
    job.catch(() => { liveLoad.current = null; });
    return job;
  };

  const showLive = (on: boolean) => LIVE_LAYERS.forEach(l => map.current?.getLayer(l) && map.current.setLayoutProperty(l, "visibility", on ? "visible" : "none"));
  const liveView = (c: CityMeta) => ({ center: [(c.live[0] + c.live[2]) / 2 + 0.001, (c.live[1] + c.live[3]) / 2 - 0.001] as [number, number], zoom: 14.7, pitch: 58, bearing: -28, padding: LIVE_PAD });

  const enterLive = async () => {
    const m = map.current; if (!m || !city) return;
    setStage("live"); setLoadError("");
    m.setPaintProperty("cityflood", "raster-opacity", 0); m.setPaintProperty("livebox", "line-opacity", 0); m.setPaintProperty("citydrains", "line-opacity", 0.15);
    m.flyTo({ ...liveView(city), duration: 3600, essential: true });
    try { await prepareLive(city); showLive(true); } catch { setLoadError("The 3D data did not load. Go back to the whole city and try again."); }
  };

  const cancelRun = () => { runId.current++; simWorker.current?.postMessage({ type: "stop" }); setRunning(false); setStep(0); };

  const backToCity = () => {
    const m = map.current; if (!m) return;
    if (running) { cancelRun(); setLast(null); setNow({ rs: 0, wet: 0 }); }
    showLive(false);
    m.setPaintProperty("cityflood", "raster-opacity", 0.95); m.setPaintProperty("livebox", "line-opacity", 1); m.setPaintProperty("citydrains", "line-opacity", 0.4);
    m.flyTo({ ...CITY_VIEW, duration: 2600, essential: true });
    setStage("city"); deselect(); setBill(null);
  };

  // ---------- running the flood ----------
  /** Plays one flood and resolves with the damage. During a fix the counter holds still, then drops at the end. */
  const simulate = (rainMm: number, bl: number[], pl: number[][], how: Mode) => new Promise<{ out: Outcome; peak: Float32Array } | null>(resolve => {
    const id = ++runId.current; let n = 0;
    setMode(how); setStep(0); clearDry();
    onFrame.current = msg => {
      if (msg.run !== id) return;
      if (id !== runId.current) { resolve(null); return; }
      paintWater(msg.water); setStep(msg.step);
      if (how === "rain") setNow({ rs: msg.rs, wet: msg.wet });
      if (++n % 3 === 0 || msg.done) paintBuildings(msg.hmax);
      if (msg.done) { lastPeak.current = msg.hmax; resolve({ out: { rs: msg.rs, wet: msg.wet }, peak: msg.hmax }); }
    };
    simWorker.current!.postMessage({ type: "run", id, rain: rainMm, blockage: bl, planted: pl, fast: how === "fix" });
  });

  const rainNow = async (mm: number) => {
    if (!ready || running || !city) return;
    setRain(mm); setBill(null); deselect(); setNow({ rs: 0, wet: 0 }); setRunning(true);
    const v = liveView(city);
    map.current?.easeTo({ ...v, zoom: 15, bearing: v.bearing + 24, pitch: 62, padding: { left: 0, right: 0, top: 150, bottom: 60 }, duration: 8500, essential: true, easing: t => t * (2 - t) });
    const r = await simulate(mm, blockage, planted, "rain"); if (!r) return;
    setLast({ rain: mm, out: r.out }); setRunning(false);
    map.current?.easeTo({ padding: LIVE_PAD, duration: 1200, essential: true });
  };

  /** Reruns the same rain with changed drains and prints the before and after bill. */
  const applyChange = async (info: { title: string; cost: number; kind: Bill["kind"]; note?: string }, bl: number[], pl: number[][]) => {
    if (!ready || running) return;
    setBill(null); setRunning(true);
    let before = last?.rain === rain ? last.out : null;
    if (!before) {
      const r = await simulate(rain, blockage, planted, "rain"); if (!r) return;
      before = r.out; await new Promise(res => setTimeout(res, 700));
    }
    const peak0 = lastPeak.current;
    setBlockage(bl); bl.forEach((b, id) => map.current?.setFeatureState({ source: "segs", id }, { b }));
    setPlanted(pl); setStale(true);
    const r = await simulate(rain, bl, pl, "fix"); if (!r) return;
    if (peak0) paintDry(peak0, r.peak);
    setBill({ ...info, before, after: r.out, rain }); setNow(r.out); setLast({ rain, out: r.out }); setRunning(false);
  };

  const fixSeg = (id: number) => {
    const s = segments[id]; if (!s || running) return;
    selectSeg(id); flyToSeg(s);
    applyChange({ title: `${s.name}, stretch ${id + 1} cleaned`, cost: s.lengthKm * cleanCostPerKm, kind: "fix" }, blockage.map((b, i) => i === id ? 0 : b), planted);
  };
  const dirtyKm = segments.reduce((a, s) => a + (blockage[s.id] > 0 ? s.lengthKm : 0), 0);
  const fixAll = () => {
    if (running || !city) return;
    deselect(); map.current?.flyTo({ ...liveView(city), duration: 1600, essential: true });
    applyChange({ title: `All ${segments.length} nala stretches cleaned`, cost: dirtyKm * cleanCostPerKm, kind: "fix" }, blockage.map(() => 0), planted);
  };
  const plantAt = (p: Plant) => {
    if (running || planted.includes(p.path)) return;
    deselect(); map.current?.flyTo({ center: cellLngLat(p.cell), zoom: 15.4, duration: 1400, essential: true });
    applyChange({ title: "New nala built", cost: p.lengthKm * newDrainCostPerKm, kind: "plant", note: "The route is a first sketch to the nearest existing nala. It needs a site survey." }, blockage, [...planted, p.path]);
  };

  const deselect = () => { setSelected(prev => { if (prev !== null) map.current?.setFeatureState({ source: "segs", id: prev }, { sel: false }); return null; }); setPhoto(null); };
  const selectSeg = (id: number) => { deselect(); setSelected(id); map.current?.setFeatureState({ source: "segs", id }, { sel: true }); };
  segClick.current = id => { if (!running) { setBill(null); selectSeg(id); } };
  const flyToSeg = (s: Segment) => map.current?.flyTo({ center: s.coords[Math.floor(s.coords.length / 2)], zoom: 15.7, pitch: 60, padding: { ...LIVE_PAD, right: 320 }, duration: 1600, essential: true });

  // new-nala suggestions on the map
  useEffect(() => {
    const m = map.current; plantMarkers.current.forEach(p => p.remove()); plantMarkers.current = [];
    if (!m || !analysis || stage !== "live" || !live.current) return;
    (m.getSource("plant") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: analysis.plant.map(s => ({ type: "Feature" as const, properties: { built: planted.includes(s.path) ? 1 : 0 }, geometry: { type: "LineString" as const, coordinates: s.path.map(cellLngLat) } })) });
    analysis.plant.forEach((p, i) => {
      const built = planted.includes(p.path);
      const el = document.createElement("button"); el.className = `spot${built ? " built" : ""}`;
      const tag = document.createElement("span"); tag.textContent = built ? "New nala built" : `No nala here (spot ${i + 1})`; el.append(tag);
      el.onclick = () => plantAt(p);
      plantMarkers.current.push(new maplibregl.Marker({ element: el }).setLngLat(cellLngLat(p.cell)).addTo(m));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, planted, stage, ready, running, last, blockage]);

  const reset = () => {
    const L = live.current; const m = map.current; if (!L || !m || !city) return;
    cancelRun(); deselect(); setBill(null); setLast(null); setNow({ rs: 0, wet: 0 });
    const base = L.meta.baseBlockage ?? DEFAULTS.baseBlockage;
    setBlockage(L.meta.segments.map(() => base)); setPlanted([]);
    L.meta.segments.forEach(s => m.setFeatureState({ source: "segs", id: s.id }, { b: base }));
    const z = new Float32Array(L.meta.w * L.meta.h); paintWater(z); paintBuildings(z); clearDry();
    rankWorker.current?.terminate(); rankWorker.current = null; setProgress(null); setStale(false);
    fetch("/data/live/analysis.json").then(r => r.json()).then(setRawAnalysis).catch(() => {});
    m.flyTo({ ...liveView(city), duration: 1600, essential: true });
  };

  const uploadPhoto = async (id: number, file: File) => {
    const url = URL.createObjectURL(file); setPhoto({ url, busy: true });
    try {
      const fd = new FormData(); fd.append("photo", await shrink(file), "photo.jpg");
      const r = await fetch("/api/photo", { method: "POST", body: fd }); const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Claude could not read the photo. Try again.");
      setPhoto({ url, busy: false, result: j });
      if (j.is_drain) await applyChange({ title: `Claude reads stretch ${id + 1} as ${j.blockage_percent}% blocked`, cost: 0, kind: "photo", note: j.reason_en }, blockage.map((b, i) => i === id ? j.blockage_percent / 100 : b), planted);
    } catch (e: any) { setPhoto({ url, busy: false, error: e.message }); }
  };

  const ranked = useMemo(() => {
    if (!analysis || !segments.length) return [];
    return analysis.ranks.map(r => {
      const s = segments[r.id]; const cost = s.lengthKm * cleanCostPerKm;
      return { ...r, seg: s, cost, ratio: r.saved / Math.max(cost, 1), flag: analysis.flags[r.id]?.verdict ?? "ok" };
    }).filter(r => r.saved > 0).sort((a, b) => b.ratio - a.ratio);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, cleanCostPerKm]);
  const best = ranked.find(r => blockage[r.id] > 0);
  const count = (v: Flag["verdict"]) => analysis?.flags.filter(f => f.verdict === v).length ?? 0;

  const askBrief = async () => {
    if (!analysis) return; setBrief({ busy: true });
    const data = {
      area: "Gujjar Nala corridor (Liaquatabad, Gulberg, North Nazimabad), Karachi", rain_mm: 223.5, rain_note: "Same as the record day of August 2020",
      damage_now_rs: Math.round(analysis.base.rs), buildings_with_water_now: analysis.base.wet,
      damage_if_all_nalas_cleaned_rs: Math.round(analysis.clean.rs), buildings_with_water_if_cleaned: analysis.clean.wet,
      fix_first: ranked.slice(0, 3).map(r => ({ nala: r.seg.name, stretch: r.id + 1, length_km: r.seg.lengthKm, rs_saved: Math.round(r.saved), cleaning_cost_rs: Math.round(r.cost), rs_saved_per_rs_spent: +r.ratio.toFixed(1) })),
      build_new: analysis.plant.map(p => ({ rs_saved: Math.round(p.saved), length_km: +p.lengthKm.toFixed(2), cost_rs: Math.round(p.lengthKm * newDrainCostPerKm) })),
      too_small_stretches: analysis.flags.filter(f => f.verdict === "too_small").map(f => f.id + 1),
      likely_choked_stretches: analysis.flags.filter(f => f.verdict === "choked").map(f => f.id + 1),
      city_wide_estimate_rs: Math.round(cityRs), city_buildings_with_water: city?.wetBuildings,
      assumptions: { nala_blockage_before_any_fix: DEFAULTS.baseBlockage, rs_per_m2_ground_floor: valuePerM2, cleaning_cost_per_km_rs: cleanCostPerKm, new_drain_cost_per_km_rs: newDrainCostPerKm },
    };
    try {
      const r = await fetch("/api/brief", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || "Claude could not write the briefing. Try again.");
      setBrief(b => b && { busy: false, text: j.text });
    } catch (e: any) { setBrief(b => b && { busy: false, error: e.message }); }
  };

  const applySettings = () => {
    if (!draft) return;
    const k = draft.value / valuePerM2;
    setNow(n => ({ ...n, rs: n.rs * k })); setLast(l => l && { ...l, out: { ...l.out, rs: l.out.rs * k } }); setBill(null);
    setValuePerM2(draft.value); setCleanCostPerKm(draft.clean); setNewDrainCostPerKm(draft.build);
    simWorker.current?.postMessage({ type: "setValue", valuePerM2: draft.value });
    setDraft(null);
  };
  const closeModals = () => { setShowSources(false); setDraft(null); setBrief(null); };

  const sel = selected !== null ? segments[selected] : null;
  const selRank = sel ? ranked.find(r => r.id === sel.id) : undefined;
  const selFlag = sel && analysis ? analysis.flags[sel.id] : undefined;
  const saved = bill ? bill.before.rs - bill.after.rs : 0;
  const maxHot = city?.hotspots[0]?.rs ?? 1;

  return (
    <div className={`relative h-screen w-screen overflow-hidden ${cinema ? "cinema" : ""}`}>
      <div className="absolute inset-0"><div ref={mapDiv} className="h-full w-full" /></div>
      <Rain on={cinema && step < 160} heavy={rain > 150} />
      <div className={`scrim-left absolute inset-0 pointer-events-none transition-opacity duration-1000 ${stage === "city" ? "" : "opacity-0"}`} />
      <div className={`scrim-top absolute inset-x-0 top-0 h-72 pointer-events-none transition-opacity duration-1000 ${stage === "live" ? "" : "opacity-0"}`} />

      {/* top bar */}
      <header className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-8 h-16 pointer-events-none">
        <div className="flex items-center gap-3 pointer-events-auto">
          <span className="text-lg font-bold">Barish ka Bill</span>
          <span className="urdu text-[15px] text-fog" lang="ur">بارش کا بل</span>
        </div>
        <nav className="flex gap-6 text-sm pointer-events-auto">
          {stage === "live" && <button onClick={backToCity} className="quiet">Whole city</button>}
          <button onClick={() => setDraft({ value: valuePerM2, clean: cleanCostPerKm, build: newDrainCostPerKm })} className="quiet" disabled={running}>Assumptions</button>
          <button onClick={() => setShowSources(true)} className="quiet">Sources</button>
        </nav>
      </header>

      {/* CITY */}
      {stage === "city" && city && (
        <>
          <main className="absolute left-8 top-16 bottom-0 w-[520px] flex flex-col justify-center pb-10 rise pointer-events-none">
            <p className="text-xl text-paper/90">If the rain of August 2020 falls again, Karachi&apos;s bill is</p>
            <h1 className="big mt-4 text-damage text-[clamp(84px,9.4vw,148px)]">
              <span className="block">Rs {Math.round(shownCity / 1e7).toLocaleString("en-IN")}</span>
              <span className="block">crore</span>
            </h1>
            <p className="mt-6 text-lg leading-snug text-paper/90 max-w-[440px]">
              One day, {city.rainMm} mm. Water gets inside an estimated <b className="num">{city.wetBuildings.toLocaleString("en-IN")}</b> of {(city.buildings / 1e5).toFixed(1)} lakh buildings.
            </p>
            <button onClick={enterLive} className="primary mt-8 self-start px-6 py-3.5 text-base pointer-events-auto">See it flood Gujjar Nala in 3D</button>
            <p className="mt-7 text-[13px] leading-snug text-fog max-w-[440px]">
              Model estimate of building damage, assuming nalas start 85% blocked. Built from public ground, building and drain data.{" "}
              <button className="underline underline-offset-2 hover:text-paper pointer-events-auto" onClick={() => setShowSources(true)}>See sources</button>
            </p>
          </main>
          <aside className="absolute right-8 top-20 w-[270px] panel p-4 rise hidden lg:block" style={{ animationDelay: ".5s" }}>
            <h2 className="text-sm font-semibold">Worst-hit areas</h2>
            <div className="mt-2">
              {city.hotspots.slice(0, 8).map((h, i) => (
                <button key={h.name} onClick={() => focusHotspot(h)} className="group w-full py-1.5 text-left">
                  <span className="flex justify-between gap-2 text-[13px]">
                    <span className="truncate text-paper/90 group-hover:text-white"><span className="inline-block w-4 text-fog num">{i + 1}</span>{h.name}</span>
                    <span className="num shrink-0 text-fog group-hover:text-paper">{rs(h.rs * valuePerM2 / DEFAULTS.valuePerM2)}</span>
                  </span>
                  <span className="mt-1 ml-4 block h-[3px] rounded bg-line"><span className="block h-full rounded bg-damage" style={{ width: `${h.rs / maxHot * 100}%` }} /></span>
                </button>
              ))}
            </div>
          </aside>
        </>
      )}

      {/* LIVE: counter */}
      {stage === "live" && (
        <section className="absolute inset-x-0 top-14 text-center pointer-events-none">
          <p className="text-sm text-fog">{running && mode === "fix" ? "Same rain, drains changed. Working out the new bill" : bill ? `New estimated bill, ${rain} mm of rain` : now.rs > 0 ? `Estimated flood damage, ${rain} mm of rain` : "Gujjar Nala, before the rain"}</p>
          <div className={`big mt-2 transition-[font-size,color] duration-500 ${cinema ? "text-[clamp(72px,9vw,136px)]" : "text-[clamp(56px,6vw,88px)]"} ${bill && saved > 0 && bill.kind !== "photo" ? "text-saved" : now.rs > 0 ? "text-damage" : "text-fog"} ${running && mode === "fix" ? "opacity-60" : ""}`}>{rsCounter(shownDmg)}</div>
          <p className="mt-2 text-[15px] num">
            {bill && bill.kind !== "photo" && saved > 0
              ? <span className="drop inline-block font-semibold text-saved">Down {rs(saved)} from {rsCounter(bill.before.rs)}</span>
              : now.rs > 0 ? `Water inside ${now.wet.toLocaleString("en-IN")} of ${(live.current?.nB ?? 0).toLocaleString("en-IN")} buildings`
              : <span className="text-fog">{(live.current?.nB ?? 34565).toLocaleString("en-IN")} real buildings, all dry</span>}
          </p>
        </section>
      )}

      {/* LIVE: fix list */}
      {stage === "live" && (
        <aside className={`absolute left-6 top-20 bottom-6 w-[348px] panel flex flex-col transition-all duration-700 ${cinema ? "-translate-x-[110%] opacity-0" : ""}`} inert={cinema}>
          <div className="px-4 pt-4">
            <h2 className="font-semibold">Fix these first</h2>
            <p className="mt-0.5 text-[13px] text-fog">Rupees saved for every Rs 1 of cleaning, each stretch fixed on its own.</p>
            {analysis && <p className="mt-2 text-[13px] text-fog num">{segments.length} stretches checked: <span className="text-paper">{count("choked")} likely choked, {count("too_small")} too small</span></p>}
            {progress && <p className="mt-2 text-[13px] text-water num">Ranking stretches, {progress.done} of {progress.total}</p>}
            {stale && !progress && <button onClick={() => rerank(blockage, planted)} disabled={running} className="mt-2 text-[13px] text-water underline underline-offset-2">Drains changed. Rank again</button>}
          </div>
          <div className="mt-3 flex-1 min-h-0 overflow-auto scroll-thin px-2">
            {(showAll ? ranked : ranked.slice(0, 5)).map(r => (
              <button key={r.id} disabled={running} onClick={() => { setBill(null); selectSeg(r.id); flyToSeg(r.seg); }}
                className={`w-full rounded-lg px-2 py-2 text-left flex items-center gap-3 ${selected === r.id ? "bg-white/10" : "hover:bg-white/5"}`}>
                <span className="big w-[56px] shrink-0 text-2xl text-saved">{perRupee(r.ratio)}</span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium truncate">{r.seg.name}, stretch {r.id + 1}</span>
                  <span className="block text-xs text-fog num">Saves {rs(r.saved)}, costs {rs(r.cost)}</span>
                  {(blockage[r.id] === 0 || r.flag !== "ok") && <span className={`block text-xs ${blockage[r.id] === 0 ? "text-saved" : "text-[#ff8fa3]"}`}>{blockage[r.id] === 0 ? "Cleaned" : r.flag === "too_small" ? "Too small, needs widening" : "Likely choked"}</span>}
                </span>
              </button>
            ))}
            {ranked.length > 5 && <button onClick={() => setShowAll(!showAll)} className="quiet px-2 py-2 text-[13px]">{showAll ? "Show top 5" : `Show all ${ranked.length}`}</button>}
            {analysis && analysis.plant.length > 0 && (
              <div className="mt-2 border-t border-line px-2 pt-3 pb-2">
                <h2 className="font-semibold text-sm">Build a new nala</h2>
                <p className="mt-0.5 text-[13px] text-fog">Water collects here and no nala exists.</p>
                {analysis.plant.map((p, i) => {
                  const built = planted.includes(p.path);
                  return (
                    <div key={i} className="mt-2.5 flex items-center justify-between gap-2">
                      <div><div className="text-sm">Spot {i + 1}, {p.lengthKm.toFixed(1)} km</div><div className="text-xs text-fog num">Saves {rs(p.saved)}, costs {rs(p.lengthKm * newDrainCostPerKm)}</div></div>
                      <button disabled={built || running || !ready} onClick={() => plantAt(p)} className="secondary px-3 py-1.5 text-[13px]">{built ? "Built" : "Build"}</button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="p-3 flex gap-2 border-t border-line">
            <button onClick={askBrief} disabled={!analysis || running} className="secondary flex-1 py-2.5 text-sm">Brief the Mayor</button>
            <button onClick={reset} disabled={running} className="quiet px-3 text-sm">Reset</button>
          </div>
        </aside>
      )}

      {/* LIVE: main controls */}
      {stage === "live" && (
        <div className={`absolute bottom-8 z-10 flex flex-col items-center gap-3 transition-all duration-700 -translate-x-1/2 ${cinema ? "left-1/2" : "left-1/2 lg:left-[calc(50%+46px)]"}`}>
          {loadError ? <div className="panel px-5 py-3 text-sm">{loadError}</div>
            : !ready ? <div className="panel px-5 py-3 text-sm">Loading 34,565 buildings</div>
            : running ? (
              <div className="panel px-5 py-3 w-[300px]">
                <div className="flex justify-between text-sm"><span>{step < 160 ? "Rain falling" : "Water draining"}</span><span className="text-fog num">{rain} mm</span></div>
                <div className="mt-2 h-1 rounded bg-line overflow-hidden"><div className="h-full bg-water" style={{ width: `${step / 3.6}%` }} /></div>
              </div>
            ) : (
              <div className="panel p-2 flex items-stretch gap-2">
                {last && best && (
                  <button onClick={() => fixSeg(best.id)} className="primary px-5 py-2.5 text-left whitespace-nowrap">
                    <span className="block text-base">Fix {planted.length || stale ? "the next" : "this"} drain</span>
                    <span className="block text-xs font-normal opacity-70 num">Stretch {best.id + 1}, {rs(best.cost)}</span>
                  </button>
                )}
                {last && dirtyKm > 0 && (
                  <button onClick={fixAll} className="secondary px-4 py-2.5 text-left whitespace-nowrap">
                    <span className="block text-sm">Clean them all</span><span className="block text-xs text-fog num">{rs(dirtyKm * cleanCostPerKm)}</span>
                  </button>
                )}
                {[...RAIN_PRESETS].reverse().map((p, i) => (
                  <button key={p.mm} onClick={() => rainNow(p.mm)} className={`${!last && i === 0 ? "primary px-6" : "secondary px-4"} py-2.5 text-left whitespace-nowrap`}>
                    <span className={`block ${!last && i === 0 ? "text-base" : "text-sm"}`}>Rain {p.label}</span>
                    <span className="block text-xs font-normal opacity-70">{p.sub}</span>
                  </button>
                ))}
              </div>
            )}
        </div>
      )}

      {/* LIVE: selected stretch */}
      {stage === "live" && sel && !bill && !cinema && (
        <aside className="absolute right-6 top-20 w-[300px] max-h-[calc(100vh-200px)] overflow-auto scroll-thin panel p-4 rise">
          <div className="flex items-start justify-between">
            <div><h2 className="text-lg font-semibold leading-tight">{sel.name}</h2><p className="text-[13px] text-fog">Stretch {sel.id + 1}, {(sel.lengthKm * 1000).toFixed(0)} m long</p></div>
            <button onClick={deselect} className="quiet px-1" aria-label="Close">✕</button>
          </div>
          <div className="mt-4 flex justify-between text-sm"><span>Blocked{photo?.result?.is_drain ? " (from photo)" : blockage[sel.id] > 0 ? " (assumed)" : ""}</span><span className="num font-semibold">{Math.round((blockage[sel.id] ?? 0) * 100)}%</span></div>
          <div className="mt-1.5 h-1.5 rounded bg-line overflow-hidden"><div className="h-full rounded bg-[#ff4d6d] transition-all duration-700" style={{ width: `${(blockage[sel.id] ?? 0) * 100}%` }} /></div>
          {selFlag && selFlag.verdict !== "ok" && (
            <p className="mt-3 text-[13px] leading-snug text-[#ffb3c0]">
              {selFlag.verdict === "too_small"
                ? `Too small. Water still stands ${selFlag.depthClean.toFixed(2)} m deep beside it when clean, so widening helps more than cleaning.`
                : `Likely choked. Water stands ${selFlag.depthBlocked.toFixed(2)} m deep beside it, and cleaning brings that to ${selFlag.depthClean.toFixed(2)} m.`}
            </p>
          )}
          <dl className="mt-3 text-sm num">
            <div className="flex justify-between py-1.5 border-t border-line"><dt className="text-fog">Cleaning costs</dt><dd>{rs(sel.lengthKm * cleanCostPerKm)}</dd></div>
            <div className="flex justify-between py-1.5 border-t border-line"><dt className="text-fog">Saves at 223.5 mm</dt><dd className="text-saved">{selRank ? rs(selRank.saved) : blockage[sel.id] === 0 ? "Already clean" : "Under Rs 1"}</dd></div>
          </dl>
          <button disabled={!ready || running || blockage[sel.id] === 0} onClick={() => fixSeg(sel.id)} className="primary mt-3 w-full py-2.5">{blockage[sel.id] === 0 ? "Cleaned" : "Fix this drain"}</button>
          <label className={`secondary mt-2 w-full py-2.5 text-sm grid place-items-center cursor-pointer focus-within:border-water ${running || photo?.busy ? "opacity-40 pointer-events-none" : ""}`}>
            Check a photo with Claude
            <input type="file" accept="image/*" className="sr-only" onChange={e => { const f = e.target.files?.[0]; if (f) uploadPhoto(sel.id, f); e.target.value = ""; }} />
          </label>
          {photo && (
            <div className="mt-3 flex gap-3 items-start rise">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="Uploaded nala" className="w-20 h-20 object-cover rounded-lg" />
              <div className="text-[13px] flex-1 leading-snug">
                {photo.busy && "Claude is reading the photo"}
                {photo.error && <span className="text-[#ffb3c0]">{photo.error}</span>}
                {photo.result && (photo.result.is_drain ? (
                  <>
                    <div className="font-semibold">{photo.result.blockage_percent}% blocked, {photo.result.main_material}</div>
                    <div className="text-fog mt-0.5">{photo.result.reason_en}</div>
                    <div className="urdu mt-1" dir="rtl" lang="ur">{photo.result.reason_ur}</div>
                    <div className="text-fog mt-0.5">Claude&apos;s confidence: {photo.result.confidence}</div>
                  </>
                ) : "This does not look like a drain, so nothing changed.")}
              </div>
            </div>
          )}
        </aside>
      )}

      {/* LIVE: the bill */}
      {stage === "live" && bill && (
        <aside className="slip absolute right-6 top-20 w-[300px] max-h-[calc(100vh-190px)] overflow-auto" aria-live="polite">
          <div className="flex items-center justify-between"><span className="font-bold">Barish ka Bill</span><button onClick={() => setBill(null)} aria-label="Close" className="px-1 opacity-60 hover:opacity-100">✕</button></div>
          <p className="mt-3 text-[15px] font-semibold leading-snug">{bill.title}</p>
          {bill.note && <p className="mt-1 text-[13px] leading-snug opacity-80">{bill.note}</p>}
          <div className="mt-3 num">
            <div className="slip-row"><span>Bill before</span><span className={bill.kind === "photo" ? "" : "line-through opacity-70"}>{rsCounter(bill.before.rs)}</span></div>
            <div className="slip-row"><span>Bill after</span><b>{rsCounter(bill.after.rs)}</b></div>
            <div className="slip-row"><span>Buildings with water</span><span>{bill.before.wet.toLocaleString("en-IN")} → {bill.after.wet.toLocaleString("en-IN")}</span></div>
            {bill.kind !== "photo" && <div className="slip-row"><span>{bill.kind === "plant" ? "Cost to build" : "Cost to clean"}</span><span>{rs(bill.cost)}</span></div>}
          </div>
          {bill.kind === "photo" ? (
            <><p className="mt-4 text-sm">The photo changes the estimate by</p><p className="big mt-1 text-4xl">{saved >= 0 ? "−" : "+"}{rs(Math.abs(saved))}</p></>
          ) : (
            <><p className="mt-4 text-sm">Every Rs 1 spent saves</p><p className="big mt-1 text-[68px]">{perRupee(saved / Math.max(bill.cost, 1))}</p></>
          )}
          <p className="mt-3 text-xs leading-snug opacity-75">Model estimate for one {bill.rain} mm day. Costs are assumptions you can change.</p>
        </aside>
      )}

      {/* LIVE: legend */}
      {stage === "live" && !cinema && (
        <div className="absolute right-16 bottom-8 panel px-3 py-2.5 text-xs space-y-1.5 hidden [@media(min-width:1280px)_and_(min-height:740px)]:block">
          <div className="flex items-center gap-2"><span className="w-5 h-1 rounded bg-[#ff4d6d]" />Choked nala</div>
          <div className="flex items-center gap-2"><span className="w-5 h-1 rounded bg-saved" />Clean nala</div>
          <div className="flex items-center gap-2"><span className="w-5 border-t-2 border-dashed border-paper" />Suggested new nala</div>
          <div className="flex items-center gap-2"><span className="flex"><i className="w-2.5 h-2.5 bg-[#ffd08a]" /><i className="w-2.5 h-2.5 bg-[#ff9a5c]" /><i className="w-2.5 h-2.5 bg-[#f4533a]" /></span>Water inside, ankle to waist</div>
          {bill && <div className="flex items-center gap-2"><span className="w-2.5 h-2.5 bg-saved" />Dry after the fix</div>}
        </div>
      )}

      {/* MODALS */}
      {(showSources || draft || brief) && (
        <div className="absolute inset-0 z-20 bg-black/60 grid place-items-center p-6" onClick={closeModals}>
          <div role="dialog" aria-modal="true" className="panel p-7 max-w-2xl w-full max-h-[85vh] overflow-auto scroll-thin rise" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold">{showSources ? "Where the numbers come from" : draft ? "Assumptions you can change" : "Briefing for the Mayor"}</h2>
              <div className="flex gap-4 text-sm">
                {!showSources && brief?.text && <button onClick={() => navigator.clipboard.writeText(brief.text!)} className="quiet">Copy</button>}
                <button onClick={closeModals} className="quiet" aria-label="Close">✕</button>
              </div>
            </div>
            {showSources ? (
              <>
                <p className="mt-3 text-[15px] leading-relaxed text-paper/90">Rain falls on a grid of real ground heights (15 m squares in the 3D area). Water moves downhill, and nalas remove it up to their capacity. Damage follows how deep the water gets at each building.</p>
                <p className="mt-2 text-[15px] leading-relaxed text-paper/90"><b>These are estimates, not measured losses.</b> How blocked the nalas are (85%), the Rs {valuePerM2.toLocaleString("en-IN")} per m² value and the repair costs are assumptions. Trust the ranking more than the exact rupees, and check on site before spending.</p>
                <ul className="mt-4 space-y-2 text-sm">{SOURCES.map(([t, u]) => <li key={u}><a className="text-water hover:underline" href={u} target="_blank" rel="noreferrer">{t}</a></li>)}</ul>
              </>
            ) : draft ? (
              <form onSubmit={e => { e.preventDefault(); applySettings(); }}>
                <div className="mt-4 space-y-4 text-sm">
                  {([["value", "Damage value per m² of ground floor (Rs)", "At 8,000, a 100 m² home with knee-deep water loses about Rs 2.6 lakh."], ["clean", "Cleaning cost per km of nala (Rs)", ""], ["build", "New nala cost per km (Rs)", ""]] as const).map(([k, label, hint]) => (
                    <label key={k} className="block">{label}
                      <input type="number" min={1} required value={draft[k] || ""} onChange={e => setDraft({ ...draft, [k]: +e.target.value })} className="mt-1.5 w-full rounded-lg bg-ink border border-line px-3 py-2.5 text-base num" />
                      {hint && <span className="mt-1 block text-[13px] text-fog">{hint}</span>}
                    </label>
                  ))}
                </div>
                <button className="primary mt-6 px-5 py-2.5">Apply and re-rank</button>
              </form>
            ) : brief && (
              <>
                {brief.busy && <p className="mt-4 text-fog">Claude is writing the briefing. This can take up to a minute.</p>}
                {brief.error && <p className="mt-4 text-[#ffb3c0]">{brief.error}</p>}
                {brief.text && <><p className="mt-1 text-[13px] text-fog">Drafted by Claude from this simulation. Check it before sending.</p><BriefText text={brief.text} /></>}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
