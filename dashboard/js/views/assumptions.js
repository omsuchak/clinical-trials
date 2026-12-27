import { D, at } from "../data.js";
import { state, cutoff, currentEndpoint, currentResult } from "../state.js";
import { esc, int, dec, pct, range, isNum } from "../fmt.js";
import { DIST, curve, span, normalFit } from "../stats.js";
import { densityPair, C } from "../charts.js";
import { scenarioBar, SHORT } from "./scenariobar.js";
import { info, legendItem } from "./ui.js";

const VERDICT = {
  ok: ["In line with prior", "v-ok"],
  off: ["Outside prior's 90% range", "v-warn"],
  none: ["No data yet", "v-none"],
  weak: ["Barely informed while blinded", "v-none"],
};
const verdict = k => `<span class="verdict ${VERDICT[k][1]}">${VERDICT[k][0]}</span>`;

// Caption for the shared-scale charts: how much narrower the updated distribution is than the prior.
function narrower(priorSd, postSd) {
  if (!isNum(priorSd) || !isNum(postSd) || postSd <= 0) return "";
  const r = priorSd / postSd;
  return `<div class="chart-cap">${r < 1.15 ? "Updated distribution about as wide as the prior" : `Updated is ${r >= 10 ? Math.round(r) : r.toFixed(1)}× narrower than the prior`} · shared scale</div>`;
}

function conjugateRow({ title, unit, tip, family, prior, post, observed, dataText, scale = 1, fmt }) {
  const [lo, hi] = span(family, prior, post);
  const pc = curve(family, prior, lo, hi, scale), qc = curve(family, post, lo, hi, scale);
  const hasData = isNum(observed);
  const k = !hasData ? "none" : observed >= pc.q05 && observed <= pc.q95 ? "ok" : "off";
  const ratio = hasData && pc.mean > 0 ? observed / pc.mean : null;
  return { k, html: `<article class="arow">
    <div class="arow-text">
      <h3>${esc(title)}${info(tip)}</h3>
      <div class="arow-unit">${esc(unit)}</div>
      ${verdict(k)}${k === "off" && isNum(ratio) ? `<span class="ratio">${ratio >= 1 ? `${dec(ratio, 0)}× higher` : `${dec(1 / ratio, 0)}× lower`} than expected</span>` : ""}
      <dl>
        <div><dt>Prior</dt><dd>${fmt(pc.mean)} <span>${range(pc.q05, pc.q95, fmt)}</span></dd><dd class="dist">${esc(DIST[family].label(prior))}</dd></div>
        <div><dt>Data</dt><dd>${hasData ? fmt(observed) : "—"}</dd><dd class="dist">${esc(dataText)}</dd></div>
        <div><dt>Updated</dt><dd class="acc">${fmt(qc.mean)} <span>${range(qc.q05, qc.q95, fmt)}</span></dd><dd class="dist">${hasData ? esc(postLabel(family, post)) : "same as prior"}</dd></div>
      </dl>
    </div>
    <div class="arow-chart">${densityPair({ prior: pc, post: qc, marker: hasData ? observed : null, markerLabel: "observed", xFmt: fmt, means: [pc.mean, qc.mean] })}${narrower(DIST[family].sd(prior), DIST[family].sd(post))}</div>
  </article>` };
}

// Exact posterior name. Prior plus counts, so whole numbers unless the prior is fractional.
function postLabel(family, p) {
  const n = v => v >= 100 ? int(Math.round(v)) : sig(v);
  return family === "gamma" ? `Gamma(${n(p.shape)}, ${n(p.rate)})` : `Beta(${n(p.alpha)}, ${n(p.beta)})`;
}

// The grid posterior has no closed form; name the closest standard shape only when it fits well.
const FIT_GAP = 0.02;
function approxLabel(x, mass, pairs, log = false) {
  if (!pairs) return "same as prior";
  const f = normalFit(log ? x.map(Math.log) : x, mass);
  if (f.gap > FIT_GAP) return "no standard form";
  return log ? `≈ Log-normal, median ${sig(Math.exp(f.mean))}` : `≈ Normal(${sig(f.mean)}, ${sig(f.sd)}²)`;
}

const sig = v => isNum(v) ? String(+v.toPrecision(3)).replace(/^-/, "−") : "—";

function effectRow(pairs) {
  const ep = currentEndpoint(), p = state.scenario.priors.effect, res = currentResult();
  const r = res && res.r;
  let prior = r ? { x: r.prior.x, y: r.prior.mass } : null, post = r ? { x: r.updated.x, y: r.updated.mass } : null;
  if (!prior) { const [lo, hi] = DIST.normal.span(p); prior = curve("normal", p, lo, hi); }
  if (post) {
    // Trim the engine grid to where either curve has mass.
    const pm = Math.max(...prior.y), qm = Math.max(...post.y);
    const idx = prior.x.map((_, i) => i).filter(i => prior.y[i] > 1e-4 * pm || post.y[i] > 1e-4 * qm);
    const cut = c => ({ x: idx.map(i => c.x[i]), y: idx.map(i => c.y[i]) });
    prior = cut(prior); post = cut(post);
  }
  const waiting = !r ? `<button class="link" data-act="goto" data-id="forecast">Run the forecast</button>` : "";
  return `<article class="arow effect">
    <div class="arow-text">
      <h3>Treatment effect θ · ${esc(SHORT[ep.id])}</h3>
      <div class="arow-unit">${esc(ep.effect_unit)} · negative favors high dose</div>
      ${verdict(pairs ? "weak" : "none")}
      <dl>
        <div><dt>Prior</dt><dd>${sig(p.mean)} <span>SD ${sig(p.sd)}</span></dd><dd class="dist">Normal(${sig(p.mean)}, ${sig(p.sd)}²)</dd></div>
        <div><dt>Data</dt><dd>${int(pairs)}</dd><dd class="dist">pooled Week 24 scores, arms unknown</dd></div>
        <div><dt>Updated</dt><dd class="acc">${r ? `${sig(r.updated.mean)} <span>SD ${sig(r.updated.sd)}</span>` : waiting}</dd>${r ? `<dd class="dist">${approxLabel(r.updated.x, r.updated.mass, pairs)}</dd>` : ""}</div>
      </dl>
    </div>
    <div class="arow-chart">${densityPair({ prior, post, marker: 0, markerLabel: "no effect", xFmt: v => sig(v), means: [r ? r.prior.mean : p.mean, r ? r.updated.mean : null] })}${r ? narrower(r.prior.sd, r.updated.sd) : ""}</div>
  </article>`;
}

// The update rule for the treatment effect, written out with the selected prior's numbers.
function updateEquation(pairs) {
  const ep = currentEndpoint(), p = state.scenario.priors.effect;
  if (ep.id !== "adas_cog_11") {
    return `<div class="equation"><div class="eq-note">${esc(ep.name)}: same idea, prior × three-arm mixture likelihood, on a grid.</div></div>`;
  }
  const term = (math, label, tip = "") => `<span class="eq-term"><span class="eq-math">${math}</span><span class="eq-label">${label}${tip ? info(tip) : ""}</span></span>`;
  return `<div class="equation">
    <div class="eq-line">
      ${term("p(θ, β, σ | data)", "updated belief")}
      <span class="eq-op">∝</span>
      ${term(`N(θ; ${sig(p.mean)}, ${sig(p.sd)}²)`, "effect prior",
        `θ = high dose − placebo (points)\nθ < 0 favours the drug`)}
      <span class="eq-op">×</span>
      ${term("N(β; 2, 3²)", "placebo prior",
        "β = mean placebo change, baseline → Week 24\nCancels in the high dose − placebo test")}
      <span class="eq-op">×</span>
      ${term("LogN(σ; 6, 0.25)", "noise prior",
        "log σ ~ N(log 6, 0.25²)\n90% range: 6·e^(±1.645·0.25) ≈ 4 to 9\nMean ≈ 6.1 (right-skewed)")}
      <span class="eq-op">×</span>
      ${term(`∏<sub>i</sub> [ N(z<sub>i</sub>; β, σ²) + N(z<sub>i</sub>; β + <b>⅔θ</b>, σ²) + N(z<sub>i</sub>; β + <b>θ</b>, σ²) ]`, "likelihood: placebo + low dose + high dose",
        "Arm means: placebo β, low β + ⅔θ, high β + θ\n⅔: assumed low-dose share of the effect\nEach arm ⅓ (1:1:1); the constant ⅓ cancels\nSame observed zᵢ in all three terms")}
    </div>
    <div class="eq-note">i: the ${int(pairs)} patients with a Week 24 score; z<sub>i</sub>: baseline-adjusted change. Computed on a (θ, β, σ) grid; each curve below is one parameter's marginal. The marginals have no exact named form, so ≈ marks the closest standard one.${pairs ? "" : " No scores yet, so every curve equals its prior."}</div>
  </div>`;
}

// Grid probabilities to densities (probability ÷ spacing), so unevenly spaced grids such as σ's draw as true curves.
function density(x, mass) {
  return x.map((v, i) => {
    const left = i ? (v - x[i - 1]) / 2 : (x[1] - v) / 2, right = i < x.length - 1 ? (x[i + 1] - v) / 2 : (v - x[i - 1]) / 2;
    return mass[i] / (left + right);
  });
}

// The two other unknowns learned together with θ. Shown when the model exports them (ADAS-Cog).
function nuisanceRows(pairs) {
  const res = currentResult();
  const n = res && res.r.nuisance, pc = res && res.r.posterior_predictive_check;
  if (!n) return "";
  const row = (title, unit, tip, prior, data, upd, block, link) => `<article class="arow nuisance">
    <div class="arow-text">
      <h3>${title}${info(tip)}</h3>
      <div class="arow-unit">${esc(unit)}</div>
      <span class="verdict v-none eq-chip">${link}</span>
      <dl>
        <div><dt>Prior</dt><dd>${prior[0]}</dd><dd class="dist">${prior[1]}</dd></div>
        <div><dt>Data</dt><dd>${data[0]}</dd><dd class="dist">${data[1]}</dd></div>
        <div><dt>Updated</dt><dd class="acc">${upd[0]}</dd><dd class="dist">${upd[1]}</dd></div>
      </dl>
    </div>
    <div class="arow-chart">${densityPair({ prior: { x: block.x, y: density(block.x, block.prior) }, post: { x: block.x, y: density(block.x, block.updated) },
      xFmt: v => sig(v), means: [block.prior_mean, block.updated_mean] })}</div>
  </article>`;
  const b = n.placebo_change, sd = n.residual_sd;
  const pooled = pc && pc.n ? pc : null;
  return row("Placebo decline β", "average ADAS-Cog worsening on placebo, baseline to Week 24 (points)",
      "Pooled mean = β + ⅓(0 + ⅔θ + θ)\n= β + (5/9)θ ≈ β + 0.56θ\nOnly this combination is identified",
      [`${sig(b.prior_mean)} <span>SD ${sig(b.prior_sd)}</span>`, "Normal(2, 3²)"],
      [pooled ? dec(pooled.observed_mean, 2) : "—", pooled ? `pooled average change, ${int(pooled.n)} patients` : "no Week 24 scores yet"],
      [`${sig(b.updated_mean)} <span>SD ${sig(b.updated_sd)}</span>`, approxLabel(b.x, b.updated, pairs)], b, "Pooled average ≈ β + 0.56θ") +
    row("Patient noise σ", "how much patients in the same arm differ, Week 24 change (points)",
      "Pooled var = within + between arms\n= σ² + Var(0, ⅔θ, θ)\n= σ² + (13/27 − 25/81)θ² = σ² + (14/81)θ² ≈ σ² + 0.17θ²\nθ enters as θ², so its sign is invisible",
      [`${sig(sd.prior_mean)}`, "Log-normal, median 6, 90% range about 4–9"],
      [pooled ? dec(pooled.observed_sd, 2) : "—", pooled ? `pooled SD of change, ${int(pooled.n)} patients` : "no Week 24 scores yet"],
      [`${sig(sd.updated_mean)}`, approxLabel(sd.x, sd.updated, pairs, true)], sd, "Pooled spread² ≈ σ² + 0.17θ²");
}

export function renderAssumptions() {
  const pc = at("priors", cutoff());
  if (!pc) return `<p class="empty">Prior checks not exported. Run python3 src/export_prior_checks.py</p>`;
  const { recruitment: r, completion: c, safety: s } = pc;
  const done = c.completed + c.missing;
  const rows = [
    conjugateRow({ title: "Recruitment rate", unit: "patients enrolled per week", family: "gamma", prior: r.prior, post: r.posterior,
      observed: r.weeks ? r.entries / r.weeks : null, dataText: `${int(r.entries)} patients in ${int(r.weeks)} weeks`, fmt: v => dec(v, 1),
      tip: "Entries/week ~ Poisson(λ)\nλ ~ Gamma(a, b) → Gamma(a + entries, b + weeks)" }),
    conjugateRow({ title: "Week 24 completion", unit: "share of patients with a Week 24 score", family: "beta", prior: c.prior, post: c.posterior,
      observed: done ? c.completed / done : null, dataText: `${int(c.completed)} of ${int(done)} patients past 26 weeks`, fmt: v => pct(v),
      tip: "Scored ~ Bernoulli(p), patients ≥ 182 days past entry\np ~ Beta(a, b) → Beta(a + scored, b + missing)" }),
    conjugateRow({ title: "Adverse event rate", unit: "first AEs per 100 patient-weeks", family: "gamma", prior: s.prior, post: s.posterior, scale: 100,
      observed: s.person_weeks ? s.affected / s.person_weeks * 100 : null, dataText: `${int(s.affected)} patients over ${int(s.person_weeks)} patient-weeks`, fmt: v => dec(v, 1),
      tip: "Time to first AE ~ Exponential(h), up to 26 weeks\nh ~ Gamma(a, b) → Gamma(a + first AEs, b + patient-weeks)\nPooled across arms" }),
  ].filter(Boolean);
  const off = rows.filter(x => x.k === "off").length, seen = rows.filter(x => x.k !== "none").length;
  const summary = !seen ? "No data yet to compare with the priors."
    : off ? `${off} of ${seen} operational assumptions ${off === 1 ? "is" : "are"} outside the prior's range. The forecast uses updated values.`
    : `All ${seen} operational assumptions are in line with their priors.`;
  return `${scenarioBar()}
    <div class="jump"><button data-act="jump" data-id="operational">Operational</button><button data-act="jump" data-id="treatment">Treatment effect</button></div>
    <section class="sub" id="operational">
      <h2 class="sub-title">Operational <span>pooled across treatment arms</span></h2>
      <p class="lede">${esc(summary)}</p>
      ${rows.map(x => x.html).join("")}
    </section>
    <section class="sub" id="treatment">
      <h2 class="sub-title">Treatment effect <span>θ learned together with placebo decline β and patient noise σ</span></h2>
      ${updateEquation(pc.effect.pairs)}
      ${effectRow(pc.effect.pairs)}
      ${nuisanceRows(pc.effect.pairs)}
    </section>
    <div class="legend">${legendItem("Prior", { kind: "prior" })}${legendItem("Updated with data to this week", { color: C.accent })}
      ${legendItem("Prior and updated means", { kind: "stem" })}${legendItem("Observed", { kind: "dashed" })}</div>`;
}
