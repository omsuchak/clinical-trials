"""Export pooled weekly CIBIC+ and NPI-X scenario forecasts."""
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
import argparse
import json

import pandas as pd

import endpoint_engine as ee
import forecast_engine as fe

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "derived/dashboard/endpoint_forecast_weekly.json"
PRESETS = ROOT / "config/prior_presets.json"
_STATE = None


def init_worker(cfg, presets, draws):
    global _STATE
    data = {name: ee.load_blinded_endpoint(name) for name in ("cibic_plus", "npi_x_9")}
    _STATE = (cfg, presets, draws, fe.load_safety(), data, ee.registry())


def run_week(i):
    cfg, presets, draws, safety, data, specs = _STATE
    cut = data["cibic_plus"][2].cutoff_date.iloc[i-1]
    result = {}
    for j, endpoint_id in enumerate(("cibic_plus", "npi_x_9")):
        patients, q, weeks = data[endpoint_id]
        p, elapsed = ee.asof_endpoint(patients, q, weeks, cut, specs[endpoint_id])
        scenarios = {}
        for k, (name, setting) in enumerate(presets["effect_presets"][endpoint_id].items()):
            scenario = {"effect_mean":setting["mean"], "effect_sd":setting["sd"]}
            scenarios[name] = ee.forecast_endpoint(p, elapsed, cfg, scenario, specs[endpoint_id],
                                                   cfg["seed"]+i*100+j*10+k, safety, draws=draws)
        result[endpoint_id] = {"scenarios":scenarios}
    return i, {"cutoff_date":cut, "endpoints":result}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--draws", type=int, default=1000)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--week", type=int, help="One based calendar week; omit for all")
    parser.add_argument("--output", type=Path, default=OUT)
    args = parser.parse_args()
    if not 1 <= args.draws <= 4000 or not 1 <= args.workers <= 8:
        parser.error("draws must be 1..4000 and workers 1..8")
    cfg = json.loads(fe.CONFIG.read_text())
    cfg["draws"] = args.draws
    presets = json.loads(PRESETS.read_text())
    weeks = pd.read_csv(fe.DATA / "enrollment_weekly.csv")
    indices = [i for i in range(1, len(weeks)+1) if args.week is None or args.week == i]
    if not indices:
        parser.error("week is outside the replay calendar")
    rows = [{"cutoff_date":cut,"status":"pending"} for cut in weeks.cutoff_date]
    if args.workers > 1 and len(indices) > 1:
        with ProcessPoolExecutor(max_workers=args.workers, initializer=init_worker,
                                 initargs=(cfg,presets,args.draws)) as pool:
            futures = [pool.submit(run_week,i) for i in indices]
            for future in as_completed(futures):
                i, row = future.result()
                rows[i-1] = row
                print("Endpoint forecast", i, row["cutoff_date"], flush=True)
    else:
        init_worker(cfg,presets,args.draws)
        for i in indices:
            _, rows[i-1] = run_week(i)
            print("Endpoint forecast", i, rows[i-1]["cutoff_date"], flush=True)
    sources = [fe.CONFIG, ee.REGISTRY, PRESETS, fe.DATA / "patient_weekly.csv",
               fe.DATA / "enrollment_weekly.csv", ee.ASSESSMENTS,
               ROOT / "src/endpoint_engine.py", ROOT / "src/final_analysis.py", ROOT / "src/endpoint_imputation.py",
               ROOT / "src/forecast_priors.py"]
    payload = {"metadata":{"version":2,"model":"blinded exploratory endpoint forecasts with support-preserving imputation",
                           "analysis_version":ee.ANALYSIS_VERSION,
                           "draws":args.draws,"seed":cfg["seed"],"config":cfg,
                           "presets":presets["effect_presets"],
                           "input_hashes":{str(p.relative_to(ROOT)):fe.digest(p) for p in sources},
                           "limitations":["Endpoint probabilities are separate, not overall trial success",
                                          "CIBIC+ uses a fixed ordered logistic threshold model",
                                          "NPI-X uses a censored log-score model",
                                          "Missingness uses a pooled completion model",
                                          "Blinded treatment effects remain assumption-sensitive"]},
               "weeks":rows}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, allow_nan=False, separators=(",",":"))+"\n")


if __name__ == "__main__":
    main()
