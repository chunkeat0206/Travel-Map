// Loaded last; shares globals from i18n.js and app.js

// ---------- place info card ----------
let infoToken = 0;

async function showPlaceInfo(p) {
  const card = $('#placeCard');
  const token = ++infoToken;
  const [head, ...rest] = p.display_name.split(', ');
  const population = Number(p.extratags?.population);

  const render = wiki => {
    const thumb = /^https:\/\/upload\.wikimedia\.org\//.test(wiki?.thumbnail?.source || '') ? wiki.thumbnail.source : '';
    const page = /^https:\/\/[a-z-]+\.wikipedia\.org\//.test(wiki?.content_urls?.desktop?.page || '') ? wiki.content_urls.desktop.page : '';
    card.innerHTML = `
      <button class="close" title="${tr('info.close')}">✕</button>
      ${thumb ? `<img src="${esc(thumb)}" alt="">` : ''}
      <h3>${esc(head)}</h3>
      ${rest.length ? `<small>${esc(rest.join(', '))}</small>` : ''}
      ${population ? `<div class="fact">${tr('info.population')}: <b>${population.toLocaleString(DATE_LOCALE[lang])}</b></div>` : ''}
      <div class="fact wxslot">${window.placeWxHtml?.(p) || ''}</div>
      ${wiki?.extract ? `<p>${esc(wiki.extract)}</p>` : ''}
      ${page ? `<a href="${esc(page)}" target="_blank" rel="noopener">${tr('info.more')} ↗</a>` : ''}`;
    card.querySelector('.close').onclick = () => { card.hidden = true; };
    card.hidden = false;
  };
  render(null);

  const qid = p.extratags?.wikidata;
  if (!/^Q\d+$/.test(qid || '')) return;
  try {
    const ent = await (await fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks&sitefilter=${lang}wiki%7Cenwiki&format=json&origin=*`)).json();
    const links = ent.entities?.[qid]?.sitelinks || {};
    const site = links[`${lang}wiki`] ? lang : links.enwiki ? 'en' : null;
    if (!site) return;
    const title = encodeURIComponent(links[`${site}wiki`].title.replace(/ /g, '_'));
    // zh.wikipedia mixes scripts unless a variant is requested
    const res = await fetch(`https://${site}.wikipedia.org/api/rest_v1/page/summary/${title}`, site === 'zh' ? { headers: { 'Accept-Language': 'zh-CN' } } : {});
    if (!res.ok) return;
    const wiki = await res.json();
    if (token === infoToken && !card.hidden) render(wiki);
  } catch {}
}

// ---------- live GPS ----------
const locBtn = $('#locateBtn');
let watchId = null;
let follow = false;
let meMarker = null;
let meCircle = null;
let flyUntil = 0;

function stopGps() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  follow = false;
  meMarker?.remove();
  meCircle?.remove();
  meMarker = meCircle = null;
  locBtn.classList.remove('on', 'follow');
  $('#gpsHud').hidden = true;
}

function onPosition(pos) {
  const { latitude, longitude, accuracy, heading } = pos.coords;
  const ll = [latitude, longitude];
  const first = !meMarker;
  if (first) {
    meCircle = L.circle(ll, { radius: accuracy, color: '#4ea8ff', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
    meMarker = L.marker(ll, {
      zIndexOffset: 3000, title: tr('gps.you'),
      icon: L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: '<div class="me"><i></i></div>' }),
    }).addTo(map);
  } else {
    meCircle.setLatLng(ll).setRadius(accuracy);
    meMarker.setLatLng(ll);
  }
  const dot = meMarker.getElement()?.querySelector('.me');
  if (dot) {
    // heading is only reported while moving
    dot.classList.toggle('heading', Number.isFinite(heading));
    if (Number.isFinite(heading)) dot.style.setProperty('--h', `${heading}deg`);
  }
  $('#gpsHud').textContent = tr('gps.acc', { m: Math.round(accuracy) });
  $('#gpsHud').hidden = false;

  window.onNavPosition?.(ll);
  if (!follow) return;
  if (first) {
    flyUntil = Date.now() + 1700;
    map.flyTo(ll, Math.max(map.getZoom(), 16), { duration: 1.5 });
  } else if (Date.now() > flyUntil) {
    // a pan during the opening fly would cancel its zoom
    map.panTo(ll);
  }
}

function onGpsError(err) {
  toast(tr(err.code === 1 ? 'gps.denied' : 'gps.unavailable'));
  if (err.code === 1 || !meMarker) stopGps();
  window.onNavGpsFail?.();
}

locBtn.addEventListener('click', () => {
  if (!('geolocation' in navigator) || !window.isSecureContext) return toast(tr('gps.insecure'));
  if (watchId !== null) {
    // first press after dragging away re-centres; pressing while centred turns tracking off
    if (!follow && meMarker) {
      follow = true;
      locBtn.classList.add('follow');
      flyUntil = Date.now() + 1300;
      map.flyTo(meMarker.getLatLng(), Math.max(map.getZoom(), 16), { duration: 1.1 });
      return;
    }
    stopGps();
    return toast(tr('gps.off'));
  }
  toast(tr('gps.finding'));
  follow = true;
  locBtn.classList.add('on', 'follow');
  watchId = navigator.geolocation.watchPosition(onPosition, onGpsError, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
});

map.on('dragstart', () => {
  if (!follow) return;
  follow = false;
  locBtn.classList.remove('follow');
});
