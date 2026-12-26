"""Validated prior settings and conjugate updates shared by exports and forecasts."""
from copy import deepcopy
import math


def _positive(value, name):
    x = float(value)
    if not math.isfinite(x) or x <= 0:
        raise ValueError(f"{name} must be positive and finite")
    return x


def effect_prior(spec, max_abs=12, max_sd=10):
    if spec.get("family", "normal") != "normal":
        raise ValueError("effect prior family must be normal")
    mean = float(spec["mean"])
    sd = _positive(spec["sd"], "effect.sd")
    if not math.isfinite(mean) or abs(mean) > max_abs or sd > max_sd:
        raise ValueError(f"effect mean must be within ±{max_abs} and SD within (0, {max_sd}]")
    return {"effect_mean": mean, "effect_sd": sd}


def gamma_prior(spec, name):
    if spec.get("family", "gamma") != "gamma":
        raise ValueError(f"{name} family must be gamma")
    if "shape" in spec and "rate" in spec:
        shape = _positive(spec["shape"], f"{name}.shape")
        rate = _positive(spec["rate"], f"{name}.rate")
    else:
        mean = _positive(spec["mean"], f"{name}.mean")
        sd = _positive(spec["sd"], f"{name}.sd")
        shape, rate = (mean / sd) ** 2, mean / sd ** 2
    mean, sd = shape/rate, math.sqrt(shape)/rate
    ceiling = 20 if name == "arrival" else 2
    if not all(math.isfinite(x) for x in (shape, rate, mean, sd)) or mean > ceiling or sd > ceiling:
        raise ValueError(f"{name} mean and SD must each be at most {ceiling}")
    return {"shape": shape, "rate": rate}


def beta_prior(spec, name="completion"):
    if spec.get("family", "beta") != "beta":
        raise ValueError(f"{name} family must be beta")
    if "alpha" in spec and "beta" in spec:
        alpha = _positive(spec["alpha"], f"{name}.alpha")
        beta = _positive(spec["beta"], f"{name}.beta")
    else:
        mean = float(spec["mean"])
        if not math.isfinite(mean) or not 0 < mean < 1:
            raise ValueError(f"{name}.mean must be between 0 and 1")
        concentration = _positive(spec["concentration"], f"{name}.concentration")
        alpha, beta = mean * concentration, (1 - mean) * concentration
    if alpha + beta > 10000:
        raise ValueError(f"{name} prior concentration must be at most 10000")
    return {"alpha": alpha, "beta": beta}


def configuration(base, overrides, effect_limits=None):
    """Return an isolated config and effect scenario for a live request."""
    cfg = deepcopy(base)
    prior = effect_prior(overrides["effect"], **(effect_limits or {}))
    for key, convert in (("arrival", gamma_prior), ("ae_risk", gamma_prior)):
        if key in overrides:
            cfg[key + "_prior"] = convert(overrides[key], key)
    if "completion" in overrides:
        cfg["completion_prior"] = beta_prior(overrides["completion"])
    for key in ("interim8", "interim16"):
        if key in overrides:
            cfg[key + "_prior"] = beta_prior(overrides[key], key)
    if "npi_zero" in overrides:
        cfg["npi_zero_prior"] = beta_prior(overrides["npi_zero"], "npi_zero")
    unknown = set(overrides) - {"effect", "arrival", "completion", "interim8", "interim16", "ae_risk", "npi_zero"}
    if unknown:
        raise ValueError("unknown prior settings: " + ", ".join(sorted(unknown)))
    return cfg, prior


def gamma_update(prior, count, exposure):
    return {"shape": float(prior["shape"]) + int(count),
            "rate": float(prior["rate"]) + float(exposure)}


def beta_update(prior, completed, missing):
    return {"alpha": float(prior["alpha"]) + int(completed),
            "beta": float(prior["beta"]) + int(missing)}


def operational_updates(cfg, entries, weeks, completed, missing, affected, person_weeks):
    return {
        "recruitment": gamma_update(cfg["arrival_prior"], entries, weeks),
        "completion": beta_update(cfg["completion_prior"], completed, missing),
        "safety": gamma_update(cfg["ae_risk_prior"], affected, person_weeks),
    }


def interim_update(p, cutoff, visit, prior):
    """Beta update for a scheduled interim assessment, using only mature rows."""
    import numpy as np
    import pandas as pd
    mature = (p.entry_date + pd.Timedelta(days=visit*7+7) <= pd.Timestamp(cutoff)).to_numpy()
    seen = np.isfinite(p[f"week{visit}"].to_numpy(float))
    return beta_update(prior, int((mature & seen).sum()), int((mature & ~seen).sum()))
