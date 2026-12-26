import { D } from "../data.js";
import { state } from "../state.js";
import { esc, fmt, fmt1 } from "../fmt.js";
import { recruitmentChart, arrivalsChart, countBars, adasChart, adasTable } from "../charts.js";
import { miniCard } from "./common.js";

export function renderOps() {
  const weeks = D.weekly.weeks, idx = state.idx, w = weeks[idx];
  return `<div class="view"><div class="view-head"><h2>Operations</h2><span class="view-sub">Week of ${esc(w.cutoff_date)} · observed, pooled</span></div>
    <div class="cards">
      ${miniCard("Screened (cum.)", fmt(w.cumulative_screened), `+${fmt(w.new_screened)} this week`)}
      ${miniCard("Screen failures (cum.)", fmt(w.cumulative_screen_failures), `+${fmt(w.new_screen_failures)} this week`)}
      ${miniCard("Treatment entries (cum.)", fmt(w.cumulative_treatment_entries), `+${fmt(w.new_treatment_entries)} this week`)}
      ${miniCard("Screening pending", fmt(w.screening_pending), "screened, no known outcome yet")}
      ${miniCard("Sites seen to date", fmt(w.sites_seen_to_date), "first record proxy, not activation")}
      ${miniCard("Gap to target", fmt(w.gap_to_assumed_target), `of assumed target ${fmt(w.assumed_planned_target)}`)}
    </div>
    <h3>Cumulative recruitment</h3>${recruitmentChart(weeks, idx)}
    <h3>Weekly arrivals</h3>${arrivalsChart(weeks, idx)}
    <h3>Visit records received</h3>
    <div class="chart-note" style="margin-bottom:6px">${fmt(w.visits_received_rows)} visit rows available by the cutoff. Record counts, not completion rates among eligible patients.</div>
    ${countBars(w.visits_by_label)}
  </div>`;
}

export function renderPat() {
  const w = D.weekly.weeks[state.idx], b = w.baseline_entered || {};
  return `<div class="view"><div class="view-head"><h2>Patients</h2><span class="view-sub">Week of ${esc(w.cutoff_date)} · observed, pooled across arms</span></div>
    <div class="cards">
      ${miniCard("Entered cohort", fmt(b.n), "pooled across arms")}
      ${miniCard("Mean age", fmt1(b.age_mean), "entered by cutoff")}
      ${miniCard("AE records", fmt(w.ae_observed_rows), "incl. screening events")}
      ${miniCard("Subjects with AE", fmt(w.ae_subjects), "not treatment-emergent incidence")}
      ${miniCard("Serious AE records", fmt(w.ae_serious_rows))}
    </div>
    <h3>Baseline characteristics (entered cohort)</h3>
    <div class="two-col"><div><h4>Sex</h4>${countBars(b.sex_counts)}</div><div><h4>Race</h4>${countBars(b.race_counts)}</div></div>
    <h3>ADAS-Cog total by visit</h3>${adasChart(w.adas_totals_by_visit)}${adasTable(w.adas_totals_by_visit)}
    <h3>Disposition events</h3>
    <div class="chart-note" style="margin-bottom:6px">Event counts by term; a patient can contribute to more than one.</div>
    ${countBars(w.disposition_counts)}
    <div class="note">AE counts include screening-period events and do not represent treatment-emergent incidence. Missing values display as "unavailable".</div>
  </div>`;
}
