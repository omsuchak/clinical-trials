"""Export pooled weekly aggregates for a local HTML dashboard."""
from pathlib import Path
import json
import pandas as pd
from build_enrollment_tables import RAW, OUT
from build_followup_tables import dated_table


AGE_BINS = [0, 60, 65, 70, 75, 80, 85, 200]
AGE_LABELS = ["<60", "60-64", "65-69", "70-74", "75-79", "80-84", "85+"]


def age_hist(ages):
    """Pooled counts of entered patients by five-year age band."""
    binned = pd.cut(ages.dropna(), AGE_BINS, right=False, labels=AGE_LABELS)
    return {label: int((binned == label).sum()) for label in AGE_LABELS}


def main():
    follow = OUT / "followup"
    weekly = pd.read_csv(OUT / "enrollment_weekly.csv")
    patients = pd.read_csv(OUT / "patient_weekly.csv")
    dm = pd.read_sas(RAW / "dm.xpt", format="xport", encoding="latin1")[["USUBJID", "AGE", "SEX", "RACE"]]
    visits = pd.read_csv(follow / "visits.csv")
    assessments = pd.read_csv(follow / "assessments_adas.csv")
    disposition = pd.read_csv(follow / "disposition.csv")
    ae = pd.read_sas(RAW / "ae.xpt", format="xport", encoding="latin1")
    ae = dated_table(ae, "ae.xpt", "AESTDTC", ["AESEV", "AESER", "EPOCH"], 3, ["AESEQ"])
    # AEs were collected at visits (SDRG), so they become known at the next visit plus the reporting lag.
    import forecast_engine as fe
    onset = pd.to_datetime(ae.event_date, errors="coerce")
    by_visit = fe.ae_available_dates(pd.DataFrame({"USUBJID": ae.USUBJID, "date": onset}), fe.load_visits())
    ae["available_date"] = by_visit.where(onset.notna(), pd.to_datetime(ae.available_date))
    for frame in [visits, assessments, disposition, ae]:
        frame["available_date"] = pd.to_datetime(frame.available_date)
    rows = []
    for w in weekly.to_dict("records"):
        cut = w["cutoff_date"]
        date = pd.Timestamp(cut)
        p = patients[(patients.cutoff_date == cut) & (patients.status == "entered_treatment_cohort")]
        baseline = p[["subject_id"]].merge(dm, left_on="subject_id", right_on="USUBJID", validate="one_to_one")
        v = visits[visits.available_date <= date]
        a = assessments[(assessments.available_date <= date) & (assessments.QSTESTCD == "ACTOT")]
        d = disposition[disposition.available_date <= date]
        e = ae[ae.available_date <= date]
        def counts(series):
            return {str(k): int(v) for k,v in series.dropna().value_counts().items()}
        by_visit = []
        for (num, label), g in a.groupby(["VISITNUM", "VISIT"]):
            vals = g.QSSTRESN.dropna()
            by_visit.append({"visit_number":float(num), "visit":label, "n":int(len(vals)),
                             "mean":round(float(vals.mean()), 3) if len(vals) else None,
                             "sd":round(float(vals.std()), 3) if len(vals)>1 else None})
        rows.append({
            **w,
            "baseline_entered": {"n":len(baseline), "age_mean":round(float(baseline.AGE.mean()), 2) if len(baseline) and baseline.AGE.notna().any() else None,
                                 "sex_counts":counts(baseline.SEX), "race_counts":counts(baseline.RACE),
                                 "age_hist":age_hist(baseline.AGE)},
            "patients_by_site":{str(k): int(v) for k, v in p.site_id.value_counts().sort_index().items()},
            "visits_received_rows":len(v),
            "visits_by_label":counts(v.VISIT),
            "adas_totals_by_visit":by_visit,
            "disposition_counts":counts(d.DSDECOD),
            "ae_observed_rows":len(e),
            "ae_subjects":int(e.USUBJID.nunique()),
            "ae_serious_rows":int((e.AESER == "Y").sum()),
        })
    payload = {"metadata":{
        "version":1, "blinding":"pooled; no treatment assignments",
        "cutoff":"Sunday inclusive", "followup_lag_days":json.loads((follow / "followup_manifest.json").read_text())["followup_reporting_lag_days"], "ae_availability":"next recorded visit on or after onset, plus 7 days",
        "enrollment_lag_days":0,
        "limitations":["Clinical dates with assumed reporting delays","AE counts include screening and are not treatment-emergent incidence",
                       "Visit counts are records, not eligible completion rates","Disposition counts are events, not mutually exclusive patient states",
                       "ADAS totals include scheduled and other recorded visits","No forecast results implemented"]},
        "weeks":rows}
    dest = OUT / "dashboard"
    dest.mkdir(exist_ok=True)
    (dest / "weekly.json").write_text(json.dumps(payload, allow_nan=False, separators=(",", ":"))+"\n")
    print(f"Exported {len(rows)} pooled weeks to {dest / 'weekly.json'}")


if __name__ == "__main__":
    main()
