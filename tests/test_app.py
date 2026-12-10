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
