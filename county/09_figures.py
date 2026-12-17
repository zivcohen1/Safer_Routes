"""Step 9. The charts for the presentation: data exploration and result analysis.

Reads  data/model_table.parquet, data/conditions.csv, data/segment_info.csv       (step 6)
       data/reporting_check.csv, data/town_year_summary.csv                         (step 1)
       data/model_comparison.csv, data/feature_importance.csv,
       data/predictions_2025.csv, data/ceiling.json                                 (step 7)
Writes results/figures/*.png, one chart per file:
  eda_condition_rates.png   crashes per million vehicle-km in each condition (2020-2024)
  eda_busy_roads.png        busier roads: more crashes per km, fewer per car (2020-2024)
  eda_rows_with_crashes.png how rare a crash is in one row (the class imbalance)
  eda_reporting_gaps.png    towns whose police reports are missing for some years (left out)
  res_models.png            each model's error on unseen 2025 vs the baseline
  res_feature_importance.png which features the chosen model relies on (permutation importance, 2025)
  res_pred_vs_actual.png    predicted vs actual 2025 crashes per segment, in 20 groups
  res_ranking.png           ranking score vs a coin flip and vs perfect knowledge

Run: python 09_figures.py   (after 07_train_models.py; about 30 seconds)
"""
import json
import pathlib

import matplotlib
import matplotlib.ticker
import numpy as np
import pandas as pd

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / "data"
OUT = HERE / "results" / "figures"
TRAIN_YEARS = range(2020, 2025)

# Colors: one accent for what the chart is about, gray for the rest, text in ink colors (never the series color)
BLUE, GRAY, LIGHT, INK, MUTED = "#0071e3", "#a1a1a6", "#d2d2d7", "#1d1d1f", "#6e6e73"
plt.rcParams.update({
    "font.family": ["Inter", "DejaVu Sans"], "font.size": 13, "axes.edgecolor": LIGHT, "axes.labelcolor": MUTED,
    "xtick.color": MUTED, "ytick.color": MUTED, "text.color": INK, "axes.spines.top": False,
    "axes.spines.right": False, "axes.titlesize": 15, "axes.titleweight": "bold", "axes.titlelocation": "left",
    "figure.dpi": 150, "savefig.bbox": "tight", "savefig.facecolor": "white",
})
WORDS = {"day": "Daylight", "twilight": "Dusk or dawn", "dark": "Dark", "dry": "Dry", "precip": "Rain or snow",
         "morning": "Morning", "midday": "Midday", "evening": "Evening", "late_night": "Late night",
         "weekday": "Weekday", "weekend": "Weekend"}


def bars(ax, labels, values, colors, fmt, xmax=None):
    """Horizontal bars, first item on top, value written at the end of each bar."""
    y = np.arange(len(labels))[::-1]
    ax.barh(y, values, color=colors, height=0.62)
    ax.set_yticks(y, labels)
    ax.tick_params(axis="y", length=0)
    xmax = xmax or max(values) * 1.18
    ax.set_xlim(0, xmax)
    for yi, v in zip(y, values):
        ax.text(v + xmax * 0.015, yi, fmt(v), va="center", fontsize=12, color=INK)
    ax.grid(axis="x", color="#ececf0", linewidth=0.8)
    ax.set_axisbelow(True)


def save(fig, name):
    fig.savefig(OUT / name)
    plt.close(fig)
    print("wrote", OUT / name)


def condition_rates(rows, conds):
    """Crashes per million vehicle-km by each part of the condition (training years only, plain crash counts)."""
    t = rows[rows["year"].isin(TRAIN_YEARS)].merge(conds, on="cond")
    fig, axes = plt.subplots(1, 4, figsize=(16, 3.6), sharex=True)
    fig.subplots_adjust(wspace=0.75)
    for ax, (col, order, title) in zip(axes, [
            ("weather", ["dry", "precip"], "Weather"), ("light", ["day", "twilight", "dark"], "Light"),
            ("tod", ["morning", "midday", "evening", "late_night"], "Time of day"),
            ("daytype", ["weekday", "weekend"], "Day")]):
        g = t.groupby(col).agg(n=("crashes", "sum"), e=("exposure", "sum"))
        rate = (g["n"] / g["e"] * 1e6).reindex(order)
        colors = [BLUE if (col == "weather" and k == "precip") else GRAY for k in order]
        bars(ax, [WORDS[k] for k in order], rate.to_numpy(), colors, lambda v: f"{v:.2f}", xmax=2.25)
        ax.set_title(title)
    for ax in axes:
        ax.set_xlabel("crashes per million vehicle-km")
    fig.suptitle("Rain or snow raises the crash rate per km driven by about 60%; darkness barely changes it",
                 x=0.01, ha="left", fontsize=16, fontweight="bold", y=1.06)
    fig.text(0.01, -0.14, "Monmouth County, 2020-2024. Crashes divided by the driving done in that condition, so busy "
             "hours don't look dangerous just because more people drive then.", fontsize=11, color=MUTED)
    save(fig, "eda_condition_rates.png")


def busy_roads(rows, seg):
    """Per segment over 2020-2024: crashes per km per year, and crashes per million vehicle-km, by traffic band."""
    t = rows[rows["year"].isin(TRAIN_YEARS)].groupby("seg").agg(w=("crashes", "sum"), e=("exposure", "sum"))
    t = t.join(seg.set_index("seg")[["aadt", "length_m"]])
    bands = [0, 1_000, 3_000, 10_000, 20_000, np.inf]
    names = ["under 1k", "1k-3k", "3k-10k", "10k-20k", "20k+"]
    t["band"] = pd.cut(t["aadt"], bands, labels=names, right=False)
    g = t.groupby("band", observed=True).agg(w=("w", "sum"), e=("e", "sum"), km=("length_m", "sum"))
    per_km = g["w"] / (g["km"] / 1000) / len(TRAIN_YEARS)
    per_car = g["w"] / g["e"] * 1e6
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(13, 4.2))
    a1.bar(names, per_km, color=GRAY, width=0.62)
    a1.set_title("Crashes per km of road, per year")
    a2.bar(names, per_car, color=BLUE, width=0.62)
    a2.set_title("Crashes per million vehicle-km (per car)")
    for ax, vals in [(a1, per_km), (a2, per_car)]:
        ax.set_xlabel("cars per day on the road (AADT)")
        ax.tick_params(axis="x", length=0)
        ax.grid(axis="y", color="#ececf0", linewidth=0.8)
        ax.set_axisbelow(True)
        for x, v in enumerate(vals):
            ax.text(x, v * 1.02, f"{v:.1f}" if v >= 10 else f"{v:.2f}", ha="center", va="bottom", fontsize=12)
        ax.set_ylim(0, vals.max() * 1.18)
    fig.suptitle("The busiest roads have the most crashes per km, but the fewest per car", x=0.01, ha="left",
                 fontsize=16, fontweight="bold", y=1.04)
    fig.text(0.01, -0.06, "All 37,680 segments, 2020-2024. This is why the model predicts risk per "
             "vehicle-km and uses traffic as a feature.", fontsize=11, color=MUTED)
    save(fig, "eda_busy_roads.png")


def rows_with_crashes(rows):
    t = rows[rows["year"].isin(TRAIN_YEARS)]
    n = t["crashes"].clip(upper=3).value_counts().sort_index()
    labels = ["0", "1", "2", "3 or more"]
    share = (n / n.sum() * 100).reindex(range(4), fill_value=0).to_numpy()
    fig, ax = plt.subplots(figsize=(9, 3.2))
    bars(ax, labels, share, [GRAY, BLUE, BLUE, BLUE], lambda v: f"{v:.2f}%", xmax=115)
    ax.set_xlabel("share of rows (one segment, one condition, one year), 2020-2024")
    ax.set_ylabel("crashes in the row")
    ax.set_title(f"{share[0]:.1f}% of rows have no crash at all")
    save(fig, "eda_rows_with_crashes.png")


def reporting_gaps():
    chk = pd.read_csv(DATA / "reporting_check.csv")
    yr = pd.read_csv(DATA / "town_year_summary.csv")
    towns = chk["Municipality"].value_counts().index[:4]
    fig, axes = plt.subplots(1, 4, figsize=(15, 3.4), sharey=False)
    for ax, town in zip(axes, towns):
        d = yr[yr["Municipality"] == town].sort_values("year")
        dropped = set(chk.loc[chk["Municipality"] == town, "year"])
        ax.bar(d["year"], d["crashes"], color=[LIGHT if y in dropped else BLUE for y in d["year"]], width=0.7)
        ax.set_title(town.replace(", Monmouth", ""), fontsize=13)
        ax.set_xticks(d["year"], [str(y)[2:] for y in d["year"]])
        ax.tick_params(axis="x", length=0)
        ax.grid(axis="y", color="#ececf0", linewidth=0.8)
        ax.set_axisbelow(True)
    axes[0].set_ylabel("crashes reported")
    fig.suptitle(f"Missing police reports: {len(chk)} town-years found automatically and left out (light bars)",
                 x=0.01, ha="left", fontsize=16, fontweight="bold", y=1.08)
    fig.text(0.01, -0.1, "Flagged when a town's share of county crashes falls below 60% of its usual share, or before a "
             "lasting 1.8x jump. The four towns with the most flagged years are shown.", fontsize=11, color=MUTED)
    save(fig, "eda_reporting_gaps.png")


def models():
    comp = pd.read_csv(DATA / "model_comparison.csv")
    comp = comp[~comp["model"].str.startswith("Condition average")].sort_values("test_vs_baseline", ascending=False)
    chosen = pd.read_csv(DATA / "model_comparison.csv").iloc[0]["model"]
    labels = [f"{m} (chosen)" if m == chosen else m for m in comp["model"]]
    fig, ax = plt.subplots(figsize=(10, 3.8))
    bars(ax, labels, comp["test_vs_baseline"].to_numpy() * 100,
         [BLUE if m == chosen else GRAY for m in comp["model"]], lambda v: f"{v:.1f}%", xmax=25)
    ax.set_xlabel("less error (Poisson deviance) than the baseline on 2025, the unseen year")
    ax.set_title("Every tree model beats the regression; XGBoost was chosen by cross-validation")
    save(fig, "res_models.png")


def feature_importance():
    imp = pd.read_csv(DATA / "feature_importance.csv", index_col=0)["deviance_increase"].head(10)
    names = {"log_aadt": "Traffic (cars per day)", "past_weighted_per_year": "Past crashes per year",
             "length_m": "Segment length", "weather": "Weather (dry / rain or snow)",
             "intersections_per_km": "Intersections per km", "signals_per_km": "Traffic signals per km",
             "daytype": "Weekday or weekend", "tod": "Time of day", "speed_mph": "Speed limit",
             "light": "Light (day / dusk / dark)", "highway": "Road type", "town": "Town"}
    fig, ax = plt.subplots(figsize=(10, 4.6))
    vals = imp.to_numpy() * 100
    bars(ax, [names.get(k, k) for k in imp.index], vals, [BLUE] * 3 + [GRAY] * (len(vals) - 3),
         lambda v: f"+{v:.1f}%" if v >= 1 else f"+{v:.2f}%", xmax=vals.max() * 1.2)
    ax.set_xlabel("how much worse the 2025 error gets when this feature is shuffled")
    ax.set_title("Traffic and a road's own crash history carry the model")
    save(fig, "res_feature_importance.png")


def pred_vs_actual():
    """Calibration on 2025: segments sorted by prediction into 20 equal groups; each dot = a group's average."""
    p = pd.read_csv(DATA / "predictions_2025.csv")
    p["group"] = pd.qcut(p["predicted"].rank(method="first"), 20, labels=False)
    g = p.groupby("group").agg(pred=("predicted", "mean"), act=("actual", "mean"))
    fig, ax = plt.subplots(figsize=(6.4, 5.6))
    lo, hi = min(g["pred"].min(), g["act"].min()) / 1.6, max(g["pred"].max(), g["act"].max()) * 1.6
    ax.plot([lo, hi], [lo, hi], color=LIGHT, linewidth=2, zorder=1)
    ax.text(hi / 1.5, hi / 6, "perfect\n(actual = predicted)", color=MUTED, ha="center", fontsize=11)
    ax.scatter(g["pred"], g["act"], s=70, color=BLUE, edgecolor="white", linewidth=2, zorder=2)
    ax.set_xscale("log")
    ax.set_yscale("log")
    ax.set_xlim(lo, hi)
    ax.set_ylim(lo, hi)
    plain = matplotlib.ticker.FuncFormatter(lambda v, _: f"{v:g}")
    ax.xaxis.set_major_formatter(plain)
    ax.yaxis.set_major_formatter(plain)
    ax.set_xlabel("predicted weighted crashes per segment, 2025")
    ax.set_ylabel("actual weighted crashes per segment, 2025")
    ax.grid(color="#ececf0", linewidth=0.8)
    ax.set_axisbelow(True)
    ax.set_title("Predicted vs actual on unseen 2025")
    ax.text(0, -0.2, f"{len(p):,} segments in 20 equal groups by prediction; each dot is a group's average (log scales).",
            transform=ax.transAxes, fontsize=10.5, color=MUTED)
    save(fig, "res_pred_vs_actual.png")


def ranking():
    comp = pd.read_csv(DATA / "model_comparison.csv").iloc[0]
    ceiling = json.loads((DATA / "ceiling.json").read_text())["ceiling_ranking"]
    labels = ["Coin flip", "Our model on 2025", "Our model on training years", "Perfect knowledge (simulated)"]
    vals = [50, comp["test_ranking"] * 100, comp["train2024_ranking"] * 100, ceiling * 100]
    fig, ax = plt.subplots(figsize=(10, 3.4))
    bars(ax, labels, vals, [GRAY, BLUE, GRAY, LIGHT], lambda v: f"{v:.1f}%", xmax=100)
    ax.set_xlabel("pairs of segments ranked correctly: which one had more crashes per car")
    ax.set_title(f"{vals[1]:.1f}% is {(vals[1] - 50) / (vals[3] - 50):.0%} of the way from a coin flip to perfect")
    save(fig, "res_ranking.png")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    rows = pd.read_parquet(DATA / "model_table.parquet")
    rows = rows[rows["exposure"] > 0]
    conds = pd.read_csv(DATA / "conditions.csv")
    seg = pd.read_csv(DATA / "segment_info.csv", usecols=["aadt", "length_m"])
    seg["seg"] = np.arange(len(seg), dtype=np.int32)
    condition_rates(rows, conds)
    busy_roads(rows, seg)
    rows_with_crashes(rows)
    reporting_gaps()
    models()
    feature_importance()
    pred_vs_actual()
    ranking()


if __name__ == "__main__":
    main()
