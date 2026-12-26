"""Fixed scenario power surface using the current MI final analysis."""
import json
from forecast_engine import CONFIG, DATA, EXPORTS, digest, power_simulation


def power_surface(cfg):
    m = min(cfg["draws"], 1000)
    cells = []
    for effect in [0, -1, -2, -3, -4, -5]:
        for dropout in [0.1, 0.3, 0.5]:
            result = power_simulation(cfg, effect, 1-dropout, cfg["seed"]+9000000, m)
            cells.append({"effect":effect,"dropout":dropout,"power":result["p"],
                          "mc_se":result["mc_se"],"valid_trials":result["valid_trials"]})
    return cells


if __name__ == "__main__":
    cfg=json.loads(CONFIG.read_text())
    result={"metadata":{"type":"fixed scenario power sensitivity","draws":min(cfg["draws"],1000),
                        "seed":cfg["seed"]+9000000,"config_hash":digest(CONFIG),
                        "analysis":"exploratory MI ANCOVA; independent Week 24 dropout; Week 8 and 16 availability fixed at 0.5",
                        "target":cfg["target"]},"cells":power_surface(cfg)}
    path=EXPORTS/"dashboard/forecast_sensitivity.json"
    path.write_text(json.dumps(result, indent=2)+"\n")
    print(path)
