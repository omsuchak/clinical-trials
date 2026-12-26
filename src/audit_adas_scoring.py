"""Compare recorded ADAS-Cog totals to candidate item sums without fitting effects."""
import json
from pathlib import Path
import pandas as pd
from build_enrollment_tables import RAW, OUT

# Empirically identified using complete item records in the local release.
ITEMS = ["ACITM01","ACITM02","ACITM04","ACITM05","ACITM06","ACITM07",
         "ACITM08","ACITM11","ACITM12","ACITM13","ACITM14"]


def audit(raw=RAW):
    q = pd.read_sas(raw / "qsco.xpt", format="xport", encoding="latin1")
    keys = ["USUBJID", "VISITNUM", "QSDTC"]
    if q.duplicated(keys + ["QSTESTCD"]).any():
        raise ValueError("Duplicate item at subject, visit and date")
    wide = q.pivot(index=keys, columns="QSTESTCD", values="QSSTRESN")
    totals = wide[wide.ACTOT.notna()]
    complete = totals.dropna(subset=ITEMS)
    difference = complete[ITEMS].sum(axis=1) - complete.ACTOT
    baseline = totals.reset_index().query("VISITNUM == 3")
    target = totals.reset_index().query("VISITNUM == 12")
    return {
        "candidate_items": ITEMS,
        "total_records": len(totals),
        "complete_candidate_items": len(complete),
        "matching_sums": int((difference.abs() < 1e-8).sum()),
        "mismatching_sums": int((difference.abs() >= 1e-8).sum()),
        "incomplete_item_sets": len(totals)-len(complete),
        "baseline_total_rows": len(baseline),
        "week24_total_rows": len(target),
        "baseline_duplicate_subjects": int(baseline.USUBJID.duplicated().sum()),
        "week24_duplicate_subjects": int(target.USUBJID.duplicated().sum()),
        "derived_total_rows": int(((q.QSTESTCD == "ACTOT") & (q.QSDRVFL == "Y")).sum()),
        "limitation": "Empirical sum agreement on complete items. define.xml refers to SAP for the algorithm; missing-item and scoring rules require SAP confirmation."
    }


if __name__ == "__main__":
    result = audit()
    path = OUT / "followup" / "adas_scoring_audit.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(result, indent=2)+"\n")
    print(json.dumps(result, indent=2))
