"""Step 6. The modeling table: one row per road segment x condition x year (county version of build_model_table.py).

Reads  data/segment_info.csv, data/crashes_on_segments.csv, data/weather_hourly.csv, data/reporting_check.csv
Writes data/model_table.parquet    seg, year, cond, crashes, weighted, exposure  (one row per segment x condition x year)
       data/conditions.csv         cond -> light, weather, time of day, day type
       data/past_features.csv      seg, year -> crash history from EARLIER years only (no leakage)

Exactly the pilot's definitions:
  condition = light (day / twilight / dark, from the sun's position) x weather (dry / precip, from the hourly
              weather and the police report) x time of day (late_night 22-4, morning 4-10, midday 10-16,
              evening 16-22) x day type (weekday / weekend). 32 combinations occur.
  weighted  = crashes weighted by severity O=1, C=2, B=3, A=6, K=6
  exposure  = AADT x (share of the day's traffic in those hours, summed over the year) x length in km = vehicle-km
Rows of incomplete town-years are left out. 2019 rows are history only (not stored): they feed the past features.
The table is stored compactly (Parquet, small number types) because it has millions of rows.
"""
import pathlib
import time

import numpy as np
import pandas as pd

HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / "data"
LAT, LON = 40.26, -74.22            # middle of Monmouth County (sun position)
YEARS = list(range(2019, 2026))
WEIGHTS = {"O": 1, "C": 2, "B": 3, "A": 6, "K": 6}
HOURLY_WEEKDAY = [1.0, 0.6, 0.4, 0.4, 0.6, 1.5, 3.5, 6.0, 6.5, 5.0, 4.8, 5.2,
                  5.6, 5.6, 6.0, 6.8, 7.4, 7.6, 6.2, 4.6, 3.6, 3.0, 2.3, 1.6]
HOURLY_WEEKEND = [2.0, 1.4, 1.0, 0.7, 0.5, 0.6, 1.2, 2.0, 3.2, 4.6, 5.8, 6.6,
                  7.0, 7.0, 6.8, 6.6, 6.4, 6.2, 5.6, 4.8, 4.0, 3.4, 2.8, 2.2]
COND = ["light", "weather", "tod", "daytype"]


def sun_elevation(utc):
    doy = utc.dayofyear.to_numpy()
    hour = utc.hour.to_numpy() + utc.minute.to_numpy() / 60
    g = 2 * np.pi / 365 * (doy - 1 + (hour - 12) / 24)
    decl = (0.006918 - 0.399912 * np.cos(g) + 0.070257 * np.sin(g) - 0.006758 * np.cos(2 * g)
            + 0.000907 * np.sin(2 * g) - 0.002697 * np.cos(3 * g) + 0.00148 * np.sin(3 * g))
    eqtime = 229.18 * (0.000075 + 0.001868 * np.cos(g) - 0.032077 * np.sin(g)
                       - 0.014615 * np.cos(2 * g) - 0.040849 * np.sin(2 * g))
    hour_angle = np.radians((hour * 60 + eqtime + 4 * LON) / 4 - 180)
    lat = np.radians(LAT)
    cos_z = np.sin(lat) * np.sin(decl) + np.cos(lat) * np.cos(decl) * np.cos(hour_angle)
    return 90 - np.degrees(np.arccos(np.clip(cos_z, -1, 1)))


def light_of(local_times):
    utc = local_times.dt.tz_localize("America/New_York", ambiguous="NaT", nonexistent="shift_forward").dt.tz_convert("UTC")
    elev = pd.Series(np.nan, index=local_times.index)
    ok = utc.notna()
    elev[ok] = sun_elevation(pd.DatetimeIndex(utc[ok]))
    return pd.Series(np.select([elev > 0, elev > -6], ["day", "twilight"], "dark"), index=local_times.index).where(ok)


def time_of_day(hour):
    return pd.Series(np.select([(hour >= 22) | (hour < 4), hour < 10, hour < 16], ["late_night", "morning", "midday"],
                               "evening"), index=hour.index).where(hour.notna())


def load_weather():
    lines = (DATA / "weather_hourly.csv").read_text().splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("time"))
    w = pd.read_csv(DATA / "weather_hourly.csv", skiprows=start)
    w["time"] = pd.to_datetime(w["time"])
    wet = pd.Series(False, index=w.index)
    for prefix, cut in [("rain", 0.1), ("precipitation", 0.1), ("snowfall", 0.0)]:
        col = next((c for c in w.columns if c.startswith(prefix)), None)
        if col:
            wet |= pd.to_numeric(w[col], errors="coerce").fillna(0) > cut
    w["weather"] = np.where(wet, "precip", "dry")
    return w[["time", "weather"]]


def main():
    t0 = time.time()
    seg = pd.read_csv(DATA / "segment_info.csv", keep_default_na=False, na_values=[""])
    seg["seg"] = np.arange(len(seg), dtype=np.int32)
    gaps = pd.read_csv(DATA / "reporting_check.csv")
    excluded = set(zip(gaps["Municipality"], gaps["year"]))

    # ---- hours and traffic share of each condition, per year ----
    w = load_weather()
    w["year"] = w["time"].dt.year
    w = w[w["year"].isin(YEARS)].copy()
    w["light"] = light_of(w["time"] + pd.Timedelta(minutes=30))
    w["tod"] = time_of_day(w["time"].dt.hour)
    w["daytype"] = np.where(w["time"].dt.dayofweek >= 5, "weekend", "weekday")
    w = w.dropna(subset=["light"])
    wd, we = np.array(HOURLY_WEEKDAY) / sum(HOURLY_WEEKDAY), np.array(HOURLY_WEEKEND) / sum(HOURLY_WEEKEND)
    hod = w["time"].dt.hour.to_numpy()
    w["traffic_days"] = np.where(w["daytype"] == "weekend", we[hod], wd[hod])
    hours = w.groupby(["year"] + COND).agg(hours=("time", "size"), traffic_days=("traffic_days", "sum")).reset_index()
    conds = hours[COND].drop_duplicates().sort_values(COND).reset_index(drop=True)
    conds["cond"] = np.arange(len(conds), dtype=np.int8)
    conds.to_csv(DATA / "conditions.csv", index=False)
    hours = hours.merge(conds, on=COND)
    print(f"Conditions: {len(conds)} | wet hours {(w['weather'] == 'precip').mean():.1%} | dark hours {(w['light'] == 'dark').mean():.1%}")

    # ---- each crash's condition ----
    c = pd.read_csv(DATA / "crashes_on_segments.csv", low_memory=False)
    c["time"] = pd.to_datetime(c["crash_datetime"], errors="coerce")
    n_all = len(c)
    c = c.dropna(subset=["time"])
    c["light_report"] = c["light"]                  # the police report's light (lit vs unlit dark), for a past feature
    c["light"] = light_of(c["time"])                # the condition's light: from the sun, like the hours
    hourly = w.drop_duplicates("time").set_index("time")["weather"]
    wet_hour = c["time"].dt.floor("h").map(hourly).eq("precip")
    c["weather_cond"] = np.where(c["weather"].isin(["rain", "snow"]) | wet_hour, "precip", "dry")
    c["tod"] = time_of_day(c["time"].dt.hour)
    c["daytype"] = np.where(c["time"].dt.dayofweek >= 5, "weekend", "weekday")
    c["w"] = c["kabco"].map(WEIGHTS).fillna(1)
    c = c.dropna(subset=["light", "tod"])
    c = c.rename(columns={"weather": "weather_report"}).rename(columns={"weather_cond": "weather"})
    c = c.merge(conds, on=COND, how="left")
    c["seg"] = c["segment_id"].map(seg.set_index("segment_id")["seg"])
    usable = c[c["use"].astype(bool) & c["cond"].notna() & c["seg"].notna()].copy()
    usable["seg"] = usable["seg"].astype(np.int32)
    print(f"Crashes: {n_all:,} attached, {len(c):,} with a time, {len(usable):,} in complete town-years")

    # ---- which segment-years are usable (the segment's town reported completely that year) ----
    n_seg, n_year = len(seg), len(YEARS)
    usable_sy = np.ones((n_seg, n_year), dtype=bool)
    for j, y in enumerate(YEARS):
        usable_sy[:, j] = [(t, y) not in excluded for t in seg["town"]]

    # ---- per segment and year: crash totals for the past features ----
    yi = usable["year"].map({y: j for j, y in enumerate(YEARS)}).to_numpy()
    tot_w, tot_alc, dark_lit, dark_unlit = (np.zeros((n_seg, n_year)) for _ in range(4))
    np.add.at(tot_w, (usable["seg"].to_numpy(), yi), usable["w"].to_numpy())
    np.add.at(tot_alc, (usable["seg"].to_numpy(), yi), usable["alcohol"].fillna(False).astype(bool).to_numpy())
    np.add.at(dark_lit, (usable["seg"].to_numpy(), yi), usable["light_report"].eq("dark_lit").to_numpy())
    np.add.at(dark_unlit, (usable["seg"].to_numpy(), yi), usable["light_report"].eq("dark_unlit").to_numpy())
    hist_n = np.cumsum(usable_sy, axis=1) - usable_sy                   # usable years before this year
    cum = lambda a: np.cumsum(a * usable_sy, axis=1) - a * usable_sy     # sums over usable earlier years
    pw, pa, pdl, pdu = cum(tot_w), cum(tot_alc), cum(dark_lit), cum(dark_unlit)
    with np.errstate(invalid="ignore", divide="ignore"):
        past = pd.DataFrame({
            "seg": np.repeat(np.arange(n_seg, dtype=np.int32), n_year), "year": np.tile(YEARS, n_seg).astype(np.int16),
            "history_years": hist_n.ravel().astype(np.int8),
            "past_weighted_per_year": np.where(hist_n > 0, pw / hist_n, np.nan).ravel().astype(np.float32),
            "past_alcohol_per_year": np.where(hist_n > 0, pa / hist_n, np.nan).ravel().astype(np.float32),
            "past_dark_lit_share": np.where(pdl + pdu > 0, pdl / (pdl + pdu), np.nan).ravel().astype(np.float32),
        })
    past.to_csv(DATA / "past_features.csv", index=False)

    # ---- rows: usable segment-years (2020-2025) x the conditions that occurred that year ----
    agg = usable.groupby(["seg", "year", "cond"]).agg(crashes=("id_cr", "size"), weighted=("w", "sum")).reset_index()
    parts = []
    for j, y in enumerate(YEARS):
        if y == YEARS[0]:
            continue                                                     # 2019: history only
        segs = np.where(usable_sy[:, j])[0].astype(np.int32)
        h = hours[hours["year"] == y]
        part = pd.DataFrame({"seg": np.repeat(segs, len(h)), "cond": np.tile(h["cond"].to_numpy(), len(segs)).astype(np.int8),
                             "traffic_days": np.tile(h["traffic_days"].to_numpy(), len(segs)).astype(np.float32)})
        part["year"] = np.int16(y)
        parts.append(part)
    rows = pd.concat(parts, ignore_index=True)
    rows = rows.merge(agg.astype({"year": np.int16, "cond": np.int8}), on=["seg", "year", "cond"], how="left")
    rows["crashes"] = rows["crashes"].fillna(0).astype(np.int16)
    rows["weighted"] = rows["weighted"].fillna(0).astype(np.float32)
    rows["exposure"] = (seg["aadt"].to_numpy()[rows["seg"]] * rows["traffic_days"] * seg["length_m"].to_numpy()[rows["seg"]] / 1000
                        ).astype(np.float32)
    rows = rows.drop(columns="traffic_days")
    rows.to_parquet(DATA / "model_table.parquet", index=False)

    split = np.where(rows["year"] == 2025, "test", "train")
    summary = rows.assign(split=split).groupby("split").agg(rows=("seg", "size"), crashes=("crashes", "sum"),
                                                            weighted=("weighted", "sum"),
                                                            zero_rows=("crashes", lambda s: f"{(s == 0).mean():.1%}"))
    print(f"\nmodel_table.parquet: {len(rows):,} rows ({rows['seg'].nunique():,} segments x {rows['cond'].nunique()} conditions x "
          f"{rows['year'].nunique()} years 2020-2025; 2019 = history) ({time.time() - t0:.0f}s)")
    print(summary.to_string())
    print("Rows per year:", rows.groupby("year").size().to_dict())
    u = usable[usable["year"] > 2019]
    lost = int((~usable_sy[u["seg"].to_numpy(), u["year"].map({y: j for j, y in enumerate(YEARS)}).to_numpy()]).sum())
    print(f"Crashes 2020-2025 on segments whose own town-year is incomplete (border cases, not counted): {lost}")

    tr = rows[rows["year"] < 2025].merge(conds, on="cond")
    rate = lambda g: g["crashes"].sum() / g["exposure"].sum() * 1e6
    print("\nCrashes per million vehicle-km (2020-2024), adjusted for traffic and hours:")
    for col in COND:
        print(f"  {col:8s}", {k: round(rate(g), 2) for k, g in tr.groupby(col)})


if __name__ == "__main__":
    main()
