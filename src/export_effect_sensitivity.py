"""How much each structural assumption moves the blinded ADAS-Cog effect update at one cutoff.

Writes derived/dashboard/effect_sensitivity.json for the dashboard's Methods view.
"""
import argparse
import json
from copy import deepcopy

import numpy as np

import forecast_engine as fe

ROWS = [
    ("Current model", {}),
    ("Low dose has no effect", {"low_effect_fraction": 0.0}),
    ("Low dose equals high dose", {"low_effect_fraction": 1.0}),
    ("Within-arm SD prior centred at 5", {"residual_sd_prior.median": 5.0}),
    ("Within-arm SD prior centred at 7", {"residual_sd_prior.median": 7.0}),
    ("Within-arm SD prior twice as wide", {"residual_sd_prior.log_sd": 0.5}),
    ("Placebo-change prior N(2, 1²)", {"change_intercept_prior": {"mean": 2.0, "sd": 1.0}}),
    ("Placebo-change prior N(2, 6²)", {"change_intercept_prior": {"mean": 2.0, "sd": 6.0}}),
]


def apply(cfg, changes):
    c = deepcopy(cfg)
    for key, value in changes.items():
        if "." in key:
            a, b = key.split(".")
            c[a][b] = value
        else:
            c[key] = value
    return c


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cutoff", default="2014-03-30")
    parser.add_argument("--scenario", default="neutral")
    args = parser.parse_args()
    cfg = json.loads(fe.CONFIG.read_text())
    scenario = cfg["scenarios"][args.scenario]
    patients, q, weeks = fe.load_blinded()
    p, _ = fe.asof(patients, q, weeks, args.cutoff)
    seen = p.baseline.notna() & p.week24.notna()
    z = (p.week24 - p.baseline - cfg["baseline_slope"] * (p.baseline - cfg["baseline_prior"]["mean"]))[seen].to_numpy()
    rows = []
    for label, changes in ROWS:
        e, _, s, w, _ = fe.posterior_grid(z, apply(cfg, changes), scenario)
        m = float(w @ e)
        rows.append({"label": label, "mean": m, "sd": float(np.sqrt(w @ (e - m) ** 2)), "residual_sd": float(w @ s)})
    out = {"cutoff_date": args.cutoff, "scenario": args.scenario, "prior": scenario, "n": int(len(z)),
           "observed_pooled_sd": float(z.std(ddof=1)), "rows": rows,
           "note": "Updated ADAS-Cog effect (high dose minus placebo) under one changed assumption at a time."}
    path = fe.EXPORTS / "dashboard/effect_sensitivity.json"
    path.write_text(json.dumps(out, indent=1) + "\n")
    print(path)


if __name__ == "__main__":
    main()
