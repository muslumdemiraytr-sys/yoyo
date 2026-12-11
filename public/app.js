/* YOYO – istemci uygulaması (ofis / yüklemeci / forklift / şoför) */
'use strict';
const { VT, STATUS, PHOTO_STAGES, TOL, norm, fmt, pct, pendingPhoto, makePlan, gs1Check, isSSCC, scanKey, ssccText, live, openIssues, ISSUE, INFO_GROUPS, INFO_FIELDS, ORDER_GROUPS, ORDER_FIELDS, LINE_FIELDS, SEL, cleanInfo, validateInfo, cleanOrderInfo, cleanLineInfo, validateOrders, PRODUCT_GROUPS, PRODUCT_FIELDS, cleanProduct, validateProduct, palletQty,
  isDone, routeFor, suggestPickup, hhmm, hasLoc, PICKUP_STATUS, DRIVER_REQ, pickupLoad, ROUTE_DEF } = YE;
const STEPS = ['Atama', 'Barkod Doğrulama', 'Yükleme', 'Kantar', 'Mühür', 'Sevke Hazır', 'Dağıtım'];
const STEPIC = ['kamyon', 'barkod-okut', 'forklift', 'kantar', 'muhur', 'sevk-tamam', 'rota'];
const STEPIDX = { PLANLANDI: 0, ATANDI: 1, HAZIR: 1, YUKLENIYOR: 2, YUKLENDI: 3, TARTILDI: 4, SEVK: 6, YOLDA: 6, TESLIMATTA: 6, TESLIM: 7, KISMI: 7, TESLIM_EDILEMEDI: 7, IADE: 7, BOS: 7, IPTAL: 0 };
const ROLE = { ofis: 'Ofis', mt: 'Müşteri Temsilcisi', yuklemeci: 'Yüklemeci', forklift: 'Forklift Operatörü', sofor: 'Şoför' };
const TABS = { sofor: [['rota', 'Rotam'], ['yardim', 'Nasıl kullanılır?']], ofis: [['ofis', 'Ofis Paneli'], ['dagitim', 'Dağıtım ve Alım'], ['rapor', 'Raporlar'], ['yardim', 'Nasıl kullanılır?']], yuklemeci: [['gorev', 'Görevlerim'], ['yardim', 'Nasıl kullanılır?']], forklift: [['forklift', 'Forklift Ekranı'], ['yardim', 'Nasıl kullanılır?']], mt: [['mt', 'İşlerim'], ['yardim', 'Nasıl kullanılır?']] };

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const J = v => esc(JSON.stringify(v)); // onclick içinde güvenli değer
const LOC = (window.I18N && I18N.loc) || 'tr-TR';
const fdt = t => t ? new Date(t).toLocaleString(LOC, { dateStyle: 'short', timeStyle: 'medium' }) : '—';
const mins = (a, b) => a && b ? Math.round((b - a) / 60000) : null;

let st = null;        // sunucudan gelen görünüm
let ui = { tab: null, shipSel: null, flSel: null, flash: null, tmp: {}, draft: null, preview: null, draftErr: null };
let pendingRender = false, es = null;

/* ---------- sunucu ile iletişim ---------- */
async function api(method, url, data, quiet, ms) {
  let r;
  try {
    r = await fetch(url, { method, credentials: 'same-origin', signal: ms && window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data ? JSON.stringify(data) : undefined });
  } catch (e) { if (!quiet) toast('Sunucuya ulaşılamıyor. Wi-Fi bağlantısını kontrol edin.'); e.offline = true; throw e; }
  if (r.status === 401 && url !== '/api/login') { st = null; showLogin(); throw new Error('auth'); }
  const j = await r.json().catch(() => ({}));
  // PIN'i ofis tarafından belirlenen hesap: önce kendi PIN'ini belirlemeli (sunucu kuralı) → PIN ekranı
  if (r.status === 403 && j.mustChangePin) { if (st && st.me) { st.me.mustChangePin = true; safeRender(); } throw new Error('pin'); }
  if (!r.ok) { if (!(quiet && r.status >= 500)) toast(j.error || 'İstek başarısız'); const e = new Error(j.error || r.status); e.status = r.status; throw e; }
  return j;
}
let seenIssues = null; // ofis: yeni saha sorunlarını bildirmek için
async function refresh() {
  st = await api('GET', '/api/state');
  applyPending();
  dispatchNotify();
  roadSync();
  if (st.me.role === 'ofis') {
    const now = new Set(st.shipments.flatMap(s => openIssues(s).map(u => s.id + '|' + u.code)));
    if (seenIssues) { const fresh = st.shipments.flatMap(s => openIssues(s).filter(u => !seenIssues.has(s.id + '|' + u.code)).map(u => `${s.plate} · ${u.code} (${ISSUE[u.issue.type]})`));
      if (fresh.length) { toast('⚠ Sahadan sorun bildirildi: ' + fresh.join(', ')); feedback('warn'); } }
    seenIssues = now;
  }
  if (!ui.tab || !TABS[st.me.role].some(t => t[0] === ui.tab)) ui.tab = TABS[st.me.role][0][0];
  safeRender();
}
function connectLive() {
  if (es) es.close();
  es = new EventSource('/api/events');
  es.onopen = () => { $('#live').classList.add('on'); flushOffline(); };
  es.onmessage = () => refresh().catch(() => {});
  es.onerror = () => $('#live').classList.remove('on');
}
/* ---------- çevrimdışı okutma kuyruğu ----------
   Barkod okutma (scan) ve yerleştirme (place) bağlantı yokken cihazda sıraya alınır,
   bağlantı gelince aynı sırayla sunucuya gönderilir. Sunucu her işlemi yeniden doğrular.
   Kuyruğa almadan önce cihazdaki son bilgiyle yerel kontrol yapılır (yanlış araç, sıra dışı yük). */
const OFFLINE_ACTIONS = ['scan', 'place'];
const oqKey = () => 'yoyo-oq-' + (st && st.me ? st.me.id : '');
function oqGet() { try { return JSON.parse(localStorage.getItem(oqKey()) || '[]'); } catch (e) { return []; } }
function oqSet(q) { try { localStorage.setItem(oqKey(), JSON.stringify(q)); } catch (e) {} }
// Sunucunun reddettiği çevrimdışı işlemler silinmez: saha ekranında listelenir, yeniden denenir ya da bilerek kaldırılır
const oqfKey = () => 'yoyo-oqf-' + (st && st.me ? st.me.id : '');
function oqfGet() { try { return JSON.parse(localStorage.getItem(oqfKey()) || '[]'); } catch (e) { return []; } }
function oqfSet(q) { try { localStorage.setItem(oqfKey(), JSON.stringify(q.slice(-100))); } catch (e) {} }
// Her işleme benzersiz kimlik (idempotency): ağ kopup yeniden gönderilse de sunucu işlemi bir kez uygular
const newOpId = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12));
function nextSeq() { let n = 0; try { n = +(localStorage.getItem('yoyo-seq') || 0) + 1; localStorage.setItem('yoyo-seq', String(n)); } catch (e) { n = Date.now(); } return n; }
const opMeta = (s, extra) => Object.assign({ opId: newOpId(), clientTs: Date.now(), seq: nextSeq() }, s ? { baseStatus: s.status } : {}, extra);
const unitByKey = (s, raw) => { const k = scanKey(raw); return s.units.find(u => u.code === k || u.sscc === k); };
// Bekleyen işlemleri ekrandaki duruma işle (sunucudan yeni durum gelse de kaybolmasın)
function applyPending() {
  if (!st) return;
  for (const q of oqGet()) {
    const s = byId(q.id); if (!s) continue;
    const u = unitByKey(s, q.data.code); if (!u) continue;
    if (q.action === 'scan' && !u.scanned) { u.scanned = q.t; u.pending = true; }
    if (q.action === 'place' && s.plan && !u.loaded && (s.plan.seq[s.step] || {}).code === u.code) { u.loaded = q.t; u.pending = true; s.step++; }
  }
}
// Bağlantı yokken yerel kontrol: kuyruğa alınabilirse null, değilse hata mesajı döner
function offlineCheck(s, action, code) {
  const u = unitByKey(s, code);
  if (!u) return `HATA: ${scanKey(code)} bu araçta yok (çevrimdışı kontrol).`;
  if (u.removed) return `HATA: ${u.code} ofis tarafından araçtan çıkarıldı.`;
  if (u.issue) return `${u.code} için bildirilen sorun ofis kararını bekliyor.`;
  if (action === 'scan') {
    if (s.status !== 'ATANDI') return 'Bu aşamada okutma yapılamaz.';
    if (u.scanned) return `${u.code} zaten okutuldu.`;
    return null;
  }
  if (s.status !== 'YUKLENIYOR' || !s.plan) return 'Araç yükleme aşamasında değil.';
  if (pendingPhoto(s)) return 'Sıradaki adım fotoğraf: fotoğraf göndermek için bağlantı gerekli.';
  const cur = s.plan.seq[s.step];
  if (!cur) return 'Tüm yükler zaten yerleştirildi.';
  if (u.loaded) return `${u.code} zaten yüklendi.`;
  if (u.code !== cur.code) return `SIRA DIŞI: önce ${cur.code} yüklenmeli.`;
  return null;
}
function queueOffline(id, action, data) {
  const s = byId(id);
  const bad = s ? offlineCheck(s, action, data.code) : 'Araç bulunamadı.';
  if (bad) { ui.flash = { id, type: /^HATA|SIRA/.test(bad) ? 'err' : 'warn', msg: bad }; feedback('err'); render(); return; }
  const q = oqGet(); q.push({ id, action, data: Object.assign({}, data, opMeta(s, data.opId ? { opId: data.opId } : null)), t: Date.now() }); oqSet(q);
  applyPending();
  const u = unitByKey(s, data.code);
  ui.flash = { id, type: 'warn', msg: `Bağlantı yok: ${u.code} cihazda sıraya alındı (${q.length} işlem bekliyor). Bağlantı gelince otomatik gönderilecek.` };
  feedback('ok'); render();
}
let flushing = false, lastFail = 0;
const unitLabel = it => (it.data && it.data.code) || it.action;
function oqFail(it, msg) { oqfSet(oqfGet().concat([Object.assign({}, it, { err: String(msg).slice(0, 300), failedAt: Date.now() })])); }
async function flushOffline() {
  if (flushing || !st || st.me.mustChangePin || !oqGet().length) return;
  flushing = true;
  let sent = 0, failed = 0;
  try {
    while (true) {
      const q = oqGet(); if (!q.length) break;
      const it = q[0];
      try {
        const r = await api('POST', `/api/shipments/${it.id}/${it.action}`, it.data, true, 10000);
        sent++;
        if (r.flash && r.flash.type === 'err') { failed++; oqFail(it, r.flash.msg); }
        else if (r.conflict && r.conflict.expected) toast(`${unitLabel(it)}: araç durumu siz çevrimdışıyken değişmişti (${STATUS[r.conflict.expected] || r.conflict.expected} → ${STATUS[r.conflict.actual] || r.conflict.actual}); sunucu işlemi yeniden doğruladı.`);
      } catch (e) {
        if (e.offline || e.status >= 500) { lastFail = Date.now(); break; } // bağlantı yok ya da sunucu geçici hata verdi: aynı işlem kimliğiyle sırada kalsın
        if (e.message === 'auth' || e.message === 'pin') break; // oturum düştü ya da PIN belirlenmeli: sonra gönderilir
        failed++; oqFail(it, e.message); // sunucu reddetti (yetki, silinmiş araç, işlem kimliği çakışması vb.)
      }
      oqSet(oqGet().slice(1));
    }
  } finally { flushing = false; }
  if (sent || failed) {
    toast(`Bağlantı geldi: bekleyen ${sent} işlem gönderildi.`);
    if (failed) { ui.flash = { type: 'err', msg: `${failed} çevrimdışı işlem senkronize edilemedi. Ayrıntılar ekranın üstündeki listede.` }; feedback('err'); }
    try { await refresh(); } catch (e) {}
  }
}
// Senkronize edilemeyen işlemi yeniden dene (aynı işlem kimliğiyle) ya da listeden kaldır
async function oqfRetry(i) {
  const f = oqfGet(), it = f[i]; if (!it) return;
  oqfSet(f.filter((_, k) => k !== i));
  const q = oqGet(); q.push({ id: it.id, action: it.action, data: it.data, t: it.t }); oqSet(q);
  await flushOffline(); render();
}
function oqfDrop(i) {
  const f = oqfGet(), it = f[i]; if (!it) return;
  if (!confirm(`${unitLabel(it)} işlemi listeden kaldırılsın mı? Bu işlem sunucuya hiç işlenmedi.`)) return;
  oqfSet(f.filter((_, k) => k !== i)); render();
}
window.addEventListener('online', () => flushOffline());
setInterval(() => { if (oqGet().length) flushOffline(); }, 15000);
function offlineBanner() {
  const n = st ? oqGet().length : 0, f = st ? oqfGet() : [];
  const A = { scan: 'Okutma', place: 'Yerleştirme' };
  return (n ? `<div class="flash warn wait">${ill('baglanti-yok', 112)}<div>${ic('bekliyor')} ${n} okutma cihazda bekliyor; bağlantı gelince otomatik gönderilecek. <button class="btn sm" onclick="flushOffline()">Şimdi dene</button></div></div>` : '')
    + (f.length ? `<div class="flash err syncfail"><div><b>${ic('uyari')} Senkronize edilemeyen ${f.length} işlem</b><div class="hint">Bu işlemler sunucuya işlenmedi. Nedeni okuyun; düzelttikten sonra yeniden deneyin ya da gereksizse kaldırın.</div>
      <ul class="sflist">${f.map((x, i) => { const s = byId(x.id); return `<li><b>${esc(A[x.action] || x.action)}</b> · <span class="mono">${esc(unitLabel(x))}</span>${s ? ' · ' + esc(s.plate) : ''} · <span class="muted">${fdt(x.t)}</span><div class="sfmsg">${glyph(x.err)}</div>
        <div class="row"><button class="btn sm" onclick="oqfRetry(${i})">Yeniden dene</button><button class="btn sm ghost" onclick="oqfDrop(${i})">Kaldır</button></div></li>`; }).join('')}</ul></div></div>` : '');
}

// Barkod okuyucular çok hızlı okutur: işlemleri sırayla gönder
let queue = Promise.resolve();
function act(id, action, data) {
  queue = queue.then(async () => {
    // Bağlantı yoksa veya önceden bekleyen okutma varsa sırayı bozmamak için kuyruğa ekle
    const off = OFFLINE_ACTIONS.includes(action);
    if (off && (!navigator.onLine || oqGet().length)) {
      if (navigator.onLine && Date.now() - lastFail > 10000) await flushOffline();
      if (!navigator.onLine || oqGet().length) return queueOffline(id, action, data);
    }
    try {
      const body = Object.assign({}, data || {}, opMeta(byId(id)));
      if (off) data = body; // ağ hatasında kuyruğa aynı işlem kimliğiyle girer
      const r = await api('POST', `/api/shipments/${id}/${action}`, body, off, off ? 10000 : 0);
      if (r.flash) { ui.flash = Object.assign({ id }, r.flash); feedback(r.flash.type); }
      if (r.replayed && r.flash) ui.flash.msg += ' (önceki gönderim sunucuda zaten işlenmişti)';
      if (r.flash && r.flash.type === 'ok' && ['weigh', 'seal', 'close', 'start'].includes(action)) ui.tmp = {};
      await refresh();
      if (ui.flash && ui.flash.id === id && !ui.flash.status) { const s = byId(id); ui.flash.status = s ? s.status : 'x'; }
    } catch (e) { if (e.offline && off) { lastFail = Date.now(); queueOffline(id, action, data); } }
  });
  return queue;
}

/* ---------- geri bildirim ---------- */
let AC;
function feedback(type) {
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    const o = AC.createOscillator(), g = AC.createGain(), okk = type === 'ok';
    o.type = okk ? 'sine' : 'square'; o.frequency.value = okk ? 880 : 200; g.gain.value = .07;
    o.connect(g); g.connect(AC.destination); o.start(); o.stop(AC.currentTime + (okk ? .12 : .4));
  } catch (e) {}
  if (type === 'err' && navigator.vibrate) navigator.vibrate(300);
}
// İşleniyor hâli: buton aynı genişlikte kalır, devre dışı olur ve küçük dönen ikon gösterir; ikinci basış yok sayılır
// Kart başlığındaki ikincil işlemler: masaüstünde satır içi, dar ekranda "…" menüsü
function moreToggle(b, open) {
  const m = b.closest('.more'), on = open ?? !m.classList.contains('open');
  document.querySelectorAll('.more.open').forEach(x => { if (x !== m) { x.classList.remove('open'); x.querySelector('.more-t').setAttribute('aria-expanded', 'false'); } });
  m.classList.toggle('open', on); b.setAttribute('aria-expanded', String(on));
  if (on) m.querySelector('.more-m .btn')?.focus();
}
document.addEventListener('click', e => { if (!e.target.closest('.more')) document.querySelectorAll('.more.open').forEach(m => moreToggle(m.querySelector('.more-t'), false)); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const m = document.querySelector('.more.open'); if (m) { const t = m.querySelector('.more-t'); moreToggle(t, false); t.focus(); } } });
async function busy(btn, job) {
  if (!btn) return job();
  if (btn.classList.contains('is-busy')) return;
  const w = btn.style.width; btn.style.width = btn.offsetWidth + 'px';
  btn.classList.add('is-busy'); btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  try { return await job(); }
  finally { btn.classList.remove('is-busy'); btn.disabled = false; btn.removeAttribute('aria-busy'); btn.style.width = w; }
}
function toast(m) { const d = document.createElement('div'); d.innerHTML = glyph(m); $('#toast').appendChild(d); setTimeout(() => d.remove(), 3500); }
// Mesaj yalnızca ait olduğu araç ve aşamada gösterilir
const flashHTML = s => ui.flash && (!ui.flash.status || (s && ui.flash.id === s.id && ui.flash.status === s.status)) ? `<div class="flash fx ${ui.flash.type}">${glyph(ui.flash.msg)}</div>` : '';

/* ---------- giriş ---------- */
async function showLogin() {
  if (es) { es.close(); es = null; }
  $('#head').hidden = true;
  pm.stat = null; pm.flash = null; pm.code = null; pm.chg = {};
  $('#app').dataset.view = 'login';
  let users = [];
  try { users = await (await fetch('/api/login-users')).json(); } catch (e) {}
  const groups = ['ofis', 'mt', 'yuklemeci', 'forklift', 'sofor'].map(r => [r, users.filter(u => u.role === r)]).filter(g => g[1].length);
  $('#app').innerHTML = `<section class="login-hero"><div class="login-grid">
    <div>
      <div class="logo" style="margin-bottom:28px"><img class="logo-mark" src="logo-192.png" alt="yo² logosu" style="width:56px;height:56px;border-radius:8px"><div><b style="color:#fff">yoyo</b><small style="color:#cfcde6">Yükleme &amp; Operasyon</small></div></div>
      <span class="eyebrow">Depo yükleme, sevkiyat doğrulama ve saha operasyon platformu</span>
      <h1>Depodan çıkan her araç <span class="lime rot" aria-live="off"><span class="rot-w">barkodla doğrulanır.</span></span></h1>
      <p>Ofis, yüklemeci, forklift operatörü, şoför ve müşteri temsilcisi aynı operasyon ekranında. Barkod doğrulama, kurallara uygun yükleme planı, fotoğraf, kantar, mühür ve teslim kaydı tek akışta.</p>
      <div class="hero-links"><a class="btn sm" href="#nedir">YOYO nedir?</a><a class="btn sm" href="#nasil">Nasıl kullanılır?</a></div>
      <ul class="hero-pts">
        <li><span data-ic="barkod-okut"></span><div><b>Barkodla doğrula</b><small>Tüm yükler okutulmadan yükleme başlamaz.</small></div></li>
        <li><span data-ic="plan-ustten"></span><div><b>Plana göre yükle</b><small>Forkliftçi her yükün yerini, katını ve yönünü görür.</small></div></li>
        <li><span data-ic="muhur"></span><div><b>Kayıtla kapat</b><small>Fotoğraf, kantar ve mühür kaydı zaman damgası ve SHA-256 bütünlük özetiyle saklanır.</small></div></li>
      </ul>
    </div>
    <div class="login-card">
    <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:16px"><h2 style="margin:0">Giriş yap</h2><button type="button" class="btn sm ghost" data-noi18n onclick="I18N.toggle()" title="Language / Dil">${window.I18N ? I18N.other : 'English'}</button></div>
    <form onsubmit="event.preventDefault();login(this)">
      <label for="lu">Personel</label>
      <select id="lu" name="u">${groups.map(([r, us]) => `<optgroup label="${ROLE[r]}">${us.map(u => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</optgroup>`).join('')}</select>
      <label for="lp" style="margin-top:12px">PIN</label>
      <input id="lp" name="p" class="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="32" required aria-describedby="lerr" oninput="if(this.hasAttribute('aria-invalid')){this.removeAttribute('aria-invalid');$('#lerr').innerHTML=''}">
      <div id="lerr" aria-live="polite"></div>
      <button class="btn lg" style="margin-top:22px">Devam et</button>
    </form></div></div></section>
    ${homeMarquee()}
    ${homeGuide(false)}`;
  homeMotion();
  loadArt().then(() => { if ($('#app').dataset.view === 'login') document.querySelectorAll('.home [data-ic], .hero-pts [data-ic], .hbadges [data-ic]').forEach(e => { e.innerHTML = ic(e.dataset.ic); }); });
  try { const last = localStorage.getItem('yoyo-last-user'); if (last && users.some(u => u.id === last)) $('#lu').value = last; } catch (e) {}
  $('#lp').focus();
}
async function login(f) { return busy(f.querySelector('button.lg'), () => loginNow(f)); }
async function loginNow(f) {
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: f.u.value, pin: f.p.value }) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); f.p.setAttribute('aria-invalid', 'true'); $('#lerr').innerHTML = `<p class="ferr" role="alert">${ic('uyari')}<span>${esc(j.error || 'Giriş başarısız')}</span></p>`; f.p.value = ''; f.p.focus(); return; }
  try { localStorage.setItem('yoyo-last-user', f.u.value); } catch (e) {}
  ui = { tab: null, shipSel: null, flSel: null, flash: null, tmp: {}, draft: null, preview: null, draftErr: null };
  await start();
}
/* ---------- kendi PIN'ini değiştirme (tüm roller) ----------
   Yeni açılan ya da PIN'i ofis tarafından sıfırlanan hesap, kendi PIN'ini belirlemeden işlem yapamaz (sunucu kuralı; görev ayrılığı). */
function pinView(forced) {
  const intro = forced
    ? "PIN'iniz ofis tarafından belirlendi. Güvenliğiniz ve görev ayrılığı için devam etmeden önce yalnızca sizin bildiğiniz yeni bir PIN belirleyin."
    : 'Yeni PIN yalnızca sizin bildiğiniz 4–8 haneli bir sayı olmalı. Diğer cihazlardaki oturumlarınız kapanır.';
  const cancel = forced ? '<button type="button" class="btn ghost" onclick="logout()">Çıkış</button>' : '<button type="button" class="btn" onclick="closeModal()">Vazgeç</button>';
  return `<div class="card" style="max-width:460px;margin:24px auto"><h2 style="margin-top:0">${ic('kilit')}PIN belirleyin</h2>
    <p class="muted" style="margin-top:0">${esc(intro)}</p>
    <form onsubmit="event.preventDefault();savePin(this)">
      <label for="pinCur">Mevcut PIN</label><input id="pinCur" name="c" class="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="8" required>
      <label for="pinNew" style="margin-top:12px">Yeni PIN (4–8 rakam)</label><input id="pinNew" name="n" class="pin" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" required>
      <label for="pinNew2" style="margin-top:12px">Yeni PIN (tekrar)</label><input id="pinNew2" name="n2" class="pin" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" required>
      <div id="pinErr" aria-live="polite"></div>
      <div class="row" style="margin-top:16px"><button class="btn cta">Kaydet</button>${cancel}</div>
    </form></div>`;
}
function pinChange() { openModal(pinView(false)); const c = $('#pinCur'); if (c) c.focus(); }
async function savePin(f) {
  const say = m => { $('#pinErr').innerHTML = `<p class="ferr" role="alert">${ic('uyari')}<span>${esc(m)}</span></p>`; };
  if (!/^\d{4,8}$/.test(f.n.value)) return say('PIN 4–8 haneli rakam olmalı.');
  if (f.n.value !== f.n2.value) return say('Yeni PIN ile tekrarı aynı değil.');
  return busy(f.querySelector('button.cta'), async () => {
    let r; try { r = await api('POST', '/api/me/pin', { current: f.c.value, pin: f.n.value }); } catch (e) { return; }
    if (r.errors) { f.c.value = ''; return say(r.errors.join(' ')); }
    closeModal(); toast('✓ PIN güncellendi.');
    await refresh(); flushOffline();
  });
}
async function logout() { try { await api('POST', '/api/logout'); } catch (e) {} st = null; showLogin(); }

/* ---------- ana sayfa: YOYO nedir, nasıl kullanılır ---------- */
// Girişten önce giriş ekranının altında, girişten sonra "Nasıl kullanılır?" sekmesinde gösterilir
function homeGuide(inApp) {
  const I = n => `<span class="hic" data-ic="${n}">${inApp ? ic(n) : ''}</span>`, I2 = n => `<span data-ic="${n}">${inApp ? ic(n) : ''}</span>`;
  const roles = [
    ['talimat', 'Ofis', 'Aracı atar, siparişleri ve ürün kartlarını girer, yüklemeyi canlı izler.', ['Araç, plaka, yüklemeci ve mühür numarasını atar', 'Siparişleri elle ya da Excel/CSV ile ekler', 'Sahadan gelen sorunlara karar verir', 'Teslim raporunu ve Excel dökümünü alır']],
    ['barkod-okut', 'Yüklemeci', 'Telefonundan kendi görevini görür ve aracı baştan sona kapatır.', ['Hazırlık alanındaki tüm yükleri okutur', '“Yükler Burada” onayını verir', 'İstenen aşamalarda fotoğraf çeker', 'Kantar ağırlığını ve mühür numarasını girer']],
    ['forklift', 'Forklift operatörü', 'Sıradaki yükün araçta nereye, hangi kata ve hangi yönde gideceğini görür.', ['Yükü okutarak yerleştirir', 'Sıra dışı yük ekranda engellenir', 'Kırılgan ve tehlikeli yük uyarılarını görür', 'Bağlantı koparsa okutmalar cihazda bekler']],
    ['sofor', 'Şoför', 'Rotasını, duraklarını ve araçtaki yükü telefonundan izler.', ['Sıradaki durağı, tahmini saati ve yetkiliyi görür', 'Navigasyonu tek dokunuşla açar', 'Teslimat ve alımları onaylar, mühür değişimini kaydeder', 'Sorun ve değişiklik talebini ofise iletir', 'MT işlerinde teslimden sonra imzalı evrakın fotoğrafını çeker']],
    ['kayit', 'Müşteri temsilcisi', 'Müşteri işini açar, durumunu izler ve teslim evrakını kontrol ederek kapatır.', ['Yük tipini (palet, varil, koli, IBC…), adedi, ölçüyü ve ağırlığı girer', 'Çıkış (müşteri adresi ya da depo) ve varış yerini seçer', 'Parsiyel (toplama) ya da komple araç ister', 'Şoför evrakı işleyince iş Tamamlandı olur; evrak kontrolüyle Kapandı']]
  ];
  const steps = [
    ['kamyon', 'Araç ataması', 'Ofis', 'Plaka, araç tipi, yüklemeci, mühür numarası ve siparişler girilir. Sistem yükleme planını hemen önizler; isterseniz sürücü, rampa randevusu ve belge bilgileri de eklenir.'],
    ['barkod-okut', 'Barkod doğrulama', 'Yüklemeci', 'Hazırlık alanındaki her palet ve koli okutulur. Araca ait olmayan, eksik ya da sorunlu yük anında uyarı verir; tümü doğrulanmadan yükleme başlamaz.'],
    ['plan-ustten', '“Yükler Burada” ve yükleme planı', 'Yüklemeci', 'Onay verilince plan kesinleşir: ağırlık, istif, kırılganlık, tehlikeli madde (ADR) ve teslim sırası dikkate alınır; son durağın yükü en içe konur.'],
    ['forklift', 'Yükleme', 'Forklift operatörü', 'Her yük okutulduğunda ekranda sırası, konumu (sol/orta/sağ), katı ve yönü görünür. Boş araç, yarı ve son yükleme fotoğrafları istenir.'],
    ['kantar', 'Kantar', 'Yüklemeci', 'Araç tartılır ve beklenen ağırlıkla karşılaştırılır. Sapma toleransı aşarsa açıklama zorunludur.'],
    ['muhur', 'Mühür ve sevk', 'Yüklemeci', 'Mühür numarası okutulur ve fotoğraflanır; sistemdeki numarayla eşleşirse araç “Sevke Hazır” olur. Teslim raporu (PDF) tek tıkla alınır.']
  ];
  const start = [
    ['Ofis olarak giriş yapın', 'İlk girişte yönetici PIN’inizle girin ve PIN’inizi değiştirin.'],
    ['Saha personelini ekleyin', 'Ofis Paneli → Ayarlar → Personel ve Erişim: her yüklemeci ve forklift operatörü için ad, rol ve PIN.'],
    ['Şoförleri tanımlayın', 'Aynı bölümde rolü “Şoför” seçip ad ve PIN verin. Aracı şoföre Dağıtım ve Alım ekranından atayın. Şoför yalnızca kendisine atanan aracın rotasını, duraklarını ve teslim ekranını görür.'],
    ['Müşteri temsilcilerini tanımlayın', 'Rolü “Müşteri Temsilcisi” seçin; açılan “Yetkili müşteriler” alanına temsilcinin işlerini göreceği müşterileri yazın (boş bırakılırsa kısıt yoktur). Temsilci “İşlerim” ekranından müşteri işlerini açar ve izler; sürücü kimliği gibi kişisel bilgileri göremez.'],
    ['Ürün kartlarını girin', 'Ölçü, ağırlık, istif ve ADR bilgileriyle tek tek ya da Excel/CSV şablonuyla toplu.'],
    ['İlk aracı atayın', 'Yeni Araç Ataması formunu doldurun; yüklemecinin telefonunda görev hemen görünür.'],
    ['Sahada telefonla kullanın', 'Yüklemeci, forklift operatörü, şoför ve müşteri temsilcisi kendi adı ve PIN’iyle girer; her rol yalnızca kendi ekranını görür. Telefonda “Ana ekrana ekle” ile uygulama gibi açılır.']
  ];
  const feats = [
    ['barkod-okut', 'El terminali veya kamera', 'Bluetooth/el terminali okuyucular ve telefon kamerası ile barkod okutma.'],
    ['plan-ustten', 'Akıllı yükleme planı', 'Araç tabanına göre yerleşim, istif sınırları, kırılgan ve ADR kuralları.'],
    ['palet', 'GS1 / SSCC etiketleri', 'Firma önekinizle uluslararası geçerli palet etiketleri basılır.'],
    ['excel-ice-aktar', 'Excel / CSV', 'Sipariş ve ürünleri içe aktarın; tüm kayıtları Excel olarak indirin.'],
    ['kamera-kanit', 'Fotoğraf kaydı', 'Fotoğraf zaman damgası ve SHA-256 bütünlük özetiyle kaydedilir.'],
    ['rapor-pdf', 'Teslim raporu', 'Araç, yük, fotoğraf, kantar ve mühür bilgileriyle imzaya hazır PDF.'],
    ['sorun-uyari', 'Sorun bildirimi', 'Hasarlı ya da eksik yük sahadan bildirilir, ofis karar verir.'],
    ['cevrimdisi', 'Çevrimdışı okutma', 'Wi-Fi koparsa okutmalar cihazda bekler, bağlantı gelince gönderilir.'],
    ['kvkk', 'Gizlilik (KVKK)', 'Sürücü kimliği ve kişisel bilgiler yalnızca ofise görünür.']
  ];
  const faq = [
    ['Kurulum gerekiyor mu?', 'Hayır. YOYO tarayıcıdan açılır; bilgisayar, tablet ve telefonda çalışır.'],
    ['İnternet koparsa ne olur?', 'Barkod okutmaları cihazda sıraya alınır ve bağlantı gelince aynı sırayla otomatik gönderilir. Fotoğraf, kantar ve mühür için bağlantı gerekir.'],
    ['Hangi barkodlar okunur?', 'GS1-128 (SSCC), EAN-13, ITF-14 ve Code 128 gibi yaygın barkodlar. El terminali her cihazda çalışır; telefon kamerası Android Chrome’da ve güvenli (HTTPS) bağlantıda çalışır.'],
    ['PIN’imi unuttum, ne yapmalıyım?', 'Ofis yöneticisi Ayarlar → Personel ve Erişim bölümünden size yeni PIN verebilir.'],
    ['Sistem yanlış yükü nasıl önler?', 'Araca ait olmayan, plan dışı ya da sırası gelmemiş bir yük okutulduğunda ve mühür numarası uyuşmadığında işlem sunucuda reddedilir; deneme kayda geçer. Okutulmadan araca konan yükü sistem göremez; bu riski fotoğraf ve kantar kontrolleri azaltır.'],
    ['İngilizce kullanılabilir mi?', 'Evet. Üst çubuktaki EN / TR düğmesiyle dil değişir; Excel dökümü de seçili dilde alınır.']
  ];
  return `<div class="home${inApp ? ' in-app' : ''}">
  ${inApp ? '' : homeDemo()}
  <section class="hsec" id="nedir">
    <span class="eyebrow">YOYO nedir?</span>
    <h2>Depodan çıkan araçlarda yanlış ve eksik yük riskini azaltan, kayıtlı yükleme süreci</h2>
    <p class="lead">YOYO, web tabanlı bir Depo Yükleme, Sevkiyat Doğrulama ve Saha Operasyon Yönetim Platformudur. ERP ya da tam kapsamlı depo yönetim sistemi (WMS) değildir; sipariş ve ürün verisini bu sistemlerden alır, sahadaki yükleme ve teslimatı doğrular. Ofis aracı atar, sistem yükleme planını hazırlar; sahada yükler barkodla doğrulanır ve araç fotoğraf, kantar ve mühür kaydıyla sevke çıkar. Kurulum gerekmez: telefon, tablet ve bilgisayar tarayıcısında çalışır.</p>
    <div class="hval">
      <div>${I('dogru-yuk')}<b>Yanlış ve eksik yük riskini azaltır</b><small>Okutulan yük siparişle karşılaştırılır; araca ait olmayan ya da eksik yük yükleme başlamadan uyarı verir.</small></div>
      <div>${I('doldurma')}<b>Araç kapasitesi ve yükleme kurallarına uygun yerleşim planı oluşturulur</b><small>Ağırlık, istif, kırılganlık ve teslim sırası dikkate alınır.</small></div>
      <div>${I('kayit')}<b>Her kritik operasyon adımını kayıt altına alır</b><small>Kim, ne zaman, ne yaptı; fotoğraf, kantar ve mühürle birlikte raporlanır.</small></div>
    </div>
  </section>
  <section class="hsec">
    <span class="eyebrow">Kim ne yapar?</span>
    <h2>Beş rol, tek operasyon ekranı</h2>
    <div class="hgrid h2c">${roles.map(([i, t, d, l]) => `<div class="hcard">${I(i)}<b>${t}</b><small>${d}</small><ul>${l.map(x => `<li>${x}</li>`).join('')}</ul></div>`).join('')}</div>
  </section>
  <section class="hsec" id="nasil">
    <span class="eyebrow">Nasıl kullanılır?</span>
    <h2>Altı adımda bir sevkiyat</h2>
    <ol class="hsteps">${steps.map(([i, t, w, d], n) => `<li><span class="hnum">${n + 1}</span>${I(i)}<div><b>${t}</b><span class="hwho">${w}</span><p>${d}</p></div></li>`).join('')}</ol>
  </section>
  <section class="hsec">
    <span class="eyebrow">Özellikler</span>
    <h2>Sahada ihtiyaç duyulan her şey</h2>
    <ul class="hfeat">${feats.map(([i, t, d]) => `<li>${I(i)}<div><b>${t}</b><small>${d}</small></div></li>`).join('')}</ul>
  </section>
  <div class="hpair">
  <section class="hsec">
    <span class="eyebrow">Başlarken</span>
    <h2>İlk gün yapılacaklar</h2>
    <ol class="hstart">${start.map(([t, d]) => `<li><b>${t}</b><small>${d}</small></li>`).join('')}</ol>
  </section>
  <section class="hsec">
    <span class="eyebrow">Sık sorulanlar</span>
    <h2>Merak edilenler</h2>
    <div class="hfaq">${faq.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>
  </section>
  </div>
  ${inApp ? '' : `<section class="hcta"><h2>Başlamaya hazır mısınız?</h2><p>Adınızı seçin, PIN’inizi girin.</p><button class="btn lg accent" type="button" onclick="window.scrollTo({ top: 0, behavior: 'smooth' }); setTimeout(() => $('#lp') && $('#lp').focus(), 400)">Giriş yap</button>
    <p class="trust"><span>${I2('tamam')}Kurulum yok</span><span>${I2('tamam')}Telefonda çalışır</span><span>${I2('tamam')}Türkçe / English</span></p></section>`}
</div>`;
}

/* ---------- ana sayfa hareketleri ---------- */
// Döngüyle değişen başlık, kendi kendine oynayan yükleme demosu, kayan yetenek şeridi ve kaydırınca beliren bölümler.
// "Hareketi azalt" tercihi açıksa hiçbiri çalışmaz; içerik baştan görünür.
const HERO_ROT = ['barkodla doğrulanır.', 'plana göre yüklenir.', 'kantarda tartılır.', 'mühürle kapanır.', 'sevke hazır çıkar.'];
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function homeMarquee() {
  const pills = ['GS1-128 · SSCC', 'EAN-13 · ITF-14', 'ADR · UN No', 'FIFO · FEFO · LIFO', 'Excel / CSV', 'e-İrsaliye', 'KVKK', 'Çevrimdışı okutma', 'Fotoğraf kaydı', 'Kantar', 'Mühür', 'Teslim raporu (PDF)', 'Çok duraklı teslimat', 'Soğuk zincir'];
  return `<ul class="hbadges" aria-label="Desteklenen standartlar ve yetenekler">${pills.map(p => `<li>${p}</li>`).join('')}</ul>`;
}
function homeDemo() {
  const rows = ['SIP-2001-001', 'SIP-2001-002', 'SIP-2001-003', 'SIP-2002-001', 'SIP-2002-002', 'SIP-2002-003'];
  const stages = ['Atandı', 'Doğrulama', 'Yükleme', 'Kantar', 'Mühür', 'Sevke Hazır'];
  return `<section class="hsec hdemo-wrap" aria-label="YOYO yükleme akışı animasyonu">
    <span class="eyebrow">Canlı önizleme</span>
    <h2>Bir aracın yolculuğu, baştan sona</h2>
    <div class="hdemo" id="hdemo" aria-hidden="true">
      <div class="hd-top"><span class="hd-plate">34 YYO 101</span><span class="hd-veh">Tır · 13,6 m</span><span class="hd-live"><i></i>canlı</span></div>
      <div class="hd-body">
        <div class="hd-list">
          <div class="hd-lh"><b>Barkod doğrulama</b><span class="hd-cnt"><span data-n>0</span>/${rows.length}</span></div>
          <div class="hd-beam"></div>
          ${rows.map((r, i) => `<div class="hd-row" data-r="${i}"><span class="hd-code">${r}</span><span class="hd-ok">${ic('tamam')}</span></div>`).join('')}
          <div class="hd-toast">${ic('tamam')} Yükler Burada</div>
        </div>
        <div class="hd-right">
          <div class="hd-truck"><div class="hd-cab"></div><div class="hd-cargo">${rows.map((_, i) => `<div class="hd-slot" data-s="${i}"><div class="hd-pal">${i + 1}</div></div>`).join('')}</div><div class="hd-door"></div></div>
          <div class="hd-meta">
            <div class="hd-kantar"><small>Kantar</small><b><span data-kg>0</span> kg</b></div>
            <div class="hd-seal"><small>Mühür</small><b>MH-778201</b><span class="hd-stamp">${ic('tamam')}</span></div>
          </div>
          <div class="hd-done">${ic('tamam')} Sevke Hazır</div>
        </div>
      </div>
      <div class="hd-steps">${stages.map((t, i) => `<span data-st="${i}">${t}</span>`).join('')}</div>
    </div>
  </section>`;
}
let motionRun = 0;
function homeMotion() {
  const run = ++motionRun, alive = () => run === motionRun && $('#app').dataset.view === 'login';
  const root = $('#app .home');
  if (!root) return;
  if (calm() || !('IntersectionObserver' in window)) { root.classList.add('still'); return; }
  // kaydırınca belirme
  const items = [...document.querySelectorAll('#app .hsec, #app .hcard, #app .hsteps li, #app .hstart li, #app .hfaq details, #app .hfeat li, #app .hval > div')];
  items.forEach(e => {
    e.classList.add('rv');
    const sib = [...e.parentNode.children].filter(x => x.tagName === e.tagName);
    e.style.setProperty('--d', (Math.min(sib.indexOf(e), 8) * 70) + 'ms');
  });
  const io = new IntersectionObserver(es => es.forEach(x => { if (x.isIntersecting) { x.target.classList.add('in'); io.unobserve(x.target); } }), { rootMargin: '0px 0px -8% 0px' });
  items.forEach(e => io.observe(e));
  // dönen başlık
  const rot = $('#app .rot');
  if (rot) {
    let k = 0;
    const tick = () => {
      if (!alive()) return;
      k = (k + 1) % HERO_ROT.length;
      const old = rot.querySelector('.rot-w'), nw = document.createElement('span');
      nw.className = 'rot-w enter' + (k % 2 ? ' alt' : ''); nw.textContent = HERO_ROT[k];
      old.classList.add('leave'); rot.appendChild(nw);
      setTimeout(() => old.remove(), 500);
      setTimeout(tick, 2600);
    };
    setTimeout(tick, 2600);
  }
  // yükleme demosu: ekranda görünürken oynar
  const d = $('#hdemo');
  if (!d) return;
  let visible = false, playing = false;
  new IntersectionObserver(es => { visible = es[0].isIntersecting; if (visible && !playing) play(); }, { threshold: 0.25 }).observe(d);
  const q = (s, all) => all ? [...d.querySelectorAll(s)] : d.querySelector(s);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const stage = i => { d.dataset.stage = i; q('[data-st]', 1).forEach(e => { const n = +e.dataset.st; e.classList.toggle('on', n === i); e.classList.toggle('done', n < i); }); };
  const count = (el, to, ms) => new Promise(r => { const t0 = performance.now(); const f = t => { const p = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - p, 3); el.textContent = fmt(Math.round(to * e)); p < 1 ? requestAnimationFrame(f) : r(); }; requestAnimationFrame(f); });
  async function play() {
    playing = true;
    while (alive() && visible) {
      d.classList.remove('hd-scanning', 'hd-planning', 'hd-sealed', 'hd-ready');
      q('.hd-row', 1).forEach(e => e.classList.remove('ok', 'gone'));
      q('.hd-slot', 1).forEach(e => e.classList.remove('fill'));
      q('[data-n]').textContent = '0'; q('[data-kg]').textContent = '0';
      stage(0); await wait(900);
      stage(1); d.classList.add('hd-scanning');
      for (let i = 0; i < 6 && alive(); i++) { await wait(430); q(`.hd-row[data-r="${i}"]`).classList.add('ok'); q('[data-n]').textContent = i + 1; }
      await wait(350); d.classList.remove('hd-scanning'); d.classList.add('hd-planning'); await wait(1100);
      stage(2);
      for (let i = 0; i < 6 && alive(); i++) { q(`.hd-row[data-r="${i}"]`).classList.add('gone'); q(`.hd-slot[data-s="${i}"]`).classList.add('fill'); await wait(480); }
      d.classList.remove('hd-planning');
      stage(3); await count(q('[data-kg]'), 23470, 1100); await wait(500);
      stage(4); d.classList.add('hd-sealed'); await wait(1000);
      stage(5); d.classList.add('hd-ready'); await wait(3200);
    }
    playing = false;
  }
}
/* ---------- ikonlar ve illüstrasyonlar (public/img) ---------- */
// Sprite ve illüstrasyonlar sayfaya satır içi eklenir: renkler temadan (currentColor) gelir
const ILL = {};
const ic = n => `<svg class="yi" aria-hidden="true" focusable="false"><use href="#yi-${n}"/></svg>`;
// mesajın başındaki simge (sunucudan da gelebilir: ✓ ⚠ …) aynı ailedeki SVG ikona çevrilir; metin kaçışlanır
const GLY = { '✓': 'tamam', '⚠': 'uyari', '⏳': 'bekliyor', '📷': 'kamera', '📋': 'talimat', '🔒': 'kilit', '✕': 'kapat' };
const glyph = m => { const t = String(m == null ? '' : m), g = Object.keys(GLY).find(k => t.startsWith(k)); return g ? ic(GLY[g]) + esc(t.slice(g.length).trimStart()) : esc(t); };
const ill = (n, w) => ILL[n] ? `<div class="ill" style="max-width:${w || 260}px" aria-hidden="true">${ILL[n]}</div>` : '';
const ARTS = ['bos-arac-listesi', 'yukleme-tamam', 'sorun-bekliyor', 'veri-yok', 'baglanti-yok'];
let artLoaded = null;
function loadArt() { return artLoaded || (artLoaded = loadArtOnce()); }
async function loadArtOnce() {
  const get = u => fetch(u).then(r => r.ok ? r.text() : '').catch(() => '');
  const [sp, ...il] = await Promise.all(['img/ikonlar/sprite.svg', ...ARTS.map(n => 'img/illustrasyonlar/' + n + '.svg')].map(get));
  if (sp) { const d = document.createElement('div'); d.innerHTML = sp; d.firstElementChild && document.body.prepend(d.firstElementChild); }
  ARTS.forEach((n, i) => { if (/^<svg/.test(il[i].trim())) ILL[n] = il[i].replace(/<title[^>]*>.*?<\/title>/s, '').replace(/ role="img" aria-labelledby="[^"]*"/, ''); });
}
async function start() {
  // ikon ve illüstrasyonlar ekranı bekletmez: arka planda yüklenir, gelince ekran yeniden çizilir
  loadArt().then(() => { if (st && $('#app').dataset.view && $('#app').dataset.view !== 'login') safeRender(); });
  try { await refresh(); connectLive(); } catch (e) { if (e.message !== 'auth') showLogin(); }
}

/* ---------- panel hareketleri ----------
   Ekran her canlı güncellemede yeniden çizilir; bu yüzden hareket yalnızca bir şey değiştiğinde oynar:
   sekmeye girişte kartlar sırayla belirir ve sayılar sayarak gelir, ilerleme çubukları eski değerden kayar,
   durumu değişen araç satırı parlar, yeni uyarı/onay mesajı çıkar, forkliftte sıradaki yük kayarak gelir,
   araç "Sevke Hazır" olunca kısa bir kutlama gösterilir. "Hareketi azalt" açıksa hiçbiri çalışmaz. */
const pm = { stat: null, flash: null, code: null, at: 0, fAt: 0, cAt: 0, chg: {} };
// kısa hareketi, araya giren yeniden çizimde kaldığı yerden sürdürür
const pmKeep = (el, at, D, t) => { if (t - at < D) { el.classList.add('pm-in'); el.style.animationDelay = -Math.round(t - at) + 'ms'; } };
function panelMotion(entered, prevBars) {
  const app = $('#app'), quiet = calm(), t = performance.now();
  if (entered) pm.at = t;
  // giriş hareketi sürerken gelen canlı güncelleme yeni düğümleri kaldığı yerden sürdürür
  const since = t - pm.at, going = !quiet && since < 1400;
  app.classList.toggle('pm-enter', going);
  app.style.setProperty('--pt', going ? Math.round(since) + 'ms' : '0ms');
  // bitince sınıf kalkar: dolgu (fill) hover gibi etkileşim hareketlerini ezmesin
  clearTimeout(pm.tm); if (going) { const at = pm.at; pm.tm = setTimeout(() => { if (pm.at === at) app.classList.remove('pm-enter'); }, 1500 - since); }
  // durum değişiklikleri (ilk çizimde yalnızca kaydedilir)
  const now = {}; st.shipments.forEach(s => { now[s.id] = s.status; });
  const old = pm.stat; pm.stat = now;
  if (!quiet && old) {
    let shipped = false;
    st.shipments.forEach(s => { if (old[s.id] && old[s.id] !== s.status && s.status === 'SEVK') shipped = true; });
    st.shipments.forEach(s => { if (old[s.id] && old[s.id] !== s.status) pm.chg[s.id] = t; });
    if (shipped && ui.tab !== 'rapor') pmBurst();
  }
  const fl = ui.flash; if (fl !== pm.flash) { pm.flash = fl; pm.fAt = t; }
  const bc = app.querySelector('.big-code'), code = bc ? bc.textContent : null;
  if (code !== pm.code) { if (!entered && code) pm.cAt = t; pm.code = code; }
  if (quiet) return;
  if (fl) app.querySelectorAll('.flash.fx').forEach(e => pmKeep(e, pm.fAt, 500, t));
  if (bc) pmKeep(bc, pm.cAt, 500, t);
  app.querySelectorAll('[data-sid]').forEach(el => { const at = pm.chg[el.dataset.sid]; if (at) { if (t - at < 1600) { el.classList.add('pm-chg'); el.style.animationDelay = -Math.round(t - at) + 'ms'; } else delete pm.chg[el.dataset.sid]; } });
  if (going) {
    [...app.children].forEach((e, i) => e.style.setProperty('--i', Math.min(i, 8)));
    app.querySelectorAll('.kpi, .list-item').forEach((e, i) => e.style.setProperty('--j', Math.min(i, 10)));
    app.querySelectorAll('tbody tr').forEach((e, i) => { if (i < 14) e.style.setProperty('--j', i); });
    app.querySelectorAll('.plan .st').forEach((e, i) => e.style.setProperty('--j', Math.min(i, 24)));
    app.querySelectorAll('.kpi b').forEach(e => pmCount(e, pm.at));
  }
  // ilerleme çubukları: girişte sıfırdan, güncellemede önceki genişlikten kayar
  const bars = [...app.querySelectorAll('.progress i')];
  bars.forEach((b, k) => {
    const to = b.style.width, from = entered ? '0%' : prevBars[k];
    if (from == null || from === to) return;
    b.style.transition = 'none'; b.style.width = from; b.offsetWidth; b.style.transition = ''; b.style.width = to;
  });
}
function pmCount(el, t0) {
  const t = el.textContent, m = /\d[\d.,]*\d|\d/.exec(t); if (!m) return;
  const en = LOC !== 'tr-TR', raw = m[0], clean = raw.split(en ? ',' : '.').join('').replace(en ? '.' : ',', '.'), v = parseFloat(clean);
  if (!isFinite(v) || v <= 0) return;
  const dp = (clean.split('.')[1] || '').length, f = x => x.toLocaleString(LOC, { minimumFractionDigits: dp, maximumFractionDigits: dp });
  if (f(v) !== raw) return; // plaka, mühür no gibi sayı olmayan değerlere dokunma
  const pre = t.slice(0, m.index), post = t.slice(m.index + raw.length), D = 750;
  if (performance.now() - t0 >= D) return;
  const step = n => { if (!el.isConnected || el.textContent.indexOf(pre) !== 0) return; const k = Math.min(1, (n - t0) / D); el.textContent = pre + f(v * (1 - Math.pow(1 - k, 3))) + post; if (k < 1) requestAnimationFrame(step); };
  step(performance.now());
}
function pmBurst() {
  const b = document.createElement('div'); b.className = 'pm-burst'; b.setAttribute('aria-hidden', 'true'); b.dataset.noi18n = '';
  b.innerHTML = '<b>' + ic('tamam') + '</b>' + Array.from({ length: 18 }, (_, i) => `<i style="--a:${i * 20}deg;--r:${70 + (i % 3) * 28}px;--c:${['#85ced1', '#ff7a59', '#14103f'][i % 3]}"></i>`).join('');
  document.body.appendChild(b); setTimeout(() => b.remove(), 1500);
}

/* ---------- çizim ---------- */
// ADR köşe ikonu: kutunun kısa kenarına göre ölçeklenir
const az = (w, h) => Math.round(Math.max(22, Math.min(w, h) * .26));
function safeRender() {
  const a = document.activeElement;
  // Kullanıcı bir form alanına yazarken ekranı yeniden çizme (yazdığı kaybolmasın); ekran değişiyorsa çiz
  if ($('#app').dataset.view === ui.tab && a && a.closest && a.closest('#app') && /INPUT|SELECT|TEXTAREA/.test(a.tagName) && a.id !== 'scanIn') { pendingRender = true; return; }
  render();
}
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender) { pendingRender = false; safeRender(); } }, 0));
function render() {
  if (!st) return;
  if (st.me.mustChangePin) {
    $('#head').hidden = false; $('#meName').textContent = `${st.me.name} · ${ROLE[st.me.role]}`; $('#tabs').innerHTML = '';
    $('#app').innerHTML = pinView(true); $('#app').dataset.view = 'pin'; const c = $('#pinCur'); if (c) c.focus();
    return;
  }
  const vp = document.querySelector('#app .veh-pick'), vpLeft = vp ? vp.scrollLeft : null;
  const prevView = $('#app').dataset.view, prevBars = prevView === ui.tab ? [...document.querySelectorAll('#app .progress i')].map(i => { const w = i.parentNode.getBoundingClientRect().width; return w ? (i.getBoundingClientRect().width / w * 100).toFixed(2) + '%' : i.style.width; }) : [];
  $('#head').hidden = false;
  $('#meName').textContent = `${st.me.name} · ${ROLE[st.me.role]}`;
  $('#tabs').innerHTML = TABS[st.me.role].map(([k, n]) => `<button class="${ui.tab === k ? 'on' : ''}" onclick="go('${k}')">${n}</button>`).join('');
  $('#app').innerHTML = pageHead() + ({ ofis: vOffice, dagitim: vDispatch, rota: vDriver, rapor: vReport, gorev: vLoader, forklift: vForklift, mt: vMT, yardim: () => homeGuide(true) })[ui.tab]();
  mapMount();
  $('#app').dataset.view = ui.tab;
  const si = $('#scanIn'); if (si && !matchMedia('(pointer:coarse)').matches) si.focus();
  panelMotion(prevView !== ui.tab, prevBars);
  // mobilde araç şeridi yatay kayar: güncellemede kaydırma korunur, girişte seçili araç ortalanır
  const vp2 = document.querySelector('#app .veh-pick');
  if (vp2 && vp2.scrollWidth > vp2.clientWidth) {
    const sel = vp2.querySelector('.sel'), sid = sel ? sel.dataset.sid : null;
    if (prevView === ui.tab && vpLeft != null && sid === ui.vpSel) vp2.scrollLeft = vpLeft;
    else if (sel) vp2.scrollLeft = sel.offsetLeft - vp2.offsetLeft - (vp2.clientWidth - sel.offsetWidth) / 2;
    ui.vpSel = sid;
  }
}
function pageHead() {
  const sh = st.shipments, activeN = sh.filter(s => !isDone(s)).length, loading = sh.filter(s => s.status === 'YUKLENIYOR').length;
  const first = st.me.name.split(' ')[0];
  const H = {
    ofis: activeN ? ['Ofis paneli', `Sahada <span class="hl">${activeN} araç</span>${window.I18N && I18N.lang === 'en' ? '' : ' var'}`, 'Araç atayın, yükleme planını önizleyin, her adımı canlı izleyin.']
      : sh.length ? ['Ofis paneli', `Tüm araçlar <span class="hl">sevke hazır</span>`, 'Sahada bekleyen araç yok. Aşağıdan yeni araç ataması yapabilirsiniz.']
      : ['Ofis paneli', `Henüz <span class="hl">araç ataması</span> yok`, 'Aşağıdaki formdan ilk aracı atayın; yükleme planı ve saha adımları burada canlı görünür.'],
    rapor: ['Raporlar', `Operasyonu <span class="hl">ölçün</span>`, 'Süreler, engellenen hatalar, doluluk ve personel performansı.'],
    gorev: activeN ? ['Görevlerim', `Merhaba ${esc(first)}, <span class="hl">sıradaki araç</span> hazır`, 'Barkodları okutun, “Yükler Burada” onayını verin, kantar ve mühürle kapatın.']
      : sh.length ? ['Görevlerim', `Merhaba ${esc(first)}, tüm araçlar <span class="hl">sevke hazır</span>`, 'Bekleyen göreviniz yok. Ofis yeni araç atadığında burada otomatik görünür.']
      : ['Görevlerim', `Merhaba ${esc(first)}, şu an <span class="hl">atanmış araç</span> yok`, 'Ofis size araç atadığında burada otomatik görünür.'],
    yardim: ['Nasıl kullanılır?', `<span class="hl">Adım adım</span> YOYO ile sevkiyat`, 'Kim ne yapar, bir araç nasıl yüklenir ve sevke hazırlanır, hepsi bu sayfada.'],
    dagitim: ['Dağıtım ve alım', (st.pickups || []).some(p => p.status === 'BEKLIYOR') ? `<span class="hl">${st.pickups.filter(p => p.status === 'BEKLIYOR').length} alım</span> araç bekliyor` : `<span class="hl">${sh.filter(s => s.status === 'YOLDA').length} araç</span> dağıtımda`, 'Rota, teslim sırası, alım talepleri ve şoför bildirimleri. Güvenlik ve kapasite kuralları her zaman önce gelir.'],
    rota: sh.some(s => YE.onRoad(s)) ? ['Rotam', `Merhaba ${esc(first)}, <span class="hl">rotanız</span> hazır`, 'Durakları sırayla izleyin; teslim ve alımları buradan onaylayın.'] : ['Rotam', `Merhaba ${esc(first)}, şu an <span class="hl">aktif rota</span> yok`, 'Ofis size araç atadığında ve araç sevke hazır olduğunda rotanız burada görünür.'],
    mt: (() => { const my = (st.pickups || []).filter(p => p.mtId === st.me.id), chk = my.filter(p => p.status === 'TAMAMLANDI').length;
      return ['Müşteri temsilcisi', chk ? `<span class="hl">${chk} iş</span> evrak kontrolü bekliyor` : `Merhaba ${esc(first)}, <span class="hl">${my.filter(p => !['KAPANDI', 'IPTAL'].includes(p.status)).length} açık iş</span>`, 'Yük tipi, ölçü, ağırlık, çıkış ve varış yeriyle iş açın; şoför teslim evrakını işleyince iş tamamlanır, evrak kontrolüyle kapanır.']; })(),
    forklift: ['Forklift ekranı', loading ? `<span class="hl">${loading} araç</span> yükleniyor` : 'Yükleme <span class="hl">bekleniyor</span>', 'Sıradaki yükü okutun; yeri, katı ve yönü ekranda.']
  }[ui.tab];
  return `<div class="page-head"><span class="eyebrow">${H[0]}</span><h1>${H[1]}</h1><p>${H[2]}</p></div>${ui.tab === 'gorev' || ui.tab === 'forklift' ? offlineBanner() : ''}`;
}
function go(t) { ui.tab = t; ui.flash = null; render(); window.scrollTo(0, 0); }

const prod = id => st.products.find(p => p.id === id) || { name: '?', l: 0, w: 0, h: 0, kg: 0 };
const byId = id => st.shipments.find(s => s.id === id);
function bar(a, b, okk) { return `<div class="progress${okk ? ' ok' : ''}"><i style="width:${b ? a / b * 100 : 0}%"></i></div>`; }
function badge(s) { return `<span class="badge b-${s}">${STATUS[s]}</span>`; }
function tags(p) {
  return (p.inactive ? '<span class="tag t-fr">PASİF</span>' : '') + (p.adr ? `<span class="tag t-adr">ADR ${esc(p.adr)}${p.unNo ? ' · UN' + esc(p.unNo) : ''}</span>` : '') + (p.fragile ? '<span class="tag t-frg">KIRILGAN</span>' : '')
    + (p.stack ? `<span class="tag t-st">İSTİFLENİR${p.maxLayers ? ' ≤' + p.maxLayers + ' KAT' : ''}</span>` : '') + (p.thisSideUp ? '<span class="tag t-st">↑ BU TARAF YUKARI</span>' : '')
    + (p.tempMin != null ? `<span class="tag t-cold">${p.tempMin}…${p.tempMax} °C</span>` : '') + (p.food ? '<span class="tag t-st">GIDA</span>' : '')
    + (p.lotControl ? '<span class="tag t-st">LOT</span>' : '') + (p.expiryControl ? '<span class="tag t-st">SKT</span>' : '') + (p.humidity ? '<span class="tag t-st">NEM</span>' : '');
}
// Tamamlanan: dolu turkuaz ve tik · etkin: lacivert ve halkalı · bekleyen: çerçeveli ve soluk; adımlar ince çizgiyle bağlı
function stepper(s) { const k = STEPIDX[s.status], n = YE.onRoad(s) && s.status !== 'SEVK' || YE.isClosed(s) ? 7 : 6; return `<ol class="stepper" aria-label="Araç adımları">${STEPS.slice(0, n).map((n, i) => `<li class="${i < k ? 'done' : i === k ? 'now' : 'todo'}"${i === k ? ' aria-current="step"' : ''}>${ic(i < k ? 'tamam' : STEPIC[i])}<span>${n}</span></li>`).join('')}</ol>`; }
function allPhotos(s) {
  const a = s.photos.map(p => ({ name: p.name, url: p.url, t: p.t, who: p.who }));
  if (s.weigh) a.push({ name: 'Kantar', url: s.weigh.url, t: s.weigh.t, who: s.weigh.who });
  if (s.sealCheck) a.push({ name: 'Mühür ' + s.sealCheck.no, url: s.sealCheck.url, t: s.sealCheck.t, who: s.sealCheck.who });
  s.units.forEach(u => [].concat(u.issue || [], u.issueClosed || []).forEach(i => { if (i.url) a.push({ name: `Sorun · ${u.code} · ${ISSUE[i.type]}`, url: i.url, t: i.t, who: i.who }); }));
  (s.photosVoid || []).forEach(p => a.push({ name: `GEÇERSİZ · ${p.name}`, url: p.url, t: p.t, who: p.who }));
  return a;
}
function photoTile(p) { return `<div class="photo"><img loading="lazy" src="${esc(p.url)}" alt="${esc(p.name)}" onclick="viewPhoto(${J(p.url)},${J(p.name)})"><small><b>${esc(p.name)}</b><br>${fdt(p.t)} · ${esc(p.who)}</small></div>`; }
function viewPhoto(url, name) { openModal(`<div class="card-h"><h2>${esc(name)}</h2><button class="btn" onclick="closeModal()">Kapat</button></div><img src="${esc(url)}" style="width:100%;border-radius:12px">`); }
function openModal(h) { const m = $('#modal'); m.innerHTML = `<div class="box">${h}</div>`; m.hidden = false; }
function closeModal() { const m = $('#modal'); if (m._stream) { m._stream.getTracks().forEach(t => t.stop()); m._stream = null; } m.hidden = true; m.innerHTML = ''; }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

/* üstten plan: kapı solda, kabin sağda */
// Dar ekranda plan dikey çizilir: kabin üstte, kapı (forkliftin girdiği yer) altta, sol/sağ kapıdan bakıldığı gibi.
const narrow = () => matchMedia('(max-width:560px)').matches;
// SVG ekrana sığdırılırken ölçeklenir; etiket boyutu tahmini ölçeğe göre seçilir ki ekranda ~12–13 px kalsın
const planScale = (Wv, Hv) => { const w = Math.max(240, Math.min(innerWidth, 1000) - 72); return Math.min(w / Wv, Hv ? innerHeight * .8 / Hv : 9); };
const lblSize = sc => Math.round(Math.min(36, Math.max(11, 12.5 / sc)));
matchMedia('(max-width:560px)').addEventListener('change', () => { if (st && $('#app').dataset.view !== 'login') safeRender(); });
function planSVG(s, plan, curCode, flat) {
  if (!flat && narrow()) return planSVGv(s, plan, curCode);
  const vt = VT[s.vtype], door = 50, cab = 70, pad = 10;
  const Wv = pad + door + vt.L + cab + pad, lf = lblSize(planScale(Wv)), oy = lf + 16, Hv = oy + vt.W + lf + 20, ox = pad + door, fsz = `style="font-size:${lf}px"`;
  const loaded = new Set((s.units || []).filter(u => u.loaded).map(u => u.code));
  let g = `<svg class="plan" viewBox="0 0 ${Wv} ${Hv}" role="img" aria-label="Araç yükleme planı, üstten görünüm">`;
  g += `<rect class="cargo" x="${ox}" y="${oy}" width="${vt.L}" height="${vt.W}" rx="6"/>`;
  g += `<rect class="cab" x="${ox + vt.L + 6}" y="${oy + 18}" width="${cab - 10}" height="${vt.W - 36}" rx="16"/>`;
  g += `<text class="lbl" x="${ox + vt.L + cab / 2}" y="${oy + vt.W / 2}" text-anchor="middle" dominant-baseline="middle" transform="rotate(90 ${ox + vt.L + cab / 2} ${oy + vt.W / 2})" ${fsz}>KABİN</text>`;
  g += `<text class="lbl" x="${pad + 20}" y="${oy + vt.W / 2}" text-anchor="middle" dominant-baseline="middle" transform="rotate(-90 ${pad + 20} ${oy + vt.W / 2})" ${fsz}>KAPI</text>`;
  g += `<text class="lbl" x="${ox}" y="${oy - 8}" ${fsz}>SOL ↑ (kapıdan kabine bakarken)</text><text class="lbl" x="${ox}" y="${oy + vt.W + lf + 6}" ${fsz}>SAĞ ↓</text>`;
  plan.stacks.forEach(sk => {
    const n = sk.codes.filter(c => loaded.has(c)).length, tot = sk.codes.length, isCur = curCode && sk.codes.includes(curCode);
    const cls = isCur ? 'cur' : n === tot ? 'done' : n ? 'part' : 'todo';
    const x = ox + (vt.L - sk.x - sk.dl), y = oy + sk.y;
    g += `<g class="st ${cls}${sk.adr ? ' adr' : ''}"><rect x="${x + 3}" y="${y + 3}" width="${sk.dl - 6}" height="${sk.dw - 6}" rx="6"/><text x="${x + sk.dl / 2}" y="${y + sk.dw / 2}">${isCur ? 'K' + (sk.codes.indexOf(curCode) + 1) : n + '/' + tot}</text>${sk.adr ? `<use class="adr-i" href="#yi-uyari" x="${x + sk.dl - 9 - az(sk.dl, sk.dw)}" y="${y + 9}" width="${az(sk.dl, sk.dw)}" height="${az(sk.dl, sk.dw)}"/>` : ''}</g>`;
  });
  return g + '</svg>';
}
function planSVGv(s, plan, curCode) {
  const vt = VT[s.vtype], pad = 12, cab = 64, gap = 10;
  // yükün bitmediği boş taban kırpılır (en az %35'i gösterilir), böylece yük daha büyük görünür
  const used = plan.stacks.reduce((m, k) => Math.max(m, k.x + k.dl), 0), L = Math.min(vt.L, Math.max(used + 90, Math.round(vt.L * .35))), cut = vt.L - L > 60;
  const LL = cut ? L : vt.L, Wv = pad * 2 + vt.W, fs = lblSize(planScale(Wv, pad * 2 + cab + gap + LL + 80)), top = pad + fs + 8, door = fs + 22 + (cut ? fs + 10 : 0);
  const ox = pad, oy = top + cab + gap, Hv = oy + LL + door;
  const loaded = new Set((s.units || []).filter(u => u.loaded).map(u => u.code));
  let g = `<svg class="plan v" viewBox="0 0 ${Wv} ${Hv}" role="img" aria-label="Araç yükleme planı, üstten görünüm">`;
  g += `<text class="lbl" x="${ox}" y="${pad + fs}" style="font-size:${fs}px">← SOL</text><text class="lbl" x="${ox + vt.W}" y="${pad + fs}" text-anchor="end" style="font-size:${fs}px">SAĞ →</text>`;
  g += `<rect class="cab" x="${ox + 22}" y="${top}" width="${vt.W - 44}" height="${cab}" rx="18"/>`;
  g += `<text class="lbl cabl" x="${ox + vt.W / 2}" y="${top + cab / 2}" text-anchor="middle" dominant-baseline="middle" style="font-size:${Math.min(fs, 30)}px">KABİN</text>`;
  g += cut ? `<path class="cargo" d="M${ox} ${oy + LL}V${oy + 8}q0-8 8-8H${ox + vt.W - 8}q8 0 8 8V${oy + LL}"/><path class="cut" d="M${ox} ${oy + LL}h${vt.W}"/>`
    + `<text class="lbl" x="${ox + vt.W / 2}" y="${oy + LL + fs + 6}" text-anchor="middle" style="font-size:${Math.round(fs * .8)}px">+${fmt((vt.L - LL) / 100)} m boş</text>`
    : `<rect class="cargo" x="${ox}" y="${oy}" width="${vt.W}" height="${vt.L}" rx="8"/>`;
  g += `<text class="lbl" x="${ox + vt.W / 2}" y="${oy + LL + door - 8}" text-anchor="middle" style="font-size:${fs}px">KAPI</text>`;
  plan.stacks.forEach(sk => {
    const n = sk.codes.filter(c => loaded.has(c)).length, tot = sk.codes.length, isCur = curCode && sk.codes.includes(curCode);
    const cls = isCur ? 'cur' : n === tot ? 'done' : n ? 'part' : 'todo';
    // yatay çizimde kabin sağda, üst kenar sol; dikeyde kabin üstte, sol kenar solda
    const x = ox + sk.y, y = oy + sk.x, w = sk.dw, h = sk.dl, tf = Math.max(20, Math.min(w, h) * .3);
    g += `<g class="st ${cls}${sk.adr ? ' adr' : ''}"><rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h - 8}" rx="8"/><text x="${x + w / 2}" y="${y + h / 2}" style="font-size:${tf}px">${isCur ? 'K' + (sk.codes.indexOf(curCode) + 1) : n + '/' + tot}</text>${sk.adr ? `<use class="adr-i" href="#yi-uyari" x="${x + w - 10 - az(w, h)}" y="${y + 10}" width="${az(w, h)}" height="${az(w, h)}"/>` : ''}</g>`;
  });
  return g + '</svg>';
}
function planSummary(p) {
  return `<div class="grid g4" style="margin-bottom:10px">
    <div class="kpi"><small>Taban doluluğu</small><b>${pct(p.stats.floor)}</b></div>
    <div class="kpi"><small>Hacim doluluğu</small><b>${pct(p.stats.volume)}</b></div>
    <div class="kpi"><small>Toplam ağırlık</small><b>${fmt(p.stats.totalKg)} kg</b><small>Limitin ${pct(p.stats.weight)}</small></div>
    <div class="kpi"><small>Kullanılan boy</small><b>${fmt(p.stats.loadLen / 100)} m</b><small>${p.stats.stacks} istif · ${p.seq.length} birim</small></div></div>
    ${planWarn(p).map(w => `<div class="flash err">${ic('uyari')}${esc(w)}</div>`).join('')}${p.notes.map(n => `<div class="note">${esc(n)}</div>`).join('')}${planChecks(p)}`;
}
// doğrulama kartlarında gösterilen hatalar üstte tekrar edilmez
const planWarn = p => { const v = p.validation; if (!v) return p.warnings; const m = new Set(['physical', 'weight', 'access'].flatMap(k => v[k].issues.map(i => i.msg))); return p.warnings.filter(w => !m.has(w)); };
/* ---------- Faz 2: yükleme planının üç bağımsız doğrulaması ---------- */
const VLVL = { ok: ['tamam', 'Uygun'], warn: ['uyari', 'Uyarılı'], err: ['kapat', 'Uygun değil'] };
const VNAME = { physical: ['plan-ustten', 'a) Fiziksel yerleşim', 'Boyut, istif dayanımı, kapı yönü, ADR ayrımı, sabitleme'], weight: ['kantar', 'b) Ağırlık ve kapasite', 'Toplam tonaj, aks dağılımı, ağırlık merkezi'], access: ['rota', 'c) Teslimat erişilebilirliği', 'Durak sırası ve boşaltma yönü'] };
function cogSVG(p, vtype) {
  const c = p.validation.weight.cog, vt = VT[vtype]; if (!c || !vt) return '';
  const W = 220, k = W / vt.L, H = Math.max(28, vt.W * k), st = (p.stacks || []).map(x => `<rect x="${(x.x * k).toFixed(1)}" y="${(x.y * k).toFixed(1)}" width="${(x.dl * k).toFixed(1)}" height="${(x.dw * k).toFixed(1)}" class="cg-st${x.adr ? ' adr' : ''}"/>`).join('');
  return `<svg class="cogsvg" viewBox="-4 -4 ${W + 8} ${H + 8}" role="img" aria-label="Ağırlık merkezi (üstten görünüm)"><rect x="0" y="0" width="${W}" height="${H.toFixed(1)}" class="cg-box"/><rect x="-4" y="${(H / 2 - 8).toFixed(1)}" width="4" height="16" class="cg-cab"/>${st}
    <line x1="0" x2="${W}" y1="${(H / 2).toFixed(1)}" y2="${(H / 2).toFixed(1)}" class="cg-mid"/><circle cx="${(c.x * k).toFixed(1)}" cy="${(c.y * k).toFixed(1)}" r="5" class="cg-dot"/></svg>`;
}
function vCard(k, o, extra) {
  const [icn, title, sub] = VNAME[k], L = VLVL[o.level] || VLVL.ok;
  return `<div class="vcard v-${o.level}"><div class="vc-h">${ic(icn)}<div><b>${title}</b><small>${sub}</small></div><span class="vc-s">${ic(L[0])}${L[1]}</span></div>
    ${o.issues.length ? `<ul class="vc-i">${o.issues.map(i => `<li class="${i.level}">${esc(i.msg)}</li>`).join('')}</ul>` : ''}${extra || ''}${o.notes.length ? `<ul class="vc-n">${o.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}</div>`;
}
function planChecks(p, vtype) {
  const v = p && p.validation; if (!v) return '';
  const w = v.weight, a = v.access, vt = vtype || ui.vtypeFor;
  const axles = (w.axles || []).map(x => `<div class="vc-ax"><small>${esc(x.name)}</small>${bar(Math.min(x.kg, x.max), x.max, x.kg <= x.max)}<small>${fmt(x.kg / 1000)} / ${fmt(x.max / 1000)} t</small></div>`).join('');
  const cog = w.cog ? `<p class="vc-cg"><small>Ağırlık merkezi: kabinden ${fmt(w.cog.x / 100)} m · yanal ${fmt(w.cog.y)} cm · yükseklik ${fmt(w.cog.z)} cm</small></p>${vt ? cogSVG(p, vt) : ''}` : '';
  const stops = a.perStop.length ? `<ul class="vc-st">${a.perStop.map(x => `<li class="${x.ok ? 'ok' : 'err'}">${ic(x.ok ? 'tamam' : 'uyari')}<b>${x.stop ? x.stop + '. durak' : 'Sırasız'}</b> · ${x.units} birim${x.blockedBy.length ? ' · önünü kapatan: ' + x.blockedBy.map(b => b ? b + '. durak' : 'sırasız').join(', ') : ''}</li>`).join('')}</ul>` : '';
  return `<div class="vcards">${vCard('physical', v.physical)}${vCard('weight', w, axles + cog)}${vCard('access', a, `<p class="vc-cg"><small>Yükleme / boşaltma yönü: ${esc(SEL.loadSide[a.access] || a.access)}</small></p>` + stops)}</div>`;
}

/* ---------- Faz 2: ADR uygunluk ve yükleme / sevk öncesi kontrol listesi ---------- */
const ADRG = { isaret: 'İşaretleme ve etiket', evrak: 'Taşıma evrakı', surucu: 'Sürücü', arac: 'Araç ve ekipman', yuk: 'Yük ve ayrıştırma' };
function adrCard(s, office) {
  const A = s.adrState; if (!A) return '';
  const edit = !isDone(s), fn = office ? 'officeAct' : 'act';
  const rows = A.rows.map(r => `<tr><td><b>UN ${esc(r.un || '—')}</b></td><td>${esc(r.psn || r.name)}</td><td>${esc(r.labels.join(' + '))}${r.pg ? ' · AG ' + esc(r.pg) : ''}</td><td>${r.lq ? 'LQ' : r.eq ? 'EQ' : r.cat + '. kat.'}</td><td>${r.n} birim · ${fmt(r.qty)} kg/L</td><td>${r.lq || r.eq ? '—' : fmt(r.points)}</td></tr>`).join('');
  const items = Object.keys(ADRG).map(g => { const its = A.items.filter(i => i.g === g); if (!its.length) return '';
    return `<fieldset class="adrg"><legend>${ADRG[g]}</legend>${its.map(i => i.auto
      ? `<div class="chk ${i.ok ? 'ok' : 'bad'}">${ic(i.ok ? 'tamam' : 'kapat')}<span>${esc(i.text)}${!i.ok && i.why ? `<small>${esc(i.why)}</small>` : ''}<small class="muted">Sistem kontrolü</small></span></div>`
      : `<label class="chk${i.done ? ' ok' : ''}"><input type="checkbox" ${i.done ? 'checked' : ''} ${edit ? '' : 'disabled'} onchange="${fn}(${J(s.id)},'adrCheck',{items:{${J(i.id)}:this.checked}})"><span>${esc(i.text)}${(i.detail || []).map(([k, v]) => `<small><span>${esc(k)}</span> <b>${esc(v)}</b></small>`).join('')}${i.done && i.by ? `<small class="muted">${esc(i.by)} · ${fdt(i.t)}</small>` : ''}</span></label>`).join('')}</fieldset>`; }).join('');
  return `<div class="sub adrcard ${A.ready ? 'ready' : 'block'}"><div class="card-h" style="margin-bottom:6px"><h3 style="margin:0" class="ih">${ic('sorun-uyari')}ADR uygunluk ve sevk öncesi kontrol listesi</h3><span class="tag ${A.ready ? 't-ok' : 't-adr'}">${A.doneCount}/${A.total}</span></div>
    <p style="margin:4px 0" class="row"><b>${esc(A.modeText)}</b>${A.mode === 'TAM' || A.mode === 'MUAF' ? `<span>1.1.3.6 puanı:</span><b>${A.cat0 ? '—' : fmt(A.points)}</b>` : ''}${A.tunnel ? `<span>Tünel kodu:</span><b>${esc(A.tunnel)}</b>` : ''}</p>
    <div class="tbl"><table class="adrt"><thead><tr><th>UN</th><th>Resmî taşıma adı</th><th>Sınıf / etiket</th><th>Muafiyet / kategori</th><th>Miktar</th><th>Puan</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${A.errors.map(e => `<div class="flash err">${ic('uyari')}${esc(e)}</div>`).join('')}${A.warnings.map(e => `<div class="note w">${ic('uyari')}${esc(e)}</div>`).join('')}${A.notes.map(e => `<div class="note">${esc(e)}</div>`).join('')}
    <div class="adrgs">${items}</div>
    <div class="flash ${A.ready ? 'ok' : 'warn'}" style="margin-top:10px">${A.ready ? ic('tamam') + 'Zorunlu ADR maddeleri tamam: araç sevke hazırlanabilir.' : ic('kilit') + 'Zorunlu maddeler tamamlanmadan araç “Sevke Hazır” durumuna geçemez.'}</div></div>`;
}

/* ---------- Faz 2: hazırlık alanı (staging) ---------- */
const STG = YE.STAGE, unitStage = YE.unitStage;
const zones = kinds => ((st.settings && st.settings.zones) || []).filter(z => z.active && (!kinds || kinds.includes(z.kind)));
const zoneName = id => { const z = ((st.settings && st.settings.zones) || []).find(x => x.id === id); return z ? z.name : ''; };
const zoneOpts = (kinds, sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + zones(kinds).map(z => `<option value="${esc(z.id)}" ${z.id === sel ? 'selected' : ''}>${esc(z.name)}${z.adrAllowed ? ' · ADR' : ''}</option>`).join('');
function stageCounts(s) {
  const c = {}; s.units.forEach(u => { const k = unitStage(u); c[k] = (c[k] || 0) + 1; });
  return `<div class="stgc">${Object.keys(STG).filter(k => c[k]).map(k => `<span class="tag stg-${k}">${STG[k]}: ${c[k]}</span>`).join('')}</div>`;
}
function stagingPanel(s) {
  const qs = s.units.filter(u => u.quarantine && !u.removed), ms = s.units.filter(u => (u.misScans || []).length);
  const edit = !isDone(s);
  return `<div class="sub" style="margin:14px 0"><h3 style="margin-top:0" class="ih">${ic('konum')}Rampa ve hazırlık alanı</h3>
    <div class="grid g3"><div><label>Rampa</label><select id="stgDock" ${edit ? '' : 'disabled'}>${zoneOpts(['RAMPA'], s.dockId, '— seçilmedi —')}</select></div>
    <div><label>Hazırlık alanı</label><select id="stgArea" ${edit ? '' : 'disabled'}>${zoneOpts(['HAZIRLIK'], s.stagingId, '— seçilmedi —')}</select></div>
    <div style="display:flex;align-items:flex-end">${edit ? `<button class="btn sm" onclick="officeAct(${J(s.id)},'setStaging',{dock:$('#stgDock').value,staging:$('#stgArea').value})">Kaydet</button>` : ''}</div></div>
    ${stageCounts(s)}
    ${qs.map(u => `<div class="aprow2"><div><b>${esc(u.code)}</b> · ${esc(prod(u.pid).name)} · <span class="tag t-adr">Karantina: ${esc(SEL.quarantine[u.quarantine.reason])}</span><br><small>${esc(u.quarantine.by)} · ${fdt(u.quarantine.t)}${u.quarantine.note ? ' · ' + esc(u.quarantine.note) : ''}</small>${u.quarantine.url ? ` <a href="#" onclick="event.preventDefault();viewPhoto(${J(u.quarantine.url)},'Karantina fotoğrafı')">Fotoğraf</a>` : ''}</div>
      <div class="row"><button class="btn sm" onclick="releaseUnit(${J(s.id)},${J(u.code)},'return')">Serbest bırak (yeniden okutulur)</button><button class="btn sm" onclick="releaseUnit(${J(s.id)},${J(u.code)},'remove')">Sevkiyattan çıkar</button></div></div>`).join('')}
    ${ms.length ? `<div class="flash err" style="margin-top:10px">${ic('uyari')}Yanlış araca okutma: ${ms.map(u => esc(u.code) + ' → ' + u.misScans.map(m => esc(m.plate) + ' (' + fdt(m.t) + ', ' + esc(m.by) + ')').join(', ')).join('; ')}</div>` : ''}</div>`;
}
function releaseUnit(id, code, decision) {
  const note = prompt(decision === 'remove' ? `${code} sevkiyattan çıkarılsın. Açıklama:` : `${code} karantinadan çıksın. Açıklama:`, '');
  if (note === null) return;
  officeAct(id, 'release', { code, decision, note });
}
function stageModal(id) {
  const s = byId(id); if (!s) return;
  const us = live(s).filter(u => !u.loaded);
  openModal(`<div class="card-h"><h2>${ic('konum')}Toplama, hazırlık alanı ve karantina</h2><button class="btn" onclick="closeModal()">Kapat</button></div>
    <p class="muted">Birimi seçin ya da barkodunu okutun. Başka sevkiyata rezerve bir birim okutulursa işlem engellenir ve o sevkiyata uyarı yazılır.</p>
    <div class="grid g2"><div><label>Birim (SSCC / kod)</label><input id="sgCode" list="sgList" placeholder="Barkodu okutun"><datalist id="sgList">${us.map(u => `<option value="${esc(u.sscc || u.code)}">${esc(u.code)} · ${esc(prod(u.pid).name)} · ${STG[unitStage(u)]}</option>`).join('')}</datalist></div>
    <div><label>Alan</label><select id="sgZone">${zoneOpts(['HAZIRLIK', 'RAMPA'], s.stagingId || s.dockId)}</select></div></div>
    <div class="row" style="margin-top:10px"><button class="btn" onclick="stageDo(${J(id)},'pick')">Toplanıyor olarak işaretle</button><button class="btn accent" onclick="stageDo(${J(id)},'stage')">Alana al</button></div>
    <h3 style="margin:18px 0 6px">Yükleme öncesi karantina</h3>
    <div class="grid g2"><div><label>Neden</label><select id="sgReason">${Object.entries(SEL.quarantine).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div><div><label>Açıklama</label><input id="sgNote" maxlength="300"></div></div>
    <div class="row" style="margin-top:10px"><button class="btn" onclick="pickPhoto(d=>{ui.tmp.qphoto=d;toast('Fotoğraf eklendi.')})">${ic('kamera')}Fotoğraf (isteğe bağlı)</button><button class="btn warn" onclick="stageDo(${J(id)},'quarantine')">${ic('uyari')}Karantinaya al</button></div>`);
}
async function stageDo(id, action) {
  const code = $('#sgCode').value.trim(); if (!code) return toast('Birimi seçin ya da okutun.');
  const data = action === 'quarantine' ? { code, reason: $('#sgReason').value, note: $('#sgNote').value, photo: ui.tmp.qphoto } : { code, zone: $('#sgZone').value };
  await act(id, action, data); if (action === 'quarantine') ui.tmp.qphoto = null;
  closeModal(); render();
}
// Ofis · Hazırlık bölümü: alan tanımları, birimlerin anlık durumu, uyarılar
function stagingPage() {
  if (!ui.stgBusy && (!ui.stg || ui.stg.v !== st.version)) { ui.stgBusy = true; api('GET', '/api/staging').then(r => { ui.stg = Object.assign(r, { v: st.version }); }).catch(() => {}).finally(() => { ui.stgBusy = false; if (ui.tab === 'ofis' && ui.osec === 'hazir') render(); }); }
  const d = ui.stg; if (!d) return `<div class="card empty">Yükleniyor…</div>`;
  const f = ui.stgF || (ui.stgF = { zone: '', stage: '', q: '' });
  const rows = d.units.filter(r => (!f.zone || r.zone === f.zone) && (!f.stage || r.stage === f.stage) && (!f.q || [r.code, r.sscc, r.plate, r.order, r.product].join(' ').toLocaleUpperCase('tr').includes(f.q.toLocaleUpperCase('tr'))));
  return `<div class="card"><div class="card-h"><h2>${ic('konum')}Hazırlık ve sevkiyat stoku</h2><span class="muted">${d.units.length} birim · sevkiyata rezerve</span></div>
    <div class="stgk">${Object.keys(STG).filter(k => k !== 'CIKARILDI').map(k => `<button type="button" class="kpi ${f.stage === k ? 'on' : ''}" onclick="ui.stgF.stage=ui.stgF.stage==='${k}'?'':'${k}';render()"><small>${STG[k]}</small><b${k === 'KARANTINA' && d.summary[k] ? ' class="bad"' : ''}>${d.summary[k] || 0}</b></button>`).join('')}</div>
    ${d.alerts.length ? `<div class="sub" style="margin-top:12px;border-left:4px solid var(--err)"><h3 style="margin-top:0">${ic('uyari')}Yanlış araca okutma uyarıları</h3>${d.alerts.slice(0, 20).map(a => `<div class="aprow2"><span><b>${esc(a.sscc || a.code)}</b> ${esc(a.reservedPlate)} sevkiyatına rezerve; <b>${esc(a.plate)}</b> aracında okutuldu (${esc(a.where)}) · ${esc(a.by)}</span><small>${fdt(a.t)}</small></div>`).join('')}</div>` : ''}
    <div class="grid g3" style="margin-top:14px"><div><label>Alan</label><select onchange="ui.stgF.zone=this.value;render()"><option value="">Tümü</option>${d.zones.map(z => `<option value="${esc(z.id)}" ${f.zone === z.id ? 'selected' : ''}>${esc(z.name)}</option>`).join('')}</select></div>
    <div><label>Durum</label><select onchange="ui.stgF.stage=this.value;render()"><option value="">Tümü</option>${Object.entries(STG).map(([k, v]) => `<option value="${k}" ${f.stage === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div><label>Ara (SSCC, plaka, sipariş)</label><input value="${esc(f.q)}" onchange="ui.stgF.q=this.value;render()"></div></div>
    <div class="tbl" style="margin-top:10px"><table><thead><tr><th>Birim / SSCC</th><th>Ürün</th><th>Sevkiyat (rezerve)</th><th>Alan</th><th>Durum</th></tr></thead><tbody>
    ${rows.slice(0, 300).map(r => `<tr class="rowlink" onclick="detail(${J(r.shipId)})"><td><b>${esc(r.code)}</b>${r.sscc ? '<br><small>' + esc(r.sscc) + '</small>' : ''}</td><td>${esc(r.product)}${r.adr ? ' <span class="tag t-adr">ADR ' + esc(r.adr) + '</span>' : ''}</td><td>${esc(r.plate)} · ${esc(r.order)}<br><small>${STATUS[r.shipStatus]}</small></td><td>${esc(zoneName(r.zone) || '—')}</td><td><span class="tag stg-${r.stage}">${STG[r.stage]}</span>${r.misScans.length ? ' ' + ic('uyari') : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Kayıt yok.</td></tr>'}
    </tbody></table></div>${rows.length > 300 ? `<p class="muted">İlk 300 kayıt gösteriliyor; filtreyi daraltın.</p>` : ''}</div>
  <div class="card"><div class="card-h"><h2>${ic('roller')}Depo, rampa ve hazırlık alanları</h2><button class="btn sm" onclick="zoneModal()">${ic('arti')}Alan ekle</button></div>
    <div class="tbl"><table><thead><tr><th>Ad</th><th>Tür</th><th>Doluluk</th><th>ADR'ye uygun</th><th>Durum</th><th></th></tr></thead><tbody>
    ${d.zones.map(z => `<tr><td><b>${esc(z.name)}</b></td><td>${esc(SEL.zoneKind[z.kind])}</td><td>${z.count}${z.capacity ? ' / ' + z.capacity : ''}${z.capacity && z.count > z.capacity ? ' ' + ic('uyari') : ''}</td><td>${z.adrAllowed ? 'Evet' : 'Hayır'}</td><td>${z.active ? 'Aktif' : 'Pasif'}</td><td><button class="btn sm ghost" onclick="zoneModal(${J(z.id)})">Düzenle</button></td></tr>`).join('')}
    </tbody></table></div><p class="muted" style="margin-bottom:0">YOYO tam kapsamlı WMS değildir: raf adresi ve stok sayımı tutulmaz; yalnızca sevkiyata ayrılmış birimlerin depo çıkışındaki yeri ve durumu izlenir.</p></div>`;
}
function zoneModal(id) {
  const z = id ? ui.stg.zones.find(x => x.id === id) : { kind: 'HAZIRLIK', name: '', capacity: '', adrAllowed: false, active: true };
  openModal(`<div class="card-h"><h2>${id ? 'Alanı düzenle' : 'Yeni alan'}</h2><button class="btn" onclick="closeModal()">Kapat</button></div>
    <form onsubmit="event.preventDefault();saveZone(${J(id || '')},this)"><div class="grid g2">
    <div><label>Ad</label><input name="name" maxlength="40" value="${esc(z.name)}" required></div>
    <div><label>Tür</label><select name="kind">${Object.entries(SEL.zoneKind).map(([k, v]) => `<option value="${k}" ${z.kind === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
    <div><label>Kapasite (birim; boş: sınırsız)</label><input name="capacity" type="number" min="1" value="${esc(z.capacity == null ? '' : z.capacity)}"></div>
    <div style="display:flex;flex-direction:column;gap:8px;justify-content:flex-end"><label class="chk"><input type="checkbox" name="adrAllowed" ${z.adrAllowed ? 'checked' : ''}><span>Tehlikeli madde (ADR) bekletilebilir</span></label><label class="chk"><input type="checkbox" name="active" ${z.active ? 'checked' : ''}><span>Aktif</span></label></div></div>
    <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn cta">Kaydet</button></div></form>`);
}
async function saveZone(id, f) {
  try { const r = await api('POST', '/api/zones', { id: id || undefined, name: f.name.value, kind: f.kind.value, capacity: f.capacity.value, adrAllowed: f.adrAllowed.checked, active: f.active.checked });
    if (r.errors) return toast(r.errors.join(' ')); closeModal(); toast('Alan kaydedildi.'); ui.stg = null; await refresh(); } catch (e) {}
}

/* ---------- fotoğraf ve kamera ---------- */
function pickPhoto(cb) {
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'environment');
  i.onchange = () => { const f = i.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => shrink(r.result, cb); r.readAsDataURL(f); };
  i.click();
}
function shrink(src, cb) {
  const img = new Image();
  img.onload = () => { const m = 1280, k = Math.min(1, m / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); cb(c.toDataURL('image/jpeg', .72)); };
  img.onerror = () => toast('Fotoğraf okunamadı.');
  img.src = src;
}
function demoPhoto(text) {
  const c = document.createElement('canvas'); c.width = 480; c.height = 360; const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 480, 360); g.addColorStop(0, '#3b3fd8'); g.addColorStop(1, '#ff7a45'); x.fillStyle = g; x.fillRect(0, 0, 480, 360);
  x.fillStyle = '#fff'; x.font = 'bold 26px sans-serif'; x.fillText('DEMO FOTOĞRAF', 24, 60); x.font = '20px sans-serif';
  String(text).split('\n').forEach((l, i) => x.fillText(l, 24, 110 + i * 32)); x.fillText(new Date().toLocaleString(LOC), 24, 320);
  return c.toDataURL('image/jpeg', .7);
}
async function camScan(cb) {
  if (!('BarcodeDetector' in window)) { toast('Bu cihaz kamerayla barkod okumayı desteklemiyor (HTTPS ve Chrome/Android gerekir). El terminali kullanın.'); return; }
  try {
    const det = new BarcodeDetector(); const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    openModal(`<div class="card-h"><h2>Barkodu kameraya gösterin</h2><button class="btn" onclick="closeModal()">İptal</button></div><video autoplay playsinline muted></video>`);
    const m = $('#modal'); m._stream = stream; const v = m.querySelector('video'); v.srcObject = stream;
    const loop = async () => { if (!m._stream) return; try { const r = await det.detect(v); if (r.length) { closeModal(); cb(r[0].rawValue); return; } } catch (e) {} setTimeout(loop, 250); };
    loop();
  } catch (e) { toast('Kamera açılamadı: ' + e.message); }
}
function photoPicker(key, label, demoText) {
  const d = ui.tmp[key];
  return `<div class="sub" style="margin-top:12px"><div class="row" style="justify-content:space-between"><b>${label}</b>${d ? '<span class="badge b-SEVK">Eklendi</span>' : '<span class="badge b-YUKLENIYOR">Gerekli</span>'}</div>
  ${d ? `<img src="${d}" alt="" style="max-width:220px;border-radius:10px;margin-top:8px;display:block">` : ''}
  <div class="row" style="margin-top:8px"><button class="btn" onclick="pickPhoto(x=>{ui.tmp.${key}=x;render()})">${ic('kamera-kanit')}Fotoğraf çek / seç</button>
  ${st.demo ? `<button class="btn sm ghost" onclick="ui.tmp.${key}=demoPhoto(${J(demoText)});render()">Demo fotoğraf</button>` : ''}</div></div>`;
}
function photoPrompt(s, stg) {
  return `<div class="flash warn" style="font-weight:600">${ic('kamera')} Fotoğraf gerekli: <b>${stg.name}</b>. Fotoğraf eklenmeden yüklemeye devam edilemez.
  <div class="row" style="margin-top:10px"><button class="btn" onclick="pickPhoto(x=>act(${J(s.id)},'photo',{stage:${J(stg.id)},data:x}))">${ic('kamera-kanit')}Fotoğraf çek / seç</button>
  ${st.demo ? `<button class="btn sm ghost" onclick="act(${J(s.id)},'photo',{stage:${J(stg.id)},data:demoPhoto(${J(stg.name + '\n' + s.plate)})})">Demo fotoğraf</button>` : ''}</div></div>`;
}
function scanForm(fn) {
  return `<form class="scan" onsubmit="event.preventDefault();${fn}(this.c.value);this.c.value=''"><input id="scanIn" name="c" autocomplete="off" autocapitalize="characters" placeholder="Barkodu okutun veya yazın + Enter"><button class="btn primary">Okut</button><button type="button" class="btn" onclick="camScan(${fn})" title="Kamerayla okut" aria-label="Kamerayla okut">${ic('kamera-kanit')}</button></form>`;
}

/* =================== OFİS =================== */
const firstPid = () => (st.products.find(p => !p.inactive) || st.products[0]).id;
const blankDraft = () => ({ plate: '', vtype: 'tir', loaderId: (st.users.find(u => u.role === 'yuklemeci' && u.active) || {}).id, seal: '', sealType: 'PLASTIK', forkliftIds: st.users.filter(u => u.role === 'forklift' && u.active).map(u => u.id), tare: '', info: { priority: 'NORMAL', apptType: 'CANLI', loadSide: 'ARKA' }, orders: [{ no: '', customer: '', lines: [{ pid: firstPid(), qty: 1 }] }] });
/* ---- araç ataması ek bilgileri (WMS alanları) ----
   path: bilgi nesnesinin JS yolu (ör. 'ui.draft.info'); rr: seçim/kutucuk değişince çağrılan yeniden çizim */
const todayTR = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const draftAdr = orders => (orders || []).some(o => (o.lines || []).some(l => prod(l.pid).adr));
function infoInput(f, v, path, rr) {
  const set = `${path}[${J(f.k)}]`;
  if (f.t === 'bool') return `<label class="row chk"><input type="checkbox" ${v ? 'checked' : ''} onchange="${set}=this.checked;${rr}"> ${esc(f.l)}</label>`;
  const lab = `<label>${esc(f.l)}${f.priv ? ' <span class="tag t-st" title="Yalnızca ofis görür (KVKK)">gizli</span>' : ''}</label>`;
  if (f.t === 'sel') return lab + `<select onchange="${set}=this.value;${rr}"><option value="">—</option>${Object.entries(SEL[f.k]).map(([k, n]) => `<option value="${esc(k)}" ${v === k ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  if (f.t === 'area') return lab + `<textarea rows="2" maxlength="${f.max}" oninput="${set}=this.value">${esc(v)}</textarea>`;
  const type = { num: 'text', dt: 'datetime-local', date: 'date', time: 'time', tel: 'tel' }[f.t] || 'text';
  return lab + `<input type="${type}" ${f.t === 'num' ? 'inputmode="decimal"' : `maxlength="${f.max || 40}"`} value="${esc(v)}" placeholder="${esc(f.ph || '')}" oninput="${set}=this.value">`;
}
function infoSections(info, path, rr, ctx) {
  const ci = cleanInfo(info), chk = validateInfo(ci, Object.assign({ today: todayTR() }, ctx));
  ui.open = ui.open || { rampa: true };
  if (ctx.adr) ui.open.surucu = ui.open.surucu ?? true;
  return Object.entries(INFO_GROUPS).map(([g, name]) => {
    const fs = INFO_FIELDS.filter(f => f.g === g && (!f.when || f.when(ci))), n = fs.filter(f => ci[f.k] != null && ci[f.k] !== false).length;
    const wide = f => f.t === 'area' || f.k === 'route' || f.t === 'bool';
    return `<details class="isec" ${ui.open[g] ? 'open' : ''} ontoggle="ui.open[${J(g)}]=this.open">
      <summary><b>${esc(name)}</b><span class="muted">${n ? `${n} alan dolu` : 'isteğe bağlı'}</span>${g === 'surucu' && ctx.adr ? '<span class="tag t-adr">ADR\'li yük</span>' : ''}</summary>
      <div class="grid g4">${fs.map(f => `<div${wide(f) ? ' class="span2"' : ''}>${infoInput(f, info[f.k], path, rr)}</div>`).join('')}</div></details>`;
  }).join('') + (chk.errors.length || chk.warnings.length ? `<div class="flash ${chk.errors.length ? 'err' : 'warn'}" style="margin-top:10px">${[...chk.errors.map(esc), ...chk.warnings.map(w => ic('uyari') + esc(w))].join('<br>')}</div>` : '');
}
/* ---- sipariş ve satır ayrıntıları ----
   o: sipariş (veya düzenlemedeki kopyası); path: JS yolu; lines: [{pid, qty}] (adlar için); key: açık/kapalı durumu */
const wideF = f => f.t === 'area' || f.t === 'bool' || f.k === 'address' || f.k === 'shipToName';
function orderDetails(o, path, rr, key, lines) {
  ui.open = ui.open || { rampa: true };
  const ci = cleanOrderInfo(o), n = ORDER_FIELDS.filter(f => ci[f.k] != null && ci[f.k] !== false).length
    + (o.lines || []).reduce((a, l) => a + LINE_FIELDS.filter(f => l[f.k]).length, 0);
  const groups = Object.entries(ORDER_GROUPS).map(([g, name]) => `<h4 class="gh">${esc(name)}</h4>
    <div class="grid g4">${ORDER_FIELDS.filter(f => f.g === g).map(f => `<div${wideF(f) ? ' class="span2"' : ''}>${infoInput(f, o[f.k], path, rr)}</div>`).join('')}
    ${g === 'teslim' ? `<div style="display:flex;align-items:flex-end"><button type="button" class="btn sm" style="width:100%" onclick="pickOrderLoc(${path},function(){${rr}})">${ic('konum')}Haritadan seç / adresten bul</button></div>` : ''}</div>`).join('');
  const ls = `<h4 class="gh">Ürün satırları: lot ve son kullanma tarihi</h4>` + lines.map((l, j) => `<div class="lrow"><small><b>${l.qty} × ${esc(prod(l.pid).name)}</b></small>
    <div class="grid g4">${LINE_FIELDS.map(f => `<div>${infoInput(f, (o.lines[j] || {})[f.k], `${path}.lines[${j}]`, rr)}</div>`).join('')}</div></div>`).join('');
  return `<details class="isec osec" ${ui.open[key] ? 'open' : ''} ontoggle="ui.open[${J(key)}]=this.open">
    <summary><b>Sipariş ayrıntıları</b><span class="muted">${n ? `${n} alan dolu` : 'teslimat noktası, tarih, referans, lot / SKT · isteğe bağlı'}</span></summary>
    <div class="osec-b">${groups}${ls}</div></details>`;
}
const cleanOrdersC = orders => (orders || []).map(o => Object.assign(cleanOrderInfo(o), { no: norm(o.no || ''), lines: (o.lines || []).map(l => Object.assign({ pid: l.pid }, cleanLineInfo(l))) }));
function orderChecks(orders, info) {
  const c = validateOrders(cleanOrdersC(orders), { today: todayTR(), products: st.products, info: info && cleanInfo(info) });
  return c.errors.length || c.warnings.length ? `<div class="flash ${c.errors.length ? 'err' : 'warn'}" style="margin:6px 0 12px">${[...c.errors.map(esc), ...c.warnings.map(w => ic('uyari') + esc(w))].join('<br>')}</div>` : '';
}
// Okunur değer
function fval(f, v) {
  if (f.t === 'bool') return v ? 'Evet' : 'Hayır';
  if (f.t === 'sel') return SEL[f.k][v] || v;
  if (f.t === 'dt') return new Date(v).toLocaleString(LOC, { dateStyle: 'short', timeStyle: 'short' });
  if (f.t === 'date') return v.split('-').reverse().join('.');
  if (f.t === 'num' && /^temp/.test(f.k)) return v + ' °C';
  if (f.t === 'num' && /Amount|Value/.test(f.k)) return Number(v).toLocaleString(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (f.k === 'maxPalletHeight') return v + ' cm';
  if (f.k === 'shelfLifeMin') return v + ' gün';
  return String(v);
}
const shortL = f => f.l.replace(/ \(.*\)$/, '');
const fieldRows = (fields, obj, only) => fields.filter(f => obj[f.k] != null && obj[f.k] !== '' && (!only || only(f))).map(f => [shortL(f), fval(f, obj[f.k]), f]);
// Detay, rapor ve saha için okunur liste
const infoRows = (s, only) => fieldRows(INFO_FIELDS, s.info || {}, only);
const kvList = rows => `<dl class="kv">${rows.map(([k, v, h]) => `<dt>${esc(k)}${h || ''}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
const orderExtra = (o, only) => fieldRows(ORDER_FIELDS, o, only).map(([k, v]) => `${k}: ${v}`);
// Sahada sipariş kartında: teslim noktası, durak, palet/etiket koşulları, lot/SKT ve not
function orderField(o) {
  const r = orderExtra(o, f => f.field && f.k !== 'orderNote'), ls = o.lines.filter(l => LINE_FIELDS.some(f => l[f.k]));
  if (!r.length && !ls.length && !o.orderNote) return '';
  return `<div class="ofield">${r.length ? `<small>${r.map(esc).join(' · ')}</small>` : ''}${ls.length ? `<small>${ls.map(l => esc(lineText(l))).join('<br>')}</small>` : ''}${o.orderNote ? `<small class="onote">${ic('talimat')} ${esc(o.orderNote)}</small>` : ''}</div>`;
}
const lineText = l => `${l.qty} × ${prod(l.pid).name}` + (fieldRows(LINE_FIELDS, l).length ? ` (${fieldRows(LINE_FIELDS, l).map(([k, v]) => k === 'Son kullanma tarihi' ? 'SKT ' + v : k === 'Parti / lot no' ? 'Lot ' + v : v).join(', ')})` : '');
// Sahada yüklemeciye gösterilen araç / randevu özeti
function fieldInfo(s) {
  const rows = infoRows(s, f => f.field && f.k !== 'instructions'), ins = (s.info || {}).instructions;
  if (!rows.length && !ins) return '';
  return `${ins ? `<div class="flash warn" style="margin:12px 0 0;white-space:pre-line">${ic('talimat')} Yükleme talimatı: ${esc(ins)}</div>` : ''}
  ${rows.length ? `<details class="isec" ${ui.open && ui.open.field === false ? '' : 'open'} ontoggle="(ui.open=ui.open||{}).field=this.open"><summary><b>Araç ve randevu bilgileri</b><span class="muted">${rows.length} bilgi</span></summary>${kvList(rows.map(([k, v]) => [k, v]))}</details>` : ''}`;
}
function vOffice() {
  if (!ui.draft) ui.draft = blankDraft();
  const d = ui.draft, list = [...st.shipments].reverse(), loaders = st.users.filter(u => u.role === 'yuklemeci' && u.active);
  const sec = ['op', 'hazir', 'urun', 'ayar'].includes(ui.osec) ? ui.osec : 'op';
  const nav = `<nav class="osub" aria-label="Ofis bölümleri">${[['op', 'kamyon', 'Operasyon'], ['hazir', 'konum', 'Hazırlık'], ['urun', 'palet', 'Ürünler'], ['ayar', 'roller', 'Ayarlar']].map(([k, i, t]) => `<button type="button" class="${k === sec ? 'on' : ''}"${k === sec ? ' aria-current="page"' : ''} onclick="ui.osec='${k}';render();scrollTo({top:0})">${ic(i)}<span>${t}</span></button>`).join('')}</nav>`;
  if (sec === 'urun') return nav + productsCard();
  if (sec === 'hazir') return nav + stagingPage();
  if (sec === 'ayar') return nav + settingsCards();
  return nav + approvalsCard() + traceCard() + `
  <div class="card">
    <div class="card-h"><h2>${ic('kamyon')}Araçlar ve Sevkiyatlar</h2><span class="muted"><i class="ldot" aria-hidden="true"></i>${st.shipments.length} kayıt · canlı</span></div>
    ${list.length ? `<div class="tbl"><table class="ship-tbl"><thead><tr><th>Plaka</th><th>Araç</th><th>Yüklemeci</th><th>Siparişler</th><th>Durum</th><th>İlerleme</th><th></th></tr></thead><tbody>
    ${list.map(s => { const L = live(s), n = L.length, sc = L.filter(u => u.scanned).length, ld = L.filter(u => u.loaded).length, prep = s.status === 'ATANDI' || s.status === 'HAZIR', oi = openIssues(s).length;
      return `<tr data-sid="${esc(s.id)}" data-st="${s.status}" class="rowlink" onclick="if(!event.target.closest('button,a'))detail(${J(s.id)})"><td class="c-pl">${s.plate ? `<b>${esc(s.plate)}</b>` : `<span class="muted">Araç bekliyor</span>`}</td><td class="c-vt">${VT[s.vtype].name}</td><td class="c-ld">${esc(s.loader)}</td><td class="c-or">${s.orders.map(o => esc(o.no)).join(', ')}</td>
      <td class="c-st">${badge(s.status)}${oi ? ` <span class="tag t-adr" title="Ofis kararı bekliyor">${ic('uyari')} ${oi} sorun</span>` : ''}${s.errors ? ` <span class="tag t-fr">${s.errors} hata</span>` : ''}</td>
      <td class="c-pr">${s.status !== 'SEVK' && (YE.onRoad(s) || YE.isClosed(s)) && s.status !== 'IPTAL' ? (dv => `<small>Teslimat ${dv}/${s.orders.length}</small>${bar(dv, s.orders.length, true)}`)(s.orders.filter(o => o.delivered).length) : `<small>${prep ? 'Doğrulama' : 'Yükleme'} ${prep ? sc : ld}/${n}</small>${bar(prep ? sc : ld, n, isDone(s))}`}</td>
      <td class="c-ac"><div class="row" style="flex-wrap:nowrap"><button class="btn sm" onclick="detail(${J(s.id)})">Detay</button><button class="btn sm ghost" onclick="printLabels(${J(s.id)})">${ic('yazici')}Etiket</button>${s.status === 'SEVK' ? `<button class="btn sm" onclick="officeAct(${J(s.id)},'depart')">${ic('rota')}Yola çıktı</button>` : ''}${s.status === 'PLANLANDI' ? `<button class="btn sm cta" onclick="assignModal(${J(s.id)})">${ic('kamyon')}Araç ata</button>` : ''}${YE.onRoad(s) ? `<button class="btn sm" onclick="markEmpty(${J(s.id)})">${ic('bekliyor')}Boşaltıldı · beklemeye al</button>` : ''}</div></td></tr>`; }).join('')}
    </tbody></table></div>` : `<div class="empty">${ill('bos-arac-listesi', 220)}Henüz araç ataması yok.</div>`}
  </div>

  <div class="card">
    <div class="card-h"><h2>${ic('talimat')}Yeni Araç Ataması</h2><div class="more"><button type="button" class="btn sm ghost more-t" aria-expanded="false" aria-haspopup="true" aria-label="Diğer işlemler" onclick="moreToggle(this)">${ic('menu')}</button><div class="more-m"><button class="btn sm" onclick="importOrdersUI()">${ic('excel-ice-aktar')}Excel/CSV'den sipariş al</button><button class="btn sm ghost" onclick="templateOrders()">${ic('indir')}Şablon</button><button class="btn sm ghost" onclick="ui.draft=blankDraft();ui.preview=null;ui.draftErr=null;render()">${ic('kapat')}Formu temizle</button></div></div></div>
    <div class="grid g5">
      <div><label>Plaka</label><input value="${esc(d.plate)}" oninput="ui.draft.plate=this.value" placeholder="34 ABC 123"></div>
      <div><label>Araç tipi</label><select onchange="ui.draft.vtype=this.value;render()">${Object.entries(VT).map(([k, v]) => `<option value="${k}" ${d.vtype === k ? 'selected' : ''}>${v.name} · maks ${fmt(v.max)} kg</option>`).join('')}</select></div>
      <div><label>Yüklemeci</label><select onchange="ui.draft.loaderId=this.value">${loaders.map(l => `<option value="${esc(l.id)}" ${d.loaderId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
      <div><label>Mühür numarası</label><input value="${esc(d.seal)}" oninput="ui.draft.seal=this.value" placeholder="MH-000000"></div>
      <div><label>Araç darası (kg)</label><input type="number" value="${esc(d.tare)}" oninput="ui.draft.tare=this.value" placeholder="${VT[d.vtype].tare}"></div>
      <div><label>Mühür tipi</label><select onchange="ui.draft.sealType=this.value">${Object.entries(SEL.sealType).map(([k, v]) => `<option value="${k}" ${(d.sealType || 'PLASTIK') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
      <div class="span2"><label>Forklift operatörleri</label>${forkliftPick(d.forkliftIds || [], 'ui.draft.forkliftIds')}</div>${facilitySelect()}
    </div>
    <h3 style="margin:18px 0 4px">Araç, sürücü ve belge bilgileri</h3>
    <p class="muted" style="margin:0 0 10px">Randevu, sürücü, e-İrsaliye, CMR ve ADR bilgileri. Hepsi isteğe bağlıdır; doldurulanlar doğrulanır. <b>Gizli</b> işaretli alanları yalnızca ofis görür.</p>
    ${infoSections(d.info || (d.info = {}), 'ui.draft.info', 'render()', { plate: d.plate, seal: d.seal, adr: draftAdr(d.orders) })}
    <h3 style="margin:18px 0 10px">Siparişler</h3>
    ${d.orders.map((o, i) => `<div class="order-box">
      <div class="grid g3"><div><label>Sipariş no</label><input value="${esc(o.no)}" oninput="ui.draft.orders[${i}].no=this.value" placeholder="SIP-2001"></div>
      <div><label>Müşteri</label><input value="${esc(o.customer)}" oninput="ui.draft.orders[${i}].customer=this.value"></div>
      <div style="display:flex;align-items:flex-end;justify-content:flex-end">${d.orders.length > 1 ? `<button class="btn sm" onclick="ui.draft.orders.splice(${i},1);render()">Siparişi kaldır</button>` : ''}</div></div>
      ${o.lines.map((l, j) => `<div class="line"><select ${l.ssccs ? 'disabled' : ''} onchange="ui.draft.orders[${i}].lines[${j}].pid=this.value;render()" aria-label="Ürün">${st.products.filter(p => !p.inactive || p.id === l.pid).map(p => `<option value="${p.id}" ${l.pid === p.id ? 'selected' : ''}>${esc(p.name)} · ${p.l}×${p.w}×${p.h} cm · ${p.kg} kg${p.adr ? ' · ADR' : ''}${p.fragile ? ' · kırılgan' : ''}</option>`).join('')}</select>
        <input type="number" min="1" value="${l.qty}" ${l.ssccs ? `disabled title="${l.ssccs.length} SSCC dosyadan geldi"` : ''} oninput="ui.draft.orders[${i}].lines[${j}].qty=+this.value" aria-label="Adet">
        <button class="btn sm" onclick="const L=ui.draft.orders[${i}].lines;L.splice(${j},1);if(!L.length)L.push({pid:firstPid(),qty:1});render()" aria-label="Satırı sil">${ic('kapat')}</button></div>`).join('')}
      <button class="btn sm ghost" style="margin-top:8px" onclick="ui.draft.orders[${i}].lines.push({pid:firstPid(),qty:1});render()">${ic('arti')}Ürün satırı</button>
      ${orderDetails(o, `ui.draft.orders[${i}]`, 'render()', 'do' + i, o.lines)}
    </div>`).join('')}
    ${orderChecks(d.orders, d.info)}
    <div class="row" style="justify-content:space-between">
      <button class="btn" onclick="ui.draft.orders.push({no:'',customer:'',lines:[{pid:firstPid(),qty:1}]});render()">${ic('arti')}Sipariş ekle</button>
      <div class="row"><button class="btn" onclick="previewDraft(this)">${ic('plan-ustten')}Yükleme planını önizle</button><button class="btn" onclick="planShipment(this)" title="Araç, yüklemeci ve mühür sonra atanır">Yalnızca planla</button><button class="btn cta" onclick="createShipment(this)">Aracı ata</button></div>
    </div>
    ${ui.draftErr ? `<div class="flash err" style="margin-top:14px">${ui.draftErr.map(esc).join('<br>')}</div>` : ''}
    ${ui.preview ? `<div class="sub" style="margin-top:14px">${(ui.vtypeFor = ui.preview.vtype, planSummary(ui.preview.plan))}${ui.preview.adr ? `<div class="note${ui.preview.adr.errors.length ? ' w' : ''}">${ic('sorun-uyari')}ADR: ${esc(ui.preview.adr.modeText)}${ui.preview.adr.mode === 'TAM' || ui.preview.adr.mode === 'MUAF' ? ' · ' + fmt(ui.preview.adr.points) + ' puan' : ''}${ui.preview.adr.errors.concat(ui.preview.adr.warnings).map(x => '<br>' + esc(x)).join('')}</div>` : ''}${planSVG({ vtype: ui.preview.vtype, units: [] }, ui.preview.plan)}</div>` : ''}
  </div>

  `;
}
/* ---------- ofis: onay talepleri, izlenebilirlik, forklift, mühür / kantar / denetim geçmişi ---------- */
function forkliftPick(sel, path) {
  const fl = st.users.filter(u => u.role === 'forklift' && (u.active || sel.includes(u.id)));
  if (!fl.length) return '<div class="muted" style="padding:10px 0">Forklift operatörü yok.</div>';
  return `<div class="row chips">${fl.map(u => `<label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" style="width:auto" ${sel.includes(u.id) ? 'checked' : ''} onchange="const a=${path}=(${path}||[]).filter(x=>x!==${J(u.id)});if(this.checked)a.push(${J(u.id)})"> ${esc(u.name)}</label>`).join('')}</div>`;
}
function approvalRow(a, withPlate) {
  const own = a.requestedBy && a.requestedBy.id === st.me.id, P0 = a.payload || {};
  const det = [P0.code && 'birim ' + P0.code, P0.otherPlate && 'ait olduğu araç ' + P0.otherPlate, P0.newSeal && `mühür ${P0.oldSeal} → ${P0.newSeal}`, P0.gross && `brüt ${fmt(P0.gross)} kg, net ${fmt(P0.net)} kg, sapma %${fmt(P0.diffPct * 100)}`, (P0.why || []).join(', '), P0.post && 'yolda yapıldı, sonradan onay'].filter(Boolean).join(' · ');
  return `<div class="aprow2"><div><b>${esc(a.no)}</b> · ${esc(YE.APPROVAL[a.kind])}${withPlate ? ` · <a href="#" onclick="event.preventDefault();detail(${J(a.shipId)})">${esc(a.plate)}</a>` : ''}
    <br><small>${esc(a.requestedBy.name)} (${esc(ROLE[a.requestedBy.role] || a.requestedBy.role)}) · ${fdt(a.requestedAt)}${a.reason ? ' · ' + esc(a.reason) : ''}</small>${det ? `<br><small class="muted">${esc(det)}</small>` : ''}
    ${P0.photo && P0.photo.url ? `<br><a href="#" onclick="event.preventDefault();viewPhoto(${J(P0.photo.url)},'Talep fotoğrafı')">Fotoğrafı gör</a>` : ''}</div>
    ${a.status === 'BEKLIYOR' ? (own ? '<small class="muted">Kendi talebiniz: başka bir ofis kullanıcısı karar verir.</small>' : `<div class="row" style="flex-wrap:nowrap"><button class="btn sm ok" onclick="decideReq(${J(a.id)},'approve')">Onayla</button><button class="btn sm" onclick="decideReq(${J(a.id)},'reject')">Reddet</button></div>`)
      : `<small>${esc(YE.APPROVAL_STATUS[a.status])}${a.decidedBy ? ' · ' + esc(a.decidedBy.name) + ' · ' + fdt(a.decidedAt) : ''}${a.decisionNote ? ' · ' + esc(a.decisionNote) : ''}</small>`}</div>`;
}
function approvalsCard() {
  const pa = YE.pendingApprovals(st.approvals), done = (st.approvals || []).filter(a => a.status !== 'BEKLIYOR').slice(-8).reverse();
  if (!pa.length && !done.length) return '';
  return `<div class="card"${pa.length ? ' style="border-left:4px solid var(--warn)"' : ''}><div class="card-h"><h2>${ic('tamam')}Onay Talepleri</h2><span class="muted">${pa.length ? pa.length + ' bekliyor' : 'bekleyen yok'}</span></div>
    ${pa.map(a => approvalRow(a, true)).join('') || '<p class="muted" style="margin:0">Bekleyen talep yok.</p>'}
    ${done.length ? `<details style="margin-top:10px"><summary class="muted">Son kararlar (${done.length})</summary>${done.map(a => approvalRow(a, true)).join('')}</details>` : ''}</div>`;
}
async function decideReq(aid, decision) {
  const a = (st.approvals || []).find(x => x.id === aid); if (!a) return;
  const note = prompt(decision === 'approve' ? `${a.no} · ${YE.APPROVAL[a.kind]} onaylanacak. Not (isteğe bağlı):` : `${a.no} reddedilecek. Ret gerekçesi (zorunlu):`, '');
  if (note === null) return; if (decision === 'reject' && !note.trim()) return toast('Ret gerekçesi zorunlu.');
  try { const r = await api('POST', `/api/approvals/${aid}/decide`, { decision, note }); if (r.errors) { toast(r.errors.join(' ')); return; } const f = r.flash || {}; toast(f.msg || 'Tamam'); feedback(f.type === 'err' ? 'err' : 'ok'); await refresh(); if (!$('#modal').hidden && $('#modal').dataset.sid === a.shipId) detail(a.shipId); } catch (e) {}
}
// SSCC / birim izlenebilirlik: içerik → sipariş → müşteri → araç / sefer → personel → mühür → teslim → sorunlar
function traceCard() {
  return `<div class="card"><div class="card-h"><h2>${ic('barkod-okut')}Birim / SSCC Sorgula</h2></div>
    <form class="scan" onsubmit="event.preventDefault();traceUI(this.q.value)"><input name="q" placeholder="SSCC, GS1-128 etiketi ya da birim kodu" autocapitalize="characters"><button type="button" class="btn" onclick="camScan(c=>traceUI(c))" aria-label="Kamerayla okut">${ic('kamera-kanit')}</button><button class="btn cta">Sorgula</button></form></div>`;
}
async function traceUI(code) {
  if (!norm(code)) return;
  let r; try { r = await api('GET', '/api/trace?code=' + encodeURIComponent(code)); } catch (e) { return; }
  if (r.errors) { toast(r.errors.join(' ')); feedback('err'); return; }
  const kv = (rows) => `<table class="kv"><tbody>${rows.filter(x => x[1] != null && x[1] !== '').map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}</tbody></table>`;
  openModal(`<div class="card-h"><h2>${esc(r.key)} · izlenebilirlik</h2><button class="btn" onclick="closeModal()">Kapat</button></div>
  ${r.results.map(x => { const u = x.unit, o = x.order, sh = x.shipment, p = x.product;
    const issues = [...(u.issueClosed || []).map(i => `${ISSUE[i.type] || i.type} · ${esc(i.who)} · karar: ${i.decision === 'remove' ? 'araçtan çıkarıldı' : 'devam'}${i.dnote ? ' · ' + esc(i.dnote) : ''}`), u.issue && `${ISSUE[u.issue.type] || u.issue.type} · ${esc(u.issue.who)} · ofis kararı bekliyor`, u.removed && `Araçtan çıkarıldı: ${esc(u.removed.reason)}`, ...(u.unscans || []).map(z => `Okutma geri alındı (${esc(z.by)}, onay ${esc(z.approvedBy)})`)].filter(Boolean);
    return `<div class="grid g2"><div class="sub"><h3 style="margin-top:0">İçerik</h3>${kv([['Ürün', esc(p.name) + (p.sku ? ` <small class="muted">${esc(p.sku)}</small>` : '')], ['GTIN', esc(u.gtin || '')], ['Lot', esc(u.lot || '')], ['SKT', esc(u.expiry || '')], ['Seri no', esc(u.serial || '')], ['İçerik', u.content ? fmt(u.content) + ' ' + (p.packType ? esc(SEL.packType[p.packType] || p.packType) : 'adet') : ''], ['SSCC', u.sscc ? `<span class="mono">${esc(ssccText(u.sscc))}</span>` : ''], ['Ağırlık / hacim', `${fmt(p.kg)} kg · ${fm3(p.volumeM3)}`]])}</div>
      <div class="sub"><h3 style="margin-top:0">Sipariş ve teslim</h3>${kv([['Sipariş', esc(o.no) + (o.line != null ? ` · ${o.line + 1}. satır` : '')], ['Müşteri', esc(o.customer)], ['Teslim noktası', esc(o.shipToName || '')], ['Şehir', esc(o.city || '')], ['Teslim', o.delivered ? `${ic('tamam')} ${fdt(o.delivered.t)} · ${esc(o.delivered.who)}` : '<span class="muted">Teslim edilmedi</span>']])}</div>
      <div class="sub"><h3 style="margin-top:0">Araç ve sefer</h3>${kv([['Plaka', `<b>${esc(sh.plate)}</b> ${badge(sh.status)}`], ['Sefer', esc(sh.trip)], ['Şoför', esc(sh.driver || '')], ['Mühür', sh.seal ? esc(sh.seal) + (sh.sealState ? ' · ' + esc(sealStateText(sh.sealState)) : '') : esc(sealStateText(sh.sealState) || '')], ['Kantar', sh.weigh ? `${fmt(sh.weigh.gross)} kg${sh.weigh.diffPct != null ? ' · sapma %' + fmt(sh.weigh.diffPct * 100) : ''}` : '']])}</div>
      <div class="sub"><h3 style="margin-top:0">Personel</h3>${kv([['Okutan', u.scannedBy ? `${esc(u.scannedBy.name)} · ${fdt(u.scanned)}` : (u.scanned ? fdt(u.scanned) : '—')], ['Yükleyen', u.loadedBy ? `${esc(u.loadedBy.name)} · ${fdt(u.loaded)}` : (u.loaded ? fdt(u.loaded) : '—')], ['Yüklemeci', esc(sh.loader)], ['Forklift', esc((sh.forklifts || []).join(', '))]])}</div></div>
      <div class="sub" style="margin-top:10px"><h3 style="margin-top:0">Hasar / eksik kayıtları</h3>${issues.length ? issues.map(i => `<div>${ic('uyari')} ${i}</div>`).join('') : '<span class="muted">Kayıt yok.</span>'}</div>
      ${x.events.length ? `<h3 style="margin:14px 0 6px">Olaylar</h3><div class="log">${[...x.events].reverse().map(l => `<div><time>${fdt(l.t)}</time><span class="${l.type}"><b>${esc(l.who)}:</b> ${esc(l.msg)}</span></div>`).join('')}</div>` : ''}`; }).join('<hr>')}`);
}
const SEAL_STATE = { ATANDI: 'Henüz takılmadı', TAKILI: 'Takılı · araç kapalı', ACIK: 'Teslim için açıldı', KIRIK: 'Sorunlu / değişim bekliyor' };
const sealStateText = k => SEAL_STATE[k] || k || '';
const fm3 = v => v ? (+v).toLocaleString(LOC, { maximumFractionDigits: 3 }) + ' m³' : '—';
function sealPanel(s) {
  const ev = s.sealEvents || [];
  return `<div class="sub"><h3 style="margin-top:0">Mühür · ${esc(SEL.sealType[s.sealType] || s.sealType || '')}</h3>
    <p style="margin:0 0 8px"><b>${esc(s.seal)}</b> · ${esc(sealStateText(s.sealState))}</p>
    ${s.sealIncident ? `<div class="flash err" style="margin:0 0 8px">${ic('uyari')} Teslimde mühür sorunu: ${esc(YE.SEAL_EVENT[s.sealIncident.event])} · okunan ${esc(s.sealIncident.read)}, kayıtlı ${esc(s.sealIncident.expected)} · ${esc(s.sealIncident.who)} · ${fdt(s.sealIncident.t)}${s.sealIncident.note ? ' · ' + esc(s.sealIncident.note) : ''}</div>` : ''}
    ${ev.length ? `<table class="kv"><tbody>${ev.map(e => `<tr><td>${fdt(e.t)}</td><td><b>${esc(YE.SEAL_EVENT[e.event] || e.event)}</b> · ${esc(e.seal_number || '')}${e.prev_number ? ' (önceki ' + esc(e.prev_number) + ')' : ''}<br><small>${esc(e.actor_name || '')}${e.approved_by ? ' · onay ' + esc(e.approved_by) : ''}${e.location ? ' · ' + esc(e.location) : ''}${e.reason ? ' · ' + esc(e.reason) : ''}</small>${e.photo_url ? ` · <a href="#" onclick="event.preventDefault();viewPhoto(${J(e.photo_url)},'Mühür')">foto</a>` : ''}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">Olay yok.</span>'}</div>`;
}
function weighText(w) {
  if (!w) return '—';
  const g = w.gross ?? w.kg, exp = w.expectedNet != null ? `net ${fmt(w.net)} kg · beklenen net ${fmt(w.expectedNet)} · fark ${w.diffKg >= 0 ? '+' : ''}${fmt(w.diffKg)} kg (%${fmt(w.diffPct * 100)})` : `beklenen ${fmt(w.expected)} · sapma ${w.diff >= 0 ? '+' : ''}${fmt(w.diff * 100)}%`;
  return `${fmt(g)} kg brüt · ${exp}${w.tareSource === 'TARTIM' ? ' · dara tartıldı' : ''}${w.source === 'integrated' ? ' · kantar cihazı' : w.source ? ' · elle' : ''}${w.ticketNo ? ' · fiş ' + esc(w.ticketNo) : ''}${w.approvalNo ? ` · onay ${esc(w.approvalNo)} (${esc(w.approvedBy)})` : ''}${w.note ? '<br><small>Not: ' + esc(w.note) + '</small>' : ''}`;
}
async function auditUI(type, id, title) {
  let r; try { r = await api('GET', `/api/audit?entity_type=${encodeURIComponent(type)}${id ? '&entity_id=' + encodeURIComponent(id) : ''}&limit=300`); } catch (e) { return; }
  const back = type === 'shipment' && id ? `detail(${J(id)})` : 'closeModal()';
  openModal(`<div class="card-h"><h2>${esc(title)} · denetim izi</h2><button class="btn" onclick="${back}">Kapat</button></div>
    <p class="muted" style="margin-top:0">Kayıtlar değiştirilemez; her kayıt bir öncekinin özetine (hash) bağlıdır. Sunucu zamanı esas alınır.</p>
    <div class="log">${(r.rows || []).map(x => `<div><time>${fdt(x.t)}</time><span><b>${esc(x.actor_name || 'Sistem')}</b> · ${esc(x.action)}${x.reason ? ' · ' + esc(x.reason) : ''}${x.op_id ? ' <small class="muted">· işlem ' + esc(String(x.op_id).slice(0, 8)) + '</small>' : ''}${x.client_ts ? ' <small class="muted">· cihaz ' + fdt(x.client_ts) + '</small>' : ''}
      <details><summary class="muted">Değişen alanlar</summary><pre class="mono" style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify({ önce: x.old_values, sonra: x.new_values }, null, 1).slice(0, 4000))}</pre></details></span></div>`).join('') || '<span class="muted">Kayıt yok.</span>'}</div>`);
}
function forkliftModal(id) {
  const s = byId(id); ui.tmp.fl = [...(s.forkliftIds || [])];
  openModal(`<div class="card-h"><h2>${esc(s.plate)} · forklift ataması</h2><button class="btn" onclick="detail(${J(id)})">Vazgeç</button></div>
    <p class="muted" style="margin-top:0">Forklift operatörü yalnızca atandığı araçların yükleme planını görür ve yerleştirme yapabilir.</p>
    ${forkliftPick(ui.tmp.fl, 'ui.tmp.fl')}<div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn cta" onclick="officeAct(${J(id)},'setForklift',{ids:ui.tmp.fl}).then(()=>detail(${J(id)}))">Kaydet</button></div>`);
}
function productsCard() {
  return `  <div class="card">
    <div class="card-h"><h2>${ic('palet')}Ürün Kartları</h2><div class="row"><span class="muted">${st.products.length} ürün</span><button class="btn sm cta" onclick="productModal(null)">${ic('arti')}Yeni ürün</button><button class="btn sm" onclick="importProductsUI()">${ic('excel-ice-aktar')}Excel/CSV'den ürün al</button><button class="btn sm ghost" onclick="templateProducts()">${ic('indir')}Şablon</button></div></div>
    <input type="search" placeholder="Ürün ara: ad, stok kodu, barkod, marka, kategori" value="${esc(ui.pq || '')}" oninput="ui.pq=this.value;ui.plim=0;$('#ptb').innerHTML=productRows()" style="margin-bottom:10px">
    <div class="tbl"><table><thead><tr><th>Stok kodu</th><th>Ürün</th>${hasGtin() ? '<th>Barkod</th>' : ''}<th>Ölçü (cm)</th><th>Ağırlık</th><th>Paket / palet</th><th>Özellik</th><th></th></tr></thead><tbody id="ptb">
    ${productRows()}
    </tbody></table></div>
  </div>`;
}
function settingsCards() {
  return `
  ${gs1Card()}

  ${labelCard()}

  <div class="card">
    <div class="card-h"><h2>${ic('roller')}Personel ve Erişim</h2></div>
    <p class="muted" style="margin-top:0">PIN değişince ya da personel pasifleştirilince açık oturumları hemen kapanır. Müşteri temsilcisi yalnızca yetkili olduğu müşterilerin işlerini görür; liste boşsa kısıt yoktur.</p>
    <div class="tbl"><table><thead><tr><th>Ad</th><th>Rol</th><th>Durum</th><th>Açık oturum</th><th></th></tr></thead><tbody>
    ${st.users.map(u => `<tr><td>${esc(u.name)}${u.role === 'mt' ? `<br><small class="muted">${(u.customers || []).length ? esc(u.customers.join(', ')) : 'Kısıtsız (tüm müşteriler)'}</small>` : ''}</td><td>${ROLE[u.role]}${u.role === 'ofis' && (u.facilities || []).length ? `<br><small class="muted">${esc(u.facilities.join(', '))}</small>` : ''}</td><td>${u.active ? '<span class="badge b-SEVK">Aktif</span>' : '<span class="badge b-off">Pasif</span>'}</td><td>${u.sessions || 0}</td>
      <td><div class="row" style="flex-wrap:nowrap"><button class="btn sm" onclick="resetPin(${J(u.id)},${J(u.name)})">PIN değiştir</button>${u.role === 'mt' ? `<button class="btn sm" onclick="editCustomers(${J(u.id)})">Müşteriler</button>` : ''}${u.role === 'ofis' && multiFac() ? `<button class="btn sm" onclick="editFacilities(${J(u.id)})">Tesisler</button>` : ''}
      ${u.id !== st.me.id ? `${u.sessions ? `<button class="btn sm" onclick="revokeUser(${J(u.id)},${J(u.name)})">Oturumları kapat</button>` : ''}<button class="btn sm" onclick="setActive(${J(u.id)},${!u.active})">${u.active ? 'Pasifleştir' : 'Aktifleştir'}</button><button class="btn sm ghost" onclick="delUser(${J(u.id)},${J(u.name)})">Sil</button>` : ''}</div></td></tr>`).join('')}
    </tbody></table></div>
    <form class="grid g4" style="margin-top:12px" onsubmit="event.preventDefault();addUser(this)">
      <div><label>Ad soyad</label><input name="name" required></div>
      <div><label>Rol</label><select name="role" onchange="this.form.querySelector('[data-cust]').hidden=this.value!=='mt'"><option value="yuklemeci">Yüklemeci</option><option value="forklift">Forklift Operatörü</option><option value="sofor">Şoför</option><option value="ofis">Ofis</option><option value="mt">Müşteri Temsilcisi</option></select></div>
      <div><label>PIN (4–8 rakam)</label><input name="pin" inputmode="numeric" pattern="\\d{4,8}" required></div>
      <div style="display:flex;align-items:flex-end"><button class="btn cta">${ic('arti')}Personel ekle</button></div>
      <div class="span4" data-cust hidden><label>Yetkili müşteriler (her satıra bir müşteri; boş bırakılırsa kısıt yok)</label><textarea name="customers" rows="3"></textarea></div>
    </form>
  </div>

  ${faz3Settings()}

  <div class="card"><div class="card-h"><h2>${ic('kantar')}Kantar Toleransı</h2></div>
    <p class="muted" style="margin-top:0">Gerçek net yük ile beklenen yük arasındaki fark bu yüzdeyi aşarsa, araç azami ağırlığı ya da aks sınırı aşılırsa kantar sonucu ofis onayına gider.</p>
    <form class="row" onsubmit="event.preventDefault();saveTol(this)"><label class="row" style="margin:0">± % <input name="tol" type="number" step="0.1" min="0.5" max="10" style="width:90px" value="${esc(st.settings && st.settings.weighTolPct != null ? st.settings.weighTolPct : TOL * 100)}"></label><button class="btn cta">Kaydet</button></form></div>

  <div class="card"><div class="card-h"><h2>${ic('kilit')}Denetim İzi</h2></div>
    <p class="muted" style="margin-top:0">Her işlem (kim, ne zaman, hangi cihazdan, eski ve yeni değer, gerekçe) değiştirilemez bir kayda yazılır. Kayıtlar birbirine özet (hash) zinciriyle bağlıdır; zincir bozulursa doğrulama uyarır.</p>
    <div class="row"><button class="btn" onclick="verifyAudit(this)">Zinciri doğrula</button><button class="btn" onclick="auditUI('user','', 'Personel')">Personel kayıtları</button><button class="btn" onclick="auditUI('session','', 'Oturumlar')">Giriş ve oturumlar</button><button class="btn" onclick="auditUI('approval','', 'Onay kararları')">Onay kararları</button><button class="btn" onclick="auditUI('settings','', 'Ayarlar')">Ayarlar</button></div><div id="auditRes" style="margin-top:10px"></div></div>

  <div class="card"><div class="card-h"><h2>${ic('excel-ice-aktar')}Veri</h2></div>
    <p class="muted" style="margin-top:0">Kayıtlar ve fotoğraflar sunucunun kalıcı deposunda (bulutta PostgreSQL, yerel kurulumda <code>data</code> klasörü) tutulur. İstediğiniz an tüm kayıtların bir kopyasını indirebilirsiniz.</p>
    <div class="row"><button class="btn cta" onclick="exportExcel()">${ic('excel-ice-aktar')}Excel'e aktar</button><a class="btn" href="/api/export" download>${ic('indir')}Tam yedek (JSON)</a></div>
  </div>`;
}
function gs1Card() {
  const g = st.gs1 || {}, on = !!g.prefix;
  const ex = p => { if (!/^\d{7,10}$/.test(p)) return ''; const d = (g.ext || '0') + p + String(g.next || 1).padStart(16 - p.length, '0'); return ssccText(d + gs1Check(d)); };
  return `<div class="card"><div class="card-h"><h2>${ic('barkod-okut')}GS1 · SSCC Palet Etiketleri</h2>${on ? '<span class="badge b-SEVK">Açık</span>' : '<span class="badge b-off">Kapalı · iç barkod</span>'}</div>
    <p class="muted" style="margin-top:0">GS1 firma önekinizi girdiğinizde yeni atanan her palete uluslararası geçerli bir <b>SSCC</b> numarası verilir ve etiketler <b>GS1-128</b> olarak basılır. Önek, GS1 Türkiye üyeliğiyle verilir (Türkiye için 868 / 869 ile başlar). Önek yoksa boş bırakın; sistem iç barkodlarla çalışır.
    Sipariş dosyasında <b>SSCC</b> sütunu varsa (depo yönetim sisteminin bastığı etiketler) o numaralar kullanılır.</p>
    <form class="grid g4" onsubmit="event.preventDefault();saveGs1(this)">
      <div><label>GS1 firma öneki (7–10 hane)</label><input name="prefix" inputmode="numeric" value="${esc(g.prefix || '')}" placeholder="ör. 8691234" oninput="this.form.querySelector('[data-ex]').textContent=this.value?(ssccExample(this.value.trim())||'—'):'—'"></div>
      <div><label>Uzantı hanesi</label><select name="ext">${[...'0123456789'].map(d => `<option ${String(g.ext || '0') === d ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
      <div><label>Sıradaki SSCC örneği</label><div class="mono" style="padding:12px 0;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" data-ex>${on ? ex(g.prefix) : '—'}</div></div>
      <div style="display:flex;align-items:flex-end"><button class="btn cta">Kaydet</button></div>
    </form></div>`;
}
function ssccExample(p) { const g = st.gs1 || {}; if (!/^\d{7,10}$/.test(p)) return ''; const d = (g.ext || '0') + p + String(g.next || 1).padStart(16 - p.length, '0'); return ssccText(d + gs1Check(d)); }
async function saveGs1(f) {
  const prefix = f.prefix.value.trim();
  if (prefix && !confirm(`GS1 firma öneki ${prefix} olarak kaydedilsin mi? Bundan sonra atanan paletlere bu önekle SSCC verilecek. Önekin GS1 Türkiye'de firmanıza kayıtlı olduğundan emin olun.`)) return;
  try { const r = await api('POST', '/api/settings/gs1', { prefix, ext: f.ext.value }); if (r.errors) return toast(r.errors.join(' ')); toast(prefix ? 'GS1 ayarı kaydedildi. Yeni araçlarda SSCC kullanılacak.' : 'GS1 kapatıldı; iç barkodlar kullanılacak.'); await refresh(); } catch (e) {}
}
async function previewDraft(btn) { return busy(btn, previewNow); }
async function previewNow() {
  try { const r = await api('POST', '/api/preview', ui.draft); ui.preview = { plan: r.plan, vtype: ui.draft.vtype, adr: r.adr }; ui.draftErr = null; render(); } catch (e) {}
}
async function createShipment(btn) { return busy(btn, createNow); }
async function createNow() {
  try {
    const r = await api('POST', '/api/shipments', ui.draft);
    if (r.errors) { ui.draftErr = r.errors; render(); return; }
    toast(`${norm(ui.draft.plate)} atandı.`); ui.draft = blankDraft(); ui.preview = null; ui.draftErr = null; await refresh();
  } catch (e) {}
}
/* ---- ürün kartları ---- */
const hasGtin = () => st.products.some(p => p.gtin);
function productRows() {
  const q = (ui.pq || '').trim().toLocaleLowerCase('tr-TR');
  const list = st.products.filter(p => !q || [p.name, p.sku, p.gtin, p.gtinCase, p.brand, p.category, p.supplier].some(v => v && String(v).toLocaleLowerCase('tr-TR').includes(q)));
  const g = hasGtin(), lim = ui.plim || 50, cs = g ? 8 : 7;
  return list.slice(0, lim).map(p => { const pq = palletQty(p);
    return `<tr${p.inactive ? ' class="dim"' : ''}><td>${esc(p.sku) || `<span class="muted">${p.id}</span>`}</td><td>${esc(p.name)}${p.brand || p.category ? `<br><small class="muted">${esc([p.brand, p.category].filter(Boolean).join(' · '))}</small>` : ''}</td>
    ${g ? `<td class="mono"><small>${esc(p.gtin || '') || '<span class="muted">—</span>'}</small></td>` : ''}<td>${fmt(p.l)}×${fmt(p.w)}×${fmt(p.h)}</td><td>${fmt(p.kg)} kg</td>
    <td><small>${p.unitsPerCase ? `${p.unitsPerCase} ad/koli` : ''}${p.casesPerLayer && p.layersPerPallet ? `${p.unitsPerCase ? '<br>' : ''}${p.casesPerLayer}×${p.layersPerPallet} koli${pq ? ` = ${fmt(pq)} ${p.unitsPerCase ? 'adet' : 'koli'}` : ''}` : ''}${!p.unitsPerCase && !p.casesPerLayer ? '<span class="muted">—</span>' : ''}</small></td>
    <td>${tags(p) || '<span class="muted">—</span>'}</td><td><button class="btn sm" onclick="productModal(${J(p.id)})">Düzenle</button></td></tr>`; }).join('')
    + (list.length > lim ? `<tr><td colspan="${cs}" class="more-row"><span class="muted">${list.length - lim} ürün daha</span> <button class="btn sm" onclick="ui.plim=${lim + 50};$('#ptb').innerHTML=productRows()">Daha fazla göster</button></td></tr>` : '') + (!list.length ? `<tr><td colspan="${cs}" class="muted">Ürün bulunamadı.</td></tr>` : '');
}
function productModal(id, keep) {
  const ex = id ? st.products.find(p => p.id === id) : null;
  if (!keep || !ui.tmp.pf || ui.tmp.pf._id !== id) ui.tmp.pf = Object.assign(ex ? JSON.parse(JSON.stringify(ex)) : { stack: true, uom: 'ADET', rotation: 'FIFO' }, { _id: id });
  const f = ui.tmp.pf, m = $('#modal'), top = m.hidden ? 0 : m.scrollTop, c = cleanProduct(f);
  const chk = validateProduct(c, st.products.filter(p => p !== ex));
  ui.open = ui.open || {};
  const used = ex ? st.shipments.filter(s => s.units.some(u => u.pid === ex.id)).length : 0;
  openModal(`<div class="card-h"><h2>${ex ? esc(ex.name) + ' · ürün kartı' : 'Yeni ürün kartı'}</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
  ${used ? `<p class="muted" style="margin-top:0">Bu ürün ${used} araçta kullanılıyor. Ölçü ve istif değişiklikleri yalnızca yüklemesi başlamamış araçların planını etkiler.</p>` : ''}
  <form onsubmit="event.preventDefault();saveProduct()">
  ${Object.entries(PRODUCT_GROUPS).map(([g, name]) => { const fs = PRODUCT_FIELDS.filter(x => x.g === g && !x.hide && (!x.when || x.when(c))), key = 'p:' + g;
    const n = fs.filter(x => c[x.k] != null && c[x.k] !== false && c[x.k] !== '').length, open = ui.open[key] ?? (['kimlik', 'olcu', 'istif'].includes(g) || (n > 0 && g !== 'kimlik'));
    return `<details class="isec" ${open ? 'open' : ''} ontoggle="ui.open[${J(key)}]=this.open"><summary><b>${esc(name)}</b><span class="muted">${n ? `${n} alan dolu` : 'isteğe bağlı'}</span></summary>
      <div class="grid g4">${fs.map(x => `<div${wideF(x) || x.k === 'name' ? ' class="span2"' : ''}>${infoInput(x.req ? Object.assign({}, x, { l: x.l + ' *' }) : x, f[x.k], 'ui.tmp.pf', `productModal(${J(id)},true)`)}</div>`).join('')}</div></details>`; }).join('')}
  ${palletQty(c) ? `<p class="muted">Tam palet: ${c.casesPerLayer} koli × ${c.layersPerPallet} kat = <b>${fmt(palletQty(c))} ${c.unitsPerCase ? 'adet' : 'koli'}</b></p>` : ''}
  ${unitConvHTML(c)}
  ${chk.errors.length || chk.warnings.length ? `<div class="flash ${chk.errors.length ? 'err' : 'warn'}">${[...chk.errors.map(esc), ...chk.warnings.map(w => ic('uyari') + esc(w))].join('<br>')}</div>` : ''}
  <div id="pfErr"></div>
  <div class="row" style="justify-content:space-between;margin-top:12px"><small class="muted">* zorunlu. Uyarılar kaydı engellemez.${used ? ' Araç kayıtlarında kullanılan ürün silinemez; Pasif işaretleyin.' : ''}</small><div class="row">${ex ? `<button type="button" class="btn ghost" ${used ? 'disabled' : ''} onclick="delProduct(${J(ex.id)})">Ürünü sil</button>` : ''}<button class="btn cta">${ex ? 'Kaydet' : 'Ürünü ekle'}</button></div></div>
  </form>`);
  if (keep) m.scrollTop = top;
}
// Hacim ve birim dönüşüm tablosu (adet / koli / kat / palet)
function unitConvHTML(c) {
  const v = YE.volumeM3(c), t = YE.unitConv(c) || {}, rows = Object.entries(t).filter(([k, x]) => x && k !== 'ADET');
  if (!v && !rows.length) return '';
  const L = { ADET: 'Adet', KOLI: 'Koli', KAT: 'Kat', PALET: 'Palet' };
  return `<div class="sub" style="margin-top:8px"><b>Hacim:</b> ${fm3(v)}${rows.length ? `<table class="kv" style="margin-top:6px"><tbody>${rows.map(([k, x]) => `<tr><td>1 ${esc(L[k] || k)}</td><td>${fmt(x)} ${c.unitsPerCase ? 'adet' : 'birim'}</td></tr>`).join('')}</tbody></table>` : ''}</div>`;
}
async function saveProduct() {
  const f = ui.tmp.pf; if (!f) return;
  try {
    const r = await api('POST', f._id ? '/api/products/' + f._id : '/api/products', f);
    if (r.errors) { $('#pfErr').innerHTML = `<div class="flash err">${r.errors.map(esc).join('<br>')}</div>`; return; }
    const name = f.name; ui.tmp.pf = null; closeModal(); toast(`${name} ${f._id ? 'güncellendi' : 'eklendi'}.`); await refresh();
  } catch (e) {}
}
async function addUser(f) {
  try { const r = await api('POST', '/api/users', { name: f.name.value, role: f.role.value, pin: f.pin.value, customers: f.role.value === 'mt' ? f.customers.value : undefined });
    if (r.errors) return toast(r.errors.join(' ')); toast('Personel eklendi'); await refresh(); } catch (e) {}
}
async function revokeUser(id, name) {
  if (!confirm(`${name} kullanıcısının tüm açık oturumları kapatılsın mı? Cihazlarında yeniden PIN ile giriş yapması gerekecek.`)) return;
  try { const r = await api('POST', `/api/users/${id}/revoke`, {}); toast(r.errors ? r.errors.join(' ') : `${name}: oturumlar kapatıldı.`); await refresh(); } catch (e) {}
}
async function editCustomers(id) {
  const u = st.users.find(x => x.id === id); if (!u) return;
  openModal(`<div class="card-h"><h2>${esc(u.name)} · yetkili müşteriler</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
    <p class="muted" style="margin-top:0">Her satıra bir müşteri adı yazın (iş kaydındaki müşteri adıyla aynı). Liste boşsa müşteri temsilcisi tüm temsilci işlerini görür.</p>
    <form onsubmit="event.preventDefault();saveCustomers(${J(id)},this)"><textarea name="c" rows="6">${esc((u.customers || []).join('\n'))}</textarea>
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn cta">Kaydet</button></div></form>`);
}
async function saveCustomers(id, f) {
  try { const r = await api('POST', '/api/users/' + id, { customers: f.c.value }); if (r.errors) return toast(r.errors.join(' ')); closeModal(); toast('Müşteri yetkileri güncellendi.'); await refresh(); } catch (e) {}
}
async function saveTol(f) {
  try { const r = await api('POST', '/api/settings/weigh', { tolPct: f.tol.value }); if (r.errors) return toast(r.errors.join(' ')); toast('Kantar toleransı kaydedildi.'); await refresh(); } catch (e) {}
}
async function verifyAudit(btn) {
  return busy(btn, async () => { try { const r = await api('GET', '/api/audit/verify');
    $('#auditRes').innerHTML = r.ok ? `<div class="flash ok">${ic('tamam')} Zincir sağlam: ${fmt(r.count)} kayıt doğrulandı.</div>` : `<div class="flash err">${ic('uyari')} Zincir bozuk (kayıt no ${esc(r.brokenAt)}): ${esc(r.why || 'kayıt değiştirilmiş ya da silinmiş')}</div>`; } catch (e) {} });
}
async function resetPin(id, name) {
  const pin = prompt(`${name} için yeni PIN (4–8 rakam):`); if (!pin) return;
  try { const r = await api('POST', '/api/users/' + id, { pin }); toast(r.errors ? r.errors.join(' ') : 'PIN güncellendi'); } catch (e) {}
}
async function setActive(id, active) {
  try { const r = await api('POST', '/api/users/' + id, { active }); if (r.errors) toast(r.errors.join(' ')); await refresh(); } catch (e) {}
}
// Silme: sunucu kuralı ihlal ederse (aktif görev, kullanılmış ürün…) gerekçe gösterilir, hiçbir şey silinmez
async function delReq(url) {
  try { const r = await api('DELETE', url); if (r.errors) { toast('⚠ ' + r.errors.join(' ')); feedback('err'); return false; } toast('✓ Silindi.'); await refresh(); return true; } catch (e) { return false; }
}
// Sevkiyat silme: yalnızca yükleme başlamadan / iptalden sonra; gerekçe zorunlu. Kayıt arşive taşınır; denetim izi, mühür olayları ve fotoğraflar korunur.
async function delShipment(id, plate) {
  const reason = prompt(`${plate} kaydı listeden kaldırılıp arşive taşınacak. Denetim izi, mühür olayları ve fotoğraflar korunur. Silme gerekçesi:`);
  if (reason == null) return;
  if (reason.trim().length < 5) { toast('⚠ Silme gerekçesini yazın (en az 5 karakter).'); return; }
  if (await delReq('/api/shipments/' + id + '?reason=' + encodeURIComponent(reason.trim()))) closeModal();
}
function delUser(id, name) {
  if (confirm(`${name} personel listesinden silinsin mi? Giriş yapamaz; geçmiş kayıtlarda adı kalır. Bu işlem geri alınamaz.\n(Geçici olarak durdurmak için “Pasifleştir” kullanın.)`)) delReq('/api/users/' + id);
}
async function delProduct(id) {
  const p = st.products.find(x => x.id === id); if (!p) return;
  if (confirm(`${p.name} ürün kartı silinsin mi? Bu işlem geri alınamaz.`) && await delReq('/api/products/' + id)) closeModal();
}
function detail(id) {
  const s = byId(id); if (!s) return;
  const p = s.plan || makePlan(s.units, st.products, s.vtype, s.orders, { access: (s.info || {}).loadSide, tare: s.tare });
  ui.vtypeFor = s.vtype;
  const aps = (st.approvals || []).filter(a => a.shipId === s.id), fls = (s.forkliftIds || []).map(i => (st.users.find(u => u.id === i) || {}).name).filter(Boolean);
  $('#modal').dataset.sid = s.id;
  openModal(`<div class="card-h"><div><h2>${s.plate ? esc(s.plate) : 'Araç bekliyor'} · ${VT[s.vtype].name}</h2><small>${multiFac() ? esc(facName(s.facilityId)) + ' · ' : ''}${s.status === 'PLANLANDI' ? 'Planlandı · araç, yüklemeci ve mühür atanmadı' : `${esc(s.loader)} · Forklift: ${esc(fls.join(', ') || '—')} · Mühür ${esc(s.seal)} (${esc(sealStateText(s.sealState))}) · Dara ${fmt(s.tare)} kg`}</small></div><div class="row">${badge(s.status)}<button class="btn" onclick="closeModal()">Kapat</button></div></div>
  ${lifeStepper(s)}${stepper(s)}${aps.some(a => a.status === 'BEKLIYOR') ? `<div class="sub" style="margin:14px 0;border-left:4px solid var(--warn)"><h3 style="margin-top:0">Onay bekleyen talepler</h3>${aps.filter(a => a.status === 'BEKLIYOR').map(a => approvalRow(a)).join('')}</div>` : ''}
  ${s.weighPending ? `<div class="flash warn">${ic('uyari')} Kantar sonucu onay bekliyor: ${weighText(s.weighPending)}</div>` : ''}${issuePanel(s)}${officeTools(s)}${podPanel(s)}${dispatchPanel(s)}${stagingPanel(s)}${adrCard(s, true)}
  ${infoRows(s).length ? `<div class="sub" style="margin-bottom:14px"><h3 style="margin-top:0">Araç, sürücü ve belgeler</h3>${kvList(infoRows(s).map(([k, v, f]) => [k, v, f.priv ? ' ' + ic('kilit') : '']))}</div>` : ''}
  <div class="grid g2">
    <div class="sub"><h3>Siparişler</h3>${s.orders.map(o => { const rm = s.units.filter(u => u.order === o.no && u.removed).length;
      return `<p style="margin:8px 0 4px"><b>${esc(o.no)}</b> · ${esc(o.customer)}${['ATANDI', 'HAZIR'].includes(s.status) && s.orders.length > 1 ? ` <button class="btn sm ghost" onclick="dropOrder(${J(s.id)},${J(o.no)})">Siparişi araçtan çıkar</button>` : ''}</p><small>${o.lines.map(l => esc(lineText(l))).join(' · ')}${rm ? ` · <b style="color:var(--err)">${rm} birim çıkarıldı</b>` : ''}${orderExtra(o).length ? '<br>' + orderExtra(o).map(esc).join(' · ') : ''}</small>`; }).join('')}</div>
    <div class="sub"><h3>Zaman çizelgesi</h3><table><tbody>
      <tr><td>Atama</td><td>${fdt(s.times.created)}</td></tr><tr><td>Doğrulama tamam</td><td>${fdt(s.times.prepDone)}</td></tr>
      <tr><td>Yükleme başladı</td><td>${fdt(s.times.loadStart)}</td></tr><tr><td>Yükleme bitti</td><td>${fdt(s.times.loadDone)}</td></tr>
      <tr><td>Kantar</td><td>${weighText(s.weigh)}${(s.weighRejected || []).map(w => `<br><small class="muted">Reddedilen tartım: ${fmt(w.gross)} kg · ${esc(w.rejectedBy)} · ${esc(w.rejectNote || '')}</small>`).join('')}</td></tr>
      <tr><td>Mühür</td><td>${s.sealCheck ? `${esc(s.sealCheck.no)} · ${fdt(s.sealCheck.t)}` : '—'}</td></tr>
      ${s.times.departed ? `<tr><td>Yola çıkış</td><td>${fdt(s.times.departed)}</td></tr>` : ''}${s.times.emptied ? `<tr><td>Boşaltıldı · beklemede</td><td>${fdt(s.times.emptied)}</td></tr>` : ''}${lifeTimes(s)}</tbody></table></div>
  </div>
  <div class="grid g2" style="margin-top:14px">${sealPanel(s)}<div class="sub"><h3 style="margin-top:0">Onay talepleri</h3>${aps.length ? aps.slice().reverse().map(a => approvalRow(a)).join('') : '<span class="muted">Talep yok.</span>'}</div></div>
  <h3 style="margin:16px 0 8px" class="ih">${ic('plan-ustten')}${s.plan ? 'Yükleme planı' : 'Ön plan (“Yükler Burada” onayıyla kesinleşir)'}</h3>
  ${planSummary(p)}${planSVG(s, p, s.status === 'YUKLENIYOR' && s.plan ? (s.plan.seq[s.step] || {}).code : null)}
  <h3 style="margin:16px 0 8px">Fotoğraf kayıtları</h3>
  <div class="photos">${allPhotos(s).map(photoTile).join('') || '<span class="muted">Henüz fotoğraf yok.</span>'}</div>
  <h3 style="margin:16px 0 8px">Olay kaydı</h3>
  <div class="log">${[...s.log].reverse().map(l => `<div><time>${fdt(l.t)}</time><span class="${l.type}"><b>${esc(l.who)}:</b> ${esc(l.msg)}</span></div>`).join('')}</div>
  <div class="row" style="margin-top:16px;justify-content:space-between">
    <div class="row">${['PLANLANDI', 'ATANDI', 'HAZIR', 'IPTAL'].includes(s.status) && !s.units.some(x => x.loaded) ? `<button class="btn" onclick="delShipment(${J(s.id)},${J(s.plate || s.id)})">Kaydı sil</button>` : ''}<button class="btn ghost" onclick="auditUI('shipment',${J(s.id)},${J(s.plate)})">Denetim izi</button></div>
    <div class="row"><button class="btn" onclick="deliveryReport(${J(s.id)})">${ic('rapor-pdf')}${isDone(s) ? 'Teslim raporu (PDF)' : 'Taslak rapor (PDF)'}</button>
    <button class="btn" onclick="printLabels(${J(s.id)},'zpl')">${ic('yazici')}ZPL indir</button>
    <button class="btn cta" onclick="printLabels(${J(s.id)})">${ic('barkod-okut')}Barkod etiketlerini yazdır</button></div></div>`);
}
/* ---------- istisnalar ---------- */
function issuePanel(s) {
  const oi = openIssues(s), rm = s.units.filter(u => u.removed);
  if (!oi.length && !rm.length) return '';
  return `<div class="sub" style="margin:14px 0;border-left:4px solid var(--warn)"><h3 style="margin-top:0">Sorunlar</h3>
    ${oi.map(u => `<div class="row" style="justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--line)">
      <div><b>${esc(u.code)}</b> · ${esc(prod(u.pid).name)} · <span class="tag t-adr">${ISSUE[u.issue.type]}</span><br><small>${esc(u.issue.who)} · ${fdt(u.issue.t)}${u.issue.note ? ' · ' + esc(u.issue.note) : ''}</small>
      ${u.issue.url ? `<br><a href="#" onclick="event.preventDefault();viewPhoto(${J(u.issue.url)},'Sorun fotoğrafı')">Fotoğrafı gör</a>` : ''}</div>
      <div class="row"><button class="btn sm" onclick="resolveIssue(${J(s.id)},${J(u.code)},'ok')">Sorun giderildi · devam</button><button class="btn sm" onclick="resolveIssue(${J(s.id)},${J(u.code)},'remove')">Araçtan çıkar</button></div></div>`).join('')}
    ${rm.length ? `<p class="muted" style="margin:10px 0 0">Çıkarılan birimler: ${rm.map(u => `<b>${esc(u.code)}</b> (${esc(u.removed.reason)})`).join(', ')}</p>` : ''}</div>`;
}
function officeTools(s) {
  const fl = !isDone(s) ? `<button class="btn sm" onclick="forkliftModal(${J(s.id)})">Forklift ata</button>` : '';
  if (s.status === 'PLANLANDI') return `<div class="row" style="margin:10px 0">${planTools(s)}</div>`;
  if (['ATANDI', 'HAZIR'].includes(s.status)) return `<div class="row" style="margin:10px 0"><button class="btn sm" onclick="editShipment(${J(s.id)})">Araç bilgilerini düzenle</button>${fl}${planTools(s)}</div>`;
  if (s.status === 'YUKLENIYOR') return `<div class="row" style="margin:10px 0"><button class="btn sm" onclick="resetLoading(${J(s.id)},${J(s.plate)})">Yüklemeyi geri al (araç değişikliği vb.)</button>${fl}${planTools(s)}</div>`;
  return '';
}
async function officeAct(id, action, data) {
  try { const r = await api('POST', `/api/shipments/${id}/${action}`, data); const f = r.flash || {}; toast(f.msg || 'Tamam'); await refresh(); if (f.type !== 'err' && $('#modal') && !$('#modal').hidden) detail(id); return f; } catch (e) {}
}
function resolveIssue(id, code, decision) {
  const note = prompt(decision === 'remove' ? `${code} araçtan çıkarılacak; bu araçla gitmeyecek. Not (isteğe bağlı):` : `${code} için devam kararı. Yükleme öncesindeyse palet yeniden okutulacak. Not (isteğe bağlı):`, '');
  if (note === null) return; officeAct(id, 'resolve', { code, decision, note });
}
function dropOrder(id, no) { if (confirm(`${no} siparişi ve tüm birimleri bu araçtan çıkarılsın mı?`)) officeAct(id, 'dropOrder', { no }); }
function resetLoading(id, plate) {
  const reason = prompt(`${plate} için yükleme geri alınacak. Yerleştirilen yükler boşaltılmalı; fotoğraflar "geçersiz" olarak arşivlenir.\nGerekçe (ör. araç arızalandı, araç değişti):`, '');
  if (reason === null) return; if (!reason.trim()) return toast('Gerekçe zorunlu.'); officeAct(id, 'reset', { reason });
}
function editShipment(id, keep) {
  const s = byId(id), loaders = st.users.filter(u => u.role === 'yuklemeci' && u.active);
  if (!keep || !ui.tmp.ed || ui.tmp.ed.id !== id) ui.tmp.ed = { id, plate: s.plate, vtype: s.vtype, loaderId: s.loaderId, seal: s.seal, sealType: s.sealType, tare: s.tare,
    info: JSON.parse(JSON.stringify(s.info || {})), orderInfo: Object.fromEntries(s.orders.map(o => [o.no, Object.assign(Object.fromEntries(ORDER_FIELDS.filter(f => o[f.k] != null).map(f => [f.k, o[f.k]])),
      { lines: o.lines.map(l => Object.fromEntries(LINE_FIELDS.filter(f => l[f.k] != null).map(f => [f.k, l[f.k]]))) })])) };
  const e = ui.tmp.ed, m = $('#modal'), top = m.scrollTop;
  openModal(`<div class="card-h"><h2>${esc(s.plate)} · düzenle</h2><button class="btn" onclick="detail(${J(id)})">Vazgeç</button></div>
  <form onsubmit="event.preventDefault();saveEdit(${J(id)})">
  <div class="grid g3">
    <div><label>Plaka</label><input value="${esc(e.plate)}" oninput="ui.tmp.ed.plate=this.value" required></div>
    <div><label>Araç tipi</label><select onchange="ui.tmp.ed.vtype=this.value">${Object.entries(VT).map(([k, v]) => `<option value="${k}" ${e.vtype === k ? 'selected' : ''}>${v.name} · maks ${fmt(v.max)} kg</option>`).join('')}</select></div>
    <div><label>Yüklemeci</label><select onchange="ui.tmp.ed.loaderId=this.value">${loaders.map(l => `<option value="${esc(l.id)}" ${e.loaderId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
    <div><label>Mühür numarası</label><input value="${esc(e.seal)}" oninput="ui.tmp.ed.seal=this.value" required></div>
    <div><label>Araç darası (kg)</label><input type="number" value="${esc(e.tare)}" oninput="ui.tmp.ed.tare=this.value"></div>
    <div><label>Mühür tipi</label><select onchange="ui.tmp.ed.sealType=this.value">${Object.entries(SEL.sealType).map(([k, v]) => `<option value="${k}" ${e.sealType === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
  </div>
  <h3 style="margin:16px 0 8px">Araç, sürücü ve belge bilgileri</h3>
  ${infoSections(e.info, 'ui.tmp.ed.info', `editShipment(${J(id)},true)`, { plate: e.plate !== s.plate ? e.plate : '', seal: e.seal, adr: draftAdr(s.orders) })}
  <h3 style="margin:16px 0 8px">Sipariş bilgileri</h3>
  ${s.orders.map(o => `<div class="order-box"><b>${esc(o.no)}</b> · ${esc(o.customer)}${orderDetails(e.orderInfo[o.no], `ui.tmp.ed.orderInfo[${J(o.no)}]`, `editShipment(${J(id)},true)`, 'eo' + o.no, o.lines)}</div>`).join('')}
  ${orderChecks(s.orders.map(o => Object.assign({}, e.orderInfo[o.no], { no: o.no, lines: o.lines.map((l, j) => Object.assign({ pid: l.pid }, e.orderInfo[o.no].lines[j])) })), e.info)}
  <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn cta">Kaydet</button></div>
  </form><p class="muted">Değişiklikler olay kaydına yazılır. Araç tipi küçülürse kapasite yeniden kontrol edilir.</p>`);
  if (keep) m.scrollTop = top;
}
async function saveEdit(id) {
  const e = ui.tmp.ed; if (!e || e.id !== id) return;
  const r = await officeAct(id, 'edit', { plate: e.plate, vtype: e.vtype, loaderId: e.loaderId, seal: e.seal, sealType: e.sealType, tare: e.tare, info: e.info, orderInfo: e.orderInfo, reason: e.seal !== byId(id).seal ? 'Ofis mühür numarasını değiştirdi' : undefined });
  if (r && r.type === 'err') return; ui.tmp.ed = null; detail(id);
}
// Saha: sorun bildir (code verilmezse birim seçtirilir)
function reportIssue(id, code) {
  const s = byId(id); ui.tmp.iphoto = null;
  const opts = live(s).filter(u => !u.loaded && !u.issue);
  openModal(`<div class="card-h"><h2>Sorun bildir · ${esc(s.plate)}</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
  <form onsubmit="event.preventDefault();sendIssue(${J(id)},this)">
    <label>Birim</label>${code ? `<input name="code" value="${esc(code)}" readonly>` : `<select name="code">${opts.map(u => `<option value="${esc(u.code)}">${esc(u.code)} · ${esc(prod(u.pid).name)}${u.scanned ? ' (okutuldu)' : ''}</option>`).join('')}</select>`}
    <label style="margin-top:12px">Sorun</label><div class="row">${Object.entries(ISSUE).map(([k, v], i) => `<label class="row" style="margin:0;color:var(--ink)"><input type="radio" name="type" value="${k}" ${i ? '' : 'checked'} style="width:auto"> ${v}</label>`).join('')}</div>
    <label style="margin-top:12px">Açıklama</label><input name="note" placeholder="ör. palet kırık, streç yırtık, rafta yok">
    <div class="row" style="margin-top:12px;justify-content:space-between"><div class="row"><button type="button" class="btn sm" onclick="pickPhoto(d=>{ui.tmp.iphoto=d;document.getElementById('iph').textContent='Fotoğraf eklendi'})">${ic('kamera')} Fotoğraf ekle</button><small id="iph" class="muted">isteğe bağlı</small></div>
    <button class="btn cta">Ofise bildir</button></div>
  </form>`);
}
async function sendIssue(id, f) {
  const r = await api('POST', `/api/shipments/${id}/issue`, { code: f.code.value, type: f.type.value, note: f.note.value, photo: ui.tmp.iphoto }).catch(() => null);
  if (!r) return; const fl = r.flash || {}; ui.flash = Object.assign({ id }, fl, { status: (byId(id) || {}).status }); feedback(fl.type);
  if (fl.type === 'err') return toast(fl.msg);
  ui.tmp.iphoto = null; closeModal(); toast(fl.msg); await refresh();
}
/* ---------- saha talepleri (ofis onayına giden işlemler) ----------
   Yanlış okutmayı geri alma, plan dışı yükleme, yükleme iptali, fazla yük, mühür değişimi.
   Talep eden kendi talebini onaylayamaz; onay yalnızca ofisten, başka bir kişiden gelir. */
const REQ = {
  reqUnscan: { t: 'Okutmayı geri al', kind: 'GERI_OKUTMA', why: 'Neden geri alınıyor?', ph: 'ör. yanlış palet okutuldu' },
  reqDeviation: { t: 'Plan dışı yükleme iste', kind: 'PLAN_DISI', why: 'Neden plan dışına çıkılıyor?', ph: 'ör. sıradaki palet erişilemiyor' },
  reqCancel: { t: 'Yükleme iptali iste', kind: 'YUKLEME_IPTAL', why: 'İptal gerekçesi', ph: 'ör. araç arızalandı, araç değişecek' },
  reqExtra: { t: 'Fazla yük bildir', kind: 'FAZLA_YUK', why: 'Açıklama', ph: 'ör. hazırlık alanında bu araca ait olmayan palet' },
  reqSeal: { t: 'Mühür değişimi iste', kind: 'MUHUR_DEGISIM', why: 'Değişim nedeni', ph: 'ör. mühür takılırken kırıldı' }
};
function reqModal(id, action, code) {
  const s = byId(id), R = REQ[action]; ui.tmp.rphoto = null;
  let pick = '';
  if (action === 'reqUnscan') pick = `<label>Birim</label><select name="code">${live(s).filter(u => u.scanned && !u.loaded).map(u => `<option value="${esc(u.code)}" ${u.code === code ? 'selected' : ''}>${esc(u.code)} · ${esc(prod(u.pid).name)}</option>`).join('')}</select>`;
  if (action === 'reqDeviation') pick = `<label>Öne alınacak birim</label><select name="code">${(s.plan ? s.plan.seq.slice(s.step + 1) : []).map(x => `<option value="${esc(x.code)}" ${x.code === code ? 'selected' : ''}>${esc(x.code)} · ${esc(x.name)}</option>`).join('')}</select>`;
  if (action === 'reqExtra') pick = `<label>Fazla birimin barkodu</label><input name="code" autocapitalize="characters" required>`;
  if (action === 'reqSeal') pick = `<label>Yeni mühür numarası</label><input name="newSeal" autocapitalize="characters" required>
    <label style="margin-top:10px">Mühür tipi</label><select name="sealType">${Object.entries(SEL.sealType).map(([k, v]) => `<option value="${k}" ${k === s.sealType ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
    <label style="margin-top:10px">Eski mührün durumu</label><select name="event"><option value="KIRIK">${esc(YE.SEAL_EVENT.KIRIK)}</option><option value="UYUSMAZ">${esc(YE.SEAL_EVENT.UYUSMAZ)}</option></select>`;
  const needPhoto = action === 'reqSeal';
  openModal(`<div class="card-h"><h2>${esc(R.t)} · ${esc(s.plate)}</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
  <p class="muted" style="margin-top:0">Talep ofise gider. Ofis onaylayana kadar araç bir sonraki aşamaya geçemez.</p>
  <form onsubmit="event.preventDefault();sendReq(${J(id)},${J(action)},this)">${pick}
    <label style="margin-top:10px">${esc(R.why)}</label><input name="reason" placeholder="${esc(R.ph)}" required maxlength="300">
    ${action === 'reqExtra' || needPhoto ? `<div class="row" style="margin-top:12px"><button type="button" class="btn sm" onclick="pickPhoto(d=>{ui.tmp.rphoto=d;document.getElementById('rph').textContent='Fotoğraf eklendi'})">${ic('kamera')} Fotoğraf${needPhoto ? ' (zorunlu)' : ''}</button><small id="rph" class="muted"></small></div>` : ''}
    <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="btn cta">Ofise gönder</button></div>
  </form>`);
}
async function sendReq(id, action, f) {
  const v = n => f[n] ? f[n].value : undefined;
  const data = Object.assign({ reason: v('reason'), code: v('code'), newSeal: v('newSeal'), sealType: v('sealType'), event: v('event'), photo: ui.tmp.rphoto }, opMeta(byId(id)));
  const r = await api('POST', `/api/shipments/${id}/${action}`, data).catch(() => null);
  if (!r) return; const fl = r.flash || {}; feedback(fl.type === 'err' ? 'err' : 'ok');
  if (fl.type === 'err') return toast(fl.msg);
  ui.tmp.rphoto = null; closeModal(); ui.flash = Object.assign({ id }, fl); await refresh();
}
async function withdrawReq(aid) {
  if (!confirm('Talep geri çekilsin mi?')) return;
  const r = await api('POST', `/api/approvals/${aid}/withdraw`, {}).catch(() => null);
  if (r) { if (r.errors) toast(r.errors.join(' ')); else if (r.flash) toast(r.flash.msg); await refresh(); }
}
// Saha ekranı: bu araçta ofis onayı bekleyen talepler
function approvalBanner(s) {
  const pa = YE.pendingApprovals(st.approvals, s.id); if (!pa.length) return '';
  const canW = a => a.requestedBy && a.requestedBy.id === st.me.id && !['KANTAR_SAPMA', 'EKSIK_YUK'].includes(a.kind) && !(a.payload && a.payload.post);
  return `<div class="flash warn wait">${ill('sorun-bekliyor', 112)}<div>${ic('bekliyor')} <b>Ofis onayı bekleniyor</b>${pa.map(a => `<div class="aprow"><b>${esc(a.no)}</b> · ${esc(YE.APPROVAL[a.kind])}${a.reason ? ' · ' + esc(a.reason) : ''} <small class="muted">(${esc(a.requestedBy.name)})</small>${canW(a) ? ` <button class="btn sm ghost" onclick="withdrawReq(${J(a.id)})">Geri çek</button>` : ''}</div>`).join('')}</div></div>`;
}
// Kantar formu: brüt, ölçülen dara (isteğe bağlı), kaynak (elle / kantar cihazı), aks ağırlıkları; anlık sapma hesabı
function weighForm(s) {
  const t = ui.tmp, nAx = ((YE.AXLE[s.vtype] || {}).names || []), tol = st.settings && st.settings.weighTolPct != null ? st.settings.weighTolPct : TOL * 100;
  const c = YE.weighCalc(s, st.products, { gross: t.wkg, tare: t.wtare, axles: t.wax }, tol), has = +t.wkg > 0;
  const why = has ? [c.overTol && `net sapma %${fmt(c.diffPct * 100)} (tolerans ±%${fmt(tol)})`, c.overGross && `brüt ${fmt(c.gross)} kg > azami ${fmt(c.maxGross)} kg`, c.overPayload && `net ${fmt(c.net)} kg > azami yük ${fmt(c.maxPayload)} kg`, c.axleOver.length && 'aks sınırı aşılıyor'].filter(Boolean) : [];
  const integ = t.wsrc === 'integrated';
  return `<div class="grid g3">
    <div><label>Kantar brüt ağırlık (kg)</label><input type="number" inputmode="numeric" value="${esc(t.wkg || '')}" oninput="ui.tmp.wkg=this.value;wcalc()"></div>
    <div><label>Ölçülen dara (kg, isteğe bağlı)</label><input type="number" inputmode="numeric" placeholder="Kart: ${fmt(s.tare)} kg" value="${esc(t.wtare || '')}" oninput="ui.tmp.wtare=this.value;wcalc()"></div>
    <div><label>Sonucun kaynağı</label><select onchange="ui.tmp.wsrc=this.value;render()"><option value="manual">Elle giriş (fiş fotoğrafı)</option><option value="integrated" ${integ ? 'selected' : ''}>Kantar cihazı</option></select></div>
    <div><label>Kantar fiş no${integ ? '' : ' (varsa)'}</label><input value="${esc(t.wticket || '')}" oninput="ui.tmp.wticket=this.value" maxlength="40"></div>
    ${integ ? `<div><label>Kantar kimliği</label><input value="${esc(t.wscale || '')}" oninput="ui.tmp.wscale=this.value" maxlength="40"></div>` : ''}
    ${nAx.map((n, i) => `<div><label>${esc(n)} (kg, ölçüldüyse)</label><input type="number" inputmode="numeric" value="${esc((t.wax || [])[i] || '')}" oninput="(ui.tmp.wax=ui.tmp.wax||[])[${i}]=this.value;wcalc()"></div>`).join('')}
  </div>
  <div id="wcalc">${weighSummary(c, has, why)}</div>
  <label style="margin-top:10px">Açıklama${why.length ? ' (zorunlu: sonuç ofis onayına gider)' : ''}</label><input value="${esc(t.wnote || '')}" oninput="ui.tmp.wnote=this.value" maxlength="300">
  ${photoPicker('wphoto', 'Kantar fişi fotoğrafı' + (integ ? ' (isteğe bağlı)' : ''), 'Kantar\n' + s.plate)}
  <button class="btn primary lg" style="margin-top:14px" onclick="act(${J(s.id)},'weigh',{gross:ui.tmp.wkg,tare:ui.tmp.wtare||null,source:ui.tmp.wsrc||'manual',ticketNo:ui.tmp.wticket,scaleId:ui.tmp.wscale,axles:(ui.tmp.wax||[]).filter(Boolean),note:ui.tmp.wnote,photo:ui.tmp.wphoto})">${why.length ? 'Kaydet ve ofis onayına gönder' : 'Kantar sonucunu kaydet'}</button>`;
}
function weighSummary(c, has, why) {
  const ax = c.axlesMeasured ? c.axlesMeasured.map((kg, i) => `${fmt(kg)} kg${c.axleOver.includes(i) ? ' ' + ic('uyari') : ''}`).join(' · ') : c.axles ? c.axles.map((a, i) => `${esc(a.name)} ~${fmt(a.kg)}${a.max ? '/' + fmt(a.max) : ''} kg${c.axleOver.includes(i) ? ' ' + ic('uyari') : ''}`).join(' · ') : '—';
  return `<div class="grid g4" style="margin-top:10px"><div class="kpi"><small>Beklenen net yük</small><b>${fmt(c.expectedNet)} kg</b></div><div class="kpi"><small>Gerçek net (brüt − ${c.tareSource === 'TARTIM' ? 'ölçülen' : 'kart'} dara)</small><b>${has ? fmt(c.net) + ' kg' : '—'}</b></div>
    <div class="kpi"><small>Fark</small><b class="${has && c.overTol ? 'bad' : ''}">${has ? (c.diffKg >= 0 ? '+' : '') + fmt(c.diffKg) + ' kg · %' + fmt(c.diffPct * 100) : '—'}</b></div><div class="kpi"><small>Azami yüklü ağırlık</small><b class="${c.overGross ? 'bad' : ''}">${c.maxGross ? fmt(c.maxGross) + ' kg' : '—'}</b></div></div>
    <div class="muted" style="margin-top:6px;font-size:13px">Akslar${c.axlesMeasured ? ' (ölçülen)' : ' (plandan tahmin)'}: ${ax}</div>
    ${why.length ? `<div class="flash warn" style="margin-top:8px">${ic('uyari')} Sınır dışı: ${esc(why.join(', '))}. Açıklama yazın; sonuç ofis onayına gidecek.</div>` : ''}`;
}
// Kantar sapması (raporlar): net yük üzerinden ve kaydedildiği andaki toleransla; tolerans dışı sonuç onay numarasıyla gösterilir
const weighTolNow = () => st.settings && st.settings.weighTolPct != null ? st.settings.weighTolPct : TOL * 100;
const weighDevLabel = w => { const d = YE.weighDev(w, weighTolNow()); return d && !d.net ? 'Sapma (brüt, eski kayıt)' : 'Net sapma'; };
function weighDevHtml(w, short) {
  const d = YE.weighDev(w, weighTolNow()); if (!d) return '—';
  const v = `<span class="${d.over ? 'bad' : 'ok'}">${d.pct >= 0 ? '+' : ''}${fmt(d.pct * 100)}%</span>`;
  if (short) return v;
  const ap = d.over && w.approvalNo ? ` · tolerans dışı, ofis onayıyla kabul edildi (${esc(w.approvalNo)})` : d.over ? ' · tolerans dışı' : '';
  return `${v} (tolerans ±${fmt(d.tolPct)}%)${ap}`;
}
function wcalc() { const s = byId(ui.shipSel), el = document.getElementById('wcalc'); if (!s || !el) return; const t = ui.tmp, tol = st.settings && st.settings.weighTolPct != null ? st.settings.weighTolPct : TOL * 100;
  const c = YE.weighCalc(s, st.products, { gross: t.wkg, tare: t.wtare, axles: t.wax }, tol), has = +t.wkg > 0;
  const why = has ? [c.overTol && `net sapma %${fmt(c.diffPct * 100)} (tolerans ±%${fmt(tol)})`, c.overGross && `brüt ${fmt(c.gross)} kg > azami ${fmt(c.maxGross)} kg`, c.overPayload && `net ${fmt(c.net)} kg > azami yük ${fmt(c.maxPayload)} kg`, c.axleOver.length && 'aks sınırı aşılıyor'].filter(Boolean) : [];
  el.innerHTML = weighSummary(c, has, why); }
function issueBanner(s) {
  const oi = openIssues(s); if (!oi.length) return '';
  return `<div class="flash warn wait">${ill('sorun-bekliyor', 112)}<div>${ic('uyari')} Ofis kararı bekleniyor: ${oi.map(u => `<b>${esc(u.code)}</b> (${ISSUE[u.issue.type]})`).join(', ')}</div></div>`;
}

// Barkod etiketleri: dagitim.js → printLabels (Zebra GK420d ayarlarıyla)

/* ---------- teslim raporu (yazdır / PDF olarak kaydet) ---------- */
function reportPhotos(s) {
  const a = s.photos.map(p => ({ name: p.name, url: p.url, sha: p.sha256, t: p.t, who: p.who }));
  if (s.weigh) a.push({ name: 'Kantar', url: s.weigh.url, sha: s.weigh.sha256, t: s.weigh.t, who: s.weigh.who });
  if (s.sealCheck) a.push({ name: 'Mühür ' + s.sealCheck.no, url: s.sealCheck.url, sha: s.sealCheck.sha256, t: s.sealCheck.t, who: s.sealCheck.who });
  s.units.forEach(u => [].concat(u.issue || [], u.issueClosed || []).forEach(i => { if (i.url) a.push({ name: `Sorun · ${u.code} · ${ISSUE[i.type]}`, url: i.url, sha: i.sha256, t: i.t, who: i.who }); }));
  (s.photosVoid || []).forEach(p => a.push({ name: `GEÇERSİZ · ${p.name}`, url: p.url, sha: p.sha256, t: p.t, who: p.who, void: true }));
  return a;
}
async function deliveryReport(id) {
  const s = byId(id); if (!s) return;
  // Yeni sekme engellenirse rapor gizli bir çerçevede doğrudan yazdırılır
  let w = window.open('', '_blank'), frame = null;
  if (w) w.document.write(`<p style="font:16px system-ui;padding:24px">${window.I18N ? I18N.t('Rapor hazırlanıyor…') : 'Rapor hazırlanıyor…'}</p>`);
  else { frame = document.createElement('iframe'); frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0'; document.body.appendChild(frame); w = frame.contentWindow; }
  const O = location.origin, abs = u => u ? (/^https?:/.test(u) ? u : O + u) : '';
  const p = s.plan || makePlan(s.units, st.products, s.vtype);
  const pos = new Map((p.seq || []).map((q, i) => [q.code, q]));
  const final = isDone(s), L = live(s), rm = s.units.filter(u => u.removed);
  const totKg = L.reduce((a, u) => a + prod(u.pid).kg, 0);
  let digest = '—';
  try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(s))); digest = [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); } catch (e) {}
  const dk = (a, b) => { const m = mins(a, b); return m == null ? '' : ` <small>(${m} dk)</small>`; };
  const ph = reportPhotos(s);
  const issues = s.units.flatMap(u => [].concat(u.issueClosed || [], u.issue ? [Object.assign({ open: true }, u.issue)] : []).map(i => Object.assign({ code: u.code }, i)));
  const row = (k, v) => `<tr><th>${k}</th><td>${v}</td></tr>`;
  const html = `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>Teslim Raporu ${esc(s.plate)} ${esc(s.id)}</title>
<style>
@page{size:A4;margin:14mm 12mm 16mm}
*{box-sizing:border-box}body{font:11px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#14103f;margin:0;padding:20px;max-width:900px;margin:auto}
header{display:flex;align-items:center;gap:14px;border-bottom:3px solid #85ced1;padding-bottom:10px;margin-bottom:14px}
header img{width:54px;height:54px;border-radius:8px}header h1{font-size:20px;margin:0}header .meta{margin-left:auto;text-align:right;font-size:10.5px}
h2{font-size:13px;margin:18px 0 6px;padding:4px 8px;background:#e3f4f5;border-left:4px solid #1b6f73;break-after:avoid}
table{width:100%;border-collapse:collapse;margin-bottom:6px}th,td{border:1px solid #cfd6dd;padding:4px 6px;text-align:left;vertical-align:top}
thead th{background:#f1f4f6;font-weight:700}tbody th{width:32%;background:#f8fafb;font-weight:600}tr{break-inside:avoid}
.g2{display:grid;grid-template-columns:1fr 1fr;gap:12px}.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:9.5px;word-break:break-all}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:8px}.kpis div{border:1px solid #cfd6dd;border-radius:6px;padding:6px}.kpis small{display:block;color:#555}.kpis b{font-size:14px}
.ok{color:#1b6f73;font-weight:700}.bad{color:#b42318;font-weight:700}.rm td{color:#888;text-decoration:line-through}
.photos{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.ph{border:1px solid #cfd6dd;border-radius:6px;padding:6px;break-inside:avoid;font-size:10px}.ph img{width:100%;height:150px;object-fit:contain;background:#f1f4f6;border-radius:4px}.ph.void{opacity:.6;border-style:dashed}
svg.plan{width:100%;height:auto;max-height:300px;border:1px solid #cfd6dd;border-radius:6px;padding:4px;background:#fafbfc}
.plan .cargo{fill:#fff;stroke:#14103f;stroke-width:3}.plan .cab{fill:#14103f}.plan .lbl{fill:#666;font:700 22px system-ui,sans-serif}
.plan .st rect{stroke-width:3}.plan .todo rect{fill:#fff;stroke:#888;stroke-dasharray:8 6}.plan .part rect{fill:#fdecc8;stroke:#b7791f}
.plan .done rect,.plan .cur rect{fill:#85ced1;stroke:#1b6f73}.plan .adr rect{stroke:#d97706}.plan .st text{font:700 20px system-ui,sans-serif;fill:#14103f;text-anchor:middle;dominant-baseline:middle}
.sign{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:26px;break-inside:avoid}.sign div{border:1px solid #14103f;border-radius:6px;padding:10px;height:120px}.sign b{display:block;margin-bottom:6px}.sign small{display:block;color:#555}
.wm{position:fixed;top:40%;left:0;right:0;text-align:center;font-size:110px;font-weight:800;color:rgba(180,35,24,.10);transform:rotate(-24deg);pointer-events:none;z-index:0}
.bar{position:sticky;top:0;background:#14103f;color:#fff;padding:10px 14px;border-radius:8px;display:flex;gap:10px;align-items:center;margin-bottom:14px;z-index:2}
.bar button{font:600 13px system-ui;padding:8px 14px;border-radius:6px;border:0;background:#85ced1;color:#14103f;cursor:pointer}.bar span{font-size:12px;opacity:.85}
.log td:first-child{white-space:nowrap}footer{margin-top:18px;border-top:1px solid #cfd6dd;padding-top:8px;font-size:9.5px;color:#555}
@media print{.bar{display:none}body{padding:0;max-width:none}a{color:inherit;text-decoration:none}}
</style></head><body>
<div class="bar"><button onclick="print()">PDF olarak kaydet / Yazdır</button><span>Yazdırma penceresinde hedef olarak “PDF olarak kaydet”i seçin.</span></div>
${final ? '' : '<div class="wm">TASLAK</div>'}
<header><img src="${O}/logo-192.png" alt="yo² logosu"><div><h1>Yükleme Teslim Raporu</h1><div>${final ? 'Sevk edildi' : 'Taslak · durum: ' + esc(STATUS[s.status])}</div></div>
<div class="meta">Rapor no: <b>${esc(s.id)}</b><br>Oluşturma: ${fdt(Date.now())}<br>Hazırlayan: ${esc(st.me.name)}</div></header>

<div class="g2"><div><h2>Araç</h2><table><tbody>
${row('Plaka', `<b>${esc(s.plate)}</b>`)}${row('Araç tipi', esc(VT[s.vtype].name))}${row('Yüklemeci', esc(s.loader))}
${row('Mühür no (planlanan)', esc(s.seal) + ((s.info || {}).seal2 ? ' · 2. mühür ' + esc(s.info.seal2) : ''))}${row('Dara', fmt(s.tare) + ' kg')}${row('Birim / yük', `${L.length} birim · ${fmt(totKg)} kg`)}</tbody></table></div>
<div><h2>Zaman çizelgesi</h2><table><tbody>
${row('Atama', fdt(s.times.created))}${row('Doğrulama tamam', fdt(s.times.prepDone) + dk(s.times.created, s.times.prepDone))}
${row('Yükleme başladı', fdt(s.times.loadStart))}${row('Yükleme bitti', fdt(s.times.loadDone) + dk(s.times.loadStart, s.times.loadDone))}
${row('Tartım', fdt(s.times.weighed))}${row('Mühürlendi / sevk', fdt(s.times.sealed) + dk(s.times.created, s.times.sealed))}</tbody></table></div></div>

${(() => { const r = infoRows(s, f => !f.priv && f.k !== 'seal2'); if (!r.length) return '';
  const h = Math.ceil(r.length / 2), t = a => `<table><tbody>${a.map(([k, v]) => row(esc(k), esc(v))).join('')}</tbody></table>`;
  return `<h2>Taşıma, sürücü ve belgeler</h2><div class="g2"><div>${t(r.slice(0, h))}</div><div>${t(r.slice(h))}</div></div>`; })()}

<h2>Siparişler</h2><table><thead><tr><th>Sipariş</th><th>Müşteri</th><th>İçerik</th><th>Birim</th></tr></thead><tbody>
${s.orders.map(o => { const us = s.units.filter(u => u.order === o.no), r = us.filter(u => u.removed).length;
  return `<tr><td><b>${esc(o.no)}</b>${orderExtra(o, f => !f.priv).length ? '<br><small>' + orderExtra(o, f => !f.priv).map(esc).join('<br>') + '</small>' : ''}</td><td>${esc(o.customer)}</td><td>${o.lines.map(l => esc(lineText(l))).join('<br>')}</td><td>${us.length - r}${r ? ` <span class="bad">(${r} çıkarıldı)</span>` : ''}</td></tr>`; }).join('')}</tbody></table>

<h2>Kantar ve mühür kontrolü</h2><table><tbody>
${row('Ölçülen ağırlık', s.weigh ? `<b>${fmt(s.weigh.kg)} kg</b> · ${fdt(s.weigh.t)} · ${esc(s.weigh.who)}` : '—')}
${row('Beklenen ağırlık', s.weigh ? fmt(s.weigh.expected) + ' kg' : '—')}
${row('Net yük (ölçülen / beklenen)', s.weigh && Number.isFinite(s.weigh.net) ? fmt(s.weigh.net) + ' / ' + fmt(s.weigh.expectedNet) + ' kg' : '—')}
${row(weighDevLabel(s.weigh), s.weigh ? weighDevHtml(s.weigh) + (s.weigh.note ? '<br>Açıklama: ' + esc(s.weigh.note) : '') : '—')}
${row('Takılan mühür', s.sealCheck ? `<b>${esc(s.sealCheck.no)}</b> · ${fdt(s.sealCheck.t)} · ${esc(s.sealCheck.who)} · ${!s.seal ? '' : s.sealCheck.no === s.seal ? '<span class="ok">planlananla aynı</span>' : '<span class="bad">planlanandan farklı</span>'}` : '—')}</tbody></table>

<h2>Yükleme planı</h2>
<div class="kpis"><div><small>Taban doluluğu</small><b>${pct(p.stats.floor)}</b></div><div><small>Hacim doluluğu</small><b>${pct(p.stats.volume)}</b></div><div><small>Toplam ağırlık</small><b>${fmt(p.stats.totalKg)} kg</b></div><div><small>Kullanılan boy</small><b>${fmt(p.stats.loadLen / 100)} m</b></div></div>
${planSVG(s, p, null, true)}

<h2>Birim listesi</h2><table><thead><tr><th>#</th><th>Kod / SSCC</th><th>Ürün</th><th>Sipariş</th><th>Konum</th><th>Okutma</th><th>Yükleme</th></tr></thead><tbody>
${s.units.map((u, i) => { const q = pos.get(u.code);
  return `<tr class="${u.removed ? 'rm' : ''}"><td>${i + 1}</td><td>${esc(u.code)}${u.sscc ? `<br><span class="mono">${esc(ssccText(u.sscc))}</span>` : ''}</td><td>${esc(prod(u.pid).name)}</td><td>${esc(u.order)}</td>
  <td>${u.removed ? 'Çıkarıldı: ' + esc(u.removed.reason) : q ? `Sıra ${q.row} · ${q.side} · kat ${q.layer}` : '—'}</td><td>${fdt(u.scanned)}</td><td>${fdt(u.loaded)}</td></tr>`; }).join('')}</tbody></table>

${issues.length || rm.length ? `<h2>İstisnalar ve kararlar</h2><table><thead><tr><th>Birim</th><th>Sorun</th><th>Bildiren</th><th>Karar</th></tr></thead><tbody>
${issues.map(i => `<tr><td>${esc(i.code)}</td><td>${esc(ISSUE[i.type])}${i.note ? '<br><small>' + esc(i.note) + '</small>' : ''}</td><td>${esc(i.who)}<br><small>${fdt(i.t)}</small></td>
<td>${i.open ? '<span class="bad">Açık — karar bekliyor</span>' : esc(i.decision === 'remove' ? 'Araçtan çıkarıldı' : i.decision === 'ok' ? 'Giderildi, devam' : (i.decision || 'Kapatıldı'))}${i.by ? '<br><small>' + esc(i.by) + (i.at ? ' · ' + fdt(i.at) : '') + (i.dnote ? ' · ' + esc(i.dnote) : '') + '</small>' : ''}</td></tr>`).join('')}
${rm.filter(u => !issues.some(i => i.code === u.code)).map(u => `<tr><td>${esc(u.code)}</td><td>—</td><td>${esc(u.removed.who)}<br><small>${fdt(u.removed.t)}</small></td><td>Araçtan çıkarıldı: ${esc(u.removed.reason)}</td></tr>`).join('')}</tbody></table>` : ''}

<h2>Fotoğraf kayıtları (${ph.length})</h2>
<p style="margin:0 0 6px;font-size:10px">Her fotoğrafın SHA-256 bütünlük özeti, yüklendiği anda sunucuda hesaplanmıştır. Aynı dosyanın özeti yeniden hesaplanıp bu değerle karşılaştırılarak fotoğrafın sonradan değiştirilip değiştirilmediği teknik olarak doğrulanabilir.</p>
<div class="photos">${ph.map(x => `<div class="ph${x.void ? ' void' : ''}"><img src="${esc(abs(x.url))}" alt="${esc(x.name)}"><div><b>${esc(x.name)}</b> · ${fdt(x.t)} · ${esc(x.who)}</div><div class="mono">SHA-256: ${esc(x.sha || '— (eski kayıt, hesaplanmamış)')}</div></div>`).join('') || '<p>Fotoğraf yok.</p>'}</div>

<h2>Olay kaydı</h2><table class="log"><tbody>${s.log.map(l => `<tr><td>${fdt(l.t)}</td><td><b>${esc(l.who)}</b></td><td>${esc(l.msg)}</td></tr>`).join('')}</tbody></table>

<div class="sign"><div><b>Teslim eden (depo)</b><small>Ad soyad / imza / tarih</small></div><div><b>Teslim alan (sürücü)</b><small>Ad soyad / imza / tarih</small></div></div>
<footer>Kayıt özeti (SHA-256, sevkiyat verisinin tamamı): <span class="mono">${digest}</span><br>Bu rapor YOYO tarafından ${esc(O)} üzerinde oluşturulmuştur. Rapor no ve kayıt özeti, sistemdeki kayıtla karşılaştırma için kullanılabilir.</footer>
</body></html>`;
  w.document.open(); w.document.write(html); w.document.close();
  if (window.I18N && I18N.lang === 'en') { w.document.documentElement.lang = 'en'; w.document.title = I18N.t(w.document.title); I18N.tree(w.document.body); }
  if (frame) {
    const imgs = [...w.document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }));
    await Promise.race([Promise.all(imgs), new Promise(r => setTimeout(r, 8000))]);
    w.focus(); w.print(); setTimeout(() => frame.remove(), 60000);
  }
}

/* =================== YÜKLEMECİ =================== */
function vLoader() {
  const mine = st.shipments;
  if (!mine.find(s => s.id === ui.shipSel)) { const a = mine.find(s => !isDone(s)) || mine[mine.length - 1]; ui.shipSel = a ? a.id : null; }
  const s = byId(ui.shipSel);
  return `<div class="grid g3 veh-pick" style="margin-bottom:16px">${[...mine].reverse().map(x => `<div class="list-item ${x.id === ui.shipSel ? 'sel' : ''}" data-sid="${esc(x.id)}" data-st="${x.status}" onclick="ui.shipSel=${J(x.id)};ui.flash=null;ui.tmp={};render()"><div><b>${esc(x.plate)}</b><br><small>${VT[x.vtype].name} · ${live(x).length} birim${openIssues(x).length ? ' · ' + ic('uyari') : ''}</small></div>${badge(x.status)}</div>`).join('') || `<div class="card empty" style="grid-column:1/-1">${ill('bos-arac-listesi')}Size atanmış araç yok. Ofis atama yaptığında burada görünecek.</div>`}</div>
  ${s ? loaderFlow(s) : ''}${traceCard()}`;
}
function loaderFlow(s) {
  const L = live(s), n = L.length; let body = '';
  if (s.status === 'ATANDI' || s.status === 'HAZIR') {
    const sc = L.filter(u => u.scanned).length, next = L.find(u => !u.scanned && !u.issue);
    body = `<h3>1 · Hazırlık alanı barkod doğrulama</h3><p class="muted" style="margin-top:4px">Hazırlık alanındaki tüm yüklerin barkodunu okutun. Tüm ürünler doğrulanmadan yükleme başlatılamaz.</p>
    ${flashHTML(s)}${approvalBanner(s)}${issueBanner(s)}${s.status === 'ATANDI' ? `<div class="row stgsel"><label for="zoneSel">Hazırlık alanı</label><select id="zoneSel" onchange="ui.zoneSel=this.value">${zoneOpts(['HAZIRLIK', 'RAMPA'], ui.zoneSel || s.stagingId, '— alan seçilmedi —')}</select><button class="btn sm" onclick="stageModal(${J(s.id)})">${ic('konum')}Toplama / alan / karantina</button></div>` + scanForm('prepScan') : ''}${stageCounts(s)}
    <div class="row" style="justify-content:space-between;margin:12px 0 6px"><b>${sc} / ${n} doğrulandı</b><div class="row">${st.demo && next ? `<button class="btn sm ghost" onclick="prepScan(${J(next.sscc ? '(00)' + next.sscc : next.code)})">Demo: sıradaki barkodu okut</button>` : ''}<button class="btn sm" onclick="reportIssue(${J(s.id)})">${ic('sorun-uyari')}Sorun bildir</button>${sc ? `<button class="btn sm" onclick="reqModal(${J(s.id)},'reqUnscan')">Okutmayı geri al</button>` : ''}<button class="btn sm" onclick="reqModal(${J(s.id)},'reqExtra')">Fazla yük bildir</button></div></div>${bar(sc, n, sc === n)}
    ${s.orders.map(o => { const us = s.units.filter(u => u.order === o.no); return `<div class="sub" style="margin-top:12px"><b>${esc(o.no)}</b> · ${esc(o.customer)} <small>(${us.filter(u => u.scanned && !u.removed).length}/${us.filter(u => !u.removed).length})</small>${orderField(o)}
      <div class="units">${us.map(u => `<span class="u ${u.removed ? 'rm' : u.issue || u.quarantine ? 'iss' : u.scanned ? 'on' + (u.pending ? ' pend' : '') : ''}" title="${esc(prod(u.pid).name)}${u.sscc ? ' · SSCC ' + esc(u.sscc) : ''} · ${STG[unitStage(u)]}${u.zone ? ' · ' + esc(zoneName(u.zone)) : ''}${u.issue ? ' · ' + ISSUE[u.issue.type] : u.pending ? ' · gönderilmeyi bekliyor' : ''}">${u.removed ? ic('kapat') : u.issue || u.quarantine ? ic('uyari') : u.pending ? ic('bekliyor') : u.scanned ? ic('tamam') : ''}${esc(u.code)}</span>`).join('')}</div></div>`; }).join('')}
    <h3 style="margin:16px 0 8px" class="ih">${ic('plan-ustten')}Ön plan doğrulaması</h3>${(ui.vtypeFor = s.vtype, planChecks(makePlan(s.units, st.products, s.vtype, s.orders, { access: (s.info || {}).loadSide, tare: s.tare })))}
    ${s.adrState ? `<details class="adrdet"><summary>ADR kontrol listesi (${s.adrState.doneCount}/${s.adrState.total})</summary>${adrCard(s)}</details>` : ''}
    <button class="btn accent lg" style="margin-top:16px" ${s.status === 'HAZIR' && !openIssues(s).length ? '' : 'disabled'} onclick="act(${J(s.id)},'start')">${ic('tamam')} Yükler Burada · yükleme planını başlat</button>`;
  } else if (s.status === 'YUKLENIYOR') {
    const ld = L.filter(u => u.loaded).length, pp = pendingPhoto(s), done = s.step >= s.plan.seq.length;
    body = `<h3>2 · Yükleme planına göre yükleme</h3>${flashHTML(s)}${approvalBanner(s)}${issueBanner(s)}${pp ? photoPrompt(s, pp) : ''}
    <div class="row" style="justify-content:space-between;margin:10px 0 6px"><b>${ld} / ${n} yerleştirildi</b><small>Forklift operatörü yönlendirmeyi kendi ekranında görür.</small></div>${bar(ld, n, done)}
    <div class="row" style="margin-top:8px"><button class="btn sm" onclick="reqModal(${J(s.id)},'reqDeviation')" ${done ? 'disabled' : ''}>Plan dışı yükleme iste</button><button class="btn sm" onclick="reqModal(${J(s.id)},'reqExtra')">Fazla yük bildir</button><button class="btn sm ghost" onclick="reqModal(${J(s.id)},'reqCancel')">Yükleme iptali iste</button></div>
    <div style="margin-top:12px">${planSVG(s, s.plan, (s.plan.seq[s.step] || {}).code)}</div>${s.plan.validation ? `<details class="adrdet"><summary>Plan doğrulaması (fiziksel · ağırlık · erişim)</summary>${(ui.vtypeFor = s.vtype, planChecks(s.plan))}</details>` : ''}${s.adrState ? `<details class="adrdet"><summary>ADR kontrol listesi (${s.adrState.doneCount}/${s.adrState.total})</summary>${adrCard(s)}</details>` : ''}
    <div class="photos" style="margin-top:12px">${s.photos.map(photoTile).join('')}</div>
    <button class="btn ok lg" style="margin-top:16px" ${done && !pp ? '' : 'disabled'} onclick="act(${J(s.id)},'close')">Görevi kapat · araç kantara gidiyor</button>`;
  } else if (s.status === 'YUKLENDI') {
    const wp = s.weighPending;
    body = `<h3>3 · Kantar</h3><p class="muted" style="margin-top:4px">Araç kantara çıktıktan sonra fişteki brüt ağırlığı girin ve fişin fotoğrafını çekin. Sapma toleransı aşılırsa sonuç ofis onayına gider.</p>${flashHTML(s)}${approvalBanner(s)}
    ${wp ? `<div class="sub"><b>Gönderilen tartım</b>: brüt ${fmt(wp.gross)} kg · net ${fmt(wp.net)} kg · fark %${fmt(wp.diffPct * 100)}${wp.ticketNo ? ' · fiş ' + esc(wp.ticketNo) : ''}</div>` : weighForm(s)}
    ${(s.weighRejected || []).length ? `<div class="note w" style="margin-top:10px">${ic('uyari')} Ofis önceki tartımı reddetti: ${esc(s.weighRejected[s.weighRejected.length - 1].rejectNote || '')}. Aracı yeniden tartın.</div>` : ''}`;
  } else if (s.status === 'TARTILDI') {
    body = `<h3>4 · Mühür</h3><p class="muted" style="margin-top:4px">Ofisin verdiği mührü (${esc(SEL.sealType[s.sealType] || 'mühür')}) takın, üzerindeki numarayı okutun veya girin ve takılı mührün fotoğrafını çekin.</p>${flashHTML(s)}${approvalBanner(s)}
    <div class="scan"><input placeholder="Mühür numarası" value="${esc(ui.tmp.seal || '')}" oninput="ui.tmp.seal=this.value" autocapitalize="characters"><button class="btn" onclick="camScan(c=>{ui.tmp.seal=c;render()})" aria-label="Kamerayla okut">${ic('kamera-kanit')}</button></div>
    ${photoPicker('sphoto', 'Mühür fotoğrafı', 'Mühür\n' + s.plate)}${adrCard(s)}
    <button class="btn ok lg" style="margin-top:14px" ${s.adrState && !s.adrState.ready ? 'disabled title="ADR kontrol listesi eksik"' : ''} onclick="act(${J(s.id)},'seal',{no:ui.tmp.seal,photo:ui.tmp.sphoto})">Mührü doğrula ve aracı sevke hazırla</button>
    <div class="row" style="margin-top:10px"><button class="btn sm" onclick="reqModal(${J(s.id)},'reqSeal')">Mühür kırık / hatalı: değişim iste</button></div>`;
  } else {
    body = `${flashHTML(s)}${ill('yukleme-tamam', 220)}<div class="flash ok" style="font-size:20px">${ic('tamam')} ${esc(s.plate)} ${STATUS[s.status]}</div>
    <div class="grid g4"><div class="kpi"><small>Birim</small><b>${n}</b></div><div class="kpi"><small>Kantar</small><b>${s.weigh ? fmt(s.weigh.gross ?? s.weigh.kg) + ' kg' : '—'}</b></div><div class="kpi"><small>Mühür</small><b style="font-size:18px">${s.sealCheck ? esc(s.sealCheck.no) : '—'}</b></div><div class="kpi"><small>Toplam süre</small><b>${mins(s.times.created, s.times.sealed) ?? '—'} dk</b></div></div>
    <div class="photos" style="margin-top:14px">${allPhotos(s).map(photoTile).join('')}</div>`;
  }
  return `<div class="card"><div class="card-h"><div><h2>${esc(s.plate)}</h2><small>${VT[s.vtype].name} · ${s.orders.map(o => esc(o.no)).join(', ')}</small></div>${badge(s.status)}</div>${stepper(s)}${fieldInfo(s)}${body}</div>`;
}
function prepScan(code) { if (norm(code)) act(ui.shipSel, 'scan', Object.assign({ code }, ui.zoneSel ? { zone: ui.zoneSel } : {})); }

/* =================== FORKLIFT =================== */
function vForklift() {
  const act_ = st.shipments.filter(s => s.status === 'YUKLENIYOR');
  if (!act_.find(s => s.id === ui.flSel)) ui.flSel = act_[0] ? act_[0].id : null;
  const s = byId(ui.flSel);
  const head = `<div class="grid g3 veh-pick" style="margin-bottom:16px">${act_.map(x => `<div class="list-item ${x.id === ui.flSel ? 'sel' : ''}" data-sid="${esc(x.id)}" data-st="${x.status}" onclick="ui.flSel=${J(x.id)};ui.flash=null;render()"><div><b>${esc(x.plate)}</b><br><small>${esc(x.loader)} · ${live(x).filter(u => u.loaded).length}/${live(x).length}</small></div>${badge(x.status)}</div>`).join('')}</div>`;
  if (!s) return head + `<div class="card empty">${ill('bos-arac-listesi')}Şu anda yüklemesi başlatılmış araç yok.<br><small>Yüklemeci “Yükler Burada” onayını verdiğinde plan burada otomatik açılır.</small></div>`;
  const seq = s.plan.seq, cur = seq[s.step], pp = pendingPhoto(s), n = seq.length;
  let main;
  if (pp) main = photoPrompt(s, pp);
  else if (!cur) main = `<div class="flash ok">${ic('tamam')} Tüm yükler plana uygun yerleştirildi. Yüklemeci görevi kapatıp aracı kantara gönderecek.</div>`;
  else main = `<small class="muted">Sıradaki yük · ${s.step + 1} / ${n}</small>
    <div class="big-code">${esc(cur.code)}</div>${(u => u && u.sscc ? `<small class="muted">SSCC ${esc(ssccText(u.sscc))}</small>` : '')(s.units.find(u => u.code === cur.code))}
    <div style="margin-top:4px"><b>${esc(cur.name)}</b> · ${esc(cur.order)}${cur.stop ? ` · <span class="tag t-st">${cur.stop}. durak</span>` : ''} · ${fmt(cur.kg)} kg ${tags(prod(cur.pid))}</div>
    <div class="instr"><div><small>Sıra (kabinden)</small><b>${cur.row}</b></div><div><small>Konum</small><b>${cur.side}</b></div><div><small>Kat</small><b>${cur.layer === 1 ? 'Taban' : cur.layer + '. kat'}</b></div><div><small>Yön</small><b style="font-size:15px">${cur.orient}</b></div></div>
    ${cur.layer > 1 ? `<div class="note w">Bu yük, aynı konumdaki ${cur.layer - 1}. kattaki yükün üzerine konacak.</div>` : ''}
    ${prod(cur.pid).handlingNote ? `<div class="note w">${ic('talimat')} ${esc(prod(cur.pid).handlingNote)}</div>` : ''}
    ${cur.adr ? '<div class="note w">' + ic('uyari') + ' ADR’li yük: üzerine yük koymayın, sızıntı ve hasar kontrolü yapın.</div>' : ''}
    ${cur.fragile ? '<div class="note w">Kırılgan: dikkatli taşıyın, üzerine yük konmayacak.</div>' : ''}
    <div style="margin-top:12px">${scanForm('flScan')}</div>
    <div class="row" style="margin-top:8px">${st.demo ? `<button class="btn sm ghost" onclick="flScan(${J(cur.code)})">Demo: doğru yükü okut</button>` : ''}<button class="btn sm" onclick="reportIssue(${J(s.id)},${J(cur.code)})">${ic('sorun-uyari')}Bu yükte sorun var</button><button class="btn sm" onclick="reqModal(${J(s.id)},'reqDeviation')">Plan dışı yükle (onay iste)</button></div>`;
  return head + `<div class="card"><div class="card-h"><div><h2>${esc(s.plate)}</h2><small>${VT[s.vtype].name} · Yüklemeci: ${esc(s.loader)}</small></div><div style="min-width:160px">${bar(s.step, n)}</div></div>
  ${flashHTML(s)}${approvalBanner(s)}${issueBanner(s)}${main}<div style="margin-top:16px">${planSVG(s, s.plan, pp ? null : cur && cur.code)}</div>
  <div class="row muted" style="font-size:12px;margin-top:6px;gap:14px"><span>Lacivert: sıradaki</span><span>Açık yeşil: tamam</span><span>Sarı: kısmi istif</span><span>Kesikli: bekliyor</span><span>${ic('uyari')} ADR</span></div></div>${traceCard()}`;
}
function flScan(code) { if (norm(code) && ui.flSel) act(ui.flSel, 'place', { code }); }

/* =================== RAPORLAR =================== */
function vReport() {
  const all = st.shipments, done = all.filter(isDone);
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const lt = all.map(s => mins(s.times.loadStart, s.times.loadDone)).filter(x => x != null);
  const tt = done.map(s => mins(s.times.created, s.times.sealed)).filter(x => x != null);
  const errs = all.reduce((a, s) => a + s.errors, 0), planned = all.filter(s => s.plan);
  const ftr = done.length ? done.filter(s => !s.errors).length / done.length : 0;
  const loaders = st.users.filter(u => u.role === 'yuklemeci');
  if (!all.length) return `<div class="card"><div class="card-h"><h2>${ic('grafik')}Operasyon Özeti</h2></div><div class="empty">${ill('veri-yok', 220)}Henüz raporlanacak araç yok.<br><small>İlk araç atandığında özet, performans ve olay kayıtları burada görünür.</small></div></div>`;
  return `<div class="card"><div class="card-h"><h2>${ic('grafik')}Operasyon Özeti</h2><div class="row"><button class="btn sm cta" onclick="exportExcel()">${ic('excel-ice-aktar')}Excel'e aktar</button><a class="btn sm ghost" href="/api/export" download>Yedek (JSON)</a></div></div>
  <div class="grid g4">
    <div class="kpi"><small>Toplam araç</small><b>${all.length}</b><small>${done.length} sevke hazır</small></div>
    <div class="kpi"><small>Ortalama yükleme süresi</small><b>${lt.length ? fmt(avg(lt)) : '—'} dk</b><small>Atamadan sevke: ${tt.length ? fmt(avg(tt)) : '—'} dk</small></div>
    <div class="kpi"><small>Engellenen hata</small><b>${errs}</b><small>Yanlış ürün, sıra, mühür</small></div>
    <div class="kpi"><small>Ort. hacim doluluğu</small><b>${planned.length ? pct(avg(planned.map(s => s.plan.stats.volume))) : '—'}</b><small>Hatasız tamamlanan: ${done.length ? pct(ftr) : '—'}</small></div>
  </div></div>
  ${kpiCard()}
  ${distReport(all)}
  <div class="card"><div class="card-h"><h2>${ic('roller')}Yüklemeci Performansı</h2></div><div class="tbl"><table><thead><tr><th>Personel</th><th>Atanan</th><th>Tamamlanan</th><th>Hata</th><th>Ort. yükleme (dk)</th></tr></thead><tbody>
  ${loaders.map(l => { const m = all.filter(s => s.loaderId === l.id), t = m.map(s => mins(s.times.loadStart, s.times.loadDone)).filter(x => x != null);
    return `<tr><td>${esc(l.name)}</td><td>${m.length}</td><td>${m.filter(isDone).length}</td><td>${m.reduce((a, s) => a + s.errors, 0)}</td><td>${t.length ? fmt(avg(t)) : '—'}</td></tr>`; }).join('')}
  </tbody></table></div></div>
  <div class="card"><div class="card-h"><h2>${ic('kamyon')}Araç Bazlı Kayıtlar</h2></div><div class="tbl"><table><thead><tr><th>Plaka</th><th>Durum</th><th>Birim</th><th>Taban / Hacim</th><th>Kantar net sapma</th><th>Mühür</th><th>Fotoğraf</th><th>Hata</th><th></th></tr></thead><tbody>
  ${[...all].reverse().map(s => `<tr><td><b>${esc(s.plate)}</b></td><td>${badge(s.status)}</td><td>${s.units.length}</td><td>${s.plan ? pct(s.plan.stats.floor) + ' / ' + pct(s.plan.stats.volume) : '—'}</td>
  <td>${s.weigh ? weighDevHtml(s.weigh, true) : '—'}</td><td>${s.sealCheck ? esc(s.sealCheck.no) : '—'}</td><td>${allPhotos(s).length}</td><td>${s.errors}</td><td><button class="btn sm" onclick="detail(${J(s.id)})">Detay</button></td></tr>`).join('')}
  </tbody></table></div></div>
  <div class="card"><div class="card-h"><h2>${ic('kayit')}Son Olaylar</h2></div><div class="log">${all.flatMap(s => s.log.map(l => Object.assign({ plate: s.plate }, l))).sort((a, b) => b.t - a.t).slice(0, 80).map(l => `<div><time>${fdt(l.t)}</time><span class="${l.type}"><b>${esc(l.plate)} · ${esc(l.who)}:</b> ${esc(l.msg)}</span></div>`).join('')}</div></div>`;
}

/* ---------- tema ve başlangıç ---------- */
(function () {
  const r = document.documentElement, k = 'yoyo-theme';
  try { const t = localStorage.getItem(k); if (t) r.setAttribute('data-theme', t); } catch (e) {}
  $('#themeBtn').onclick = () => { const c = r.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); const n = c === 'dark' ? 'light' : 'dark'; r.setAttribute('data-theme', n); try { localStorage.setItem(k, n); } catch (e) {} };
})();
start();
