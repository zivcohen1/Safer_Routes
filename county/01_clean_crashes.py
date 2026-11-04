"""Step 1. Build data/crashes_clean.csv from the raw NJDOT crash table(s) in Raw/.

Same cleaning as the pilot project (clean_crashes.py), for all of Monmouth County:
    python 01_clean_crashes.py
Codes follow the NJDOT Public Crash Portal data dictionary (v1.6).
New here: an automatic check for missing police reports. A town-year is flagged when the town's share of the
county's crashes that year is below 60% of its usual share (its median over its other years), or when the\ntown's reporting jumps for good (then the years before the jump are flagged). Using shares instead of
counts keeps county-wide changes (like 2020) from looking like a reporting gap.
Writes data/crashes_clean.csv and data/reporting_check.csv.
"""
import glob
import pathlib

import pandas as pd

HERE = pathlib.Path(__file__).resolve().parent   # the folder this script is in
RAW = str(HERE / "Raw" / "[cC]rash*.csv")
OUT = HERE / "data" / "crashes_clean.csv"
CHECK = HERE / "data" / "reporting_check.csv"
GAP_SHARE = 0.6         # flag a town-year below 60% of the town's usual share of county crashes
JUMP = 1.8              # ...or the years before a lasting 1.8x jump in reporting
MIN_TOWN_CRASHES = 20   # towns with fewer crashes a year than this are too small to judge

# The ~25 of 125 columns we keep: identifiers, time, location, conditions, road, target info
KEEP = [
    "id_cr", "municipalitycode", "Municipality", "dateofcrash", "timeofcrash", "dayofweekcode",
    "latitude", "longitude", "streetname", "streetsri", "milepost", "routenumber", "roadwaydirection",
    "intersectstreetname", "directionfromintersection", "distancefromintersection", "atintersection",
    "lightconditioncode", "weatherconditioncode", "surfaceconditioncode", "roadsystemcode",
    "roadcharactercode", "roadhorizontalalignmentcode", "roadmediancode", "speedlimit",
    "severitycode", "severityrating_5", "alcoholinvolvedind",
]

# Code groups from the dictionary. Codes 0 (Unknown) and 98 (Not applicable) are left out,
# so they become missing values.
GROUPS = {
    "lightconditioncode": ("light", {1: "daylight", 2: "dawn_dusk", 3: "dawn_dusk",
                                     4: "dark_unlit", 5: "dark_unlit",   # lights off / no lights
                                     6: "dark_lit", 7: "dark_lit"}),     # continuous / spot lights
    "weatherconditioncode": ("weather", {1: "clear", 5: "clear", 2: "rain", 6: "rain", 7: "rain",
                                         3: "snow", 8: "snow", 4: "fog", 9: "other", 10: "other"}),
    "surfaceconditioncode": ("surface", {1: "dry", 2: "wet", 6: "wet", 3: "winter", 4: "winter",
                                         5: "winter", 7: "other", 8: "other", 9: "other"}),
    "roadsystemcode": ("road_system", {1: "state", 2: "state", 3: "state", 5: "county", 6: "county",
                                       7: "municipal", 8: "municipal", 4: "other", 9: "other", 10: "other"}),
    "roadcharactercode": ("grade", {4: "level", 5: "downhill", 6: "uphill", 7: "crest", 8: "sag"}),
    "roadhorizontalalignmentcode": ("alignment", {1: "straight", 2: "curve", 3: "curve"}),
    "roadmediancode": ("median", {1: "barrier", 2: "curbed", 3: "grass", 4: "painted", 5: "none"}),
    "severityrating_5": ("kabco", {1: "O", 2: "C", 3: "B", 4: "A", 5: "K"}),  # O = no injury ... K = fatal
}


def parse_dates(values):
    """Read crash dates whether a file writes them as 2024-05-06, 05/06/2024 or 05062024."""
    text = values.astype(str).str.extract(r"^([\d/\-]+)")[0]   # drop any time part after the date
    dates = pd.Series(pd.NaT, index=values.index, dtype="datetime64[ns]")
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m%d%Y", "%Y/%m/%d"):
        todo = dates.isna()
        if not todo.any():
            break
        dates[todo] = pd.to_datetime(text[todo], format=fmt, errors="coerce")
    return dates


def parse_times(values):
    """Read crash times written as 928, 0928, 928.0 or 09:28 and return (hour, minute)."""
    digits = values.astype(str).str.replace(":", "", regex=False).str.split(".").str[0]
    t = pd.to_numeric(digits.str[:4], errors="coerce")
    hour, minute = t // 100, t % 100
    valid = (hour <= 23) & (minute <= 59)
    return hour.where(valid), minute.where(valid)


def main():
    files = sorted(glob.glob(RAW))
    if not files:
        raise SystemExit(f"No files match {RAW}")
    parts = []
    for f in files:
        part = pd.read_csv(f, low_memory=False)
        print(f"{pathlib.Path(f).name}: {len(part)} rows")
        parts.append(part)
    raw = pd.concat(parts, ignore_index=True)
    print(f"Duplicate crashes across files (removed): {raw['id_cr'].duplicated().sum()}")

    missing = [c for c in KEEP if c not in raw.columns]
    if missing:
        print("Warning: these columns are missing from some downloads:", missing)
    df = raw[[c for c in KEEP if c in raw.columns]].drop_duplicates("id_cr").copy()

    # Date and time: time is HHMM, so 928 means 09:28
    date = parse_dates(df["dateofcrash"])
    hour, minute = parse_times(df["timeofcrash"])
    df["crash_datetime"] = (date + pd.to_timedelta(hour, unit="h") + pd.to_timedelta(minute, unit="m"))
    df["year"] = date.dt.year.astype("Int64")
    df["hour"] = hour
    for name, bad, raw_col in [("date", date.isna(), "dateofcrash"), ("time", hour.isna(), "timeofcrash")]:
        if bad.any():
            print(f"Warning: {bad.sum()} crashes have an unreadable {name}, for example:",
                  df.loc[bad, raw_col].head(3).tolist())
    df["weekend"] = df["dayofweekcode"].isin(["SA", "SU"])

    # Readable groups instead of raw codes
    for code_col, (name, mapping) in GROUPS.items():
        if code_col in df:
            df[name] = pd.to_numeric(df[code_col], errors="coerce").map(mapping)

    df["alcohol"] = df["alcoholinvolvedind"].eq("Y")
    df["speedlimit"] = pd.to_numeric(df["speedlimit"], errors="coerce").where(lambda s: s > 0)

    # Coordinates: keep only points inside New Jersey's bounding box
    lat, lon = pd.to_numeric(df["latitude"], errors="coerce"), pd.to_numeric(df["longitude"], errors="coerce")
    inside_nj = lat.between(38.9, 41.4) & lon.between(-75.6, -73.8)
    df["latitude"], df["longitude"] = lat.where(inside_nj), lon.where(inside_nj)
    df["has_coords"] = inside_nj

    df = df.drop(columns=[c for c in GROUPS if c in df] + ["timeofcrash", "alcoholinvolvedind"])
    OUT.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(OUT, index=False)

    print(f"{len(df)} crashes from {len(files)} files -> {OUT}")
    print("Crashes per year:", df["year"].value_counts().sort_index().to_dict())
    print(f"With coordinates inside NJ: {df['has_coords'].mean():.1%}")

    # ---- missing police reports, found automatically ----
    # 1) a year far below the town's usual share of county crashes (a 40%+ drop), with "usual" = the median
    #    share over the town's other, unflagged years (repeated until nothing changes);
    # 2) a lasting jump: the town's last two years at 1.8x+ its earlier level, which means the earlier years
    #    were under-reported (as Long Branch in the pilot). Then the earlier years are flagged.
    counts = df.groupby(["Municipality", "year"]).size().unstack(fill_value=0)
    share = counts / counts.sum()
    flagged = pd.DataFrame(False, index=share.index, columns=share.columns)
    for _ in range(5):
        usual = share.where(~flagged).median(axis=1)
        new_flags = share.lt(GAP_SHARE * usual, axis=0)
        if new_flags.equals(flagged):
            break
        flagged = new_flags
    reason = pd.DataFrame("", index=share.index, columns=share.columns).where(~flagged, "drop vs usual")
    years = list(share.columns)
    early, late = years[:-2], years[-2:]
    level = share[late].mean(axis=1) / share[early].where(~flagged[early]).median(axis=1)
    for town in level[level >= JUMP].index:
        for y in early:
            if not flagged.at[town, y]:
                flagged.at[town, y] = True
                reason.at[town, y] = f"before a lasting jump ({level[town]:.1f}x in {late[0]}-{late[-1]})"
    usual_n = counts.where(~flagged).median(axis=1)
    big_enough = usual_n >= MIN_TOWN_CRASHES          # tiny towns swing a lot; don't flag them
    rows = [(t, y, int(counts.at[t, y]), round(float(usual_n[t]), 0), reason.at[t, y])
            for t in share.index for y in years if flagged.at[t, y] and big_enough[t]]
    flags = pd.DataFrame(rows, columns=["Municipality", "year", "crashes", "usual_per_year", "reason"])
    flags.to_csv(CHECK, index=False)
    print(f"\nTown-years flagged as incomplete (left out of training and testing later): {len(flags)}")
    if len(flags):
        print(flags.to_string(index=False))

    summary = df.groupby(["Municipality", "year"]).agg(
        crashes=("id_cr", "size"),
        with_coords=("has_coords", "mean"),
        wet=("surface", lambda s: (s == "wet").mean()),
        dark_unlit=("light", lambda s: (s == "dark_unlit").mean()),
        alcohol=("alcohol", "mean"),
    )
    summary.round(3).to_csv(HERE / "data" / "town_year_summary.csv")


if __name__ == "__main__":
    main()