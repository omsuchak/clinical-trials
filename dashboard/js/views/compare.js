import { D, endpoint, isRunning } from "../data.js";
import { state, cutoff } from "../state.js";
import { OP_PRIORS, opKeysFor, staleReason, STARTER_SETS } from "../scenario.js";
import { esc, int, dec, pct, range, longDate, isNum } from "../fmt.js";
import { SHORT, editedOps } from "./scenariobar.js";
import { info } from "./ui.js";

const sig = v => isNum(v) ? String(+(+v).toPrecision(3)).replace(/^-/, "−") : "—";
const STATUS = { "": ["Up to date", "v-ok"], not_run: ["Not run for this week", "v-none"], settings: ["Settings changed", "v-warn"], model: ["Model changed", "v-warn"] };
const priorText = (k, p) => !p ? "—" : OP_PRIORS[k].family === "beta" ? `mean ${pct(p.mean)}, strength ${sig(p.concentration)}` : `mean ${sig(p.mean)}, SD ${sig(p.sd)}`;

function kind(list) {
  const eps = new Set(list.map(s => s.endpoint_id));
  if (eps.size > 1) return ["Different endpoints", "Each endpoint uses its own analysis and units. Read the columns side by side; do not rank them as one score."];
  const same = f => new Set(list.map(f)).size === 1;
  const design = same(s => `${s.target}|${s.calendar_horizon_weeks}`), seed = same(s => `${s.seed}|${s.draws}`), priors = same(s => JSON.stringify(s.priors));
  if (design && seed && !priors) return ["Prior sensitivity", "Endpoint, design and seed are held fixed while priors change."];
  if (priors && seed && !design) return ["Design comparison", "Endpoint, priors and seed are held fixed while the target or calendar limit changes."];
  if (!seed) return ["Mixed comparison", "Seeds or simulation sizes differ, so part of each difference is Monte Carlo noise."];
  return ["Mixed comparison", "More than one kind of setting changes, so differences cannot be attributed to a single change."];
}

function table(list, cut) {
  const results = list.map(s => s.results[cut]), stop = state.stop;
  const st = results.map(r => r[stop] || {});
  const versions = new Set(results.map(r => r.model_version));
  const allOps = [...new Set(list.flatMap(s => opKeysFor(s.endpoint_id)))];
  const row = (label, vals, { diff = false, cls = "" } = {}) => {
    const differs = diff && new Set(vals.map(v => String(v))).size > 1;
    return `<tr class="${cls}"><td>${label}</td>${vals.map(v => `<td class="${differs ? "diff" : ""}">${v}</td>`).join("")}</tr>`;
  };
  const [title, note] = kind(list);
  return `<div class="cmp-kind"><b>${esc(title)}</b> ${esc(note)}${versions.size > 1 ? ` <span class="err">Results come from different model versions.</span>` : ""}</div>
  <div class="cmp-scroll"><table class="cmp wide"><thead><tr><th></th>${list.map(s => `<th>${esc(s.label)}</th>`).join("")}</tr></thead><tbody>
    <tr class="grp"><td colspan="${list.length + 1}">Settings</td></tr>
    ${row("Endpoint", list.map(s => esc(endpoint(s.endpoint_id)?.name || s.endpoint_id)), { diff: true })}
    ${row("Effect prior", list.map(s => `Normal(${sig(s.priors.effect.mean)}, ${sig(s.priors.effect.sd)}²) <span class="muted">${esc(endpoint(s.endpoint_id)?.effect_unit || "")}</span>`), { diff: true })}
    ${allOps.map(k => row(esc(OP_PRIORS[k].label), list.map(s => priorText(k, s.priors[k])), { diff: true })).join("")}
    ${row("Enrollment target", list.map(s => int(s.target)), { diff: true })}
    ${row("Calendar limit", list.map(s => `${s.calendar_horizon_weeks} weeks`), { diff: true })}
    ${row("Seed and size", list.map(s => `${s.seed === null ? "weekly-export seed" : s.seed} · ${int(s.draws)} trials`), { diff: true })}
    <tr class="grp"><td colspan="${list.length + 1}">Results at ${esc(longDate(cut))} · ${stop === "target" ? "stop at enrollment target" : "stop at calendar limit"}</td></tr>
    ${row("Success probability <span class='muted'>(endpoint-specific)</span>", st.map(x => x.success ? `<b>${pct(x.success.p, 1)}</b> <span class="muted">±${(x.success.mc_se * 100).toFixed(1)}</span>` : "—"))}
    ${row("Power at the prior mean", results.map(r => r.power ? pct(r.power.p, 1) : "—"))}
    ${row("Final contrast, mean (95%)", st.map((x, i) => x.difference ? `${sig(x.difference.mean)} <span class="muted">${range(x.difference.ci95[0], x.difference.ci95[1], sig)} ${esc(endpoint(list[i].endpoint_id)?.id === "npi_x_9" ? "log(1+score)" : endpoint(list[i].endpoint_id)?.id === "cibic_plus" ? "rating" : "points")}</span>` : "—"))}
    ${row("Chance of reaching target", st.map(x => x.reach ? pct(x.reach.p) : "—"))}
    ${row("Readout (median, 80% range)", st.map(x => x.readout ? `${longDate(x.readout[1])}<div class="muted">${longDate(x.readout[0])} – ${longDate(x.readout[2])}</div>` : "—"))}
    ${row("Missing Week 24 scores", st.map(x => x.missing ? int(x.missing.mean) : "—"))}
    ${row("Patients with an AE by the end", st.map(x => x.affected ? int(x.affected.mean) : "—"))}
    ${st.some(x => x.sensitivity) ? row("Missing data 2 / 4 points worse", st.map(x => x.sensitivity ? `${pct(x.sensitivity.delta_2.p, 1)} / ${pct(x.sensitivity.delta_4.p, 1)}` : "—")) : ""}
  </tbody></table></div>`;
}

export function renderCompare() {
  const cut = cutoff(), list = state.saved;
  const quick = Object.entries(STARTER_SETS).filter(([, v]) => v.ids.every(id => list.some(s => s.id === id)));
  const active = Object.entries(STARTER_SETS).find(([, v]) => v.ids.length === state.compare.size && v.ids.every(id => state.compare.has(id)));
  const head = `<div class="cmp-head">
    ${quick.length ? `<div class="quick"><span class="lbl">Quick comparisons</span><div class="seg small">${quick.map(([k, v]) => `<button class="${active && active[0] === k ? "on" : ""}" data-act="compare-set" data-id="${k}">${esc(v.label)}</button>`).join("")}</div></div>` : "<span></span>"}
    <div class="seg small">${[["target", "Enrollment target"], ["calendar", "Calendar limit"]].map(([k, l]) => `<button class="${state.stop === k ? "on" : ""}" data-act="stop" data-id="${k}">${l}</button>`).join("")}</div>
    <span class="fc-actions"><button class="ghost" data-act="import">Import</button><button class="ghost" data-act="export" ${list.length ? "" : "disabled"}>Export</button>
    <input type="file" id="importFile" accept="application/json,.json" hidden></span></div>
    ${state.notice ? `<p class="notice">${esc(state.notice)}</p>` : ""}`;
  if (!list.length) return head + `<div class="run-card idle"><div><b>No saved scenarios</b><span>Restore the starter comparisons, or import a scenario file.</span></div><button class="primary" data-act="restore-starters">Restore starters</button></div>`;

  const selected = list.filter(s => state.compare.has(s.id));
  const needRun = selected.filter(s => staleReason(s, cut, D.model));
  const running = selected.some(s => isRunning(s, cut));
  const rows = list.map(s => {
    const why = staleReason(s, cut, D.model), [label, cls] = STATUS[why] || STATUS.not_run;
    const ops = editedOps(s);
    return `<tr class="${state.compare.has(s.id) ? "on" : ""}">
      <td><input type="checkbox" data-act="pick" data-id="${s.id}" ${state.compare.has(s.id) ? "checked" : ""}></td>
      <td><b>${esc(s.label)}</b><div class="muted">${esc(SHORT[s.endpoint_id] || s.endpoint_id)} · Normal(${sig(s.priors.effect.mean)}, ${sig(s.priors.effect.sd)}²) · ${ops.length ? `${ops.length} operational edits` : "default operations"} · ${s.target} patients, ${s.calendar_horizon_weeks}-week limit${s.seed === null ? " · weekly-export seed" : ""}</div></td>
      <td>${isRunning(s, cut) ? `<span class="verdict v-none"><span class="spinner"></span>Running</span>` : state.queued && state.queued.has(s.id) ? `<span class="verdict v-none">Queued</span>` : `<span class="verdict ${cls}">${label}</span>`}</td>
      <td class="row-actions"><button class="link" data-act="open-saved" data-id="${s.id}">Open</button><button class="link danger" data-act="delete-saved" data-id="${s.id}">Delete</button></td></tr>`;
  }).join("");
  const ready = selected.filter(s => !staleReason(s, cut, D.model));
  return head + `<section class="panel"><header><h3>Saved scenarios${info("Comparisons run every selected scenario at the week chosen on the timeline. Results are marked stale when the scenario's settings, the model version or the model's inputs change.")}</h3>
      <span class="aside">${selected.length} selected</span></header>
    <table class="cmp saved"><tbody>${rows}</tbody></table>
    <div class="cmp-run">${needRun.length ? `<button class="primary" data-act="run-selected" ${running ? "disabled" : ""}>${running ? "Running…" : `Run ${needRun.length} for ${esc(longDate(cut))}`}</button>` : ""}
      ${selected.length < 2 ? `<span class="muted">Select two or more scenarios to compare.</span>` : ""}
      ${STARTER_SETS.priors.ids.concat(STARTER_SETS.design.ids).some(id => !list.some(s => s.id === id)) ? `<button class="link" data-act="restore-starters">Restore starter scenarios</button>` : ""}</div></section>
    ${ready.length >= 2 ? panel2(table(ready, cut)) : ""}`;
}

const panel2 = body => `<section class="panel">${body}</section>`;
