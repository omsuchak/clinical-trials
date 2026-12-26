"""Exploratory endpoint-specific final analyses for simulated completed trials."""
import math

import numpy as np


def critical_t(df):
    if df < 1:
        return math.inf
    if df < 2:
        return 12.706204736432095
    if df < 3:
        return 4.302652729696142
    z = 1.959963984540054
    return (z + (z**3+z)/(4*df)
            + (5*z**5+16*z**3+3*z)/(96*df**2)
            + (3*z**7+19*z**5+17*z**3-15*z)/(384*df**3)
            + (79*z**9+776*z**7+1482*z**5-1920*z**3-945*z)/(92160*df**4))


def ancova(y, baseline, arm):
    use = np.isfinite(y) & np.isfinite(baseline) & np.isin(arm, [0, 2])
    y, baseline, arm = y[use], baseline[use], arm[use]
    if len(y) < 6 or not np.any(arm == 0) or not np.any(arm == 2):
        return np.nan, np.nan, False
    x = np.column_stack([np.ones(len(y)), (arm == 2).astype(float), baseline-baseline.mean()])
    if np.linalg.matrix_rank(x) < 3:
        return np.nan, np.nan, False
    gram = np.linalg.inv(x.T @ x)
    beta = gram @ x.T @ y
    resid = y - x @ beta
    variance = float(resid @ resid / (len(y)-3))
    se2 = max(0.0, variance * gram[1, 1])
    success = se2 > 0 and beta[1] < 0 and abs(beta[1])/math.sqrt(se2) > critical_t(len(y)-3)
    return float(beta[1]), float(se2), bool(success)


def _imputation_design(baseline, arm, week8, week16):
    center = float(np.nanmean(baseline))
    b = np.where(np.isfinite(baseline), baseline, center)
    columns = [np.ones(len(b)), (arm == 1).astype(float), (arm == 2).astype(float), b-center]
    for interim in (week8, week16):
        seen = np.isfinite(interim)
        columns.extend([np.where(seen, interim-b, 0.0), seen.astype(float)])
    x = np.column_stack(columns)
    # Drop columns without information in observed final outcomes.
    return x, b


def _invalid(observed, missing):
    return {"difference": np.nan, "variance": np.nan, "success": False,
            "valid": False, "observed": int(observed.sum()), "missing": int(missing.sum())}


def _mi_complete(y, baseline, arm, rng, week8, week16, m, bounds):
    """Draw m completed outcome vectors (before any delta shift); None if not estimable.

    The random draws happen in the same order as the original single-function
    implementation, so results are unchanged by this split.
    """
    observed = np.isfinite(y)
    missing = ~observed
    if m < 2:
        raise ValueError("at least two imputations are required")
    if observed.sum() < 6 or not np.isfinite(baseline).any():
        return None
    x, b = _imputation_design(baseline, arm, week8, week16)
    active = [0]
    for j in range(1, x.shape[1]):
        if np.std(x[observed, j]) > 1e-9:
            active.append(j)
    x = x[:, active]
    xo = x[observed]
    if len(xo) <= len(active) + 3 or not np.any(arm == 0) or not np.any(arm == 2):
        return None
    gram = xo.T @ xo
    inv = np.linalg.pinv(gram)
    beta = inv @ xo.T @ y[observed]
    residual = y[observed] - xo @ beta
    df = max(3, len(xo)-len(active))
    sse = max(float(residual @ residual), 1e-8)
    sigma2 = sse / rng.chisquare(df, size=m)
    eigval, eigvec = np.linalg.eigh(inv)
    root = eigvec @ np.diag(np.sqrt(np.maximum(eigval, 0)))
    sampled_beta = beta + (rng.normal(size=(m, len(active))) @ root.T) * np.sqrt(sigma2)[:, None]
    completed = np.tile(y, (m, 1))
    if missing.any():
        mu = sampled_beta @ x[missing].T
        fill = mu + rng.normal(size=mu.shape) * np.sqrt(sigma2)[:, None]
        if bounds is not None:
            lo, hi = bounds
            for _ in range(6):
                bad = (fill < lo) | (fill > hi)
                if not bad.any():
                    break
                replacement = mu + rng.normal(size=mu.shape) * np.sqrt(sigma2)[:, None]
                fill = np.where(bad, replacement, fill)
            fill = np.clip(fill, lo, hi)
        completed[:, missing] = fill
    return completed, b


def _shift(completed, arm, missing, bounds, delta_high=0, delta_placebo=0):
    """Add deltas to imputed (not observed) high-dose and placebo outcomes."""
    out = completed.copy()
    for a, delta in ((2, delta_high), (0, delta_placebo)):
        cols = missing & (arm == a)
        if delta and cols.any():
            out[:, cols] += delta
            if bounds is not None:
                out[:, cols] = np.clip(out[:, cols], *bounds)
    return out


def _pool(completed, b, arm, observed, missing, m, delta_high=0):
    use = np.isin(arm, [0, 2])
    if use.sum() < 6:
        return _invalid(observed, missing)
    final_x = np.column_stack([np.ones(use.sum()), (arm[use] == 2).astype(float), b[use]-b[use].mean()])
    if np.linalg.matrix_rank(final_x) < 3:
        return _invalid(observed, missing)
    final_inv = np.linalg.inv(final_x.T @ final_x)
    final_beta = (final_inv @ final_x.T @ completed[:, use].T).T
    final_resid = completed[:, use] - final_beta @ final_x.T
    estimates = final_beta[:, 1]
    within = np.sum(final_resid**2, axis=1) / (use.sum()-3) * final_inv[1, 1]
    mean = float(estimates.mean())
    ubar = float(within.mean())
    between = float(estimates.var(ddof=1))
    total = ubar + (1 + 1/m) * between
    if total <= 0 or not np.isfinite(total):
        return {"difference": mean, "variance": total, "success": False,
                "valid": False, "observed": int(observed.sum()), "missing": int(missing.sum())}
    # Barnard-Rubin small-sample adjustment caps the MI reference degrees of
    # freedom by the information available in a finite completed trial.
    fraction = min(1.0, max(0.0, (1+1/m)*between/total))
    old_df = (m-1)/fraction**2 if fraction > 0 else math.inf
    complete_df = use.sum()-3
    complete_adjusted = complete_df*(complete_df+1)/(complete_df+3)
    observed_df = (1-fraction)*complete_adjusted
    degrees = 1/(1/old_df + 1/observed_df) if observed_df > 0 else 0
    win = mean < 0 and abs(mean)/math.sqrt(total) > critical_t(degrees)
    return {"difference": mean, "variance": total, "success": bool(win),
            "valid": True, "observed": int(observed.sum()), "missing": int(missing.sum()),
            "imputations": m, "delta_high": delta_high,
            "degrees_of_freedom": float(degrees), "fraction_missing_information": float(fraction)}


def _inputs(y, baseline, arm, week8, week16):
    y = np.asarray(y, float)
    baseline = np.asarray(baseline, float)
    arm = np.asarray(arm, int)
    week8 = np.full(len(y), np.nan) if week8 is None else np.asarray(week8, float)
    week16 = np.full(len(y), np.nan) if week16 is None else np.asarray(week16, float)
    return y, baseline, arm, week8, week16


def fit_mi(y, baseline, arm, rng, week8=None, week16=None, m=100,
           delta_high=0, bounds=None):
    """Normal regression MI with Rubin pooling and baseline-adjusted final ANCOVA.

    Interim assessments are predictors only when observed. The design includes
    their availability indicators. Imputation is conditional on randomized arm.
    Bounds are enforced by rejection sampling, with clipping as a rare fallback.
    """
    y, baseline, arm, week8, week16 = _inputs(y, baseline, arm, week8, week16)
    observed, missing = np.isfinite(y), ~np.isfinite(y)
    drawn = _mi_complete(y, baseline, arm, rng, week8, week16, m, bounds)
    if drawn is None:
        return _invalid(observed, missing)
    completed, b = drawn
    completed = _shift(completed, arm, missing, bounds, delta_high=delta_high)
    return _pool(completed, b, arm, observed, missing, m, delta_high)


def tipping_grid(y, baseline, arm, rng, week8=None, week16=None, m=100, bounds=None,
                 deltas_high=(0, 1, 2, 3, 4, 5, 6), deltas_placebo=(0, 2, 4)):
    """Success of the final analysis when imputed outcomes are shifted by arm.

    One set of m imputations is shifted by delta_high (imputed high-dose outcomes)
    and delta_placebo (imputed placebo outcomes), worse being larger. Returns
    success[i][j] for deltas_placebo[i], deltas_high[j], or None if not estimable.
    """
    y, baseline, arm, week8, week16 = _inputs(y, baseline, arm, week8, week16)
    observed, missing = np.isfinite(y), ~np.isfinite(y)
    drawn = _mi_complete(y, baseline, arm, rng, week8, week16, m, bounds)
    if drawn is None:
        return None
    completed, b = drawn
    grid = []
    for dp in deltas_placebo:
        row = []
        for dh in deltas_high:
            res = _pool(_shift(completed, arm, missing, bounds, dh, dp), b, arm, observed, missing, m, dh)
            row.append(bool(res["success"]) if res["valid"] else None)
        grid.append(row)
    return grid


def mann_whitney(y, arm):
    """Two-sided tie-adjusted normal Mann-Whitney test, with lower favorable."""
    use = np.isfinite(y) & np.isin(arm, [0, 2])
    values, groups = np.asarray(y)[use], np.asarray(arm)[use]
    n0, n2 = int((groups == 0).sum()), int((groups == 2).sum())
    if n0 < 3 or n2 < 3:
        return np.nan, False
    order = np.argsort(values, kind="mergesort")
    sorted_y = values[order]
    ranks = np.empty(len(values), float)
    starts = np.r_[0, np.flatnonzero(np.diff(sorted_y) != 0) + 1]
    ends = np.r_[starts[1:], len(values)]
    tie_term = 0.0
    for start, end in zip(starts, ends):
        ranks[order[start:end]] = (start + end + 1) / 2
        length = end - start
        tie_term += length**3-length
    u2 = float(ranks[groups == 2].sum() - n2*(n2+1)/2)
    n = n0+n2
    var = n0*n2/12 * ((n+1) - tie_term/(n*(n-1)))
    if var <= 0:
        return np.nan, False
    z = (u2-n0*n2/2)/math.sqrt(var)
    # Two-sided 5% threshold and favorable direction.
    return float(u2/(n0*n2)), bool(z < -1.959963984540054)
