"""Extra checks on the models (run after build_model_table.py and train_models.py).

Reads model_table.csv from this folder and uses the same models and settings grid as train_models.py.
Writes check_fit_output.txt with three checks:

1. Training vs test fit (the "is it overfitting?" check). For every model, the same score on the
   data it learned from (2020-2024) and on unseen 2025:
     - explained:  share of the variation in crash counts the model explains (D2 for Poisson deviance,
                   the count version of R2; 100% = perfect, 0% = no better than one average count)
     - ranking:    pick two road segments at random; how often does the model correctly say which one had
                   the higher crash rate per vehicle-km? (50% = coin flip, 100% = always right)
   A small gap between training and test means the model is not overfitting.
2. Models alone vs together: the average of random forest and XGBoost, judged on 2024 like every model.
3. What if 2019 were also used for training (its rows have no earlier years, so no "past crashes")?
"""
import pathlib
import warnings

import numpy as np
import pandas as pd
from sklearn.metrics import d2_tweedie_score, mean_poisson_deviance

from train_models import TARGET, candidates

warnings.filterwarnings("ignore")
HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "check_fit_output.txt"
lines = []


def log(text=""):
    print(text)
    lines.append(str(text))


def clip(p):
    return np.clip(np.asarray(p, dtype=float), 1e-9, None)


def explained(d, pred):
    return d2_tweedie_score(d[TARGET], clip(pred), power=1)


def ranking(d, pred, by):
    """Share of segment pairs (with different actual rates) that the model orders correctly."""
    g = d.assign(pred=clip(pred)).groupby(by)[[TARGET, "pred", "exposure"]].sum()
    a = (g[TARGET] / g["exposure"]).to_numpy()
    p = (g["pred"] / g["exposure"]).to_numpy()
    da, dp = np.subtract.outer(a, a), np.subtract.outer(p, p)
    pairs = np.triu(da != 0, 1)
    good = (np.sign(da) == np.sign(dp)) & (dp != 0)
    tie = dp == 0
    return (good[pairs].sum() + 0.5 * tie[pairs].sum()) / pairs.sum()


def run(t, train_years, label):
    train = t[t["year"].isin(train_years)]
    fit_part, valid = train[train["year"] < 2024], train[train["year"] == 2024]
    test = t[t["year"] == 2025]
    log(f"\n=== {label}: training rows {len(train):,} ({min(train_years)}-{max(train_years)}), "
        f"test rows {len(test):,} (2025) ===")
    rows, fitted, valid_pred = [], {}, {}
    for name, options in candidates().items():
        best = None
        for params, make in options:                          # tune on 2024, exactly as train_models.py
            m = make().fit(fit_part)
            pv = m.counts(valid)
            dev = mean_poisson_deviance(valid[TARGET], clip(pv))
            if best is None or dev < best[0]:
                best = (dev, params, make, pv)
        dev, params, make, pv = best
        valid_pred[name] = pv
        model = make().fit(train)                             # refit on all training years
        fitted[name] = model
        ptr, pte = model.counts(train), model.counts(test)
        rows.append({"model": name, "2024 deviance (choosing)": dev,
                     "explained: training": explained(train, ptr), "explained: 2025 test": explained(test, pte),
                     "ranking: training": ranking(train, ptr, ["segment_id", "year"]),
                     "ranking: 2025 test": ranking(test, pte, "segment_id"),
                     "2025 deviance": mean_poisson_deviance(test[TARGET], clip(pte))})
    # models together: average of random forest and XGBoost, judged on 2024 like the others
    if "XGBoost" in fitted:
        pv = (valid_pred["Random forest"] + valid_pred["XGBoost"]) / 2
        ptr = (fitted["Random forest"].counts(train) + fitted["XGBoost"].counts(train)) / 2
        pte = (fitted["Random forest"].counts(test) + fitted["XGBoost"].counts(test)) / 2
        rows.append({"model": "Average of RF + XGBoost", "2024 deviance (choosing)": mean_poisson_deviance(valid[TARGET], clip(pv)),
                     "explained: training": explained(train, ptr), "explained: 2025 test": explained(test, pte),
                     "ranking: training": ranking(train, ptr, ["segment_id", "year"]),
                     "ranking: 2025 test": ranking(test, pte, "segment_id"),
                     "2025 deviance": mean_poisson_deviance(test[TARGET], clip(pte))})
    r = pd.DataFrame(rows).sort_values("2024 deviance (choosing)")
    show = r.copy()
    for c in show.columns:
        if c.startswith(("explained", "ranking")):
            show[c] = (100 * show[c]).round(1).astype(str) + "%"
        elif c != "model":
            show[c] = show[c].round(3)
    log(show.to_string(index=False))
    log(f"Chosen on 2024: {r.iloc[0]['model']}")
    return r


def main():
    t = pd.read_csv(HERE / "model_table.csv")
    t = t[t["exposure"] > 0].copy()
    t["log_aadt"] = np.log(t["aadt"])
    t["log_exposure"] = np.log(t["exposure"])
    log(__doc__.strip())
    a = run(t, [2020, 2021, 2022, 2023, 2024], "As used: train 2020-2024 (2019 only feeds past-crash features)")
    b = run(t, [2019, 2020, 2021, 2022, 2023, 2024], "Experiment: train 2019-2024 (2019 rows have no past crashes)")
    rf_a = a.set_index("model").loc["Random forest"]
    rf_b = b.set_index("model").loc["Random forest"]
    log(f"\nRandom forest, 2025 deviance: {rf_a['2025 deviance']:.3f} without 2019 vs {rf_b['2025 deviance']:.3f} with 2019 "
        "(lower is better)")
    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
