const $ = id => document.getElementById(id);
if (typeof L === 'undefined') {
  document.getElementById('result').innerHTML =
    '<p class="err">Map library failed to load. Check your connection and reload. In an emergency call 112.</p>';
  throw new Error('Leaflet failed to load');
}
function safeUrl(u) {
  return (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) ? u.trim() : null;
}
function cleanPhone(v) {
  const phone = String(v ?? '').replace(/[^0-9+]/g, '');
  const digits = phone.replace(/\D/g, '');
  return (digits.length >= 5 && digits.length <= 15) ? phone : null;
}
function validLatLon(lat, lon) {
  return isFinite(lat) && isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}
async function fetchJson(url, opts = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {...opts, signal: ctrl.signal});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('Request failed (' + r.status + ')'));
    return d;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Request timed out. Check your connection and try again.');
    throw e;
  } finally { clearTimeout(timer); }
}
const map = L.map('map').setView([20.5937, 78.9629], 5);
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
  if (validLatLon(v.lat, v.lon)) {
    userMarker = userMarker || L.marker([v.lat, v.lon]).addTo(map).bindPopup('You');
    userMarker.setLatLng([v.lat, v.lon]);
  }
  if (validLatLon(v.hazard_lat, v.hazard_lon)) {
    hazardMarker = hazardMarker || L.marker([v.hazard_lat, v.hazard_lon]).addTo(map).bindPopup('Hazard');
    hazardMarker.setLatLng([v.hazard_lat, v.hazard_lon]);
    dangerCircle = dangerCircle || L.circle([v.hazard_lat, v.hazard_lon],
      {color: '#dc2626', fillColor: '#ef4444', fillOpacity: 0.25}).addTo(map);
    dangerCircle.setLatLng([v.hazard_lat, v.hazard_lon])
      .setRadius(isFinite(v.radius_m) ? Math.min(10000, Math.max(100, v.radius_m)) : 1000);
  }
}

function setMode(m) {
  mode = m;
  $('mode-user').classList.toggle('active', m === 'user');
  $('mode-hazard').classList.toggle('active', m === 'hazard');
  $('mode-user').setAttribute('aria-pressed', String(m === 'user'));
  $('mode-hazard').setAttribute('aria-pressed', String(m === 'hazard'));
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

let findSeq = 0;
$('find').onclick = async () => {
  const btn = $('find'), out = $('result'), v = vals();
  if (!validLatLon(v.lat, v.lon)) { out.innerHTML = '<p class="err">Set your location first (device location, map click, or coordinates).</p>'; return; }
  if (!validLatLon(v.hazard_lat, v.hazard_lon)) { out.innerHTML = '<p class="err">Set the hazard location first (map click in hazard mode, coordinates, or a live disaster event).</p>'; return; }
  const seq = ++findSeq;
  btn.disabled = true; out.innerHTML = '<p>Searching for a safe route…</p>';
  try {
    const d = await fetchJson('/api/safe-route', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(v)
    }, 180000);
    if (seq !== findSeq) return;
    if (!Array.isArray(d.coordinates) || !d.coordinates.length || !d.destination) throw new Error('Routing returned no route.');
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
      (d.warning ? `<p class="bad">${esc(d.warning)}</p>` : '');
  } catch (e) {
    if (seq === findSeq) out.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  } finally { if (seq === findSeq) btn.disabled = false; }
};

refreshMarkers();

const HAZARD_DEFAULTS = {women_safety:300, medical:200, accident:200, lost:200, wildfire:1000, flood:500, earthquake:300, chemical:800, storm:2000, generic:1000};
$('hazard_type').addEventListener('change', () => {
  const r = HAZARD_DEFAULTS[$('hazard_type').value];
  $('radius_m').value = r; $('radius_val').textContent = r + ' m';
  $('mode-hazard').textContent = $('hazard_type').selectedOptions[0].textContent.split(' ')[0] + ' Set hazard';
  refreshMarkers();
});
let serviceMarkers = [], routeSeq = 0;
async function routeToFacility(s) {
  const v = vals(), out = $('result');
  if (!validLatLon(v.lat, v.lon)) { out.innerHTML = '<p class="err">Set your location first.</p>'; return; }
  if (!validLatLon(+s.lat, +s.lon)) { out.innerHTML = '<p class="err">That facility has no valid location.</p>'; return; }
  const seq = ++routeSeq;
  const body = {lat: v.lat, lon: v.lon, dest_lat: +s.lat, dest_lon: +s.lon,
                radius_m: v.radius_m};
  if (validLatLon(v.hazard_lat, v.hazard_lon)) {
    body.hazard_lat = v.hazard_lat; body.hazard_lon = v.hazard_lon;
  }
  out.innerHTML = '<p>Routing to ' + esc(s.icon) + ' ' + esc(s.name) + '…</p>';
  try {
    const d = await fetchJson('/api/route-to-facility', {method:'POST',
      headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)}, 60000);
    if (seq !== routeSeq) return;
    if (!Array.isArray(d.coordinates) || !d.coordinates.length) throw new Error('Routing returned no route.');
    if (routeLine) routeLine.remove();
    if (destMarker) destMarker.remove();
    routeLine = L.polyline(d.coordinates, {color: d.safe ? '#22c55e' : '#f59e0b', weight:5}).addTo(map);
    destMarker = L.marker([s.lat, s.lon]).addTo(map)
      .bindPopup(esc(s.icon) + ' ' + esc(s.name)).openPopup();
    map.fitBounds(routeLine.getBounds(), {padding:[30,30]});
    const verdict = d.safe === null ? '🧭 Route (no hazard set — safety not checked)'
      : d.safe ? '✅ Safe route' : '⚠️ Route crosses danger zone';
    out.innerHTML = '<p class="' + (d.safe?'ok':'bad') + '">' + verdict + ' to ' +
      esc(s.icon) + ' ' + esc(s.name) + '</p>' +
      '<p>' + (d.distance_m/1000).toFixed(1) + ' km · ' + Math.round(d.duration_s/60) + ' min' +
      (d.min_distance_to_hazard_m != null
        ? ' · closest to hazard ' + d.min_distance_to_hazard_m + ' m' : '') + '</p>' +
      (d.warning ? '<p class="bad">' + esc(d.warning) + '</p>' : '');
  } catch(e) { if (seq === routeSeq) out.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
}
let servicesLoaded = false, servicesInFlight = false, lastServicesFetch = null;
async function loadServices() {
  if (servicesInFlight) return;
  const v = vals(), list = $('services');
  if (!validLatLon(v.lat, v.lon)) {
    list.innerHTML = '<li>Set your location first (device location or map click).</li>';
    return;
  }
  servicesInFlight = true;
  list.innerHTML = '<li>Searching OpenStreetMap…</li>';
  try {
    const d = await fetchJson('/api/emergency-services', {method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({lat:v.lat, lon:v.lon})}, 120000);
    if (!Array.isArray(d.services)) throw new Error('Unexpected response.');
    servicesLoaded = true;
    lastServicesFetch = {lat: v.lat, lon: v.lon, at: Date.now()};
    serviceMarkers.forEach(m => m.remove()); serviceMarkers = [];
    if (!d.services.length) { list.innerHTML = '<li>' + esc(d.message || 'None found.') + '</li>'; return; }
    list.innerHTML = '';
    d.services.filter(s => validLatLon(+s.lat, +s.lon)).forEach(s => {
      const phone = cleanPhone(s.phone);
      const li = document.createElement('li');
      li.tabIndex = 0; li.setAttribute('role', 'button');
      li.setAttribute('aria-label', 'Route to ' + s.name);
      li.innerHTML = esc(s.icon) + ' ' + esc(s.name) +
        ' <span class="dist">' + (s.distance_m/1000).toFixed(1) + ' km</span>' +
        (phone ? '<br><a href="tel:' + phone + '">📞 ' + esc(phone) + '</a>' : '');
      li.title = 'Click for a safety-checked route';
      li.onclick = () => routeToFacility(s);
      li.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); routeToFacility(s); } };
      const tel = li.querySelector('a');
      if (tel) tel.onclick = e => e.stopPropagation();
      list.appendChild(li);
      const m = L.marker([s.lat, s.lon]).addTo(map)
        .bindPopup(esc(s.icon) + ' ' + esc(s.name) + '<br>' + (s.distance_m/1000).toFixed(1) + ' km');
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
  return validLatLon(v.lat, v.lon)
    ? 'https://www.google.com/maps?q=' + v.lat + ',' + v.lon
    : 'https://www.google.com/maps';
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
  if (tracking && lastLivePos && Date.now() - lastLivePos.at < 60000) {
    // Live coordinates are already in the lat/lon inputs — share/route from them.
    refreshMarkers(); refreshShareLinks(); loadServices();
  } else if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(p => {
      $('lat').value = p.coords.latitude.toFixed(6);
      $('lon').value = p.coords.longitude.toFixed(6);
      map.setView([p.coords.latitude, p.coords.longitude], 14);
      refreshMarkers(); refreshShareLinks(); $('services-btn').click();
    }, err => {
      $('result').innerHTML = '<p class="err">' + esc(geoErrorMsg(err)) +
        ' Nearest services need your location — set it on the map.</p>';
      if (validLatLon(vals().lat, vals().lon)) loadServices();
    }, {enableHighAccuracy: true, timeout: 15000, maximumAge: 0});
  } else if (validLatLon(vals().lat, vals().lon)) { loadServices(); }
};
$('share-loc').onclick = async () => {
  refreshShareLinks();
  if (navigator.share) {
    try { await navigator.share({title: 'My location — I need help', text: sosText(), url: locationLink()}); } catch(e) {}
  } else if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(sosText());
      $('result').innerHTML = '<p class="ok">Location link copied — paste it anywhere.</p>';
    } catch(e) {
      $('result').innerHTML = '<p class="err">Copy failed. Your location link: ' +
        esc(locationLink()) + '</p>';
    }
  }
};
function loadContacts() {
  try {
    const raw = JSON.parse(localStorage.getItem('evacify_contacts') || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(c => c && typeof c.name === 'string' && cleanPhone(c.phone))
              .map(c => ({name: c.name.slice(0, 80), phone: cleanPhone(c.phone)}))
              .slice(0, 50);
  } catch(e) { return []; }
}
function saveContacts(cs) {
  try { localStorage.setItem('evacify_contacts', JSON.stringify(cs)); return true; }
  catch(e) {
    $('result').innerHTML = '<p class="err">Could not save contact (browser storage unavailable or full).</p>';
    return false;
  }
}
function renderContacts() {
  const list = $('contacts'); list.innerHTML = '';
  loadContacts().forEach((c, i) => {
    const li = document.createElement('li');
    li.innerHTML = '👤 ' + esc(c.name) +
      ' <a href="tel:' + c.phone + '">📞 Call</a>' +
      ' <a href="sms:' + c.phone + '?&body=' + encodeURIComponent(sosText()) + '">💬 SMS location</a>' +
      ' <button type="button" class="del-contact" aria-label="Delete ' + esc(c.name) + '">✕</button>';
    li.querySelector('.del-contact').onclick = () => {
      const cs = loadContacts(); cs.splice(i, 1);
      if (saveContacts(cs)) renderContacts();
    };
    list.appendChild(li);
  });
}
$('contact-add').onclick = () => {
  const name = $('contact-name').value.trim().slice(0, 80);
  const phone = cleanPhone($('contact-phone').value);
  if (!name || !phone) {
    $('result').innerHTML = '<p class="err">Enter a name and a valid phone number (digits, optional +country code).</p>';
    return;
  }
  const cs = loadContacts();
  if (cs.length >= 50) { $('result').innerHTML = '<p class="err">Contact limit (50) reached.</p>'; return; }
  cs.push({name, phone});
  if (!saveContacts(cs)) return;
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
  refreshMarkers(); refreshShareLinks();
  if (!onLivePosition._cAt || Date.now() - onLivePosition._cAt > 15000) {
    onLivePosition._cAt = Date.now(); renderContacts();
  }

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
  if (m == null || !isFinite(m) || m < 0) return '';
  return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
}
function useEventAsHazard(e) {
  if (!validLatLon(+e.lat, +e.lon)) return;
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
let weatherSeq = 0;
async function loadWeather() {
  const v = vals(), seq = ++weatherSeq;
  if (!validLatLon(v.lat, v.lon)) {
    $('weather').textContent = '🌦️ Set your location to see local weather.';
    return;
  }
  try {
    const d = await fetchJson('/api/weather?lat=' + v.lat + '&lon=' + v.lon, {}, 30000);
    if (seq !== weatherSeq) return;
    if (!d.weather) { $('weather').textContent = '🌦️ ' + (d.message || 'Weather unavailable.'); return; }
    const w = d.weather, n = (x, u) => isFinite(x) ? esc(x) + u : '—';
    $('weather').innerHTML = '🌦️ <b>' + esc(w.label) + '</b> · ' + n(w.temperature_c, '°C') +
      ' · 💧 ' + n(w.humidity_pct, '% humidity') + ' · 🌧️ ' + n(w.precipitation_mm, ' mm') +
      '<br>💨 Wind ' + n(w.wind_kmh, ' km/h') + ' (gusts ' + n(w.wind_gusts_kmh, ' km/h') + ')' +
      ' <span class="hint">— Open-Meteo, ' + esc(w.time || '') + '</span>';
  } catch(e) { if (seq === weatherSeq) $('weather').textContent = '🌦️ Weather unavailable right now.'; }
}
let disasterSeq = 0;
async function loadDisasters() {
  const v = vals(), list = $('disasters'), seq = ++disasterSeq;
  const hasLoc = validLatLon(v.lat, v.lon);
  list.innerHTML = '<li>Loading live events from USGS, NASA EONET &amp; GDACS…</li>';
  try {
    const url = '/api/disasters' + (hasLoc ? '?lat=' + v.lat + '&lon=' + v.lon : '');
    const d = await fetchJson(url, {}, 90000);
    if (seq !== disasterSeq) return;
    disasterEvents = (Array.isArray(d.events) ? d.events : [])
      .filter(e => e && validLatLon(+e.lat, +e.lon));
    const src = Object.entries(d.sources || {})
      .map(([k, s]) => k + (s.ok ? ' ✓ ' + s.count : ' ✗')).join(' · ');
    const upd = new Date(d.updated_at);
    $('disasters-updated').textContent = 'Updated ' +
      (isNaN(upd) ? 'just now' : upd.toLocaleString()) + ' · ' + src +
      (hasLoc ? ' · nearest first' : ' · most recent first');
    disasterLayer.clearLayers();
    if (!disasterEvents.length) {
      list.innerHTML = '<li>' + esc(d.message || 'No live events right now.') + '</li>';
      return;
    }
    list.innerHTML = '';
    disasterEvents.forEach((e, idx) => {
      const icon = DISASTER_ICONS[e.type] || '⚠️';
      const t = e.time ? new Date(e.time) : null;
      const when = (t && !isNaN(t)) ? t.toLocaleString() : '';
      const url = safeUrl(e.url);
      if (idx < 30) {
        const li = document.createElement('li');
        li.tabIndex = 0; li.setAttribute('role', 'button');
        li.setAttribute('aria-label', 'Set hazard from event: ' + e.title);
        li.innerHTML = icon + ' <b>' + esc(e.title) + '</b>' +
          (e.distance_m != null ? '<span class="dist">' + fmtDist(e.distance_m) + '</span>' : '') +
          '<br><span class="meta">' + esc(e.severity || '') +
          (e.severity && when ? ' · ' : '') + esc(when) + ' · ' + esc(e.source) + '</span>' +
          (url ? '<br><a href="' + esc(url) + '" target="_blank" rel="noopener">Source ↗</a>' : '');
        li.title = 'Click to set this as the hazard and plan a route away';
        li.onclick = () => useEventAsHazard(e);
        li.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); useEventAsHazard(e); } };
        const a = li.querySelector('a');
        if (a) a.onclick = ev => ev.stopPropagation();
        list.appendChild(li);
      }
      const m = L.marker([e.lat, e.lon], {icon: L.divIcon({className: '',
        html: '<div class="disaster-icon">' + icon + '</div>',
        iconSize: [24, 24], iconAnchor: [12, 12]})});
      m.bindPopup(icon + ' <b>' + esc(e.title) + '</b><br>' +
        esc(e.severity || '') + '<br>' + esc(when) + ' · ' + esc(e.source) +
        (e.distance_m != null ? '<br>' + fmtDist(e.distance_m) + ' from you' : '') +
        (url ? '<br><a href="' + esc(url) + '" target="_blank" rel="noopener">Source ↗</a>' : '') +
        '<br><button type="button" class="hazard-from-event">🧭 Route away / nearest safe places</button>');
      m.on('popupopen', ev => {
        const btn = ev.popup.getElement().querySelector('.hazard-from-event');
        if (btn) btn.onclick = () => useEventAsHazard(e);
      });
      disasterLayer.addLayer(m);
    });
    if (!$('disasters-toggle').checked) map.removeLayer(disasterLayer);
  } catch(e) {
    if (seq !== disasterSeq) return;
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
setInterval(() => { if (!document.hidden) { loadDisasters(); loadWeather(); } }, 10 * 60 * 1000);
