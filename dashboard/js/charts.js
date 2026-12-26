import { esc, isNum, int, dec } from "./fmt.js";

export const C = { ink: "#111827", muted: "#6b7280", faint: "#9ca3af", grid: "#f0f1f3", axis: "#e5e7eb",
  accent: "#2563eb", accentSoft: "#bfd3fb", prior: "#d1d5db", warn: "#d97706" };

function ticks(lo, hi, n = 4) {
  const span = hi - lo || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= n) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

function frame(W, H, m) { return { W, H, m, iw: W - m.l - m.r, ih: H - m.t - m.b }; }

function yAxis(f, Y, vals, fmt) {
  return vals.map(v => `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="${C.grid}"/>` +
    `<text x="${f.m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${fmt(v)}</text>`).join("");
}

const path = (pts) => {
  let d = "", pen = false;
  for (const [x, y] of pts) { if (isNum(y)) { d += `${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`; pen = true; } else pen = false; }
  return d;
};

// Time series over weekly cutoffs. labels: array of short x labels, one per point.
export function lineChart({ series, labels, height = 220, yMin = 0, yMax = null, yFmt = int, refs = [], aria = "" }) {
  const f = frame(760, height, { l: 44, r: 16, t: 12, b: 28 });
  const n = labels.length;
  const all = series.flatMap(s => s.values.filter(isNum)).concat(refs.map(r => r.y));
  const hi = yMax ?? Math.max(...all, 1) * 1.08, lo = yMin;
  const X = i => f.m.l + (n <= 1 ? f.iw / 2 : i / (n - 1) * f.iw), Y = v => f.m.t + f.ih - (v - lo) / (hi - lo) * f.ih;
  const xt = [];
  const k = Math.max(1, Math.ceil(n / 6));
  for (let i = 0; i < n; i += k) xt.push(i);
  let g = yAxis(f, Y, ticks(lo, hi), yFmt);
  g += xt.map(i => `<text x="${X(i)}" y="${f.H - 8}" text-anchor="middle">${esc(labels[i])}</text>`).join("");
  g += refs.map(r => `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${Y(r.y)}" y2="${Y(r.y)}" stroke="${r.color || C.faint}" stroke-dasharray="4 4"/>` +
    `<text x="${f.W - f.m.r}" y="${Y(r.y) - 6}" text-anchor="end" fill="${r.color || C.muted}">${esc(r.label)}</text>`).join("");
  for (const s of series) {
    g += `<path d="${path(s.values.map((v, i) => [X(i), isNum(v) ? Y(v) : null]))}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`;
    const last = s.values.length - 1;
    if (s.endDot && isNum(s.values[last])) g += `<circle cx="${X(last)}" cy="${Y(s.values[last])}" r="3.5" fill="${s.color}"/>`;
  }
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img" aria-label="${esc(aria)}">${g}</svg>`;
}

// Forecast fan: cumulative entries after the cutoff, 10th to 90th percentile.
export function bandChart({ band, start, target, height = 200 }) {
  if (!Array.isArray(band) || !band.length) return "";
  const f = frame(760, height, { l: 44, r: 16, t: 12, b: 28 });
  const n = band.length + 1;
  const pts = [[start, start, start], ...band.map(b => b.p10_p50_p90.map(v => v + start))];
  const hi = Math.max(target, ...pts.map(p => p[2])) * 1.06, lo = Math.min(start, target) * 0.9;
  const X = i => f.m.l + i / (n - 1) * f.iw, Y = v => f.m.t + f.ih - (v - lo) / (hi - lo) * f.ih;
  const top = pts.map((p, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(p[2]).toFixed(1)}`).join("");
  const bot = pts.map((p, i) => [i, p]).reverse().map(([i, p]) => `L${X(i).toFixed(1)},${Y(p[0]).toFixed(1)}`).join("");
  const k = Math.ceil(n / 6);
  let g = yAxis(f, Y, ticks(lo, hi), int);
  for (let i = 0; i < n; i += k) g += `<text x="${X(i)}" y="${f.H - 8}" text-anchor="middle">${i ? `+${i} wk` : "now"}</text>`;
  g += `<path d="${top}${bot}Z" fill="${C.accentSoft}" opacity="0.6"/>`;
  g += `<path d="${path(pts.map((p, i) => [X(i), Y(p[1])]))}" fill="none" stroke="${C.accent}" stroke-width="2"/>`;
  g += `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${Y(target)}" y2="${Y(target)}" stroke="${C.faint}" stroke-dasharray="4 4"/><text x="${f.W - f.m.r}" y="${Y(target) - 6}" text-anchor="end">target ${target}</text>`;
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img" aria-label="Enrollment forecast">${g}</svg>`;
}

export function histogram({ hist, marker = null, markerLabel = "", xFmt = v => dec(v), height = 170, color = C.accent }) {
  if (!hist || !Array.isArray(hist.counts)) return "";
  const f = frame(760, height, { l: 16, r: 16, t: 16, b: 28 });
  const e = hist.edges, lo = e[0], hi = e[e.length - 1], max = Math.max(...hist.counts, 1);
  const X = v => f.m.l + (v - lo) / (hi - lo) * f.iw;
  let g = hist.counts.map((c, i) => {
    const h = c / max * f.ih;
    return `<rect x="${X(e[i]) + 0.5}" y="${f.m.t + f.ih - h}" width="${Math.max(X(e[i + 1]) - X(e[i]) - 1, 1)}" height="${h}" fill="${color}" opacity="0.75"/>`;
  }).join("");
  g += ticks(lo, hi, 6).map(v => `<text x="${X(v)}" y="${f.H - 8}" text-anchor="middle">${xFmt(v)}</text>`).join("");
  if (isNum(marker) && marker >= lo && marker <= hi)
    g += `<line x1="${X(marker)}" x2="${X(marker)}" y1="${f.m.t - 6}" y2="${f.m.t + f.ih}" stroke="${C.ink}" stroke-dasharray="3 3"/><text x="${X(marker) + 5}" y="${f.m.t + 4}" fill="${C.ink}">${esc(markerLabel)}</text>`;
  g += `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${f.m.t + f.ih}" y2="${f.m.t + f.ih}" stroke="${C.axis}"/>`;
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img">${g}</svg>`;
}

// Prior (filled gray) and updated (blue line) densities on shared x and y axes.
export function densityPair({ prior, post, marker = null, markerLabel = "", xFmt = v => dec(v), height = 120, means = null }) {
  const f = frame(560, height, { l: 10, r: 10, t: 14, b: 24 });
  const lo = Math.min(prior.x[0], post ? post.x[0] : Infinity), hi = Math.max(prior.x.at(-1), post ? post.x.at(-1) : -Infinity);
  const X = v => f.m.l + (v - lo) / (hi - lo) * f.iw;
  // Shared vertical scale: both curves are densities (or grid masses) on the same x grid, so heights compare directly.
  const top = Math.max(...prior.y, ...(post ? post.y : [0])) || 1;
  const shape = (c) => c.x.map((v, i) => [X(v), f.m.t + f.ih - c.y[i] / top * f.ih]);
  const pp = shape(prior);
  let g = `<path d="M${pp[0][0]},${f.m.t + f.ih}${pp.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("")}L${pp.at(-1)[0]},${f.m.t + f.ih}Z" fill="${C.prior}" opacity="0.7"/>`;
  if (post) g += `<path d="${path(shape(post))}" fill="none" stroke="${C.accent}" stroke-width="2.2"/>`;
  if (isNum(marker) && marker >= lo && marker <= hi)
    g += `<line x1="${X(marker)}" x2="${X(marker)}" y1="${f.m.t - 8}" y2="${f.m.t + f.ih}" stroke="${C.ink}" stroke-dasharray="3 3"/><text x="${X(marker) + 5}" y="${f.m.t + 2}" fill="${C.ink}">${esc(markerLabel)}</text>`;
  // Prior and updated means: a stem from the axis up to each curve.
  if (means) {
    const at = (c, v) => { const i = c.x.findIndex(x => x >= v); if (i <= 0) return c.y[Math.max(i, 0)] || 0; const t = (v - c.x[i - 1]) / (c.x[i] - c.x[i - 1]); return c.y[i - 1] + t * (c.y[i] - c.y[i - 1]); };
    const stem = (c, v, color) => isNum(v) && c && v >= lo && v <= hi ? `<line x1="${X(v)}" x2="${X(v)}" y1="${f.m.t + f.ih}" y2="${f.m.t + f.ih - at(c, v) / top * f.ih}" stroke="${color}" stroke-width="1.6"/><circle cx="${X(v)}" cy="${f.m.t + f.ih - at(c, v) / top * f.ih}" r="2.6" fill="${color}"/>` : "";
    g += stem(prior, means[0], C.muted) + stem(post, means[1], C.accent);
  }
  g += `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${f.m.t + f.ih}" y2="${f.m.t + f.ih}" stroke="${C.axis}"/>`;
  g += ticks(lo, hi, 5).map(v => `<text x="${X(v)}" y="${f.H - 6}" text-anchor="middle">${xFmt(v)}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img">${g}</svg>`;
}

export function bars(items, { fmt = int } = {}) {
  if (!items.length) return `<p class="empty">None recorded</p>`;
  const max = Math.max(...items.map(i => i.value), 1);
  return `<div class="bars">${items.map(i => `<div class="bar-row"><span class="bar-label">${esc(i.label)}</span>
    <span class="bar-track"><span class="bar-fill" style="width:${i.value / max * 100}%"></span></span><span class="bar-value">${fmt(i.value)}</span></div>`).join("")}</div>`;
}

// Category means with 95% confidence intervals and sample sizes.
export function meanChart({ points, height = 190, yFmt = v => Number.isInteger(v) ? String(v) : dec(v, 1) }) {
  if (!points.length) return "";
  const f = frame(440, height, { l: 34, r: 12, t: 12, b: 40 });
  const lo95 = p => p.mean - 1.96 * p.sd / Math.sqrt(p.n), hi95 = p => p.mean + 1.96 * p.sd / Math.sqrt(p.n);
  const vals = points.flatMap(p => isNum(p.sd) && p.n > 1 ? [lo95(p), hi95(p)] : [p.mean]);
  const pad = (Math.max(...vals) - Math.min(...vals)) * 0.25 || 2;
  const lo = Math.floor((Math.min(...vals) - pad) / 2) * 2, hi = Math.ceil((Math.max(...vals) + pad) / 2) * 2;
  const X = i => f.m.l + (i + 0.5) / points.length * f.iw, Y = v => f.m.t + f.ih - (v - lo) / (hi - lo) * f.ih;
  let g = yAxis(f, Y, ticks(lo, hi, 4).filter(Number.isInteger), yFmt);
  g += `<path d="${path(points.map((p, i) => [X(i), Y(p.mean)]))}" fill="none" stroke="${C.accentSoft}" stroke-width="2"/>`;
  points.forEach((p, i) => {
    if (isNum(p.sd) && p.n > 1) g += `<line x1="${X(i)}" x2="${X(i)}" y1="${Y(lo95(p))}" y2="${Y(hi95(p))}" stroke="${C.accent}" stroke-width="1.5"/>`;
    g += `<circle cx="${X(i)}" cy="${Y(p.mean)}" r="4" fill="${C.accent}"/>`;
    g += `<text x="${X(i)}" y="${f.H - 22}" text-anchor="middle" fill="${C.ink}">${esc(p.label)}</text><text x="${X(i)}" y="${f.H - 8}" text-anchor="middle">n = ${int(p.n)}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img">${g}</svg>`;
}

// Single prior density with its central 90% shaded, for the prior builder.
export function priorPreview({ c, xFmt = v => dec(v), height = 86, marker = null, markerLabel = "" }) {
  const f = frame(520, height, { l: 8, r: 8, t: 10, b: 22 });
  const lo = c.x[0], hi = c.x.at(-1), m = Math.max(...c.y) || 1;
  const X = v => f.m.l + (v - lo) / (hi - lo || 1) * f.iw, Y = v => f.m.t + f.ih - v / m * f.ih;
  const pts = c.x.map((v, i) => [X(v), Y(c.y[i])]);
  const inner = c.x.map((v, i) => [v, i]).filter(([v]) => v >= c.q05 && v <= c.q95).map(([v, i]) => [X(v), Y(c.y[i])]);
  let g = inner.length ? `<path d="M${inner[0][0]},${Y(0)}${inner.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("")}L${inner.at(-1)[0]},${Y(0)}Z" fill="${C.accentSoft}" opacity="0.7"/>` : "";
  g += `<path d="${path(pts)}" fill="none" stroke="${C.accent}" stroke-width="1.8"/>`;
  g += `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${Y(0)}" y2="${Y(0)}" stroke="${C.axis}"/>`;
  if (isNum(marker) && marker >= lo && marker <= hi)
    g += `<line x1="${X(marker)}" x2="${X(marker)}" y1="${f.m.t - 6}" y2="${Y(0)}" stroke="${C.ink}" stroke-dasharray="3 3"/><text x="${X(marker) + 4}" y="${f.m.t + 2}" fill="${C.ink}">${esc(markerLabel)}</text>`;
  g += ticks(lo, hi, 5).map(v => `<text x="${X(v)}" y="${f.H - 6}" text-anchor="middle">${xFmt(v)}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img">${g}</svg>`;
}


// Several prior densities on one axis (effect preset editor). curves: [{c, color, width, label}]
export function priorCurves({ curves, xFmt = v => dec(v), height = 120, marker = null, markerLabel = "" }) {
  const f = frame(520, height, { l: 8, r: 8, t: 12, b: 22 });
  const lo = Math.min(...curves.map(k => k.c.x[0])), hi = Math.max(...curves.map(k => k.c.x.at(-1)));
  const top = Math.max(...curves.flatMap(k => k.c.y)) || 1;
  const X = v => f.m.l + (v - lo) / (hi - lo || 1) * f.iw, Y = v => f.m.t + f.ih - v / top * f.ih;
  let g = `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${Y(0)}" y2="${Y(0)}" stroke="${C.axis}"/>`;
  if (isNum(marker) && marker >= lo && marker <= hi)
    g += `<line x1="${X(marker)}" x2="${X(marker)}" y1="${f.m.t - 6}" y2="${Y(0)}" stroke="${C.ink}" stroke-dasharray="3 3"/><text x="${X(marker) + 4}" y="${f.m.t + 2}" fill="${C.ink}">${esc(markerLabel)}</text>`;
  for (const k of curves) g += `<path d="${path(k.c.x.map((v, i) => [X(v), Y(k.c.y[i])]))}" fill="none" stroke="${k.color}" stroke-width="${k.width || 1.6}"/>`;
  g += ticks(lo, hi, 6).map(v => `<text x="${X(v)}" y="${f.H - 6}" text-anchor="middle">${xFmt(v)}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img">${g}</svg>`;
}


// Running success rate over simulated trials, with a ±2 Monte Carlo SE band. total sets the x-axis length.
export function convergenceChart({ wins, total, height = 190 }) {
  const f = frame(520, height, { l: 40, r: 14, t: 12, b: 26 });
  const n = wins.length, N = Math.max(total || n, 1);
  const X = k => f.m.l + k / N * f.iw, Y = v => f.m.t + f.ih - v * f.ih;
  let g = yAxis(f, Y, [0, 0.25, 0.5, 0.75, 1], v => Math.round(v * 100) + "%");
  g += [0, Math.round(N / 2), N].map(k => `<text x="${X(k)}" y="${f.H - 8}" text-anchor="middle">${k.toLocaleString("en-US")}</text>`).join("");
  if (n) {
    const step = Math.max(1, Math.floor(n / 260)), pts = [];
    let wins_ = 0;
    for (let k = 1; k <= n; k++) {
      wins_ += wins[k - 1] ? 1 : 0;
      if (k % step === 0 || k === n) { const r = wins_ / k, se = Math.sqrt(Math.max(r * (1 - r), 0.25 / k) / k); pts.push([k, r, se]); }
    }
    const up = pts.map(([k, r, se]) => `${X(k).toFixed(1)},${Y(Math.min(1, r + 2 * se)).toFixed(1)}`);
    const lo = pts.map(([k, r, se]) => `${X(k).toFixed(1)},${Y(Math.max(0, r - 2 * se)).toFixed(1)}`).reverse();
    g += `<path d="M${up.join("L")}L${lo.join("L")}Z" fill="${C.accentSoft}" opacity="0.55"/>`;
    g += `<path d="M${pts.map(([k, r]) => `${X(k).toFixed(1)},${Y(r).toFixed(1)}`).join("L")}" fill="none" stroke="${C.accent}" stroke-width="2"/>`;
    const [k, r] = pts.at(-1);
    g += `<circle cx="${X(k)}" cy="${Y(r)}" r="3.5" fill="${C.accent}"/><text x="${Math.min(X(k) + 6, f.W - f.m.r - 30)}" y="${Y(r) - 8}" fill="${C.ink}">${Math.round(r * 1000) / 10}%</text>`;
  }
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img" aria-label="Success probability as trials accumulate">${g}</svg>`;
}

// Histogram of final effect estimates, stacked by whether each simulated trial succeeded.
export function splitHistogram({ values, flags, height = 190, xFmt = v => dec(v, 1), bins = 30 }) {
  const f = frame(520, height, { l: 10, r: 10, t: 12, b: 26 });
  const pairs = values.map((v, i) => [v, flags[i]]).filter(([v]) => isNum(v));
  if (!pairs.length) return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}"></svg>`;
  let lo = Math.min(...pairs.map(p => p[0]), 0), hi = Math.max(...pairs.map(p => p[0]), 0);
  const pad = (hi - lo) * 0.05 || 1; lo = Math.floor(lo - pad); hi = Math.ceil(hi + pad);
  const w = (hi - lo) / bins, yes = new Array(bins).fill(0), no = new Array(bins).fill(0);
  for (const [v, s] of pairs) { const b = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / w))); (s ? yes : no)[b]++; }
  const max = Math.max(...yes.map((y, i) => y + no[i]), 1);
  const X = v => f.m.l + (v - lo) / (hi - lo) * f.iw, H = c => c / max * f.ih, base = f.m.t + f.ih;
  let g = "";
  for (let i = 0; i < bins; i++) {
    const x = X(lo + i * w) + 0.5, bw = Math.max(X(lo + (i + 1) * w) - X(lo + i * w) - 1, 1);
    if (yes[i]) g += `<rect x="${x}" y="${base - H(yes[i])}" width="${bw}" height="${H(yes[i])}" fill="${C.accent}"/>`;
    if (no[i]) g += `<rect x="${x}" y="${base - H(yes[i]) - H(no[i])}" width="${bw}" height="${H(no[i])}" fill="${C.prior}"/>`;
  }
  g += `<line x1="${X(0)}" x2="${X(0)}" y1="${f.m.t - 4}" y2="${base}" stroke="${C.ink}" stroke-dasharray="3 3"/><text x="${X(0) + 4}" y="${f.m.t + 6}" fill="${C.ink}">no difference</text>`;
  g += `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${base}" y2="${base}" stroke="${C.axis}"/>`;
  g += ticks(lo, hi, 6).map(v => `<text x="${X(v)}" y="${f.H - 8}" text-anchor="middle">${xFmt(v)}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img" aria-label="Final effect estimates">${g}</svg>`;
}


// Small labelled column chart for hover cards (counts per category).
export function miniBars({ labels, values, height = 120, title = "" }) {
  const f = frame(300, height, { l: 6, r: 6, t: title ? 30 : 14, b: 30 });
  const max = Math.max(...values, 1), n = values.length, slot = f.iw / n, bw = Math.max(slot * 0.72, 2), base = f.m.t + f.ih;
  let g = title ? `<text x="${f.m.l}" y="12" fill="${C.ink}" font-weight="600">${esc(title)}</text>` : "";
  values.forEach((v, i) => {
    const x = f.m.l + slot * i + (slot - bw) / 2, h = v / max * f.ih;
    g += `<rect x="${x}" y="${base - h}" width="${bw}" height="${h}" rx="1.5" fill="${C.accent}"/>`;
    if (v) g += `<text x="${x + bw / 2}" y="${base - h - 3}" text-anchor="middle" font-size="9">${v}</text>`;
    g += `<text x="${x + bw / 2}" y="${f.H - 16}" text-anchor="middle" font-size="9">${esc(labels[i])}</text>`;
  });
  g += `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${base}" y2="${base}" stroke="${C.axis}"/>`;
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img">${g}</svg>`;
}

// Power curve: chance of success (y, 0-100%) against the size of the true effect (x, evenly spaced labels).
export function powerCurveChart({ labels, lines, marker = null, markerLabel = "", ref = 0.8, height = 230 }) {
  const f = frame(760, height, { l: 44, r: 16, t: 14, b: 40 });
  const n = labels.length, X = i => f.m.l + i / (n - 1) * f.iw, Y = v => f.m.t + f.ih - v * f.ih;
  let g = yAxis(f, Y, [0, .2, .4, .6, .8, 1], v => `${Math.round(v * 100)}%`);
  g += labels.map((l, i) => `<text x="${X(i)}" y="${f.H - 22}" text-anchor="middle">${esc(l)}</text>`).join("");
  if (ref !== null) g += `<line x1="${f.m.l}" x2="${f.W - f.m.r}" y1="${Y(ref)}" y2="${Y(ref)}" stroke="${C.faint}" stroke-dasharray="4 4"/>` +
    `<text x="${f.m.l + 4}" y="${Y(ref) - 5}" fill="${C.muted}">${Math.round(ref * 100)}% power</text>`;
  if (marker !== null) g += `<line x1="${X(marker)}" x2="${X(marker)}" y1="${f.m.t}" y2="${f.m.t + f.ih}" stroke="${C.ink}" stroke-dasharray="3 3" opacity="0.6"/>` +
    `<text x="${X(marker) + 5}" y="${f.m.t + f.ih - 8}" fill="${C.ink}">${esc(markerLabel)}</text>`;
  for (const s of lines) {
    g += `<path d="${path(s.values.map((v, i) => [X(i), isNum(v) ? Y(v) : null]))}" fill="none" stroke="${s.color}" stroke-width="2.2"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`;
    g += s.values.map((v, i) => isNum(v) ? `<circle cx="${X(i)}" cy="${Y(v)}" r="3" fill="${s.color}"/>` : "").join("");
  }
  return `<svg class="chart" viewBox="0 0 ${f.W} ${f.H}" role="img" aria-label="Power curve">${g}</svg>`;
}
