import { D } from "../data.js";
import { state, cutoff } from "../state.js";
import { esc, int, dec, pct, longDate, isNum } from "../fmt.js";

const sig = v => isNum(v) ? String(+v.toPrecision(3)).replace(/^-/, "−") : "—";
const minus = s => String(s).replace(/^-/, "−");

const SECTIONS = [
  ["overview", "How it works"],
  ["data", "Data and blinding"],
  ["learning", "Learning while blinded"],
  ["analysis", "Final analysis and missing data"],
  ["outputs", "Reading the outputs"],
  ["limits", "Checks and limitations"],
];

function overview() {
  const steps = [
    ["Rebuild the data", "Keep only records available by the selected week."],
    ["Update assumptions", "Combine each prior with the pooled data seen so far."],
    ["Simulate the rest", "Play the remaining trial forward thousands of times."],
    ["Run the final test", "Analyse every simulated trial with a pre-specified benchmark analysis (no statistical analysis plan is available for this study)."],
  ];
  return `<div class="flow">${steps.map(([h, t], i) => `<div class="flow-step"><span>${i + 1}</span><b>${h}</b><p>${t}</p></div>`).join("")}</div>
    <p>The share of simulated trials whose final test succeeds is the <b>probability of success</b>. Each endpoint is simulated separately, and the three probabilities are never combined into one trial result. Recruitment stops at the enrollment target (within 2 years) or at a calendar limit.</p>
    ${D.model && D.model.docs === false ? "" : `<p class="muted">Full derivations: <a href="/18_mathematical_methods.pdf" target="_blank" rel="noopener">mathematical methods (PDF)</a>.</p>`}`;
}

function data() {
  const m = D.weekly.metadata;
  return `<p>The source is the CDISC pilot study, a completed Phase 2 trial of xanomeline in Alzheimer's disease. It is broken into incremental tables that hold only records available by the selected week. Records become available ${m.followup_lag_days} days after a visit and ${m.ae_lag_days} days after an AE; these delays are assumptions.</p>
    <p><b>Blinding.</b> Everything shown is pooled. The model never reads real treatment assignments; it assigns them only to simulated patients.</p>`;
}

function learning() {
  const es = D.effectSensitivity;
  let robust = "";
  if (es) {
    const cur = es.rows[0].mean, spread = Math.max(...es.rows.map(r => Math.abs(r.mean - cur)));
    robust = ` Changing any structural assumption (low-dose effect, within-arm spread prior, placebo prior) moves the ADAS-Cog update by at most ${dec(spread, 1)} points.`;
  }
  return `<p><b>Directly observable.</b> Recruitment rate, Week 24 completion and the AE rate are visible in pooled data. Each starts from a vague prior that acts like a little pretend data. Each week's real counts are added on top, and the data dominate within months. <i>Priors vs. data</i> shows each one.</p>
    <p><b>Barely observable: the treatment effect.</b> Nobody knows who got the drug, so pooled scores are a blend of three equal groups. Two weak signals leak through. The <b>pooled average</b> mixes the drug effect with placebo decline. The <b>pooled spread</b> grows if the arms drift apart, but it also reflects ordinary differences between patients. The model learns that within-arm spread from the data (prior centred on 6 points), so most of the spread is explained by patient variation and the effect stays close to its prior. That is the honest result under blinding.${robust}</p>`;
}

function analysis() {
  return `<table class="cmp compact"><thead><tr><th>Endpoint</th><th>Final analysis (high dose vs placebo, two-sided p < 0.05)</th></tr></thead><tbody>
      ${D.endpoints.map(e => `<tr><td>${esc(e.name)}</td><td>${esc(e.analysis)}</td></tr>`).join("")}
    </tbody></table>
    <p><b>Missing Week 24 outcomes</b> use 100 imputations and Rubin pooling. ADAS-Cog uses regression imputation. CIBIC+ draws among seven valid categories conditional on simulated arm and the latest recorded Week 8/16 change group; sparse history groups fall back to arm. NPI-X uses predictive mean matching within simulated arm, copying observed donor scores to preserve zeros and valid values.</p>
    <p>These methods assume missing patients resemble observed patients conditional on the predictors used. Unrecorded deterioration can violate that assumption. Observed-only comparisons and worse-outcome sensitivity scenarios are shown for each endpoint. Filled rows do not equal observed information. Death remains ordinary missingness in this exploratory benchmark.</p>
    <p>The NPI-X log transform needs no future scores, but model choices were developed retrospectively. CIBIC+ earlier ratings exist in the source and are now used; the first implementation omitted them. Neither change accesses actual treatment assignments.</p>`;
}

function powerHeatmap() {
  const s = D.sensitivity;
  if (!s || !s.cells) return "";
  const effects = [...new Set(s.cells.map(c => c.effect))].sort((a, b) => b - a);
  const drops = [...new Set(s.cells.map(c => c.dropout))].sort((a, b) => a - b);
  const cell = (e, d) => s.cells.find(c => c.effect === e && c.dropout === d);
  return `<table class="cmp heat"><thead><tr><th>True effect</th>${drops.map(d => `<th>${pct(d)} missing</th>`).join("")}</tr></thead><tbody>${effects.map(e =>
    `<tr><td>${e === 0 ? "0 (no effect)" : `${minus(e)} point${e === -1 ? "" : "s"}`}</td>${drops.map(d => { const c = cell(e, d); return `<td class="${c.power >= 0.8 ? "hit" : ""}" style="--p:${c.power}">${pct(c.power)}</td>`; }).join("")}</tr>`).join("")}</tbody></table>`;
}

function outputs() {
  return `<dl class="defs">
      <div><dt>Probability of success</dt><dd>Share of simulated trials that succeed, averaging over everything still uncertain, including the size of the effect. It depends heavily on the chosen effect prior.</dd></div>
      <div><dt>Power</dt><dd>Share of trials that would succeed if the effect were exactly one value. A property of the design, not a forecast.</dd></div>
      <div><dt>± Monte Carlo error</dt><dd>Noise from simulating a finite number of trials, not uncertainty about the model.</dd></div>
    </dl>
    <h4>What the trial can detect</h4>
    <p class="lede-sm"><b>With 300 patients, the trial only reliably detects ADAS-Cog effects of about 3 points or more.</b> A 1-point benefit would usually be missed, which is why priors centred near −1 give low success probabilities. Outlined cells meet the usual 80% power target. The real trial was missing about 56% of Week 24 scores, close to the right-hand column.</p>
    ${powerHeatmap()}
    <p class="note">Each cell: share of simulated 300-patient trials that succeed if the true high-dose effect and the share of missing Week 24 scores are fixed, with a within-arm SD of 6 points. The data suggest about 5.2, so these figures are slightly conservative. The top row is the false-positive rate, about 2.5% as expected for a one-direction 5% test.</p>`;
}

function limits() {
  const c = D.calibration;
  return `<p><b>Checks.</b> ${c ? `In ${int(c.replicates)} synthetic trials with a known effect, the 90% interval contained it ${pct(c.central_90_percent_coverage)} of the time (±${(c.coverage_mc_se * 100).toFixed(0)} points). ` : ""}Automated tests confirm that future records never change an earlier week and that seeded runs reproduce.</p>
    <p><b>What matters most</b>, in order:</p>
    <ol>
      <li><b>The effect prior.</b> Blinded data barely move it, so success probabilities mostly reflect it. Results under different priors are alternatives and should not be averaged.</li>
      <li><b>Missing data.</b> About half of Week 24 scores are missing. The 2- and 4-point checks show how much the result depends on assuming they are missing at random.</li>
      <li><b>Simplifications.</b> The low dose has two thirds of the high-dose effect, AE risk is constant and pooled, and death is treated as a missing score.</li>
    </ol>
    <p class="note">This replays one completed trial, so it cannot show calibration across trials, and its success rules are benchmarks rather than a reproduction of the original analysis.</p>`;
}

const RENDER = { overview, data, learning, analysis, outputs, limits };

export function renderMethods() {
  return `<div class="methods">
    <aside class="toc">${SECTIONS.map(([id, t]) => `<button data-act="jump" data-id="m-${id}">${t}</button>`).join("")}</aside>
    <div class="m-body">${SECTIONS.map(([id, t]) => `<section class="m-sec" id="m-${id}"><h3>${t}</h3>${RENDER[id]()}</section>`).join("")}</div>
  </div>`;
}
