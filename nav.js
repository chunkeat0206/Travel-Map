// In-app navigation. Loaded last; shares globals from the other scripts (map, tr, toast, meMarker, follow, locBtn…)
const ROUTERS = { drive: 'routed-car', walk: 'routed-foot', cycle: 'routed-bike' };
const MODES = ['drive', 'walk', 'cycle', 'transit'];
const MODE_ICON = { drive: '🚗', walk: '🚶', cycle: '🚲', transit: '🚆' };
const TURN = {
  left: ['↰', 'left'], right: ['↱', 'right'], 'slight left': ['↖', 'slightLeft'], 'slight right': ['↗', 'slightRight'],
  'sharp left': ['↰', 'sharpLeft'], 'sharp right': ['↱', 'sharpRight'], uturn: ['↶', 'uturn'], straight: ['↑', 'straight'],
};
const TRANSIT_ICON = [[/BUS|COACH/, '🚌'], [/SUBWAY|METRO/, '🚇'], [/TRAM|CABLE|FUNICULAR/, '🚋'], [/FERRY/, '⛴'], [/AIR/, '✈️']];

let navMode = store.get('tm.navMode', 'drive');
let nav = null;
let pendingDest = null;
let pickingStart = null;
let navToken = 0;
const navLayer = L.layerGroup().addTo(map);

const metres = (a, b) => map.distance([a.lat, a.lon], [b.lat, b.lon]);
const fmtDist = m => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`);
function fmtTime(sec) {
  const min = Math.max(1, Math.round(sec / 60));
  return min < 60 ? tr('nav.min', { n: min }) : tr('nav.hm', { h: Math.floor(min / 60), m: min % 60 });
}
const clock = iso => new Date(iso).toLocaleTimeString(DATE_LOCALE[lang], { hour: '2-digit', minute: '2-digit' });

async function fetchRoute(pts, mode) {
  const coords = pts.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const res = await fetch(`https://routing.openstreetmap.de/${ROUTERS[mode]}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=true`);
  const data = await res.json();
  if (data.code !== 'Ok' || !data.routes?.length) throw new Error(data.code);
  return data.routes[0];
}

async function fetchTransit(a, b, time) {
  const at = p => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  const res = await fetch(`https://api.transitous.org/api/v5/plan?fromPlace=${at(a)}&toPlace=${at(b)}&numItineraries=4${time ? `&time=${encodeURIComponent(time)}` : ''}`);
  if (!res.ok) throw new Error(res.status);
  const data = await res.json();
  // a very short hop comes back as a walk-only "direct" option instead of an itinerary
  return data.itineraries?.length ? data.itineraries : (data.direct || []);
}

function decodePolyline(str, precision) {
  const f = 10 ** precision;
  const out = [];
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (let axis = 0; axis < 2; axis++) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis) lon += d; else lat += d;
    }
    out.push([lat / f, lon / f]);
  }
  return out;
}

function navigateTo(dest) {
  map.closePopup();
  const me = meMarker?.getLatLng();
  if (me) return beginNav([{ lat: me.lat, lon: me.lng }, dest], true);
  if ('geolocation' in navigator && window.isSecureContext) {
    // wait for the first GPS fix (see onNavPosition); falls back to picking a start if GPS fails
    pendingDest = dest;
    if (watchId === null) locBtn.click();
    return;
  }
  askForStart(dest);
}

function askForStart(dest) {
  pendingDest = null;
  pickingStart = dest;
  document.body.classList.add('placing');
  toast(tr('nav.pickStart'));
}

function navigateStops(stops) {
  map.closePopup();
  if (stops.length === 1) return navigateTo(stops[0]);
  beginNav(stops.map(p => ({ lat: p.lat, lon: p.lon, name: p.name })), false);
}

function beginNav(pts, fromGps) {
  nav = { pts, fromGps, at: 0, arrived: false, pick: 0 };
  $('#placeCard').hidden = true;
  calcRoute(true);
}

function endNav() {
  nav = null;
  pendingDest = pickingStart = null;
  navToken++;
  navLayer.clearLayers();
  document.body.classList.remove('placing');
  $('#navPanel').hidden = true;
}

const activeMode = () => navMode;

function showPanel(body) {
  const panel = $('#navPanel');
  const last = nav.pts.at(-1);
  const title = nav.pts.length > 2 ? tr('nav.stops', { n: nav.pts.length }) : (last.name || tr('nav.title'));
  const mode = activeMode();
  panel.innerHTML = `
    <button class="close" title="${tr('nav.end')}">✕</button>
    <h3>➤ ${esc(title)}</h3>
    <small>${tr(nav.fromGps ? 'nav.fromGps' : nav.pts.length > 2 ? 'nav.fromFirst' : 'nav.fromPoint')}</small>
    <div class="modes">${MODES.map(k => `<button data-mode="${k}" class="${k === mode ? 'on' : ''}">${MODE_ICON[k]} ${tr('nav.' + k)}</button>`).join('')}</div>
    ${body}
    <button class="end">${tr('nav.end')}</button>`;
  panel.hidden = false;
}

function fitRoute(bounds) {
  // an overview of the whole route; stop the GPS follow from pulling the map back
  follow = false;
  locBtn.classList.remove('follow');
  const wide = innerWidth > 700;
  map.flyToBounds(bounds, {
    duration: 1.3, maxZoom: 17,
    paddingTopLeft: [wide && !$('#panel').classList.contains('hidden') ? 360 : 40, 60],
    paddingBottomRight: [wide ? 340 : 40, 60],
  });
}

function drawEnds() {
  nav.pts.forEach((p, i) => {
    const end = i === nav.pts.length - 1;
    if (i === 0 && nav.fromGps) return;
    L.marker([p.lat, p.lon], {
      interactive: false, zIndexOffset: 2500,
      icon: L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: `<div class="navpt ${end ? 'end' : ''}">${end ? '🏁' : i === 0 ? '●' : i}</div>` }),
    }).addTo(navLayer);
  });
}

// ---------- road routes ----------
function stepRow(step, legIndex) {
  const m = step.maneuver;
  const road = step.name || step.ref || '';
  let icon = '↑';
  let text;
  if (m.type === 'depart') { icon = '●'; text = tr('nav.depart'); }
  else if (m.type === 'arrive') {
    icon = '🏁';
    const stop = nav.pts[legIndex + 1]?.name;
    text = stop ? tr('nav.arriveAt', { name: stop }) : tr('nav.arrive');
  } else if (m.type === 'roundabout' || m.type === 'rotary') { icon = '⟳'; text = tr('nav.roundabout', { n: m.exit || 1 }); }
  else {
    const [ic, key] = TURN[m.modifier] || TURN.straight;
    icon = ic;
    text = tr('nav.' + key);
  }
  if (road && m.type !== 'arrive') text += ` · ${road}`;
  const [lon, lat] = m.location;
  return `<li data-ll="${lat},${lon}"><span class="ic">${icon}</span><span class="tx">${esc(text)}</span>${step.distance >= 10 ? `<small>${fmtDist(step.distance)}</small>` : ''}</li>`;
}

function renderRoad(route) {
  const steps = route.legs.flatMap((leg, i) => leg.steps.filter(s => s.distance > 0 || s.maneuver.type === 'arrive').map(s => stepRow(s, i))).join('');
  const far = nav.pts.length === 2 && ((navMode === 'walk' && route.distance > 3000) || (navMode === 'cycle' && route.distance > 15000));
  showPanel(`
    <div class="sum"><b>${fmtTime(route.duration)}</b> · ${fmtDist(route.distance)}</div>
    ${far ? `<button class="hint" data-mode="transit">🚆 ${tr('nav.farHint')}</button>` : ''}
    <ol>${steps}</ol>`);
}

// ---------- public transport ----------
function fareText(it) {
  // fare data is rare and its shape varies by feed, so read it defensively
  try {
    let total = 0, cur = '';
    for (const ft of it.fareTransfers || []) {
      const prods = ft.transferProduct ? [ft.transferProduct] : (ft.effectiveFareLegProducts || []).map(leg => leg.flat(3)[0]).filter(Boolean);
      for (const p of prods) {
        if (typeof p.amount !== 'number') return '';
        total += p.amount;
        cur = p.currency || cur;
      }
    }
    return total ? `${total.toFixed(2)} ${cur}`.trim() : '';
  } catch { return ''; }
}

function transitRow(leg) {
  const ll = `${leg.from.lat},${leg.from.lon}`;
  const mins = fmtTime(leg.duration ?? (new Date(leg.endTime) - new Date(leg.startTime)) / 1000);
  if (leg.mode === 'WALK') {
    const to = /^(END|START)$/.test(leg.to.name) ? '' : ` → ${leg.to.name}`;
    return `<li data-ll="${ll}"><span class="ic">🚶</span><span class="tx">${esc(tr('nav.walkLeg', { t: mins }) + to)}</span></li>`;
  }
  const icon = (TRANSIT_ICON.find(([re]) => re.test(leg.mode)) || [0, '🚆'])[1];
  const color = /^[0-9a-f]{6}$/i.test(leg.routeColor || '') ? `#${leg.routeColor}` : '#4ea8ff';
  // some feeds put an internal trip number where the line name should be
  const named = [leg.routeShortName, leg.displayName, leg.routeLongName].find(n => n && !/^\d{5,}$/.test(n));
  const line = named || leg.agencyName || leg.mode;
  const stops = (leg.intermediateStops?.length ?? 0) + 1;
  return `<li data-ll="${ll}" class="ride">
    <span class="ic">${icon}</span>
    <span class="tx">
      <span class="line" style="background:${color}">${esc(line)}</span>${leg.headsign ? ` <small>${esc(tr('nav.towards', { name: leg.headsign }))}</small>` : ''}
      <br><b>${esc(leg.from.name)}</b> → <b>${esc(leg.to.name)}</b>
      <br><small>${clock(leg.startTime)}–${clock(leg.endTime)} · ${mins} · ${tr('nav.stopsN', { n: stops })}${leg.agencyName ? ` · ${esc(leg.agencyName)}` : ''}</small>
    </span></li>`;
}

function renderTransit() {
  const list = nav.transit;
  const [a, b] = nav.pts;
  const gmaps = `https://www.google.com/maps/dir/?api=1&origin=${a.lat},${a.lon}&destination=${b.lat},${b.lon}&travelmode=transit`;
  if (!list.length) {
    return showPanel(`<div class="sum">${tr('nav.noTransit')}</div><a class="ext" href="${gmaps}" target="_blank" rel="noopener">${tr('nav.checkFare')}</a>`);
  }
  const it = list[nav.pick];
  const fare = fareText(it);
  showPanel(`
    <div class="opts">${list.map((x, i) => `
      <button data-pick="${i}" class="${i === nav.pick ? 'on' : ''}">
        <b>${clock(x.startTime)} → ${clock(x.endTime)}</b>
        <small>${fmtTime(x.duration)} · ${x.transfers ? tr('nav.transfers', { n: x.transfers }) : tr('nav.direct')}</small>
      </button>`).join('')}</div>
    <div class="fare">${fare ? `${tr('nav.fare')}: <b>${esc(fare)}</b>` : `${tr('nav.noFare')} · <a class="ext" href="${gmaps}" target="_blank" rel="noopener">${tr('nav.checkFare')}</a>`}</div>
    <ol>${it.legs.map(transitRow).join('')}</ol>
    <small class="note">${tr('nav.tzNote')}</small>`);
}

function renderTransitMulti() {
  const parts = nav.multi;
  const total = parts.reduce((sum, it) => sum + (it?.duration || 0), 0);
  const rows = parts.map((it, i) => `
    <li class="seg"><b>${i + 1}. ${esc(nav.pts[i].name || '')} → ${esc(nav.pts[i + 1].name || '')}</b>${it ? `<small>${fmtTime(it.duration)}</small>` : ''}</li>
    ${it ? it.legs.map(transitRow).join('') : `<li><span class="ic">⚠️</span><span class="tx">${tr('nav.noTransit')}</span></li>`}`).join('');
  showPanel(`
    <div class="sum"><b>${fmtTime(total)}</b> · ${tr('nav.travelOnly')}</div>
    <ol>${rows}</ol>
    <small class="note">${tr('nav.multiNote')}</small>`);
}

function drawTransit(fit) {
  drawTransitList([nav.transit[nav.pick]], fit);
}

function drawTransitList(its, fit) {
  navLayer.clearLayers();
  const all = L.latLngBounds([]);
  its.forEach((it, i) => {
    if (it) return;
    // no public transport for this hop: mark it with a plain dotted line
    const gapLine = [[nav.pts[i].lat, nav.pts[i].lon], [nav.pts[i + 1].lat, nav.pts[i + 1].lon]];
    all.extend(gapLine);
    L.polyline(gapLine, { color: '#ff6b81', weight: 3, dashArray: '4 10', interactive: false }).addTo(navLayer);
  });
  its.filter(Boolean).flatMap(it => it.legs).forEach(leg => {
    const pts = leg.legGeometry?.points ? decodePolyline(leg.legGeometry.points, leg.legGeometry.precision ?? 6) : [[leg.from.lat, leg.from.lon], [leg.to.lat, leg.to.lon]];
    if (!pts.length) return;
    all.extend(pts);
    if (leg.mode === 'WALK') {
      L.polyline(pts, { color: '#fff', weight: 4, opacity: 0.9, dashArray: '2 9', interactive: false }).addTo(navLayer);
    } else {
      const color = /^[0-9a-f]{6}$/i.test(leg.routeColor || '') ? `#${leg.routeColor}` : '#4ea8ff';
      L.polyline(pts, { color: '#06131f', weight: 9, opacity: 0.85, interactive: false }).addTo(navLayer);
      L.polyline(pts, { color, weight: 5, interactive: false }).addTo(navLayer);
      [leg.from, leg.to].forEach(s => L.circleMarker([s.lat, s.lon], { radius: 5, color: '#06131f', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(navLayer));
    }
  });
  drawEnds();
  if (fit && all.isValid()) fitRoute(all);
}

// ---------- calculate ----------
async function calcRoute(fit) {
  const token = ++navToken;
  const mine = nav;
  const mode = activeMode();
  nav.at = Date.now();
  if (fit) showPanel(`<div class="sum">${tr('nav.finding')}</div>`);
  try {
    if (mode === 'transit' && nav.pts.length > 2) {
      // plan each hop in turn, leaving when the previous one arrives
      const parts = [];
      let time;
      for (let i = 0; i < nav.pts.length - 1; i++) {
        const list = await fetchTransit(nav.pts[i], nav.pts[i + 1], time).catch(() => []);
        if (token !== navToken || nav !== mine) return;
        parts.push(list[0] || null);
        if (list[0]) time = list[0].endTime;
      }
      nav.multi = parts;
      renderTransitMulti();
      drawTransitList(parts, fit);
      return;
    }
    if (mode === 'transit') {
      const list = await fetchTransit(nav.pts[0], nav.pts[1]);
      if (token !== navToken || nav !== mine) return;
      nav.transit = list;
      nav.pick = 0;
      renderTransit();
      drawTransit(fit);
      return;
    }
    if (mode === 'drive' && window.fetchDrive) {
      // the toll-aware router (drive.js); if it is unreachable, fall through to the basic one
      const drive = await fetchDrive(nav.pts).catch(() => null);
      if (token !== navToken || nav !== mine) return;
      if (drive) return showDrive(drive, fit);
    }
    const route = await fetchRoute(nav.pts, mode);
    if (token !== navToken || nav !== mine) return;
    navLayer.clearLayers();
    const line = route.geometry.coordinates.map(([x, y]) => [y, x]);
    L.polyline(line, { color: '#06131f', weight: 9, opacity: 0.85, interactive: false }).addTo(navLayer);
    L.polyline(line, { color: '#4ea8ff', weight: 5, interactive: false, className: 'nav-line' }).addTo(navLayer);
    drawEnds();
    renderRoad(route);
    if (fit) fitRoute(L.latLngBounds(line));
  } catch {
    if (token === navToken && nav === mine && fit) showPanel(`<div class="sum">${tr(mode === 'transit' ? 'nav.noTransit' : 'nav.fail')}</div>`);
  }
}

// called by the GPS tracker in extras.js on every position update
function onNavPosition(ll) {
  const me = { lat: ll[0], lon: ll[1] };
  if (pendingDest) {
    const dest = pendingDest;
    pendingDest = null;
    return beginNav([me, dest], true);
  }
  if (!nav?.fromGps) return;
  if (!nav.arrived && metres(me, nav.pts.at(-1)) < 30) {
    nav.arrived = true;
    toast(tr('nav.arrived'));
  }
  // refresh a road route as you move, but not more than every 10 s; a transit plan stays as chosen
  if (activeMode() !== 'transit' && metres(me, nav.pts[0]) > 40 && Date.now() - nav.at > 10000) {
    nav.pts[0] = me;
    calcRoute(false);
  }
}

function onNavGpsFail() {
  if (pendingDest) askForStart(pendingDest);
}

map.on('click', e => {
  if (!pickingStart) return;
  const dest = pickingStart;
  pickingStart = null;
  document.body.classList.remove('placing');
  beginNav([{ lat: e.latlng.lat, lon: e.latlng.lng }, dest], false);
});

$('#navPanel').addEventListener('click', e => {
  if (e.target.closest('.close, .end')) return endNav();
  const mode = e.target.closest('[data-mode]')?.dataset.mode;
  if (mode && mode !== navMode) {
    navMode = mode;
    store.set('tm.navMode', mode);
    return calcRoute(true);
  }
  const pick = e.target.closest('[data-pick]')?.dataset.pick;
  if (pick !== undefined) {
    nav.pick = +pick;
    renderTransit();
    return drawTransit(true);
  }
  const li = e.target.closest('li[data-ll]');
  if (li) {
    follow = false;
    locBtn.classList.remove('follow');
    map.flyTo(li.dataset.ll.split(',').map(Number), 17, { duration: 0.9 });
  }
});
