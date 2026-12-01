# Drone hub simulation (animated)

Top-down animated drone hub for ASPIRE Task 3 (drone part).
Drones fly to customers and back, hover if landing is busy, land, go to the
thermal bay if the battery is too hot or too cold, wait for a charging pad,
charge to their target, (optionally) move to a launch pad, and take off again.

**Live demo:** https://awinul.github.io/drone-hub-sim/

## Run it from VS Code

1. **Unzip** the folder, then in VS Code: **File → Open Folder → `drone_hub_sim`**.
2. Pick **one** of these:
   - **Press F5** → choose *Open simulation in Edge* (or *Chrome*). The browser opens with the animation.
   - **Live Server** (VS Code will suggest it): right-click `index.html` → **Open with Live Server**.
     The page reloads every time you save a file, which is handy while editing.
   - **Terminal → Run Task… → Serve simulation (Python)**, then open http://localhost:8000.
3. Or just double-click `index.html` outside VS Code.

## Controls
- **Weather**: Normal (20 °C), Hot (40 °C), Cold (0 °C), Windy (8 m/s)
- **Scheduler**: FCFS, EDF, Greedy ready-time heuristic, MPC (rolling MILP), MPC + perfect forecast (benchmark)
- **Orders**: Normal (one every 2–5 min) or Busy (one every 0.5–1.5 min); deadlines 20 / 45 / 90 min
- **Charge target**: Fixed 100 %, Fixed 80 %, Mission-specific (ours)
- **Missions from**: Recorded flights (replays real flights from `data/flight_parameters_rebuilt.csv`: real path, speed, altitude, wind, duration and measured energy) or Random (made-up missions, model energy)
- **Cool / warm in**: Thermal bay, or On pad (cool-first on the charging pad: the design option from Part 2b)
- **Take off from**: Launch pads or straight from Charging pads (like a DJI dock)
- **Seed**: same seed + same settings = the same run at any speed (fixed 1 s time step)
- **Speed**, **Pause**, **Reset**

Ring around each drone = battery charge; yellow tick = its charge target.

**Cost** (side panel + "Cost breakdown"): failed flights × 1000 + dropped missions × 100 + late minutes × 2 + minutes waiting for a pad × 0.5 + kWh × 1. Lower is better. The weights are placeholders (`COST_W` in hub.js) and can be changed on the page while the run continues.

The drone table shows the BMS reading / hottest cell (BMS + 5 °C) and the predicted "Ready in" time (t_cool + t_charge + t_move, not counting a wait for a pad).

## Files
| File | What it does |
|---|---|
| `index.html` | Page layout |
| `css/style.css` | Look and feel |
| `js/model.js` | **Part 1 physics**: Rodrigues energy model, air density, wind, usable battery (health × cold factor), Monte Carlo 95th-percentile charge target, charging curve, in-flight heating |
| `js/hub.js` | **Hub logic**: zones and slots (`ZONES`), what each drone does every simulated second (`step`) |
| `js/render.js` | **Drawing**: sky and weather effects, zones, drones, trails |
| `js/main.js` | Buttons, animation loop, stats, log, drone table |
| `js/charts.js` | Live charts over time: where the drones are, missions waiting, hottest battery cell, cost (plain SVG, hover for values, hourly table) |
| `js/flights.js` | The 192 valid recorded flights, generated from the CSV (do not edit by hand) |
| `data/flight_parameters_rebuilt.csv` | Recorded flight dataset. After changing it, run `sh data/make_flights_js.sh` (Git Bash) to rebuild `js/flights.js` |

## Easy things to change
- `N_DRONES` (hub.js): number of drones
- `ZONES` (hub.js): how many pads / thermal slots / waiting spots, and where they are
- `WEATHER`, `RESERVE`, `C_RATE` (model.js): weather cases, reserve, charging speed
- Order rates and deadlines (hub.js): `LOADS`, `DEADLINES`

## Assumptions
Thermal values, uncertainty ranges, move times and the mission arrival rate are
assumptions. The **Compare schedulers** panel runs every scheduler in every weather (8 h, seeds 1–3)
and shows the averages. Results are illustrative.
