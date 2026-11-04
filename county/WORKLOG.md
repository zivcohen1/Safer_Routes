# Safer Routes, Monmouth County: work log

A step-by-step record of how the county dataset is built: what each step does, what came out, and every
decision made along the way. Same method as the pilot project (`ML project- Safer Routes`, see its
`docs/GUIDE.md`), extended from 8 towns to all 53 towns of Monmouth County.

## Folder layout

```
Raw/                         downloads, not changed by any script: the NJDOT crash table, the OpenStreetMap
                             file of New Jersey, the pilot's 16 study routes (for comparison)
01_clean_crashes.py          step 1  clean the crash table
02_geocode_crashes.py        step 2  put crashes without coordinates on the map
03_build_network.py          step 3  every drivable street, cut into ~200 m segments
04_attach_crashes.py         step 4  attach crashes to segments
05_traffic.py                step 5  traffic (AADT) for every segment
06_build_model_table.py      step 6  segment x condition x year table
07_train_models.py           step 7  cross-validation by year, test once on 2025
08_export_for_app.py         step 8  map tiles for the web app
data/                        everything the scripts write
WORKLOG.md                   this file
```

---

## Step 0. The download

- File: `Raw/Crash_Monmouth- 2019-2025.csv`, from the NJDOT crash data portal, the crash table (one row per crash).
- **110,934 crashes, 125 columns**, all in Monmouth County, 2019–2025. No duplicate crash IDs.
- One date format (`2025-10-15`) and times as `1627.0` (= 16:27). Both are read by the step 1 parser.
- 54 town names: the 53 towns, plus 2 crashes with no town.

## Step 1. Clean the crash table: `01_clean_crashes.py`

Same cleaning as the pilot: keep 28 of the 125 columns, turn codes into words with the NJDOT data dictionary
(v1.6), read dates and times, keep coordinates only inside New Jersey.

Run: `python 01_clean_crashes.py` → `data/crashes_clean.csv`

| Result | Value |
|---|---|
| Crashes | 110,934 |
| Per year | 2019: 18,101 · 2020: 13,531 · 2021: 15,390 · 2022: 15,853 · 2023: 16,398 · 2024: 16,276 · 2025: 15,385 |
| Unreadable time | 104 (kept, but they can't get a time-of-day condition) |
| With coordinates | 57.8% (2019: 36%, rising to 2025: 100%, as police reports moved to GPS) |

### New: missing police reports are found automatically

In the pilot, we found incomplete town-years by eye in 8 towns. With 53 towns, the script now checks every town
and year, and writes the list to `data/reporting_check.csv`. A town-year is flagged when:

1. **its share of the county's crashes is below 60% of the town's usual share** (the median of its other years). Using
   shares instead of counts means a county-wide change, like fewer crashes in 2020, is not mistaken for a gap; or
2. **it comes before a lasting jump**: the town's last two years are at 1.8× or more of its earlier level, so the earlier
   years were under-reported.

Towns with fewer than 20 crashes in a usual year are too small to judge and are not flagged.

**Check:** the rule finds every exclusion we made by hand in the pilot (West Long Branch 2021–23, Eatontown 2023,
Allenhurst 2023–25, Asbury Park 2025, Long Branch 2019–23 before its 2.8× jump), plus Deal 2019.

**Result: 40 town-years flagged, 3,267 crashes (2.9%).** They stay in the files, marked, and are left out of training
and testing. Examples: Colts Neck 2020–22 (99, 7, 5 crashes vs ~270 usual), Matawan 2022–24, Highlands 2020 and 2023 (0).

**Note for testing:** 2025 has more gaps than other years (Asbury Park, Keansburg, Fair Haven, Freehold Borough,
Keyport, Manalapan, Neptune City, Shrewsbury, Englishtown, Union Beach, Avon). Some 2025 reports may still be
arriving at NJDOT. Those town-years are left out of the test year, so the test stays fair, just smaller.

## Step 2. Put crashes without coordinates on the map: `02_geocode_crashes.py`

Same two methods as the pilot: **milepost** (place a crash between located crashes at nearby mileposts on the same road)
and **intersection** (the median location of located crashes at the same street pair).

Two fixes for county scale:

1. **Intersections are matched within the same town.** "Main St & Broad St" exists in several Monmouth towns; the pilot's
   8 towns didn't have that problem.
2. **The safety check uses each town's own area** (the box around the town's located crashes, plus ~1 km) instead of
   "within 6 km of the town center". Townships like Howell and Middletown are up to ~20 km across, so a fixed distance
   would have rejected good estimates.

Run: `python 02_geocode_crashes.py` → `data/crashes_geocoded.csv` (44 seconds)

**Accuracy check** (20% of crashes with trustworthy coordinates hidden, placed again, compared with the truth):

| Method | Placed | Median error | 75% within | 90% within |
|---|---|---|---|---|
| Milepost | 86% | 12 m | 70 m | 178 m |
| Intersection | 4% | 85 m | 182 m | 371 m |
| Not placed | 11% | | | |

The tail is wider than in the pilot (10 m median there). Tightening the milepost gap from 0.5 to 0.1 mile did not reduce it
(90% within 176 m), so the errors come from the crashes' own mileposts and coordinates (for example, mileposts rounded to
a whole mile on the Parkway), not from the method. Step 4 only attaches a crash within 50 m of a road segment **on the
same street**, so a badly placed crash is usually left out rather than attached to a wrong road.

**Result:**

| | Crashes |
|---|---|
| Original coordinates | 64,151 (4,920 of them flagged as suspect: they disagree with nearby crashes on the same road) |
| Placed by milepost | 39,321 |
| Placed by intersection | 1,570 |
| Not placed | 5,892 (4,011 on municipal streets, which have no mileposts) |
| **Located overall** | **94.7%** (2019: 90%, 2025: 100%) |
| Located and in complete town-years | **101,832** |

Per-town results: `data/located_by_town_year.csv`.

## Where the crashes are (by road system, from the police report)

| Road system | Crashes | Share |
|---|---|---|
| State highways | 37,728 | 34% |
| Municipal streets | 34,058 | 31% |
| County roads | 26,843 | 24% |
| State authority (Garden State Parkway) | 7,613 | 7% |
| Private property (parking lots) | 2,395 | 2% |
| Interstate (I-195) | 1,519 | 1% |

State, interstate, Parkway and county roads hold **66% of all crashes**, and almost all traffic-count stations are on them.

---

## Step 3. Every street, cut into segments: `03_build_network.py`

**Goal:** a road segment under every block that Google Maps could send a driver on inside Monmouth County, so the
app never says "this road is not in our data" for a county street. The pilot had only the 16 study routes.

**Input:** `Raw/new-jersey-road-map.pbf`, the Geofabrik extract of OpenStreetMap for New Jersey (165 MB, downloaded
Nov 3, 2026). Read with `pyosmium`, so no internet service is needed. The county's outline is OpenStreetMap's own
boundary of Monmouth County (admin level 6), saved as `data/county_boundary.wkt`.

How the segments are made:

1. **Drivable streets only.** The road types a navigation app routes a car on (the osmnx "drive" set): motorways,
   trunk roads, primary, secondary, tertiary, unclassified, residential and living streets, and their ramps.
   Left out: service roads (driveways, parking aisles), private roads, roads closed to cars, and areas.
2. **Sections.** Each street is split where it meets another street. A two-way street is one section for both
   directions. Each side of a divided road is its own section, because OpenStreetMap draws it as its own one-way
   street.
3. **Chains.** A section continues into the next section of the same road (same name or route number, and same road
   type) through an intersection. This is what the pilot did along its routes: a segment of Cedar Ave could span a
   side-street intersection. Now it is a rule for every street.
4. **Cut.** Each chain is cut into equal pieces as close to 200 m as possible (`round(length / 200)` pieces, at least
   one). A block shorter than 200 m is one segment.
5. **Inside the county.** A piece is kept if its middle is inside the county (with a 30 m margin for roads drawn on
   the border).

Run: `python 03_build_network.py` → `data/segments.csv`

| Result | Value |
|---|---|
| Segments | **37,680** (pilot: 196, on 16 routes) |
| Road length | **6,570 km** |
| Chains (same road through intersections) | 17,405 |
| Median segment length | 196 m |
| One-way segments (sides of divided roads, ramps, one-way streets) | 6,394 |
| With a name or route number | 89.9% (the rest are mostly ramps) |

| Road type | Segments | km |
|---|---|---|
| Residential | 25,003 | 4,236 |
| Tertiary | 4,730 | 922 |
| Primary | 1,606 | 313 |
| Secondary | 1,555 | 303 |
| Motorway (Parkway, NJ 18, I-195, NJ 33 freeway) | 1,497 | 298 |
| Trunk | 1,217 | 235 |
| Ramps (all types) | 1,563 | 198 |
| Unclassified and living streets | 509 | 65 |

Columns of `segments.csv`: `segment_id` (`S{chain}-{piece}`), `chain`, `road_name`, `ref` (route numbers, e.g. `NJ 71`),
`highway` (road type), `lanes`, `maxspeed`, `oneway`, `length_m`, `bearing` (driving direction, degrees), `intersections`,
`signals` (traffic lights on the segment), `curviness` (length / straight-line distance), `wkt` (the shape).

## Step 4. Attach crashes to segments: `04_attach_crashes.py`

Same rules as the pilot: a crash is attached to the closest segment **within 50 m whose road is the crash's street or
cross street** (same name, or same route number). On divided roads the crash's direction of travel picks the side.
A crash with no street name at all is accepted only within 25 m.

What is new for the county, and why:

| Change | Why |
|---|---|
| Route numbers are compared as numbers (`ROUTE 9`, `US 9`, `US-9` and the report's route number all match `US 9`), including letters (`CR 13A`). The NJDOT road code (SRI) of a state route also gives its number (`00000033__` = Route 33). | Crash reports and OpenStreetMap write route names differently. |
| On wide highways (motorway, trunk, primary), a crash matched by route number may be up to **80 m** away. | 6-lane roads with shoulders and medians, and mileposts rounded to 0.1 mile, put many Parkway, NJ 35 and US 9 crashes 50–80 m from the line drawn in OpenStreetMap. |
| A crash on a state route may attach to an **unnamed ramp** of that interchange within 50 m. | Ramps have no name in OpenStreetMap, so before this rule every Parkway ramp crash was lost. |
| Coordinates flagged as suspect in step 2 are not used. | They disagree with nearby crashes on the same road. |

Run: `python 04_attach_crashes.py` → `data/crashes_on_segments.csv`, `data/segment_towns.csv`

| Result | Value |
|---|---|
| Crashes on the map with trusted coordinates | 100,122 (105,042 located minus 4,920 suspect) |
| **Attached to a segment** | **95,506 (95.4%)** |
| Matched by its street / cross street / ramp rule / no name, very close | 86,653 / 6,309 / 2,371 / 173 |
| Distance to the segment | median 2 m, 90% within 21 m |
| Attached share by road system | state 92%, county 91%, municipal 90%, parking lots and other 53% |
| In complete town-years (used for training and testing) | **92,523** (2,983 in the 40 flagged town-years) |
| Segments with at least one crash, 2019–2025 | 13,428 of 37,680 (36%) |

## Step 5. Traffic on every segment: `05_traffic.py`

> Updated on Nov 4: see **Update 1** at the end (new traffic rules, the blending model, weather without a forecast).

Dividing crashes by traffic is what makes a busy road and a quiet road comparable, so every segment needs an AADT
(average cars per day).

**Collecting the counts.** NJDOT's Traffic Count Data System (TCDS) website lists every count station in Monmouth
County. Neither the cloud workspace nor your computer's terminal could reach the TCDS website directly (blocked
network), so the station list was read in the browser, page by page (location, road, functional class, lanes,
latest AADT and its year: 765 stations with a count), and saved as `data/tcds_stations_raw.txt`. Parsing fix: TCDS shows a small code
after each AADT (`12,907<sup>A</sup>`); the first read glued that code onto the number, so the code is now removed first.

**Believability check.** A station is dropped if its AADT is impossible for its road class. 4 were dropped, all on
small roads with 69,000–104,000 cars a day (stations 120043, 120045, 120046, 120049): almost certainly typing errors.
**759 stations** kept. Their latest counts: 525 from 2025, 106 from 2019, the rest 2012–2018.

How a segment gets its traffic (rules):

1. **Count**: the nearest station **on the same road** within 2 km. A station's road is the road of the segment it
   stands on (within 120 m): its route number if it has one (NJ 71), otherwise its name. This turns a pilot decision
   into a rule: the station on the quiet end of Deal Lake Drive no longer sets the traffic of the NJ 71 part of Deal
   Lake Drive. Ramp stations count only for the ramp they stand on. 670 of the 759 stations stand on a segment.
2. **Divided roads, NEW**: a count covers both directions, but each side of a divided road is its own one-way
   segment. So **each side gets half the count** (3,099 segments). In the pilot each side got the full two-way count,
   which made divided roads (Norwood Ave in Deal, NJ 36 by Target) look twice as busy, and so about half as risky per
   car, as they are.
3. **Estimate**: no station on the road within 2 km. The segment gets its lanes × the typical AADT per lane of the
   **counted** segments of the same road type in the county (only types with at least 30 counted segments):
   motorway 10,340, trunk 8,997, primary 6,294, secondary 3,534, tertiary 2,609, motorway ramp 2,330. Residential
   streets get 1,000 cars a day (the pilot's value). Rare types use planning values (unclassified 2,500, ramps
   2,500–8,000, living streets 300).

| Result | Value |
|---|---|
| Segments with a counted AADT | 6,625 of 37,680 (17.6%), 1,298 km; median distance to the station 498 m |
| Share of training crashes on counted segments | **58%** (the busy roads, where most crashes happen, are the counted ones) |
| Counted share by road type | trunk 89%, primary 71%, secondary 67%, tertiary 48%, motorway 25%, residential 2% |

Printout: `data/traffic_log.txt`. Output: `data/segment_info.csv` (the segment features the model uses).

**Known gap:** the Garden State Parkway has no mainline count in TCDS, so its traffic is estimated from its lanes
(about 10,000 cars a day per lane). The real Parkway in Monmouth County carries more, so its risk per
car is probably overstated.

## Step 6. The modeling table: `06_build_model_table.py`

Exactly the pilot's definitions (see the pilot's `docs/GUIDE.md`, section 4, step 5):

- **condition** = light (day / twilight / dark, from the sun's position at the crash's time and place) × weather
  (dry / rain or snow, from the hourly weather and the police report) × time of day (late night 22–4, morning 4–10,
  midday 10–16, evening 16–22) × weekday or weekend: **32 conditions**.
- **target** = crashes weighted by severity (property damage 1, possible injury 2, minor injury 3, serious injury or
  fatal 6).
- **exposure** = AADT × the share of the day's driving in those hours, summed over the days of the year that had that
  condition × length in km = **vehicle-km**.
- **past crashes** = the segment's crash history from **earlier years only** (weighted crashes per year, drunk-driving
  crashes per year, share in the dark on lit roads), so the model never sees the future.

Rows of incomplete town-years are left out. 2019 is history only: it feeds "past crashes" for 2020.

| Result | Value |
|---|---|
| Rows (segment × condition × year, 2020–2025) | **6,660,160** (pilot: 25,280, about 260 times fewer) |
| Rows with at least one crash | 63,811 (**0.96%**: 99% of rows have no crash) |
| Crashes in the table | 78,354 (2020: 10,472 ... 2025: 13,842) |
| Driving in the table | 62.7 billion vehicle-km (about 10.4 billion a year) |

Crashes per million vehicle-km, 2020–2024: dry 1.15, rain or snow **1.82** (1.6×); morning 1.04, midday 1.29, evening
1.27, late night 1.29; weekday 1.29, weekend 1.07; daylight 1.22, dusk or dawn 1.18, dark 1.27.

## Step 7. Train, cross-validate, test once: `07_train_models.py`

> Updated on Nov 4: see **Update 1** at the end (new traffic rules, the blending model, weather without a forecast).

**Cross-validation by year (forward chaining).** This is the class's cross-validation, adapted to time. Normal k-fold
mixes years at random, so a model would learn from 2024 and be checked on 2022: it would be "predicting the past",
and its score would look better than real use. Here every check is on a later year than the learning:

| Fold | Learn | Check |
|---|---|---|
| 1 | 2020–2021 | 2022 |
| 2 | 2020–2022 | 2023 |
| 3 | 2020–2023 | 2024 |

Each model's settings, and the choice between models, use the **average of the three checks**. The winner is then
refit on 2020–2024 and tested **once** on 2025, which no step had seen. In the pilot, one year (2024) did both jobs;
three folds make the choice much less dependent on one lucky or unlucky year.

**Zero subsampling.** 99% of the 6.66 million rows have no crash. To train in minutes, every crash row is kept and a
random 5% of the zero rows are kept with 20× the weight. In a Poisson model a zero row only says "this much driving,
no crash", so the totals stay the same on average. All scores are computed on **all** rows of the checking year.

**Models** (all predict the crash rate per vehicle-km with exposure as the weight = Poisson with an exposure offset):
the condition average (baseline), Poisson regression, random forest, gradient boosting (HistGB) and XGBoost. KNN
was dropped: it was the worst in the pilot (it memorized its training data) and cannot search millions of rows.

Run: `python 07_train_models.py` (about 5 minutes). Printout: `data/train_log.txt`.

| Model | Best settings (by CV) | CV deviance | **2025 deviance** | vs baseline | Ranking 2025 | Ranking 2024 (training) |
|---|---|---|---|---|---|---|
| **XGBoost (chosen)** | depth 6 | **0.0839** | **0.0959** | **19.3% less error** | 74.3% | 76.5% |
| Gradient boosting | learning rate 0.05, leaf 50 | 0.0843 | 0.0959 | 19.4% | 75.2% | 76.7% |
| Random forest | leaf 20 | 0.0854 | 0.0974 | 18.1% | 72.6% | 74.3% |
| Poisson regression | alpha 0.01 | 0.0900 | 0.1016 | 14.6% | 62.3% | 63.7% |
| Condition average (baseline) | | 0.1104 | 0.1189 | (the bar) | 50.9% | 51.8% |

(Deviance is per row, so it is much lower than the pilot's 0.369: the county table has far more zero rows. Compare
models within one table, not across tables.)

**XGBoost was chosen by cross-validation** (0.0839, best of all). Gradient boosting tied it on 2025, but switching after
seeing the test would be using the test to choose.

**Overfitting check: the county model generalizes much better than the pilot.**

| | Explained (D²) on training data | Explained 2025 | Ranking on training data | Ranking 2025 |
|---|---|---|---|---|
| Pilot, random forest | 52.2% | 42.9% | 80.2% | 66.6% |
| **County, XGBoost** | 47.8% | **44.1%** | 76.5% | **74.3%** |

The gap between training and test fell from 14 points to 2 points of ranking: about 260 times more rows leave far less
room to memorize. (County training scores are on 2024, the last training year.)

**How good can it get?** Crashes are rare and partly random. Simulation: give every segment its predicted risk as its
"true" risk, draw one year of random crashes from it, and score the true risk itself. Even perfect knowledge ranks only
**77.8%** of segment pairs correctly (`data/ceiling.json`). Ours gets 74.3%, so it captures about 87% of what is
achievable on one year of data. This is why 90% is not a realistic target for this kind of prediction.

**What drives the predictions** (2025 deviance increase when one feature is shuffled): traffic (log AADT) +187%,
past crashes on the segment +32%, segment length +7%, weather +4%, intersections per km, light, weekday/weekend,
signals, curviness and speed limit about +0.5–1% each.

## Step 8. Export for the app: `08_export_for_app.py`

> Updated on Nov 4: see **Update 1** at the end (new traffic rules, the blending model, weather without a forecast).

For every segment and every condition, the chosen model predicts the **risk per km** = expected severity-weighted
crashes per million vehicle-km, using the segment's latest data (year 2025, crash history 2019–2024).

Run (from this folder): `python 08_export_for_app.py "<pilot folder>/web/data/county" "<pilot folder>/routes.geojson"`

| Output | What |
|---|---|
| `web/data/county/tiles/<x>_<y>.json` | **384 map tiles** of 0.02° (~2 km): each segment's shape (Google's polyline encoding), road, town, traffic, its 32 risk values and its crash history. 16 MB in total. A trip loads only the tiles around its routes, in about 0.2 s. |
| `web/data/county/meta.json` | the model summary, label cutoffs, the 32 conditions, the 4 places, the 16 study routes, the tile index |
| `web/data/county/overview.json` | the county's land outline and main roads, for the landing page drawing |
| `data/study_routes_county_model.csv` | the 16 pilot study routes scored by the county model, all 32 conditions |

**Labels** are as in the pilot: thirds of all study-route × condition values of risk per km. Safe up to **3.78**, Caution
up to **5.60**, Dangerous above.

**The app** (in the pilot folder, `web/`) now reads these tiles: `lib/countyData.js` loads the tiles around a trip,
`lib/score.js` matches each Google route to the county segments (a 50 m grid index makes this fast). `npm test`
checks that the app's route risks agree with this script's (largest difference over 16 routes × 32 conditions: 1.3%)
and that a route outside the county (Trenton) is marked "No crash data".

### What changed for the study trips

| Trip | Pilot model | County model |
|---|---|---|
| Monmouth → The Bluffs | T1B in 32 of 32 | T1B in 31 of 32 |
| The Bluffs → Monmouth | T2B in 32 of 32 | T2B in 32 of 32 |
| Monmouth → Target | T3B (Palmer Ave) in 32 of 32 | **depends on the weather**: T3B when dry (20), T3A (Cedar Ave) in rain (12) |
| Target → Monmouth | T4A (Route 36) in 29 of 32 | **T4B (Parker Rd) in 32 of 32** |
| Monmouth → Johnny Mac's | T5A (Norwood Ave) in 32 of 32 | **T5B (Monmouth Rd) in 32 of 32** |
| Johnny Mac's → Monmouth | T6B (Corlies, Norwood Ave) in 27 of 32 | **depends on the moment**: T6C (Monmouth Rd) in 20, mostly dark and dry; T6B in 12, mostly daylight rain |

Why the results moved:

1. **The divided-road fix (step 5).** Norwood Avenue (NJ 71) in Deal is a divided road in OpenStreetMap. In the pilot
   each side got the full two-way count, so it looked twice as busy, and per car about half as risky, as it is. Now
   each side gets half (3,206 cars a day per side). The same fix halves NJ 36 by Target: the pilot gave each side the
   whole 60,884 cars a day, now each side gets 30,442.
2. **County-wide learning.** The model now learns what a road of each type, traffic and history does from all 37,680
   segments, not from the 405 segments of 16 routes, so a few crashes on one stretch move its prediction less.

"Busy isn't dangerous" still holds, with new numbers (2019–2024, risk for a weekday midday in daylight, dry):

| Road | Crashes per km | Cars a day | Risk per km (per car) |
|---|---|---|---|
| Route 36 by Target | 84 | 30,442 per direction | **2.38** |
| Monmouth Road (Route 71), West Long Branch | 89 | 28,687 | 5.28 |
| Parker Road | 6 | 3,675 | 3.15 |

Route 36 has 14 times Parker Road's crashes per km but lower risk per car. The Route 36 option back from Target still
loses to Parker Road, because it also uses Monmouth Road in West Long Branch.

---

## How to run everything again

Python 3.11+ with `pandas pyarrow numpy shapely pyproj osmium scikit-learn xgboost` (versions used: pandas 3.0,
shapely 2.2, scikit-learn 1.9, xgboost 3.4). From this folder, in order:

```
python 01_clean_crashes.py
python 02_geocode_crashes.py
python 03_build_network.py        # reads the 165 MB OpenStreetMap file, a few minutes
python 04_attach_crashes.py
python 05_traffic.py
python 06_build_model_table.py
python 07_train_models.py         # about 5 minutes
python 08_export_for_app.py "..\ML project- Safer Routes\web\data\county" "..\ML project- Safer Routes\routes.geojson"
```

`data/weather_hourly.csv` (Open-Meteo, 2019–2025) and `data/tcds_stations_raw.txt` (TCDS) are inputs collected once;
the scripts do not download anything.

## Limits and next ideas

- **Garden State Parkway traffic** is estimated (no TCDS mainline count), probably too low, so its risk per car is
  probably too high. A count from the NJ Turnpike Authority would fix it.
- **Old counts:** 37 stations' latest count is from 2012. Traffic changes slowly, but newer counts would help.
- **Residential streets** all get 1,000 cars a day. Short cut-through streets and quiet cul-de-sacs are treated alike.
- **2025 reports may still be arriving** at NJDOT (step 1). Re-running in a few months would give a fuller test year.
- **Outside the county** the app says "No crash data". The same steps work for any NJ county: a new crash download,
  the same OpenStreetMap file, and the county's TCDS stations.

---

## Update 1 (Nov 4): traffic counts linked by NJDOT street code, a blending model tested, weather without a forecast

Testing the app on about 30 real Google trips across the county showed one route scored 27.8 risk per km (3–7 is
typical). The cause was traffic, not crashes: **Ridge Avenue** (Asbury Park / Neptune) had only one count, **1,000 cars a
day** (station c18340, 2019), so its crashes per car looked about 20 times the county average.

We decided **not to change or delete a count because it looks wrong**. Instead we used evidence already in the data.

### Step 5, changed: one street, two names

NJDOT's crash reports give each street a code (the SRI). 126 of Ridge Avenue's 185 crashes and 33 of Wickapecko Drive's
51 carry the **same code, 13371419**, and many reports name the street "RIDGE AVE / WICKAPECKO DR". So NJDOT treats them
as one street. OpenStreetMap gives the two parts different names and no route number, so before this change
Wickapecko Drive's count (**6,533 cars a day**, station c18339) never reached Ridge Avenue.

New rules in `05_traffic.py`:

1. **A road without a route number is also known by its NJDOT street code**: the code of most crashes attached to it by
   its own street name (at least 3 crashes, at least 60% of them). State-route codes are not used, because those roads
   have route numbers anyway, and the Deal Lake Drive rule from the pilot still holds. Result: 1,521 roads (6,441
   segments) known by a street code.
2. **Between two counts on the same road, the traffic changes gradually**: a segment with two stations on its road
   within 2 km gets an inverse-distance mix of the two nearest counts, instead of only the nearest one. A segment next
   to a station gets almost exactly its count. Result: 2,418 segments get a mix.

| | Before | After |
|---|---|---|
| Ridge Avenue, northern half (toward Wickapecko Drive) | 1,000 | 2,151 to 5,230 cars a day |
| Ridge Avenue, southern half (around its own station) | 1,000 | 1,000 (its own count, kept) |
| Segments with a counted AADT | 6,625 | 6,715 (17.8%), 1,316 km |

Kings Highway East in Middletown keeps its count of 279 (station 120035, 2015): it is the only count on that road, and
nothing in the data says otherwise.

### Step 7, changed: the blending idea, tested

The idea: roads with little traffic have few crashes, so their own crash history is noisy, and they should lean on
what similar roads have. That is the **empirical Bayes** method from the Highway Safety Manual. It is now a model
in the comparison, **"XGBoost + empirical Bayes"** (`EBModel` in `07_train_models.py`):

- An XGBoost model that does **not** see the segment's own crash history predicts what a road like it usually has (mu).
- Its real crashes in the earlier years (O, 2019 included) are blended in: weight on similar roads w = 1 / (1 + k x mu / c).
  k = 0.69 was estimated from the data; c = 1.85 corrects for the severity weights. The median segment puts 82% of its
  weight on similar roads; the busiest 1% put about 7%.
- Prediction = typical rate x (w + (1 - w) x O / mu).

Note on weights: every model already learns with vehicle-km as the weight, so a road with 1,000 cars a day counts
1/30 as much as one with 30,000 in training. Weights cannot fix a wrong count, though. Risk per car = crashes / cars,
so a count that is 6 times too low makes the risk 6 times too high, whatever the weights in training.

**A new tie rule, using only the cross-validation years.** The empirical Bayes model and XGBoost came out tied on CV
deviance (0.0837 vs 0.0839, a 0.2% difference, much smaller than the differences between folds). So models within
0.5% of the best CV deviance count as tied, and a tie goes to the better **CV ranking** of road segments (the average over
the three check years, never 2025).

| Model | CV deviance | CV ranking | 2025 deviance | vs baseline | Ranking 2025 | Ranking 2024 (training) |
|---|---|---|---|---|---|---|
| **XGBoost, depth 4 (chosen)** | 0.0839 | **75.5%** | **0.0964** | **18.9% less error** | **72.9%** | 75.1% |
| XGBoost + empirical Bayes | 0.0837 | 69.8% | 0.0964 | 18.9% | 66.2% | 74.7% |
| Gradient boosting | 0.0843 | 78.7% | 0.0958 | 19.4% | 75.1% | 76.6% |
| Random forest | 0.0855 | 74.7% | 0.0974 | 18.1% | 72.5% | 73.8% |
| Poisson regression | 0.0900 | 64.1% | 0.1016 | 14.5% | 62.3% | 63.6% |
| Condition average (baseline) | 0.1103 | 50.1% | 0.1188 | | 50.5% | 49.7% |

What we learned:

- **Blending makes the same error but ranks roads worse** (66% vs 73% on 2025). It pulls most roads toward the typical
  value, so it separates risky roads from safe ones less well. It also **does not remove the extremes**: the highest
  predicted rates are short pieces at busy junctions with many real crashes, and blending keeps them, which is
  statistically correct because 100+ crashes are not noise. XGBoost already learns how much to trust a road's history
  from 37,680 segments. So the blending model stays in the comparison and in the code, but the app uses XGBoost.
- Gradient boosting has the best ranking, but its CV deviance (0.0843) is outside the 0.5% tie, so it is not chosen.
- Compared with the first county run (74.3%), ranking on 2025 is 72.9% and the error vs baseline is 18.9% (was 19.3%).
  The new traffic mix changes exposure on 2,418 segments, and the CV now picks depth 4 (a tie with depth 6 at 0.0839).
- Ceiling: perfect knowledge would reach about **77.1%** ranking on one year of crashes. 72.9% is about 85% of the way
  from a coin flip to perfect.
- Strongest features: traffic (log AADT) +121%, past crashes +34%, segment length +6%, weather +3%.

Printout: `data/train_log.txt`. The first run with empirical Bayes, before the tie rule, chose it by 0.0002 of CV
deviance. That run is kept as `data/train_log_eb_first.txt` for the record.

### Step 8, changed: weather for trips with no forecast yet

The National Weather Service forecasts about 7 days ahead. Before, a later trip was scored as dry. Now
`08_export_for_app.py` also writes **how often each month and time of day was wet** in Monmouth University's hourly
weather, 2019–2025 (the model's own definition of wet). The app scores those trips with the **expected risk**:

risk = (1 - p) x dry risk + p x wet risk, with p = the share of wet hours in that month and time of day.

Winter is not mostly wet: about 12–15% of December–February hours had rain or snow (Dec evenings 12%, Feb late nights
16%), about the same as summer. About a third of wet hours in January and February were snow, 15% in December. The
screen says, for example: *"In past Decembers (2019–2025), 12% of evening hours had rain or snow, so the risk counts
that chance."* The user can still pick Rain or Snow.

### What changed for the study trips and the app

- Label cutoffs: Safe up to 3.54, Caution up to 5.38 (were 3.78 / 5.60).
- Johnny Mac's → Monmouth: the Monmouth Rd route (T6C) is now safest in all 32 conditions. By 3% on weekday days (within
  5%, "about as safe") up to 9% on rainy weekend nights.
- Monmouth → Target: T3B (Palmer Ave) when dry, T3A (Cedar Ave) in rain, but always within 5%.
- Route 36 by Target: still 84 crashes per km against Parker Road's 6, and now **about the same risk per car**
  (2.42 vs 2.46).
- The landing page example now shows: about the same at noon on a weekday, the Monmouth Rd route 7% safer on a rainy
  Friday evening and 9% safer at 1:30 am on a rainy Saturday. `npm test` checks that this story still holds after any
  retraining.
