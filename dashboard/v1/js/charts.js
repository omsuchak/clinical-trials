import { UNAV, esc, fmt, fmt1, pct, pmPP, isNum, shortDate } from "./fmt.js";

const BLUE = "#2563eb", LIGHT = "#9db8e8", RED = "#a33", GRID = "#e2e6eb";
const none = (msg = UNAV) => `<div class="chart-note">${esc(msg)}</div>`;

export function sparkline(series, { color = BLUE, height = 34, refLine = null } = {}) {
  const lines = Array.isArray(series[0]) || (series[0] && series[0].values) ? series : [{ values: series, color }];
  const all = lines.flatMap(l => (l.values || l).filter(isNum));
  if (all.length < 2) return `<div class="spark-empty">trend unavailable</div>`;
  const W = 220, H = height, P = 3;
  let lo = Math.min(...all, isNum(refLine) ? refLine : Infinity), hi = Math.max(...all, isNum(refLine) ? refLine : -Infinity);
  if (hi === lo) { hi += 1; lo -= 1; }
  const n = Math.max(...lines.map(l => (l.values || l).length));
  const X = i => P + (n === 1 ? 0 : i / (n - 1)) * (W - 2 * P);
  const Y = v => H - P - (v - lo) / (hi - lo) * (H - 2 * P);
  const path = vals => {
    let d = "", pen = false;
    vals.forEach((v, i) => { if (isNum(v)) { d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; pen = true; } else pen = false; });
    return d;
  };
  const ref = isNum(refLine) ? `<line x1="${P}" x2="${W - P}" y1="${Y(refLine)}" y2="${Y(refLine)}" stroke="${RED}" stroke-dasharray="3 3" stroke-width="1"/>` : "";
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" width="100%" height="${H}">${ref}` +
    lines.map(l => `<path d="${path(l.values || l)}" fill="none" stroke="${l.color || color}" stroke-width="1.6"/>`).join("") + `</svg>`;
}

export function histSVG(hist, color, { height = 140, marker = null, markerLabel = "" } = {}) {
  if (!hist || !Array.isArray(hist.edges) || !Array.isArray(hist.counts)) return none();
  const W = 460, H = height, PT = 8, PB = 20, PL = 6, PR = 6;
  const iw = W - PL - PR, ih = H - PT - PB;
  const max = Math.max(...hist.counts, 1), bw = iw / hist.counts.length;
  const lo = hist.edges[0], hi = hist.edges[hist.edges.length - 1];
  let bars = "";
  hist.counts.forEach((c, i) => {
    const h = c / max * ih;
    bars += `<rect x="${(PL + i * bw).toFixed(1)}" y="${(PT + ih - h).toFixed(1)}" width="${Math.max(bw - 1, 1).toFixed(1)}" height="${h.toFixed(1)}" fill="${color}"/>`;
  });
  let mk = "";
  if (isNum(marker) && marker >= lo && marker <= hi) {
    const mx = PL + (marker - lo) / (hi - lo) * iw;
    mk = `<line x1="${mx}" x2="${mx}" y1="${PT}" y2="${PT + ih}" stroke="${RED}" stroke-dasharray="4 3"/><text x="${mx + 4}" y="${PT + 10}" fill="${RED}">${esc(markerLabel)}</text>`;
  }
  return `<svg viewBox="0 0 ${W} ${H}" width="100%">${bars}${mk}
    <text x="${PL}" y="${H - 5}">${fmt1(lo)}</text><text x="${W - PR}" y="${H - 5}" text-anchor="end">${fmt1(hi)}</text></svg>`;
}

export function densitySVG(prior, updated) {
  if (!prior || !Array.isArray(prior.x) || !updated || !Array.isArray(updated.x)) return none("Effect grid needs the full forecast export.");
  const W = 920, H = 220, PL = 40, PR = 14, PT = 12, PB = 26;
  const iw = W - PL - PR, ih = H - PT - PB;
  const xmin = Math.min(prior.x[0], updated.x[0]), xmax = Math.max(prior.x.at(-1), updated.x.at(-1));
  const ymax = Math.max(...prior.mass, ...updated.mass) * 1.05 || 1;
  const X = v => PL + (v - xmin) / (xmax - xmin) * iw, Y = v => PT + ih - v / ymax * ih;
  const poly = g => `M${X(g.x[0]).toFixed(1)},${Y(0)} ` + g.x.map((v, i) => `L${X(v).toFixed(1)},${Y(g.mass[i]).toFixed(1)}`).join(" ") + ` L${X(g.x.at(-1)).toFixed(1)},${Y(0)} Z`;
  const zx = X(Math.max(xmin, Math.min(0, xmax)));
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Prior and updated effect">
    <path d="${poly(prior)}" fill="${LIGHT}" fill-opacity="0.45" stroke="#7c9fd8" stroke-width="1.4"/>
    <path d="${poly(updated)}" fill="none" stroke="#1d4ed8" stroke-width="2.2"/>
    <line x1="${zx}" y1="${PT}" x2="${zx}" y2="${PT + ih}" stroke="${RED}" stroke-dasharray="4 4"/>
    <text x="${zx + 4}" y="${PT + 12}" fill="${RED}">no effect</text>
    <text x="${PL}" y="${H - 6}">${fmt1(xmin)}</text><text x="${W - PR}" y="${H - 6}" text-anchor="end">${fmt1(xmax)}</text>
    <rect x="${PL}" y="${PT}" width="${iw}" height="${ih}" fill="none" stroke="${GRID}"/></svg>
  <div class="chart-note">Credible distribution of the true effect, in ADAS-Cog points (negative favors high dose). Filled: prior. Outline: updated with pooled data.</div>`;
}

export function bandSVG(band, current, target) {
  if (!Array.isArray(band) || !band.length) return none("Enrollment band needs the full forecast export.");
  const W = 920, H = 220, PL = 44, PR = 14, PT = 12, PB = 26;
  const iw = W - PL - PR, ih = H - PT - PB, n = band.length;
  const ymax = Math.max(target, current + Math.max(...band.map(b => b.p10_p50_p90[2]))) * 1.06;
  const X = i => PL + (n === 1 ? 0 : i / (n - 1)) * iw, Y = v => PT + ih - v / ymax * ih;
  const p = band.map(b => b.p10_p50_p90);
  const top = p.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(current + v[2]).toFixed(1)}`).join("");
  const bot = [...p].reverse().map((v, i) => `L${X(n - 1 - i).toFixed(1)},${Y(current + v[0]).toFixed(1)}`).join("");
  const med = p.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(current + v[1]).toFixed(1)}`).join("");
  const step = Math.max(1, Math.round(n / 8));
  let ticks = "";
  for (let i = 0; i < n; i += step) ticks += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle">+${band[i].week}w</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Enrollment forecast">
    <path d="${top} ${bot} Z" fill="${LIGHT}" fill-opacity="0.35"/>
    <path d="${med}" fill="none" stroke="${BLUE}" stroke-width="2.2"/>
    <line x1="${PL}" y1="${Y(target)}" x2="${PL + iw}" y2="${Y(target)}" stroke="${RED}" stroke-dasharray="5 4"/>
    <text x="${PL + iw - 4}" y="${Y(target) - 5}" text-anchor="end" fill="${RED}">target ${target}</text>
    <line x1="${PL}" y1="${Y(current)}" x2="${PL + iw}" y2="${Y(current)}" stroke="#5d6b7a" stroke-dasharray="2 3"/>
    <text x="${PL + 4}" y="${Y(current) - 5}" fill="#5d6b7a">entered ${current}</text>${ticks}
    <rect x="${PL}" y="${PT}" width="${iw}" height="${ih}" fill="none" stroke="${GRID}"/></svg>
  <div class="chart-note">Predictive cumulative treatment entries after the cutoff. Line: median. Band: 10th to 90th percentile.</div>`;
}

export function distPreviewSVG(g, ref, unit) {
  if (!g) return none("No density to draw.");
  const W = 420, H = 92, PL = 6, PR = 6, PT = 6, PB = 18;
  const iw = W - PL - PR, ih = H - PT - PB;
  const xs = ref ? [...g.x, ...ref.x] : g.x;
  const xmin = Math.min(...xs), xmax = Math.max(...xs);
  const ymax = Math.max(...g.y, ...(ref ? ref.y : [0])) * 1.05 || 1;
  const X = v => PL + (v - xmin) / (xmax - xmin || 1) * iw, Y = v => PT + ih - v / ymax * ih;
  const line = d => d.x.map((v, i) => `${i ? "L" : "M"}${X(v).toFixed(1)},${Y(d.y[i]).toFixed(1)}`).join("");
  const inside = g.x.map((v, i) => [v, g.y[i]]).filter(([v]) => v >= g.q05 && v <= g.q95);
  const shade = inside.length ? `M${X(inside[0][0])},${Y(0)} ` + inside.map(([v, y]) => `L${X(v).toFixed(1)},${Y(y).toFixed(1)}`).join(" ") + ` L${X(inside.at(-1)[0])},${Y(0)} Z` : "";
  const t = v => Math.abs(v) < 1e-6 ? "0" : Math.abs(v) >= 10 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toPrecision(2);
  return `<svg class="dist-preview" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Distribution preview">
    ${ref ? `<path d="${line(ref)}" fill="none" stroke="#b8c2cc" stroke-width="1.3" stroke-dasharray="4 3"/>` : ""}
    <path d="${shade}" fill="${LIGHT}" fill-opacity="0.5"/>
    <path d="${line(g)}" fill="none" stroke="${BLUE}" stroke-width="1.8"/>
    <line x1="${X(g.mean)}" x2="${X(g.mean)}" y1="${PT}" y2="${PT + ih}" stroke="#1d4ed8" stroke-dasharray="2 2"/>
    <text x="${PL}" y="${H - 4}">${t(xmin)}</text><text x="${W - PR}" y="${H - 4}" text-anchor="end">${t(xmax)}</text></svg>`;
}

export function sensTable(sens) {
  if (!sens || !Array.isArray(sens.cells)) return none("Power surface not loaded.");
  const effects = [...new Set(sens.cells.map(c => c.effect))].sort((a, b) => a - b);
  const drops = [...new Set(sens.cells.map(c => c.dropout))].sort((a, b) => a - b);
  const get = (e, d) => sens.cells.find(c => c.effect === e && c.dropout === d);
  const shade = p => `rgba(37,99,235,${(0.06 + 0.8 * Math.min(p, 1)).toFixed(2)})`;
  const m = sens.metadata || {};
  return `<table class="heat"><thead><tr><th>True effect \\ Dropout</th>${drops.map(d => `<th>${(d * 100).toFixed(0)}%</th>`).join("")}</tr></thead><tbody>` +
    effects.map(e => `<tr><th>${e} pts</th>${drops.map(d => {
      const c = get(e, d);
      return c ? `<td style="background:${shade(c.power)};color:${c.power > 0.55 ? "#fff" : "inherit"}" title="MC SE ${(c.mc_se * 100).toFixed(1)} pp">${pct(c.power)}</td>` : `<td>${UNAV}</td>`;
    }).join("")}</tr>`).join("") + `</tbody></table>
  <div class="chart-note">Power: share of repeated synthetic trials that succeed when the true effect and dropout are fixed (target ${esc(m.target)}, ${fmt(m.draws)} draws per cell, ${esc(m.analysis || "")}). Predictive success instead averages over uncertain effects and the remaining trial.</div>`;
}

export function calibChart(cal) {
  if (!cal || !cal.rank_histogram) return none("Calibration not loaded.");
  const counts = cal.rank_histogram.counts;
  const W = 460, H = 110, PT = 8, PB = 12, PL = 6, PR = 6;
  const iw = W - PL - PR, ih = H - PT - PB;
  const max = Math.max(...counts, 1), bw = iw / counts.length, expect = counts.reduce((a, b) => a + b, 0) / counts.length;
  const bars = counts.map((c, i) => `<rect x="${(PL + i * bw).toFixed(1)}" y="${(PT + ih - c / max * ih).toFixed(1)}" width="${Math.max(bw - 1, 1).toFixed(1)}" height="${(c / max * ih).toFixed(1)}" fill="#7c9fd8"/>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%">${bars}
    <line x1="${PL}" y1="${PT + ih - expect / max * ih}" x2="${PL + iw}" y2="${PT + ih - expect / max * ih}" stroke="${RED}" stroke-dasharray="4 3"/></svg>
  <div class="chart-note">Rank histogram from ${esc(cal.replicates)} synthetic trials. Dashed line: uniform expectation. Central 90% coverage ${pct(cal.central_90_percent_coverage)}${pmPP(cal.coverage_mc_se)} pp Monte Carlo SE. ${esc(cal.scope || "")}</div>`;
}

export function countBars(counts) {
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return none();
  const max = Math.max(...entries.map(e => e[1]), 1);
  return entries.map(([k, v]) => `<div class="countbar"><span class="name" title="${esc(k)}">${esc(k)}</span>` +
    `<span class="bar" style="width:${Math.max(1, v / max * 100)}%"></span><span class="n">${fmt(v)}</span></div>`).join("");
}

export function recruitmentChart(weeks, idx) {
  const W = 920, H = 240, PL = 46, PR = 14, PT = 14, PB = 30;
  const iw = W - PL - PR, ih = H - PT - PB;
  const target = weeks[idx].assumed_planned_target || 300;
  const ymax = Math.ceil(Math.max(...weeks.slice(0, idx + 1).map(w => w.cumulative_screened || 0), target, 1) * 1.06);
  const x = i => PL + (weeks.length === 1 ? 0 : i / (weeks.length - 1)) * iw, y = v => PT + ih - v / ymax * ih;
  const path = key => weeks.slice(0, idx + 1).map((w, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(w[key] || 0).toFixed(1)}`).join("");
  let ticks = "", yt = "";
  const step = Math.max(1, Math.round((idx + 1) / 6));
  for (let i = 0; i <= idx; i += step) ticks += `<text x="${x(i)}" y="${PT + ih + 18}" text-anchor="middle">${shortDate(weeks[i].cutoff_date)}</text>`;
  for (let v = 0; v <= ymax; v += Math.max(25, Math.round(ymax / 5 / 25) * 25))
    yt += `<line x1="${PL}" y1="${y(v)}" x2="${PL + iw}" y2="${y(v)}" stroke="#eef1f4"/><text x="${PL - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Cumulative recruitment">${yt}${ticks}
    <line x1="${PL}" y1="${y(target)}" x2="${PL + iw}" y2="${y(target)}" stroke="${RED}" stroke-dasharray="5 4"/>
    <text x="${PL + iw - 4}" y="${y(target) - 5}" text-anchor="end" fill="${RED}">assumed target ${target}</text>
    <path d="${path("cumulative_screened")}" fill="none" stroke="${LIGHT}" stroke-width="1.8"/>
    <path d="${path("cumulative_treatment_entries")}" fill="none" stroke="${BLUE}" stroke-width="2.4"/>
    <circle cx="${x(idx)}" cy="${y(weeks[idx].cumulative_treatment_entries || 0)}" r="4" fill="${BLUE}"/>
    <rect x="${PL}" y="${PT}" width="${iw}" height="${ih}" fill="none" stroke="${GRID}"/></svg>
  <div class="chart-note">Cumulative screened (light) and treatment entries (dark) through the selected cutoff only.</div>`;
}

export function arrivalsChart(weeks, idx) {
  const win = weeks.slice(Math.max(0, idx - 15), idx + 1);
  const W = 920, H = 140, PL = 34, PR = 10, PT = 10, PB = 28;
  const iw = W - PL - PR, ih = H - PT - PB;
  const maxV = Math.max(...win.map(w => Math.max(w.new_screened || 0, w.new_treatment_entries || 0)), 1);
  const bw = iw / win.length, y = v => PT + ih - v / maxV * ih;
  let g = "";
  win.forEach((w, i) => {
    const x0 = PL + i * bw, s = w.new_screened || 0, t = w.new_treatment_entries || 0;
    g += `<rect x="${(x0 + bw * 0.12).toFixed(1)}" y="${y(s).toFixed(1)}" width="${(bw * 0.34).toFixed(1)}" height="${(PT + ih - y(s)).toFixed(1)}" fill="${LIGHT}"/>`;
    g += `<rect x="${(x0 + bw * 0.52).toFixed(1)}" y="${y(t).toFixed(1)}" width="${(bw * 0.34).toFixed(1)}" height="${(PT + ih - y(t)).toFixed(1)}" fill="${BLUE}"/>`;
    if (i === 0 || i === win.length - 1 || i % 5 === 0) g += `<text x="${(x0 + bw / 2).toFixed(1)}" y="${PT + ih + 16}" text-anchor="middle">${shortDate(w.cutoff_date)}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Weekly arrivals">${g}<rect x="${PL}" y="${PT}" width="${iw}" height="${ih}" fill="none" stroke="${GRID}"/></svg>
  <div class="chart-note">New screened (light) and new treatment entries (dark) per week, trailing 16 weeks.</div>`;
}

export function adasChart(rows) {
  if (!rows || !rows.length) return none();
  const sorted = [...rows].sort((a, b) => a.visit_number - b.visit_number);
  const W = 920, H = 200, PL = 40, PR = 10, PT = 12, PB = 54;
  const iw = W - PL - PR, ih = H - PT - PB;
  const ymax = Math.max(...sorted.map(r => (r.mean || 0) + (r.sd || 0)), 10) * 1.1;
  const bw = iw / sorted.length, y = v => PT + ih - Math.max(v, 0) / ymax * ih;
  let g = "";
  sorted.forEach((r, i) => {
    if (!isNum(r.mean)) return;
    const cx = PL + i * bw + bw / 2;
    g += `<rect x="${(cx - bw * 0.3).toFixed(1)}" y="${y(r.mean).toFixed(1)}" width="${(bw * 0.6).toFixed(1)}" height="${(PT + ih - y(r.mean)).toFixed(1)}" fill="#5b8def"/>`;
    if (isNum(r.sd)) {
      const a = y(r.mean + r.sd), b = y(Math.max(r.mean - r.sd, 0));
      g += `<line x1="${cx}" y1="${a}" x2="${cx}" y2="${b}" stroke="#1c2430"/><line x1="${cx - 4}" y1="${a}" x2="${cx + 4}" y2="${a}" stroke="#1c2430"/><line x1="${cx - 4}" y1="${b}" x2="${cx + 4}" y2="${b}" stroke="#1c2430"/>`;
    }
    g += `<text x="${cx}" y="${PT + ih + 14}" text-anchor="end" transform="rotate(-35 ${cx} ${PT + ih + 14})">${esc(r.visit)}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="ADAS-Cog by visit">${g}<rect x="${PL}" y="${PT}" width="${iw}" height="${ih}" fill="none" stroke="${GRID}"/></svg>
  <div class="chart-note">Mean recorded ADAS-Cog total by visit with ±1 SD. Different visits include different patients, so these are not trajectories.</div>`;
}

export function adasTable(rows) {
  if (!rows || !rows.length) return "";
  return `<table><thead><tr><th>Visit</th><th class="num">n</th><th class="num">Mean</th><th class="num">SD</th></tr></thead><tbody>` +
    [...rows].sort((a, b) => a.visit_number - b.visit_number).map(r => `<tr><td>${esc(r.visit)}</td><td class="num">${fmt(r.n)}</td><td class="num">${fmt1(r.mean)}</td><td class="num">${fmt1(r.sd)}</td></tr>`).join("") +
    `</tbody></table>`;
}

// Horizontal bars with Monte Carlo error whiskers; pending entries render as dashed outlines.
export function probBars(items) {
  const W = 560, rowH = 30, PL = 130, PR = 70, H = items.length * rowH + 10;
  const X = p => PL + p * (W - PL - PR);
  let g = "";
  items.forEach((it, i) => {
    const y = 6 + i * rowH;
    g += `<text x="${PL - 8}" y="${y + 15}" text-anchor="end">${esc(it.label)}</text>`;
    g += `<rect x="${PL}" y="${y + 4}" width="${W - PL - PR}" height="16" fill="#f3f5f8"/>`;
    if (isNum(it.p)) {
      g += `<rect x="${PL}" y="${y + 4}" width="${(X(it.p) - PL).toFixed(1)}" height="16" fill="${it.color || BLUE}"/>`;
      if (isNum(it.se)) g += `<line x1="${X(Math.max(0, it.p - 2 * it.se))}" x2="${X(Math.min(1, it.p + 2 * it.se))}" y1="${y + 12}" y2="${y + 12}" stroke="#1c2430" stroke-width="1.4"/>`;
      g += `<text x="${W - PR + 6}" y="${y + 16}">${pct(it.p)}</text>`;
    } else {
      g += `<rect x="${PL}" y="${y + 4}" width="${W - PL - PR}" height="16" fill="none" stroke="#c8cfd8" stroke-dasharray="4 3"/>`;
      g += `<text x="${PL + 8}" y="${y + 16}">pending</text>`;
    }
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W}px">${g}</svg>`;
}
