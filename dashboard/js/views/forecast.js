import { D, at, staticResult, staticLoading, isRunning, runKey, traces, isStatic, STATIC_NOTE } from "../data.js";
import { state, cutoff, currentEndpoint, currentResult } from "../state.js";
import { OP_PRIORS, opKeysFor, toEngine, effectPresetOf } from "../scenario.js";
import { DIST } from "../stats.js";
import { esc, int, dec, pct, range, isNum, longDate, monthYear } from "../fmt.js";
import { lineChart, histogram, bandChart, convergenceChart, splitHistogram, powerCurveChart, C } from "../charts.js";
import { kpi, panel, info } from "./ui.js";
import { scenarioBar, SHORT } from "./scenariobar.js";

const CONTRAST = {
  adas_cog_11: { unit: "score points", label: "high dose minus placebo, Week 24 ADAS-Cog", fmt: v => dec(v, 1) },
  cibic_plus: { unit: "rating points", label: "high dose minus placebo, mean CIBIC+ rating (1–7)", fmt: v => dec(v, 2) },
  npi_x_9: { unit: "log(1 + score)", label: "high dose minus placebo, log(1 + NPI-X)", fmt: v => dec(v, 2) },
};
const PRESET_COLORS = { skeptical: "#9ca3af", neutral: "#2563eb", optimistic: "#059669" };
const se = o => o && isNum(o.mc_se) ? `±${(o.mc_se * 100).toFixed(1)} pts Monte Carlo error` : "";
const sig = v => isNum(v) ? String(+v.toPrecision(3)).replace(/^-/, "−") : "—";

function stopToggle(s) {
  const opts = [["target", "Enrollment target", `Recruit until ${s.target} patients, for at most 2 years`],
                ["calendar", `Calendar limit (${s.calendar_horizon_weeks} wk)`, `Stop after ${s.calendar_horizon_weeks} weeks, or earlier if ${s.target} patients are reached`]];
  return `<div class="seg small">${opts.map(([k, l, tip]) => `<button class="${state.stop === k ? "on" : ""}" data-act="stop" data-id="${k}" title="${esc(tip)}">${esc(l)}</button>`).join("")}</div>`;
}

function successHistory(ep) {
  const weeks = D.weekly.weeks.slice(0, state.idx + 1);
  const presets = Object.keys(D.presets.effect_presets[ep.id] || {});
  const series = presets.map(p => ({
    values: weeks.map(w => { const r = staticResult(w.cutoff_date, ep.id, p); return r && r.analysis ? r.stopping_scenarios[state.stop].success_probability.p : null; }),
    color: PRESET_COLORS[p] || C.faint, width: effectPresetOf(state.scenario, D.presets) === p ? 2.8 : 1.5,
  }));
  if (!series.some(s => s.values.some(isNum))) return `<p class="empty">${staticLoading(ep.id) ? "Loading saved weekly forecasts…" : "Saved weekly forecasts for the current model are not available yet."}</p>`;
  return lineChart({ series, labels: weeks.map(w => monthYear(w.cutoff_date)), yMin: 0, yMax: 1, yFmt: v => pct(v), height: 190 }) +
    `<div class="legend">${presets.map(p => `<span class="key" style="--c:${PRESET_COLORS[p]}"></span>${p[0].toUpperCase() + p.slice(1)}`).join(" ")}<span class="muted">Saved weekly forecasts using the default prior definitions, default operational priors and 300 patients</span></div>`;
}

const INTERIM_PRIORS = {
  interim8: { label: "Week 8 completion", family: "beta" },
  interim16: { label: "Week 16 completion", family: "beta" },
};

function ranWith(res) {
  const s = state.scenario;
  let eff, ops;
  if (res.source === "live") {
    eff = res.resp.effective_priors.effect;
    ops = Object.fromEntries(Object.entries(res.resp.effective_priors).filter(([k]) => k !== "effect"));
  } else {
    eff = { effect_mean: s.priors.effect.mean, effect_sd: s.priors.effect.sd };
    ops = Object.fromEntries(opKeysFor(s.endpoint_id).map(k => [k, toEngine[OP_PRIORS[k].family](D.presets.operational[k])]));
  }
  const rows = [[`Treatment effect (${currentEndpoint().effect_unit})`, `Normal(${sig(eff.effect_mean)}, ${sig(eff.effect_sd)}²)`],
    ...Object.entries(ops).map(([k, p]) => {
      const meta = OP_PRIORS[k] || INTERIM_PRIORS[k];
      return meta ? [meta.label, DIST[meta.family].label(p)] : [k, JSON.stringify(p)];
    })];
  const design = res.source === "live" ? res.resp.effective_design : { target: 300, calendar_horizon_weeks: 26 };
  return `<table class="kv-table">${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="mono">${esc(v)}</td></tr>`).join("")}
    <tr><td>Design</td><td class="mono">target ${design.target}, ${design.calendar_horizon_weeks}-week limit</td></tr></table>`;
}

// x-axis labels for the power curve, in units a reader can interpret.
const EFFECT_LABEL = {
  adas_cog_11: e => `${dec(-e, 0)} pt${e === -1 ? "" : "s"}`,
  cibic_plus: e => dec(-e, 2),
  npi_x_9: e => `${Math.round((1 - Math.exp(e)) * 100)}%`,
};
const EFFECT_AXIS = {
  adas_cog_11: "True benefit of high dose over placebo (ADAS-Cog points, Week 24)",
  cibic_plus: "True benefit of high dose (shift on the CIBIC+ latent scale)",
  npi_x_9: "True benefit of high dose (% lower 1 + NPI-X score)",
};

// What the trial can detect: power across fixed true effects, with and without dropout. Prior-free.
function powerPanel(ep, s) {
  const row = at("powerCurves", cutoff());
  const c = row && row.endpoints ? row.endpoints[ep.id] : null;
  if (!c) return panel("What this trial can detect", `<p class="empty">${D.ready.powerCurves ? "Not available for this week" : "Loading…"}</p>`);
  const labels = c.effects.map(EFFECT_LABEL[ep.id]);
  const mi = c.mcid !== null ? c.effects.indexOf(c.mcid) : -1;
  const DETECT = { adas_cog_11: v => `${dec(-v, 1)} points`, cibic_plus: v => dec(-v, 2), npi_x_9: v => `${Math.round((1 - Math.exp(v)) * 100)}% lower`};
  const d = c.detectable_80, fmt = v => isNum(v) ? DETECT[ep.id](v) : "not reached";
  const lost = mi >= 0 ? Math.round(c.at_mcid.complete * 100) - Math.round(c.at_mcid.projected * 100) : null;
  const line = mi >= 0
    ? `If the drug truly improves ADAS-Cog by <b>3 points</b> (a clinically meaningful change), this trial would show it <b>${pct(c.at_mcid.projected)}</b> of the time with the dropout we now expect, versus <b>${pct(c.at_mcid.complete)}</b> if nobody dropped out. Dropout costs about <b>${lost} points</b> of power there.`
    : `The trial reaches 80% power at a benefit of <b>${fmt(d.projected)}</b> with the dropout we now expect, versus <b>${fmt(d.complete)}</b> with no dropout.`;
  const body = powerCurveChart({ labels, lines: [{ values: c.complete, color: C.accentSoft, dash: "5 4" }, { values: c.projected, color: C.accent }],
      marker: mi >= 0 ? mi : null, markerLabel: "clinically meaningful (3 pts)" }) +
    `<div class="legend"><span class="key" style="--c:${C.accent}"></span>With expected dropout (${pct(c.completion)} complete Week 24) <span class="key dashed" style="--c:${C.accentSoft}"></span>No dropout <span class="muted">${esc(EFFECT_AXIS[ep.id])}</span></div>
    <p class="note">${line} 80% power is reached at ${fmt(d.projected)} (${fmt(d.complete)} without dropout).</p>
    <p class="note muted">A fresh ${int(D.powerCurves.metadata.target)}-patient trial simulated ${int(D.powerCurves.metadata.draws_per_point)} times at each fixed true effect, using the dropout and noise learned by ${row.computed_at && row.computed_at !== row.cutoff_date ? longDate(row.computed_at) + " (curves are refreshed every four weeks)" : "this week"}. It does not use the effect prior: the success probability above is this curve averaged over the prior.${s.target !== D.powerCurves.metadata.target ? ` Your scenario uses ${int(s.target)} patients; the curve is for the default design.` : ""}</p>`;
  return panel("What this trial can detect", body, { tip: "Power: the chance the final analysis succeeds if the true effect were exactly this size. Unlike the success probability, it does not depend on what you believe about the drug." });
}

// Missing-data tipping grid (ADAS-Cog): success when imputed outcomes are made worse, by arm.
function tippingTable(g, retrieved) {
  const shade = p => `background: rgba(37, 99, 235, ${(0.08 + 0.6 * p).toFixed(2)}); color: ${p > 0.55 ? "#fff" : "inherit"}`;
  return `<table class="cmp tipping"><thead><tr><th>Placebo dropouts worse by ↓ · high-dose dropouts worse by →</th>${g.delta_high.map(d => `<th>+${d}</th>`).join("")}</tr></thead><tbody>
    ${g.delta_placebo.map((dp, i) => `<tr><td>+${dp} point${dp === 1 ? "" : "s"}${dp === 0 ? ' <span class="muted">(as assumed)</span>' : ""}</td>${g.success[i].map((p, j) => `<td class="cell${i === 0 && j === 0 ? " main" : ""}" style="${shade(p)}">${pct(p)}</td>`).join("")}</tr>`).join("")}
  </tbody></table>
  <p class="note">Each cell is the success probability when imputed (never observed) Week 24 scores are made this many ADAS-Cog points worse, by arm. The top-left cell is the main analysis (missing at random). What matters is the <i>difference</i> between arms: moving right hurts, moving down helps, and equal shifts roughly cancel.${retrieved ? ` Dropouts who came back for a final assessment scored about <b>${dec(retrieved.difference_mean, 1)} points worse</b> than missing at random predicts, pooled across arms${retrieved.difference_mean - 1.96 * (retrieved.difference_se || 0) > 0 ? "" : " (not yet distinguishable from zero at this week)"} (Status tab). Blinded data can't show which arm that came from. Most of them left because of adverse events, which points toward the right of the grid.` : ""}</p>`;
}

// How missing Week 24 scores are filled in, as two short equations with the interim path used this week.
function imputationMath(ep, r) {
  if (ep.id === "cibic_plus") return `<details class="eq-details"><summary>How missing ratings are filled in</summary>
    <p>Use the latest available Week 16 rating, or Week 8 if Week 16 is missing: improved (1–3), unchanged (4), worsened (5–7), or unavailable. Within each simulated arm and history group, draw seven category probabilities from Dirichlet(observed counts + 0.5), then draw missing ratings from those probabilities. Repeat 100 times.</p>
    <p>A history group with fewer than three observed final ratings falls back to the pooled simulated arm. No baseline CIBIC+ score is invented. The test pools P(high-dose rating &gt; placebo rating) + ½P(tie), with null 0.5, using Rubin's rules. Lower is favorable. The chart still reports the mean rating difference, a separate descriptive quantity.</p>
    <p class="note">Missing ratings must resemble observed ratings conditional on these groups. Sparse groups rely more on the prior or fallback. Imputation does not restore observed information.</p></details>`;
  if (ep.id === "npi_x_9") return `<details class="eq-details"><summary>How zero and positive scores are imputed</summary>
    <p>Fit log(1 + Week 24 score) using simulated arm, baseline and available Week 8/16 history. Draw regression parameters, find the five nearest observed predictions within the same simulated arm, and copy a randomly selected donor's actual score. Repeat 100 times.</p>
    <p>This preserves exact zeros and valid score values. The final test is baseline-adjusted ANCOVA on log(1 + score), combined with Rubin's rules: T = Ū + (1 + 1/100)B.</p>
    <p class="note">The log transform helps matching; it does not make the zero-heavy distribution normal. Donor matching cannot extrapolate beyond observed donors. Model choices were developed retrospectively; the weekly input filter still excludes future records.</p></details>`;
  const term = (math, label, tip = "") => `<span class="eq-term"><span class="eq-math">${math}</span><span class="eq-label">${label}${tip ? info(tip) : ""}</span></span>`;
  const log = ep.id === "npi_x_9";
  const Y = log ? "log(1+Y<sub>24</sub>)" : "Y<sub>24</sub>";
  const path = r.interim_path;
  const pathLine = v => {
    const x = path && path[v];
    if (!x) return "";
    return `<li>W<sub>${v}</sub> − B ≈ ${dec(x.fraction, 2)} × (Y<sub>24</sub> − B) ± ${dec(x.sd, 1)} <span class="muted">${x.source === "estimated" ? `estimated from ${int(x.n)} patients with both scores` : `default until 10 patients have both scores (${int(x.n)} so far)`}</span></li>`;
  };
  return `<details class="eq-details"><summary>How missing scores are filled in: show the maths</summary><div class="equation compact">
    <div class="eq-line">
      ${term(`${Y} = a + b<sub>L</sub>·L + b<sub>H</sub>·H + c·(B − B̄) + d<sub>8</sub>·(W<sub>8</sub> − B) + d<sub>16</sub>·(W<sub>16</sub> − B) + ε`, "1 · imputation model, fitted to patients with a Week 24 score",
        "L, H = 1 if low or high dose, else 0\nFit on patients who have Y₂₄\nW₈, W₁₆ terms used only if that visit exists (plus a 0/1 flag)\nDraw 100 versions of (a, b, c, d, σ)\nMissing Y₂₄ = prediction + Normal(0, σ²)")}
    </div>
    <div class="eq-line">
      ${term("θ̄ = mean(θ̂<sub>j</sub>),  T = Ū + (1 + 1/100)·B<sub>imp</sub>", "2 · Rubin's rules over the 100 completed datasets",
        "θ̂ⱼ: high dose − placebo in dataset j\nŪ = mean of their variances (if nothing were missing)\nB_imp = variance between the 100 θ̂ⱼ (cost of guessing)\nSuccess if θ̄ < 0 and |θ̄| / √T > t₀.₉₇₅")}
    </div>
    ${path ? `<div class="eq-note">Interim path used in the simulation this week${log ? " (raw score scale)" : ""}:<ul class="eq-list">${pathLine("8")}${pathLine("16")}</ul></div>` : ""}
  </div></details>`;
}

function missingPanel(ep, r, st) {
  const parts = [`<div class="stat-row">
      <div><b>${pct(r.completion_posterior_mean)}</b><span>Week 24 completion, updated</span></div>
      <div><b>${st.dropout ? int(st.dropout.mean) : "—"}</b><span>missing Week 24 scores at the end</span></div>
    </div>`, `<p class="note">Missing final outcomes are completed 100 plausible ways. ${ep.id === "cibic_plus" ? "CIBIC+ uses seven valid rating categories and recorded earlier ratings." : ep.id === "npi_x_9" ? "NPI-X borrows observed scores from comparable donors, preserving zeros." : "ADAS-Cog uses regression predictions from baseline and earlier visits."} Rubin's rules carry missing-data uncertainty into the final comparison.</p>`, imputationMath(ep, r)];
  const diag = st.imputation_diagnostics;
  if (diag) parts.push(`<p class="note">High dose and placebo: about <b>${int(diag.observed_comparison_patients.mean)}</b> observed final scores and <b>${int(diag.completed_comparison_rows.mean)}</b> rows after imputation. These are not equivalent amounts of observed information. Average fraction of missing information: <b>${pct(diag.fraction_missing_information.mean)}</b>.
    ${ep.id === "cibic_plus" ? `About ${int(diag.history_fallback_patients.mean)} missing ratings per trial use the arm fallback because their history group is sparse.` : ""}</p>`);
  if (st.invalid_trials) parts.push(`<p class="note">${int(st.invalid_trials)} simulated final analyses were invalid. Success is calculated among ${int(st.valid_trials)} valid analyses.</p>`);
  const sens = st.missing_data_sensitivity, oc = st.observed_case_diagnostic;
  const rv = (at("retrieved", cutoff()) || { endpoints: {} }).endpoints[ep.id];
  if (st.tipping_grid) {
    parts.push(tippingTable(st.tipping_grid, rv && isNum(rv.difference_mean) ? rv : null));
    if (oc) parts.push(`<p class="note muted">Check: ignoring dropouts and analysing only patients with a score gives ${pct(oc.success_probability.p, 1)}.</p>`);
  } else if (sens) {
    parts.push(`<table class="cmp"><thead><tr><th>What if high-dose dropouts actually did…</th><th>Success</th></tr></thead><tbody>
      <tr class="on"><td>The same as similar patients who stayed <span class="muted">(main analysis)</span></td><td>${pct(st.success_probability.p, 1)}</td></tr>
      ${Object.entries(sens).map(([key, value]) => `<tr><td>${esc(st.sensitivity_labels?.[key] || `${key.split("_")[1]} points worse than that`)}</td><td>${pct(value.p, 1)}</td></tr>`).join("")}
      ${oc ? `<tr><td class="muted">Check: ignore dropouts, use only patients with a score</td><td class="muted">${pct(oc.success_probability.p, 1)}</td></tr>` : ""}
    </tbody></table>
    <p class="note">These scenarios worsen only imputed high-dose outcomes, capped at the endpoint maximum. They explore unrecorded deterioration; the shifts are illustrative, not established clinical thresholds or recovered facts.</p>`);
  } else if (ep.id === "adas_cog_11" && state.stop === "calendar") {
    parts.push(`<p class="note">Sensitivity to missing data is reported under the enrollment-target rule.</p>`);
  }
  return parts.join("");
}

const STOP_LABEL = { target: "enrollment-target rule", calendar: "calendar-limit rule" };

// The two live charts: success rate settling as trials accumulate, and the estimates they produced.
function simulationPanels(trace, ct, running) {
  const stop = running && trace.calendar.s.length ? "calendar" : state.stop;
  const t = trace[stop], n = t.s.length, wins = t.s.filter(Boolean).length;
  const p = n ? wins / n : null, se = n ? Math.sqrt(p * (1 - p) / n) : null;
  const head = running
    ? `<div class="sim-head"><span class="spinner"></span><b>Simulating trial ${int(n)} of ${int(trace.of)}</b><span>${STOP_LABEL[stop]}${stop === "target" ? " first, then the calendar limit" : ""}</span></div>`
    : `<div class="sim-head done"><b>${int(n)} simulated trials</b><span>${STOP_LABEL[stop]}</span></div>`;
  return `${head}<div class="grid-2">
    ${panel("Success probability as trials accumulate", convergenceChart({ wins: t.s, total: trace.of }) +
      `<p class="note">${n ? `${int(wins)} of ${int(n)} trials succeeded so far: <b>${pct(p, 1)}</b> ±${(se * 100).toFixed(1)} pts. ` : ""}The band is ±2 Monte Carlo errors and narrows as more trials are simulated.</p>`,
      { tip: "Each simulated trial draws an effect from the updated distribution, simulates the rest of the trial and runs the final analysis. The line is the running share of trials that succeeded." })}
    ${panel("What each simulated trial estimated", splitHistogram({ values: t.d, flags: t.s, xFmt: ct.fmt }) +
      `<div class="legend"><span class="key" style="--c:${C.accent}"></span>Trial succeeded <span class="key" style="--c:${C.prior}"></span>Did not</div><p class="note">${esc(ct.label)}. Successes cluster where the estimate is clearly below zero.</p>`,
      { tip: "The final analysis's high dose minus placebo estimate in each simulated trial, coloured by whether that trial met the success rule." })}
  </div>`;
}

function placeholder(s, ep) {
  const cut = cutoff(), key = runKey(s, cut);
  if (isRunning(s, cut)) {
    const trace = traces.get(key);
    if (trace && (trace.target.s.length || trace.calendar.s.length)) return simulationPanels(trace, CONTRAST[ep.id] || { label: "", fmt: v => dec(v, 2) }, true);
    const secs = Math.round((Date.now() - (state.runStarted[key] || Date.now())) / 1000);
    return `<div class="run-card"><span class="spinner"></span><div><b>Preparing ${int(Math.min(s.draws, D.model.max_draws || s.draws))} simulated trials for ${esc(longDate(cut))}…</b><span>${secs}s elapsed. Updating the priors with data to this week.</span></div></div>`;
  }
  const preset = effectPresetOf(s, D.presets);
  const err = state.errors[key];
  const why = preset !== "custom" && staticLoading(s.endpoint_id) ? "Loading saved weekly forecasts…"
    : "This scenario has not been simulated for this week yet.";
  return `<div class="run-card idle"><div><b>${esc(why)}</b><span>${esc(SHORT[ep.id])} with ${int(s.draws)} simulated trials, from ${esc(longDate(cut))}.</span>
      ${err ? `<span class="err">${esc(err)}</span>` : ""}</div>
    ${isStatic() ? `<span class="muted">${esc(STATIC_NOTE)}</span>` : `<button class="primary" data-act="run">Run forecast</button>`}</div>`;
}

export function renderForecast() {
  const s = state.scenario, ep = currentEndpoint(), w = D.weekly.weeks[state.idx];
  const res = currentResult();
  const head = scenarioBar();
  if (!res || isRunning(s, cutoff())) return head + placeholder(s, ep);

  const r = res.r, st = r.stopping_scenarios[state.stop] || {};
  const tr = res.source === "live" ? traces.get(runKey(s, D.weekly.weeks[state.idx].cutoff_date)) : null;
  const trace = tr && tr.target.s.length ? tr : null;
  const pd = st.predictive_difference, ae = st.affected_subjects_forecast, rd = st.readout_dates_p10_p50_p90;
  const ct = CONTRAST[ep.id] || { unit: ep.effect_unit, label: "", fmt: v => dec(v, 2) };
  const source = res.source === "live"
    ? `Live run · ${int(res.resp.draws)} simulated trials · seed ${res.resp.seed}${info(`Model version ${res.resp.model_version}: the exploratory model with multiple imputation for missing Week 24 scores. Saved comparisons are rerun when this version or the model inputs change.`)}`
    : `Saved weekly forecast · ${int(res.meta ? res.meta.draws : null)} simulated trials · default operational priors`;
  const remaining = Math.max(0, s.target - (w.cumulative_treatment_entries || 0));
  const cw = st.completion_weeks_given_reached;

  return head + `<div class="fc-bar"><span class="source">${source}</span>
      <span class="fc-actions">${stopToggle(s)}${res.source === "static" && !isStatic() ? `<button class="ghost" data-act="run">Run live</button>` : ""}</span></div>
    <div class="kpis five">
      ${kpi(`${SHORT[ep.id]} success probability`, st.success_probability ? pct(st.success_probability.p) : "—", se(st.success_probability), "", "Simulated")}
      ${kpi("Power at the prior mean", pct(r.power.p), `if the true effect is fixed at ${sig(r.power.scenario_effect)}`, "", "Simulated")}
      ${kpi("Expected final contrast", pd ? ct.fmt(pd.mean) : "—", pd ? `${ct.unit} · 95% range ${range(pd.ci95[0], pd.ci95[1], ct.fmt)}` : "", "", "Simulated")}
      ${kpi("Readout", rd ? longDate(rd[1]) : "—", rd ? `80% range ${longDate(rd[0])} to ${longDate(rd[2])}` : "", "", "Simulated")}
      ${kpi("Patients with an AE by the end", ae ? int(ae.mean) : "—", ae ? `95% range ${range(ae.ci95[0], ae.ci95[1], int)}` : "", "", "Simulated")}
    </div>
    <p class="note">Each endpoint has its own analysis and success rule. These results describe ${esc(ep.name)} only and are not an overall trial success probability. How the effect prior is updated is shown on <button class="link" data-act="goto" data-id="assumptions">Priors vs. data</button>.</p>
    ${powerPanel(ep, s)}
    ${panel(`${SHORT[ep.id]} success probability over time`, successHistory(ep), { tip: "Share of simulated completed trials in which this endpoint's final analysis favors high dose over placebo with two-sided p < 0.05, using data available by each week." })}
    ${trace ? simulationPanels(trace, ct, false) : ""}
    <div class="grid-2">
      ${trace ? "" : panel("Final contrast across simulated trials", pd && pd.histogram ? histogram({ hist: pd.histogram, marker: 0, markerLabel: "no difference", xFmt: ct.fmt }) + `<p class="note">${esc(ct.label)}. Left of zero favors high dose.</p>` : `<p class="empty">Not available</p>`,
        { tip: "What the final analysis would estimate in each simulated trial. Early on it is wider than the effect distribution because it adds sampling noise and missing data; later, real scores that are fixed in every simulated trial anchor it." })}
      ${panel("Enrollment and readout", (remaining === 0 ? `<p class="empty">Target of ${s.target} already reached</p>` : bandChart({ band: st.enrollment_band, start: w.cumulative_treatment_entries || 0, target: s.target })) +
        `<div class="stat-row tight"><div><b>${st.prob_reach_target ? pct(st.prob_reach_target.p) : "—"}</b><span>chance of reaching ${s.target}</span></div>
          <div><b>${cw ? int(cw.p50) : "—"}</b><span>weeks to target, if reached</span></div>
          <div><b>${st.readout_weeks_from_cutoff ? int(st.readout_weeks_from_cutoff.mean) : "—"}</b><span>weeks to readout</span></div></div>`)}
    </div>
    ${panel("Completion and missing data", missingPanel(ep, r, st), { tip: "Week 24 completion is updated from patients who are past Week 26 at this cutoff. Missing scores are filled in by multiple imputation, assuming they are missing at random." })}
    <div class="grid-2">
      ${panel("Safety", `<div class="stat-row"><div><b>${int(r.safety.observed_affected)}</b><span>patients with a first AE so far <em class="kind">Observed</em></span></div>
          <div><b>${sig(r.safety.hazard_posterior_mean)}</b><span>first-AE hazard per patient-week <em class="kind">Updated</em></span></div>
          <div><b>${ae ? int(ae.mean) : "—"}</b><span>expected by the end <em class="kind">Simulated</em></span></div></div>`)}
      ${panel("Assumptions used", ranWith(res), { tip: "The exact distributions this forecast ran with, after converting guided settings to model parameters." })}
    </div>
    ${res.source === "live" && res.resp.warnings.length ? `<ul class="warnings">${res.resp.warnings.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`;
}
