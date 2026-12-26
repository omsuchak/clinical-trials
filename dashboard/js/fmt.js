export const isNum = v => typeof v === "number" && Number.isFinite(v);
export const NA = "—";

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const minus = s => s.replace(/^-/, "−");
export const int = v => isNum(v) ? minus(Math.round(v).toLocaleString("en-US")) : NA;
export const dec = (v, d = 1) => isNum(v) ? minus(v.toFixed(d)) : NA;
export const pct = (p, d = 0) => isNum(p) ? (p * 100).toFixed(d) + "%" : NA;
export const range = (a, b, f = dec) => isNum(a) && isNum(b) ? `${f(a)} to ${f(b)}` : NA;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function longDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
export function monthYear(iso) {
  const [y, m] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${String(y).slice(2)}`;
}
