import json
import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from forecast_engine import asof, posterior_grid, CONFIG, fit_final


class ForecastTests(unittest.TestCase):
    def test_future_records_do_not_change_snapshot(self):
        patients = pd.DataFrame([
            {"cutoff_date":"2013-01-06","subject_id":"a","status":"entered_treatment_cohort","entry_date":"2012-12-01"},
            {"cutoff_date":"2013-01-13","subject_id":"b","status":"entered_treatment_cohort","entry_date":"2013-01-10"},
        ])
        q = pd.DataFrame([
            {"USUBJID":"a","VISITNUM":3,"QSSTRESN":20.,"available_date":pd.Timestamp("2012-12-08")},
            {"USUBJID":"a","VISITNUM":12,"QSSTRESN":24.,"available_date":pd.Timestamp("2013-06-01")},
        ])
        weeks = pd.DataFrame({"cutoff_date":["2013-01-06","2013-01-13"],"new_treatment_entries":[1,1]})
        a, wa = asof(patients,q,weeks,"2013-01-06")
        q.loc[1,"QSSTRESN"] = 65
        b, wb = asof(patients,q,weeks,"2013-01-06")
        pd.testing.assert_frame_equal(a,b)
        pd.testing.assert_frame_equal(wa,wb)
        self.assertTrue(a.week24.isna().all())
        self.assertEqual(len(a),1)

    def test_empty_data_preserves_prior(self):
        cfg=json.loads(CONFIG.read_text())
        _,_,_,post,prior=posterior_grid([],cfg,cfg["scenarios"]["neutral"])
        np.testing.assert_allclose(post,prior)
        self.assertAlmostEqual(float(post.sum()),1)

    def test_residual_sd_is_learned_not_fixed(self):
        # Pooled changes with a single-group SD of about 4 should pull the residual SD below the prior
        # median of 6, instead of being read as separation between arms.
        cfg=json.loads(CONFIG.read_text())
        y=np.random.default_rng(1).normal(2, 4, 150)
        e,_,s,post,prior=posterior_grid(y,cfg,cfg["scenarios"]["neutral"])
        self.assertLess(float(post@s), float(prior@s))
        self.assertLess(abs(float(post@s)-4), 1)
        self.assertLess(abs(float(post@e)-cfg["scenarios"]["neutral"]["effect_mean"]), 1.5)

    def test_final_analysis_direction(self):
        b=np.array([15,18,20,22,24,26,16,19,21,23,25,27.])
        arm=np.array([0]*6+[2]*6)
        y=b + np.array([3]*6+[-3]*6) + np.array([0,.3,-.2,.2,-.3,.1]*2)
        effect,success=fit_final(y,b,arm)
        self.assertLess(effect,0)
        self.assertTrue(success)


if __name__ == "__main__":
    unittest.main()
