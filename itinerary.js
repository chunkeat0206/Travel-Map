// Loaded after app.js and shares its globals (map, pins, CAT, CATS, store, toast, esc, $, pinMarkers)
const DAY_COLORS = ['#3ddc97', '#ffc93c', '#4ea8ff', '#ff6b81', '#d16bff', '#ff7a45', '#2ed3e6'];
let trips = store.get('tm.trips', []);
let tripId = store.get('tm.trip', null);
let dayIdx = 0;
const itinLayer = L.layerGroup().addTo(map);

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const curTrip = () => trips.find(t => t.id === tripId);
const pinById = id => pins.find(p => p.id === id);
const dayColor = i => DAY_COLORS[i % DAY_COLORS.length];

const pathKm = stops => stops.reduce((sum, s, j) => sum + (j ? km(pinById(stops[j - 1].pin), pinById(s.pin)) : 0), 0);

// Shortest visiting order that keeps the first stop as the starting point
function tidyOrder(stops) {
  const [first, ...rest] = stops;
  if (rest.length <= 7) {
    // few enough stops to try every order
    let best = stops, bestKm = pathKm(stops);
    const walk = (done, left) => {
      if (!left.length) {
        const d = pathKm(done);
        if (d < bestKm - 1e-9) { best = done; bestKm = d; }
        return;
      }
      left.forEach((s, k) => walk([...done, s], left.filter((_, j) => j !== k)));
    };
    walk([first], rest);
    return best;
  }
  // otherwise: always go to the nearest unvisited stop, then untangle crossings
  const order = [first];
  const left = [...rest];
  while (left.length) {
    const here = pinById(order.at(-1).pin);
    left.sort((a, b) => km(here, pinById(a.pin)) - km(here, pinById(b.pin)));
    order.push(left.shift());
  }
  for (let improved = true; improved;) {
    improved = false;
    for (let a = 1; a < order.length - 1; a++) {
      for (let b = a + 1; b < order.length; b++) {
        const next = [...order.slice(0, a), ...order.slice(a, b + 1).reverse(), ...order.slice(b + 1)];
        if (pathKm(next) < pathKm(order) - 1e-9) { order.splice(0, order.length, ...next); improved = true; }
      }
    }
  }
  return order;
}

function saveTrips() {
  store.set('tm.trips', trips);
  store.set('tm.trip', tripId);
}

function ensureTrip() {
  if (!trips.length) trips.push({ id: newId(), name: tr('trip.default'), start: '', days: [{ stops: [] }] });
  if (!curTrip()) tripId = trips[0].id;
  const t = curTrip();
  if (!t.days.length) t.days.push({ stops: [] });
  dayIdx = Math.min(dayIdx, t.days.length - 1);
  return t;
}

function km(a, b) {
  const rad = d => d * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
const fmtKm = d => (d < 10 ? d.toFixed(1) : Math.round(d)) + ' km';

function dayLabel(t, i) {
  if (!t.start) return '';
  const d = new Date(t.start + 'T00:00');
  if (isNaN(d)) return '';
  d.setDate(d.getDate() + i);
  return d.toLocaleDateString(DATE_LOCALE[lang], { weekday: 'short', day: 'numeric', month: 'short' });
}

function routeUrl(stops) {
  const pts = stops.map(s => `${s.lat},${s.lon}`);
  if (pts.length === 1) return `https://www.google.com/maps/dir/?api=1&destination=${pts[0]}`;
  // Google Maps accepts at most 9 waypoints between origin and destination
  const mid = pts.slice(1, -1).slice(0, 9).join('%7C');
  return `https://www.google.com/maps/dir/?api=1&origin=${pts[0]}&destination=${pts.at(-1)}${mid ? `&waypoints=${mid}` : ''}`;
}

function renderItin() {
  const t = ensureTrip();
  $('#tripSelect').innerHTML = trips.map(x => `<option value="${x.id}" ${x.id === tripId ? 'selected' : ''}>${esc(x.name || tr('trip.untitled'))}</option>`).join('');
  if (document.activeElement !== $('#tripName')) $('#tripName').value = t.name;
  $('#tripStart').value = t.start || '';

  const options = CATS.filter(c => pins.some(p => p.cat === c.id)).map(c => `
    <optgroup label="${c.icon} ${c.label}">
      ${pins.filter(p => p.cat === c.id).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}
    </optgroup>`).join('');

  $('#dayList').innerHTML = t.days.map((day, i) => {
    const stops = day.stops.map(s => ({ ...s, p: pinById(s.pin) })).filter(s => s.p);
    const total = stops.reduce((sum, s, j) => sum + (j ? km(stops[j - 1].p, s.p) : 0), 0);
    return `
    <div class="day ${i === dayIdx ? 'sel' : ''}" data-day="${i}" style="--c:${dayColor(i)}">
      <div class="day-head">
        <b>${tr('day', { n: i + 1 })}</b><small>${esc(dayLabel(t, i))}</small>
        <span class="km">${stops.length > 1 ? fmtKm(total) : ''}</span>
        ${stops.length ? `<button data-act="route" class="routebtn" title="${esc(tr('day.routeTitle'))}">${tr('day.route')}</button>` : ''}
        ${stops.length > 2 ? `<button data-act="tidy" class="routebtn" title="${esc(tr('day.tidyTitle'))}">✨</button>` : ''}
        <button data-act="delday" title="${tr('day.remove')}">✕</button>
      </div>
      <div class="wxline" data-wx="${i}"></div>
      ${stops.map((s, j) => `
        ${j ? `<div class="leg">↓ ${fmtKm(km(stops[j - 1].p, s.p))}</div>` : ''}
        <div class="stop" data-i="${j}">
          <span class="num">${j + 1}</span>
          <input type="time" value="${esc(s.time || '')}" title="${tr('stop.time')}">
          <div class="txt" data-act="fly" title="${esc(s.p.name)}">${(CAT[s.p.cat] || CAT.other).icon} ${esc(s.p.name)}</div>
          <button data-act="up" title="${tr('stop.up')}">↑</button>
          <button data-act="down" title="${tr('stop.down')}">↓</button>
          <button data-act="del" title="${tr('stop.remove')}">✕</button>
        </div>`).join('')}
      ${pins.length
        ? `<select data-act="add"><option value="">${tr('stop.add')}</option>${options}</select>`
        : `<div class="empty">${tr('day.noPins')}</div>`}
    </div>`;
  }).join('');
  drawItin();
  window.afterItinRender?.();
}

function drawItin() {
  itinLayer.clearLayers();
  const t = curTrip();
  if (!t) return;
  t.days.forEach((day, i) => {
    const pts = day.stops.map(s => pinById(s.pin)).filter(Boolean);
    const sel = i === dayIdx;
    if (pts.length > 1) {
      L.polyline(pts.map(p => [p.lat, p.lon]), {
        color: dayColor(i), weight: sel ? 4 : 2, opacity: sel ? 0.95 : 0.4, dashArray: '10 10',
        interactive: false, className: sel ? 'route-line' : '',
      }).addTo(itinLayer);
    }
    if (!sel) return;
    pts.forEach((p, j) => {
      L.marker([p.lat, p.lon], {
        interactive: false, zIndexOffset: 2000,
        icon: L.divIcon({ className: '', iconSize: [20, 20], iconAnchor: [-5, 52], html: `<div class="stopnum" style="--c:${dayColor(i)}">${j + 1}</div>` }),
      }).addTo(itinLayer);
    });
  });
}

function selectDay(i) {
  if (i === dayIdx) return;
  dayIdx = i;
  document.querySelectorAll('#dayList .day').forEach(el => el.classList.toggle('sel', +el.dataset.day === i));
  drawItin();
}

function addStop(pinId, day = dayIdx) {
  const t = ensureTrip();
  day = Math.min(day, t.days.length - 1);
  if (t.days[day].stops.some(s => s.pin === pinId)) return toast(tr('toast.already', { n: day + 1 }));
  t.days[day].stops.push({ pin: pinId, time: '' });
  saveTrips();
  renderItin();
  toast(tr('toast.added', { n: day + 1, trip: t.name || '' }));
}

function dropFromTrips(pinId) {
  trips.forEach(t => t.days.forEach(d => { d.stops = d.stops.filter(s => s.pin !== pinId); }));
  saveTrips();
}

$('#dayList').addEventListener('click', e => {
  const dayEl = e.target.closest('.day');
  if (!dayEl) return;
  const i = +dayEl.dataset.day;
  const t = curTrip();
  const act = e.target.dataset.act;
  const stopEl = e.target.closest('.stop');
  // stored stops can reference deleted pins, so index against the visible ones
  const visible = t.days[i].stops.filter(s => pinById(s.pin));
  const j = stopEl ? +stopEl.dataset.i : -1;

  if (act === 'route') {
    selectDay(i);
    return navigateStops(visible.map(s => pinById(s.pin)));
  }
  if (act === 'tidy') {
    const before = pathKm(visible);
    const best = tidyOrder(visible);
    const saved = before - pathKm(best);
    if (saved < 0.05) return toast(tr('toast.tidyNone'));
    t.days[i].stops = best;
    dayIdx = i;
    saveTrips();
    renderItin();
    return toast(tr('toast.tidied', { km: fmtKm(saved) }));
  }
  if (act === 'delday') {
    if (t.days[i].stops.length && e.target.dataset.armed !== '1') {
      e.target.dataset.armed = '1';
      e.target.textContent = tr('sure');
      return;
    }
    t.days.splice(i, 1);
    if (dayIdx >= i && dayIdx > 0) dayIdx--;
  } else if (act === 'up' || act === 'down') {
    const k = act === 'up' ? j - 1 : j + 1;
    if (k < 0 || k >= visible.length) return selectDay(i);
    [visible[j], visible[k]] = [visible[k], visible[j]];
    t.days[i].stops = visible;
    dayIdx = i;
  } else if (act === 'del') {
    visible.splice(j, 1);
    t.days[i].stops = visible;
    dayIdx = i;
  } else if (act === 'fly') {
    selectDay(i);
    const p = pinById(visible[j].pin);
    map.flyTo([p.lat, p.lon], Math.max(map.getZoom(), 15), { duration: 1.2 });
    map.once('moveend', () => pinMarkers[p.id]?.openPopup());
    return;
  } else {
    const changed = i !== dayIdx;
    selectDay(i);
    const pts = visible.map(s => pinById(s.pin));
    if (changed && pts.length && !e.target.closest('input, select, a')) {
      map.flyToBounds(L.latLngBounds(pts.map(p => [p.lat, p.lon])), { padding: [80, 80], maxZoom: 15, duration: 1.2 });
    }
    return;
  }
  saveTrips();
  renderItin();
});

$('#dayList').addEventListener('change', e => {
  const dayEl = e.target.closest('.day');
  if (!dayEl) return;
  const i = +dayEl.dataset.day;
  const t = curTrip();
  if (e.target.dataset.act === 'add') {
    if (e.target.value) { dayIdx = i; addStop(e.target.value, i); }
  } else if (e.target.type === 'time') {
    const visible = t.days[i].stops.filter(s => pinById(s.pin));
    visible[+e.target.closest('.stop').dataset.i].time = e.target.value;
    saveTrips();
  }
});

$('#addDay').addEventListener('click', () => {
  const t = ensureTrip();
  t.days.push({ stops: [] });
  dayIdx = t.days.length - 1;
  saveTrips();
  renderItin();
  $('#dayList').scrollTop = $('#dayList').scrollHeight;
});
$('#tripSelect').addEventListener('change', e => {
  tripId = e.target.value;
  dayIdx = 0;
  saveTrips();
  renderItin();
});
$('#tripNew').addEventListener('click', () => {
  const t = { id: newId(), name: tr('trip.n', { n: trips.length + 1 }), start: '', days: [{ stops: [] }] };
  trips.push(t);
  tripId = t.id;
  dayIdx = 0;
  saveTrips();
  renderItin();
  $('#tripName').select();
});
$('#tripDelete').addEventListener('click', e => {
  const btn = e.currentTarget;
  if (btn.dataset.armed !== '1') {
    btn.dataset.armed = '1';
    btn.textContent = tr('sure');
    setTimeout(() => { btn.dataset.armed = ''; btn.textContent = '🗑'; }, 3000);
    return;
  }
  btn.dataset.armed = '';
  btn.textContent = '🗑';
  trips = trips.filter(t => t.id !== tripId);
  tripId = null;
  dayIdx = 0;
  ensureTrip();
  saveTrips();
  renderItin();
});
$('#tripName').addEventListener('input', e => {
  curTrip().name = e.target.value.trim();
  saveTrips();
  $('#tripSelect').selectedOptions[0].textContent = curTrip().name || tr('trip.untitled');
});
$('#tripStart').addEventListener('change', e => {
  curTrip().start = e.target.value;
  saveTrips();
  renderItin();
});

$('#tabs').addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b === btn));
  document.querySelectorAll('.tab').forEach(t => { t.hidden = t.id !== btn.dataset.tab; });
});

$('#tripRename').addEventListener('click', () => { $('#tripName').focus(); $('#tripName').select(); });

// ---------- share ----------
function tripStops(t) {
  return t.days.map(d => d.stops.map(s => ({ ...s, p: pinById(s.pin) })).filter(s => s.p));
}

function tripAsText(t) {
  const lines = ['🗺 ' + (t.name || tr('trip.default'))];
  tripStops(t).forEach((stops, i) => {
    const label = dayLabel(t, i);
    lines.push('', tr('day', { n: i + 1 }) + (label ? ' · ' + label : ''));
    if (!stops.length) lines.push(tr('text.nothing'));
    stops.forEach((s, j) => {
      const p = s.p;
      lines.push((j + 1) + '. ' + (s.time ? s.time + ' ' : '') + (CAT[p.cat] || CAT.other).icon + ' ' + p.name + (p.note ? ' (' + p.note + ')' : ''));
      lines.push('   https://www.google.com/maps/search/?api=1&query=' + p.lat + ',' + p.lon);
    });
    if (stops.length > 1) lines.push(tr('text.dayRoute') + ' ' + routeUrl(stops.map(s => s.p)));
  });
  return lines.join('\n');
}

$('#tripCopy').addEventListener('click', async () => {
  const text = tripAsText(curTrip());
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(tr('toast.copied'));
});

function tripData(t) {
  const used = new Set(t.days.flatMap(d => d.stops.map(s => s.pin)));
  return {
    type: 'waypoint-trip', version: 1,
    trip: { name: t.name, start: t.start, days: t.days },
    pins: pins.filter(p => used.has(p.id)),
  };
}

// Share links carry the whole trip compressed inside the URL, so no server or account is needed
async function packTrip(data) {
  const stream = new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function unpackTrip(code) {
  const bytes = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

$('#tripLink').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#trip=${await packTrip(tripData(curTrip()))}`;
  try { await navigator.clipboard.writeText(url); } catch { return toast(tr('toast.linkFail')); }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  toast(tr(local ? 'toast.linkLocal' : 'toast.linkCopied'));
});

async function openTripFromLink() {
  const m = /^#trip=([\w-]+)$/.exec(location.hash);
  if (!m) return;
  // drop the hash first so a reload does not add the trip twice
  history.replaceState(null, '', location.pathname);
  try {
    if (!importTripText(await unpackTrip(m[1]))) toast(tr('toast.linkBad'));
  } catch { toast(tr('toast.linkBroken')); }
}

$('#tripSave').addEventListener('click', () => {
  const t = curTrip();
  const data = tripData(t);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = (t.name || 'trip').replace(/[^\p{L}\p{N} _-]/gu, '').trim() + '.trip.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

// Returns false when the text is not a trip file, so the pin importer can try it instead
function importTripText(text) {
  let data;
  try { data = JSON.parse(text); } catch { return false; }
  if (data?.type !== 'waypoint-trip' || !Array.isArray(data.pins) || !Array.isArray(data.trip?.days)) return false;

  const idMap = {};
  for (const p of data.pins) {
    if (!p?.name || !validCoord(p.lat, p.lon)) continue;
    const same = pins.find(q => q.name === p.name && Math.abs(q.lat - p.lat) < 0.0005 && Math.abs(q.lon - p.lon) < 0.0005);
    idMap[p.id] = (same || addPin({
      name: String(p.name).slice(0, 80), cat: CAT[p.cat] ? p.cat : 'other', note: String(p.note || '').slice(0, 140),
      lat: p.lat, lon: p.lon, visited: !!p.visited,
    })).id;
  }
  const trip = {
    id: newId(), name: String(data.trip.name || tr('trip.shared')).slice(0, 60),
    start: /^\d{4}-\d{2}-\d{2}$/.test(data.trip.start || '') ? data.trip.start : '',
    days: data.trip.days.map(d => ({
      stops: (Array.isArray(d?.stops) ? d.stops : []).filter(s => idMap[s?.pin])
        .map(s => ({ pin: idMap[s.pin], time: /^\d{2}:\d{2}$/.test(s.time || '') ? s.time : '' })),
    })),
  };
  trips.push(trip);
  tripId = trip.id;
  dayIdx = 0;
  saveTrips();
  renderItin();
  document.querySelector('[data-tab=tabItin]').click();
  const pts = Object.values(idMap).map(pinById).filter(Boolean);
  if (pts.length) map.flyToBounds(L.latLngBounds(pts.map(p => [p.lat, p.lon])), { padding: [80, 80], maxZoom: 15, duration: 1.5 });
  toast(tr('toast.opened', { name: trip.name, n: pts.length }));
  return true;
}

$('#tripOpen').addEventListener('click', () => $('#tripFile').click());
$('#tripFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file && !importTripText(await file.text())) toast(tr('toast.notTrip'));
});

renderItin();
openTripFromLink();
window.addEventListener('hashchange', openTripFromLink);
