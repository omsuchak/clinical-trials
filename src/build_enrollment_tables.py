#!/usr/bin/env python3
"""Build date-filtered patient and enrollment tables from the local SDTM release."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import pandas as pd

RAW = Path(__file__).resolve().parents[1] / "cdiscpilot_update2" / "SDTM"
OUT = Path(__file__).resolve().parents[1] / "derived"
PLANNED_TARGET = 300  # TS PLANSUB. Treat as a documented design assumption.


def load_sources(raw: Path) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    dm = pd.read_sas(raw / "dm.xpt", format="xport", encoding="latin1")
    ds = pd.read_sas(raw / "ds.xpt", format="xport", encoding="latin1")
    sv = pd.read_sas(raw / "sv.xpt", format="xport", encoding="latin1")
    return dm, ds, sv


def build_patient_events(dm: pd.DataFrame, ds: pd.DataFrame, sv: pd.DataFrame) -> pd.DataFrame:
    if dm.USUBJID.duplicated().any():
        raise ValueError("DM has duplicate USUBJID values")
    screen = sv.loc[sv.VISIT == "SCREENING 1", ["USUBJID", "SVSTDTC"]]
    if screen.USUBJID.duplicated().any():
        raise ValueError("SCREENING 1 has duplicate subjects")
    check = dm[["USUBJID", "DMDTC"]].merge(screen, on="USUBJID", validate="one_to_one")
    if len(check) != len(dm) or not (check.DMDTC == check.SVSTDTC).all():
        raise ValueError("DMDTC and SCREENING 1 dates do not reconcile")
    failures = ds.loc[ds.DSDECOD == "SCREEN FAILURE", ["USUBJID", "DSSTDTC"]]
    if failures.USUBJID.duplicated().any():
        raise ValueError("Duplicate screen failure events")
    base = dm[["STUDYID", "USUBJID", "SITEID", "DMDTC", "RFSTDTC", "ARM"]]
    rows = []
    for r in base.itertuples(index=False):
        rows.append((r.STUDYID, r.USUBJID, r.SITEID, "screened", r.DMDTC, "", "dm.xpt", "DMDTC"))
        if r.RFSTDTC:
            rows.append((r.STUDYID, r.USUBJID, r.SITEID, "entered_treatment_cohort", r.RFSTDTC, r.ARM, "dm.xpt", "RFSTDTC"))
    for r in failures.merge(dm[["USUBJID", "STUDYID", "SITEID"]], on="USUBJID", validate="one_to_one").itertuples(index=False):
        rows.append((r.STUDYID, r.USUBJID, r.SITEID, "screen_failure", r.DSSTDTC, "", "ds.xpt", "DSSTDTC"))
    events = pd.DataFrame(rows, columns=["study_id", "subject_id", "site_id", "event_type", "event_date", "planned_arm", "source_file", "source_date_column"])
    events["event_date"] = pd.to_datetime(events.event_date, errors="raise")
    if events.event_date.isna().any():
        raise ValueError("Enrollment event is missing a date")
    events = events.sort_values(["event_date", "subject_id", "event_type"]).reset_index(drop=True)
    if not (events.groupby("subject_id").event_type.apply(lambda s:(s == "screened").sum() == 1)).all():
        raise ValueError("Every subject needs one screening event")
    if events.groupby("subject_id").event_type.apply(lambda s:(s == "entered_treatment_cohort").sum() > 1).any():
        raise ValueError("Duplicate treatment entry")
    return events


def week_ends(first: pd.Timestamp, last: pd.Timestamp) -> pd.DatetimeIndex:
    start = first + pd.Timedelta(days=6-first.weekday())  # Sunday on/after first event
    end = last + pd.Timedelta(days=6-last.weekday())
    return pd.date_range(start, end, freq="W-SUN")


def build_weekly(events: pd.DataFrame, last_cutoff: pd.Timestamp | None = None) -> tuple[pd.DataFrame, pd.DataFrame]:
    first = events.event_date.min()
    last = last_cutoff if last_cutoff is not None else events.event_date.max()
    cutoffs = week_ends(first, last)
    patient_rows = []
    summary_rows = []
    previous = {"screened": 0, "screen_failure": 0, "entered_treatment_cohort": 0}
    for cutoff in cutoffs:
        seen = events.loc[events.event_date <= cutoff]
        first_screen = seen.loc[seen.event_type == "screened", ["subject_id", "site_id", "event_date"]].rename(columns={"event_date": "screen_date"})
        entered = seen.loc[seen.event_type == "entered_treatment_cohort", ["subject_id", "event_date", "planned_arm"]].rename(columns={"event_date": "entry_date"})
        failed = seen.loc[seen.event_type == "screen_failure", ["subject_id", "event_date"]].rename(columns={"event_date": "failure_date"})
        snapshot = first_screen.merge(entered, on="subject_id", how="left", validate="one_to_one").merge(failed, on="subject_id", how="left", validate="one_to_one")
        snapshot["status"] = "screening_pending"
        snapshot.loc[snapshot.failure_date.notna(), "status"] = "screen_failure_known"
        snapshot.loc[snapshot.entry_date.notna(), "status"] = "entered_treatment_cohort"
        snapshot["planned_arm"] = snapshot.planned_arm.fillna("")
        snapshot.insert(0, "cutoff_date", cutoff)
        patient_rows.append(snapshot[["cutoff_date", "subject_id", "site_id", "status", "screen_date", "entry_date", "failure_date", "planned_arm"]])
        totals = seen.event_type.value_counts().to_dict()
        counts = {k:int(totals.get(k,0)) for k in previous}
        if counts["screened"] != counts["screen_failure"] + counts["entered_treatment_cohort"] + int((snapshot.status == "screening_pending").sum()):
            raise ValueError("Status counts do not reconcile")
        summary_rows.append({
            "cutoff_date": cutoff,
            "new_screened": counts["screened"]-previous["screened"],
            "new_screen_failures": counts["screen_failure"]-previous["screen_failure"],
            "new_treatment_entries": counts["entered_treatment_cohort"]-previous["entered_treatment_cohort"],
            "cumulative_screened": counts["screened"],
            "cumulative_screen_failures": counts["screen_failure"],
            "cumulative_treatment_entries": counts["entered_treatment_cohort"],
            "screening_pending": int((snapshot.status == "screening_pending").sum()),
            "sites_seen_to_date": int(snapshot.site_id.nunique()),
            "assumed_planned_target": PLANNED_TARGET,
            "gap_to_assumed_target": max(0, PLANNED_TARGET-counts["entered_treatment_cohort"]),
        })
        previous = counts
    return pd.concat(patient_rows, ignore_index=True), pd.DataFrame(summary_rows)


def write_tables(raw: Path, out: Path) -> None:
    dm, ds, sv = load_sources(raw)
    events = build_patient_events(dm, ds, sv)
    # Weekly operational exports use pooled data without treatment assignment.
    events["planned_arm"] = ""
    patients, enrollment = build_weekly(events)
    out.mkdir(parents=True, exist_ok=True)
    events.to_csv(out / "patient_events.csv", index=False, date_format="%Y-%m-%d")
    patients.to_csv(out / "patient_weekly.csv", index=False, date_format="%Y-%m-%d")
    enrollment.to_csv(out / "enrollment_weekly.csv", index=False, date_format="%Y-%m-%d")
    manifest = {
        "source": "local updated SDTM",
        "cutoff_convention": "Sunday inclusive",
        "planned_target_source": "TS.PLANSUB = 300, used as a design assumption",
        "screen_date_rule": "DM.DMDTC, verified equal to SV SCREENING 1 SVSTDTC",
        "entry_date_rule": "DM.RFSTDTC, verified against first EX and baseline SV in exploration",
        "assignment_visibility": "Pooled blinded exports omit treatment assignment at every cutoff",
        "data_arrival": "Event-date proxy; source has no verified data-entry timestamps",
        "source_sha256": {name:hashlib.sha256((raw/name).read_bytes()).hexdigest() for name in ["dm.xpt", "ds.xpt", "sv.xpt", "ts.xpt"]},
        "output_rows": {"patient_events":len(events), "patient_weekly":len(patients), "enrollment_weekly":len(enrollment)},
    }
    (out / "enrollment_manifest.json").write_text(json.dumps(manifest, indent=2)+"\n")
    print(json.dumps(manifest["output_rows"], indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw-dir", type=Path, default=RAW)
    parser.add_argument("--out-dir", type=Path, default=OUT)
    args = parser.parse_args()
    write_tables(args.raw_dir, args.out_dir)
