"""Fill in missing crash coordinates using the crashes that do have them.

Step 2 (county version). Reads data/crashes_clean.csv and writes data/crashes_geocoded.csv.

Method 1, milepost (most precise): a road's SRI code plus a milepost measures distance along that road,
so a crash's location is interpolated between located crashes on the same road at nearby mileposts.
Method 2, intersection: a crash listed at a street + cross street pair gets the median location of
located crashes at that same pair IN THE SAME TOWN (county-wide, "MAIN ST & BROAD ST" exists in several towns).

Accuracy check: 20% of the located crashes are hidden, re-located with the two methods, and the
distance between the estimate and the true point is reported.
"""
import pathlib
import re

import numpy as np
import pandas as pd

HERE = pathlib.Path(__file__).resolve().parent
IN, OUT = HERE / "data" / "crashes_clean.csv", HERE / "data" / "crashes_geocoded.csv"
MAX_GAP_MI = 0.5   # interpolate only between located crashes at most this far apart on the road
NEAR_MI = 0.05     # outside that, accept a located crash within ~80 m on the same road
NEIGHBOR_MI = 0.2  # reference check: compare each located crash with others within this distance
OUTLIER_M = 500    # ...and drop it as a reference if it sits more than this far from them
TOWN_MARGIN_DEG = 0.01  # reject estimates outside the town's area (box around its located crashes) + ~1 km

SUFFIXES = {"AVENUE": "AVE", "STREET": "ST", "ROAD": "RD", "BOULEVARD": "BLVD", "DRIVE": "DR",
            "PLACE": "PL", "LANE": "LN", "COURT": "CT", "TERRACE": "TER", "PARKWAY": "PKWY"}


def first_name(name):
    """Standardize a street name; for 'NJ 35 / NEPTUNE BLVD' keep the first name."""
    if not isinstance(name, str):
        return None
    name = re.sub(r"[*.,]", " ", name.upper().split("/")[0])
    words = [SUFFIXES.get(w, w) for w in name.split()]
    return " ".join(words) or None


def meters(lat1, lon1, lat2, lon2):
    """Straight-line distance in meters between two sets of points."""
    p1, p2 = np.radians(lat1), np.radians(lat2)
    a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return 6_371_000 * 2 * np.arcsin(np.sqrt(a))


def by_milepost(df, ref):
    """Interpolate latitude/longitude along each road (SRI) from located crashes' mileposts."""
    lat = pd.Series(np.nan, index=df.index)
    lon = pd.Series(np.nan, index=df.index)
    for sri, known in ref.dropna(subset=["streetsri", "milepost"]).groupby("streetsri"):
        known = known.groupby("milepost")[["latitude", "longitude"]].median().sort_index()
        targets = df.index[(df["streetsri"] == sri) & df["milepost"].notna()]
        if targets.empty:
            continue
        mp, m = known.index.to_numpy(), df.loc[targets, "milepost"].to_numpy()
        left = mp[np.clip(np.searchsorted(mp, m, side="right") - 1, 0, None)]
        right = mp[np.clip(np.searchsorted(mp, m, side="left"), None, len(mp) - 1)]
        near = np.minimum(abs(m - left), abs(m - right))
        inside = (m >= mp[0]) & (m <= mp[-1])
        ok = (inside & (right - left <= MAX_GAP_MI)) | (near <= NEAR_MI)
        lat[targets[ok]] = np.interp(m[ok], mp, known["latitude"].to_numpy())
        lon[targets[ok]] = np.interp(m[ok], mp, known["longitude"].to_numpy())
    return lat, lon


def clean_references(ref):
    """Drop located crashes whose coordinates disagree with nearby crashes on the same road
    (some reports have a wrong milepost or wrong coordinates)."""
    keep = pd.Series(True, index=ref.index)
    for _, road in ref.dropna(subset=["streetsri", "milepost"]).groupby("streetsri"):
        mp, la, lo = road["milepost"].to_numpy(), road["latitude"].to_numpy(), road["longitude"].to_numpy()
        for i, idx in enumerate(road.index):
            neighbors = np.abs(mp - mp[i]) <= NEIGHBOR_MI
            neighbors[i] = False
            if neighbors.sum() >= 2 and meters(la[i], lo[i], np.median(la[neighbors]),
                                               np.median(lo[neighbors])) > OUTLIER_M:
                keep[idx] = False
    return ref[keep]


def locate(df, known_mask):
    """Return latitude, longitude and method for every crash, using known_mask rows as references."""
    ref = clean_references(df[known_mask])
    lat, lon = df["latitude"].where(known_mask), df["longitude"].where(known_mask)
    method = pd.Series(np.where(known_mask, "original", "none"), index=df.index)

    mlat, mlon = by_milepost(df, ref)
    fill = lat.isna() & mlat.notna()
    lat[fill], lon[fill], method[fill] = mlat[fill], mlon[fill], "milepost"

    anchors = ref.dropna(subset=["inter_key"]).groupby("inter_key")[["latitude", "longitude"]].median()
    ilat, ilon = df["inter_key"].map(anchors["latitude"]), df["inter_key"].map(anchors["longitude"])
    fill = lat.isna() & ilat.notna()
    lat[fill], lon[fill], method[fill] = ilat[fill], ilon[fill], "intersection"

    # Safety check: an estimate must land inside its town's area: the box around the town's located crashes
    # (0.5th to 99.5th percentile) plus a margin. Townships here are up to ~20 km across, so a fixed distance
    # from the town center (as in the pilot) would wrongly reject good estimates.
    g = ref.groupby("Municipality")
    box = pd.DataFrame({"lat0": g["latitude"].quantile(0.005), "lat1": g["latitude"].quantile(0.995),
                        "lon0": g["longitude"].quantile(0.005), "lon1": g["longitude"].quantile(0.995)})
    b = box.reindex(df["Municipality"]).set_index(df.index)
    inside = (lat.between(b["lat0"] - TOWN_MARGIN_DEG, b["lat1"] + TOWN_MARGIN_DEG)
              & lon.between(b["lon0"] - TOWN_MARGIN_DEG, b["lon1"] + TOWN_MARGIN_DEG))
    far = method.isin(["milepost", "intersection"]) & ~inside & b["lat0"].notna()
    lat[far], lon[far], method[far] = np.nan, np.nan, "none"
    return lat, lon, method


def main():
    df = pd.read_csv(IN, low_memory=False).reset_index(drop=True)
    df["milepost"] = pd.to_numeric(df["milepost"], errors="coerce")
    a, b = df["streetname"].map(first_name), df["intersectstreetname"].map(first_name)
    df["inter_key"] = [(f"{town}|" + "|".join(sorted([x, y])) if isinstance(x, str) and isinstance(y, str) else None)
                       for town, x, y in zip(df["Municipality"], a, b)]
    located = df["has_coords"].astype(bool)

    # Original coordinates that disagree with nearby crashes on the same road are flagged as suspect
    trusted = pd.Series(False, index=df.index)
    trusted[clean_references(df[located]).index] = True
    df["coord_suspect"] = located & ~trusted
    print(f"{df['coord_suspect'].sum()} of {located.sum()} original coordinates disagree with their road "
          "neighbors (flagged in coord_suspect)")

    # Accuracy check: hide 20% of the trustworthy located crashes and re-locate them
    hidden = trusted & (np.random.default_rng(0).random(len(df)) < 0.2)
    lat, lon, method = locate(df, located & ~hidden)
    err = meters(lat[hidden], lon[hidden], df.loc[hidden, "latitude"], df.loc[hidden, "longitude"])
    print(f"\nAccuracy check on {hidden.sum()} hidden crashes with trustworthy coordinates:")
    for m in ["milepost", "intersection"]:
        e = err[method[hidden] == m]
        print(f"  {m:12s} re-located {len(e) / hidden.sum():.0%} | median error {e.median():.0f} m"
              f" | 75% within {e.quantile(0.75):.0f} m | 90% within {e.quantile(0.9):.0f} m")
    print(f"  not located  {(method[hidden] == 'none').mean():.0%}")

    # Final run with every located crash as a reference
    df["latitude"], df["longitude"], df["geo_method"] = locate(df, located)
    df.drop(columns=["inter_key"]).to_csv(OUT, index=False)
    print(f"\n{len(df)} crashes -> {OUT}")
    print("How each crash was located:", df["geo_method"].value_counts().to_dict())
    share = df.assign(located=df["geo_method"] != "none")
    print("Located by year:", share.groupby("year")["located"].mean().round(3).to_dict())
    print(f"Located overall: {share['located'].mean():.1%}")
    share.groupby(["Municipality", "year"])["located"].mean().unstack("year").round(3) \
         .to_csv(HERE / "data" / "located_by_town_year.csv")


if __name__ == "__main__":
    main()
