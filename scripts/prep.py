"""Prepare data for Barish ka Bill. Run: python prep.py <dem_dir> <buildings.parquet> <water.parquet> <out_public_data_dir>"""
import sys, json, math, numpy as np, rasterio, shapely, shapely.ops, pyarrow.parquet as pq
from rasterio.merge import merge
from scipy import ndimage
from shapely import STRtree
from PIL import Image

dem_dir, bld_path, water_path, out = sys.argv[1:5]
CITY = (66.90, 24.78, 67.30, 25.08)
LIVE = (67.038, 24.905, 67.066, 24.938)   # Gujjar Nala, Liaquatabad / Gulberg / North Nazimabad

# ---------- shared model (mirrors app/lib/sim.ts) ----------
CURVE_D = [0, 0.5, 1, 1.5, 2, 3, 4, 5, 6]
CURVE_F = [0, 0.33, 0.49, 0.62, 0.72, 0.87, 0.93, 0.98, 1.0]  # JRC Asia residential (approx.)
VALUE_PER_M2 = 8000  # Rs per m2 of ground floor: set so a knee-deep 100 m2 home loses about Rs 2.6 lakh (assumption, editable in app)
CAP_MM_15 = {"river": 120, "stream": 120, "canal": 64, "drain": 40, "ditch": 20}
STREET_MM = 1.2      # side street drains feeding each nala, mm per step
CATCH_M = 1200       # how far side drains reach from a nala
BASE_BLOCK = 0.85

def sim(z, drain_cap_mm, rain_mm, steps=360, rain_steps=160, k=0.25, infil=0.1):
    h = np.zeros_like(z); hmax = np.zeros_like(z)
    cap = drain_cap_mm
    r = rain_mm / 1000.0 * (1 - infil) / rain_steps
    for s in range(steps):
        if s < rain_steps: h += r
        S = z + h
        q = []
        for ax, sh in ((0, 1), (0, -1), (1, 1), (1, -1)):
            nb = np.roll(S, sh, axis=ax)
            q.append(np.maximum(S - nb, 0) * k)
        tot = q[0] + q[1] + q[2] + q[3]
        scale = np.where(tot > h, h / np.maximum(tot, 1e-12), 1.0)
        h = h - tot * scale
        for (ax, sh), qq in zip(((0, 1), (0, -1), (1, 1), (1, -1)), q):
            h += np.roll(qq * scale, -sh, axis=ax)
        h = np.maximum(h - cap, 0)
        h[0, :] = h[-1, :] = h[:, 0] = h[:, -1] = 0
        hmax = np.maximum(hmax, h)
    return hmax

def dmg_frac(d):
    return np.interp(d, CURVE_D, CURVE_F) * (d > 0.05)

# ---------- DEM ----------
srcs = [rasterio.open(f"{dem_dir}/{t}.tif") for t in ["N24_00_E066_00", "N24_00_E067_00", "N25_00_E066_00", "N25_00_E067_00"]]
mosaic, tr = merge(srcs, bounds=CITY)
dsm = mosaic[0].astype(np.float32)
ground = ndimage.grey_opening(dsm, size=(5, 5))          # strip buildings (<150 m wide)
ground = ndimage.gaussian_filter(ground, 1.0).astype(np.float32)
sea = ndimage.binary_opening(dsm <= 0.5, iterations=2)   # Copernicus marks sea as 0 m
H, W = ground.shape
print("city grid", W, H)

def lonlat_to_rc(lon, lat, bounds, w, h):
    x0, y0, x1, y1 = bounds
    c = ((lon - x0) / (x1 - x0) * w).astype(int); r = ((y1 - lat) / (y1 - y0) * h).astype(int)
    return np.clip(r, 0, h - 1), np.clip(c, 0, w - 1)

# ---------- water lines ----------
wt = pq.read_table(water_path).to_pylist()
lines = []
for rr in wt:
    if rr["class"] not in CAP_MM_15: continue
    g = shapely.from_wkb(rr["geometry"])
    if g.geom_type not in ("LineString", "MultiLineString"): continue
    nm = (rr["names"] or {}).get("primary") or ""
    for part in (g.geoms if g.geom_type == "MultiLineString" else [g]):
        lines.append((part, rr["class"], nm))
print("drain lines", len(lines))

def rasterize_caps(bounds, w, h, cell_m, block):
    cap = np.zeros((h, w), np.float32)
    for g, cls, nm in lines:
        n = max(2, int(g.length * 111000 / (cell_m / 2)))
        pts = [g.interpolate(i / (n - 1), normalized=True) for i in range(n)]
        lon = np.array([p.x for p in pts]); lat = np.array([p.y for p in pts])
        x0, y0, x1, y1 = bounds
        m = (lon > x0) & (lon < x1) & (lat > y0) & (lat < y1)
        if not m.any(): continue
        r, c = lonlat_to_rc(lon[m], lat[m], bounds, w, h)
        cap[r, c] = np.maximum(cap[r, c], CAP_MM_15[cls] * (15 / cell_m) * (1 - block) / 1000)
    nala = cap > 0
    dist, (iy, ix) = ndimage.distance_transform_edt(~nala, return_indices=True)
    street = np.where(dist * cell_m <= CATCH_M, STREET_MM / 1000 * (1 - block), 0).astype(np.float32)
    return np.maximum(cap, street)

# ---------- buildings ----------
bt = pq.read_table(bld_path, columns=["id", "geometry", "height", "num_floors"])
geoms = shapely.from_wkb(bt.column("geometry").to_numpy(zero_copy_only=False))
cent = shapely.centroid(geoms)
blon = shapely.get_x(cent); blat = shapely.get_y(cent)
mlat = math.cos(math.radians(24.92))
area = shapely.area(geoms) * (111320 ** 2) * mlat
hgt = np.array([x if x is not None else np.nan for x in bt.column("height").to_pylist()], dtype=float)
nfl = np.array([x if x is not None else np.nan for x in bt.column("num_floors").to_pylist()], dtype=float)
print("buildings", len(geoms), "with height", np.isfinite(hgt).sum(), "with floors", np.isfinite(nfl).sum())

# ---------- city run ----------
cell_city = 30.0
capc = rasterize_caps(CITY, W, H, cell_city, BASE_BLOCK)
hmax_c = sim(ground, capc, 223.5)
hmax_c[sea] = 0
r, c = lonlat_to_rc(blon, blat, CITY, W, H)
dmg = dmg_frac(hmax_c[r, c]) * area * VALUE_PER_M2
wet = hmax_c[r, c] > 0.05
total = float(dmg.sum())
print("city damage Rs", round(total / 1e9, 2), "bn; wet buildings", int(wet.sum()))
print("wet depth pct", np.percentile(hmax_c[r, c][wet], [25,50,75,95]).round(2))

# heat map png
d = hmax_c.copy(); d[d < 0.15] = 0
t = np.clip((d - 0.15) / 1.0, 0, 1)
rgba = np.zeros((H, W, 4), np.uint8)
rgba[..., 0] = (30 + 40 * t).astype(np.uint8); rgba[..., 1] = (120 + 90 * (1 - t)).astype(np.uint8)
rgba[..., 2] = 255; rgba[..., 3] = (np.where(d > 0, 70 + 170 * t, 0)).astype(np.uint8)
Image.fromarray(rgba).save(f"{out}/city/flood.png", optimize=True)

# neighborhood names
dv = pq.read_table(sys.argv[5]).to_pylist() if len(sys.argv) > 5 else []
names = []
for x in dv:
    if x["subtype"] not in ("neighborhood", "macrohood", "locality"): continue
    nm = x["names"] or {}; en = (nm.get("common") or {}).get("en") if isinstance(nm.get("common"), dict) else None
    if not en:
        cm = nm.get("common") or []
        if isinstance(cm, list):
            en = next((v for k, v in cm if k == "en"), None)
    lab = en or nm.get("primary") or ""
    if not lab or not lab.isascii(): continue
    pt = shapely.from_wkb(x["geometry"]).representative_point()
    names.append((pt.x, pt.y, lab))
def nearest_name(lon, lat):
    if not names: return "Hotspot"
    return min(names, key=lambda n: (n[0] - lon) ** 2 + ((n[1] - lat)) ** 2)[2]
# hotspots on 1 km cells
gs = 1 / 111.0
gx = ((blon - CITY[0]) / gs).astype(int); gy = ((blat - CITY[1]) / (gs / mlat * mlat)).astype(int)
key = gx * 1000 + gy
order = np.argsort(-np.bincount(key, weights=dmg, minlength=key.max() + 1))[:12]
spots = []
cnt = np.bincount(key, weights=wet.astype(float), minlength=key.max() + 1)
sums = np.bincount(key, weights=dmg, minlength=key.max() + 1)
for kk in order:
    if sums[kk] <= 0: continue
    lon = CITY[0] + (kk // 1000 + 0.5) * gs; lat = CITY[1] + (kk % 1000 + 0.5) * gs
    spots.append({"name": nearest_name(lon, lat), "lon": round(lon, 5), "lat": round(lat, 5), "rs": round(float(sums[kk])), "wet": int(cnt[kk])})
major = []
for g, cls, nm in lines:
    if cls in ("river", "stream", "canal", "drain"):
        major.append({"type": "Feature", "properties": {"name": nm, "cls": cls},
                      "geometry": {"type": "LineString", "coordinates": [[round(x, 5), round(y, 5)] for x, y in g.coords]}})
json.dump({"bounds": CITY, "totalRs": round(total), "wetBuildings": int(wet.sum()), "buildings": int(len(geoms)),
           "rainMm": 223.5, "hotspots": spots, "live": LIVE}, open(f"{out}/city/meta.json", "w"))
json.dump({"type": "FeatureCollection", "features": major}, open(f"{out}/city/drains.geojson", "w"))

# ---------- live area ----------
cell = 15.0
lw = int((LIVE[2] - LIVE[0]) * 111320 * mlat / cell); lh = int((LIVE[3] - LIVE[1]) * 111320 / cell)
# bilinear sample of city ground
xs = (np.linspace(LIVE[0], LIVE[2], lw, endpoint=False) + (LIVE[2] - LIVE[0]) / lw / 2 - CITY[0]) / (CITY[2] - CITY[0]) * W - 0.5
ys = (CITY[3] - (np.linspace(LIVE[3], LIVE[1], lh, endpoint=False) - (LIVE[3] - LIVE[1]) / lh / 2)) / (CITY[3] - CITY[1]) * H - 0.5
YY, XX = np.meshgrid(ys, xs, indexing="ij")
gl = ndimage.map_coordinates(ground, [YY, XX], order=1).astype(np.float32)
gl.tofile(f"{out}/live/ground.bin")
print("live grid", lw, lh)

# drain segments (~250 m) inside live box
segs = []; box = shapely.box(*LIVE)
for g, cls, nm in lines:
    gi = g.intersection(box)
    if gi.is_empty: continue
    parts = gi.geoms if hasattr(gi, "geoms") else [gi]
    for p in parts:
        if p.geom_type != "LineString": continue
        Lm = p.length * 111000
        if Lm < 40: continue
        nseg = max(1, round(Lm / 250))
        for i in range(nseg):
            sub = shapely.ops.substring(p, i / nseg, (i + 1) / nseg, normalized=True)
            n = max(2, int(sub.length * 111000 / 5))
            pts = [sub.interpolate(j / (n - 1), normalized=True) for j in range(n)]
            lon = np.array([q.x for q in pts]); lat = np.array([q.y for q in pts])
            rr_, cc_ = lonlat_to_rc(lon, lat, LIVE, lw, lh)
            cells = sorted(set((rr_ * lw + cc_).tolist()))
            segs.append({"id": len(segs), "name": nm or ("Storm drain" if cls in ("drain", "ditch", "canal") else "Nala"),
                         "cls": cls, "lengthKm": round(sub.length * 111000 * (0.5 + 0.5 * mlat) / 1000, 3),
                         "capMm": CAP_MM_15[cls], "cells": cells,
                         "coords": [[round(x, 6), round(y, 6)] for x, y in sub.coords]})
print("segments", len(segs))
json.dump({"bounds": LIVE, "w": lw, "h": lh, "cellM": cell, "streetMm": STREET_MM, "catchM": CATCH_M, "baseBlockage": BASE_BLOCK, "segments": segs}, open(f"{out}/live/meta.json", "w"))

# live buildings geojson
m = (blon > LIVE[0]) & (blon < LIVE[2]) & (blat > LIVE[1]) & (blat < LIVE[3])
idx = np.nonzero(m)[0]
rr_, cc_ = lonlat_to_rc(blon[idx], blat[idx], LIVE, lw, lh)
feats = []
for j, i in enumerate(idx):
    g = shapely.set_precision(geoms[i], 1e-6)
    if g.is_empty: continue
    if g.geom_type == "MultiPolygon": g = max(g.geoms, key=lambda x: x.area)
    if g.geom_type != "Polygon": continue
    hh = hgt[i] if np.isfinite(hgt[i]) else (nfl[i] * 3.2 if np.isfinite(nfl[i]) else 7.0)
    feats.append({"type": "Feature", "id": len(feats), "properties": {"h": round(float(min(hh, 80)), 1), "a": round(float(area[i])),
                  "c": int(rr_[j] * lw + cc_[j])},
                  "geometry": {"type": "Polygon", "coordinates": [[[round(x, 6), round(y, 6)] for x, y in g.exterior.coords]]}})
json.dump({"type": "FeatureCollection", "features": feats}, open(f"{out}/live/buildings.geojson", "w"), separators=(",", ":"))
print("live buildings", len(feats))
