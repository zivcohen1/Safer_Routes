# Safer Routes: the complete project guide

This guide explains everything in the project: the data, each script, the model and why it was chosen,
how the app gets routes, maps and weather, and what to improve next. It is written so you can read it once,
understand it, and teach it to someone else.

**Two versions.** Sections 1–13 explain the method on the **pilot**: 16 study routes around Monmouth University
(196 segments). Section 14 is the **county version**, the same method for every street in Monmouth County
(37,680 segments), with cross-validation by year. **The app now runs on the county version.** Read the pilot first
(it is small enough to follow by hand), then section 14 for what changed and why.

Pilot numbers come from the pilot's final run (`Safer_Routes_script_output.txt`, `check_fit_output.txt`,
`model_comparison.csv`). County numbers come from `county/WORKLOG.md` and `county/data/train_log.txt`.

**Contents**

1. [The idea in one minute](#1-the-idea-in-one-minute)
2. [The big picture](#2-the-big-picture)
3. [The data sources](#3-the-data-sources)
4. [The pipeline, script by script](#4-the-pipeline-script-by-script)
5. [The model](#5-the-model)
6. [From road pieces to route labels](#6-from-road-pieces-to-route-labels)
7. [The web app](#7-the-web-app)
8. [Keys, security and deployment](#8-keys-security-and-deployment)
9. [Assumptions and limits](#9-assumptions-and-limits)
10. [Questions people ask](#10-questions-people-ask)
11. [What to improve next](#11-what-to-improve-next)
12. [Glossary](#12-glossary)
13. [Where everything is](#13-where-everything-is)
14. [The county version: every street in Monmouth County](#14-the-county-version-every-street-in-monmouth-county)

---

## 1. The idea in one minute

Navigation apps pick the fastest route, not the safest one. Safer Routes keeps Google Maps' route options and
adds a safety check on top:

1. The road network around Monmouth University is cut into **196 road pieces ("segments") of about 200 m**.
2. For every segment, a machine learning model predicts the **crash risk per car** for a given moment:
   daylight, dusk or dark; dry or wet; time of day; weekday or weekend.
3. When you ask for a trip, Google returns its route options. The app finds which segments each route drives on,
   adds up their risk, and marks each route **Safer**, **About as safe** or **Riskier**, with the reasons.

The key idea is **risk per car, not crash count**. A road with 10 times the traffic will have more crashes even
if it is no more dangerous. Dividing crashes by how much driving happens on a road makes roads comparable.
That is why Route 36 by Target, which has the most crashes per km, is still the safest way back from Target in
29 of 32 conditions: it carries about 61,000 cars a day.

---

## 2. The big picture

```mermaid
flowchart LR
  subgraph Data
    A[NJDOT crash records<br/>2019–2025]
    B[NJDOT traffic counts<br/>TCDS]
    C[Open-Meteo<br/>hourly weather]
    D[OpenStreetMap<br/>roads]
  end
  subgraph Python pipeline
    E[clean_crashes.py] --> F[geocode_crashes.py] --> H[attach_crashes.py]
    G[build_routes.py] --> H
    H --> I[build_model_table.py] --> J[train_models.py] --> K[export_for_app.py]
  end
  A --> E
  D --> G
  B --> I
  C --> I
  K --> L[(web/data/*.json<br/>risk of every segment<br/>in every condition)]
  subgraph Web app on Vercel
    M[Google Routes API<br/>route options] --> O[/api/plan/]
    N[National Weather Service<br/>forecast] --> O
    L --> O
    O --> P[Map + route list<br/>Safer / Riskier + reasons]
  end
```

Two halves:

- **Offline (Python, on your computer).** Turns raw public data into a model, then into ready-made tables:
  the predicted risk of each of the 196 segments in each of the 32 conditions.
- **Online (the web app).** Gets live routes and the live forecast, then looks up those tables. No Python
  runs on the server; the model's answers are already computed. That keeps the app fast and free to host.

---

## 3. The data sources

| Source | What it gives | Years | How we got it | File in the folder |
|---|---|---|---|---|
| NJDOT crash records | Every police-reported crash: date, time, place, light, weather, road surface, road type, speed limit, severity, alcohol | 2019–2025 | Downloaded the yearly "Crash" tables (CSV) from NJDOT's crash data page | `Crash_*.csv` (not in GitHub, large) → `crashes_clean.csv` |
| NJDOT Traffic Count Data System (TCDS) | AADT = average daily traffic at count stations | latest count per station (most 2022–2025, three from 2019) | Looked up each route road on the TCDS website and recorded the station, location and AADT | `traffic_counts.csv` |
| Open-Meteo historical weather | Hourly rain, snowfall and precipitation at Monmouth University | 2019–2025 | The archive API link in `build_model_table.py` (`WEATHER_LINK`) | `weather_hourly.csv` |
| OpenStreetMap (via the OSMnx library) | The road network: road names, road type, lanes, speed limit, one-way | current | `build_routes.py` downloads it | `roads.graphml` (cache, not in GitHub) |
| Google Routes API | Live route options, travel times, traffic | live | The app's server calls it | none |
| Google Maps JavaScript API | The map in the browser | live | The app's browser page loads it | none |
| National Weather Service (api.weather.gov) | Live hourly forecast | next ~7 days | The app's server calls it (free, no key) | none |

**The study area.** Six trips, each direction counted separately: Monmouth University to and from Johnny Mac's
(Asbury Park), The Bluffs (Long Branch) and Target (Eatontown). Google offered 2–3 options per trip, 16 route
options in total. They cross 8 towns: West Long Branch, Long Branch, Eatontown, Oceanport, Ocean Township, Deal,
Allenhurst and Asbury Park. Those 8 towns had **18,917 crashes in 2019–2025**; **2,436** of them happened on
the study roads.

---

## 4. The pipeline, script by script

Run order: `clean_crashes.py → geocode_crashes.py → build_routes.py → attach_crashes.py → build_model_table.py →
train_models.py → check_fit.py → export_for_app.py`. Steps 1–4 need the raw downloads; their outputs are in
GitHub, so anyone can rerun steps 5–8.

### Step 1. `clean_crashes.py`: clean the crash table

- Reads every `crash_*.csv`, removes duplicates (same crash ID in two files).
- Keeps 28 of the 125 columns: ID, town, date, time, coordinates, street, cross street, milepost, light,
  weather, surface, road type, speed limit, severity, alcohol.
- Turns codes into words using the NJDOT data dictionary (v1.6). Example: light code 4 or 5 → `dark_unlit`,
  6 or 7 → `dark_lit`. Severity uses the KABCO scale: **O** no injury, **C** possible injury, **B** minor injury,
  **A** serious injury, **K** fatal.
- Reads dates written in different formats (`2024-05-06`, `05/06/2024`, `05062024`): one file format had broken
  13,012 dates before this fix. Reads times like `928` as 09:28.
- Keeps coordinates only if they fall inside New Jersey.

Output: `crashes_clean.csv`.

### Step 2. `geocode_crashes.py`: put crashes without coordinates back on the map

About 30% of crashes had no coordinates, and about 6% had wrong ones. Two methods, from the crashes that do have
good coordinates:

1. **Milepost.** A state or county road has an SRI code and mileposts (distance along the road). A crash at
   milepost 3.40 on a road is placed between located crashes at mileposts 3.35 and 3.45 on the same road
   (only if they are at most 0.5 mile apart).
2. **Intersection.** A crash reported at "Cedar Ave & Norwood Ave" gets the median location of located crashes
   at that same pair of streets.

**Accuracy check:** 20% of the located crashes were hidden, placed again with these methods, and compared with
their true position. Result: **97% located, 10 m median error.**

Output: `crashes_geocoded.csv`.

### Step 3. `build_routes.py`: rebuild the 16 routes and cut them into segments

Google routes cannot be exported as data, so each option was rebuilt on the OpenStreetMap network:

- The fastest path by travel time (like Google), with the option's own roads made cheaper (`prefer`) and other
  roads made more expensive (`avoid`), so the path follows the same roads as the Google option.
- One-way streets are respected, so a return trip can differ from the way there.
- All routes are then cut into shared pieces of about 200 m. Shared means: if three routes use the same block of
  Cedar Ave, it is **one** segment, so each crash is counted once.

Result: **196 segments, 38.5 km of road.** Each segment keeps its OpenStreetMap features: road name, road type
(`highway`), lanes, speed limit, one-way, direction.

Outputs: `segments.csv`, `route_segments.csv` (which segments each route uses, in order), `routes.geojson`,
`routes_map.html`.

### Step 4. `attach_crashes.py`: attach crashes to segments

A crash is attached to a segment when:

- it lies **within 50 m** of the segment, and
- its street or cross street **matches the segment's road** (by name or route number). This keeps out crashes
  on a parallel side street that just happens to be close.
- On divided roads, the crash's direction of travel picks the right side.

**Incomplete town-years are marked and left out of training.** Some towns reported far fewer crashes in some
years (West Long Branch reported 16 crashes in a year that normally has about 250). Left out: West Long Branch
2021–23, Eatontown 2023, Allenhurst 2023–25, Asbury Park 2025, Long Branch 2019–23.

Output: `crashes_on_segments.csv` (2,436 crashes; 2,230 in complete town-years).

### Step 5. `build_model_table.py`: build the table the models learn from

**One row = one segment, in one condition, in one year.**
Example row: the NJ 36 segment by Target, dark, raining, 10 pm–4 am, weekend, 2022.

**A condition** is the combination of four things:

| Part | Values | How it is decided |
|---|---|---|
| Light | day, twilight, dark | From the **sun's position** (a NOAA formula): above the horizon = day, 0° to −6° = twilight, below −6° = dark |
| Weather | dry, precip (rain or snow) | An hour is wet if Open-Meteo shows rain > 0.1 mm, precipitation > 0.1 mm, or any snowfall. A crash is wet if its hour was wet **or** the police report says rain or snow |
| Time of day | late_night 22–4, morning 4–10, midday 10–16, evening 16–22 | The clock |
| Day type | weekday (Mon–Fri), weekend (Sat–Sun) | The calendar |

3 × 2 × 4 × 2 = 48 combinations, but only **32 actually happen** (there is no daylight at 2 am).

Rows: 196 segments × 32 conditions × 7 years, minus incomplete town-years = **30,304 rows**.

**Each row holds:**

- `crashes` and `crashes_weighted`: crashes on that segment in that condition and year. Weighted by severity:
  **O = 1, C = 2, B = 3, A = 6, K = 6**. Moderate on purpose, so a few fatal crashes cannot dominate.
- `hours`: how many hours that condition happened that year (from the weather file and the sun).
- `exposure`: **how much driving happened there in those hours, in vehicle-km**:

  > exposure = AADT × (share of a day's traffic that falls in those hours, summed over the year) × length in km

  The share of traffic per hour comes from a typical weekday and weekend pattern (rush-hour peaks on weekdays).
  Example: AADT 20,000, a 0.2 km segment, and a condition whose hours add up to 12 "days' worth" of traffic in a
  year → 20,000 × 12 × 0.2 = 48,000 vehicle-km.
- **Traffic (AADT)**: each segment uses the nearest TCDS station **on its own road within 2 km** (174 segments).
  The other 22 use a typical value for their road type (for example, residential street 1,000 cars a day).
- **Road features**: road type, town, length, lanes, speed limit, one-way.
- **Past features**, computed **only from earlier years** (so the model never sees the future):
  past weighted crashes per year, past alcohol crashes per year, share of past dark crashes on lit roads.

**Why 95% of rows have zero crashes:** a 200 m block in one specific condition in one year is a small slice of
time and road. That is normal for crash data and is why we use a Poisson model (section 5).

**First look, before any model** (2020–2024, crashes per million vehicle-km):

| Condition | Rate | Meaning |
|---|---|---|
| Dry vs rain or snow | 2.43 vs 3.87 | Rain or snow is about **1.6×** riskier per mile driven |
| Day vs twilight vs dark | 2.69 vs 1.63 vs 2.53 | Darkness alone is not riskier per car here (most of these roads are lit) |
| Morning vs others | 1.84 vs 2.68–2.91 | Mornings are calmest |
| Weekday vs weekend | 2.79 vs 2.14 | Weekends are lower per car |

Output: `model_table.csv`.

### Step 6. `train_models.py`: train, compare, test, label

Trains six models, tunes them, picks the best one on 2024, tests once on 2025, measures what drives the
predictions, then scores and labels all 16 routes in all 32 conditions. Details in section 5.

Outputs: `model_comparison.csv`, `predictions_2025.csv`, `route_risk.csv`.

### Step 7. `check_fit.py`: the "is it overfitting?" checks

- Training score vs test score for every model.
- Random forest and XGBoost averaged together (does combining help?).
- Training with 2019 included (does more history help?).

Output: `check_fit_output.txt`.

### Step 8. `export_for_app.py`: give the app its numbers

Rebuilds the chosen model exactly as `train_models.py` fitted it, then writes four files for the app:

| File | What is inside |
|---|---|
| `web/data/risk.json` | Predicted risk of each of the 196 segments in each of the 32 conditions (expected severity-weighted crashes per million vehicle-km) |
| `web/data/segments.json` | Each segment's shape, road name, town, traffic, one-way |
| `web/data/facts.json` | Each segment's crash history: crashes, injuries, dark, wet, late night, alcohol |
| `web/data/meta.json` | Model summary, label cutoffs, condition rates, the 4 places, the 16 routes |

It also checks itself: adding up the exported numbers along each route gives `route_risk.csv` back
(largest difference 0.0006%).

---

## 5. The model

### 5.1 What exactly is predicted

For each row, the model predicts the **expected number of severity-weighted crashes**, as
**a rate per vehicle-km × the exposure**. This is **regression** (predicting a number), not classification
(predicting a class).

Why not classification, like "dangerous: yes or no"?

- There is no natural yes/no. Any cutoff would be arbitrary and would throw information away.
- Crashes are rare: 95% of rows are zero. A classifier would learn "always say no" and be 95% "accurate"
  while being useless.
- We need numbers we can **add up** along a route. Rates can be added (rate × km for each segment); labels cannot.

The labels Safe / Caution / Dangerous are made **after** the model, from the predicted numbers (section 6).

### 5.2 Why a Poisson model

Crash counts are small whole numbers (0, 1, 2, 3...), mostly zeros, and their spread grows with their average.
The **Poisson distribution** is the standard model for that kind of count. It is how road-safety engineers model
crashes too.

How exposure is used: every model except KNN predicts the **rate** (crashes per million vehicle-km) and is fit with
**exposure as the sample weight**. Mathematically this is the same as a Poisson model with log(exposure) as an
"offset". In words: a road with twice the driving is expected to have twice the crashes, and the model only has
to learn what makes the **rate** higher or lower.

Why not ordinary linear regression? It can predict negative crashes, it assumes every row is equally noisy, and
the many zeros pull it badly. Poisson regression fixes all three.

### 5.3 The six models we compared

| Model | In one sentence | Why it is in the comparison |
|---|---|---|
| Condition average (**baseline**) | One rate per condition, the same on every road | The bar to beat. If a model can't beat this, it learned nothing about roads |
| Poisson regression | A formula where each feature multiplies the rate up or down | The classic, interpretable count model |
| Random forest | 200 decision trees, each asking yes/no questions (busy road? wet? late night?), averaged | Learns combinations (rain × road type) without being told; robust |
| Gradient boosting | Trees built one after another, each fixing the mistakes of the ones before | Often the most accurate on tables |
| XGBoost | A popular, regularized version of gradient boosting | The industry-standard version of the above |
| KNN | Finds the 50 most similar rows and averages their crashes | A simple "nearest neighbors" check |

All of them use a Poisson objective: `PoissonRegressor`, `RandomForestRegressor(criterion="poisson")`,
`HistGradientBoostingRegressor(loss="poisson")`, `XGBRegressor(objective="count:poisson")`.

**Features** (what the models see):

- Categories: road type, town, light, weather, time of day, day type.
- Numbers: segment length, lanes, speed limit, one-way, log of traffic (AADT), year, number of history years,
  past weighted crashes per year, past alcohol crashes per year, past share of dark crashes on lit roads.

### 5.4 The split: learn from the past, test on the future

| Part | Years | Rows | Crashes | Role |
|---|---|---|---|---|
| History | 2019 | 5,024 | 395 | Only to compute "past crashes" features. No model learns from it |
| Training: fit | 2020–2023 | 13,824 | 1,006 | The models learn from these |
| Training: tuning | 2024 | 5,952 | 434 | Chooses each model's settings, and the best model |
| **Test (unseen)** | **2025** | **5,504** | **384** | Final score, used **once** |

In shares of the rows used for learning and testing: **78% training (2020–2024), 22% test (2025)**.

**Why split by year instead of randomly?** The app predicts the future from the past. A random split mixes the
same year into training and testing, so the test looks easier than real life.

**Tuning:** each model tried a few settings (for the random forest: minimum leaf size 5, 20 or 50). Each setting
was trained on 2020–2023 and scored on 2024. The best setting was kept and the model refit on all of 2020–2024.

**Why 2019 is history only:** its rows have no earlier years, so their "past crashes" features would be empty.
We tested adding it anyway: the random forest's 2025 score went from 0.369 to 0.368, no real difference.

### 5.5 How models are scored

| Score | What it means | Better |
|---|---|---|
| **Poisson deviance** (main) | The error score made for counts with many zeros | Lower |
| D² ("explained") | Share of the variation in crashes the model explains; the count version of R² | Higher (100% = perfect) |
| Ranking accuracy | Pick two segments at random: how often does the model say correctly which one had more crashes per car? | Higher (50% = coin flip) |
| Segment rank correlation | Do the 2025 segments come out in the right order? | Higher (1 = perfect) |
| Top-10% overlap | Of the segments the model calls the riskiest 10%, how many really were? | Higher |

### 5.6 Results (test year 2025)

| Model | 2024 tuning score | **2025 test score** | vs baseline | Ranking 2025 | Top-10% found |
|---|---|---|---|---|---|
| **Random forest (chosen)** | **0.410** | **0.369** | **14% less error** | 0.65 | 59% (10 of 17) |
| XGBoost | 0.420 | 0.364 | 16% less error | 0.64 | 65% |
| Poisson regression | 0.443 | 0.388 | 10% less error | 0.62 | 47% |
| Gradient boosting | 0.496 | 0.391 | 9% less error | 0.59 | 53% |
| Baseline | 0.463 | 0.431 | (the bar) | 0.51 | 18% (3 of 17) |
| KNN | 0.657 | 0.449 | 4% more error | 0.62 | 59% |

Scores are Poisson deviance. Settings chosen on 2024: random forest minimum leaf 50; Poisson regression alpha 0.1;
gradient boosting learning rate 0.05 and minimum leaf 50; XGBoost depth 3; KNN k = 50.

**Why the random forest and not XGBoost?** The random forest had the best **2024** score, the year used for
choosing. XGBoost was slightly better on 2025, but switching after seeing the test year would be using the test
to choose, which makes the test score dishonest. The two are within 1.5% of each other anyway.

**Why is the random forest a good fit for this problem?**

- It learns interactions on its own: rain may matter more on one road type than another, late night matters more
  near bars. Poisson regression would need each of those combinations written in by hand.
- With 50 rows minimum per leaf, it averages over many rows, which suits rare, noisy crash counts.
- It needs no scaling, handles categories after one-hot encoding, and is hard to break.

**Training vs test (the overfitting check, from `check_fit.py`):**

| Model | Explained (D²): training | Explained: 2025 | Ranking: training | Ranking: 2025 |
|---|---|---|---|---|
| Random forest | 52.2% | 42.9% | 80.2% | 66.6% |
| RF + XGBoost averaged | 51.4% | 44.0% | 79.2% | 66.7% |
| XGBoost | 49.6% | 43.7% | 77.6% | 66.8% |
| Poisson regression | 40.9% | 39.9% | 64.0% | 55.9% |
| Baseline | 31.4% | 33.3% | 46.0% | 42.5% |
| Gradient boosting | 69.0% | 39.4% | 87.8% | 70.0% |
| KNN | 98.0% | 30.5% | 97.0% | 68.5% |

How to read it: KNN and gradient boosting memorize their training data (98% and 69% explained) and fall much
further on 2025: that is overfitting. The random forest's gap is moderate. Averaging the random forest with
XGBoost was not better on 2024, so we kept one model.

**Do the models work alone or together?** Alone. Six models were compared, one was chosen, and only that one
powers the app.

**What drives the predictions** (how much worse the 2025 score gets when one feature is shuffled):
traffic (log AADT) **+21%**, past crashes on the segment **+16%**, weather +2%, time of day, town, length,
day type and past dark-lit share about +1% each.

---

## 6. From road pieces to route labels

1. **Each segment's rate in each condition.** The model predicts every segment in every condition, using the
   segment's latest data and year = 2025.
2. **A route's risk** = the sum over its segments of (rate × km driven on the segment).
   Unit: expected severity-weighted crashes per million trips.
3. **Risk per km** = route risk ÷ route length, so a long trip is not "Dangerous" just for being long.
4. **Labels (fixed scale):** the thirds of all 512 route × condition values (16 routes × 32 conditions):
   **Safe up to 4.11, Caution up to 5.58, Dangerous above**.
5. **Safest option of a trip:** the lowest risk per trip (same start and end, so lengths are comparable).

Safest option per trip, across the 32 conditions (`route_risk.csv`):

| Trip | Safest option (main roads) | Safest in |
|---|---|---|
| Monmouth → The Bluffs | T1B (Larchwood Ave, Park Ave) | 32 of 32 |
| The Bluffs → Monmouth | T2B (Ocean Blvd, Cedar Ave) | 32 of 32 |
| Monmouth → Target | T3B (Palmer Ave, Monmouth Rd) | 32 of 32 |
| Target → Monmouth | T4A (NJ 36, Monmouth Rd) | 29 of 32 (T4B in the other 3) |
| Monmouth → Johnny Mac's | T5A (Norwood Ave, Deal Lake Dr) | 32 of 32 |
| Johnny Mac's → Monmouth | T6B (Main St, Corlies Ave) | 27 of 32 (T6C in the other 5) |

**The Route 36 story.** The Target return via NJ 36 (T4A) had **97 crashes per km** in 2019–2024 (complete
town-years), the most of the 16 routes; the Parker Rd option had 16. But NJ 36 carries about 61,000 cars a day
(TCDS station 6-4-337: 60,884). Per car it is not risky, and after the traffic adjustment it is the safest way back
in 29 of 32 conditions.

---

## 7. The web app

### 7.1 Technology and folders

- **Next.js 14** (React) app in `web/`, deployed on **Vercel** (Root Directory `web`, Framework Next.js).
- Pages: `/` the landing page, `/plan` the trip planner. One server route: `/api/plan`.

```
web/app/page.js              landing page (numbers and drawings computed from web/data/county at build time)
web/app/plan/page.js         the planner: search panel, route list, map
web/app/api/plan/route.js    the server endpoint: routes + forecast + scoring
web/lib/google.js            Google Routes API call
web/lib/forecast.js          National Weather Service forecast
web/lib/conditions.js        sun position, time of day, weekday/weekend -> the condition
web/lib/score.js             match routes to segments, add up risk, Safer/Riskier verdicts and reasons
web/lib/geo.js               distances, polyline decoding, sampling a line every 10 m
web/lib/landing.js           numbers and drawings for the landing page
web/lib/countyData.js        loads the county model's map tiles around a trip (section 14)
web/components/RouteMap.js   the map (Google Maps, or Esri satellite / OpenStreetMap)
web/data/county/             the county model's numbers (from county/08_export_for_app.py): meta.json,
                             overview.json and 384 map tiles
web/data/*.json              the pilot model's numbers (from export_for_app.py); no longer used by the app
web/scripts/test.mjs         npm test: the app's checks
```

### 7.2 One trip request, step by step (`POST /api/plan`)

The browser sends `{ from, to, departure, weather }`. The server then:

1. **Places.** If the text is one of the four pilot places (Monmouth University, Johnny Mac's, The Bluffs,
   Target), it uses the exact point; otherwise it sends the text to Google as typed.
2. **Routes from Google (Routes API, `computeRoutes`).** Driving, traffic-aware, with
   `computeAlternativeRoutes: true`, so Google returns up to 3 options. The server asks only for the fields it
   needs: distance, duration, duration without traffic, the route line (encoded polyline), the "via" description.
   The departure time is sent only if it is in the future. **Google's order is kept exactly as it comes.**
   Without a server key, or if Google fails, the app falls back to the 16 study routes for pilot trips.
3. **Forecast (National Weather Service).** Two calls: `api.weather.gov/points/{lat},{lon}` gives the forecast
   office for the starting point; its `forecastHourly` gives the hour of departure. The trip counts as **wet** if
   the chance of precipitation is 50% or more, or 30% or more with rain or snow in the description. If the
   forecast is unavailable (or more than ~7 days ahead), it assumes dry and says so. The user can also choose
   Dry, Rain or Snow. The model has one wet condition for both; the app says which one the forecast expects
   (Rain, Snow, or Rain and snow). With no forecast (more than ~7 days ahead), it counts the chance of wet weather
   from past years (section 14.6).
4. **Condition.** Light from the **sun's position** at the middle of the trip (departure + 8 minutes), using the
   same NOAA formula as the training data; time of day; weekday (Mon–Fri) or weekend (Sat–Sun). This gives one of
   the 32 conditions, for example `dark|precip|late_night|weekend`.
5. **Matching each Google route to the segments.** The server loads the county map tiles around the routes
   (`lib/countyData.js`), usually a few thousand segments. Google's route line is decoded and a point is placed every
   10 m. Each point is matched to the nearest segment within 20 m; on one-way segments, the direction of travel
   must match (so the wrong side of a divided road is ignored). Brief touches at intersections are dropped.
   **Coverage** = share of the route's length on known segments. Below 60%, the route is "not scored".
6. **Risk.** For each matched segment: its rate in this condition × km driven on it; summed over the route.
7. **Verdicts.** Among the scored routes, the lowest total risk is the reference:
   - **Safer**: the lowest, at least 5% below every other route.
   - **About as safe**: within 5% of the lowest.
   - **Riskier**: more than 5% above the lowest. It says how much and what it costs in time.
   - **No crash data**: less than 60% of the route is on Monmouth County roads.
8. **Reasons ("because ...")**, comparing two routes:
   - the road stretch whose risk differs most between them ("It avoids Monmouth Road in Ocean, which carries 49%
     of the Monmouth Rd route's risk");
   - in rain, how much rain raises each route's risk;
   - at night, past drunk-driving crashes on each route (2019–2025);
   - past crashes per mile.

   Each route also lists its own details: its riskiest stretch, the rain effect, alcohol and dark crashes, and its
   busiest road.
9. **Risk level** Safe / Caution / Dangerous by risk per km, with the cutoffs from section 6.

The answer goes back to the browser with the routes' lines, the colored pieces for the map, and the texts.

### 7.3 The map

- **With the browser key** (`NEXT_PUBLIC_GOOGLE_MAPS_KEY`): Google Maps, satellite with road names ("hybrid"),
  with a Map / Satellite button.
- **No waiting for Google:** the free map (Leaflet: **Esri World Imagery** satellite with road names, or
  **OpenStreetMap** streets) shows at once. Google Maps loads underneath, invisible, and replaces it only after
  Google has drawn its map. If Google refuses the key (its `gm_authFailure` signal) or is not ready within 6 seconds,
  the free map simply stays, and the app does not try Google again during that visit.
- The selected route is drawn on top in blue, each studied segment colored by its own risk level (green lower,
  orange medium, red higher). Other routes are light blue and can be tapped. Each route has a bubble with its
  time and its verdict, placed where the routes split.
- Times are colored like Google's: green normal, orange if traffic adds more than 15%, red more than 40%
  (duration vs duration without traffic).

### 7.4 The landing page

`/` is built for people who want to use it: one screen with a From / To box ("Check routes" opens `/plan` with that
trip). **How it works** is closed until you open it (the button, or a link like `/#findings`); inside, every section
ends with a **Next** arrow, so you move through the story step by step instead of scrolling five pages.
The story runs the real county model at build time on one trip (Johnny Mac's → Monmouth
University, two of its routes) at three moments, so the example shows real outputs, not mock-ups: Norwood Ave is
safer at noon in the rain, the two are about the same on a dry morning, Monmouth Rd is safer at 1:30 am on a
Saturday. The bars and numbers come from `web/data/county/meta.json`.

### 7.5 Tests (`npm test`)

`web/scripts/test.mjs` checks that:

1. the app's risk for each study route agrees with the county export (`county/08_export_for_app.py`) in every
   condition (largest difference 1.3%; both match the route line to the county segments, slightly differently);
2. each study route's line matches county segments for over 75% of its length;
3. times turn into the right conditions (for example Friday 11:30 pm counts as weekday late night);
4. a study trip gets at most one Safer route, and every Riskier route has reasons;
5. Google-style options keep Google's order and are matched to segments;
6. a route outside the county (Trenton) is "not scored".

---

## 8. Keys, security and deployment

**Two Google keys, two jobs:**

| Variable (Vercel → Settings → Environment Variables) | Google APIs | Restrict it to | Seen by |
|---|---|---|---|
| `GOOGLE_MAPS_SERVER_KEY` | Routes API | API restriction: Routes API | Only the server |
| `NEXT_PUBLIC_GOOGLE_MAPS_KEY` | Maps JavaScript API | API restriction: Maps JavaScript API; website restriction: your Vercel address, `https://monmouthsaferoutes.vercel.app/*` | Every visitor's browser (that's normal for map keys, which is why it must be restricted) |

- Keys are **never** written in the code or committed to GitHub. They live only in Vercel's environment variables
  (and in a local `.env.local` for development, which `.gitignore` excludes).
- After changing a variable, redeploy.
- If a key was ever pasted somewhere public, delete it in Google Cloud and create a new one.
- If the map is grey with Google's pins on it, the browser key is usually not allowed for the Maps JavaScript API
  or not allowed on your address. The app switches to the free map after 9 seconds.
- `NWS_USER_AGENT` (optional): the National Weather Service asks every app to identify itself.

**Deploy:** push to GitHub; Vercel builds automatically. Settings: Root Directory `web`, Framework Preset Next.js.
Live address: **https://monmouthsaferoutes.vercel.app** (Vercel → Settings → Domains). The map key
`NEXT_PUBLIC_GOOGLE_MAPS_KEY` is optional: without it the app uses the free Esri / OpenStreetMap map, with no wait.

**Run locally:**

```
cd web
npm install
npm test
npm run dev      # http://localhost:3000
```

**Refresh the app's numbers after retraining (county version):** run `county/06_build_model_table.py`,
`07_train_models.py` and `08_export_for_app.py <repo>/web/data/county <repo>/routes.geojson` (see
`county/WORKLOG.md`), then commit `web/data/county`.

---

## 9. Assumptions and limits

- **Area:** every drivable street in Monmouth County (county version). Routes outside the county show "No crash data".
- **Traffic (county):** 6,625 of 37,680 segments have a count on their own road; the rest are estimated from lanes and
  road type, and residential streets get 1,000 cars a day. The **Garden State Parkway** has no public mainline count,
  so its traffic is estimated and its risk per car is probably too high. The hourly split of daily traffic is a
  typical pattern, not a measured one. (Pilot: 22 of 196 segments used a typical value.)
- **Weather:** one location (Monmouth University) represents the whole area; wet = any measurable rain or snow
  in the hour.
- **Light:** from the sun, so street lighting is not part of the condition (it is in a past-crash feature).
- **Severity weights** 1 / 2 / 3 / 6 / 6 are a choice; the unweighted crash count is kept to test it.
- **Missing reports:** incomplete town-years are excluded.
- **Associations, not causes.** The model finds where and when crashes happened more per car; it does not prove why.
- **Guidance, not a guarantee.** Rare events mean a "safer" route can still have a crash.

---

## 10. Questions people ask

**Is 67% on the test good? I'm used to 90% training and 87% test.** (Pilot numbers. The county model gets **73%**
against a ceiling of 77%, with 75% on training data, see section 14.)

Those numbers come from classification accuracy on problems where the answer is fully knowable. Crashes are rare
and largely random: 95% of rows have zero crashes, and whether a crash happens on a given block in a given hour
is partly luck. We measured how high any model could possibly go: if we knew every segment's true risk exactly
and let one year of crashes happen at random, the ranking score would be only about **74%**. Our model gets
**67% on 2025**, against 50% for a coin flip. It closes about 70% of the gap between a coin flip and perfect
knowledge. The right question is not "is it 90%" but "how close to the ceiling is it" and "does it beat the
baseline on unseen data" (yes, by 14%).

**What does 14% mean?**
On 2025, the random forest's error (Poisson deviance) was 14% lower than the baseline's, which gives every road
the same rate per condition. So it learned something real about which roads are riskier.

**Is the model overfitting?**
A little, like every flexible model: 52% explained on training vs 43% on 2025, ranking 80% vs 67%. The models
that really overfit are KNN (98% → 31%) and gradient boosting (69% → 39%), and the 2024 check caught them.

**Does the model use the number of crashes and how bad they were?**
Yes. It learns from crash counts weighted by severity (a serious injury counts 6 times a fender-bender), divided
by traffic. The labels then come from the predicted risk.

**Why per vehicle-km?**
So busy roads are not flagged just for being busy. See the Route 36 story.

**Is darkness safe?**
Not "safe", but on these roads, which are almost all lit (only 1% of route crashes were on unlit dark roads),
darkness alone was not riskier per car. Night still matters through time of day and alcohol.

**Why does the app sometimes say "About as safe"?**
When two routes are within 5% of each other, the model's numbers are too close to call; we say so instead of
pretending.

**Why test on one year only?**
2025 is the newest complete year, and keeping it unseen until the end is the cleanest test. The county version
adds cross-validation by year for choosing the model (2022, 2023 and 2024 each checked once), and still tests once
on 2025.

**Do we need cross-validation?**
Yes, but the time-aware kind. Normal k-fold shuffles years, so the model would learn from 2024 to "predict" 2022.
Forward-chaining (learn the years before, check the next one) keeps the future out of training. See section 14.

---

## 11. What to improve next

**Status, November 2026:** Phase 2 below (all of Monmouth County) is done, with cross-validation by year, more road
features (intersections, signals, curviness per segment) and map tiles for the app. See section 14.

### Is the project complete?

For a class project, yes: data pipeline, six-model comparison with an honest unseen-year test, route labels, a
working app on Google Maps with live weather, a landing page, and this guide. What it is not yet is an app that
works anywhere: it scores only the pilot area.

### Should we aim for 90%?

No, and you can explain why with a number: with one year of rare, random crashes, even a perfect model reaches
only about 74% ranking accuracy. Chasing 90% would push toward overfitting. Better goals:

1. **Get closer to the ceiling** (today 67% of a possible ~74%).
2. **Lower the test deviance further below the baseline** (today 14%).
3. **Measure at the level people use:** does the route we call safer really have fewer crashes per car on unseen
   data? That number can be much higher than the row-level score, because a route adds up many segments and
   conditions.

### Add older years, or the whole county?

They solve different problems:

| Option | What it fixes | What it doesn't | Effort |
|---|---|---|---|
| More years (2015–2018) on the same roads | More stable "past crashes" for each segment; a bit less noise | The app still only works around campus. Adding 2019 already showed little gain (0.369 → 0.368) | Small: download, run the same scripts |
| **All of Monmouth County** | The app works for any trip in the county; the model learns from thousands of road segments of every type, so it generalizes better | Each segment is still noisy; needs traffic for roads without counts | Large: weeks |

### Suggested plan

**Phase 1: make the current model more solid (1–2 weeks)**

- Add 2015–2018 crash data if NJDOT has it in the same format, for longer crash history per segment.
- Add road features from OpenStreetMap that explain risk on roads with few crashes: intersections per km, traffic
  signals, number of driveways, curves, bars and restaurants nearby (for alcohol).
- Try a **negative binomial** model and **empirical Bayes** smoothing, the method in the Highway Safety Manual:
  blend each segment's own crash history with what is typical for similar roads.
- Better evaluation: a rolling test (train to 2023 → test 2024, train to 2024 → test 2025), confidence intervals
  by bootstrap, and the route-level check above.
- Replace the 22 default traffic values with counts or estimates, and use TCDS hourly counts instead of a typical
  hourly pattern.

**Phase 2: all of Monmouth County (3–6 weeks)**

- Crashes: all county towns from the same NJDOT files; run cleaning and geocoding at county scale.
- Roads: segment the county's main roads (primary, secondary, tertiary first, then residential), not just 16
  routes.
- Traffic: TCDS stations where they exist; elsewhere, a small model that estimates AADT from road type, lanes and
  location, trained on the counted roads.
- App: the risk table grows from 196 to tens of thousands of segments, so store it in a small database or split
  it into map tiles instead of one JSON file; matching then searches only nearby segments.

**Phase 3: product polish**

- Place autocomplete (Google Places API), saved trips, and a "why" view per segment on the map.
- Collect anonymous feedback ("was this helpful?") to test usefulness with real users.

**Recommendation:** do Phase 1 first. It is cheap, makes the results more convincing, and its features are what
Phase 2 needs to work on roads with few crashes. Then expand to the county in steps, main roads first.

---

## 12. Glossary

- **AADT**: annual average daily traffic, cars per day on a road.
- **Segment**: a ~200 m piece of road; the unit the model scores.
- **Condition**: light × weather × time of day × day type (32 that occur).
- **Exposure / vehicle-km**: how much driving happened: cars × km. 1,000 cars driving 1 km = 1,000 vehicle-km.
- **Rate**: crashes per million vehicle-km.
- **KABCO**: police injury scale: K fatal, A serious, B minor, C possible, O no injury.
- **Poisson deviance**: an error score for counts; lower is better.
- **D²**: share of variation explained, for counts (like R²).
- **Baseline**: the simplest reasonable model (one rate per condition).
- **Overfitting**: learning the training data's noise; training score much higher than test score.
- **Polyline**: Google's compact text encoding of a route's line.
- **Coverage**: share of a route's length on segments we have data for.

---

## 13. Where everything is

| File | What |
|---|---|
| `clean_crashes.py` ... `export_for_app.py` | The pipeline (section 4) |
| `traffic_counts.csv` | The TCDS counts with station IDs and locations |
| `weather_hourly.csv` | Hourly weather 2019–2025 |
| `segments.csv`, `route_segments.csv`, `routes.geojson` | The road segments and routes |
| `crashes_on_segments.csv` | Crashes attached to segments |
| `model_comparison.csv` | Every model's scores |
| `predictions_2025.csv` | Predicted vs actual 2025 crashes per segment |
| `route_risk.csv` | Every route in every condition: risk, label, safest option |
| `Safer_Routes_script_output.txt` | Full output of the final run |
| `check_fit_output.txt` | Training vs test checks |
| `web/` | The app (section 7) |
| `county/` | The county pipeline, steps 1–8, and `county/WORKLOG.md`, the log of every step (section 14) |
| `docs/GUIDE.md` | This guide |

---

## 14. The county version: every street in Monmouth County

**Why.** In the pilot, a Google route that left the 16 study routes for even a few blocks was partly "not in our
data". The county version puts a scored segment under **every drivable street in Monmouth County**, so any route
Google suggests inside the county is scored block by block. It also gives the model 260 times more rows to learn from.

The code is in `county/` (scripts `01_` to `08_`), and `county/WORKLOG.md` records every step, number and decision.
The method is the pilot's (sections 4–6); this section explains only what changed.

### 14.1 What is the same, what is new

| Step | Same as the pilot | New for the county, and why |
|---|---|---|
| 1. Clean | 28 columns, codes into words, dates and times | **Missing police reports found automatically** in all 53 towns: a town-year is flagged if its share of county crashes is below 60% of its usual share, or if it comes before a lasting 1.8× jump. It finds every gap we found by hand in the pilot. 40 town-years (3,267 crashes, 2.9%) left out. |
| 2. Geocode | Milepost and intersection methods | Intersections matched **within the same town** ("Main St & Broad St" exists in several towns); the check uses each town's own area. 94.7% of crashes located, 12 m median error. |
| 3. Segments | ~200 m pieces | **Every drivable street** from the OpenStreetMap file of New Jersey, not 16 routes: 37,680 segments, 6,570 km. Sections between intersections are chained along the same road, then cut. |
| 4. Attach | Within 50 m, same street or route number | Route numbers compared as numbers (and the NJDOT road code); 80 m on wide highways for route-number matches; ramp crashes attach to the interchange's ramp. **95.4%** attached. |
| 5. Traffic | Nearest count on the same road within 2 km | 759 TCDS stations; the station's road is set by the segment it stands on. **Each side of a divided road gets half the count** (the pilot gave each side the full two-way count). Roads without a count: lanes × the county's typical count per lane for that road type. **Nov 4:** a road is also known by NJDOT's street code from the crash reports (one street, two names = one road), and between two counts on a road the traffic is a distance-weighted mix. |
| 6. Table | 32 conditions, severity weights, vehicle-km, past crashes from earlier years | 6,660,160 rows. More road features: intersections, signals and curviness per segment, divided or not. |
| 7. Models | Poisson-type models scored by Poisson deviance, test once on 2025 | **Cross-validation by year** to choose; zero subsampling to train fast; KNN dropped. **Nov 4:** an empirical Bayes model added; a tie on CV deviance goes to the better CV ranking. |
| 8. Export | Risk per km for every segment and condition | **384 map tiles** instead of one file, so a trip loads only the ~2 km around it. |

### 14.2 Cross-validation by year (the class method, made time-aware)

In class, k-fold cross-validation splits the rows at random into k parts and checks on each part once. With years
that would be a leak: the model could learn from 2024 to "predict" 2022. So the folds move forward in time:

```
fold 1:  learn 2020 2021            check 2022
fold 2:  learn 2020 2021 2022       check 2023
fold 3:  learn 2020 2021 2022 2023  check 2024
then:    refit on 2020-2024, test ONCE on 2025
```

Each setting of each model gets the **average** of its three checks; the best average picks the settings and the
model. This is steadier than the pilot's single tuning year: one unusual year can no longer decide the winner.

### 14.3 Results (Nov 4 run)

| Model | CV deviance (avg of 3 folds) | CV ranking | 2025 test deviance | vs baseline | Ranking 2025 |
|---|---|---|---|---|---|
| **XGBoost, depth 4 (chosen)** | 0.0839 | **75.5%** | **0.0964** | **19% less error** | **72.9%** |
| XGBoost + empirical Bayes | 0.0837 | 69.8% | 0.0964 | 19% | 66.2% |
| Gradient boosting | 0.0843 | 78.7% | 0.0958 | 19% | 75.1% |
| Random forest | 0.0855 | 74.7% | 0.0974 | 18% | 72.5% |
| Poisson regression | 0.0900 | 64.1% | 0.1016 | 15% | 62.3% |
| Baseline (rate per condition) | 0.1103 | 50.1% | 0.1188 | | 50.5% |

- **How the winner is picked (only the cross-validation years, never 2025):** the lowest CV deviance, and models within
  0.5% of it count as a tie (that is smaller than the differences between folds). A tie goes to the better CV ranking.
  XGBoost and the empirical Bayes model tied (0.0839 vs 0.0837), and XGBoost ranks roads much better (75.5% vs 69.8%).
- **Empirical Bayes (the Highway Safety Manual method)** blends each road's own crash history with what similar roads
  have, more for roads with little traffic. It made the same error on 2025 but ranked roads worse (66% vs 73%), and it
  does not remove the extreme values, which come from short pieces at busy junctions with many real crashes. XGBoost
  already learns how far to trust a road's history from 37,680 segments. See `county/WORKLOG.md`, Update 1.
- **Overfitting is small:** ranking 75.1% on training data (2024) vs 72.9% on 2025 (pilot: 80% vs 67%).
- **Ceiling:** with perfect knowledge of every segment's risk, one year of random crashes allows only about **77%**
  ranking. The county model reaches 72.9%: about 85% of the way from a coin flip to perfect.
- Deviance values are per row and much smaller than the pilot's because 99% of county rows have no crash.
  Compare models within one table, not across the pilot and the county.
- Strongest features: traffic (log AADT), past crashes on the segment, segment length, weather.

### 14.4 What changed for the study trips, and why

| Trip | Pilot | County (Nov 4) |
|---|---|---|
| Monmouth → Johnny Mac's | Norwood Ave (T5A), 32 of 32 | **Monmouth Rd (T5B), 32 of 32** |
| Target → Monmouth | Route 36 (T4A), 29 of 32 | **Parker Rd (T4B), 32 of 32** |
| Johnny Mac's → Monmouth | Corlies + Norwood (T6B), 27 of 32 | **Monmouth Rd (T6C), 32 of 32**: within 5% on weekday days, up to 9% safer on rainy weekend nights |
| Monmouth → Target | Palmer Ave (T3B), 32 of 32 | T3B when dry (20), Cedar Ave (T3A) in rain (12), always within 5% |
| Bluffs trips | T1B, T2B | unchanged |

Two reasons:

1. **The divided-road fix.** Norwood Ave in Deal and Route 36 by Target are divided roads. The pilot gave each side
   the full two-way count (Route 36: 60,884 cars a day), so they looked twice as busy, and about half as risky per car,
   as they are. Now each side gets half (Route 36: about 30,000).
2. **Learning from the whole county.** A few crashes on one stretch move its prediction less, because the model
   knows what thousands of similar roads do.

**"Busy isn't dangerous" still holds.** Route 36 by Target: 84 crashes per km (2019–2024). Parker Road: 6. Fourteen
times the crashes, and per car **about the same risk** (2.42 vs 2.46 per km), because Route 36 carries about eight times
the traffic. The Route 36 option back from Target loses because it also uses Monmouth Road in West Long Branch
(5.23 per km).

### 14.5 Limits of the county version

- The **Garden State Parkway** has no public mainline traffic count, so its traffic is estimated from its lanes,
  probably too low, which makes its risk per car probably too high.
- 82% of segments (mostly residential streets) have estimated traffic. They hold 42% of the training crashes.
- 2025 reports may still be arriving at NJDOT; town-years with gaps are left out of the test.
- Outside Monmouth County the app says "No crash data". The same eight steps work for any New Jersey county.
- Some counts look low and are kept because nothing in the data contradicts them, for example Kings Highway East in
  Middletown (279 cars a day, 2015). We change a count only with evidence, such as NJDOT's street code linking one
  street's two names (Ridge Avenue / Wickapecko Drive).

### 14.6 Weather for trips with no forecast yet

The National Weather Service forecasts about 7 days ahead. For a later trip, the app uses how often that month and
time of day was wet in 2019–2025 (p) and scores the **expected risk**: (1 − p) × dry risk + p × wet risk. Even winter is
mostly dry: about 12–15% of December–February hours had rain or snow, roughly a third of them snow in January and
February. The screen shows the chance (for example, "12% chance of rain or snow"), and the user can still pick Rain or
Snow.
