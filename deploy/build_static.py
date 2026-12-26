"""Build a static version of the dashboard for free static hosting (Hugging Face static Space).

GET API routes are exported as .json files; the browser falls back to them. Without --live the
site is fully static: live runs are disabled and the app shows the saved weekly forecasts. With
--live the host also serves the forecast API (Vercel Python functions in api/).

Run from the project root: python3 deploy/build_static.py [--live] [--with-docs]
"""
from pathlib import Path
import json
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "deploy/hf_static"
DOCS = ["18_mathematical_methods.pdf", "20_plain_language_guide.pdf", "21_forecast_tab_guide.pdf"]
sys.path.insert(0, str(ROOT / "dashboard"))
import serve  # noqa: E402  (imports only the standard library at module level)


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    # The app sits at the site root (no /dashboard/ in the address); data paths are absolute.
    shutil.copytree(ROOT / "dashboard", OUT,
                    ignore=shutil.ignore_patterns("v1", "fixtures", "legacy_v1.html", "serve.py", "__pycache__"))
    (OUT / "derived/dashboard").mkdir(parents=True)
    for f in sorted((ROOT / "derived/dashboard").glob("*.json")):
        if f.name != "forecast_week20_demo.json":
            shutil.copy2(f, OUT / "derived/dashboard" / f.name)
    # Write-ups are published only when explicitly requested (python3 deploy/build_static.py --with-docs).
    available = [f for f in DOCS if (ROOT / f).exists()] if "--with-docs" in sys.argv else []
    for f in available:
        shutil.copy2(ROOT / f, OUT / f)
    # The Methods tab links to the mathematical methods PDF, so the link is shown only if it is published.
    docs = "18_mathematical_methods.pdf" in available
    api = OUT / "api"
    api.mkdir()
    endpoints = json.loads((ROOT / "config/endpoints.json").read_text())["endpoints"]
    (api / "endpoints.json").write_text(json.dumps({"version": 1, "endpoints": endpoints}))
    (api / "prior-presets.json").write_text((ROOT / "config/prior_presets.json").read_text())
    # --live: the host also runs the forecast API (Vercel functions), so live runs stay enabled.
    live = "--live" in sys.argv
    (api / "model.json").write_text(json.dumps({"model_version": serve.MODEL_VERSION, "input_hashes": serve.input_hashes(),
                                                "static": not live, "docs": docs, **({"max_draws": 500} if live else {})}))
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
