import { DEFAULT_CATALOG, AXIS_ORDER, scenarioKey } from "./catalog.js";

// Every dashboard input. Files marked "planned" are produced later by the statistical agent;
// their schemas are described in 11_dashboard_interface_contract.md.
export const FILES = {
  weekly:      { path: "derived/dashboard/weekly.json", label: "Pooled observational weeks", required: true },
  analytics:   { path: "derived/dashboard/forecast_analytics.json", label: "Compact forecast summaries" },
  full:        { path: "derived/dashboard/forecast_weekly.json", label: "Full forecast export (~12 MB)", background: true },
  sensitivity: { path: "derived/dashboard/forecast_sensitivity.json", label: "Fixed-effect power surface", background: true },
  calibration: { path: "derived/dashboard/forecast_calibration.json", label: "Grid inference calibration", background: true },
  health:      { path: "derived/dashboard/health_weekly.json", label: "Trial health metrics and statuses", planned: true },
  scenarios:   { path: "derived/dashboard/scenario_forecasts.json", label: "Scenario combination forecasts", planned: true },
  policies:    { path: "derived/dashboard/policy_comparison.json", label: "Enrollment target comparison", planned: true },
  catalog:     { path: "config/scenario_catalog.json", label: "Scenario catalog override", planned: true },
};

export const D = { status: {}, catalog: DEFAULT_CATALOG, maps: {} };

async function fetchJson(rel) {
  for (const p of ["../" + rel, "/" + rel]) {
    try {
      const r = await fetch(p, { cache: "no-cache" });
      if (r.ok) return await r.json();
    } catch (_) { /* try next */ }
  }
  return null;
}

function index(name, data) {
  D.status[name] = data ? "loaded" : "missing";
  if (name === "catalog") {
    if (data && Array.isArray(data.axes)) D.catalog = data;
    return;
  }
  D[name] = data;
  if (data && Array.isArray(data.weeks)) D.maps[name] = Object.fromEntries(data.weeks.map(w => [w.cutoff_date, w]));
}

async function loadOne(name) {
  D.status[name] = "loading";
  index(name, await fetchJson(FILES[name].path));
}

export async function loadAll(onUpdate) {
  const fore = Object.keys(FILES).filter(n => !FILES[n].background);
  const back = Object.keys(FILES).filter(n => FILES[n].background);
  back.forEach(n => { D.status[n] = "loading"; });
  await Promise.all(fore.map(loadOne));
  if (!D.weekly) throw new Error("weekly.json not found. Serve from the project root: python3 -m http.server 8000");
  Promise.all(back.map(n => loadOne(n).then(onUpdate)));
}

export const weekOf = (name, cutoff) => (D.maps[name] || {})[cutoff] || null;

export function endpointOf(sel) {
  const ep = D.catalog.axes.find(a => a.id === "endpoint");
  return ep ? ep.options.find(o => o.id === sel.endpoint) || null : null;
}

// Resolves an axis. The effect axis takes its family, unit and priors from the selected endpoint;
// it has no options while that endpoint is pending.
export function axis(id, sel) {
  const a = D.catalog.axes.find(x => x.id === id);
  if (!a || !a.byEndpoint) return a;
  const ep = sel ? endpointOf(sel) : null;
  const e = ep && ep.effect;
  return e ? { ...a, ...e, options: e.options } : { ...a, family: "normal", unit: "", explain: "", reference: null, options: [], pending: ep ? ep.pending : "Select an endpoint." };
}

export function option(axisId, optId, sel) {
  const a = axis(axisId, sel);
  return a && a.options ? a.options.find(o => o.id === optId) || null : null;
}

export function referenceSelection() {
  const sel = {};
  for (const a of D.catalog.axes) sel[a.id] = a.byEndpoint ? null : a.reference;
  sel.effect = (axis("effect", sel) || {}).reference || null;
  return sel;
}

export const axisIds = () => D.catalog.axes.map(a => a.id);

const q3 = arr => Array.isArray(arr) ? { p10: arr[0], p50: arr[1], p90: arr[2] } : null;

// Adapter: current forecast exports -> common summary shape used by every view.
function summaryFromEngine(cutoff, effect, policy) {
  const stopKey = policy === "target_300" ? "target" : "calendar";
  const fw = weekOf("full", cutoff);
  const f = fw && fw.status === "ok" && fw.scenarios ? fw.scenarios[effect] : null;
  const aw = weekOf("analytics", cutoff);
  const a = aw && aw.status === "ok" && aw.scenarios ? aw.scenarios[effect] : null;
  if (f && f.stopping_scenarios && f.stopping_scenarios[stopKey]) {
    const st = f.stopping_scenarios[stopKey];
    return {
      status: "ok", source: "forecast_weekly.json", complete: true,
      success: st.success_probability, predictive_difference: st.predictive_difference,
      prob_reach_target: st.prob_reach_target,
      time_to_target_weeks: st.completion_weeks_given_reached ? { ...st.completion_weeks_given_reached, conditional_on_reaching: true } : null,
      future_entries: q3(st.future_entries && st.future_entries.p10_p50_p90),
      missing_week24: st.dropout, affected_subjects: st.affected_subjects_forecast,
      readout: null, enrollment_band: st.enrollment_band,
      effect_prior: f.prior, effect_updated: f.updated, predictive_check: f.posterior_predictive_check,
      power: f.power, valid_trials: st.valid_trials,
    };
  }
  if (a) {
    const target = stopKey === "target";
    return {
      status: "ok", source: "forecast_analytics.json", complete: false,
      success: target ? a.success_target : a.success_calendar,
      predictive_difference: target ? a.predictive_difference : null,
      prob_reach_target: target ? a.prob_reach_target : null,
      time_to_target_weeks: null,
      future_entries: target ? q3(a.future_entries && a.future_entries.p10_p50_p90) : null,
      missing_week24: target ? a.missing_week24 : null, affected_subjects: target ? a.affected_subjects : null,
      readout: null, enrollment_band: null,
      effect_prior: { mean: a.effect_prior_mean, sd: a.effect_prior_sd },
      effect_updated: { mean: a.effect_updated_mean, sd: a.effect_updated_sd },
      predictive_check: a.predictive_check, power: a.power,
    };
  }
  return null;
}

export function isEngineSelection(sel, custom = {}) {
  return D.catalog.axes.every(a => !custom[a.id] && (option(a.id, sel[a.id], sel) || {}).engine);
}

// Returns { state: "ok" | "loading" | "pending", summary, reason }.
export function scenarioSummary(cutoff, sel, custom = {}) {
  const ep = endpointOf(sel);
  if (ep && !ep.engine && !weekOf("scenarios", cutoff)) {
    return { state: "pending", reason: `${ep.details ? ep.details.name : ep.label} is not implemented yet. ${ep.pending || ""}`.trim() };
  }
  const customAxes = Object.keys(custom).filter(k => custom[k]);
  if (customAxes.length) {
    return { state: "pending", reason: `Custom values for ${customAxes.map(k => axis(k, sel).label.toLowerCase()).join(", ")} have not been simulated.` };
  }
  const sw = weekOf("scenarios", cutoff);
  const key = scenarioKey(sel, axisIds());
  if (sw && sw.scenarios && sw.scenarios[key]) {
    const s = sw.scenarios[key];
    return s.status === "ok" ? { state: "ok", summary: { ...s, source: "scenario_forecasts.json" } }
      : { state: "pending", reason: s.reason || "Marked pending in scenario_forecasts.json." };
  }
  if (isEngineSelection(sel)) {
    const s = summaryFromEngine(cutoff, sel.effect, sel.policy);
    if (s) return { state: "ok", summary: s };
    const loading = D.status.full === "loading";
    return { state: loading ? "loading" : "pending", reason: loading ? "Loading forecast export." : "No forecast exported for this cutoff." };
  }
  if (ep && !ep.engine) {
    return { state: "pending", reason: `${ep.details ? ep.details.name : ep.label} is not implemented yet. ${ep.pending || ""}`.trim() };
  }
  const missing = D.catalog.axes
    .filter(a => !(option(a.id, sel[a.id], sel) || {}).engine)
    .map(a => `${a.label} “${(option(a.id, sel[a.id], sel) || {}).label || sel[a.id]}”`);
  return { state: "pending", reason: `Not yet simulated: ${missing.join(", ")}.` };
}

// Policy comparison: prefer policy_comparison.json, then fall back to per-scenario summaries.
export function policyComparison(cutoff, sel, custom, policies) {
  const pw = weekOf("policies", cutoff);
  const baseKey = scenarioKey(sel, axisIds().filter(a => a !== "policy"));
  const block = pw && pw.comparisons ? pw.comparisons[baseKey] : null;
  const out = {};
  for (const pid of policies) {
    const p = block && block.policies ? block.policies[pid] : null;
    out[pid] = p
      ? (p.status === "ok" ? { state: "ok", summary: { ...p, source: "policy_comparison.json" } } : { state: "pending", reason: p.reason || "Marked pending in policy_comparison.json." })
      : scenarioSummary(cutoff, { ...sel, policy: pid }, custom);
  }
  return { results: out, deltas: (block && block.deltas) || {}, reference: (block && block.reference_policy) || policies[0], meta: D.policies ? D.policies.metadata : null };
}

export { scenarioKey, AXIS_ORDER };
