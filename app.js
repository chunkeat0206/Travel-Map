const CATS = [
  { id: 'food', icon: '🍜', color: '#ff7a45', dense: true, rules: [['amenity', 'restaurant']] },
  { id: 'street', icon: '🍢', color: '#ffa94d', dense: true, rules: [['amenity', 'fast_food|food_court']] },
  { id: 'cafe', icon: '☕', color: '#c98b5e', dense: true, rules: [['amenity', 'cafe']] },
  { id: 'dessert', icon: '🍰', color: '#f7a8b8', dense: true, rules: [['shop', 'bakery|pastry|confectionery|chocolate'], ['amenity', 'ice_cream']] },
  { id: 'bar', icon: '🍸', color: '#d16bff', dense: true, rules: [['amenity', 'bar|pub|nightclub|biergarten']] },
  { id: 'attraction', icon: '📸', color: '#ffc93c', rules: [['tourism', 'attraction']] },
  { id: 'fun', icon: '🎢', color: '#ff5d8f', rules: [['tourism', 'theme_park|zoo|aquarium'], ['leisure', 'water_park|amusement_arcade']] },
  { id: 'museum', icon: '🏛️', color: '#4ea8ff', rules: [['tourism', 'museum|gallery']] },
  { id: 'temple', icon: '⛩️', color: '#ff6b81', dense: true, rules: [['amenity', 'place_of_worship']] },
  { id: 'heritage', icon: '🏰', color: '#b08968', rules: [['historic', 'castle|monument|ruins|archaeological_site|fort|palace|city_gate']] },
  { id: 'view', icon: '🔭', color: '#2ed3e6', rules: [['tourism', 'viewpoint']] },
  { id: 'nature', icon: '🌳', color: '#3ddc97', rules: [['leisure', 'park|nature_reserve|garden'], ['waterway', 'waterfall'], ['boundary', 'national_park']] },
  { id: 'beach', icon: '🏖️', color: '#ffd166', rules: [['natural', 'beach']] },
  { id: 'shop', icon: '🛍️', color: '#ff8fc7', dense: true, rules: [['shop', 'mall|department_store']] },
  { id: 'market', icon: '🧺', color: '#e09f3e', dense: true, rules: [['amenity', 'marketplace']] },
  { id: 'stay', icon: '🛏️', color: '#9d8df1', dense: true, rules: [['tourism', 'hotel|hostel|guest_house|motel|apartment|chalet']] },
  { id: 'spa', icon: '♨️', color: '#5ec4b6', dense: true, rules: [['amenity', 'public_bath|spa'], ['leisure', 'spa|sauna'], ['natural', 'hot_spring']] },
  { id: 'show', icon: '🎭', color: '#a78bfa', dense: true, rules: [['amenity', 'cinema|theatre|arts_centre']] },
  { id: 'transport', icon: '🚉', color: '#94a3b8', rules: [['railway', 'station'], ['aeroway', 'aerodrome'], ['amenity', 'bus_station|ferry_terminal']] },
  // catch-all for pins whose type is unknown; not a Discover category
  { id: 'other', icon: '📍', color: '#8a94b3', rules: [] },
];
const CAT = Object.fromEntries(CATS.map(c => [c.id, c]));
CATS.forEach(c => {
  Object.defineProperty(c, 'label', { get: () => tr('cat.' + c.id) });
  c.match = tags => c.rules.some(([k, v]) => new RegExp(`^(${v})$`).test(tags[k] || ''));
});

// Category of a real map object from its OpenStreetMap tags. A place can carry several tags
// (a temple that is also an "attraction"), so the more specific categories are tried first.
const SORT_ORDER = ['stay', 'temple', 'museum', 'fun', 'spa', 'heritage', 'beach', 'view', 'market', 'dessert', 'cafe', 'bar', 'street', 'food', 'show', 'transport', 'nature', 'shop', 'attraction'];
const SORT_EXTRA = [
  ['stay', 'tourism', 'resort|camp_site|caravan_site'], ['stay', 'building', 'hotel'],
  ['heritage', 'historic', '.+'], ['shop', 'shop', '.+'], ['transport', 'railway', 'halt|tram_stop'],
];
function classify(tags) {
  const id = SORT_ORDER.find(k => CAT[k].match(tags));
  if (id) return id;
  const extra = SORT_EXTRA.find(([, k, v]) => new RegExp(`^(${v})$`).test(tags[k] || ''));
  return extra ? extra[0] : null;
}

const LIMIT = 150;
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let pins = store.get('tm.pins', []);
const active = new Set();
const found = {};
const pinMarkers = {};
let scanning = 0;
const queued = new Set();
let queueTimer;
let placing = false;
let regionLayer = null;

// ---------- map ----------
const view = store.get('tm.view', { c: [20, 60], z: 3 });
const map = L.map('map', { zoomControl: false, worldCopyJump: true, maxZoom: 19 }).setView(view.c, view.z);
L.control.zoom({ position: 'bottomright' }).addTo(map);
let theme = store.get('tm.theme', 'night');
const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
document.body.classList.toggle('day', theme === 'day');

// The picture tiles above always label places in the local language. When the browser can draw
// vector maps, swap to one whose labels follow the chosen language; otherwise the tiles stay.
const LABEL_KEYS = {
  en: ['name_en', 'name:en', 'name:latin'],
  zh: ['name:zh', 'name_zh', 'name:zh-Hans', 'name:nonlatin'],
  ms: ['name:ms', 'name_ms', 'name_en', 'name:en', 'name:latin'],
};
(async () => {
  try {
    if (!window.maplibregl || !L.maplibreGL) return;
    const style = await (await fetch('https://tiles.openfreemap.org/styles/liberty')).json();
    const label = ['coalesce', ...LABEL_KEYS[lang].map(k => ['get', k]), ['get', 'name']];
    for (const layer of style.layers) {
      const field = layer.layout?.['text-field'];
      // leave road numbers and similar non-name labels alone
      if (layer.type === 'symbol' && field && JSON.stringify(field).includes('name')) layer.layout['text-field'] = label;
    }
    const gl = L.maplibreGL({
      style,
      attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    gl.getMaplibreMap().once('idle', () => map.removeLayer(tiles));
  } catch {}
})();

CATS.forEach(c => { found[c.id] = L.layerGroup().addTo(map); });
const pinLayer = L.layerGroup().addTo(map);

function updateHud() {
  const c = map.getCenter();
  $('#hud').textContent = `ZOOM ${Math.round(map.getZoom())} · ${c.lat.toFixed(3)}, ${c.lng.toFixed(3)}`;
}
map.on('move', updateHud);
map.on('moveend', () => {
  const c = map.getCenter();
  store.set('tm.view', { c: [c.lat, c.lng], z: map.getZoom() });
  $('#rescanBtn').classList.toggle('nudge', active.size > 0);
});
updateHud();

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

const gmapsPlace = (lat, lon, name) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name ? `${name} @${lat},${lon}` : `${lat},${lon}`)}`;
const gmapsNav = (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;

// ---------- discover ----------
function renderChips() {
  $('#chips').innerHTML = CATS.filter(c => c.rules.length).map(c => `
    <button class="chip ${active.has(c.id) ? 'on' : ''}" data-id="${c.id}" style="--c:${c.color}">
      <span class="dot">${c.icon}</span>${c.label}
      <span class="n">${active.has(c.id) ? found[c.id].getLayers().length : ''}</span>
    </button>`).join('');
}
$('#chips').addEventListener('click', e => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const id = chip.dataset.id;
  if (active.has(id)) {
    active.delete(id);
    found[id].clearLayers();
    renderChips();
  } else {
    active.add(id);
    renderChips();
    // batch quick successive taps into one request
    queued.add(id);
    clearTimeout(queueTimer);
    queueTimer = setTimeout(() => { const ids = [...queued].filter(q => active.has(q)); queued.clear(); scan(ids); }, 500);
  }
});
$('#rescanBtn').addEventListener('click', () => {
  if (!active.size) return toast(tr('toast.pickCat'));
  scan([...active]);
});
$('#clearBtn').addEventListener('click', () => {
  active.clear();
  CATS.forEach(c => found[c.id].clearLayers());
  $('#rescanBtn').classList.remove('nudge');
  renderChips();
});

// Public Overpass servers are often overloaded, so ask all mirrors at once and take the first good answer
async function overpass(query) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30000);
  try {
    return await Promise.any(OVERPASS.map(async url => {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: ctl.signal });
      if (!res.ok) throw new Error(res.status);
      return res.json();
    }));
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
}

async function scan(ids) {
  const z = map.getZoom();
  if (z < 5) return toast(tr('toast.zoomCountry'));
  const b = map.getBounds();
  const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(n => n.toFixed(4)).join(',');
  const used = [];
  const parts = [];
  for (const id of ids) {
    const c = CAT[id];
    if (c.dense && z < 7) { toast(tr('toast.zoomCloser', { cat: c.label })); continue; }
    // Wide views only ask for well-known places, otherwise the query is too heavy and the map too crowded
    const notable = z < (c.dense ? 11 : 8) ? '["wikidata"]' : '';
    const body = c.rules.map(([k, v]) => `nwr["${k}"~"^(${v})$"]["name"]${notable}(${bbox});`).join('');
    parts.push(`(${body});out tags center ${LIMIT};`);
    used.push(id);
  }
  if (!used.length) return;

  scanning++;
  $('#radar').classList.add('on');
  $('#rescanBtn').classList.remove('nudge');
  try {
    const data = await overpass(`[out:json][timeout:25];${parts.join('')}`);
    used.forEach(id => found[id].clearLayers());
    const seen = new Set();
    let n = 0;
    for (const el of data.elements || []) {
      const key = el.type + el.id;
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      if (seen.has(key) || lat == null || !el.tags) continue;
      seen.add(key);
      const id = used.find(u => active.has(u) && CAT[u].match(el.tags));
      if (!id) continue;
      addBlip(CAT[id], el.tags, lat, lon, n++);
    }
    renderChips();
    toast(n ? tr('toast.revealed', { n }) : tr('toast.nothing'));
  } catch {
    toast(tr('toast.scanFail'));
  } finally {
    if (--scanning === 0) $('#radar').classList.remove('on');
  }
}

function addBlip(c, tags, lat, lon, i) {
  const name = localName(tags);
  const icon = L.divIcon({
    className: '', iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -12],
    html: `<div class="blip" style="--c:${c.color};animation-delay:${Math.min(i * 6, 900)}ms">${c.icon}</div>`,
  });
  const m = L.marker([lat, lon], { icon, title: name }).addTo(found[c.id]);
  m.bindPopup(() => {
    const el = document.createElement('div');
    el.className = 'pop';
    el.style.setProperty('--c', c.color);
    const stars = parseFloat(tags.stars);
    const phone = tags.phone || tags['contact:phone'];
    const extra = [
      tags.cuisine && `${tr('pop.cuisine')}: ${tags.cuisine.replace(/[;_]/g, m => m === ';' ? ', ' : ' ')}`,
      `🕒 ${tr('pop.hours')}: ${tags.opening_hours ? fmtHours(tags.opening_hours) : tr('pop.noHours')}`,
      stars > 0 && stars <= 7 && `${tr('pop.stars')}: ${'★'.repeat(Math.round(stars))}`,
      phone && `${tr('pop.phone')}: ${phone}`,
    ].filter(Boolean).map(esc).join('<br>');
    const site = /^https?:\/\//.test(tags.website || '') ? `<a href="${esc(tags.website)}" target="_blank" rel="noopener">${tr('pop.website')}</a>` : '';
    el.innerHTML = `
      <h3>${esc(name)}</h3><span class="tag">${c.icon} ${c.label}</span>
      ${extra ? `<p>${extra}</p>` : ''}
      <div class="actions">
        <button class="main" data-save>${tr('pop.save')}</button>
        <button data-nav>${tr('pop.navigate')}</button>
        <a href="${gmapsPlace(lat, lon, name)}" target="_blank" rel="noopener" title="${tr('pop.reviews.title')}">${tr('pop.reviews')}</a>
        ${site}
      </div>`;
    el.querySelector('[data-nav]').onclick = () => navigateTo({ lat, lon, name });
    el.querySelector('[data-save]').onclick = () => {
      addPin({ name, cat: c.id, lat, lon, note: '', ...(tags.opening_hours && { hours: tags.opening_hours }) });
      map.closePopup();
      toast(tr('toast.saved', { name }));
    };
    return el;
  });
}

// ---------- my pins ----------
function savePins() { store.set('tm.pins', pins); }

function addPin(p) {
  const pin = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), visited: false, ...p };
  pins.push(pin);
  savePins();
  drawPin(pin);
  renderPinList();
  return pin;
}

function drawPin(pin) {
  pinMarkers[pin.id]?.remove();
  const c = CAT[pin.cat] || CAT.other;
  const icon = L.divIcon({
    className: '', iconSize: [34, 34], iconAnchor: [17, 41], popupAnchor: [0, -40],
    html: `<div class="mypin ${pin.visited ? 'visited' : ''}" style="--c:${c.color}"><div class="shape"></div><div class="ico">${c.icon}</div></div>`,
  });
  const m = L.marker([pin.lat, pin.lon], { icon, title: pin.name, zIndexOffset: 1000 }).addTo(pinLayer);
  m.bindPopup(() => {
    const el = document.createElement('div');
    el.className = 'pop';
    el.style.setProperty('--c', c.color);
    el.innerHTML = `
      <h3>${esc(pin.name)}</h3><span class="tag">${c.icon} ${c.label}</span>
      ${pin.note ? `<p>${esc(pin.note)}</p>` : ''}
      ${pin.hours ? `<p>🕒 ${esc(fmtHours(pin.hours))}</p>` : ''}
      <div class="actions">
        <button class="main" data-nav>${tr('pop.navigate')}</button>
        <a href="${gmapsPlace(pin.lat, pin.lon, pin.name)}" target="_blank" rel="noopener">Google Maps</a>
        <button data-visit>${tr(pin.visited ? 'pop.notVisited' : 'pop.visited')}</button>
        <button data-del>${tr('pop.remove')}</button>
        <button data-itin>${tr('pop.addItin')}</button>
        ${pin.hours ? '' : `<button data-hours>${tr('pop.getHours')}</button>`}
      </div>
      <select data-cat title="${tr('pop.changeCat')}">${CATS.map(k => `<option value="${k.id}" ${k.id === c.id ? 'selected' : ''}>${k.icon} ${k.label}</option>`).join('')}</select>`;
    el.querySelector('[data-cat]').onchange = e => {
      pin.cat = e.target.value;
      pin.manual = true;
      savePins();
      drawPin(pin);
      renderPinList();
      pinMarkers[pin.id].openPopup();
    };
    el.querySelector('[data-nav]').onclick = () => navigateTo({ lat: pin.lat, lon: pin.lon, name: pin.name });
    el.querySelector('[data-visit]').onclick = () => { toggleVisited(pin.id); map.closePopup(); };
    el.querySelector('[data-del]').onclick = () => removePin(pin.id);
    el.querySelector('[data-itin]').onclick = () => addStop(pin.id);
    el.querySelector('[data-hours]')?.addEventListener('click', () => lookupHours(pin));
    return el;
  });
  pinMarkers[pin.id] = m;
}

function toggleVisited(id) {
  const pin = pins.find(p => p.id === id);
  if (!pin) return;
  pin.visited = !pin.visited;
  savePins();
  drawPin(pin);
  renderPinList();
}

function removePin(id) {
  pins = pins.filter(p => p.id !== id);
  savePins();
  pinMarkers[id]?.remove();
  delete pinMarkers[id];
  window.dropFromTrips?.(id);
  renderPinList();
}

function renderPinList() {
  drawPinList();
  window.renderItin?.();
}

// The pin list follows the place you searched, so one trip's pins are not buried under every other trip's
let placeFilter = store.get('tm.place', null);
let showAllPins = false;

function ringHas(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function geoHas(geo, x, y) {
  const polys = geo.type === 'Polygon' ? [geo.coordinates] : geo.coordinates;
  return polys.some(poly => ringHas(poly[0], x, y) && !poly.slice(1).some(hole => ringHas(hole, x, y)));
}
function inPlace(p) {
  const f = placeFilter;
  if (!f) return true;
  const [s, n, w, e] = f.box;
  if (!f.geo) return p.lat >= s && p.lat <= n && p.lon >= w && p.lon <= e;
  // the outline is simplified, so also accept pins within ~1.5 km of it (harbours, coasts, borders)
  const near = 0.015;
  return [[0, 0], [near, 0], [-near, 0], [0, near], [0, -near]].some(([dx, dy]) => geoHas(f.geo, p.lon + dx, p.lat + dy));
}

function setPlaceFilter(p) {
  placeFilter = p && {
    name: p.display_name.split(', ')[0],
    box: p.boundingbox.map(Number),
    geo: /Polygon/.test(p.geojson?.type || '') ? p.geojson : null,
  };
  showAllPins = !p;
  // the outline can be large, so only the name and rough box are remembered between visits
  store.set('tm.place', placeFilter && { name: placeFilter.name, box: placeFilter.box });
  renderPinList();
}

function drawPinList() {
  const filtering = placeFilter && !showAllPins;
  const shown = filtering ? pins.filter(inPlace) : pins;
  $('#pinCount').textContent = shown.length ? tr('pins.count', { a: shown.filter(p => p.visited).length, b: shown.length }) : '';
  if (!pins.length) {
    $('#pinList').innerHTML = `<div class="empty">${tr('pins.empty')}</div>`;
    return;
  }
  const showAll = `<button class="link" data-showall>${tr('pins.showAll', { n: pins.length })}</button>`;
  if (!placeFilter && !showAllPins) {
    $('#pinList').innerHTML = `<div class="empty">${tr('pins.searchHint')}<br>${showAll}</div>`;
    return;
  }
  const head = filtering
    ? `<div class="placefilter">📍 <b>${esc(placeFilter.name)}</b>${shown.length < pins.length ? showAll : ''}</div>`
    : placeFilter ? `<div class="placefilter"><button class="link" data-onlyplace>📍 ${tr('pins.onlyIn', { place: esc(placeFilter.name) })}</button></div>` : '';
  if (!shown.length) {
    $('#pinList').innerHTML = head + `<div class="empty">${tr('pins.noneIn', { place: esc(placeFilter.name) })}</div>`;
    return;
  }
  $('#pinList').innerHTML = head + CATS.filter(c => shown.some(p => p.cat === c.id)).map(c => `
    <div class="group-title" style="--c:${c.color}">${c.icon} ${c.label}</div>
    ${shown.filter(p => p.cat === c.id).map(p => `
      <div class="pin-item ${p.visited ? 'visited' : ''}" data-id="${p.id}" style="--c:${c.color}">
        <div class="txt"><b>${esc(p.name)}</b>${p.note ? `<small>${esc(p.note)}</small>` : ''}</div>
        <button data-act="visit" title="${tr('pins.toggle')}">✓</button>
        <button data-act="del" title="${tr('pins.remove')}">✕</button>
      </div>`).join('')}`).join('');
}
$('#pinList').addEventListener('click', e => {
  if (e.target.closest('[data-showall]')) { showAllPins = true; drawPinList(); }
  else if (e.target.closest('[data-onlyplace]')) { showAllPins = false; drawPinList(); }
});
$('#pinList').addEventListener('click', e => {
  const item = e.target.closest('.pin-item');
  if (!item) return;
  const id = item.dataset.id;
  const act = e.target.dataset.act;
  if (act === 'visit') return toggleVisited(id);
  if (act === 'del') return removePin(id);
  const pin = pins.find(p => p.id === id);
  map.flyTo([pin.lat, pin.lon], Math.max(map.getZoom(), 15), { duration: 1.2 });
  map.once('moveend', () => pinMarkers[id]?.openPopup());
});

function openPinForm(latlng) {
  const el = document.createElement('form');
  el.className = 'pop';
  el.innerHTML = `
    <h3>${tr('form.new')}</h3>
    <input name="name" placeholder="${tr('form.name')}" required maxlength="80">
    <select name="cat">${CATS.map(c => `<option value="${c.id}">${c.icon} ${c.label}</option>`).join('')}</select>
    <input name="note" placeholder="${tr('form.note')}" maxlength="140">
    <div class="actions"><button class="main" type="submit">${tr('pop.save')}</button></div>`;
  el.onsubmit = e => {
    e.preventDefault();
    const f = new FormData(el);
    addPin({ name: f.get('name').trim(), cat: f.get('cat'), note: f.get('note').trim(), lat: latlng.lat, lon: latlng.lng, manual: true });
    map.closePopup();
  };
  L.popup().setLatLng(latlng).setContent(el).openOn(map);
  setTimeout(() => el.querySelector('input').focus(), 50);
}

function setPlacing(on) {
  placing = on;
  document.body.classList.toggle('placing', on);
  $('#addPinBtn').classList.toggle('armed', on);
  $('#addPinBtn').textContent = tr(on ? 'drop.armed' : 'drop');
}
$('#addPinBtn').addEventListener('click', () => setPlacing(!placing));
map.on('click', e => {
  if (!placing) return;
  setPlacing(false);
  openPinForm(e.latlng);
});
map.on('contextmenu', e => openPinForm(e.latlng));

$('#exportBtn').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(pins, null, 2)], { type: 'application/json' }));
  a.download = 'travel-pins.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#importBtn').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    if (window.importTripText?.(text)) return;
    const { items, skipped } = await parseImport(file.name, text);
    const fresh = items.filter(it => !pins.some(p => p.name === it.name && Math.abs(p.lat - it.lat) < 0.0005 && Math.abs(p.lon - it.lon) < 0.0005));
    const added = [];
    for (const it of fresh) {
      const pin = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), visited: false, note: '', ...it };
      pins.push(pin);
      drawPin(pin);
      added.push(pin);
    }
    savePins();
    renderPinList();
    if (fresh.length) map.flyToBounds(L.latLngBounds(fresh.map(p => [p.lat, p.lon])), { padding: [60, 60], maxZoom: 15, duration: 1.5 });
    const dupes = items.length - fresh.length;
    toast(tr('toast.imported', { n: fresh.length }) + (dupes ? ' · ' + tr('toast.dupes', { n: dupes }) : '') + (skipped ? ' · ' + tr('toast.noloc', { n: skipped }) : ''));
    // name-based guesses are rough, so check the new pins against real map data
    if (added.length) setTimeout(() => window.autoSortPins?.(added), 2500);
  } catch { toast(tr('toast.badFile')); }
});

// First guess from the name alone, used until the pin is checked against real map data
const GUESS = [
  ['stay', /hotel|hostel|resort|\binn\b|villa|homestay|ryokan|guest ?house|suites?\b|lodge|apartment|capsule|酒店|旅館|旅馆|宾馆|民宿|ホテル/i],
  ['transport', /station|airport|terminal|\bmrt\b|\blrt\b|駅|机场|機場|空港|车站|車站/i],
  ['museum', /museum|gallery|博物|美術|美术|記念館|纪念馆/i],
  ['fun', /theme park|amusement|\bzoo\b|aquarium|disney|universal studios|legoland|water ?park|乐园|樂園|动物园|動物園|水族館|水族馆|遊園地/i],
  ['spa', /onsen|hot spring|\bspa\b|sauna|bath ?house|sento|温泉|溫泉|銭湯/i],
  ['temple', /temple|shrine|church|mosque|masjid|cathedral|pagoda|\bwat\b|kuil|tokong|taisha|jinja|jingu|-ji\b|dera\b|寺|神社|教堂|清真寺|廟|庙|大社/i],
  ['heritage', /castle|palace|\bfort\b|fortress|ruins|heritage|historic|old town|monument|城|宫|宮|遗址|遺跡|古迹/i],
  ['beach', /beach|pantai|海滩|海灘|ビーチ/i],
  ['dessert', /bakery|patisserie|dessert|gelato|ice cream|donut|cake|sweets|甜|蛋糕|面包|麵包|パン|菓子|スイーツ/i],
  ['cafe', /caf[eé]|coffee|kopi\b|roastery|\btea\b|咖啡|喫茶|珈琲|茶/i],
  ['bar', /\bbar\b|\bpub\b|nightclub|brewery|izakaya|speakeasy|居酒屋|酒吧/i],
  ['market', /(?<!super)market|bazaar|pasar|市场|市場|夜市|商店街/i],
  ['street', /hawker|food court|street food|stall|kopitiam|mamak|屋台|小吃|大排档/i],
  ['food', /restaurant|ramen|sushi|bistro|kitchen|grill|diner|eatery|noodle|bbq|pizza|burger|steak|dim sum|curry|yakiniku|tonkatsu|udon|soba|食堂|餐|饭|飯|麵|面|料理|焼|寿司|鮨|ラーメン|うどん|そば/i],
  ['shop', /mall|shop|store|outlet|plaza|department|boutique|商场|商場|百貨|百货/i],
  ['show', /cinema|theat(er|re)|opera|concert|karaoke|剧院|劇場|映画|影院/i],
  ['view', /viewpoint|lookout|observat|tower|sky ?deck|展望|タワー/i],
  ['nature', /park|garden|falls|waterfall|lake|mountain|forest|grove|island|trail|公園|公园|湖|滝|瀑|庭園|花园/i],
];
const guessCat = name => (GUESS.find(([, re]) => re.test(name)) || ['other'])[0];
const validCoord = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

async function parseImport(filename, text) {
  const ext = filename.split('.').pop().toLowerCase();
  const items = [];
  let skipped = 0;
  const push = (name, lat, lon, note, extra) => {
    name = String(name || '').trim();
    if (!name || !validCoord(lat, lon)) { skipped++; return; }
    items.push({ name: name.slice(0, 80), lat, lon, note: String(note || '').trim().slice(0, 140), cat: guessCat(name), ...extra });
  };

  if (ext === 'kml' || text.trimStart().startsWith('<')) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('bad kml');
    doc.querySelectorAll('Placemark').forEach(pm => {
      const [lon, lat] = (pm.querySelector('Point coordinates')?.textContent || '').trim().split(',').map(Number);
      const desc = (pm.querySelector('description')?.textContent || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
      push(pm.querySelector('name')?.textContent, lat, lon, desc);
    });
  } else if (ext === 'csv') {
    const rows = parseCsv(text);
    const h = rows.findIndex(r => r.some(c => c.trim().toLowerCase() === 'title'));
    if (h < 0) throw new Error('no title column');
    const col = n => rows[h].findIndex(c => c.trim().toLowerCase() === n);
    const [ti, ni, ui, ci] = [col('title'), col('note'), col('url'), col('comment')];
    const todo = rows.slice(h + 1).filter(r => (r[ti] || '').trim());
    // Takeout list CSVs carry no coordinates, so each title is looked up by name (1/sec to respect the geocoder's limit)
    for (let i = 0; i < todo.length; i++) {
      const r = todo[i];
      const note = r[ni] || r[ci] || '';
      const m = /[@/](-?\d{1,2}\.\d{3,}),(-?\d{1,3}\.\d{3,})/.exec(r[ui] || '');
      if (m) { push(r[ti], +m[1], +m[2], note); continue; }
      toast(tr('toast.locating', { i: i + 1, n: todo.length, name: r[ti] }));
      const hit = await geocode(r[ti]);
      push(r[ti], hit?.lat, hit?.lon, note, hit?.cat && { cat: hit.cat });
      await new Promise(res => setTimeout(res, 1100));
    }
  } else {
    const data = JSON.parse(text);
    if (Array.isArray(data)) {
      data.forEach(p => push(p?.name, p?.lat, p?.lon, p?.note, { ...(CAT[p?.cat] && { cat: p.cat }), visited: !!p?.visited }));
    } else if (Array.isArray(data.features)) {
      data.features.forEach(f => {
        const p = f.properties || {};
        const loc = p.location || p.Location || {};
        const geo = loc['Geo Coordinates'] || {};
        let [lon, lat] = f.geometry?.coordinates || [];
        if (!validCoord(lat, lon)) { lat = Number(geo.Latitude); lon = Number(geo.Longitude); }
        const address = loc.address || loc.Address || '';
        push(loc.name || loc['Business Name'] || p.Title || p.name || address, lat, lon, p.Comment || address);
      });
    } else throw new Error('unknown json');
  }
  return { items, skipped };
}

function parseCsv(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (ch === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (ch !== '\r') cell += ch;
  }
  rows.at(-1).push(cell);
  return rows;
}

async function geocode(name) {
  try {
    const b = map.getBounds();
    const viewbox = [b.getWest(), b.getNorth(), b.getEast(), b.getSouth()].map(n => n.toFixed(3)).join(',');
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=${NOM_LANG[lang]}&viewbox=${viewbox}&q=${encodeURIComponent(name)}`);
    const [hit] = await res.json();
    return hit ? { lat: +hit.lat, lon: +hit.lon, cat: classify({ [hit.category]: hit.type }) } : null;
  } catch { return null; }
}

// ---------- search / fly to ----------
$('#searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#searchInput').value.trim();
  if (!q) return;
  const list = $('#searchResults');
  list.innerHTML = `<li><small>${tr('search.searching')}</small></li>`;
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&polygon_geojson=1&polygon_threshold=0.01&extratags=1&accept-language=${NOM_LANG[lang]}&q=${encodeURIComponent(q)}`);
    const places = await res.json();
    if (!places.length) { list.innerHTML = `<li><small>${tr('search.none')}</small></li>`; return; }
    list.innerHTML = '';
    // regions (countries, states, cities) before stations, shops and other single buildings
    const isRegion = p => (p.category === 'boundary' || p.category === 'place' ? 0 : 1);
    places.sort((a, b) => isRegion(a) - isRegion(b));
    places.forEach(p => {
      const [head, ...rest] = p.display_name.split(', ');
      const li = document.createElement('li');
      li.innerHTML = `${esc(head)}<small>${esc(rest.join(', '))}</small>`;
      li.onclick = () => { list.innerHTML = ''; flyToPlace(p); };
      list.appendChild(li);
    });
    if (places.length === 1) list.firstChild.click();
  } catch { list.innerHTML = `<li><small>${tr('search.fail')}</small></li>`; }
});

// Places like Tokyo or France own far-away islands; framing the full boundary lands in open ocean,
// so frame the piece that holds the place's centre, plus (for countries) sizeable pieces nearby
function mainBounds(p) {
  const geo = p.geojson;
  if (geo?.type !== 'MultiPolygon') return null;
  const boxes = geo.coordinates.map(poly => L.latLngBounds(poly[0].map(([x, y]) => [y, x])));
  const area = b => (b.getNorth() - b.getSouth()) * (b.getEast() - b.getWest());
  const holding = boxes.filter(b => b.contains([+p.lat, +p.lon])).sort((a, b) => area(a) - area(b));
  if (p.addresstype !== 'country') return holding[0] || null;

  const home = holding.at(-1) || boxes.reduce((a, b) => (area(b) > area(a) ? b : a));
  const reach = 1.5 * Math.max(home.getNorth() - home.getSouth(), home.getEast() - home.getWest());
  const gap = b => Math.max(0, home.getWest() - b.getEast(), b.getWest() - home.getEast(), home.getSouth() - b.getNorth(), b.getSouth() - home.getNorth());
  const all = L.latLngBounds(home.getSouthWest(), home.getNorthEast());
  boxes.forEach(b => { if (area(b) >= area(home) * 0.05 && gap(b) <= reach) all.extend(b); });
  return all;
}

function flyToPlace(p) {
  regionLayer?.remove();
  regionLayer = null;
  window.showPlaceInfo?.(p);
  setPlaceFilter(p);
  const [s, n, w, e] = p.boundingbox.map(Number);
  if (p.geojson && /Polygon/.test(p.geojson.type)) {
    regionLayer = L.geoJSON(p.geojson, {
      interactive: false,
      style: { color: '#3ddc97', weight: 2, dashArray: '8 12', fillOpacity: 0.04, className: 'region-outline' },
    }).addTo(map);
  }
  map.flyToBounds(mainBounds(p) ||[[s, w], [n, e]], {
    duration: 1.8, maxZoom: 16, paddingBottomRight: [40, 40],
    // keep the place clear of the side panel on wide screens
    paddingTopLeft: [innerWidth > 700 && !$('#panel').classList.contains('hidden') ? 360 : 40, 40],
  });
  map.once('moveend', () => { if (active.size) scan([...active]); });
}

// ---------- chrome ----------
$('#themeBtn').addEventListener('click', () => {
  theme = theme === 'night' ? 'day' : 'night';
  store.set('tm.theme', theme);
  document.body.classList.toggle('day', theme === 'day');
});
function setPanelHidden(hide) {
  $('#panel').classList.toggle('hidden', hide);
  document.body.classList.toggle('panel-hidden', hide);
}
$('#panelToggle').addEventListener('click', () => setPanelHidden(!$('#panel').classList.contains('hidden')));

// phone: swipe the panel down to tuck it away, swipe up (or tap the title bar) to bring it back
(() => {
  const panel = $('#panel'), bar = panel.querySelector('header');
  const PEEK = 62;
  let drag = null;
  const phone = () => innerWidth <= 700;
  const hidden = () => panel.classList.contains('hidden');
  const move = px => { panel.style.transform = `translateY(${Math.max(0, Math.min(panel.offsetHeight - PEEK, px))}px)`; };
  const finish = (dy, wasHidden, tap) => {
    panel.style.transition = panel.style.transform = '';
    if (Math.abs(dy) > 40) setPanelHidden(dy > 0);
    else if (tap && Math.abs(dy) < 6) setPanelHidden(!wasHidden);
  };
  // a list inside the panel that is scrolled part-way keeps the swipe for its own scrolling
  const scrolledInside = el => {
    for (; el && el !== panel; el = el.parentElement) if (el.scrollTop > 0) return true;
    return false;
  };

  panel.addEventListener('touchstart', e => {
    if (!phone() || e.touches.length !== 1) return;
    const onBar = !!e.target.closest('header');
    drag = {
      y: e.touches[0].clientY, x: e.touches[0].clientX, dy: 0, wasHidden: hidden(), active: false,
      onBar, tap: (onBar || hidden()) && !e.target.closest('select, button'),
      canHide: onBar || !(scrolledInside(e.target) || e.target.closest('input, select, textarea')),
    };
  }, { passive: true });

  panel.addEventListener('touchmove', e => {
    if (!drag) return;
    const t = e.touches[0];
    drag.dy = t.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(drag.dy) < 8) return;
      const vertical = Math.abs(drag.dy) > Math.abs(t.clientX - drag.x);
      const wanted = drag.wasHidden ? true : (drag.onBar || (drag.dy > 0 && drag.canHide));
      if (!vertical || !wanted) { drag = null; return; }
      drag.active = true;
      panel.style.transition = 'none';
    }
    e.preventDefault();
    move((drag.wasHidden ? panel.offsetHeight - PEEK : 0) + drag.dy);
  }, { passive: false });

  const touchEnd = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    finish(d.dy, d.wasHidden, d.tap);
  };
  panel.addEventListener('touchend', touchEnd);
  panel.addEventListener('touchcancel', touchEnd);

  // mouse on a narrow window: drag the title bar
  let mouse = null;
  bar.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || !phone() || e.target.closest('select, button')) return;
    mouse = { y: e.clientY, dy: 0, wasHidden: hidden() };
    try { bar.setPointerCapture(e.pointerId); } catch {}
    panel.style.transition = 'none';
  });
  bar.addEventListener('pointermove', e => {
    if (!mouse) return;
    mouse.dy = e.clientY - mouse.y;
    move((mouse.wasHidden ? panel.offsetHeight - PEEK : 0) + mouse.dy);
  });
  const mouseEnd = () => {
    if (!mouse) return;
    const m = mouse;
    mouse = null;
    finish(m.dy, m.wasHidden, true);
  };
  bar.addEventListener('pointerup', mouseEnd);
  bar.addEventListener('pointercancel', mouseEnd);
})();

// older pins: "heritage" used to include temples, and unknown categories become "other"
pins.forEach(p => {
  if (!CAT[p.cat]) p.cat = 'other';
  else if (p.cat === 'heritage' && !p.manual && guessCat(p.name) === 'temple') p.cat = 'temple';
});
savePins();
renderChips();
pins.forEach(drawPin);
renderPinList();
