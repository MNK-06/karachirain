"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MLMap } from "maplibre-gl";
import type { LiveMeta, Segment } from "@/lib/sim";
import { DEFAULTS, RAIN_PRESETS, rs } from "@/lib/config";

type CityMeta = {
  bounds: [number, number, number, number]; totalRs: number; wetBuildings: number; buildings: number; rainMm: number;
  hotspots: { name: string; lon: number; lat: number; rs: number; wet: number }[]; live: [number, number, number, number];
};
type Rank = { id: number; saved: number; wetAfter?: number };
type Flag = { id: number; depthBlocked: number; depthClean: number; verdict: "too_small" | "choked" | "ok" };
type Plant = { cell: number; path: number[]; saved: number; lengthKm: number };
type Analysis = { base: { rs: number; wet: number }; clean: { rs: number; wet: number }; ranks: Rank[]; flags: Flag[]; plant: Plant[] };
type FixCard = { title: string; before: number; after: number; cost: number; kind: "fix" | "plant" | "photo"; note?: string };
type PhotoResult = { is_drain: boolean; blockage_percent: number; main_material: string; confidence: string; reason_en: string; reason_ur: string };

const BASEMAP = "https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png";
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

function useAnimatedNumber(target: number, ms = 500) {
  const [v, setV] = useState(target);
  const from = useRef(target); const start = useRef(0); const raf = useRef(0);
  useEffect(() => {
    from.current = v; start.current = performance.now();
    cancelAnimationFrame(raf.current);
    const tick = (t: number) => {
      const k = Math.min(1, (t - start.current) / ms); const e = 1 - Math.pow(1 - k, 3);
      setV(from.current + (target - from.current) * e);
      if (k < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  return v;
}

export default function FloodApp() {
  const mapDiv = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const worker = useRef<Worker | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const live = useRef<{ meta: LiveMeta; bCell: Int32Array; nB: number; lastBucket: Uint8Array } | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const plantMarkers = useRef<maplibregl.Marker[]>([]);
  const pendingCard = useRef<((rsAfter: number) => void) | null>(null);

  const [city, setCity] = useState<CityMeta | null>(null);
  const [stage, setStage] = useState<"city" | "live">("city");
  const [loadingLive, setLoadingLive] = useState(false);
  const [ready, setReady] = useState(false);
  const [rain, setRain] = useState(223.5);
  const [running, setRunning] = useState(false);
  const [step, setStep] = useState(0);
  const [dmg, setDmg] = useState(0);
  const [wet, setWet] = useState(0);
  const [lastRun, setLastRun] = useState<{ rain: number; rs: number; wet: number } | null>(null);
  const [blockage, setBlockage] = useState<number[]>([]);
  const [planted, setPlanted] = useState<number[][]>([]);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [card, setCard] = useState<FixCard | null>(null);
  const [photo, setPhoto] = useState<{ url: string; busy: boolean; result?: PhotoResult; error?: string } | null>(null);
  const [brief, setBrief] = useState<{ busy: boolean; text?: string; error?: string } | null>(null);
  const [showSources, setShowSources] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [valuePerM2, setValuePerM2] = useState(DEFAULTS.valuePerM2);
  const [cleanCostPerKm, setCleanCostPerKm] = useState(DEFAULTS.cleanCostPerKm);
  const [newDrainCostPerKm, setNewDrainCostPerKm] = useState(DEFAULTS.newDrainCostPerKm);

  const shownDmg = useAnimatedNumber(dmg, 250);
  const segments = live.current?.meta.segments ?? [];

  // ---------- map ----------
  useEffect(() => {
    if (!mapDiv.current || map.current) return;
    const m = new maplibregl.Map({
      container: mapDiv.current,
      style: {
        version: 8,
        sources: { base: { type: "raster", tiles: ["a", "b", "c", "d"].map(s => BASEMAP.replace("basemaps", `${s}.basemaps`)), tileSize: 256, attribution: "© OpenStreetMap contributors © CARTO" } },
        layers: [{ id: "bg", type: "background", paint: { "background-color": "#070b14" } }, { id: "base", type: "raster", source: "base", paint: { "raster-opacity": 0.9 } }],
      },
      center: [67.08, 24.93], zoom: 10.6, pitch: 0, maxPitch: 75, attributionControl: { compact: true },
    });
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
    map.current = m;
    m.on("load", async () => {
      const cm: CityMeta = await (await fetch("/data/city/meta.json")).json();
      setCity(cm);
      const [x0, y0, x1, y1] = cm.bounds;
      m.addSource("cityflood", { type: "image", url: "/data/city/flood.png", coordinates: [[x0, y1], [x1, y1], [x1, y0], [x0, y0]] });
      m.addLayer({ id: "cityflood", type: "raster", source: "cityflood", paint: { "raster-opacity": 0.9, "raster-fade-duration": 0, "raster-resampling": "linear" } });
      m.addSource("citydrains", { type: "geojson", data: "/data/city/drains.geojson" });
      m.addLayer({ id: "citydrains", type: "line", source: "citydrains", paint: { "line-color": "#5ee7ff", "line-opacity": 0.55, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 2] } });
      const [lx0, ly0, lx1, ly1] = cm.live;
      m.addSource("livebox", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[lx0, ly0], [lx1, ly0], [lx1, ly1], [lx0, ly1], [lx0, ly0]]] } } });
      m.addLayer({ id: "livebox", type: "line", source: "livebox", paint: { "line-color": "#ffd166", "line-width": 2, "line-dasharray": [2, 2] } });
    });
    return () => { m.remove(); map.current = null; };
  }, []);

  // hotspot markers in city view
  useEffect(() => {
    const m = map.current; if (!m || !city) return;
    markers.current.forEach(mk => mk.remove()); markers.current = [];
    if (stage !== "city") return;
    city.hotspots.slice(0, 8).forEach((h, i) => {
      const el = document.createElement("button");
      el.className = "group flex items-center gap-2";
      el.innerHTML = `<span class="pulse block w-3.5 h-3.5 rounded-full bg-rose-500 shadow-[0_0_18px_rgba(255,80,80,.9)]"></span><span class="glass rounded-md px-2 py-1 text-[11px] font-semibold text-white whitespace-nowrap">${i + 1}. ${h.name} · ${rs(h.rs)}</span>`;
      el.onclick = () => focusHotspot(h);
      markers.current.push(new maplibregl.Marker({ element: el, anchor: "left" }).setLngLat([h.lon, h.lat]).addTo(m));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city, stage]);

  const inLive = (lon: number, lat: number) => !!city && lon >= city.live[0] - 0.01 && lon <= city.live[2] + 0.01 && lat >= city.live[1] - 0.01 && lat <= city.live[3] + 0.01;

  const focusHotspot = (h: CityMeta["hotspots"][number]) => {
    if (inLive(h.lon, h.lat)) { enterLive(); return; }
    map.current?.flyTo({ center: [h.lon, h.lat], zoom: 13.5, pitch: 0, duration: 1600 });
  };

  // ---------- worker ----------
  const ensureWorker = () => {
    if (worker.current) return worker.current;
    const w = new Worker(new URL("../lib/flood.worker.ts", import.meta.url));
    w.onmessage = (e) => onWorker(e.data);
    worker.current = w; return w;
  };

  const paintWater = (water: Float32Array) => {
    const c = canvas.current; const L = live.current; if (!c || !L) return;
    const ctx = c.getContext("2d")!; const { w, h } = L.meta;
    const img = ctx.createImageData(w, h); const d = img.data;
    for (let i = 0; i < w * h; i++) {
      const v = water[i]; const o = i * 4;
      if (v < 0.03) { d[o + 3] = 0; continue; }
      const t = Math.min(1, v / 1.2);
      d[o] = 40 - 25 * t; d[o + 1] = 190 - 110 * t; d[o + 2] = 255 - 40 * t; d[o + 3] = Math.min(235, 70 + 240 * Math.sqrt(t));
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

  const frameCount = useRef(0);
  const onWorker = (msg: any) => {
    if (msg.type === "ready") { setReady(true); }
    else if (msg.type === "progress") setProgress({ done: msg.done, total: msg.total });
    else if (msg.type === "analysis") { setAnalysis(msg); setProgress(null); }
    else if (msg.type === "frame") {
      paintWater(msg.water); setStep(msg.step); setDmg(msg.rs); setWet(msg.wet);
      if (++frameCount.current % 3 === 0 || msg.done) paintBuildings(msg.hmax);
      if (msg.done) {
        setRunning(false);
        const cb = pendingCard.current; pendingCard.current = null;
        setLastRun({ rain: rainRef.current, rs: msg.rs, wet: msg.wet });
        cb?.(msg.rs);
      }
    }
  };
  const rainRef = useRef(rain); useEffect(() => { rainRef.current = rain; }, [rain]);

  // ---------- live stage ----------
  const enterLive = useCallback(async () => {
    const m = map.current; if (!m || !city) return;
    setStage("live"); setLoadingLive(true);
    const [x0, y0, x1, y1] = city.live;
    m.flyTo({ center: [(x0 + x1) / 2 + 0.002, (y0 + y1) / 2 - 0.004], zoom: 14.6, pitch: 60, bearing: -28, duration: 2600, essential: true });
    m.setPaintProperty("cityflood", "raster-opacity", 0);
    m.setPaintProperty("livebox", "line-opacity", 0);
    if (!live.current) {
      const [meta, gbuf, bj] = await Promise.all([
        fetch("/data/live/meta.json").then(r => r.json() as Promise<LiveMeta>),
        fetch("/data/live/ground.bin").then(r => r.arrayBuffer()),
        fetch("/data/live/buildings.geojson").then(r => r.json()),
      ]);
      const nB = bj.features.length;
      const bCell = new Int32Array(nB), bArea = new Float32Array(nB);
      bj.features.forEach((f: any, j: number) => { bCell[j] = f.properties.c; bArea[j] = f.properties.a; });
      live.current = { meta, bCell, nB, lastBucket: new Uint8Array(nB) };
      const base = meta.baseBlockage ?? DEFAULTS.baseBlockage;
      const bl = meta.segments.map(() => base); setBlockage(bl);
      // water canvas
      const c = document.createElement("canvas"); c.width = meta.w; c.height = meta.h; canvas.current = c;
      const [bx0, by0, bx1, by1] = meta.bounds;
      m.addSource("water", { type: "canvas", canvas: c, animate: true, coordinates: [[bx0, by1], [bx1, by1], [bx1, by0], [bx0, by0]] } as any);
      m.addLayer({ id: "water", type: "raster", source: "water", paint: { "raster-opacity": 0.92, "raster-resampling": "linear", "raster-fade-duration": 0 } });
      // nala stretches
      m.addSource("segs", { type: "geojson", promoteId: "id", data: { type: "FeatureCollection", features: meta.segments.map(s => ({ type: "Feature", properties: { id: s.id, name: s.name }, geometry: { type: "LineString", coordinates: s.coords } })) } });
      m.addLayer({ id: "segs-glow", type: "line", source: "segs", layout: { "line-cap": "round" }, paint: { "line-color": ["interpolate", ["linear"], ["coalesce", ["feature-state", "b"], base], 0, "#22e3ff", 0.5, "#ffb020", 0.85, "#ff3d71"], "line-width": ["case", ["boolean", ["feature-state", "sel"], false], 22, 14], "line-blur": 8, "line-opacity": 0.55 } });
      m.addLayer({ id: "segs", type: "line", source: "segs", layout: { "line-cap": "round" }, paint: { "line-color": ["interpolate", ["linear"], ["coalesce", ["feature-state", "b"], base], 0, "#22e3ff", 0.5, "#ffb020", 0.85, "#ff3d71"], "line-width": ["case", ["boolean", ["feature-state", "sel"], false], 8, 5] } });
      // buildings
      m.addSource("bld", { type: "geojson", data: bj });
      m.addLayer({
        id: "bld", type: "fill-extrusion", source: "bld",
        paint: {
          "fill-extrusion-height": ["get", "h"], "fill-extrusion-base": 0, "fill-extrusion-opacity": 0.92,
          "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["feature-state", "d"], 0], 0, "#39435c", 0.06, "#ffd166", 0.4, "#f8961e", 0.8, "#e63946", 1.6, "#7a0a1e"],
        },
      });
      // planted drains
      m.addSource("plant", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({ id: "plant", type: "line", source: "plant", layout: { "line-cap": "round" }, paint: { "line-color": ["case", ["==", ["get", "built"], 1], "#22e3ff", "#7CFF9B"], "line-width": 5, "line-dasharray": [1.2, 1.2] } });
      m.on("click", "segs", (e) => { const f = e.features?.[0]; if (f) selectSeg(Number(f.properties!.id)); });
      m.on("click", "segs-glow", (e) => { const f = e.features?.[0]; if (f) selectSeg(Number(f.properties!.id)); });
      ["segs", "segs-glow"].forEach(l => { m.on("mouseenter", l, () => m.getCanvas().style.cursor = "pointer"); m.on("mouseleave", l, () => m.getCanvas().style.cursor = ""); });
      meta.segments.forEach(s => m.setFeatureState({ source: "segs", id: s.id }, { b: base }));
      const w = ensureWorker();
      w.postMessage({ type: "init", ground: gbuf, meta, bCell, bArea, valuePerM2, baseBlockage: base }, [gbuf]);
      w.postMessage({ type: "analyze", rain: 223.5, blockage: bl, planted: [] });
      setProgress({ done: 0, total: meta.segments.length });
    } else {
      ["water", "segs", "segs-glow", "bld", "plant"].forEach(l => m.setLayoutProperty(l, "visibility", "visible"));
    }
    setLoadingLive(false);
  }, [city, valuePerM2]);

  const backToCity = () => {
    const m = map.current; if (!m) return;
    worker.current?.postMessage({ type: "stop" }); setRunning(false);
    ["water", "segs", "segs-glow", "bld", "plant"].forEach(l => m.getLayer(l) && m.setLayoutProperty(l, "visibility", "none"));
    plantMarkers.current.forEach(p => p.remove());
    m.setPaintProperty("cityflood", "raster-opacity", 0.9); m.setPaintProperty("livebox", "line-opacity", 1);
    m.flyTo({ center: [67.08, 24.93], zoom: 10.6, pitch: 0, bearing: 0, duration: 2000 });
    setStage("city"); setSelected(null); setCard(null);
  };

  const run = (rainMm: number, bl: number[], pl: number[][], fast = false) => {
    const w = worker.current; if (!w || !ready) return;
    setRain(rainMm); rainRef.current = rainMm; setRunning(true); setStep(0);
    w.postMessage({ type: "run", rain: rainMm, blockage: bl, planted: pl, fast });
  };

  const selectSeg = (id: number) => {
    const m = map.current; if (!m) return;
    setSelected(prev => { if (prev !== null) m.setFeatureState({ source: "segs", id: prev }, { sel: false }); return id; });
    m.setFeatureState({ source: "segs", id }, { sel: true });
    setPhoto(null);
  };
  const flyToSeg = (s: Segment) => {
    const mid = s.coords[Math.floor(s.coords.length / 2)];
    map.current?.flyTo({ center: mid, zoom: 16, pitch: 62, duration: 1400 });
  };

  const setSegBlock = (id: number, v: number) => {
    const bl = blockage.slice(); bl[id] = v; setBlockage(bl);
    map.current?.setFeatureState({ source: "segs", id }, { b: v });
    return bl;
  };

  const fixSeg = (id: number) => {
    const s = segments[id]; if (!s) return;
    const before = lastRun && lastRun.rain === rain ? lastRun.rs : null;
    const bl = setSegBlock(id, 0);
    const cost = s.lengthKm * cleanCostPerKm;
    const go = (beforeRs: number) => {
      pendingCard.current = (after) => setCard({ title: `${s.name}, stretch ${id + 1} cleaned`, before: beforeRs, after, cost, kind: "fix" });
      run(rain, bl, planted, true);
    };
    if (before !== null) go(before);
    else { // no rain shown yet: show the before-run first, then the fix
      pendingCard.current = (b) => setTimeout(() => go(b), 600);
      run(rain, blockage, planted, true);
    }
  };

  const plantAt = (p: Plant) => {
    const L = live.current; const m = map.current; if (!L || !m) return;
    const pl = [...planted, p.path]; setPlanted(pl);
    updatePlantLayer(pl, analysis?.plant ?? []);
    const before = lastRun && lastRun.rain === rain ? lastRun.rs : (analysis?.base.rs ?? 0);
    pendingCard.current = (after) => setCard({ title: "New nala built here", before, after, cost: p.lengthKm * newDrainCostPerKm, kind: "plant" });
    run(rain, blockage, pl, true);
  };

  const cellLngLat = (i: number): [number, number] => {
    const L = live.current!; const [x0, y0, x1, y1] = L.meta.bounds; const { w, h } = L.meta;
    return [x0 + ((i % w) + 0.5) * (x1 - x0) / w, y1 - (Math.floor(i / w) + 0.5) * (y1 - y0) / h];
  };

  const updatePlantLayer = (pl: number[][], suggestions: Plant[]) => {
    const m = map.current; if (!m || !m.getSource("plant")) return;
    const feats = suggestions.map(s => ({ type: "Feature" as const, properties: { built: pl.includes(s.path) ? 1 : 0 }, geometry: { type: "LineString" as const, coordinates: s.path.map(cellLngLat) } }));
    (m.getSource("plant") as GeoJSONSource).setData({ type: "FeatureCollection", features: feats });
  };

  // markers for "plant a nala" suggestions
  useEffect(() => {
    const m = map.current; plantMarkers.current.forEach(p => p.remove()); plantMarkers.current = [];
    if (!m || !analysis || stage !== "live") return;
    updatePlantLayer(planted, analysis.plant);
    analysis.plant.forEach((p, i) => {
      const el = document.createElement("button");
      const built = planted.includes(p.path);
      el.className = "flex items-center gap-1.5";
      el.innerHTML = `<span class="block w-3 h-3 rounded-full ${built ? "bg-cyan-300" : "bg-emerald-400"} shadow-[0_0_14px_rgba(120,255,160,.9)]"></span><span class="glass rounded-md px-2 py-0.5 text-[11px] font-semibold ${built ? "text-cyan-200" : "text-emerald-300"} whitespace-nowrap">${built ? "New nala built" : `No nala here · plant one (${i + 1})`}</span>`;
      el.onclick = () => { if (!built) plantAt(p); };
      plantMarkers.current.push(new maplibregl.Marker({ element: el, anchor: "left" }).setLngLat(cellLngLat(p.cell)).addTo(m));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, planted, stage]);

  const reset = () => {
    const L = live.current; const m = map.current; if (!L || !m) return;
    const base = L.meta.baseBlockage ?? DEFAULTS.baseBlockage;
    const bl = L.meta.segments.map(() => base); setBlockage(bl); setPlanted([]); setCard(null); setLastRun(null);
    L.meta.segments.forEach(s => m.setFeatureState({ source: "segs", id: s.id }, { b: base }));
    worker.current?.postMessage({ type: "stop" }); setRunning(false); setDmg(0); setWet(0); setStep(0);
    const z = new Float32Array(L.meta.w * L.meta.h); paintWater(z); paintBuildings(z);
    updatePlantLayer([], analysis?.plant ?? []);
  };

  const uploadPhoto = async (id: number, file: File) => {
    const url = URL.createObjectURL(file); setPhoto({ url, busy: true });
    try {
      const fd = new FormData(); fd.append("photo", file);
      const r = await fetch("/api/photo", { method: "POST", body: fd }); const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Gemini failed");
      setPhoto({ url, busy: false, result: j });
      if (j.is_drain) {
        const s = segments[id]; const before = lastRun && lastRun.rain === rain ? lastRun.rs : null;
        const bl = setSegBlock(id, j.blockage_percent / 100);
        pendingCard.current = (after) => before !== null && setCard({ title: `Gemini says ${s.name} stretch ${id + 1} is ${j.blockage_percent}% blocked`, before, after, cost: 0, kind: "photo", note: j.reason_en });
        run(rain, bl, planted, true);
      }
    } catch (e: any) { setPhoto({ url, busy: false, error: e.message }); }
  };

  const ranked = useMemo(() => {
    if (!analysis) return [];
    return analysis.ranks.map(r => {
      const s = segments[r.id]; const cost = s.lengthKm * cleanCostPerKm;
      return { ...r, seg: s, cost, ratio: r.saved / Math.max(cost, 1), flag: analysis.flags[r.id]?.verdict ?? "ok" };
    }).filter(r => r.saved > 0).sort((a, b) => b.ratio - a.ratio);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, cleanCostPerKm]);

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
      city_wide_estimate_rs: city?.totalRs, city_buildings_with_water: city?.wetBuildings,
      assumptions: { rs_per_m2_ground_floor: valuePerM2, cleaning_cost_per_km_rs: cleanCostPerKm, new_drain_cost_per_km_rs: newDrainCostPerKm },
    };
    try {
      const r = await fetch("/api/brief", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || "Gemini failed");
      setBrief({ busy: false, text: j.text });
    } catch (e: any) { setBrief({ busy: false, error: e.message }); }
  };

  const applySettings = () => {
    setShowSettings(false);
    if (!worker.current || !live.current) return;
    worker.current.postMessage({ type: "setValue", valuePerM2 });
    worker.current.postMessage({ type: "analyze", rain: 223.5, blockage, planted });
    setProgress({ done: 0, total: segments.length }); setLastRun(null); setCard(null);
  };

  const sel = selected !== null ? segments[selected] : null;
  const selRank = sel ? ranked.find(r => r.id === sel.id) : undefined;
  const selFlag = sel && analysis ? analysis.flags[sel.id] : undefined;
  const rainPct = Math.min(100, (step / 360) * 100);

  return (
    <div className="relative h-screen w-screen overflow-hidden">
      <div ref={mapDiv} className="absolute inset-0" />

      {/* header */}
      <div className="absolute top-4 left-4 right-4 flex items-start justify-between pointer-events-none">
        <div className="glass rounded-2xl px-5 py-3 pointer-events-auto">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-400 to-blue-600 grid place-items-center text-lg">🌧</div>
            <div>
              <div className="text-lg font-bold tracking-tight">Barish ka Bill <span className="text-cyan-300 font-normal">· بارش کا بل</span></div>
              <div className="text-xs text-slate-400">Which nala should Karachi fix first?</div>
            </div>
          </div>
        </div>
        <div className="flex gap-2 pointer-events-auto">
          {stage === "live" && <button onClick={backToCity} className="glass rounded-xl px-3 py-2 text-sm hover:bg-white/10">← Whole city</button>}
          <button onClick={() => setShowSettings(true)} className="glass rounded-xl px-3 py-2 text-sm hover:bg-white/10">Settings</button>
          <button onClick={() => setShowSources(true)} className="glass rounded-xl px-3 py-2 text-sm hover:bg-white/10">Sources</button>
        </div>
      </div>

      {/* CITY PANEL */}
      {stage === "city" && city && (
        <div className="absolute left-4 top-24 bottom-4 w-[380px] glass rounded-2xl p-5 flex flex-col rise">
          <div className="text-xs uppercase tracking-widest text-cyan-300/80">If the August 2020 rain comes again</div>
          <div className="text-slate-300 text-sm mt-1">{city.rainMm} mm in one day, Karachi&apos;s record</div>
          <div className="mt-4 text-5xl font-black num bg-gradient-to-r from-rose-300 via-orange-200 to-amber-200 bg-clip-text text-transparent">{rs(city.totalRs)}</div>
          <div className="text-sm text-slate-300 mt-1">of damage to homes and shops</div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-xl bg-white/5 p-3"><div className="text-2xl font-bold num">{city.wetBuildings.toLocaleString("en-IN")}</div><div className="text-slate-400 text-xs">buildings get water inside</div></div>
            <div className="rounded-xl bg-white/5 p-3"><div className="text-2xl font-bold num">{(city.buildings / 1e5).toFixed(1)} lakh</div><div className="text-slate-400 text-xs">real buildings modelled</div></div>
          </div>
          <div className="mt-5 text-xs uppercase tracking-widest text-slate-400">Worst-hit areas</div>
          <div className="mt-2 flex-1 overflow-auto scroll-thin space-y-1.5 pr-1">
            {city.hotspots.slice(0, 8).map((h, i) => (
              <button key={i} onClick={() => focusHotspot(h)} className="w-full flex items-center justify-between rounded-lg px-3 py-2 bg-white/5 hover:bg-white/10 text-left">
                <span className="text-sm"><span className="text-slate-500 mr-2">{i + 1}</span>{h.name}{inLive(h.lon, h.lat) && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-300">LIVE</span>}</span>
                <span className="text-sm num text-rose-300">{rs(h.rs)}</span>
              </button>
            ))}
          </div>
          <button onClick={enterLive} className="mt-4 rounded-xl py-3 font-semibold bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 shadow-lg shadow-cyan-900/40">Fly into Gujjar Nala, live in 3D →</button>
          <div className="mt-2 text-[11px] text-slate-500">Estimates from public data: Copernicus ground heights, Overture buildings, OpenStreetMap nalas, EU damage curves.</div>
        </div>
      )}

      {/* LIVE PANEL */}
      {stage === "live" && (
        <div className="absolute left-4 top-24 bottom-4 w-[390px] glass rounded-2xl p-5 flex flex-col rise">
          <div className="text-xs uppercase tracking-widest text-cyan-300/80">Gujjar Nala corridor · live</div>
          <div className="text-slate-400 text-xs mt-0.5">Liaquatabad · Gulberg · North Nazimabad · {live.current?.nB.toLocaleString("en-IN") ?? "…"} real buildings</div>

          <div className="mt-4 text-xs text-slate-400">Press a rain</div>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {RAIN_PRESETS.map(p => (
              <button key={p.mm} disabled={!ready || running} onClick={() => run(p.mm, blockage, planted)}
                className={`rounded-xl px-3 py-2.5 text-left border transition ${rain === p.mm && (running || lastRun) ? "border-cyan-400 bg-cyan-400/15" : "border-white/10 bg-white/5 hover:bg-white/10"} disabled:opacity-50`}>
                <div className="font-bold">🌧 {p.label}</div><div className="text-[11px] text-slate-400">{p.sub}</div>
              </button>
            ))}
          </div>
          {!ready && <div className="mt-2 text-xs text-slate-400">Loading ground heights and buildings…</div>}

          <div className="mt-4 flex items-center justify-between">
            <div className="text-xs uppercase tracking-widest text-slate-400">Fix first</div>
            {progress && <div className="text-[11px] text-cyan-300">Ranking nala stretches {progress.done}/{progress.total}…</div>}
          </div>
          <div className="mt-2 flex-1 overflow-auto scroll-thin space-y-1.5 pr-1">
            {ranked.slice(0, 6).map((r, i) => (
              <div key={r.id} onClick={() => { selectSeg(r.id); flyToSeg(r.seg); }}
                className={`rounded-xl p-3 cursor-pointer border ${selected === r.id ? "border-cyan-400/70 bg-cyan-400/10" : "border-transparent bg-white/5 hover:bg-white/10"}`}>
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold"><span className="text-slate-500 mr-1.5">#{i + 1}</span>{r.seg.name} · stretch {r.id + 1}</div>
                  <div className="text-sm font-bold text-emerald-300 num">{r.ratio >= 10 ? Math.round(r.ratio) : r.ratio.toFixed(1)}×</div>
                </div>
                <div className="mt-0.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span>Saves {rs(r.saved)} · costs {rs(r.cost)}</span>
                  {r.flag === "too_small" && <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300">Too small</span>}
                  {r.flag === "choked" && <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300">Likely choked</span>}
                  {blockage[r.id] === 0 && <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300">Cleaned</span>}
                </div>
              </div>
            ))}
            {analysis && analysis.plant.length > 0 && (
              <>
                <div className="pt-3 text-xs uppercase tracking-widest text-slate-400">No nala here: build one</div>
                {analysis.plant.map((p, i) => {
                  const built = planted.includes(p.path); const cost = p.lengthKm * newDrainCostPerKm;
                  return (
                    <div key={i} className="rounded-xl p-3 bg-emerald-400/5 border border-emerald-400/20 flex items-center justify-between">
                      <div>
                        <div className="text-sm font-semibold text-emerald-200">Spot {i + 1}: water collects, no nala</div>
                        <div className="text-[11px] text-slate-400">{p.lengthKm.toFixed(2)} km drain · saves {rs(p.saved)} · costs {rs(cost)}</div>
                      </div>
                      <button disabled={built || running || !ready} onClick={() => { map.current?.flyTo({ center: cellLngLat(p.cell), zoom: 16, duration: 1200 }); plantAt(p); }}
                        className="text-xs rounded-lg px-2.5 py-1.5 bg-emerald-500/80 hover:bg-emerald-500 disabled:opacity-40">{built ? "Built" : "Build"}</button>
                    </div>
                  );
                })}
              </>
            )}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button onClick={askBrief} disabled={!analysis} className="rounded-xl py-2.5 text-sm font-semibold bg-gradient-to-r from-violet-500 to-fuchsia-600 hover:brightness-110 disabled:opacity-40">✨ Brief the Mayor</button>
            <button onClick={reset} className="rounded-xl py-2.5 text-sm bg-white/5 hover:bg-white/10 border border-white/10">Reset</button>
          </div>
        </div>
      )}

      {/* DAMAGE COUNTER */}
      {stage === "live" && (
        <div className="absolute top-24 left-1/2 -translate-x-1/2 ml-[200px] glass rounded-2xl px-7 py-4 text-center min-w-[360px] pointer-events-none">
          <div className="text-[11px] uppercase tracking-widest text-slate-400">Damage so far · {rain} mm rain</div>
          <div className={`text-5xl font-black num ${dmg > 0 ? "text-rose-300" : "text-slate-500"}`}>{rs(shownDmg)}</div>
          <div className="text-xs text-slate-400 mt-1 num">{wet.toLocaleString("en-IN")} buildings with water inside</div>
          <div className="mt-2 h-1.5 rounded-full bg-white/10 overflow-hidden"><div className="h-full bg-gradient-to-r from-cyan-400 to-blue-500 transition-all" style={{ width: `${rainPct}%` }} /></div>
          <div className="text-[10px] text-slate-500 mt-1">{step === 0 ? "Press a rain to start" : step < 160 ? "Raining…" : step < 360 ? "Rain stopped, water draining…" : "Done"}</div>
        </div>
      )}

      {/* SELECTED NALA PANEL */}
      {stage === "live" && sel && (
        <div className="absolute right-4 top-24 w-[340px] glass rounded-2xl p-5 rise">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-xs uppercase tracking-widest text-slate-400">Nala stretch {sel.id + 1}</div>
              <div className="text-lg font-bold">{sel.name}</div>
              <div className="text-xs text-slate-400">{(sel.lengthKm * 1000).toFixed(0)} m · {sel.cls}</div>
            </div>
            <button onClick={() => { map.current?.setFeatureState({ source: "segs", id: sel.id }, { sel: false }); setSelected(null); }} className="text-slate-400 hover:text-white">✕</button>
          </div>
          <div className="mt-3">
            <div className="flex justify-between text-xs"><span className="text-slate-400">Blocked</span><span className="num font-semibold">{Math.round((blockage[sel.id] ?? 0) * 100)}%</span></div>
            <div className="mt-1 h-2 rounded-full bg-white/10 overflow-hidden"><div className="h-full rounded-full" style={{ width: `${(blockage[sel.id] ?? 0) * 100}%`, background: "linear-gradient(90deg,#ffb020,#ff3d71)" }} /></div>
          </div>
          {selFlag && selFlag.verdict !== "ok" && (
            <div className={`mt-3 text-xs rounded-lg p-2.5 ${selFlag.verdict === "too_small" ? "bg-violet-500/15 text-violet-200" : "bg-rose-500/15 text-rose-200"}`}>
              {selFlag.verdict === "too_small"
                ? `Too small: water still stands ${selFlag.depthClean.toFixed(2)} m deep next to it even when clean. Widening helps more than cleaning.`
                : `Likely choked: water stands ${selFlag.depthBlocked.toFixed(2)} m deep here, and cleaning drops it to ${selFlag.depthClean.toFixed(2)} m.`}
            </div>
          )}
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg bg-white/5 p-2"><div className="text-slate-400">Cleaning cost</div><div className="font-semibold num">{rs(sel.lengthKm * cleanCostPerKm)}</div></div>
            <div className="rounded-lg bg-white/5 p-2"><div className="text-slate-400">Saves (223.5 mm)</div><div className="font-semibold num text-emerald-300">{selRank ? rs(selRank.saved) : "…"}</div></div>
          </div>
          <button disabled={!ready || running || blockage[sel.id] === 0} onClick={() => fixSeg(sel.id)}
            className="mt-3 w-full rounded-xl py-2.5 font-semibold bg-gradient-to-r from-cyan-500 to-blue-600 hover:brightness-110 disabled:opacity-40">
            {blockage[sel.id] === 0 ? "Cleaned ✓" : "🛠 Fix this drain"}
          </button>
          <label className={`mt-2 w-full rounded-xl py-2.5 text-sm font-semibold grid place-items-center border border-violet-400/40 bg-violet-500/10 hover:bg-violet-500/20 cursor-pointer ${running ? "opacity-40 pointer-events-none" : ""}`}>
            📷 Check a photo with Gemini
            <input type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadPhoto(sel.id, f); e.target.value = ""; }} />
          </label>
          {photo && (
            <div className="mt-3 flex gap-3 items-start rise">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="Uploaded nala" className="w-20 h-20 object-cover rounded-lg border border-white/10" />
              <div className="text-xs flex-1">
                {photo.busy && <div className="text-violet-300">Gemini is looking at the photo…</div>}
                {photo.error && <div className="text-rose-300">{photo.error}</div>}
                {photo.result && (photo.result.is_drain ? (
                  <>
                    <div className="font-semibold text-violet-200">{photo.result.blockage_percent}% blocked · {photo.result.main_material}</div>
                    <div className="text-slate-300 mt-0.5">{photo.result.reason_en}</div>
                    <div className="text-slate-400 mt-0.5" dir="rtl">{photo.result.reason_ur}</div>
                    <div className="text-slate-500 mt-0.5">Confidence: {photo.result.confidence}</div>
                  </>
                ) : <div className="text-amber-300">This doesn&apos;t look like a drain, so nothing changed.</div>)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* RESULT CARD */}
      {card && stage === "live" && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 ml-[200px] glass rounded-2xl px-6 py-4 rise min-w-[520px]">
          <div className="flex items-start justify-between gap-6">
            <div>
              <div className="text-xs uppercase tracking-widest text-slate-400">{card.kind === "photo" ? "Gemini updated the model" : "Result"}</div>
              <div className="font-bold text-lg">{card.title}</div>
              {card.note && <div className="text-xs text-slate-400 mt-0.5 max-w-[360px]">{card.note}</div>}
            </div>
            <button onClick={() => setCard(null)} className="text-slate-400 hover:text-white">✕</button>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-white/5 p-3"><div className="text-[11px] text-slate-400">{card.after <= card.before ? "Damage saved" : "Extra damage"}</div><div className={`text-2xl font-black num ${card.after <= card.before ? "text-emerald-300" : "text-rose-300"}`}>{rs(Math.abs(card.before - card.after))}</div></div>
            <div className="rounded-xl bg-white/5 p-3"><div className="text-[11px] text-slate-400">{card.kind === "photo" ? "Damage now" : "Cost"}</div><div className="text-2xl font-black num">{card.kind === "photo" ? rs(card.after) : rs(card.cost)}</div></div>
            <div className="rounded-xl bg-white/5 p-3"><div className="text-[11px] text-slate-400">{card.kind === "photo" ? "Before photo" : "Back per Rs 1"}</div><div className="text-2xl font-black num text-cyan-300">{card.kind === "photo" ? rs(card.before) : `Rs ${((card.before - card.after) / Math.max(card.cost, 1)).toFixed(0)}`}</div></div>
          </div>
        </div>
      )}

      {loadingLive && <div className="absolute inset-0 grid place-items-center pointer-events-none"><div className="glass rounded-xl px-4 py-2 text-sm">Loading 3D Gujjar Nala…</div></div>}

      {/* LEGEND */}
      {stage === "live" && (
        <div className="absolute right-4 bottom-10 glass rounded-xl px-3 py-2 text-[11px] text-slate-300 space-y-1">
          <div className="flex items-center gap-2"><span className="w-6 h-1.5 rounded bg-[#ff3d71]" />Choked nala</div>
          <div className="flex items-center gap-2"><span className="w-6 h-1.5 rounded bg-[#22e3ff]" />Clean nala</div>
          <div className="flex items-center gap-2"><span className="w-6 h-1.5 rounded border border-dashed border-emerald-300" />Suggested new nala</div>
          <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm bg-[#ffd166]" /><span className="w-3 h-3 rounded-sm bg-[#f8961e]" /><span className="w-3 h-3 rounded-sm bg-[#e63946]" />Water inside: ankle → waist</div>
        </div>
      )}

      {/* MODALS */}
      {(showSources || showSettings || brief) && (
        <div className="absolute inset-0 bg-black/50 grid place-items-center p-6" onClick={() => { setShowSources(false); setShowSettings(false); if (!brief?.busy) setBrief(null); }}>
          <div className="glass rounded-2xl p-6 max-w-2xl w-full max-h-[85vh] overflow-auto scroll-thin rise" onClick={e => e.stopPropagation()}>
            {showSources && (
              <>
                <div className="text-lg font-bold">Where the numbers come from</div>
                <ul className="mt-3 space-y-2 text-sm">{SOURCES.map(([t, u]) => <li key={u}><a className="text-cyan-300 hover:underline" href={u} target="_blank" rel="noreferrer">{t}</a></li>)}</ul>
                <div className="mt-4 text-xs text-slate-400">The flood model is simplified: rain falls on 15 m squares of ground, water moves to lower squares, nalas and side drains remove water up to their capacity. Rupee figures are estimates; the ranking of which nala to fix first is the point.</div>
              </>
            )}
            {showSettings && (
              <>
                <div className="text-lg font-bold">Assumptions</div>
                <div className="mt-4 space-y-4 text-sm">
                  <label className="block">Damage value per m² of ground floor (Rs)<input type="number" value={valuePerM2} onChange={e => setValuePerM2(+e.target.value)} className="mt-1 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2 num" /><span className="text-xs text-slate-500">At 8,000, a 100 m² home with knee-deep water loses about Rs 2.6 lakh.</span></label>
                  <label className="block">Cleaning cost per km of nala (Rs)<input type="number" value={cleanCostPerKm} onChange={e => setCleanCostPerKm(+e.target.value)} className="mt-1 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2 num" /></label>
                  <label className="block">New drain cost per km (Rs)<input type="number" value={newDrainCostPerKm} onChange={e => setNewDrainCostPerKm(+e.target.value)} className="mt-1 w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2 num" /></label>
                </div>
                <button onClick={applySettings} className="mt-5 rounded-xl px-4 py-2 bg-cyan-600 hover:bg-cyan-500 font-semibold">Apply and re-rank</button>
              </>
            )}
            {brief && (
              <>
                <div className="flex items-center justify-between"><div className="text-lg font-bold">✨ Briefing for the Mayor</div>{brief.text && <button onClick={() => navigator.clipboard.writeText(brief.text!)} className="text-xs rounded-lg px-2 py-1 bg-white/10 hover:bg-white/20">Copy</button>}</div>
                {brief.busy && <div className="mt-4 text-sm text-violet-300">Gemini is writing the briefing…</div>}
                {brief.error && <div className="mt-4 text-sm text-rose-300">{brief.error}</div>}
                {brief.text && <div className="mt-4 text-sm whitespace-pre-wrap leading-relaxed text-slate-200">{brief.text.replace(/\*\*/g, "")}</div>}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
