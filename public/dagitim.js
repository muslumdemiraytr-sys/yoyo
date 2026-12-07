/* YOYO – dağıtım (V2): rota ve teslim sırası, yük alım talepleri, şoför ekranı, araç durumu
   ("dağıtımda", "boşaltıldı · beklemede") ve Zebra GK420d etiket yazdırma.
   app.js'teki ortak durum (st, ui) ve yardımcılar (esc, ic, api, toast…) kullanılır. */
'use strict';

/* ---------- ortak ---------- */
const KIND = { D: 'Teslimat', P: 'Yük alımı', X: 'Alınan yükü bırak' };
const prioTag = p => p === 'ACIL' ? `<span class="tag t-acil">${ic('uyari')}ACİL</span>` : p === 'YUKSEK' ? '<span class="tag t-yuksek">YÜKSEK</span>' : '';
const routeOf = (s, opt) => routeFor(s, st.products, st.pickups || [], st.settings || {}, opt);
const drvName = s => s && s.driverUserId ? ((st.users.find(u => u.id === s.driverUserId) || {}).name || s.driver || '') : '';
const pickupBy = id => (st.pickups || []).find(p => p.id === id);
// alım / iş durumu rozeti ve yük özeti (ofis, MT ve şoför ekranlarında ortak)
const PK_CLS = { BEKLIYOR: 'b-YUKLENIYOR', ATANDI: 'b-ATANDI', ALINDI: 'b-YOLDA', TESLIM: 'b-SEVK', TAMAMLANDI: 'b-HAZIR', KAPANDI: 'b-off', IPTAL: 'b-off' };
const pkBadge = p => `<span class="badge ${PK_CLS[p.status] || 'b-off'}">${p.mtId && p.status === 'TESLIM' ? (p.docReturn ? 'Evrak geri gönderildi' : 'Teslim edildi · evrak bekleniyor') : PICKUP_STATUS[p.status]}</span>`;
const pkKindName = p => SEL.pkKind[p.kind || 'PALET'];
const pkTags = p => `${p.mode === 'KOMPLE' ? ' <span class="tag t-yuksek">KOMPLE</span>' : p.mtId ? ' <span class="tag t-st">PARSİYEL</span>' : ''}${p.adr ? ` <span class="tag t-adr">ADR ${esc(p.adr)}</span>` : ''}${p.food ? ' <span class="tag t-st">GIDA</span>' : ''}${p.cold ? ' <span class="tag t-cold">SOĞUK</span>' : ''}${p.stack ? '' : ' <span class="tag t-fr">İSTİFLENMEZ</span>'}`;
const pkRoute = p => `${p.src === 'DEPO' ? 'Depo' : esc([p.address, p.city].filter(Boolean).join(', ') || locText(p.lat, p.lng))} → ${p.dest === 'ADRES' ? esc(p.destName || p.destAddress || 'varış adresi') : 'depo'}`;
// yük tipine göre önerilen ölçü (cm) ve adet başına ağırlık (kg)
const PK_DEF = { PALET: [120, 80, 120, 300, true], VARIL: [60, 60, 90, 220, false], KOLI: [60, 40, 40, 15, true], IBC: [120, 100, 116, 1000, false], CUVAL: [90, 90, 120, 1000, false] };
const stopRef = (s, x) => x.kind === 'D' ? s.orders.find(o => o.no === x.ref) : pickupBy(x.ref);
const win = x => x.at != null ? 'Kesin ' + hhmm(x.at) : (x.ws != null || x.we != null) ? `${x.ws != null ? hhmm(x.ws) : '…'}–${x.we != null ? hhmm(x.we) : '…'}` : '—';
const navUrl = x => `https://www.google.com/maps/dir/?api=1&destination=${x.lat},${x.lng}&travelmode=driving`;
// "38.4237, 27.1428" (Google Haritalar'dan kopyalanan biçim) → [enlem, boylam]
const parseLoc = t => { const m = /^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/.exec(t || ''); return m ? [+m[1].replace(',', '.'), +m[2].replace(',', '.')] : null; };
const locText = (lat, lng) => lat != null && lng != null ? `${lat}, ${lng}` : '';
async function dAct(id, action, data) {
  try {
    const r = await api('POST', `/api/shipments/${id}/${action}`, Object.assign({}, data || {}, opMeta(byId(id)))), f = r.flash || {};
    toast(f.type === 'err' ? '⚠ ' + f.msg : f.msg || 'Tamam'); feedback(f.type === 'err' ? 'err' : 'ok');
    await refresh(); if (f.type !== 'err' && $('#modal') && !$('#modal').hidden && ui.tab === 'ofis') detail(id);
    return f;
  } catch (e) {}
}
function markEmpty(id) {
  const s = byId(id); if (!s) return;
  const left = s.orders.filter(o => !o.delivered).length, ob = (st.pickups || []).filter(p => p.shipId === id && p.status === 'ALINDI' && p.dest === 'ADRES').length;
  const note = prompt(left || ob
    ? `${s.plate}: ${left} teslimat ve ${ob} alınmış yük kapatılmamış. Araç boşaltıldı olarak işaretlenip beklemeye alınacak; açık kayıtlar “boşaltıldı” diye kapanır.\nAçıklama (zorunlu):`
    : `${s.plate} boşaltıldı olarak işaretlenip beklemeye alınacak. Plaka yeni göreve atanabilir.\nNot (isteğe bağlı):`, '');
  if (note === null) return;
  if ((left || ob) && !note.trim()) return toast('⚠ Açıklama zorunlu.');
  dAct(id, 'empty', { note });
}
// Şoför ve ofis bildirimleri: rota değişince şoföre, yeni şoför talebi gelince ofise
function dispatchNotify() {
  if (!st) return;
  if (st.me.role === 'sofor') {
    const now = {}; st.shipments.forEach(s => { now[s.id] = (s.route && s.route.at) || 0; });
    if (ui.seenRoute) {
      const ch = st.shipments.filter(s => !(s.id in ui.seenRoute) || ui.seenRoute[s.id] !== now[s.id]);
      if (ch.length) { toast('⚠ Rotanız güncellendi: ' + ch.map(s => s.plate).join(', ')); feedback('warn'); ui.routeAt = Date.now(); }
    }
    ui.seenRoute = now;
  }
  if (st.me.role === 'ofis') {
    const open = st.shipments.flatMap(s => (s.requests || []).filter(r => r.open).map(r => ({ s, r })));
    if (ui.seenReq) { const fresh = open.filter(x => !ui.seenReq.has(x.r.id)); if (fresh.length) { toast('⚠ Şoför talebi: ' + fresh.map(x => `${x.s.plate} · ${DRIVER_REQ[x.r.type]}`).join(', ')); feedback('warn'); } }
    ui.seenReq = new Set(open.map(x => x.r.id));
    const wait = (st.pickups || []).filter(p => p.status === 'BEKLIYOR').map(p => p.id);
    if (ui.seenWait) { const nw = wait.filter(i => !ui.seenWait.has(i)); if (nw.length) toast(`⚠ ${nw.length} alım talebi araç bekliyor (Dağıtım ve Alım).`); }
    ui.seenWait = new Set(wait);
  }
}

/* ---------- yol ağı mesafeleri ----------
   Rota hesabı tarayıcıda çalışır; eksik nokta çiftlerinin gerçek yol km / süresi sunucudan (OSRM) istenir,
   gelene kadar kuş uçuşu tahmini gösterilir. Sunucuya ve OSRM'e yalnızca koordinat gider. */
function roadSync() {
  if (!st || !['ofis', 'sofor'].includes(st.me.role) || !(st.settings && st.settings.road) || ui.roadBusy || Date.now() < (ui.roadNext || 0)) return;
  const pts = [];
  if (st.settings.depot) pts.push(st.settings.depot);
  st.shipments.filter(s => !YE.isClosed(s) && s.status !== 'PLANLANDI').forEach(s => { if (s.pos) pts.push(s.pos); s.orders.forEach(o => { if (!o.delivered && o.lat != null) pts.push(o); }); });
  (st.pickups || []).filter(p => ['BEKLIYOR', 'ATANDI', 'ALINDI'].includes(p.status)).forEach(p => { if (p.lat != null) pts.push(p); if (p.dlat != null) pts.push({ lat: p.dlat, lng: p.dlng }); });
  const miss = YE.roadMissing(pts);
  if (miss.length < 2) return;
  ui.roadBusy = true;
  api('POST', '/api/road', { pts: miss.slice(0, 80) }, true, 15000).then(r => {
    (r.pairs || []).forEach(([k, km, min]) => YE.roadSet(k, km, min));
    if (!r.ok) ui.roadNext = Date.now() + 120000;
    if ((r.pairs || []).length) safeRender();
  }).catch(() => { ui.roadNext = Date.now() + 120000; }).finally(() => { ui.roadBusy = false; });
}

/* ---------- harita katmanları: OpenStreetMap (varsayılan) ve Google (anahtar tanımlıysa) ---------- */
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const GMAP = { session: null, exp: 0, loading: null };
// Google Map Tiles API: oturum belirteci alınır, karolar Leaflet katmanı olarak çizilir
function googleSession() {
  const key = st.settings && st.settings.mapKey;
  if (!key) return Promise.resolve(null);
  if (GMAP.session && Date.now() < GMAP.exp) return Promise.resolve(GMAP.session);
  return GMAP.loading || (GMAP.loading = fetch('https://tile.googleapis.com/v1/createSession?key=' + encodeURIComponent(key), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mapType: 'roadmap', language: 'tr-TR', region: 'TR' })
  }).then(r => r.ok ? r.json() : null).then(j => {
    GMAP.loading = null; if (!j || !j.session) return null;
    GMAP.session = j.session; GMAP.exp = (+j.expiry ? +j.expiry * 1000 : Date.now() + 864e5) - 36e5; return j.session;
  }).catch(() => { GMAP.loading = null; return null; }));
}
async function baseLayers(map) {
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR });
  const sess = await googleSession();
  let want = 'osm'; try { want = localStorage.getItem('yoyo-map') || 'osm'; } catch (e) {}
  if (!sess) { osm.addTo(map); return; }
  const key = encodeURIComponent(st.settings.mapKey);
  const g = L.tileLayer(`https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${sess}&key=${key}`, { maxZoom: 21, attribution: 'Harita verileri &copy; Google' });
  (want === 'google' ? g : osm).addTo(map);
  L.control.layers({ 'OpenStreetMap': osm, 'Google Haritalar': g }, null, { position: 'topright' }).addTo(map);
  map.on('baselayerchange', e => { try { localStorage.setItem('yoyo-map', e.layer === g ? 'google' : 'osm'); } catch (x) {} });
}

/* ---------- harita (Leaflet + OpenStreetMap) ----------
   Ekran her canlı güncellemede yeniden çizilir; harita öğesi kalıcıdır ve #mapSlot yerine taşınır.
   Çizgiler duraklar arası düz çizgidir (yol tarifi değil); yol tarifi için navigasyon düğmesi kullanılır. */
const MAP = { el: null, map: null, layer: null, sig: null, loading: null };
function loadLeaflet() {
  if (window.L) return Promise.resolve(true);
  return MAP.loading || (MAP.loading = new Promise(res => {
    const css = document.createElement('link');
    Object.assign(css, { rel: 'stylesheet', href: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', integrity: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=', crossOrigin: '' });
    const js = document.createElement('script');
    Object.assign(js, { src: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', integrity: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=', crossOrigin: '' });
    js.onload = () => res(true); js.onerror = () => { MAP.loading = null; res(false); };
    document.head.append(css, js);
  }));
}
function mapData(r) {
  return { depot: r.depot, from: r.from, stops: r.seq.map((x, i) => ({ lat: x.lat, lng: x.lng, n: i + 1, kind: x.kind, prio: x.prio, label: x.label, eta: hhmm(r.legs[i].arr) })) };
}
function mapMount() {
  const slot = document.getElementById('mapSlot'), data = ui.mapData;
  if (!slot || !data) return;
  if (!MAP.el) { MAP.el = document.createElement('div'); MAP.el.className = 'map'; MAP.el.setAttribute('aria-label', 'Rota haritası'); MAP.el.dataset.noi18n = ''; }
  slot.replaceWith(MAP.el);
  loadLeaflet().then(okk => {
    if (!MAP.el.isConnected) return;
    if (!okk) { MAP.el.innerHTML = `<div class="empty">${ic('cevrimdisi')} Harita yüklenemedi (internet gerekli). Durak listesi aşağıda.</div>`; return; }
    if (!MAP.map) {
      MAP.map = L.map(MAP.el, { scrollWheelZoom: false, tap: false });
      baseLayers(MAP.map);
      MAP.layer = L.layerGroup().addTo(MAP.map);
    }
    MAP.map.invalidateSize();
    const sig = JSON.stringify(data); if (sig === MAP.sig) return; MAP.sig = sig;
    MAP.layer.clearLayers();
    const icon = (cls, html) => L.divIcon({ className: 'mk ' + cls, html, iconSize: [30, 30], iconAnchor: [15, 15] });
    const path = [], all = [];
    if (data.depot) { all.push([data.depot.lat, data.depot.lng]); L.marker([data.depot.lat, data.depot.lng], { icon: icon('mk-depo', 'D'), keyboard: false }).bindTooltip(esc(data.depot.name || 'Depo')).addTo(MAP.layer); }
    if (data.from) path.push([data.from.lat, data.from.lng]);
    if (data.from && data.depot && (data.from.lat !== data.depot.lat || data.from.lng !== data.depot.lng)) { all.push([data.from.lat, data.from.lng]); L.marker([data.from.lat, data.from.lng], { icon: icon('mk-arac', '▲'), keyboard: false }).bindTooltip('Aracın son konumu').addTo(MAP.layer); }
    data.stops.forEach(x => {
      path.push([x.lat, x.lng]); all.push([x.lat, x.lng]);
      L.marker([x.lat, x.lng], { icon: icon(`mk-${x.kind}${x.prio === 'ACIL' ? ' mk-acil' : ''}`, String(x.n)), keyboard: false })
        .bindTooltip(`${x.n}. ${esc(x.label)} · ${esc(KIND[x.kind])} · ~${x.eta}`).addTo(MAP.layer);
    });
    if (path.length > 1) L.polyline(path, { color: '#14103f', weight: 3, opacity: .65, dashArray: '6 8' }).addTo(MAP.layer);
    if (all.length) MAP.map.fitBounds(all, { padding: [32, 32], maxZoom: 13 });
  });
}

/* ---------- rota tablosu ---------- */
function routeTable(s, r) {
  if (!r.seq.length) return `<div class="empty">${ill('veri-yok', 112)}Konumu girilmiş durak yok. Sipariş bilgilerine enlem / boylam ekleyin.</div>`;
  return `<div class="tbl"><table class="route-tbl"><thead><tr><th>#</th><th>Durak</th><th>Tür</th><th>Tahmini varış</th><th>Pencere</th><th>Yol</th><th>Durak sonrası araçta</th></tr></thead><tbody>
  ${r.seq.map((x, i) => { const l = r.legs[i], ref = stopRef(s, x) || {};
    return `<tr class="${l.late > 0.5 ? 'late' : ''}"><td><span class="rnum k-${x.kind}${x.prio === 'ACIL' ? ' acil' : ''}">${i + 1}</span></td>
      <td><b>${esc(x.label)}</b> ${prioTag(x.prio)}<br><small class="muted">${esc(x.kind === 'D' ? x.ref : ref.no || '')}${ref.city ? ' · ' + esc(ref.city) : ''}</small></td>
      <td>${KIND[x.kind]}</td>
      <td><b>${hhmm(l.arr)}</b>${l.wait > 1 ? `<br><small class="muted">${Math.round(l.wait)} dk bekleme</small>` : ''}${l.late > 0.5 ? `<br><small class="late-t">${Math.round(l.late)} dk geç</small>` : ''}</td>
      <td>${win(x)}</td><td>${fmt(l.km)} km</td><td>${fmt(l.kg)} kg · ${fmt(l.fl)} m²${l.ax != null ? `<br><small class="${l.ax > 1 ? 'late-t' : 'muted'}">Aks yükü en çok ${pct(l.ax)}</small>` : ''}</td></tr>`; }).join('')}
  </tbody></table></div>
  <p class="muted" style="margin:8px 0 0">Toplam ~${fmt(r.km)} km${r.back ? ` (depoya dönüş ${fmt(r.back)} km dahil)` : ''} · çıkış ${hhmm(r.start)} · bitiş ~${hhmm(r.end)} · kapasite ${fmt(r.cap.kg)} kg / ${fmt(r.cap.fl)} m².</p>
  <p class="muted" style="margin:4px 0 0"><span>${r.road ? `Mesafe ve süreler yol ağı verisiyle (OSRM · OpenStreetMap) hesaplandı; kamyon için süre ×${fmt(Object.assign({}, ROUTE_DEF, st.settings && st.settings.route).truckFactor)}.` : `Mesafe kuş uçuşu × yol katsayısıyla tahmin edildi${st.settings && st.settings.road ? ' (yol ağı verisi bekleniyor ya da alınamadı)' : ''}.`}</span> <span>Canlı trafik hesaba katılmaz. Aks yükleri yükleme planındaki yerleşime göre tahmindir.</span></p>`;
}

/* =================== OFİS: DAĞITIM VE ALIM =================== */
function vDispatch() {
  const ships = st.shipments.filter(s => !YE.isClosed(s) && s.status !== 'PLANLANDI'), pk = st.pickups || [];
  const waiting = pk.filter(p => p.status === 'BEKLIYOR'), reqs = st.shipments.flatMap(s => (s.requests || []).filter(r => r.open).map(r => ({ s, r })));
  if (!ships.find(s => s.id === ui.dSel)) ui.dSel = (ships.find(s => ['YOLDA', 'TESLIMATTA'].includes(s.status)) || ships[ships.length - 1] || {}).id || null;
  const s = byId(ui.dSel), opt = !!(s && ui.opt && ui.opt[s.id]), r = s ? routeOf(s, { optimize: opt }) : null;
  ui.mapData = r && r.seq.length ? mapData(r) : null;
  const saved = (s && s.route && s.route.seq) || [], ids = r ? r.seq.map(x => x.id) : [];
  const dirty = r && ids.length && JSON.stringify(ids) !== JSON.stringify(saved.filter(i => ids.includes(i)).concat(ids.filter(i => !saved.includes(i))));
  const pre = s && ['ATANDI', 'HAZIR'].includes(s.status), drivers = st.users.filter(u => u.role === 'sofor' && u.active);
  const bos = st.shipments.filter(x => YE.isClosed(x) && x.status !== 'IPTAL');
  return `
  ${waiting.length || reqs.length ? `<div class="flash warn">${ic('uyari')} <span>${[waiting.length ? `${waiting.length} alım talebi araç bekliyor` : '', reqs.length ? `${reqs.length} şoför talebi yanıt bekliyor` : ''].filter(Boolean).join(' · ')}</span></div>` : ''}
  <div class="card">
    <div class="card-h"><h2>${ic('rota')}Araç rotaları</h2><span class="muted">${ships.length} aktif araç${bos.length ? ` · ${bos.length} kapanmış sefer` : ''}</span></div>
    ${ships.length ? `<div class="grid g3 veh-pick" style="margin-bottom:16px">${ships.map(x => `<div class="list-item ${x.id === ui.dSel ? 'sel' : ''}" data-sid="${esc(x.id)}" data-st="${x.status}" onclick="ui.dSel=${J(x.id)};render()"><div><b>${esc(x.plate)}</b><br><small>${VT[x.vtype].name}${drvName(x) ? ' · ' + esc(drvName(x)) : ''}</small></div>${badge(x.status)}</div>`).join('')}</div>` : `<div class="empty">${ill('bos-arac-listesi', 220)}Aktif araç yok.</div>`}
    ${s ? `
    <div class="row" style="justify-content:space-between;margin-bottom:10px">
      <div class="row"><label for="drv" style="margin:0">Şoför</label><select id="drv" style="width:auto" onchange="dAct(${J(s.id)},'setDriver',{driverUserId:this.value})"><option value="">— atanmadı —</option>${drivers.map(d => `<option value="${esc(d.id)}" ${s.driverUserId === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
      ${drivers.length ? '' : '<small class="muted">Ofis Paneli → Ayarlar → Personel ve Erişim’den “Şoför” rolüyle personel ekleyin.</small>'}</div>
      <div class="row">${s.status === 'SEVK' ? `<button class="btn sm" onclick="dAct(${J(s.id)},'depart')">${ic('rota')}Yola çıktı</button>` : ''}${YE.onRoad(s) ? `<button class="btn sm" onclick="markEmpty(${J(s.id)})">${ic('bekliyor')}Boşaltıldı · beklemeye al</button>` : ''}</div>
    </div>
    ${r.warnings.length ? `<div class="flash warn">${r.warnings.map(w => ic('uyari') + esc(w)).join('<br>')}</div>` : ''}
    ${r.seq.length ? '<div id="mapSlot" class="map"></div>' : ''}
    ${routeTable(s, r)}
    <div class="row" style="justify-content:space-between;margin-top:12px">
      <div class="row"><button class="btn" onclick="(ui.opt=ui.opt||{})[${J(s.id)}]=true;render()">${ic('rota')}En iyi sırayı hesapla</button>${opt ? `<button class="btn ghost" onclick="ui.opt[${J(s.id)}]=false;render()">Kayıtlı sıraya dön</button>` : ''}</div>
      ${dirty ? `<button class="btn cta" onclick="saveRoute(${J(s.id)})">${pre ? 'Rotayı kaydet · teslim sırasını yükleme planına aktar' : 'Rotayı kaydet · şoföre bildir'}</button>` : `<span class="muted">${saved.length ? ic('tamam') + 'Kayıtlı rota güncel' + (s.route.by ? ` · ${esc(s.route.by)}, ${fdt(s.route.at)}` : '') : ''}</span>`}
    </div>
    <p class="muted" style="margin:10px 0 0">${ic('kilit')}Öncelik sırası: güvenlik ve kapasite (aks, tonaj, istif, ADR) → acil ve kesin saatli teslimat → toplam yol. ${pre ? 'Rota kaydedilince teslim sırası yükleme planına aktarılır: ilk teslimatın yükü kapı tarafına gelir.' : 'Araç yüklendiği için yükleme planı değişmez; yeni sıra şoför ekranına bildirilir.'} Aks yükü her duraktan sonra tahmini olarak hesaplanır; teslimat sonrası ağırlık merkezi kayıp bir aks sınırı aşılırsa rota geçersiz sayılır.</p>` : ''}
  </div>

  <div class="card">
    <div class="card-h"><h2>${ic('alim')}Yük alım talepleri</h2><div class="row"><span class="muted">${pk.filter(p => ['BEKLIYOR', 'ATANDI', 'ALINDI'].includes(p.status)).length} açık${pk.some(p => p.status === 'TAMAMLANDI') ? ` · <b>${pk.filter(p => p.status === 'TAMAMLANDI').length} evrak kontrolde</b>` : ''}</span><button class="btn sm cta" onclick="pickupForm()">${ic('arti')}Yeni alım talebi</button></div></div>
    <p class="muted" style="margin-top:0">Alım talebi girildiğinde sistem araçları tek tek dener: her duraktan sonraki yük (kg, hacim, taban alanı), ADR / gıda / soğuk zincir uyumu, acil teslimatlara etkisi ve ek yol. Teslimatlarla boşalan kapasite yeniden kullanılır. ${st.settings && st.settings.autoAssign ? '<b>Otomatik atama açık</b>: mühürsüz ve sorunsuz en iyi araca hemen atanır.' : 'Öneriyi ofis onaylar (otomatik atama ayarlardan açılabilir).'}</p>
    ${pk.length ? `<div class="tbl"><table><thead><tr><th>No</th><th>Alım noktası</th><th>Saat</th><th>Yük</th><th>Durum</th><th>Araç / öneri</th><th></th></tr></thead><tbody>${[...pk].reverse().slice(0, 60).map(pickupRow).join('')}</tbody></table></div>` : `<div class="empty">${ill('veri-yok', 112)}Henüz alım talebi yok.</div>`}
  </div>

  ${reqs.length ? `<div class="card"><div class="card-h"><h2>${ic('sorun-uyari')}Şoför talepleri</h2><span class="muted">${reqs.length} açık</span></div>
    ${reqs.map(({ s: x, r: q }) => `<div class="row req" style="justify-content:space-between"><div><b>${esc(x.plate)}</b> · <span class="tag t-adr">${DRIVER_REQ[q.type]}</span>${q.ref ? ' · ' + esc(q.ref) : ''}<br><small>${esc(q.who)} · ${fdt(q.t)}${q.note ? ' · ' + esc(q.note) : ''}</small></div>
      <button class="btn sm" onclick="closeReq(${J(x.id)},${J(q.id)})">Yanıtla ve kapat</button></div>`).join('')}</div>` : ''}

  ${routeSettingsCard()}`;
}
function pickupRow(p) {
  const s = p.shipId ? byId(p.shipId) : null, ld = pickupLoad(p, VT.tir);
  let sug = '';
  if (p.status === 'BEKLIYOR') {
    const b = suggestPickup(p, st.shipments, st.products, st.pickups, st.settings)[0];
    const why = b ? b.why[0] : 'Aktif araç bulunmuyor.';
    sug = b && b.ok ? `<small>Öneri: <b>${esc(b.s.plate)}</b> · ${b.stopNo}. durak · +${fmt(b.addKm)} km</small>` : `<small class="late-t" title="${esc(why)}">${ic('uyari')}Uygun araç yok</small><br><small class="muted clamp2">${esc(why)}</small>`;
  }
  return `<tr class="${['IPTAL', 'KAPANDI'].includes(p.status) || (p.status === 'TESLIM' && !p.mtId) ? 'dim' : ''}"><td><b>${esc(p.no)}</b>${p.mtId ? `<br><small class="muted">MT: ${esc(p.mtName || '')}</small>` : ''}</td>
    <td>${esc(p.customer)} ${prioTag(p.priority)}<br><small class="muted">${pkRoute(p)}</small></td>
    <td>${p.readyAt ? 'Hazır ' + esc(p.readyAt) : '—'}${p.until ? '<br><small>Son ' + esc(p.until) + '</small>' : ''}</td>
    <td>${p.qty} × ${esc(pkKindName(p))} · ${fmt(p.l)}×${fmt(p.w)}×${fmt(p.h)} cm<br><small>${fmt(ld.kg)} kg${pkTags(p)}</small></td>
    <td>${pkBadge(p)}</td>
    <td>${s ? `<b>${esc(s.plate)}</b>${drvName(s) ? '<br><small>' + esc(drvName(s)) + '</small>' : ''}` : sug}</td>
    <td><div class="row" style="flex-wrap:nowrap">${p.status === 'BEKLIYOR' ? `<button class="btn sm" onclick="pickupSuggest(${J(p.id)})">Araç seç</button>` : ''}${p.status === 'ATANDI' ? `<button class="btn sm" onclick="pickupOp(${J(p.id)},'unassign')">Araçtan çıkar</button>` : ''}${['BEKLIYOR', 'ATANDI'].includes(p.status) ? `<button class="btn sm ghost" onclick="pickupCancel(${J(p.id)})">İptal</button>` : ''}${p.mtId && ['TESLIM', 'TAMAMLANDI', 'KAPANDI'].includes(p.status) ? `<button class="btn sm${p.status === 'TAMAMLANDI' ? ' cta' : ''}" onclick="docModal(${J(p.id)})">${ic('rapor-pdf')}Evrak</button>` : ''}${pkDeletable(p) ? `<button class="btn sm ghost" onclick="pickupDelete(${J(p.id)})">Sil</button>` : ''}</div></td></tr>`;
}
/* =================== MÜŞTERİ TEMSİLCİSİ EKRANI =================== */
const MT_F = { acik: ['Açık', p => ['BEKLIYOR', 'ATANDI', 'ALINDI', 'TESLIM'].includes(p.status)], kontrol: ['Evrak kontrolü', p => p.status === 'TAMAMLANDI'], kapandi: ['Kapandı', p => p.status === 'KAPANDI'], tumu: ['Tümü', () => true] };
function vMT() {
  const all = (st.pickups || []).filter(p => p.mtId), mineOnly = ui.mtMine !== false, base = mineOnly ? all.filter(p => p.mtId === st.me.id) : all;
  const f = MT_F[ui.mtF] ? ui.mtF : (base.some(p => p.status === 'TAMAMLANDI') ? 'kontrol' : 'acik'); ui.mtF = f;
  const n = k => base.filter(MT_F[k][1]).length, list = [...base.filter(MT_F[f][1])].reverse();
  return `<div class="grid g4" style="margin-bottom:16px">
    <div class="kpi"><small>Araç bekleyen</small><b>${base.filter(p => p.status === 'BEKLIYOR').length}</b><small>Ofis araç atayacak</small></div>
    <div class="kpi"><small>Yolda / teslimde</small><b>${base.filter(p => ['ATANDI', 'ALINDI', 'TESLIM'].includes(p.status)).length}</b><small>${base.filter(p => p.status === 'TESLIM').length} iş evrak bekliyor</small></div>
    <div class="kpi"><small>Tamamlandı</small><b>${n('kontrol')}</b><small>Evrak kontrolünüzü bekliyor</small></div>
    <div class="kpi"><small>Kapandı</small><b>${n('kapandi')}</b><small>Evrakı kontrol edilmiş</small></div></div>
  <div class="card">
    <div class="card-h"><h2>${ic('kayit')}İşler</h2><button class="btn cta" onclick="ui.pkDraft=null;pickupForm()">${ic('arti')}Yeni iş</button></div>
    <div class="row" style="justify-content:space-between;margin-bottom:10px">
      <div class="row">${Object.entries(MT_F).map(([k, [l]]) => `<button class="btn sm ${k === f ? 'primary' : 'ghost'}" onclick="ui.mtF='${k}';render()">${l} (${n(k)})</button>`).join('')}</div>
      <label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" style="width:auto" ${mineOnly ? 'checked' : ''} onchange="ui.mtMine=this.checked;render()"> Yalnızca benim işlerim</label></div>
    ${list.length ? `<div class="tbl"><table><thead><tr><th>No</th><th>Müşteri · güzergâh</th><th>Yük</th><th>Durum</th><th>Araç / şoför</th><th></th></tr></thead><tbody>${list.slice(0, 100).map(mtRow).join('')}</tbody></table></div>`
      : `<div class="empty">${ill('veri-yok', 112)}${f === 'kontrol' ? 'Evrak kontrolü bekleyen iş yok.' : 'Bu listede iş yok.'}${base.length ? '' : ' “Yeni iş” ile ilk işinizi açın.'}</div>`}
  </div>
  <p class="muted">${ic('kilit')}Akış: iş açılır → ofis araç atar → şoför yükü alır ve teslim eder → şoför imzalı evrakın fotoğrafını çeker ve iş “Tamamlandı” olur → siz evrakı kontrol edince iş “Kapandı” olur. Evrak eksik ya da hatalıysa gerekçeyle şoföre geri gönderebilirsiniz.</p>`;
}
function mtRow(p) {
  const ld = pickupLoad(p, VT.tir);
  return `<tr class="${['IPTAL', 'KAPANDI'].includes(p.status) ? 'dim' : ''}"><td><b>${esc(p.no)}</b><br><small class="muted">${fdt(p.createdAt)}${p.mtId !== st.me.id ? ' · ' + esc(p.mtName || '') : ''}</small></td>
    <td>${esc(p.customer)} ${prioTag(p.priority)}<br><small class="muted">${pkRoute(p)}</small></td>
    <td>${p.qty} × ${esc(pkKindName(p))} · ${fmt(p.l)}×${fmt(p.w)}×${fmt(p.h)} cm<br><small>${fmt(ld.kg)} kg${pkTags(p)}</small></td>
    <td>${pkBadge(p)}${p.status === 'BEKLIYOR' && p.reason ? `<br><small class="muted clamp2" title="${esc(p.reason)}">${esc(p.reason)}</small>` : ''}</td>
    <td>${p.plate ? `<b>${esc(p.plate)}</b>${p.driver ? '<br><small>' + esc(p.driver) + '</small>' : ''}` : '<span class="muted">—</span>'}</td>
    <td><div class="row" style="flex-wrap:nowrap">${p.status === 'TAMAMLANDI' ? `<button class="btn sm cta" onclick="docModal(${J(p.id)})">${ic('rapor-pdf')}Evrakı kontrol et</button>` : `<button class="btn sm" onclick="docModal(${J(p.id)})">Ayrıntı</button>`}
      ${['BEKLIYOR', 'ATANDI'].includes(p.status) && p.mtId === st.me.id ? `<button class="btn sm ghost" onclick="pickupCancel(${J(p.id)})">İptal</button>` : ''}${pkDeletable(p) ? `<button class="btn sm ghost" onclick="pickupDelete(${J(p.id)})">Sil</button>` : ''}</div></td></tr>`;
}
// İş ayrıntısı ve evrak kontrolü (MT ve ofis)
function docModal(id) {
  const p = pickupBy(id); if (!p) return;
  const s = !p.plate && p.shipId && typeof byId === 'function' ? byId(p.shipId) : null, plate = p.plate || (s && s.plate), driver = p.driver || (s && drvName(s));
  const docs = p.docs || [], can = p.status === 'TAMAMLANDI' && ['mt', 'ofis'].includes(st.me.role);
  openModal(`<div class="card-h"><div><h2>${ic('rapor-pdf')}${esc(p.no)} · ${esc(p.customer)}</h2><small>${pkRoute(p)}</small></div><div class="row">${pkBadge(p)}<button class="btn" onclick="closeModal()">Kapat</button></div></div>
  <dl class="kv"><dt>Yük</dt><dd>${p.qty} × ${esc(pkKindName(p))} · ${fmt(p.l)}×${fmt(p.w)}×${fmt(p.h)} cm · ${fmt(pickupLoad(p, VT.tir).kg)} kg${pkTags(p)}</dd>
    <dt>Araç</dt><dd>${plate ? esc(plate) + (driver ? ' · ' + esc(driver) : '') : '—'}</dd>
    ${p.contactName || p.contactPhone ? `<dt>Yetkili</dt><dd>${esc([p.contactName, p.contactPhone].filter(Boolean).join(' · '))}</dd>` : ''}
    ${p.note ? `<dt>Not</dt><dd>${esc(p.note)}</dd>` : ''}
    ${p.mtName ? `<dt>Müşteri temsilcisi</dt><dd>${esc(p.mtName)}</dd>` : ''}</dl>
  <h3 style="margin:16px 0 8px">Teslim evrakı</h3>
  ${docs.length ? docs.map((d, i) => `<div class="sub" style="margin-bottom:10px"><div class="row" style="justify-content:space-between"><b>${i === docs.length - 1 ? 'Son gönderim' : (i + 1) + '. gönderim'}${d.docNo ? ' · belge no ' + esc(d.docNo) : ''}</b><small class="muted">${esc(d.who)} · ${fdt(d.t)}</small></div>
    ${d.note ? `<p style="margin:6px 0">${esc(d.note)}</p>` : ''}
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:6px">${d.pages.map((g, k) => `<a href="${esc(g.url)}" target="_blank" rel="noopener" title="Sayfa ${k + 1} · SHA-256 ${esc(g.sha256 || '')}"><img src="${esc(g.url)}" alt="Evrak sayfa ${k + 1}" style="height:140px;border-radius:8px;border:1px solid var(--line)"></a>`).join('')}</div></div>`).join('')
    : `<p class="muted">${p.status === 'TESLIM' ? 'Şoförün evrakı işlemesi bekleniyor.' : 'Evrak, yük teslim edildikten sonra şoför tarafından işlenir.'}</p>`}
  ${p.docReturn && p.status === 'TESLIM' ? `<div class="flash warn">${ic('uyari')}Geri gönderildi: ${esc(p.docReturn.reason)} · ${esc(p.docReturn.who)}, ${fdt(p.docReturn.t)}</div>` : ''}
  ${can ? `<div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px"><button class="btn" onclick="docReturn(${J(p.id)})">${ic('sorun-uyari')}Eksik / hatalı · şoföre geri gönder</button><button class="btn cta" onclick="docClose(${J(p.id)})">${ic('tamam')}Evrak tamam · işi kapat</button></div>` : ''}
  ${p.closedAt ? `<p class="muted">${ic('tamam')}Kapandı: ${esc(p.closedBy || '')} · ${fdt(p.closedAt)}</p>` : ''}
  <h3 style="margin:16px 0 8px">Geçmiş</h3>
  <ul class="muted" style="margin:0;padding-left:18px">${(p.log || []).map(l => `<li>${fdt(l.t)} · ${esc(l.who)} · ${esc(l.msg)}</li>`).join('')}</ul>`);
}
async function docClose(id) {
  const note = prompt('Evrak kontrol edildi, iş kapatılacak. Not (isteğe bağlı):', '');
  if (note !== null && await pickupOp(id, 'close', { note })) closeModal();
}
async function docReturn(id) {
  const reason = prompt('Evrakta ne eksik ya da hatalı? (şoför görür)', '');
  if (reason === null) return; if (!reason.trim()) return toast('⚠ Gerekçe yazın.');
  if (await pickupOp(id, 'reopen', { reason })) closeModal();
}
async function saveRoute(id) {
  const s = byId(id), r = routeOf(s, { optimize: !!(ui.opt && ui.opt[id]) });
  if (r.bad && !confirm('Bu rotada kapasite ya da sıra ihlali var. Yine de kaydedilsin mi? (Yükleme planı ayrıca kontrol edilir.)')) return;
  const f = await dAct(id, 'route', { seq: r.seq.map(x => x.id), km: Math.round(r.km) });
  if (f && f.type !== 'err' && ui.opt) ui.opt[id] = false;
}
function closeReq(id, rid) { const note = prompt('Şoföre yanıt / alınan aksiyon (isteğe bağlı):', ''); if (note !== null) dAct(id, 'closeRequest', { rid, note }); }
async function pickupOp(id, op, data) {
  try { const r = await api('POST', `/api/pickups/${id}/${op}`, data || {}); if (r.errors) { toast('⚠ ' + r.errors.join(' ')); feedback('err'); return false; } toast('✓ Kaydedildi.'); await refresh(); return true; } catch (e) { return false; }
}
// sunucudaki kuralın aynısı: araçta / evrak sürecinde olan iş silinmez
const pkDeletable = p => st.me.role === 'ofis' ? (['BEKLIYOR', 'IPTAL', 'KAPANDI'].includes(p.status) || (p.status === 'TESLIM' && !p.mtId)) : st.me.role === 'mt' && p.mtId === st.me.id && ['BEKLIYOR', 'IPTAL'].includes(p.status);
function pickupDelete(id) {
  const p = pickupBy(id);
  if (confirm((p.docs || []).length ? `${p.no} · ${p.customer} kaydı ve teslim evrakı fotoğrafları silinsin mi? Bu işlem geri alınamaz.` : `${p.no} · ${p.customer} kaydı silinsin mi? Bu işlem geri alınamaz.`)) delReq('/api/pickups/' + id).then(okk => { if (okk && $('#modal') && !$('#modal').hidden) closeModal(); });
}
function pickupCancel(id) { const p = pickupBy(id), why = prompt(`${p.no} iptal edilsin mi? Gerekçe (isteğe bağlı):`, ''); if (why !== null) pickupOp(id, 'cancel', { reason: why }); }
function pickupSuggest(id) {
  const p = pickupBy(id), list = suggestPickup(p, st.shipments, st.products, st.pickups, st.settings);
  openModal(`<div class="card-h"><div><h2>${esc(p.no)} · araç seç</h2><small>${esc(p.customer)} · ${p.qty} parça · ${fmt(pickupLoad(p, VT.tir).kg)} kg</small></div><button class="btn" onclick="closeModal()">Kapat</button></div>
  <p class="muted">Araçlar uygunluk ve ek yola göre sıralandı. Uygun olmayan araçta nedeni yazar; güvenlik ve kapasite kuralları gevşetilmez.</p>
  ${list.length ? `<div class="tbl"><table><thead><tr><th>Araç</th><th>Durum</th><th>Sonuç</th><th>Rotada</th><th>Ek yol</th><th></th></tr></thead><tbody>${list.map(c => `<tr class="${c.ok ? '' : 'dim'}">
    <td><b>${esc(c.s.plate)}</b><br><small>${VT[c.s.vtype].name}</small></td><td>${badge(c.s.status)}</td>
    <td>${c.ok ? `<span class="tag t-st">${ic('tamam')}Uygun</span>` : c.why.map(w => `<small class="late-t">${ic('uyari')}${esc(w)}</small>`).join('<br>')}${c.notes.map(n => `<br><small class="muted">${ic('kilit')}${esc(n)}</small>`).join('')}</td>
    <td>${c.ok ? `${c.stopNo}. durak · ~${hhmm(c.eta)}` : '—'}</td><td>${c.addKm != null ? '+' + fmt(c.addKm) + ' km' : '—'}</td>
    <td>${c.ok ? `<button class="btn sm" onclick="pickupAssign(${J(p.id)},${J(c.s.id)},${c.notes.length ? 1 : 0})">Ata</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<div class="empty">Aktif araç yok. Talep beklemede kalır; yeni araç atandığında buradan seçebilirsiniz.</div>`}`);
}
async function pickupAssign(pid, sid, sealed) {
  const s = byId(sid);
  if (sealed && !confirm(`${s.plate} mühürlü. Alım noktasında mühür yetkili kişi tarafından açılacak, yeni mühür takılıp numarası şoför ekranından kaydedilecek. Onaylıyor musunuz?`)) return;
  if (await pickupOp(pid, 'assign', { shipId: sid })) closeModal();
}
function pickupForm() {
  const d = ui.pkDraft || (ui.pkDraft = { priority: 'NORMAL', kind: 'PALET', src: 'ADRES', mode: 'PARSIYEL', dest: st.me.role === 'mt' ? 'ADRES' : 'DEPO', qty: 1, l: 120, w: 80, h: 120, kg: 300, stack: true });
  const mt = st.me.role === 'mt', depo = d.src === 'DEPO';
  const radio = (k, v, l) => `<label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="pk${k}" style="width:auto" ${d[k] === v ? 'checked' : ''} onchange="ui.pkDraft.${k}=${J(v)};pickupForm()"> ${l}</label>`;
  const inp = (k, l, o) => `<div><label>${l}</label><input ${o || ''} value="${esc(d[k] ?? '')}" oninput="ui.pkDraft.${k}=this.value"></div>`;
  const chk = (k, l) => `<label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" style="width:auto" ${d[k] ? 'checked' : ''} onchange="ui.pkDraft.${k}=this.checked"> ${l}</label>`;
  openModal(`<div class="card-h"><h2>${ic('alim')}${mt ? 'Yeni iş' : 'Yeni alım talebi'}</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
  <form onsubmit="event.preventDefault();sendPickup()">
  <h3 style="margin:0 0 8px">Yük nereden çıkacak?</h3>
  <div class="row" style="gap:18px;margin-bottom:10px">${radio('src', 'ADRES', 'Müşteri adresinden alınacak (toplama)')}${radio('src', 'DEPO', 'Depodan çıkacak')}</div>
  <div class="grid g3">${inp('customer', mt ? 'Müşteri *' : 'Firma / kişi *', 'required maxlength="80"')}${depo ? '' : inp('address', 'Alım adresi', 'maxlength="160"') + inp('city', 'İl / ilçe', 'maxlength="40"') + `
    <div><label>Alım konumu (enlem, boylam) *</label><div class="row" style="flex-wrap:nowrap;gap:6px"><input value="${esc(d.loc ?? '')}" placeholder="38.4237, 27.1428" inputmode="decimal" oninput="ui.pkDraft.loc=this.value"><button type="button" class="btn sm" title="Haritadan seç / adresten bul" onclick="pickPickupLoc('loc')">${ic('konum')}</button></div></div>`}${inp('contactName', 'Yetkili kişi', 'maxlength="60"')}${inp('contactPhone', 'Telefon', 'type="tel" maxlength="20"')}
    ${inp('readyAt', 'Yük hazır olma saati', 'type="time"')}${inp('until', depo ? 'En geç çıkış saati' : 'En geç alım saati', 'type="time"')}
    <div><label>Öncelik</label><select onchange="ui.pkDraft.priority=this.value">${Object.entries(SEL.priority).map(([k, v]) => `<option value="${k}" ${d.priority === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
  <h3 style="margin:16px 0 8px">Yük</h3>
  <div class="grid g4"><div><label>Yük tipi *</label><select onchange="pkKind(this.value)">${Object.entries(SEL.pkKind).map(([k, v]) => `<option value="${k}" ${(d.kind || 'PALET') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    ${inp('qty', `${pkKindName(d)} adedi *`, 'type="number" min="1" max="500" required')}${inp('kg', 'Adet başına kg *', 'type="number" step="0.1" min="0" required')}${inp('serviceMin', 'Yükleme süresi (dk)', 'type="number" min="1" placeholder="' + ((st.settings && st.settings.route && st.settings.route.service) || ROUTE_DEF.service) + '"')}
    ${inp('l', 'Boy (cm) *', 'type="number" min="1" required')}${inp('w', 'En (cm) *', 'type="number" min="1" required')}${inp('h', 'Yükseklik (cm) *', 'type="number" min="1" required')}
    <div><label>ADR sınıfı</label><select onchange="ui.pkDraft.adr=this.value"><option value="">— tehlikeli değil —</option>${Object.entries(SEL.adr).map(([k, v]) => `<option value="${k}" ${d.adr === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
  <div class="row" style="margin-top:10px;gap:18px">${chk('stack', 'İstiflenebilir')}${chk('food', 'Gıda')}${chk('cold', 'Soğuk zincir (2–8 °C)')}</div>
  <h3 style="margin:16px 0 8px">Araç</h3>
  <div class="row" style="gap:18px">${radio('mode', 'PARSIYEL', SEL.pkMode.PARSIYEL)}${radio('mode', 'KOMPLE', SEL.pkMode.KOMPLE)}</div>
  <h3 style="margin:16px 0 8px">Yük nereye gidecek?</h3>
  <div class="row" style="gap:18px"><label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="pkd" style="width:auto" ${d.dest !== 'ADRES' ? 'checked' : ''} onchange="ui.pkDraft.dest='DEPO';pickupForm()"> Depoya (dönüşte)</label>
    <label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="pkd" style="width:auto" ${d.dest === 'ADRES' ? 'checked' : ''} onchange="ui.pkDraft.dest='ADRES';pickupForm()"> Başka bir adrese</label></div>
  ${d.dest === 'ADRES' ? `<div class="grid g3" style="margin-top:8px">${inp('destName', 'Varış firma / kişi', 'maxlength="80"')}<div><label>Varış konumu (enlem, boylam) *</label><div class="row" style="flex-wrap:nowrap;gap:6px"><input value="${esc(d.dloc ?? '')}" placeholder="38.4600, 27.2100" inputmode="decimal" oninput="ui.pkDraft.dloc=this.value"><button type="button" class="btn sm" title="Haritadan seç / adresten bul" onclick="pickPickupLoc('dloc')">${ic('konum')}</button></div></div>${inp('dUntil', 'En geç teslim saati', 'type="time"')}</div>` : ''}
  ${inp('note', 'Not (şoför görür)', 'maxlength="300"').replace('<div>', '<div style="margin-top:12px">')}
  <div id="pkErr"></div>
  <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn cta">${mt ? 'İşi oluştur' : 'Talebi oluştur ve araç öner'}</button></div></form>
  <p class="muted">${ic('konum')} düğmesiyle konumu haritada işaretleyin ya da adresten bulun. Google Haritalar’dan kopyalanan “38.4237, 27.1428” biçimi de kabul edilir.</p>`);
}
function pkKind(k) {
  const d = ui.pkDraft, v = PK_DEF[k]; d.kind = k;
  if (v) [d.l, d.w, d.h, d.kg, d.stack] = v;
  pickupForm();
}
async function sendPickup() {
  const d = Object.assign({}, ui.pkDraft), L1 = parseLoc(d.loc), L2 = parseLoc(d.dloc), e = [];
  if (d.src === 'DEPO') delete d.loc;
  else if (d.loc && !L1) e.push('Konumu “enlem, boylam” biçiminde girin (ör. 38.4237, 27.1428).');
  if (d.dest === 'ADRES' && !L2) e.push('Varış konumunu “enlem, boylam” biçiminde girin.');
  if (e.length) { $('#pkErr').innerHTML = `<div class="flash err" style="margin-top:12px">${e.map(esc).join('<br>')}</div>`; return; }
  if (L1) [d.lat, d.lng] = L1; if (L2) [d.dlat, d.dlng] = L2;
  delete d.loc; delete d.dloc;
  try {
    const r = await api('POST', '/api/pickups', d);
    if (r.errors) { $('#pkErr').innerHTML = `<div class="flash err" style="margin-top:12px">${r.errors.map(esc).join('<br>')}</div>`; return; }
    ui.pkDraft = null; closeModal(); toast(r.msg); await refresh();
  } catch (x) {}
}
function routeSettingsCard() {
  const S = st.settings || {}, dp = S.depot || {}, R = Object.assign({}, ROUTE_DEF, S.route);
  return `<div class="card"><div class="card-h"><h2>${ic('konum')}Depo ve rota ayarları</h2>${dp.lat != null ? '<span class="badge b-SEVK">Depo konumu girildi</span>' : '<span class="badge b-off">Depo konumu yok</span>'}</div>
  <form class="grid g4" onsubmit="event.preventDefault();saveRouteSettings(this)">
    <div><label>Depo adı</label><input name="name" value="${esc(dp.name || '')}" placeholder="Merkez depo" maxlength="60"></div>
    <div><label>Depo konumu (enlem, boylam)</label><div class="row" style="flex-wrap:nowrap;gap:6px"><input name="loc" id="depotLoc" value="${esc(locText(dp.lat, dp.lng))}" placeholder="38.4380, 27.2330" inputmode="decimal"><button type="button" class="btn sm" title="Haritadan seç / adresten bul" onclick="pickDepotLoc()">${ic('konum')}</button></div></div>
    <div><label>Ortalama hız (km/sa)</label><input name="speed" type="number" min="10" max="120" value="${R.speed}"></div>
    <div><label>Yol katsayısı (kuş uçuşu → yol)</label><input name="roadFactor" type="number" step="0.05" min="1" max="2.5" value="${R.roadFactor}"></div>
    <div><label>Varsayılan durak süresi (dk)</label><input name="service" type="number" min="1" max="240" value="${R.service}"></div>
    <div><label>Kamyon süre katsayısı (yol verisine)</label><input name="truckFactor" type="number" step="0.05" min="1" max="2" value="${R.truckFactor}"></div>
    <div style="display:flex;align-items:flex-end"><label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" name="returnDepot" style="width:auto" ${R.returnDepot !== false ? 'checked' : ''}> Depoya dönüş hesaba katılsın</label></div>
    <div style="display:flex;align-items:flex-end"><label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" name="autoAssign" style="width:auto" ${S.autoAssign ? 'checked' : ''}> Alımları otomatik ata (onaysız)</label></div>
    <div style="display:flex;align-items:flex-end"><button class="btn cta">Kaydet</button></div>
  </form>
  <p class="muted" style="margin-bottom:0"><span>${S.road ? 'Mesafe ve süre yol ağından (OSRM · OpenStreetMap, ücretsiz) alınır; dışarıya yalnızca koordinat gider. Kamyonlar binek araçtan yavaş olduğu için süre kamyon katsayısıyla çarpılır. Yol verisi alınamazsa ortalama hız ve yol katsayısı kullanılır.' : 'Mesafe kuş uçuşu × yol katsayısı, süre ortalama hızla tahmin edilir (yol ağı verisi kapalı).'}</span> <span>Canlı trafik verisi kullanılmaz. Otomatik atama yalnızca mühürsüz ve sorunsuz uygun araç varsa çalışır; mühürlü araca alım her zaman ofis onayıyla eklenir.</span></p></div>`;
}
async function saveRouteSettings(f) {
  const L1 = f.loc.value.trim() ? parseLoc(f.loc.value) : null;
  if (f.loc.value.trim() && !L1) return toast('⚠ Depo konumunu “enlem, boylam” biçiminde girin.');
  try {
    const r = await api('POST', '/api/settings/route', { name: f.name.value, lat: L1 ? L1[0] : null, lng: L1 ? L1[1] : null, speed: f.speed.value, roadFactor: f.roadFactor.value, service: f.service.value, truckFactor: f.truckFactor.value, returnDepot: f.returnDepot.checked, autoAssign: f.autoAssign.checked });
    if (r.errors) return toast('⚠ ' + r.errors.join(' ')); toast('✓ Rota ayarları kaydedildi.'); await refresh();
  } catch (e) {}
}
/* ---------- konum seçici: haritaya tıkla ya da adresten bul ----------
   o: { title, lat, lng, q (arama için adres), done(lat, lng), back() }. back, pencere kapanınca (kayıt ya da
   vazgeç) önceki ekranı / formu geri getirmek için çağrılır. */
const PICK = { map: null, mk: null, o: null, at: null };
function pickLoc(o) {
  PICK.o = o; PICK.at = o.lat != null && o.lng != null && Number.isFinite(+o.lat) && Number.isFinite(+o.lng) ? [+o.lat, +o.lng] : null;
  const geo = st.settings && st.settings.geocode;
  openModal(`<div class="card-h"><h2>${ic('konum')}${esc(o.title || 'Konum seç')}</h2><button class="btn" onclick="pickClose(false)">Vazgeç</button></div>
  ${geo ? `<form class="row" style="flex-wrap:nowrap;gap:8px;margin-bottom:8px" onsubmit="event.preventDefault();pickSearch(this.q.value)">
    <input name="q" value="${esc(o.q || '')}" placeholder="Adres, ilçe, il (ör. Atatürk Cad. 12 Bornova İzmir)" maxlength="200"><button class="btn">Adresten bul</button></form>
    <div id="pickRes"></div>` : ''}
  <div id="pickMap" class="map" data-noi18n style="height:min(52vh,420px)"></div>
  <div class="row" style="justify-content:space-between;margin-top:10px">
    <span class="muted" id="pickTxt">${PICK.at ? `Seçili: ${PICK.at[0].toFixed(6)}, ${PICK.at[1].toFixed(6)}` : 'Haritada noktaya tıklayın; işaret sürüklenerek düzeltilebilir.'}</span>
    <button class="btn cta" id="pickOk" onclick="pickClose(true)" ${PICK.at ? '' : 'disabled'}>Bu konumu kullan</button></div>
  ${geo ? '<p class="muted" style="margin-bottom:0">Adres arama OpenStreetMap Nominatim ile yapılır: yazdığınız adres metni bu servise gönderilir. Sonucu haritada kontrol edin; gerekirse işareti kapıya / rampaya sürükleyin.</p>' : ''}`);
  loadLeaflet().then(okk => {
    const el = document.getElementById('pickMap'); if (!el) return;
    if (!okk) { el.innerHTML = `<div class="empty">${ic('cevrimdisi')} Harita yüklenemedi (internet gerekli). Konumu elle “enlem, boylam” biçiminde girin.</div>`; return; }
    const dp = st.settings && st.settings.depot;
    PICK.map = L.map(el, { tap: false });
    baseLayers(PICK.map);
    PICK.mk = null;
    if (PICK.at) pickSet(PICK.at[0], PICK.at[1], 16);
    else PICK.map.setView(dp ? [dp.lat, dp.lng] : [39.0, 35.0], dp ? 11 : 6);
    PICK.map.on('click', e => pickSet(e.latlng.lat, e.latlng.lng));
    setTimeout(() => PICK.map && PICK.map.invalidateSize(), 50);
  });
}
function pickSet(lat, lng, zoom) {
  PICK.at = [+lat.toFixed(6), +lng.toFixed(6)];
  if (PICK.map) {
    if (!PICK.mk) { PICK.mk = L.marker(PICK.at, { draggable: true, keyboard: false }).addTo(PICK.map); PICK.mk.on('dragend', () => { const q = PICK.mk.getLatLng(); PICK.at = [+q.lat.toFixed(6), +q.lng.toFixed(6)]; pickShow(); }); }
    else PICK.mk.setLatLng(PICK.at);
    if (zoom) PICK.map.setView(PICK.at, zoom);
  }
  pickShow();
}
function pickShow() {
  const t = document.getElementById('pickTxt'), b = document.getElementById('pickOk');
  if (t) t.textContent = `Seçili: ${PICK.at[0].toFixed(6)}, ${PICK.at[1].toFixed(6)}`;
  if (b) b.disabled = false;
}
async function pickSearch(q) {
  const box = document.getElementById('pickRes'); if (!box) return;
  box.innerHTML = '<p class="muted">Aranıyor…</p>';
  try {
    const r = await api('GET', '/api/geocode?q=' + encodeURIComponent(q), null, false, 12000);
    if (r.errors) { box.innerHTML = `<div class="flash warn">${r.errors.map(esc).join('<br>')}</div>`; return; }
    if (!r.results.length) { box.innerHTML = '<div class="flash warn">Adres bulunamadı. Daha kısa yazmayı (ilçe, il) deneyin ya da haritadan işaretleyin.</div>'; return; }
    PICK.res = r.results;
    box.innerHTML = `<div class="stops" style="margin-bottom:8px">${r.results.map((x, i) => `<div class="list-item" style="cursor:pointer" onclick="pickSet(PICK.res[${i}].lat,PICK.res[${i}].lng,17)"><small data-noi18n>${esc(x.label)}</small></div>`).join('')}</div>`;
    pickSet(r.results[0].lat, r.results[0].lng, 17);
  } catch (e) { box.innerHTML = ''; }
}
function pickClose(save) {
  const o = PICK.o, at = PICK.at;
  if (PICK.map) { PICK.map.remove(); PICK.map = null; PICK.mk = null; }
  closeModal(); PICK.o = null;
  if (!o) return;
  if (save && at) o.done(at[0], at[1]);
  if (o.back) o.back();
}
// Kullanım yerleri
function pickPickupLoc(k) {
  const d = ui.pkDraft || {}, cur = parseLoc(d[k]) || [];
  pickLoc({ title: k === 'loc' ? 'Alım noktası konumu' : 'Varış konumu', lat: cur[0], lng: cur[1], q: k === 'loc' ? [d.address, d.city].filter(Boolean).join(', ') : d.destName || '',
    done: (lat, lng) => { ui.pkDraft[k] = `${lat}, ${lng}`; }, back: () => pickupForm() });
}
function pickDepotLoc() {
  const inp = document.getElementById('depotLoc'), cur = parseLoc(inp && inp.value) || [];
  const keep = inp ? inp.value : '';
  pickLoc({ title: 'Depo konumu', lat: cur[0], lng: cur[1], q: '',
    done: (lat, lng) => { const i = document.getElementById('depotLoc'); if (i) { i.value = `${lat}, ${lng}`; i.focus(); toast('Konum forma yazıldı; kaydetmek için “Kaydet”e basın.'); } }, back: () => { const i = document.getElementById('depotLoc'); if (i && !i.value) i.value = keep; } });
}
// Sipariş formu (yeni araç ve düzenleme): o → düzenlenen sipariş nesnesi, rr → formu yeniden çizen işlev
function pickOrderLoc(o, rr) {
  if (!o) return;
  pickLoc({ title: `Teslimat konumu${o.no ? ' · ' + o.no : ''}`, lat: o.lat, lng: o.lng, q: [o.address, o.district, o.city].filter(Boolean).join(', ') || o.shipToName || '',
    done: (lat, lng) => { o.lat = String(lat); o.lng = String(lng); }, back: rr });
}

// Ofis detay penceresindeki dağıtım bölümü
function dispatchPanel(s) {
  const pk = (st.pickups || []).filter(p => p.shipId === s.id), dv = s.orders.filter(o => o.delivered), reqs = s.requests || [];
  if (!isDone(s) && !s.driverUserId && !pk.length && !s.route) return '';
  return `<div class="sub" style="margin:14px 0"><h3 style="margin-top:0" class="ih">${ic('rota')}Dağıtım</h3>
    <div class="row" style="justify-content:space-between"><span>${drvName(s) ? 'Şoför: <b>' + esc(drvName(s)) + '</b>' : '<span class="muted">Şoför atanmadı</span>'}${s.times.departed ? ' · Yola çıkış ' + fdt(s.times.departed) : ''}${s.times.emptied ? ' · Boşaltıldı ' + fdt(s.times.emptied) : ''}</span>
      <div class="row">${s.status === 'SEVK' ? `<button class="btn sm" onclick="dAct(${J(s.id)},'depart')">Yola çıktı</button>` : ''}${YE.onRoad(s) ? `<button class="btn sm" onclick="markEmpty(${J(s.id)})">Boşaltıldı · beklemeye al</button>` : ''}<button class="btn sm ghost" onclick="closeModal();ui.dSel=${J(s.id)};go('dagitim')">Rotayı aç</button></div></div>
    ${s.emptyNote ? `<p class="muted" style="margin:6px 0 0">Boşaltma notu: ${esc(s.emptyNote)}</p>` : ''}
    ${isDone(s) ? `<p style="margin:8px 0 0">Teslimat: <b>${dv.length}/${s.orders.length}</b>${dv.length ? ' · ' + dv.map(o => `${esc(o.no)} ${podTag(o)} <small class="muted">(${fdt(o.delivered.t)}${o.delivered.note ? ' · ' + esc(o.delivered.note) : ''})</small>`).join(', ') : ''}</p>` : ''}
    ${(s.reseals || []).length ? `<p style="margin:8px 0 0">${ic('muhur')}Mühür değişimleri: ${s.reseals.map(r => `${esc(r.old)} → <b>${esc(r.no)}</b> <small class="muted">(${esc(r.at)} · ${esc(r.who)} · ${fdt(r.t)})</small>`).join(', ')}</p>` : ''}
    ${pk.length ? `<p style="margin:8px 0 0">${ic('alim')}Alımlar: ${pk.map(p => `${esc(p.no)} · ${esc(p.customer)} <span class="badge b-off">${PICKUP_STATUS[p.status]}</span>`).join(', ')}</p>` : ''}
    ${reqs.map(q => `<div class="row req" style="justify-content:space-between"><div><span class="tag t-adr">${DRIVER_REQ[q.type]}</span>${q.ref ? ' · ' + esc(q.ref) : ''} · <small>${esc(q.who)} · ${fdt(q.t)}${q.note ? ' · ' + esc(q.note) : ''}${q.open ? '' : ` · <b>Kapandı</b>${q.answer ? ': ' + esc(q.answer) : ''}`}</small></div>${q.open ? `<button class="btn sm" onclick="closeReq(${J(s.id)},${J(q.id)})">Yanıtla ve kapat</button>` : ''}</div>`).join('')}
  </div>`;
}

/* =================== ŞOFÖR EKRANI =================== */
function vDriver() {
  const mine = st.shipments;
  if (!mine.length) return `<div class="card"><div class="empty">${ill('bos-arac-listesi', 220)}Size atanmış araç yok. Ofis sizi bir araca şoför olarak atadığında rotanız burada görünür.</div></div>`;
  const active = mine.filter(s => YE.onRoad(s));
  if (!mine.find(s => s.id === ui.drSel)) ui.drSel = (active[0] || mine.find(s => !isDone(s)) || mine[mine.length - 1]).id;
  const s = byId(ui.drSel), r = routeOf(s), on = YE.onRoad(s), x = r.seq[0], l = r.legs[0];
  ui.mapData = r.seq.length ? mapData(r) : null;
  const pick = mine.length > 1 ? `<div class="grid g3 veh-pick" style="margin-bottom:16px">${[...mine].reverse().map(v => `<div class="list-item ${v.id === ui.drSel ? 'sel' : ''}" data-sid="${esc(v.id)}" data-st="${v.status}" onclick="ui.drSel=${J(v.id)};render()"><div><b>${esc(v.plate)}</b><br><small>${VT[v.vtype].name}</small></div>${badge(v.status)}</div>`).join('')}</div>` : '';
  const fresh = ui.routeAt && Date.now() - ui.routeAt < 60000;
  return `${pick}
  <div class="card">
    <div class="card-h"><div><h2>${ic('kamyon')}${esc(s.plate)}</h2><small>${VT[s.vtype].name} · ${s.orders.filter(o => o.delivered).length}/${s.orders.length} teslimat${isDone(s) && s.seal ? ' · Mühür ' + esc(((s.reseals || []).slice(-1)[0] || {}).no || s.seal) : ''}</small></div>${badge(s.status)}</div>
    ${on && YE.sealClosed(s) ? `<div class="flash">${ic('muhur')}Araç mühürlü. İlk durakta kapıyı açmadan önce mühür kontrolü istenecek.</div>` : ''}${on ? approvalBanner(s) : ''}
    ${fresh ? `<div class="flash warn fx">${ic('rota')}Rotanız ofis tarafından güncellendi. Durak sırasını kontrol edin.</div>` : ''}
    ${!on && !isDone(s) ? `<div class="flash">${ic('bekliyor')}Araç depoda yükleniyor (${STATUS[s.status]}). Sevke hazır olunca rotanız başlar; aşağıdaki sıra ön plandır.</div>` : ''}
    ${s.status === 'BOS' ? `<div class="flash ok">${ic('tamam')}Araç boşaltıldı · beklemede${s.times.emptied ? ' (' + fdt(s.times.emptied) + ')' : ''}.</div>` : ''}${YE.isClosed(s) && s.status !== 'BOS' ? `<div class="flash ${s.status === 'TESLIM' ? 'ok' : 'warn'}">${ic(s.status === 'TESLIM' ? 'tamam' : 'uyari')}<span>Sefer sonucu: <b>${STATUS[s.status]}</b></span></div>` : ''}
    <div class="row">${s.status === 'SEVK' ? `<button class="btn cta" onclick="dAct(${J(s.id)},'depart')">${ic('rota')}Yola çıktım</button>` : ''}
      ${on ? `<button class="btn" onclick="driverRequest(${J(s.id)})">${ic('sorun-uyari')}Ofise bildir</button><button class="btn" onclick="reqModal(${J(s.id)},'reqSeal')">${ic('muhur')}Mühür sorunu / değişimi</button>` : ''}
      ${['YOLDA', 'TESLIMATTA'].includes(s.status) ? `<button class="btn ${r.seq.length ? '' : 'primary'}" onclick="markEmpty(${J(s.id)})">${ic('bekliyor')}Araç boşaldı · beklemeye al</button>` : ''}</div>
  </div>
  ${r.warnings.length && on ? `<div class="flash warn">${r.warnings.map(w => ic('uyari') + esc(w)).join('<br>')}</div>` : ''}
  ${docWaitCard()}
  ${x ? nextStop(s, x, l, r.seq.length) : on ? `<div class="card"><div class="empty">${ill('yukleme-tamam', 220)}Tüm duraklar tamamlandı. Depoya dönüp “Araç boşaldı” ile kapatın.</div></div>` : ''}
  ${r.seq.length ? `<div class="card"><div class="card-h"><h2>${ic('konum')}Rota</h2><span class="muted">~${fmt(r.km)} km · bitiş ~${hhmm(r.end)}</span></div><div id="mapSlot" class="map"></div>
    <ol class="stops">${r.seq.map((y, i) => { const g = r.legs[i]; return `<li class="${i === 0 ? 'now' : ''}${g.late > 0.5 ? ' late' : ''}"><span class="rnum k-${y.kind}${y.prio === 'ACIL' ? ' acil' : ''}">${i + 1}</span><div><b>${esc(y.label)}</b> ${prioTag(y.prio)}<br><small>${KIND[y.kind]} · ~${hhmm(g.arr)}${win(y) !== '—' ? ' · pencere ' + win(y) : ''}${g.late > 0.5 ? ` · <span class="late-t">${Math.round(g.late)} dk geç</span>` : ''}</small></div></li>`; }).join('')}</ol></div>` : ''}
  ${loadCard(s)}`;
}
function nextStop(s, x, l, n) {
  const ref = stopRef(s, x) || {}, on = YE.onRoad(s);
  const addr = x.kind === 'X' ? [ref.destName, ref.destAddress].filter(Boolean).join(', ') : [ref.address, ref.district, ref.city].filter(Boolean).join(', ');
  const who = x.kind === 'D' ? [ref.contactName, ref.contactPhone] : x.kind === 'P' ? [ref.contactName, ref.contactPhone] : [];
  const what = x.kind === 'D' ? Object.entries(live(s).filter(u => u.order === ref.no).reduce((a, u) => { a[prod(u.pid).name] = (a[prod(u.pid).name] || 0) + 1; return a; }, {})).map(([k, v]) => `${v} × ${esc(k)}`).join(', ')
    : `${ref.qty} parça · ${fmt(ref.l)}×${fmt(ref.w)}×${fmt(ref.h)} cm · ${fmt(pickupLoad(ref, VT[s.vtype]).kg)} kg${ref.adr ? ' · ADR ' + esc(ref.adr) : ''}`;
  const note = x.kind === 'D' ? [ref.deliveryNote, ref.orderNote].filter(Boolean).join(' · ') : ref.note;
  const act = !on ? '' : x.kind === 'D' ? `<button class="btn cta lg" onclick="driverDeliver(${J(s.id)},${J(ref.no)})">${ic('tamam')}Teslim edildi</button>`
    : x.kind === 'P' ? `<button class="btn cta lg" onclick="driverPickup(${J(s.id)},${J(ref.id)})">${ic('alim')}Yük alındı</button>`
    : `<button class="btn cta lg" onclick="driverDrop(${J(s.id)},${J(ref.id)})">${ic('tamam')}Yükü bıraktım</button>`;
  return `<div class="card next-stop${x.prio === 'ACIL' ? ' acil' : ''}">
    <div class="card-h"><h2>${ic('konum')}Sıradaki durak · 1/${n}</h2><div class="row">${prioTag(x.prio)}<span class="badge b-ATANDI">${KIND[x.kind]}</span></div></div>
    <div class="ns-name">${esc(x.label)}</div>
    ${addr ? `<p class="muted" style="margin:4px 0 10px">${esc(addr)}</p>` : ''}
    <dl class="kv"><dt>Tahmini varış</dt><dd>${hhmm(l.arr)} · ${fmt(l.km)} km${l.late > 0.5 ? ` <span class="late-t">(${Math.round(l.late)} dk geç)</span>` : ''}</dd>
      <dt>Pencere</dt><dd>${win(x)}</dd>
      <dt>${x.kind === 'P' ? 'Alınacak' : x.kind === 'X' ? 'Bırakılacak' : 'Teslim edilecek'}</dt><dd>${what || '—'}</dd>
      ${who[0] || who[1] ? `<dt>Yetkili</dt><dd>${esc(who[0] || '')}${who[1] ? ` · <a href="tel:${esc(String(who[1]).replace(/[^\d+]/g, ''))}">${esc(who[1])}</a>` : ''}</dd>` : ''}
      ${x.kind === 'D' && ref.codAmount ? `<dt>Kapıda tahsilat</dt><dd>${fmt(ref.codAmount)} ${esc(ref.currency || '')}</dd>` : ''}
      ${note ? `<dt>Not</dt><dd>${esc(note)}</dd>` : ''}
      ${x.kind === 'P' && YE.onRoad(s) ? `<dt>Mühür</dt><dd>${ic('muhur')}Araç mühürlü: yük alındıktan sonra yeni mühür takın ve numarasını girin.</dd>` : ''}</dl>
    <div class="row" style="margin-top:14px">${act}<a class="btn" href="${esc(navUrl(x))}" target="_blank" rel="noopener">${ic('rota')}Navigasyonu aç</a>${on ? `<button class="btn" onclick="driverRequest(${J(s.id)},${J(x.kind === 'D' ? ref.no : ref.no || '')})">${ic('sorun-uyari')}Sorun bildir</button>` : ''}</div>
  </div>`;
}
function loadCard(s) {
  const left = s.orders.filter(o => !o.delivered), pk = (st.pickups || []).filter(p => p.shipId === s.id && p.status === 'ALINDI');
  if (!left.length && !pk.length) return '';
  return `<div class="card"><div class="card-h"><h2>${ic('palet')}Araçtaki yük</h2><span class="muted">${left.length} teslimat${pk.length ? ` · ${pk.length} alınan yük` : ''}</span></div>
  <div class="tbl"><table><thead><tr><th>Sipariş / alım</th><th>Alıcı</th><th>Yük</th></tr></thead><tbody>
  ${left.map(o => { const us = live(s).filter(u => u.order === o.no); return `<tr><td><b>${esc(o.no)}</b> ${prioTag(o.priority)}</td><td>${esc(o.shipToName || o.customer)}${o.city ? '<br><small class="muted">' + esc(o.city) + '</small>' : ''}</td><td>${us.length} birim · ${fmt(us.reduce((a, u) => a + prod(u.pid).kg, 0))} kg${us.some(u => prod(u.pid).adr) ? ' <span class="tag t-adr">ADR</span>' : ''}${us.some(u => prod(u.pid).fragile) ? ' <span class="tag t-fr">KIRILGAN</span>' : ''}</td></tr>`; }).join('')}
  ${pk.map(p => `<tr><td><b>${esc(p.no)}</b> <span class="tag t-st">ALIM</span></td><td>${esc(p.customer)} → ${esc(p.dest === 'ADRES' ? p.destName || 'varış adresi' : 'depo')}</td><td>${p.qty} parça · ${fmt(pickupLoad(p, VT[s.vtype]).kg)} kg</td></tr>`).join('')}
  </tbody></table></div></div>`;
}
// MT işi: yük bırakılınca teslim evrakı istenir
function driverDrop(sid, pid) { sealGate(sid, () => driverDropNow(sid, pid)); }
async function driverDropNow(sid, pid) {
  const f = await dAct(sid, 'drop', { pid });
  if (f && f.type !== 'err' && (pickupBy(pid) || {}).mtId) driverDoc(sid, pid);
}
function docWaitCard() {
  const list = (st.pickups || []).filter(p => p.mtId && p.status === 'TESLIM');
  if (!list.length) return '';
  return `<div class="card next-stop acil"><div class="card-h"><h2>${ic('rapor-pdf')}Evrak bekleyen işler</h2><span class="muted">${list.length} iş</span></div>
  <p class="muted" style="margin-top:0">Teslimden sonra imzalı irsaliye / teslim belgesinin fotoğrafını çekin. Evrak işlenince iş otomatik “Tamamlandı” olur.</p>
  ${list.map(p => { const s = byId(p.shipId); return `<div class="row req" style="justify-content:space-between"><div><b>${esc(p.no)}</b> · ${esc(p.customer)} → ${esc(p.dest === 'ADRES' ? p.destName || 'varış adresi' : 'depo')}${s ? ' · ' + esc(s.plate) : ''}
    ${p.docReturn ? `<br><small class="late-t">${ic('uyari')}Evrak geri gönderildi: ${esc(p.docReturn.reason)} (${esc(p.docReturn.who)})</small>` : ''}</div>
    <button class="btn cta" onclick="driverDoc(${J(p.shipId)},${J(p.id)})">${ic('kamera')}Evrak işle</button></div>`; }).join('')}</div>`;
}
function driverDoc(sid, pid) {
  const p = pickupBy(pid); ui.doc = { sid, pid, pages: (ui.doc && ui.doc.pid === pid ? ui.doc.pages : []), docNo: (ui.doc && ui.doc.pid === pid ? ui.doc.docNo : ''), note: (ui.doc && ui.doc.pid === pid ? ui.doc.note : '') };
  const D = ui.doc;
  openModal(`<div class="card-h"><div><h2>${ic('rapor-pdf')}Teslim evrakı · ${esc(p.no)}</h2><small>${esc(p.customer)} → ${esc(p.dest === 'ADRES' ? p.destName || 'varış adresi' : 'depo')}</small></div><button class="btn" onclick="closeModal()">Sonra</button></div>
  ${p.docReturn ? `<div class="flash warn">${ic('uyari')}Evrak geri gönderildi: ${esc(p.docReturn.reason)}</div>` : ''}
  <p class="muted" style="margin-top:0">İmzalı irsaliye / teslim belgesinin okunaklı fotoğrafını çekin (en çok 4 sayfa).</p>
  <div class="row" style="gap:8px;flex-wrap:wrap">${D.pages.map((u, i) => `<div style="position:relative"><img src="${u}" alt="Sayfa ${i + 1}" style="height:110px;border-radius:8px;border:1px solid var(--line)"><button class="btn sm ghost" style="position:absolute;top:4px;right:4px" title="Kaldır" onclick="ui.doc.pages.splice(${i},1);driverDoc(${J(sid)},${J(pid)})">${ic('kapat')}</button></div>`).join('')}
    ${D.pages.length < 4 ? `<button class="btn" onclick="pickPhoto(d=>{ui.doc.pages.push(d);driverDoc(${J(sid)},${J(pid)})})">${ic('kamera')}${D.pages.length ? 'Sayfa ekle' : 'Fotoğraf çek'}</button>${st.demo ? `<button class="btn sm ghost" onclick="ui.doc.pages.push(demoPhoto(${J('TESLİM EVRAKI\n' + p.no)}));driverDoc(${J(sid)},${J(pid)})">Demo fotoğraf</button>` : ''}` : ''}</div>
  <div class="grid g2" style="margin-top:12px"><div><label>Belge no (irsaliye / CMR)</label><input maxlength="40" value="${esc(D.docNo)}" oninput="ui.doc.docNo=this.value"></div>
    <div><label>Not (teslim alan, eksik vb.)</label><input maxlength="300" value="${esc(D.note)}" oninput="ui.doc.note=this.value"></div></div>
  <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn cta lg" ${D.pages.length ? '' : 'disabled'} onclick="sendDoc()">${ic('tamam')}Evrakı kaydet · işi tamamla</button></div>`);
}
async function sendDoc() {
  const D = ui.doc; if (!D || !D.pages.length) return toast('⚠ İmzalı teslim belgesinin fotoğrafını ekleyin.');
  const f = await dAct(D.sid, 'podoc', { pid: D.pid, photos: D.pages, docNo: D.docNo, note: D.note });
  if (f && f.type !== 'err') { ui.doc = null; closeModal(); }
}
/* Teslim anında mühür kontrolü: araç mühürlüyken ilk işlemden önce mühür numarası okunur, sağlamlığı işaretlenir, fotoğrafı çekilir.
   Numara uyuşmaz ya da mühür kırıksa açıklama zorunludur; durum ofise bildirilir ve teslimata devam edilir. */
function sealGate(id, then) {
  const s = byId(id); if (!s || !YE.sealClosed(s)) return then();
  ui.sv = { id, then, photo: null, intact: true };
  openModal(`<div class="card-h"><h2>${ic('muhur')}Mühür kontrolü · ${esc(s.plate)}</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
  <p class="muted" style="margin-top:0">Kapıyı açmadan önce mührün numarasını okutun ya da yazın, sağlam olup olmadığını işaretleyin ve fotoğrafını çekin. Sonra mührü açıp teslimata geçin.</p>
  <form onsubmit="event.preventDefault();sendSealVerify(this)">
    <label>Mühür numarası</label><div class="scan"><input name="no" autocapitalize="characters" required><button type="button" class="btn" onclick="camScan(c=>{document.querySelector('#modal [name=no]').value=c})" aria-label="Kamerayla okut">${ic('kamera-kanit')}</button></div>
    <label style="margin-top:10px">Mühür durumu</label><div class="row"><label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="intact" value="1" checked style="width:auto"> Sağlam</label><label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="intact" value="0" style="width:auto"> Kırık / hasarlı</label></div>
    <label style="margin-top:10px">Açıklama (numara uyuşmuyorsa ya da mühür hasarlıysa zorunlu)</label><input name="note" maxlength="300">
    <div class="row" style="margin-top:12px"><button type="button" class="btn sm" onclick="pickPhoto(d=>{ui.sv.photo=d;document.getElementById('svph').textContent='Fotoğraf eklendi'})">${ic('kamera')} Mühür fotoğrafı (zorunlu)</button><small id="svph" class="muted"></small></div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn cta">Mührü kaydet ve aç</button></div>
  </form>`);
}
async function sendSealVerify(f) {
  const v = ui.sv; if (!v) return; if (!v.photo) return toast('⚠ Mührün fotoğrafını çekin.');
  const fl = await dAct(v.id, 'sealVerify', { no: f.no.value, intact: f.intact.value === '1', note: f.note.value, photo: v.photo });
  if (!fl || fl.type === 'err') return;
  closeModal(); ui.sv = null; v.then();
}
function driverDeliver(id, no) { sealGate(id, () => podModal(id, no)); }
function driverPickup(id, pid) { sealGate(id, () => driverPickupNow(id, pid)); }
function driverPickupNow(id, pid) {
  const p = pickupBy(pid), seal = prompt(`${p.no} · ${p.customer}\nYük alındıktan sonra araca takılan YENİ mühür numarası:`, '');
  if (seal === null) return; if (!seal.trim()) return toast('⚠ Yeni mühür numarası zorunlu.');
  dAct(id, 'pickup', { pid, newSeal: seal });
}
function driverRequest(id, ref) {
  const s = byId(id);
  openModal(`<div class="card-h"><h2>Ofise bildir · ${esc(s.plate)}</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
  <form onsubmit="event.preventDefault();sendDriverReq(${J(id)},this)">
    <label>Konu</label><div class="row">${Object.entries(DRIVER_REQ).map(([k, v], i) => `<label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="type" value="${k}" ${i ? '' : 'checked'} style="width:auto"> ${v}</label>`).join('')}</div>
    <label style="margin-top:12px">Durak / sipariş</label><input name="ref" value="${esc(ref || '')}" maxlength="40" placeholder="ör. SIP-1001">
    <label style="margin-top:12px">Açıklama</label><input name="note" maxlength="300" placeholder="ör. alıcı 14:00'ten sonra teslim almak istiyor">
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn cta">Gönder</button></div>
  </form>`);
}
async function sendDriverReq(id, f) { const r = await dAct(id, 'request', { type: f.type.value, ref: f.ref.value, note: f.note.value }); if (r && r.type !== 'err') closeModal(); }

/* =================== ZEBRA GK420d ETİKET YAZDIRMA ===================
   GK420d: 203 dpi (8 nokta/mm), en fazla 104 mm baskı genişliği, direkt termal (ribbon yok).
   Üç yol: (1) tarayıcıdan yazdırma: sayfa boyutu etiket boyutuna eşitlenir, her etiket bir sayfa;
   (2) ZPL dosyası: yazıcının kendi dili, sürücüsüz ve en keskin baskı; (3) Zebra Browser Print ile doğrudan gönderim. */
const LBL = { '100x150': [100, 150], '100x100': [100, 100], '102x76': [102, 76], '100x50': [100, 50] };
const LBL_NAME = { '100x150': '100 × 150 mm (4×6″ · kargo / SSCC)', '100x100': '100 × 100 mm', '102x76': '102 × 76 mm (4×3″)', '100x50': '100 × 50 mm' };
const LBL_METHOD = { tarayici: 'Tarayıcıdan yazdır (Zebra sürücüsü)', zpl: 'ZPL dosyası indir', browserprint: 'Zebra Browser Print ile doğrudan gönder' };
const lblCfg = () => Object.assign({ size: '100x150', method: 'tarayici', darkness: 0 }, st && st.settings && st.settings.label);
// ZPL'nin yerleşik yazı tipinde Türkçe harfler güvenilir değil: eşdeğer Latin harfe çevrilir; ^ ~ komut karakterleri atılır
const TRX = { ç: 'c', Ç: 'C', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I', ö: 'o', Ö: 'O', ş: 's', Ş: 'S', ü: 'u', Ü: 'U', '×': 'x', '·': '-', '–': '-', '—': '-', '’': "'", '‘': "'", '“': '"', '”': '"', '…': '...', '°': ' ', '″': '"' };
const zt = v => String(v ?? '').replace(/[çÇğĞıİöÖşŞüÜ×·–—’‘“”…°″]/g, c => TRX[c]).replace(/[\^~\\]/g, ' ').replace(/[^\x20-\x7e]/g, '?');
function zplLabel(s, u, size, dk) {
  const [W, H] = LBL[size], pw = W * 8, ll = H * 8, m = 24, cw = pw - 2 * m, big = H >= 100, mid = H >= 76;
  const p = prod(u.pid), o = s.orders.find(x => x.no === u.order) || {};
  const T = (y, h, t, al) => `^FO${m},${y}^A0N,${h},${h}^FB${cw},1,0,${al || 'L'}^FD${zt(t)}^FS\n`;
  let z = `^XA^CI28^PW${pw}^LL${ll}^LH0,0^LS0^MTD^MNY^PON^PR4${dk ? '^MD' + dk : ''}\n`, y = m;
  z += T(y, big ? 46 : 34, p.name); y += big ? 56 : 40;
  z += T(y, big ? 30 : 24, `${u.order} - ${o.shipToName || o.customer || ''}`); y += big ? 38 : 30;
  z += T(y, big ? 28 : 22, `Arac: ${s.plate}   ${fmt(p.kg)} kg   ${p.l}x${p.w}x${p.h} cm`); y += big ? 38 : 28;
  const sib = live(s).filter(x => x.order === u.order), k = sib.indexOf(u) + 1;
  const tags = [!big && `${k}/${sib.length}`, p.adr && 'ADR ' + p.adr + (p.unNo ? ' UN' + p.unNo : ''), p.fragile && 'KIRILGAN', p.stack === false && 'ISTIFLENMEZ', o.stopSeq && 'DURAK ' + o.stopSeq, o.priority === 'ACIL' && 'ACIL'].filter(Boolean);
  if (mid && tags.length) {
    let x = m; const th = big ? 44 : 36;
    tags.forEach(t => { const w = zt(t).length * (big ? 19 : 16) + 24; if (x + w > pw - m) return; z += `^FO${x},${y}^GB${w},${th},${th}^FS^FO${x + 12},${y + 8}^A0N,${th - 14},${th - 14}^FR^FD${zt(t)}^FS\n`; x += w + 10; });
    y += th + 12;
  }
  if (big) {
    z += `^FO${m},${y}^GB${cw},3,3^FS\n`; y += 14;
    z += T(y, 26, 'TESLIM'); y += 30;
    z += T(y, 34, o.shipToName || o.customer || ''); y += 42;
    const ad = [o.address, o.district, o.city].filter(Boolean).join(', ');
    if (ad) { z += `^FO${m},${y}^A0N,26,26^FB${cw},2,4,L^FD${zt(ad)}^FS\n`; y += 64; }
  }
  if (big) { y += 16; z += T(y, 92, u.order, 'C'); y += 100; z += T(y, 44, `${k} / ${sib.length}`, 'C'); y += 54; }
  const hri = u.sscc ? `(00) ${u.sscc[0]} ${u.sscc.slice(1, 17)} ${u.sscc[17]}` : u.code;
  const mods = u.sscc ? 156 : 11 * (u.code.length + 2) + 13, by = Math.max(2, Math.min(4, Math.floor((cw - 40) / mods)));
  const bx = Math.max(m, Math.round((pw - mods * by) / 2)), hh = big ? 40 : 30;
  const top = big ? ll - m - hh - 230 - (u.sscc ? 34 : 0) : y + 4;
  const bh = Math.max(60, Math.min(big ? 230 : 200, ll - top - hh - m - (u.sscc ? 30 : 0) - 8));
  let by0 = top;
  if (u.sscc) { z += T(by0, 26, 'SSCC', 'C'); by0 += 32; }
  z += `^FO${bx},${by0}^BY${by},3,${bh}^BCN,${bh},N,N,N${u.sscc ? '' : ',A'}^FD${u.sscc ? '>;>800' + u.sscc : zt(u.code)}^FS\n`;
  z += T(by0 + bh + 8, hh, hri, 'C');
  return z + '^PQ1^XZ\n';
}
const zplAll = (s, c) => live(s).map(u => zplLabel(s, u, c.size, c.darkness)).join('');
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type || 'application/octet-stream' })); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
// Zebra Browser Print (bilgisayara kurulan ücretsiz Zebra uygulaması) yerel adresinden varsayılan yazıcıya gönderir
async function zebraSend(zpl) {
  const to = ms => window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
  for (const b of ['https://localhost:9101', 'http://localhost:9100']) {
    try {
      const r = await fetch(b + '/default?type=printer', { signal: to(2500) }); if (!r.ok) continue;
      const t = (await r.text()).trim(); if (!t) continue;
      const w = await fetch(b + '/write', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ device: JSON.parse(t), data: zpl }), signal: to(10000) });
      if (w.ok) return true;
    } catch (e) {}
  }
  return false;
}
async function printLabels(id, how) {
  const s = byId(id); if (!s) return;
  const c = lblCfg(); how = how || c.method;
  if (how === 'tarayici') return printLabelsBrowser(s, c);
  const zpl = zplAll(s, c), n = live(s).length, name = `yoyo-etiket-${s.plate.replace(/\s+/g, '')}-${c.size}.zpl`;
  if (how === 'browserprint') {
    toast('Zebra yazıcıya gönderiliyor…');
    if (await zebraSend(zpl)) return toast(`✓ ${n} etiket Zebra yazıcıya gönderildi.`);
    toast('⚠ Zebra Browser Print bulunamadı ya da yazıcı seçili değil; ZPL dosyası indiriliyor.');
  }
  download(name, zpl);
  if (how === 'zpl') toast(`✓ ${n} etiketlik ZPL dosyası indirildi.`);
}
function printLabelsBrowser(s, c) {
  const [W, H] = LBL[c.size], a = $('#printArea'), units = live(s), big = H >= 100, bh = big ? 34 : H >= 76 ? 22 : 16;
  let ps = document.getElementById('lblPage'); if (!ps) { ps = document.createElement('style'); ps.id = 'lblPage'; document.head.appendChild(ps); }
  ps.textContent = `@media print{@page{size:${W}mm ${H}mm;margin:0}body.print-labels #printArea .label{width:${W}mm;height:${H}mm;margin:0;border:0;padding:3mm 4mm;display:flex;flex-direction:column;page-break-after:always;break-after:page;font-size:${big ? 13 : 10}px;overflow:hidden}body.print-labels #printArea .label svg{width:100%;height:${bh}mm;margin-top:auto}}`;
  a.innerHTML = units.map((u, i) => { const p = prod(u.pid), o = s.orders.find(x => x.no === u.order) || {};
    return `<div class="label${u.sscc ? ' gs1' : ''}"><b style="font-size:1.35em">${esc(p.name)}</b><span>${esc(u.order)} · ${esc(o.shipToName || o.customer || '')}</span><span>Araç: ${esc(s.plate)} · ${fmt(p.kg)} kg · ${p.l}×${p.w}×${p.h} cm</span>
      <span>${p.adr ? '<b>[ADR ' + esc(p.adr) + ']</b> ' : ''}${p.fragile ? '<b>[KIRILGAN]</b> ' : ''}${o.stopSeq ? '<b>[DURAK ' + o.stopSeq + ']</b>' : ''}</span>
      ${big ? `<span style="border-top:1px solid #000;margin-top:4px;padding-top:4px">Teslim: <b>${esc(o.shipToName || o.customer || '')}</b>${o.city ? ' · ' + esc(o.city) : ''}</span>` : ''}
      ${u.sscc ? '<div class="lbl-k">SSCC</div>' : ''}<svg id="bc${i}"></svg><div style="text-align:center;font:bold 1.1em monospace">${esc(u.sscc ? ssccText(u.sscc) : u.code)}</div></div>`; }).join('');
  if (window.JsBarcode) units.forEach((u, i) => { try {
    if (u.sscc) JsBarcode('#bc' + i, '00' + u.sscc, { format: 'CODE128', ean128: true, displayValue: false, height: 80, margin: 0 });
    else JsBarcode('#bc' + i, u.code, { format: 'CODE128', displayValue: false, height: 80, margin: 0 });
  } catch (e) {} });
  else toast('Barkod çizimi için internet gerekli; etiketlerde yalnızca kod yazısı basılacak.');
  document.body.classList.add('print-labels'); setTimeout(() => { window.print(); document.body.classList.remove('print-labels'); }, 150);
}
function labelCard() {
  const c = lblCfg();
  return `<div class="card"><div class="card-h"><h2>${ic('yazici')}Etiket yazıcısı · Zebra GK420d</h2><span class="badge b-SEVK">203 dpi · direkt termal</span></div>
  <form class="grid g4" onsubmit="event.preventDefault();saveLabel(this)">
    <div><label>Etiket boyutu</label><select name="size">${Object.entries(LBL_NAME).map(([k, v]) => `<option value="${k}" ${c.size === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div><label>Yazdırma yöntemi</label><select name="method">${Object.entries(LBL_METHOD).map(([k, v]) => `<option value="${k}" ${c.method === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div><label>Koyuluk düzeltmesi (ZPL · −30…30)</label><input name="darkness" type="number" min="-30" max="30" value="${c.darkness || 0}"></div>
    <div style="display:flex;align-items:flex-end;gap:8px"><button class="btn cta">Kaydet</button><button type="button" class="btn ghost" onclick="testLabel()">${ic('yazici')}Test etiketi</button></div>
  </form>
  <details class="isec" style="margin-top:12px"><summary><b>Kurulum notları</b><span class="muted">GK420d</span></summary><div style="padding:0 16px 12px">
    <ol style="margin:0;padding-left:18px;line-height:1.6">
      <li>Etiketi yazıcıya taktıktan sonra <b>kalibrasyon</b> yapın: yeşil düğmeye basılı tutun, iki kez yanıp sönünce bırakın.</li>
      <li><b>Tarayıcıdan yazdır</b>: Zebra sürücüsünde (ZDesigner GK420d) kâğıt boyutunu seçilen etiketle aynı yapın, yazdırma penceresinde ölçeği <b>%100 / Gerçek boyut</b> ve kenar boşluğunu <b>Yok</b> seçin.</li>
      <li><b>ZPL dosyası</b>: sürücüsüz, en keskin baskı. Dosyayı Zebra Setup Utilities → “Open Communication With Printer” ile ya da Mac/Linux’ta <code>lp -d YAZICI_ADI -o raw dosya.zpl</code> ile gönderin.</li>
      <li><b>Zebra Browser Print</b>: Zebra’nın ücretsiz uygulamasını kurun, varsayılan yazıcıyı seçin ve bu siteye izin verin; etiketler tek tıkla basılır. Bulunamazsa ZPL dosyası iner.</li>
      <li>GK420d direkt termal yazar: termal etiket kullanın (ribbon gerekmez). SSCC etiketleri GS1-128, iç kodlar Code 128 basılır; Türkçe harfler ZPL’de Latin karşılığıyla yazılır.</li>
    </ol></div></details></div>`;
}
async function saveLabel(f) {
  try { const r = await api('POST', '/api/settings/label', { size: f.size.value, method: f.method.value, darkness: +f.darkness.value || 0 });
    if (r.errors) return toast('⚠ ' + r.errors.join(' ')); toast('✓ Etiket ayarları kaydedildi.'); await refresh(); } catch (e) {}
}
function testLabel() {
  const s = { id: 'TEST', plate: '34 TEST 01', vtype: 'tir', orders: [{ no: 'TEST-1', customer: 'YOYO Test', city: 'İzmir', stopSeq: 1 }],
    units: [{ code: 'TEST-1-001', pid: (st.products[0] || {}).id, order: 'TEST-1', sscc: '086912345600000013' }] };
  const c = lblCfg();
  if (c.method === 'tarayici') return printLabelsBrowser(s, c);
  const z = zplAll(s, c);
  if (c.method === 'browserprint') return zebraSend(z).then(okk => { if (okk) toast('✓ Test etiketi gönderildi.'); else { toast('⚠ Zebra Browser Print bulunamadı; test ZPL dosyası indiriliyor.'); download('yoyo-test-etiketi.zpl', z); } });
  download('yoyo-test-etiketi.zpl', z);
}

/* ---------- rapor: dağıtım başarı ölçütleri ---------- */
function distReport(all) {
  const ds = all.filter(s => s.times.departed), pk = st.pickups || [];
  if (!ds.length && !pk.length) return '';
  const tm = t => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };
  const od = all.flatMap(s => s.orders.filter(o => o.delivered && !o.delivered.bulk));
  const timed = od.filter(o => o.exactTime || o.windowEnd), onTime = timed.filter(o => { const due = o.exactTime ? YE.hm(o.exactTime) + 15 : YE.hm(o.windowEnd); return tm(o.delivered.t) <= due; });
  const urg = timed.filter(o => o.priority === 'ACIL'), urgOk = urg.filter(o => onTime.includes(o));
  const dur = all.filter(s => s.times.departed && s.times.emptied).map(s => mins(s.times.departed, s.times.emptied));
  const done = pk.filter(p => ['ALINDI', 'TESLIM', 'TAMAMLANDI', 'KAPANDI'].includes(p.status)).length, wait = pk.filter(p => p.status === 'BEKLIYOR').length;
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  return `<div class="card"><div class="card-h"><h2>${ic('rota')}Dağıtım ve Alım</h2><span class="muted">Teslim saatleri cihaz saatiyle karşılaştırılır</span></div>
  <div class="grid g4">
    <div class="kpi"><small>Zamanında teslim</small><b>${timed.length ? pct(onTime.length / timed.length) : '—'}</b><small>${onTime.length}/${timed.length} saatli teslimat</small></div>
    <div class="kpi"><small>Acil teslimat başarısı</small><b>${urg.length ? pct(urgOk.length / urg.length) : '—'}</b><small>${urgOk.length}/${urg.length} acil sipariş</small></div>
    <div class="kpi"><small>Ort. dağıtım süresi</small><b>${dur.length ? fmt(avg(dur)) : '—'} dk</b><small>Yola çıkıştan boşaltılmaya · ${dur.length} araç</small></div>
    <div class="kpi"><small>Yük alımı</small><b>${done}</b><small>${wait ? wait + ' talep araç bekliyor' : 'Bekleyen talep yok'}</small></div>
  </div></div>`;
}
