"""Blinded, scenario based trial forecasts. See 07_forecast_methodology.md."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import os

import numpy as np
import pandas as pd
from final_analysis import fit_mi
from forecast_priors import operational_updates, interim_update
def logsumexp(x, axis=None, keepdims=False):
    return np.logaddexp.reduce(x, axis=axis, keepdims=keepdims)


class norm:
    @staticmethod
    def logpdf(x, loc=0, scale=1):
        return -0.5*np.log(2*np.pi)-np.log(scale)-0.5*((x-loc)/scale)**2


def critical_t(df):
    # Cornish Fisher expansion for the two-sided 5% threshold, df >= 3.
    z = 1.959963984540054
    return (z + (z**3+z)/(4*df)
            + (5*z**5+16*z**3+3*z)/(96*df**2)
            + (3*z**7+19*z**5+17*z**3-15*z)/(384*df**3)
            + (79*z**9+776*z**7+1482*z**5-1920*z**3-945*z)/(92160*df**4))

ROOT = Path(__file__).resolve().parents[1]
# Model inputs: the full local tables in derived/, or the trimmed, arm-free copies in model_inputs/
# (used when hosting). Only aggregate dashboard exports are written to derived/dashboard/.
DATA = Path(os.environ.get("MODEL_DATA_DIR") or (ROOT / "derived" if (ROOT / "derived/patient_weekly.csv").exists() else ROOT / "model_inputs"))
EXPORTS = ROOT / "derived"
CONFIG = ROOT / "config/forecast_scenarios.json"


def digest(path):
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def load_blinded():
    # Read only pooled exports. Subject identifiers stay inside the model process.
    patients = pd.read_csv(DATA / "patient_weekly.csv", dtype={"subject_id": str})
    patients = patients[["cutoff_date", "subject_id", "status", "screen_date", "entry_date"]]
    q = pd.read_csv(DATA / "followup/assessments_adas.csv", dtype={"USUBJID": str})
    q = q.loc[q.QSTESTCD.eq("ACTOT") & q.VISITNUM.isin([3, 8, 10, 12]),
              ["USUBJID", "VISITNUM", "QSSTRESN", "available_date"]].copy()
    q.available_date = pd.to_datetime(q.available_date)
    weeks = pd.read_csv(DATA / "enrollment_weekly.csv")
    return patients, q, weeks


def asof(patients, q, weeks, cutoff):
    date = pd.Timestamp(cutoff)
    p = patients.loc[patients.cutoff_date.eq(cutoff) & patients.status.eq("entered_treatment_cohort"),
                     ["subject_id", "entry_date"]].copy()
    p.entry_date = pd.to_datetime(p.entry_date)
    seen = q.loc[q.available_date.le(date)]
    if seen.duplicated(["USUBJID", "VISITNUM"]).any():
        raise ValueError("Duplicate endpoint visit")
    wide = seen.pivot(index="USUBJID", columns="VISITNUM", values="QSSTRESN")
    wide = wide.reindex(columns=[3, 8, 10, 12]).rename(columns={3: "baseline", 8: "week8", 10: "week16", 12: "week24"})
    p = p.merge(wide, left_on="subject_id", right_index=True, how="left", validate="one_to_one")
    elapsed = weeks.loc[weeks.cutoff_date.le(cutoff)]
    return p, elapsed


def interim_path(p, cfg, endpoint_id):
    """How Week 8 and 16 scores relate to Week 24, estimated from as-of patients with both scores.

    Model: interim change = fraction x Week 24 change + Normal(0, sd^2), changes from baseline.
    Fraction is least squares through the origin; sd is the residual SD. Falls back to the
    documented config defaults while fewer than min_patients have both scores.
    """
    d = cfg["interim_path_default"]
    out = {}
    for v in (8, 16):
        rows = p[["baseline", f"week{v}", "week24"]].dropna()
        n = len(rows)
        dv = (rows[f"week{v}"] - rows.baseline).to_numpy(float)
        d24 = (rows.week24 - rows.baseline).to_numpy(float)
        if n >= d["min_patients"] and (d24 ** 2).sum() > 0:
            frac = float(dv @ d24 / (d24 @ d24))
            sd = float(np.sqrt(((dv - frac * d24) ** 2).sum() / (n - 1)))
            out[str(v)] = {"fraction": frac, "sd": sd, "n": n, "source": "estimated"}
        else:
            out[str(v)] = {**d[endpoint_id][str(v)], "n": n, "source": "default"}
    return out


def sigma_grid(cfg):
    """Discrete log-normal prior for the within-arm residual SD of adjusted ADAS-Cog change."""
    sp = cfg["residual_sd_prior"]
    axis = np.exp(np.linspace(np.log(sp["grid_min"]), np.log(sp["grid_max"]), sp["points"]))
    logw = -0.5*((np.log(axis)-np.log(sp["median"]))/sp["log_sd"])**2
    weights = np.exp(logw-logw.max())
    return axis, weights/weights.sum()


def posterior_grid(changes, cfg, scenario):
    """Quadrature over high dose effect, placebo mean change and within-arm SD; pooled mixture likelihood.

    The residual SD is uncertain rather than fixed, so the pooled spread informs it directly instead of
    being attributed to separation between arms.
    """
    effect = np.linspace(-18, 18, 241)
    intercept = np.linspace(-12, 16, 57)
    sigma_axis, sigma_weights = sigma_grid(cfg)
    e, b, s = np.meshgrid(effect, intercept, sigma_axis, indexing="ij")
    e, b, s = e.ravel(), b.ravel(), s.ravel()
    prior = cfg["change_intercept_prior"]
    logprior = (norm.logpdf(e, scenario["effect_mean"], scenario["effect_sd"]) + norm.logpdf(b, prior["mean"], prior["sd"])
                + np.tile(np.log(sigma_weights), len(effect)*len(intercept)))
    offsets = np.stack([np.zeros_like(e), e*cfg["low_effect_fraction"], e], axis=1)
    loglike = np.zeros_like(e)
    logw = np.log(cfg["allocation"])
    # changes are adjusted to the baseline reference value.
    for y in changes:
        loglike += logsumexp(norm.logpdf(y, loc=b[:, None]+offsets, scale=s[:, None])+logw, axis=1)
    logpost = logprior + loglike
    weights = np.exp(logpost-logsumexp(logpost))
    prior_weights = np.exp(logprior-logsumexp(logprior))
    return e, b, s, weights, prior_weights


def histogram(x, bins=30):
    x = np.asarray(x, dtype=float)
    x = x[np.isfinite(x)]
    if not len(x):
        return {"edges": [], "counts": []}
    counts, edges = np.histogram(x, bins=bins)
    return {"edges": edges.tolist(), "counts": counts.tolist()}


def summary(x):
    x = np.asarray(x)
    x = x[np.isfinite(x)]
    if not len(x):
        return {"mean": None, "sd": None, "ci95": [None, None]}
    return {"mean": float(x.mean()), "sd": float(x.std()), "ci95": np.quantile(x, [.025, .975]).tolist(), "histogram": histogram(x)}


def probability(x):
    x = np.asarray(x, dtype=bool)
    if not len(x):
        return {"p": None, "mc_se": None}
    p = float(x.mean())
    return {"p": p, "mc_se": math.sqrt(p*(1-p)/len(x))}


def fit_final(y, baseline, arm):
    """Complete case ANCOVA with high minus placebo; exploratory benchmark."""
    use = np.isfinite(y) & np.isfinite(baseline) & np.isin(arm, [0, 2])
    y, baseline, arm = y[use], baseline[use], arm[use]
    if len(y) < 6 or not np.any(arm == 0) or not np.any(arm == 2):
        return np.nan, False
    X = np.column_stack([np.ones(len(y)), (arm == 2).astype(float), baseline-baseline.mean()])
    if np.linalg.matrix_rank(X) < 3:
        return np.nan, False
    beta, _, _, _ = np.linalg.lstsq(X, y, rcond=None)
    residual = y-X@beta
    variance = (residual@residual)/(len(y)-3)
    se = math.sqrt(max(0, variance*np.linalg.inv(X.T@X)[1, 1]))
    significant = se > 0 and abs(beta[1]/se) > critical_t(len(y)-3)
    return float(beta[1]), bool(beta[1] < 0 and significant)


AE_ONSETS = DATA / "followup/ae_onsets.csv"


def load_safety():
    # Prefer the derived AE onset table (subject and start date only); fall back to the raw SDTM file.
    if AE_ONSETS.exists():
        ae = pd.read_csv(AE_ONSETS, dtype={"USUBJID": str, "AESTDTC": str})
    else:
        ae = pd.read_sas(ROOT / "cdiscpilot_update2/SDTM/ae.xpt", format="xport", encoding="latin1")[["USUBJID", "AESTDTC"]].copy()
    ae["AESTDTC"] = ae.AESTDTC.fillna("")
    ae["date"] = pd.to_datetime(ae.AESTDTC.where(ae.AESTDTC.str.fullmatch(r"\d{4}-\d{2}-\d{2}")), errors="coerce")
    ds = pd.read_csv(DATA / "followup/disposition.csv")
    exits = ds.loc[ds.DSDECOD.isin(["WITHDRAWAL BY SUBJECT", "DEATH", "LOST TO FOLLOW-UP",
        "ADVERSE EVENT", "LACK OF EFFICACY", "PROTOCOL DEVIATION", "PHYSICIAN DECISION",
        "STUDY TERMINATED BY SPONSOR"]), ["USUBJID", "event_date", "available_date"]].copy()
    exits["event_date"] = pd.to_datetime(exits.event_date)
    exits["available_date"] = pd.to_datetime(exits.available_date)
    return ae[["USUBJID", "date"]].dropna(), exits


def safety_state(p, cutoff, safety):
    ae, exits = safety
    # AE availability uses a three day lag. Exit availability follows the follow-up export.
    effective = cutoff - pd.Timedelta(days=3)
    first = ae.loc[ae.date.le(effective)].merge(p[["subject_id", "entry_date"]],
        left_on="USUBJID", right_on="subject_id", how="inner")
    first = first.loc[first.date.ge(first.entry_date)]
    first = first.groupby("subject_id").date.min()
    exits_seen = exits.loc[exits.available_date.le(cutoff)].groupby("USUBJID").event_date.min()
    stop = p.subject_id.map(exits_seen)
    horizon = p.entry_date + pd.Timedelta(days=182)
    censor = pd.concat([horizon, pd.Series(effective, index=p.index), stop], axis=1).min(axis=1)
    event = p.subject_id.map(first)
    has = event.notna() & event.le(censor)
    risk_end = censor.where(~has, event)
    exposure_weeks = ((risk_end-p.entry_date).dt.days.clip(lower=0)/7).sum()
    remaining = ((horizon-pd.concat([p.entry_date, pd.Series(effective, index=p.index)], axis=1).max(axis=1)).dt.days.clip(lower=0)/7)
    remaining = ((pd.concat([p.entry_date, horizon], axis=1).max(axis=1)-pd.concat([p.entry_date, pd.Series(effective, index=p.index)], axis=1).max(axis=1)).dt.days.clip(lower=0)/7)
    remaining = remaining.where(~has & stop.isna(), 0)
    return int(has.sum()), float(exposure_weeks), remaining.to_numpy(float)


def power_simulation(cfg, effect, completion, seed, draws, interim_rates=(.5,.5), sigma=None, path=None):
    rng = np.random.default_rng(seed)
    path = path or cfg["interim_path_default"]["adas_cog_11"]
    sigma = cfg["residual_sd_prior"]["median"] if sigma is None else sigma
    wins = []
    for _ in range(draws):
        n = cfg["target"]
        b = np.clip(rng.normal(cfg["baseline_prior"]["mean"], cfg["baseline_prior"]["sd"], n), 0, 70)
        arm = rng.choice(3, n, p=cfg["allocation"])
        offsets = np.array([0, effect*cfg["low_effect_fraction"], effect])
        y = b + cfg["baseline_slope"]*(b-cfg["baseline_prior"]["mean"]) + cfg["change_intercept_prior"]["mean"] + offsets[arm] + rng.normal(0, sigma, n)
        week8 = b + path["8"]["fraction"]*(y-b) + rng.normal(0, path["8"]["sd"], n)
        week16 = b + path["16"]["fraction"]*(y-b) + rng.normal(0, path["16"]["sd"], n)
        week8[rng.random(n) > interim_rates[0]] = np.nan
        week16[rng.random(n) > interim_rates[1]] = np.nan
        y[rng.random(n) > completion] = np.nan
        analysis = fit_mi(y, b, arm, rng, week8, week16, m=cfg.get("imputations", 100), bounds=(0, 70))
        if analysis["valid"]:
            wins.append(analysis["success"])
    return {**probability(wins), "scenario_effect":effect, "valid_trials":len(wins),
            "completion_probability":completion, "residual_sd":float(sigma), "target":cfg["target"]}


def forecast(p, elapsed, cfg, scenario, seed, safety, draws=None, on_draw=None):
    """on_draw(stop, m, M, difference, success), if given, is called after each simulated trial; it does not affect draws."""
    rng = np.random.default_rng(seed)
    M = draws or cfg["draws"]
    cutoff = pd.Timestamp(elapsed.iloc[-1].cutoff_date)
    base = p.baseline.to_numpy(float)
    end = p.week24.to_numpy(float)
    observed = np.isfinite(base) & np.isfinite(end)
    center = cfg["baseline_prior"]["mean"]
    change = (end-base-cfg["baseline_slope"]*(base-center))[observed]
    grid_e, grid_b, grid_s, post, prior = posterior_grid(change, cfg, scenario)
    # Marginal prior and updated distributions of the two nuisance parameters, for display.
    b_axis, s_axis = np.unique(grid_b), np.unique(grid_s)
    def marginals(w):
        cube = w.reshape(241, len(b_axis), len(s_axis))
        return cube.sum(axis=(0, 2)), cube.sum(axis=(0, 1))
    pb, ps = marginals(prior)
    qb, qs = marginals(post)
    nuisance = {
        "placebo_change": {"unit": "ADAS-Cog points, baseline to Week 24", "x": b_axis.tolist(),
                           "prior": pb.tolist(), "updated": qb.tolist(),
                           "prior_mean": float(pb @ b_axis), "updated_mean": float(qb @ b_axis),
                           "prior_sd": float(np.sqrt(pb @ (b_axis - pb @ b_axis) ** 2)), "updated_sd": float(np.sqrt(qb @ (b_axis - qb @ b_axis) ** 2))},
        "residual_sd": {"unit": "ADAS-Cog points, within-arm SD", "x": s_axis.tolist(),
                        "prior": ps.tolist(), "updated": qs.tolist(),
                        "prior_mean": float(ps @ s_axis), "updated_mean": float(qs @ s_axis)},
    }
    ix = rng.choice(len(post), M, p=post)
    effects, intercepts, sigmas = grid_e[ix], grid_b[ix], grid_s[ix]
    sigma_mean = float(post @ grid_s)
    def grid_summary(w):
        mu = float(w@grid_e)
        marginal = np.bincount(np.round((grid_e+18)/(36/240)).astype(int), weights=w, minlength=241)
        return {"dist": "grid", "mean": mu, "sd": float(np.sqrt(w@((grid_e-mu)**2))),
                "x": np.linspace(-18,18,241).tolist(), "mass": marginal.tolist()}
    # Only mature visits contribute to the observed completion update.
    mature = (p.entry_date + pd.Timedelta(days=cfg["maturity_days"]) <= cutoff).to_numpy()
    completed = mature & observed
    missing = mature & ~observed
    ae = cfg["ae_risk_prior"]
    affected, exposure, remaining_risk = safety_state(p, cutoff, safety)
    updates = operational_updates(cfg, int(elapsed.new_treatment_entries.sum()), len(elapsed),
                                  int(completed.sum()), int(missing.sum()), affected, exposure)
    cp = updates["completion"]
    completion = rng.beta(cp["alpha"], cp["beta"], M)
    ar = updates["recruitment"]
    # Include all elapsed calendar weeks, including zero entries.
    rate = rng.gamma(ar["shape"], 1/ar["rate"], M)
    ap = cfg["baseline_prior"]
    known_base = base[np.isfinite(base)]
    empirical = known_base if len(known_base) else np.array([], dtype=float)
    # Bayesian bootstrap weights preserve population sampling uncertainty.
    # Gamma prior on the pooled first event hazard per person week.
    ae = updates["safety"]
    hazard = rng.gamma(ae["shape"], 1/ae["rate"], M)
    interim = {visit:interim_update(p, cutoff, visit, cfg[f"interim{visit}_prior"]) for visit in (8,16)}
    interim_draws = {visit:rng.beta(v["alpha"],v["beta"],M) for visit,v in interim.items()}
    path = interim_path(p, cfg, "adas_cog_11")
    power = power_simulation(cfg, scenario["effect_mean"], float(completion.mean()), seed+1000000, M,
                             interim_rates=tuple(float(interim_draws[v].mean()) for v in (8,16)), sigma=sigma_mean, path=path)
    results = {}
    for stop in ["target", "calendar"]:
        n_remaining = max(0, cfg["target"]-len(p))
        horizon = cfg["calendar_horizon_weeks"]
        # Target scenario permits at most 104 additional weeks.
        horizon = 104 if stop == "target" else horizon
        future_n = np.minimum(rng.poisson(rate*horizon), n_remaining)
        diffs, wins, ae_counts, dropout_counts, readout_weeks = [], [], [], [], []
        complete_case_diffs, complete_case_wins = [], []
        sensitivity = {"delta_2": [], "delta_4": []}
        # Draw weekly arrivals until target or horizon. This also gives time to target.
        arrivals = rng.poisson(rate[:, None], size=(M, horizon))
        cumulative = np.minimum(np.cumsum(arrivals, axis=1), n_remaining)
        if n_remaining == 0:
            times = np.zeros(M)
            hit = np.ones(M, dtype=bool)
        else:
            hit = cumulative[:, -1] >= n_remaining
            times = np.where(hit, (cumulative >= n_remaining).argmax(axis=1)+1, np.nan)
        future_n = cumulative[:, -1]
        for m in range(M):
            nnew = int(future_n[m])
            # Draw future baselines from a mixture of empirical Bayesian bootstrap and prior.
            prior_n = ap["weight"]/(ap["weight"]+len(empirical))
            if len(empirical):
                weights = rng.dirichlet(np.ones(len(empirical)))
                newbase = rng.choice(empirical, nnew, p=weights)
                useprior = rng.random(nnew) < prior_n
            else:
                newbase = np.empty(nnew)
                useprior = np.ones(nnew, dtype=bool)
            newbase[useprior] = np.clip(rng.normal(ap["mean"], ap["sd"], useprior.sum()), 0, 70)
            b = np.concatenate([np.where(np.isfinite(base), base, center), newbase])
            arm = rng.choice(3, len(b), p=cfg["allocation"])
            # Sample latent assignments conditional on observed pooled changes.
            offsets = np.array([0, effects[m]*cfg["low_effect_fraction"], effects[m]])
            if observed.any():
                ll = norm.logpdf(change[:, None], loc=intercepts[m]+offsets, scale=sigmas[m]) + np.log(cfg["allocation"])
                probs = np.exp(ll-logsumexp(ll, axis=1, keepdims=True))
                arm[np.flatnonzero(observed)] = (rng.random(len(probs))[:, None] > np.cumsum(probs, axis=1)).sum(axis=1).clip(0, 2)
            y = b + cfg["baseline_slope"]*(b-center) + intercepts[m]+offsets[arm]+rng.normal(0, sigmas[m], len(b))
            week8 = b + path["8"]["fraction"]*(y-b) + rng.normal(0, path["8"]["sd"], len(b))
            week16 = b + path["16"]["fraction"]*(y-b) + rng.normal(0, path["16"]["sd"], len(b))
            for visit, values in [(8, week8), (16, week16)]:
                values[rng.random(len(values)) > interim_draws[visit][m]] = np.nan
                known = p[f"week{visit}"].to_numpy(float)
                values[:len(p)][np.isfinite(known)] = known[np.isfinite(known)]
                past = (p.entry_date + pd.Timedelta(days=visit*7+7) <= cutoff).to_numpy()
                values[:len(p)][past & ~np.isfinite(known)] = np.nan
            # Retain known outcomes, simulate future completion for those not yet mature.
            keep = rng.random(len(b)) < completion[m]
            keep[:len(p)][mature] = observed[mature]
            keep[:len(p)][observed] = True
            y[:len(p)][observed] = end[observed]
            y[~keep] = np.nan
            cc_diff, cc_win = fit_final(y, b, arm)
            complete_case_diffs.append(cc_diff)
            complete_case_wins.append(cc_win)
            analysis = fit_mi(y, b, arm, rng, week8, week16,
                              m=cfg.get("imputations", 100), bounds=(0, 70))
            diffs.append(analysis["difference"]); wins.append(analysis["success"])
            if on_draw:
                on_draw(stop, m, M, analysis["difference"], analysis["success"])
            if stop == "target":
                for label, delta in [("delta_2", 2), ("delta_4", 4)]:
                    shifted = fit_mi(y, b, arm, rng, week8, week16,
                                     m=cfg.get("imputations", 100), delta_high=delta, bounds=(0, 70))
                    if shifted["valid"]:
                        sensitivity[label].append(shifted["success"])
            dropout_counts.append(int((~keep).sum()))
            if nnew:
                last_entry_week = int(times[m]) if hit[m] else int(np.flatnonzero(arrivals[m] > 0)[-1] + 1)
            else:
                last_entry_week = 0
            readout_days = cfg.get("readout_days", 175)
            current_followup = float(max(0, (p.entry_date.max()-cutoff).days + readout_days) / 7) if len(p) else 0
            readout_weeks.append(max(current_followup, last_entry_week + readout_days/7 if nnew else 0))
            existing_future = rng.binomial(1, 1-np.exp(-hazard[m]*remaining_risk)).sum()
            new_affected = rng.binomial(nnew, 1-np.exp(-hazard[m]*26))
            ae_counts.append(int(affected + existing_future + new_affected))
        valid = np.isfinite(diffs)
        results[stop] = {
            "prob_reach_target": probability(hit),
            "completion_weeks_given_reached": dict(zip(["p10","p50","p90"], np.quantile(times[hit], [.1,.5,.9]).tolist())) if hit.any() else None,
            "future_entries": {"p10_p50_p90": np.quantile(future_n, [.1,.5,.9]).tolist()},
            "enrollment_band": [{"week":j+1, "p10_p50_p90":np.quantile(cumulative[:,j],[.1,.5,.9]).tolist()} for j in range(horizon)],
            "predictive_difference": summary(diffs),
            "success_probability": probability(np.asarray(wins)[valid]),
            "valid_trials": int(valid.sum()),
            "dropout": summary(dropout_counts),
            "affected_subjects_forecast": summary(ae_counts)
        }
        cc_valid = np.isfinite(complete_case_diffs)
        results[stop]["observed_case_diagnostic"] = {
            "success_probability":probability(np.asarray(complete_case_wins)[cc_valid]),
            "predictive_difference":summary(complete_case_diffs),
            "valid_trials":int(cc_valid.sum())}
        results[stop]["readout_weeks_from_cutoff"] = summary(readout_weeks)
        results[stop]["readout_dates_p10_p50_p90"] = [str((cutoff + pd.Timedelta(weeks=float(w))).date())
            for w in np.quantile(readout_weeks, [.1, .5, .9])]
        if stop == "target":
            results[stop]["missing_data_sensitivity"] = {k: probability(v) for k, v in sensitivity.items()}
    # Replicate pooled Week 24 changes under the fitted mixture for a model check.
    if observed.sum() >= 2:
        ncheck = int(observed.sum())
        check_arm = rng.choice(3, size=(min(M, 1000), ncheck), p=cfg["allocation"])
        check_effect = effects[:len(check_arm), None]
        check_intercept = intercepts[:len(check_arm), None]
        check_sigma = sigmas[:len(check_arm), None]
        offsets = np.array([0, cfg["low_effect_fraction"], 1])[check_arm]
        replicated = check_intercept + check_effect*offsets + rng.normal(0, 1, check_arm.shape)*check_sigma
        checks = {"n": ncheck, "observed_mean":float(change.mean()),
                  "replicated_mean":summary(replicated.mean(axis=1)),
                  "observed_sd":float(change.std(ddof=1)),
                  "replicated_sd":summary(replicated.std(axis=1, ddof=1))}
    else:
        checks = {"n":int(observed.sum()), "status":"insufficient_data"}
    return {"status":"ok", "prior":grid_summary(prior), "updated":grid_summary(post),
            "residual_scale_prior_mean":float(prior @ grid_s), "residual_scale_updated_mean":sigma_mean,
            "nuisance":nuisance, "interim_path":path,
            "analysis": {"method":"multiple_imputation", "imputations":cfg.get("imputations", 100),
                         "missingness":"MAR; delta shifts of 2 and 4 points are sensitivity analyses",
                         "death_handling":"missing scores imputed under the exploratory MAR benchmark"},
            "posterior_predictive_check":checks, "observed_week24_pairs":int(observed.sum()), "mature_subjects":int(mature.sum()),
            "completion_posterior_mean":float(completion.mean()),
            "interim_availability_posterior_mean":{str(v):float(interim_draws[v].mean()) for v in (8,16)},
            "arrival_rate_posterior_mean":float(rate.mean()),
            "safety": {"observed_affected":affected, "person_weeks":exposure,
                       "hazard_posterior_mean":float(hazard.mean()),
                       "forecast":results["target"]["affected_subjects_forecast"]},
            "power":power, "stopping_scenarios":results}


_WORKER = None


def init_worker(cfg):
    global _WORKER
    _WORKER = (*load_blinded(), load_safety(), cfg)


def run_week(i):
    patients, q, weeks, safety, cfg = _WORKER
    cut = weeks.iloc[i-1].cutoff_date
    p, elapsed = asof(patients, q, weeks, cut)
    scenarios = {}
    for j, (name, scenario) in enumerate(cfg["scenarios"].items()):
        scenarios[name] = forecast(p, elapsed, cfg, scenario, cfg["seed"]+i*100+j, safety)
    return i, {"cutoff_date":cut, "status":"ok", "scenarios":scenarios}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--week", type=int, help="One based calendar week; omit for all")
    parser.add_argument("--draws", type=int)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--output", type=Path, default=EXPORTS/"dashboard/forecast_weekly.json")
    args = parser.parse_args()
    cfg = json.loads(CONFIG.read_text())
    if args.draws:
        cfg["draws"] = args.draws
    if cfg["draws"] < 1:
        parser.error("draws must be positive")
    weeks = pd.read_csv(DATA / "enrollment_weekly.csv")
    rows = [{"cutoff_date":cut, "status":"pending"} for cut in weeks.cutoff_date]
    indices = [i for i in range(1, len(weeks)+1) if args.week is None or i == args.week]
    if not indices:
        parser.error("week is outside the replay calendar")
    if args.workers > 1 and len(indices) > 1:
        from concurrent.futures import ProcessPoolExecutor, as_completed
        with ProcessPoolExecutor(max_workers=args.workers, initializer=init_worker, initargs=(cfg,)) as pool:
            futures = [pool.submit(run_week, i) for i in indices]
            for future in as_completed(futures):
                i, row = future.result()
                rows[i-1] = row
                print("Forecast", i, row["cutoff_date"], flush=True)
    else:
        init_worker(cfg)
        for i in indices:
            _, rows[i-1] = run_week(i)
            print("Forecast", i, rows[i-1]["cutoff_date"], flush=True)
    payload = {"metadata":{"version":3,"model":"blinded Gaussian mixture with uncertain residual SD and multiple imputation final analysis",
                "draws":cfg["draws"],"seeds":{"master":cfg["seed"]},"config":cfg,
                "input_hashes":{str(p.relative_to(ROOT)):digest(p) for p in [CONFIG, DATA/"patient_weekly.csv",DATA/"enrollment_weekly.csv",DATA/"followup/assessments_adas.csv", DATA/"followup/disposition.csv", ROOT/"cdiscpilot_update2/SDTM/ae.xpt", ROOT/"src/forecast_engine.py", ROOT/"src/final_analysis.py", ROOT/"src/forecast_priors.py"]},
                "limitations":["Exploratory single-endpoint success rule differs from the protocol","MAR multiple imputation includes missing scores after death","Fixed low-dose effect ratio; residual SD has a weakly informative prior","Pooled first AE hazard assumes constant risk","Missingness uses pooled Week 24 completion model","Blinded treatment contrasts depend on assumptions"]},
               "weeks":rows}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, allow_nan=False, separators=(",",":"))+"\n")


if __name__ == "__main__":
    main()
