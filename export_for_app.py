"""Export the trained model's risk numbers for the web app (run after train_models.py).

The app does not run Python. There are only 196 road segments x 32 conditions, so this script scores
every one of them once with the chosen model and saves the results as small JSON files in web/data/:

    segments.json   each segment: road name, town, length, traffic, one-way, shape (lat, lon points)
    risk.json       each segment's predicted risk in each of the 32 conditions
                    (expected severity-weighted crashes per million vehicle-km)
    facts.json      each segment's crash history (2019-2025, complete town-years): injuries, dark, wet, alcohol
    meta.json       label cutoffs, model scores, the 4 places, the 6 trips and the 16 study routes
    web/scripts/route_risk_check.json   route risks from route_risk.csv, to test that the app adds up the same

Reads: model_table.csv, model_comparison.csv, segments.csv, route_segments.csv, route_risk.csv,
       crashes_on_segments.csv, build_routes.py (for the 4 places)
"""
import ast
import datetime
import json
import pathlib
import re
import warnings

import numpy as np
import pandas as pd
from shapely import wkt

from train_models import COND, TARGET, TEST_YEAR, candidates

warnings.filterwarnings("ignore")
HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "web" / "data"
CHECK = HERE / "web" / "scripts" / "route_risk_check.json"
PLACE_NAMES = {"CAMPUS": "Monmouth University", "BLUFFS": "The Bluffs", "TARGET": "Target",
               "JOHNNY_MACS": "Johnny Mac's"}
TRIP_PLACES = {"Monmouth": "CAMPUS", "The Bluffs": "BLUFFS", "Target": "TARGET", "Johnny Mac's": "JOHNNY_MACS"}


def key_of(row):
    return "|".join(str(row[c]) for c in COND)


def places():
    text = (HERE / "build_routes.py").read_text(encoding="utf-8")
    block = re.search(r"PLACES = (\{.*?\n\})", text, re.S).group(1)
    raw = ast.literal_eval(block)
    return {k: {"name": PLACE_NAMES.get(k, k), "lat": v[0], "lon": v[1]} for k, v in raw.items()}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    t = pd.read_csv(HERE / "model_table.csv")
    t = t[t["exposure"] > 0].copy()
    t["log_aadt"] = np.log(t["aadt"])
    t["log_exposure"] = np.log(t["exposure"])
    train = t[t["split"] == "train"]

    # ---- the chosen model, rebuilt exactly as train_models.py fitted it ----
    comp = pd.read_csv(HERE / "model_comparison.csv")
    best = comp.iloc[0]
    settings = ast.literal_eval(best["settings"])
    make = next(m for p, m in candidates()[best["model"]] if p == settings)
    model = make().fit(train)
    base = comp.set_index("model").loc["Condition average (baseline)"]
    print(f"Model: {best['model']} {settings} | 2025 deviance {best['test_Poisson_deviance']:.3f} "
          f"(baseline {base['test_Poisson_deviance']:.3f})")

    # ---- risk of every segment in every condition (latest data, as in train_models.py) ----
    latest = t.sort_values("year").groupby(["segment_id"] + COND).tail(1).copy()
    latest["year"] = TEST_YEAR
    latest["rate"] = model.counts(latest) / latest["exposure"] * 1e6      # weighted crashes per million veh-km
    latest["key"] = latest.apply(key_of, axis=1)
    conditions = sorted(latest["key"].unique())
    pivot = latest.pivot(index="segment_id", columns="key", values="rate")[conditions]
    assert not pivot.isna().any().any(), "some segment is missing a condition"
    risk = {"unit": "expected severity-weighted crashes per million vehicle-km",
            "condition_order": COND, "conditions": conditions,
            "rates": {s: [round(float(v), 5) for v in row] for s, row in pivot.iterrows()}}

    # ---- segments ----
    seg = pd.read_csv(HERE / "segments.csv")
    info = t.drop_duplicates("segment_id").set_index("segment_id")[["town", "aadt", "aadt_source"]]
    segments = []
    for r in seg.itertuples(index=False):
        line = wkt.loads(r.wkt)
        segments.append({
            "id": r.segment_id, "road": r.road_name if isinstance(r.road_name, str) else (r.ref if isinstance(r.ref, str) else "unnamed road"),
            "ref": r.ref if isinstance(r.ref, str) else "", "highway": r.highway, "length_m": round(float(r.length_m), 1),
            "oneway": str(r.oneway).lower() == "true", "bearing": round(float(r.bearing), 1),
            "town": info.at[r.segment_id, "town"], "aadt": int(info.at[r.segment_id, "aadt"]),
            "aadt_source": info.at[r.segment_id, "aadt_source"],
            "coords": [[round(y, 6), round(x, 6)] for x, y in line.coords]})

    # ---- crash history per segment (complete town-years only) ----
    c = pd.read_csv(HERE / "crashes_on_segments.csv", low_memory=False)
    c = c[c["use"].astype(bool)]
    w = c["kabco"].map({"O": 1, "C": 2, "B": 3, "A": 6, "K": 6}).fillna(1)
    late = (c["hour"] >= 22) | (c["hour"] < 4)
    weekend = c["weekend"].astype(bool)
    alcohol = c["alcohol"].fillna(0).astype(bool)
    f = pd.DataFrame({"segment_id": c["segment_id"], "crashes": 1, "weighted": w,
                      "injury": c["kabco"].isin(["C", "B", "A", "K"]), "serious": c["kabco"].isin(["A", "K"]),
                      "dark": c["light"].isin(["dark_lit", "dark_unlit"]),
                      "wet": c["weather"].isin(["rain", "snow"]) | c["surface"].eq("wet"),
                      "late_night": late, "weekend_late_night": late & weekend,
                      "alcohol": alcohol, "alcohol_weekend_late_night": alcohol & late & weekend})
    facts = {s: {k: int(v) for k, v in row.items()} for s, row in f.groupby("segment_id").sum().iterrows()}
    for s in pivot.index:
        facts.setdefault(s, {k: 0 for k in f.columns if k != "segment_id"})

    # ---- routes, trips, label cutoffs ----
    links = pd.read_csv(HERE / "route_segments.csv").sort_values(["route", "order"])
    seglen = seg.set_index("segment_id")["length_m"]
    pilot = {}
    for route, g in links.groupby("route"):
        a, b = [p.strip() for p in g["trip"].iloc[0].split("->")]
        pilot[route] = {"trip": f"{a} → {b}", "from": TRIP_PLACES[a], "to": TRIP_PLACES[b],
                        "km": round(float(seglen[g["segment_id"]].sum()) / 1000, 3),
                        "segments": [[s, bool(rev)] for s, rev in zip(g["segment_id"], g["reversed"])]}
    rr = pd.read_csv(HERE / "route_risk.csv")
    low, high = rr["risk_per_km"].quantile([1 / 3, 2 / 3])
    tr = t[t["split"] == "train"]
    rate = lambda g: g["crashes"].sum() / g["exposure"].sum() * 1e6
    effects = {col: {k: round(rate(g), 2) for k, g in tr.groupby(col)} for col in COND}
    meta = {
        "generated": datetime.date.today().isoformat(),
        "model": {"name": best["model"], "settings": settings, "train_years": "2020-2024", "test_year": TEST_YEAR,
                  "test_deviance": round(float(best["test_Poisson_deviance"]), 3),
                  "baseline_test_deviance": round(float(base["test_Poisson_deviance"]), 3),
                  "improvement_vs_baseline": round(float(1 - best["test_Poisson_deviance"] / base["test_Poisson_deviance"]), 3)},
        "label_cutoffs": {"safe_up_to": round(float(low), 3), "caution_up_to": round(float(high), 3),
                          "unit": "risk per km = expected severity-weighted crashes per million vehicle-km"},
        "condition_effects_2020_2024": effects,
        "severity_weights": {"O": 1, "C": 2, "B": 3, "A": 6, "K": 6},
        "places": places(),
        "pilot_routes": pilot,
    }
    for name, obj in [("segments.json", segments), ("risk.json", risk), ("facts.json", facts), ("meta.json", meta)]:
        (OUT / name).write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")

    # ---- check: route risks rebuilt from the exported numbers = route_risk.csv ----
    rr["key"] = rr.apply(key_of, axis=1)
    check = {r: {k: round(float(v), 4) for k, v in zip(g["key"], g["risk"])} for r, g in rr.groupby("route")}
    CHECK.parent.mkdir(parents=True, exist_ok=True)
    CHECK.write_text(json.dumps(check, separators=(",", ":")), encoding="utf-8")
    worst = 0.0
    idx = {k: i for i, k in enumerate(conditions)}
    for route, p in pilot.items():
        for key, want in check[route].items():
            got = sum(risk["rates"][s][idx[key]] * seglen[s] / 1000 for s, _ in p["segments"])
            worst = max(worst, abs(got - want) / want)
    print(f"Wrote {len(segments)} segments x {len(conditions)} conditions to {OUT}")
    print(f"Check against route_risk.csv: largest difference {worst:.4%}")


if __name__ == "__main__":
    main()
