// =====================================================================
// render.js — draws the hub scene and drones as SVG every frame
// =====================================================================

const SKY = {
  Normal: ["#5fb3e6", "#bfe5f6"],
  Hot:    ["#f0a057", "#fbe3b9"],
  Cold:   ["#9fbfd6", "#e6f1f7"],
  Windy:  ["#7f97a8", "#cfdbe2"],
};
const STATE_COLOR = { charging: "#2fd39a", charged: "#9b8cff", cool: "#4aa8ff", warm: "#ffae42", wait: "#a9b4b8", fly: "#ffffff", fail: "#ff5a4e" };

function stateColor(d) {
  if (d.stage === "failed") return STATE_COLOR.fail;
  if (d.stage === "thermal") return d.heatMode === "warm" ? STATE_COLOR.warm : STATE_COLOR.cool;
  if (d.stage === "pad") return d.heatMode ? (d.heatMode === "warm" ? STATE_COLOR.warm : STATE_COLOR.cool) : d.charging ? STATE_COLOR.charging : STATE_COLOR.charged;
  if (d.stage === "wait") return d.ms ? STATE_COLOR.charged : STATE_COLOR.wait;
  if (d.stage === "launch") return STATE_COLOR.charged;
  return STATE_COLOR.fly;
}

const txt = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-size="${o.size || 13}" font-weight="${o.w || 600}" fill="${o.c || "#e8eef0"}" text-anchor="${o.a || "start"}" font-family="Barlow, sans-serif"${o.op ? ` opacity="${o.op}"` : ""}>${s}</text>`;

function defs() {
  const [a, b] = SKY[S.wx];
  return `<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
  <radialGradient id="body" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#7d8a90"/></radialGradient>
  <radialGradient id="sun" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff6c9"/><stop offset=".45" stop-color="#ffd25a"/><stop offset="1" stop-color="#ffd25a" stop-opacity="0"/></radialGradient>
  <pattern id="tarmac" width="40" height="40" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill="#28333a"/><path d="M40 0H0V40" fill="none" stroke="#2f3b43" stroke-width="1"/></pattern>
  <linearGradient id="steel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6c7a82"/><stop offset=".5" stop-color="#46535a"/><stop offset="1" stop-color="#2c363c"/></linearGradient>
  <radialGradient id="deck" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#4a575e"/><stop offset="1" stop-color="#2f3a40"/></radialGradient>
  <radialGradient id="concrete" cx=".4" cy=".35" r=".75"><stop offset="0" stop-color="#7d888d"/><stop offset="1" stop-color="#4e5a60"/></radialGradient>
  <pattern id="hazard" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="10" height="10" fill="#1b2125"/><rect width="5" height="10" fill="#f2c230"/></pattern>
  <pattern id="grate" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#3a464d"/><circle cx="3" cy="3" r="1" fill="#2a3338"/></pattern>
  <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.5"/></filter>
  <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
</defs>`;
}

function weatherFx(now) {
  const t = now / 1000; let h = "";
  if (S.wx === "Hot") {
    h += `<circle cx="70" cy="40" r="70" fill="url(#sun)"/>`;
    for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6 + t * 0.15; h += `<line x1="${70 + 34 * Math.cos(a)}" y1="${40 + 34 * Math.sin(a)}" x2="${70 + 52 * Math.cos(a)}" y2="${40 + 52 * Math.sin(a)}" stroke="#ffcf4a" stroke-width="3" stroke-linecap="round" opacity=".8"/>`; }
    h += `<rect y="170" width="1000" height="470" fill="#ff7a2a" opacity="${0.05 + 0.02 * Math.sin(t * 2)}"/>`;
  }
  if (S.wx === "Normal") h += `<circle cx="70" cy="40" r="26" fill="#ffe27a" opacity=".9"/>`;
  if (S.wx === "Cold") for (let i = 0; i < 60; i++) {
    const x = (i * 97.3 + t * 18 + 30 * Math.sin(t + i)) % 1000, y = (i * 61.7 + t * 45) % 640;
    h += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${1.5 + (i % 3)}" fill="#ffffff" opacity=".75"/>`;
  }
  if (S.wx === "Windy") for (let i = 0; i < 26; i++) {
    const x = (i * 131 + t * 420) % 1200 - 100, y = 15 + (i * 53) % 620, l = 40 + (i % 4) * 25;
    h += `<path d="M${x.toFixed(0)} ${y} q ${l / 2} -6 ${l} 0" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity=".35"/>`;
  }
  return h;
}

// Each house (and the customer standing in front of it) gets its own look
const HOUSE_STYLE = [
  { wall: "#efe3cf", trim: "#ffffff", roof: "#a9472f", door: "#6b3f2a", skin: "#f1c27d", hair: "#3b2416", shirt: "#2f7bd8", pants: "#2b3440" },
  { wall: "#d9e4ea", trim: "#f6f8f9", roof: "#4b5a66", door: "#2c5d7c", skin: "#8d5524", hair: "#1b1410", shirt: "#e0533d", pants: "#3a3f47" },
  { wall: "#f3d9b1", trim: "#fff7ea", roof: "#7a4b32", door: "#4e7a3a", skin: "#e0ac69", hair: "#6a3d1f", shirt: "#f2c230", pants: "#40566b" },
  { wall: "#e8c9c0", trim: "#fff3ef", roof: "#5b3a4a", door: "#7c2f2f", skin: "#c68642", hair: "#2a1c14", shirt: "#3aa76d", pants: "#2b3440" },
  { wall: "#f4efe6", trim: "#ffffff", roof: "#2f4a5e", door: "#a3622c", skin: "#ffdbac", hair: "#c9a15b", shirt: "#8a5cd6", pants: "#475262" },
  { wall: "#cfd8c4", trim: "#f5f8f1", roof: "#8c5a2b", door: "#33495c", skin: "#a0673d", hair: "#121212", shirt: "#ff8a3d", pants: "#2d343c" },
];

function person(st, wave, holding, t, i) {
  // feet at (0,0), about 24 px tall
  const armUp = wave ? -2.4 + 0.55 * Math.sin(t * 9 + i) : 0;   // radians from straight down
  const ax = 3.6 + 7 * Math.sin(-armUp), ay = -14 + 7 * Math.cos(armUp);
  let g = `<ellipse cx="1.5" cy="0.5" rx="6" ry="1.6" fill="#000" opacity=".25"/>`
        + `<path d="M-1.8 -9 L-2.2 -0.6 M1.8 -9 L2.2 -0.6" stroke="${st.pants}" stroke-width="2.8" stroke-linecap="round"/>`
        + `<path d="M-3.4 -0.4 h2.6 M0.8 -0.4 h2.6" stroke="#1d2226" stroke-width="1.6" stroke-linecap="round"/>`
        + `<rect x="-4" y="-17" width="8" height="9.5" rx="2.6" fill="${st.shirt}"/>`
        + `<path d="M-3.6 -15.5 L-5.6 -9" stroke="${st.shirt}" stroke-width="2.4" stroke-linecap="round"/><circle cx="-5.6" cy="-8.8" r="1.2" fill="${st.skin}"/>`;
  if (holding) g += `<path d="M3.6 -15.5 L4 -10.5" stroke="${st.shirt}" stroke-width="2.4" stroke-linecap="round"/>`
                  + `<rect x="-4.5" y="-13.5" width="9" height="7" rx=".8" fill="#c8955a" stroke="#8a6234" stroke-width=".6"/><path d="M0 -13.5 V-6.5" stroke="#e8d7a8" stroke-width="1.4"/>`;
  else g += `<path d="M3.6 -15.5 L${ax.toFixed(1)} ${ay.toFixed(1)}" stroke="${st.shirt}" stroke-width="2.4" stroke-linecap="round"/><circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="1.25" fill="${st.skin}"/>`;
  g += `<rect x="-1.2" y="-18.6" width="2.4" height="2" fill="${st.skin}"/>`
     + `<circle cx="0" cy="-21.2" r="3.4" fill="${st.skin}"/>`
     + `<path d="M-3.5 -21.4 A3.6 3.6 0 0 1 3.5 -21.4 Q 1.5 -23 -0.5 -22.4 Q -2.4 -22 -3.5 -21.4Z" fill="${st.hair}"/>`;
  return g;
}

function house(x, y, st, i, t, wave, drop) {
  const snow = S.wx === "Cold";
  const lit = "#ffe7a3", glass = "#9fcbe6";
  let g = `<g transform="translate(${x} ${y}) scale(1.25)">`;
  // yard: path to the door, shrubs
  g += `<path d="M-5 0 L5 0 L8 14 L-8 14Z" fill="#d6cdb9"/>`;
  // house shadow, chimney, walls
  g += `<rect x="-23" y="-28" width="50" height="30" fill="#000" opacity=".15"/>`
     + `<rect x="12" y="-50" width="6" height="14" fill="#8e5a46"/><rect x="11" y="-51" width="8" height="2.2" fill="#6e4434"/>`
     + `<rect x="-25" y="-30" width="50" height="30" fill="${st.wall}"/>`
     + `<rect x="15" y="-30" width="10" height="30" fill="#000" opacity=".08"/>`
     + `<path d="M-25 -9 H25 M-25 -18 H25" stroke="#000" stroke-opacity=".05" stroke-width="1"/>`
     + `<rect x="-26" y="-2" width="52" height="2" fill="#7e776b"/>`;
  // roof with overhang and shaded side
  g += `<path d="M-31 -28 L0 -50 L31 -28 Z" fill="${st.roof}"/>`
     + `<path d="M0 -50 L31 -28 L0 -28 Z" fill="#000" opacity=".18"/>`
     + `<path d="M-31 -28 L0 -50 L31 -28" fill="none" stroke="#000" stroke-opacity=".35" stroke-width="1.4" stroke-linejoin="round"/>`
     + `<rect x="-31" y="-29" width="62" height="2.4" fill="${st.trim}"/>`;
  if (snow) g += `<path d="M-31 -28 L0 -50 L31 -28 L27 -28 L0 -46.5 L-27 -28Z" fill="#ffffff" opacity=".95"/><rect x="11" y="-53" width="8" height="2" rx="1" fill="#fff"/>`;
  // attic vent
  g += `<circle cx="0" cy="-37" r="3" fill="${st.trim}"/><path d="M-2 -37 H2 M-2 -38.2 H2 M-2 -35.8 H2" stroke="#7a7266" stroke-width=".6"/>`;
  // windows with frames, mullions and sills
  for (const wx of [-20, 9]) {
    const on = (i + wx) % 3 === 0;
    g += `<rect x="${wx - 1}" y="-25" width="13" height="12" fill="${st.trim}"/>`
       + `<rect x="${wx}" y="-24" width="11" height="10" fill="${on ? lit : glass}"/>`
       + `<path d="M${wx} -24 L${wx + 5} -24 L${wx} -18Z" fill="#fff" opacity=".35"/>`
       + `<path d="M${wx + 5.5} -24 V-14 M${wx} -19 H${wx + 11}" stroke="${st.trim}" stroke-width="1.2"/>`
       + `<rect x="${wx - 2}" y="-13" width="15" height="1.6" fill="${st.trim}"/>`
       + `<rect x="${wx - 4}" y="-25" width="2.6" height="12" fill="${st.door}" opacity=".85"/><rect x="${wx + 12.4}" y="-25" width="2.6" height="12" fill="${st.door}" opacity=".85"/>`;
  }
  // door, porch light, step
  g += `<rect x="-6" y="-19" width="12" height="19" fill="${st.trim}"/>`
     + `<rect x="-4.8" y="-17.8" width="9.6" height="17.8" fill="${st.door}"/>`
     + `<rect x="-3.4" y="-16" width="6.8" height="5" fill="#000" opacity=".15"/><rect x="-3.4" y="-9" width="6.8" height="6" fill="#000" opacity=".15"/>`
     + `<circle cx="2.8" cy="-8.5" r=".9" fill="#e3c26a"/>`
     + `<circle cx="-8.5" cy="-16" r="1.4" fill="#ffe08a"/>`
     + `<rect x="-8" y="0" width="16" height="2.2" fill="#b3ab9b"/>`;
  // shrubs and a mailbox
  const leaf = snow ? "#dfe9ee" : S.wx === "Hot" ? "#7c8f3a" : "#3f8a43";
  g += `<ellipse cx="-19" cy="-1" rx="7" ry="4.5" fill="${leaf}"/><ellipse cx="-14" cy="-2" rx="4" ry="3.5" fill="${leaf}" opacity=".85"/>`
     + `<ellipse cx="19" cy="-1" rx="6" ry="4" fill="${leaf}"/>`
     + `<rect x="-29.5" y="2" width="1.4" height="9" fill="#5c4a3a"/><rect x="-32" y="-1" width="6.4" height="4" rx="1.6" fill="#3d4a55"/>`;
  // parcel on the lawn just after drop, then the customer picks it up
  const k = drop ? (S.t - drop.t) / 90 : 1;
  if (drop && k < 0.45) g += `<rect x="-17" y="2" width="9" height="7" rx=".8" fill="#c8955a" stroke="#8a6234" stroke-width=".6"/><path d="M-12.5 2 V9" stroke="#e8d7a8" stroke-width="1.4"/>`;
  // customer in the front yard
  const px = drop && k < 0.45 ? 22 - 30 * Math.min(1, k / 0.45) : 22;   // walks to the parcel
  g += `<g transform="translate(${px.toFixed(1)} 11)">${person(st, wave, drop && k >= 0.45, t, i)}</g>`;
  if (drop) g += `<circle cx="-12" cy="6" r="${10 + 24 * k}" fill="none" stroke="#2fd39a" stroke-width="2.5" opacity="${(1 - k).toFixed(2)}"/>`;
  return g + "</g>";
}

function houses(now) {
  const t = now / 1000;
  const grass = S.wx === "Cold" ? "#e4edf1" : S.wx === "Hot" ? "#b7ad62" : "#79b259";
  let h = `<rect x="196" y="74" width="608" height="38" rx="14" fill="${grass}"/>`
        + `<rect x="196" y="100" width="608" height="7" fill="#d9d3c6"/><path d="M196 100 H804" stroke="#b8b1a3" stroke-width="1"/>`;
  // trees at the ends of the street
  for (const tx of [210, 790]) {
    const c = S.wx === "Cold" ? "#cfdde4" : S.wx === "Hot" ? "#8a9a3e" : "#2f7a3b";
    h += `<rect x="${tx - 1.5}" y="70" width="3" height="16" fill="#6b4a32"/><circle cx="${tx}" cy="64" r="11" fill="${c}"/><circle cx="${tx - 5}" cy="68" r="7" fill="${c}"/><circle cx="${tx + 4}" cy="58" r="6" fill="#fff" opacity=".12"/>`;
  }
  HOUSES.forEach(([x, y], i) => {
    const incoming = S.drones.some(d => d.stage === "sky" && d.fly.house === i && !d.fly.dropped);
    const drop = S.drops.find(p => p.house === i);
    h += house(x, y, HOUSE_STYLE[i % HOUSE_STYLE.length], i, t, incoming, drop);
  });
  return h + txt(500, 122, "customers", { c: "#1f3540", w: 500, a: "middle", size: 12, op: .8 });
}

function zone(x, y, w, hgt, title, color, dashed) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${hgt}" rx="16" fill="#323e46" fill-opacity=".85" stroke="${color}" stroke-width="2"${dashed ? ' stroke-dasharray="7 6"' : ""}/>`
       + `<rect x="${x}" y="${y}" width="${w}" height="28" rx="16" fill="${color}" fill-opacity=".18"/>`
       + txt(x + 14, y + 19, title, { c: color, w: 700, size: 13 });
}

function fan(x, y, spin, color) {
  let g = `<g transform="translate(${x} ${y})"><circle r="20" fill="none" stroke="${color}" stroke-opacity=".5" stroke-width="2"/>`;
  for (let i = 0; i < 3; i++) { const a = spin + i * 2.094; g += `<path d="M0 0 Q ${14 * Math.cos(a - .5)} ${14 * Math.sin(a - .5)} ${17 * Math.cos(a)} ${17 * Math.sin(a)} Q ${8 * Math.cos(a + .4)} ${8 * Math.sin(a + .4)} 0 0Z" fill="${color}" opacity=".55"/>`; }
  return g + `<circle r="3" fill="${color}"/></g>`;
}

// Round concrete pad with painted ring, marking letter and edge lights
function helipad(x, y, r, letter, ring, active) {
  let g = `<circle cx="${x + 3}" cy="${y + 4}" r="${r + 2}" fill="#000" opacity=".35" filter="url(#soft)"/>`
        + `<circle cx="${x}" cy="${y}" r="${r + 1}" fill="url(#concrete)" stroke="#1d2428" stroke-width="1.5"/>`;
  // expansion joints / wear
  g += `<path d="M${x - r} ${y} H${x + r} M${x} ${y - r} V${y + r}" stroke="#000" stroke-opacity=".12" stroke-width="1"/>`
     + `<ellipse cx="${x - r * .25}" cy="${y + r * .3}" rx="${r * .35}" ry="${r * .15}" fill="#000" opacity=".08"/>`;
  g += `<circle cx="${x}" cy="${y}" r="${r - 4}" fill="none" stroke="${ring}" stroke-width="${r > 40 ? 5 : 4}" opacity="${active ? 1 : .6}"/>`
     + `<circle cx="${x}" cy="${y}" r="${r - 12}" fill="none" stroke="#fff" stroke-width="2" opacity="${active ? .8 : .35}"/>`;
  const s = r / 44, o = active ? .92 : .4;
  if (letter === "H") g += `<g fill="#fff" opacity="${o}"><rect x="${x - 11 * s}" y="${y - 14 * s}" width="${5 * s}" height="${28 * s}"/><rect x="${x + 6 * s}" y="${y - 14 * s}" width="${5 * s}" height="${28 * s}"/><rect x="${x - 6 * s}" y="${y - 2.5 * s}" width="${12 * s}" height="${5 * s}"/></g>`;
  else g += `<path d="M${x} ${y - 15 * s} L${x + 11 * s} ${y + 2 * s} H${x + 4 * s} V${y + 14 * s} H${x - 4 * s} V${y + 2 * s} H${x - 11 * s}Z" fill="#fff" opacity="${o}"/>`;
  // recessed edge lights
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4 + Math.PI / 8; g += `<circle cx="${(x + (r - 4) * Math.cos(a)).toFixed(1)}" cy="${(y + (r - 4) * Math.sin(a)).toFixed(1)}" r="2" fill="${active ? "#9be7ff" : "#56636a"}" stroke="#1d2428" stroke-width=".8"/>`; }
  return g;
}

// Charging dock: steel housing, hazard border, landing target, charge contacts, status display
function chargingDock(x, y, i, d, here, on, t) {
  const L = x - 54, T = y - 46;
  let g = "";
  if (on) g += `<rect x="${L - 4}" y="${T - 4}" width="116" height="116" rx="14" fill="#2fd39a" opacity="${(0.16 + 0.12 * Math.sin(t * 4 + i)).toFixed(2)}" filter="url(#glow)"/>`;
  g += `<rect x="${L + 4}" y="${T + 6}" width="108" height="108" rx="10" fill="#000" opacity=".4" filter="url(#soft)"/>`
     + `<rect x="${L}" y="${T}" width="108" height="108" rx="10" fill="url(#steel)" stroke="#151b1f" stroke-width="1.5"/>`
     + `<rect x="${L + 1.5}" y="${T + 1.5}" width="105" height="3" rx="1.5" fill="#fff" opacity=".18"/>`
     + `<rect x="${L + 5}" y="${T + 5}" width="98" height="98" rx="7" fill="url(#hazard)"/>`
     + `<rect x="${L + 10}" y="${T + 10}" width="88" height="88" rx="5" fill="url(#deck)" stroke="#1b2226" stroke-width="1"/>`;
  // corner bolts
  for (const [bx, by] of [[L + 3.5, T + 3.5], [L + 104.5, T + 3.5], [L + 3.5, T + 104.5], [L + 104.5, T + 104.5]]) g += `<circle cx="${bx}" cy="${by}" r="1.6" fill="#a8b4ba" stroke="#20282c" stroke-width=".6"/>`;
  // landing target
  g += `<circle cx="${x}" cy="${y}" r="27" fill="none" stroke="#ffffff" stroke-opacity=".55" stroke-width="2"/>`
     + `<circle cx="${x}" cy="${y}" r="19" fill="none" stroke="#f2c230" stroke-opacity=".45" stroke-width="1.5" stroke-dasharray="5 4"/>`
     + `<path d="M${x - 33} ${y} h7 M${x + 26} ${y} h7 M${x} ${y - 33} v7 M${x} ${y + 26} v7" stroke="#fff" stroke-opacity=".6" stroke-width="2"/>`;
  // copper charging contacts under the drone's feet
  for (const [cx, cy] of [[-14, -14], [14, -14], [-14, 14], [14, 14]]) {
    g += `<rect x="${x + cx - 4.5}" y="${y + cy - 4.5}" width="9" height="9" rx="1.5" fill="${on ? "#5cf0b6" : "#b8793f"}" stroke="#5a3a1c" stroke-width=".8"/>`;
    if (on) g += `<rect x="${x + cx - 6}" y="${y + cy - 6}" width="12" height="12" rx="3" fill="#2fd39a" opacity=".45" filter="url(#soft)"/>`;
  }
  // status display: pad id, LED, charge bar
  const soc = here ? Math.max(0, Math.min(1, d.soc)) : 0, col = on ? "#2fd39a" : here ? "#9b8cff" : d ? "#f2c230" : "#55626a";
  g += `<rect x="${x - 36}" y="${y + 33}" width="72" height="14" rx="3" fill="#0f1518" stroke="#3d4a51" stroke-width="1"/>`
     + txt(x - 31, y + 44, `P${i + 1}`, { c: "#8fa0a6", size: 10, w: 700 })
     + `<circle cx="${x - 13}" cy="${y + 40}" r="2.6" fill="${col}"${on ? ` opacity="${(0.6 + 0.4 * Math.sin(t * 6 + i)).toFixed(2)}"` : ""}/>`
     + `<rect x="${x - 7}" y="${y + 37}" width="40" height="6" rx="1.5" fill="#24303a"/>`;
  if (here) g += `<rect x="${x - 7}" y="${y + 37}" width="${(40 * soc).toFixed(1)}" height="6" rx="1.5" fill="${col}"/>`;
  // side vents of the dock housing
  for (let k = 0; k < 4; k++) g += `<rect x="${L + 1.5}" y="${T + 34 + k * 10}" width="2.5" height="6" rx="1" fill="#1b2226"/><rect x="${L + 104}" y="${T + 34 + k * 10}" width="2.5" height="6" rx="1" fill="#1b2226"/>`;
  return g;
}

function hubLayout(now) {
  const t = now / 1000; let h = "";
  // taxi lines
  h += `<path d="M884 268 L 842 268 M884 388 C 864 388, 866 440, 846 440 M650 500 L 616 500 M176 316 L 148 316" fill="none" stroke="#f2c230" stroke-width="3" stroke-dasharray="10 9" opacity=".6"/>`;
  // launch
  h += zone(30, 200, 118, 230, "LAUNCH", S.launchPads ? "#f2c230" : "#5f6b72", true);
  ZONES.launch.forEach(([x, y]) => h += helipad(x, y, 36, "L", S.launchPads ? "#f2c230" : "#5f6b72", S.launchPads));
  if (!S.launchPads) h += txt(89, 420, "not used", { a: "middle", size: 12, c: "#8a969b", w: 500 });
  // charging pads
  h += zone(176, 200, 440, 330, "CHARGING PADS  ·  first come, first served", "#2fd39a");
  ZONES.pad.forEach(([x, y], i) => {
    const d = S.occ.pad[i], here = d && d.stage === "pad", on = here && d.charging;
    h += chargingDock(x, y, i, d, here, on, t);
  });
  // thermal bay
  h += zone(650, 200, 192, 168, "THERMAL BAY", "#4aa8ff");
  ZONES.thermal.forEach(([x, y], i) => {
    const d = S.occ.thermal[i], warm = d && d.heatMode === "warm";
    h += `<rect x="${x - 36}" y="${y - 30}" width="72" height="62" rx="10" fill="${d ? (warm ? "#4a3a24" : "#20425e") : "#2a363d"}" stroke="${d ? (warm ? "#ffae42" : "#4aa8ff") : "#3d4b53"}" stroke-width="1.5"/>`;
    if (d && d.stage === "thermal") h += fan(x, y, warm ? 0 : t * 6, warm ? "#ffae42" : "#8cc8ff");
  });
  // waiting area
  h += zone(650, 398, 196, 200, "WAITING AREA  ·  outdoors", "#a9b4b8", true);
  // landing
  h += txt(928, 218, "LANDING", { c: "#f2c230", w: 700, a: "middle" });
  ZONES.land.forEach(([x, y], i) => {
    const incoming = S.drones.some(d => d.stage === "move" && d.zone === "land" && d.slot === i);
    h += helipad(x, y, 44, "H", "#f2c230", true);
    if (incoming) for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; h += `<circle cx="${x + 44 * Math.cos(a)}" cy="${y + 44 * Math.sin(a)}" r="3.5" fill="#f2c230" opacity="${0.4 + 0.6 * ((Math.sin(t * 8 + k) + 1) / 2)}"/>`; }
  });
  h += `<rect x="864" y="500" width="126" height="102" rx="16" fill="none" stroke="#c9d3d6" stroke-opacity=".6" stroke-dasharray="3 6"/>` + txt(927, 620, "hovering, waiting to land", { size: 11, a: "middle", w: 500, c: "#c9d3d6" });
  return h;
}

function droneSvg(d, now) {
  const [x, y, air] = dronePos(d), c = stateColor(d), s = 1 + 0.18 * air, spin = now / 25 + d.id;
  let g = `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)})">`;
  if (air > 0.05) g += `<ellipse cx="${8 + 16 * air}" cy="${12 + 22 * air}" rx="${20 - 4 * air}" ry="${8 - 2 * air}" fill="#000" opacity="${0.28 - 0.1 * air}"/>`;
  if (d.stage === "failed") for (let k = 0; k < 3; k++) { const ph = ((now / 900 + k / 3) % 1); g += `<circle cx="${6 * Math.sin(ph * 6 + k)}" cy="${-14 - 30 * ph}" r="${5 + 9 * ph}" fill="#555" opacity="${0.5 * (1 - ph)}"/>`; }
  g += `<g transform="scale(${s.toFixed(3)})">`;
  g += `<line x1="-14" y1="-14" x2="14" y2="14" stroke="#141b1f" stroke-width="5" stroke-linecap="round"/><line x1="14" y1="-14" x2="-14" y2="14" stroke="#141b1f" stroke-width="5" stroke-linecap="round"/>`;
  for (const [a, b] of [[-14, -14], [14, -14], [-14, 14], [14, 14]]) {
    if (air > 0.05) g += `<circle cx="${a}" cy="${b}" r="9" fill="#ffffff" opacity=".22"/>`;
    const r = air > 0.05 ? spin : 0.6;
    g += `<line x1="${(a - 8 * Math.cos(r)).toFixed(1)}" y1="${(b - 8 * Math.sin(r)).toFixed(1)}" x2="${(a + 8 * Math.cos(r)).toFixed(1)}" y2="${(b + 8 * Math.sin(r)).toFixed(1)}" stroke="#dfe7ea" stroke-width="2.2" stroke-linecap="round"/>`
       + `<circle cx="${a}" cy="${b}" r="2.4" fill="#141b1f"/>`;
  }
  // battery ring (charge) + target tick
  const R = 13.5, C = 2 * Math.PI * R, soc = Math.max(0, Math.min(1, d.soc));
  g += `<circle r="${R}" fill="none" stroke="#141b1f" stroke-width="4"/>`
     + `<circle r="${R}" fill="none" stroke="${soc < 0.15 ? "#ff5a4e" : "#2fd39a"}" stroke-width="3.2" stroke-dasharray="${(C * soc).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90)"/>`;
  if (d.tgt != null) { const a = -Math.PI / 2 + 2 * Math.PI * Math.min(1, d.tgt); g += `<line x1="${(10 * Math.cos(a)).toFixed(1)}" y1="${(10 * Math.sin(a)).toFixed(1)}" x2="${(18 * Math.cos(a)).toFixed(1)}" y2="${(18 * Math.sin(a)).toFixed(1)}" stroke="#f2c230" stroke-width="2.5" stroke-linecap="round"/>`; }
  g += `<circle r="9.5" fill="url(#body)" stroke="${c}" stroke-width="3"/>` + txt(0, 4, d.id, { size: 11, w: 700, a: "middle", c: "#12191c" });
  return g + "</g></g>";
}

function trails() {
  let h = "";
  for (const d of S.drones) if (d.stage === "sky") {
    const [x, y] = dronePos(d), out = (S.t - d.fly.start) < d.fly.tOut, [hx, hy] = dropPoint(d.fly.house);
    h += `<line x1="${x.toFixed(0)}" y1="${y.toFixed(0)}" x2="${out ? hx : 955}" y2="${out ? hy : 168}" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="2 6" opacity=".55"/>`;
  }
  return h;
}

function renderScene(svg, now) {
  const wx = WEATHER[S.wx];
  let h = defs() + `<rect width="1000" height="170" fill="url(#sky)"/><rect y="170" width="1000" height="470" fill="url(#tarmac)"/>`;
  h += weatherFx(now) + houses(now) + `<rect y="166" width="1000" height="5" fill="#f2c230"/>`;
  h += hubLayout(now) + trails();
  const order = [...S.drones].sort((a, b) => dronePos(a)[2] - dronePos(b)[2]);
  h += order.map(d => droneSvg(d, now)).join("");
  // HUD chips
  h += `<g transform="translate(160 120)"><rect width="250" height="30" rx="15" fill="#10181c" opacity=".75"/>` + txt(14, 20, `${S.wx}  ·  ${wx.t} °C  ·  wind ${wx.w} m/s`, { size: 13 }) + `</g>`;
  h += `<g transform="translate(700 120)"><rect width="160" height="30" rx="15" fill="#10181c" opacity=".75"/>` + txt(14, 20, `Missions waiting: ${S.missions.length}`, { size: 13 }) + `</g>`;
  svg.innerHTML = h;
}
