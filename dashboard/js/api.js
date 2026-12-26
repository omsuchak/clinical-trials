// Client for the frozen dashboard API (17_dashboard_api_contract.md).
async function json(r) {
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || (r.status === 501 || r.status === 404 ? "This needs the local server: python3 dashboard/serve.py" : `Request failed (${r.status})`));
  return body;
}
// Static hosting has no server: fall back to the exported .json copy of each GET route.
const get = path => fetch(path).then(r => r.ok ? r : fetch(path + ".json")).then(json);

export const api = {
  endpoints: () => get("/api/endpoints"),
  presets: () => get("/api/prior-presets"),
  model: () => get("/api/model"),
  forecast: body => fetch("/api/forecast/v2", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(json),
  // Server-sent events: calls onDraw for each simulated trial, resolves with the full v2 response.
  async stream(body, onDraw) {
    const r = await fetch("/api/forecast/v2/stream", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok || !r.body) return json(r);
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "", done = null;
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = (chunk.match(/^event: (.*)$/m) || [])[1], data = (chunk.match(/^data: (.*)$/m) || [])[1];
        if (!ev || !data) continue;
        const payload = JSON.parse(data);
        if (ev === "draw") onDraw(payload);
        else if (ev === "done") done = payload;
        else if (ev === "error") throw new Error(payload.error);
      }
    }
    if (!done) throw new Error("The simulation stream ended early");
    return done;
  },
};
