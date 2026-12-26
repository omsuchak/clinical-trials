"""Weekly power curves: P(final analysis succeeds | true effect), with and without dropout.

For each cutoff and endpoint, a fresh trial of the target size is simulated at a grid of fixed
true effects (no effect prior). Nuisance quantities are this week's learned values, read from the
saved weekly forecasts (neutral scenario): Week 24 completion, interim availability, within-arm
spread or scale, interim path and, for NPI-X, the structural-zero rate. The "complete" line sets
completion and interim availability to 1; the gap to the "projected" line is power lost to dropout.
Common random numbers are used across effects, so curves are smooth. Blinded: no arm labels read.

Run from src/: python3 export_power_curves.py [--draws 300] [--workers 4]
"""
from multiprocessing import Pool
from pathlib import Path
import argparse
import json

import numpy as np

import forecast_engine as fe
import endpoint_engine as ee

ROOT = Path(__file__).resolve().parents[1]
OUT = fe.EXPORTS / "dashboard/power_curves.json"
EFFECTS = {"adas_cog_11": [0, -1, -2, -3, -4, -5, -6],
           "cibic_plus": [0, -0.25, -0.5, -0.75, -1.0, -1.25, -1.5],
           "npi_x_9": [0, -0.2, -0.4, -0.6, -0.8, -1.0, -1.2]}
# Minimal clinically relevant change on ADAS-Cog (about 3 points; Schrag et al. 2012). None published for the others' model scales.
MCID = {"adas_cog_11": -3}


def detectable(effects, power, level=.8):
    """Smallest |effect| reaching the power level, by linear interpolation; None if never reached."""
    for (e0, p0), (e1, p1) in zip(zip(effects, power), zip(effects[1:], power[1:])):
        if p0 < level <= p1:
            return e0 + (level - p0) / (p1 - p0) * (e1 - e0)
    return effects[0] if power and power[0] >= level else None


def curve(endpoint_id, r, cfg, spec, draws, seed):
    rates = tuple(r["interim_availability_posterior_mean"][v] for v in ("8", "16"))
    out = {"effects": EFFECTS[endpoint_id], "projected": [], "complete": [], "mc_se_max": None,
           "completion": r["completion_posterior_mean"], "interim_availability": list(rates)}
    for label, completion, irates in (("projected", r["completion_posterior_mean"], rates), ("complete", 1.0, (1.0, 1.0))):
        for effect in EFFECTS[endpoint_id]:
            if endpoint_id == "adas_cog_11":
                res = fe.power_simulation(cfg, effect, completion, seed, draws, interim_rates=irates,
                                          sigma=r["residual_scale_updated_mean"], path=r["interim_path"])
            else:
                res = ee._power(spec, cfg, {"effect_mean": effect}, completion, draws, seed,
                                scale=r["residual_scale_updated_mean"], zero_mass=r.get("npi_structural_zero_posterior_mean", .2),
                                interim_rates=irates, path=r.get("interim_path"), ordinal_path=r.get("ordinal_interim"))
            out[label].append(round(float(res["p"]), 4))
    out["mc_se_max"] = round(float(np.sqrt(.25 / draws)), 4)
    out["detectable_80"] = {k: detectable(out["effects"], out[k]) for k in ("projected", "complete")}
    out["mcid"] = MCID.get(endpoint_id)
    if out["mcid"] is not None:
        i = out["effects"].index(out["mcid"])
        out["at_mcid"] = {k: out[k][i] for k in ("projected", "complete")}
    return out


def one_week(args):
    i, adas, endpoints, draws = args
    cfg = json.loads(fe.CONFIG.read_text())
    specs = ee.registry()
    seed = cfg["seed"] + 700000 + i * 1000
    row = {"cutoff_date": adas["cutoff_date"], "endpoints": {}}
    row["endpoints"]["adas_cog_11"] = curve("adas_cog_11", adas["scenarios"]["neutral"], cfg, specs["adas_cog_11"], draws, seed)
    for ep in ("cibic_plus", "npi_x_9"):
        row["endpoints"][ep] = curve(ep, endpoints["endpoints"][ep]["scenarios"]["neutral"], cfg, specs[ep], draws, seed + 1)
    return i, row


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--draws", type=int, default=300)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--every", type=int, default=4, help="compute every k-th week (and the last); others reuse the latest earlier curve")
    parser.add_argument("--adas", type=Path, default=fe.EXPORTS / "dashboard/forecast_weekly.json")
    args = parser.parse_args()
    adas = json.loads(args.adas.read_text())["weeks"]
    endpoints = json.loads((fe.EXPORTS / "dashboard/endpoint_forecast_weekly.json").read_text())["weeks"]
    computed = sorted(set(range(0, len(adas), args.every)) | {len(adas) - 1})
    jobs = [(i, adas[i], endpoints[i], args.draws) for i in computed]
    done = {}
    with Pool(args.workers) as pool:
        for i, row in pool.imap_unordered(one_week, jobs):
            done[i] = row
            print("Power curves", i + 1, row["cutoff_date"], flush=True)
    # Weeks between computations reuse the latest earlier curve (never a later one), labelled with its date.
    rows, latest = [], None
    for i, week in enumerate(adas):
        if i in done:
            latest = done[i]
        rows.append({"cutoff_date": week["cutoff_date"], "computed_at": latest["cutoff_date"], "endpoints": latest["endpoints"]})
    cfg = json.loads(fe.CONFIG.read_text())
    payload = {"metadata": {"version": 1, "draws_per_point": args.draws, "computed_every_weeks": args.every, "target": cfg["target"],
                            "nuisance_source": "neutral scenario of the saved weekly forecasts",
                            "lines": {"projected": "this week's learned Week 24 completion and interim availability",
                                      "complete": "no missing Week 24 or interim outcomes"},
                            "effect_units": {"adas_cog_11": "ADAS-Cog points (high dose minus placebo)",
                                             "cibic_plus": "latent ordered-logistic location",
                                             "npi_x_9": "log(1 + NPI-X score)"},
                            "mcid_source": "ADAS-Cog minimal clinically relevant change about 3 points (Schrag et al. 2012)"},
               "weeks": rows}
    OUT.write_text(json.dumps(payload, allow_nan=False, separators=(",", ":")) + "\n")
    print("Wrote", OUT)


if __name__ == "__main__":
    main()
