// Scenario settings: defaults, exact prior conversions, validation, request building and storage.
export const RUNNABLE = "validated_for_exploratory_forecast";
export const DEFAULT_DESIGN = { target: 300, calendar_horizon_weeks: 26, seed: 12345, draws: 1000 };
export const STORE_KEY = "trialmonitor.scenarios";

// Operational priors shown in the interface and which endpoints use them. Week 8 and 16 score availability is a
// nuisance input to imputation; it barely changes forecasts, so the server's default prior is used and learned from data.
export const OP_PRIORS = {
  arrival:   { label: "Recruitment rate", family: "gamma", unit: "patients per week", max: 20, step: 0.1 },
  completion:{ label: "Week 24 completion", family: "beta", unit: "probability of a Week 24 score" },
  ae_risk:   { label: "First AE hazard", family: "gamma", unit: "first AEs per patient-week", max: 2, step: 0.01 },
  npi_zero:  { label: "Exact-zero NPI-X score", family: "beta", unit: "probability a visit's nine items sum to zero", endpoints: ["npi_x_9"],
               note: "A zero means the nine recorded items sum to zero at that visit. It does not mean the patient will always have no symptoms." },
};
export const opKeysFor = endpointId => Object.keys(OP_PRIORS).filter(k => !OP_PRIORS[k].endpoints || OP_PRIORS[k].endpoints.includes(endpointId));

// Exact conversions used by the server (forecast_priors.py).
export const toEngine = {
  gamma: p => ({ shape: (p.mean / p.sd) ** 2, rate: p.mean / p.sd ** 2 }),
  beta: p => ({ alpha: p.mean * p.concentration, beta: (1 - p.mean) * p.concentration }),
};

export function validate(key, family, p, limits = {}) {
  const fin = v => typeof v === "number" && Number.isFinite(v);
  if (family === "normal") {
    if (!fin(p.mean) || !fin(p.sd)) return "Enter numbers";
    if (Math.abs(p.mean) > limits.max_abs) return `Mean must be within ±${limits.max_abs}`;
    if (p.sd <= 0 || p.sd > limits.max_sd) return `SD must be above 0 and at most ${limits.max_sd}`;
  } else if (family === "gamma") {
    const max = OP_PRIORS[key].max;
    if (!fin(p.mean) || !fin(p.sd) || p.mean <= 0 || p.sd <= 0) return "Mean and SD must be positive";
    if (p.mean > max || p.sd > max) return `Mean and SD must each be at most ${max}`;
  } else if (family === "beta") {
    if (!fin(p.mean) || p.mean <= 0 || p.mean >= 1) return "Mean must be between 0 and 1";
    if (!fin(p.concentration) || p.concentration <= 0) return "Strength must be positive";
    if (p.concentration > 10000) return "Strength must be at most 10,000";
  }
  return "";
}

export function defaultScenario(endpoint, presets, effectPreset = "neutral") {
  const ep = presets.effect_presets[endpoint.id] || {};
  const eff = ep[effectPreset] || endpoint.default_effect_prior;
  const priors = { effect: { mean: eff.mean, sd: eff.sd } };
  for (const k of opKeysFor(endpoint.id)) {
    const o = presets.operational[k];
    priors[k] = o.family === "beta" ? { mean: o.mean, concentration: o.concentration } : { mean: o.mean, sd: o.sd };
  }
  return { endpoint_id: endpoint.id, ...DEFAULT_DESIGN, priors, effectPreset };
}

// Keep shared operational settings when switching endpoint; reset the effect prior to the new endpoint's units.
export function switchEndpoint(s, endpoint, presets) {
  const next = defaultScenario(endpoint, presets);
  for (const k of opKeysFor(endpoint.id)) if (s.priors[k]) next.priors[k] = { ...s.priors[k] };
  return { ...next, target: s.target, calendar_horizon_weeks: s.calendar_horizon_weeks, seed: s.seed, draws: s.draws };
}

export function effectPresetOf(s, presets) {
  const ep = presets.effect_presets[s.endpoint_id] || {};
  return Object.keys(ep).find(k => ep[k].mean === s.priors.effect.mean && ep[k].sd === s.priors.effect.sd) || "custom";
}

export function isDefaultOperational(s, presets) {
  return s.target === 300 && s.calendar_horizon_weeks === 26 && opKeysFor(s.endpoint_id).every(k => {
    const o = presets.operational[k], p = s.priors[k];
    return p && p.mean === o.mean && (o.family === "beta" ? p.concentration === o.concentration : p.sd === o.sd);
  });
}

export function request(s, cutoff) {
  const priors = { effect: { family: "normal", ...s.priors.effect } };
  for (const k of opKeysFor(s.endpoint_id)) priors[k] = { family: OP_PRIORS[k].family, ...s.priors[k] };
  return { version: 2, cutoff_date: cutoff, endpoint_id: s.endpoint_id, draws: s.draws, seed: s.seed,
    target: s.target, calendar_horizon_weeks: s.calendar_horizon_weeks, priors };
}

function stable(o) {
  if (Array.isArray(o)) return `[${o.map(stable).join(",")}]`;
  if (o && typeof o === "object") return `{${Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  return JSON.stringify(o);
}
export function settingsHash(s) {
  const { cutoff_date, ...rest } = request(s, "");
  let h = 5381;
  for (const c of stable(rest)) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

// Compact, storable summary of a v2 response.
export function summarize(resp) {
  const r = resp.result, pick = st => st && {
    success: st.success_probability, reach: st.prob_reach_target,
    difference: st.predictive_difference && { mean: st.predictive_difference.mean, ci95: st.predictive_difference.ci95 },
    readout: st.readout_dates_p10_p50_p90, readout_weeks: st.readout_weeks_from_cutoff && { mean: st.readout_weeks_from_cutoff.mean },
    weeks_to_target: st.completion_weeks_given_reached,
    missing: st.dropout && { mean: st.dropout.mean, ci95: st.dropout.ci95 },
    affected: st.affected_subjects_forecast && { mean: st.affected_subjects_forecast.mean, ci95: st.affected_subjects_forecast.ci95 },
    sensitivity: st.missing_data_sensitivity || null,
  };
  return {
    cutoff_date: resp.cutoff_date, model_version: resp.model_version, input_hashes: resp.input_hashes,
    draws: resp.draws, seed: resp.seed, effective_priors: resp.effective_priors, effective_design: resp.effective_design,
    power: r.power && { p: r.power.p, mc_se: r.power.mc_se, scenario_effect: r.power.scenario_effect },
    effect: { prior: { mean: r.prior.mean, sd: r.prior.sd }, updated: { mean: r.updated.mean, sd: r.updated.sd } },
    target: pick(r.stopping_scenarios.target), calendar: pick(r.stopping_scenarios.calendar),
  };
}

export function loadSaved() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    return d && Array.isArray(d.scenarios) ? d.scenarios : [];
  } catch (_) { return []; }
}
export function persist(list) {
  localStorage.setItem(STORE_KEY, JSON.stringify({ schema: STORE_KEY, version: 1, scenarios: list }));
}
export function exportFile(list) {
  return JSON.stringify({ schema: STORE_KEY, version: 1, exported: new Date().toISOString(), scenarios: list }, null, 2);
}
export function importFile(text) {
  const d = JSON.parse(text);
  if (!d || d.schema !== STORE_KEY || d.version !== 1 || !Array.isArray(d.scenarios)) throw new Error("Not a trial monitor scenario file (schema version 1)");
  for (const s of d.scenarios) if (!s.endpoint_id || !s.priors || !s.priors.effect) throw new Error("Scenario file is missing required fields");
  return d.scenarios;
}

export function staleReason(saved, cutoff, model) {
  const r = saved.results && saved.results[cutoff];
  if (!r) return "not_run";
  if (r.settings_hash !== settingsHash(saved)) return "settings";
  if (model && (r.model_version !== model.model_version || stable(r.input_hashes) !== stable(model.input_hashes))) return "model";
  return "";
}

export const SEED_KEY = "trialmonitor.starters";
export const PRESET_KEY = "trialmonitor.effectPresets";
export function loadUserPresets() {
  try { return JSON.parse(localStorage.getItem(PRESET_KEY) || "{}") || {}; } catch (_) { return {}; }
}
export const saveUserPresets = p => localStorage.setItem(PRESET_KEY, JSON.stringify(p));

// Built-in starting points for the Compare view. Seeded once; the user can delete or restore them.
export function starterScenarios(endpoints, presets) {
  const ep = endpoints.find(e => e.id === "adas_cog_11") || endpoints[0];
  const make = (id, label, effectPreset, target) => {
    const s = defaultScenario(ep, presets, effectPreset);
    return { id, label, created: new Date().toISOString(), endpoint_id: s.endpoint_id, cutoff_date: null,
      target, calendar_horizon_weeks: s.calendar_horizon_weeks, seed: null, draws: 500, priors: s.priors, results: {}, starter: true, preset: effectPreset };
  };
  return [
    make("starter-skeptical", "Skeptical prior", "skeptical", 300),
    make("starter-neutral", "Neutral prior", "neutral", 300),
    make("starter-optimistic", "Optimistic prior", "optimistic", 300),
    make("starter-neutral-350", "Neutral prior, 350 patients", "neutral", 350),
  ];
}
export const STARTER_SETS = {
  priors: { label: "Prior sensitivity", ids: ["starter-skeptical", "starter-neutral", "starter-optimistic"] },
  design: { label: "300 vs. 350 patients", ids: ["starter-neutral", "starter-neutral-350"] },
};
