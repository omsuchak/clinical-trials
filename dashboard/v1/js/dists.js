const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

export function lgamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < LANCZOS.length; i++) x += LANCZOS[i] / (z + i + 1);
  const t = z + LANCZOS.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

export function pdf(family, p, x) {
  switch (family) {
    case "normal":
      return Math.exp(-((x - p.mean) ** 2) / (2 * p.sd ** 2)) / (p.sd * Math.sqrt(2 * Math.PI));
    case "gamma":
      return x <= 0 ? 0 : Math.exp(p.shape * Math.log(p.rate) + (p.shape - 1) * Math.log(x) - p.rate * x - lgamma(p.shape));
    case "beta":
      return x <= 0 || x >= 1 ? 0 : Math.exp((p.alpha - 1) * Math.log(x) + (p.beta - 1) * Math.log(1 - x) - (lgamma(p.alpha) + lgamma(p.beta) - lgamma(p.alpha + p.beta)));
    default:
      return 0;
  }
}

export function moments(family, p) {
  switch (family) {
    case "normal": return { mean: p.mean, sd: p.sd };
    case "gamma": return { mean: p.shape / p.rate, sd: Math.sqrt(p.shape) / p.rate };
    case "beta": {
      const s = p.alpha + p.beta;
      return { mean: p.alpha / s, sd: Math.sqrt(p.alpha * p.beta / (s * s * (s + 1))) };
    }
    case "fixed": return { mean: p.value, sd: 0 };
    default: return { mean: null, sd: null };
  }
}

export function valid(family, p) {
  const pos = v => typeof v === "number" && Number.isFinite(v) && v > 0;
  switch (family) {
    case "normal": return Number.isFinite(p.mean) && pos(p.sd);
    case "gamma": return pos(p.shape) && pos(p.rate);
    case "beta": return pos(p.alpha) && pos(p.beta);
    case "fixed": return p.value === null || Number.isFinite(p.value);
    default: return true;
  }
}

function range(family, p) {
  const m = moments(family, p);
  if (family === "normal") return [m.mean - 4.5 * m.sd, m.mean + 4.5 * m.sd];
  if (family === "gamma") return [1e-9, m.mean + 6 * m.sd];
  if (family === "beta") return [1e-4, 1 - 1e-4];
  return [0, 1];
}

// Grid density with numeric CDF, used only to draw and summarize the prior the analyst selected.
export function grid(family, p, n = 241, xr = null) {
  if (!["normal", "gamma", "beta"].includes(family) || !valid(family, p)) return null;
  const [lo, hi] = xr || range(family, p);
  const x = Array.from({ length: n }, (_, i) => lo + (hi - lo) * i / (n - 1));
  const y = x.map(v => pdf(family, p, v));
  const cdf = [0];
  for (let i = 1; i < n; i++) cdf.push(cdf[i - 1] + (y[i] + y[i - 1]) / 2 * (x[i] - x[i - 1]));
  const total = cdf[n - 1] || 1;
  const q = prob => {
    const t = prob * total;
    for (let i = 1; i < n; i++) if (cdf[i] >= t) {
      const f = (t - cdf[i - 1]) / ((cdf[i] - cdf[i - 1]) || 1);
      return x[i - 1] + f * (x[i] - x[i - 1]);
    }
    return x[n - 1];
  };
  return { x, y, q05: q(0.05), q50: q(0.5), q95: q(0.95), ...moments(family, p) };
}

const n = v => (Math.abs(v) >= 100 || Number.isInteger(v)) ? String(v).replace("-", "−") : String(+v.toPrecision(4)).replace("-", "−");

export function notation(family, p) {
  switch (family) {
    case "normal": return `Normal(${n(p.mean)}, ${n(p.sd)}²)`;
    case "gamma": return `Gamma(shape ${n(p.shape)}, rate ${n(p.rate)})`;
    case "beta": return `Beta(${n(p.alpha)}, ${n(p.beta)})`;
    case "fixed": return p.value === null || p.value === undefined ? "Not applicable" : `Fixed at ${n(p.value)}`;
    case "policy": return `Stop at ${p.target} entries or ${p.horizon_weeks ? p.horizon_weeks + " additional weeks" : "a calendar limit to be specified"}`;
    default: return "";
  }
}

export const PARAM_FIELDS = {
  normal: [["mean", "Mean"], ["sd", "SD"]],
  gamma: [["shape", "Shape"], ["rate", "Rate"]],
  beta: [["alpha", "α"], ["beta", "β"]],
  fixed: [["value", "Value"]],
  policy: [["target", "Target entries"], ["horizon_weeks", "Calendar limit (weeks)"]],
};
