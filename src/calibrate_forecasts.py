"""Check the grid inference under its own blinded data generating model."""
import json
import numpy as np
from forecast_engine import CONFIG, DATA, EXPORTS, posterior_grid


def main():
    cfg = json.loads(CONFIG.read_text())
    scenario = cfg["scenarios"]["neutral"]
    rng = np.random.default_rng(cfg["seed"] + 777)
    effects, intercepts, sigmas, _, prior = posterior_grid([], cfg, scenario)
    ranks, cover = [], []
    for _ in range(100):
        idx = rng.choice(len(prior), p=prior)
        e, b, s = effects[idx], intercepts[idx], sigmas[idx]
        arm = rng.choice(3, 40, p=cfg["allocation"])
        y = b + np.array([0, e*cfg["low_effect_fraction"], e])[arm] + rng.normal(0, s, 40)
        _, _, _, post, _ = posterior_grid(y, cfg, scenario)
        less = post[effects < e].sum()
        equal = post[effects == e].sum()
        ranks.append(float(less + rng.random()*equal))
        cover.append(.05 <= ranks[-1] <= .95)
    counts, edges = np.histogram(ranks, bins=np.linspace(0,1,11))
    result={"method":"randomized posterior CDF under discrete grid prior (effect, placebo change and residual SD drawn from the prior)",
            "replicates":len(ranks),"subjects_per_trial":40,"seed":cfg["seed"]+777,
            "rank_histogram":{"edges":edges.tolist(),"counts":counts.tolist()},
            "central_90_percent_coverage":float(np.mean(cover)),
            "coverage_mc_se":float(np.sqrt(np.mean(cover)*(1-np.mean(cover))/len(cover))),
            "scope":"Algorithm check under model assumptions; does not validate clinical fit"}
    path=EXPORTS/"dashboard/forecast_calibration.json"
    path.write_text(json.dumps(result,indent=2)+"\n")
    print(path)


if __name__ == "__main__":
    main()
