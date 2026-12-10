const $ = id => document.getElementById(id);
const map = L.map('map').setView([37.7749, -122.4194], 12);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);

let mode = 'user';
let userMarker, hazardMarker, dangerCircle, routeLine, destMarker;

function vals() {
  return {
    lat: parseFloat($('lat').value), lon: parseFloat($('lon').value),
    hazard_lat: parseFloat($('hazard_lat').value),
    hazard_lon: parseFloat($('hazard_lon').value),
    radius_m: parseInt($('radius_m').value, 10),
    hazard_type: $('hazard_type').value
  };
}

function refreshMarkers() {
  const v = vals();
  if (isFinite(v.lat) && isFinite(v.lon)) {
    userMarker = userMarker || L.marker([v.lat, v.lon]).addTo(map).bindPopup('You');
    userMarker.setLatLng([v.lat, v.lon]);
  }
  if (isFinite(v.hazard_lat) && isFinite(v.hazard_lon)) {
    hazardMarker = hazardMarker || L.marker([v.hazard_lat, v.hazard_lon]).addTo(map).bindPopup('Hazard');
    hazardMarker.setLatLng([v.hazard_lat, v.hazard_lon]);
    dangerCircle = dangerCircle || L.circle([v.hazard_lat, v.hazard_lon],
      {color: '#dc2626', fillColor: '#ef4444', fillOpacity: 0.25}).addTo(map);
    dangerCircle.setLatLng([v.hazard_lat, v.hazard_lon]).setRadius(v.radius_m);
  }
}

function setMode(m) {
  mode = m;
  $('mode-user').classList.toggle('active', m === 'user');
  $('mode-hazard').classList.toggle('active', m === 'hazard');
}
$('mode-user').onclick = () => setMode('user');
$('mode-hazard').onclick = () => setMode('hazard');

map.on('click', e => {
  if (mode === 'user') { $('lat').value = e.latlng.lat.toFixed(6); $('lon').value = e.latlng.lng.toFixed(6); }
  else { $('hazard_lat').value = e.latlng.lat.toFixed(6); $('hazard_lon').value = e.latlng.lng.toFixed(6); }
  refreshMarkers();
});

['lat','lon','hazard_lat','hazard_lon'].forEach(id => $(id).addEventListener('input', refreshMarkers));
$('radius_m').addEventListener('input', () => {
  $('radius_val').textContent = $('radius_m').value + ' m'; refreshMarkers();
});

function geoErrorMsg(err) {
  if (!err) return 'Could not get device location.';
  if (err.code === 1) return 'Location permission denied. Allow location access in your browser settings, or click the map / type coordinates instead.';
  if (err.code === 2) return 'Location unavailable right now (no GPS/network fix). Try again outdoors, or click the map instead.';
  if (err.code === 3) return 'Location request timed out. Try again, or click the map instead.';
  return 'Could not get device location.';
}

$('locate').onclick = () => {
  if (!navigator.geolocation) { $('result').innerHTML = '<p class="err">Geolocation not supported by this browser.</p>'; return; }
  navigator.geolocation.getCurrentPosition(p => {
    $('lat').value = p.coords.latitude.toFixed(6);
    $('lon').value = p.coords.longitude.toFixed(6);
    map.setView([p.coords.latitude, p.coords.longitude], 13);
    refreshMarkers(); refreshShareLinks();
  }, err => { $('result').innerHTML = '<p class="err">' + geoErrorMsg(err) + '</p>'; },
  {enableHighAccuracy: true, timeout: 15000, maximumAge: 0});
};

$('find').onclick = async () => {
  const btn = $('find'), out = $('result');
  btn.disabled = true; out.innerHTML = '<p>Searching for a safe route…</p>';
  try {
    const r = await fetch('/api/safe-route', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(vals())
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Request failed');
    if (routeLine) routeLine.remove();
    if (destMarker) destMarker.remove();
    routeLine = L.polyline(d.coordinates,
      {color: d.safe ? '#22c55e' : '#f59e0b', weight: 5}).addTo(map);
    destMarker = L.marker([d.destination.lat, d.destination.lon])
      .addTo(map).bindPopup('Safe destination').openPopup();
    map.fitBounds(routeLine.getBounds(), {padding: [30, 30]});
    const km = (d.distance_m / 1000).toFixed(1);
    const mins = Math.round(d.duration_s / 60);
    out.innerHTML =
      `<p class="${d.safe ? 'ok' : 'bad'}">${d.safe ? '✅ Safe route found' : '⚠️ Best-effort route'}</p>` +
      `<p>Distance: <b>${km} km</b> · Drive time: <b>${mins} min</b><br>` +
      `Closest approach to hazard: <b>${d.min_distance_to_hazard_m} m</b></p>` +
      (d.warning ? `<p class="bad">${d.warning}</p>` : '');
  } catch (e) {
    out.innerHTML = `<p class="err">${e.message}</p>`;
  } finally { btn.disabled = false; }
};

refreshMarkers();

const HAZARD_DEFAULTS = {women_safety:300, medical:200, accident:200, lost:200, wildfire:1000, flood:500, earthquake:300, chemical:800, storm:2000, generic:1000};
$('hazard_type').addEventListener('change', () => {
  const r = HAZARD_DEFAULTS[$('hazard_type').value];
  $('radius_m').value = r; $('radius_val').textContent = r + ' m';
  $('mode-hazard').textContent = $('hazard_type').selectedOptions[0].textContent.split(' ')[0] + ' Set hazard';
  refreshMarkers();
});
let serviceMarkers = [];
async function routeToFacility(s) {
  const v = vals(), out = $('result');
  out.innerHTML = '<p>Routing to ' + s.icon + ' ' + s.name + '…</p>';
  try {
    const r = await fetch('/api/route-to-facility', {method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({...v, dest_lat:s.lat, dest_lon:s.lon})});
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Request failed');
    if (routeLine) routeLine.remove();
    if (destMarker) destMarker.remove();
    routeLine = L.polyline(d.coordinates, {color: d.safe ? '#22c55e' : '#f59e0b', weight:5}).addTo(map);
    destMarker = L.marker([s.lat, s.lon]).addTo(map).bindPopup(s.icon + ' ' + s.name).openPopup();
    map.fitBounds(routeLine.getBounds(), {padding:[30,30]});
    out.innerHTML = '<p class="' + (d.safe?'ok':'bad') + '">' + (d.safe?'✅ Safe route':'⚠️ Route crosses danger zone') + ' to ' + s.icon + ' ' + s.name + '</p>' +
      '<p>' + (d.distance_m/1000).toFixed(1) + ' km · ' + Math.round(d.duration_s/60) + ' min · closest to hazard ' + d.min_distance_to_hazard_m + ' m</p>' +
      (d.warning ? '<p class="bad">' + d.warning + '</p>' : '');
  } catch(e) { out.innerHTML = '<p class="err">' + e.message + '</p>'; }
}
let servicesLoaded = false, servicesInFlight = false, lastServicesFetch = null;
async function loadServices() {
  if (servicesInFlight) return;
  servicesInFlight = true;
  const v = vals(), list = $('services');
  list.innerHTML = '<li>Searching OpenStreetMap…</li>';
  try {
    const r = await fetch('/api/emergency-services', {method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({lat:v.lat, lon:v.lon})});
    const d = await r.json();
    servicesLoaded = true;
    lastServicesFetch = {lat: v.lat, lon: v.lon, at: Date.now()};
    serviceMarkers.forEach(m => m.remove()); serviceMarkers = [];
    if (!d.services.length) { list.innerHTML = '<li>' + (d.message || 'None found.') + '</li>'; return; }
    list.innerHTML = '';
    d.services.forEach(s => {
      const li = document.createElement('li');
      li.innerHTML = s.icon + ' ' + s.name + ' <span class="dist">' + (s.distance_m/1000).toFixed(1) + ' km</span>' +
        (s.phone ? '<br><a href="tel:' + s.phone + '" onclick="event.stopPropagation()">📞 ' + s.phone + '</a>' : '');
      li.title = 'Click for a safety-checked route';
      li.onclick = () => routeToFacility(s);
      list.appendChild(li);
      const m = L.marker([s.lat, s.lon]).addTo(map)
        .bindPopup(s.icon + ' ' + s.name + '<br>' + (s.distance_m/1000).toFixed(1) + ' km');
      m.on('click', () => routeToFacility(s));
      serviceMarkers.push(m);
    });
  } catch(e) { list.innerHTML = '<li>Emergency-services lookup unavailable right now.</li>'; }
  finally { servicesInFlight = false; }
}
$('services-btn').onclick = loadServices;

// --- SOS + sharing + local emergency contacts (browser-only storage) ---
function locationLink() {
  const v = vals();
  return 'https://www.google.com/maps?q=' + v.lat + ',' + v.lon;
}
function sosText() {
  return 'I need help. My location: ' + locationLink() + ' (sent via Evacify)';
}
function refreshShareLinks() {
  $('sms-share').href = 'sms:?&body=' + encodeURIComponent(sosText());
  $('wa-share').href = 'https://wa.me/?text=' + encodeURIComponent(sosText());
}
$('sos').onclick = () => {
  $('sos-panel').hidden = false;
  refreshShareLinks();
  if (tracking && lastLivePos) {
    // Live coordinates are already in the lat/lon inputs — share/route from them.
    refreshMarkers(); refreshShareLinks(); loadServices();
  } else if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(p => {
      $('lat').value = p.coords.latitude.toFixed(6);
      $('lon').value = p.coords.longitude.toFixed(6);
      map.setView([p.coords.latitude, p.coords.longitude], 14);
      refreshMarkers(); refreshShareLinks(); $('services-btn').click();
    }, () => $('services-btn').click());
  } else { $('services-btn').click(); }
};
$('share-loc').onclick = async () => {
  refreshShareLinks();
  if (navigator.share) {
    try { await navigator.share({title: 'My location — I need help', text: sosText(), url: locationLink()}); } catch(e) {}
  } else if (navigator.clipboard) {
    await navigator.clipboard.writeText(sosText());
    $('result').innerHTML = '<p class="ok">Location link copied — paste it anywhere.</p>';
  }
};
function loadContacts() {
  try { return JSON.parse(localStorage.getItem('evacify_contacts') || '[]'); }
  catch(e) { return []; }
}
function renderContacts() {
  const list = $('contacts'); list.innerHTML = '';
  loadContacts().forEach((c, i) => {
    const li = document.createElement('li');
    li.innerHTML = '👤 ' + c.name +
      ' <a href="tel:' + c.phone + '">📞 Call</a>' +
      ' <a href="sms:' + c.phone + '?&body=' + encodeURIComponent(sosText()) + '">💬 SMS location</a>' +
      ' <a href="#" data-del="' + i + '">✕</a>';
    list.appendChild(li);
  });
  list.querySelectorAll('[data-del]').forEach(a => a.onclick = e => {
    e.preventDefault();
    const cs = loadContacts(); cs.splice(+a.dataset.del, 1);
    localStorage.setItem('evacify_contacts', JSON.stringify(cs)); renderContacts();
  });
}
$('contact-add').onclick = () => {
  const name = $('contact-name').value.trim(), phone = $('contact-phone').value.trim();
  if (!name || !phone) return;
  const cs = loadContacts(); cs.push({name, phone});
  localStorage.setItem('evacify_contacts', JSON.stringify(cs));
  $('contact-name').value = ''; $('contact-phone').value = '';
  renderContacts();
};
renderContacts(); refreshShareLinks();

// --- Live location tracking (watchPosition; stays on device) ---
// Coordinates are written into the lat/lon inputs, so safe-route,
// nearest-services, SOS share text and contact SMS links all use the
// latest live position automatically.
let tracking = false, watchId = null, lastLivePos = null;
let liveMarker = null, accuracyCircle = null, trailLine = null, trailPoints = [];

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000, rad = d => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function compass(deg) {
  return ['N','NE','E','SE','S','SW','W','NW'][Math.round(deg / 45) % 8];
}
function setTrackUI(on) {
  const btn = $('track-toggle');
  btn.textContent = on ? '⏹️ Stop tracking' : '▶️ Track live location';
  btn.classList.toggle('tracking-on', on);
  btn.setAttribute('aria-pressed', String(on));
}
function onLivePosition(p) {
  const {latitude: lat, longitude: lon, accuracy, speed, heading} = p.coords;
  lastLivePos = {lat, lon, at: p.timestamp || Date.now()};
  $('lat').value = lat.toFixed(6);
  $('lon').value = lon.toFixed(6);
  refreshMarkers(); refreshShareLinks(); renderContacts();

  if (!liveMarker) {
    liveMarker = L.marker([lat, lon], {icon: L.divIcon({
      className: '', html: '<div class="live-dot"></div>',
      iconSize: [16, 16], iconAnchor: [8, 8]})}).addTo(map).bindPopup('You (live)');
    accuracyCircle = L.circle([lat, lon], {color: '#2563eb', weight: 1,
      fillColor: '#3b82f6', fillOpacity: 0.15}).addTo(map);
    trailLine = L.polyline([], {color: '#3b82f6', weight: 3, dashArray: '2 6'}).addTo(map);
  }
  liveMarker.setLatLng([lat, lon]);
  accuracyCircle.setLatLng([lat, lon]).setRadius(accuracy || 0);

  const lastTrail = trailPoints[trailPoints.length - 1];
  if (!lastTrail || haversineM(lastTrail[0], lastTrail[1], lat, lon) > 5) {
    trailPoints.push([lat, lon]);
    if (trailPoints.length > 500) trailPoints.shift();
    trailLine.setLatLngs(trailPoints);
  }
  if ($('follow-me').checked) map.panTo([lat, lon]);

  const parts = ['<span class="live">● Live</span>',
    '±' + Math.round(accuracy || 0) + ' m accuracy'];
  if (speed != null && isFinite(speed)) parts.push((speed * 3.6).toFixed(1) + ' km/h');
  if (heading != null && isFinite(heading)) parts.push('heading ' + compass(heading));
  parts.push('updated ' + new Date(lastLivePos.at).toLocaleTimeString());
  $('track-status').innerHTML = parts.join(' · ');

  // Auto-refresh nearest facilities after moving >500 m (max once / 30 s).
  if (servicesLoaded && lastServicesFetch && !servicesInFlight &&
      Date.now() - lastServicesFetch.at > 30000 &&
      haversineM(lastServicesFetch.lat, lastServicesFetch.lon, lat, lon) > 500) {
    loadServices();
  }
}
function onLiveError(err) {
  $('track-status').innerHTML = '<span style="color:#f87171">' + geoErrorMsg(err) + '</span>' +
    (err && err.code === 1 ? '' : ' Still tracking — waiting for the next fix…');
  if (err && err.code === 1) stopTracking(false);
}
function startTracking() {
  if (!navigator.geolocation) {
    $('track-status').innerHTML = '<span style="color:#f87171">Geolocation not supported by this browser.</span>';
    return;
  }
  trailPoints = [];
  if (trailLine) trailLine.setLatLngs([]);
  tracking = true; setTrackUI(true);
  $('track-status').textContent = 'Waiting for first GPS fix…';
  watchId = navigator.geolocation.watchPosition(onLivePosition, onLiveError,
    {enableHighAccuracy: true, timeout: 20000, maximumAge: 0});
}
function stopTracking(announce = true) {
  if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
  watchId = null; tracking = false; setTrackUI(false);
  if (announce) $('track-status').textContent =
    'Live tracking stopped. Last known position kept in the fields above.';
}
$('track-toggle').onclick = () => tracking ? stopTracking() : startTracking();
// Dragging the map manually turns follow-me off so it doesn't fight the user.
map.on('dragstart', () => { if (tracking) $('follow-me').checked = false; });

// --- Live disaster / climate intelligence (USGS + NASA EONET + GDACS) ---
const DISASTER_ICONS = {earthquake:'🌍', wildfire:'🔥', flood:'🌊', storm:'⛈️',
  volcano:'🌋', drought:'🏜️', landslide:'⛰️', tsunami:'🌊', heat:'🌡️',
  snow:'❄️', ice:'🧊', dust:'🌫️', generic:'⚠️'};
const DISASTER_HAZARD = {earthquake:'earthquake', wildfire:'wildfire', flood:'flood',
  storm:'storm', volcano:'generic', drought:'generic', landslide:'generic',
  tsunami:'flood', heat:'generic', snow:'storm', ice:'generic', dust:'generic',
  generic:'generic'};
let disasterLayer = L.layerGroup().addTo(map);
let disasterEvents = [];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function fmtDist(m) {
  if (m == null) return '';
  return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
}
function useEventAsHazard(e) {
  $('hazard_lat').value = (+e.lat).toFixed(6);
  $('hazard_lon').value = (+e.lon).toFixed(6);
  const type = DISASTER_HAZARD[e.type] || 'generic';
  $('hazard_type').value = type;
  $('hazard_type').dispatchEvent(new Event('change'));
  setMode('hazard');
  refreshMarkers();
  map.setView([e.lat, e.lon], Math.max(map.getZoom(), 7));
  $('result').innerHTML = '<p class="bad">⚠️ Hazard set from live event: ' +
    esc(e.title) + '</p><p>Now tap <b>Find safe route</b> to route away, or ' +
    '<b>Find fire / police / hospitals near me</b> for nearest safe places.</p>';
  window.scrollTo({top: 0, behavior: 'smooth'});
}
async function loadWeather() {
  const v = vals();
  if (!isFinite(v.lat) || !isFinite(v.lon)) return;
  try {
    const r = await fetch('/api/weather?lat=' + v.lat + '&lon=' + v.lon);
    const d = await r.json();
    if (!d.weather) { $('weather').textContent = '🌦️ ' + (d.message || 'Weather unavailable.'); return; }
    const w = d.weather;
    $('weather').innerHTML = '🌦️ <b>' + esc(w.label) + '</b> · ' + w.temperature_c + '°C' +
      ' · 💧 ' + w.humidity_pct + '% humidity · 🌧️ ' + w.precipitation_mm + ' mm' +
      '<br>💨 Wind ' + w.wind_kmh + ' km/h (gusts ' + w.wind_gusts_kmh + ' km/h)' +
      ' <span class="hint">— Open-Meteo, ' + esc(w.time || '') + '</span>';
  } catch(e) { $('weather').textContent = '🌦️ Weather unavailable right now.'; }
}
async function loadDisasters() {
  const v = vals(), list = $('disasters');
  const hasLoc = isFinite(v.lat) && isFinite(v.lon);
  list.innerHTML = '<li>Loading live events from USGS, NASA EONET &amp; GDACS…</li>';
  try {
    const url = '/api/disasters' + (hasLoc ? '?lat=' + v.lat + '&lon=' + v.lon : '');
    const r = await fetch(url);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Request failed');
    disasterEvents = d.events || [];
    const src = Object.entries(d.sources || {})
      .map(([k, s]) => k + (s.ok ? ' ✓ ' + s.count : ' ✗')).join(' · ');
    $('disasters-updated').textContent = 'Updated ' +
      new Date(d.updated_at).toLocaleString() + ' · ' + src +
      (hasLoc ? ' · nearest first' : ' · most recent first');
    disasterLayer.clearLayers();
    if (!disasterEvents.length) {
      list.innerHTML = '<li>' + esc(d.message || 'No live events right now.') + '</li>';
      return;
    }
    list.innerHTML = '';
    disasterEvents.slice(0, 30).forEach(e => {
      const icon = DISASTER_ICONS[e.type] || '⚠️';
      const when = e.time ? new Date(e.time).toLocaleString() : '';
      const li = document.createElement('li');
      li.innerHTML = icon + ' <b>' + esc(e.title) + '</b>' +
        (e.distance_m != null ? '<span class="dist">' + fmtDist(e.distance_m) + '</span>' : '') +
        '<br><span class="meta">' + esc(e.severity || '') +
        (e.severity && when ? ' · ' : '') + when + ' · ' + esc(e.source) + '</span>' +
        (e.url ? '<br><a href="' + esc(e.url) + '" target="_blank" rel="noopener" ' +
          'onclick="event.stopPropagation()">Source ↗</a>' : '');
      li.title = 'Click to set this as the hazard and plan a route away';
      li.onclick = () => useEventAsHazard(e);
      list.appendChild(li);
      const m = L.marker([e.lat, e.lon], {icon: L.divIcon({className: '',
        html: '<div class="disaster-icon">' + icon + '</div>',
        iconSize: [24, 24], iconAnchor: [12, 12]})});
      m.bindPopup(icon + ' <b>' + esc(e.title) + '</b><br>' +
        esc(e.severity || '') + '<br>' + when + ' · ' + esc(e.source) +
        (e.distance_m != null ? '<br>' + fmtDist(e.distance_m) + ' from you' : '') +
        (e.url ? '<br><a href="' + esc(e.url) + '" target="_blank" rel="noopener">Source ↗</a>' : '') +
        '<br><button type="button" class="hazard-from-event">🧭 Route away / nearest safe places</button>');
      m.on('popupopen', ev => {
        const btn = ev.popup.getElement().querySelector('.hazard-from-event');
        if (btn) btn.onclick = () => useEventAsHazard(e);
      });
      disasterLayer.addLayer(m);
    });
    if (!$('disasters-toggle').checked) map.removeLayer(disasterLayer);
  } catch(e) {
    list.innerHTML = '<li>Live disaster feeds unavailable right now. ' +
      'For official warnings check IMD / local authorities.</li>';
  }
}
$('disasters-btn').onclick = () => { loadDisasters(); loadWeather(); };
$('disasters-toggle').addEventListener('change', () => {
  if ($('disasters-toggle').checked) disasterLayer.addTo(map);
  else map.removeLayer(disasterLayer);
});
loadDisasters(); loadWeather();
setInterval(() => { loadDisasters(); loadWeather(); }, 10 * 60 * 1000);
