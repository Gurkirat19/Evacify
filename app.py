"""Evacify — evacuation safe-route finder for all hazard types
(wildfire, flood, earthquake, chemical/gas leak, storm, generic).

Flask backend + Leaflet/OpenStreetMap frontend. Routing uses the public
OSRM demo server; no API keys required. A safe destination is searched over
multiple candidate bearings/distances away from the hazard, and each
candidate route's geometry is checked so its points stay outside the
danger radius. If no fully-safe route exists, the best-effort route is
returned with an explicit warning flag.
"""
import math
import os
import re
import threading
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import requests
from flask import Flask, jsonify, render_template, request

app = Flask(__name__)

OSRM_BASE = os.getenv("OSRM_BASE", "https://router.project-osrm.org")
EARTH_R = 6_371_000.0
CANDIDATE_BEARINGS = list(range(0, 360, 30))       # 12 directions
CANDIDATE_DISTANCES_M = [3000, 5000, 8000]         # from hazard centre
# Ordered by observed reliability (2026-12-10 live probe, Pune): maps.mail.ru
# answered in ~10s while overpass-api.de was at capacity (502) or queued
# ~35-44s, and kumi/private.coffee returned HTML runtime errors. All are
# tried sequentially, then the whole list is retried once.
OVERPASS_MIRRORS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
if os.getenv("OVERPASS_URL"):
    OVERPASS_MIRRORS.insert(0, os.environ["OVERPASS_URL"])
OVERPASS_TIMEOUT = (3.05, 20)  # (connect, read) seconds per mirror
OVERPASS_HEADERS = {"User-Agent": "Evacify/1.0 (safety app; "
                                  "github.com/Gurkirat19/Evacify)"}
HAZARD_TYPES = {
    "wildfire": {"label": "Wildfire", "icon": "🔥", "default_radius_m": 1000},
    "flood": {"label": "Flood", "icon": "🌊", "default_radius_m": 500},
    "earthquake": {"label": "Earthquake", "icon": "🌍", "default_radius_m": 300},
    "chemical": {"label": "Chemical / gas leak", "icon": "☣️", "default_radius_m": 800},
    "storm": {"label": "Storm", "icon": "⛈️", "default_radius_m": 2000},
    "generic": {"label": "Danger zone", "icon": "⚠️", "default_radius_m": 1000},
}
FACILITY_AMENITIES = {"fire_station": "🚒", "police": "🚓", "hospital": "🏥", "pharmacy": "💊"}
_services_cache = {}
_services_lock = threading.Lock()
SERVICES_CACHE_TTL_S = 600
SERVICES_CACHE_MAX = 200
# Safety categories: hazard avoidance + help-seeking. facility_priority
# orders which safe place type is suggested first for that situation.
CATEGORIES = {
    "women_safety": {"label": "Women safety / feeling unsafe", "icon": "🛡️",
                     "default_radius_m": 300, "facility_priority": ["police", "hospital", "pharmacy"]},
    "medical": {"label": "Medical emergency", "icon": "🚑",
                "default_radius_m": 200, "facility_priority": ["hospital", "pharmacy", "police"]},
    "accident": {"label": "Accident", "icon": "🚗",
                 "default_radius_m": 200, "facility_priority": ["hospital", "police", "fire_station"]},
    "lost": {"label": "Lost / stranded", "icon": "🧭",
             "default_radius_m": 200, "facility_priority": ["police", "pharmacy", "hospital"]},
    "wildfire": {"label": "Fire / wildfire", "icon": "🔥",
                 "default_radius_m": 1000, "facility_priority": ["fire_station", "hospital", "police"]},
    "flood": {"label": "Flood", "icon": "🌊",
              "default_radius_m": 500, "facility_priority": ["police", "hospital", "fire_station"]},
    "earthquake": {"label": "Earthquake", "icon": "🌍",
                   "default_radius_m": 300, "facility_priority": ["hospital", "fire_station", "police"]},
    "chemical": {"label": "Gas / chemical leak", "icon": "☣️",
                 "default_radius_m": 800, "facility_priority": ["fire_station", "hospital", "police"]},
    "storm": {"label": "Storm", "icon": "⛈️",
              "default_radius_m": 2000, "facility_priority": ["police", "hospital", "fire_station"]},
    "generic": {"label": "Generic danger", "icon": "⚠️",
                "default_radius_m": 1000, "facility_priority": ["police", "hospital", "fire_station"]},
}


def _is_finite_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _valid_coord(v, lo, hi):
    return _is_finite_number(v) and lo <= v <= hi


def _safe_url(v):
    """Only http(s) URLs from external feeds (blocks javascript: etc.)."""
    if isinstance(v, str) and re.match(r"https?://", v.strip(), re.I):
        return v.strip()
    return None


def _clean_phone(v):
    if not isinstance(v, str):
        return None
    phone = v.strip()
    if not re.fullmatch(r"\+?[0-9][0-9\s\-()]*", phone):
        return None
    return phone if 5 <= len(re.sub(r"\D", "", phone)) <= 15 else None


def haversine_m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R * math.asin(math.sqrt(min(1.0, max(0.0, a))))


def destination_point(lat, lon, bearing_deg, distance_m):
    """Point reached travelling distance_m from (lat, lon) along bearing."""
    d = distance_m / EARTH_R
    b = math.radians(bearing_deg)
    p1, l1 = math.radians(lat), math.radians(lon)
    p2 = math.asin(max(-1.0, min(1.0, math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(b))))
    l2 = l1 + math.atan2(math.sin(b) * math.sin(d) * math.cos(p1),
                         math.cos(d) - math.sin(p1) * math.sin(p2))
    return math.degrees(p2), (math.degrees(l2) + 540) % 360 - 180


def bearing_deg(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def fetch_osrm_route(start_lat, start_lon, end_lat, end_lon, session=None):
    """Driving route from OSRM. Returns dict or None if no route."""
    url = (f"{OSRM_BASE}/route/v1/driving/"
           f"{start_lon},{start_lat};{end_lon},{end_lat}")
    getter = (session or requests).get
    resp = getter(url, params={"overview": "full", "geometries": "geojson"},
                  timeout=15)
    resp.raise_for_status()
    data = resp.json()
    if not isinstance(data, dict) or data.get("code") != "Ok" or not data.get("routes"):
        return None
    route = data["routes"][0]
    if not isinstance(route, dict):
        return None
    coords = (route.get("geometry") or {}).get("coordinates") or []
    clean = []
    for c in coords:
        if (isinstance(c, (list, tuple)) and len(c) >= 2
                and _valid_coord(c[1], -90, 90) and _valid_coord(c[0], -180, 180)):
            clean.append([float(c[1]), float(c[0])])  # [lat, lon] for Leaflet
    dist, dur = route.get("distance"), route.get("duration")
    if not clean or not _is_finite_number(dist) or not _is_finite_number(dur):
        return None
    return {"coordinates": clean, "distance_m": float(dist),
            "duration_s": float(dur)}


def route_min_hazard_distance_m(coordinates, hazard_lat, hazard_lon):
    return min(haversine_m(lat, lon, hazard_lat, hazard_lon)
               for lat, lon in coordinates)


def find_safe_route(lat, lon, hazard_lat, hazard_lon, radius_m, session=None):
    """Search candidate safe destinations; return best route dict or None."""
    away = bearing_deg(hazard_lat, hazard_lon, lat, lon)
    bearings = sorted(CANDIDATE_BEARINGS,
                      key=lambda b: min(abs(b - away), 360 - abs(b - away)))
    best = None
    for dist in CANDIDATE_DISTANCES_M:
        if dist <= radius_m:
            continue
        for b in bearings:
            d_lat, d_lon = destination_point(hazard_lat, hazard_lon, b, dist)
            if haversine_m(lat, lon, d_lat, d_lon) < 1500:
                continue  # destination must actually move the user away
            try:
                route = fetch_osrm_route(lat, lon, d_lat, d_lon, session=session)
            except requests.RequestException:
                continue
            if not route or not route["coordinates"]:
                continue
            min_d = route_min_hazard_distance_m(
                route["coordinates"], hazard_lat, hazard_lon)
            is_safe = min_d >= radius_m
            payload = {
                **route,
                "destination": {"lat": d_lat, "lon": d_lon},
                "min_distance_to_hazard_m": round(min_d),
                "safe": is_safe,
                "warning": None if is_safe else (
                    "Best-effort route: it passes within the danger radius. "
                    "Follow official evacuation guidance."),
            }
            key = (is_safe, min_d if not is_safe else 0, -route["distance_m"])
            if best is None or key > best[0]:
                best = (key, payload)
            if is_safe and best[1]["distance_m"] <= dist * 1.5:
                return best[1]
        if best and best[1]["safe"]:
            return best[1]
    return best[1] if best else None


def _overpass_query(lat, lon, radius_m):
    amenities = "|".join(FACILITY_AMENITIES)
    return (f'[out:json][timeout:18];'
            f'nwr["amenity"~"^({amenities})$"]'
            f'(around:{radius_m},{lat},{lon});'
            f'out center tags;')


def _fetch_overpass_elements(query, session=None):
    """Try each mirror sequentially, retry the list once. None on failure.

    Some mirrors return HTTP 200 with an HTML error page, so a response only
    counts if it parses as JSON with an elements list.
    """
    poster = (session or requests).post
    for _attempt in range(2):
        for url in OVERPASS_MIRRORS:
            try:
                resp = poster(url, data={"data": query},
                              timeout=OVERPASS_TIMEOUT,
                              headers=OVERPASS_HEADERS)
                resp.raise_for_status()
                elements = resp.json().get("elements")
                if isinstance(elements, list):
                    return elements
            except Exception:
                continue
    return None


def fetch_emergency_services(lat, lon, radius_m=8000, session=None, limit=15):
    """Nearest fire/police/hospital/pharmacy from OSM. [] on any failure."""
    key = (round(lat, 3), round(lon, 3), radius_m)
    if session is None:
        with _services_lock:
            hit = _services_cache.get(key)
            if hit and time.time() - hit[0] < SERVICES_CACHE_TTL_S:
                return [dict(x) for x in hit[1]]
    elements = _fetch_overpass_elements(_overpass_query(lat, lon, radius_m),
                                        session=session)
    if elements is None:
        return []
    services, seen = [], set()
    for el in elements:
        if not isinstance(el, dict):
            continue
        tags = el.get("tags") if isinstance(el.get("tags"), dict) else {}
        amenity = tags.get("amenity")
        if amenity not in FACILITY_AMENITIES:
            continue
        s_lat = el.get("lat", (el.get("center") or {}).get("lat"))
        s_lon = el.get("lon", (el.get("center") or {}).get("lon"))
        if not (_valid_coord(s_lat, -90, 90) and _valid_coord(s_lon, -180, 180)):
            continue
        s_lat, s_lon = float(s_lat), float(s_lon)
        raw_name = tags.get("name")
        name = raw_name.strip()[:200] if isinstance(raw_name, str) and raw_name.strip() \
            else amenity.replace("_", " ").title()
        dedupe = (amenity, name.lower(), round(s_lat, 4), round(s_lon, 4))
        if dedupe in seen:
            continue
        seen.add(dedupe)
        services.append({
            "name": name,
            "type": amenity, "icon": FACILITY_AMENITIES[amenity],
            "lat": s_lat, "lon": s_lon,
            "distance_m": round(haversine_m(lat, lon, s_lat, s_lon)),
            "phone": _clean_phone(tags.get("phone") or tags.get("contact:phone")),
        })
    services.sort(key=lambda s: s["distance_m"])
    services = services[:limit]
    if session is None and services:
        with _services_lock:
            if len(_services_cache) >= SERVICES_CACHE_MAX:
                oldest = min(_services_cache, key=lambda k: _services_cache[k][0])
                _services_cache.pop(oldest, None)
            _services_cache[key] = (time.time(), [dict(x) for x in services])
    return services


def route_to_facility(lat, lon, dest_lat, dest_lon,
                      hazard_lat=None, hazard_lon=None, radius_m=1000,
                      session=None):
    """Route to a chosen facility; safety-checked only if hazard given."""
    route = fetch_osrm_route(lat, lon, dest_lat, dest_lon, session=session)
    if not route or not route["coordinates"]:
        return None
    if hazard_lat is None or hazard_lon is None:
        return {**route, "destination": {"lat": dest_lat, "lon": dest_lon},
                "min_distance_to_hazard_m": None, "safe": None,
                "warning": "No hazard set — route shown without a "
                           "danger-zone safety check."}
    min_d = route_min_hazard_distance_m(route["coordinates"],
                                        hazard_lat, hazard_lon)
    is_safe = min_d >= radius_m
    return {**route, "destination": {"lat": dest_lat, "lon": dest_lon},
            "min_distance_to_hazard_m": round(min_d), "safe": is_safe,
            "warning": None if is_safe else (
                "Route to this facility passes within the danger radius. "
                "Consider a facility in another direction.")}


# --- Live disaster / climate intelligence (no API keys) ---
# Sources: USGS earthquake GeoJSON, NASA EONET open events, GDACS RSS.
# Each source fails independently; results are cached ~10 minutes.
USGS_FEED = os.getenv("USGS_FEED", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson")
EONET_FEED = os.getenv("EONET_FEED", "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100")
GDACS_FEED = os.getenv("GDACS_FEED", "https://www.gdacs.org/xml/rss.xml")
OPEN_METEO = os.getenv("OPEN_METEO", "https://api.open-meteo.com/v1/forecast")
FEED_HEADERS = {"User-Agent": "Evacify/1.0 (safety app; github.com/Gurkirat19/Evacify)"}
DISASTER_CACHE_TTL_S = 600
_disaster_cache = {"at": 0.0, "events": None, "sources": {}, "ttl": DISASTER_CACHE_TTL_S}
_disaster_lock = threading.Lock()
_weather_lock = threading.Lock()
_weather_cache = {}
EONET_TYPES = {"wildfires": "wildfire", "floods": "flood", "severeStorms": "storm",
               "volcanoes": "volcano", "earthquakes": "earthquake",
               "drought": "drought", "landslides": "landslide",
               "seaLakeIce": "ice", "snow": "snow", "tempExtremes": "heat",
               "dustHaze": "dust", "manmade": "manmade", "waterColor": "water"}
GDACS_TYPES = {"EQ": "earthquake", "TC": "storm", "FL": "flood", "VO": "volcano",
               "DR": "drought", "WF": "wildfire", "TS": "tsunami"}
WEATHER_CODES = {0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
                 45: "Fog", 48: "Rime fog", 51: "Light drizzle", 53: "Drizzle",
                 55: "Dense drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
                 61: "Light rain", 63: "Rain", 65: "Heavy rain",
                 66: "Freezing rain", 67: "Freezing rain", 71: "Light snow",
                 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
                 80: "Light showers", 81: "Showers", 82: "Violent showers",
                 85: "Snow showers", 86: "Snow showers", 95: "Thunderstorm",
                 96: "Thunderstorm with hail", 99: "Thunderstorm with hail"}


def _iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat().replace("+00:00", "Z")


def parse_usgs(data):
    events = []
    if not isinstance(data, dict):
        return events
    for f in data.get("features") or []:
        if not isinstance(f, dict):
            continue
        props, geom = f.get("properties") or {}, f.get("geometry") or {}
        coords = geom.get("coordinates") or []
        if len(coords) < 2 or not (_valid_coord(coords[1], -90, 90)
                                   and _valid_coord(coords[0], -180, 180)):
            continue
        mag = props.get("mag") if _is_finite_number(props.get("mag")) else None
        events.append({
            "id": "usgs-" + str(f.get("id", "")),
            "type": "earthquake",
            "title": str(props.get("title") or props.get("place") or "Earthquake")[:300],
            "lat": float(coords[1]), "lon": float(coords[0]),
            "time": _iso(props["time"] / 1000) if _is_finite_number(props.get("time")) else None,
            "severity": f"M{mag}" if mag is not None else None,
            "magnitude": mag,
            "source": "USGS", "url": _safe_url(props.get("url")),
        })
    return events


def parse_eonet(data):
    events = []
    if not isinstance(data, dict):
        return events
    for e in data.get("events") or []:
        if not isinstance(e, dict):
            continue
        geoms = [g for g in (e.get("geometry") or [])
                 if isinstance(g, dict) and g.get("coordinates")]
        if not geoms:
            continue
        g = max(geoms, key=lambda x: x.get("date") or "")  # latest position
        coords = g["coordinates"]
        # Polygon geometries nest coordinates; take first point.
        while isinstance(coords, list) and coords and isinstance(coords[0], list):
            coords = coords[0]
        if not (isinstance(coords, list) and len(coords) >= 2
                and _valid_coord(coords[1], -90, 90)
                and _valid_coord(coords[0], -180, 180)):
            continue
        cats = e.get("categories") or [{}]
        cat = cats[0].get("id", "") if isinstance(cats[0], dict) else ""
        mag_v = g.get("magnitudeValue") if _is_finite_number(g.get("magnitudeValue")) else None
        mag_u = g.get("magnitudeUnit") if isinstance(g.get("magnitudeUnit"), str) else None
        events.append({
            "id": "eonet-" + str(e.get("id", "")),
            "type": EONET_TYPES.get(cat, "generic"),
            "title": str(e.get("title") or "Natural event")[:300],
            "lat": float(coords[1]), "lon": float(coords[0]),
            "time": g.get("date") if isinstance(g.get("date"), str) else None,
            "severity": f"{mag_v:g} {mag_u}" if mag_v is not None and mag_u else None,
            "magnitude": mag_v,
            "source": "NASA EONET",
            "url": _safe_url(((e.get("sources") or [{}])[0] or {}).get("url")
                             if isinstance((e.get("sources") or [{}])[0], dict) else None)
                   or _safe_url(e.get("link")),
        })
    return events


def parse_gdacs(xml_text):
    ns = {"gdacs": "http://www.gdacs.org",
          "georss": "http://www.georss.org/georss"}
    events = []
    if not isinstance(xml_text, str) or len(xml_text) > 5_000_000 \
            or "<!ENTITY" in xml_text:
        return events
    root = ET.fromstring(xml_text)
    for item in root.findall(".//item"):
        def txt(path):
            el = item.find(path, ns)
            return el.text.strip() if el is not None and el.text else None
        point = txt("georss:point")
        if not point:
            continue
        try:
            lat_s, lon_s = point.split()
            lat, lon = float(lat_s), float(lon_s)
        except ValueError:
            continue
        if not (_valid_coord(lat, -90, 90) and _valid_coord(lon, -180, 180)):
            continue
        when = txt("gdacs:fromdate") or txt("pubDate")
        try:
            dt = parsedate_to_datetime(when) if when else None
            if dt is not None and dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            when_iso = dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if dt else None
        except Exception:
            when_iso = None
        alert = txt("gdacs:alertlevel")
        events.append({
            "id": "gdacs-" + (txt("guid") or txt("gdacs:eventid") or ""),
            "type": GDACS_TYPES.get(txt("gdacs:eventtype") or "", "generic"),
            "title": (txt("title") or "Disaster alert")[:300],
            "lat": lat, "lon": lon, "time": when_iso,
            "severity": (txt("gdacs:severity") or (f"{alert} alert" if alert else None) or "")[:200] or None,
            "magnitude": None,
            "source": "GDACS", "url": _safe_url(txt("link")),
        })
    return events


def fetch_disasters(session=None, now=None):
    """Merged live events; each feed fails independently. Cached 10 min
    (cache bypassed when a session is injected, e.g. in tests)."""
    now = time.time() if now is None else now
    if session is None:
        with _disaster_lock:
            if _disaster_cache["events"] is not None and \
                    now - _disaster_cache["at"] < _disaster_cache.get("ttl", DISASTER_CACHE_TTL_S):
                return ([dict(e) for e in _disaster_cache["events"]],
                        dict(_disaster_cache["sources"]), _disaster_cache["at"])
    getter = (session or requests).get
    events, sources = [], {}
    for name, url, parser, is_xml in [
            ("USGS", USGS_FEED, parse_usgs, False),
            ("NASA EONET", EONET_FEED, parse_eonet, False),
            ("GDACS", GDACS_FEED, parse_gdacs, True)]:
        try:
            resp = getter(url, timeout=20, headers=FEED_HEADERS)
            resp.raise_for_status()
            parsed = parser(resp.text if is_xml else resp.json())
            events.extend(parsed)
            sources[name] = {"ok": True, "count": len(parsed)}
        except Exception:
            sources[name] = {"ok": False, "count": 0}
    if session is None:
        # Cache successes 10 min; cache total failure only 60 s so a feed
        # outage neither hammers upstreams nor sticks for long.
        with _disaster_lock:
            _disaster_cache.update(
                at=now, events=[dict(e) for e in events], sources=dict(sources),
                ttl=DISASTER_CACHE_TTL_S if events else 60)
    return events, sources, now


def fetch_weather(lat, lon, session=None, now=None):
    """Open-Meteo current conditions; None on failure. Cached 10 min."""
    now = time.time() if now is None else now
    key = (round(lat, 2), round(lon, 2))
    if session is None:
        with _weather_lock:
            hit = _weather_cache.get(key)
            if hit and now - hit[0] < DISASTER_CACHE_TTL_S:
                return dict(hit[1])
    getter = (session or requests).get
    try:
        resp = getter(OPEN_METEO, params={
            "latitude": lat, "longitude": lon,
            "current": "temperature_2m,relative_humidity_2m,precipitation,"
                       "weather_code,wind_speed_10m,wind_gusts_10m"},
            timeout=15, headers=FEED_HEADERS)
        resp.raise_for_status()
        cur = resp.json().get("current") or {}
    except Exception:
        return None
    code = cur.get("weather_code") if isinstance(cur.get("weather_code"), int) else None
    num = lambda v: float(v) if _is_finite_number(v) else None
    weather = {
        "temperature_c": num(cur.get("temperature_2m")),
        "humidity_pct": num(cur.get("relative_humidity_2m")),
        "precipitation_mm": num(cur.get("precipitation")),
        "wind_kmh": num(cur.get("wind_speed_10m")),
        "wind_gusts_kmh": num(cur.get("wind_gusts_10m")),
        "weather_code": code,
        "label": WEATHER_CODES.get(code, "Unknown conditions"),
        "time": cur.get("time") if isinstance(cur.get("time"), str) else None,
        "source": "Open-Meteo",
    }
    if session is None:
        with _weather_lock:
            if len(_weather_cache) >= 200:
                oldest = min(_weather_cache, key=lambda k: _weather_cache[k][0])
                _weather_cache.pop(oldest, None)
            _weather_cache[key] = (now, dict(weather))
    return weather


def _json_body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


@app.after_request
def _security_headers(resp):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return resp


@app.errorhandler(404)
@app.errorhandler(405)
def _api_error(err):
    if request.path.startswith("/api/"):
        return jsonify({"error": "Not found." if err.code == 404
                        else "Method not allowed."}), err.code
    return err


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/health")
def health():
    return jsonify({"ok": True, "service": "evacify", "routing": "osrm"})


@app.route("/api/safe-route", methods=["POST"])
def safe_route():
    data = _json_body()
    lat, lon = data.get("lat"), data.get("lon")
    h_lat, h_lon = data.get("hazard_lat"), data.get("hazard_lon")
    hazard_type = data.get("category") or data.get("hazard_type", "generic")
    if not isinstance(hazard_type, str):
        return jsonify({"error": "Unknown hazard_type."}), 400
    if hazard_type in CATEGORIES and hazard_type not in HAZARD_TYPES:
        hazard_type = "generic"  # help-seeking category: generic danger zone
    if hazard_type not in HAZARD_TYPES:
        return jsonify({"error": "Unknown hazard_type."}), 400
    radius = data.get("radius_m", HAZARD_TYPES[hazard_type]["default_radius_m"])
    if not (_valid_coord(lat, -90, 90) and _valid_coord(lon, -180, 180)):
        return jsonify({"error": "Invalid user location (lat/lon)."}), 400
    if not (_valid_coord(h_lat, -90, 90) and _valid_coord(h_lon, -180, 180)):
        return jsonify({"error": "Invalid hazard location (hazard_lat/hazard_lon)."}), 400
    if not (_is_finite_number(radius) and 100 <= radius <= 10000):
        return jsonify({"error": "radius_m must be between 100 and 10000."}), 400
    try:
        result = find_safe_route(float(lat), float(lon), float(h_lat),
                                 float(h_lon), float(radius))
    except Exception:
        return jsonify({"error": "Routing service unavailable. Try again."}), 502
    if result is None:
        return jsonify({"error": "No route found to a safe destination."}), 404
    result["hazard_type"] = hazard_type
    result["distance_m"] = round(result["distance_m"])
    result["duration_s"] = round(result["duration_s"])
    return jsonify(result)


@app.route("/api/hazard-types")
def hazard_types():
    return jsonify(HAZARD_TYPES)


@app.route("/api/categories")
def categories():
    return jsonify(CATEGORIES)


@app.route("/api/emergency-services", methods=["POST"])
def emergency_services():
    data = _json_body()
    lat, lon = data.get("lat"), data.get("lon")
    if not (_valid_coord(lat, -90, 90) and _valid_coord(lon, -180, 180)):
        return jsonify({"error": "Invalid location (lat/lon)."}), 400
    services = fetch_emergency_services(float(lat), float(lon))
    return jsonify({"services": services,
                    "message": None if services else
                    "No emergency services found nearby, or the OpenStreetMap "
                    "directory is temporarily unavailable."})


@app.route("/api/route-to-facility", methods=["POST"])
def route_facility():
    data = _json_body()
    if not (_valid_coord(data.get("lat"), -90, 90)
            and _valid_coord(data.get("lon"), -180, 180)
            and _valid_coord(data.get("dest_lat"), -90, 90)
            and _valid_coord(data.get("dest_lon"), -180, 180)):
        return jsonify({"error": "Missing or invalid coordinates."}), 400
    h_lat, h_lon = data.get("hazard_lat"), data.get("hazard_lon")
    if (h_lat is None) != (h_lon is None) or (h_lat is not None and not (
            _valid_coord(h_lat, -90, 90) and _valid_coord(h_lon, -180, 180))):
        return jsonify({"error": "Invalid hazard location."}), 400
    radius = data.get("radius_m", 1000)
    if not (_is_finite_number(radius) and 100 <= radius <= 10000):
        return jsonify({"error": "radius_m must be between 100 and 10000."}), 400
    try:
        result = route_to_facility(
            float(data["lat"]), float(data["lon"]),
            float(data["dest_lat"]), float(data["dest_lon"]),
            float(h_lat) if h_lat is not None else None,
            float(h_lon) if h_lon is not None else None, float(radius))
    except Exception:
        return jsonify({"error": "Routing service unavailable. Try again."}), 502
    if result is None:
        return jsonify({"error": "No route found to that facility."}), 404
    result["distance_m"] = round(result["distance_m"])
    result["duration_s"] = round(result["duration_s"])
    return jsonify(result)


@app.route("/api/disasters")
def disasters():
    lat = request.args.get("lat", type=float)
    lon = request.args.get("lon", type=float)
    if (lat is None) != (lon is None) or (lat is not None and not (
            _valid_coord(lat, -90, 90) and _valid_coord(lon, -180, 180))):
        return jsonify({"error": "Provide both valid lat and lon, or neither."}), 400
    events, sources, fetched_at = fetch_disasters()
    events = [dict(e) for e in events
              if _valid_coord(e.get("lat"), -90, 90)
              and _valid_coord(e.get("lon"), -180, 180)]
    if lat is not None:
        for e in events:
            e["distance_m"] = round(haversine_m(lat, lon, e["lat"], e["lon"]))
        events.sort(key=lambda e: e["distance_m"])
    else:
        events.sort(key=lambda e: e.get("time") or "", reverse=True)
    return jsonify({"events": events[:100], "sources": sources,
                    "updated_at": _iso(fetched_at),
                    "message": None if events else
                    "Live disaster feeds are temporarily unavailable."})


@app.route("/api/weather")
def weather():
    lat = request.args.get("lat", type=float)
    lon = request.args.get("lon", type=float)
    if not (_valid_coord(lat, -90, 90) and _valid_coord(lon, -180, 180)):
        return jsonify({"error": "Provide valid lat and lon."}), 400
    result = fetch_weather(float(lat), float(lon))
    if result is None:
        return jsonify({"weather": None,
                        "message": "Weather service temporarily unavailable."})
    return jsonify({"weather": result, "message": None})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")))
