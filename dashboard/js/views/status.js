import { D, at } from "../data.js";
import { state } from "../state.js";
import { int, pct, monthYear, isNum } from "../fmt.js";
import { lineChart, meanChart, bars, miniBars, C } from "../charts.js";
import { kpi, panel, hoverKpi } from "./ui.js";

const ADAS_VISITS = ["BASELINE", "WEEK 8", "WEEK 16", "WEEK 24"];
const NOT_EXITS = new Set(["COMPLETED", "FINAL LAB VISIT", "FINAL RETRIEVAL VISIT", "SCREEN FAILURE"]);
const SMALL = new Set(["or", "and", "of", "by", "to"]);
const title = s => s.toLowerCase().replace(/^\w/, c => c.toUpperCase());
const proper = s => s.toLowerCase().split(" ").map((w, i) => i && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)).join(" ");
const share = v => v > 0 && v < 0.01 ? "<1%" : pct(v);
const delta = n => n > 0 ? `+${n}` : "";

function operations(weeks, i) {
  const w = weeks[i], target = w.assumed_planned_target || 300;
  const sf = w.cumulative_screened ? w.cumulative_screen_failures / w.cumulative_screened : null;
  const last8 = i >= 8 ? (w.cumulative_treatment_entries - weeks[i - 8].cumulative_treatment_entries) / 8 : null;
  return `<section class="sub" id="operations">
    <h2 class="sub-title">Operations</h2>
    <div class="kpis">
      ${kpi("Patients enrolled", int(w.cumulative_treatment_entries), `of ${target} target`, delta(w.new_treatment_entries))}
      ${kpi("Screened", int(w.cumulative_screened), sf === null ? "" : `${pct(sf)} failed screening`, delta(w.new_screened))}
      ${kpi("Enrollment pace", last8 === null ? "—" : last8.toFixed(1), "patients per week, last 8 weeks")}
      ${(() => {
        const sites = Object.entries(w.patients_by_site || {}).sort((a, z) => z[1] - a[1]);
        const card = sites.length ? (() => {
          // Site IDs share a leading digit (701-718); label bars with the distinct part to keep them readable.
          const ids = sites.map(([k]) => k), common = ids.every(k => k.length === ids[0].length && k[0] === ids[0][0]) ? 1 : 0;
          const sorted = [...ids].sort();
          return miniBars({ labels: ids.map(k => k.slice(common)), values: sites.map(([, v]) => v), height: 96,
            title: `Patients per site (${sorted[0]}–${sorted.at(-1)}) · ${sites.length} sites` });
        })() : `<div class="hover-note">No patients enrolled yet</div>`;
        return hoverKpi(kpi("Sites with patients", int(w.sites_seen_to_date), `${int(w.screening_pending)} awaiting screening result`), card, "Hover for patients per site");
      })()}
    </div>
    ${panel("Enrollment", lineChart({
      labels: weeks.slice(0, i + 1).map(x => monthYear(x.cutoff_date)),
      series: [
        { values: weeks.slice(0, i + 1).map(x => x.cumulative_screened), color: C.accentSoft },
        { values: weeks.slice(0, i + 1).map(x => x.cumulative_treatment_entries), color: C.accent, width: 2.5, endDot: true },
      ],
      refs: [{ y: target, label: `Target ${target}` }], aria: "Cumulative enrollment",
    }) + `<div class="legend"><span class="key" style="--c:${C.accent}"></span>Enrolled <span class="key" style="--c:${C.accentSoft}"></span>Screened</div>`)}
    ${panel("Data received", `<div class="stat-row"><div><b>${int(w.visits_received_rows)}</b><span>visit records</span></div><div><b>${int((w.adas_totals_by_visit || []).reduce((s, r) => s + r.n, 0))}</b><span>ADAS-Cog scores</span></div><div><b>${int(w.ae_observed_rows)}</b><span>AE records</span></div></div>
      <p class="note">A record counts once it is assumed available: 7 days after its visit. AEs were collected at visits, so an AE counts from the next visit after it started, plus 7 days.</p>`)}
  </section>`;
}

function patients(weeks, i) {
  const w = weeks[i], prev = weeks[i - 1];
  const pc = at("priors", w.cutoff_date), pcPrev = prev ? at("priors", prev.cutoff_date) : null;
  const b = w.baseline_entered || {};
  const female = b.n ? (b.sex_counts.F || 0) / b.n : null;
  const disp = w.disposition_counts || {};
  const exits = Object.entries(disp).filter(([k]) => !NOT_EXITS.has(k)).sort((a, z) => z[1] - a[1]).map(([k, v]) => ({ label: title(k), value: v }));
  const nExits = exits.reduce((s, e) => s + e.value, 0);
  const adas = ADAS_VISITS.map(v => (w.adas_totals_by_visit || []).find(r => r.visit === v)).filter(r => r && r.n > 0)
    .map(r => ({ label: title(r.visit), mean: r.mean, sd: r.sd, n: r.n }));
  const race = Object.entries(b.race_counts || {}).sort((a, z) => z[1] - a[1]).map(([k, v]) => ({ label: proper(k), value: v / b.n }));
  const pairs = pc ? pc.effect.pairs : null;

  return `<section class="sub" id="patients">
    <h2 class="sub-title">Patients <span>pooled across treatment arms</span></h2>
    <div class="kpis">
      ${(() => {
        const h = b.age_hist || {}, labels = Object.keys(h), values = Object.values(h);
        const card = b.n ? miniBars({ labels, values, height: 96, title: `Age at entry · ${int(b.n)} patients` }) : `<div class="hover-note">No patients enrolled yet</div>`;
        return hoverKpi(kpi("Mean age", b.n ? String(Math.round(b.age_mean)) : "—", b.n ? `${pct(female)} female` : ""), card, "Hover for age distribution");
      })()}
      ${kpi("Week 24 assessments", int(pairs), "primary endpoint scores received", delta(pc && pcPrev ? pc.effect.pairs - pcPrev.effect.pairs : 0))}
      ${kpi("Completed the study", int(disp.COMPLETED || 0), `${int(nExits)} early discontinuation events`)}
      ${kpi("Patients with an AE", int(pc ? pc.safety.affected : null), `since starting treatment · ${int(w.ae_serious_rows)} serious AEs`)}
    </div>
    <div class="grid-2">
      ${panel("Cognition (ADAS-Cog)", adas.length ? meanChart({ points: adas }) : `<p class="empty">No scores yet</p>`,
        { tip: "Mean total score with 95% confidence interval at scheduled visits, pooled across arms. Higher is worse. Different patients contribute at each visit, so this is not a within-patient trajectory." })}
      ${panel("Baseline profile", b.n ? `<h4 class="mini">Sex</h4>${bars([{ label: "Female", value: female }, { label: "Male", value: 1 - female }], { fmt: share })}<h4 class="mini">Race</h4>${bars(race, { fmt: share })}` : `<p class="empty">No patients enrolled yet</p>`, { aside: b.n ? `${int(b.n)} patients` : "" })}
    </div>
    ${panel("Early discontinuations", bars(exits), { tip: "Disposition events by reason. A patient can have more than one event." })}
    ${retrievedPanel()}
  </section>`;
}

// Patients who discontinued but came back for a Week 24-time assessment, versus what missing at random predicts.
function retrievedPanel() {
  const row = at("retrieved", D.weekly.weeks[state.idx].cutoff_date);
  if (!row) return "";
  const names = { adas_cog_11: ["ADAS-Cog", "change, points", 1], cibic_plus: ["CIBIC+", "rating 1–7", 2], npi_x_9: ["NPI-X", "change in log(1 + score)", 2] };
  const f = (v, k) => isNum(v) ? (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(k) : "—";
  const rows = Object.entries(names).map(([id, [name, unit, k]]) => {
    const r = row.endpoints[id];
    if (!r || !isNum(r.difference_mean)) return `<tr><td>${name}</td><td>${int(r ? r.n_retrieved : 0)}</td><td colspan="3" class="muted">Not enough data yet</td></tr>`;
    const lo = r.difference_mean - 1.96 * (r.difference_se || 0), hi = r.difference_mean + 1.96 * (r.difference_se || 0);
    const verdict = lo > 0 ? "worse than predicted" : hi < 0 ? "better than predicted" : "consistent with prediction";
    return `<tr><td>${name} <span class="muted">${unit}</span></td><td>${int(r.n_retrieved)}</td><td>${id === "cibic_plus" ? r.observed_mean.toFixed(k) : f(r.observed_mean, k)}</td><td>${id === "cibic_plus" ? r.predicted_mean.toFixed(k) : f(r.predicted_mean, k)}</td><td><b>${f(r.difference_mean, k)}</b> <span class="muted">(${f(lo, k)} to ${f(hi, k)}) · ${verdict}</span></td></tr>`;
  }).join("");
  return panel("Dropouts who came back for a final assessment", `<table class="cmp"><thead><tr><th>Endpoint</th><th>Patients</th><th>Actual</th><th>Predicted if missing at random</th><th>Difference (95% CI)</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="note">Patients who stopped early were asked back for a "retrieval" visit around Week 24. Their real scores test the key missing-data assumption: the prediction uses completers with the same baseline and earlier visits, pooled across arms. Higher is worse on all three scales. The forecasts still treat these patients as missing.</p>`,
    { tip: "Prediction: regression on completers of the change from baseline, using baseline and recorded Week 8/16 changes (CIBIC+: completer mean by latest interim rating group). Pooled; no treatment labels are used." });
}

export function renderStatus() {
  const weeks = D.weekly.weeks, i = state.idx;
  return `<div class="jump"><button data-act="jump" data-id="operations">Operations</button><button data-act="jump" data-id="patients">Patients</button></div>
    ${operations(weeks, i)}${patients(weeks, i)}`;
}
