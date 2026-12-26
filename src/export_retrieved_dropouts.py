"""Weekly check of the missing-at-random assumption using retrieved-dropout outcomes.

Patients who discontinued early were asked back for a RETRIEVAL visit (VISITNUM 201, around
Week 24; none of them has a regular Week 24 score). Their outcomes are real, so they show how
dropouts actually fared. At each cutoff, using only records available by then and no treatment
labels, we fit the pooled (blinded) analogue of the imputation model to completers and predict
each retrieved patient's Week 24 outcome from baseline and recorded Week 8/16 values. A positive
observed-minus-predicted difference means dropouts did worse than missing at random predicts.

The forecasts themselves still treat these patients as missing; this is a diagnostic.
Run from src/: python3 export_retrieved_dropouts.py
"""
from pathlib import Path
import json

import numpy as np
import pandas as pd

import forecast_engine as fe

ROOT = Path(__file__).resolve().parents[1]
OUT = fe.EXPORTS / "dashboard/retrieved_dropouts.json"
ENDPOINTS = {"adas_cog_11": ("qsco.xpt", "ACTOT"), "cibic_plus": ("qsgi.xpt", "CIBIC"), "npi_x_9": ("qsni.xpt", "NPTOT")}
VISITS = {3: "baseline", 8: "week8", 10: "week16", 12: "week24", 201: "retrieval"}
MIN_COMPLETERS = 10


def wide(q, cutoff):
    q = q[q.available_date <= cutoff]
    w = q.pivot_table(index="USUBJID", columns="VISITNUM", values="QSSTRESN", aggfunc="first")
    return w.rename(columns=VISITS).reindex(columns=list(VISITS.values()))


def design(w, transform):
    b = transform(w.baseline)
    cols = [np.ones(len(w)), (b - b.mean()).fillna(0)]
    for v in ("week8", "week16"):
        seen = w[v].notna()
        cols += [np.where(seen, transform(w[v]) - b, 0), seen.astype(float)]
    return np.column_stack(cols)


def continuous(w, transform):
    done, back = w[w.week24.notna() & w.baseline.notna()], w[w.week24.isna() & w.retrieval.notna() & w.baseline.notna()]
    if len(done) < MIN_COMPLETERS or not len(back):
        return None
    x, y = design(done, transform), transform(done.week24) - transform(done.baseline)
    beta = np.linalg.lstsq(x, y, rcond=None)[0]
    predicted = design(back, transform) @ beta
    observed = (transform(back.retrieval) - transform(back.baseline)).to_numpy()
    return observed, predicted, (transform(done.week24) - transform(done.baseline)).to_numpy()


def cibic(w):
    done, back = w[w.week24.notna()], w[w.week24.isna() & w.retrieval.notna()]
    if len(done) < MIN_COMPLETERS or not len(back):
        return None
    def group(frame):
        last = frame.week16.where(frame.week16.notna(), frame.week8)
        return np.select([last.isna(), last <= 3, last == 4], [0, 1, 2], 3)
    g_done, g_back = group(done), group(back)
    overall = done.week24.mean()
    means = {g: done.week24[g_done == g].mean() if (g_done == g).sum() >= 3 else overall for g in range(4)}
    predicted = np.array([means[g] for g in g_back])
    return back.retrieval.to_numpy(), predicted, done.week24.to_numpy()


def summary(observed, predicted, completers):
    diff = observed - predicted
    n = len(diff)
    se = float(diff.std(ddof=1) / np.sqrt(n)) if n > 1 else None
    return {"n_retrieved": n, "n_completers": int(len(completers)),
            "observed_mean": round(float(observed.mean()), 3), "predicted_mean": round(float(predicted.mean()), 3),
            "difference_mean": round(float(diff.mean()), 3), "difference_se": round(se, 3) if se else None,
            "completer_mean": round(float(completers.mean()), 3)}


def main():
    q = pd.read_csv(fe.DATA / "followup/assessments_all.csv", low_memory=False,
                    usecols=["USUBJID", "VISITNUM", "QSTESTCD", "QSSTRESN", "available_date", "source_file"])
    q["available_date"] = pd.to_datetime(q.available_date)
    weeks = pd.read_csv(fe.DATA / "enrollment_weekly.csv").cutoff_date.tolist()
    data = {ep: q[(q.source_file == s) & (q.QSTESTCD == t) & q.VISITNUM.isin(list(VISITS))] for ep, (s, t) in ENDPOINTS.items()}
    rows = []
    for cut in weeks:
        cutoff = pd.Timestamp(cut)
        row = {"cutoff_date": cut, "endpoints": {}}
        for ep, frame in data.items():
            w = wide(frame, cutoff)
            n_back = int((w.week24.isna() & w.retrieval.notna()).sum())
            res = cibic(w) if ep == "cibic_plus" else continuous(w, np.log1p if ep == "npi_x_9" else (lambda s: s))
            row["endpoints"][ep] = summary(*res) if res else {"n_retrieved": n_back, "status": "insufficient_data"}
        rows.append(row)
    payload = {"metadata": {"version": 1, "blinding": "pooled; no treatment assignments",
                            "visit": "RETRIEVAL (VISITNUM 201): post-discontinuation assessment near Week 24",
                            "scale": {"adas_cog_11": "change from baseline, ADAS-Cog points",
                                      "cibic_plus": "rating 1-7 (no baseline)", "npi_x_9": "change in log(1 + score)"},
                            "prediction": "pooled regression on completers (baseline, Week 8/16 changes and availability); CIBIC+: completer mean by latest interim rating group",
                            "interpretation": "positive difference: dropouts did worse than missing at random predicts"},
               "weeks": rows}
    OUT.write_text(json.dumps(payload, allow_nan=False, separators=(",", ":")) + "\n")
    last = rows[-1]["endpoints"]
    print(json.dumps({"week91": rows[90]["endpoints"], "final": last}, indent=1))


if __name__ == "__main__":
    main()
