import sys
import unittest
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from build_enrollment_tables import build_weekly


class WeeklyEnrollmentTests(unittest.TestCase):
    def test_future_assignment_is_hidden_and_counts_reconcile(self):
        events = pd.DataFrame([
            ("a", "701", "screened", "2024-01-01", ""),
            ("a", "701", "entered_treatment_cohort", "2024-01-15", "Placebo"),
            ("b", "702", "screened", "2024-01-08", ""),
            ("b", "702", "screen_failure", "2024-01-09", ""),
        ], columns=["subject_id", "site_id", "event_type", "event_date", "planned_arm"])
        events["event_date"] = pd.to_datetime(events.event_date)
        patients, weekly = build_weekly(events)
        before = patients[(patients.cutoff_date == pd.Timestamp("2024-01-14")) & (patients.subject_id == "a")].iloc[0]
        self.assertEqual(before.status, "screening_pending")
        self.assertEqual(before.planned_arm, "")
        self.assertTrue(pd.isna(before.entry_date))
        after = patients[(patients.cutoff_date == pd.Timestamp("2024-01-21")) & (patients.subject_id == "a")].iloc[0]
        self.assertEqual(after.status, "entered_treatment_cohort")
        self.assertEqual(after.planned_arm, "Placebo")
        last = weekly.iloc[-1]
        self.assertEqual(last.cumulative_screened, 2)
        self.assertEqual(last.cumulative_screen_failures, 1)
        self.assertEqual(last.cumulative_treatment_entries, 1)


if __name__ == "__main__":
    unittest.main()
