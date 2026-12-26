"""Blinded exploratory forecasts for CIBIC+ and NPI-X.

Only pooled, dated assessment exports enter this module. Actual arm fields are
neither loaded nor accepted; arm labels in simulations are freshly sampled.
"""
from pathlib import Path
import json
import math

import numpy as np
import pandas as pd

import forecast_engine as fe
from final_analysis import ancova, mann_whitney
from endpoint_imputation import ANALYSIS_VERSION, fit_cibic_mi, fit_npi_mi
from forecast_priors import operational_updates, interim_update

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / "config/endpoints.json"
ASSESSMENTS = fe.DATA / "followup/assessments_all.csv"
ARM_FIELDS = {"ARM", "ACTARM", "ARMCD", "ACTARMCD", "planned_arm"}
CIBIC_CUTS = np.array([-2.5, -1.5, -0.5, 0.5, 1.5, 2.5])
SCALE_PRIORS = {
    "cibic_plus": (np.array([0.35, 0.5, 0.8, 1.2]), np.array([0.2, 0.3, 0.3, 0.2])),
    "npi_x_9": (np.array([0.4, 0.6, 0.9, 1.2]), np.array([0.2, 0.3, 0.3, 0.2])),
}


def registry():
    return {x["id"]: x for x in json.loads(REGISTRY.read_text())["endpoints"]}


def load_blinded_endpoint(endpoint_id):
    spec = registry()[endpoint_id]
    patients, _, weeks = fe.load_blinded()
    q = pd.read_csv(ASSESSMENTS, low_memory=False,
                    usecols=["USUBJID", "VISITNUM", "QSTESTCD", "QSSTRESN", "available_date", "source_file"])
    q = q.loc[q.source_file.eq(spec["source_file"]) & q.QSTESTCD.eq(spec["test_code"])].copy()
    q = q.loc[q.VISITNUM.isin([3, 8, 10, 12] if spec["baseline_visit"] else [8, 10, 12]),
              ["USUBJID", "VISITNUM", "QSSTRESN", "available_date"]]
    if ARM_FIELDS.intersection(patients.columns) or ARM_FIELDS.intersection(q.columns):
        raise RuntimeError("actual arm field reached a blinded model input")
    q.available_date = pd.to_datetime(q.available_date)
    if endpoint_id == "npi_x_9":
        q.loc[q.QSSTRESN.abs() < 1e-50, "QSSTRESN"] = 0.0
    return patients, q, weeks


def asof_endpoint(patients, q, weeks, cutoff, spec):
    date = pd.Timestamp(cutoff)
    p = patients.loc[patients.cutoff_date.eq(cutoff) & patients.status.eq("entered_treatment_cohort"),
                     ["subject_id", "entry_date"]].copy()
    p.entry_date = pd.to_datetime(p.entry_date)
    seen = q.loc[q.available_date.le(date)]
    if seen.duplicated(["USUBJID", "VISITNUM"]).any():
        raise ValueError("duplicate endpoint visit")
    lo, hi = spec["valid_range"]
    values = seen.QSSTRESN.to_numpy(float)
    if np.any(~np.isfinite(values) | (values < lo) | (values > hi)):
        raise ValueError("invalid endpoint score")
    if spec["id"] == "cibic_plus" and np.any(values != np.floor(values)):
        raise ValueError("CIBIC+ ratings must be integers")
    wide = seen.pivot(index="USUBJID", columns="VISITNUM", values="QSSTRESN")
    wide = wide.reindex(columns=[3, 8, 10, 12]).rename(columns={3:"baseline",8:"week8",10:"week16",12:"week24"})
    p = p.merge(wide, left_on="subject_id", right_index=True, how="left", validate="one_to_one")
    elapsed = weeks.loc[weeks.cutoff_date.le(cutoff)]
    return p, elapsed


def logistic(x):
    x = np.clip(x, -40, 40)
    return 1 / (1 + np.exp(-x))


def ordinal_probs(shift, scale):
    cdf = logistic((CIBIC_CUTS - np.asarray(shift)[..., None])/np.asarray(scale)[..., None])
    return np.diff(np.concatenate([np.zeros_like(cdf[..., :1]), cdf,
                                   np.ones_like(cdf[..., :1])], axis=-1), axis=-1)


def npi_zero_posterior(p, cfg):
    baseline = p.baseline.to_numpy(float)
    known = baseline[np.isfinite(baseline)]
    prior = cfg.get("npi_zero_prior", {"alpha":1,"beta":4})
    return prior["alpha"] + int((known == 0).sum()), prior["beta"] + int((known > 0).sum())


def npi_likelihood(z, mu, scale, zero_mass=0):
    t = (z-mu)/scale
    if z <= 1e-12:
        return np.log(np.maximum(zero_mass + (1-zero_mass)*logistic(-mu/scale), 1e-300))
    if z >= math.log(109) - 1e-12:
        return np.log1p(-zero_mass) - np.logaddexp(0, (math.log(109)-mu)/scale)
    return np.log1p(-zero_mass) - np.log(scale) - np.logaddexp(0, -t) - np.logaddexp(0, t)


def posterior_grid(p, spec, cfg, prior):
    endpoint_id = spec["id"]
    if endpoint_id == "cibic_plus":
        effect_axis = np.linspace(-3, 3, 61)
        intercept_axis = np.linspace(-2.5, 2.5, 61)
        intercept_prior = (0, 1)
    else:
        effect_axis = np.linspace(-2.5, 2.5, 61)
        intercept_axis = np.linspace(-0.5, 4, 61)
        baseline = np.log1p(p.baseline.dropna().to_numpy(float))
        intercept_prior = (float(baseline.mean()) if len(baseline) else 1.7, 1.0)
    scale_axis, scale_weights = SCALE_PRIORS[endpoint_id]
    e, b, scale = np.meshgrid(effect_axis, intercept_axis, scale_axis, indexing="ij")
    e, b, scale = e.ravel(), b.ravel(), scale.ravel()
    logprior = (fe.norm.logpdf(e, prior["effect_mean"], prior["effect_sd"])
                + fe.norm.logpdf(b, *intercept_prior)
                + np.tile(np.log(scale_weights), len(effect_axis)*len(intercept_axis)))
    offsets = np.stack([np.zeros_like(e), e*cfg["low_effect_fraction"], e], axis=1)
    loglike = np.zeros_like(e)
    observed = np.isfinite(p.week24.to_numpy(float))
    zero_alpha, zero_beta = npi_zero_posterior(p, cfg) if endpoint_id == "npi_x_9" else (0, 1)
    zero_mass = zero_alpha/(zero_alpha+zero_beta)
    for i in np.flatnonzero(observed):
        if endpoint_id == "cibic_plus":
            component = ordinal_probs(b[:, None]+offsets, scale[:, None])[:, :, int(p.week24.iloc[i])-1]
        else:
            base = p.baseline.iloc[i]
            if not np.isfinite(base):
                continue
            z = math.log1p(float(p.week24.iloc[i]))
            mu = b[:, None] + 0.65*(math.log1p(float(base))-intercept_prior[0]) + offsets
            component = np.exp(npi_likelihood(z, mu, scale[:, None], zero_mass))
        loglike += np.log(np.maximum(component @ np.asarray(cfg["allocation"]), 1e-300))
    posterior = np.exp(logprior+loglike-fe.logsumexp(logprior+loglike))
    prior_mass = np.exp(logprior-fe.logsumexp(logprior))
    return e, b, scale, posterior, prior_mass, effect_axis, intercept_prior[0]


def grid_summary(effect, weights, axis):
    marginal = weights.reshape(len(axis), -1).sum(axis=1)
    mean = float(effect @ weights)
    return {"dist":"grid", "x":axis.tolist(), "mass":marginal.tolist(),
            "mean":mean, "sd":float(np.sqrt(((effect-mean)**2) @ weights))}


def sample_outcomes(endpoint_id, baseline, arm, effect, intercept, cfg, rng, center, scale, zero_mass=0):
    offsets = np.array([0, effect*cfg["low_effect_fraction"], effect])[arm]
    if endpoint_id == "cibic_plus":
        probs = ordinal_probs(intercept+offsets, scale)
        return 1 + (rng.random(len(arm))[:, None] > np.cumsum(probs, axis=1)).sum(axis=1).clip(0, 6)
    mu = intercept + 0.65*(np.log1p(baseline)-center) + offsets
    latent = rng.logistic(mu, scale, len(arm))
    score = np.expm1(np.clip(latent, 0, math.log(109)))
    score[rng.random(len(arm)) < zero_mass] = 0
    return score


def _conditional_arms(p, endpoint_id, effect, intercept, cfg, rng, center, scale, zero_mass=0):
    arm = rng.choice(3, len(p), p=cfg["allocation"])
    seen = np.flatnonzero(np.isfinite(p.week24.to_numpy(float)))
    for i in seen:
        offsets = effect*np.array([0, cfg["low_effect_fraction"], 1])
        if endpoint_id == "cibic_plus":
            likelihood = ordinal_probs(intercept+offsets, scale)[:, int(p.week24.iloc[i])-1]
        else:
            base = p.baseline.iloc[i]
            if not np.isfinite(base):
                continue
            z = math.log1p(float(p.week24.iloc[i]))
            mu = intercept+0.65*(math.log1p(float(base))-center)+offsets
            likelihood = np.exp(npi_likelihood(z, mu, scale, zero_mass))
        weights = likelihood*np.asarray(cfg["allocation"])
        weights /= weights.sum()
        arm[i] = rng.choice(3, p=weights)
    return arm


def _observed_final(endpoint_id, y, baseline, arm):
    if endpoint_id == "cibic_plus":
        contrast, success = mann_whitney(y, arm)
        if not np.isfinite(contrast):
            return np.nan, False, False
        high = y[(arm == 2) & np.isfinite(y)]
        placebo = y[(arm == 0) & np.isfinite(y)]
        return float(high.mean()-placebo.mean()), success, True
    difference, variance, success = ancova(np.log1p(y), np.log1p(baseline), arm)
    return difference, success, bool(np.isfinite(variance))


def _final_result(endpoint_id, y, baseline, arm, week8, week16, rng, imputations,
                  settings=None, sensitivity=False):
    settings = settings or {}
    if endpoint_id == "cibic_plus":
        return fit_cibic_mi(y, arm, rng, m=imputations,
                            alpha=settings.get("cibic_prior_per_category", .5),
                            min_observed=settings.get("min_observed_per_arm", 3), sensitivity=sensitivity,
                            week8=week8, week16=week16)
    return fit_npi_mi(y, baseline, arm, rng, week8, week16, m=imputations,
                      donors=settings.get("npi_pmm_donors", 5),
                      min_observed=settings.get("min_observed_per_arm", 3), sensitivity=sensitivity)


def _final(endpoint_id, y, baseline, arm, week8, week16, rng, imputations, settings=None):
    result = _final_result(endpoint_id, y, baseline, arm, week8, week16, rng, imputations, settings)
    return result["difference"], result["success"], result["valid"]


def ordinal_interim_path(p, cfg):
    """As-of P(earlier rating | Week24 rating), to generate future trajectories."""
    defaults = cfg.get("cibic_interim_prior", {"strength":2., "sd":1., "8":1/3, "16":2/3})
    ratings = np.arange(1,8)
    result = {}
    for v in (8,16):
        center = 4 + defaults[str(v)]*(ratings-4)
        prior = np.exp(-.5*((ratings[None,:]-center[:,None])/defaults["sd"])**2)
        prior = defaults["strength"]*prior/prior.sum(axis=1,keepdims=True)
        counts = np.zeros((7,7))
        pairs = p[[f"week{v}","week24"]].dropna()
        if len(pairs):
            np.add.at(counts,(pairs.week24.to_numpy(int)-1,pairs[f"week{v}"].to_numpy(int)-1),1)
        result[str(v)]={"alpha":(prior+counts).tolist(),"observed_pairs":len(pairs),
                        "pairs_by_final_category":counts.sum(axis=1).astype(int).tolist(),
                        "prior_strength_per_final_category":defaults["strength"]}
    return result


def sample_ordinal_interim(y, path, rng):
    transition = np.array([rng.dirichlet(row) for row in path["alpha"]])
    probs = transition[np.asarray(y,int)-1]
    return (1+(rng.random((len(y),1))>np.cumsum(probs,axis=1)).sum(axis=1).clip(0,6)).astype(float)


def _power(spec, cfg, prior, completion, draws, seed, scale=None, zero_mass=.2,
           interim_rates=(.5,.5), path=None, ordinal_path=None):
    rng = np.random.default_rng(seed)
    path = path or cfg["interim_path_default"].get(spec["id"])
    wins = []
    endpoint_id = spec["id"]
    if endpoint_id == "cibic_plus" and ordinal_path is None:
        ordinal_path = ordinal_interim_path(pd.DataFrame(columns=["week8","week16","week24"]),cfg)
    if scale is None:
        nodes, weights = SCALE_PRIORS[endpoint_id]
        scale = float(nodes @ weights)
    for _ in range(draws):
        n = cfg["target"]
        arm = rng.choice(3, n, p=cfg["allocation"])
        baseline = np.zeros(n) if endpoint_id == "cibic_plus" else np.expm1(np.clip(rng.normal(1.7, 1.0, n), 0, math.log(109)))
        y = sample_outcomes(endpoint_id, baseline, arm, prior["effect_mean"],
                            0 if endpoint_id == "cibic_plus" else 1.7, cfg, rng, 1.7, scale,
                            zero_mass=zero_mass if endpoint_id == "npi_x_9" else 0)
        w8 = np.full(n, np.nan); w16 = np.full(n, np.nan)
        if ordinal_path:
            w8 = sample_ordinal_interim(y, ordinal_path["8"], rng)
            w16 = sample_ordinal_interim(y, ordinal_path["16"], rng)
        if path:
            w8 = np.clip(baseline + path["8"]["fraction"]*(y-baseline) + rng.normal(0, path["8"]["sd"], n), 0, 108)
            w16 = np.clip(baseline + path["16"]["fraction"]*(y-baseline) + rng.normal(0, path["16"]["sd"], n), 0, 108)
        w8[rng.random(n) > interim_rates[0]] = np.nan
        w16[rng.random(n) > interim_rates[1]] = np.nan
        y = y.astype(float)
        y[rng.random(n) > completion] = np.nan
        _, win, valid = _final(endpoint_id, y, baseline, arm, w8, w16, rng, cfg.get("imputations", 100), cfg.get("endpoint_imputation"))
        if valid:
            wins.append(win)
    return {**fe.probability(wins), "invalid_trials":draws-len(wins), "scenario_effect":prior["effect_mean"],
            "valid_trials":len(wins), "completion_probability":completion, "target":cfg["target"]}


def forecast_endpoint(p, elapsed, cfg, prior, spec, seed, safety, draws=None, on_draw=None):
    endpoint_id = spec["id"]
    if endpoint_id not in ("cibic_plus", "npi_x_9"):
        raise ValueError("unsupported endpoint")
    rng = np.random.default_rng(seed)
    M = draws or cfg["draws"]
    cutoff = pd.Timestamp(elapsed.iloc[-1].cutoff_date)
    effects, intercepts, scales, posterior, prior_mass, axis, center = posterior_grid(p, spec, cfg, prior)
    grid_indices = rng.choice(len(posterior), M, p=posterior)
    mature = (p.entry_date + pd.Timedelta(days=cfg["maturity_days"]) <= cutoff).to_numpy()
    observed = np.isfinite(p.week24.to_numpy(float))
    affected, exposure, remaining_risk = fe.safety_state(p, cutoff, safety)
    active_scale, exit_date = fe.active_completion_scale(p, cutoff, safety, cfg["maturity_days"])
    exited = exit_date.notna().to_numpy()
    gone_before = {v: (exit_date < p.entry_date + pd.Timedelta(days=v*7)).fillna(False).to_numpy() for v in (8, 16)}
    updates = operational_updates(cfg, int(elapsed.new_treatment_entries.sum()), len(elapsed),
                                  int((mature & observed).sum()), int((mature & ~observed).sum()),
                                  affected, exposure)
    completion = rng.beta(updates["completion"]["alpha"], updates["completion"]["beta"], M)
    rate = rng.gamma(updates["recruitment"]["shape"], 1/updates["recruitment"]["rate"], M)
    hazard = rng.gamma(updates["safety"]["shape"], 1/updates["safety"]["rate"], M)
    zero_alpha, zero_beta = npi_zero_posterior(p, cfg) if endpoint_id == "npi_x_9" else (0, 1)
    zero_draws = rng.beta(zero_alpha, zero_beta, M) if endpoint_id == "npi_x_9" else np.zeros(M)
    zero_mean = zero_alpha/(zero_alpha+zero_beta)
    interim = {visit:interim_update(p, cutoff, visit, cfg[f"interim{visit}_prior"]) for visit in (8,16)}
    interim_draws = {visit:rng.beta(v["alpha"],v["beta"],M) for visit,v in interim.items()}
    scale_mean = float(scales @ posterior)
    path = fe.interim_path(p, cfg, "npi_x_9") if endpoint_id == "npi_x_9" else None
    ordinal_path = ordinal_interim_path(p, cfg) if endpoint_id == "cibic_plus" else None
    power = _power(spec, cfg, prior, float(completion.mean()), M, seed+1000000,
                   scale=scale_mean, zero_mass=zero_mean,
                   interim_rates=tuple(float(interim_draws[v].mean()) for v in (8,16)), path=path, ordinal_path=ordinal_path)
    results = {}
    for stop in ("target", "calendar"):
        horizon = 104 if stop == "target" else cfg["calendar_horizon_weeks"]
        remaining = max(0, cfg["target"]-len(p))
        arrivals = rng.poisson(rate[:, None], size=(M, horizon))
        cumulative = np.minimum(np.cumsum(arrivals, axis=1), remaining)
        hit = np.ones(M, bool) if remaining == 0 else cumulative[:, -1] >= remaining
        times = np.zeros(M) if remaining == 0 else np.where(hit, (cumulative >= remaining).argmax(axis=1)+1, np.nan)
        future_n = cumulative[:, -1]
        contrasts, wins, ae_counts, missing_counts, readout_weeks = [], [], [], [], []
        diagnostic_diffs, diagnostic_wins = [], []
        sensitivity = {f"delta_{d}":[] for d in ((1, 2) if endpoint_id == "cibic_plus" else (2, 4))}
        fmi, observed_counts, completed_counts, zero_fractions = [], [], [], []
        invalid_reasons, reduced_pools, degenerate_trials, history_fallbacks = {}, 0, 0, []
        for m in range(M):
            nnew = int(future_n[m])
            effect, intercept, scale = effects[grid_indices[m]], intercepts[grid_indices[m]], scales[grid_indices[m]]
            known_base = p.baseline.to_numpy(float)
            if endpoint_id == "cibic_plus":
                baseline = np.zeros(len(p)+nnew)
            else:
                empirical = known_base[np.isfinite(known_base)]
                newbase = rng.choice(empirical, nnew) if len(empirical) else np.expm1(np.clip(rng.normal(1.7, 1.0, nnew), 0, math.log(109)))
                baseline = np.concatenate([np.where(np.isfinite(known_base), known_base, 5.0), newbase])
            arm = np.concatenate([_conditional_arms(p, endpoint_id, effect, intercept, cfg, rng, center, scale, zero_draws[m]),
                                  rng.choice(3, nnew, p=cfg["allocation"])])
            y = sample_outcomes(endpoint_id, baseline, arm, effect, intercept, cfg, rng, center, scale,
                                zero_mass=zero_draws[m]).astype(float)
            w8 = np.full(len(y), np.nan); w16 = np.full(len(y), np.nan)
            if endpoint_id == "cibic_plus":
                w8 = sample_ordinal_interim(y, ordinal_path["8"], rng)
                w16 = sample_ordinal_interim(y, ordinal_path["16"], rng)
            if endpoint_id == "npi_x_9":
                w8 = baseline + path["8"]["fraction"]*(y-baseline) + rng.normal(0, path["8"]["sd"], len(y))
                w16 = baseline + path["16"]["fraction"]*(y-baseline) + rng.normal(0, path["16"]["sd"], len(y))
            if endpoint_id == "npi_x_9":
                w8 = np.clip(w8, 0, 108)
                w16 = np.clip(w16, 0, 108)
            for visit, values in ((8, w8), (16, w16)):
                values[rng.random(len(values)) > interim_draws[visit][m]] = np.nan
                values[:len(p)][gone_before[visit]] = np.nan
                known = p[f"week{visit}"].to_numpy(float)
                values[:len(p)][np.isfinite(known)] = known[np.isfinite(known)]
                past = (p.entry_date + pd.Timedelta(days=visit*7+7) <= cutoff).to_numpy()
                values[:len(p)][past & ~np.isfinite(known)] = np.nan
            keep = rng.random(len(y)) < completion[m]
            keep[:len(p)] = rng.random(len(p)) < np.minimum(1, completion[m] * active_scale)
            keep[:len(p)][exited] = False
            keep[:len(p)][mature] = observed[mature]
            keep[:len(p)][observed] = True
            y[:len(p)][observed] = p.week24.to_numpy(float)[observed]
            y[~keep] = np.nan
            analysis = _final_result(endpoint_id, y, baseline, arm, w8, w16, rng,
                                     cfg.get("imputations", 100), cfg.get("endpoint_imputation"), sensitivity=True)
            contrast, win, valid = analysis["difference"], analysis["success"], analysis["valid"]
            if valid:
                fmi.append(analysis["fraction_missing_information"])
                d = analysis["diagnostics"]
                observed_counts.append(d["observed"]); completed_counts.append(d["completed_rows"])
                if d.get("imputed_zero_fraction") is not None:
                    zero_fractions.append(d["imputed_zero_fraction"])
                reduced_pools += int(d.get("reduced_donor_pools", 0) > 0)
                history_fallbacks.append(d.get("history_fallback_patients",0))
                degenerate_trials += int(analysis.get("degenerate", False))
                for label, result in analysis["sensitivities"].items():
                    if result["valid"]:
                        sensitivity[label].append(result["success"])
            else:
                reason = analysis.get("reason", "invalid_analysis")
                invalid_reasons[reason] = invalid_reasons.get(reason, 0) + 1
            odiff, owin, ovalid = _observed_final(endpoint_id, y, baseline, arm)
            if ovalid:
                diagnostic_diffs.append(odiff); diagnostic_wins.append(owin)
            contrasts.append(contrast); wins.append(win)
            if on_draw:
                on_draw(stop, m, M, contrast, win)
            missing_counts.append(int((~keep).sum()))
            ae_counts.append(int(affected + rng.binomial(1, 1-np.exp(-hazard[m]*remaining_risk)).sum()
                                 + rng.binomial(nnew, 1-np.exp(-hazard[m]*26))))
            last_entry_week = int(times[m]) if nnew and hit[m] else (int(np.flatnonzero(arrivals[m] > 0)[-1]+1) if nnew else 0)
            readout_days = cfg.get("readout_days", 175)
            existing_readout = float(max(0, (p.entry_date.max()-cutoff).days+readout_days)/7) if len(p) else 0
            readout_weeks.append(max(existing_readout, last_entry_week+readout_days/7 if nnew else 0))
        valid = np.isfinite(contrasts)
        results[stop] = {
            "prob_reach_target":fe.probability(hit),
            "completion_weeks_given_reached":dict(zip(["p10","p50","p90"], np.quantile(times[hit],[.1,.5,.9]).tolist())) if hit.any() else None,
            "future_entries":{"p10_p50_p90":np.quantile(future_n,[.1,.5,.9]).tolist()},
            "enrollment_band":[{"week":j+1,"p10_p50_p90":np.quantile(cumulative[:,j],[.1,.5,.9]).tolist()} for j in range(horizon)],
            "predictive_difference":fe.summary(contrasts),
            "success_probability":fe.probability(np.asarray(wins)[valid]),
            "valid_trials":int(valid.sum()), "dropout":fe.summary(missing_counts),
            "invalid_trials":int(M-valid.sum()), "invalid_reasons":invalid_reasons,
            "missing_data_sensitivity":{label:{**fe.probability(values), "valid_trials":len(values)} for label,values in sensitivity.items()},
            "sensitivity_labels":{label:f"{label.split('_')[1]} {'rating categories' if endpoint_id == 'cibic_plus' else 'raw NPI-X points'} worse" for label in sensitivity},
            "observed_case_diagnostic":{"success_probability":fe.probability(diagnostic_wins),
                                        "predictive_difference":fe.summary(diagnostic_diffs), "valid_trials":len(diagnostic_wins)},
            "imputation_diagnostics":{"fraction_missing_information":fe.summary(fmi),
                                      "observed_comparison_patients":fe.summary(observed_counts),
                                      "completed_comparison_rows":fe.summary(completed_counts),
                                      "imputed_zero_fraction":fe.summary(zero_fractions) if zero_fractions else None,
                                      "trials_with_reduced_donor_pools":reduced_pools,
                                      "history_fallback_patients":fe.summary(history_fallbacks),
                                      "degenerate_trials":degenerate_trials},
            "affected_subjects_forecast":fe.summary(ae_counts),
            "readout_weeks_from_cutoff":fe.summary(readout_weeks),
            "readout_dates_p10_p50_p90":[str((cutoff+pd.Timedelta(weeks=float(w))).date()) for w in np.quantile(readout_weeks,[.1,.5,.9])],
        }
    observed_values = p.week24.to_numpy(float)[observed]
    if len(observed_values) >= 2:
        replicated_means, replicated_sds, replicated_zero = [], [], []
        actual_baseline = p.baseline.to_numpy(float)[observed]
        for ix in grid_indices[:min(M, 200)]:
            arms = rng.choice(3, len(observed_values), p=cfg["allocation"])
            base = np.zeros(len(arms)) if endpoint_id == "cibic_plus" else np.where(
                np.isfinite(actual_baseline), actual_baseline, 5.0)
            sample = sample_outcomes(endpoint_id, base, arms, effects[ix], intercepts[ix], cfg, rng, center, scales[ix],
                                     zero_mass=zero_mean)
            replicated_means.append(float(np.mean(sample)))
            replicated_sds.append(float(np.std(sample, ddof=1)))
            if endpoint_id == "npi_x_9":
                replicated_zero.append(float(np.mean(sample == 0)))
        checks = {"n":len(observed_values), "observed_mean":float(observed_values.mean()),
                  "replicated_mean":fe.summary(replicated_means),
                  "observed_sd":float(observed_values.std(ddof=1)),
                  "replicated_sd":fe.summary(replicated_sds)}
        if endpoint_id == "cibic_plus":
            checks["observed_category_counts"] = np.bincount(observed_values.astype(int), minlength=8)[1:8].tolist()
        else:
            checks["observed_zero_fraction"] = float(np.mean(observed_values == 0))
            checks["replicated_zero_fraction"] = fe.summary(replicated_zero)
    else:
        checks = {"n":len(observed_values), "status":"insufficient_data"}
    return {"status":"ok", "endpoint_id":endpoint_id,
            "analysis":{"version":ANALYSIS_VERSION, "method":spec["analysis"], "imputations":cfg.get("imputations",100),
                        "missingness":"exchangeable within simulated arm and most recent recorded change category; sparse cells fall back to arm" if endpoint_id == "cibic_plus" else "MAR given arm, baseline and available earlier scores; within-arm predictive mean matching",
                        "test_estimand":"P(high rating > placebo rating) + 0.5 P(tie), null 0.5" if endpoint_id == "cibic_plus" else "baseline-adjusted log(1 + score) difference",
                        "death_handling":"missing outcome under exploratory benchmark; no death-specific estimand",
                        "benchmark":"exploratory endpoint-specific, not overall trial success",
                        "limitations":["Imputation adds assumptions, not observed patients; actual arms remain excluded.",
                            "CIBIC+ uses recorded Week 8/16 ratings, with no baseline score invented. Sparse history cells fall back to arm and depend on the Dirichlet prior." if endpoint_id == "cibic_plus" else
                            "Donor imputation preserves zeros and observed score support but cannot extrapolate beyond available same-arm donors.",
                            "Forward completion remains outcome-independent; sensitivity shifts do not identify unobserved deterioration.",
                            "Model choices were developed retrospectively; weekly parameters use only as-of data."]},
            "prior":grid_summary(effects, prior_mass, axis),
            "updated":grid_summary(effects, posterior, axis),
            "residual_scale_prior_mean":float(scales @ prior_mass),
            "residual_scale_updated_mean":scale_mean,
            "posterior_predictive_check":checks,
            "observed_week24_pairs":int(observed.sum()), "mature_subjects":int(mature.sum()),
            "completion_posterior_mean":float(completion.mean()),
            "interim_availability_posterior_mean":{str(v):float(interim_draws[v].mean()) for v in (8,16)} if interim else None,
            "arrival_rate_posterior_mean":float(rate.mean()),
            "npi_structural_zero_posterior_mean":zero_mean if endpoint_id == "npi_x_9" else None,
            "safety":{"observed_affected":affected,"person_weeks":exposure,
                      "hazard_posterior_mean":float(hazard.mean()),
                      "forecast":results["target"]["affected_subjects_forecast"]},
            "interim_path":path, "ordinal_interim":ordinal_path, "power":power, "stopping_scenarios":results}
