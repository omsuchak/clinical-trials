import { D, weekOf, referenceSelection } from "../data.js";
import { state } from "../state.js";
import { esc, fmt, fmt0, fmt1, fmt2, num, pct, pctSE, interval, isNum, UNAV } from "../fmt.js";
import { sparkline, bandSVG, histSVG } from "../charts.js";
import { chip, srcTag, section } from "./common.js";

const DISCONTINUATION = ["ADVERSE EVENT", "WITHDRAWAL BY SUBJECT", "DEATH", "LOST TO FOLLOW-UP", "PHYSICIAN DECISION", "PROTOCOL DEVIATION", "LACK OF EFFICACY", "STUDY TERMINATED BY SPONSOR"];

// Reference forecast used by health cards: the engine reference effect prior and stopping policy.
function refFull(cutoff) {
  const w = weekOf("full", cutoff);
  return w && w.scenarios ? w.scenarios[referenceSelection().effect] : null;
}
function refAnalytics(cutoff) {
  const w = weekOf("analytics", cutoff);
  return w && w.scenarios ? w.scenarios[referenceSelection().effect] : null;
}
const series = (weeks, idx, fn) => weeks.slice(0, idx + 1).map(w => { const v = fn(w); return isNum(v) ? v : null; });

function dims(weeks, idx) {
  const w = weeks[idx], c = w.cutoff_date;
  const f = refFull(c), a = refAnalytics(c);
  const fullLoading = D.status.full === "loading";
  const lazy = v => (v === undefined || v === null) && fullLoading ? "loading…" : v;
  const tgt = f && f.stopping_scenarios ? f.stopping_scenarios.target : null;
  const target = w.assumed_planned_target || 300;
  const cum = w.cumulative_treatment_entries;
  const pace8 = idx >= 8 ? (cum - weeks[idx - 8].cumulative_treatment_entries) / 8 : null;
  const out = [];

  out.push({
    id: "recruitment", title: "Recruitment", question: "Are we recruiting as expected?",
    headline: [fmt(cum), `/ ${target} treatment entries`],
    spark: sparkline(series(weeks, idx, x => x.cumulative_treatment_entries), { refLine: target }),
    rows: [
      ["Observed pace, last 8 weeks", isNum(pace8) ? `${fmt1(pace8)} entries/week` : "needs 8 weeks", "observed"],
      ["Screening pending", fmt(w.screening_pending), "observed"],
      ["Model entry rate", lazy(f && isNum(f.arrival_rate_posterior_mean) ? `${fmt2(f.arrival_rate_posterior_mean)} /week (posterior mean)` : null) ?? UNAV, "model"],
      ["Reach 300 within 104 weeks", lazy(tgt ? pctSE(tgt.prob_reach_target) : null) ?? UNAV, "model"],
      ["Weeks to target, if reached", lazy(tgt && tgt.completion_weeks_given_reached ? `${fmt(tgt.completion_weeks_given_reached.p50)} (10th–90th ${fmt(tgt.completion_weeks_given_reached.p10)}–${fmt(tgt.completion_weeks_given_reached.p90)})` : null) ?? UNAV, "model"],
      ["Reference predictive band", "pending", "pending"],
      ["Readout date", "pending", "pending"],
    ],
    reason: "Status needs a fixed reference predictive band to compare observed entries against (flag below its 10th percentile).",
    status: "pending",
  });

  const pairs = a ? a.observed_week24_pairs : null, mature = f ? f.mature_subjects : null;
  const disc = w.disposition_counts || {};
  const discText = DISCONTINUATION.filter(k => disc[k]).map(k => `${k.toLowerCase()} ${disc[k]}`).join(" · ");
  out.push({
    id: "retention", title: "Retention", question: "Are we retaining patients?",
    headline: isNum(pairs) && isNum(mature) && mature > 0 ? [pct(Math.min(pairs / mature, 1), 0), "approx. Week 24 completion among mature patients"] : [mature === 0 ? "—" : (fullLoading ? "…" : UNAV), "Week 24 completion among mature patients"],
    spark: sparkline(series(weeks, idx, x => { const s = refFull(x.cutoff_date); return s ? s.completion_posterior_mean : null; }), { refLine: 0.6 }),
    rows: [
      ["Week 24 scores ÷ patients ≥182 days past entry", isNum(pairs) && isNum(mature) ? `${fmt(pairs)} / ${fmt(mature)}` : (fullLoading ? "loading…" : UNAV), "observed"],
      ["Model completion probability", lazy(f ? pct(f.completion_posterior_mean) : null) ?? UNAV, "model"],
      ["Reference", "Beta(3, 2) prior, mean 60%", "assumption"],
      ["Discontinuation events (can overlap)", discText || "none recorded", "observed"],
      ["Rule: P(completion < 50%) > 90%", "pending", "pending"],
    ],
    reason: mature === 0 ? "No patient is past the 182-day maturity point yet." : "The ratio is approximate because the numerator can include patients reporting before 182 days. An exact maturity-matched rate and status come from the health export.",
    status: mature === 0 ? "insufficient" : "pending",
  });

  const adasN = (w.adas_totals_by_visit || []).reduce((s, r) => s + (r.n || 0), 0);
  out.push({
    id: "data_quality", title: "Data quality", question: "Is data collection working?",
    headline: ["pending", "received ÷ due assessments"],
    spark: sparkline(series(weeks, idx, x => x.visits_received_rows)),
    rows: [
      ["Visit records received", fmt(w.visits_received_rows), "observed"],
      ["ADAS-Cog totals received", fmt(adasN), "observed"],
      ["Assessments due past reporting allowance", "pending", "pending"],
      ["Assumed reporting lag", `follow-up ${D.weekly.metadata.followup_lag_days} d, AE ${D.weekly.metadata.ae_lag_days} d`, "assumption"],
      ["Completeness threshold", "80% (proposed)", "assumption"],
    ],
    reason: "Completeness needs visits due as a denominator. No verified data-entry timestamps exist, so delays rely on the assumed lags.",
    status: "pending",
  });

  const s = f ? f.safety : null;
  out.push({
    id: "safety", title: "Safety", question: "Is safety concerning?",
    headline: s ? [fmt(s.observed_affected), "patients with a first recorded AE after entry"] : [fullLoading ? "…" : UNAV, "patients with a first recorded AE after entry"],
    spark: sparkline(series(weeks, idx, x => { const r = refFull(x.cutoff_date); return r && r.safety ? r.safety.hazard_posterior_mean : null; }), { refLine: 2 / 180 }),
    rows: [
      ["Time at risk", s ? `${fmt0(s.person_weeks)} person-weeks` : (fullLoading ? "loading…" : UNAV), "observed"],
      ["First-AE hazard", s ? `${num(s.hazard_posterior_mean, 3)} per person-week (posterior mean)` : (fullLoading ? "loading…" : UNAV), "model"],
      ["Reference prior", `Gamma(2, 180), mean ${num(2 / 180, 2)} per person-week`, "assumption"],
      ["AE records / subjects (incl. screening)", `${fmt(w.ae_observed_rows)} / ${fmt(w.ae_subjects)}`, "observed"],
      ["Serious AE records", fmt(w.ae_serious_rows), "observed"],
      ["Safety rule", "pending clinical review", "pending"],
    ],
    reason: "Pooled across arms and not a measure of treatment causality. Thresholds need clinical review and a prespecified escalation rule.",
    status: "pending",
  });

  const pc = a ? a.predictive_check : null;
  const fpc = f ? f.posterior_predictive_check : null;
  out.push({
    id: "information", title: "Statistical information", question: "How much information do we have?",
    headline: [fmt(pairs), "baseline and Week 24 pairs"],
    spark: sparkline(series(weeks, idx, x => { const r = refAnalytics(x.cutoff_date); return r ? r.observed_week24_pairs : null; })),
    rows: [
      ["Pooled SD of Week 24 change", pc && isNum(pc.observed_sd) ? `${fmt2(pc.observed_sd)} points` : "no pairs yet", "observed"],
      ["Assumed within-arm residual SD", "6 points", "assumption"],
      ["Neutral effect SD, prior → updated", a ? `${fmt2(a.effect_prior_sd)} → ${fmt2(a.effect_updated_sd)} points` : UNAV, "model"],
      ["Predictive check, observed vs replicated mean", fpc && fpc.replicated_mean ? `${fmt2(fpc.observed_mean)} vs ${fmt2(fpc.replicated_mean.mean)} (95% ${interval(fpc.replicated_mean.ci95, fmt2)})` : (pc && pc.n ? `observed ${fmt2(pc.observed_mean)}` : "insufficient data"), "model"],
      ["Variability rule", "pending", "pending"],
    ],
    reason: "Pooled SD mixes all three arms, so it should be at least the within-arm residual SD. Effect uncertainty shrinks slowly because the blind limits what pooled data reveal.",
    status: !pairs ? "insufficient" : "pending",
  });

  const sw = weekOf("analytics", c);
  const pri = ["skeptical", "neutral", "optimistic"];
  const ps = pri.map(p => sw && sw.scenarios && sw.scenarios[p] ? sw.scenarios[p].success_target : null);
  const valid = ps.filter(x => x && isNum(x.p)).map(x => x.p);
  out.push({
    id: "efficacy", title: "Efficacy outlook", question: "What is the efficacy outlook?",
    headline: valid.length ? [`${pct(Math.min(...valid), 0)}–${pct(Math.max(...valid), 0)}`, "predictive success across effect priors (ADAS-Cog)"] : [UNAV, "predictive success across effect priors"],
    spark: sparkline(pri.map((p, i) => ({ values: series(weeks, idx, x => { const r = weekOf("analytics", x.cutoff_date); return r && r.scenarios ? r.scenarios[p].success_target.p : null; }), color: ["#8a97a5", "#2563eb", "#16a34a"][i] }))),
    rows: [
      ...pri.map((p, i) => [`${p[0].toUpperCase() + p.slice(1)} prior`, pctSE(ps[i]), "model"]),
      ["Fixed-effect power, neutral (−1 point)", sw && sw.scenarios ? pctSE(sw.scenarios.neutral.power) : UNAV, "model"],
      ["Analysis", "complete case; multiple imputation pending", "assumption"],
    ],
    reason: "Conditional on each effect prior, with no efficacy status by design. Sparkline: skeptical gray, neutral blue, optimistic green. Values are ± Monte Carlo SE in percentage points.",
    status: "conditional",
  });

  // Health export, when present, supplies statuses, references, uncertainty and reasons.
  const hw = weekOf("health", c);
  if (hw && hw.dimensions) for (const d of out) {
    const h = hw.dimensions[d.id];
    if (!h) continue;
    if (h.status) d.status = h.status;
    if (h.reason) d.reason = h.reason;
    if (h.headline && h.headline.value !== undefined) d.headline = [String(h.headline.value), h.headline.label || d.headline[1]];
    d.rows = d.rows.filter(r => r[2] !== "pending");
    if (isNum(h.numerator) && isNum(h.denominator)) d.rows.push(["Numerator / denominator", `${fmt(h.numerator)} / ${fmt(h.denominator)}`, h.source || "export"]);
    if (h.reference) d.rows.push(["Reference", `${h.reference.label || ""} ${h.reference.value ?? ""}`.trim(), "export"]);
    if (h.uncertainty && Array.isArray(h.uncertainty.interval)) d.rows.push([`${h.uncertainty.level ? Math.round(h.uncertainty.level * 100) + "% " : ""}${h.uncertainty.type || "interval"}`, interval(h.uncertainty.interval, v => num(v, 3)), "export"]);
    if (h.rule_id) d.rows.push(["Rule", h.rule_id, "export"]);
  }
  return out;
}

function healthCard(d) {
  return `<div class="hcard">
    <div class="hhead"><span class="htitle">${esc(d.title)}</span>${chip(d.status, d.reason)}</div>
    <div class="hq">${esc(d.question)}</div>
    <div class="hvalue">${esc(d.headline[0])} <span class="unit">${esc(d.headline[1])}</span></div>
    <div class="hspark">${d.spark}</div>
    <table class="hrows">${d.rows.map(([k, v, src]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td><td>${srcTag(src)}</td></tr>`).join("")}</table>
    <div class="hreason">${esc(d.reason)}</div>
  </div>`;
}

export function renderHealth() {
  const weeks = D.weekly.weeks, idx = state.idx, w = weeks[idx];
  const ds = dims(weeks, idx);
  const count = s => ds.filter(d => d.status === s).length;
  const health = D.status.health === "loaded";
  const f = refFull(w.cutoff_date);
  const aRef = refAnalytics(w.cutoff_date);

  const details = [
    section("h-recruit", "Reference enrollment forecast", f ? bandSVG(f.stopping_scenarios.target.enrollment_band, w.cumulative_treatment_entries || 0, 300) : `<div class="chart-note">${D.status.full === "loading" ? "Loading forecast export…" : UNAV}</div>`, "Neutral prior, 300 or 104 weeks"),
    section("h-safety", "Forecast patients with a first AE", `<div class="chart-note">Mean ${aRef && aRef.affected_subjects ? fmt1(aRef.affected_subjects.mean) : UNAV}, 95% predictive interval ${aRef && aRef.affected_subjects ? interval(aRef.affected_subjects.ci95, fmt0) : UNAV}. Pooled first-AE hazard; not treatment-emergent incidence.</div>
      <div class="hist">${histSVG(aRef && aRef.affected_subjects && aRef.affected_subjects.histogram, "#8a97a5")}</div>`, "Neutral prior, 300 or 104 weeks"),
  ].join("");

  return `<div class="view">
    <div class="view-head"><h2>Trial health</h2><span class="view-sub">Week of ${esc(w.cutoff_date)} · reference scenario: engine reference</span></div>
    <div class="signal-strip">
      <span>${count("flag")} flagged</span><span>${count("review")} for review</span><span>${count("ok")} on track</span>
      <span>${count("pending")} status pending</span><span>${count("insufficient")} insufficient data</span>
      <span class="muted">${health ? "Statuses from health_weekly.json" : "Statuses pending: health_weekly.json not yet exported. Values below come from existing exports."}</span>
    </div>
    <div class="hgrid">${ds.map(healthCard).join("")}</div>
    <div class="legend">${srcTag("observed")} records available by the cutoff ${srcTag("model")} forecast engine output ${srcTag("assumption")} configured value ${srcTag("pending")} not yet exported</div>
    <h3>Forecast details</h3>${details}
    <div class="chart-note">Observed recruitment, visits, baseline, ADAS-Cog and disposition detail are in the <a href="#" data-act="goto" data-opt="ops">Operations</a> and <a href="#" data-act="goto" data-opt="pat">Patients</a> tabs.</div>
  </div>`;
}
