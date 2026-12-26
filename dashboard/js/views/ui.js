import { esc } from "../fmt.js";

export const info = text => `<span class="info" tabindex="0" data-tip="${esc(text)}">i</span>`;

export function legendItem(label, { color, kind = "" } = {}) {
  return `<span class="legend-item"><span class="key ${kind}"${color ? ` style="--c:${color}"` : ""} aria-hidden="true"></span><span>${esc(label)}</span></span>`;
}

export function kpi(label, value, sub = "", delta = "", kind = "") {
  return `<div class="kpi"><div class="kpi-label">${esc(label)}${kind ? `<span class="kind">${esc(kind)}</span>` : ""}</div>
    <div class="kpi-value">${esc(value)}${delta ? `<span class="kpi-delta">${esc(delta)}</span>` : ""}</div>
    ${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ""}</div>`;
}

export function panel(title, body, { aside = "", tip = "", cls = "" } = {}) {
  return `<section class="panel ${cls}"><header><h3>${esc(title)}${tip ? info(tip) : ""}</h3>${aside ? `<span class="aside">${aside}</span>` : ""}</header>${body}</section>`;
}
