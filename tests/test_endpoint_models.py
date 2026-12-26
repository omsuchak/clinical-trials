import json
import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "dashboard"))

import endpoint_engine as ee
import forecast_engine as fe
from final_analysis import fit_mi, mann_whitney
from forecast_priors import configuration, operational_updates
from audit_endpoints import run as audit_endpoints
import serve


class EndpointModels(unittest.TestCase):
    def test_scoring_and_asof_blinding(self):
        audit = audit_endpoints()
        self.assertEqual(audit["npi_x_9"]["nine_item_sum_or_prorating_mismatches"], 0)
        self.assertEqual(audit["cibic_plus"]["out_of_range"], 0)
        adas_patients, adas_scores, _ = fe.load_blinded()
        self.assertFalse(ee.ARM_FIELDS.intersection(adas_patients.columns))
        self.assertFalse(ee.ARM_FIELDS.intersection(adas_scores.columns))
        for endpoint_id in ("cibic_plus", "npi_x_9"):
            patients, q, weeks = ee.load_blinded_endpoint(endpoint_id)
            self.assertFalse(ee.ARM_FIELDS.intersection(patients.columns))
            self.assertFalse(ee.ARM_FIELDS.intersection(q.columns))
            cutoff = weeks.cutoff_date.iloc[19]
            early, _ = ee.asof_endpoint(patients, q, weeks, cutoff, ee.registry()[endpoint_id])
            self.assertEqual(early.week24.notna().sum(), 0)
            setting = ee.registry()[endpoint_id]["default_effect_prior"]
            _, _, _, updated, prior_mass, _, _ = ee.posterior_grid(
                early, ee.registry()[endpoint_id], json.loads(fe.CONFIG.read_text()),
                {"effect_mean":setting["mean"],"effect_sd":setting["sd"]})
            np.testing.assert_allclose(updated, prior_mass)
            changed = q.copy()
            future = changed.available_date.gt(cutoff)
            changed.loc[future, "QSSTRESN"] = 99
            replay, _ = ee.asof_endpoint(patients, changed, weeks, cutoff, ee.registry()[endpoint_id])
            pd.testing.assert_frame_equal(early, replay)
            if endpoint_id == "cibic_plus":
                later,_=ee.asof_endpoint(patients,q,weeks,"2014-03-30",ee.registry()[endpoint_id])
                self.assertGreater(later.week8.notna().sum(),0)
                self.assertGreater(later.week16.notna().sum(),0)
                self.assertTrue(later.baseline.isna().all())
                self.assertEqual(ee.ordinal_interim_path(early,json.loads(fe.CONFIG.read_text())),
                                 ee.ordinal_interim_path(replay,json.loads(fe.CONFIG.read_text())))

    def test_mi_and_ordinal_success_have_direction_and_control_null_error(self):
        rng = np.random.default_rng(13)
        null_mi, null_ordinal, effect_mi, effect_ordinal = [], [], [], []
        for _ in range(120):
            n = 240
            arm = rng.choice(3, n)
            baseline = rng.normal(25, 8, n)
            noise = rng.normal(0, 6, n)
            observed = rng.random(n) > .5
            for effect, bucket in ((0, null_mi), (-4, effect_mi)):
                truth = np.clip(baseline + noise + effect*(arm == 2), 0, 70)
                w8 = np.clip(baseline + (truth-baseline)/3 + rng.normal(0, 3, n), 0, 70)
                w16 = np.clip(baseline + 2*(truth-baseline)/3 + rng.normal(0, 3, n), 0, 70)
                y = truth.copy()
                y[~observed] = np.nan
                result = fit_mi(y, baseline, arm, rng, w8, w16, m=30, bounds=(0, 70))
                self.assertTrue(result["valid"])
                bucket.append(result["success"])
            for effect, bucket in ((0, null_ordinal), (-.8, effect_ordinal)):
                rating = np.clip(np.round(rng.normal(4+effect*(arm == 2), 1.2, n)), 1, 7).astype(float)
                rating[~observed] = np.nan
                bucket.append(mann_whitney(rating, arm)[1])
        self.assertLess(np.mean(null_mi), .10)
        self.assertLess(np.mean(null_ordinal), .10)
        self.assertGreater(np.mean(effect_mi), np.mean(null_mi) + .25)
        self.assertGreater(np.mean(effect_ordinal), np.mean(null_ordinal) + .25)

    def test_prior_override_is_isolated_and_updates_agree(self):
        base = json.loads(fe.CONFIG.read_text())
        untouched = json.dumps(base, sort_keys=True)
        cfg, effect = configuration(base, {"effect":{"mean":-1,"sd":3},
            "arrival":{"mean":3,"sd":2}, "completion":{"mean":.5,"concentration":2},
            "ae_risk":{"mean":.1,"sd":.1}, "npi_zero":{"mean":.2,"concentration":5}})
        self.assertEqual(json.dumps(base, sort_keys=True), untouched)
        self.assertAlmostEqual(cfg["arrival_prior"]["shape"], 2.25)
        self.assertEqual(effect["effect_mean"], -1)
        updates = operational_updates(cfg, 10, 5, 3, 2, 4, 20)
        self.assertAlmostEqual(updates["recruitment"]["shape"], 12.25)
        self.assertEqual(updates["completion"]["alpha"], 4)
        self.assertAlmostEqual(updates["safety"]["rate"], 30)
        self.assertEqual(cfg["npi_zero_prior"], {"alpha":1.0,"beta":4.0})
        with self.assertRaises(ValueError):
            configuration(base, {"effect":{"mean":0,"sd":0}})

    def test_v2_reproducibility_and_legacy_shape(self):
        request = {"version":2,"endpoint_id":"adas_cog_11","cutoff_date":"2014-03-30",
                   "draws":8,"seed":413,"priors":{"completion":{"mean":.5,"concentration":2}}}
        first = serve.run_forecast_v2(request)
        second = serve.run_forecast_v2(request)
        self.assertEqual(first["result"], second["result"])
        self.assertIn("target", first["result"]["stopping_scenarios"])
        self.assertEqual(first["effective_priors"]["completion"], {"alpha":1.,"beta":1.})
        old = serve.run_forecast({"cutoff_date":"2014-03-30","effect_mean":-1,"effect_sd":3})
        self.assertEqual(set(old), {"cutoff_date", "draws", "prior", "result"})

    def test_new_endpoint_power_and_v2_forecasts(self):
        cfg = json.loads(fe.CONFIG.read_text())
        for endpoint_id, strong in (("cibic_plus", -1.5), ("npi_x_9", -1.2)):
            spec = ee.registry()[endpoint_id]
            null = ee._power(spec, cfg, {"effect_mean":0,"effect_sd":.5}, .5, 100, 123)
            benefit = ee._power(spec, cfg, {"effect_mean":strong,"effect_sd":.5}, .5, 100, 123)
            self.assertLess(null["p"], .12)
            self.assertGreater(benefit["p"], null["p"] + .5)
            for week in (20, 91, 141):
                cut = serve.engine()["weeks"].cutoff_date.iloc[week-1]
                out = serve.run_forecast_v2({"version":2,"endpoint_id":endpoint_id,
                                             "cutoff_date":cut,"draws":12,"seed":2024})
                self.assertEqual(out["result"]["endpoint_id"], endpoint_id)
                self.assertEqual(out["result"]["stopping_scenarios"]["target"]["valid_trials"] > 0, True)
                self.assertEqual(out["result"]["analysis"]["version"],"endpoint-mi-v1")
                target=out["result"]["stopping_scenarios"]["target"]
                self.assertIn("imputation_diagnostics",target)
                self.assertIn("missing_data_sensitivity",target)
                self.assertNotIn("ARM", json.dumps(out))
                self.assertNotIn("USUBJID", json.dumps(out))
            if endpoint_id == "npi_x_9":
                custom = serve.run_forecast_v2({"version":2,"endpoint_id":endpoint_id,
                    "cutoff_date":"2014-03-30","draws":8,"target":350,
                    "calendar_horizon_weeks":52,
                    "priors":{"npi_zero":{"mean":.3,"concentration":10}}})
                self.assertEqual(custom["effective_design"]["target"], 350)
                self.assertEqual(custom["effective_priors"]["npi_zero"], {"alpha":3.0,"beta":7.0})


if __name__ == "__main__":
    unittest.main()
