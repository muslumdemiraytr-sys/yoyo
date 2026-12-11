'use strict';
/* =========================================================
   YOYO – Kurumsal entegrasyon katmanı (Faz 3)
   - API anahtarları: ofis oluşturur; anahtarın kendisi yalnızca bir kez gösterilir, sunucuda SHA-256 özeti saklanır.
     Kapsam (okuma / yazma), müşteri ve tesis kısıtı anahtar başına tanımlanır (veri izolasyonu).
   - Sürümlü REST: /api/v1/integrations/... (sipariş, ürün, SSCC, kantar, sevkiyat ve POD sonuçları)
   - Webhook: durum değişikliği, POD, istisna ve takip talepleri; HMAC-SHA256 imzalı, yeniden denemeli.
   - OpenAPI 3.0 belgesi: /api/v1/openapi.json (arayüz: /api-docs.html)
   Bağımlılık eklemez; yalnızca Node yerleşik modülleri.
   ========================================================= */
const crypto = require('crypto'), http = require('http'), https = require('https'), dns = require('dns'), net = require('net');

/* ---------- webhook hedef adresi güvenliği (SSRF) ----------
   Webhook sunucudan dışarıya istek atar. İç ağ, döngü (loopback), bağlantı yerel, bulut metadata (169.254.169.254) ve
   ayrılmış adreslere gönderim engellenir: adres kayıtta (IP / ad) ve her gönderimde DNS çözümlemesinden sonra denetlenir;
   bağlantı denetlenen IP'ye kurulur (DNS yeniden bağlama ile atlatılamaz). Yönlendirme izlenmez.
   Yerel geliştirme / test için YOYO_WEBHOOK_ALLOW_PRIVATE=1 ile kapatılabilir. */
const allowPrivate = () => process.env.YOYO_WEBHOOK_ALLOW_PRIVATE === '1';
function privateIP(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    const m4 = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x) || /^::(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (m4) return privateIP(m4[1]);
    const mh = /^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(x); // URL ayrıştırıcı ::ffff:127.0.0.1 → ::ffff:7f00:1 yazar
    if (mh) { const h = parseInt(mh[1], 16), l = parseInt(mh[2], 16); return privateIP([h >> 8, h & 255, l >> 8, l & 255].join('.')); }
    return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2001:db8:');
  }
  return true;
}
const blockedHost = h => { h = String(h || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === 'metadata.google.internal' || (net.isIP(h) > 0 && privateIP(h)); };
// http.request için güvenli çözümleme: tüm adresler denetlenir, yalnızca ilk uygun adrese bağlanılır
function safeLookup(host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { all: true }, (e, list) => {
    if (e) return cb(e);
    if (!allowPrivate() && (!list.length || list.some(x => privateIP(x.address)))) {
      const er = new Error('İç ağ / ayrılmış adrese webhook gönderilmez.'); er.code = 'EBLOCKED'; return cb(er);
    }
    const a = list[0];
    return opts && opts.all ? cb(null, [{ address: a.address, family: a.family }]) : cb(null, a.address, a.family);
  });
}

module.exports = function integrations(D) {
  const db = () => D.db(), E = D.E;
  const SCOPES = { read: 'Okuma (sipariş, ürün, SSCC, kantar, sevkiyat, POD)', write: 'Yazma (sipariş ve ürün aktarımı, sevkiyat iptali)' };
  const EVENTS = {
    'shipment.status_changed': 'Sevkiyat durumu değişti',
    'pod.completed': 'Teslim kaydı (POD) oluştu',
    'pod.exception': 'Teslim istisnası (kısmi / teslim edilemedi)',
    'followup.created': 'Yeniden teslimat / iade / hasar talebi açıldı',
    'weighing.recorded': 'Kantar sonucu kaydedildi'
  };
  const RETRY_MS = Math.max(50, +process.env.YOYO_WEBHOOK_RETRY_MS || 2000);
  const tenant = () => (db().settings && db().settings.tenantId) || 'T1';
  const keyHash = k => D.sha256('yoyo-api:' + k);
  const iso = t => t ? new Date(t).toISOString() : null;
  const sinceOf = v => { if (!v) return 0; const n = Number(v); if (Number.isFinite(n) && n > 1e11) return n; const d = Date.parse(v); return Number.isFinite(d) ? d : 0; };
  const limOf = v => Math.min(500, Math.max(1, Math.round(+v) || 100));
  const cleanList = v => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n;,]/)).map(x => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 50);

  /* ---------- veri kapsamı (müşteri ve tesis izolasyonu) ---------- */
  const custOk = (k, o) => !(k.customers || []).length || k.customers.some(c => D.ckey(c) === D.ckey(o.customer) || (o.customerCode && D.ckey(c) === D.ckey(o.customerCode)));
  const facOk = (k, s) => !(k.facilities || []).length || k.facilities.includes(s.facilityId || 'D1');
  const ordersOf = (k, s) => s.orders.filter(o => custOk(k, o));
  const shipVisible = (k, s) => facOk(k, s) && ordersOf(k, s).length > 0;

  /* ---------- dışa veri biçimi (snake_case) ---------- */
  const P = id => (db().products || []).find(p => p.id === id) || {};
  function podOut(o, s) {
    const p = o.pod; if (!p) return null;
    const us = s.units.filter(u => u.order === o.no && !u.removed);
    return {
      outcome: p.outcome, outcome_name: E.POD_OUTCOME[p.outcome], reason_code: p.reason || null, reason: p.reason ? E.POD_REASON[p.reason] : null, note: p.note || null,
      delivered_at: iso(p.t), client_time: iso(p.clientT), recorded_by: p.who,
      receiver: { name: p.receiver && p.receiver.name || null, title: p.receiver && p.receiver.title || null },
      signature: p.signature ? { sha256: p.signature.sha256 } : null, e_approval: p.eApproval || null,
      gps: p.gps || null, documents: (p.docs || []).map(d => ({ sha256: d.sha256, recorded_at: iso(d.t) })),
      totals: p.totals,
      lines: (p.lines || []).map(l => ({ line: l.line + 1, product_id: l.pid, sku: P(l.pid).sku || null, ordered: l.ordered, loaded: l.loaded, delivered: l.delivered, damaged: l.damaged, short: l.short, refused: l.refused, over: l.over,
        damage_photos: (l.photos || []).map(x => ({ sha256: x.sha256 })) })),
      units: us.map(u => ({ code: u.code, sscc: u.sscc || null, line: u.line + 1, result: (p.units || {})[u.code] || null }))
    };
  }
  const orderStatus = (o, s) => o.pod ? o.pod.outcome : (o.delivered ? 'KAPATILDI' : E.PHASE[s.status]);
  function orderOut(o, s) {
    return {
      order_no: o.no, customer: o.customer, customer_code: o.customerCode || null, po: o.po || null, sales_order: o.salesOrder || null,
      delivery_date: o.deliveryDate || null, window_start: o.windowStart || null, window_end: o.windowEnd || null, exact_time: o.exactTime || null,
      status: orderStatus(o, s), shipment_id: s.id, shipment_status: s.status, phase: E.PHASE[s.status],
      lines: o.lines.map((l, i) => ({ line: i + 1, product_id: l.pid, sku: P(l.pid).sku || null, qty: l.qty, lot: l.lot || null, expiry: l.expiry || null,
        sscc: s.units.filter(u => u.order === o.no && u.line === i && !u.removed).map(u => u.sscc || u.code) })),
      pod: podOut(o, s)
    };
  }
  function shipOut(s, k, full) {
    const os = k ? ordersOf(k, s) : s.orders;
    const r = {
      id: s.id, tenant_id: tenant(), facility_id: s.facilityId || 'D1', dock_id: s.dockId || null, plate: s.plate || null, vehicle_type: s.vtype,
      status: s.status, status_name: E.STATUS[s.status], phase: E.PHASE[s.status], phase_name: E.PHASE_NAME[E.PHASE[s.status]],
      created_at: iso(s.times.created), loading_started_at: iso(s.times.loadStart), loading_done_at: iso(s.times.loadDone), sealed_at: iso(s.times.sealed),
      departed_at: iso(s.times.departed), closed_at: iso(s.times.closed || s.times.emptied || s.times.cancelled),
      seal_state: s.sealState || null, order_count: os.length
    };
    if (full) {
      r.orders = os.map(o => orderOut(o, s));
      r.status_history = (s.statusHistory || []).map(h => ({ from: h.from, to: h.to, at: iso(h.t), by: h.by, note: h.note || null }));
      r.followups = (s.followUps || []).filter(f => os.some(o => o.no === f.order)).map(f => ({ id: f.id, no: f.no, type: f.type, order_no: f.order, qty: f.qty, status: f.status, reason_code: f.reason || null, created_at: iso(f.t), new_shipment_id: f.newShipId || null }));
    }
    return r;
  }
  function weighOut(s) {
    const w = s.weigh; if (!w) return null;
    return { shipment_id: s.id, plate: s.plate, recorded_at: iso(w.t), gross_kg: w.gross ?? w.kg, tare_kg: w.tare, tare_source: w.tareSource || null, net_kg: w.net, expected_net_kg: w.expectedNet,
      diff_kg: w.diffKg, diff_pct: w.diffPct, tolerance_pct: w.tolPct, within_tolerance: !w.overTol, source: w.source, ticket_no: w.ticketNo || null, scale_id: w.scaleId || null,
      approved_by: w.approvedBy || null, photo_sha256: w.sha256 || null };
  }

  /* ---------- API anahtarları ---------- */
  const keys = () => (db().settings.apiKeys = db().settings.apiKeys || []);
  const keyPub = k => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, customers: k.customers || [], facilities: k.facilities || [], active: k.active, created: k.created, createdBy: k.createdBy, lastUsed: k.lastUsed || null, revokedAt: k.revokedAt || null });
  function keyCreate(b, u) {
    const name = String(b.name || '').trim().slice(0, 60), scopes = (Array.isArray(b.scopes) ? b.scopes : ['read']).filter(x => SCOPES[x]);
    const e = [];
    if (!name) e.push('Anahtar adını yazın (ör. ERP canlı).');
    if (!scopes.length) e.push('En az bir yetki seçin.');
    const facilities = cleanList(b.facilities), known = (db().settings.facilities || []).map(f => f.id);
    if (facilities.some(f => !known.includes(f))) e.push('Tesis listesi geçersiz.');
    if (e.length) return { errors: e };
    const id = D.uid('K'), secret = crypto.randomBytes(24).toString('base64url'), plain = `yoyo_${id}_${secret}`;
    const k = { id, name, prefix: plain.slice(0, 14), hash: keyHash(plain), scopes, customers: cleanList(b.customers), facilities, active: true, created: Date.now(), createdBy: u.name };
    keys().push(k);
    return { key: k, plain };
  }
  function keyUpdate(k, b) {
    if (b.active === false && k.active) { k.active = false; k.revokedAt = Date.now(); }
    if (b.name != null) { const n = String(b.name).trim().slice(0, 60); if (n) k.name = n; }
    if (b.scopes != null) { const sc = (Array.isArray(b.scopes) ? b.scopes : []).filter(x => SCOPES[x]); if (!sc.length) return ['En az bir yetki seçin.']; k.scopes = sc; }
    if (b.customers != null) k.customers = cleanList(b.customers);
    if (b.facilities != null) k.facilities = cleanList(b.facilities);
    return [];
  }
  // İstek başına anahtar doğrulama (zamanlamaya dayanıklı karşılaştırma) ve basit hız sınırı (anahtar başına dakikada 600 istek)
  const hits = new Map();
  function auth(req) {
    const h = String(req.headers['x-api-key'] || '').trim() || (/^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || '')) || [])[1] || '';
    if (!/^yoyo_K[\w]+_[\w-]{20,}$/.test(h)) return { code: 401, error: 'Geçerli bir API anahtarı gönderin (X-API-Key).' };
    const hh = Buffer.from(keyHash(h), 'hex');
    const k = keys().find(x => { const a = Buffer.from(x.hash, 'hex'); return a.length === hh.length && crypto.timingSafeEqual(a, hh); });
    if (!k || !k.active) return { code: 401, error: 'API anahtarı geçersiz ya da iptal edilmiş.' };
    const now = Date.now(), w = hits.get(k.id) || { t: now, n: 0 };
    if (now - w.t > 60000) { w.t = now; w.n = 0; }
    if (++w.n > 600) { hits.set(k.id, w); return { code: 429, error: 'İstek sınırı aşıldı (dakikada 600).' }; }
    hits.set(k.id, w);
    k.lastUsed = now;
    return { key: k };
  }
  const apiUser = k => ({ id: 'API:' + k.id, name: 'API · ' + k.name, role: 'api' });

  /* ---------- webhook ---------- */
  const hooks = () => (db().settings.webhooks = db().settings.webhooks || []);
  const hookPub = (w, reveal) => ({ id: w.id, name: w.name, url: w.url, events: w.events, customers: w.customers || [], active: w.active, created: w.created, secret: reveal ? w.secret : '••••' + w.secret.slice(-4), lastStatus: w.lastStatus || null });
  function hookSave(b, u) {
    const ex = b.id ? hooks().find(x => x.id === b.id) : null;
    if (b.id && !ex) return { errors: ['Webhook bulunamadı.'] };
    const e = [], name = String(b.name || '').trim().slice(0, 60), url = String(b.url || '').trim().slice(0, 300);
    const events = (Array.isArray(b.events) ? b.events : []).filter(x => EVENTS[x] || x === '*');
    if (!name) e.push('Webhook adını yazın.');
    let ok = false; try { const x = new URL(url); ok = ['http:', 'https:'].includes(x.protocol) && !x.username && !x.password; } catch (er) {}
    if (!ok) e.push('Geçerli bir http(s) adresi girin (kullanıcı adı/parola içermemeli).');
    else if (!allowPrivate() && blockedHost(new URL(url).hostname)) e.push('İç ağ, yerel ya da ayrılmış adrese webhook tanımlanamaz.');
    if (!events.length) e.push('En az bir olay seçin.');
    if (e.length) return { errors: e };
    const w = ex || { id: D.uid('W'), secret: 'whsec_' + crypto.randomBytes(24).toString('base64url'), created: Date.now(), createdBy: u.name };
    Object.assign(w, { name, url, events, customers: cleanList(b.customers), active: b.active !== false });
    if (!ex) hooks().push(w);
    return { hook: w, created: !ex };
  }
  const queue = [], deliveries = [];
  // Olay kuyruğa alınır; kayıt kalıcı depoya yazıldıktan sonra (flush) gönderilir
  function emit(event, s, data) {
    if (!EVENTS[event]) return;
    queue.push({ id: D.uid('EV'), event, shipId: s.id, created_at: new Date().toISOString(), s, data });
  }
  function discard(shipId) { for (let i = queue.length - 1; i >= 0; i--) if (queue[i].shipId === shipId) queue.splice(i, 1); }
  function payloadFor(ev, w) {
    const s = ev.s, k = { customers: w.customers || [], facilities: [] };
    if (!shipVisible(k, s)) return null;
    const data = Object.assign({ shipment: shipOut(s, k, false) }, ev.data);
    if (data.order && !custOk(k, data.order)) return null;
    if (data.order) data.order = orderOut(data.order, s);
    if (data.followup) data.followup = { id: data.followup.id, no: data.followup.no, type: data.followup.type, type_name: E.FOLLOW[data.followup.type], order_no: data.followup.order, qty: data.followup.qty, reason_code: data.followup.reason || null };
    if (data.weighing) data.weighing = weighOut(s);
    return { id: ev.id, event: ev.event, created_at: ev.created_at, tenant_id: tenant(), data };
  }
  function flush() {
    if (!queue.length) return;
    const evs = queue.splice(0, queue.length);
    for (const ev of evs) for (const w of hooks()) {
      if (!w.active || !(w.events.includes('*') || w.events.includes(ev.event))) continue;
      const p = payloadFor(ev, w); if (!p) continue;
      send(w, p, 1);
    }
  }
  const sign = (secret, ts, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(ts + '.' + body).digest('hex');
  function post(url, headers, body) {
    return new Promise(resolve => {
      let u; try { u = new URL(url); } catch (e) { return resolve({ status: 0, error: 'Adres geçersiz' }); }
      const lib = u.protocol === 'https:' ? https : http;
      if (!allowPrivate() && blockedHost(u.hostname)) return resolve({ status: 0, error: 'İç ağ / ayrılmış adrese webhook gönderilmez.' });
      const r = lib.request(u, { method: 'POST', lookup: safeLookup, headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'YOYO-Webhook/1' }, headers), timeout: 5000 }, res => {
        res.resume(); res.on('end', () => resolve({ status: res.statusCode }));
      });
      r.on('timeout', () => { r.destroy(new Error('Zaman aşımı')); });
      r.on('error', e => resolve({ status: 0, error: e.message }));
      r.end(body);
    });
  }
  async function send(w, p, attempt) {
    const body = JSON.stringify(p), ts = String(Math.floor(Date.now() / 1000));
    const r = await post(w.url, { 'X-YOYO-Event': p.event, 'X-YOYO-Delivery': p.id, 'X-YOYO-Timestamp': ts, 'X-YOYO-Signature': sign(w.secret, ts, body) }, body);
    const okk = r.status >= 200 && r.status < 300;
    const rec = { t: Date.now(), hook: w.id, hookName: w.name, event: p.event, delivery: p.id, attempt, status: r.status, ok: okk, error: r.error || null };
    deliveries.unshift(rec); deliveries.length = Math.min(deliveries.length, 200);
    w.lastStatus = { t: rec.t, ok: okk, status: r.status };
    if (!okk && attempt < 4) setTimeout(() => send(w, p, attempt + 1), RETRY_MS * 5 ** (attempt - 1)).unref();
    if (okk || attempt >= 4) D.audit(null, 'webhook', w.id, okk ? 'delivered' : 'failed', null, { event: p.event, delivery: p.id, attempt, status: r.status, error: r.error || null }, null);
    return rec;
  }

  /* ---------- ofis yönetimi (oturumlu, yalnızca ofis) ---------- */
  async function office(req, res, url, u) {
    const p = url.pathname, m = req.method;
    if (p === '/api/integrations' && m === 'GET')
      return D.send(res, 200, { keys: keys().map(keyPub), webhooks: hooks().map(w => hookPub(w)), deliveries: deliveries.slice(0, 50), scopes: SCOPES, events: EVENTS, tenantId: tenant() }), true;
    if (p === '/api/integrations/keys' && m === 'POST') {
      const b = await D.body(req, 20000), r = keyCreate(b, u);
      if (r.errors) return D.send(res, 200, { errors: r.errors }), true;
      await D.changed(); await D.audit(D.ctxOf(req, u, b), 'apikey', r.key.id, 'create', null, keyPub(r.key), null);
      return D.send(res, 200, { ok: true, key: keyPub(r.key), plain: r.plain }), true;
    }
    let mm = /^\/api\/integrations\/keys\/([\w-]+)$/.exec(p);
    if (mm && m === 'POST') {
      const k = keys().find(x => x.id === mm[1]); if (!k) return D.send(res, 404, { error: 'Anahtar bulunamadı.' }), true;
      const b = await D.body(req, 20000), before = keyPub(k), e = keyUpdate(k, b);
      if (e.length) return D.send(res, 200, { errors: e }), true;
      await D.changed(); await D.audit(D.ctxOf(req, u, b), 'apikey', k.id, k.active ? 'update' : 'revoke', before, keyPub(k), b.reason || null);
      return D.send(res, 200, { ok: true, key: keyPub(k) }), true;
    }
    if (p === '/api/integrations/webhooks' && m === 'POST') {
      const b = await D.body(req, 20000), r = hookSave(b, u);
      if (r.errors) return D.send(res, 200, { errors: r.errors }), true;
      await D.changed(); await D.audit(D.ctxOf(req, u, b), 'webhook', r.hook.id, r.created ? 'create' : 'update', null, hookPub(r.hook), null);
      return D.send(res, 200, { ok: true, hook: hookPub(r.hook, r.created) }), true;
    }
    mm = /^\/api\/integrations\/webhooks\/([\w-]+)\/test$/.exec(p);
    if (mm && m === 'POST') {
      const w = hooks().find(x => x.id === mm[1]); if (!w) return D.send(res, 404, { error: 'Webhook bulunamadı.' }), true;
      const rec = await send(w, { id: D.uid('EV'), event: 'ping', created_at: new Date().toISOString(), tenant_id: tenant(), data: { message: 'YOYO webhook testi' } }, 4);
      await D.changed();
      return D.send(res, 200, { ok: rec.ok, status: rec.status, error: rec.error }), true;
    }
    return false;
  }

  /* ---------- /api/v1/integrations/... (API anahtarıyla) ---------- */
  const fail = (res, code, error, extra) => D.send(res, code, Object.assign({ error }, extra || {}));
  // Dış sistemin sipariş gövdesi: YOYO alan adları ya da snake_case (order_no, customer_name, customer_code, lines[{product_id | sku, qty}])
  function orderIn(o) {
    o = o && typeof o === 'object' ? o : {};
    const r = Object.assign({}, o, { no: o.no || o.order_no, customer: o.customer || o.customer_name, customerCode: o.customerCode || o.customer_code, deliveryDate: o.deliveryDate || o.delivery_date,
      windowStart: o.windowStart || o.window_start, windowEnd: o.windowEnd || o.window_end, exactTime: o.exactTime || o.exact_time, po: o.po || o.customer_po, salesOrder: o.salesOrder || o.sales_order });
    r.lines = (Array.isArray(o.lines) ? o.lines : []).map(l => {
      l = l && typeof l === 'object' ? l : {};
      const sku = l.sku != null ? String(l.sku).trim() : '', byId = l.pid || l.product_id;
      const pr = byId ? (db().products || []).find(x => x.id === byId) : sku ? (db().products || []).find(x => x.sku && String(x.sku).toUpperCase() === sku.toUpperCase()) : null;
      return Object.assign({}, l, { pid: pr ? pr.id : (byId || 'SKU:' + sku), qty: +(l.qty ?? l.quantity) });
    });
    ['order_no', 'customer_name', 'customer_code', 'delivery_date', 'window_start', 'window_end', 'exact_time', 'customer_po', 'sales_order'].forEach(k => delete r[k]);
    return r;
  }
  async function handle(req, res, url) {
    const p = url.pathname, m = req.method;
    if (p === '/api/v1/openapi.json' && m === 'GET') return D.send(res, 200, openapi());
    const a = auth(req); if (!a.key) return fail(res, a.code, a.error);
    const k = a.key, can = sc => k.scopes.includes(sc);
    const need = sc => { if (can(sc)) return false; fail(res, 403, `Bu anahtarın "${sc}" yetkisi yok.`); return true; };
    const q = n => url.searchParams.get(n);
    const sh = () => db().shipments.filter(s => shipVisible(k, s));
    let mm;
    if (p === '/api/v1/integrations/ping' && m === 'GET') return D.send(res, 200, { ok: true, tenant_id: tenant(), key: k.name, scopes: k.scopes, customers: k.customers, facilities: k.facilities, api_version: 'v1' });

    // ---- ürünler ----
    if (p === '/api/v1/integrations/products' && m === 'GET') { if (need('read')) return; return D.send(res, 200, { tenant_id: tenant(), products: (db().products || []).map(E.productToApi) }); }
    if (p === '/api/v1/integrations/products' && m === 'POST') {
      if (need('write')) return;
      // ürün ana verisi tüm müşterilerin sevkiyatlarını etkiler (ölçü, ağırlık, ADR): yalnızca müşteri / tesis kısıtı olmayan anahtar yazabilir
      if ((k.customers || []).length || (k.facilities || []).length) return fail(res, 403, 'Ürün ana verisini yalnızca müşteri ve tesis kısıtı olmayan bir API anahtarı yazabilir.');
      const b = await D.body(req), list = Array.isArray(b.products) ? b.products : Array.isArray(b) ? b : [b];
      if (!list.length || list.length > 1000) return fail(res, 400, 'products: 1–1000 kayıt gönderin.');
      const ctx = D.ctxOf(req, apiUser(k), b);
      const r = await D.idem(ctx, 'api:products', 'products', b, async () => {
        const out = [], errs = [];
        list.forEach((x, i) => { const r1 = D.productUpsert(x); if (r1.errors) errs.push({ index: i, sku: x && x.sku || null, errors: r1.errors }); else out.push(r1); });
        if (errs.length) return { code: 422, body: { error: 'Doğrulama hatası', details: errs.slice(0, 50) } };
        out.forEach(x => x.commit());
        await D.changed();
        await D.audit(ctx, 'product', '*', 'api-upsert', null, { count: out.length, ids: out.map(x => x.id) }, k.name);
        return { code: 200, body: { ok: true, results: out.map(x => ({ id: x.id, created: x.created })) } };
      });
      return D.send(res, r.code, r.body);
    }

    // ---- siparişler ----
    if (p === '/api/v1/integrations/orders' && m === 'GET') {
      if (need('read')) return;
      const since = sinceOf(q('since')), st = q('status'), cust = q('customer');
      let rows = sh().filter(s => (s.times.updated || s.times.created) >= since || (s.statusHistory || []).some(h => h.t >= since)).flatMap(s => ordersOf(k, s).map(o => orderOut(o, s)));
      if (st) rows = rows.filter(o => o.status === st || o.phase === st);
      if (cust) rows = rows.filter(o => D.ckey(o.customer) === D.ckey(cust) || D.ckey(o.customer_code) === D.ckey(cust));
      return D.send(res, 200, { tenant_id: tenant(), count: Math.min(rows.length, limOf(q('limit'))), orders: rows.slice(0, limOf(q('limit'))) });
    }
    if (p === '/api/v1/integrations/orders' && m === 'POST') {
      if (need('write')) return;
      const b = await D.body(req), orders = (Array.isArray(b.orders) ? b.orders : []).map(orderIn);
      if (!orders.length || orders.length > 50) return fail(res, 400, 'orders: 1–50 sipariş gönderin.');
      const bad = orders.filter(o => !custOk(k, o)).map(o => o.no);
      if (bad.length) return fail(res, 403, `Bu anahtar şu siparişlerin müşterisi için yetkili değil: ${bad.join(', ')}`);
      const facility = b.facility_id || (k.facilities.length ? k.facilities[0] : 'D1');
      if (!facOk(k, { facilityId: facility }) || !(db().settings.facilities || []).some(f => f.id === facility)) return fail(res, 403, 'Tesis geçersiz ya da bu anahtar için yetkisiz.');
      const vtype = b.vehicle_type || b.vtype || 'tir';
      const ctx = D.ctxOf(req, apiUser(k), b);
      const r = await D.idem(ctx, 'api:orders', 'orders', b, async () => {
        const x = { plan: true, vtype, orders, facilityId: facility, info: {} };
        const e = D.validateNew(x, { plan: true });
        if (e.length) return { code: 422, body: { error: 'Doğrulama hatası', details: e } };
        const s = D.newShipment(db(), x, apiUser(k).name);
        db().shipments.push(s);
        emit('shipment.status_changed', s, { from: null, to: 'PLANLANDI', phase: 'PLANLANDI', phase_name: E.PHASE_NAME.PLANLANDI, at: s.times.created });
        await D.changed();
        await D.audit(ctx, 'shipment', s.id, 'create', null, { source: 'api', key: k.name, vtype, facilityId: facility, orders: s.orders.map(o => ({ no: o.no, customer: o.customer, lines: o.lines })) }, b.reference ? String(b.reference).slice(0, 80) : null);
        return { code: 201, body: { ok: true, shipment: shipOut(s, k, true) } };
      });
      return D.send(res, r.code, r.body);
    }
    mm = /^\/api\/v1\/integrations\/orders\/([^/]+)$/.exec(p);
    if (mm && m === 'GET') {
      if (need('read')) return;
      const no = D.norm(decodeURIComponent(mm[1]));
      const hit = sh().map(s => [s, ordersOf(k, s).find(o => o.no === no)]).filter(x => x[1]);
      if (!hit.length) return fail(res, 404, 'Sipariş bulunamadı.');
      return D.send(res, 200, { tenant_id: tenant(), orders: hit.map(([s, o]) => orderOut(o, s)) });
    }

    // ---- sevkiyatlar ----
    if (p === '/api/v1/integrations/shipments' && m === 'GET') {
      if (need('read')) return;
      const since = sinceOf(q('since')), st = q('status');
      let rows = sh().filter(s => s.times.created >= since || (s.statusHistory || []).some(h => h.t >= since));
      if (st) rows = rows.filter(s => s.status === st || E.PHASE[s.status] === st);
      return D.send(res, 200, { tenant_id: tenant(), shipments: rows.slice(-limOf(q('limit'))).map(s => shipOut(s, k, q('expand') === 'orders')) });
    }
    mm = /^\/api\/v1\/integrations\/shipments\/([\w-]+)(?:\/(cancel))?$/.exec(p);
    if (mm) {
      const s = sh().find(x => x.id === mm[1]); if (!s) return fail(res, 404, 'Sevkiyat bulunamadı.');
      if (!mm[2] && m === 'GET') { if (need('read')) return; return D.send(res, 200, shipOut(s, k, true)); }
      if (mm[2] === 'cancel' && m === 'POST') {
        if (need('write')) return;
        if (ordersOf(k, s).length !== s.orders.length) return fail(res, 403, 'Sevkiyatta bu anahtarın yetkisi dışında sipariş var; iptal edilemez.');
        const b = await D.body(req, 20000), ctx = D.ctxOf(req, apiUser(k), b);
        const r = await D.idem(ctx, 'api:cancel', s.id, b, async () => {
          const f = await D.runAction(s, 'cancel', { reason: b.reason || 'Dış sistemden iptal' }, ctx);
          return f.type === 'err' ? { code: 409, body: { error: f.msg, status: s.status } } : { code: 200, body: { ok: true, shipment: shipOut(s, k, false) } };
        });
        return D.send(res, r.code, r.body);
      }
    }

    // ---- SSCC / birim izlenebilirliği ----
    mm = /^\/api\/v1\/integrations\/sscc\/([^/]+)$/.exec(p);
    if (mm && m === 'GET') {
      if (need('read')) return;
      const key = E.scanKey(decodeURIComponent(mm[1]));
      const out = [];
      for (const s of sh()) for (const u of s.units) if (u.sscc === key || u.code === key) {
        const o = s.orders.find(x => x.no === u.order); if (!o || !custOk(k, o)) continue;
        out.push({ sscc: u.sscc || null, code: u.code, product_id: u.pid, sku: P(u.pid).sku || null, gtin: u.gtin || null, lot: u.lot || null, expiry: u.expiry || null, serial: u.serial || null,
          order_no: o.no, line: u.line + 1, shipment_id: s.id, plate: s.plate || null, shipment_status: s.status, stage: E.unitStage(u),
          scanned_at: iso(u.scanned), loaded_at: iso(u.loaded), removed: !!u.removed, pod_result: u.pod ? u.pod.result : null, pod_at: u.pod ? iso(u.pod.t) : null, returned_at: u.returned ? iso(u.returned.t) : null });
      }
      if (!out.length) return fail(res, 404, 'SSCC bulunamadı.');
      return D.send(res, 200, { tenant_id: tenant(), units: out });
    }

    // ---- kantar tartımları ----
    if (p === '/api/v1/integrations/weighings' && m === 'GET') {
      if (need('read')) return;
      const since = sinceOf(q('since'));
      const rows = sh().filter(s => s.weigh && s.weigh.t >= since).map(weighOut).sort((a, b) => a.recorded_at < b.recorded_at ? -1 : 1);
      return D.send(res, 200, { tenant_id: tenant(), weighings: rows.slice(-limOf(q('limit'))) });
    }

    // ---- teslim kanıtı (POD) sonuçları ----
    if (p === '/api/v1/integrations/pod' && m === 'GET') {
      if (need('read')) return;
      const since = sinceOf(q('since')), outc = q('outcome');
      const rows = sh().flatMap(s => ordersOf(k, s).filter(o => o.pod && o.pod.t >= since && (!outc || o.pod.outcome === outc)).map(o => Object.assign({ order_no: o.no, customer: o.customer, shipment_id: s.id, plate: s.plate }, podOut(o, s))))
        .sort((a, b) => a.delivered_at < b.delivered_at ? -1 : 1);
      return D.send(res, 200, { tenant_id: tenant(), pod: rows.slice(-limOf(q('limit'))) });
    }
    if (p === '/api/v1/integrations/webhook-events' && m === 'GET') return D.send(res, 200, { events: EVENTS });
    return fail(res, 404, 'Bilinmeyen uç nokta.');
  }

  /* ---------- OpenAPI 3.0 ---------- */
  function openapi() {
    const ref = n => ({ $ref: '#/components/schemas/' + n });
    const arr = n => ({ type: 'array', items: ref(n) });
    const qp = (name, d, schema) => ({ name, in: 'query', required: false, description: d, schema: schema || { type: 'string' } });
    const since = qp('since', 'Bu zamandan sonra değişen kayıtlar (ISO 8601 ya da epoch ms)'), limit = qp('limit', 'En çok kayıt (1–500, varsayılan 100)', { type: 'integer' });
    const err = { description: 'Hata', content: { 'application/json': { schema: ref('Error') } } };
    const okJ = (d, schema) => ({ description: d, content: { 'application/json': { schema } } });
    const std = { 401: err, 403: err, 429: err };
    const idemH = { name: 'Idempotency-Key', in: 'header', required: false, description: 'Aynı isteğin tekrar uygulanmaması için 8–64 karakterlik benzersiz kimlik', schema: { type: 'string' } };
    return {
      openapi: '3.0.3',
      info: { title: 'YOYO Entegrasyon API', version: '1.0.0',
        description: 'YOYO depo yükleme, sevkiyat doğrulama ve teslim kanıtı (POD) platformunun ERP/WMS/TMS entegrasyon arayüzü. Kimlik doğrulama: ofisin oluşturduğu API anahtarı (X-API-Key). Anahtar müşteri ve tesis kapsamıyla sınırlanabilir; kapsam dışı kayıtlar hiçbir uçta görünmez. Sipariş ve ürünün gerçeğin kaynağı ERP\'dir; YOYO saha yürütmesini ve kanıt verisini geri verir.' },
      servers: [{ url: '/' }],
      security: [{ ApiKey: [] }],
      tags: [{ name: 'Genel' }, { name: 'Ürün' }, { name: 'Sipariş' }, { name: 'Sevkiyat' }, { name: 'SSCC' }, { name: 'Kantar' }, { name: 'POD' }, { name: 'Webhook' }],
      paths: {
        '/api/v1/integrations/ping': { get: { tags: ['Genel'], summary: 'Anahtar ve kapsam kontrolü', responses: Object.assign({ 200: okJ('Anahtar geçerli', { type: 'object' }) }, std) } },
        '/api/v1/integrations/products': {
          get: { tags: ['Ürün'], summary: 'Ürün ana verisi (yetki: read)', responses: Object.assign({ 200: okJ('Ürünler', { type: 'object', properties: { tenant_id: { type: 'string' }, products: arr('Product') } }) }, std) },
          post: { tags: ['Ürün'], summary: 'Ürün ekle / güncelle (sku ya da product_id ile eşleşir; yetki: write, yalnızca müşteri ve tesis kısıtı olmayan anahtar)', parameters: [idemH],
            requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { products: arr('Product') } } } } },
            responses: Object.assign({ 200: okJ('Sonuç', { type: 'object' }), 422: err }, std) } },
        '/api/v1/integrations/orders': {
          get: { tags: ['Sipariş'], summary: 'Siparişler, durumları ve POD (yetki: read)', parameters: [since, limit, qp('status', 'Sipariş sonucu (TESLIM, KISMI, TESLIM_EDILEMEDI) ya da sevkiyat evresi'), qp('customer', 'Müşteri adı ya da kodu')],
            responses: Object.assign({ 200: okJ('Siparişler', { type: 'object', properties: { orders: arr('Order') } }) }, std) },
          post: { tags: ['Sipariş'], summary: 'Sipariş aktar → "Planlandı" durumunda sevkiyat planı oluşur (yetki: write)', parameters: [idemH],
            requestBody: { required: true, content: { 'application/json': { schema: ref('OrderImport') } } },
            responses: Object.assign({ 201: okJ('Oluşan sevkiyat', ref('Shipment')), 422: err }, std) } },
        '/api/v1/integrations/orders/{order_no}': { get: { tags: ['Sipariş'], summary: 'Tek sipariş', parameters: [{ name: 'order_no', in: 'path', required: true, schema: { type: 'string' } }], responses: Object.assign({ 200: okJ('Sipariş', { type: 'object', properties: { orders: arr('Order') } }), 404: err }, std) } },
        '/api/v1/integrations/shipments': { get: { tags: ['Sevkiyat'], summary: 'Sevkiyatlar (yetki: read)', parameters: [since, limit, qp('status', 'İç durum kodu ya da evre (PLANLANDI … TESLIM, KISMI, TESLIM_EDILEMEDI, IADE, IPTAL)'), qp('expand', '"orders" verilirse siparişler ve POD eklenir')],
          responses: Object.assign({ 200: okJ('Sevkiyatlar', { type: 'object', properties: { shipments: arr('Shipment') } }) }, std) } },
        '/api/v1/integrations/shipments/{id}': { get: { tags: ['Sevkiyat'], summary: 'Sevkiyat ayrıntısı, durum geçmişi, siparişler ve POD', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: Object.assign({ 200: okJ('Sevkiyat', ref('Shipment')), 404: err }, std) } },
        '/api/v1/integrations/shipments/{id}/cancel': { post: { tags: ['Sevkiyat'], summary: 'Sevkiyatı iptal et (yalnızca yükleme başlamadan; yetki: write)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, idemH],
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string' } } } } } }, responses: Object.assign({ 200: okJ('İptal edildi', { type: 'object' }), 409: err }, std) } },
        '/api/v1/integrations/sscc/{code}': { get: { tags: ['SSCC'], summary: 'SSCC / birim izlenebilirliği', parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }], responses: Object.assign({ 200: okJ('Birimler', { type: 'object', properties: { units: arr('Unit') } }), 404: err }, std) } },
        '/api/v1/integrations/weighings': { get: { tags: ['Kantar'], summary: 'Kantar tartımları', parameters: [since, limit], responses: Object.assign({ 200: okJ('Tartımlar', { type: 'object', properties: { weighings: arr('Weighing') } }) }, std) } },
        '/api/v1/integrations/pod': { get: { tags: ['POD'], summary: 'Teslim kanıtı (satır ve SSCC bazında)', parameters: [since, limit, qp('outcome', 'TESLIM | KISMI | TESLIM_EDILEMEDI')], responses: Object.assign({ 200: okJ('POD kayıtları', { type: 'object', properties: { pod: arr('Pod') } }) }, std) } },
        '/api/v1/integrations/webhook-events': { get: { tags: ['Webhook'], summary: 'Webhook olay türleri', responses: Object.assign({ 200: okJ('Olaylar', { type: 'object' }) }, std) } }
      },
      webhooks: Object.fromEntries(Object.keys(EVENTS).map(e => [e, { post: { tags: ['Webhook'], summary: EVENTS[e],
        description: 'Başlıklar: X-YOYO-Event, X-YOYO-Delivery, X-YOYO-Timestamp, X-YOYO-Signature = "sha256=" + HMAC-SHA256(secret, timestamp + "." + gövde). 2xx dışı yanıtta 3 kez yeniden denenir.',
        requestBody: { content: { 'application/json': { schema: ref('WebhookEvent') } } }, responses: { 200: { description: 'Alındı' } } } }])),
      components: {
        securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' } },
        schemas: {
          Error: { type: 'object', properties: { error: { type: 'string' }, details: {} } },
          Product: { type: 'object', description: 'ERP alan adları (snake_case); tam liste YOYO ürün kartı alanlarıdır.', properties: { product_id: { type: 'string' }, sku: { type: 'string' }, name: { type: 'string' }, length_cm: { type: 'number' }, width_cm: { type: 'number' }, height_cm: { type: 'number' }, gross_weight_kg: { type: 'number' }, category: { type: 'string' }, un_number: { type: 'string' } } },
          OrderLine: { type: 'object', required: ['qty'], properties: { product_id: { type: 'string' }, sku: { type: 'string' }, qty: { type: 'integer', minimum: 1, maximum: 500 }, lot: { type: 'string' }, expiry: { type: 'string', format: 'date' }, ssccs: { type: 'array', items: { type: 'string' } } } },
          OrderImport: { type: 'object', required: ['orders'], properties: { vehicle_type: { type: 'string', enum: Object.keys(E.VT) }, facility_id: { type: 'string' }, reference: { type: 'string' },
            orders: { type: 'array', items: { type: 'object', required: ['order_no', 'customer_name', 'lines'], properties: { order_no: { type: 'string' }, customer_name: { type: 'string' }, customer_code: { type: 'string' }, delivery_date: { type: 'string', format: 'date' }, window_start: { type: 'string', example: '09:00' }, window_end: { type: 'string', example: '12:00' }, city: { type: 'string' }, lat: { type: 'number' }, lng: { type: 'number' }, lines: { type: 'array', items: ref('OrderLine') } } } } } },
          Order: { type: 'object', properties: { order_no: { type: 'string' }, customer: { type: 'string' }, customer_code: { type: 'string', nullable: true }, status: { type: 'string', description: 'POD sonucu (TESLIM, KISMI, TESLIM_EDILEMEDI) ya da sevkiyat evresi' }, shipment_id: { type: 'string' }, lines: { type: 'array', items: { type: 'object' } }, pod: { allOf: [ref('Pod')], nullable: true } } },
          Shipment: { type: 'object', properties: { id: { type: 'string' }, tenant_id: { type: 'string' }, facility_id: { type: 'string' }, plate: { type: 'string', nullable: true }, vehicle_type: { type: 'string' },
            status: { type: 'string', enum: Object.keys(E.STATUS) }, phase: { type: 'string', enum: [...E.LIFECYCLE, ...E.EXCEPTION, 'BOS'] }, phase_name: { type: 'string' }, status_history: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, at: { type: 'string', format: 'date-time' }, by: { type: 'string' } } } }, orders: arr('Order') } },
          Unit: { type: 'object', properties: { sscc: { type: 'string', nullable: true }, code: { type: 'string' }, order_no: { type: 'string' }, line: { type: 'integer' }, stage: { type: 'string' }, pod_result: { type: 'string', enum: Object.keys(E.UNIT_POD), nullable: true } } },
          Weighing: { type: 'object', properties: { shipment_id: { type: 'string' }, gross_kg: { type: 'number' }, tare_kg: { type: 'number' }, net_kg: { type: 'number' }, expected_net_kg: { type: 'number' }, diff_pct: { type: 'number' }, within_tolerance: { type: 'boolean' }, ticket_no: { type: 'string', nullable: true } } },
          Pod: { type: 'object', properties: { outcome: { type: 'string', enum: Object.keys(E.POD_OUTCOME) }, reason_code: { type: 'string', enum: Object.keys(E.POD_REASON), nullable: true }, delivered_at: { type: 'string', format: 'date-time', description: 'Sunucu zamanı' },
            receiver: { type: 'object', properties: { name: { type: 'string' }, title: { type: 'string' } } }, signature: { type: 'object', nullable: true, properties: { sha256: { type: 'string' } } }, e_approval: { type: 'object', nullable: true },
            gps: { type: 'object', nullable: true, properties: { lat: { type: 'number' }, lng: { type: 'number' }, acc: { type: 'number' } } }, documents: { type: 'array', items: { type: 'object' } },
            lines: { type: 'array', items: { type: 'object', properties: { line: { type: 'integer' }, ordered: { type: 'integer' }, delivered: { type: 'integer' }, damaged: { type: 'integer' }, short: { type: 'integer' }, refused: { type: 'integer' }, over: { type: 'integer' } } } },
            units: { type: 'array', items: { type: 'object', properties: { sscc: { type: 'string' }, result: { type: 'string', enum: Object.keys(E.UNIT_POD) } } } } } },
          WebhookEvent: { type: 'object', properties: { id: { type: 'string' }, event: { type: 'string', enum: Object.keys(EVENTS) }, created_at: { type: 'string', format: 'date-time' }, tenant_id: { type: 'string' }, data: { type: 'object' } } }
        }
      }
    };
  }

  // dışa aktarma / ekran için sırları ayıklanmış ayarlar
  const scrub = settings => Object.assign({}, settings, { apiKeys: (settings.apiKeys || []).map(keyPub), webhooks: (settings.webhooks || []).map(w => hookPub(w)) });
  return { emit, discard, flush, handle, office, openapi, scrub, EVENTS, SCOPES, _deliveries: deliveries, _privateIP: privateIP, _blockedHost: blockedHost };
};
