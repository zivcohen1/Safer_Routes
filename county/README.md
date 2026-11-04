# Monmouth County pipeline

The county version of Safer Routes: every drivable street in Monmouth County (37,680 segments), the model the app
uses now. `WORKLOG.md` explains every step, number and decision; `docs/GUIDE.md` section 14 explains what changed
from the pilot.

This folder is a copy of the working folder `Safer Routes - Monmouth County` (code and small results only). To run it,
put the NJDOT crash table and the Geofabrik New Jersey file in `Raw/`, copy `results/weather_hourly.csv` and
`results/tcds_stations_raw.txt` to `data/`, and run the scripts in order.
`results/` holds the printouts and score tables of the final run.
