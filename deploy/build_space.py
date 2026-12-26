"""Build a self-contained Hugging Face Space (Docker) for the dashboard.

Writes deploy/hf_space/ with:
  - the dashboard, model code and config;
  - trimmed model inputs that contain only the columns the engines read (no treatment arms,
    no raw SDTM files);
  - aggregate dashboard exports and the method PDFs;
  - a Dockerfile and Space README.

Run from the project root: python3 deploy/build_space.py
"""
from pathlib import Path
import json
import shutil

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "deploy/hf_space"
ARM_FIELDS = {"ARM", "ACTARM", "ARMCD", "ACTARMCD", "planned_arm"}
VISITS = [3, 8, 10, 12]


def copy(rel, dest=None):
    src, dst = ROOT / rel, OUT / (dest or rel)
    dst.parent.mkdir(parents=True, exist_ok=True)
    if src.is_dir():
        shutil.copytree(src, dst, ignore=shutil.ignore_patterns("v1", "fixtures", "legacy_v1.html", "__pycache__", "*.pyc"))
    else:
        shutil.copy2(src, dst)


def write_csv(df, rel):
    if ARM_FIELDS.intersection(df.columns):
        raise RuntimeError(f"arm field in {rel}")
    path = OUT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(path, index=False)
    return len(df)


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    copy("dashboard")
    for f in ["forecast_engine.py", "endpoint_engine.py", "final_analysis.py", "endpoint_imputation.py", "forecast_priors.py"]:
        copy(f"src/{f}")
    copy("config")
    for f in ["18_mathematical_methods.pdf", "20_plain_language_guide.pdf", "21_forecast_tab_guide.pdf"]:
        copy(f)
    for f in sorted((ROOT / "derived/dashboard").glob("*.json")):
        if f.name != "forecast_week20_demo.json":
            copy(f"derived/dashboard/{f.name}")

    d = ROOT / "derived"
    rows = {}
    rows["patient_weekly"] = write_csv(pd.read_csv(d / "patient_weekly.csv", dtype=str)[
        ["cutoff_date", "subject_id", "status", "screen_date", "entry_date"]], "derived/patient_weekly.csv")
    rows["enrollment_weekly"] = write_csv(pd.read_csv(d / "enrollment_weekly.csv"), "derived/enrollment_weekly.csv")
    adas = pd.read_csv(d / "followup/assessments_adas.csv", dtype={"USUBJID": str}, low_memory=False)
    adas = adas.loc[adas.QSTESTCD.eq("ACTOT") & adas.VISITNUM.isin(VISITS), ["USUBJID", "VISITNUM", "QSTESTCD", "QSSTRESN", "available_date"]]
    rows["assessments_adas"] = write_csv(adas, "derived/followup/assessments_adas.csv")
    endpoints = json.loads((ROOT / "config/endpoints.json").read_text())["endpoints"]
    pairs = {(e["source_file"], e["test_code"]) for e in endpoints}
    allq = pd.read_csv(d / "followup/assessments_all.csv", dtype={"USUBJID": str}, low_memory=False,
                       usecols=["USUBJID", "VISITNUM", "QSTESTCD", "QSSTRESN", "available_date", "source_file"])
    keep = pd.Series([(s, t) in pairs for s, t in zip(allq.source_file, allq.QSTESTCD)], index=allq.index)
    allq = allq.loc[keep & allq.VISITNUM.isin(VISITS)]
    rows["assessments_all"] = write_csv(allq, "derived/followup/assessments_all.csv")
    rows["disposition"] = write_csv(pd.read_csv(d / "followup/disposition.csv", dtype={"USUBJID": str})[
        ["USUBJID", "DSDECOD", "event_date", "available_date"]], "derived/followup/disposition.csv")
    ae = pd.read_sas(ROOT / "cdiscpilot_update2/SDTM/ae.xpt", format="xport", encoding="latin1")[["USUBJID", "AESTDTC"]]
    rows["ae_onsets"] = write_csv(ae, "derived/followup/ae_onsets.csv")

    (OUT / "requirements.txt").write_text("numpy==2.2.6\npandas==2.3.1\n")
    (OUT / "Dockerfile").write_text("""FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV HOST=0.0.0.0 PORT=7860 PUBLIC=1 PYTHONUNBUFFERED=1
EXPOSE 7860
CMD ["python", "dashboard/serve.py"]
""")
    (OUT / "README.md").write_text("""---
title: Xanomeline Trial Monitor
sdk: docker
app_port: 7860
pinned: false
short_description: Blinded week-by-week Alzheimer's trial simulator
---

# Xanomeline trial monitor

A blinded, week-by-week replay and Monte Carlo forecast of the public CDISC pilot study
(CDISCPILOT01, xanomeline in mild to moderate Alzheimer's disease). Open the app at `/dashboard/`.

The model inputs in `derived/` are trimmed to the columns the engines use. They contain no
treatment assignments and no raw SDTM files. In public mode the server serves only the dashboard,
its aggregate JSON exports and the method PDFs. Exploratory: not a validated clinical decision tool.
""")
    size = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1e6
    print(json.dumps({"out": str(OUT), "rows": rows, "size_mb": round(size, 1)}, indent=1))


if __name__ == "__main__":
    main()
