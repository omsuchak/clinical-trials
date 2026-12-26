"""Audit the three endpoint scores in the local updated SDTM-derived tables."""
from pathlib import Path
import json

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "derived/followup/assessments_all.csv"
OUT = ROOT / "derived/followup/endpoint_scoring_audit.json"


def run():
    q = pd.read_csv(SOURCE, low_memory=False)
    specs = json.loads((ROOT / "config/endpoints.json").read_text())["endpoints"]
    report = {}
    for spec in specs:
        x = q.loc[q.source_file.eq(spec["source_file"]) & q.QSTESTCD.eq(spec["test_code"])].copy()
        values = x.QSSTRESN.to_numpy(float)
        if spec["id"] == "npi_x_9":
            values[np.abs(values) < 1e-50] = 0.0  # SAS transport representation of zero.
        lo, hi = spec["valid_range"]
        report[spec["id"]] = {
            "rows": len(x), "subjects": int(x.USUBJID.nunique()),
            "target_visit_rows": int(x.VISITNUM.eq(spec["target_visit"]).sum()),
            "duplicate_subject_visit": int(x.duplicated(["USUBJID", "VISITNUM"]).sum()),
            "missing_scores": int((~np.isfinite(values)).sum()),
            "out_of_range": int(((values < lo) | (values > hi)).sum()),
            "min": float(np.nanmin(values)), "max": float(np.nanmax(values)),
            "source": spec["source_file"], "test_code": spec["test_code"]
        }
    # NPI-X (9) uses item codes 01-05 and 07-10. Complete rows equal
    # their sum; the three incomplete rows are prorated to nine items.
    item_codes = [f"NPITM{i:02d}S" for i in [1, 2, 3, 4, 5, 7, 8, 9, 10]]
    x = q.loc[q.source_file.eq("qsni.xpt") & q.QSTESTCD.isin(["NPTOT", *item_codes]),
              ["USUBJID", "VISITNUM", "QSTESTCD", "QSSTRESN"]].copy()
    x.loc[x.QSSTRESN.abs() < 1e-50, "QSSTRESN"] = 0.0
    wide = x.pivot(index=["USUBJID", "VISITNUM"], columns="QSTESTCD", values="QSSTRESN")
    observed_items = wide[item_codes].notna().sum(axis=1)
    derived = wide[item_codes].sum(axis=1) * 9 / observed_items
    mismatch = (derived - wide.NPTOT).abs() > 1e-6
    report["npi_x_9"]["nine_item_sum_or_prorating_mismatches"] = int(mismatch.sum())
    report["npi_x_9"]["prorated_visits"] = int((observed_items < 9).sum())
    report["npi_x_9"]["zero_baseline"] = int(((wide.index.get_level_values("VISITNUM") == 3) & (wide.NPTOT == 0)).sum())
    report["npi_x_9"]["derivation_limitation"] = "Empirical match; define.xml defers the NPTOT derivation to the unavailable SAP."
    OUT.write_text(json.dumps(report, indent=2) + "\n")
    return report


if __name__ == "__main__":
    print(json.dumps(run(), indent=2))
