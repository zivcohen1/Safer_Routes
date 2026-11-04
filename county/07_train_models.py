"""Step 7. Train and compare the crash-risk models with cross-validation by year, then test once on 2025.

Reads  data/model_table.parquet, data/segment_info.csv, data/past_features.csv, data/conditions.csv
Writes data/model_comparison.csv   every model: settings, cross-validation score, 2025 test scores, training scores
       data/feature_importance.csv
       data/predictions_2025.csv   predicted vs actual 2025 weighted crashes per segment (chosen model)
       data/chosen_model.pkl       the chosen model, refit on 2020-2024 (used by 08_export_for_app.py)

What is new compared with the pilot (train_models.py):
  * Cross-validation by year (forward chaining) instead of one tuning year:
        fold 1: learn 2020-2021, check 2022 | fold 2: learn 2020-2022, check 2023 | fold 3: learn 2020-2023, check 2024
    Each model's settings AND the choice of model use the AVERAGE of the three checks. Then the chosen settings are
    refit on 2020-2024 and tested once on 2025, which no step has seen.
  * Millions of rows, 99% of them without a crash. To keep training fast, every row with a crash is kept and a random
    5% of the rows without one are kept with 20x the weight. In a Poisson model a zero row only says "this much
    driving, no crash", so this keeps the totals the same on average (the standard "zero subsampling" trick).
    All scores are computed on ALL rows of the checking year, never on the sample.
  * KNN is left out: it was the worst model in the pilot (it memorized its training data) and it cannot search
    millions of rows in reasonable time.
Same as the pilot: the target is the severity-weighted crash count, every model except the baseline predicts the
crash RATE per vehicle-km with exposure as the weight (= Poisson with an exposure offset), scored by Poisson deviance.
"""
import json
import pathlib
import pickle
import time
import warnings

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import PoissonRegressor
from sklearn.metrics import mean_poisson_deviance
from xgboost import XGBRegressor

warnings.filterwarnings("ignore")
HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / "data"
FOLDS = [(range(2020, 2022), 2022), (range(2020, 2023), 2023), (range(2020, 2024), 2024)]
TRAIN_YEARS, TEST_YEAR = range(2020, 2025), 2025
ZERO_KEEP = 0.05
SEED = 0
CAT = ["highway", "town", "light", "weather", "tod", "daytype"]
NUM = ["length_m", "lanes_n", "speed_mph", "oneway", "divided", "log_aadt", "intersections_per_km", "signals_per_km",
       "curviness", "year", "history_years", "past_weighted_per_year", "past_alcohol_per_year", "past_dark_lit_share"]


def load():
    rows = pd.read_parquet(DATA / "model_table.parquet")
    seg = pd.read_csv(DATA / "segment_info.csv", keep_default_na=False, na_values=[""])
    seg["seg"] = np.arange(len(seg), dtype=np.int32)
    seg["oneway"] = seg["oneway"].astype(str).str.lower().eq("true").astype(np.float32)
    seg["divided"] = seg["divided"].astype(str).str.lower().eq("true").astype(np.float32)
    seg["log_aadt"] = np.log(seg["aadt"].clip(lower=50))
    conds = pd.read_csv(DATA / "conditions.csv")
    past = pd.read_csv(DATA / "past_features.csv")
    rows = rows[rows["exposure"] > 0].reset_index(drop=True)
    return rows, seg, conds, past


class Features:
    """Turns (row index table) into a numeric matrix: category codes for trees, one-hot for the Poisson regression."""
    def __init__(self, seg, conds, past):
        self.seg, self.conds = seg, conds
        self.past = past.set_index(["seg", "year"])
        self.levels = {c: sorted(pd.concat([seg[c] if c in seg else conds[c]]).astype(str).unique()) for c in CAT}

    def frame(self, rows):
        f = rows[["seg", "cond", "year"]].copy()
        s = self.seg.iloc[f["seg"].to_numpy()].reset_index(drop=True)
        c = self.conds.set_index("cond").loc[f["cond"].to_numpy()].reset_index(drop=True)
        idx = pd.MultiIndex.from_arrays([f["seg"].to_numpy(), f["year"].to_numpy()])
        p = self.past.reindex(idx).reset_index(drop=True)
        out = pd.DataFrame(index=range(len(f)))
        for col in CAT:
            src = s[col] if col in s else c[col]
            out[col] = pd.Categorical(src.astype(str), categories=self.levels[col])
        for col in NUM:
            out[col] = (p[col] if col in p else (f[col] if col in f else s[col])).astype(np.float32).to_numpy()
        return out

    def codes(self, rows, X=None):
        X = (self.frame(rows) if X is None else X).copy()
        for col in CAT:
            X[col] = X[col].cat.codes.astype(np.float32)
        return X.fillna(-1).to_numpy(np.float32)

    def onehot(self, rows, X=None):
        X = self.frame(rows) if X is None else X
        num = X[NUM].copy()
        for col in NUM:                                         # missing -> median + an indicator
            miss = num[col].isna()
            if miss.any():
                num[col + "_missing"] = miss.astype(np.float32)
                num[col] = num[col].fillna(self.medians.get(col, 0.0))
        num = (num - self.mu.reindex(num.columns).fillna(0)) / self.sd.reindex(num.columns).fillna(1)
        dummies = pd.get_dummies(X[CAT], dtype=np.float32)
        return pd.concat([num.reset_index(drop=True), dummies], axis=1).reindex(columns=self.columns, fill_value=0).to_numpy(np.float32)

    def fit_scaling(self, rows):
        X = self.frame(rows)
        num = X[NUM].copy()
        self.medians = num.median().to_dict()
        for col in NUM:
            if num[col].isna().any():
                num[col + "_missing"] = num[col].isna().astype(np.float32)
            num[col] = num[col].fillna(self.medians[col])
        self.mu, self.sd = num.mean(), num.std().replace(0, 1)
        num = (num - self.mu) / self.sd
        self.columns = list(num.columns) + list(pd.get_dummies(X[CAT], dtype=np.float32).columns)
        return self


def sample(rows, rng):
    """All rows with a crash + ZERO_KEEP of the rest, weighted 1/ZERO_KEEP."""
    keep = (rows["crashes"] > 0).to_numpy() | (rng.random(len(rows)) < ZERO_KEEP)
    s = rows[keep].reset_index(drop=True)
    s["w"] = np.where(s["crashes"] > 0, 1.0, 1.0 / ZERO_KEEP).astype(np.float32)
    return s


class RateModel:
    def __init__(self, est, encoding):
        self.est, self.encoding = est, encoding

    def fit(self, rows, F):
        mvk = rows["exposure"].to_numpy() / 1e6
        X = F.onehot(rows) if self.encoding == "onehot" else F.codes(rows)
        self.est.fit(X, rows["weighted"].to_numpy() / mvk, sample_weight=mvk * rows["w"].to_numpy())
        return self

    def counts(self, rows, F, chunk=600_000, frame=None):
        out = np.empty(len(rows))
        for a in range(0, len(rows), chunk):
            part = rows.iloc[a:a + chunk]
            fr = None if frame is None else frame.iloc[a:a + chunk]
            X = F.onehot(part, fr) if self.encoding == "onehot" else F.codes(part, fr)
            rate = np.nan_to_num(self.est.predict(X), nan=1e-9, posinf=1e4)       # guard against numeric overflow
            out[a:a + chunk] = np.clip(rate, 1e-9, 1e4) * part["exposure"].to_numpy() / 1e6
        return out


class ConditionAverage:
    def fit(self, rows, F):
        g = rows.assign(ww=rows["weighted"] * rows["w"], ee=rows["exposure"] * rows["w"]).groupby("cond")
        self.rates = g["ww"].sum() / g["ee"].sum()
        return self

    def counts(self, rows, F, frame=None):
        return np.clip(rows["cond"].map(self.rates).fillna(self.rates.mean()).to_numpy(), 1e-12, None) * rows["exposure"].to_numpy()


def candidates():
    return {
        "Condition average (baseline)": [({}, lambda: ConditionAverage())],
        "Poisson regression": [({"alpha": a}, lambda a=a: RateModel(PoissonRegressor(alpha=a, max_iter=300), "onehot"))
                               for a in [1e-3, 1e-2, 1e-1]],
        "Random forest": [({"min_samples_leaf": m}, lambda m=m: RateModel(RandomForestRegressor(
            criterion="poisson", n_estimators=100, min_samples_leaf=m, max_features=0.5, max_samples=0.5, n_jobs=-1,
            random_state=SEED), "codes")) for m in [20, 50, 100]],
        "Gradient boosting": [({"learning_rate": lr, "min_samples_leaf": m}, lambda lr=lr, m=m: RateModel(
            HistGradientBoostingRegressor(loss="poisson", learning_rate=lr, max_iter=300, min_samples_leaf=m,
                                          l2_regularization=1.0, early_stopping=False, random_state=SEED), "codes"))
            for lr, m in [(0.05, 50), (0.1, 100)]],
        "XGBoost": [({"max_depth": d}, lambda d=d: RateModel(XGBRegressor(
            objective="count:poisson", n_estimators=400, learning_rate=0.05, max_depth=d, subsample=0.8,
            colsample_bytree=0.8, tree_method="hist", n_jobs=2, random_state=SEED), "codes")) for d in [4, 6]],
    }


def d2(y, mu):
    """Share of the deviance explained vs one average rate per... (D^2 against predicting the mean count)."""
    return 1 - mean_poisson_deviance(y, mu) / mean_poisson_deviance(y, np.full_like(mu, y.mean()))


def ranking(seg_y, seg_mu, seg_expo, rng, n_pairs=400_000):
    """Pick two segments at random: how often does the model order their crash rate per vehicle-km correctly?
    Pairs with equal observed rates are skipped; equal predictions count as half."""
    obs = seg_y / seg_expo
    pred = seg_mu / seg_expo
    i, j = rng.integers(0, len(obs), n_pairs), rng.integers(0, len(obs), n_pairs)
    m = obs[i] != obs[j]
    i, j = i[m], j[m]
    right = np.sign(obs[i] - obs[j]) == np.sign(pred[i] - pred[j])
    tie = pred[i] == pred[j]
    return float((right & ~tie).mean() + 0.5 * tie.mean())


def segment_scores(rows, mu, rng):
    g = rows.assign(mu=mu).groupby("seg").agg(y=("weighted", "sum"), mu=("mu", "sum"), e=("exposure", "sum"))
    return g


def main():
    t0 = time.time()
    rng = np.random.default_rng(SEED)
    rows, seg, conds, past = load()
    F = Features(seg, conds, past)
    print(f"Rows: {len(rows):,} | segments {rows['seg'].nunique():,} | crash rows {(rows['crashes'] > 0).sum():,} "
          f"({(rows['crashes'] > 0).mean():.2%})")
    train_all = rows[rows["year"].isin(TRAIN_YEARS)]
    test = rows[rows["year"] == TEST_YEAR].reset_index(drop=True)
    F.fit_scaling(sample(train_all, rng).sample(200_000, random_state=SEED, replace=True))

    samples = {k: sample(rows[rows["year"].isin(list(fit_years))], np.random.default_rng(SEED + k))
               for k, (fit_years, _) in enumerate(FOLDS)}
    checks = {k: rows[rows["year"] == y].reset_index(drop=True) for k, (_, y) in enumerate(FOLDS)}
    results, fitted = [], {}
    for name, options in candidates().items():
        best = None
        for params, make in options:
            devs = []
            for k in range(len(FOLDS)):
                m = make().fit(samples[k], F)
                devs.append(mean_poisson_deviance(checks[k]["weighted"], np.clip(m.counts(checks[k], F), 1e-9, None)))
            cv = float(np.mean(devs))
            print(f"  {name:30s} {json.dumps(params):40s} CV deviance {cv:.4f} (folds {', '.join(f'{d:.4f}' for d in devs)}) "
                  f"[{time.time() - t0:.0f}s]", flush=True)
            if best is None or cv < best[0]:
                best = (cv, params, make, devs)
        cv, params, make, devs = best
        train_sample = sample(train_all, np.random.default_rng(SEED + 9))
        model = make().fit(train_sample, F)
        fitted[name] = model
        mu = model.counts(test, F)
        seg_t = segment_scores(test, mu, rng)
        k = max(1, round(len(seg_t) * 0.01))
        top = len(set(seg_t["y"].nlargest(k).index) & set(seg_t["mu"].nlargest(k).index)) / k
        # training fit, on the training years themselves (all rows of 2024, the last training year, to keep it fast)
        last = rows[rows["year"] == 2024].reset_index(drop=True)
        mu_tr = model.counts(last, F)
        seg_tr = segment_scores(last, mu_tr, rng)
        results.append({
            "model": name, "settings": json.dumps(params), "cv_deviance": cv,
            "cv_fold_deviances": json.dumps([round(d, 4) for d in devs]),
            "test_deviance": mean_poisson_deviance(test["weighted"], np.clip(mu, 1e-9, None)),
            "test_D2": d2(test["weighted"].to_numpy(), mu), "train2024_D2": d2(last["weighted"].to_numpy(), mu_tr),
            "test_ranking": ranking(seg_t["y"].to_numpy(), seg_t["mu"].to_numpy(), seg_t["e"].to_numpy(), rng),
            "train2024_ranking": ranking(seg_tr["y"].to_numpy(), seg_tr["mu"].to_numpy(), seg_tr["e"].to_numpy(), rng),
            "test_top1pct_found": top,
        })
        print(f"  -> {name}: chosen {params}, 2025 deviance {results[-1]['test_deviance']:.4f}, "
              f"ranking {results[-1]['test_ranking']:.3f} [{time.time() - t0:.0f}s]", flush=True)

    comp = pd.DataFrame(results).sort_values("cv_deviance")
    base = comp.set_index("model").loc["Condition average (baseline)", "test_deviance"]
    comp["test_vs_baseline"] = 1 - comp["test_deviance"] / base
    comp.to_csv(DATA / "model_comparison.csv", index=False)
    best_name = comp.iloc[0]["model"]
    best = fitted[best_name]
    print(f"\nChosen by cross-validation (never by 2025): {best_name}")
    show = comp.drop(columns=["cv_fold_deviances"]).round(4)
    print(show.to_string(index=False))

    # the ceiling: if the chosen model's predictions were the TRUE risks, and one year of crashes happened at random,
    # what ranking score would a perfect model get?
    mu = best.counts(test, F)
    seg_t = segment_scores(test, mu, rng)
    sims = []
    for _ in range(5):
        y_sim = rng.poisson(seg_t["mu"].to_numpy() / 2.2) * 2.2                  # ~2.2 = average weight per crash
        sims.append(ranking(y_sim, seg_t["mu"].to_numpy(), seg_t["e"].to_numpy(), rng))
    print(f"Ceiling: a model that knew every segment's true risk would rank about {np.mean(sims):.1%} of pairs correctly "
          f"on one year of crashes (ours: {comp.iloc[0]['test_ranking']:.1%})")
    (DATA / "ceiling.json").write_text(json.dumps({"ceiling_ranking": float(np.mean(sims))}))

    pred = seg_t.rename(columns={"y": "actual", "mu": "predicted", "e": "exposure_vkm"})
    pred.insert(0, "segment_id", seg["segment_id"].to_numpy()[pred.index])
    pred.sort_values("predicted", ascending=False).to_csv(DATA / "predictions_2025.csv")

    # permutation importance on a 600,000-row sample of 2025: shuffle one feature, see how much worse the deviance gets
    sub = test.sample(min(600_000, len(test)), random_state=SEED).reset_index(drop=True)
    Xf = F.frame(sub)
    base_dev = mean_poisson_deviance(sub["weighted"], np.clip(best.counts(sub, F, frame=Xf), 1e-9, None))
    imp = {}
    for col in CAT + NUM:
        Xs = Xf.copy()
        Xs[col] = Xs[col].to_numpy()[rng.permutation(len(Xs))]
        if isinstance(Xf[col].dtype, pd.CategoricalDtype):
            Xs[col] = pd.Categorical(Xs[col], categories=Xf[col].cat.categories)
        imp[col] = mean_poisson_deviance(sub["weighted"], np.clip(best.counts(sub, F, frame=Xs), 1e-9, None)) / base_dev - 1
    imp = pd.Series(imp).sort_values(ascending=False)
    imp.rename("deviance_increase").to_csv(DATA / "feature_importance.csv")
    print("Most important features (2025 deviance increase when shuffled):")
    print(imp.head(10).map(lambda v: f"{v:+.1%}").to_string())
    with open(DATA / "chosen_model.pkl", "wb") as f:
        pickle.dump({"name": best_name, "model": best, "features": F}, f)
    print(f"Done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
