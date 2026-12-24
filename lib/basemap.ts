import type { StyleSpecification } from "maplibre-gl";

/** A real street map (OpenFreeMap "Liberty", OpenStreetMap data, no key), with English labels and our own 3D in place of its buildings. */
export async function loadStyle(): Promise<StyleSpecification> {
  const r = await fetch("https://tiles.openfreemap.org/styles/liberty"); if (!r.ok) throw new Error("map style");
  const s = await r.json(); const latin = ["coalesce", ["get", "name:en"], ["get", "name:latin"]];
  s.layers = s.layers.filter((l: any) => l.type !== "fill-extrusion" && !/^poi_r(7|20)/.test(l.id)).map((l: any) => {
    if (l.type === "symbol" && l.layout?.["text-field"] && JSON.stringify(l.layout["text-field"]).includes("name")) l.layout["text-field"] = latin;
    return l;
  });
  return s;
}
