# Safer Routes

Navigation apps pick the fastest route, not the safest. Safer Routes predicts crash risk for every ~200 m road segment
under the current conditions (light, weather, time of day, weekday or weekend), adjusts for how much traffic each road
carries, and tells you which of Google Maps' route options is safer, and why.

Pilot area: Monmouth University (West Long Branch, NJ) to and from Johnny Mac's (Asbury Park), The Bluffs (Long Branch)
and Target (Eatontown): 6 trips, 16 route options, 196 shared road segments.

Machine learning class project, Ziv Cohen, Monmouth University.

**Full explanation of the data, the model and the app: [docs/GUIDE.md](docs/GUIDE.md).**

## Results

| | |
|---|---|
| Data | 18,917 NJDOT crashes, 2019–2025; 2,436 on the route segments |
| Modeling table | 30,304 rows = segment × condition (32) × year |
| Split | train 2020–2024 (78% of rows), test on unseen 2025 (22%); 2019 only as history for past-crash features |
| Best model | Random forest, chosen on 2024; 14% less error (Poisson deviance) than the baseline on 2025 |
| Train vs test | ranking accuracy 80% vs 67% (a perfect model would reach about 74% on one year of random crashes) |
| Strongest features | traffic volume, past crashes on the segment, weather |
| Conditions | rain or snow about 1.6× riskier per vehicle-km; darkness alone not riskier; mornings safest |
| Finding | NJ 36 has the most crashes per km, but per car the NJ 36 route is the safest way back from Target (29 of 32 conditions) |

Full numbers: `Safer_Routes_script_output.txt`, `model_comparison.csv`, `check_fit_output.txt`, `route_risk.csv`.

## What is in this repository

```
clean_crashes.py        1. clean the raw NJDOT crash table            -> crashes_clean.csv
geocode_crashes.py      2. place crashes without coordinates on the map -> crashes_geocoded.csv
build_routes.py         3. rebuild the 16 routes from OpenStreetMap     -> segments.csv, route_segments.csv, routes.geojson
attach_crashes.py       4. attach crashes to road segments              -> crashes_on_segments.csv
build_model_table.py    5. segment x condition x year table, with traffic exposure -> model_table.csv
train_models.py         6. train and compare 6 models, test on 2025, label routes -> model_comparison.csv, route_risk.csv
check_fit.py            7. training vs test check, models combined, 2019 in training -> check_fit_output.txt
export_for_app.py       8. score every segment in every condition for the app -> web/data/*.json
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
5. The routes are compared with each other. The one with the lowest crash risk for the trip (at least 5% below the
   others) is marked **Safer route**, the others **Riskier**, each with "because" reasons: the stretch that makes
   the difference, how much rain raises each route's risk, past drunk-driving crashes at night, crashes per mile.
   Each route also shows its risk level for the conditions (Safe / Caution / Dangerous by risk per km).
   The user picks the route.
6. The page is laid out like Google Maps directions: a side panel with From / To, "Leave now" and weather, the
   conditions (light, weather, time, day), a safety summary and the route list; the map fills the rest of the screen.
   The map is satellite with road names by default (Google Maps with the browser key; otherwise free Esri imagery),
   with a Map / Satellite button. If Google's map pictures don't load within 9 seconds, the free map takes over.
   Each route has a time bubble (time + Safer / Riskier); tap a bubble, a line or a row to select a route. The
   selected route is colored by risk: green lower, orange medium, red higher, blue where we have no crash data.
   On phones the map sits between the search and the route list.

Crash data covers the 196 road segments of the pilot area around Monmouth University. A route mostly outside it shows
"No crash data" instead of a verdict. Without a Google key the app still works for the pilot trips (study routes).

### Run locally

```
cd web
npm install
npm test        # checks the app adds up risk exactly like train_models.py
npm run dev     # http://localhost:3000
```

Tip: the project folder is inside OneDrive; `node_modules` is large, so a local install there makes OneDrive sync a lot.
Vercel builds the app itself, so a local install is optional.

### Deploy on Vercel

1. vercel.com → Add New → Project → import this GitHub repository.
2. **Root Directory: `web`** (Framework: Next.js is detected).
3. Environment Variables (see `web/.env.example`):
   - `GOOGLE_MAPS_SERVER_KEY`: Google key with the **Routes API** enabled (server side)
   - `NEXT_PUBLIC_GOOGLE_MAPS_KEY`: Google key with the **Maps JavaScript API** enabled, restricted to your Vercel domain
4. Deploy. Changing a variable needs a redeploy.

Never put API keys in the code or in GitHub.

## Data sources

- NJDOT crash records, 2019–2025: https://www.nj.gov/transportation/refdata/accident/
- NJDOT Traffic Count Data System (TCDS): https://njdot.public.ms2soft.com/tcds/tsearch.asp?loc=Njdot&mod=TCDS
- Open-Meteo historical weather: https://open-meteo.com/en/docs/historical-weather-api
- OpenStreetMap via OSMnx: https://www.openstreetmap.org
- App map without a Google key: Esri World Imagery (satellite) and OpenStreetMap tiles
- Live: Google Routes API, National Weather Service API (https://api.weather.gov)

## Assumptions and limits

- Severity weights: property damage 1, possible injury 2, minor injury 3, serious injury or fatal 6.
- Traffic: each segment uses the nearest TCDS count on its own road within 2 km (174 of 196 segments); the rest use a
  typical value for their road type. A typical weekday / weekend hourly pattern splits daily traffic into hours.
  Three counts are from 2019; Deal Lake Dr and Ocean Ave borrow the nearest count on the same road.
- Town-years with missing police reports are left out: West Long Branch 2021–23, Eatontown 2023, Allenhurst 2023–25,
  Asbury Park 2025, Long Branch 2019–23.
- Only the 196 study segments are scored; a Google route mostly on other roads is shown as "not covered".
- Results are associations from past crashes, not causes, and the app gives guidance, not a guarantee.

## Use of AI tools

AI assistants helped write and debug the code. Every step is checked with measurable tests (geocoding error on held-out
crashes, row counts after joins, route maps compared with Google, traffic stations checked on the map, `npm test` for the
app's risk sums) and logged in the course AI usage log.
