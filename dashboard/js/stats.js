const L = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

function lgamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < L.length; i++) x += L[i] / (z + i + 1);
  const t = z + L.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

export const DIST = {
  normal: {
    pdf: (p, x) => Math.exp(-((x - p.mean) ** 2) / (2 * p.sd ** 2)) / (p.sd * Math.sqrt(2 * Math.PI)),
    mean: p => p.mean, sd: p => p.sd,
    span: p => [p.mean - 4.5 * p.sd, p.mean + 4.5 * p.sd],
    label: p => `Normal(${sig(p.mean)}, ${sig(p.sd)}²)`,
  },
  gamma: {
    pdf: (p, x) => x <= 0 ? 0 : Math.exp(p.shape * Math.log(p.rate) + (p.shape - 1) * Math.log(x) - p.rate * x - lgamma(p.shape)),
    mean: p => p.shape / p.rate, sd: p => Math.sqrt(p.shape) / p.rate,
    span: p => [Math.max(0, p.shape / p.rate - 5 * Math.sqrt(p.shape) / p.rate), p.shape / p.rate + 6 * Math.sqrt(p.shape) / p.rate],
    label: p => `Gamma(${sig(p.shape)}, ${sig(p.rate)})`,
  },
  beta: {
    pdf: (p, x) => x <= 0 || x >= 1 ? 0 : Math.exp((p.alpha - 1) * Math.log(x) + (p.beta - 1) * Math.log(1 - x) - (lgamma(p.alpha) + lgamma(p.beta) - lgamma(p.alpha + p.beta))),
    mean: p => p.alpha / (p.alpha + p.beta),
    sd: p => { const s = p.alpha + p.beta; return Math.sqrt(p.alpha * p.beta / (s * s * (s + 1))); },
    span: () => [0.0005, 0.9995],
    label: p => `Beta(${sig(p.alpha)}, ${sig(p.beta)})`,
  },
};

function sig(v) { return String(+(+v).toPrecision(4)).replace(/^-/, "−"); }

// Density on a grid with numeric quantiles. scale rescales x (e.g. per 100 person-weeks).
export function curve(family, p, lo, hi, scale = 1, n = 301) {
  const d = DIST[family];
  const x = Array.from({ length: n }, (_, i) => lo + (hi - lo) * i / (n - 1));
  const y = x.map(v => d.pdf(p, v));
  const cdf = [0];
  for (let i = 1; i < n; i++) cdf.push(cdf[i - 1] + (y[i] + y[i - 1]) / 2 * (x[i] - x[i - 1]));
  const tot = cdf[n - 1] || 1;
  const q = pr => { for (let i = 1; i < n; i++) if (cdf[i] >= pr * tot) { const f = (pr * tot - cdf[i - 1]) / ((cdf[i] - cdf[i - 1]) || 1); return (x[i - 1] + f * (x[i] - x[i - 1])) * scale; } return x[n - 1] * scale; };
  return { x: x.map(v => v * scale), y, mean: d.mean(p) * scale, q05: q(0.05), q95: q(0.95) };
}

export function span(family, ...ps) {
  const s = ps.map(p => DIST[family].span(p));
  return [Math.min(...s.map(r => r[0])), Math.max(...s.map(r => r[1]))];
}

export function normalBelow0(p) {
  const z = -p.mean / p.sd, t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989423 * Math.exp(-z * z / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - tail : tail;
}

const erf = z => {
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const v = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return z < 0 ? -v : v;
};

// Mean, SD and median of a grid distribution, and its largest CDF gap from a normal with the same mean and SD.
export function normalFit(x, mass) {
  const total = mass.reduce((a, b) => a + b, 0), m = mass.map(v => v / total);
  const mean = m.reduce((a, v, i) => a + v * x[i], 0);
  const sd = Math.sqrt(m.reduce((a, v, i) => a + v * (x[i] - mean) ** 2, 0));
  let c = 0, gap = 0, median = null;
  x.forEach((v, i) => {
    const mid = c + m[i] / 2; c += m[i];
    if (median === null && mid >= 0.5) median = v;
    gap = Math.max(gap, Math.abs(mid - 0.5 * (1 + erf((v - mean) / (sd * Math.SQRT2)))));
  });
  return { mean, sd, median, gap };
}
