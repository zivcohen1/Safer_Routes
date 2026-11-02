"""Build crashes_clean.csv from the raw NJDOT crash-table CSVs.

Keep this script in the same folder as the downloaded Crash tables (any file named crash_*.csv),
then run:
    python clean_crashes.py
The clean table is written to that same folder.
Codes follow the NJDOT Public Crash Portal data dictionary (v1.6).
"""
import glob
import pathlib

import pandas as pd

HERE = pathlib.Path(__file__).resolve().parent   # the folder this script is in
RAW = str(HERE / "[cC]rash_*.csv")
OUT = HERE / "crashes_clean.csv"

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
    summary = df.groupby(["Municipality", "year"]).agg(
        crashes=("id_cr", "size"),
        with_coords=("has_coords", "mean"),
        wet=("surface", lambda s: (s == "wet").mean()),
        dark_unlit=("light", lambda s: (s == "dark_unlit").mean()),
        alcohol=("alcohol", "mean"),
    )
    print(summary.round(2).to_string())


if __name__ == "__main__":
    main()