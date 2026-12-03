// Driving routes with toll-road detection, and parking near the destination. Loaded after nav.js.
const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
const VAL_LANG = { en: 'en-US', zh: 'zh-CN', ms: 'en-US' };
const VAL_ICON = {
  1: '●', 2: '●', 3: '●', 4: '🏁', 5: '🏁', 6: '🏁', 9: '↗', 10: '↱', 11: '↱', 12: '↶', 13: '↶', 14: '↰', 15: '↰', 16: '↖',
  18: '↗', 19: '↖', 20: '↗', 21: '↖', 23: '↗', 24: '↖', 26: '⟳', 27: '⟳',
};
let avoidTolls = store.get('tm.avoidTolls', false);
const parkLayer = L.layerGroup().addTo(map);

async function fetchDrive(pts) {
  const body = {
    locations: pts.map(p => ({ lat: p.lat, lon: p.lon })),
    costing: 'auto', units: 'kilometers', language: VAL_LANG[lang],
    ...(avoidTolls && { costing_options: { auto: { use_tolls: 0 } } }),
  };
  // sent as a GET so the browser needs no extra permission round-trip
  const res = await fetch(`${VALHALLA}?json=${encodeURIComponent(JSON.stringify(body))}`);
  if (!res.ok) throw new Error(res.status);
  const trip = (await res.json()).trip;
  const line = [], tollLines = [], steps = [];
  let tollKm = 0;
  trip.legs.forEach(leg => {
    const shape = decodePolyline(leg.shape, 6);
    line.push(...shape);
    leg.maneuvers.forEach(m => {
      if (m.toll) {
        tollKm += m.length;
        tollLines.push(shape.slice(m.begin_shape_index, m.end_shape_index + 1));
      }
      steps.push({ icon: VAL_ICON[m.type] || '↑', text: m.instruction, m: m.length * 1000, ll: shape[m.begin_shape_index], toll: !!m.toll });
    });
  });
  return { distance: trip.summary.length * 1000, duration: trip.summary.time, line, tollLines, steps, tollKm, hasToll: tollKm > 0 || !!trip.summary.has_toll };
}

function showDrive(r, fit) {
  navLayer.clearLayers();
  L.polyline(r.line, { color: '#06131f', weight: 9, opacity: 0.85, interactive: false }).addTo(navLayer);
  L.polyline(r.line, { color: '#4ea8ff', weight: 5, interactive: false, className: 'nav-line' }).addTo(navLayer);
  r.tollLines.forEach(seg => L.polyline(seg, { color: '#ffc93c', weight: 5, interactive: false }).addTo(navLayer));
  drawEnds();
  const toll = r.hasToll
    ? `<div class="toll">${tr('nav.toll', { km: fmtDist(r.tollKm * 1000) })}<small>${tr('nav.tollPrice')}</small></div>`
    : `<div class="toll ok">${tr('nav.tollNone')}</div>`;
  showPanel(`
    <div class="sum"><b>${fmtTime(r.duration)}</b> · ${fmtDist(r.distance)}</div>
    ${toll}
    <div class="tools">
      ${r.hasToll || avoidTolls ? `<button data-tolls>${tr(avoidTolls ? 'nav.allowTolls' : 'nav.avoidTolls')}</button>` : ''}
      <button data-parking>${tr('nav.parking')}</button>
    </div>
    <div id="parkList"></div>
    <ol>${r.steps.map(s => `<li data-ll="${s.ll[0]},${s.ll[1]}"><span class="ic">${s.icon}</span><span class="tx">${esc(s.text)}${s.toll ? ' 💰' : ''}</span>${s.m >= 10 ? `<small>${fmtDist(s.m)}</small>` : ''}</li>`).join('')}</ol>`);
  if (fit) fitRoute(L.latLngBounds(r.line));
}

// ---------- parking near the destination (OpenStreetMap) ----------
function feeText(tags) {
  const fee = tags.fee === 'no' ? tr('park.free') : tags.fee ? tr('park.paid') : tr('park.unknown');
  return tags.charge ? `${fee} · ${tags.charge}` : fee;
}

async function findParking() {
  const dest = nav?.pts.at(-1);
  if (!dest) return;
  toast(tr('nav.parkFinding'));
  try {
    const data = await overpass(`[out:json][timeout:15];nwr(around:500,${dest.lat},${dest.lon})["amenity"="parking"]["access"!~"^(private|no)$"];out tags center 40;`);
    const list = (data.elements || []).map(el => {
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      return lat == null ? null : { lat, lon, tags: el.tags || {}, d: map.distance([dest.lat, dest.lon], [lat, lon]) };
    }).filter(Boolean).sort((a, b) => a.d - b.d).slice(0, 12);
    parkLayer.clearLayers();
    if (!list.length) return toast(tr('nav.parkNone'));
    list.forEach(p => {
      const name = localName(p.tags) || tr('park.name');
      const m = L.marker([p.lat, p.lon], {
        title: name, zIndexOffset: 500,
        icon: L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12], popupAnchor: [0, -10], html: '<div class="parkpt">P</div>' }),
      }).addTo(parkLayer);
      m.bindPopup(() => {
        const el = document.createElement('div');
        el.className = 'pop';
        el.style.setProperty('--c', '#4ea8ff');
        el.innerHTML = `
          <h3>🅿 ${esc(name)}</h3>
          <p>${esc(feeText(p.tags))}${p.tags.capacity ? ` · ${esc(tr('park.spaces', { n: p.tags.capacity }))}` : ''}${p.tags.opening_hours ? `<br>🕒 ${esc(fmtHours(p.tags.opening_hours))}` : ''}</p>
          <div class="actions"><button class="main" data-go>${tr('pop.navigate')}</button></div>`;
        el.querySelector('[data-go]').onclick = () => navigateTo({ lat: p.lat, lon: p.lon, name });
        return el;
      });
    });
    const box = $('#parkList');
    if (box) {
      box.innerHTML = list.slice(0, 5).map(p => `
        <div class="park" data-ll="${p.lat},${p.lon}"><span class="parkpt">P</span><span class="tx">${esc(localName(p.tags) || tr('park.name'))}<small>${fmtDist(p.d)} · ${esc(feeText(p.tags))}</small></span></div>`).join('');
    }
    toast(tr('nav.parkFound', { n: list.length }));
  } catch {
    toast(tr('toast.scanFail'));
  }
}

$('#navPanel').addEventListener('click', e => {
  if (e.target.closest('[data-tolls]')) {
    avoidTolls = !avoidTolls;
    store.set('tm.avoidTolls', avoidTolls);
    return calcRoute(true);
  }
  if (e.target.closest('[data-parking]')) return findParking();
  const park = e.target.closest('.park[data-ll]');
  if (park) {
    follow = false;
    locBtn.classList.remove('follow');
    map.flyTo(park.dataset.ll.split(',').map(Number), 17, { duration: 0.9 });
  }
});

// parking markers belong to the route, so they go when navigation ends
const endNavBase = endNav;
window.endNav = function () {
  parkLayer.clearLayers();
  endNavBase();
};
