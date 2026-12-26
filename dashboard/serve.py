"""Serve the dashboard and run custom-prior forecasts on demand.

Run from the project root: python3 dashboard/serve.py [port]

GET  /dashboard/            static files, no browser caching
POST /api/forecast          legacy ADAS-Cog request {"cutoff_date", "effect_mean", "effect_sd"}
POST /api/forecast/v2       versioned request (endpoint, priors, design); see 17_dashboard_api_contract.md
POST /api/forecast/v2/stream same request; streams each simulated trial as a server-sent event, then the full response
GET  /api/endpoints         endpoint registry
GET  /api/prior-presets     built-in prior settings and rationale
GET  /api/model             model_version and input_hashes, for staleness checks
"""
import json
import math
import os
import sys
import threading
from copy import deepcopy
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

DRAWS = 2000
# Hosted deployments cap simulated trials per run so requests finish within platform time limits.
MAX_DRAWS = int(os.environ.get("MAX_DRAWS", 4000))
MODEL_VERSION = "exploratory-mi-v6"
MAX_BODY = 64 * 1024
_engine = {}
_lock = threading.Lock()


def data_dir():
    # Mirrors forecast_engine.DATA without importing the scientific stack.
    env = os.environ.get("MODEL_DATA_DIR")
    if env:
        return Path(env)
    return ROOT / "derived" if (ROOT / "derived/patient_weekly.csv").exists() else ROOT / "model_inputs"


def input_hashes():
    """SHA-256 of every model input and source file, for detecting stale saved results."""
    import hashlib
    data = data_dir()
    ae = data / "followup/ae_onsets.csv"
    files = {f"data/{rel}": data / rel for rel in ["patient_weekly.csv", "enrollment_weekly.csv",
             "followup/assessments_adas.csv", "followup/assessments_all.csv", "followup/disposition.csv", "followup/visits.csv"]}
    files["data/ae"] = ae if ae.exists() else ROOT / "cdiscpilot_update2/SDTM/ae.xpt"
    for rel in ["config/forecast_scenarios.json", "config/endpoints.json", "src/forecast_engine.py",
                "src/endpoint_engine.py", "src/final_analysis.py", "src/endpoint_imputation.py", "src/forecast_priors.py", "dashboard/serve.py"]:
        files[rel] = ROOT / rel
    return {k: "sha256:" + hashlib.sha256(v.read_bytes()).hexdigest() for k, v in files.items()}


def engine():
    with _lock:
        if not _engine:
            import forecast_engine as fe
            import endpoint_engine as ee
            cfg = json.loads(fe.CONFIG.read_text())
            patients, q, weeks = fe.load_blinded()
            _engine.update(fe=fe, ee=ee, cfg=cfg, patients=patients, q=q,
                           weeks=weeks, safety=fe.load_safety(), endpoints={}, hashes=input_hashes())
        return _engine


def run_forecast(body):
    e = engine()
    mean, sd = float(body["effect_mean"]), float(body["effect_sd"])
    if not (math.isfinite(mean) and math.isfinite(sd)) or sd <= 0 or sd > 10 or abs(mean) > 12:
        raise ValueError("effect_mean must be within ±12 and effect_sd within (0, 10] ADAS-Cog points")
    cutoffs = e["weeks"].cutoff_date.tolist()
    cut = body["cutoff_date"]
    if cut not in cutoffs:
        raise ValueError("unknown cutoff_date")
    i = cutoffs.index(cut) + 1
    p, elapsed = e["fe"].asof(e["patients"], e["q"], e["weeks"], cut)
    result = e["fe"].forecast(p, elapsed, deepcopy(e["cfg"]), {"effect_mean": mean, "effect_sd": sd},
                              e["cfg"]["seed"] + i * 100 + 50, e["safety"], draws=DRAWS)
    return {"cutoff_date": cut, "draws": DRAWS, "prior": {"mean": mean, "sd": sd}, "result": result}


def _prior_preview(priors, seed):
    import numpy as np
    rng = np.random.default_rng(seed)
    samples = {}
    for key, spec in priors.items():
        if key == "effect":
            values = rng.normal(spec["effect_mean"], spec["effect_sd"], 4000)
        elif key in ("completion", "interim8", "interim16", "npi_zero"):
            values = rng.beta(spec["alpha"], spec["beta"], 4000)
        else:
            values = rng.gamma(spec["shape"], 1/spec["rate"], 4000)
        counts, edges = np.histogram(values, bins=40)
        samples[key] = {"mean":float(values.mean()), "central_90":np.quantile(values,[.05,.95]).tolist(),
                        "histogram":{"edges":edges.tolist(),"counts":counts.tolist()}}
    return samples


def run_forecast_v2(body, on_draw=None):
    from forecast_priors import configuration
    e = engine()
    if body.get("version") != 2:
        raise ValueError("version must be 2")
    endpoint_id = body["endpoint_id"]
    specs = e["ee"].registry()
    if endpoint_id not in specs:
        raise ValueError("unknown endpoint_id")
    spec = specs[endpoint_id]
    if spec["status"] != "validated_for_exploratory_forecast":
        raise ValueError("endpoint is not yet validated for forecasting")
    cut = body["cutoff_date"]
    cutoffs = e["weeks"].cutoff_date.tolist()
    if cut not in cutoffs:
        raise ValueError("unknown cutoff_date")
    draws = int(body.get("draws", DRAWS))
    if not 1 <= draws <= 4000:
        raise ValueError("draws must be between 1 and 4000")
    capped = draws > MAX_DRAWS
    draws = min(draws, MAX_DRAWS)
    seed = int(body.get("seed", e["cfg"]["seed"] + (cutoffs.index(cut)+1)*100 + 50))
    if not 0 <= seed < 2**32:
        raise ValueError("seed must be a 32-bit nonnegative integer")
    overrides = body.get("priors", {})
    if not isinstance(overrides, dict):
        raise ValueError("priors must be an object")
    if endpoint_id != "npi_x_9" and "npi_zero" in overrides:
        raise ValueError("npi_zero prior is only available for NPI-X")
    overrides = {"effect":spec["default_effect_prior"], **overrides}
    cfg, effect = configuration(e["cfg"], overrides, spec["effect_limits"])
    target = int(body.get("target", cfg["target"]))
    horizon = int(body.get("calendar_horizon_weeks", cfg["calendar_horizon_weeks"]))
    if not 100 <= target <= 500:
        raise ValueError("target must be between 100 and 500")
    if not 1 <= horizon <= 104:
        raise ValueError("calendar_horizon_weeks must be between 1 and 104")
    cfg["target"], cfg["calendar_horizon_weeks"] = target, horizon
    if endpoint_id == "adas_cog_11":
        p, elapsed = e["fe"].asof(e["patients"], e["q"], e["weeks"], cut)
    else:
        with _lock:
            if endpoint_id not in e["endpoints"]:
                e["endpoints"][endpoint_id] = e["ee"].load_blinded_endpoint(endpoint_id)
            patients, q, weeks = e["endpoints"][endpoint_id]
        p, elapsed = e["ee"].asof_endpoint(patients, q, weeks, cut, spec)
    if target < len(p):
        raise ValueError("target cannot be below the number already enrolled at this cutoff")
    if endpoint_id == "adas_cog_11":
        result = e["fe"].forecast(p, elapsed, cfg, effect, seed, e["safety"], draws=draws, on_draw=on_draw)
    else:
        result = e["ee"].forecast_endpoint(p, elapsed, cfg, effect, spec, seed, e["safety"], draws=draws, on_draw=on_draw)
    effective = {"effect":effect, "arrival":cfg["arrival_prior"],
                 "completion":cfg["completion_prior"], "ae_risk":cfg["ae_risk_prior"]}
    if endpoint_id in ("adas_cog_11", "cibic_plus", "npi_x_9"):
        effective["interim8"] = cfg["interim8_prior"]
        effective["interim16"] = cfg["interim16_prior"]
    if endpoint_id == "npi_x_9":
        effective["npi_zero"] = cfg["npi_zero_prior"]
    warnings = ["Endpoint probabilities are separate exploratory benchmarks, not overall trial success.",
                "Weekly treatment assignment remains blinded; latent arms are simulated internally.",
                "Operational default priors are weak modeling assumptions, not independent trial evidence."]
    warnings.extend(result["analysis"].get("limitations", []))
    for name, outcome in result["stopping_scenarios"].items():
        if outcome.get("invalid_trials", 0):
            warnings.append(f"{name}: {outcome['invalid_trials']} final analyses were invalid; success probability is conditional on valid analyses.")
    if capped:
        warnings.append(f"This hosted version runs at most {MAX_DRAWS} simulated trials per forecast; run locally for more.")
    if result["prior"]["mass"][0] + result["prior"]["mass"][-1] > .01:
        warnings.append("Effect prior has material mass at the inference grid boundary.")
    return {"version":2, "cutoff_date":cut, "endpoint":spec, "draws":draws, "seed":seed,
            "model_version":MODEL_VERSION, "effective_design":{"target":target,"calendar_horizon_weeks":horizon,
                                                           "readout_days":cfg.get("readout_days",175)},
            "effective_priors":effective,
            "prior_preview":_prior_preview(effective, seed), "input_hashes":e["hashes"],
            "warnings":warnings, "result":result}


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def stream_v2(self, body):
        """Server-sent events: one "draw" event per simulated trial, then "done" with the full v2 response.

        The callback only reports results, so the streamed run is identical to a normal /api/forecast/v2 run.
        Validation errors raised before the first trial are returned as an ordinary HTTP 400.
        """
        started = []

        def send(event, payload):
            if not started:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Connection", "close")
                self.end_headers()
                started.append(True)
            self.wfile.write(f"event: {event}\ndata: {json.dumps(payload, allow_nan=False)}\n\n".encode())
            self.wfile.flush()

        def on_draw(stop, m, total, difference, success):
            send("draw", {"stop": stop, "m": m + 1, "of": total,
                          "d": float(difference) if math.isfinite(difference) else None, "s": bool(success)})

        try:
            payload = run_forecast_v2(body, on_draw=on_draw)
        except (KeyError, ValueError, TypeError) as exc:
            if started:
                send("error", {"error": str(exc)})
                return
            data = json.dumps({"error": str(exc)}).encode()
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        except (BrokenPipeError, ConnectionResetError):
            return  # browser closed the stream; stop simulating
        send("done", payload)

    def do_POST(self):
        if self.path == "/api/forecast/v2/stream":
            try:
                size = int(self.headers.get("Content-Length", 0))
                if size < 0 or size > MAX_BODY:
                    raise ValueError("request body too large")
                body = json.loads(self.rfile.read(size) or b"{}")
            except (ValueError, TypeError) as exc:
                return self.send_error(400, str(exc))
            return self.stream_v2(body)
        if self.path not in ("/api/forecast", "/api/forecast/v2"):
            return self.send_error(404)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if size < 0 or size > MAX_BODY:
                raise ValueError("request body too large")
            body = json.loads(self.rfile.read(size) or b"{}")
            payload = run_forecast(body) if self.path == "/api/forecast" else run_forecast_v2(body)
            status = 200
        except (KeyError, ValueError, TypeError) as exc:
            payload, status = {"error": str(exc)}, 400
        data = json.dumps(payload, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/", ""):
            self.send_response(302)
            self.send_header("Location", "/dashboard/")
            self.end_headers()
            return
        if PUBLIC and not path.startswith("/api/") and not public_path(path):
            return self.send_error(404)
        if self.path == "/api/endpoints":
            payload = {"version":1,"endpoints":list(engine()["ee"].registry().values())}
        elif self.path == "/api/prior-presets":
            payload = json.loads((ROOT / "config/prior_presets.json").read_text())
        elif self.path == "/api/model":
            payload = {"model_version":MODEL_VERSION, "input_hashes":input_hashes()}
        else:
            return super().do_GET()
        if self.path in ("/api/endpoints", "/api/prior-presets", "/api/model"):
            data = json.dumps(payload, allow_nan=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)


# Public mode (hosting): serve only the dashboard, its aggregate JSON and the method PDFs.
PUBLIC = os.environ.get("PUBLIC") == "1"
PUBLIC_FILES = {"/18_mathematical_methods.pdf", "/20_plain_language_guide.pdf", "/21_forecast_tab_guide.pdf"}


def public_path(path):
    if ".." in path:
        return False
    if path in PUBLIC_FILES:
        return True
    if path.startswith("/dashboard/") and not path.startswith(("/dashboard/v1/", "/dashboard/fixtures/")) and not path.endswith(".py"):
        return True
    return path.startswith("/derived/dashboard/") and path.endswith(".json")


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("PORT", 8000))
    host = os.environ.get("HOST", "127.0.0.1")
    print(f"Serving {ROOT} at http://{host}:{port}/dashboard/" + (" (public mode)" if PUBLIC else ""))
    ThreadingHTTPServer((host, port), partial(Handler, directory=str(ROOT))).serve_forever()
