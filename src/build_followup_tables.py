#!/usr/bin/env python3
"""Build dated follow-up events and an inclusive weekly replay calendar."""
from pathlib import Path
import argparse
import hashlib
import json
import re

import pandas as pd
from build_enrollment_tables import RAW, OUT, load_sources, build_patient_events, build_weekly

ROOT = Path(__file__).resolve().parents[1]


def dated_table(df, source, date_col, keep, lag, key):
    cols = list(dict.fromkeys(["STUDYID", "USUBJID", *key, date_col, *keep]))
    result = df[cols].copy()
    raw_date = result[date_col].astype(str)
    complete = raw_date.str.fullmatch(r"\d{4}-\d{2}-\d{2}(?:T.*)?")
    parsed = pd.to_datetime(raw_date.where(complete).str.slice(0, 10), errors="coerce")
    result["source_file"] = source
    result["event_date"] = parsed
    result["date_quality"] = "complete"
    result.loc[parsed.isna(), "date_quality"] = "partial_or_invalid"
    result["available_date"] = parsed + pd.Timedelta(days=lag)
    result["availability_source"] = "assumed_reporting_lag"
    return result


def build(raw, out, lag):
    out.mkdir(parents=True, exist_ok=True)
    dm, ds, sv = load_sources(raw)
    q = pd.read_sas(raw / "qsco.xpt", format="xport", encoding="latin1")
    visits = dated_table(sv, "sv.xpt", "SVSTDTC", ["VISITNUM", "VISIT", "VISITDY", "EPOCH"], lag, ["VISITNUM"])
    assessments = dated_table(q, "qsco.xpt", "QSDTC", ["QSSEQ", "QSTESTCD", "QSTEST", "QSCAT", "QSSTRESN", "QSBLFL", "QSDRVFL", "VISITNUM", "VISIT"], lag, ["QSSEQ"])
    disposition = dated_table(ds, "ds.xpt", "DSSTDTC", ["DSSEQ", "DSDECOD", "DSCAT", "VISITNUM", "EPOCH"], lag, ["DSSEQ"])
    other = []
    for name in ["qsda", "qsgi", "qshi", "qsmm", "qsni"]:
        source = pd.read_sas(raw / (name + ".xpt"), format="xport", encoding="latin1")
        other.append(dated_table(source, name + ".xpt", "QSDTC", ["QSSEQ", "QSTESTCD", "QSTEST", "QSCAT", "QSSTRESN", "QSBLFL", "QSDRVFL", "VISITNUM", "VISIT"], lag, ["QSSEQ"]))
    all_assessments = pd.concat([assessments, *other], ignore_index=True)
    tables = {"visits": visits, "assessments_adas": assessments, "assessments_all": all_assessments, "disposition": disposition}
    for name, table in tables.items():
        table.to_csv(out / (name + ".csv"), index=False, date_format="%Y-%m-%d")
    valid_dates = pd.concat([t.available_date for t in tables.values()]).dropna()
    events = build_patient_events(dm, ds, sv)
    end = max(valid_dates.max(), events.event_date.max())
    events["planned_arm"] = ""  # Pooled operational exports
    patients, enrollment = build_weekly(events, last_cutoff=end)
    events.to_csv(out.parent / "patient_events.csv", index=False, date_format="%Y-%m-%d")
    # The enrollment snapshots use event date proxies, while follow-up uses the specified lag.
    patients.to_csv(out.parent / "patient_weekly.csv", index=False, date_format="%Y-%m-%d")
    enrollment.to_csv(out.parent / "enrollment_weekly.csv", index=False, date_format="%Y-%m-%d")
    calendar = pd.DataFrame({"cutoff_date": enrollment.cutoff_date})
    for name, table in tables.items():
        calendar[name + "_available_rows"] = [(table.available_date <= c).sum() for c in calendar.cutoff_date]
    calendar.to_csv(out / "replay_calendar.csv", index=False, date_format="%Y-%m-%d")
    manifest = {
        "followup_reporting_lag_days": lag,
        "enrollment_reporting_lag_days": 0,
        "cutoff": "Sunday inclusive",
        "source_sha256": {n: hashlib.sha256((raw / n).read_bytes()).hexdigest() for n in ["dm.xpt","ds.xpt","sv.xpt","qsco.xpt","qsda.xpt","qsgi.xpt","qshi.xpt","qsmm.xpt","qsni.xpt"]},
        "tables": {n: {"rows": len(t), "undated": int(t.event_date.isna().sum())} for n,t in tables.items()},
        "first_cutoff": str(calendar.cutoff_date.min().date()),
        "last_cutoff": str(calendar.cutoff_date.max().date()),
        "weeks": len(calendar),
    }
    (out / "followup_manifest.json").write_text(json.dumps(manifest, indent=2)+"\n")
    print(json.dumps(manifest["tables"], indent=2))
    print(manifest["first_cutoff"], manifest["last_cutoff"], manifest["weeks"])


def snapshot(table, cutoff):
    """Only dated records whose assumed availability has been reached."""
    return table.loc[table.available_date.notna() & (table.available_date <= pd.Timestamp(cutoff))].copy()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw-dir", type=Path, default=RAW)
    parser.add_argument("--out-dir", type=Path, default=OUT / "followup")
    parser.add_argument("--lag-days", type=int, default=7)
    args = parser.parse_args()
    if args.lag_days < 0:
        parser.error("lag must be nonnegative")
    build(args.raw_dir, args.out_dir, args.lag_days)
