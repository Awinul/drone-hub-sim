// =====================================================================
// main.js — controls, animation loop, stats panel, log and drone table
// =====================================================================
{
  const $ = id => document.getElementById(id);
  const hhmm = t => { const m = Math.floor(t / 60); return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
  const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

  function segmented(id, options, get, set) {
    const el = $(id);
    el.innerHTML = options.map(o => `<button type="button" data-v="${esc(o)}">${esc(o)}</button>`).join("");
    const sync = () => el.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.v === String(get()))));
    el.addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; set(b.dataset.v); initSim(S); syncAll(); paint(performance.now()); });
    return sync;
  }

  initSim();

  // ---- cost breakdown: rows and weight inputs are built once; numbers are updated every frame
  const COST_W0 = { ...COST_W };
  const fmtN = (v, d = 0) => v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  $("costtb").innerHTML = COST_ITEMS.map(([k, label, unit]) =>
    `<tr><td>${label}</td><td class="n" id="ca-${k}">0</td>`
    + `<td class="n"><input type="number" class="num" id="cw-${k}" min="0" step="any" value="${COST_W[k]}" aria-label="Weight for ${label}"></td>`
    + `<td class="u">${unit}</td><td class="n" id="cc-${k}">0</td><td class="n"><span class="bar" id="cb-${k}" style="width:0"></span><span id="cs-${k}">0%</span></td></tr>`).join("");
  for (const [k] of COST_ITEMS) $(`cw-${k}`).addEventListener("input", e => { const v = parseFloat(e.target.value); COST_W[k] = isFinite(v) && v >= 0 ? v : 0; });
  $("costreset").addEventListener("click", () => { for (const [k] of COST_ITEMS) { COST_W[k] = COST_W0[k]; $(`cw-${k}`).value = COST_W0[k]; } });
  function paintCost() {
    const c = costBreakdown();
    for (const [k, , , amount, , cost] of c.rows) {
      const share = c.total ? cost / c.total : 0;
      $(`ca-${k}`).textContent = fmtN(amount, k === "fail" || k === "drop" ? 0 : 1);
      $(`cc-${k}`).textContent = fmtN(cost);
      $(`cs-${k}`).textContent = Math.round(100 * share) + "%";
      $(`cb-${k}`).style.width = Math.round(60 * share) + "px";
    }
    $("costtot").textContent = fmtN(c.total);
    $("costpm2").textContent = c.perMission == null ? "–" : fmtN(c.perMission, 1) + " / mission";
    return c;
  }

  const syncs = [
    segmented("wx", Object.keys(WEATHER), () => S.wx, v => S.wx = v),
    segmented("sched", SCHEDULERS, () => S.sched, v => S.sched = v),
    segmented("load", Object.keys(LOADS), () => S.load, v => S.load = v),
    segmented("pol", Object.keys(POLICIES), () => S.pol, v => S.pol = v),
    segmented("src", ["Recorded flights", "Random"], () => S.src, v => S.src = v),
    segmented("cool", ["Thermal bay", "On pad"], () => S.coolAt, v => S.coolAt = v),
    segmented("lp", ["Launch pads", "Charging pads"], () => S.launchPads ? "Launch pads" : "Charging pads", v => S.launchPads = v === "Launch pads"),
  ];
  function syncAll() { syncs.forEach(f => f()); }
  syncAll();

  function where(d) {
    if (d.stage === "sky") return (S.t - d.fly.start) < d.fly.tOut ? "flying out" : "flying back";
    if (d.stage === "failed") return "failed, being recovered";
    if (d.stage === "move") return "moving to " + ZONE_NAME[d.zone];
    if (d.stage === "hover") return "hovering to land";
    if (d.stage === "pad") return d.heatMode ? (d.heatMode === "warm" ? "warming on pad" : "cooling on pad") : d.charging ? "charging" : "charged, on pad";
    if (d.stage === "thermal") return d.heatMode === "warm" ? "warming in thermal bay" : "cooling in thermal bay";
    if (d.stage === "landed") return "landed, battery check";
    if (d.stage === "launch") return "on launch pad";
    return d.ms ? "waiting, ready to go" : "waiting for a pad";
  }

  function readyCell(d) {
    const r = readyIn(d);
    if (r == null) return "–";
    if (r === Infinity) return "AC needed";
    return r < 30 ? "ready" : Math.round(r / 60) + " min";
  }

  function paint(now) {
    renderScene($("sv"), now);
    paintCharts(now);
    const cost = paintCost();
    $("clk").textContent = hhmm(S.t);
    const st = S.st, pct = (a, b) => b ? Math.round(100 * a / b) + "%" : "–";
    // projected per day from the run so far; shown after 30 simulated minutes so the start-up burst does not dominate
    const kwhDay = wh => { if (S.t < 1800) return "–"; const v = wh / 1000 * 86400 / S.t; return v < 1 ? v.toFixed(2) : v.toFixed(1); };
    const rows = [
      ["Cost · lower is better", fmtN(cost.total), "cost"], ["Cost per mission", cost.perMission == null ? "–" : fmtN(cost.perMission, 1), "cost"],
      ["Missions flown", st.done, ""], ["On time", pct(st.onTime, st.done), ""],
      ["Urgent on time", pct(st.urgOn, st.urgN), ""], ["Avg order → delivery", st.done ? (st.delivMin / st.done).toFixed(0) + " min" : "–", ""],
      ["Failed in flight", st.fail, st.fail ? "bad" : ""], ["Back below reserve", st.low, st.low ? "warn" : ""],
      ["Dropped as unsafe", st.drop, ""], ["Needed cooling / warming", st.thermal, ""],
      ["Avg charge time", st.chgN ? (st.chgMin / st.chgN).toFixed(0) + " min" : "–", ""], ["Avg wait for pad", st.waitN ? (st.waitMin / st.waitN).toFixed(0) + " min" : "–", ""],
      ["Avg real flight energy", st.recN ? (st.recWh / st.recN).toFixed(1) + " Wh" : "–", ""],
      ["Model vs measured", st.recN ? (st.recErr / st.recN >= 0 ? "+" : "") + (100 * st.recErr / st.recN).toFixed(0) + "%" : "–", ""],
      ["Charging energy, kWh/day", kwhDay(st.chgWh), ""], ["Cooling + warming, kWh/day", kwhDay(st.thermWh), ""],
    ];
    $("st").innerHTML = rows.map(([k, v, c]) => `<div class="stat ${c}"><div class="v">${esc(v)}</div><div class="k">${k}</div></div>`).join("");
    $("log").innerHTML = S.log.map(([t, s]) => `<li><time>${hhmm(t)}</time><span>${esc(s)}</span></li>`).join("");
    $("tb").innerHTML = S.drones.map(d => `<tr><td><span class="dot" style="background:${stateColor(d)}"></span>Drone ${d.id}</td><td class="n">${Math.round(d.soh * 100)}%</td><td class="n">${Math.round(d.soc * 100)}%${d.tgt != null ? " / " + Math.round(Math.min(d.tgt, 1) * 100) + "%" : ""}</td><td class="n">${d.T.toFixed(0)} / ${cellT(d).toFixed(0)} °C</td><td class="n">${readyCell(d)}</td><td>${where(d)}</td></tr>`).join("");
  }

  let running = true, last = performance.now(), speed = 40, acc = 0;
  $("spd").addEventListener("input", () => { speed = +$("spd").value; $("spdv").textContent = speed; });
  $("play").addEventListener("click", () => { running = !running; $("play").textContent = running ? "Pause" : "Play"; last = performance.now(); });
  $("reset").addEventListener("click", () => { initSim(S); acc = 0; paint(performance.now()); });
  $("seed").addEventListener("change", () => {
    const v = Math.max(1, Math.floor(+$("seed").value || 1));
    $("seed").value = v; S.seed = v; initSim(S); acc = 0; paint(performance.now());
  });

  // ---- scheduler comparison: one 8 h side run per timer tick so the page stays responsive
  const CMP_HOURS = 8, CMP_SEEDS = [1, 2, 3];
  const CMP_COLS = [   // [key, format, higher is better?]
    ["onTime", v => Math.round(100 * v) + "%", true], ["urgOn", v => v == null ? "–" : Math.round(100 * v) + "%", true],
    ["deliv", v => v.toFixed(1) + " min", false], ["drop", v => v.toFixed(1), false], ["fail", v => v.toFixed(1), false],
    ["padWait", v => v.toFixed(1) + " min", false], ["costPer", v => v == null ? "–" : v.toFixed(1), false],
  ];
  function runComparison() {
    const btn = $("cmprun"), base = { ...S }, jobs = [];
    for (const wx of Object.keys(WEATHER)) for (const sched of SCHEDULERS) for (const seed of CMP_SEEDS) jobs.push({ wx, sched, seed });
    const res = {}; let k = 0;
    btn.disabled = true;
    const tick = () => {
      const j = jobs[k], r = runHeadless({ ...base, wx: j.wx, sched: j.sched, seed: j.seed }, CMP_HOURS);
      ((res[j.wx] = res[j.wx] || {})[j.sched] = res[j.wx][j.sched] || []).push(r);
      k++; $("cmpprog").textContent = `Running ${k} / ${jobs.length}…`;
      if (k < jobs.length) setTimeout(tick, 0);
      else { btn.disabled = false; $("cmpprog").textContent = `Done: ${base.load} orders, ${base.pol}, ${base.src.toLowerCase()}, cool/warm ${base.coolAt.toLowerCase()}.`; paintComparison(res); window.CMP_RESULT = res; }
    };
    setTimeout(tick, 0);
  }
  function paintComparison(res) {
    const mean = (rs, key) => { const v = rs.map(r => r[key]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    let html = "";
    for (const wx of Object.keys(res)) {
      const m = SCHEDULERS.map(s => Object.fromEntries(CMP_COLS.map(([key]) => [key, mean(res[wx][s], key)])));
      const best = CMP_COLS.map(([key, , hi]) => { const v = m.map(x => x[key]).filter(x => x != null); return v.length ? (hi ? Math.max(...v) : Math.min(...v)) : null; });
      SCHEDULERS.forEach((s, i) => {
        html += `<tr class="${i === 0 ? "grp" : ""}"><td>${i === 0 ? esc(wx) : ""}</td><td>${esc(s)}</td>`
          + CMP_COLS.map(([key, fmt], c) => { const v = m[i][key], b = v != null && Math.abs(v - best[c]) < 1e-9 && m.some(x => x[key] !== v); return `<td class="n">${b ? "<b>" : ""}${v == null ? "–" : fmt(v)}${b ? "</b>" : ""}</td>`; }).join("") + "</tr>";
      });
    }
    $("cmptb").innerHTML = html;
  }
  $("cmprun").addEventListener("click", runComparison);
  window.runComparison = runComparison;

  function frame(now) {
    const real = Math.min(0.1, (now - last) / 1000); last = now;
    if (running) { acc += real * speed; while (acc >= 1) { step(1); recordHistory(); acc -= 1; } }   // fixed 1 s steps: same seed = same run at any speed
    paint(now);
    requestAnimationFrame(frame);
  }
  initCharts();
  recordHistory();
  paint(performance.now());
  requestAnimationFrame(frame);
}
