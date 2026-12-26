export const UNAV = "unavailable";

export const isNum = v => typeof v === "number" && Number.isFinite(v);

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export const fmt = v => isNum(v) ? v.toLocaleString("en-US") : UNAV;
export const fmt0 = v => isNum(v) ? Math.round(v).toLocaleString("en-US") : UNAV;
export const fmt1 = v => isNum(v) ? v.toFixed(1) : UNAV;
export const fmt2 = v => isNum(v) ? v.toFixed(2) : UNAV;

export function num(v, digits = 2) {
  if (!isNum(v)) return UNAV;
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 100) return v.toFixed(0);
  if (a >= 1) return v.toFixed(digits);
  return v.toPrecision(Math.max(2, digits));
}

export const pct = (p, d = 1) => isNum(p) ? (p * 100).toFixed(d) + "%" : UNAV;

export const pmPP = se => isNum(se) ? ` ±${(se * 100).toFixed(1)}` : "";

export function pctSE(o) {
  return o && isNum(o.p) ? pct(o.p) + pmPP(o.mc_se) : UNAV;
}

export function interval(arr, f = fmt1) {
  return Array.isArray(arr) && arr.length === 2 && isNum(arr[0]) && isNum(arr[1]) ? `${f(arr[0])} to ${f(arr[1])}` : UNAV;
}

export function signed(v, f = fmt1) {
  if (!isNum(v)) return UNAV;
  return (v > 0 ? "+" : v < 0 ? "−" : "±") + f(Math.abs(v));
}

export const shortDate = d => d ? d.slice(2) : "";

export function addDays(iso, days) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  return d.toISOString().slice(0, 10);
}
