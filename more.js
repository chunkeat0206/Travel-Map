// Weather and opening hours. Loaded last; shares globals from the other scripts.

// ---------- weather (Open-Meteo, free, no key) ----------
const WX = [
  [[0], '☀️', 'clear'], [[1, 2], '🌤', 'partly'], [[3], '☁️', 'cloudy'], [[45, 48], '🌫', 'fog'],
  [[51, 53, 55, 56, 57], '🌦', 'drizzle'], [[61, 63, 65, 66, 67, 80, 81, 82], '🌧', 'rain'],
  [[71, 73, 75, 77, 85, 86], '🌨', 'snow'], [[95, 96, 99], '⛈', 'storm'],
];
function wxOf(code) {
  const w = WX.find(([codes]) => codes.includes(code));
  return w ? { icon: w[1], label: tr('wx.' + w[2]) } : { icon: '🌡', label: '' };
}

const wxCache = new Map();
function forecast(lat, lon) {
  // nearby places share one forecast; refreshed hourly
  const key = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  const hit = wxCache.get(key);
  if (hit && Date.now() - hit.at < 3600000) return hit.p;
  const p = fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=16`)
    .then(r => (r.ok ? r.json() : Promise.reject()))
    .catch(() => { wxCache.delete(key); return null; });
  wxCache.set(key, { at: Date.now(), p });
  return p;
}

function isoDay(start, offset) {
  const d = new Date(start + 'T00:00Z');
  if (isNaN(d)) return '';
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function fillDayWeather() {
  const t = curTrip();
  if (!t?.start) return;
  for (const el of document.querySelectorAll('#dayList .wxline')) {
    const i = +el.dataset.wx;
    const first = t.days[i]?.stops.map(s => pinById(s.pin)).find(Boolean);
    if (!first) continue;
    const data = await forecast(first.lat, first.lon);
    const k = data?.daily?.time?.indexOf(isoDay(t.start, i)) ?? -1;
    if (!el.isConnected) return;
    if (k < 0) { el.textContent = tr('wx.later'); continue; }
    const d = data.daily;
    const w = wxOf(d.weather_code[k]);
    const rain = d.precipitation_probability_max[k];
    el.innerHTML = `${w.icon} ${esc(w.label)} · <b>${Math.round(d.temperature_2m_max[k])}°</b> / ${Math.round(d.temperature_2m_min[k])}°${rain != null ? ` · 💧 ${rain}%` : ''}`;
    el.title = tr('wx.title');
  }
}

// used by the place card in extras.js: returns '' first, then fills the slot when the forecast arrives
const placeWx = new Map();
function placeWxHtml(p) {
  const key = `${(+p.lat).toFixed(1)},${(+p.lon).toFixed(1)}`;
  if (placeWx.has(key)) return placeWx.get(key);
  forecast(+p.lat, +p.lon).then(data => {
    if (!data?.current) return;
    const w = wxOf(data.current.weather_code);
    const d = data.daily;
    const html = `${w.icon} <b>${Math.round(data.current.temperature_2m)}°C</b> ${esc(w.label)} · ${tr('wx.today')} ${Math.round(d.temperature_2m_max[0])}° / ${Math.round(d.temperature_2m_min[0])}°`;
    placeWx.set(key, html);
    const slot = document.querySelector('#placeCard .wxslot');
    if (slot) slot.innerHTML = html;
  });
  return '';
}

// ---------- opening hours (OpenStreetMap) ----------
function fmtHours(raw) {
  if (!raw) return '';
  if (raw.trim() === '24/7') return tr('hours.24');
  const days = tr('hours.days').split(',');
  const idx = { Mo: 0, Tu: 1, We: 2, Th: 3, Fr: 4, Sa: 5, Su: 6 };
  return raw
    .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su)\b/g, d => days[idx[d]])
    .replace(/\bPH\b/g, tr('hours.ph'))
    .replace(/\b(off|closed)\b/g, tr('hours.closed'))
    .replace(/\s*;\s*/g, ' · ');
}

const normName = s => String(s || '').toLowerCase().replace(/[\s\-·'’.,()&]/g, '');

// The map object that is this pin: same (or contained) name within ~90 m.
// With allowLone, a single unnamed-match object sitting right on the pin also counts.
function osmMatch(pin, elements, { needHours = false, allowLone = false } = {}) {
  const want = normName(pin.name);
  const cands = elements.filter(el => el.tags && (!needHours || el.tags.opening_hours)).map(el => ({
    tags: el.tags,
    d: map.distance([pin.lat, pin.lon], [el.lat ?? el.center?.lat, el.lon ?? el.center?.lon]),
    names: Object.entries(el.tags).filter(([k]) => /^(name|alt_name|official_name|brand)(:|$)/.test(k)).map(([, v]) => normName(v)),
  })).filter(c => c.d <= 90).sort((x, y) => x.d - y.d);
  const named = cands.find(c => c.names.some(n => n.length > 2 && want.length > 2 && (n === want || n.includes(want) || want.includes(n))));
  if (named) return named;
  const close = cands.filter(c => c.d < 15);
  return allowLone && close.length === 1 ? close[0] : null;
}

async function lookupHours(pin) {
  toast(tr('hours.finding'));
  try {
    const data = await overpass(`[out:json][timeout:15];nwr(around:80,${pin.lat},${pin.lon})["opening_hours"];out tags center 30;`);
    const best = osmMatch(pin, data.elements || [], { needHours: true, allowLone: true });
    if (!best) return toast(tr('hours.none'));
    pin.hours = best.tags.opening_hours;
    savePins();
    drawPin(pin);
    renderPinList();
    pinMarkers[pin.id]?.openPopup();
    toast(tr('hours.found'));
  } catch {
    toast(tr('toast.scanFail'));
  }
}

// ---------- auto-sort: category (and hours) from real map data ----------
let sorting = false;
async function autoSortPins(list = pins.filter(p => !p.manual)) {
  if (sorting) return;
  if (!list.length) return toast(tr('sort.none'));
  sorting = true;
  let changed = 0, failed = false;
  try {
    for (let i = 0; i < list.length; i += 20) {
      const batch = list.slice(i, i + 20);
      toast(tr('sort.progress', { i: Math.min(i + 20, list.length), n: list.length }));
      let elements = null;
      try {
        elements = (await overpass(`[out:json][timeout:25];(${batch.map(p => `nwr(around:70,${p.lat},${p.lon})["name"];`).join('')});out tags center;`)).elements || [];
      } catch { failed = true; }
      for (const p of batch) {
        // category changes need a real name match; a guess by position alone is too risky
        const m = elements && osmMatch(p, elements);
        let cat = m && classify(m.tags);
        // no map match: fall back to the name, but only to rescue pins sitting in a vague category
        if (!cat && (p.cat === 'other' || p.cat === 'attraction')) {
          const guess = guessCat(p.name);
          if (guess !== 'other') cat = guess;
        }
        let touched = false;
        if (cat && cat !== p.cat) { p.cat = cat; touched = true; }
        if (m && !p.hours && m.tags.opening_hours) { p.hours = m.tags.opening_hours; touched = true; }
        if (touched) { changed++; drawPin(p); }
      }
    }
    savePins();
    renderPinList();
    toast(failed ? tr('sort.partial', { n: changed }) : tr('sort.done', { n: changed, m: list.length }));
  } finally {
    sorting = false;
  }
}
$('#sortBtn').addEventListener('click', () => autoSortPins());

// ---------- hooks ----------
function afterItinRender() {
  fillDayWeather();
}
afterItinRender();
