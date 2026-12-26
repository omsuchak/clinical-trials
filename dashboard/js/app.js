import { D, loadData, runLive, runKey, isRunning, endpoint } from "./data.js";
import { state, cutoff, initScenario, restoreStarters, selectPreset, editPreset, resetPresets, effectivePresets, presetsFor } from "./state.js";
import { defaultScenario, switchEndpoint, settingsHash, summarize, persist, exportFile, importFile, staleReason, OP_PRIORS, STARTER_SETS } from "./scenario.js";
import { esc, longDate } from "./fmt.js";
import { renderStatus } from "./views/status.js";
import { renderAssumptions } from "./views/assumptions.js";
import { renderForecast } from "./views/forecast.js";
import { renderCompare } from "./views/compare.js";
import { renderMethods } from "./views/methods.js";
import { renderBuilder } from "./views/builder.js";

const $ = s => document.querySelector(s);
const VIEWS = {
  status: { render: renderStatus, title: "Trial status", sub: "What has been observed by this week" },
  assumptions: { render: renderAssumptions, title: "Priors vs. data", sub: "How the data received so far compare with our assumptions" },
  forecast: { render: renderForecast, title: "Forecast", sub: "Monte Carlo simulation of the rest of the trial from this week" },
  compare: { render: renderCompare, title: "Compare scenarios", sub: "Saved scenarios, run side by side at the selected week" },
  methods: { render: renderMethods, title: "Methods", sub: "How the simulator works, in brief" },
};
state.runStarted = {};
let ready = false, timer = null, ticker = null;

function renderMain() {
  if (!ready) return;
  const weeks = D.weekly.weeks, w = weeks[state.idx];
  $("#date").textContent = longDate(w.cutoff_date);
  $("#weekNo").textContent = `Week ${state.idx + 1} of ${weeks.length}`;
  $("#slider").value = state.idx;
  $("#prev").disabled = state.idx === 0;
  $("#next").disabled = state.idx === weeks.length - 1;
  $("#play").textContent = state.playing ? "Pause" : "Play";
  document.querySelectorAll("nav [data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === state.view));
  const v = VIEWS[state.view], y = window.scrollY;
  let body;
  try { body = v.render(); } catch (e) { console.error(e); body = `<p class="placeholder err">Could not render this view: ${esc(e.message)}</p>`; }
  $("#main").innerHTML = `<div class="view-title"><h2>${v.title}</h2><p>${v.sub}</p></div>${body}`;
  window.scrollTo(0, y);
  history.replaceState(null, "", `#w=${state.idx + 1}&v=${state.view}`);
  if (state.view === "compare") setTimeout(autoRun, 0);
}

function renderDrawer() {
  if (!state.drawer) return;
  const body = $("#drawerBody"), y = body.scrollTop, active = document.activeElement;
  const focusPath = active && active.dataset ? active.dataset.path : null;
  body.innerHTML = renderBuilder();
  body.scrollTop = y;
  if (focusPath) { const el = body.querySelector(`input[type=number][data-path="${focusPath}"]`); if (el) el.focus(); }
}

const render = () => { renderMain(); renderDrawer(); };

function tick() {
  const busy = [...document.querySelectorAll(".spinner")].length || Object.keys(state.runStarted).length;
  if (busy && !ticker) ticker = setInterval(() => { renderMain(); if (!Object.keys(state.runStarted).length) { clearInterval(ticker); ticker = null; } }, 1000);
}

async function run(s, cut) {
  const key = runKey(s, cut);
  if (isRunning(s, cut)) return;
  delete state.errors[key];
  state.runStarted[key] = Date.now();
  render(); tick();
  let frame = 0;
  const redraw = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; renderMain(); }); };
  try { return await runLive(s, cut, { stream: true, onDraw: redraw }); }
  catch (e) { state.errors[key] = e.message; state.notice = e.message; }
  finally { delete state.runStarted[key]; render(); }
}

const setIdx = i => { state.idx = Math.max(0, Math.min(D.weekly.weeks.length - 1, i)); render(); };

function togglePlay() {
  state.playing = !state.playing;
  clearInterval(timer);
  if (state.playing) {
    if (state.idx === D.weekly.weeks.length - 1) state.idx = 0;
    timer = setInterval(() => { if (state.idx >= D.weekly.weeks.length - 1) return togglePlay(); setIdx(state.idx + 1); }, 450);
  }
  render();
}

function openDrawer(kind) {
  state.drawer = kind;
  $("#drawer").hidden = !kind;
  document.body.classList.toggle("drawer-open", !!kind);
  if (kind) { $("#drawerBody").scrollTop = 0; renderDrawer(); }
}

function setPath(path, raw) {
  const ints = ["draws", "seed", "target", "calendar_horizon_weeks"];
  const v = ints.includes(path) ? parseInt(raw, 10) : parseFloat(raw);
  const keys = path.split("."), last = keys.pop();
  let o = state.scenario;
  for (const k of keys) o = o[k];
  o[last] = Number.isNaN(v) ? null : v;
}

let autoBusy = false;
const autoTried = new Set();
// Run selected scenarios that are stale at this week, once each, when the Compare view is shown.
function autoRun() {
  // Wait for the weekly export, so starters that match it load instantly instead of rerunning.
  if (state.view !== "compare" || state.playing || autoBusy || !D.ready.full) return;
  const cut = cutoff();
  const todo = state.saved.filter(s => state.compare.has(s.id) && staleReason(s, cut, D.model) && !autoTried.has(`${s.id}|${cut}`));
  if (!todo.length) return;
  todo.forEach(s => autoTried.add(`${s.id}|${cut}`));
  autoBusy = true;
  runSelected().finally(() => { autoBusy = false; });
}

async function runSelected() {
  const cut = cutoff();
  const todo = state.saved.filter(s => state.compare.has(s.id) && staleReason(s, cut, D.model));
  state.queued = new Set(todo.map(s => s.id));
  for (const rec of todo) {
    state.queued.delete(rec.id);
    const resp = await run(rec, cut);
    if (resp) {
      rec.results = rec.results || {};
      rec.results[cut] = { ...summarize(resp), settings_hash: settingsHash(rec) };
      persist(state.saved);
    }
  }
  state.queued = new Set();
  render();
}

const ACTIONS = {
  stop: el => { state.stop = el.dataset.id; },
  goto: el => { state.view = el.dataset.id; window.scrollTo(0, 0); },
  jump: el => { document.getElementById(el.dataset.id)?.scrollIntoView({ behavior: "smooth" }); return false; },
  "open-builder": () => { openDrawer("scenario"); return false; },
  endpoint: el => {
    const name = state.scenario.effectPreset || "neutral";
    state.scenario = switchEndpoint(state.scenario, endpoint(el.dataset.id), effectivePresets());
    selectPreset(name);
  },
  "effect-preset": el => { selectPreset(el.dataset.id); },
  "reset-presets": () => { resetPresets(); },
  "close-drawer": () => { openDrawer(null); return false; },
  "op-reset": el => {
    const k = el.dataset.id, d = D.presets.operational[k];
    state.scenario.priors[k] = OP_PRIORS[k].family === "beta" ? { mean: d.mean, concentration: d.concentration } : { mean: d.mean, sd: d.sd };
  },
  "reset-scenario": () => { state.scenario = defaultScenario(endpoint(state.scenario.endpoint_id), effectivePresets(), state.scenario.effectPreset || "neutral"); },
  run: () => { if (state.drawer === "scenario") openDrawer(null); state.view = "forecast"; run(state.scenario, cutoff()); return false; },
  pick: el => { state.compare.has(el.dataset.id) ? state.compare.delete(el.dataset.id) : state.compare.add(el.dataset.id); },
  "run-selected": () => { runSelected(); return false; },
  "compare-set": el => { state.compare = new Set(STARTER_SETS[el.dataset.id].ids); autoRun(); },
  "restore-starters": () => { restoreStarters(); },
  "open-saved": el => {
    const rec = state.saved.find(s => s.id === el.dataset.id);
    const match = Object.entries(presetsFor(rec.endpoint_id)).find(([, v]) => v.mean === rec.priors.effect.mean && v.sd === rec.priors.effect.sd);
    state.scenario = { endpoint_id: rec.endpoint_id, target: rec.target, calendar_horizon_weeks: rec.calendar_horizon_weeks, seed: rec.seed, draws: rec.draws,
      priors: JSON.parse(JSON.stringify(rec.priors)), effectPreset: rec.preset || (match ? match[0] : null) };
    state.view = "forecast";
  },
  "delete-saved": el => { state.saved = state.saved.filter(s => s.id !== el.dataset.id); state.compare.delete(el.dataset.id); persist(state.saved); },
  export: () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([exportFile(state.saved)], { type: "application/json" }));
    a.download = "trial-monitor-scenarios.json"; a.click(); URL.revokeObjectURL(a.href);
    return false;
  },
  import: () => { $("#importFile")?.click(); return false; },
};

function bind() {
  $("#slider").max = D.weekly.weeks.length - 1;
  $("#slider").oninput = e => setIdx(+e.target.value);
  $("#prev").onclick = () => setIdx(state.idx - 1);
  $("#next").onclick = () => setIdx(state.idx + 1);
  $("#play").onclick = togglePlay;
  $("#drawerClose").onclick = () => openDrawer(null);
  $("#scrim").onclick = () => openDrawer(null);
  document.querySelectorAll("nav [data-view]").forEach(b => b.onclick = () => { state.view = b.dataset.view; state.notice = ""; window.scrollTo(0, 0); render(); });

  document.addEventListener("click", e => {
    const el = e.target.closest("[data-act]");
    if (!el || (el.tagName === "INPUT" && el.dataset.act !== "pick") || el.tagName === "SELECT" || !ACTIONS[el.dataset.act]) return;
    if (ACTIONS[el.dataset.act](el) !== false) render();
  });
  document.addEventListener("input", e => {
    const el = e.target;
    if (el.dataset.act === "field" && el.type === "range") {
      const twin = el.parentElement.querySelector(`input[type=number][data-path="${el.dataset.path}"]`);
      if (twin) twin.value = el.value;
    }
  });
  document.addEventListener("change", e => {
    const el = e.target;
    if (el.id === "importFile" && el.files[0]) {
      el.files[0].text().then(t => {
        try {
          const ids = new Set(state.saved.map(s => s.id));
          const add = importFile(t).map(s => ({ ...s, id: ids.has(s.id) ? `${s.id}-${Date.now().toString(36)}` : s.id, results: s.results || {} }));
          state.saved.push(...add); persist(state.saved);
          state.notice = `Imported ${add.length} scenario${add.length === 1 ? "" : "s"}.`;
        } catch (err) { state.notice = err.message; }
        render();
      });
      return;
    }
    if (el.dataset.act !== "field") return;
    if (el.dataset.path.startsWith("preset.")) {
      const [, name, key] = el.dataset.path.split(".");
      const v = parseFloat(el.value);
      if (Number.isFinite(v)) editPreset(name, key, v);
    } else setPath(el.dataset.path, el.value);
    render();
  });
  document.addEventListener("toggle", e => {
    const op = e.target.dataset && e.target.dataset.op;
    if (op) state.openOp = e.target.open ? op : (state.openOp === op ? null : state.openOp);
  }, true);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") return openDrawer(null);
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) || state.drawer) return;
    if (e.key === "ArrowLeft") setIdx(state.idx - 1);
    if (e.key === "ArrowRight") setIdx(state.idx + 1);
    if (e.key === " ") { e.preventDefault(); togglePlay(); }
  });
}

loadData(() => ready && render()).then(() => {
  initScenario();
  const h = new URLSearchParams(location.hash.slice(1));
  state.idx = Math.min(D.weekly.weeks.length - 1, Math.max(0, (parseInt(h.get("w"), 10) || 1) - 1));
  if (VIEWS[h.get("v")]) state.view = h.get("v");
  bind();
  ready = true;
  render();
}).catch(e => { $("#main").innerHTML = `<p class="placeholder err">${esc(e.message)}</p>`; });
