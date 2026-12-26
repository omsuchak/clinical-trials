import { D, loadAll, axis, option } from "./data.js";
import { state, resetSelection, matchPreset, setEndpoint } from "./state.js";
import { esc } from "./fmt.js";
import { renderHealth } from "./views/health.js";
import { renderScenarios, scenarioRequest } from "./views/scenarios.js";
import { renderDecision } from "./views/decision.js";
import { renderSpec } from "./views/spec.js";
import { renderOps, renderPat } from "./views/observed.js";

const $ = s => document.querySelector(s);
let ready = false;
const VIEWS = { health: renderHealth, scen: renderScenarios, dec: renderDecision, ops: renderOps, pat: renderPat };

function render() {
  const w = D.weekly.weeks[state.idx];
  $("#weekDate").textContent = w.cutoff_date;
  $("#weekNum").textContent = state.idx + 1;
  $("#prevBtn").disabled = state.idx === 0;
  $("#nextBtn").disabled = state.idx === D.weekly.weeks.length - 1;
  $("#weekSlider").value = state.idx;
  $("#weekSelect").value = state.idx;
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("active", b.dataset.view === state.view));
  history.replaceState(null, "", `#w=${state.idx}&v=${state.view}`);
  const y = window.scrollY;
  try { $("#main").innerHTML = VIEWS[state.view](); }
  catch (e) { console.error(e); $("#main").innerHTML = `<div class="view err">Render error: ${esc(e.message)}</div>`; }
  window.scrollTo(0, y);
  if (!$("#specModal").classList.contains("hidden")) $("#specContent").innerHTML = renderSpec();
}

const setIdx = i => { state.idx = Math.max(0, Math.min(D.weekly.weeks.length - 1, i)); render(); };

const ACTIONS = {
  opt(el) { state.sel[el.dataset.axis] = el.dataset.opt; state.custom[el.dataset.axis] = false; matchPreset(); },
  custom(el) {
    const id = el.dataset.axis;
    if (!state.customParams[id]) state.customParams[id] = { ...((option(id, state.sel[id], state.sel) || {}).params || {}) };
    state.custom[id] = true; matchPreset();
  },
  endpoint(el) { setEndpoint(el.dataset.opt); },
  preset(el) {
    const p = D.catalog.presets.find(x => x.id === el.dataset.opt);
    if (!p) return;
    state.custom = {};
    Object.assign(state.sel, p.values);
    if (!option("effect", state.sel.effect, state.sel)) state.sel.effect = (axis("effect", state.sel) || {}).reference || null;
    state.preset = p.id;
  },
  reset() { resetSelection(); },
  goto(el) { state.view = el.dataset.opt; window.scrollTo(0, 0); },
  copy(el) {
    const text = JSON.stringify(scenarioRequest(), null, 2);
    navigator.clipboard.writeText(text).then(() => { el.textContent = "Copied"; setTimeout(() => { el.textContent = "Copy scenario request"; }, 1500); });
    return false;
  },
};

function init() {
  $("#weekTotal").textContent = D.weekly.weeks.length;
  $("#weekSlider").max = D.weekly.weeks.length - 1;
  $("#weekSelect").innerHTML = D.weekly.weeks.map((w, i) => `<option value="${i}">${w.cutoff_date}</option>`).join("");
  $("#blindLine").textContent = `Blinded: ${D.weekly.metadata.blinding}`;
  resetSelection();
  ready = true;

  const h = new URLSearchParams(location.hash.slice(1).replace(/^w(\d+)$/, "w=$1"));
  if (h.has("w")) state.idx = Math.min(D.weekly.weeks.length - 1, Math.max(0, +h.get("w") || 0));
  if (VIEWS[h.get("v")]) state.view = h.get("v");

  $("#prevBtn").onclick = () => setIdx(state.idx - 1);
  $("#nextBtn").onclick = () => setIdx(state.idx + 1);
  $("#weekSlider").oninput = e => setIdx(+e.target.value);
  $("#weekSelect").onchange = e => setIdx(+e.target.value);
  document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => { state.view = b.dataset.view; render(); });

  document.addEventListener("click", e => {
    const el = e.target.closest("[data-act]");
    if (!el || !ACTIONS[el.dataset.act] || el.tagName === "INPUT") return;
    if (el.tagName === "A") e.preventDefault();
    if (ACTIONS[el.dataset.act](el) !== false) render();
  });
  document.addEventListener("change", e => {
    const el = e.target;
    if (el.dataset.act !== "param") return;
    const id = el.dataset.axis;
    state.customParams[id] = { ...(state.customParams[id] || {}), [el.dataset.key]: el.value === "" ? null : +el.value };
    render();
  });
  document.addEventListener("toggle", e => {
    const k = e.target.dataset && e.target.dataset.key;
    if (k) e.target.open ? state.open.add(k) : state.open.delete(k);
  }, true);

  const modal = $("#specModal");
  const closeModal = () => modal.classList.add("hidden");
  $("#specLink").onclick = () => { $("#specContent").innerHTML = renderSpec(); modal.classList.remove("hidden"); };
  $("#specClose").onclick = closeModal;
  modal.onclick = e => { if (e.target === modal) closeModal(); };
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") return closeModal();
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
    if (e.key === "ArrowLeft") setIdx(state.idx - 1);
    else if (e.key === "ArrowRight") setIdx(state.idx + 1);
  });
  render();
}

loadAll(() => ready && render())
  .then(init)
  .catch(e => { $("#main").innerHTML = `<div class="view err">${esc(e.message || e)}</div>`; });
