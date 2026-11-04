"""Step 4. Attach each located crash to the road segment it happened on (county version of attach_crashes.py).

Reads  data/crashes_geocoded.csv, data/segments.csv, data/reporting_check.csv
Writes data/crashes_on_segments.csv   one row per attached crash, with its segment_id and use (complete town-year)
       data/segment_towns.csv         the town of every segment (needed to leave out incomplete town-years)

Rules (as in the pilot):
  * the crash lies within 50 m of the segment, and
  * the crash's street or cross street is the segment's road: same name, or the same route number
    (NEW: route numbers are compared directly, so "ROUTE 9", "US 9" and the report's route number all match OSM's
    "US 9"; and the NJDOT road code (SRI) of a state route gives its number, e.g. 00000033__ = Route 33),
  * a crash with no street name at all is accepted only within 25 m,
  * on divided roads (one-way segments) the crash's direction of travel picks the right side.
NEW for the county:
  * on wide highways (motorway, trunk, primary) a crash matched by its route number may be up to 80 m away
    (6-lane roads with shoulders and coarse mileposts, e.g. NJ 35, US 9, the Parkway);
  * a crash on a state route may attach to an unnamed ramp (motorway/trunk link) of that interchange within 50 m.
A crash keeps the closest qualifying segment. Original coordinates flagged as suspect in step 2 are not used.
"""
import math
import pathlib
import re
import time

import numpy as np
import pandas as pd
import shapely
from pyproj import Transformer
from shapely import STRtree, wkt
from shapely.geometry import Point

HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / "data"
MAX_DIST_M = 50
WIDE_ROAD_DIST_M = 80   # big highways are wide and their mileposts coarse: a route-number match may be up to 80 m away
NO_NAME_DIST_M = 25
WIDE_ROADS = {"motorway", "trunk", "primary", "motorway_link", "trunk_link", "primary_link"}
TEST_YEAR = 2025
TO_METERS = Transformer.from_crs(4326, 32618, always_xy=True)

ABBREV = {"ave": "avenue", "av": "avenue", "rd": "road", "st": "street", "blvd": "boulevard", "dr": "drive",
          "pl": "place", "ln": "lane", "hwy": "highway", "ct": "court", "ter": "terrace", "pkwy": "parkway",
          "tpke": "turnpike", "cir": "circle", "hwy.": "highway", "mt": "mount"}
ROAD_WORDS = {"avenue", "street", "road", "boulevard", "drive", "place", "lane", "court", "terrace", "parkway",
              "highway", "way", "north", "south", "east", "west", "n", "s", "e", "w", "circle", "turnpike"}
DIRECTIONS = {"N": 0, "E": 90, "S": 180, "W": 270}
ORDINALS = {"first": "1st", "second": "2nd", "third": "3rd", "fourth": "4th", "fifth": "5th", "sixth": "6th",
            "seventh": "7th", "eighth": "8th", "ninth": "9th", "tenth": "10th"}
PARKWAY = 444          # NJDOT's route number for the Garden State Parkway


def names_of(text):
    """Comparable name sets: 'NJ 35 / NEPTUNE BLVD' -> [{'nj', '35'}, {'neptune'}];
    'MONMOUTH COUNTY 15' and 'CR 15' both -> {'cr', '15'}."""
    out = []
    if not isinstance(text, str):
        return out
    for part in re.split(r"[/;()]", text.upper()):
        part = re.sub(r"MONMOUTH COUNTY|COUNTY ROUTE|COUNTY RD|\bCO RD\b|\bCR\b", " CR ", part)
        part = re.sub(r"\b(STATE ROUTE|STATE HIGHWAY|ROUTE|RT|RTE|SR)\b", " NJ ", part)
        words = [ORDINALS.get(w, ABBREV.get(w, w)) for w in re.sub(r"[^a-z0-9 ]", " ", part.lower()).split()]
        core = {w for w in words if w not in ROAD_WORDS}
        if core:
            out.append(core)
    return out


def route_numbers(text):
    """Route numbers named in a text, as (level, number): level 'state' for NJ/US/I routes and the Parkway,
    'county' for county routes. 'ROUTE 9' and 'US 9' are both ('state', 9)."""
    out = set()
    if not isinstance(text, str):
        return out
    t = text.upper()
    if "GARDEN STATE" in t or re.search(r"\bGSP\b|\bG S P\b|\bPKWY\b|\bPARKWAY\b", t) and "GARDEN" in t:
        out.add(("state", str(PARKWAY)))
    num = r"[ -]*(\d{1,3})(?: ?([A-E]))?\b"                # a letter suffix is part of the number: CR 13A
    for m in re.finditer(r"\b(US|U S|NJ|N J|SR|STATE ROUTE|STATE HIGHWAY|STATE HWY|ROUTE|RTE|RT|I|INTERSTATE|HIGHWAY|HWY)" + num, t):
        n = int(m.group(1 + 1))
        out.add(("county" if n >= 500 else "state", f"{n}{m.group(3) or ''}"))   # "Route 537" is a county route
    for m in re.finditer(r"\b(CR|CO RD|COUNTY ROAD|COUNTY ROUTE|COUNTY RD|MONMOUTH COUNTY|C R)" + num, t):
        out.add(("county", f"{int(m.group(2))}{m.group(3) or ''}"))
    return out


def sri_route(sri):
    """NJDOT road codes: '00000033__' is State Route 33, '00000444__' the Parkway, '00000195__' I-195."""
    m = re.match(r"^000000(\d{2,3})", sri.strip()) if isinstance(sri, str) else None   # '00000033B_' = 33 Business
    return {("state", str(int(m.group(1))))} if m else set()


def same_road(crash_names, segment_names):
    return any(a <= b or b <= a for a in crash_names for b in segment_names)


def angle_diff(a, b):
    return abs((a - b + 180) % 360 - 180)


def main():
    t0 = time.time()
    seg = pd.read_csv(DATA / "segments.csv", keep_default_na=False)
    crashes = pd.read_csv(DATA / "crashes_geocoded.csv", low_memory=False)
    gaps = pd.read_csv(DATA / "reporting_check.csv")
    excluded = set(zip(gaps["Municipality"], gaps["year"]))

    project = lambda g: shapely.transform(g, lambda xy: np.column_stack(TO_METERS.transform(xy[:, 0], xy[:, 1])))
    seg_geoms = [project(wkt.loads(w)) for w in seg["wkt"]]
    seg_text = [f"{n} / {r}" for n, r in zip(seg["road_name"], seg["ref"])]
    seg_names = [names_of(t) for t in seg_text]
    seg_routes = [route_numbers(r) | route_numbers(n) for n, r in zip(seg["road_name"], seg["ref"])]
    seg_oneway = seg["oneway"].astype(str).str.lower().eq("true").to_numpy()
    seg_bearing = seg["bearing"].to_numpy()
    seg_wide = seg["highway"].isin(WIDE_ROADS).to_numpy()
    seg_ramp = (seg["highway"].str.endswith("_link") & seg["road_name"].eq("")).to_numpy()
    tree = STRtree(seg_geoms)

    located = crashes["geo_method"].ne("none") & ~crashes["coord_suspect"].astype(bool)
    pool = crashes[located].reset_index(drop=True)
    xs, ys = TO_METERS.transform(pool["longitude"].to_numpy(), pool["latitude"].to_numpy())
    points = shapely.points(xs, ys)
    crash_idx, seg_idx = tree.query(points, predicate="dwithin", distance=WIDE_ROAD_DIST_M)
    dist = shapely.distance(points[crash_idx], np.asarray(seg_geoms, dtype=object)[seg_idx])
    print(f"{located.sum():,} located crashes (suspect coordinates left out); "
          f"{len(set(crash_idx)):,} within {MAX_DIST_M} m of a segment; {len(crash_idx):,} crash-segment pairs ({time.time() - t0:.0f}s)")

    streets = pool["streetname"].map(names_of).tolist()
    crosses = pool["intersectstreetname"].map(names_of).tolist()
    street_routes = [route_numbers(s) | route_numbers(f"ROUTE {r}" if pd.notna(r) and str(r).strip() not in ("", "0") else "")
                     | sri_route(sri) for s, r, sri in zip(pool["streetname"], pool["routenumber"], pool["streetsri"])]
    cross_routes = pool["intersectstreetname"].map(route_numbers).tolist()
    heading = pool["roadwaydirection"].map(DIRECTIONS).to_numpy(dtype=float)

    best = {}
    for ci, si, d in zip(crash_idx, seg_idx, dist):
        route_match = bool(street_routes[ci] & seg_routes[si])
        if d > MAX_DIST_M and not (route_match and seg_wide[si]):
            continue
        if streets[ci] and same_road(streets[ci], seg_names[si]) or route_match:
            reason = "street"
        elif seg_ramp[si] and any(lvl == "state" for lvl, _ in street_routes[ci]):
            reason = "ramp of its highway"
        elif crosses[ci] and same_road(crosses[ci], seg_names[si]) or (cross_routes[ci] & seg_routes[si]):
            reason = "cross street"
        elif not streets[ci] and not street_routes[ci] and d <= NO_NAME_DIST_M:
            reason = "no name, very close"
        else:
            continue
        score = d + (10 if reason in ("cross street", "ramp of its highway") else 0)
        if seg_oneway[si] and not math.isnan(heading[ci]) and angle_diff(heading[ci], seg_bearing[si]) > 90:
            score += 30
        if ci not in best or score < best[ci][0]:
            best[ci] = (score, si, d, reason)

    order = sorted(best)
    picked = pool.iloc[order].copy()
    picked["segment_id"] = seg["segment_id"].to_numpy()[[best[c][1] for c in order]]
    picked["distance_m"] = [round(best[c][2], 1) for c in order]
    picked["matched_by"] = [best[c][3] for c in order]
    picked["town"] = picked["Municipality"]
    picked["use"] = [(m, y) not in excluded for m, y in zip(picked["Municipality"], picked["year"])]
    picked.to_csv(DATA / "crashes_on_segments.csv", index=False)

    near = len(set(crash_idx))
    print(f"Attached: {len(picked):,} of {located.sum():,} located crashes ({len(picked) / located.sum():.1%}); "
          f"{near - len(picked):,} were near segments of other streets only")
    print("Attached by:", picked["matched_by"].value_counts().to_dict())
    print("Attached share by road system:", (pool.assign(att=pool.index.isin(order)).groupby("road_system")["att"].mean()
                                              .round(3).to_dict()))
    print(f"In complete town-years: {picked['use'].sum():,} | per year:",
          picked[picked["use"]].groupby("year").size().to_dict())

    # Which nearby crash streets did not match any segment name? (to spot naming differences)
    not_att = sorted(set(crash_idx) - set(best))
    sample = pool.iloc[not_att]["streetname"].fillna("(no name)").str.upper().str.strip().value_counts().head(12)
    print("\nMost common street names of nearby crashes that were NOT attached:")
    print(sample.to_string())

    # ---- each segment's town: the most common town of its crashes; else the nearest segment's town ----
    town = picked.groupby("segment_id")["Municipality"].agg(lambda t: t.mode().iloc[0])
    mids = shapely.line_interpolate_point(np.asarray(seg_geoms, dtype=object), 0.5, normalized=True)
    mx, my = shapely.get_x(mids), shapely.get_y(mids)
    has = seg["segment_id"].isin(town.index).to_numpy()
    from scipy.spatial import cKDTree
    kd = cKDTree(np.column_stack([mx[has], my[has]]))
    _, nearest = kd.query(np.column_stack([mx[~has], my[~has]]))
    towns = pd.Series(index=seg["segment_id"], dtype=object)
    towns[has] = seg["segment_id"][has].map(town).to_numpy()
    towns[~has] = seg["segment_id"][has].map(town).to_numpy()[nearest]
    towns.rename("town").to_frame().to_csv(DATA / "segment_towns.csv")
    print(f"\nSegment towns: {has.sum():,} from their own crashes, {(~has).sum():,} from the nearest segment")
    print(f"Segments with at least one crash 2019-2025: {has.mean():.1%} ({time.time() - t0:.0f}s)")


if __name__ == "__main__":
    main()
