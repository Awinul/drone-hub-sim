// =====================================================================
// hub.js — hub layout and what every drone does each simulated second
// Flow: mission -> hover (if landing busy) -> land + check -> thermal bay (if too hot/cold)
//       -> waiting area -> charging pad -> launch pad (optional) -> take off
// =====================================================================

const N_DRONES = 12;

// Cost = sum of (count x weight). Lower is better. Weights are placeholders to agree with the mentor [assumed];
// they can be changed on the page. In Part 3 this is the objective the scheduler minimizes (RL reward = -cost).
const COST_W = { fail: 1000, drop: 100, late: 2, wait: 0.5, kwh: 1 };
const COST_ITEMS = [
  ["fail", "Failed flights", "per failure", st => st.fail],
  ["drop", "Dropped missions", "per mission", st => st.drop],
  ["late", "Late deliveries", "per minute late", st => st.lateMin],
  ["wait", "Waiting for a pad", "per minute", st => st.waitMin],
  ["kwh", "Energy (charging + cooling)", "per kWh", st => (st.chgWh + st.thermWh) / 1000],
];
/** Cost breakdown of the run so far: rows of [key, label, unit, amount, weight, cost], total, cost per finished mission. */
function costBreakdown() {
  const rows = COST_ITEMS.map(([k, label, unit, f]) => { const a = f(S.st); return [k, label, unit, a, COST_W[k], a * COST_W[k]]; });
  const total = rows.reduce((s, r) => s + r[5], 0), n = S.st.done + S.st.drop + S.st.fail;
  return { rows, total, perMission: n ? total / n : null };
}
const MOVE_S = 45;          // seconds to move between zones [assumed]
const DOCK_AIR = 22;        // air temperature inside thermal bay / docks, degC [assumed]
const T_HOT = 35, T_COOL_TO = 30, T_COLD = 5, T_WARM_TO = 10;   // DJI Dock 3 rule, applied to the hottest cell; warm-up [spec/assumed]

// Slot positions (SVG coordinates, scene is 1000 x 640)
const grid = (x0, y0, cols, rows, dx, dy) => { const a = []; for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) a.push([x0 + c * dx, y0 + r * dy]); return a; };
const ZONES = {
  launch:  [[88, 262], [88, 372]],
  pad:     grid(258, 288, 3, 2, 140, 132),
  thermal: grid(712, 268, 2, 2, 86, 74),
  wait:    grid(684, 470, 4, 3, 48, 50),
  land:    [[928, 268], [928, 388]],
  hover:   grid(890, 528, 3, 2, 36, 40),
};
const ZONE_NAME = { launch: "launch pad", pad: "charging pad", thermal: "thermal bay", wait: "waiting area", land: "landing pad", hover: "hovering to land" };

// ---------------------------------------------------------------- Part 3: schedulers (first versions)
// All schedulers use the same hub, the same Part 1 charge targets and the same hard safety rules;
// they only differ in WHO gets WHICH order and WHO gets a free charging pad.
//   FCFS               orders in arrival order; the first drone that asks takes the first order it can fly; pads first come, first served
//   EDF                same, but orders sorted by deadline (earliest deadline first)
//   Greedy ready-time  every DISPATCH_S the hub assigns orders centrally, most urgent order first. Only drones whose PREDICTED
//                      ready time for that order (Part 2b: cool/warm + charge to its target + moves + pad wait) is within
//                      COMMIT_S are considered; among them the best fit (least spare charge) wins.
//                      Drones that already have an order get free pads first (most urgent first), then the emptiest batteries
const SCHEDULERS = ["FCFS", "EDF", "Greedy ready-time"];
const OURS = "Greedy ready-time";        // a heuristic baseline built from known rules (EDF, earliest-available, late commitment, best fit)
const DISPATCH_S = 15;                                    // s between central dispatch rounds [assumed]
const DEADLINES = [[0.3, 20], [0.5, 45], [0.2, 90]];      // [share, minutes after the order]: urgent / standard / relaxed [assumed]
const LOADS = { Normal: [2, 3], Busy: [0.5, 1] };         // next order in (a + b*U) minutes, U uniform 0..1 [assumed]
const COMMIT_S = 120;     // ours: only commit an order to a drone that can be ready within this time (late commitment) [assumed]

let S;   // whole simulation state

function initSim(prev) {
  const wx = prev ? prev.wx : "Normal", pol = prev ? prev.pol : "Mission-specific (ours)", launchPads = prev ? prev.launchPads : true;
  const src = prev ? prev.src : "Recorded flights", coolAt = prev ? prev.coolAt : "Thermal bay", seed = prev ? prev.seed : 1;
  const sched = prev && prev.sched ? prev.sched : "FCFS", load = prev && prev.load ? prev.load : "Normal";
  setSeed(seed);                                   // same seed + same settings = same run
  S = { wx, pol, launchPads, src, coolAt, seed, sched, load, t: 0, nextMission: 0, mid: 0, missions: [], log: [], occ: {}, drops: [],
        st: { done: 0, onTime: 0, fail: 0, low: 0, drop: 0, chgMin: 0, chgN: 0, waitMin: 0, waitN: 0, thermal: 0, recN: 0, recWh: 0, recErr: 0, thermWh: 0, chgWh: 0, lateMin: 0,
              delivMin: 0, urgN: 0, urgOn: 0 },
        drones: [] };
  for (const z in ZONES) S.occ[z] = Array(ZONES[z].length).fill(null);
  for (let i = 0; i < N_DRONES; i++) {
    const d = { id: i + 1, soh: +(0.8 + 0.2 * rnd()).toFixed(2), soc: 0.3 + 0.5 * rnd(), T: i < 6 ? DOCK_AIR : WEATHER[wx].t, stage: "wait",
                ms: null, tgt: null, zone: null, slot: -1, x: 0, y: 0, since: 0 };
    S.drones.push(d);
    if (i < 6) { occupy(d, "pad", i); d.stage = "pad"; } else occupy(d, "wait", i - 6);
    [d.x, d.y] = ZONES[d.zone][d.slot];
  }
  log(`Start: ${wx} (${WEATHER[wx].t} °C, wind ${WEATHER[wx].w} m/s), scheduler ${sched}, ${load.toLowerCase()} orders, policy "${pol}", missions from ${src === "Recorded flights" ? `${flightPool(wx).length} recorded flights` : "random generator"}, take off from ${launchPads ? "launch pads" : "charging pads"}, cool/warm ${coolAt === "On pad" ? "on the pad" : "in the thermal bay"}, seed ${seed}`);
}

function log(s) { S.log.unshift([S.t, s]); S.log.length = Math.min(S.log.length, 10); }
const freeSlot = z => S.occ[z].indexOf(null);
function occupy(d, z, i) { S.occ[z][i] = d; d.zone = z; d.slot = i; }
function release(d) { if (d.zone) S.occ[d.zone][d.slot] = null; d.zone = null; d.slot = -1; }
function moveTo(d, z, i, next, dur = MOVE_S) {
  const [x1, y1] = ZONES[z][i]; release(d); occupy(d, z, i);
  d.mv = { x0: d.x, y0: d.y, x1, y1, t0: S.t, t1: S.t + dur, next }; d.stage = "move";
}
const cellT = d => d.T + CELL_OFFSET;              // hottest cell, from the BMS reading
const needsThermal = d => cellT(d) > T_HOT || d.T < T_COLD;
const useBay = () => S.coolAt === "Thermal bay";
const queuesForPad = d => !needsThermal(d) || !useBay();   // with cool-on-pad, hot/cold drones also wait for a pad
// Charge level for a drone with no mission yet: the fixed policy's level, or 90 % for mission-specific [assumed]
const idleTarget = () => POLICIES[S.pol] ? POLICIES[S.pol]() : 0.9;
const targetFor = (ms, d) => { const p = POLICIES[S.pol]; return p ? p() : targetOurs(WEATHER[S.wx], ms, d); };

// Recorded flights to draw missions from. "Windy" only uses flights flown in mean wind >= 5 m/s.
const flightPool = wx => wx === "Windy" ? FLIGHTS.filter(f => f.wind >= 5) : FLIGHTS;

function newMission() {
  const base = makeOrder(S.t, ++S.mid), seen = S.peek && S.peek[base.id];
  if (seen) { base.tc = seen.tc; delete S.peek[base.id]; }   // reuse charge targets the forecast already computed
  // Part 1 hard safety check: forecast wind and air temperature must be inside the drone's spec
  const why = specCheck(WEATHER[S.wx].t, base.rec ? base.wind : WEATHER[S.wx].w);
  if (why) { S.st.drop++; log(`Mission ${base.id} blocked by safety check: ${why}`); return; }
  S.missions.push(base);
}
/** Build one order created at time t (only uses the order random stream, no other side effects). */
function makeOrder(t, id) {
  let u = rndOrders(), dl = DEADLINES[DEADLINES.length - 1][1];
  for (const [share, min] of DEADLINES) { if (u < share) { dl = min; break; } u -= share; }
  const base = { id, dir: 360 * rndOrders(), created: t, deadline: t + dl * 60, dlMin: dl, house: Math.floor(6 * rndOrders()) };
  if (S.src === "Recorded flights") {
    // replay a real flight: its path, speed, altitude, wind and payload (payload from the official parameters file)
    const pool = flightPool(S.wx), rec = pool[Math.floor(pool.length * rndOrders())];
    Object.assign(base, { rec, dist: rec.path / 2, speed: rec.speed, alt: rec.alt, wind: rec.wind, payload: rec.payload });
  } else {
    Object.assign(base, { dist: 500 + 1500 * rndOrders(), payload: [0, 0.25, 0.5][Math.floor(3 * rndOrders())], alt: 25 + 75 * rndOrders() });
  }
  return base;
}
/** Perfect forecast: the orders that WILL arrive in the next h seconds (replays the order stream, then rewinds it). */
function peekOrders(h) {
  const keep = rngState(), out = [], [a, b] = LOADS[S.load];
  let t = S.nextMission, id = S.mid;
  S.peek = S.peek || {};
  while (Math.ceil(t) <= S.t + h) {
    const tc = Math.ceil(t), o = makeOrder(tc, ++id);         // step() creates the order at the first whole second >= nextMission
    if (!specCheck(WEATHER[S.wx].t, o.rec ? o.wind : WEATHER[S.wx].w)) out.push(S.peek[id] = S.peek[id] || o);
    t = tc + 60 * (a + b * rndOrders());
  }
  setRngState(keep);
  return out;
}
/** Orders in the order the scheduler serves them: arrival order (FCFS) or earliest deadline first. */
const missionOrder = () => S.sched === "FCFS" ? S.missions.slice() : S.missions.slice().sort((a, b) => a.deadline - b.deadline || a.created - b.created);
/** Charge target of this order for this drone, cached (the Monte Carlo is the slow part); redone if the battery temperature moved. */
function cachedTarget(ms, d) {
  const key = d.id + ":" + Math.round(d.T / 2);
  ms.tc = ms.tc || {};
  if (!(key in ms.tc)) ms.tc[key] = targetFor(ms, d);
  return ms.tc[key];
}
function give(d, ms, tg) {
  S.missions.splice(S.missions.indexOf(ms), 1); d.ms = ms; d.tgt = Math.max(tg, 0.05);
  log(`Drone ${d.id} gets mission ${ms.id} (due in ${Math.round((ms.deadline - S.t) / 60)} min): charge target ${Math.round(Math.min(tg, 1) * 100)}%`);
}
/** FCFS / EDF: give the drone the first order (in scheduler order) whose charge target is <= maxT. */
function assign(d, maxT = 1) {
  for (const ms of missionOrder()) {
    const tg = cachedTarget(ms, d);
    if (tg <= Math.min(1, maxT)) { give(d, ms, tg); return true; }
  }
  return false;
}

// ---- Greedy ready-time: central dispatch using the Part 2b ready-time prediction
const atHub = d => ["pad", "wait", "thermal"].includes(d.stage) || (d.stage === "move" && ["pad", "wait", "thermal"].includes(d.mv.next));
const onPad = d => d.stage === "pad" || (d.stage === "move" && d.mv.next === "pad");
const needsCharge = d => d.ms && d.soc < d.tgt - 0.02;
/** Predicted wait for a charging pad: 0 if one is free, else the soonest a pad drone will be done (charged idle drones give way at once). */
function padWaitEstimate() {
  if (freeSlot("pad") >= 0) return 0;
  let best = Infinity;
  for (const o of S.occ.pad) if (o) best = Math.min(best, o.ms ? readyParts(o).cool + chargeTime(o.soc, Math.min(o.tgt, 0.98)) : 0);
  return best;
}
/** Predicted seconds until drone d could take off on an order whose charge target is tg. */
function readyForOrder(d, tg, padWait) {
  const p = readyParts(d), charge = d.soc < tg - 0.02 ? chargeTime(d.soc, Math.min(tg, 0.98)) : 0;
  const wantsPad = charge > 0 || (p.cool > 0 && !useBay());
  return p.cool + p.move + (wantsPad && !onPad(d) ? padWait : 0) + charge;
}
function dispatch() {
  const free = S.drones.filter(d => !d.ms && atHub(d)), padWait = padWaitEstimate();
  for (const ms of missionOrder()) {
    // among drones that can be ready within COMMIT_S, take the best fit: the least spare charge after this order
    // (keeps full, healthy drones for long orders); if none is that close, the order waits for the next round
    let best = null, bs = Infinity, btg = 0;
    for (const d of free) {
      if (d.ms) continue;
      const tg = cachedTarget(ms, d);
      if (tg > 1) continue;                                   // hard rule: this drone cannot fly this order safely
      const t = readyForOrder(d, tg, padWait);
      if (t > COMMIT_S) continue;
      const score = t / 60 + 10 * Math.max(0, d.soc - tg);    // minutes of delay + 0.1 min per % of spare charge [assumed]
      if (score < bs) { bs = score; best = d; btg = tg; }
    }
    if (best) give(best, ms, btg);
  }
}

// ---- MPC: rolling-horizon MILP, re-solved every MPC_S seconds
// Decision variables (for the orders and drones known now):
//   x[o,d] = 1 if order o is planned on drone d (its next job), y[o] = 1 if order o is not served in this horizon
// MILP:  min  sum c[o,d] x[o,d] + sum P_drop y[o]
//        s.t. sum_d x[o,d] + y[o] = 1      for every order   (served once or left out)
//             sum_o x[o,d]       <= 1      for every drone   (one job per drone in the plan)
//             x[o,d] = 0 if the order's charge target for d > 100 %  (Part 1 hard rule, as action masking)
//             x, y binary
//   c[o,d] = w_late * predicted minutes late + w_wait * minutes until take-off + small best-fit term;
//   start time = max(predicted ready time of d for o, arrival time of o); ready times come from Part 2b,
//   and for drones still in the air they are predicted from the landing temperature and charge.
// The constraint matrix is an assignment (bipartite) matrix, which is totally unimodular, so the LP relaxation
// already has an integer optimum: the MILP is solved EXACTLY with the Hungarian algorithm (no solver needed).
// Receding horizon: only the first step is carried out (orders whose drone is at the hub and can go within
// COMMIT_S); everything else is re-planned in the next round with fresh information.
const MPC = "MPC (rolling MILP)", MPC_PF = "MPC + perfect forecast";
SCHEDULERS.push(MPC, MPC_PF);
const MPC_S = 30;            // re-plan every 30 s [assumed]
const MPC_H = 30 * 60;       // planning horizon 30 min (= the drop limit) [assumed]
const LAUNCH_S = 50;         // launch-pad move + pre-flight before the parcel leaves [assumed]
const BIG = 1e7;             // cost of a forbidden pair

/** Exact solver for a rectangular assignment problem (n rows <= m columns), minimum cost. Returns column per row. */
function hungarian(a) {
  const n = a.length, m = a[0].length, u = new Float64Array(n + 1), v = new Float64Array(m + 1), p = new Int32Array(m + 1), way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0; const minv = new Float64Array(m + 1).fill(Infinity), used = new Uint8Array(m + 1);
    do {
      used[j0] = 1; const i0 = p[j0]; let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) if (!used[j]) {
        const cur = a[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const res = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) res[p[j] - 1] = j - 1;
  return res;
}

/** Ready time from a predicted battery state: delay until the drone is back and checked, then cool/warm + moves + pad + charge. */
function readyFromState(delay, T, soc, tg, padWait) {
  const thermal = T + CELL_OFFSET > T_HOT ? coolTime(T, T_COOL_TO, DOCK_AIR) : T < T_COLD ? warmTime(T, T_WARM_TO) : 0;
  const charge = soc < tg - 0.02 ? chargeTime(soc, Math.min(tg, 0.98)) : 0;
  const pad = charge > 0 || (thermal > 0 && !useBay()) ? padWait : 0;
  return delay + thermal + (thermal && useBay() ? 2 : 1) * MOVE_S + pad + charge;
}
/** Predicted take-off delay of drone d for an order with charge target tg, or null if d is not available for planning. */
function mpcReady(d, tg, padWait) {
  if (d.ms || d.stage === "failed" || d.stage === "launch") return null;
  if (atHub(d)) return readyForOrder(d, tg, padWait);
  if (d.stage === "sky") {                                  // still flying back: predict its state at landing
    const f = d.fly, back = Math.max(0, f.start + f.dur - S.t) + 30 + 20;
    const Tl = landingTemp(d.T, f.tAir, f.whPred, f.dur, d.soh), socL = Math.max(0, d.soc - f.whPred / usableWh(d.soh, Tl));
    return readyFromState(back, Tl, socL, tg, padWait);
  }
  if (d.stage === "hover") return readyFromState(50, d.T, d.soc, tg, padWait);
  if (d.stage === "landed") return readyFromState(Math.max(0, d.until - S.t), d.T, d.soc, tg, padWait);
  return null;                                              // moving to the launch pad etc.
}
/** Predicted outbound flight time of an order (model, nominal weather), s. */
function predTOut(ms) {
  if (ms.tOutPred == null) { const e = energyOf(ms, WEATHER[S.wx].t, ms.rec ? ms.wind : WEATHER[S.wx].w, ms.dir); ms.tOutPred = e ? e.tOut : 600; }
  return ms.tOutPred;
}
function mpcDispatch(forecast) {
  const orders = S.missions.slice(), arrive = orders.map(() => 0);
  if (forecast) for (const o of peekOrders(MPC_H)) { orders.push(o); arrive.push(o.created - S.t); }
  if (!orders.length) return;
  const drones = S.drones.filter(d => !d.ms && d.stage !== "failed"), padWait = padWaitEstimate();
  const n = orders.length, m = drones.length + n, cost = [], start = [], tgs = [];
  for (let i = 0; i < n; i++) {
    const ms = orders[i], row = new Array(m).fill(BIG), st = [], tr = [];
    drones.forEach((d, j) => {
      const tg = cachedTarget(ms, d);
      if (tg > 1) return;                                   // hard rule (action mask)
      const r = mpcReady(d, tg, padWait);
      if (r == null || !isFinite(r)) return;
      const s = Math.max(r, arrive[i]);
      if (S.t + s - ms.created > 30 * 60) return;           // it would be dropped before this drone is ready
      const late = Math.max(0, S.t + s + LAUNCH_S + predTOut(ms) - ms.deadline) / 60;
      row[j] = COST_W.late * late + COST_W.wait * s / 60 + Math.max(0, d.soc - tg);   // last term: best fit (tie-break) [assumed]
      st[j] = s; tr[j] = tg;
    });
    row[drones.length + i] = COST_W.drop;                   // y[o]: left out of this plan, likely dropped
    cost.push(row); start.push(st); tgs.push(tr);
  }
  const plan = hungarian(cost);
  S.plan = [];
  plan.forEach((j, i) => {
    if (j < 0 || j >= drones.length) return;
    const d = drones[j], ms = orders[i];
    S.plan.push({ order: ms.id, drone: d.id, startIn: start[i][j] });
    // receding horizon: carry out only what starts now
    if (arrive[i] === 0 && atHub(d) && start[i][j] <= COMMIT_S) give(d, ms, tgs[i][j]);
  });
}

function takeOff(d) {
  const ms = d.ms, U = usableWh(d.soh, d.T) * d.soc;
  let e, Wh, tAir;
  if (ms.rec) {
    // truth = the energy the real flight measured (moved to El Paso air); time = its real duration
    tAir = WEATHER[S.wx].t; Wh = measuredEnergyHere(ms, tAir);
    e = { dur: ms.rec.dur, tOut: ms.rec.dur / 2 };
    const pred = replayEnergy(ms, tAir, ms.wind, ms.dir);
    if (pred) { S.st.recN++; S.st.recWh += Wh; S.st.recErr += (pred.Wh - Wh) / Wh; }
  } else {
    const s = sampleWeather(WEATHER[S.wx], ms); e = missionEnergy(ms, s.t, s.w, s.dir); Wh = e ? e.Wh * s.k : 1e9; tAir = s.t;
  }
  release(d); d.stage = "sky";
  // whPred: what the hub's MODEL expects this flight to use (nominal weather); the true Wh stays hidden from the schedulers
  const pe = energyOf(ms, WEATHER[S.wx].t, ms.rec ? ms.wind : WEATHER[S.wx].w, ms.dir);
  d.fly = { start: S.t, dur: e ? e.dur : 60, tOut: e ? e.tOut : 30, Wh, whPred: pe ? pe.Wh : Wh, tAir, x0: d.x, y0: d.y, house: ms.house, lane: 70 + ((d.id * 13) % 50) };
  if (!e || d.fly.Wh > U) d.fly.failAt = S.t + (e ? d.fly.dur * Math.min(1, U / d.fly.Wh) : 30);
  log(ms.rec
    ? `Drone ${d.id} takes off at ${Math.round(d.soc * 100)}%: replays real flight #${ms.rec.flight} (${ms.rec.path} m at ${ms.rec.speed} m/s, ${ms.rec.alt} m up, ${ms.rec.payload} kg, wind ${ms.rec.wind} m/s, flown ${ms.rec.date}), uses ${Wh.toFixed(1)} Wh`
    : `Drone ${d.id} takes off at ${Math.round(d.soc * 100)}%: mission ${ms.id}, ${(ms.dist / 1000).toFixed(1)} km, ${ms.payload} kg`);
}
function returnHome(d) {
  const f = d.fly;
  d.T = landingTemp(d.T, f.tAir, f.Wh, f.dur, d.soh);
  d.soc = Math.max(0, d.soc - f.Wh / usableWh(d.soh, d.T));
  const tDeliver = f.start + f.tOut;
  S.st.done++; if (tDeliver <= d.ms.deadline) S.st.onTime++; else S.st.lateMin += (tDeliver - d.ms.deadline) / 60;
  S.st.delivMin += (tDeliver - d.ms.created) / 60;
  if (d.ms.dlMin === DEADLINES[0][1]) { S.st.urgN++; if (tDeliver <= d.ms.deadline) S.st.urgOn++; }
  if (d.soc < 0.10) { S.st.low++; log(`Drone ${d.id} back with only ${Math.round(d.soc * 100)}% (below reserve)`); }
  d.ms = null; d.tgt = null; d.fly = null; d.stage = "hover"; d.since = S.t; d.x = 955; d.y = 168;
}
function goAfterLanding(d) {
  // Part 2b: read the BMS, predict when this drone will be ready, then route it
  const r = readyParts(d, true);
  log(`Drone ${d.id} landed: BMS ${d.T.toFixed(0)} °C, hottest cell ${cellT(d).toFixed(0)} °C, SOC ${Math.round(d.soc * 100)}%. Ready in ~${fmtMin(r.total)}`
      + ` (${r.cool ? `${r.coolLabel} ${fmtMin(r.cool)} + ` : ""}charge ${fmtMin(r.charge)} + moves ${fmtMin(r.move)}), not counting any wait for a pad`);
  if (needsThermal(d) && useBay()) { const i = freeSlot("thermal"); if (i >= 0) { S.st.thermal++; return moveTo(d, "thermal", i, "thermal"); } }
  else { const i = freeSlot("pad"); if (i >= 0) { if (needsThermal(d)) S.st.thermal++; return moveTo(d, "pad", i, "pad"); } }
  const w = freeSlot("wait"); if (w >= 0) { moveTo(d, "wait", w, "wait"); d.since = S.t + MOVE_S; }
}
function readyToGo(d, fromWaiting) {
  if (S.launchPads) { const L = freeSlot("launch"); if (L >= 0) moveTo(d, "launch", L, "launch", fromWaiting ? 40 : 30); }
  else takeOff(d);
}

function step(dt) {
  const wx = WEATHER[S.wx]; S.t += dt;
  if (S.t >= S.nextMission) { const [a, b] = LOADS[S.load]; newMission(); S.nextMission = S.t + 60 * (a + b * rndOrders()); }
  S.missions = S.missions.filter(m => { if (S.t - m.created > 30 * 60) { S.st.drop++; log(`Mission ${m.id} dropped: no drone could fly it safely in time`); return false; } return true; });
  const central = S.sched === OURS || S.sched === MPC || S.sched === MPC_PF;
  if (S.sched === OURS && S.t % DISPATCH_S === 0) dispatch();
  else if ((S.sched === MPC || S.sched === MPC_PF) && S.t % MPC_S === 0) mpcDispatch(S.sched === MPC_PF);

  for (const d of S.drones) {
    if (d.stage === "wait" || d.stage === "landed" || d.stage === "launch") d.T += (wx.t - d.T) * dt / 1800;   // outdoors
    switch (d.stage) {
      case "move":
        if (S.t >= d.mv.t1) { d.x = d.mv.x1; d.y = d.mv.y1; d.stage = d.mv.next; d.until = S.t + (d.stage === "landed" ? 20 : d.stage === "launch" ? 15 : 0); }
        break;
      case "sky":
        if (d.fly.failAt && S.t >= d.fly.failAt) {
          [d.x, d.y] = dronePos(d); S.st.fail++; log(`Drone ${d.id} FAILED in flight: battery ran out. Recovery crew sent`);
          d.stage = "failed"; d.since = S.t; d.ms = null; d.tgt = null; d.fly = null; d.soc = 0.02;
        } else if (S.t >= d.fly.start + d.fly.dur) returnHome(d);
        else if (!d.fly.dropped && S.t >= d.fly.start + d.fly.tOut) { d.fly.dropped = true; S.drops.push({ house: d.fly.house, t: S.t }); }
        break;
      case "failed":
        if (S.t - d.since > 20 * 60) { d.stage = "hover"; d.since = S.t; d.x = 955; d.y = 168; }
        break;
      case "hover": {
        const i = freeSlot("land");
        if (i >= 0) { release(d); moveTo(d, "land", i, "landed", 30); }
        else if (d.zone !== "hover") { const h = freeSlot("hover"); if (h >= 0) { occupy(d, "hover", h); [d.x, d.y] = ZONES.hover[h]; } }
        break; }
      case "landed":
        if (S.t >= d.until) goAfterLanding(d);
        break;
      case "thermal":
        if (conditionBattery(d, dt)) {
          const i = freeSlot("pad");
          if (i >= 0) moveTo(d, "pad", i, "pad");
          else { const w = freeSlot("wait"); if (w >= 0) { moveTo(d, "wait", w, "wait"); d.since = S.t + MOVE_S; } }
        }
        break;
      case "pad": {
        if (!conditionBattery(d, dt)) break;                 // cool-first on the pad, if needed
        if (!central && !d.ms && S.t >= (d.nextTry || 0)) { assign(d); d.nextTry = S.t + 60; }
        const tgt = Math.min(d.tgt ?? idleTarget(), 0.98);   // "100 %" counts as full at 98 %
        const chg = d.soc < tgt - 1e-3, I = chg ? chargeCurrent(d.soc, d.soh, DOCK_AIR) : 0;
        d.T += (padSteadyTemp(I, d.soh, DOCK_AIR) - d.T) * (1 - Math.exp(-dt / TAU_DOCK));   // I^2 R heating vs dock air
        if (chg) {
          if (!d.charging) { d.charging = true; d.chgStart = S.t; }
          const s0 = d.soc; d.soc = Math.min(tgt, d.soc + safeChargeRate(d.soc, d.soh, DOCK_AIR) * dt);
          S.st.chgWh += (d.soc - s0) * BATTERY.E * d.soh / ETA_CHG;
          break;
        }
        if (d.charging) { d.charging = false; S.st.chgMin += (S.t - d.chgStart) / 60; S.st.chgN++; }
        if (d.ms) readyToGo(d, false);
        else if (S.drones.some(o => o.stage === "wait" && queuesForPad(o) && (o.soc < 0.9 || needsThermal(o) || needsCharge(o)))) {
          const w = freeSlot("wait"); if (w >= 0) { moveTo(d, "wait", w, "wait"); d.since = S.t + MOVE_S; log(`Drone ${d.id} charged, moves off the pad to make room`); }
        }
        break; }
      case "launch":
        if (S.t >= d.until) takeOff(d);
        break;
      case "wait":
        if (needsThermal(d)) { if (useBay()) { const i = freeSlot("thermal"); if (i >= 0) { S.st.thermal++; moveTo(d, "thermal", i, "thermal"); } } break; }
        if (!central && !d.ms && S.t >= (d.nextTry || 0) && d.soc > 0.5) { d.nextTry = S.t + 60; assign(d, d.soc + 0.02); }
        if (d.ms && !needsCharge(d)) readyToGo(d, true);      // with an order that needs more charge, it queues for a pad below
        break;
    }
  }
  // Pads. FCFS / EDF: drones waiting for charge take free pads first come, first served.
  // Ours: drones with an order go first (most urgent first), then the emptiest batteries.
  const queue = S.drones.filter(d => d.stage === "wait" && ((!needsThermal(d) && ((!d.ms && d.soc < 0.9) || needsCharge(d))) || (needsThermal(d) && !useBay())));
  if (central) queue.sort((a, b) => (a.ms ? a.ms.deadline : Infinity) - (b.ms ? b.ms.deadline : Infinity) || a.soc - b.soc);
  else queue.sort((a, b) => a.since - b.since);
  for (const d of queue) { const i = freeSlot("pad"); if (i < 0) break; S.st.waitMin += Math.max(0, S.t - d.since) / 60; S.st.waitN++; if (needsThermal(d)) S.st.thermal++; moveTo(d, "pad", i, "pad"); }
  S.drops = S.drops.filter(p => S.t - p.t < 90);
}

/** Cool or warm the battery in place (thermal bay or pad). Returns true when it is inside the safe band. */
function conditionBattery(d, dt) {
  if (!d.heatMode) { if (cellT(d) > T_HOT) d.heatMode = "cool"; else if (d.T < T_COLD) d.heatMode = "warm"; else return true; }
  const T0 = d.T;
  if (d.heatMode === "cool") {
    d.T = DOCK_AIR + (d.T - DOCK_AIR) * Math.exp(-dt / TAU_DOCK);
    S.st.thermWh += BATTERY.C * (T0 - d.T) / COP_COOL / 3600;
    if (cellT(d) <= T_COOL_TO) { d.heatMode = null; return true; }
  } else {
    d.T += dt * WARM_RATE;
    S.st.thermWh += BATTERY.C * (d.T - T0) / 3600;              // resistive heater: electrical energy = heat added
    if (d.T >= T_WARM_TO) { d.heatMode = null; return true; }
  }
  return false;
}

// ---------------------------------------------------------------- Part 2b: ready-time prediction
const fmtMin = s => s === Infinity ? "never (dock air too warm, AC needed)" : `${Math.round(s / 60)} min`;
/** t_ready = t_cool + t_charge + t_move for a drone at the hub (queueing for a pad not included). */
function readyParts(d, atLanding = false) {
  const tgt = Math.min(d.tgt ?? idleTarget(), 0.98);
  let cool = 0, coolLabel = "";
  if (d.heatMode === "cool" || cellT(d) > T_HOT) { cool = coolTime(d.T, T_COOL_TO, DOCK_AIR); coolLabel = "cool"; }
  else if (d.heatMode === "warm" || d.T < T_COLD) { cool = warmTime(d.T, T_WARM_TO); coolLabel = "warm"; }
  let move = 0;
  if (atLanding || d.stage === "landed") move = (cool && useBay() ? 2 : 1) * MOVE_S;
  else if (d.stage === "thermal" || d.stage === "wait") move = MOVE_S;
  else if (d.stage === "move") move = Math.max(0, d.mv.t1 - S.t) + (d.mv.next === "thermal" ? MOVE_S : 0);
  const charge = chargeTime(d.soc, tgt);
  return { cool, coolLabel, charge, move, total: cool + charge + move };
}
/** Predicted seconds until the drone is ready, or null when it is away from the hub. */
function readyIn(d) {
  if (["sky", "failed", "hover", "launch"].includes(d.stage) || (d.stage === "move" && d.mv.next === "launch")) return null;
  return readyParts(d).total;
}

// ---------------------------------------------------------------- scheduler comparison (side runs, no drawing)
/** Run one full simulation with settings cfg for `hours`, without touching the visible run. Returns its numbers. */
function runHeadless(cfg, hours) {
  const keepS = S, keepR = rngState();
  initSim(cfg);
  for (let i = 0; i < hours * 3600; i++) step(1);
  const st = { ...S.st }, c = costBreakdown(), n = st.done + st.drop + st.fail;
  const out = {
    orders: S.mid, done: st.done, onTime: st.done ? st.onTime / st.done : 0, urgOn: st.urgN ? st.urgOn / st.urgN : null,
    deliv: st.done ? st.delivMin / st.done : 0, drop: st.drop, fail: st.fail, low: st.low,
    padWait: st.waitN ? st.waitMin / st.waitN : 0, late: st.lateMin, cost: c.total, costPer: c.perMission,
  };
  S = keepS; setRngState(keepR);
  return out;
}

// Customer house positions (shared with render)
// [x, ground y] of each house; drones hover over the front yard to drop the parcel
const HOUSES = Array.from({ length: 6 }, (_, i) => [262 + i * 95, 82]);
const dropPoint = i => [HOUSES[i][0] - 15, HOUSES[i][1] + 3];

/** Where a drone is drawn: [x, y, altitude 0..1]. */
function dronePos(d) {
  if (d.stage === "move") {
    const m = d.mv, k = Math.min(1, (S.t - m.t0) / (m.t1 - m.t0)), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    return [m.x0 + (m.x1 - m.x0) * e, m.y0 + (m.y1 - m.y0) * e, Math.sin(Math.PI * k)];
  }
  if (d.stage === "sky") {
    const f = d.fly, p = Math.min(1, (S.t - f.start) / f.dur), h = f.tOut / f.dur, [hx, hy] = dropPoint(f.house);
    if (p < h) { const q = p / h; return [f.x0 + (hx - f.x0) * q, f.y0 + (hy - f.y0) * Math.min(1, q * 1.6), 1]; }
    const q = (p - h) / (1 - h); return [hx + (955 - hx) * q, hy + (168 - hy) * q, 1];
  }
  return [d.x, d.y, d.stage === "hover" ? 1 : 0];
}
