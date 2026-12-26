"""Build a static version of the dashboard for free static hosting (Hugging Face static Space).

Static hosting cannot run the Python model, so live runs are disabled and the app shows the saved
weekly forecasts. GET API routes are exported as .json files; the browser falls back to them.

Run from the project root: python3 deploy/build_static.py
"""
from pathlib import Path
import json
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "deploy/hf_static"
# Model version and input hashes, refreshed whenever the build runs where the model inputs exist.
# CI builds (no patient-level inputs in the repo) reuse the committed snapshot.
MODEL_SNAPSHOT = ROOT / "derived/dashboard/api_model.json"
DOCS = ["18_mathematical_methods.pdf", "20_plain_language_guide.pdf", "21_forecast_tab_guide.pdf"]


def model_info():
    try:
        sys.path.insert(0, str(ROOT / "dashboard"))
        import serve
        info = {"model_version": serve.MODEL_VERSION, "input_hashes": serve.engine()["hashes"], "static": True}
        MODEL_SNAPSHOT.write_text(json.dumps(info, indent=1) + "\n")
        return info
    except (ImportError, OSError):  # CI builds have no model inputs or scientific packages
        return json.loads(MODEL_SNAPSHOT.read_text())


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    # The app sits at the site root (no /dashboard/ in the address); data paths are absolute.
    shutil.copytree(ROOT / "dashboard", OUT,
                    ignore=shutil.ignore_patterns("v1", "fixtures", "legacy_v1.html", "serve.py", "__pycache__"))
    (OUT / "derived/dashboard").mkdir(parents=True)
    for f in sorted((ROOT / "derived/dashboard").glob("*.json")):
        if f.name not in ("forecast_week20_demo.json", "api_model.json"):
            shutil.copy2(f, OUT / "derived/dashboard" / f.name)
    # Write-ups are published only when explicitly requested (python3 deploy/build_static.py --with-docs).
    docs = "--with-docs" in sys.argv and all((ROOT / f).exists() for f in DOCS)
    for f in DOCS if docs else []:
        shutil.copy2(ROOT / f, OUT / f)
    api = OUT / "api"
    api.mkdir()
    endpoints = json.loads((ROOT / "config/endpoints.json").read_text())["endpoints"]
    (api / "endpoints.json").write_text(json.dumps({"version": 1, "endpoints": endpoints}))
    (api / "prior-presets.json").write_text((ROOT / "config/prior_presets.json").read_text())
    (api / "model.json").write_text(json.dumps({**model_info(), "static": True, "docs": docs}))
    (OUT / "README.md").write_text("""---
title: Xanomeline Trial Monitor
sdk: static
app_file: index.html
pinned: false
short_description: Blinded week-by-week Alzheimer's trial simulator
---

# Xanomeline trial monitor

A blinded, week-by-week replay and Monte Carlo forecast of the public CDISC pilot study
(CDISCPILOT01, xanomeline in mild to moderate Alzheimer's disease).

This hosted version is static: it shows the saved weekly forecasts for the three default effect
priors at every week. Custom priors and live runs need the Python server, run locally with
`python3 dashboard/serve.py`. Only aggregate, pooled exports are included; there are no
patient-level records or treatment assignments. Exploratory: not a validated clinical decision tool.
""")
    size = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1e6
    print(json.dumps({"out": str(OUT), "size_mb": round(size, 1)}))


if __name__ == "__main__":
    main()
