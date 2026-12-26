import { D, at, isStatic, STATIC_NOTE } from "../data.js";
import { state, cutoff, currentEndpoint, presetsFor, isEdited } from "../state.js";
import { OP_PRIORS, RUNNABLE, opKeysFor, toEngine, validate } from "../scenario.js";
import { DIST, curve } from "../stats.js";
import { priorPreview, priorCurves } from "../charts.js";
import { esc, int, dec, pct, isNum } from "../fmt.js";
import { info } from "./ui.js";

const sig = v => isNum(v) ? String(+v.toPrecision(3)).replace(/^-/, "−") : "—";
const DIR = { lower_is_better: "lower is better", higher_is_better: "higher is better" };
const visit = v => v === 12 ? "Week 24" : v === 3 ? "Baseline" : `Visit ${v}`;

function num(path, value, { min, max, step = "any", label }) {
  return `<label class="fld"><span>${esc(label)}</span><input type="number" data-act="field" data-path="${path}" value="${value}" ${min !== undefined ? `min="${min}"` : ""} ${max !== undefined ? `max="${max}"` : ""} step="${step}"></label>`;
}
function slider(path, value, min, max, step) {
  return `<input type="range" class="slim" data-act="field" data-path="${path}" min="${min}" max="${max}" step="${step}" value="${value}">`;
}

// Observed counts at the cutoff, shown beside each operational prior.
function observed(key) {
  const pc = at("priors", cutoff());
  if (!pc) return "";
  const frac = (a, b, unit) => b ? `${int(a)} of ${int(b)} ${unit} (${pct(a / b)})` : "none yet";
  switch (key) {
    case "arrival": return pc.recruitment.weeks ? `${int(pc.recruitment.entries)} patients in ${int(pc.recruitment.weeks)} weeks (${dec(pc.recruitment.entries / pc.recruitment.weeks, 1)} per week)` : "";
    case "completion": return frac(pc.completion.completed, pc.completion.completed + pc.completion.missing, "mature patients");
    case "ae_risk": return pc.safety.person_weeks ? `${int(pc.safety.affected)} first AEs over ${int(pc.safety.person_weeks)} patient-weeks (${sig(pc.safety.affected / pc.safety.person_weeks)} per week)` : "none yet";
    default: return "";
  }
}

function endpointSection() {
  const cur = state.scenario.endpoint_id;
  return `<section class="b-sec"><h3>Endpoint</h3><div class="ep-grid">${D.endpoints.map(e => {
    const ok = e.status === RUNNABLE;
    return `<button class="ep ${cur === e.id ? "on" : ""}" ${ok ? `data-act="endpoint" data-id="${e.id}"` : "disabled"}>
      <b>${esc(e.name)}</b>
      <span>${visit(e.target_visit)} · ${e.valid_range ? `${e.valid_range[0]}–${e.valid_range[1]}` : ""} ${esc(e.unit)} · ${DIR[e.direction] || esc(e.direction)}</span>
      <small>${esc(e.analysis)}</small>
      ${ok ? "" : `<em>Unavailable: ${esc(e.status_reason || e.status.replace(/_/g, " "))}</em>`}
    </button>`;
  }).join("")}</div></section>`;
}

const PRESET_COLORS = { skeptical: "#9ca3af", neutral: "#2563eb", optimistic: "#059669" };
const cap = k => k[0].toUpperCase() + k.slice(1);

function effectSection() {
  const ep = currentEndpoint(), lim = ep.effect_limits, presets = presetsFor(ep.id), active = state.scenario.effectPreset;
  const fav = p => ep.direction === "lower_is_better" ? cdf0(p) : 1 - cdf0(p);
  const rows = Object.entries(presets).map(([k, p]) => {
    const err = validate("effect", "normal", p, lim);
    const c = err ? null : curve("normal", p, p.mean - 3.29 * p.sd, p.mean + 3.29 * p.sd, 1, 3);
    return `<tr class="${active === k ? "on" : ""}">
      <td><button class="pick ${active === k ? "on" : ""}" data-act="effect-preset" data-id="${k}" title="Use this prior"><span class="dot" style="--c:${PRESET_COLORS[k] || "#9ca3af"}"></span>${esc(cap(k))}</button>${isEdited(ep.id, k) ? `<i class="edited">edited</i>` : ""}</td>
      <td><input type="number" step="any" data-act="field" data-path="preset.${k}.mean" value="${p.mean}" min="${-lim.max_abs}" max="${lim.max_abs}" aria-label="${cap(k)} mean"></td>
      <td><input type="number" step="any" data-act="field" data-path="preset.${k}.sd" value="${p.sd}" min="0.01" max="${lim.max_sd}" aria-label="${cap(k)} SD"></td>
      <td class="num">${err ? `<span class="b-err">${esc(err)}</span>` : `${sig(p.mean - 1.645 * p.sd)} to ${sig(p.mean + 1.645 * p.sd)}`}</td>
      <td class="num">${err ? "" : pct(fav(p))}</td></tr>`;
  }).join("");
  const valid = Object.entries(presets).filter(([, p]) => !validate("effect", "normal", p, lim));
  const lo = Math.min(...valid.map(([, p]) => p.mean - 4 * p.sd)), hi = Math.max(...valid.map(([, p]) => p.mean + 4 * p.sd));
  const chart = valid.length ? priorCurves({ curves: valid.map(([k, p]) => ({ c: curve("normal", p, lo, hi), color: PRESET_COLORS[k] || "#9ca3af", width: k === active ? 2.6 : 1.4 })), marker: 0, markerLabel: "no effect", xFmt: v => sig(v) }) : "";
  const edited = Object.keys(presets).some(k => isEdited(ep.id, k));
  return `<section class="b-sec"><h3>Treatment effect priors${info("Normal priors on the high-dose minus placebo effect in this endpoint's model units. While the trial is blinded, pooled data say little about the difference between arms, so early forecasts stay close to the prior.")}</h3>
    <div class="unit">${esc(ep.effect_unit)} · negative favors high dose · edit the three scenarios, then pick the one to forecast</div>
    <table class="preset-table"><thead><tr><th>Scenario</th><th>Mean</th><th>SD</th><th class="num">90% range</th><th class="num">P(favors high dose)</th></tr></thead><tbody>${rows}</tbody></table>
    ${chart}
    <p class="b-note">These definitions drive the prior buttons, the Forecast and the Compare starters.${edited ? " Edited priors run live, since the saved weekly forecasts use the defaults." : ""}</p>
    ${edited ? `<button class="link" data-act="reset-presets">Reset ${esc(SHORT_NAME[ep.id] || ep.name)} priors to defaults</button>` : ""}
  </section>`;
}
const SHORT_NAME = { adas_cog_11: "ADAS-Cog", cibic_plus: "CIBIC+", npi_x_9: "NPI-X" };

function cdf0(p) {
  const z = -p.mean / p.sd, t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989423 * Math.exp(-z * z / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - tail : tail;
}

function opRow(key) {
  const m = OP_PRIORS[key], p = state.scenario.priors[key], def = D.presets.operational[key];
  const err = validate(key, m.family, p);
  const eng = !err ? toEngine[m.family](p) : null;
  const changed = p.mean !== def.mean || (m.family === "beta" ? p.concentration !== def.concentration : p.sd !== def.sd);
  const exact = eng ? DIST[m.family].label(eng) : "invalid";
  let body = "";
  if (m.family === "gamma") {
    body = `<div class="ctl-row"><div class="ctl">${num(`priors.${key}.mean`, p.mean, { label: "Center (mean)", min: 0, max: m.max })}</div><div class="ctl">${num(`priors.${key}.sd`, p.sd, { label: "Uncertainty (SD)", min: 0, max: m.max })}</div></div>`;
  } else {
    body = `<div class="ctl-row"><div class="ctl">${num(`priors.${key}.mean`, p.mean, { label: "Center (mean probability)", min: 0, max: 1 })}${slider(`priors.${key}.mean`, p.mean, 0.01, 0.99, 0.01)}</div>
      <div class="ctl">${num(`priors.${key}.concentration`, p.concentration, { label: "Strength (prior patients)", min: 0.1, max: 10000 })}</div></div>`;
  }
  let prev = "";
  if (eng) {
    const [lo, hi] = DIST[m.family].span(eng);
    const c = curve(m.family, eng, lo, hi);
    prev = priorPreview({ c, xFmt: m.family === "beta" ? v => pct(v) : v => sig(v) }) + `<p class="b-note">Mean ${m.family === "beta" ? pct(c.mean) : sig(c.mean)}, 90% between ${m.family === "beta" ? `${pct(c.q05)} and ${pct(c.q95)}` : `${sig(c.q05)} and ${sig(c.q95)}`}.</p>`;
  }
  const obs = observed(key);
  return `<details class="op" ${state.openOp === key ? "open" : ""} data-op="${key}">
    <summary><span class="op-name">${esc(m.label)}${changed ? `<i>edited</i>` : ""}</span><span class="op-dist mono">${esc(exact)}</span></summary>
    <div class="op-body">
      <div class="unit">${esc(m.unit)}${m.family === "beta" ? " · Beta from mean × strength" : " · Gamma from mean and SD"}</div>
      ${body}
      ${err ? `<p class="b-err">${esc(err)}</p>` : prev}
      ${obs ? `<p class="b-obs"><span>Observed by this week</span>${esc(obs)}</p>` : ""}
      ${m.note ? `<p class="b-note">${esc(m.note)}</p>` : ""}
      ${changed ? `<button class="link" data-act="op-reset" data-id="${key}">Reset to default</button>` : ""}
    </div></details>`;
}

function designSection() {
  const s = state.scenario, enrolled = D.weekly.weeks[state.idx].cumulative_treatment_entries || 0;
  const minT = Math.max(100, enrolled);
  const tErr = s.target < minT || s.target > 500 ? `Target must be between ${minT} and 500 (${int(enrolled)} already enrolled)` : "";
  const hErr = s.calendar_horizon_weeks < 1 || s.calendar_horizon_weeks > 104 ? "Calendar limit must be 1 to 104 weeks" : "";
  return `<section class="b-sec"><h3>Design and simulation</h3>
    <div class="ctl-row">
      <div class="ctl">${num("target", s.target, { label: "Enrollment target", min: minT, max: 500, step: 10 })}</div>
      <div class="ctl">${num("calendar_horizon_weeks", s.calendar_horizon_weeks, { label: "Calendar limit (weeks)", min: 1, max: 104, step: 1 })}</div>
    </div>
    <div class="ctl-row">
      <label class="fld"><span>Simulated trials</span><select data-act="field" data-path="draws">${[500, 1000, 2000, 4000].map(n => `<option value="${n}" ${s.draws === n ? "selected" : ""}>${int(n)}</option>`).join("")}</select></label>
      <div class="ctl">${num("seed", s.seed, { label: "Seed", min: 0, step: 1 })}</div>
    </div>
    ${tErr || hErr ? `<p class="b-err">${esc(tErr || hErr)}</p>` : ""}
    <p class="b-note">Results are reported for two stopping rules: <b>enrollment target</b> (recruit until the target, for at most 2 years) and <b>calendar limit</b> (stop after the set number of weeks, or earlier if the target is reached). More simulated trials reduce Monte Carlo error but take longer.</p>
  </section>`;
}

export function builderErrors() {
  const s = state.scenario, ep = currentEndpoint(), enrolled = D.weekly.weeks[state.idx].cumulative_treatment_entries || 0;
  const errs = [];
  for (const [k, p] of Object.entries(presetsFor(ep.id))) { const e = validate("effect", "normal", p, ep.effect_limits); if (e) errs.push(`${k[0].toUpperCase() + k.slice(1)} prior: ${e}`); }
  for (const k of opKeysFor(s.endpoint_id)) { const m = validate(k, OP_PRIORS[k].family, s.priors[k]); if (m) errs.push(`${OP_PRIORS[k].label}: ${m}`); }
  if (s.target < Math.max(100, enrolled) || s.target > 500) errs.push("Enrollment target out of range");
  if (s.calendar_horizon_weeks < 1 || s.calendar_horizon_weeks > 104) errs.push("Calendar limit out of range");
  if (!Number.isInteger(s.seed) || s.seed < 0 || s.seed >= 2 ** 32) errs.push("Seed must be a whole number from 0");
  return errs;
}

export function renderBuilder() {
  const errs = builderErrors();
  return `<h2>Scenario</h2>
    <p class="b-lede">Choose the endpoint, define the three effect scenarios and set the operational assumptions. Changes apply immediately. Defaults are broad, illustrative assumptions. ${info(D.presets.operational_rationale + " " + D.presets.effect_rationale)}</p>
    ${endpointSection()}
    ${effectSection()}
    <section class="b-sec"><h3>Operational priors</h3>${opKeysFor(state.scenario.endpoint_id).map(opRow).join("")}</section>
    ${designSection()}
    <div class="b-foot">
      ${errs.length ? `<p class="b-err">${esc(errs.join(" · "))}</p>` : ""}
      <div class="b-actions">
        <button class="primary" data-act="run" ${errs.length || isStatic() ? "disabled" : ""} ${isStatic() ? `title="${esc(STATIC_NOTE)}"` : ""}>Run forecast</button>
        <button class="ghost" data-act="close-drawer">Done</button>
        <button class="link" data-act="reset-scenario">Reset operational priors and design</button>
      </div>
    </div>`;
}
