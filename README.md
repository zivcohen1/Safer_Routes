# Safer Routes

Navigation apps pick the fastest route, not the safest. Safer Routes predicts crash risk for every ~200 m road segment
under the current conditions (light, weather, time of day, weekday or weekend), adjusts for how much traffic each road
carries, and tells you which of Google Maps' route options is safer, and why.

Coverage: **every drivable street in Monmouth County, NJ**: 37,680 road segments, 6,570 km, 53 towns. The method was
built first on a pilot of 16 routes around Monmouth University (196 segments); the county pipeline is in `county/`.
`docs/GUIDE.md` explains both (section 14 for the county).

Machine learning class project, Ziv Cohen, Monmouth University.

**Live app: https://monmouthsaferoutes.vercel.app**

**Full explanation of the data, the model and the app: [docs/GUIDE.md](docs/GUIDE.md).**

## Results (county version, used by the app)

| | |
|---|---|
| Data | 110,934 NJDOT crashes in Monmouth County, 2019–2025; 95,506 attached to a road segment |
| Modeling table | 6,660,160 rows = segment (37,680) × condition (32) × year |
| Choosing the model | cross-validation by year: learn the years before, check 2022, 2023 and 2024 |
| Test | once, on unseen 2025; 2019 only as history for past-crash features |
| Best model | XGBoost (depth 4); 19% less error (Poisson deviance) than the baseline on 2025. An empirical Bayes model tied on error but ranked roads worse (66%), so it is not used |
| Train vs test | ranking accuracy 75.1% vs 72.9% (a perfect model would reach about 77% on one year of random crashes) |
| Strongest features | traffic volume, past crashes on the segment, segment length, weather |
| Conditions | rain or snow about 1.6× riskier per vehicle-km; darkness alone barely riskier; mornings safest |
| Finding | Route 36 by Target has 14× Parker Road's crashes per km, but about the same risk per car |

Full numbers: `county/WORKLOG.md`, `county/results/`. Pilot results (16 routes): `docs/GUIDE.md` sections 5–6,
`Safer_Routes_script_output.txt`, `model_comparison.csv`, `check_fit_output.txt`, `route_risk.csv`.

## What is in this repository

```
clean_crashes.py        1. clean the raw NJDOT crash table            -> crashes_clean.csv
geocode_crashes.py      2. place crashes without coordinates on the map -> crashes_geocoded.csv
build_routes.py         3. rebuild the 16 routes from OpenStreetMap     -> segments.csv, route_segments.csv, routes.geojson
attach_crashes.py       4. attach crashes to road segments              -> crashes_on_segments.csv
build_model_table.py    5. segment x condition x year table, with traffic exposure -> model_table.csv
train_models.py         6. train and compare 6 models, test on 2025, label routes -> model_comparison.csv, route_risk.csv
check_fit.py            7. training vs test check, models combined, 2019 in training -> check_fit_output.txt
export_for_app.py       8. score every segment in every condition for the app -> web/data/*.json (pilot)
county/                 the county pipeline, steps 1-8, and WORKLOG.md -> web/data/county/ (used by the app)
traffic_counts.csv      NJDOT TCDS traffic counts (AADT) used for exposure
weather_hourly.csv      Open-Meteo hourly rain and snow, 2019–2025
web/                    the Next.js app (deploys to Vercel): landing page at /, trip planner at /plan
docs/GUIDE.md           the complete project guide
```

Raw crash downloads, the OpenStreetMap road file and the course documents are not in the repository (see `.gitignore`).

## Run the models (Python)

```
pip install -r requirements.txt
python build_model_table.py
python train_models.py
python check_fit.py        # optional checks
python export_for_app.py   # refresh the app's data after retraining
```

Steps 1–4 need the raw NJDOT crash files and the OpenStreetMap download; their outputs (`segments.csv`,
`route_segments.csv`, `crashes_on_segments.csv`) are included, so steps 5–8 run from this repository.

## The app (`web/`)

1. You type a trip from A to B (any place or address) and a departure time.
2. The server asks the **Google Routes API** for Google's route options (key stays on the server) and keeps them
   in **Google's own order**.
3. It takes the **National Weather Service** hourly forecast for that hour (wet = 50%+ chance of rain or snow),
   the **sun's position** (day, dusk or dark), the time of day and weekday or weekend.
4. Each route is matched to the road segments it drives on; the model's risk per km for that condition is added
   up along the route.
5. The routes are compared with each other (one compact row per route; tap a row for why it is safer or riskier). The one with the lowest crash risk for the trip (at least 5% below the
   others) is marked **Safer route**, the others **Riskier**, each with "because" reasons: the stretch that makes
   the difference, how much rain raises each route's risk, past drunk-driving crashes at night, crashes per mile.
   Each route also shows its risk level for the conditions (Safe / Caution / Dangerous by risk per km).
   The user picks the route.
6. The page is laid out like Google Maps directions: a side panel with From / To, "Leave now" and weather, the
   conditions (light, weather, time, day), a safety summary and the route list; the map fills the rest of the screen.
   The map is satellite with road names by default (Google Maps with the browser key; otherwise free Esri imagery),
   with a Map / Satellite button. The free satellite map shows at once; Google's map replaces it only once Google
   has drawn it, so nobody waits for Google.
   Each route has a time bubble (time + Safer / Riskier); tap a bubble, a line or a row to select a route. The
   selected route is colored by risk: green lower, orange medium, red higher, blue where we have no crash data.
   On phones the map sits between the search and the route list.

Crash data covers every drivable street in Monmouth County (37,680 segments, stored as 384 map tiles in
`web/data/county`; a trip loads only the tiles around it). A route mostly outside the county shows "No crash data"
instead of a verdict. Without a Google key the app still works for the pilot trips (study routes).


## Data sources

- NJDOT crash records, 2019–2025: https://www.nj.gov/transportation/refdata/accident/
- NJDOT Traffic Count Data System (TCDS): https://njdot.public.ms2soft.com/tcds/tsearch.asp?loc=Njdot&mod=TCDS
- Open-Meteo historical weather: https://open-meteo.com/en/docs/historical-weather-api
- OpenStreetMap via OSMnx (pilot) and the Geofabrik New Jersey extract (county): https://www.openstreetmap.org,
  https://download.geofabrik.de/north-america/us/new-jersey.html
- App map without a Google key: Esri World Imagery (satellite) and OpenStreetMap tiles
- Live: Google Routes API, National Weather Service API (https://api.weather.gov)

## Assumptions and limits

- Severity weights: property damage 1, possible injury 2, minor injury 3, serious injury or fatal 6.
- Traffic: each segment uses the nearest TCDS count on its own road within 2 km (6,625 of 37,680 segments, the busy
  roads that hold 58% of the crashes); each side of a divided road gets half the count; one street with two names is linked by NJDOT's street code; between two counts the traffic is a distance-weighted mix; the rest get lanes × the
  county's typical count per lane for their road type, residential streets 1,000 cars a day. A typical weekday /
  weekend hourly pattern splits daily traffic into hours. The Garden State Parkway has no public mainline count, so
  its traffic is estimated (probably too low, so its risk per car is probably too high).
- Town-years with missing police reports are found automatically and left out: 40 town-years, 2.9% of crashes.
- Trips more than ~7 days ahead have no forecast; the app counts the chance of rain or snow for that month and time of
  day in 2019–2025 (expected risk = (1 − p) × dry + p × wet).
- Only Monmouth County is scored; a Google route mostly outside it is shown as "not covered".
- Results are associations from past crashes, not causes, and the app gives guidance, not a guarantee.

## Use of AI tools

AI assistants helped write and debug the code. Every step is checked with measurable tests (geocoding error on held-out
crashes, row counts after joins, route maps compared with Google, traffic stations checked on the map, `npm test` for the
app's risk sums) and logged in the course AI usage log.
