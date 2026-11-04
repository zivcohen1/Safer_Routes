"""Step 5. Traffic (AADT, cars per day) for every segment: NJDOT traffic counts where they exist, an estimate elsewhere.

Reads  data/crashes_on_segments.csv (NJDOT street codes), data/tcds_stations_raw.txt every Monmouth County station in NJDOT's Traffic Count Data System (TCDS) with a
                                count: location, road, functional class, lanes, latest AADT and its year (collected
                                from the TCDS website, see WORKLOG.md)
       data/segments.csv, data/segment_towns.csv
Writes data/segment_info.csv    segment features for the model: town, AADT, where the AADT came from, lanes, speed

How a segment gets its traffic:
  1. "count": the stations ON THE SAME ROAD within 2 km. A station's road is the road of the segment it stands on
     (within 120 m): its route number if it has one (NJ 71), else its name. So a station on the quiet end of Deal Lake
     Drive does not set the traffic of the NJ 71 part of Deal Lake Drive (a pilot decision, now a rule).
     NEW: a road without a route number is also known by NJDOT's own street code (the SRI in the crash reports on it),
     so one street with two names is one road: Ridge Avenue and Wickapecko Drive carry the same code, 13371419.
     NEW: with two stations on the road within 2 km, the segment gets a distance-weighted mix of the two nearest
     (inverse distance), instead of only the nearest one, so traffic changes gradually between two counts.
     Ramp stations ("FR I-195 EB to CO 524") count for the ramp they stand on only.
  2. "estimate": no station on the road within 2 km. The segment gets its lanes x the typical AADT per lane of the
     COUNTED segments of the same road type in Monmouth County, so typical values come from the county's own counts.
     Residential streets get 1,000 cars a day (the pilot's value); road types with too few counts get planning values.
  3. Divided roads: each direction is its own one-way segment in OpenStreetMap, but a count covers both directions,
     so each side gets half (fixes a pilot simplification).
"""
import importlib.util
import pathlib

import numpy as np
import pandas as pd
import shapely
from pyproj import Transformer
from shapely import STRtree, wkt

HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / "data"
MAX_STATION_M = 2000
# Planning values for road types with too few counts (the pilot's defaults)
DEFAULT_AADT = {"trunk": 25000, "primary": 18000, "primary_link": 8000, "secondary": 9000, "secondary_link": 4000,
                "tertiary": 5000, "tertiary_link": 2500, "unclassified": 2500, "trunk_link": 8000, "motorway_link": 8000}
RAMP_STATION_M = 60
HOME_M = 120
SRI_MIN_CRASHES, SRI_MIN_SHARE = 3, 0.6    # a road's NJDOT street code: the code of most crashes on it (3+ crashes)
NEAR_M = 50                                # distances below this count as 50 m in the distance-weighted mix
TO_M = Transformer.from_crs(4326, 32618, always_xy=True)

spec = importlib.util.spec_from_file_location("attach", HERE / "04_attach_crashes.py")
attach = importlib.util.module_from_spec(spec)
spec.loader.exec_module(attach)


def to_number(value):
    nums = pd.Series(str(value)).str.findall(r"\d+(?:\.\d+)?").iloc[0]
    return float(np.mean([float(n) for n in nums])) if nums else np.nan


# Highest believable AADT per functional class (cars per day). A few old TCDS records are clearly off by a factor
# of ~10 (Monroe Avenue, a collector in Keansburg, 103,715 in 2017 after 1,655 in 2012); they are left out.
MAX_BELIEVABLE = {1: None, 2: None, 3: 90000, 4: 45000, 5: 30000, 6: 20000, 7: 15000}
FCLASS = {1: "Interstate", 2: "Freeway/Expressway", 3: "Principal arterial", 4: "Minor arterial", 5: "Major collector",
          6: "Minor collector", 7: "Local"}


def stations():
    """data/tcds_stations_raw.txt (id|lat|lon|aadt|year|aadt code|functional class|lanes|located on) -> clean table."""
    raw = pd.read_csv(DATA / "tcds_stations_raw.txt", sep="|", header=None, dtype=str, keep_default_na=False,
                      names=["station_id", "latitude", "longitude", "aadt", "aadt_year", "aadt_code", "fclass", "lanes", "road"])
    for c in ["latitude", "longitude", "aadt"]:
        raw[c] = pd.to_numeric(raw[c])
    raw["aadt_year"] = raw["aadt_year"].astype(int)
    raw["fclass"] = raw["fclass"].astype(int)
    cap = raw["fclass"].map(MAX_BELIEVABLE)
    raw["believable"] = cap.isna() | (raw["aadt"] <= cap.fillna(np.inf))
    raw["fclass_name"] = raw["fclass"].map(FCLASS)
    raw.to_csv(DATA / "tcds_stations.csv", index=False)
    bad = raw[~raw["believable"]]
    print(f"TCDS stations: {len(raw)} with a count; left out as not believable for their road class: {len(bad)}")
    if len(bad):
        print(bad[["station_id", "road", "fclass_name", "aadt", "aadt_year"]].to_string(index=False))
    return raw[raw["believable"] & raw["road"].ne("")].reset_index(drop=True)


def main():
    seg = pd.read_csv(DATA / "segments.csv", keep_default_na=False)
    towns = pd.read_csv(DATA / "segment_towns.csv").set_index("segment_id")["town"]
    st = stations()
    print(f"TCDS stations with a count: {len(st)} (latest count year: {st['aadt_year'].value_counts().sort_index().to_dict()})")

    geoms = [shapely.transform(wkt.loads(w), lambda xy: np.column_stack(TO_M.transform(xy[:, 0], xy[:, 1]))) for w in seg["wkt"]]
    seg_names = [attach.names_of(f"{n} / {r}") for n, r in zip(seg["road_name"], seg["ref"])]
    seg_routes = [attach.route_numbers(r) | attach.route_numbers(n) for n, r in zip(seg["road_name"], seg["ref"])]
    is_ramp = seg["highway"].str.endswith("_link").to_numpy()
    sx, sy = TO_M.transform(st["longitude"].to_numpy(), st["latitude"].to_numpy())
    st_pts = shapely.points(sx, sy)
    st_ramp = st["road"].str.upper().str.startswith("FR ").to_numpy()
    st_names = [attach.names_of(t) for t in st["road"]]
    st_routes = [attach.route_numbers(t) for t in st["road"]]

    tree = STRtree(geoms)
    aadt = np.full(len(seg), np.nan)
    source = np.array(["estimate"] * len(seg), dtype=object)
    station = np.array([""] * len(seg), dtype=object)
    best_d = np.full(len(seg), np.inf)
    # 1) each station's HOME segment: the nearest segment within 60 m on the station's road (name or route number).
    #    The home segment says which road the count belongs to: its route number if it has one (NJ 71), else its name.
    #    (A station on the quiet beach end of Deal Lake Drive must not set the traffic of the NJ 71 part of it.)
    identity = [(r or n).strip().lower() for n, r in zip(seg["road_name"], seg["ref"])]
    # NJDOT's street code for roads without a route number: the code (SRI) of most crashes attached to the road by
    # its own street name. Only municipal and county codes (not state routes, which have route numbers anyway).
    c = pd.read_csv(DATA / "crashes_on_segments.csv", usecols=["segment_id", "streetsri", "matched_by"], dtype=str)
    c = c[c["matched_by"].eq("street") & c["streetsri"].notna() & ~c["streetsri"].str.startswith("000000")]
    c["chain"] = c["segment_id"].str.rsplit("-", n=1).str[0]
    top = c.groupby("chain")["streetsri"].agg(lambda s: (s.value_counts().index[0], s.value_counts().iloc[0], len(s)))
    sri_of_chain = {ch: code for ch, (code, n_top, n) in top.items() if n >= SRI_MIN_CRASHES and n_top / n >= SRI_MIN_SHARE}
    chain_of = seg["segment_id"].str.rsplit("-", n=1).str[0].to_numpy()
    no_ref = seg["ref"].str.strip().eq("").to_numpy()
    roads = [{identity[i]} | ({f"sri {sri_of_chain[chain_of[i]]}"} if no_ref[i] and chain_of[i] in sri_of_chain else set())
             for i in range(len(seg))]
    roads = [r - {""} for r in roads]
    print(f"Roads known by NJDOT street code: {len(sri_of_chain):,} (segments {sum(any(x.startswith('sri ') for x in r) for r in roads):,})")
    home = np.full(len(st), -1)
    h_s, h_g = tree.query(st_pts, predicate="dwithin", distance=HOME_M)
    h_d = shapely.distance(st_pts[h_s], np.asarray(geoms, dtype=object)[h_g])
    best_home = np.full(len(st), np.inf)
    for si, gi, dd in zip(h_s, h_g, h_d):
        if st_ramp[si]:
            ok = is_ramp[gi] and dd <= RAMP_STATION_M
        else:
            ok = (not is_ramp[gi]) and (attach.same_road(st_names[si], seg_names[gi]) or bool(st_routes[si] & seg_routes[gi]))
        if ok and dd < best_home[si]:
            best_home[si], home[si] = dd, gi
    print(f"Stations placed on their own road segment (within {HOME_M} m): {(home >= 0).sum()} of {len(st)}")
    st_roads = [roads[h] if h >= 0 else set() for h in home]

    # 2) every segment takes the stations within 2 km whose home road is the same road (same route number, name or
    #    NJDOT street code); a ramp station counts only for its own ramp. One station: its count. Two or more: a mix
    #    of the two nearest, weighted by 1 / distance (a segment next to a station gets almost exactly its count).
    s_idx, g_idx = tree.query(st_pts, predicate="dwithin", distance=MAX_STATION_M)
    d = shapely.distance(st_pts[s_idx], np.asarray(geoms, dtype=object)[g_idx])
    found = {}
    for si, gi, dd in zip(s_idx, g_idx, d):
        if home[si] < 0:
            continue
        ok = (gi == home[si]) if st_ramp[si] else ((not is_ramp[gi]) and bool(roads[gi] & st_roads[si]))
        if ok:
            found.setdefault(gi, []).append((dd, si))
    mixed = 0
    for gi, near in found.items():
        near = sorted(near)[:2]
        if len(near) == 2 and st_ramp[near[0][1]]:
            near = near[:1]
        w = np.array([1 / max(dd, NEAR_M) for dd, _ in near])
        a = np.array([st["aadt"].iloc[si] for _, si in near])
        aadt[gi] = float((w * a).sum() / w.sum())
        best_d[gi], source[gi] = near[0][0], "count"
        station[gi] = "+".join(st["station_id"].iloc[si] for _, si in near)
        mixed += len(near) == 2
    print(f"Segments between two counts on their road (distance-weighted mix): {mixed:,}")
    seg["aadt"], seg["aadt_source"], seg["station_id"] = aadt, source, station
    seg["station_m"] = np.where(np.isfinite(best_d), best_d.round(0), np.nan)

    # lanes and speed limit as numbers; missing -> the median of the same road type
    seg["lanes_n"] = seg["lanes"].map(to_number)
    seg["speed_mph"] = seg["maxspeed"].map(to_number)
    for col in ["lanes_n", "speed_mph"]:
        seg[col] = seg[col].fillna(seg.groupby("highway")[col].transform("median")).fillna(seg[col].median())

    # Divided roads: OpenStreetMap draws each direction as its own one-way segment, but an AADT count is for both
    # directions. A one-way segment with a twin (the same road, within 80 m, going the opposite way) carries about
    # half of it. (The pilot gave both sides the full count, which halved the risk per car on divided roads.)
    oneway = seg["oneway"].astype(str).str.lower().eq("true").to_numpy()
    cand = np.where(oneway & ~is_ramp)[0]
    t_idx, n_idx = STRtree([geoms[i] for i in cand]).query([geoms[i] for i in cand], predicate="dwithin", distance=80)
    bearing = seg["bearing"].to_numpy()
    label = (seg["road_name"].str.lower() + "|" + seg["ref"].str.lower()).to_numpy()
    twin = np.zeros(len(seg), dtype=bool)
    for a, b in zip(cand[t_idx], cand[n_idx]):
        if a != b and label[a] == label[b] and label[a] != "|" and attach.angle_diff(bearing[a], bearing[b]) > 135:
            twin[a] = True
    seg["divided"] = twin
    counted = seg["aadt_source"].eq("count").to_numpy()
    seg.loc[twin & counted, "aadt"] = (seg.loc[twin & counted, "aadt"] / 2).round(0)
    print(f"One-way sides of divided roads: {twin.sum():,} segments (their counted AADT halved)")

    # Estimates where no station is on the road within 2 km: lanes x the typical AADT PER LANE of the counted segments
    # of the same road type in Monmouth County (when 30+ are counted), so a 3-lane highway side gets more than a 2-lane
    # one. Residential streets: 1,000 cars a day (the pilot's value). The few residential streets with a count are the
    # busier ones (median ~2,000 a day), so their median would overstate a typical quiet street.
    per_lane = (seg.loc[counted, "aadt"] / seg.loc[counted, "lanes_n"].clip(lower=1)).groupby(seg.loc[counted, "highway"]).agg(["median", "size"])
    est = []
    for h, ln in zip(seg["highway"], seg["lanes_n"]):
        if h in ("residential", "living_street"):
            est.append(1000.0 if h == "residential" else 300.0)
        elif h in per_lane.index and per_lane.loc[h, "size"] >= 30:
            est.append(per_lane.loc[h, "median"] * max(ln, 1))
        else:
            est.append(DEFAULT_AADT.get(h, 2500))
    seg["aadt"] = seg["aadt"].fillna(pd.Series(est, index=seg.index)).round(0)
    print("Typical AADT per lane on counted segments:", per_lane.loc[per_lane["size"] >= 30, "median"].round(0).astype(int).to_dict())
    seg["town"] = seg["segment_id"].map(towns)
    seg["length_km"] = seg["length_m"] / 1000
    seg["intersections_per_km"] = (seg["intersections"] / seg["length_km"].clip(lower=0.05)).round(2)
    seg["signals_per_km"] = (seg["signals"] / seg["length_km"].clip(lower=0.05)).round(2)

    keep = ["segment_id", "road_name", "ref", "highway", "town", "length_m", "lanes_n", "speed_mph", "oneway", "bearing",
            "intersections", "signals", "intersections_per_km", "signals_per_km", "curviness", "divided", "aadt", "aadt_source",
            "station_id", "station_m"]
    seg[keep].to_csv(DATA / "segment_info.csv", index=False)

    print(f"Segments with a count on their own road within 2 km: {(seg['aadt_source'] == 'count').sum():,} of {len(seg):,} "
          f"({(seg['aadt_source'] == 'count').mean():.1%}); median distance to the station {seg['station_m'].median():.0f} m")
    tab = seg.groupby("highway").agg(segments=("segment_id", "size"), counted=("aadt_source", lambda s: (s == "count").mean()),
                                     median_aadt=("aadt", "median")).sort_values("segments", ascending=False)
    tab["counted"] = (tab["counted"] * 100).round(0).astype(int).astype(str) + "%"
    print("\nBy road type (counted share, and median AADT after estimates):")
    print(tab.to_string())
    print(f"\nKm of road with a counted AADT: {seg.loc[seg['aadt_source'] == 'count', 'length_m'].sum() / 1000:,.0f} of "
          f"{seg['length_m'].sum() / 1000:,.0f} km")
    print(f"-> {DATA / 'segment_info.csv'}")


if __name__ == "__main__":
    main()
