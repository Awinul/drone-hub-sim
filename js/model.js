// =====================================================================
// model.js — Part 1 physics (same as the Python Part 1 simulation)
//   Demand:  E = (b1 * m^1.5 / sqrt(rho) + b0) * t   per flight phase (Rodrigues et al. 2022)
//   Supply:  E_usable = E_battery * SOH * f_T          (Li et al. 2021 cold factor)
//   Target:  95th percentile of Monte Carlo E/E_usable + reserve  (Choudhry et al. 2021 idea)
// =====================================================================

const COEFFS = { takeoff: [80.4, 13.8], cruise: [68.9, 16.8], landing: [71.5, -24.3] };   // [paper]

const DRONE = {
  mass: 3.7,      // kg, empty (M100 + sensors; reproduces Rodrigues' 74.5 Wh example)  [assumed]
  vUp: 2.5,       // climb speed m/s   [paper]
  vDown: 1.5,     // descent speed m/s [data: mean of 196 Rodrigues flights; was 2.0 from the paper]
  tHover: 6,      // hover per take-off/landing cycle (turns, delivery pause), s [data: 6.1 s mean]
  tGround: 6,     // motors on while still on the ground (spin-up, spin-down), s [data: 5.6 s mean]
  kGround: 0.54,  // ground-idle power as a fraction of take-off power [data: measured/model 0.50/0.93 Wh]
  speed: 10,      // cruise speed m/s  [assumed]
  vaMax: 15,      // max airspeed against wind m/s [assumed]
  vgMin: 4,       // keep at least this ground speed m/s [assumed]
  cda: 0.10,      // drag area for extra drag at high airspeed m^2 [assumed]
  windMax: 10,    // max wind m/s (DJI M100 max wind resistance) [spec]
  tMin: -10, tMax: 40,   // operating air temperature degC (DJI M100) [spec]
};

const BATTERY = {
  E: 130,         // Wh rated (TB48D) [paper]
  V: 22.2,        // nominal pack voltage V [spec]
  R: 0.035,       // pack resistance ohm [assumed]
  C: 700,         // heat capacity J/K   [assumed]
  Rth: 0.45,      // thermal resistance in flight K/W [assumed]
  fT: [[-25, .10], [-20, .40], [-10, .65], [0, .85], [10, .95], [20, 1], [60, 1]], // usable factor vs temp
  kAge: [[0.90, 1.6], [0.95, 1.17], [1.0, 1.0]],   // resistance multiplier vs SOH [ACS Omega 2022]; held at 1.6 below 90 % [assumed]
};

// Weather cases (El Paso, pressure 88.5 kPa)
const WEATHER = {
  Normal: { t: 20, w: 3 },
  Hot:    { t: 40, w: 3 },
  Cold:   { t: 0,  w: 3 },
  Windy:  { t: 20, w: 8 },
};
const PRESSURE_KPA = 88.5;

// Charge-target policies
const POLICIES = {
  "Fixed 100%": () => 1,
  "Fixed 80%": () => 0.8,
  "Mission-specific (ours)": null,      // computed by targetOurs()
};

const RESERVE = 0.20;   // on top of the 95th-percentile energy [assumed; DJI uses 25 % without a risk margin]
const C_RATE = 1.5;     // charging speed (1.5C up to 80 %, then tapering) [assumed]

// ---------------------------------------------------------------- helpers
// Seeded random numbers (mulberry32) so a run can be repeated exactly with the same seed
// Two streams: rndOrders() only for the orders (arrival times, flights, deadlines), rnd() for everything else
// (Monte Carlo, drone start state). So the same seed gives the SAME orders whatever the scheduler does.
// Each state is one number, so a side run (scheduler comparison) can save and restore it.
const _mb = st => { st.a = (st.a + 0x6D2B79F5) | 0; let t = Math.imul(st.a ^ (st.a >>> 15), 1 | st.a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const _rA = { a: 1 }, _rB = { a: 2 };
const rnd = () => _mb(_rA), rndOrders = () => _mb(_rB);
const setSeed = s => { _rA.a = s >>> 0; _rB.a = (s ^ 0x9E3779B9) >>> 0; };
const rngState = () => [_rA.a, _rB.a];
const setRngState = ([a, b]) => { _rA.a = a; _rB.a = b; };
function gauss() { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function lerpPts(pts, x) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [a, b] = pts[i - 1], [c, d] = pts[i]; return b + (d - b) * (x - a) / (c - a); }
  return pts[pts.length - 1][1];
}

// ---------------------------------------------------------------- demand
const airDensity = (tC, pKPa = PRESSURE_KPA) => pKPa * 1000 / (287.05 * (tC + 273.15));
const phasePower = (ph, m, rho) => COEFFS[ph][0] * m ** 1.5 / Math.sqrt(rho) + COEFFS[ph][1];

function cruiseLeg(headwind, rho, v = DRONE.speed) {
  let va = v, vg = va - headwind;
  if (vg < DRONE.vgMin) { va = Math.min(DRONE.vgMin + headwind, DRONE.vaMax); vg = va - headwind; }
  if (vg < 1) return null;                                   // cannot make progress
  return [vg, 0.5 * rho * DRONE.cda * Math.max(0, va ** 3 - v ** 3)];
}

/** Extra time in every take-off/landing cycle that a straight climb-cruise-descend profile misses:
 *  hover (cruise coefficients; validated at -0.1 % on the real logs) + motors idling on the ground.
 *  Found by replaying the real flight logs (analysis/replay_real.awk). Returns [joules, seconds]. */
function cycleExtras(m, rho) {
  return [phasePower("cruise", m, rho) * DRONE.tHover + DRONE.kGround * phasePower("takeoff", m, rho) * DRONE.tGround,
          DRONE.tHover + DRONE.tGround];
}

// ---------------------------------------------------------------- recorded flights (js/flights.js)
// The recorded flights were flown at a different site, so their measured energy is moved to
// El Paso air with the model: E_ElPaso = E_measured * model(El Paso) / model(recording site).
const REC_SITE = { t: 15, p: 97 };   // air at the recording site: degC, kPa [assumed; the dataset has no temperature]

/** Model energy of one recorded flight profile: one take-off, cruise along the path, one landing. */
function replayEnergy(ms, tC, wind, dirDeg, pKPa = PRESSURE_KPA) {
  const rho = airDensity(tC, pKPa), hw = wind * Math.cos(dirDeg * Math.PI / 180);
  const out = cruiseLeg(hw, rho, ms.speed), back = cruiseLeg(-hw, rho, ms.speed);
  if (!out || !back) return null;
  const m = DRONE.mass + ms.payload, half = ms.dist;          // half of the recorded path each way
  const tUp = ms.alt / DRONE.vUp, tDn = ms.alt / DRONE.vDown, tOut = half / out[0], tBack = half / back[0];
  const [jx, tx] = cycleExtras(m, rho);
  const J = phasePower("takeoff", m, rho) * tUp + (phasePower("cruise", m, rho) + out[1]) * tOut
          + (phasePower("cruise", m, rho) + back[1]) * tBack + phasePower("landing", m, rho) * tDn + jx;
  return { Wh: J / 3600, dur: tUp + tOut + tBack + tDn + tx, tOut: tUp + tOut + tx / 2 };
}

/** What the recorded flight really used, moved from recording-site air to El Paso air at tC. */
function measuredEnergyHere(ms, tC) {
  const here = replayEnergy(ms, tC, ms.wind, ms.dir), there = replayEnergy(ms, REC_SITE.t, ms.wind, ms.dir, REC_SITE.p);
  return ms.rec.Wh * (here && there ? here.Wh / there.Wh : 1);
}

/** Energy model for any mission (random delivery or replayed recorded flight). */
const energyOf = (ms, tC, wind, dirDeg) => ms.rec ? replayEnergy(ms, tC, wind, dirDeg) : missionEnergy(ms, tC, wind, dirDeg);

/** Mission energy (Wh), duration (s) and outbound time (s); null if the drone cannot fly it. */
function missionEnergy(ms, tC, wind, dirDeg) {
  const rho = airDensity(tC), hw = wind * Math.cos(dirDeg * Math.PI / 180);
  const out = cruiseLeg(hw, rho), back = cruiseLeg(-hw, rho);
  if (!out || !back) return null;
  const mL = DRONE.mass + ms.payload, mE = DRONE.mass;
  const tUp = ms.alt / DRONE.vUp, tDn = ms.alt / DRONE.vDown, tOut = ms.dist / out[0], tBack = ms.dist / back[0];
  const [jL, tx] = cycleExtras(mL, rho), [jE] = cycleExtras(mE, rho);   // one cycle loaded out, one empty back
  const J = phasePower("takeoff", mL, rho) * tUp + (phasePower("cruise", mL, rho) + out[1]) * tOut + phasePower("landing", mL, rho) * tDn + jL
          + phasePower("takeoff", mE, rho) * tUp + (phasePower("cruise", mE, rho) + back[1]) * tBack + phasePower("landing", mE, rho) * tDn + jE;
  return { Wh: J / 3600, dur: 2 * tUp + 2 * tDn + tOut + tBack + 2 * tx, tOut: tUp + tOut + tDn + tx };
}

// ---------------------------------------------------------------- supply
const fT = tBatt => lerpPts(BATTERY.fT, tBatt);
const usableWh = (soh, tBatt) => BATTERY.E * soh * fT(tBatt);

// ---------------------------------------------------------------- uncertainty + target
function sampleWeather(wx, ms) {
  const w0 = ms.rec ? ms.wind : wx.w;                         // recorded flights bring their own wind
  return { w: Math.max(0, w0 * (1 + 0.2 * gauss())), dir: ms.dir + 30 * gauss(), t: wx.t + 2 * gauss(), k: 1 + 0.03 * gauss() };
}
function targetOurs(wx, ms, drone) {
  const fr = [];
  for (let i = 0; i < 120; i++) {
    const s = sampleWeather(wx, ms), e = energyOf(ms, s.t, s.w, s.dir);
    const soh = Math.min(1, Math.max(0.5, drone.soh + 0.02 * gauss()));
    fr.push(e ? e.Wh * s.k / usableWh(soh, drone.T) : 1e6);
  }
  fr.sort((a, b) => a - b);
  return fr[Math.floor(0.95 * fr.length)] + RESERVE;
}

// ---------------------------------------------------------------- Part 1 hard safety check
/** Go / no-go on the drone's spec limits. Returns the reason it is unsafe, or null if it may fly. */
function specCheck(airT, wind) {
  if (wind > DRONE.windMax) return `wind ${wind.toFixed(1)} m/s is over the ${DRONE.windMax} m/s limit`;
  if (airT > DRONE.tMax) return `air ${airT} °C is over the ${DRONE.tMax} °C limit`;
  if (airT < DRONE.tMin) return `air ${airT} °C is under the ${DRONE.tMin} °C limit`;
  return null;
}

// ---------------------------------------------------------------- Part 2b: battery at the dock
const CELL_OFFSET = 5;      // hottest cell = BMS reading + 5 degC [Choi & Lee 2022]
const TAU_DOCK = 600;       // cooling time constant in the dock, s (tau = C_th * R_th) [assumed]
const WARM_RATE = 0.02;     // warming speed, degC/s [assumed]
const T_CHG_LIM = 45;       // hottest-cell limit while charging, degC [assumed]
const COP_COOL = 3;         // cooling: electrical energy = heat removed / 3 [assumed]
const ETA_CHG = 0.92;       // charger + battery efficiency [assumed]

const kAge = soh => lerpPts(BATTERY.kAge, soh);
const capacityAh = soh => BATTERY.E / BATTERY.V * soh;

/** CC-CV charge speed in SOC per second: 1.5C up to 80 %, then tapering. */
const chargeRate = soc => soc < 0.8 ? C_RATE / 3600 : C_RATE * (1 - soc) / 0.2 / 3600;

/** I_safe = min(I_CC, I_thermal): current that keeps the hottest cell under T_CHG_LIM (our derivation). */
function iThermal(soh, Tdock) {
  return Math.sqrt(Math.max(0, T_CHG_LIM - CELL_OFFSET - Tdock) / (BATTERY.R * kAge(soh) * BATTERY.Rth));
}
function safeChargeRate(soc, soh, Tdock) {
  return Math.min(chargeRate(soc), iThermal(soh, Tdock) / capacityAh(soh) / 3600);
}
const chargeCurrent = (soc, soh, Tdock) => safeChargeRate(soc, soh, Tdock) * 3600 * capacityAh(soh);

/** Battery temperature the pad settles at while charging (I^2 R heating, aged resistance). */
const padSteadyTemp = (I, soh, Tdock) => Tdock + I * I * BATTERY.R * kAge(soh) * BATTERY.Rth;

/** Predicted time to charge from soc to tgt (CC-CV closed form), s. */
function chargeTime(soc, tgt) {
  if (soc >= tgt) return 0;
  let t = 0;
  if (soc < 0.8) { t += (Math.min(tgt, 0.8) - soc) * 3600 / C_RATE; soc = 0.8; }
  if (tgt > 0.8) t += 0.2 / C_RATE * 3600 * Math.log((1 - soc) / (1 - tgt));
  return t;
}
/** Predicted time to cool the hottest cell to cellTarget in dock air Tdock: tau * ln[(T0 - Tdock) / (T* - Tdock)], s. */
function coolTime(T, cellTarget, Tdock) {
  const T0 = T + CELL_OFFSET;
  if (T0 <= cellTarget) return 0;
  if (cellTarget <= Tdock + CELL_OFFSET) return Infinity;          // dock air too warm: AC needed
  return TAU_DOCK * Math.log((T0 - Tdock - CELL_OFFSET) / (cellTarget - Tdock - CELL_OFFSET));
}
const warmTime = (T, target) => Math.max(0, (target - T) / WARM_RATE);

// ---------------------------------------------------------------- flight heat
/** Battery temperature after a flight (lumped I^2R heat model, closed form, aged resistance). */
function landingTemp(T0, tAir, Wh, dur, soh = 1) {
  const I = (Wh * 3600 / dur) / BATTERY.V, tau = BATTERY.C * BATTERY.Rth;
  const rise = I * I * BATTERY.R * kAge(soh) * (1 + 0.02 * Math.max(0, 25 - T0)) * BATTERY.Rth;
  return tAir + rise + (T0 - tAir - rise) * Math.exp(-dur / tau);
}
