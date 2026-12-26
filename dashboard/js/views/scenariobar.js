import { D } from "../data.js";
import { state, currentEndpoint, presetsFor, isEdited } from "../state.js";
import { OP_PRIORS, opKeysFor } from "../scenario.js";
import { esc } from "../fmt.js";

export const SHORT = { adas_cog_11: "ADAS-Cog", cibic_plus: "CIBIC+", npi_x_9: "NPI-X" };
const sig = v => String(+(+v).toPrecision(3)).replace(/^-/, "−");

export function editedOps(s) {
  return opKeysFor(s.endpoint_id).filter(k => {
    const d = D.presets.operational[k], p = s.priors[k];
    return p.mean !== d.mean || (OP_PRIORS[k].family === "beta" ? p.concentration !== d.concentration : p.sd !== d.sd);
  });
}

export function scenarioBar() {
  const s = state.scenario, ep = currentEndpoint();
  const defs = presetsFor(ep.id);
  const preset = s.effectPreset && defs[s.effectPreset] && defs[s.effectPreset].mean === s.priors.effect.mean && defs[s.effectPreset].sd === s.priors.effect.sd ? s.effectPreset : "custom";
  const ops = editedOps(s);
  return `<div class="scn-bar">
    <div class="scn-items">
      <span><small>Endpoint</small><b>${esc(ep.name)}</b></span>
      <span class="scn-prior"><small>Effect prior · ${esc(ep.effect_unit)}</small>
        <span class="seg prior-seg">${Object.entries(defs).map(([k, v]) =>
          `<button class="${preset === k ? "on" : ""}" data-act="effect-preset" data-id="${k}" title="Normal(${sig(v.mean)}, ${sig(v.sd)}²)${isEdited(ep.id, k) ? " (edited)" : ""}">${k[0].toUpperCase() + k.slice(1)}${isEdited(ep.id, k) ? "*" : ""}</button>`).join("")}${preset === "custom" ? `<button class="on" data-act="open-builder">Custom</button>` : ""}</span>
        <i class="mono">Normal(${sig(s.priors.effect.mean)}, ${sig(s.priors.effect.sd)}²)</i></span>
      <span><small>Operational priors</small><b>${ops.length ? `${ops.length} edited` : "Defaults"}</b></span>
      <span><small>Design</small><b>${s.target} patients</b> <i>${s.calendar_horizon_weeks}-week limit</i></span>
    </div>
    <button class="primary" data-act="open-builder">Edit scenario</button>
  </div>`;
}
