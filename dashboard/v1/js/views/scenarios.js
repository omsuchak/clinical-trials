import { D, axis, option, endpointOf, scenarioSummary, scenarioKey, axisIds } from "../data.js";
import { state, paramsFor, gridFor } from "../state.js";
import { notation, PARAM_FIELDS, valid, grid } from "../dists.js";
import { esc, fmt, fmt1, fmt2, num, pct, pctSE, interval, isNum, UNAV, addDays } from "../fmt.js";
import { distPreviewSVG, densitySVG, histSVG, bandSVG, sensTable, calibChart } from "../charts.js";
import { pendingBlock, section, miniCard } from "./common.js";

const DIST_FAMILIES = ["normal", "gamma", "beta"];

function statusTag(axisId) {
  if (state.custom[axisId]) return `<span class="otag tag-custom">Custom, not simulated</span>`;
  const o = option(axisId, state.sel[axisId], state.sel);
  return o && o.engine ? `<span class="otag tag-engine">In current engine</span>` : `<span class="otag tag-proposed">Proposed, not simulated</span>`;
}

function optionButtons(a, allowCustom = true) {
  const btns = a.options.map(o => `<button class="${!state.custom[a.id] && state.sel[a.id] === o.id ? "on" : ""}" data-act="opt" data-axis="${a.id}" data-opt="${o.id}" title="${esc(o.note || "")}">${esc(o.label)}${o.engine ? "" : `<sup>p</sup>`}</button>`).join("");
  const custom = allowCustom ? `<button class="${state.custom[a.id] ? "on" : ""}" data-act="custom" data-axis="${a.id}">Custom</button>` : "";
  return `<div class="seg seg-wrap">${btns}${custom}</div>`;
}

function paramInputs(a) {
  if (!state.custom[a.id]) return "";
  const p = state.customParams[a.id] || {};
  const fields = PARAM_FIELDS[a.family] || [];
  const ok = valid(a.family, p);
  return `<div class="params">${fields.map(([k, label]) => `<label>${esc(label)} <input type="number" step="any" data-act="param" data-axis="${a.id}" data-key="${k}" value="${p[k] ?? ""}"></label>`).join("")}
    ${ok ? "" : `<span class="param-err">Invalid parameters. ${a.family === "normal" ? "SD" : "Values"} must be positive.</span>`}</div>`;
}

function summaryLine(a) {
  const p = paramsFor(a.id);
  if (!p) return "";
  const parts = [`<b>${esc(notation(a.family, p))}</b>`];
  if (DIST_FAMILIES.includes(a.family) && valid(a.family, p)) {
    const g = gridFor(a.id, p);
    if (g) parts.push(`mean ${num(g.mean, 3)}`, `SD ${num(g.sd, 3)}`, `90% prior interval ${num(g.q05, 3)} to ${num(g.q95, 3)}`);
  }
  return `<div class="dist-line">${parts.join(" · ")}</div><div class="unit-line">Unit: ${esc(a.unit)}</div>`;
}

function axisPanel(id, { cls = "", extra = "" } = {}) {
  const a = axis(id, state.sel);
  const o = option(id, state.sel[id], state.sel);
  const p = paramsFor(id);
  let preview = "";
  if (DIST_FAMILIES.includes(a.family) && p && valid(a.family, p)) {
    const refOpt = option(id, a.reference, state.sel);
    const g = gridFor(id, p);
    const ref = refOpt && (state.custom[id] || refOpt.id !== state.sel[id]) ? grid(a.family, refOpt.params, 241, [Math.min(g.x[0], gridFor(id, refOpt.params).x[0]), Math.max(g.x.at(-1), gridFor(id, refOpt.params).x.at(-1))]) : null;
    const g2 = ref ? grid(a.family, p, 241, [ref.x[0], ref.x.at(-1)]) : g;
    preview = distPreviewSVG(g2, ref, a.unit) + `<div class="chart-note">Shaded: 90% prior interval. Dotted line: mean.${ref ? ` Dashed gray: reference (${esc(refOpt.label)}).` : ""}</div>`;
  }
  return `<div class="apanel ${cls}">
    <div class="ahead"><span class="atitle">${esc(a.label)}${id === "effect" ? " prior" : ""}</span>${statusTag(id)}</div>
    <div class="aexplain">${esc(a.explain)}</div>
    ${optionButtons(a)}
    ${paramInputs(a)}
    ${summaryLine(a)}
    ${o && !state.custom[id] && o.note ? `<div class="chart-note">${esc(o.note)}</div>` : ""}
    ${preview}
    ${extra}
  </div>`;
}

function endpointPanel() {
  const ep = axis("endpoint", state.sel);
  const cur = endpointOf(state.sel);
  const d = cur.details || {};
  const btns = ep.options.map(o => `<button class="${state.sel.endpoint === o.id ? "on" : ""}" data-act="endpoint" data-opt="${o.id}">${esc(o.label)}${o.engine ? "" : ` <span class="pend-dot">pending</span>`}</button>`).join("");
  const rows = [["Measure", d.name], ["Source", d.source], ["Scale", d.scale], ["Direction", d.direction], ["Target visit", d.visit], ["Contrast", d.contrast], ["Final analysis", d.analysis]];
  return `<div class="apanel wide">
    <div class="ahead"><span class="atitle">Endpoint</span>${cur.engine ? `<span class="otag tag-engine">Implemented</span>` : `<span class="otag tag-pending">Model pending</span>`}</div>
    <div class="aexplain">${esc(ep.explain)}</div>
    <div class="seg seg-wrap">${btns}</div>
    <table class="kv">${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v || "to specify")}</td></tr>`).join("")}</table>
    ${cur.engine ? "" : `<div class="pending-inline">Pending: ${esc(cur.pending || "")}</div>`}
  </div>`;
}

function effectPanel() {
  const a = axis("effect", state.sel);
  if (!a.options.length) {
    return `<div class="apanel wide"><div class="ahead"><span class="atitle">Treatment effect prior</span><span class="otag tag-pending">Pending</span></div>
      ${pendingBlock("Effect priors are defined with the endpoint model", `Priors, units and scale for ${endpointOf(state.sel).label.toLowerCase()} will be added once the endpoint is verified. ${a.pending || ""}`, "config/scenario_catalog.json")}</div>`;
  }
  const rows = a.options.map(o => {
    const g = grid(a.family, o.params);
    const on = !state.custom.effect && state.sel.effect === o.id;
    return `<tr class="${on ? "on" : ""}"><td>${esc(o.label)}</td><td class="mono">${esc(notation(a.family, o.params))}</td><td class="num">${num(g.mean, 3)}</td><td class="num">${num(g.sd, 3)}</td><td class="num">${num(g.q05, 3)} to ${num(g.q95, 3)}</td><td class="num">${pct(cdfBelow0(a.family, o.params), 0)}</td><td>${esc(o.note)}</td></tr>`;
  });
  if (state.custom.effect && valid(a.family, state.customParams.effect || {})) {
    const p = state.customParams.effect, g = grid(a.family, p);
    rows.push(`<tr class="on"><td>Custom</td><td class="mono">${esc(notation(a.family, p))}</td><td class="num">${num(g.mean, 3)}</td><td class="num">${num(g.sd, 3)}</td><td class="num">${num(g.q05, 3)} to ${num(g.q95, 3)}</td><td class="num">${pct(cdfBelow0(a.family, p), 0)}</td><td>Entered by analyst; not simulated</td></tr>`);
  }
  return axisPanel("effect", { cls: "wide effect", extra: `
    <table class="prior-table"><thead><tr><th>Prior</th><th>Distribution</th><th class="num">Mean</th><th class="num">SD</th><th class="num">90% interval</th><th class="num">P(benefit)</th><th>Interpretation</th></tr></thead><tbody>${rows.join("")}</tbody></table>
    <div class="chart-note">Unit: ${esc(a.unit)}. P(benefit) is the prior probability that the true effect is below 0. Priors can overlap and include harm. They are illustrative and need independent clinical justification.</div>` });
}

function cdfBelow0(family, p) {
  if (family !== "normal" || !valid(family, p)) return null;
  const z = (0 - p.mean) / p.sd;
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp(-z * z / 2);
  const tail = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - tail : tail;
}

function presetBar() {
  const btns = D.catalog.presets.map(p => `<button class="${state.preset === p.id ? "on" : ""}" data-act="preset" data-opt="${p.id}" title="${esc(p.description)}">${esc(p.label)}</button>`).join("");
  const cur = D.catalog.presets.find(p => p.id === state.preset);
  return `<div class="preset-bar">
    <span class="lbl">Preset</span><div class="seg seg-wrap">${btns}<button class="${state.preset === "custom" ? "on" : ""}" disabled>Custom combination</button></div>
    <button class="ghost" data-act="reset">Reset to engine reference</button>
    <button class="ghost" data-act="copy">Copy scenario request</button>
    <div class="chart-note">${esc(cur ? cur.description + "." : "Selections differ from every preset.")} <sup>p</sup> marks proposed options that have not been simulated. Catalog ${esc(D.catalog.version)}.</div>
  </div>`;
}

export function scenarioRequest() {
  const sel = state.sel;
  return {
    cutoff_date: D.weekly.weeks[state.idx].cutoff_date,
    scenario_key: scenarioKey(sel, axisIds()),
    selections: Object.fromEntries(axisIds().map(id => {
      const a = axis(id, sel);
      return [id, { option: state.custom[id] ? "custom" : sel[id], family: a.family, unit: a.unit || null, params: id === "endpoint" ? null : (paramsFor(id) || null) }];
    })),
    catalog_version: D.catalog.version,
  };
}

function resultCards(s) {
  const pd = s.predictive_difference, tt = s.time_to_target_weeks, rd = s.readout;
  return `<div class="cards">
    ${miniCard("Predictive success", pctSE(s.success), "± Monte Carlo SE, percentage points")}
    ${miniCard("Final estimate", pd ? fmt2(pd.mean) : UNAV, pd ? `95% predictive ${interval(pd.ci95, fmt1)} points` : "")}
    ${miniCard("Reach target", pctSE(s.prob_reach_target), "within the calendar limit")}
    ${miniCard("Weeks to target", tt ? fmt(tt.p50) : UNAV, tt ? `10th–90th ${fmt(tt.p10)}–${fmt(tt.p90)}, if reached` : (s.complete ? "" : "needs full export"))}
    ${miniCard("Missing Week 24", s.missing_week24 ? fmt1(s.missing_week24.mean) : UNAV, s.missing_week24 ? `95% predictive ${interval(s.missing_week24.ci95, fmt)}` : "")}
    ${miniCard("Patients with an AE", s.affected_subjects ? fmt1(s.affected_subjects.mean) : UNAV, s.affected_subjects ? `95% predictive ${interval(s.affected_subjects.ci95, fmt)}` : "")}
    ${miniCard("Readout date", rd && rd.date_p50 ? rd.date_p50 : "pending", rd && rd.date_p50 ? `10th–90th ${rd.date_p10}–${rd.date_p90}` : "not in current export")}
  </div>`;
}

function compareTable() {
  const a = axis("effect", state.sel);
  const c = D.weekly.weeks[state.idx].cutoff_date;
  const rows = (a.options.length ? a.options.map(o => ({ label: o.label, sel: { ...state.sel, effect: o.id }, custom: { ...state.custom, effect: false }, on: !state.custom.effect && state.sel.effect === o.id })) : [{ label: "Pending endpoint", sel: state.sel, custom: state.custom, on: true }]);
  if (state.custom.effect) rows.push({ label: "Custom", sel: state.sel, custom: state.custom, on: true });
  const cell = (r, f) => r.state === "ok" ? f(r.summary) : `<span class="pend">${r.state === "loading" ? "loading" : "pending"}</span>`;
  return `<table class="cmp"><thead><tr><th>Effect prior</th><th class="num">Predictive success</th><th class="num">Final estimate, 95% predictive</th><th class="num">Reach target</th><th class="num">Readout date</th><th class="num">Missing Week 24</th><th class="num">Patients with AE</th></tr></thead><tbody>` +
    rows.map(r => {
      const res = scenarioSummary(c, r.sel, r.custom);
      return `<tr class="${r.on ? "on" : ""}" title="${esc(res.reason || "")}"><td>${esc(r.label)}</td>
        <td class="num">${cell(res, s => pctSE(s.success))}</td>
        <td class="num">${cell(res, s => s.predictive_difference ? interval(s.predictive_difference.ci95, fmt1) : UNAV)}</td>
        <td class="num">${cell(res, s => pctSE(s.prob_reach_target))}</td>
        <td class="num">${cell(res, s => s.readout && s.readout.date_p50 ? s.readout.date_p50 : `<span class="pend">pending</span>`)}</td>
        <td class="num">${cell(res, s => s.missing_week24 ? fmt1(s.missing_week24.mean) : UNAV)}</td>
        <td class="num">${cell(res, s => s.affected_subjects ? fmt1(s.affected_subjects.mean) : UNAV)}</td></tr>`;
    }).join("") + `</tbody></table>
    <div class="chart-note">Other assumptions are held at the current selections. Hover a pending row for the reason. Scenarios are alternatives with no probability weights.</div>`;
}

function results() {
  const w = D.weekly.weeks[state.idx];
  const r = scenarioSummary(w.cutoff_date, state.sel, state.custom);
  const head = `<h3>Forecast for the selected assumptions</h3>`;
  if (r.state !== "ok") {
    return head + pendingBlock(r.state === "loading" ? "Loading" : "Forecast pending for this combination", r.reason, r.state === "loading" ? "" : "derived/dashboard/scenario_forecasts.json") +
      `<h3>Comparison across effect priors</h3>${compareTable()}`;
  }
  const s = r.summary;
  const pdHist = s.predictive_difference && s.predictive_difference.histogram;
  const policy = option("policy", state.sel.policy, state.sel);
  return head + `<div class="source-line">Source: <code>${esc(s.source)}</code>${s.complete === false ? " (detailed fields load with the full export)" : ""}. Exploratory complete-case analysis.</div>
    ${resultCards(s)}
    <h3>Comparison across effect priors</h3>${compareTable()}
    ${section("s-effect", "Treatment effect: prior vs updated", densitySVG(s.effect_prior, s.effect_updated) +
      `<div class="chart-note">Prior mean ${fmt2(s.effect_prior && s.effect_prior.mean)} (SD ${fmt2(s.effect_prior && s.effect_prior.sd)}) → updated ${fmt2(s.effect_updated && s.effect_updated.mean)} (SD ${fmt2(s.effect_updated && s.effect_updated.sd)}). Parameter uncertainty about the true effect.</div>`, "Credible distributions")}
    ${section("s-final", "Final estimated effect across simulated trials", `<div class="hist">${histSVG(pdHist, "#5b8def", { marker: 0, markerLabel: "0" })}</div><div class="chart-note">Variation in the final ANCOVA estimate from finite samples, missing scores and individual variation. Differs from the credible distribution above.</div>`, "Predictive distribution")}
    ${section("s-enroll", "Enrollment forecast", bandSVG(s.enrollment_band, w.cumulative_treatment_entries || 0, policy && policy.params ? policy.params.target : 300), policy ? policy.label : "")}
    ${section("s-check", "Predictive check", predictiveCheck(s.predictive_check), "Observed vs replicated pooled change")}`;
}

function predictiveCheck(pc) {
  if (!pc || !pc.n) return `<div class="chart-note">Insufficient observed Week 24 pairs at this cutoff.</div>`;
  return `<div class="chart-note">Observed pooled Week 24 change: mean ${fmt2(pc.observed_mean)} (n = ${fmt(pc.n)}).${pc.replicated_mean ? ` Replicated mean ${fmt2(pc.replicated_mean.mean)}, 95% ${interval(pc.replicated_mean.ci95, fmt2)}. Red line: observed.` : ""} Agreement on a pooled mean says little about the treatment contrast.</div>` +
    (pc.replicated_mean && pc.replicated_mean.histogram ? `<div class="hist">${histSVG(pc.replicated_mean.histogram, "#7c9fd8", { marker: pc.observed_mean, markerLabel: "observed" })}</div>` : "");
}

export function renderScenarios() {
  const w = D.weekly.weeks[state.idx];
  const ep = endpointOf(state.sel);
  return `<div class="view">
    <div class="view-head"><h2>Scenario explorer</h2><span class="view-sub">Week of ${esc(w.cutoff_date)} · each group is adjustable on its own</span></div>
    ${presetBar()}
    <h3 class="group-h">1. Endpoint and treatment effect</h3>
    <div class="agrid one">${endpointPanel()}${effectPanel()}</div>
    <h3 class="group-h">2. Recruitment</h3>
    <div class="agrid">${axisPanel("pace")}</div>
    <h3 class="group-h">3. Safety</h3>
    <div class="agrid">${axisPanel("safety")}</div>
    <h3 class="group-h">4. Missingness and outcome variability</h3>
    <div class="agrid">${axisPanel("completion")}${axisPanel("missing")}${axisPanel("residual_sd")}</div>
    <h3 class="group-h">5. Stopping policy</h3>
    <div class="agrid">${axisPanel("policy")}</div>
    <div class="fixed-note">${section("s-fixed", "Fixed structural assumptions", `<table class="kv">${D.catalog.fixed.map(f => `<tr><td>${esc(f.label)}</td><td>${esc(f.value)}</td><td class="muted">${esc(f.source)}</td></tr>`).join("")}</table>`, "Not adjustable in this release")}</div>
    <div class="results">${results()}</div>
    ${ep && ep.engine ? `<h3>Model checks (${esc(ep.label)})</h3>
      ${section("s-power", "Fixed-effect power by true effect and dropout", sensTable(D.sensitivity), "Power, not predictive success")}
      ${section("s-cal", "Calibration of the grid inference", calibChart(D.calibration), "Simulation-based check")}` : ""}
  </div>`;
}
