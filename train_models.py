"""Train and compare the crash-risk models, test them on 2025, and label the 16 routes.

Reads, from this folder: model_table.csv, segments.csv, route_segments.csv
Writes:
    model_comparison.csv   every model's scores (tuning year 2024, test year 2025)
    predictions_2025.csv   predicted vs actual weighted crashes per segment in 2025 (best model)
    route_risk.csv         each route's risk and Safe / Caution / Dangerous label in every condition

How the models see the problem (all are scored the same way, on predicted weighted crash counts):
    rate models    predict crashes per vehicle-km and are fit with exposure as the weight, which is the same
                   as a Poisson model with log(exposure) as an offset:
                   condition average (baseline), Poisson regression, random forest, gradient boosting,
                   and XGBoost if it is installed (pip install xgboost)
    KNN            predicts the count from the most similar rows (road, condition and exposure)
Tuning: each model's settings are picked by training on 2020-2023 and checking on 2024.
The best model on 2024 is then refit on 2020-2024 and tested once on 2025, which no step has seen.
"""
import pathlib
import warnings

import numpy as np
import pandas as pd
from scipy.stats import spearmanr
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.linear_model import PoissonRegressor
from sklearn.metrics import mean_absolute_error, mean_poisson_deviance, mean_squared_error, r2_score
from sklearn.neighbors import KNeighborsRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

warnings.filterwarnings("ignore", category=UserWarning)
HERE = pathlib.Path(__file__).resolve().parent
TARGET = "crashes_weighted"
COND = ["light", "weather", "tod", "daytype"]
CAT = ["highway", "town"] + COND
NUM = ["length_m", "lanes_n", "speed_mph", "oneway_n", "log_aadt", "year", "history_years",
       "past_weighted_per_year", "past_alcohol_per_year", "past_dark_lit_share"]
VALID_YEAR, TEST_YEAR = 2024, 2025
EXAMPLES = {"weekday midday, daylight, dry": ("day", "dry", "midday", "weekday"),
            "weekend late night, dark, rain": ("dark", "precip", "late_night", "weekend")}


def prep(extra_num=()):
    num = list(NUM) + list(extra_num)
    return ColumnTransformer([
        ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), CAT),
        ("num", Pipeline([("fill", SimpleImputer(strategy="median", add_indicator=True)),
                          ("scale", StandardScaler())]), num)])


class RateModel:
    """Predicts crashes per million vehicle-km; fit with exposure as sample weight (= Poisson with an offset).
    Rates are kept per MILLION vehicle-km so the numbers are near 1, which the solvers need."""
    def __init__(self, estimator):
        self.pipe = Pipeline([("prep", prep()), ("model", estimator)])

    def fit(self, d):
        mvk = d["exposure"] / 1e6
        self.pipe.fit(d, d[TARGET] / mvk, model__sample_weight=mvk)
        return self

    def counts(self, d):
        return np.clip(self.pipe.predict(d), 1e-12, None) * d["exposure"] / 1e6


class KNNModel:
    """Predicts the count as the average of the k most similar rows (road, condition, log exposure)."""
    def __init__(self, k):
        self.pipe = Pipeline([("prep", prep(["log_exposure"])),
                              ("model", KNeighborsRegressor(n_neighbors=k, weights="distance"))])

    def fit(self, d):
        self.pipe.fit(d, d[TARGET])
        return self

    def counts(self, d):
        return np.clip(self.pipe.predict(d), 1e-12, None)


class ConditionAverage:
    """Baseline: one crash rate per condition, the same on every road."""
    def fit(self, d):
        g = d.groupby(COND)
        self.rates = g[TARGET].sum() / g["exposure"].sum()
        self.overall = d[TARGET].sum() / d["exposure"].sum()
        return self

    def counts(self, d):
        key = pd.MultiIndex.from_frame(d[COND])
        return np.clip(self.rates.reindex(key).fillna(self.overall).to_numpy(), 1e-12, None) * d["exposure"]


def candidates():
    grid = {
        "Condition average (baseline)": [({}, ConditionAverage)],
        "Poisson regression": [({"alpha": a}, lambda a=a: RateModel(PoissonRegressor(alpha=a, max_iter=2000)))
                               for a in [1e-4, 1e-3, 1e-2, 1e-1]],
        "Random forest": [({"min_samples_leaf": m}, lambda m=m: RateModel(RandomForestRegressor(
            criterion="poisson", n_estimators=200, min_samples_leaf=m, max_features=0.5, n_jobs=-1, random_state=0)))
            for m in [5, 20, 50]],
        "Gradient boosting": [({"learning_rate": lr, "min_samples_leaf": m}, lambda lr=lr, m=m: RateModel(
            HistGradientBoostingRegressor(loss="poisson", learning_rate=lr, max_iter=300, min_samples_leaf=m,
                                          early_stopping=False, random_state=0)))
            for lr, m in [(0.05, 20), (0.05, 50), (0.1, 50)]],
        "KNN": [({"k": k}, lambda k=k: KNNModel(k)) for k in [10, 25, 50]],
    }
    try:
        from xgboost import XGBRegressor
        grid["XGBoost"] = [({"max_depth": md}, lambda md=md: RateModel(XGBRegressor(
            objective="count:poisson", n_estimators=400, learning_rate=0.05, max_depth=md, subsample=0.8,
            colsample_bytree=0.8, random_state=0))) for md in [3, 5]]
    except ImportError:
        print("(XGBoost not installed: pip install xgboost to add it to the comparison)")
    return grid


def scores(y, pred, prefix=""):
    pred = np.clip(np.asarray(pred, dtype=float), 1e-9, None)
    return {f"{prefix}MAE": mean_absolute_error(y, pred), f"{prefix}RMSE": mean_squared_error(y, pred) ** 0.5,
            f"{prefix}R2": r2_score(y, pred), f"{prefix}Poisson_deviance": mean_poisson_deviance(y, pred)}


def main():
    t = pd.read_csv(HERE / "model_table.csv")
    t = t[t["exposure"] > 0].copy()
    t["log_aadt"] = np.log(t["aadt"])
    t["log_exposure"] = np.log(t["exposure"])
    train = t[t["split"] == "train"]
    fit_part, valid = train[train["year"] < VALID_YEAR], train[train["year"] == VALID_YEAR]
    test = t[t["split"] == "test"]
    print(f"Rows: train {len(train):,} (2020-2024), test {len(test):,} (2025); "
          f"weighted crashes: train {train[TARGET].sum():.0f}, test {test[TARGET].sum():.0f}")

    results, fitted = [], {}
    for name, options in candidates().items():
        best = None
        for params, make in options:                     # tune on 2024 (trained on 2020-2023)
            dev = mean_poisson_deviance(valid[TARGET], np.clip(make().fit(fit_part).counts(valid), 1e-9, None))
            if best is None or dev < best[0]:
                best = (dev, params, make)
        dev, params, make = best
        model = make().fit(train)                        # refit on 2020-2024
        fitted[name] = model
        pred = model.counts(test)
        seg = test.assign(pred=pred).groupby("segment_id")[[TARGET, "pred"]].sum()
        k = max(1, round(len(seg) * 0.1))
        overlap = len(set(seg[TARGET].nlargest(k).index) & set(seg["pred"].nlargest(k).index)) / k
        row = {"model": name, "settings": params, "valid_deviance_2024": dev}
        row.update(scores(test[TARGET], pred, "test_"))
        row.update({"segment_R2": r2_score(seg[TARGET], seg["pred"]),
                    "segment_rank_corr": spearmanr(seg[TARGET], seg["pred"]).statistic, "top10pct_overlap": overlap})
        results.append(row)
        print(f"  {name:30s} tuned {params} | 2024 deviance {dev:.3f} | 2025 deviance {row['test_Poisson_deviance']:.3f}")

    comp = pd.DataFrame(results).sort_values("valid_deviance_2024")
    comp.to_csv(HERE / "model_comparison.csv", index=False)
    print("\nModel comparison (test year 2025; lower deviance, MAE and RMSE are better; higher R2 is better):")
    show = ["model", "valid_deviance_2024", "test_Poisson_deviance", "test_MAE", "test_RMSE", "test_R2",
            "segment_R2", "segment_rank_corr", "top10pct_overlap"]
    print(comp[show].round(3).to_string(index=False))

    best_name = comp.iloc[0]["model"]                    # chosen on 2024, never on 2025
    best = fitted[best_name]
    print(f"\nBest model (chosen on 2024): {best_name}")
    seg = test.assign(predicted=best.counts(test)).groupby("segment_id").agg(
        road_name=("road_name", "first"), actual=(TARGET, "sum"), predicted=("predicted", "sum"))
    seg.sort_values("predicted", ascending=False).to_csv(HERE / "predictions_2025.csv")

    # What drives the predictions: how much worse the 2025 deviance gets when one feature is shuffled
    rng = np.random.default_rng(0)
    base = mean_poisson_deviance(test[TARGET], np.clip(best.counts(test), 1e-9, None))
    worse = {}
    for col in CAT + NUM:
        devs = []
        for _ in range(5):
            shuffled = test.copy()
            shuffled[col] = rng.permutation(shuffled[col].to_numpy())
            devs.append(mean_poisson_deviance(test[TARGET], np.clip(best.counts(shuffled), 1e-9, None)))
        worse[col] = np.mean(devs) / base - 1
    order = pd.Series(worse).sort_values(ascending=False)
    print("Most important features (how much worse the 2025 deviance gets when the feature is shuffled):")
    print(order.head(8).map(lambda v: f"{v:+.0%}").to_string())

    # ---- Route risk: expected weighted crashes per million trips, in every condition ----
    seg_info = pd.read_csv(HERE / "segments.csv")[["segment_id", "length_m"]]
    links = pd.read_csv(HERE / "route_segments.csv")
    latest = t.sort_values("year").groupby(["segment_id"] + COND).tail(1).copy()   # every segment, latest data
    latest["year"] = TEST_YEAR
    latest["rate"] = best.counts(latest) / latest["exposure"]                     # crashes per vehicle-km
    risk = links[["route", "trip", "segment_id"]].merge(latest[["segment_id", "rate"] + COND], on="segment_id") \
                                                 .merge(seg_info, on="segment_id")
    risk["risk"] = risk["rate"] * risk["length_m"] / 1000 * 1e6
    route = risk.groupby(["route", "trip"] + COND).agg(risk=("risk", "sum"), km=("length_m", lambda m: m.sum() / 1000)) \
                .reset_index()
    # Labels use risk PER KM, so a long trip is not "Dangerous" just for being long.
    # Within each trip, the options are also compared directly on risk per trip (same start and end).
    route["risk_per_km"] = route["risk"] / route["km"]
    low, high = route["risk_per_km"].quantile([1 / 3, 2 / 3])
    route["label"] = np.select([route["risk_per_km"] <= low, route["risk_per_km"] <= high],
                               ["Safe", "Caution"], "Dangerous")
    best_option = route.groupby(["trip"] + COND)["risk"].transform("min")
    route["safest_option"] = np.where(route["risk"] == best_option, "<- safest", "")
    route.to_csv(HERE / "route_risk.csv", index=False)
    print(f"\nRoute labels by risk per km: Safe up to {low:.2f}, Caution up to {high:.2f}, Dangerous above "
          "(cutoffs = thirds of all route x condition values). risk = expected weighted crashes per million trips")
    for title, values in EXAMPLES.items():
        ex = route[(route[COND] == pd.Series(values, index=COND)).all(axis=1)]
        if ex.empty:
            continue
        print(f"\n{title}:")
        print(ex[["route", "trip", "km", "risk", "risk_per_km", "label", "safest_option"]].round(2).to_string(index=False))


if __name__ == "__main__":
    main()
