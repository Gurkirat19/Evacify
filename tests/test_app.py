import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import app as evacify


class FakeResp:
    def __init__(self, payload): self._p = payload
    def raise_for_status(self): pass
    def json(self): return self._p


def fake_osrm_factory(route_coords_lonlat, distance=5000, duration=600):
    class FakeSession:
        def get(self, url, params=None, timeout=None):
            return FakeResp({"code": "Ok", "routes": [{
                "distance": distance, "duration": duration,
                "geometry": {"coordinates": route_coords_lonlat}}]})
    return FakeSession()


def test_health():
    c = evacify.app.test_client()
    r = c.get("/api/health")
    assert r.status_code == 200 and r.get_json()["ok"] is True


def test_index_renders():
    c = evacify.app.test_client()
    r = c.get("/")
    assert r.status_code == 200 and b"Evacify" in r.data


def test_validation():
    c = evacify.app.test_client()
    assert c.post("/api/safe-route", json={}).status_code == 400
    bad = {"lat": 999, "lon": 0, "hazard_lat": 0, "hazard_lon": 0}
    assert c.post("/api/safe-route", json=bad).status_code == 400
    bad_radius = {"lat": 1, "lon": 1, "hazard_lat": 0, "hazard_lon": 0,
                  "radius_m": 5}
    assert c.post("/api/safe-route", json=bad_radius).status_code == 400


def test_safe_route_filters_danger():
    # Route stays ~2.2km north of hazard at (37.76,-122.45): safe for 1km radius.
    coords = [[-122.42, 37.78], [-122.43, 37.79], [-122.44, 37.80]]
    session = fake_osrm_factory(coords)
    result = evacify.find_safe_route(37.78, -122.42, 37.76, -122.45, 1000,
                                     session=session)
    assert result["safe"] is True
    assert result["warning"] is None
    assert result["min_distance_to_hazard_m"] >= 1000
    assert result["coordinates"][0] == [37.78, -122.42]  # lat,lon order


def test_best_effort_warning_when_route_crosses_hazard():
    # Route passes right through the hazard centre.
    coords = [[-122.42, 37.78], [-122.45, 37.76], [-122.48, 37.74]]
    session = fake_osrm_factory(coords)
    result = evacify.find_safe_route(37.78, -122.42, 37.76, -122.45, 1000,
                                     session=session)
    assert result["safe"] is False
    assert "Best-effort" in result["warning"]


def test_no_route_returns_none():
    class NoRoute:
        def get(self, url, params=None, timeout=None):
            return FakeResp({"code": "NoRoute", "routes": []})
    result = evacify.find_safe_route(37.78, -122.42, 37.76, -122.45, 1000,
                                     session=NoRoute())
    assert result is None


def test_geometry_helpers():
    # 1 degree of latitude ~= 111.19 km
    d = evacify.haversine_m(0, 0, 1, 0)
    assert 110_000 < d < 112_000
    lat, lon = evacify.destination_point(0, 0, 0, 111_195)  # due north
    assert abs(lat - 1) < 0.01 and abs(lon) < 0.01


class FakeOverpass:
    def post(self, url, data=None, timeout=None, headers=None):
        assert "fire_station" in data["data"] and "hospital" in data["data"]
        return FakeResp({"elements": [
            {"lat": 37.78, "lon": -122.42,
             "tags": {"amenity": "hospital", "name": "General Hospital"}},
            {"center": {"lat": 37.79, "lon": -122.43},
             "tags": {"amenity": "fire_station", "name": "Station 1"}},
            {"lat": 37.80, "lon": -122.44, "tags": {"amenity": "cafe"}},
        ]})


def test_emergency_services_sorted_and_filtered():
    services = evacify.fetch_emergency_services(
        37.7749, -122.4194, session=FakeOverpass())
    assert [s["type"] for s in services] == ["hospital", "fire_station"]
    assert services[0]["distance_m"] < services[1]["distance_m"]
    assert services[0]["icon"] == "🏥"


def test_emergency_services_failure_is_graceful():
    class Down:
        def post(self, *a, **k):
            raise ConnectionError("overpass down")
    assert evacify.fetch_emergency_services(0, 0, session=Down()) == []


def test_hazard_types_and_validation():
    c = evacify.app.test_client()
    types = c.get("/api/hazard-types").get_json()
    assert set(types) == {"wildfire", "flood", "earthquake",
                          "chemical", "storm", "generic"}
    assert types["storm"]["default_radius_m"] > types["earthquake"]["default_radius_m"]
    bad = {"lat": 1, "lon": 1, "hazard_lat": 0, "hazard_lon": 0,
           "hazard_type": "meteor"}
    assert c.post("/api/safe-route", json=bad).status_code == 400


def test_route_to_facility_safety_check():
    coords = [[-122.42, 37.78], [-122.45, 37.76]]  # ends at hazard
    session = fake_osrm_factory(coords)
    result = evacify.route_to_facility(37.78, -122.42, 37.76, -122.45,
                                       37.76, -122.45, 1000, session=session)
    assert result["safe"] is False and result["warning"]


def test_categories_include_women_safety():
    c = evacify.app.test_client()
    cats = c.get("/api/categories").get_json()
    for key in ["women_safety", "medical", "accident", "lost",
                "wildfire", "flood", "earthquake", "chemical"]:
        assert key in cats
    assert cats["women_safety"]["facility_priority"][0] == "police"
    assert cats["medical"]["facility_priority"][0] == "hospital"


def test_pharmacy_and_phone_from_overpass():
    class Fake:
        def post(self, url, data=None, timeout=None, headers=None):
            assert "pharmacy" in data["data"]
            return FakeResp({"elements": [
                {"lat": 37.776, "lon": -122.42, "tags": {
                    "amenity": "pharmacy", "name": "City Pharmacy",
                    "phone": "+1-415-555-0100"}}]})
    services = evacify.fetch_emergency_services(37.7749, -122.4194, session=Fake())
    assert services[0]["type"] == "pharmacy"
    assert services[0]["phone"] == "+1-415-555-0100"


def test_overpass_mirror_fallback_and_query_shape():
    calls = []
    class Flaky:
        def post(self, url, data=None, timeout=None, headers=None):
            calls.append((url, data["data"], timeout, headers))
            if len(calls) == 1:
                raise ConnectionError("mirror at capacity")
            if len(calls) == 2:
                # Some mirrors return 200 + HTML error page, not JSON.
                class HtmlResp(FakeResp):
                    def json(self): raise ValueError("not json")
                return HtmlResp(None)
            return FakeResp({"elements": [
                {"lat": 18.521, "lon": 73.857, "tags": {
                    "amenity": "police", "name": "Pune Police Station"}}]})
    services = evacify.fetch_emergency_services(18.5204, 73.8567, session=Flaky())
    assert services[0]["type"] == "police"
    assert len(calls) == 3
    assert [c[0] for c in calls] == evacify.OVERPASS_MIRRORS[:3]
    query = calls[0][1]
    assert "nwr[" in query and "around:8000,18.5204,73.8567" in query
    assert "out center tags;" in query
    assert calls[0][3]["User-Agent"].startswith("Evacify/")


def test_overpass_retries_once_then_gives_up():
    calls = []
    class Down:
        def post(self, url, data=None, timeout=None, headers=None):
            calls.append(url)
            raise ConnectionError("down")
    assert evacify.fetch_emergency_services(0, 0, session=Down()) == []
    assert calls == evacify.OVERPASS_MIRRORS * 2  # one full retry


# --- Live disaster / climate feeds (mocked) ---
USGS_SAMPLE = {"features": [{
    "id": "us123", "geometry": {"coordinates": [73.8, 18.5, 10]},
    "properties": {"mag": 5.1, "title": "M 5.1 - near Pune",
                   "time": 1796900678707, "url": "https://usgs.example/e"}}]}
EONET_SAMPLE = {"events": [{
    "id": "EONET_1", "title": "Tropical Cyclone Test",
    "categories": [{"id": "severeStorms", "title": "Severe Storms"}],
    "sources": [{"id": "JTWC", "url": "https://example.com/storm"}],
    "geometry": [
        {"date": "2026-12-09T00:00:00Z", "type": "Point",
         "coordinates": [80.0, 3.0], "magnitudeValue": 40, "magnitudeUnit": "kts"},
        {"date": "2026-12-10T06:00:00Z", "type": "Point",
         "coordinates": [75.4, 1.5], "magnitudeValue": 65, "magnitudeUnit": "kts"}]}]}
GDACS_SAMPLE = """<?xml version="1.0"?><rss version="2.0"
 xmlns:gdacs="http://www.gdacs.org" xmlns:georss="http://www.georss.org/georss">
 <channel><item><title>Orange flood in India</title>
 <link>https://gdacs.example/1</link><guid>FL99</guid>
 <pubDate>Wed, 09 Dec 2026 15:07:33 GMT</pubDate>
 <gdacs:fromdate>Wed, 09 Dec 2026 14:49:05 GMT</gdacs:fromdate>
 <gdacs:eventtype>FL</gdacs:eventtype><gdacs:alertlevel>Orange</gdacs:alertlevel>
 <gdacs:severity>Orange impact</gdacs:severity>
 <georss:point>19.0 72.8</georss:point></item></channel></rss>"""


class FakeFeeds:
    def __init__(self, fail=()):
        self.fail, self.calls = fail, []
    def get(self, url, params=None, timeout=None, headers=None):
        self.calls.append(url)
        if any(f in url for f in self.fail):
            raise ConnectionError("feed down")
        if "usgs" in url or "earthquake" in url:
            return FakeResp(USGS_SAMPLE)
        if "eonet" in url:
            return FakeResp(EONET_SAMPLE)
        if "gdacs" in url:
            resp = FakeResp(None); resp.text = GDACS_SAMPLE; return resp
        if "open-meteo" in url:
            return FakeResp({"current": {"time": "2026-12-10T12:00",
                "temperature_2m": 31.2, "relative_humidity_2m": 21,
                "precipitation": 0.0, "weather_code": 95,
                "wind_speed_10m": 11.1, "wind_gusts_10m": 23.8}})
        raise AssertionError(url)


def test_parse_disaster_feeds_normalized():
    usgs = evacify.parse_usgs(USGS_SAMPLE)
    assert usgs[0]["type"] == "earthquake" and usgs[0]["severity"] == "M5.1"
    assert (usgs[0]["lat"], usgs[0]["lon"]) == (18.5, 73.8)
    assert usgs[0]["source"] == "USGS" and usgs[0]["time"].endswith("Z")
    eonet = evacify.parse_eonet(EONET_SAMPLE)
    assert eonet[0]["type"] == "storm" and eonet[0]["severity"] == "65 kts"
    assert (eonet[0]["lat"], eonet[0]["lon"]) == (1.5, 75.4)  # latest geometry
    gdacs = evacify.parse_gdacs(GDACS_SAMPLE)
    assert gdacs[0]["type"] == "flood" and gdacs[0]["source"] == "GDACS"
    assert gdacs[0]["severity"] == "Orange impact" and gdacs[0]["time"].endswith("Z")


def test_fetch_disasters_graceful_per_source_failure():
    events, sources, _ = evacify.fetch_disasters(session=FakeFeeds(fail=("gdacs",)))
    assert sources["GDACS"] == {"ok": False, "count": 0}
    assert sources["USGS"]["ok"] and sources["NASA EONET"]["ok"]
    assert {e["source"] for e in events} == {"USGS", "NASA EONET"}


def test_disasters_endpoint_sorted_by_distance_and_validation(monkeypatch):
    monkeypatch.setattr(evacify, "fetch_disasters",
                        lambda: (evacify.parse_usgs(USGS_SAMPLE) +
                                 evacify.parse_gdacs(GDACS_SAMPLE),
                                 {"USGS": {"ok": True, "count": 1}}, 1796900678.0))
    c = evacify.app.test_client()
    d = c.get("/api/disasters?lat=18.5204&lon=73.8567").get_json()
    assert d["events"][0]["source"] == "USGS"  # Pune quake nearer than Mumbai flood
    assert d["events"][0]["distance_m"] < d["events"][1]["distance_m"]
    assert d["updated_at"].endswith("Z")
    assert c.get("/api/disasters?lat=18.5").status_code == 400
    assert c.get("/api/disasters?lat=999&lon=0").status_code == 400


def test_disaster_cache_avoids_refetch(monkeypatch):
    fake = FakeFeeds()
    monkeypatch.setattr(evacify.requests, "get", fake.get)
    evacify._disaster_cache.update(at=0.0, events=None, sources={})
    evacify.fetch_disasters(now=1000.0)
    calls = len(fake.calls)
    evacify.fetch_disasters(now=1100.0)  # within 10-min TTL
    assert len(fake.calls) == calls
    evacify.fetch_disasters(now=1000.0 + 601)  # expired
    assert len(fake.calls) > calls
    evacify._disaster_cache.update(at=0.0, events=None, sources={})


def test_weather_parse_and_failure():
    w = evacify.fetch_weather(18.52, 73.86, session=FakeFeeds())
    assert w["temperature_c"] == 31.2 and w["label"] == "Thunderstorm"
    assert w["wind_kmh"] == 11.1 and w["source"] == "Open-Meteo"
    class Down:
        def get(self, *a, **k): raise ConnectionError("down")
    assert evacify.fetch_weather(0, 0, session=Down()) is None
    c = evacify.app.test_client()
    assert c.get("/api/weather").status_code == 400


# --- Bug-audit regressions (2026-12-10) ---
def test_non_object_json_body_is_400_not_500():
    c = evacify.app.test_client()
    for path in ["/api/safe-route", "/api/emergency-services",
                 "/api/route-to-facility"]:
        assert c.post(path, json=[1, 2]).status_code == 400
        assert c.post(path, json="x").status_code == 400


def test_unhashable_hazard_type_is_400():
    c = evacify.app.test_client()
    body = {"lat": 1, "lon": 1, "hazard_lat": 0, "hazard_lon": 0,
            "hazard_type": ["wildfire"]}
    assert c.post("/api/safe-route", json=body).status_code == 400
    body["hazard_type"] = {"x": 1}
    assert c.post("/api/safe-route", json=body).status_code == 400


def test_nan_and_bool_coords_rejected():
    c = evacify.app.test_client()
    nan_body = ('{"lat": NaN, "lon": 0, "hazard_lat": 0, "hazard_lon": 0}')
    r = c.post("/api/safe-route", data=nan_body,
               content_type="application/json")
    assert r.status_code == 400
    assert c.post("/api/emergency-services",
                  json={"lat": True, "lon": 0}).status_code == 400
    assert c.get("/api/weather?lat=nan&lon=0").status_code == 400
    assert c.get("/api/disasters?lat=inf&lon=0").status_code == 400


def test_route_to_facility_validates_coords_and_optional_hazard(monkeypatch):
    c = evacify.app.test_client()
    base = {"lat": 18.52, "lon": 73.85, "dest_lat": 18.53, "dest_lon": 73.86}
    assert c.post("/api/route-to-facility",
                  json={**base, "dest_lat": 999}).status_code == 400
    assert c.post("/api/route-to-facility",
                  json={**base, "hazard_lat": 18.5}).status_code == 400
    coords = [[73.85, 18.52], [73.86, 18.53]]
    monkeypatch.setattr(evacify, "fetch_osrm_route",
                        lambda *a, **k: {"coordinates": [[18.52, 73.85],
                                                         [18.53, 73.86]],
                                         "distance_m": 1500.0,
                                         "duration_s": 300.0})
    d = c.post("/api/route-to-facility", json=base).get_json()
    assert d["safe"] is None and d["min_distance_to_hazard_m"] is None
    assert "without" in d["warning"]


def test_haversine_antipodal_no_domain_error():
    d = evacify.haversine_m(0, 0, 0, 180)
    assert 19_000_000 < d < 21_000_000
    lat, lon = evacify.destination_point(89.999, 0, 0, 5000)
    assert -90 <= lat <= 90 and -180 <= lon <= 180


def test_malformed_overpass_elements_skipped_and_phone_cleaned():
    class Fake:
        def post(self, url, data=None, timeout=None, headers=None):
            return FakeResp({"elements": [
                "junk", {"tags": "junk"},
                {"lat": "18.5", "lon": 73.8,
                 "tags": {"amenity": "police", "name": "String Coords"}},
                {"lat": 999, "lon": 73.8,
                 "tags": {"amenity": "police", "name": "Bad Coords"}},
                {"lat": 18.52, "lon": 73.85, "tags": {
                    "amenity": "hospital", "name": 123,
                    "phone": '"><script>alert(1)</script>+91 98220-12345'}}]})
    services = evacify.fetch_emergency_services(18.52, 73.85, session=Fake())
    assert len(services) == 1
    assert services[0]["name"] == "Hospital"  # non-string name replaced
    assert services[0]["phone"] is None  # markup-bearing phone dropped


def test_malformed_feed_items_dont_kill_source_and_urls_sanitized():
    usgs = evacify.parse_usgs({"features": [
        "junk",
        {"geometry": {"coordinates": ["x", "y"]}, "properties": {}},
        {"id": "ok", "geometry": {"coordinates": [73.8, 18.5]},
         "properties": {"mag": "big", "time": "soon",
                        "url": "javascript:alert(1)"}}]})
    assert len(usgs) == 1 and usgs[0]["url"] is None
    assert usgs[0]["magnitude"] is None and usgs[0]["time"] is None
    eonet = evacify.parse_eonet({"events": [
        {"geometry": [{"coordinates": [999, 999]}]},
        {"title": "Fire", "categories": "junk",
         "sources": [{"url": "javascript:alert(1)"}],
         "geometry": [{"date": "2026-12-10T00:00:00Z",
                       "coordinates": [73.8, 18.5]}]}]})
    assert len(eonet) == 1 and eonet[0]["url"] is None
    assert evacify.parse_gdacs("<rss><!ENTITY x 'y'></rss>") == []
    assert evacify.parse_usgs([1, 2]) == []
    assert evacify.parse_eonet(None) == []


def test_weather_non_numeric_fields_become_null():
    class Fake:
        def get(self, *a, **k):
            return FakeResp({"current": {
                "temperature_2m": "<script>alert(1)</script>",
                "weather_code": "95", "wind_speed_10m": float("inf")}})
    w = evacify.fetch_weather(1, 1, session=Fake())
    assert w["temperature_c"] is None and w["wind_kmh"] is None
    assert w["label"] == "Unknown conditions"


def test_osrm_malformed_route_returns_none():
    class Fake:
        def get(self, *a, **k):
            return FakeResp({"code": "Ok", "routes": [{
                "distance": "far", "duration": None,
                "geometry": {"coordinates": [["x", "y"], [999, 999]]}}]})
    assert evacify.fetch_osrm_route(1, 1, 2, 2, session=Fake()) is None


def test_api_404_json_and_security_headers():
    c = evacify.app.test_client()
    r = c.get("/api/nope")
    assert r.status_code == 404 and r.get_json()["error"]
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert c.get("/api/health").headers["X-Frame-Options"] == "DENY"


def test_disaster_total_failure_negative_cached(monkeypatch):
    fake = FakeFeeds(fail=("usgs", "earthquake", "eonet", "gdacs"))
    monkeypatch.setattr(evacify.requests, "get", fake.get)
    evacify._disaster_cache.update(at=0.0, events=None, sources={})
    events, _, _ = evacify.fetch_disasters(now=5000.0)
    assert events == []
    calls = len(fake.calls)
    evacify.fetch_disasters(now=5030.0)  # within 60s negative cache
    assert len(fake.calls) == calls
    evacify._disaster_cache.update(at=0.0, events=None, sources={})
