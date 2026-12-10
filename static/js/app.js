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

$('locate').onclick = () => {
  if (!navigator.geolocation) { $('result').innerHTML = '<p class="err">Geolocation not supported.</p>'; return; }
  navigator.geolocation.getCurrentPosition(p => {
    $('lat').value = p.coords.latitude.toFixed(6);
    $('lon').value = p.coords.longitude.toFixed(6);
    map.setView([p.coords.latitude, p.coords.longitude], 13);
    refreshMarkers();
  }, () => { $('result').innerHTML = '<p class="err">Could not get device location.</p>'; });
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
$('services-btn').onclick = async () => {
  const v = vals(), list = $('services');
  list.innerHTML = '<li>Searching OpenStreetMap…</li>';
  try {
    const r = await fetch('/api/emergency-services', {method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({lat:v.lat, lon:v.lon})});
    const d = await r.json();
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
};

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
  if (navigator.geolocation) {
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
