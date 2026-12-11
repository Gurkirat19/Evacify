# Evacify — Safety, SOS & Safe Routes for Everyone

## Live demo

- Live app: https://evacify.onrender.com

A general **safety and help platform** for anyone who needs it:
**women safety / feeling unsafe** 🛡️, medical emergency 🚑, accident 🚗,
lost/stranded 🧭, and calamities — fire/wildfire 🔥, flood 🌊,
earthquake 🌍, gas/chemical leak ☣️, storm ⛈️, generic danger ⚠️.
It finds the nearest safe places, routes you there or away from a marked
danger zone (verifying the route stays outside the danger radius), and
gives one-tap ways to call for help and share your location.

**Stack:** Python · Flask · Leaflet · OpenStreetMap · OSRM routing API ·
Overpass API (OSM geospatial queries) · USGS / NASA EONET / GDACS
live disaster feeds · Open-Meteo weather ·
HTML/CSS/JavaScript

## How it works

1. You set your location (map click, one-time device geolocation, live
   tracking, or coordinates), the hazard location, and a danger radius.
2. The Flask backend generates candidate safe destinations: points in
   12 compass directions at 3 km, 5 km, and 8 km from the hazard centre
   (spherical destination-point math), ordered starting with the direction
   directly away from the hazard.
3. For each candidate it requests a real driving route from the public
   [OSRM](https://router.project-osrm.org) demo server (OpenStreetMap data,
   no API key).
4. **Safety check:** every point of the returned route geometry is measured
   against the hazard centre with the haversine formula. A route is "safe"
   only if its closest approach is outside the danger radius.
5. The first short, fully-safe route is returned with distance, drive time,
   and closest-approach distance. If no fully-safe route exists, the
   best-effort route is returned with an explicit `warning` flag instead of
   silently pretending it is safe.

## SOS mode

One big **SOS** button: grabs your location, loads nearest police /
hospital / fire station / pharmacy, and offers one-tap **Call 112**
(India emergency number), facility phone numbers when OpenStreetMap has
them (`tel:` links), **Share my live location** (Web Share API, clipboard
fallback), and prefilled **SMS / WhatsApp** messages containing a Google
Maps location link.

**Emergency contacts** (name + phone) are stored **only in your browser's
localStorage** — there is no account and no backend storage of personal
data. Tap a contact to call them or SMS them your location.

## Live location tracking

**Track live location** uses the browser Geolocation API
(`watchPosition`, high accuracy): a pulsing live marker with an accuracy
circle moves on the map, a breadcrumb trail is drawn, and speed / heading /
last-updated time are shown when the device provides them. **Follow me**
keeps the map centred on you (dragging the map turns it off); **Stop
tracking** calls `clearWatch`. While tracking, the latest coordinates feed
everything else automatically — safe-route requests, nearest-services
search, SOS share text and contact SMS links — and the nearest-facilities
list auto-refreshes after you move more than 500 m (throttled to once per
30 s). Permission-denied / timeout errors are explained in the UI, and the
one-time "Use my device location" button still works without tracking.

**Privacy:** tracking stays on your device — no account, no location
history stored anywhere. Coordinates are sent only to this app's own
backend when you search nearby services or request a route.

## Emergency services

"Find fire / police / hospitals near me" queries the OpenStreetMap
**Overpass API** server-side (`amenity=fire_station|police|hospital|pharmacy` within
8 km, single `nwr` query with `out center tags`), returns facilities sorted by haversine distance, and plots them on
the map. Clicking a facility (list or marker) routes you to it with the
same danger-radius safety check as the main route. Four Overpass mirrors (maps.mail.ru, overpass-api.de,
overpass.private.coffee, overpass.kumi.systems) are tried sequentially
with a 20s read timeout each and one full retry, since individual mirrors
are often at capacity; HTML error pages are rejected. Results are cached
per rounded location; if all mirrors are down, the UI shows a graceful
"unavailable" message instead of breaking.

## Live disasters & climate

The **🛰️ Live disasters & climate** panel shows near-real-time natural
events worldwide — satellite/agency-fed, no API keys:

- **USGS** earthquake GeoJSON feed (M4.5+, past day)
- **NASA EONET** open events (wildfires, severe storms/cyclones, floods,
  volcanoes, drought, landslides…) — latest known position per event
- **GDACS** RSS alerts (earthquakes, cyclones, floods, volcanoes, drought,
  forest fires, tsunamis) with Green/Orange/Red alert severity

Backend `GET /api/disasters` normalizes all three to
`{id, type, title, lat, lon, time, severity, magnitude, source, url}`,
caches for ~10 minutes, and each feed fails independently (per-source
status is returned and shown in the UI). With `?lat&lon` events are
sorted nearest-first with distances (cap 100); otherwise most recent
first. The map layer can be toggled; markers are icon-coded by type with
popups (severity, time, source link), and clicking an event (list or
popup action) sets it as the hazard so you can immediately find a safe
route away or the nearest safe places. The panel auto-refreshes every
10 minutes and shows a last-updated timestamp.

**Local weather** (`GET /api/weather?lat&lon`, Open-Meteo, no key,
10-min cache): temperature, humidity, precipitation, wind + gusts, and a
WMO weather-code label for your location.

**Honest limits:** this is an information layer, **not an official
warning system**. Feeds can lag, miss events, or report approximate
positions; EONET includes prescribed/controlled fires; GDACS drought
events can be months old. For official alerts and instructions always
check **IMD (India Meteorological Department)**, your state disaster
management authority, and local authorities — and call **112** in an
emergency.

## API

- `GET /api/health` → `{"ok": true, ...}`
- `GET /api/disasters[?lat&lon]` → live USGS+EONET+GDACS events (10-min cache)
- `GET /api/weather?lat&lon` → Open-Meteo current conditions
- `GET /api/categories` → safety categories, default radii, facility priority
- `GET /api/hazard-types` → hazard types with default radii
- `POST /api/emergency-services` `{lat, lon}` → nearest facilities
- `POST /api/route-to-facility` `{lat, lon, dest_lat, dest_lon, hazard_lat, hazard_lon, radius_m}`
- `POST /api/safe-route`
  ```json
  {"lat": 37.7749, "lon": -122.4194, "hazard_type": "wildfire",
   "hazard_lat": 37.76, "hazard_lon": -122.45, "radius_m": 1000}
  ```
  Returns route coordinates (Leaflet `[lat, lon]` order), destination,
  `distance_m`, `duration_s`, `min_distance_to_hazard_m`, `safe`, `warning`.
  Invalid coordinates/radius → `400`; no route → `404`.

## Run locally

```bash
pip install -r requirements.txt
python app.py          # http://localhost:5000
pytest tests/          # OSRM is mocked in tests
```

## Deploy

`render.yaml` is included: create a free Render web service from this repo
(build: `pip install -r requirements.txt`, start: `gunicorn app:app`).
No environment variables or API keys are needed.

## Limitations (honest)

- Uses the **public OSRM demo server**, which is rate-limited and not meant
  for production traffic; a real deployment should self-host OSRM or use a
  paid routing provider.
- The safe destination is a **heuristic point** (direction + distance from
  the hazard), not an official shelter or evacuation centre.
- Hazard is modelled as a static circle; real hazards move/evolve with wind and
  terrain, and road closures are not reflected.
- **Demo/educational tool, not a replacement for calling 112.** Facility
  data is OpenStreetMap crowd-sourced data and may be incomplete or outdated.
  Always follow official emergency guidance.
