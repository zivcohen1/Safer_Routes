"""Build the modeling table: one row per road segment x condition x year.

Reads, from this folder:
    segments.csv, crashes_on_segments.csv   (from build_routes.py and attach_crashes.py)
    weather_hourly.csv                      (Open-Meteo download, 2019-2025)
    traffic_counts.csv                      (optional: road, aadt, and latitude/longitude of the station or a town.
                                             With coordinates, each segment gets the nearest station on its road;
                                             roads without a count use road-type values)
Writes:
    model_table.csv

A condition = light (day / twilight / dark, from the sun's position) x weather (dry / precip)
              x time of day (late_night 22-4, morning 4-10, midday 10-16, evening 16-22) x day type (weekday / weekend).
Each row has:
    crashes            number of crashes on that segment, in that condition, that year
    crashes_weighted   the same, weighted by severity (WEIGHTS below)
    hours              how many hours that condition happened that year
    exposure           vehicle-km driven on the segment in those hours = AADT x (share of the day's traffic
                       in those hours, from a typical hourly pattern) x length (km)
    features           road type, length, lanes, speed limit, one-way, traffic, town, condition, year,
                       and "past" features computed ONLY from earlier years (no leakage)
Rows of incomplete town-years (EXCLUDE in attach_crashes.py) are left out. 2025 is the test year;
2019 rows have no earlier years, so the models start training at 2020 and use 2019 as history.
"""
import pathlib

import numpy as np
import pandas as pd
from shapely import wkt

from attach_crashes import EXCLUDE, names_of, same_road, town_of

HERE = pathlib.Path(__file__).resolve().parent
LAT, LON = 40.28, -74.01            # Monmouth University; light and weather are taken here for the whole area
YEARS = range(2019, 2026)
TEST_YEAR = 2025
MAX_STATION_M = 2000                # a traffic count is used only for segments within 2 km of its station

# Severity weights (injury scale): moderate, so a handful of fatal crashes cannot dominate.
# Change them to test how sensitive the results are; crashes (unweighted) is kept too.
WEIGHTS = {"O": 1, "C": 2, "B": 3, "A": 6, "K": 6}

# Typical daily traffic by road type, used where traffic_counts.csv has no count (rough planning values).
DEFAULT_AADT = {"trunk": 25000, "primary": 18000, "primary_link": 8000, "secondary": 9000,
                "secondary_link": 4000, "tertiary": 5000, "tertiary_link": 2500, "unclassified": 2500,
                "residential": 1000, "living_street": 300, "service": 300}

# Typical share of a day's traffic in each hour (0-23), weekday and weekend. Approximate urban patterns:
# rush-hour peaks on weekdays, later and longer evenings on weekends. A TCDS hourly count can replace them.
HOURLY_WEEKDAY = [1.0, 0.6, 0.4, 0.4, 0.6, 1.5, 3.5, 6.0, 6.5, 5.0, 4.8, 5.2,
                  5.6, 5.6, 6.0, 6.8, 7.4, 7.6, 6.2, 4.6, 3.6, 3.0, 2.3, 1.6]
HOURLY_WEEKEND = [2.0, 1.4, 1.0, 0.7, 0.5, 0.6, 1.2, 2.0, 3.2, 4.6, 5.8, 6.6,
                  7.0, 7.0, 6.8, 6.6, 6.4, 6.2, 5.6, 4.8, 4.0, 3.4, 2.8, 2.2]

WEATHER_LINK = ("https://archive-api.open-meteo.com/v1/archive?latitude=40.28&longitude=-74.01"
                "&start_date=2019-01-01&end_date=2025-12-31&hourly=precipitation,rain,snowfall"
                "&timezone=America%2FNew_York&format=csv")


def sun_elevation(utc):
    """Sun height above the horizon in degrees (NOAA approximation, good to well under a degree)."""
    doy = utc.dayofyear.to_numpy()
    hour = utc.hour.to_numpy() + utc.minute.to_numpy() / 60
    g = 2 * np.pi / 365 * (doy - 1 + (hour - 12) / 24)
    decl = (0.006918 - 0.399912 * np.cos(g) + 0.070257 * np.sin(g) - 0.006758 * np.cos(2 * g)
            + 0.000907 * np.sin(2 * g) - 0.002697 * np.cos(3 * g) + 0.00148 * np.sin(3 * g))
    eqtime = 229.18 * (0.000075 + 0.001868 * np.cos(g) - 0.032077 * np.sin(g)
                       - 0.014615 * np.cos(2 * g) - 0.040849 * np.sin(2 * g))
    true_solar_min = hour * 60 + eqtime + 4 * LON
    hour_angle = np.radians(true_solar_min / 4 - 180)
    lat = np.radians(LAT)
    cos_zenith = np.sin(lat) * np.sin(decl) + np.cos(lat) * np.cos(decl) * np.cos(hour_angle)
    return 90 - np.degrees(np.arccos(np.clip(cos_zenith, -1, 1)))


def light_of(local_times):
    utc = local_times.dt.tz_localize("America/New_York", ambiguous="NaT", nonexistent="shift_forward") \
                     .dt.tz_convert("UTC")
    elev = pd.Series(np.nan, index=local_times.index)
    ok = utc.notna()
    elev[ok] = sun_elevation(pd.DatetimeIndex(utc[ok]))
    return pd.Series(np.select([elev > 0, elev > -6], ["day", "twilight"], "dark"), index=local_times.index) \
             .where(ok)


def time_of_day(hour):
    return pd.Series(np.select([(hour >= 22) | (hour < 4), hour < 10, hour < 16], ["late_night", "morning", "midday"],
                               "evening"), index=hour.index).where(hour.notna())


def load_weather():
    path = HERE / "weather_hourly.csv"
    if not path.exists():
        raise SystemExit(f"weather_hourly.csv is missing. Download it from:\n{WEATHER_LINK}")
    lines = path.read_text().splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("time"))   # skip Open-Meteo's header lines
    w = pd.read_csv(path, skiprows=start)
    w["time"] = pd.to_datetime(w["time"])
    rain = next((c for c in w.columns if c.startswith("rain")), None)
    snow = next((c for c in w.columns if c.startswith("snowfall")), None)
    prec = next((c for c in w.columns if c.startswith("precipitation")), None)
    wet = pd.Series(False, index=w.index)
    for col, cut in [(rain, 0.1), (prec, 0.1), (snow, 0.0)]:
        if col:
            wet |= pd.to_numeric(w[col], errors="coerce").fillna(0) > cut
    w["weather"] = np.where(wet, "precip", "dry")
    return w[["time", "weather"]]


def meters(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    h = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return float(6_371_000 * 2 * np.arcsin(np.sqrt(h)))


def to_number(value):
    """'25 mph' -> 25, '2' -> 2, "['2', '3']" -> 2.5"""
    nums = pd.Series(str(value)).str.findall(r"\d+(?:\.\d+)?").iloc[0]
    return float(np.mean([float(n) for n in nums])) if nums else np.nan


def main():
    seg = pd.read_csv(HERE / "segments.csv")
    crashes = pd.read_csv(HERE / "crashes_on_segments.csv", low_memory=False)
    crashes = crashes[crashes["year"].between(YEARS.start, YEARS.stop - 1)]

    # ---- Hours of each condition per year (from the weather file and the sun) ----
    w = load_weather()
    w["year"] = w["time"].dt.year
    w = w[w["year"].isin(YEARS)]
    w["light"] = light_of(w["time"] + pd.Timedelta(minutes=30))          # middle of the hour
    w["tod"] = time_of_day(w["time"].dt.hour)
    w["daytype"] = np.where(w["time"].dt.dayofweek >= 5, "weekend", "weekday")
    w = w.dropna(subset=["light"])
    weekday = np.array(HOURLY_WEEKDAY) / sum(HOURLY_WEEKDAY)
    weekend = np.array(HOURLY_WEEKEND) / sum(HOURLY_WEEKEND)
    hod = w["time"].dt.hour.to_numpy()
    w["traffic_days"] = np.where(w["daytype"] == "weekend", weekend[hod], weekday[hod])   # share of a day's traffic
    cond = ["light", "weather", "tod", "daytype"]
    hours = w.groupby(["year"] + cond).agg(hours=("time", "size"), traffic_days=("traffic_days", "sum")).reset_index()
    per_year = w.groupby("year").size()
    print("Weather hours per year:", per_year.to_dict(), "| share with rain or snow:",
          f"{(w['weather'] == 'precip').mean():.1%}", "| share dark:", f"{(w['light'] == 'dark').mean():.1%}")

    # ---- Segment town, traffic and road features ----
    mid = [wkt.loads(x).interpolate(0.5, normalized=True) for x in seg["wkt"]]
    seg["mid_lon"], seg["mid_lat"] = [p.x for p in mid], [p.y for p in mid]
    town = crashes.groupby("segment_id")["town"].agg(lambda t: t.mode().iloc[0])
    seg["town"] = seg["segment_id"].map(town)
    known = seg[seg["town"].notna()]
    for i in seg.index[seg["town"].isna()]:                                  # crash-free: nearest segment's town
        d = (known["mid_lat"] - seg.at[i, "mid_lat"]) ** 2 + (known["mid_lon"] - seg.at[i, "mid_lon"]) ** 2
        seg.at[i, "town"] = known.loc[d.idxmin(), "town"]

    seg_names = [names_of(f"{n} / {r}") for n, r in zip(seg["road_name"].fillna(""), seg["ref"].fillna(""))]
    seg["aadt"], seg["aadt_source"], seg["station_m"] = np.nan, "road-type default", np.nan
    counts_path = HERE / "traffic_counts.csv"
    if counts_path.exists():
        tc = pd.read_csv(counts_path)
        tc["aadt"] = pd.to_numeric(tc["aadt"].astype(str).str.replace(",", ""), errors="coerce")
        tc = tc.dropna(subset=["aadt"]).reset_index(drop=True)
        tc_names = [names_of(r) for r in tc["road"]]
        has_xy = {"latitude", "longitude"} <= set(tc.columns)
        if has_xy:
            tc["latitude"] = pd.to_numeric(tc["latitude"], errors="coerce")
            tc["longitude"] = pd.to_numeric(tc["longitude"], errors="coerce")
        tc_town = (tc["town"] if "town" in tc else pd.Series("", index=tc.index)).fillna("").astype(str) \
            .str.strip().str.lower()
        for i, names in enumerate(seg_names):
            match = [j for j in range(len(tc)) if same_road(tc_names[j], names)]
            located = [j for j in match if has_xy and pd.notna(tc.at[j, "latitude"])]
            if located:
                # the nearest station on the same road, if it is within MAX_STATION_M
                d = {j: meters(seg.at[i, "mid_lat"], seg.at[i, "mid_lon"], tc.at[j, "latitude"], tc.at[j, "longitude"])
                     for j in located}
                j = min(d, key=d.get)
                if d[j] <= MAX_STATION_M:
                    seg.at[i, "aadt"], seg.at[i, "aadt_source"], seg.at[i, "station_m"] = tc.at[j, "aadt"], "count", d[j]
                continue
            # no coordinates: same road in the same town (exact name), else a road-wide count
            town_i = str(seg.at[i, "town"]).strip().lower()
            use = [j for j in match if tc_town.iloc[j] == town_i] or [j for j in match if not tc_town.iloc[j]]
            if use:
                seg.at[i, "aadt"], seg.at[i, "aadt_source"] = tc["aadt"].iloc[use].mean(), "count"
        print(f"traffic_counts.csv: {len(tc)} counts used"
              + (f"; median distance segment-to-station {seg['station_m'].median():.0f} m" if has_xy else ""))
    else:
        print("No traffic_counts.csv: every segment uses its road-type default")
    hw = seg["highway"].fillna("unclassified")
    seg["aadt"] = seg["aadt"].fillna(hw.map(DEFAULT_AADT)).fillna(DEFAULT_AADT["unclassified"])
    print("Segments by traffic source:", seg["aadt_source"].value_counts().to_dict())

    seg["lanes_n"] = seg["lanes"].map(to_number)
    seg["speed_mph"] = seg["maxspeed"].map(to_number)
    crash_speed = crashes.groupby("segment_id")["speedlimit"].median()
    seg["speed_mph"] = seg["speed_mph"].fillna(seg["segment_id"].map(crash_speed))
    for col in ["lanes_n", "speed_mph"]:
        seg[col] = seg[col].fillna(seg.groupby("highway")[col].transform("median")).fillna(seg[col].median())
    seg["oneway_n"] = seg["oneway"].astype(str).str.lower().eq("true").astype(int)

    # ---- Each crash's condition (light from the sun at the crash time, like the hours) ----
    c = crashes.copy()
    c["time"] = pd.to_datetime(c["crash_datetime"], errors="coerce")
    c = c.dropna(subset=["time"])
    c["light"] = light_of(c["time"])
    report_wet = c["weather"].isin(["rain", "snow"])
    hourly = w.set_index("time")["weather"]
    hourly = hourly[~hourly.index.duplicated()]             # the repeated hour when clocks fall back
    hour_wet = c["time"].dt.floor("h").map(hourly).eq("precip")
    c["weather"] = np.where(report_wet | hour_wet, "precip", "dry")
    c["tod"] = time_of_day(c["time"].dt.hour)
    c["daytype"] = np.where(c["time"].dt.dayofweek >= 5, "weekend", "weekday")
    c["w"] = c["kabco"].map(WEIGHTS).fillna(1)
    c = c.dropna(subset=["light", "tod"])
    usable = c[c["use"].astype(bool)]

    # ---- Rows: segment x usable year x condition with hours > 0 ----
    seg_years = pd.DataFrame([(s, y) for s, t in zip(seg["segment_id"], seg["town"]) for y in YEARS
                              if y not in EXCLUDE.get(t, [])], columns=["segment_id", "year"])
    rows = seg_years.merge(hours, on="year")
    agg = usable.groupby(["segment_id", "year"] + cond).agg(crashes=("id_cr", "size"),
                                                            crashes_weighted=("w", "sum")).reset_index()
    rows = rows.merge(agg, on=["segment_id", "year"] + cond, how="left").fillna({"crashes": 0, "crashes_weighted": 0})
    rows = rows.merge(seg[["segment_id", "road_name", "ref", "highway", "town", "length_m", "lanes_n", "speed_mph",
                           "oneway_n", "aadt", "aadt_source"]], on="segment_id")
    rows["exposure"] = rows["aadt"] * rows["traffic_days"] * rows["length_m"] / 1000   # vehicle-km

    # ---- Past features: only from the segment's usable years BEFORE the row's year ----
    per_year = usable.groupby(["segment_id", "year"]).agg(w_sum=("w", "sum"), alc=("alcohol", "sum")).reset_index()
    rep = crashes[crashes["use"].astype(bool)]                 # the police report's light: lit vs unlit dark
    dark_counts = rep.assign(dl=rep["light"].eq("dark_lit"), du=rep["light"].eq("dark_unlit")) \
                     .groupby(["segment_id", "year"])[["dl", "du"]].sum().reset_index()
    per_year = per_year.merge(dark_counts, on=["segment_id", "year"], how="outer").fillna(0)
    past = []
    for (s, y) in seg_years.itertuples(index=False):
        hist_years = seg_years[(seg_years["segment_id"] == s) & (seg_years["year"] < y)]["year"]
        h = per_year[(per_year["segment_id"] == s) & per_year["year"].isin(hist_years)]
        n = len(hist_years)
        dl, du = h["dl"].sum(), h["du"].sum()
        past.append((s, y, n, h["w_sum"].sum() / n if n else np.nan, h["alc"].sum() / n if n else np.nan,
                     dl / (dl + du) if dl + du else np.nan))
    past = pd.DataFrame(past, columns=["segment_id", "year", "history_years", "past_weighted_per_year",
                                       "past_alcohol_per_year", "past_dark_lit_share"])
    rows = rows.merge(past, on=["segment_id", "year"], how="left")

    rows["split"] = np.where(rows["year"] == TEST_YEAR, "test", np.where(rows["year"] == YEARS.start, "history",
                                                                          "train"))
    rows.to_csv(HERE / "model_table.csv", index=False)

    print(f"\nmodel_table.csv: {len(rows):,} rows ({rows['segment_id'].nunique()} segments, "
          f"{rows[cond].drop_duplicates().shape[0]} conditions, {rows['year'].nunique()} years)")
    print(rows.groupby("split").agg(rows=("year", "size"), crashes=("crashes", "sum"),
                                    weighted=("crashes_weighted", "sum"),
                                    zero_rows=("crashes", lambda s: f"{(s == 0).mean():.0%}")).to_string())
    print(f"Crashes left out because their time was missing: {len(crashes) - len(c)}")

    # A first, fair look: crashes per million vehicle-km by condition (training years)
    tr = rows[rows["split"] == "train"]
    rate = lambda g: g["crashes"].sum() / g["exposure"].sum() * 1e6
    print("\nCrashes per million vehicle-km (2020-2024), now adjusted for traffic and hours:")
    for col in cond:
        print(f"  {col:8s}", {k: round(rate(g), 2) for k, g in tr.groupby(col)})


if __name__ == "__main__":
    main()
