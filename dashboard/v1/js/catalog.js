// Default scenario catalog transcribed from 10_trial_health_and_scenarios_plan.md and
// config/forecast_scenarios.json. A file at config/scenario_catalog.json with the same
// shape replaces it when present (see 11_dashboard_interface_contract.md).
// "engine": true marks options the current forecast engine has simulated.
// Effect priors belong to an endpoint, so the "effect" axis resolves through the selected endpoint.

export const DEFAULT_CATALOG = {
  version: "dashboard-default-1",
  source: "10_trial_health_and_scenarios_plan.md; config/forecast_scenarios.json",
  axes: [
    {
      id: "endpoint", label: "Endpoint", family: "endpoint",
      unit: "primary efficacy measure for the forecast",
      explain: "Each endpoint defines its own source, score, direction, target visit, final analysis and effect priors. Only implemented endpoints can be forecast. The others stay pending until their scoring and models are verified.",
      reference: "adas_cog",
      options: [
        {
          id: "adas_cog", label: "ADAS-Cog", engine: true, note: "Implemented",
          details: {
            name: "ADAS-Cog (11) total score", source: "QSCO, QSTESTCD = ACTOT", scale: "0 to 70 points",
            direction: "Lower is better", visit: "Week 24 (VISITNUM 12) vs baseline (VISITNUM 3)",
            contrast: "High dose minus placebo", analysis: "Baseline-adjusted ANCOVA, complete case (multiple imputation planned)",
          },
          effect: {
            family: "normal", unit: "ADAS-Cog points, Week 24, high dose minus placebo",
            explain: "Prior for the true high-dose effect. Negative values favor treatment. Blinded pooled data barely move this prior, so forecasts stay conditional on it. Low dose is assumed to have two thirds of the high-dose effect.",
            reference: "neutral",
            options: [
              { id: "skeptical", label: "Skeptical", params: { mean: 0, sd: 2 }, engine: true, note: "Centered on no benefit" },
              { id: "neutral", label: "Neutral", params: { mean: -1, sd: 3 }, engine: true, note: "Small expected benefit, substantial uncertainty" },
              { id: "optimistic", label: "Optimistic", params: { mean: -3, sd: 3 }, engine: true, note: "Larger expected benefit, substantial uncertainty" },
            ],
          },
        },
        {
          id: "cibic", label: "Clinician global", engine: false, note: "Pending",
          details: {
            name: "Clinician global impression of change (CIBIC+ or ADCS-CGIC)", source: "QSGI", scale: "Ordinal, to verify",
            direction: "To verify", visit: "Week 24", contrast: "High dose minus placebo", analysis: "Ordinal model, to be specified",
          },
          pending: "Verify that QSGI supports the intended CIBIC+ or ADCS-CGIC analysis and specify an ordinal model.",
          effect: null,
        },
        {
          id: "npi", label: "Neuropsychiatric", engine: false, note: "Pending",
          details: {
            name: "Neuropsychiatric Inventory score", source: "QSNI", scale: "To verify",
            direction: "To verify", visit: "To specify", contrast: "High dose minus placebo", analysis: "To specify",
          },
          pending: "Verify total, frequency, severity and distress definitions before choosing a score.",
          effect: null,
        },
        {
          id: "dad", label: "Functional (DAD)", engine: false, note: "Pending",
          details: {
            name: "Disability Assessment for Dementia", source: "QSDA", scale: "To verify",
            direction: "To verify", visit: "To specify", contrast: "High dose minus placebo", analysis: "To specify",
          },
          pending: "Verify the denominator, non-applicable items and total-score derivation.",
          effect: null,
        },
      ],
    },
    { id: "effect", label: "Treatment effect", byEndpoint: true },
    {
      id: "pace", label: "Recruitment pace", family: "gamma",
      unit: "treatment entries per week (Poisson rate)",
      explain: "Prior on the weekly entry rate. Updated with observed entries and elapsed weeks, including zero-entry weeks. A constant rate is a simplification.",
      reference: "engine",
      options: [
        { id: "engine", label: "Engine", params: { shape: 2, rate: 1 }, engine: true, note: "Current engine prior" },
        { id: "slow", label: "Slow", params: { shape: 4, rate: 4 }, engine: false, note: "Proposed, mean 1 per week" },
        { id: "reference", label: "Plan reference", params: { shape: 4, rate: 2 }, engine: false, note: "Proposed, mean 2 per week" },
        { id: "fast", label: "Fast", params: { shape: 4, rate: 1 }, engine: false, note: "Proposed, mean 4 per week" },
      ],
    },
    {
      id: "completion", label: "Week 24 completion", family: "beta",
      unit: "probability a patient has a Week 24 score",
      explain: "Prior for the chance a patient provides a Week 24 ADAS-Cog score. Updated with patients at least 182 days past entry. A missing score can mean withdrawal, death, a missed visit or delayed reporting.",
      reference: "engine",
      options: [
        { id: "engine", label: "Engine", params: { alpha: 3, beta: 2 }, engine: true, note: "Current engine prior, mean 60%" },
        { id: "lower", label: "Lower", params: { alpha: 8, beta: 12 }, engine: false, note: "Proposed, mean 40%" },
        { id: "reference", label: "Plan reference", params: { alpha: 12, beta: 8 }, engine: false, note: "Proposed, mean 60%" },
        { id: "higher", label: "Higher", params: { alpha: 16, beta: 4 }, engine: false, note: "Proposed, mean 80%" },
      ],
    },
    {
      id: "safety", label: "First AE risk", family: "gamma",
      unit: "first recorded AE hazard per person-week after entry",
      explain: "Prior for a constant hazard of a patient's first recorded AE, pooled across arms. Updated with qualifying first events and time at risk. It does not establish treatment causality.",
      reference: "reference",
      options: [
        { id: "lower", label: "Lower risk", params: { shape: 2, rate: 360 }, engine: false, note: "Proposed" },
        { id: "reference", label: "Reference", params: { shape: 2, rate: 180 }, engine: true, note: "Current engine prior" },
        { id: "higher", label: "Higher risk", params: { shape: 2, rate: 90 }, engine: false, note: "Proposed" },
      ],
    },
    {
      id: "residual_sd", label: "Outcome variability", family: "fixed",
      unit: "ADAS-Cog points, residual SD of Week 24 change",
      explain: "Within-arm residual SD of baseline-adjusted Week 24 change. The engine fixes it at 6 points. A distribution may replace it after plausible values are checked.",
      reference: "sd6",
      options: [
        { id: "sd4", label: "4 points", params: { value: 4 }, engine: false, note: "Proposed sensitivity" },
        { id: "sd6", label: "6 points", params: { value: 6 }, engine: true, note: "Current engine value" },
        { id: "sd8", label: "8 points", params: { value: 8 }, engine: false, note: "Proposed sensitivity" },
      ],
    },
    {
      id: "missing", label: "Missing outcome handling", family: "fixed",
      unit: "ADAS-Cog points added to imputed high-dose Week 24 scores (unfavorable shift)",
      explain: "The engine analyzes complete cases only. The planned analysis uses multiple imputation with unfavorable shifts of 0, 2 and 4 points as sensitivity analyses. These are assumptions to test, not estimates.",
      reference: "complete_case",
      options: [
        { id: "complete_case", label: "Complete case", params: { value: null }, engine: true, note: "Current exploratory analysis" },
        { id: "mi_0", label: "MI, shift 0", params: { value: 0 }, engine: false, note: "Requires multiple imputation" },
        { id: "mi_2", label: "MI, shift 2", params: { value: 2 }, engine: false, note: "Requires multiple imputation" },
        { id: "mi_4", label: "MI, shift 4", params: { value: 4 }, engine: false, note: "Requires multiple imputation" },
      ],
    },
    {
      id: "policy", label: "Stopping policy", family: "policy",
      unit: "recruitment stopping rule",
      explain: "Recruitment stops at the entry target or the calendar limit, whichever comes first. The historical total of 254 is never used as a stopping rule.",
      reference: "target_300",
      options: [
        { id: "target_300", label: "300 or 104 wk", params: { target: 300, horizon_weeks: 104 }, engine: true, note: "Reference policy" },
        { id: "calendar_300", label: "300 or 26 wk", params: { target: 300, horizon_weeks: 26 }, engine: true, note: "Calendar limit" },
        { id: "expand_350", label: "Expand to 350", params: { target: 350, horizon_weeks: null }, engine: false, note: "Proposed, calendar limit to be specified" },
        { id: "expand_400", label: "Expand to 400", params: { target: 400, horizon_weeks: null }, engine: false, note: "Proposed, calendar limit to be specified" },
      ],
    },
  ],
  presets: [
    { id: "engine_reference", label: "Engine reference", description: "Settings used by the current forecast export",
      values: { endpoint: "adas_cog", effect: "neutral", pace: "engine", completion: "engine", safety: "reference", residual_sd: "sd6", missing: "complete_case", policy: "target_300" } },
    { id: "plan_reference", label: "Plan reference", description: "Reference values proposed in plan 10",
      values: { endpoint: "adas_cog", effect: "neutral", pace: "reference", completion: "reference", safety: "reference", residual_sd: "sd6", missing: "mi_0", policy: "target_300" } },
    { id: "cautious", label: "Cautious", description: "Skeptical effect, slow recruitment, lower completion, higher AE risk, more variability",
      values: { endpoint: "adas_cog", effect: "skeptical", pace: "slow", completion: "lower", safety: "higher", residual_sd: "sd8", missing: "mi_2", policy: "target_300" } },
    { id: "favorable", label: "Favorable", description: "Optimistic effect, fast recruitment, higher completion, lower AE risk, less variability",
      values: { endpoint: "adas_cog", effect: "optimistic", pace: "fast", completion: "higher", safety: "lower", residual_sd: "sd4", missing: "mi_0", policy: "target_300" } },
  ],
  fixed: [
    { label: "Allocation", value: "1:1:1 placebo, low dose, high dose", source: "config/forecast_scenarios.json" },
    { label: "Low-dose effect", value: "2/3 of the high-dose effect", source: "config; alternatives proposed in plan 10" },
    { label: "Placebo change prior", value: "Normal(2, 3²) ADAS-Cog points", source: "config" },
    { label: "Baseline slope", value: "−0.1 on baseline-adjusted change", source: "config" },
    { label: "New-patient baseline", value: "Normal(24, 8²) clipped 0–70, weight 5, mixed with a Bayesian bootstrap of observed baselines", source: "config" },
    { label: "Maturity for completion", value: "182 days past entry", source: "config" },
    { label: "Reporting lag", value: "Follow-up 7 days, AE 3 days, enrollment 0 days (synthetic)", source: "weekly.json metadata" },
    { label: "Final analysis", value: "Baseline-adjusted ANCOVA, high dose vs placebo, success if negative and two-sided p < 0.05", source: "03 data contract; complete case in current engine" },
    { label: "Draws", value: "4,000 per scenario and stopping rule", source: "forecast_weekly.json metadata" },
  ],
};

export const AXIS_ORDER = ["endpoint", "effect", "pace", "completion", "safety", "residual_sd", "missing", "policy"];

// Canonical key used to look up results in scenario_forecasts.json and policy_comparison.json.
export function scenarioKey(sel, axes = AXIS_ORDER) {
  return axes.map(a => `${a}=${sel[a]}`).join(";");
}
