import type { StyleSpecification } from "maplibre-gl";

const name: any = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
const road = (classes: string[], color: string, width: any, minzoom = 0): any => ({
  type: "line", source: "omt", "source-layer": "transportation", minzoom,
  filter: ["match", ["get", "class"], classes, true, false],
  layout: { "line-cap": "round", "line-join": "round" },
  paint: { "line-color": color, "line-width": width },
});

/** Quiet dark map on OpenFreeMap vector tiles (OpenStreetMap data, no API key). */
export const BASE_STYLE: StyleSpecification = {
  version: 8,
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: { omt: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#0c1114" } },
    { id: "sea", type: "fill", source: "omt", "source-layer": "water", paint: { "fill-color": "#060a0d" } },
    { id: "road-small", ...road(["minor", "service", "tertiary"], "#182024", ["interpolate", ["linear"], ["zoom"], 12, 0.4, 16, 5], 12) },
    { id: "road-mid", ...road(["secondary", "primary"], "#1e282d", ["interpolate", ["linear"], ["zoom"], 9, 0.5, 16, 9]) },
    { id: "road-big", ...road(["trunk", "motorway"], "#28343a", ["interpolate", ["linear"], ["zoom"], 8, 0.7, 16, 12]) },
    {
      id: "places", type: "symbol", source: "omt", "source-layer": "place",
      filter: ["match", ["get", "class"], ["town", "suburb", "quarter", "neighbourhood"], true, false],
      layout: { "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 10, 10, 15, 13], "text-padding": 14, "text-max-width": 8 },
      paint: { "text-color": "#93a3aa", "text-halo-color": "#0c1114", "text-halo-width": 1.4, "text-opacity": 0.8 },
    },
  ],
};
