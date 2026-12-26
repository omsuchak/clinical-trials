import { D, axis, option, endpointOf, policyComparison, axisIds } from "../data.js";
import { state, paramsFor } from "../state.js";
import { notation } from "../dists.js";
import { esc, fmt, fmt1, pct, pctSE, interval, signed, isNum, UNAV } from "../fmt.js";
import { probBars, histSVG } from "../charts.js";
import { pendingBlock, section } from "./common.js";

const POLICIES = ["target_300", "expand_350", "expand_400"];
const CATS = [["shorter", "More than 4 weeks earlier"], ["on_time", "Within 4 weeks"], ["longer", "More than 4 weeks later"], ["never_reached", "Target never reached"]];

const pend = (r, label = "pending") => `<span class="pend" title="${esc(r && r.reason || "")}">${r && r.state === "loading" ? "loading" : label}</span>`;

function deltaText(ref, cur, get, f, unit = "") {
  if (!ref || !cur || ref.state !== "ok" || cur.state !== "ok") return "";
  const a = get(ref.summary), b = get(cur.summary);
  return isNum(a) && isNum(b) ? `<div class="delta">${signed(b - a, f)}${unit} vs 300</div>` : "";
}

export function renderDecision() {
  const w = D.weekly.weeks[state.idx];
  const cmp = policyComparison(w.cutoff_date, state.sel, state.custom, POLICIES);
  const R = cmp.results, ref = R[cmp.reference] || R.target_300;
  const cum = w.cumulative_treatment_entries || 0;
  const ep = endpointOf(state.sel);
  const eff = axis("effect", state.sel);
  const meta = cmp.meta || {};
  const limits = meta.calendar_limit_weeks || {};

  const assumptions = axisIds().filter(id => id !== "policy").map(id => {
    const a = axis(id, state.sel);
    const o = option(id, state.sel[id], state.sel);
    const label = state.custom[id] ? "Custom" : (o ? o.label : "pending");
    const p = id === "endpoint" ? null : paramsFor(id);
    return `<span class="assume"><b>${esc(a.label)}:</b> ${esc(label)}${p ? ` <span class="muted">${esc(notation(a.family, p))}</span>` : ""}</span>`;
  }).join("");

  const effBtns = eff.options.length ? `<div class="seg">${eff.options.map(o => `<button class="${!state.custom.effect && state.sel.effect === o.id ? "on" : ""}" data-act="opt" data-axis="effect" data-opt="${o.id}">${esc(o.label)}</button>`).join("")}</div>` : `<span class="pend">effect priors pending for ${esc(ep.label)}</span>`;

  const head = POLICIES.map(pid => {
    const o = option("policy", pid, state.sel);
    const lim = limits[pid] ?? (o && o.params.horizon_weeks);
    return `<th class="num">${esc(o ? o.params.target : pid)} entries<div class="th-sub">${lim ? `or ${lim} weeks` : "calendar limit TBD"}${pid === cmp.reference ? " · reference" : ""}</div></th>`;
  }).join("");

  const row = (label, f, delta, note = "") => `<tr><td>${esc(label)}${note ? `<div class="th-sub">${esc(note)}</div>` : ""}</td>${POLICIES.map(pid => {
    const r = R[pid];
    return `<td class="num">${r.state === "ok" ? f(r.summary, pid) : pend(r)}${delta && pid !== cmp.reference ? delta(r) : ""}</td>`;
  }).join("")}</tr>`;

  const width = s => s.predictive_difference && Array.isArray(s.predictive_difference.ci95) ? s.predictive_difference.ci95[1] - s.predictive_difference.ci95[0] : null;
  const exportDelta = (pid, key, f, unit) => {
    const d = cmp.deltas[pid] && cmp.deltas[pid][key];
    return d && isNum(d.mean) ? `<div class="delta">${signed(d.mean, f)}${unit} vs 300${Array.isArray(d.ci95) ? ` (95% ${interval(d.ci95, f)})` : ""}</div>` : null;
  };
  const dl = (key, get, f, unit) => r => {
    const pid = POLICIES.find(p => R[p] === r);
    return exportDelta(pid, key, f, unit) ?? deltaText(ref, r, get, f, unit);
  };
  const ppf = v => (v * 100).toFixed(1);

  const table = `<table class="cmp decision"><thead><tr><th>Measure</th>${head}</tr></thead><tbody>
    ${row("Predictive success", s => pctSE(s.success), dl("success_gain", s => s.success && s.success.p, ppf, " pp"), "± Monte Carlo SE")}
    ${row("Precision of final estimate", s => isNum(width(s)) ? `${fmt1(width(s))} points` : UNAV, dl("precision_gain", width, fmt1, " points"), "Width of 95% predictive interval; narrower is more precise")}
    ${row("Reach target within limit", s => pctSE(s.prob_reach_target), dl("reach_gain", s => s.prob_reach_target && s.prob_reach_target.p, ppf, " pp"))}
    <tr><td>Additional entries needed<div class="th-sub">Target minus ${fmt(cum)} entered by the cutoff</div></td>${POLICIES.map(pid => `<td class="num">${fmt(Math.max(0, option("policy", pid, state.sel).params.target - cum))}</td>`).join("")}</tr>
    ${row("Weeks to target", s => s.time_to_target_weeks ? `${fmt(s.time_to_target_weeks.p50)} <span class="muted">(${fmt(s.time_to_target_weeks.p10)}–${fmt(s.time_to_target_weeks.p90)})</span>` : UNAV, null, "Median and 10th–90th, conditional on reaching target")}
    ${row("Patients with an AE", s => s.affected_subjects ? fmt1(s.affected_subjects.mean) : UNAV, dl("extra_affected", s => s.affected_subjects && s.affected_subjects.mean, fmt1, ""), "Mean predicted; pooled, not causal")}
    ${row("Missing Week 24 scores", s => s.missing_week24 ? fmt1(s.missing_week24.mean) : UNAV, dl("extra_missing", s => s.missing_week24 && s.missing_week24.mean, fmt1, ""), "Mean predicted")}
    ${row("Readout date", s => s.readout && s.readout.date_p50 ? `${s.readout.date_p50}<div class="th-sub">${s.readout.date_p10} to ${s.readout.date_p90}</div>` : `<span class="pend">pending</span>`, dl("readout_delay_weeks", () => null, fmt1, " weeks"), "Median and 10th–90th")}
    ${CATS.map(([k, label]) => row(`Readout: ${label.toLowerCase()}`, s => s.readout && s.readout.categories && s.readout.categories[k] ? pctSE(s.readout.categories[k]) : `<span class="pend">pending</span>`, null)).join("")}
  </tbody></table>
  <div class="chart-note">Differences without an interval are differences of point estimates. Intervals for gains need shared simulation draws and come from <code>policy_comparison.json</code>. Readout categories compare with a fixed reference date${meta.reference_readout_date ? ` (${esc(meta.reference_readout_date)})` : " that the export will specify"}.</div>`;

  const bars = probBars(POLICIES.map((pid, i) => {
    const r = R[pid];
    return { label: `${option("policy", pid, state.sel).params.target} entries`, p: r.state === "ok" && r.summary.success ? r.summary.success.p : null, se: r.state === "ok" && r.summary.success ? r.summary.success.mc_se : null, color: ["#2563eb", "#5b8def", "#9db8e8"][i] };
  }));

  const gains = POLICIES.filter(p => p !== cmp.reference).map(pid => {
    const d = cmp.deltas[pid] && cmp.deltas[pid].success_gain;
    const t = option("policy", pid, state.sel).params.target;
    return d && d.histogram
      ? `<div><h4>${t} vs 300: change in final-analysis success</h4><div class="hist">${histSVG(d.histogram, "#5b8def", { marker: 0, markerLabel: "0" })}</div></div>`
      : `<div><h4>${t} vs 300</h4>${pendingBlock("Incremental gain distribution pending", "Needs the expansion policy simulated on the same draws as the reference.", "derived/dashboard/policy_comparison.json")}</div>`;
  }).join("");

  const anyPending = POLICIES.some(p => R[p].state !== "ok");
  return `<div class="view">
    <div class="view-head"><h2>Decision comparison</h2><span class="view-sub">Week of ${esc(w.cutoff_date)} · enrollment targets 300, 350 and 400</span></div>
    <div class="assumptions">
      <div class="assume-head"><span class="lbl">Common assumptions</span>${effBtns}<button class="ghost" data-act="goto" data-opt="scen">Edit in Scenario explorer</button></div>
      <div class="assume-list">${assumptions}</div>
    </div>
    ${anyPending ? `<div class="pending-inline">${POLICIES.filter(p => R[p].state !== "ok").map(p => `${esc(option("policy", p, state.sel).label)}: ${esc(R[p].reason || "pending")}`).join("<br>")}</div>` : ""}
    <h3>Predictive success by target</h3>${bars}
    <div class="chart-note">Bars: predictive success. Whiskers: ±2 Monte Carlo SE. Dashed: not yet simulated.</div>
    <h3>Comparison table</h3>${table}
    ${section("d-gain", "Distribution of incremental gains", `<div class="two-col">${gains}</div>`, "Shared-draw differences")}
    <div class="note">This comparison is exploratory and covers fixed policies only. A real change in sample size needs a protocol amendment, governance and an analysis procedure whose false-positive rate and power have been simulated under null and alternative scenarios (FDA adaptive designs guidance). Estimates are conditional on the common assumptions above.</div>
  </div>`;
}
