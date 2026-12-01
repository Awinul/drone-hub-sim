#!/bin/sh
# Rebuilds js/flights.js from data/flight_parameters_rebuilt.csv (keeps only valid flights),
# joined on flight number with the official data/parameters.csv (Rodrigues et al. 2022, figshare),
# which adds payload (g -> kg), true local date and time, and route. The drone clock dates in the
# rebuilt file are unreliable, so date/time come from parameters.csv.
# Run from the drone_hub_sim folder:  sh data/make_flights_js.sh
awk -F, '
  FNR == NR { if (FNR > 1) { pay[$1] = $3 / 1000; day[$1] = $5; hhmm[$1] = $6; route[$1] = $7 } next }
  FNR == 1 { next }
  $19 == "True" && $7 > 0 && $9 > 0 {
    if (!($1 in pay)) { missing++; next }
    rows = rows sprintf("  [%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,\"%s\",\"%s\",\"%s\"],\n", $1, $4, $5, $6, $7, $8, $9, $14, $15, pay[$1], day[$1], hhmm[$1], route[$1]); n++ }
  END {
    print "// =====================================================================";
    print "// flights.js: recorded delivery-drone flights, generated from";
    print "//   data/flight_parameters_rebuilt.csv + data/parameters.csv by data/make_flights_js.sh (do not edit by hand)";
    print "// Only rows with valid = True are kept (" n " flights" (missing ? ", " missing " without parameters skipped" : "") ").";
    print "// payload in kg, date and time are local (from the official parameters file).";
    print "// =====================================================================";
    print "const FLIGHT_COLS = [\"flight\", \"dur\", \"alt\", \"speed\", \"path\", \"maxDist\", \"Wh\", \"wind\", \"windMax\", \"payload\", \"date\", \"time\", \"route\"];";
    print "const FLIGHTS = [";
    printf "%s", rows;
    print "].map(r => Object.fromEntries(FLIGHT_COLS.map((k, i) => [k, r[i]])));";
  }' data/parameters.csv data/flight_parameters_rebuilt.csv > js/flights.js
