import { api } from "./api.js";
import { request, settingsHash, summarize } from "./scenario.js";

// Data access. Every view reads the selected cutoff only.
export const D = { ready: {}, maps: {}, endpoints: [], presets: null, model: null, apiError: "" };

const FILES = {
  weekly: "derived/dashboard/weekly.json",
  analytics: "derived/dashboard/forecast_analytics.json",
  priors: "derived/dashboard/prior_checks.json",
  full: "derived/dashboard/forecast_weekly.json",
  endpointFull: "derived/dashboard/endpoint_forecast_weekly.json",
  sensitivity: "derived/dashboard/forecast_sensitivity.json",
  calibration: "derived/dashboard/forecast_calibration.json",
  effectSensitivity: "derived/dashboard/effect_sensitivity.json",
  powerCurves: "derived/dashboard/power_curves.json",
  retrieved: "derived/dashboard/retrieved_dropouts.json",
};
const BACKGROUND = ["full", "endpointFull", "sensitivity", "calibration", "effectSensitivity", "powerCurves", "retrieved"];

async function get(rel) {
  try {
    const r = await fetch("/" + rel);
    return r.ok ? await r.json() : null;
  } catch (_) { return null; }
}

async function load(name) {
  const data = await get(FILES[name]);
  D[name] = data;
  D.ready[name] = true;
  if (data && Array.isArray(data.weeks)) D.maps[name] = Object.fromEntries(data.weeks.map(w => [w.cutoff_date, w]));
}

export async function loadData(onBackground) {
  const meta = Promise.all([api.endpoints(), api.presets(), api.model()])
    .then(([e, p, m]) => { D.endpoints = e.endpoints; D.presets = p; D.model = m; })
    .catch(e => { D.apiError = e.message; });
  await Promise.all([...Object.keys(FILES).filter(n => !BACKGROUND.includes(n)).map(load), meta]);
  if (!D.weekly) throw new Error("Could not load weekly.json. Start the app with: python3 dashboard/serve.py");
  if (!D.endpoints.length) throw new Error(`Could not reach the forecast API (${D.apiError || "no endpoints"}). Start the app with: python3 dashboard/serve.py`);
  BACKGROUND.forEach(n => load(n).then(onBackground));
}

export const at = (name, cutoff) => (D.maps[name] || {})[cutoff] || null;
export const endpoint = id => D.endpoints.find(e => e.id === id) || null;

// Saved weekly export for an effect preset with default operational settings, or null.
export function staticResult(cutoff, endpointId, preset) {
  if (endpointId === "adas_cog_11") {
    const w = at("full", cutoff);
    return w && w.status === "ok" && w.scenarios ? w.scenarios[preset] || null : null;
  }
  const w = at("endpointFull", cutoff);
  const r = w && w.endpoints && w.endpoints[endpointId] ? w.endpoints[endpointId].scenarios[preset] || null : null;
  return r?.analysis?.version === "endpoint-mi-v1" ? r : null;
}
export const staticMeta = endpointId => (endpointId === "adas_cog_11" ? D.full : D.endpointFull)?.metadata || null;
export const staticLoading = endpointId => !D.ready[endpointId === "adas_cog_11" ? "full" : "endpointFull"];

// Live runs, cached by settings and cutoff for the session.
const live = new Map();
const pending = new Map();
export const runKey = (s, cutoff) => `${settingsHash(s)}|${cutoff}`;
export const liveResult = (s, cutoff) => live.get(runKey(s, cutoff)) || null;
export const isRunning = (s, cutoff) => pending.has(runKey(s, cutoff));
// Seed used by the weekly exports (forecast_engine.run_week): base + week*100 + preset index.
const PRESET_ORDER = ["skeptical", "neutral", "optimistic"];
export function exportSeed(s, cutoff) {
  const week = D.weekly.weeks.findIndex(w => w.cutoff_date === cutoff) + 1;
  const j = Math.max(0, PRESET_ORDER.indexOf(s.preset || "neutral"));
  return 12345 + week * 100 + j;
}

// A starter whose settings match the weekly export reproduces it exactly, so it can be read instead of rerun.
export function exportEquivalent(s, cutoff) {
  if (s.seed !== null || s.draws !== (D.full && D.full.metadata.draws) || s.endpoint_id !== "adas_cog_11") return null;
  if (s.target !== 300 || s.calendar_horizon_weeks !== 26 || !s.preset) return null;
  const base = D.presets.effect_presets[s.endpoint_id][s.preset];
  if (!base || base.mean !== s.priors.effect.mean || base.sd !== s.priors.effect.sd) return null;
  const ops = D.presets.operational;
  for (const k of ["arrival", "completion", "ae_risk"]) {
    const o = ops[k], p = s.priors[k];
    if (!p || p.mean !== o.mean || (o.family === "beta" ? p.concentration !== o.concentration : p.sd !== o.sd)) return null;
  }
  const r = staticResult(cutoff, s.endpoint_id, s.preset);
  return r && r.analysis ? { cutoff_date: cutoff, model_version: D.model.model_version, input_hashes: D.model.input_hashes,
    draws: s.draws, seed: exportSeed(s, cutoff), result: r, source: "export" } : null;
}

// Per-trial results streamed during live runs, kept for the session: key -> {target: {d, s}, calendar: {d, s}, of}.
export const traces = new Map();

// True on static hosting, where only the saved weekly forecasts are available.
export const isStatic = () => !!(D.model && D.model.static);
export const STATIC_NOTE = "Live runs need the Python server. This hosted version shows the saved weekly forecasts for the three default priors; run the app locally (python3 dashboard/serve.py) for custom runs.";

export function runLive(s, cutoff, { stream = false, onDraw = null } = {}) {
  const key = runKey(s, cutoff);
  if (live.has(key)) return Promise.resolve(live.get(key));
  const saved = exportEquivalent(s, cutoff);
  if (saved) { live.set(key, saved); return Promise.resolve(saved); }
  if (isStatic()) return Promise.reject(new Error(STATIC_NOTE));
  if (!pending.has(key)) {
    const body = request(s, cutoff);
    if (s.seed === null) body.seed = exportSeed(s, cutoff);
    let call = api.forecast(body);
    if (stream) {
      const trace = { target: { d: [], s: [] }, calendar: { d: [], s: [] }, of: body.draws };
      traces.set(key, trace);
      call = api.stream(body, ev => {
        const t = trace[ev.stop];
        if (t) { t.d.push(ev.d); t.s.push(ev.s); trace.of = ev.of; }
        if (onDraw) onDraw(ev);
      });
    }
    pending.set(key, call
      .then(resp => { live.set(key, resp); return resp; })
      .finally(() => pending.delete(key)));
  }
  return pending.get(key);
}
export const summaryOf = resp => ({ ...summarize(resp), settings_hash: null });
