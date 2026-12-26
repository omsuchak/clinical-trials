import { D, endpoint, staticResult, staticMeta, liveResult } from "./data.js";
import { defaultScenario, effectPresetOf, isDefaultOperational, loadSaved, persist, starterScenarios, SEED_KEY, STARTER_SETS, loadUserPresets, saveUserPresets } from "./scenario.js";

export const state = {
  idx: 0,
  view: "status",
  scenario: null,
  stop: "target",
  drawer: null,          // "scenario" | "methods" | null
  playing: false,
  errors: {},            // run errors by run key
  saved: [],
  compare: new Set(),
  notice: "",
  userPresets: {},       // endpointId -> {skeptical|neutral|optimistic: {mean, sd}} edits over the defaults
};

// Effect presets for an endpoint: defaults from /api/prior-presets with the user's edits applied.
export function presetsFor(endpointId) {
  const base = D.presets.effect_presets[endpointId] || {}, edits = state.userPresets[endpointId] || {};
  return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, { mean: v.mean, sd: v.sd, ...(edits[k] || {}) }]));
}
export const effectivePresets = () => ({ ...D.presets, effect_presets: Object.fromEntries(D.endpoints.map(e => [e.id, presetsFor(e.id)])) });
export function isEdited(endpointId, name) {
  const b = (D.presets.effect_presets[endpointId] || {})[name], v = presetsFor(endpointId)[name];
  return !!(b && v) && (b.mean !== v.mean || b.sd !== v.sd);
}

// Apply the current preset definitions to the active scenario and the built-in Compare scenarios.
function syncPresets() {
  const s = state.scenario;
  if (s && s.effectPreset && presetsFor(s.endpoint_id)[s.effectPreset]) {
    const v = presetsFor(s.endpoint_id)[s.effectPreset];
    s.priors.effect = { mean: v.mean, sd: v.sd };
  }
  let changed = false;
  for (const rec of state.saved.filter(r => r.starter)) {
    if (rec.seed !== null) { rec.seed = null; changed = true; }
    rec.preset = rec.preset || ((rec.id || "").match(/^starter-(skeptical|neutral|optimistic)/) || [])[1];
    if (!rec.preset) continue;
    const v = presetsFor(rec.endpoint_id)[rec.preset];
    if (v && (rec.priors.effect.mean !== v.mean || rec.priors.effect.sd !== v.sd)) { rec.priors.effect = { mean: v.mean, sd: v.sd }; changed = true; }
  }
  if (changed) persist(state.saved);
}

export function selectPreset(name) {
  state.scenario.effectPreset = name;
  syncPresets();
}

export function editPreset(name, key, value) {
  const ep = state.scenario.endpoint_id, cur = presetsFor(ep)[name];
  state.userPresets[ep] = { ...(state.userPresets[ep] || {}), [name]: { mean: cur.mean, sd: cur.sd, [key]: value } };
  saveUserPresets(state.userPresets);
  syncPresets();
}

export function resetPresets() {
  delete state.userPresets[state.scenario.endpoint_id];
  saveUserPresets(state.userPresets);
  syncPresets();
}

export const cutoff = () => D.weekly.weeks[state.idx].cutoff_date;
export const currentEndpoint = () => endpoint(state.scenario.endpoint_id);

export function initScenario() {
  const ep = D.endpoints.find(e => e.id === "adas_cog_11") || D.endpoints[0];
  state.userPresets = loadUserPresets();
  state.scenario = defaultScenario(ep, effectivePresets());
  state.saved = loadSaved();
  if (!localStorage.getItem(SEED_KEY)) restoreStarters();
  syncPresets();
  if (!state.compare.size) STARTER_SETS.priors.ids.forEach(id => state.saved.some(s => s.id === id) && state.compare.add(id));
}

export function restoreStarters() {
  const have = new Set(state.saved.map(s => s.id));
  state.saved.push(...starterScenarios(D.endpoints, effectivePresets()).filter(s => !have.has(s.id)));
  persist(state.saved);
  localStorage.setItem(SEED_KEY, "1");
}

// Result for the current scenario at the current week: a live run if one exists, otherwise the saved
// weekly export when the scenario is an effect preset with default operational settings.
export function currentResult() {
  const s = state.scenario, cut = cutoff();
  const live = liveResult(s, cut);
  if (live) return { source: "live", r: live.result, resp: live };
  const preset = effectPresetOf(s, D.presets);
  if (preset !== "custom" && isDefaultOperational(s, D.presets)) {
    const r = staticResult(cut, s.endpoint_id, preset);
    // Exports written before the multiple-imputation model have no analysis block; do not show them.
    if (r && r.analysis) return { source: "static", r, meta: staticMeta(s.endpoint_id), preset };
  }
  return null;
}
