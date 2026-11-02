"""Attach each located crash to the road segment it happened on.

Reads, from this folder:
    crashes_geocoded.csv   (made by geocode_crashes.py)
    segments.csv           (made by build_routes.py)
    route_segments.csv     (made by build_routes.py)
Writes:
    crashes_on_segments.csv   one row per attached crash, with its segment_id

Rules for attaching a crash to a segment:
    * it must lie within MAX_DIST_M of the segment, and
    * its street (or cross street) must match the segment's road name or route number.
      This keeps out crashes on a parallel or side street that just happen to be nearby, while keeping
      intersection crashes (a crash on Cedar Ave at Norwood Ave also counts for the Norwood Ave segment).
    * crashes with no street name at all are only accepted within NO_NAME_DIST_M.
On divided roads (one-way segments), the crash's direction of travel picks the right side.

Then it prints a first look at the training years only (2025 is the test year, so it stays unseen).
"""
import math
import pathlib
import re

import numpy as np
import pandas as pd
from pyproj import Transformer
import shapely
from shapely import STRtree, wkt
from shapely.geometry import Point

HERE = pathlib.Path(__file__).resolve().parent
MAX_DIST_M = 50
NO_NAME_DIST_M = 25
USE_SUSPECT_COORDS = False     # leave out the original coordinates that disagree with their road neighbors
TEST_YEAR = 2025

# Town-years with clear reporting gaps (see the crash summary). They are kept in the output file but
# marked use=False, so they are left out of training. Delete a line to keep that town-year.
EXCLUDE = {
    "West Long Branch": [2021, 2022, 2023],
    "Eatontown": [2023],
    "Allenhurst": [2023, 2024, 2025],
    "Asbury Park": [2025],
    "Long Branch": [2019, 2020, 2021, 2022, 2023],   # reporting level jumped in 2024 (recommended)
}

TO_METERS = Transformer.from_crs(4326, 32618, always_xy=True)
ABBREV = {"ave": "avenue", "av": "avenue", "rd": "road", "st": "street", "blvd": "boulevard", "dr": "drive",
          "pl": "place", "ln": "lane", "hwy": "highway", "ct": "court", "ter": "terrace", "pkwy": "parkway"}
ROAD_WORDS = {"avenue", "street", "road", "boulevard", "drive", "place", "lane", "court", "terrace",
              "parkway", "highway", "way", "north", "south", "east", "west", "n", "s", "e", "w"}
DIRECTIONS = {"N": 0, "E": 90, "S": 180, "W": 270}
ORDINALS = {"first": "1st", "second": "2nd", "third": "3rd", "fourth": "4th", "fifth": "5th", "sixth": "6th",
            "seventh": "7th", "eighth": "8th", "ninth": "9th", "tenth": "10th"}

# Crash street names that are another name for a route road. Add pairs here if the "NOT attached" list
# below shows a route road under a different name, e.g. "MONMOUTH COUNTY 31": "LARCHWOOD AVE".
ALIASES = {}


def names_of(text):
    """Comparable name sets: 'NJ 35 / NEPTUNE BLVD' -> [{'nj', '35'}, {'neptune'}];
    'MONMOUTH COUNTY 15' and 'CR 15' both -> {'cr', '15'}."""
    out = []
    if not isinstance(text, str):
        return out
    text = text.upper()
    for alias, real in ALIASES.items():
        if alias.upper() in text:
            text += f" / {real.upper()}"
    for part in re.split(r"[/;()]", text):
        part = re.sub(r"MONMOUTH COUNTY|COUNTY ROUTE|COUNTY RD|\bCO RD\b|\bCR\b", " CR ", part)
        part = re.sub(r"\b(STATE ROUTE|STATE HIGHWAY|ROUTE|RT|RTE|SR)\b", " NJ ", part)
        words = [ORDINALS.get(w, ABBREV.get(w, w)) for w in re.sub(r"[^a-z0-9 ]", " ", part.lower()).split()]
        core = {w for w in words if w not in ROAD_WORDS}
        if core:
            out.append(core)
    return out


def same_road(crash_names, segment_names):
    """True if any crash name and any segment name share their core words (one contains the other)."""
    return any(a <= b or b <= a for a in crash_names for b in segment_names)


def angle_diff(a, b):
    return abs((a - b + 180) % 360 - 180)


def town_of(municipality):
    return str(municipality).split(",")[0].replace(" Borough", "").replace(" City", "").replace(" Township", "")


def main():
    seg = pd.read_csv(HERE / "segments.csv")
    links = pd.read_csv(HERE / "route_segments.csv")
    crashes = pd.read_csv(HERE / "crashes_geocoded.csv", low_memory=False)

    project = lambda g: shapely.transform(g, lambda xy: np.column_stack(TO_METERS.transform(xy[:, 0], xy[:, 1])))
    seg_geoms = [project(wkt.loads(w)) for w in seg["wkt"]]
    seg_names = [names_of(f"{n or ''} / {r or ''}") for n, r in zip(seg["road_name"].fillna(""), seg["ref"].fillna(""))]
    seg_oneway = seg["oneway"].astype(str).str.lower().eq("true").to_numpy()
    tree = STRtree(seg_geoms)

    located = crashes["geo_method"].ne("none")
    if not USE_SUSPECT_COORDS and "coord_suspect" in crashes:
        located &= ~crashes["coord_suspect"].astype(bool)
    pool = crashes[located].copy()
    xs, ys = TO_METERS.transform(pool["longitude"].to_numpy(), pool["latitude"].to_numpy())
    points = [Point(x, y) for x, y in zip(xs, ys)]

    # Candidate segments within MAX_DIST_M of each crash
    crash_idx, seg_idx = tree.query(points, predicate="dwithin", distance=MAX_DIST_M)
    best = {}                                      # crash position -> (score, segment index, distance, reason)
    streets = pool["streetname"].map(names_of).tolist()
    crosses = pool["intersectstreetname"].map(names_of).tolist()
    heading = pool["roadwaydirection"].map(DIRECTIONS).tolist()
    for ci, si in zip(crash_idx, seg_idx):
        d = points[ci].distance(seg_geoms[si])
        if same_road(streets[ci], seg_names[si]):
            reason = "street"
        elif same_road(crosses[ci], seg_names[si]):
            reason = "cross street"
        elif not streets[ci] and d <= NO_NAME_DIST_M:
            reason = "no name, very close"
        else:
            continue
        score = d + (10 if reason == "cross street" else 0)
        if seg_oneway[si] and not math.isnan(heading[ci]) and angle_diff(heading[ci], seg["bearing"].iloc[si]) > 90:
            score += 30                            # wrong side of a divided road
        if ci not in best or score < best[ci][0]:
            best[ci] = (score, si, d, reason)

    rows = sorted(best.items())
    picked = pool.iloc[[ci for ci, _ in rows]].copy()
    picked["segment_id"] = [seg["segment_id"].iloc[v[1]] for _, v in rows]
    picked["distance_m"] = [round(v[2], 1) for _, v in rows]
    picked["matched_by"] = [v[3] for _, v in rows]
    picked["town"] = picked["Municipality"].map(town_of)
    picked["use"] = [y not in EXCLUDE.get(t, []) for t, y in zip(picked["town"], picked["year"])]
    picked.to_csv(HERE / "crashes_on_segments.csv", index=False)

    near = len(set(crash_idx))
    print(f"{located.sum()} located crashes; {near} lie within {MAX_DIST_M} m of a route segment; "
          f"{len(picked)} attached ({near - len(picked)} were on other nearby streets)")
    print("Attached by:", picked["matched_by"].value_counts().to_dict())
    nearest = {}
    for ci, si in zip(crash_idx, seg_idx):
        d = points[ci].distance(seg_geoms[si])
        if ci not in best and (ci not in nearest or d < nearest[ci][0]):
            nearest[ci] = (d, si)
    if nearest:
        pairs = pd.Series([f"{str(pool['streetname'].iloc[ci]).upper().strip()}  (next to "
                           f"{seg['road_name'].fillna(seg['ref']).fillna('unnamed road').iloc[si]})"
                           for ci, (_, si) in nearest.items()]).value_counts().head(10)
        print("Nearby crashes NOT attached, by their street and the route road they were next to.")
        print("If a street is really that route road under another name, add it to ALIASES:")
        print(pairs.to_string())
    print(f"Left out as incomplete town-years: {(~picked['use']).sum()}")
    print("\nAttached crashes by year (all, before exclusions):")
    print(picked.groupby(["town", "year"]).size().unstack("year", fill_value=0).to_string())

    # First look, training years only and complete town-years only. Not yet adjusted for traffic volume.
    train = picked[picked["use"] & (picked["year"] < TEST_YEAR)]
    per_seg = train.groupby("segment_id").agg(
        crashes=("id_cr", "size"), injury=("kabco", lambda k: k.isin(["C", "B", "A", "K"]).sum()),
        dark=("light", lambda s: s.isin(["dark_lit", "dark_unlit"]).sum()),
        wet=("surface", lambda s: (s == "wet").sum()), alcohol=("alcohol", "sum"))
    seg_table = seg.set_index("segment_id")[["road_name", "ref", "length_m"]].join(per_seg)
    seg_table[per_seg.columns] = seg_table[per_seg.columns].fillna(0).astype(int)
    print(f"\nTraining crashes on route segments (2019-{TEST_YEAR - 1}, complete town-years): {len(train)}")
    print(f"Segments with no training crashes: {(seg_table['crashes'] == 0).sum()} of {len(seg_table)}")

    top = seg_table.sort_values("crashes", ascending=False).head(10)
    print("\nTop 10 segments by crashes (training years):")
    print(top[["road_name", "ref", "length_m", "crashes", "injury", "dark", "wet", "alcohol"]].to_string())

    route = links.merge(seg_table, left_on="segment_id", right_index=True)
    per_route = route.groupby(["route", "trip"]).agg(km=("length_m", lambda m: m.sum() / 1000),
                                                    crashes=("crashes", "sum"), injury=("injury", "sum"),
                                                    alcohol=("alcohol", "sum"))
    per_route["crashes_per_km"] = per_route["crashes"] / per_route["km"]
    print("\nFirst look per route (crashes on its segments, training years, NOT yet adjusted for traffic):")
    print(per_route.round(1).to_string())

    # Severity and conditions of the crashes on each route's segments (a crash on a shared segment
    # counts for every route that drives over that segment)
    on_route = links[["route", "segment_id"]].merge(train, on="segment_id")
    sev = pd.crosstab(on_route["route"], on_route["kabco"]).reindex(columns=["O", "C", "B", "A", "K"], fill_value=0)
    sev.columns = ["O no injury", "C possible", "B minor", "A serious", "K fatal"]
    print("\nSeverity per route (injury scale, training years):")
    print(sev.to_string())

    late = lambda h: ((h >= 22) | (h < 4)).sum()
    count = lambda col, value: (col, lambda s: (s == value).sum())
    cond = on_route.groupby("route").agg(
        daylight=count("light", "daylight"), dawn_dusk=count("light", "dawn_dusk"),
        dark_lit=count("light", "dark_lit"), dark_unlit=count("light", "dark_unlit"),
        rain=count("weather", "rain"), snow=count("weather", "snow"), fog=count("weather", "fog"),
        wet_road=count("surface", "wet"), late_night=("hour", late), weekend=("weekend", "sum"),
        alcohol=("alcohol", "sum"))
    print("\nConditions per route (counts; late_night = 10 pm-4 am):")
    print(cond.astype(int).to_string())

    shares = {"dark (lit)": (train["light"] == "dark_lit").mean(), "dark (unlit)": (train["light"] == "dark_unlit").mean(),
              "rain": (train["weather"] == "rain").mean(), "wet road": (train["surface"] == "wet").mean(),
              "injury": train["kabco"].isin(["C", "B", "A", "K"]).mean(), "alcohol": train["alcohol"].mean()}
    print("\nShare of all training crashes on route segments:",
          ", ".join(f"{k} {v:.0%}" for k, v in shares.items()))


if __name__ == "__main__":
    main()
