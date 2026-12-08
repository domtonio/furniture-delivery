/* In-app maps and turn-by-turn directions.
   Maps: OpenStreetMap tiles via Leaflet. Address lookup: Nominatim. Routing: OSRM public server.
   All free, no keys. Exposes window.Nav = { overview(el, stops), open(dest, opts) }. */
(() => {
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {get(k,d){try{const v=localStorage.getItem(k);return v?JSON.parse(v):d}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};
const TILE = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · Routes by OSRM';

/* ---------- address lookup (cached, 1 request per second as Nominatim asks) ---------- */
const GC = store.get('fd.geo', {});
let gq = Promise.resolve();
function geocode(addr) {
  const k = addr.toLowerCase().replace(/\s+/g, ' ').trim();
  if (k in GC) return Promise.resolve(GC[k]);
  const p = gq.then(async () => {
    if (k in GC) return GC[k];
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=' + encodeURIComponent(addr));
    await new Promise(res => setTimeout(res, 1100));
    if (!r.ok) throw new Error('lookup');
    const j = await r.json();
    let v = j.length ? [+j[0].lat, +j[0].lon] : null;
    if (!v) v = await fuzzy(addr);
    if (v) { GC[k] = v; store.set('fd.geo', GC); }
    return v;
  });
  gq = p.catch(() => {});
  return p;
}

/* Backup lookup for small spelling differences (e.g. "Stoney" vs "Stony"): Photon search, keep the
   closest street name in the same city. Lands on the street, so it is flagged approximate. */
function lev(a, b) { const m = a.length, n = b.length, d = Array.from({length: m + 1}, (_, i) => [i]); for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1)); return d[m][n]; }
const norm = t => String(t || '').toLowerCase().replace(/\b(street|st|drive|dr|road|rd|avenue|ave|circle|cir|court|ct|lane|ln|boulevard|blvd|place|pl|way|parkway|pkwy|trail|trl)\b\.?/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
async function fuzzy(addr) {
  const parts = addr.split(',').map(x => x.trim()); const street = parts[0].replace(/^\d+[a-z]?\s+/i, ''); const city = (parts[1] || '').toLowerCase();
  if (!street) return null;
  try {
    const r = await fetch('https://photon.komoot.io/api/?limit=8&q=' + encodeURIComponent([street, ...parts.slice(1)].join(', '))); if (!r.ok) return null;
    const j = await r.json(); let best = null, bs = 0; const want = norm(street);
    for (const f of j.features || []) { const p = f.properties || {}; const nm = norm(p.street || p.name);
      if (!nm || (city && p.city && p.city.toLowerCase() !== city && !String(p.county || '').toLowerCase().includes(city))) continue;
      const sc = 1 - lev(want, nm) / Math.max(want.length, nm.length); if (sc > bs) { bs = sc; best = f; } }
    if (!best || bs < 0.8) return null;
    return [best.geometry.coordinates[1], best.geometry.coordinates[0], 1];
  } catch (e) { return null; }
}

/* ---------- routing ---------- */
async function getRoute(pts) {
  const c = pts.map(p => p[1].toFixed(6) + ',' + p[0].toFixed(6)).join(';');
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${c}?overview=full&geometries=geojson&steps=true`);
  if (!r.ok) throw new Error('route');
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes.length) throw new Error('route');
  return j.routes[0];
}

/* ---------- words ---------- */
const compass = b => ['north','northeast','east','southeast','south','southwest','west','northwest'][Math.round((b || 0) / 45) % 8];
const side = m => m.includes('left') ? 'left' : 'right';
function words(st) {
  const m = st.maneuver, t = m.type, mod = m.modifier || '';
  const road = st.name || st.ref || '', onto = road ? ' onto ' + road : '';
  switch (t) {
    case 'depart': return 'Head ' + compass(m.bearing_after) + (road ? ' on ' + road : '');
    case 'arrive': return 'Arrive at your stop' + (mod.includes('left') ? ', on the left' : mod.includes('right') ? ', on the right' : '');
    case 'roundabout': case 'rotary': return 'At the roundabout, take exit ' + (m.exit || 1) + onto;
    case 'exit roundabout': case 'exit rotary': return 'Exit the roundabout' + onto;
    case 'merge': return 'Merge ' + side(mod) + onto;
    case 'on ramp': return 'Take the ramp' + (mod ? ' on the ' + side(mod) : '') + onto;
    case 'off ramp': return 'Take the exit' + (mod ? ' on the ' + side(mod) : '') + onto;
    case 'fork': return 'Keep ' + side(mod) + ' at the fork' + onto;
    case 'end of road': return 'At the end of the road, turn ' + side(mod) + onto;
    case 'continue': case 'new name':
      if (mod === 'uturn') return 'Make a U-turn' + onto;
      if (/left|right/.test(mod) && !mod.startsWith('slight')) return 'Turn ' + mod + onto;
      if (/left|right/.test(mod)) return 'Bear ' + side(mod) + onto;
      return 'Continue' + (road ? ' on ' + road : '');
    default:
      if (mod === 'uturn') return 'Make a U-turn' + onto;
      if (mod === 'straight') return 'Continue straight' + onto;
      return 'Turn ' + (mod || 'ahead') + onto;
  }
}
const ARROW = {left:'↰', right:'↱', 'slight left':'↖', 'slight right':'↗', 'sharp left':'↰', 'sharp right':'↱', straight:'↑', uturn:'↶'};
const arrow = st => st.maneuver.type === 'arrive' ? '◉' : /roundabout|rotary/.test(st.maneuver.type) ? '⟳' : st.maneuver.type === 'depart' ? '↑' : (ARROW[st.maneuver.modifier] || '↑');
function dist(m) { const mi = m / 1609.34; if (mi < 0.1) { const ft = Math.max(50, Math.round(m * 3.28084 / 50) * 50); return ft + ' feet'; } return (mi < 10 ? mi.toFixed(1) : Math.round(mi)) + ' miles'; }
const distShort = m => dist(m).replace(' feet', ' ft').replace(' miles', ' mi');
const mins = s => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' hr ' + (m % 60) + ' min'; };

/* ---------- geometry ---------- */
const R = 6371000, rad = d => d * Math.PI / 180;
function hav(a, b) { const dLa = rad(b[0] - a[0]), dLo = rad(b[1] - a[1]); const x = Math.sin(dLa / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
function segDist(p, a, b) { // metres from p to segment ab (flat projection, fine at street scale)
  const k = Math.cos(rad(p[0])), ax = (a[1] - p[1]) * k, ay = a[0] - p[0], bx = (b[1] - p[1]) * k, by = b[0] - p[0];
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; let t = L ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx, y = ay + t * dy; return Math.sqrt(x * x + y * y) * 111320;
}

/* ---------- markers ---------- */
const pin = (label, cls = '') => L.divIcon({className: 'fd-pin ' + cls, html: `<span>${esc(label)}</span>`, iconSize: [30, 30], iconAnchor: [15, 15]});
const meIcon = () => L.divIcon({className: 'fd-me', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11]});

/* ---------- overview map on the main screen ---------- */
let ov = null, ovKey = '';
async function overview(el, msgEl, stops) {
  if (!window.L) { msgEl.textContent = 'The map could not load. Check your signal and reopen the app.'; return; }
  const key = JSON.stringify(stops);
  if (key === ovKey && ov) { setTimeout(() => ov.map.invalidateSize(), 50); return; }
  ovKey = key;
  if (!ov) { const map = L.map(el, {zoomControl: true, attributionControl: true}); L.tileLayer(TILE, {maxZoom: 19, attribution: ATTR}).addTo(map); map.setView([39.97, -86.13], 11); ov = {map, layer: L.layerGroup().addTo(map)}; }
  ov.layer.clearLayers();
  msgEl.textContent = 'Finding the stops on the map…';
  const pts = [], missed = [];
  for (const s of stops) {
    if (!s.addr) continue;
    try { let p = await geocode(s.addr); if (key !== ovKey) return; if (p) { p = [p[0], p[1]]; pts.push(p); L.marker(p, {icon: pin(s.n)}).bindPopup(esc(s.name)).addTo(ov.layer); } else missed.push(s.n); }
    catch (e) { missed.push(s.n); }
  }
  if (!pts.length) { msgEl.textContent = 'Could not find these addresses on the map.'; return; }
  ov.map.fitBounds(L.latLngBounds(pts).pad(0.2));
  if (pts.length > 1) {
    try { const r = await getRoute(pts); if (key !== ovKey) return;
      L.geoJSON(r.geometry, {style: {color: '#2f8fd6', weight: 5, opacity: .8}}).addTo(ov.layer);
      msgEl.textContent = `Whole run: about ${distShort(r.distance)} and ${mins(r.duration)} of driving` + (missed.length ? `. Could not place stop ${missed.join(', ')} on the map.` : '.');
    } catch (e) { msgEl.textContent = 'Stops are marked, but the driving route could not load right now.'; }
  } else msgEl.textContent = missed.length ? `Could not place stop ${missed.join(', ')} on the map.` : '';
}

/* ---------- directions screen ---------- */
const N = {}; // live state of the open directions screen
function ui() {
  if (N.el) return;
  const el = document.createElement('div');
  el.className = 'fd-nav'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Directions');
  el.innerHTML = `<div class="fd-top"><button class="fd-back" data-nv="close" aria-label="Close directions">‹ Back</button><div class="fd-to"><b id="fdTo"></b><span id="fdSum"></span></div></div>
  <div class="fd-next" id="fdNext"><span class="fd-ar" id="fdAr">…</span><div><div class="fd-in" id="fdIn"></div><div class="fd-tx" id="fdTx">Getting directions…</div></div></div>
  <div class="fd-map" id="fdMap"></div>
  <div class="fd-steps hide" id="fdSteps"></div>
  <div class="fd-bar"><button class="pri" data-nv="drive" id="fdDrive">Start driving</button><button data-nv="voice" id="fdVoice" aria-pressed="true">Voice on</button><button data-nv="steps" id="fdStepsBtn">All steps</button></div>
  <a class="fd-g" id="fdG" target="_blank" rel="noopener">Open in Google Maps instead</a>`;
  document.body.appendChild(el); N.el = el;
  N.map = L.map(el.querySelector('#fdMap'), {zoomControl: false}); L.tileLayer(TILE, {maxZoom: 19, attribution: ATTR}).addTo(N.map);
  N.layer = L.layerGroup().addTo(N.map);
  N.map.on('dragstart', () => { N.follow = false; });
  el.addEventListener('click', e => { const b = e.target.closest('[data-nv]'); if (!b) return; const a = b.dataset.nv;
    if (a === 'close') close();
    else if (a === 'drive') N.watch == null ? startDrive() : stopDrive();
    else if (a === 'voice') { N.voice = !N.voice; b.textContent = N.voice ? 'Voice on' : 'Voice off'; b.setAttribute('aria-pressed', N.voice); if (!N.voice) try { speechSynthesis.cancel(); } catch (x) {} }
    else if (a === 'steps') { const s = el.querySelector('#fdSteps'); s.classList.toggle('hide'); b.textContent = s.classList.contains('hide') ? 'All steps' : 'Hide steps'; }
    else if (a === 'recenter') { N.follow = true; if (N.pos) N.map.setView(N.pos, 17); }
  });
}
const set = (id, v) => { N.el.querySelector('#' + id).textContent = v; };
function here(timeout = 10000) { return new Promise((res, rej) => { if (!navigator.geolocation) return rej(new Error('nogeo')); navigator.geolocation.getCurrentPosition(p => res([p.coords.latitude, p.coords.longitude]), rej, {enableHighAccuracy: true, timeout, maximumAge: 30000}); }); }

async function open(dest, opts = {}) {
  if (!window.L) { if (opts.gmaps) location.href = opts.gmaps; return; }
  ui(); N.voice = N.voice ?? true; N.dest = dest; N.gmaps = opts.gmaps || '#'; N.route = null; N.follow = true;
  N.el.classList.add('open'); document.documentElement.classList.add('fd-lock');
  N.el.querySelector('#fdG').href = N.gmaps;
  set('fdTo', 'To ' + dest.name); set('fdSum', ''); set('fdIn', ''); set('fdAr', '…'); set('fdTx', 'Finding the address…');
  N.el.querySelector('#fdSteps').innerHTML = ''; N.layer.clearLayers(); setTimeout(() => N.map.invalidateSize(), 60);
  let to;
  try { to = await geocode(dest.addr); } catch (e) {}
  if (N.dest !== dest) return;
  if (!to) { set('fdTx', 'Could not find this address on the map. Use “Open in Google Maps instead” below.'); set('fdAr', '!'); return; }
  N.to = [to[0], to[1]]; N.approx = !!to[2]; L.marker(N.to, {icon: pin(dest.n || '★', 'dest')}).addTo(N.layer); N.map.setView(N.to, 15);
  set('fdTx', 'Finding where you are…');
  let from = null;
  try { from = await here(); } catch (e) {
    if (opts.fromAddr) { try { from = await geocode(opts.fromAddr); } catch (x) {} }
    if (!from) { set('fdTx', 'Turn on location for this site to get directions from where you are. The stop is marked on the map.'); set('fdAr', '!'); return; }
    set('fdSum', 'From the previous stop (location is off)');
  }
  if (N.dest !== dest) return;
  await plan(from);
}

async function plan(from) {
  set('fdTx', 'Getting directions…');
  let r; try { r = await getRoute([from, N.to]); } catch (e) { set('fdTx', 'Could not get directions right now. Check your signal, or use Google Maps below.'); set('fdAr', '!'); return; }
  N.route = r; N.steps = r.legs[0].steps; N.si = 0; N.said = {}; N.off = 0;
  N.flat = []; N.steps.forEach((st, i) => st.geometry.coordinates.forEach(c => N.flat.push({p: [c[1], c[0]], i})));
  if (N.line) N.layer.removeLayer(N.line);
  N.line = L.geoJSON(r.geometry, {style: {color: '#2f8fd6', weight: 6, opacity: .85}}).addTo(N.layer);
  if (!N.me) { N.me = L.marker(from, {icon: meIcon(), zIndexOffset: 1000}).addTo(N.map); } else N.me.setLatLng(from);
  if (N.watch == null) N.map.fitBounds(N.line.getBounds().pad(0.15));
  set('fdSum', `${distShort(r.distance)} · ${mins(r.duration)}` + (N.approx ? ' · takes you to the street, watch for the house number' : ''));
  N.el.querySelector('#fdSteps').innerHTML = '<ol>' + N.steps.map((st, i) => `<li data-i="${i}"><span class="fd-sa">${arrow(st)}</span><span>${esc(words(st))}</span><span class="fd-sd">${st.distance > 0 ? distShort(st.distance) : ''}</span></li>`).join('') + '</ol>';
  showStep(1, st => hav(from, st.maneuver.location.slice().reverse()));
}
function showStep(k, dfn) {
  const st = N.steps[Math.min(k, N.steps.length - 1)];
  set('fdAr', arrow(st)); set('fdTx', words(st)); set('fdIn', dfn ? 'In ' + dist(dfn(st)) : '');
  N.el.querySelectorAll('#fdSteps li').forEach(li => li.classList.toggle('now', +li.dataset.i === k));
}
function speak(t) { if (!N.voice || !window.speechSynthesis) return; try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'en-US'; u.rate = 1; speechSynthesis.speak(u); } catch (e) {} }

async function startDrive() {
  if (!navigator.geolocation) { set('fdTx', 'This phone does not share location with the app.'); return; }
  N.follow = true; set('fdDrive', 'Stop driving'); N.el.classList.add('driving');
  try { N.lock = await navigator.wakeLock?.request('screen'); } catch (e) {}
  speak('Starting directions to ' + N.dest.name);
  N.watch = navigator.geolocation.watchPosition(onPos, err => { set('fdIn', ''); set('fdTx', err.code === 1 ? 'Location is blocked for this site. Allow it in your browser settings.' : 'Waiting for GPS…'); }, {enableHighAccuracy: true, maximumAge: 2000, timeout: 20000});
}
function stopDrive() {
  if (N.watch != null) navigator.geolocation.clearWatch(N.watch); N.watch = null;
  try { N.lock && N.lock.release(); } catch (e) {} N.lock = null;
  try { speechSynthesis.cancel(); } catch (e) {}
  if (N.el) { set('fdDrive', 'Start driving'); N.el.classList.remove('driving'); }
}
let rerouting = false, lastReroute = 0;
async function onPos(p) {
  const pos = [p.coords.latitude, p.coords.longitude], acc = p.coords.accuracy || 50; N.pos = pos;
  if (N.me) N.me.setLatLng(pos);
  if (N.follow) N.map.setView(pos, Math.max(N.map.getZoom(), 16), {animate: true});
  if (!N.route || rerouting) return;
  // where are we on the route?
  let best = Infinity, bi = 0, f = N.flat;
  for (let j = 0; j < f.length - 1; j++) { const d = segDist(pos, f[j].p, f[j + 1].p); if (d < best) { best = d; bi = j; } }
  if (best > Math.max(60, acc * 1.5)) N.off++; else N.off = 0;
  if (N.off >= 3 && Date.now() - lastReroute > 15000) {
    rerouting = true; lastReroute = Date.now(); set('fdIn', ''); set('fdTx', 'Finding a new route…'); speak('Rerouting');
    try { await plan(pos); } finally { rerouting = false; } return;
  }
  const cur = f[bi].i, k = Math.min(cur + 1, N.steps.length - 1), st = N.steps[k];
  const toMan = hav(pos, [st.maneuver.location[1], st.maneuver.location[0]]);
  if (k !== N.si) { N.si = k; N.said = {}; }
  showStep(k, () => toMan);
  if (st.maneuver.type === 'arrive' && hav(pos, N.to) < 45) {
    set('fdIn', ''); set('fdTx', 'You have arrived at ' + N.dest.name); set('fdAr', '◉');
    if (!N.said.arr) { N.said.arr = 1; speak('You have arrived at ' + N.dest.name); setTimeout(stopDrive, 4000); }
    return;
  }
  if (!N.said.first) { N.said.first = 1; if (toMan > 400) speak((k === 1 && N.steps[0] ? words(N.steps[0]) + '. Then, in ' : 'In ') + dist(toMan) + ', ' + words(st)); }
  if (toMan < 320 && toMan > 120 && !N.said.near) { N.said.near = 1; N.said.first = 1; speak('In ' + dist(toMan) + ', ' + words(st)); }
  if (toMan <= 60 && !N.said.now) { N.said.now = 1; N.said.near = 1; N.said.first = 1; speak(words(st)); }
}
function close() { stopDrive(); N.dest = null; if (N.el) N.el.classList.remove('open'); document.documentElement.classList.remove('fd-lock'); }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && N.el && N.el.classList.contains('open')) close(); });
document.addEventListener('visibilitychange', async () => { if (document.visibilityState === 'visible' && N.watch != null && (!N.lock || N.lock.released)) { try { N.lock = await navigator.wakeLock?.request('screen'); } catch (e) {} } });

window.Nav = {overview, open, close};
})();
