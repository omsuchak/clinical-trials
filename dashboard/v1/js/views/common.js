import { esc } from "../fmt.js";
import { state } from "../state.js";

export const STATUS = {
  ok: ["On track", "st-ok"],
  review: ["Review", "st-review"],
  flag: ["Flag", "st-flag"],
  insufficient: ["Insufficient data", "st-gray"],
  pending: ["Status pending", "st-pending"],
  conditional: ["Conditional on priors", "st-cond"],
};

export function chip(status, title = "") {
  const [label, cls] = STATUS[status] || STATUS.pending;
  return `<span class="chip ${cls}" title="${esc(title)}">${label}</span>`;
}

const SRC = { observed: "Observed", model: "Model", assumption: "Assumption", pending: "Pending", export: "Health export" };
export function srcTag(src) {
  return `<span class="src src-${src}">${SRC[src] || esc(src)}</span>`;
}

export function pendingBlock(title, reason, expects) {
  return `<div class="pending-block"><div class="pb-title">${esc(title)}</div>
    <div class="pb-reason">${esc(reason)}</div>${expects ? `<div class="pb-expect">Expected from <code>${esc(expects)}</code></div>` : ""}</div>`;
}

export function section(key, title, body, hint = "") {
  return `<details class="section" data-key="${esc(key)}"${state.open.has(key) ? " open" : ""}>
    <summary><span>${esc(title)}</span>${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</summary>
    <div class="section-body">${body}</div></details>`;
}

export function miniCard(label, value, sub = "") {
  return `<div class="card"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div>`;
}
