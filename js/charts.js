// =====================================================================
// charts.js: live charts of the run over simulated time (plain SVG, no library)
//   1. Where the drones are (stacked area)   2. Missions waiting (line)
//   3. Hottest battery cell (line + 35 degC cooling limit)   4. Cost so far (line)
// Colours: validated dark categorical palette (dataviz skill, checked on surface #172025):
//   stack order flying, ready, charging, cooling/warming, waiting passes CVD and normal-vision floors.
// =====================================================================

const HIST_DT = 60;                    // record one sample per simulated minute
const HIST_MAX = 24 * 60;              // keep the last 24 simulated hours

const STATE_SERIES = [                 // bottom to top of the stack; order is part of the validation
  { key: "fly",   label: "Flying",          color: "#d28e05" },
  { key: "ready", label: "Ready",           color: "#9887ef" },
  { key: "chg",   label: "Charging",        color: "#00a888" },
  { key: "therm", label: "Cooling / warming", color: "#338ced" },
  { key: "wait",  label: "Waiting",         color: "#e76624" },
];
const INK = { text: "#e8eef0", mute: "#93a3a8", grid: "#26333a", axis: "#3a4a52", line: "#c9d3d6", limit: "#ffae42", surface: "#172025" };

/** Which chart group a drone is in right now. */
function droneGroup(d) {
  let st = d.stage;
  if (st === "move") st = { pad: "pad", thermal: "thermal", launch: "launch", wait: "wait", landed: "hover" }[d.mv.next] || "wait";
  if (st === "sky" || st === "hover" || st === "failed") return "fly";
  if (st === "thermal") return "therm";
  if (st === "pad") return d.heatMode ? "therm" : d.charging || d.mv?.next === "pad" && d.stage === "move" ? "chg" : "ready";
  if (st === "launch") return "ready";
  if (st === "wait") return d.ms ? "ready" : "wait";
  return "wait";                                            // landed: battery check
}

function newHistory() { return { t: [], fly: [], ready: [], chg: [], therm: [], wait: [], queue: [], hot: [], cost: [], next: 0 }; }

/** Called after every simulation step; samples once per simulated minute. */
function recordHistory() {
  const H = S.hist || (S.hist = newHistory());
  if (S.t < H.next) return;
  H.next = S.t + HIST_DT;
  const counts = { fly: 0, ready: 0, chg: 0, therm: 0, wait: 0 };
  let hot = -Infinity;
  for (const d of S.drones) { counts[droneGroup(d)]++; if (d.stage !== "sky") hot = Math.max(hot, cellT(d)); }
  H.t.push(S.t);
  for (const k in counts) H[k].push(counts[k]);
  H.queue.push(S.missions.length);
  H.hot.push(isFinite(hot) ? hot : null);
  H.cost.push(costBreakdown().total);
  if (H.t.length > HIST_MAX) for (const k of ["t", "fly", "ready", "chg", "therm", "wait", "queue", "hot", "cost"]) H[k].shift();
}

// ---------------------------------------------------------------- drawing helpers
const CW = 520, CH = 190, M = { l: 44, r: 14, t: 12, b: 26 };
const hhmmC = t => { const m = Math.floor(t / 60); return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
const fmtC = v => v >= 10000 ? (v / 1000).toFixed(0) + "K" : v >= 1000 ? (v / 1000).toFixed(1).replace(/\.0$/, "") + "K" : String(Math.round(v * 10) / 10);

/** Clean axis ticks between lo and hi. */
function niceTicks(lo, hi, n = 4) {
  const span = Math.max(hi - lo, 1e-9), raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => s >= raw);
  const top = Math.ceil(hi / step - 1e-9) * step;            // round up so the data never runs past the top tick
  const t = []; for (let v = Math.ceil(lo / step) * step; v <= top + 1e-9; v += step) t.push(+v.toFixed(6));
  return { ticks: t, max: t[t.length - 1] };
}

function chartFrame(H, yMax, yTicks, ySuffix = "") {
  const t0 = H.t[0], t1 = Math.max(H.t[H.t.length - 1], t0 + 600);
  const x = t => M.l + (t - t0) / (t1 - t0) * (CW - M.l - M.r);
  const y = v => CH - M.b - v / yMax * (CH - M.t - M.b);
  let g = "";
  for (const v of yTicks) g += `<line x1="${M.l}" x2="${CW - M.r}" y1="${y(v)}" y2="${y(v)}" stroke="${v ? INK.grid : INK.axis}" stroke-width="1"/>`
                           + `<text x="${M.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="${INK.mute}">${fmtC(v)}${ySuffix}</text>`;
  const hrs = (t1 - t0) / 3600, stepH = hrs <= 2 ? 0.5 : hrs <= 6 ? 1 : hrs <= 12 ? 2 : 4;
  for (let s = Math.ceil(t0 / (stepH * 3600)) * stepH * 3600; s <= t1; s += stepH * 3600)
    g += `<text x="${x(s)}" y="${CH - 8}" text-anchor="middle" font-size="11" fill="${INK.mute}">${hhmmC(s)}</text>`;
  return { x, y, g, t0, t1 };
}

/** Index of the sample nearest to a pointer position (in viewBox units). */
function nearest(H, f, px) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < H.t.length; i++) { const dd = Math.abs(f.x(H.t[i]) - px); if (dd < bd) { bd = dd; best = i; } }
  return best;
}

function crosshair(f, xi, lines) {
  const xx = f.x(xi), w = 150, h = 18 + 16 * lines.length, left = xx + 10 + w > CW - M.r ? xx - 10 - w : xx + 10;
  let g = `<line x1="${xx}" x2="${xx}" y1="${M.t}" y2="${CH - M.b}" stroke="${INK.mute}" stroke-width="1"/>`
        + `<g transform="translate(${left} ${M.t})"><rect width="${w}" height="${h}" rx="6" fill="#0f1518" stroke="${INK.axis}"/>`;
  lines.forEach(([txt, color, bold], i) => {
    if (color) g += `<rect x="8" y="${10 + 16 * i}" width="10" height="3" rx="1.5" fill="${color}" transform="translate(0 ${2})"/>`;
    g += `<text x="${color ? 24 : 8}" y="${16 + 16 * i}" font-size="11.5" fill="${INK.text}"${bold ? ' font-weight="700"' : ""}>${txt}</text>`;
  });
  return g + "</g>";
}

// ---------------------------------------------------------------- the four charts
function stackedChart(H, hoverX) {
  const n = H.t.length, top = Array(n).fill(0);
  const { ticks, max } = niceTicks(0, N_DRONES);
  const f = chartFrame(H, max, ticks);
  let g = f.g;
  // areas from top layer down so each band shows; 2px surface gap between bands
  const layers = STATE_SERIES.map(s => { const lo = top.slice(); for (let i = 0; i < n; i++) top[i] += H[s.key][i]; return { s, lo, hi: top.slice() }; });
  for (const { s, lo, hi } of layers) {
    let p = `M${f.x(H.t[0])} ${f.y(hi[0])}`;
    for (let i = 1; i < n; i++) p += ` L${f.x(H.t[i])} ${f.y(hi[i])}`;
    for (let i = n - 1; i >= 0; i--) p += ` L${f.x(H.t[i])} ${f.y(lo[i])}`;
    g += `<path d="${p}Z" fill="${s.color}" stroke="${INK.surface}" stroke-width="2" stroke-linejoin="round"/>`;
  }
  if (hoverX != null) {
    const i = nearest(H, f, hoverX);
    g += crosshair(f, H.t[i], [[hhmmC(H.t[i]), null, true], ...STATE_SERIES.slice().reverse().map(s => [`${s.label}: ${H[s.key][i]}`, s.color])]);
  }
  return g;
}

function lineChart(H, key, hoverX, { label, suffix = "", limit, minMax = 1, floor0 = true }) {
  const vals = H[key].filter(v => v != null);
  let lo = floor0 ? 0 : Math.min(...vals, limit ?? Infinity) - 2, hi = Math.max(...vals, limit ?? -Infinity, minMax);
  if (!floor0) lo = Math.floor(lo / 5) * 5;
  const nt = niceTicks(lo, hi), f0 = chartFrame(H, 1, []);
  const yMax = nt.max, y = v => CH - M.b - (v - lo) / (yMax - lo) * (CH - M.t - M.b);
  let g = "";
  for (const v of nt.ticks) g += `<line x1="${M.l}" x2="${CW - M.r}" y1="${y(v)}" y2="${y(v)}" stroke="${v === lo ? INK.axis : INK.grid}" stroke-width="1"/>`
                              + `<text x="${M.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="${INK.mute}">${fmtC(v)}${suffix}</text>`;
  g += f0.g;
  if (limit != null) g += `<line x1="${M.l}" x2="${CW - M.r}" y1="${y(limit)}" y2="${y(limit)}" stroke="${INK.limit}" stroke-width="1.5"/>`
                        + `<text x="${CW - M.r - 4}" y="${y(limit) - 5}" text-anchor="end" font-size="11" fill="${INK.text}">cooling limit ${limit}${suffix}</text>`;
  let p = "", area = "";
  H[key].forEach((v, i) => { if (v == null) return; const X = f0.x(H.t[i]), Y = y(v); p += (p ? " L" : "M") + `${X} ${Y}`; });
  if (p && floor0) { const xs = H.t.filter((_, i) => H[key][i] != null); area = `<path d="${p} L${f0.x(xs[xs.length - 1])} ${y(lo)} L${f0.x(xs[0])} ${y(lo)}Z" fill="${INK.line}" opacity=".1"/>`; }
  g += area + `<path d="${p}" fill="none" stroke="${INK.line}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  const last = H[key].length - 1;
  if (H[key][last] != null) g += `<circle cx="${f0.x(H.t[last])}" cy="${y(H[key][last])}" r="4" fill="${INK.line}" stroke="${INK.surface}" stroke-width="2"/>`;
  if (hoverX != null) {
    const i = nearest(H, f0, hoverX), v = H[key][i];
    g += crosshair(f0, H.t[i], [[hhmmC(H.t[i]), null, true], [`${label}: ${v == null ? "–" : fmtC(v) + suffix}`, INK.line]]);
    if (v != null) g += `<circle cx="${f0.x(H.t[i])}" cy="${y(v)}" r="4" fill="${INK.line}" stroke="${INK.surface}" stroke-width="2"/>`;
  }
  return g;
}

const CHARTS = [
  { id: "ch-state", draw: (H, hx) => stackedChart(H, hx) },
  { id: "ch-queue", draw: (H, hx) => lineChart(H, "queue", hx, { label: "Missions waiting", minMax: 4 }) },
  { id: "ch-hot",   draw: (H, hx) => lineChart(H, "hot", hx, { label: "Hottest cell", suffix: " °C", limit: T_HOT, floor0: false }) },
  { id: "ch-cost",  draw: (H, hx) => lineChart(H, "cost", hx, { label: "Cost", minMax: 100 }) },
];
const hover = {};

function initCharts() {
  const legend = document.getElementById("ch-legend");
  if (legend) legend.innerHTML = STATE_SERIES.slice().reverse().map(s => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join("");
  for (const c of CHARTS) {
    const el = document.getElementById(c.id); if (!el) continue;
    const toX = e => { const r = el.getBoundingClientRect(); return (e.clientX - r.left) / r.width * CW; };
    el.addEventListener("pointermove", e => { hover[c.id] = toX(e); drawChart(c); });
    el.addEventListener("pointerleave", () => { hover[c.id] = null; drawChart(c); });
  }
}

function drawChart(c) {
  const el = document.getElementById(c.id), H = S.hist;
  if (!el) return;
  if (!H || H.t.length < 2) { el.innerHTML = `<text x="${CW / 2}" y="${CH / 2}" text-anchor="middle" font-size="13" fill="${INK.mute}">Starts after the first simulated minutes</text>`; return; }
  el.innerHTML = c.draw(H, hover[c.id]);
}

let lastChartPaint = 0, lastTableHour = -1, lastSim = null;
/** Redraw charts a few times a second (not every frame) and the hourly table when a new hour starts. */
function paintCharts(now, force = false) {
  if (S !== lastSim) { lastSim = S; force = true; }          // new run (reset, seed or setting change)
  if (!force && now - lastChartPaint < 400) return;
  lastChartPaint = now;
  CHARTS.forEach(drawChart);
  const H = S.hist, tb = document.getElementById("ch-table");
  if (!tb || !H || !H.t.length) { if (tb) tb.innerHTML = ""; lastTableHour = -1; return; }
  const hour = Math.floor(H.t[H.t.length - 1] / 3600);
  if (!force && hour === lastTableHour) return;
  lastTableHour = hour;
  const rows = [];
  for (let i = 0; i < H.t.length; i++) if (H.t[i] % 3600 < HIST_DT || i === H.t.length - 1) rows.push(i);
  tb.innerHTML = rows.map(i => `<tr><td>${hhmmC(H.t[i])}</td>${STATE_SERIES.map(s => `<td class="n">${H[s.key][i]}</td>`).join("")}<td class="n">${H.queue[i]}</td><td class="n">${H.hot[i] == null ? "–" : H.hot[i].toFixed(0) + " °C"}</td><td class="n">${Math.round(H.cost[i]).toLocaleString("en-US")}</td></tr>`).join("");
}
