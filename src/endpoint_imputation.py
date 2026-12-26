"""Support-preserving MI for exploratory CIBIC+ and NPI-X final analyses.

Inputs are one completed *simulated* trial. Arm is its simulated allocation,
never the source trial's actual assignment. No files or future records are read.
"""
import math

import numpy as np

from final_analysis import _imputation_design, critical_t

ANALYSIS_VERSION = "endpoint-mi-v1"


def invalid(reason):
    return {"valid": False, "difference": np.nan, "variance": np.nan,
            "success": False, "reason": reason}


def pool(estimates, within, complete_df, null=0.0):
    """Rubin + Barnard--Rubin pooling; smaller than null is favorable."""
    estimates, within = np.asarray(estimates), np.asarray(within)
    m = len(estimates)
    mean = float(estimates.mean())
    ubar, between = float(within.mean()), float(estimates.var(ddof=1))
    total = ubar + (1 + 1 / m) * between
    if not np.isfinite(total) or total < 0:
        return invalid("nonfinite_pooled_variance")
    # A constant endpoint contains no information for a superiority test.
    if total == 0:
        return {"valid": True, "difference": mean, "variance": 0., "success": False,
                "degrees_of_freedom": float(complete_df), "fraction_missing_information": 0.,
                "degenerate": True}
    fraction = min(1., max(0., (1 + 1 / m) * between / total))
    old_df = (m - 1) / fraction**2 if fraction else math.inf
    obs_df = complete_df * (complete_df + 1) / (complete_df + 3) * (1 - fraction)
    df = 1 / (1 / old_df + 1 / obs_df) if obs_df > 0 else 0.
    return {"valid": True, "difference": mean, "variance": total,
            "success": bool(mean < null and (null - mean) / math.sqrt(total) > critical_t(df)),
            "degrees_of_freedom": float(df), "fraction_missing_information": fraction,
            "within_variance": ubar, "between_variance": between}


def impute_categorical(y, arm, rng, m=100, alpha=.5, min_observed=3, week8=None, week16=None):
    """Dirichlet-multinomial MI within simulated arm and recorded history.

    No baseline CIBIC+ score is invented. Most recent recorded rating is grouped
    as improved (1..3), unchanged (4), worsened (5..7), or unavailable. A cell
    with fewer than min_observed scores falls back to its arm, reported below.
    A weak symmetric prior gives unobserved but valid categories nonzero
probability. Parameters are drawn anew for each imputation.
"""
    y, arm = np.asarray(y, float), np.asarray(arm, int)
    seen = np.isfinite(y)
    if m < 2 or alpha <= 0:
        raise ValueError("m >= 2 and positive categorical prior mass required")
    if np.any((y[seen] < 1) | (y[seen] > 7) | (y[seen] != np.floor(y[seen]))):
        raise ValueError("CIBIC+ ratings must be integers in 1..7")
    if not np.isin(arm, [0, 1, 2]).all():
        raise ValueError("unknown simulated arm")
    complete = np.tile(y, (m, 1))
    w8 = np.full(len(y), np.nan) if week8 is None else np.asarray(week8, float)
    w16 = np.full(len(y), np.nan) if week16 is None else np.asarray(week16, float)
    for values in (w8, w16):
        finite = values[np.isfinite(values)]
        if np.any((finite < 1) | (finite > 7) | (finite != np.floor(finite))):
            raise ValueError("CIBIC+ interim ratings must be integers in 1..7")
    last = np.where(np.isfinite(w16), w16, w8)
    history = np.where(~np.isfinite(last), 0, np.where(last <= 3, 1, np.where(last == 4, 2, 3)))
    fallback = 0
    counts = {}
    for a in (0, 2):
        rows = arm == a
        observed = rows & seen
        if observed.sum() < min_observed:
            return None, {"reason": "too_few_observed_ratings_in_comparison_arm"}
        count = np.bincount(y[observed].astype(int), minlength=8)[1:8]
        counts[str(a)] = count.tolist()
        # Fallback cells share the same draw of their pooled arm distribution.
        pooled_probabilities = rng.dirichlet(count + alpha, size=m)
        for h in range(4):
            missing = rows & ~seen & (history == h)
            if not missing.any():
                continue
            cell = observed & (history == h)
            if cell.sum() >= min_observed:
                cell_count = np.bincount(y[cell].astype(int), minlength=8)[1:8]
                probabilities = rng.dirichlet(cell_count + alpha, size=m)
            else:
                probabilities = pooled_probabilities
                fallback += int(missing.sum())
            uniforms = rng.random((m, missing.sum(), 1))
            complete[:, missing] = 1 + (uniforms > np.cumsum(probabilities, axis=1)[:, None, :]).sum(axis=2).clip(0, 6)
    # Low dose is not used in this final contrast; its missing scores stay missing.
    use = np.isin(arm, [0, 2])
    return complete, {"observed": int((seen & use).sum()), "missing": int((~seen & use).sum()),
                      "completed_rows": int(use.sum()), "prior_per_category": alpha,
                      "history_fallback_patients": fallback,
                      "observed_category_counts_by_simulated_arm": counts}


def rank_analysis(complete, arm):
    """Pool P(high > placebo) + .5 P(tie), using placement variances.

The reported difference stays in mean rating units for dashboard compatibility;
the success test uses the probabilistic index, whose null is .5. Category
counts allow exact tie handling without assuming equally spaced categories
in the test. Variances are the two-sample U-statistic/placement approximation.
"""
    m = len(complete)
    arm = np.asarray(arm)
    counts = []
    for a in (0, 2):
        vals = complete[:, arm == a].astype(int) - 1
        if vals.shape[1] < 3:
            return invalid("too_few_patients_in_comparison_arm")
        c = np.zeros((m, 7))
        np.add.at(c, (np.arange(m)[:, None], vals), 1)
        counts.append(c)
    c0, c2 = counts
    n0, n2 = c0.sum(axis=1), c2.sum(axis=1)
    p0, p2 = c0 / n0[:, None], c2 / n2[:, None]
    high_placement = np.cumsum(p0, axis=1) - .5 * p0
    control_placement = 1 - np.cumsum(p2, axis=1) + .5 * p2
    index = np.sum(p2 * high_placement, axis=1)
    var2 = np.sum(p2 * (high_placement - index[:, None])**2, axis=1) / (n2 - 1)
    var0 = np.sum(p0 * (control_placement - index[:, None])**2, axis=1) / (n0 - 1)
    result = pool(index, var0 + var2, int(n0[0] + n2[0] - 2), null=.5)
    result["test_estimate"] = result["difference"]
    result["test_null"] = .5
    result["difference"] = float(((p2 - p0) @ np.arange(1, 8)).mean())
    return result


def fit_cibic_mi(y, arm, rng, m=100, alpha=.5, sensitivity=True, min_observed=3, week8=None, week16=None):
    complete, diagnostics = impute_categorical(y, arm, rng, m, alpha, min_observed, week8, week16)
    if complete is None:
        return invalid(diagnostics["reason"])
    result = rank_analysis(complete, arm)
    result["diagnostics"] = {k: v for k, v in diagnostics.items() if k != "observed_category_counts_by_simulated_arm"}
    if sensitivity:
        missing_high = ~np.isfinite(y) & (np.asarray(arm) == 2)
        result["sensitivities"] = {}
        for delta in (1, 2):
            shifted = complete.copy()
            shifted[:, missing_high] = np.minimum(7, shifted[:, missing_high] + delta)
            result["sensitivities"][f"delta_{delta}"] = rank_analysis(shifted, arm)
    return result


def impute_pmm(y, baseline, arm, rng, week8=None, week16=None, m=100, donors=5, min_observed=3):
    """Type-1 predictive mean matching on log1p NPI-X, within simulated arm.

Draw regression parameters, match missing predictions to fitted predictions
for observed donors, and randomly copy one of k nearest donor outcomes.
This keeps exact zeros and the observed score support. Regression uses all
observed arms; donor pools are arm-specific. No unobserved donor is used.
"""
    y, baseline, arm = np.asarray(y, float), np.asarray(baseline, float), np.asarray(arm, int)
    if m < 2 or donors < 1:
        raise ValueError("m >= 2 and at least one donor required")
    seen = np.isfinite(y)
    if np.any((y[seen] < 0) | (y[seen] > 108)):
        raise ValueError("NPI-X scores must be in 0..108")
    if seen.sum() < 6 or not np.isfinite(baseline).any():
        return None, {"reason": "insufficient_observed_scores_or_baselines"}
    if not np.isin(arm, [0, 1, 2]).all():
        raise ValueError("unknown simulated arm")
    for a in (0, 2):
        if ((arm == a) & seen).sum() < min_observed:
            return None, {"reason": "too_few_observed_donors_in_comparison_arm"}
    w8 = np.full(len(y), np.nan) if week8 is None else np.log1p(week8)
    w16 = np.full(len(y), np.nan) if week16 is None else np.log1p(week16)
    z = np.log1p(y)
    x, b = _imputation_design(np.log1p(baseline), arm, w8, w16)
    # Greedy rank selection avoids a pseudoinverse pretending unidentified
    # coefficients are known when visits or score categories are sparse.
    active = [0]
    for j in range(1, x.shape[1]):
        if np.linalg.matrix_rank(x[seen][:, active + [j]]) > len(active):
            active.append(j)
    x = x[:, active]
    xo = x[seen]
    df = len(xo) - len(active)
    if df < 3:
        return None, {"reason": "insufficient_regression_degrees_of_freedom"}
    inv = np.linalg.inv(xo.T @ xo)
    beta = inv @ xo.T @ z[seen]
    sse = max(float(np.sum((z[seen] - xo @ beta)**2)), 1e-8)
    variance = sse / rng.chisquare(df, size=m)
    eigval, eigvec = np.linalg.eigh(inv)
    root = eigvec @ np.diag(np.sqrt(np.maximum(eigval, 0)))
    sampled = beta + (rng.normal(size=(m, len(active))) @ root.T) * np.sqrt(variance)[:, None]
    complete = np.tile(y, (m, 1))
    reduced = 0
    for a in (0, 2):
        observed = np.flatnonzero(seen & (arm == a))
        missing = np.flatnonzero(~seen & (arm == a))
        if not len(missing):
            continue
        k = min(donors, len(observed))
        reduced += int(k < donors)
        donor_prediction = x[observed] @ beta
        missing_prediction = sampled @ x[missing].T
        distance = np.abs(missing_prediction[:, :, None] - donor_prediction)
        # Break exact prediction ties randomly (e.g. all observed scores zero).
        distance += rng.random(distance.shape) * 1e-10
        nearest = np.argpartition(distance, k - 1, axis=2)[:, :, :k]
        choice = rng.integers(k, size=(m, len(missing), 1))
        selected = np.take_along_axis(nearest, choice, axis=2)[..., 0]
        complete[:, missing] = y[observed[selected]]
    use = np.isin(arm, [0, 2])
    missing = ~seen & use
    return complete, {"observed": int((seen & use).sum()), "missing": int(missing.sum()),
                      "completed_rows": int(use.sum()), "donors": donors, "reduced_donor_pools": reduced,
                      "imputed_zero_fraction": float((complete[:, missing] == 0).mean()) if missing.any() else None,
                      "baseline_log": b}


def log_ancova_analysis(complete, baseline_log, arm):
    arm = np.asarray(arm)
    use = np.isin(arm, [0, 2])
    b = baseline_log[use]
    x = np.column_stack([np.ones(use.sum()), (arm[use] == 2).astype(float), b - b.mean()])
    # Constant baseline is a legitimate edge case; drop it explicitly.
    if np.std(b) < 1e-9:
        x = x[:, :2]
    if np.linalg.matrix_rank(x) < x.shape[1] or use.sum() <= x.shape[1] + 2:
        return invalid("singular_final_analysis")
    inv = np.linalg.inv(x.T @ x)
    z = np.log1p(complete[:, use])
    beta = (inv @ x.T @ z.T).T
    df = use.sum() - x.shape[1]
    variance = np.sum((z - beta @ x.T)**2, axis=1) / df * inv[1, 1]
    return pool(beta[:, 1], variance, df)


def fit_npi_mi(y, baseline, arm, rng, week8=None, week16=None, m=100, donors=5,
               sensitivity=True, min_observed=3):
    complete, diagnostics = impute_pmm(y, baseline, arm, rng, week8, week16, m, donors, min_observed)
    if complete is None:
        return invalid(diagnostics["reason"])
    b = diagnostics.pop("baseline_log")
    result = log_ancova_analysis(complete, b, arm)
    result["diagnostics"] = diagnostics
    if sensitivity:
        missing_high = ~np.isfinite(y) & (np.asarray(arm) == 2)
        result["sensitivities"] = {}
        for delta in (2, 4):
            shifted = complete.copy()
            shifted[:, missing_high] = np.minimum(108, shifted[:, missing_high] + delta)
            result["sensitivities"][f"delta_{delta}"] = log_ancova_analysis(shifted, b, arm)
    return result
