"""Step 8. Give the web app its numbers: the chosen model's risk for every segment in every condition, in map tiles.

Reads  data/chosen_model.pkl, data/segment_info.csv, data/segments.csv, data/conditions.csv, data/past_features.csv,
       data/crashes_on_segments.csv, data/model_table.parquet, data/model_comparison.csv, data/ceiling.json,
       data/county_boundary.wkt, the pilot's routes.geojson (the 16 study routes)
Writes web/data/county/meta.json          model summary, label cutoffs, conditions, places, study routes, tile index
       web/data/county/tiles/<x>_<y>.json the segments of one ~2 km map tile: shape, road, traffic, risk, crash history
       web/data/county/overview.json      county outline and main roads (for the landing page drawing)
       data/study_routes_county_model.csv the 16 pilot study routes scored by the county model (a benchmark)

Risk = expected severity-weighted crashes per million vehicle-km for the segment in the condition, predicted with
its latest data (year 2025, crash history 2019-2024), like the pilot's export_for_app.py.
Labels (Safe / Caution / Dangerous) by risk per km, cutoffs = thirds of all study-route x condition values, as in the
pilot (16 routes x 32 conditions), now computed with the county model.
"""
import json
import math
import pathlib
import pickle
import sys
import time

import numpy as np
import pandas as pd
import shapely
from pyproj import Transformer
from shapely import STRtree, wkt
from shapely.geometry import LineString

HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / "data"
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "web_data"
PILOT_ROUTES = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "Raw" / "pilot_routes.geojson"
TILE = 0.02                                   # degrees (~2 km)
TO_M = Transformer.from_crs(4326, 32618, always_xy=True)
COND = ["light", "weather", "tod", "daytype"]
PLACES = {"CAMPUS": ("Monmouth University", 40.27837614200231, -74.00777417012651),
          "BLUFFS": ("The Bluffs", 40.28522365046265, -73.98316617739682),
          "TARGET": ("Target", 40.28995389977485, -74.04752638534741),
          "JOHNNY_MACS": ("Johnny Mac's", 40.21625850818661, -74.01330755160342)}
TRIP_PLACES = {"Monmouth": "CAMPUS", "The Bluffs": "BLUFFS", "Target": "TARGET", "Johnny Mac's": "JOHNNY_MACS"}

sys.path.insert(0, str(HERE))
import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location("train", HERE / "07_train_models.py")
train = importlib.util.module_from_spec(spec)
spec.loader.exec_module(train)
sys.modules["__main__"].Features, sys.modules["__main__"].RateModel = train.Features, train.RateModel
sys.modules["__main__"].ConditionAverage = train.ConditionAverage
sys.modules["__main__"].EBModel = train.EBModel


def encode_polyline(points):
    """Google's polyline encoding (precision 5) of [(lat, lon), ...]."""
    out, prev = [], (0, 0)
    for lat, lon in points:
        cur = (round(lat * 1e5), round(lon * 1e5))
        for v in (cur[0] - prev[0], cur[1] - prev[1]):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        prev = cur
    return "".join(out)


def short_town(m, all_names):
    t = str(m).replace(", Monmouth", "")
    for suffix in (" Borough", " Village"):
        if t.endswith(suffix):
            base = t[: -len(suffix)]
            if not any(o != m and str(o).replace(", Monmouth", "").startswith(base + " ") for o in all_names):
                t = base
    if t.endswith(" City") and t != "Neptune City":
        t = t[:-5]
    return t


def match_line(coords_lonlat, seg_geoms, seg_oneway, seg_bearing, tree, step=10, tol=20):
    """Which segments a route line drives on, and how many meters on each (like the app's matchPath)."""
    xs, ys = TO_M.transform(np.array([c[0] for c in coords_lonlat]), np.array([c[1] for c in coords_lonlat]))
    line = LineString(np.column_stack([xs, ys]))
    n = max(2, int(line.length // step))
    pts = [line.interpolate((i + 0.5) * line.length / n) for i in range(n)]
    hits = {}
    for i, p in enumerate(pts):
        q = pts[min(i + 1, n - 1)] if i < n - 1 else pts[i]
        r = pts[i - 1] if i == n - 1 else p
        hdg = (math.degrees(math.atan2(q.x - r.x, q.y - r.y)) + 360) % 360
        best = None
        for j in tree.query(p, predicate="dwithin", distance=tol):
            if seg_oneway[j] and abs((hdg - seg_bearing[j] + 180) % 360 - 180) > 90:
                continue
            d = p.distance(seg_geoms[j])
            if best is None or d < best[0]:
                best = (d, j)
        if best:
            hits[best[1]] = hits.get(best[1], 0) + line.length / n
    return hits, line.length


def main():
    t0 = time.time()
    with open(DATA / "chosen_model.pkl", "rb") as f:
        bundle = pickle.load(f)
    model, F, name = bundle["model"], bundle["features"], bundle["name"]
    info = pd.read_csv(DATA / "segment_info.csv", keep_default_na=False, na_values=[""])
    geo = pd.read_csv(DATA / "segments.csv", keep_default_na=False)[["segment_id", "wkt"]]
    info = info.merge(geo, on="segment_id")
    for col in ["road_name", "ref", "station_id"]:
        info[col] = info[col].fillna("").astype(str)
    conds = pd.read_csv(DATA / "conditions.csv")
    conds["key"] = conds[COND].astype(str).agg("|".join, axis=1)
    comp = pd.read_csv(DATA / "model_comparison.csv")
    ceiling = json.loads((DATA / "ceiling.json").read_text())["ceiling_ranking"]

    # ---- risk of every segment in every condition (rate per million vehicle-km) ----
    n = len(info)
    rows = pd.DataFrame({"seg": np.repeat(np.arange(n, dtype=np.int32), len(conds)),
                         "cond": np.tile(conds["cond"].to_numpy(), n).astype(np.int8)})
    rows["year"] = np.int16(2025)
    rows["exposure"] = np.float32(1e6)                # counts for 1 million vehicle-km = the rate
    rows["weighted"] = 0.0
    rate = model.counts(rows, F)
    rates = rate.reshape(n, len(conds))
    print(f"Model: {name} | predicted {rates.size:,} segment x condition risks ({time.time() - t0:.0f}s)")

    # ---- crash history per segment, complete town-years 2019-2025 (for the reasons) ----
    c = pd.read_csv(DATA / "crashes_on_segments.csv", low_memory=False)
    c = c[c["use"].astype(bool)]
    w = c["kabco"].map({"O": 1, "C": 2, "B": 3, "A": 6, "K": 6}).fillna(1)
    late = (c["hour"] >= 22) | (c["hour"] < 4)
    weekend = c["weekend"].astype(bool)
    alcohol = c["alcohol"].fillna(False).astype(bool)
    f = pd.DataFrame({"segment_id": c["segment_id"], "crashes": 1, "weighted": w,
                      "injury": c["kabco"].isin(["C", "B", "A", "K"]), "serious": c["kabco"].isin(["A", "K"]),
                      "dark": c["light"].isin(["dark_lit", "dark_unlit"]),
                      "wet": c["weather"].isin(["rain", "snow"]) | c["surface"].eq("wet"),
                      "late_night": late, "weekend_late_night": late & weekend,
                      "alcohol": alcohol, "alcohol_weekend_late_night": alcohol & late & weekend})
    FACT_KEYS = [k for k in f.columns if k != "segment_id"]
    facts = f.groupby("segment_id")[FACT_KEYS].sum().astype(int).reindex(info["segment_id"], fill_value=0)

    # ---- the 16 study routes on the county network (a benchmark, and the labels' cutoffs) ----
    seg_geoms = [shapely.transform(wkt.loads(x), lambda xy: np.column_stack(TO_M.transform(xy[:, 0], xy[:, 1]))) for x in info["wkt"]]
    tree = STRtree(seg_geoms)
    oneway = info["oneway"].astype(str).str.lower().eq("true").to_numpy()
    bearing = info["bearing"].to_numpy()
    routes = json.loads(PILOT_ROUTES.read_text())["features"]
    study, pilot_routes = [], {}
    for feat in routes:
        p = feat["properties"]
        coords = feat["geometry"]["coordinates"]
        hits, length = match_line(coords, seg_geoms, oneway, bearing, tree)
        km = length / 1000
        matched = sum(hits.values()) / 1000
        risk = {conds["key"][k]: float(sum(rates[j, k] * m / 1000 for j, m in hits.items()) / matched * km)
                for k in range(len(conds))}
        a, b = [x.strip() for x in p["trip"].split("->")]
        pilot_routes[p["route"]] = {"trip": f"{a} → {b}", "from": TRIP_PLACES[a], "to": TRIP_PLACES[b], "km": round(km, 3),
                                    "path": encode_polyline([(lat, lon) for lon, lat in coords])}
        for key, r in risk.items():
            study.append({"route": p["route"], "trip": p["trip"], "key": key, "km": km, "coverage": matched / km,
                          "risk": r, "risk_per_km": r / km})
    study = pd.DataFrame(study)
    low, high = study["risk_per_km"].quantile([1 / 3, 2 / 3])
    study["label"] = np.select([study["risk_per_km"] <= low, study["risk_per_km"] <= high], ["Safe", "Caution"], "Dangerous")
    study["safest"] = study["risk"] == study.groupby(["trip", "key"])["risk"].transform("min")
    study.to_csv(DATA / "study_routes_county_model.csv", index=False)
    check = {r: {k: round(v, 4) for k, v in zip(g["key"], g["risk"])} for r, g in study.groupby("route")}
    (OUT.parent.parent / "scripts").mkdir(parents=True, exist_ok=True)
    (OUT.parent.parent / "scripts" / "study_risk_check.json").write_text(json.dumps(check, separators=(",", ":")))
    print(f"Study routes matched to county segments: coverage {study.groupby('route')['coverage'].first().min():.0%}-"
          f"{study.groupby('route')['coverage'].first().max():.0%}; label cutoffs {low:.3f} / {high:.3f}")
    safest = study[study["safest"]].groupby(["trip", "route"]).size()
    print("Safest option per trip, county model (of 32 conditions):")
    print(safest.to_string())

    # The Route 36 story with county data: crashes per km 2019-2024 and safest-in count for T4A (NJ 36) vs T4B (Parker)
    def crashes_per_km(route):
        feat = next(x for x in routes if x["properties"]["route"] == route)
        hits, length = match_line(feat["geometry"]["coordinates"], seg_geoms, oneway, bearing, tree)
        ids = set(info["segment_id"].to_numpy()[list(hits)])
        n_c = int(((c["year"] <= 2024) & c["segment_id"].isin(ids)).sum())
        return n_c / (length / 1000)
    # "Busy isn't dangerous": the roads of the two Target -> Monmouth options, crashes per km vs risk per car
    typical = conds.index[conds["key"] == "day|dry|midday|weekday"][0]
    def road_stats(route, pick):
        feat = next(x for x in routes if x["properties"]["route"] == route)
        hits, _ = match_line(feat["geometry"]["coordinates"], seg_geoms, oneway, bearing, tree)
        js = [j for j in hits if pick(info.iloc[j])]
        km = sum(hits[j] for j in js) / 1000
        ids = set(info["segment_id"].to_numpy()[js])
        n_c = int(((c["year"] <= 2024) & c["segment_id"].isin(ids)).sum())
        rate = sum(rates[j, typical] * hits[j] for j in js) / (km * 1000)
        aadt = float(np.median([info["aadt"].iloc[j] for j in js]))
        return {"km": round(km, 2), "crashes_per_km": round(n_c / km), "risk_per_km": round(rate, 2), "aadt": round(aadt)}
    busy = {"road": "Route 36 by Target", **road_stats("T4A", lambda r: "NJ 36" in r["ref"]),
            "other": "Monmouth Road (Route 71) in West Long Branch",
            "other_stats": road_stats("T4A", lambda r: r["road_name"] == "Monmouth Road"),
            "quiet": "Parker Road", "quiet_stats": road_stats("T4B", lambda r: r["road_name"] == "Parker Road"),
            "condition": "weekday midday, daylight, dry", "years": "2019-2024"}
    nj36 = {"rawPerKmNJ36": round(crashes_per_km("T4A")), "rawPerKmParker": round(crashes_per_km("T4B")),
            "safestIn": int(safest.get(("Target -> Monmouth", "T4A"), 0)), "of": len(conds), "busy": busy}
    print("Route 36 story (county model):", json.dumps(nj36))

    # ---- tiles ----
    names = info["town"].dropna().unique()
    info["town_short"] = info["town"].map(lambda m: short_town(m, names))
    mids = [shapely.line_interpolate_point(wkt.loads(x), 0.5, normalized=True) for x in info["wkt"]]
    info["tx"] = [math.floor(p.x / TILE) for p in mids]
    info["ty"] = [math.floor(p.y / TILE) for p in mids]
    (OUT / "tiles").mkdir(parents=True, exist_ok=True)
    for old in (OUT / "tiles").glob("*.json"):
        old.unlink()
    tiles = {}
    for (tx, ty), g in info.groupby(["tx", "ty"]):
        segs = []
        for i, r in g.iterrows():
            line = wkt.loads(r["wkt"])
            segs.append({
                "id": r["segment_id"], "road": r["road_name"] or r["ref"] or "unnamed road", "ref": r["ref"] or "",
                "hw": r["highway"], "len": round(float(r["length_m"]), 1), "ow": int(oneway[i]), "brg": round(float(r["bearing"])),
                "town": r["town_short"], "aadt": int(r["aadt"]), "src": "c" if r["aadt_source"] == "count" else "e",
                "pts": encode_polyline([(y, x) for x, y in line.coords]),
                "r": [float(f"{v:.4g}") for v in rates[i]],
                "f": [int(v) for v in facts.iloc[i].to_numpy()],
            })
        key = f"{tx}_{ty}"
        (OUT / "tiles" / f"{key}.json").write_text(json.dumps({"segs": segs}, separators=(",", ":"), allow_nan=False), encoding="utf-8")
        tiles[key] = len(segs)

    # ---- overview drawing for the landing page: county outline + main roads, simplified ----
    # The official boundary reaches 3 miles out into the ocean and the bays, which looks wrong on a drawing. Keep only
    # the land the road network covers: every segment widened by ~500 m, merged, shrunk back, cut to the county.
    county = wkt.loads((DATA / "county_boundary.wkt").read_text())
    land = shapely.union_all([wkt.loads(x).buffer(0.005, 2) for x in info["wkt"]]).buffer(-0.003)
    land = land.intersection(county).simplify(0.0015)
    poly = max(land.geoms, key=lambda g: g.area) if land.geom_type == "MultiPolygon" else land
    main_roads = info[info["highway"].isin(["motorway", "trunk", "primary"])]
    lines = [wkt.loads(x).simplify(0.0008) for x in main_roads["wkt"]]
    merged = shapely.line_merge(shapely.union_all(lines))
    parts = list(merged.geoms) if hasattr(merged, "geoms") else [merged]
    overview = {"outline": [[round(y, 4), round(x, 4)] for x, y in poly.exterior.coords],
                "roads": [[[round(y, 4), round(x, 4)] for x, y in p.coords] for p in parts if p.length > 0.004]}
    (OUT / "overview.json").write_text(json.dumps(overview, separators=(",", ":")), encoding="utf-8")

    # ---- meta ----
    rows_t = pd.read_parquet(DATA / "model_table.parquet")
    tr = rows_t[rows_t["year"] < 2025].merge(conds, on="cond")
    rate_of = lambda g: g["crashes"].sum() / g["exposure"].sum() * 1e6
    effects = {col: {k: round(rate_of(g), 2) for k, g in tr.groupby(col)} for col in COND}
    # How often an hour was wet (rain or snow) in each month and time of day, 2019-2025 (Monmouth University's
    # hourly weather, the same definition as the model's): the app uses it for trips with no forecast yet.
    lines = (DATA / "weather_hourly.csv").read_text().splitlines()
    wx = pd.read_csv(DATA / "weather_hourly.csv", skiprows=next(i for i, l in enumerate(lines) if l.startswith("time,")))
    wx["time"] = pd.to_datetime(wx["time"])
    num = lambda c: pd.to_numeric(wx[c], errors="coerce").fillna(0)
    wx["wet"] = (num("rain (mm)") > 0.1) | (num("precipitation (mm)") > 0.1) | (num("snowfall (cm)") > 0)
    wx["snow"] = num("snowfall (cm)") > 0
    hr = wx["time"].dt.hour
    wx["tod"] = np.select([(hr >= 22) | (hr < 4), hr < 10, hr < 16], ["late_night", "morning", "midday"], "evening")
    wx["month"] = wx["time"].dt.month
    wet_climate = {
        "years": f"{wx['time'].dt.year.min()}-{wx['time'].dt.year.max()}",
        "by_month": {int(m): {k: round(float(v), 3) for k, v in g.groupby("tod")["wet"].mean().items()} for m, g in wx.groupby("month")},
        "snow_share": {int(m): round(float(g.loc[g["wet"], "snow"].mean()) if g["wet"].any() else 0.0, 3) for m, g in wx.groupby("month")},
    }
    best = comp.iloc[0]
    base = comp.set_index("model").loc["Condition average (baseline)"]
    attached = pd.read_csv(DATA / "crashes_on_segments.csv", usecols=["use"])
    meta = {
        "generated": time.strftime("%Y-%m-%d"),
        "area": "Monmouth County, NJ",
        "model": {"name": best["model"], "settings": json.loads(best["settings"]), "train_years": "2020-2024",
                  "test_year": 2025, "cv": "forward-chaining by year (2022, 2023, 2024)",
                  "cv_deviance": round(float(best["cv_deviance"]), 4),
                  "test_deviance": round(float(best["test_deviance"]), 4),
                  "baseline_test_deviance": round(float(base["test_deviance"]), 4),
                  "improvement_vs_baseline": round(float(best["test_vs_baseline"]), 3),
                  "test_ranking": round(float(best["test_ranking"]), 3), "train_ranking": round(float(best["train2024_ranking"]), 3),
                  "ceiling_ranking": round(ceiling, 3), "test_D2": round(float(best["test_D2"]), 3),
                  "train_D2": round(float(best["train2024_D2"]), 3),
                  "comparison": [{"name": r["model"], "test": round(float(r["test_deviance"]), 4), "cv": round(float(r["cv_deviance"]), 4),
                                  "vs_baseline": round(float(r["test_vs_baseline"]), 3)}
                                 for _, r in comp.iterrows()]},
        "label_cutoffs": {"safe_up_to": round(float(low), 3), "caution_up_to": round(float(high), 3),
                          "unit": "risk per km = expected severity-weighted crashes per million vehicle-km"},
        "conditions": conds["key"].tolist(),
        "condition_effects_2020_2024": effects,
        "wet_climate": wet_climate,
        "severity_weights": {"O": 1, "C": 2, "B": 3, "A": 6, "K": 6},
        "fact_keys": FACT_KEYS,
        "places": {k: {"name": v[0], "lat": v[1], "lon": v[2]} for k, v in PLACES.items()},
        "pilot_routes": pilot_routes,
        "nj36": nj36,
        "stats": {"crashes": 110934, "attached": int(len(attached)), "usable": int(attached["use"].sum()),
                  "segments": int(n), "road_km": round(float(info["length_m"].sum()) / 1000), "towns": 53,
                  "counted_segments": int((info["aadt_source"] == "count").sum()), "stations": 759},
        "tile_size": TILE,
        "tiles": tiles,
    }
    (OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    size = sum(p.stat().st_size for p in (OUT / "tiles").glob("*.json"))
    print(f"Wrote {len(tiles)} tiles ({size / 1e6:.1f} MB), meta.json, overview.json to {OUT} ({time.time() - t0:.0f}s)")

    # ---- check: the exported (rounded) risks give the same study-route risks ----
    worst = 0.0
    for feat in routes[:4]:
        hits, length = match_line(feat["geometry"]["coordinates"], seg_geoms, oneway, bearing, tree)
        for k in range(len(conds)):
            exact = sum(rates[j, k] * m for j, m in hits.items())
            rounded = sum(float(f"{rates[j, k]:.4g}") * m for j, m in hits.items())
            worst = max(worst, abs(rounded / exact - 1))
    print(f"Check: rounding the exported risks changes study-route risk by at most {worst:.4%}")


if __name__ == "__main__":
    main()
