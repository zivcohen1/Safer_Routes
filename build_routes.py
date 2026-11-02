"""Build the 16 study routes from OpenStreetMap and cut them into ~200 m segments.

One-time setup:   pip install osmnx folium
Then fill in PLACES below (4 coordinates) and run:   python build_routes.py

How a route follows "your" roads: the fastest path (by travel time, like Google) is computed with the
roads you named for that option made cheaper, so the route prefers them, the way the Google option did.
One-way streets are respected, so return trips can differ from the way there.

Outputs (in this folder):
    segments.csv        one row per unique road piece (~200 m or one block), with OpenStreetMap road features
    route_segments.csv  which pieces each route drives over, in order
    routes.geojson      the 16 route lines (drag into geojson.io to view)
    routes_map.html     interactive map of all routes (open in a browser; needs folium)
"""
import ast
import json
import math
import pathlib
import re

import networkx as nx
import numpy as np
import pandas as pd
from pyproj import Transformer
from shapely.geometry import LineString
from shapely.ops import substring

HERE = pathlib.Path(__file__).resolve().parent

# 1) Start and end points as (latitude, longitude).
#    In Google Maps, right-click the exact spot; the first line of the menu shows the coordinates.
#    Click it to copy, then paste here, e.g. "CAMPUS": (40.27950, -74.00590),
PLACES = {
"CAMPUS": (40.27837614200231, -74.00777417012651),       # Bey Hall parking lot, Monmouth University
    "BLUFFS": (40.28522365046265, -73.98316617739682),       # The Bluffs
    "TARGET": (40.28995389977485, -74.04752638534741),       # Target
    "JOHNNY_MACS": (40.21625850818661, -74.01330755160342),  # Johnny Mac's
}

# 2) The 16 route options. For each one:
#    prefer   roads the option uses (made cheaper, so the route follows them)
#    avoid    roads the option does NOT use (made 4x more expensive)
#    discount how strongly to follow "prefer" (default 0.5; lower = stronger, e.g. 0.3)
#    via      optional extra points the route must pass, as [(lat, lon), ...]. Use this when an
#             option still comes out wrong: right-click a spot on the right road in Google Maps.
B, M, T, J = "The Bluffs", "Monmouth", "Target", "Johnny Mac's"
ROUTES = {
    "T1A": dict(trip=f"{M} -> {B}", start="CAMPUS", end="BLUFFS", prefer=["Cedar Ave"]),
    "T1B": dict(trip=f"{M} -> {B}", start="CAMPUS", end="BLUFFS", prefer=["Ocean Ave", "Park Ave"],
                avoid=["Cedar Ave"], discount=0.3),
    "T2A": dict(trip=f"{B} -> {M}", start="BLUFFS", end="CAMPUS", prefer=["Cedar Ave"], avoid=["Ocean Blvd"]),
    "T2B": dict(trip=f"{B} -> {M}", start="BLUFFS", end="CAMPUS", prefer=["Cedar Ave", "Ocean Blvd"]),
    "T2C": dict(trip=f"{B} -> {M}", start="BLUFFS", end="CAMPUS", prefer=["Larchwood Ave", "Cedar Ave"],
                avoid=["Estate Rd"], discount=0.3),      # enter campus from Larchwood, not Estate Rd
    "T3A": dict(trip=f"{M} -> {T}", start="CAMPUS", end="TARGET", prefer=["Parker Rd"], avoid=["Monmouth Rd"]),
    "T3B": dict(trip=f"{M} -> {T}", start="CAMPUS", end="TARGET", prefer=["Parker Rd", "Monmouth Rd"]),
    "T3C": dict(trip=f"{M} -> {T}", start="CAMPUS", end="TARGET", prefer=["Wall St"]),
    "T4A": dict(trip=f"{T} -> {M}", start="TARGET", end="CAMPUS", prefer=["Monmouth Rd", "NJ 36"], discount=0.3),
    "T4B": dict(trip=f"{T} -> {M}", start="TARGET", end="CAMPUS", prefer=["Parker Rd"], avoid=["Monmouth Rd"]),
    "T4C": dict(trip=f"{T} -> {M}", start="TARGET", end="CAMPUS", prefer=["Wall St"]),
    "T5A": dict(trip=f"{M} -> {J}", start="CAMPUS", end="JOHNNY_MACS", prefer=["Norwood Ave"]),
    "T5B": dict(trip=f"{M} -> {J}", start="CAMPUS", end="JOHNNY_MACS", prefer=["Monmouth Rd"],
                avoid=["Grassmere Ave", "Bridlemere Ave", "Buttermere Ave"]),
    "T6A": dict(trip=f"{J} -> {M}", start="JOHNNY_MACS", end="CAMPUS", prefer=["Norwood Ave"]),
    "T6B": dict(trip=f"{J} -> {M}", start="JOHNNY_MACS", end="CAMPUS", prefer=["Norwood Ave", "Main St"],
                avoid=["Deal Lake Dr"], discount=0.3),
    "T6C": dict(trip=f"{J} -> {M}", start="JOHNNY_MACS", end="CAMPUS", prefer=["Monmouth Rd"],
                avoid=["Grassmere Ave", "Bridlemere Ave", "Buttermere Ave"]),
}

SEGMENT_M = 200       # target segment length
DISCOUNT = 0.5        # default: preferred roads cost half as much
AVOID = 4.0           # avoided roads cost 4x as much
SERVICE_PENALTY = 3.0  # campus roads, parking lots and driveways: usable to start or end a trip, but
                       # 3x as expensive, so routes don't cut through parking lots on the way
MARGIN_M = 2500       # extra road network around the trips (same as the run that worked, so it is cached)
TO_METERS = Transformer.from_crs(4326, 32618, always_xy=True)    # UTM zone 18N (New Jersey)
TO_LONLAT = Transformer.from_crs(32618, 4326, always_xy=True)

ABBREV = {"ave": "avenue", "av": "avenue", "rd": "road", "st": "street", "blvd": "boulevard",
          "dr": "drive", "pl": "place", "ln": "lane", "hwy": "highway", "rt": "route", "rte": "route"}


def norm(text):
    words = re.sub(r"[^a-z0-9 ]", " ", str(text).lower()).split()
    return " ".join(ABBREV.get(w, w) for w in words)


def as_list(value):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return []
    if isinstance(value, str) and value.startswith("["):    # lists come back as text from roads.graphml
        try:
            value = ast.literal_eval(value)
        except (ValueError, SyntaxError):
            pass
    return [str(v) for v in value] if isinstance(value, list) else [str(value)]


def road_labels(data):
    """All normalized names and route numbers of an edge, e.g. ['cedar avenue', 'cr 13']."""
    return [norm(v) for key in ("name", "ref") for v in as_list(data.get(key))]


def uses(data, prefs):
    return any(re.search(rf"\b{re.escape(p)}\b", label) for label in road_labels(data) for p in prefs)


def meters_between(a, b):
    (lat1, lon1), (lat2, lon2) = a, b
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6_371_000 * 2 * math.asin(math.sqrt(h))


GRAPH_FILE = HERE / "roads.graphml"   # saved copy of the road network; delete it if you change PLACES
SERVERS = ["https://overpass-api.de/api", "https://overpass.kumi.systems/api",
           "https://overpass.private.coffee/api"]


# Typical speeds (km/h) by road type, used where OpenStreetMap has no speed limit. Routing by travel
# time instead of distance makes routes prefer main roads, like Google's.
ROAD_SPEEDS = {"motorway": 100, "trunk": 80, "primary": 65, "secondary": 55, "tertiary": 50,
               "unclassified": 40, "residential": 35, "living_street": 15, "service": 20,
               "motorway_link": 60, "trunk_link": 50, "primary_link": 45, "secondary_link": 40,
               "tertiary_link": 35}


def add_travel_times(G):
    import osmnx as ox
    routing = getattr(ox, "routing", None)
    add_speeds = getattr(routing, "add_edge_speeds", None) or ox.add_edge_speeds
    add_times = getattr(routing, "add_edge_travel_times", None) or ox.add_edge_travel_times
    return add_times(add_speeds(G, hwy_speeds=ROAD_SPEEDS, fallback=40))


def load_graph():
    """Load the saved road network, or download it once from OpenStreetMap (with retries)."""
    import time
    import osmnx as ox
    if GRAPH_FILE.exists():
        print(f"Using the saved road network in {GRAPH_FILE.name}")
        return add_travel_times(ox.load_graphml(GRAPH_FILE))

    ox.settings.useful_tags_way = list(set(ox.settings.useful_tags_way) | {"lit"})
    ox.settings.requests_timeout = 300
    points = list(PLACES.values())
    center = (float(np.mean([p[0] for p in points])), float(np.mean([p[1] for p in points])))
    radius = max(meters_between(center, p) for p in points) + MARGIN_M
    print(f"Getting OpenStreetMap roads within {radius / 1000:.1f} km (a download can take a few minutes)...")

    for attempt, server in enumerate(SERVERS * 2):
        if hasattr(ox.settings, "overpass_url"):
            ox.settings.overpass_url = server
        else:                                   # older osmnx versions
            ox.settings.overpass_endpoint = server
        try:
            # "drive_service" also includes campus roads and parking lots, so trips can start at Bey Hall's lot
            G = add_travel_times(ox.graph_from_point(center, dist=radius, network_type="drive_service",
                                                     simplify=True))
            ox.save_graphml(G, GRAPH_FILE)
            print(f"Saved the road network to {GRAPH_FILE.name}, so later runs skip the download")
            return G
        except Exception as err:
            wait = 20 * (attempt + 1)
            print(f"  {server} is busy or failed ({type(err).__name__}); trying the next server in {wait} s...")
            time.sleep(wait)
    raise SystemExit("All OpenStreetMap servers are busy right now. Wait 10-15 minutes and run the script again.")


def nearest_node(G, lat, lon):
    ids = np.array(list(G.nodes))
    ys = np.array([G.nodes[n]["y"] for n in ids])
    xs = np.array([G.nodes[n]["x"] for n in ids])
    d = (ys - lat) ** 2 + ((xs - lon) * math.cos(math.radians(lat))) ** 2
    node = ids[int(np.argmin(d))]
    return node, meters_between((lat, lon), (G.nodes[node]["y"], G.nodes[node]["x"]))


def route_edges(G, path):
    """(u, v, edge data, projected coordinates oriented u -> v) for each step of a node path."""
    out = []
    for u, v in zip(path[:-1], path[1:]):
        data = min(G[u][v].values(), key=lambda e: e["cost"])
        if data.get("geometry") is not None:
            coords = list(data["geometry"].coords)
        else:
            coords = [(G.nodes[u]["x"], G.nodes[u]["y"]), (G.nodes[v]["x"], G.nodes[v]["y"])]
        ux, uy = G.nodes[u]["x"], G.nodes[u]["y"]
        if (coords[0][0] - ux) ** 2 + (coords[0][1] - uy) ** 2 > (coords[-1][0] - ux) ** 2 + (coords[-1][1] - uy) ** 2:
            coords = coords[::-1]
        out.append((u, v, data, [TO_METERS.transform(x, y) for x, y in coords]))
    return out


def first(value):
    items = as_list(value)
    return items[0] if items else None


def build_route(G, code, spec):
    trip, prefs = spec["trip"], [norm(p) for p in spec.get("prefer", [])]
    avoid, discount = [norm(a) for a in spec.get("avoid", [])], spec.get("discount", DISCOUNT)
    for _, _, data in G.edges(data=True):
        factor = 1.0
        if uses(data, prefs):
            factor *= discount
        if avoid and uses(data, avoid):
            factor *= AVOID
        if "service" in as_list(data.get("highway")):
            factor *= SERVICE_PENALTY
        data["cost"] = data.get("travel_time", data["length"]) * factor   # seconds when available

    # Start -> any via points -> end, one shortest path per leg
    stops = [(spec["start"], PLACES[spec["start"]])]
    stops += [(f"via point {i + 1}", p) for i, p in enumerate(spec.get("via", []))]
    stops += [(spec["end"], PLACES[spec["end"]])]
    nodes = []
    for name, (lat, lon) in stops:
        node, off = nearest_node(G, lat, lon)
        if off > 150:
            print(f"  Warning ({code}): {name} is {off:.0f} m from the nearest road; check its coordinates")
        nodes.append(node)
    path = [nodes[0]]
    for a, b in zip(nodes[:-1], nodes[1:]):
        path += nx.shortest_path(G, a, b, weight="cost")[1:]
    steps = route_edges(G, path)

    # One continuous line in meters, plus where each edge starts and ends along it
    coords, spans, pos = [], [], 0.0
    for _, _, data, pts in steps:
        length = LineString(pts).length if len(pts) > 1 else 0.0
        spans.append((pos, pos + length, data))
        pos += length
        coords.extend(pts if not coords else pts[1:])
    line = LineString(coords)

    on_named = sum(e - s_ for s_, e, d in spans if uses(d, prefs)) / line.length
    order = []
    for _, _, d in spans:
        name = " / ".join(as_list(d.get("name"))) or first(d.get("ref")) or "(unnamed)"
        if not order or order[-1] != name:
            order.append(name)
    full = [TO_LONLAT.transform(x, y) for x, y in line.coords]
    return steps, full, line.length, on_named, order, tuple(path)


def bearing(pts):
    """Compass direction (0 = north, 90 = east) from the first to the last point, in degrees."""
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    return round(math.degrees(math.atan2(x2 - x1, y2 - y1)) % 360)


def cut_roads(route_steps):
    """Turn the roads used by any route into ~SEGMENT_M segments, once, so routes share segments.

    1. Road sections: OpenStreetMap edges between intersections. Both directions of a two-way street
       share a section; each side of a divided road keeps its own.
    2. Chains: consecutive sections of the same road (same name and road type) are joined, as long as no
       other route road meets them in between. Chains end where route roads meet or the road changes.
    3. Each chain is cut into equal segments close to SEGMENT_M.
    Returns (segments table, route membership table).
    """
    sections = {}                                  # (a, b) with a < b -> (data, points from a to b)
    for steps in route_steps.values():
        for u, v, data, pts in steps:
            key = (min(u, v), max(u, v))
            if key not in sections:
                sections[key] = (data, pts if u == key[0] else pts[::-1])

    def label(key):
        data = sections[key][0]
        return (norm(" ".join(as_list(data.get("name")))) or norm(first(data.get("ref")) or ""),
                first(data.get("highway")))

    touching = {}
    for key in sections:
        for node in key:
            touching.setdefault(node, []).append(key)

    def passes_through(node):
        keys = touching[node]
        return len(keys) == 2 and label(keys[0]) == label(keys[1])

    # Build chains as lists of (section key, forward), where forward means walking the section a -> b
    chains, used = [], set()
    for key in sections:
        if key in used:
            continue
        used.add(key)
        chain = [(key, True)]
        for grow_at_end in (True, False):
            node = chain[-1][0][1 if chain[-1][1] else 0] if grow_at_end else chain[0][0][0 if chain[0][1] else 1]
            while passes_through(node):
                nxt = next((k for k in touching[node] if k not in [link[0] for link in chain]), None)
                if nxt is None or nxt in used:       # the chain closed into a loop, or already taken
                    break
                used.add(nxt)
                if grow_at_end:
                    forward = nxt[0] == node
                    chain.append((nxt, forward))
                    node = nxt[1] if forward else nxt[0]
                else:
                    forward = nxt[1] == node
                    chain.insert(0, (nxt, forward))
                    node = nxt[0] if forward else nxt[1]
        chains.append(chain)

    segments, where = [], {}       # where[section key] = (chain index, start m, end m, forward)
    pieces = []                    # per chain: list of (segment id, start m, end m)
    for c, chain in enumerate(chains):
        coords, pos, spans = [], 0.0, []
        for key, forward in chain:
            pts = sections[key][1] if forward else sections[key][1][::-1]
            length = LineString(pts).length
            where[key] = (c, pos, pos + length, forward)
            spans.append((pos, pos + length, sections[key][0]))
            pos += length
            coords.extend(pts if not coords else pts[1:])
        line = LineString(coords)
        n = max(1, round(line.length / SEGMENT_M))
        step = line.length / n
        chain_pieces = []
        for i in range(n):
            part = substring(line, i * step, (i + 1) * step)
            mid = (i + 0.5) * step
            data = next(d for s0, s1, d in spans if s0 <= mid <= s1)
            seg_id = f"S{c:03d}-{i}"
            chain_pieces.append((seg_id, i * step, (i + 1) * step))
            lonlat = [TO_LONLAT.transform(x, y) for x, y in part.coords]
            segments.append({
                "segment_id": seg_id, "length_m": round(step, 1), "bearing": bearing(list(part.coords)),
                "road_name": " / ".join(as_list(data.get("name"))) or None, "ref": first(data.get("ref")),
                "highway": first(data.get("highway")), "maxspeed": first(data.get("maxspeed")),
                "lanes": first(data.get("lanes")), "lit": first(data.get("lit")), "oneway": data.get("oneway"),
                "wkt": LineString(lonlat).wkt,
            })
        pieces.append(chain_pieces)

    # A route uses the segments whose midpoints fall on the sections it drives, in driving order
    membership = []
    for code, steps in route_steps.items():
        seq = []
        for u, v, _, _ in steps:
            key = (min(u, v), max(u, v))
            c, s0, s1, forward = where[key]
            along = (u == key[0]) == forward          # driving in the chain's direction?
            hits = [p for p in pieces[c] if s0 <= (p[1] + p[2]) / 2 <= s1]
            for seg_id, _, _ in (hits if along else hits[::-1]):
                if not seq or seq[-1][0] != seg_id:
                    seq.append((seg_id, not along))
        membership += [{"route": code, "trip": ROUTES[code]["trip"], "order": i, "segment_id": sid,
                        "reversed": rev} for i, (sid, rev) in enumerate(seq)]
    return pd.DataFrame(segments), pd.DataFrame(membership)


def save_map(routes):
    try:
        import folium
    except ImportError:
        print("(Install folium to also get routes_map.html: pip install folium)")
        return
    lat = np.mean([p[0] for p in PLACES.values()])
    lon = np.mean([p[1] for p in PLACES.values()])
    # OpenStreetMap's own tile servers block maps opened from a local file, so use Esri's free tiles
    m = folium.Map(location=[lat, lon], zoom_start=13, tiles=None)
    folium.TileLayer("Esri.WorldStreetMap", name="Streets").add_to(m)
    folium.TileLayer("Esri.WorldImagery", name="Satellite", show=False).add_to(m)
    colors = ["#d62728", "#1f77b4", "#2ca02c", "#9467bd", "#ff7f0e", "#8c564b"]
    trips = sorted({r["trip"] for r in routes})
    for r in routes:
        layer = folium.FeatureGroup(name=f"{r['route']} {r['trip']}")
        folium.PolyLine([(y, x) for x, y in r["coords"]], color=colors[trips.index(r["trip"]) % 6],
                        weight=5, opacity=0.8, tooltip=f"{r['route']}: {r['trip']} ({r['km']:.1f} km)").add_to(layer)
        layer.add_to(m)
    for name, (plat, plon) in PLACES.items():
        folium.Marker([plat, plon], tooltip=name).add_to(m)
    folium.LayerControl(collapsed=False).add_to(m)
    m.save(HERE / "routes_map.html")


def main():
    missing = [k for k, v in PLACES.items() if not v]
    if missing:
        raise SystemExit(f"Fill in the coordinates for {', '.join(missing)} in PLACES at the top of this file.")
    G = load_graph()

    known = {label for _, _, d in G.edges(data=True) for label in road_labels(d)}
    named = {p for r in ROUTES.values() for p in r.get("prefer", []) + r.get("avoid", [])}
    for p in sorted(named):
        if not any(re.search(rf"\b{re.escape(norm(p))}\b", k) for k in known):
            print(f"Warning: no road named '{p}' found in the downloaded area; check the spelling")

    route_steps, routes, seen = {}, [], {}
    print(f"\n{'Route':6}{'Trip':28}{'km':>6}{'on named roads':>16}   Roads in order")
    for code, spec in ROUTES.items():
        steps, coords, length, on_named, order, path = build_route(G, code, spec)
        route_steps[code] = steps
        routes.append({"route": code, "trip": spec["trip"], "km": length / 1000, "coords": coords, "roads": order})
        flags = []
        if spec.get("prefer") and on_named < 0.3:
            flags.append("barely uses its roads")
        twin = seen.get((spec["trip"], path))
        if twin:
            flags.append(f"identical to {twin}")
        seen.setdefault((spec["trip"], path), code)
        flag = f"   <- check: {', '.join(flags)}" if flags else ""
        print(f"{code:6}{spec['trip']:28}{length / 1000:6.1f}{on_named:15.0%}   {' > '.join(order)}{flag}")

    segments, membership = cut_roads(route_steps)
    segments.to_csv(HERE / "segments.csv", index=False)
    membership.to_csv(HERE / "route_segments.csv", index=False)
    features = [{"type": "Feature", "properties": {"route": r["route"], "trip": r["trip"], "km": round(r["km"], 2),
                                                   "roads": " > ".join(r["roads"])},
                 "geometry": {"type": "LineString", "coordinates": r["coords"]}} for r in routes]
    (HERE / "routes.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": features}))
    save_map(routes)
    print(f"\n{len(segments)} unique road segments ({segments['length_m'].sum() / 1000:.1f} km of road) shared by "
          f"{len(routes)} routes ({membership.groupby('route').size().sum()} route-segment links)")
    print("Files: segments.csv, route_segments.csv, routes.geojson, routes_map.html")


if __name__ == "__main__":
    main()
