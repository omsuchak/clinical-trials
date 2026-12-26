"""Reproducible synthetic operating checks, including informative dropout.

No historical treatment labels are used. This is a finite simulation study,
not external validation or proof of real-world forecast calibration.
"""
import argparse
import json
import math
from pathlib import Path

import numpy as np

from endpoint_imputation import ANALYSIS_VERSION, fit_cibic_mi, fit_npi_mi
from final_analysis import critical_t


def logistic(x):
    return 1 / (1 + np.exp(-np.clip(x, -30, 30)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--replicates", type=int, default=200)
    parser.add_argument("--imputations", type=int, default=100)
    parser.add_argument("--seed", type=int, default=91703)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "derived/dashboard/endpoint_imputation_validation.json")
    args = parser.parse_args()
    rows = []
    for ep in ("cibic_plus", "npi_x_9"):
        mechanisms = ("MCAR", "MAR_recorded_history", "MNAR_unrecorded_worsening")
        for effect in (0., -1.):
            for mechanism in mechanisms:
                rng = np.random.default_rng(args.seed)
                successes, estimates, fractions, coverage, observed, ses = [], [], [], [], [], []
                invalid = 0
                for _ in range(args.replicates):
                    n = 300
                    arm = np.repeat([0, 1, 2], n // 3)
                    offsets = effect * np.choose(arm, [0., 2/3, 1.])
                    if ep == "cibic_plus":
                        latent = rng.logistic(0, .6, n) + offsets
                        y = 1. + (latent[:, None] > np.array([-2.5,-1.5,-.5,.5,1.5,2.5])).sum(axis=1)
                        w16 = np.clip(np.rint(4+.6*(y-4)+rng.normal(0,.8,n)),1,7)
                        w8 = np.clip(np.rint(4+.3*(y-4)+rng.normal(0,.8,n)),1,7)
                        keep_p = np.full(n, .44)
                        if mechanism == "MAR_recorded_history":
                            keep_p = np.where(w16<=3,.7,np.where(w16==4,.5,.25))
                        elif mechanism.startswith("MNAR"):
                            keep_p[arm == 2] = logistic(-.2 - 1.5 * (y[arm == 2] - 4))
                        rated = y.copy(); rated[rng.random(n) > keep_p] = np.nan
                        fit = fit_cibic_mi(rated, arm, rng, m=args.imputations, sensitivity=False,week8=w8,week16=w16)
                    else:
                        b_log = rng.normal(1.8, .6, n).clip(0, 4)
                        # A point mass at zero plus right-skewed positive scores.
                        latent = 1.8 + .45*(b_log-1.8) + offsets + rng.normal(0, .65, n)
                        y = np.rint(np.expm1(latent.clip(0, math.log(109))))
                        y[rng.random(n) < .3] = 0
                        baseline = np.expm1(b_log)
                        w8 = np.maximum(0, .7*baseline+.3*y+rng.normal(0, 3, n)).clip(0,108)
                        w16 = np.maximum(0, .4*baseline+.6*y+rng.normal(0, 3, n)).clip(0,108)
                        keep_p = np.full(n, .44)
                        if mechanism == "MAR_recorded_history":
                            keep_p = logistic(.7 - .65*np.log1p(w16))
                        elif mechanism.startswith("MNAR"):
                            # Unrecorded final deterioration drives differential dropout.
                            keep_p[arm == 2] = logistic(.5-1.1*np.log1p(y[arm == 2]))
                        rated = y.copy(); rated[rng.random(n) > keep_p] = np.nan
                        # MAR scenario deliberately keeps the predictor of missingness observed.
                        fit = fit_npi_mi(rated, baseline, arm, rng, w8, w16,
                                        m=args.imputations, sensitivity=False)
                    observed.append(float(np.isfinite(rated).mean()))
                    if not fit["valid"]:
                        invalid += 1
                        continue
                    successes.append(fit["success"])
                    estimates.append(fit.get("test_estimate",fit["difference"]))
                    fractions.append(fit["fraction_missing_information"])
                    ses.append(math.sqrt(fit["variance"]))
                    if effect == 0:
                        null = .5 if ep == "cibic_plus" else 0.
                        coverage.append(abs(estimates[-1]-null) <= critical_t(fit["degrees_of_freedom"])*ses[-1])
                p = float(np.mean(successes)) if successes else None
                row = {"endpoint_id":ep,"true_latent_effect":effect,"missingness":mechanism,
                       "valid_trials":len(successes),"invalid_trials":invalid,
                       "success_rate":p,"mc_se":math.sqrt(p*(1-p)/len(successes)) if successes else None,
                       "observed_fraction":float(np.mean(observed)),
                       "mean_test_estimate":float(np.mean(estimates)),
                       "mean_standard_error":float(np.mean(ses)),
                       "mean_fraction_missing_information":float(np.mean(fractions)),
                       "null_95_interval_coverage":float(np.mean(coverage)) if coverage else None}
                rows.append(row)
                print(ep, effect, mechanism, round(p,3), "coverage",row["null_95_interval_coverage"],flush=True)
    payload={"analysis_version":ANALYSIS_VERSION,"replicates_per_cell":args.replicates,
             "imputations":args.imputations,"seed":args.seed,"patients_per_trial":300,
             "scope":"Final-analysis behavior in specified synthetic populations; not validation of the whole forecast or of prospective performance.",
             "expected_favorable_null_rate":.025,
             "limitations":["Finite simulation uncertainty; not all plausible populations tested.",
                            "MNAR deliberately violates the working missingness assumption and may produce biased results.",
                            "CIBIC+ groups recorded history coarsely and falls back to arm in sparse cells."],"rows":rows}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(payload,indent=2,allow_nan=False)+"\n")


if __name__ == "__main__":
    main()
