import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from endpoint_imputation import (fit_cibic_mi, fit_npi_mi, impute_categorical,
                                  impute_pmm, rank_analysis, log_ancova_analysis)


class SupportPreservingImputation(unittest.TestCase):
    def test_cibic_history_changes_imputation_and_sparse_fallback_is_reported(self):
        arm = np.repeat([0,2],60)
        history = np.tile(np.repeat([3.,4.,5.],20),2)
        y = history.copy(); y[::3] = np.nan
        a, info = impute_categorical(y, arm, np.random.default_rng(1), m=60,week16=history)
        low = (~np.isfinite(y)) & (history==3)
        high = (~np.isfinite(y)) & (history==5)
        self.assertLess(a[:,low].mean(),a[:,high].mean()-1.)
        self.assertEqual(info["history_fallback_patients"],0)
        altered=history.copy(); altered[~np.isfinite(y)] = np.nan
        _, info = impute_categorical(y, arm, np.random.default_rng(1), m=20,week16=altered)
        self.assertEqual(info["history_fallback_patients"],int((~np.isfinite(y)).sum()))

    def test_cibic_keeps_observed_ratings_and_valid_categories(self):
        rng = np.random.default_rng(5)
        arm = np.repeat([0, 1, 2], 30)
        y = rng.choice([3., 4., 5.], len(arm))
        y[::3] = np.nan
        complete, _ = impute_categorical(y, arm, rng, m=40)
        observed = np.isfinite(y)
        np.testing.assert_equal(complete[:, observed], np.tile(y[observed], (40, 1)))
        comparison = complete[:, np.isin(arm, [0, 2])]
        self.assertTrue(np.isin(comparison, np.arange(1, 8)).all())
        self.assertGreater(comparison[:, ~observed[np.isin(arm, [0, 2])]].std(), 0)
        fit = fit_cibic_mi(y, arm, np.random.default_rng(5), m=40)
        self.assertTrue(fit["valid"])
        self.assertGreater(fit["sensitivities"]["delta_1"]["difference"], fit["difference"])
        self.assertGreater(fit["fraction_missing_information"], 0)

    def test_pmm_copies_only_observed_same_arm_donors_including_zeros(self):
        rng = np.random.default_rng(9)
        arm = np.repeat([0, 1, 2], 50)
        baseline = rng.uniform(0, 15, len(arm))
        y = rng.choice([0., 0., 3., 7., 15.], len(arm)) + np.where(arm == 2, 1., 0.)
        y[::3] = np.nan
        complete, info = impute_pmm(y, baseline, arm, rng, m=30)
        seen = np.isfinite(y)
        np.testing.assert_equal(complete[:, seen], np.tile(y[seen], (30, 1)))
        for a in (0, 2):
            missing = ~seen & (arm == a)
            self.assertTrue(np.isin(complete[:, missing], y[seen & (arm == a)]).all())
        self.assertGreater(info["imputed_zero_fraction"], 0)
        self.assertTrue((complete[:, np.isin(arm, [0, 2])] <= 108).all())
        fit = fit_npi_mi(y, baseline, arm, np.random.default_rng(9), m=30)
        self.assertTrue(fit["valid"])
        self.assertGreater(fit["sensitivities"]["delta_2"]["difference"], fit["difference"])

    def test_sparse_and_constant_data_are_explicit(self):
        arm = np.repeat([0, 2], 10)
        y = np.full(20, np.nan)
        y[:10] = 4
        self.assertFalse(fit_cibic_mi(y, arm, np.random.default_rng(1))["valid"])
        self.assertFalse(fit_npi_mi(y, np.ones(20), arm, np.random.default_rng(1))["valid"])
        y[:] = 4
        self.assertFalse(fit_cibic_mi(y, arm, np.random.default_rng(1))["success"])
        y[:] = 0
        y[::3] = np.nan
        fit = fit_npi_mi(y, np.ones(20), arm, np.random.default_rng(1), m=20)
        self.assertTrue(fit["valid"])
        self.assertFalse(fit["success"])

    def test_no_missing_information_when_nothing_is_missing(self):
        rng = np.random.default_rng(2)
        arm = np.repeat([0, 2], 60)
        baseline = rng.uniform(0, 15, 120)
        y = rng.choice([0., 0., 2., 5., 14.], 120)
        fit = fit_npi_mi(y, baseline, arm, rng, m=20)
        self.assertAlmostEqual(fit["fraction_missing_information"], 0, places=10)
        rating = rng.choice([2., 3., 4., 5., 6.], 120)
        fit = fit_cibic_mi(rating, arm, rng, m=20)
        self.assertAlmostEqual(fit["fraction_missing_information"], 0, places=10)

    def test_rank_index_agrees_with_pairwise_definition(self):
        y = np.array([3, 4, 5, 3, 3, 4.])
        arm = np.array([0, 0, 0, 2, 2, 2])
        fit = rank_analysis(np.tile(y, (20, 1)), arm)
        high, control = y[arm == 2, None], y[arm == 0][None, :]
        expected = np.mean((high > control) + .5 * (high == control))
        self.assertAlmostEqual(fit["test_estimate"], expected)
        self.assertLess(fit["test_estimate"], .5)

    def test_seed_reproducibility(self):
        rng = np.random.default_rng(11)
        arm = np.repeat([0, 2], 50)
        b = rng.uniform(0, 20, 100)
        y = rng.choice([0., 4., 9., 12.], 100)
        y[::2] = np.nan
        a = fit_npi_mi(y, b, arm, np.random.default_rng(17), m=20)
        c = fit_npi_mi(y, b, arm, np.random.default_rng(17), m=20)
        self.assertEqual(a, c)


if __name__ == "__main__":
    unittest.main()
