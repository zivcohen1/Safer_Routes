"""Step 3. The Monmouth County road network from OpenStreetMap: every drivable street cut into ~200 m segments.

Reads  Raw/new-jersey-road-map.pbf   (the Geofabrik New Jersey extract of OpenStreetMap)
Writes data/county_boundary.wkt      (Monmouth County's outline, from OpenStreetMap)
       data/segments.csv             one row per segment (columns described in WORKLOG.md)

How the segments are made (the same idea as the pilot's build_routes.py, now for every street):
  1. Drivable streets: the road types a navigation app routes a car on (the osmnx "drive" filter): motorways down to
     residential streets and living streets. Not service roads (driveways, parking aisles) and not private roads.
  2. Sections: each street is split where it meets another street. A two-way street is ONE section for both
     directions; each side of a divided road is its own section (it is its own one-way street in OpenStreetMap).
  3. Chains: a section continues into the next section of the same road (same name or route number, same road type)
     through an intersection, like in the pilot, where a segment of Cedar Ave could span side-street intersections.
  4. Each chain is cut into equal pieces close to 200 m. A block shorter than that is one segment.
Only pieces whose middle lies inside Monmouth County are kept.
"""
import math
import pathlib
import time
from collections import defaultdict

import numpy as np
import osmium
import pandas as pd
import shapely
from pyproj import Transformer
from shapely import wkb
from shapely.geometry import LineString, Point
from shapely.ops import substring

HERE = pathlib.Path(__file__).resolve().parent
PBF = HERE / "Raw" / "new-jersey-road-map.pbf"
OUT = HERE / "data" / "segments.csv"
BOUNDARY = HERE / "data" / "county_boundary.wkt"
SEGMENT_M = 200
COUNTY = "Monmouth County"
TO_M = Transformer.from_crs(4326, 32618, always_xy=True)       # UTM zone 18N, meters
TO_LL = Transformer.from_crs(32618, 4326, always_xy=True)

# The osmnx "drive" network: road types a car is routed on
DRIVE = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link",
         "tertiary", "tertiary_link", "unclassified", "residential", "living_street", "road"}
NO_CARS = {"no", "private"}


def county_boundary():
    fp = osmium.FileProcessor(str(PBF)).with_areas(osmium.filter.TagFilter(("boundary", "administrative"))) \
        .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
    factory = osmium.geom.WKBFactory()
    for a in fp:
        if a.tags.get("admin_level") == "6" and a.tags.get("name") == COUNTY:
            return wkb.loads(factory.create_multipolygon(a), hex=True)
    raise SystemExit(f"{COUNTY} not found in {PBF}")


def read_streets(bbox):
    """Drivable ways with at least one node in the box, as (tags, [(node_id, lon, lat), ...]); traffic signals."""
    lon0, lat0, lon1, lat1 = bbox
    inside = lambda lon, lat: lon0 <= lon <= lon1 and lat0 <= lat <= lat1
    ways, signals = [], []
    fp = osmium.FileProcessor(str(PBF)).with_locations().with_filter(osmium.filter.KeyFilter("highway"))
    for obj in fp:
        if obj.is_node():
            if obj.tags.get("highway") == "traffic_signals" and obj.location.valid() and inside(obj.location.lon, obj.location.lat):
                signals.append((obj.location.lon, obj.location.lat))
            continue
        if not obj.is_way():
            continue
        t = obj.tags
        if t.get("highway") not in DRIVE or t.get("area") == "yes":
            continue
        if t.get("access") in NO_CARS or t.get("motor_vehicle") in NO_CARS or t.get("motorcar") in NO_CARS:
            continue
        pts = [(n.ref, n.location.lon, n.location.lat) for n in obj.nodes if n.location.valid()]
        if len(pts) < 2 or not any(inside(lon, lat) for _, lon, lat in pts):
            continue
        tags = {k: t.get(k) for k in ("highway", "name", "ref", "oneway", "junction", "lanes", "maxspeed")}
        ways.append((obj.id, tags, pts))
    return ways, signals


def direction_of(tags):
    """+1 one-way as drawn, -1 one-way against the drawing, 0 two-way."""
    ow = (tags.get("oneway") or "").lower()
    if ow in ("yes", "true", "1"):
        return 1
    if ow in ("-1", "reverse"):
        return -1
    if tags.get("junction") in ("roundabout", "circular") or tags.get("highway") == "motorway":
        return 1 if ow not in ("no", "false", "0") else 0
    return 0


def label_of(tags):
    name = (tags.get("name") or "").strip().lower()
    ref = (tags.get("ref") or "").strip().lower()
    group = (tags.get("highway") or "").replace("_link", "")
    return (name or ref, group) if (name or ref) else None


def main():
    t0 = time.time()
    county = county_boundary()
    BOUNDARY.write_text(county.wkt)
    lon0, lat0, lon1, lat1 = county.bounds
    bbox = (lon0 - 0.01, lat0 - 0.01, lon1 + 0.01, lat1 + 0.01)
    print(f"{COUNTY}: boundary read ({time.time() - t0:.0f}s), box {np.round(county.bounds, 3).tolist()}")

    ways, signals = read_streets(bbox)
    print(f"Drivable streets in the box: {len(ways):,} ways, {len(signals):,} traffic signals ({time.time() - t0:.0f}s)")

    # ---- 1. sections: split ways at nodes shared with other ways (intersections) ----
    use = defaultdict(int)
    for _, _, pts in ways:
        for i, (nid, _, _) in enumerate(pts):
            use[nid] += 2 if i in (0, len(pts) - 1) else 1     # ends always split
    sections = []          # dict(a, b, pts, tags, dir)
    for wid, tags, pts in ways:
        d = direction_of(tags)
        if d == -1:
            pts, d = pts[::-1], 1
        start = 0
        for i in range(1, len(pts)):
            if use[pts[i][0]] >= 2 or i == len(pts) - 1:
                piece = pts[start:i + 1]
                if len(piece) >= 2:
                    sections.append({"a": piece[0][0], "b": piece[-1][0], "pts": [(lon, lat) for _, lon, lat in piece],
                                     "tags": tags, "dir": d, "way": wid})
                start = i
    at_node = defaultdict(list)
    for k, s in enumerate(sections):
        at_node[s["a"]].append(k)
        at_node[s["b"]].append(k)
    junction_degree = {n: len(v) for n, v in at_node.items()}
    print(f"Sections between intersections: {len(sections):,}")

    # ---- 2. chains: continue through a node into the single next section of the same road ----
    labels = [label_of(s["tags"]) for s in sections]

    def next_section(k, node):
        s = sections[k]
        if labels[k] is None:
            return None
        cands = [j for j in at_node[node] if j != k and labels[j] == labels[k] and sections[j]["dir"] == s["dir"]]
        if len(cands) != 1:
            return None
        j = cands[0]
        if s["dir"] == 1 and sections[j]["a"] != node:         # one-way: traffic must flow on
            return None
        return j

    used = np.zeros(len(sections), dtype=bool)
    chains = []
    for k in range(len(sections)):
        if used[k]:
            continue
        used[k] = True
        chain = [(k, True)]                                    # (section, forward)
        # grow forward from the end node
        node = sections[k]["b"]
        while True:
            j = next_section(chain[-1][0], node)
            if j is None or used[j]:
                break
            fwd = sections[j]["a"] == node
            chain.append((j, fwd))
            used[j] = True
            node = sections[j]["b"] if fwd else sections[j]["a"]
        # grow backward from the start node (only for two-way streets; a one-way chain starts where flow starts)
        node = sections[k]["a"]
        while sections[k]["dir"] == 0:
            first = chain[0][0]
            j = next_section(first, node)
            if j is None or used[j]:
                break
            fwd = sections[j]["b"] == node
            chain.insert(0, (j, fwd))
            used[j] = True
            node = sections[j]["a"] if fwd else sections[j]["b"]
        chains.append(chain)
    print(f"Chains (same road through intersections): {len(chains):,}")

    # ---- 3. cut chains into ~200 m pieces; features per piece ----
    sig_x, sig_y = TO_M.transform(np.array([s[0] for s in signals]), np.array([s[1] for s in signals]))
    sig_tree = shapely.STRtree([Point(x, y) for x, y in zip(sig_x, sig_y)]) if signals else None
    county_m = shapely.transform(county, lambda xy: np.column_stack(TO_M.transform(xy[:, 0], xy[:, 1])))
    county_m = shapely.prepared.prep(county_m.buffer(30))
    rows = []
    for ci, chain in enumerate(chains):
        coords, nodes_along = [], []
        for k, fwd in chain:
            s = sections[k]
            pts = s["pts"] if fwd else s["pts"][::-1]
            end_node = s["b"] if fwd else s["a"]
            coords.extend(pts if not coords else pts[1:])
            nodes_along.append((len(coords) - 1, end_node))
        xs, ys = TO_M.transform(np.array([p[0] for p in coords]), np.array([p[1] for p in coords]))
        line = LineString(np.column_stack([xs, ys]))
        L = line.length
        if L < 1:
            continue
        # distance along the chain of each intersection (nodes where 3+ sections meet)
        cum = np.concatenate([[0], np.cumsum(np.hypot(np.diff(xs), np.diff(ys)))])
        start_node = sections[chain[0][0]]["a"] if chain[0][1] else sections[chain[0][0]]["b"]
        inter_at = [0.0] if junction_degree.get(start_node, 0) >= 3 else []
        inter_at += [cum[i] for i, n in nodes_along if junction_degree.get(n, 0) >= 3]
        n_pieces = max(1, round(L / SEGMENT_M))
        step = L / n_pieces
        tags = sections[chain[0][0]]["tags"]
        for p in range(n_pieces):
            a, b = p * step, (p + 1) * step
            piece = substring(line, a, b) if n_pieces > 1 else line
            mid = piece.interpolate(0.5, normalized=True)
            if not county_m.contains(mid):
                continue
            px, py = np.asarray(piece.coords).T
            lon, lat = TO_LL.transform(px, py)
            dx, dy = px[-1] - px[0], py[-1] - py[0]
            straight = math.hypot(dx, dy)
            n_sig = len(sig_tree.query(piece, predicate="dwithin", distance=15)) if sig_tree is not None else 0
            rows.append({
                "segment_id": f"S{ci:06d}-{p}", "chain": ci, "road_name": tags.get("name") or "", "ref": tags.get("ref") or "",
                "highway": tags.get("highway"), "lanes": tags.get("lanes") or "", "maxspeed": tags.get("maxspeed") or "",
                "oneway": sections[chain[0][0]]["dir"] == 1, "length_m": round(piece.length, 1),
                "bearing": round((math.degrees(math.atan2(dx, dy)) + 360) % 360, 1),
                "intersections": sum(1 for d in inter_at if a - 1e-6 <= d < b - 1e-6),
                "signals": n_sig, "curviness": round(piece.length / straight, 3) if straight > 1 else 1.0,
                "wkt": LineString(np.column_stack([np.round(lon, 6), np.round(lat, 6)])).wkt,
            })
    seg = pd.DataFrame(rows)
    seg.to_csv(OUT, index=False)
    print(f"\nSegments: {len(seg):,} | {seg['length_m'].sum() / 1000:,.0f} km of road | median length {seg['length_m'].median():.0f} m"
          f" | {seg['oneway'].mean():.0%} one-way ({time.time() - t0:.0f}s)")
    by = seg.groupby("highway").agg(segments=("segment_id", "size"), km=("length_m", lambda m: m.sum() / 1000))
    print(by.sort_values("km", ascending=False).round(0).astype(int).to_string())
    print(f"With a name or route number: {(seg['road_name'].ne('') | seg['ref'].ne('')).mean():.1%}")
    print(f"-> {OUT}")


if __name__ == "__main__":
    main()
