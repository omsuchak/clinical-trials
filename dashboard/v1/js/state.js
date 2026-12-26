import { D, axis, option, referenceSelection } from "./data.js";
import { grid } from "./dists.js";

export const state = {
  idx: 0,
  view: "health",
  sel: {},
  custom: {},        // axisId -> true when the analyst entered custom parameters
  customParams: {},  // axisId -> params object
  preset: "engine_reference",
  open: new Set(),   // open <details> sections
};

export function resetSelection() {
  state.sel = referenceSelection();
  state.custom = {};
  state.preset = "engine_reference";
}

export function paramsFor(axisId) {
  return state.custom[axisId] ? state.customParams[axisId] : (option(axisId, state.sel[axisId], state.sel) || {}).params;
}

export function gridFor(axisId, params) {
  const a = axis(axisId, state.sel);
  return a && params ? grid(a.family, params) : null;
}

export function currentWeek() { return D.weekly.weeks[state.idx]; }

export function setEndpoint(id) {
  state.sel.endpoint = id;
  state.custom.effect = false;
  state.sel.effect = (axis("effect", state.sel) || {}).reference || null;
  matchPreset();
}

export function matchPreset() {
  const p = D.catalog.presets.find(pr => !Object.keys(state.custom).some(k => state.custom[k]) &&
    D.catalog.axes.every(a => pr.values[a.id] === state.sel[a.id]));
  state.preset = p ? p.id : "custom";
}
