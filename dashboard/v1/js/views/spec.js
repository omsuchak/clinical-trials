import { D, FILES } from "../data.js";
import { esc } from "../fmt.js";

const STATE = { loaded: ["Connected", "st-ok"], loading: ["Loading", "st-pending"], missing: ["Not yet exported", "st-gray"] };

export function renderSpec() {
  const m = D.weekly.metadata;
  const files = Object.entries(FILES).map(([k, f]) => {
    const [label, cls] = STATE[D.status[k]] || STATE.missing;
    return `<tr><td><code>${esc(f.path)}</code></td><td>${esc(f.label)}</td><td>${f.planned ? "Planned" : "Existing"}</td><td><span class="chip ${cls}">${label}</span></td></tr>`;
  }).join("");
  return `<h2 class="modal-h">Specs &amp; assumptions</h2>
    <p>Pooled interim view of the completed pilot study, replayed week by week. Each cutoff shows only records whose assumed availability date is on or before that Sunday.</p>
    <h3>Data source</h3>
    <table class="kv"><tbody>
      <tr><td>Primary input</td><td>Local updated CDISCPILOT SDTM package (<code>cdiscpilot_update2/SDTM</code>, 31 XPT files, SDTM 3.2, 29 Sep 2017 snapshot). Corresponds to the PHUSE SDTM reference (github.com/phuse-org/phuse-scripts, data/sdtm/cdiscpilot01).</td></tr>
      <tr><td>Reference only</td><td>GitHub PHUSE ADaM (data/adam/cdiscpilot01), a different release, unreconciled against local keys and derivations. Not used in this dashboard.</td></tr>
    </tbody></table>
    <h3>Dashboard inputs</h3>
    <table class="kv"><thead><tr><th>File</th><th>Contents</th><th>Type</th><th>Status</th></tr></thead><tbody>${files}</tbody></table>
    <div class="chart-note">Planned files follow the schemas in <code>11_dashboard_interface_contract.md</code>. The dashboard connects them automatically when they appear.</div>
    <h3>Assumptions</h3>
    <table class="kv"><tbody>
      <tr><td>Blinding</td><td>${esc(m.blinding)}. Weekly views pool all arms and omit assignments entirely.</td></tr>
      <tr><td>Weekly cutoff</td><td>${esc(m.cutoff)}.</td></tr>
      <tr><td>Availability lag</td><td>Follow-up ${m.followup_lag_days} days, AE ${m.ae_lag_days} days, enrollment ${m.enrollment_lag_days} days after the clinical event. Synthetic reporting delays, not observed site behavior.</td></tr>
      <tr><td>Planned target</td><td>300 subjects across three arms (TS.PLANSUB). The completed study had 254 treatment entries; that total is never used as a stopping rule.</td></tr>
    </tbody></table>
    <h3>Limitations</h3>
    <ul>${m.limitations.map(l => `<li>${esc(l)}</li>`).join("")}${D.full && D.full.metadata && D.full.metadata.limitations ? D.full.metadata.limitations.map(l => `<li>${esc(l)}</li>`).join("") : ""}</ul>
    <div class="note">The JSON files are local demonstration artifacts that contain future weeks; each view renders only the selected cutoff. A production deployment would enforce cutoff and permissions on the server.</div>`;
}
