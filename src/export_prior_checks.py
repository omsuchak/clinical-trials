"""Export exact conjugate prior updates per weekly cutoff for the dashboard.

Uses the forecast engine's as-of inputs and prior configuration, so the dashboard's
"priors vs data" view matches the simulation exactly. Pooled counts only.
"""
import json
import pandas as pd
import forecast_engine as fe
from forecast_priors import operational_updates, interim_update


def main():
    cfg = json.loads(fe.CONFIG.read_text())
    patients, q, weeks = fe.load_blinded()
    safety = fe.load_safety()
    ar, cp, ae = cfg["arrival_prior"], cfg["completion_prior"], cfg["ae_risk_prior"]
    rows = []
    for cut in weeks.cutoff_date:
        p, elapsed = fe.asof(patients, q, weeks, cut)
        cutoff = pd.Timestamp(cut)
        observed = (p.baseline.notna() & p.week24.notna()).to_numpy()
        mature = (p.entry_date + pd.Timedelta(days=cfg["maturity_days"]) <= cutoff).to_numpy()
        affected, exposure, _ = fe.safety_state(p, cutoff, safety)
        entries = int(elapsed.new_treatment_entries.sum())
        complete_count = int((mature & observed).sum())
        missing_count = int((mature & ~observed).sum())
        updated = operational_updates(cfg, entries, len(elapsed), complete_count,
                                      missing_count, affected, exposure)
        interim = {visit:interim_update(p, cutoff, visit, cfg[f"interim{visit}_prior"]) for visit in (8,16)}
        interim_counts = {}
        for visit in (8,16):
            ready = (p.entry_date + pd.Timedelta(days=visit*7+7) <= cutoff).to_numpy()
            has_score = p[f"week{visit}"].notna().to_numpy()
            interim_counts[visit] = {"observed":int((ready & has_score).sum()),
                                     "missing":int((ready & ~has_score).sum())}
        rows.append({
            "cutoff_date": cut,
            "recruitment": {"entries": entries, "weeks": int(len(elapsed)),
                            "prior": {"shape": ar["shape"], "rate": ar["rate"]},
                            "posterior": updated["recruitment"]},
            "completion": {"completed": complete_count, "missing": missing_count,
                           "prior": {"alpha": cp["alpha"], "beta": cp["beta"]},
                           "posterior": updated["completion"]},
            "interim8": {**interim_counts[8], "prior": cfg["interim8_prior"], "posterior": interim[8]},
            "interim16": {**interim_counts[16], "prior": cfg["interim16_prior"], "posterior": interim[16]},
            "safety": {"affected": affected, "person_weeks": round(exposure, 3),
                       "prior": {"shape": ae["shape"], "rate": ae["rate"]},
                       "posterior": updated["safety"]},
            "effect": {"pairs": int(observed.sum())},
        })
    out = fe.EXPORTS / "dashboard/prior_checks.json"
    out.write_text(json.dumps({"metadata": {"version": 1, "config": "config/forecast_scenarios.json",
        "rules": {"recruitment": "Gamma(shape + entries, rate + elapsed weeks), entries per week",
                  "completion": "Beta(alpha + completed, beta + missing) among patients >= maturity_days past entry",
                  "safety": "Gamma(shape + first AEs, rate + person-weeks at risk), first AE after entry"}},
        "weeks": rows}, separators=(",", ":")) + "\n")
    print(f"Exported {len(rows)} weeks to {out}")


if __name__ == "__main__":
    main()
