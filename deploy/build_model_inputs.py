"""Write trimmed, arm-free copies of the model inputs to model_inputs/ for hosting.

Each table keeps only the columns the forecasting engines read. Treatment assignments and raw
SDTM files are never written. Run from the project root after rebuilding derived/:
    python3 deploy/build_model_inputs.py
"""
from pathlib import Path
import json
import shutil
import sys

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
ARM_FIELDS = {"ARM", "ACTARM", "ARMCD", "ACTARMCD", "planned_arm"}
VISITS = [3, 8, 10, 12]


def write(df, out, rel):
    if ARM_FIELDS.intersection(df.columns):
        raise RuntimeError(f"arm field in {rel}")
    path = out / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(path, index=False)
    return len(df)


def build(out):
    d = ROOT / "derived"
    if out.exists():
        shutil.rmtree(out)
    rows = {
        "patient_weekly": write(pd.read_csv(d / "patient_weekly.csv", dtype=str)[
            ["cutoff_date", "subject_id", "status", "screen_date", "entry_date"]], out, "patient_weekly.csv"),
        "enrollment_weekly": write(pd.read_csv(d / "enrollment_weekly.csv"), out, "enrollment_weekly.csv"),
    }
    adas = pd.read_csv(d / "followup/assessments_adas.csv", dtype={"USUBJID": str}, low_memory=False)
    adas = adas.loc[adas.QSTESTCD.eq("ACTOT") & adas.VISITNUM.isin(VISITS), ["USUBJID", "VISITNUM", "QSTESTCD", "QSSTRESN", "available_date"]]
    rows["assessments_adas"] = write(adas, out, "followup/assessments_adas.csv")
    pairs = {(e["source_file"], e["test_code"]) for e in json.loads((ROOT / "config/endpoints.json").read_text())["endpoints"]}
    allq = pd.read_csv(d / "followup/assessments_all.csv", dtype={"USUBJID": str}, low_memory=False,
                       usecols=["USUBJID", "VISITNUM", "QSTESTCD", "QSSTRESN", "available_date", "source_file"])
    keep = pd.Series([(s, t) in pairs for s, t in zip(allq.source_file, allq.QSTESTCD)], index=allq.index)
    rows["assessments_all"] = write(allq.loc[keep & allq.VISITNUM.isin(VISITS)], out, "followup/assessments_all.csv")
    rows["disposition"] = write(pd.read_csv(d / "followup/disposition.csv", dtype={"USUBJID": str})[
        ["USUBJID", "DSDECOD", "event_date", "available_date"]], out, "followup/disposition.csv")
    ae = pd.read_sas(ROOT / "cdiscpilot_update2/SDTM/ae.xpt", format="xport", encoding="latin1")[["USUBJID", "AESTDTC"]]
    rows["ae_onsets"] = write(ae, out, "followup/ae_onsets.csv")
    # Visit dates: AEs are reported at visits, and follow-up for AEs is known up to the last visit.
    rows["visits"] = write(pd.read_csv(d / "followup/visits.csv", dtype={"USUBJID": str})[
        ["USUBJID", "event_date", "available_date"]], out, "followup/visits.csv")
    return rows


if __name__ == "__main__":
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "model_inputs"
    print(json.dumps({"out": str(out), "rows": build(out)}, indent=1))
