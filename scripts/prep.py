"""Prepare the data for Karachi Rain.
Run: python scripts/prep.py <raw_dir> <drain_survey_dir> public/data
raw_dir holds the four Copernicus DEM tiles and building/segment/water/division_area.parquet from Overture (scripts/download.py).
drain_survey_dir holds the layers of NED University's Karachi Storm Water Drainage Map."""
import sys, os, json, math, glob, re, struct, numpy as np, rasterio, shapely, shapely.ops, pyarrow.parquet as pq
from concurrent.futures import ProcessPoolExecutor
from rasterio.merge import merge
from scipy import ndimage
from shapely import STRtree
from PIL import Image

CITY = (66.90, 24.78, 67.30, 25.08)
BOX = (0.028, 0.033)                       # size of one detailed area, degrees
GUJJAR = (67.038, 24.905, 67.066, 24.938)
N_AREAS = 8

# ---------- shared model (mirrors app/lib/sim.ts) ----------
CURVE_D = [0, 0.5, 1, 1.5, 2, 3, 4, 5, 6]
CURVE_F = [0, 0.33, 0.49, 0.62, 0.72, 0.87, 0.93, 0.98, 1.0]  # JRC Asia residential (approx.)
VALUE_PER_M2 = 3000  # Rs per m2 of ground floor: a knee-deep 100 m2 home loses about Rs 1 lakh (assumption, same as lib/config.ts)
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

def main():
    raw, ned_dir, out = sys.argv[1:4]
    # ---------- DEM ----------
    srcs = [rasterio.open(f"{raw}/{t}.tif") for t in ["N24_00_E066_00", "N24_00_E067_00", "N25_00_E066_00", "N25_00_E067_00"]]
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


    # ---------- drains: Overture lines plus the NED University survey ----------
    M = 111320.0; MLAT = math.cos(math.radians(24.92))
    def metres(g): return g.length * M * (0.5 + 0.5 * MLAT)
    def pretty(n):
        n = re.sub(r"\s+", " ", (n or "").strip()); n = " ".join(w if w[:1].isupper() else w.capitalize() for w in n.split(" "))
        return n.replace("Nahar E", "Nahar-e-").replace("- ", "-")
    lines = []   # dicts: g, cls, name, w, d (feet), cap, src
    for rr in pq.read_table(f"{raw}/water.parquet").to_pylist():
        if rr["class"] not in CAP_MM_15: continue
        g = shapely.from_wkb(rr["geometry"])
        if g.geom_type not in ("LineString", "MultiLineString"): continue
        nm = (rr["names"] or {}).get("primary") or ""
        for part in (g.geoms if g.geom_type == "MultiLineString" else [g]):
            lines.append(dict(g=part, cls=rr["class"], name=nm if nm.isascii() else "", w=None, d=None, cap=CAP_MM_15[rr["class"]], src="osm"))
    n_osm = len(lines)
    survey = []
    for f in sorted(glob.glob(f"{ned_dir}/*_*.js")):
        if "cds123" in f: continue
        s = open(f, encoding="utf8", errors="replace").read(); j = json.loads(s[s.index("{"):s.rindex("}") + 1])
        for x in j["features"]:
            p = x["properties"]; val = lambda k: next((v for q, v in p.items() if q.lower().startswith(k) and isinstance(v, (int, float))), None)
            nm = p.get("Drain Name") or p.get("Drain") or (p.get("Name") if len(str(p.get("Name") or "")) > 4 else None) or ""
            g = shapely.force_2d(shapely.geometry.shape(x["geometry"]))
            for part in g.geoms: survey.append((part, pretty(nm), val("width"), val("depth")))
    def capacity(w, d):   # wider and deeper drains carry more: 60 sq ft of section is taken as a normal storm drain (assumption)
        return float(np.clip(40 * w * d / 60, 20, 120)) if w and d else 40.0
    # known river and stream lines get the surveyed size and name of the drain on top of them
    sb = [g.buffer(0.0004) for g, *_ in survey]; tree = STRtree(sb)
    for L in lines:
        best = max(((sb[i].intersection(L["g"]).length, i) for i in tree.query(L["g"])), default=(0, -1))
        if best[0] > 0.35 * L["g"].length:
            _, nm, w, d = survey[best[1]]; L["w"], L["d"] = w, d; L["name"] = L["name"] or nm
    have = shapely.union_all([L["g"].buffer(0.0004) for L in lines])
    for g, nm, w, d in survey:
        rest = g.difference(have)
        for part in (rest.geoms if hasattr(rest, "geoms") else [rest]):
            if part.geom_type == "LineString" and metres(part) > 60:
                nm = re.sub(r"^NUL(?=[A-Z][a-z])(.*?)l?$", r"\1", nm)   # typing slip in the survey
                lines.append(dict(g=part, cls="drain", name=nm, w=w, d=d, cap=capacity(w, d), src="ned"))
        have = shapely.union_all([have, g.buffer(0.0003)])
    print("drain lines", n_osm, "from Overture,", len(lines) - n_osm, "added from the survey,", round(sum(metres(L["g"]) for L in lines if L["src"] == "ned") / 1000), "km")

    def rasterize_caps(bounds, w, h, cell_m, block):
        cap = np.zeros((h, w), np.float32); x0, y0, x1, y1 = bounds
        for L in lines:
            n = max(2, int(L["g"].length * 111000 / (cell_m / 2))); xy = shapely.get_coordinates(shapely.line_interpolate_point(L["g"], np.linspace(0, 1, n), normalized=True))
            lon, lat = xy[:, 0], xy[:, 1]; m = (lon > x0) & (lon < x1) & (lat > y0) & (lat < y1)
            if not m.any(): continue
            r, c = lonlat_to_rc(lon[m], lat[m], bounds, w, h); cap[r, c] = np.maximum(cap[r, c], L["cap"] * (15 / cell_m) * (1 - block) / 1000)
        dist = ndimage.distance_transform_edt(cap <= 0)
        return np.maximum(cap, np.where(dist * cell_m <= CATCH_M, STREET_MM / 1000 * (1 - block), 0).astype(np.float32)), dist * cell_m

    # ---------- buildings ----------
    bt = pq.read_table(f"{raw}/building.parquet", columns=["geometry", "height", "num_floors"])
    geoms = shapely.from_wkb(bt.column("geometry").to_numpy(zero_copy_only=False)); cent = shapely.centroid(geoms)
    blon, blat = shapely.get_x(cent), shapely.get_y(cent); area = shapely.area(geoms) * M ** 2 * MLAT
    fl = lambda k: np.array([x if x is not None else np.nan for x in bt.column(k).to_pylist()], dtype=float)
    hgt, nfl = fl("height"), fl("num_floors")
    print("buildings", len(geoms), "with height", int(np.isfinite(hgt).sum()), "with floors", int(np.isfinite(nfl).sum()))

    # ---------- whole city, blocked and clean ----------
    cap_b, drain_m = rasterize_caps(CITY, W, H, 30.0, BASE_BLOCK); cap_c, _ = rasterize_caps(CITY, W, H, 30.0, 0)
    # the two city runs take minutes, so keep them and reuse them while the ground, drains and rules stay the same
    import hashlib, inspect
    key = hashlib.sha1(ground.tobytes() + cap_b.tobytes() + cap_c.tobytes() + inspect.getsource(sim).encode()).hexdigest()[:16]; saved = f"{raw}/city_{key}.npz"
    if os.path.exists(saved): z = np.load(saved); hb, hc = z["hb"], z["hc"]
    else:
        with ProcessPoolExecutor(2) as ex: hb, hc = ex.map(sim, [ground, ground], [cap_b, cap_c], [223.5, 223.5])
        np.savez(saved, hb=hb, hc=hc)
    hb[sea] = 0; hc[sea] = 0
    r, c = lonlat_to_rc(blon, blat, CITY, W, H); val = area * VALUE_PER_M2
    dmg, dmg_c = dmg_frac(hb[r, c]) * val, dmg_frac(hc[r, c]) * val; wet = hb[r, c] > 0.05
    print("city damage crore", round(dmg.sum() / 1e7), "clean", round(dmg_c.sum() / 1e7), "wet", int(wet.sum()))
    t = np.clip((hb - 0.15) / 1.0, 0, 1); on = hb >= 0.15
    rgba = np.zeros((H, W, 4), np.uint8); rgba[..., 0] = (70 - 55 * t); rgba[..., 1] = (160 - 85 * t); rgba[..., 2] = (240 - 25 * t); rgba[..., 3] = np.where(on, 95 + 140 * t, 0)
    Image.fromarray(rgba).save(f"{out}/city/flood.png", optimize=True)

    names = []; polys = []
    for x in pq.read_table(f"{raw}/division_area.parquet").to_pylist():
        if x["subtype"] not in ("neighborhood", "macrohood", "locality", "microhood"): continue
        nm = x["names"] or {}; cm = nm.get("common") or []; cm = dict(cm) if not isinstance(cm, dict) else cm
        lab = cm.get("en") or nm.get("primary") or ""
        if lab and lab.isascii(): p = shapely.from_wkb(x["geometry"]); q = p.representative_point(); names.append((q.x, q.y, lab, p.area)); polys.append(p)
    def place(lon, lat):
        pt = shapely.Point(lon, lat); inside = [(names[i][3], names[i][2]) for i, p in enumerate(polys) if p.contains(pt) and names[i][2] not in ("Karachi",) and names[i][3] < 0.004]
        return min(inside)[1] if inside else min(names, key=lambda n: (n[0] - lon) ** 2 + (n[1] - lat) ** 2)[2]

    # what each part of the city needs, on hexagons about 1 km across
    def hexes(x, y, R):
        q = (2 / 3 * x) / R; s = (-1 / 3 * x + math.sqrt(3) / 3 * y) / R; a, b = q, s; cc = -a - b
        ra, rb, rc = np.round(a), np.round(b), np.round(cc); da, db, dc = abs(ra - a), abs(rb - b), abs(rc - cc)
        ra = np.where((da > db) & (da > dc), -rb - rc, ra); rb = np.where(~((da > db) & (da > dc)) & (db > dc), -ra - rc, rb); return ra.astype(int), rb.astype(int)
    X, Y = (blon - CITY[0]) * M * MLAT, (blat - CITY[1]) * M; R = 560.0
    hq, hr = hexes(X, Y, R); key = (hq + 500) * 2000 + (hr + 1000); uk, inv = np.unique(key, return_inverse=True)
    sb_, sc_, sw_ = (np.bincount(inv, weights=v) for v in (dmg, dmg_c, wet.astype(float))); far = np.bincount(inv, weights=dmg * (drain_m[r, c] > 450)) / np.maximum(sb_, 1)
    feats = []; cut = np.sort(sb_)[::-1][:700][-1]
    for i, k in enumerate(uk):
        if sb_[i] < max(cut, 7.5e6): continue
        q0, r0 = k // 2000 - 500, k % 2000 - 1000; cx, cy = 1.5 * R * q0, R * math.sqrt(3) * (r0 + q0 / 2)
        ring = [[round(CITY[0] + (cx + R * .96 * math.cos(math.pi / 3 * a)) / (M * MLAT), 5), round(CITY[1] + (cy + R * .96 * math.sin(math.pi / 3 * a)) / M, 5)] for a in range(7)]
        lon, lat = CITY[0] + cx / (M * MLAT), CITY[1] + cy / M; cut_by = 1 - sc_[i] / sb_[i]
        need = "clean" if cut_by >= 0.45 else "build" if far[i] > 0.5 else "manhole"
        feats.append({"type": "Feature", "id": len(feats), "properties": {"name": place(lon, lat), "need": need, "rs": round(sb_[i]), "clean": round(sc_[i]), "wet": int(sw_[i])}, "geometry": {"type": "Polygon", "coordinates": [ring]}})
    from collections import Counter
    print("needs", Counter(f["properties"]["need"] for f in feats))
    json.dump({"type": "FeatureCollection", "features": feats}, open(f"{out}/city/needs.geojson", "w"), separators=(",", ":"))
    json.dump({"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"name": L["name"], "cls": L["cls"], "src": L["src"]}, "geometry": {"type": "LineString", "coordinates": [[round(x, 5), round(y, 5)] for x, y in L["g"].coords]}} for L in lines]}, open(f"{out}/city/drains.geojson", "w"), separators=(",", ":"))

    # ---------- the detailed areas: Gujjar Nala, then the boxes with the most damage ----------
    gx, gy = np.arange(CITY[0] + .002, CITY[2] - BOX[0] - .002, .004), np.arange(CITY[1] + .002, CITY[3] - BOX[1] - .002, .004)
    grid, _, _ = np.histogram2d(blon, blat, bins=[np.arange(CITY[0] + .002, CITY[2], .002), np.arange(CITY[1] + .002, CITY[3], .002)], weights=dmg)
    cs = np.pad(grid.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    def boxsum(b): 
        i0, j0 = round((b[0] - CITY[0] - .002) / .002), round((b[1] - CITY[1] - .002) / .002); i1, j1 = min(i0 + 14, cs.shape[0] - 1), min(j0 + 16, cs.shape[1] - 1); return cs[i1, j1] - cs[i0, j1] - cs[i1, j0] + cs[i0, j0]
    has_drain = STRtree([L["g"] for L in lines])
    cand = []
    for x in gx:
        for y in gy:
            b = (round(x, 4), round(y, 4), round(x + BOX[0], 4), round(y + BOX[1], 4)); cand.append((boxsum(b), b))
    cand.sort(reverse=True); boxes = [GUJJAR]
    for sc, b in cand:
        if len(boxes) >= N_AREAS: break
        if any(not (b[2] < o[0] + .004 or b[0] > o[2] - .004 or b[3] < o[1] + .004 or b[1] > o[3] - .004) for o in boxes): continue
        bx = shapely.box(*b).buffer(-.003); km = sum(metres(lines[i]["g"].intersection(bx)) for i in has_drain.query(bx)) / 1000
        if km < 1.5: continue   # needs at least some known drains to work with
        boxes.append(b)

    ROADS = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified", "living_street", "service", "pedestrian"]
    st = pq.read_table(f"{raw}/segment.parquet", columns=["geometry", "subtype", "class", "names"]).to_pylist()
    st = [x for x in st if x["subtype"] == "road" and x["class"] in ROADS]; sg = shapely.from_wkb([x["geometry"] for x in st]); stree = STRtree(sg); print("streets", len(st), "named", sum(1 for x in st if (x["names"] or {}).get("primary")))
    RE = 6371008.8
    # Name each area after the place its damage falls in. If two want the same name, the one it fits less takes its next best.
    votes = []
    for B in boxes[1:]:
        ix = np.nonzero((blon > B[0]) & (blon < B[2]) & (blat > B[1]) & (blat < B[3]))[0]; ix = ix[np.argsort(-dmg[ix])][::max(1, len(ix) // 400)]; tally = Counter()
        for i in ix: tally[place(blon[i], blat[i])] += 1 / len(ix)
        votes.append(tally)
    title = {}
    while len(title) < len(votes):
        share, i, nm = max((v, i, n) for i, t in enumerate(votes) if i not in title for n, v in t.items() if n not in title.values()); title[i] = nm; print("name", nm, round(share, 2))
    areas = []
    for bi, B in enumerate(boxes):
        cell = 15.0; lw, lh = int((B[2] - B[0]) * M * MLAT / cell), int((B[3] - B[1]) * M / cell)
        xs = (np.linspace(B[0], B[2], lw, endpoint=False) + (B[2] - B[0]) / lw / 2 - CITY[0]) / (CITY[2] - CITY[0]) * W - 0.5
        ys = (CITY[3] - (np.linspace(B[3], B[1], lh, endpoint=False) - (B[3] - B[1]) / lh / 2)) / (CITY[3] - CITY[1]) * H - 0.5
        YY, XX = np.meshgrid(ys, xs, indexing="ij"); gl = ndimage.map_coordinates(ground, [YY, XX], order=1).astype(np.float32)
        m = (blon > B[0]) & (blon < B[2]) & (blat > B[1]) & (blat < B[3]); idx = np.nonzero(m)[0]
        if bi == 0: name, aid = "Gujjar Nala", "gujjar-nala"
        else:
            name = title[bi - 1]; aid = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
        d = f"{out}/areas/{aid}"; os.makedirs(d, exist_ok=True); gl.tofile(f"{d}/ground.bin")
        lon0, lat0 = (B[0] + B[2]) / 2, (B[1] + B[3]) / 2; k0 = math.cos(math.radians(lat0)); my = lambda la: np.arcsinh(np.tan(np.radians(la)))
        loc = lambda a: np.column_stack([np.radians(a[:, 0] - lon0) * RE * k0, (my(a[:, 1]) - my(lat0)) * RE * k0])
        # drains in ~250 m parts
        segs = []; box = shapely.box(*B)
        for L in lines:
            gi = L["g"].intersection(box)
            for p in (gi.geoms if hasattr(gi, "geoms") else [gi]):
                if p.is_empty or p.geom_type != "LineString" or metres(p) < 40: continue
                ns = max(1, round(metres(p) / 250))
                for i in range(ns):
                    sub = shapely.ops.substring(p, i / ns, (i + 1) / ns, normalized=True)
                    xy = shapely.get_coordinates(shapely.line_interpolate_point(sub, np.linspace(0, 1, max(2, int(metres(sub) / 5))), normalized=True)); rr_, cc_ = lonlat_to_rc(xy[:, 0], xy[:, 1], B, lw, lh)
                    segs.append({"id": len(segs), "name": L["name"] or ("Storm drain" if L["cls"] in ("drain", "ditch", "canal") else "Nala"), "cls": L["cls"], "src": L["src"], "w": L["w"], "d": L["d"],
                                 "lengthKm": round(metres(sub) / 1000, 3), "capMm": round(L["cap"], 1), "cells": sorted(set((rr_ * lw + cc_).tolist())), "coords": [[round(x, 6), round(y, 6)] for x, y in sub.coords]})
        count = {}
        for s in segs: count[s["name"]] = count.get(s["name"], 0) + 1; s["part"] = count[s["name"]]
        json.dump({"id": aid, "name": name, "bounds": B, "w": lw, "h": lh, "cellM": cell, "streetMm": STREET_MM, "catchM": CATCH_M, "baseBlockage": BASE_BLOCK, "segments": segs}, open(f"{d}/meta.json", "w"), separators=(",", ":"))
        # buildings, packed: count, then per building points/height/area/cell, then all points in decimetres from the middle
        rr_, cc_ = lonlat_to_rc(blon[idx], blat[idx], B, lw, lh); nv, hh, aa, ce, pts = [], [], [], [], []; known = 0
        for j, i in enumerate(idx):
            g = geoms[i]
            if g.geom_type == "MultiPolygon": g = max(g.geoms, key=lambda q: q.area)
            if g.is_empty or g.geom_type != "Polygon": continue
            xy = np.round(loc(shapely.get_coordinates(g.exterior))[:-1] * 10).astype(int); keep = np.any(xy != np.roll(xy, 1, 0), axis=1); xy = xy[keep]
            if len(xy) < 3 or len(xy) > 250 or abs(xy).max() > 32000: continue
            ok = np.isfinite(hgt[i]) or np.isfinite(nfl[i]); known += ok; z = hgt[i] if np.isfinite(hgt[i]) else nfl[i] * 3.2 if np.isfinite(nfl[i]) else 7.0
            nv.append(len(xy)); hh.append(min(255, max(8, round(min(z, 60) * 4)))); aa.append(area[i]); ce.append(rr_[j] * lw + cc_[j]); pts.append(xy)
        with open(f"{d}/buildings.bin", "wb") as f:
            f.write(struct.pack("<I", len(nv))); f.write(np.array(aa, "<f4").tobytes()); f.write(np.array(ce, "<i4").tobytes()); f.write(np.concatenate(pts).astype("<i2").tobytes()); f.write(np.array(nv, "u1").tobytes()); f.write(np.array(hh, "u1").tobytes())
        # streets in parts up to 150 m, each running downhill, which is the way its gutter would flow
        sl = shapely.STRtree([shapely.LineString(loc(np.array(s["coords"]))) for s in segs]); sgeo = sl.geometries
        nm_ix, parts = {}, []; inner = shapely.box(B[0] + 1e-4, B[1] + 1e-4, B[2] - 1e-4, B[3] - 1e-4)
        for i in stree.query(inner):
            gi = sg[i].intersection(inner); nm = ((st[i]["names"] or {}).get("primary") or "")
            if nm and not nm.isascii(): nm = dict((st[i]["names"] or {}).get("common") or []).get("en") or ""
            for p in (gi.geoms if hasattr(gi, "geoms") else [gi]):
                if p.is_empty or p.geom_type != "LineString" or metres(p) < 12: continue
                ns = max(1, math.ceil(metres(p) / 150))
                for a in range(ns):
                    sub = shapely.simplify(shapely.ops.substring(p, a / ns, (a + 1) / ns, normalized=True), 4e-6); co = np.array(sub.coords)[:, :2]
                    r2, c2 = lonlat_to_rc(co[[0, -1], 0], co[[0, -1], 1], B, lw, lh); za, zb = gl[r2[0], c2[0]], gl[r2[1], c2[1]]
                    if zb > za: co = co[::-1]
                    xy = np.round(loc(co) * 10).astype(int); L_ = shapely.LineString(xy / 10); n = int(sl.nearest(L_))
                    parts.append([nm_ix.setdefault(nm, len(nm_ix)), ROADS.index(st[i]["class"]), round(L_.length), round(abs(float(zb - za)) * 100), n, round(L_.distance(sgeo[n]))] + xy.ravel().tolist())
        json.dump({"names": list(nm_ix), "classes": ROADS, "parts": parts}, open(f"{d}/streets.json", "w"), separators=(",", ":"))
        b_, c_ = float(dmg[idx].sum()), float(dmg_c[idx].sum()); km = sum(p[2] for p in parts) / 1000
        areas.append({"id": aid, "name": name, "bounds": B, "rs": round(b_), "wet": int(wet[idx].sum()), "buildings": len(nv), "streetKm": round(km), "drainKm": round(sum(s["lengthKm"] for s in segs), 1)})
        print(name, B, "crore", round(b_ / 1e7, 1), "->", round(c_ / 1e7, 1), "| buildings", len(nv), "height known", known, "| street parts", len(parts), "named", sum(1 for p in parts if list(nm_ix)[p[0]]), "km", round(km), "| drain parts", len(segs), Counter(s["src"] for s in segs), Counter(s["name"] for s in segs).most_common(5), flush=True)
    json.dump({"bounds": CITY, "totalRs": round(dmg.sum()), "wetBuildings": int(wet.sum()), "buildings": len(geoms), "rainMm": 223.5, "areas": areas, "streets": len(st), "drainKm": round(sum(metres(L["g"]) for L in lines) / 1000), "surveyKm": round(sum(metres(L["g"]) for L in lines if L["src"] == "ned") / 1000)}, open(f"{out}/city/meta.json", "w"))


if __name__ == "__main__":
    main()
