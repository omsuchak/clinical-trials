"""Create dashboard aggregates from the forecast export."""
import json
from forecast_engine import DATA, EXPORTS, digest


def main():
    path = EXPORTS / "dashboard/forecast_weekly.json"
    source = json.loads(path.read_text())
    weeks = []
    for week in source["weeks"]:
        out = {"cutoff_date":week["cutoff_date"], "status":week["status"], "scenarios":{}}
        for name, scenario in week.get("scenarios", {}).items():
            target = scenario["stopping_scenarios"]["target"]
            calendar = scenario["stopping_scenarios"]["calendar"]
            prior, updated = scenario["prior"], scenario["updated"]
            out["scenarios"][name] = {
                "success_target":target["success_probability"],
                "success_calendar":calendar["success_probability"],
                "power":scenario["power"],
                "effect_prior_mean":prior["mean"], "effect_updated_mean":updated["mean"],
                "effect_prior_sd":prior["sd"], "effect_updated_sd":updated["sd"],
                "predictive_difference":target["predictive_difference"],
                "prob_reach_target":target["prob_reach_target"],
                "future_entries":target["future_entries"],
                "affected_subjects":target["affected_subjects_forecast"],
                "missing_week24":target["dropout"],
                "missing_data_sensitivity":target.get("missing_data_sensitivity"),
                "readout_dates_p10_p50_p90":target.get("readout_dates_p10_p50_p90"),
                "readout_weeks_from_cutoff":target.get("readout_weeks_from_cutoff"),
                "analysis":scenario.get("analysis"),
                "observed_week24_pairs":scenario["observed_week24_pairs"],
                "predictive_check":scenario["posterior_predictive_check"],
            }
        weeks.append(out)
    result={"metadata":{"version":1,"source_hash":digest(path),
                         "description":"Exploratory blinded forecast summaries with MI final analysis",
                         "missing_week24_note":"Missing endpoint count includes dropout and other missing assessments",
                         "sensitivity_file":"forecast_sensitivity.json"},"weeks":weeks}
    dest=EXPORTS/"dashboard/forecast_analytics.json"
    dest.write_text(json.dumps(result, allow_nan=False, separators=(",",":"))+"\n")
    print(dest)


if __name__ == "__main__":
    main()
