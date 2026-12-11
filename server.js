'use strict';
/* =========================================================
   YOYO – Depo Yükleme, Sevkiyat Doğrulama ve Saha Operasyon Yönetim Platformu · Sunucu
   Bağımlılıksız Node.js (v18+) sunucusu:
   - Kalıcı depo (store.js): DATABASE_URL varsa PostgreSQL, yoksa data/ klasörü
   - Fotoğraflar zaman damgası ve SHA-256 bütünlük özetiyle saklanır
   - Canlı güncelleme: Server-Sent Events (/api/events)
   - Rol tabanlı yetki: ofis / yuklemeci / forklift / sofor / mt (PIN ile giriş), kayıt düzeyinde kapsam
   - Değiştirilemez denetim kaydı (yoyo_audit), mühür olay geçmişi, idempotent saha işlemleri
   - Görev ayrılığı: saha personelinin kritik işlemleri ofis onayına (ApprovalRequest) bağlıdır
   ========================================================= */
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const E = require('./public/engine.js');

const PORT = +process.env.PORT || 8080;
const DEMO = process.env.YOYO_DEMO === '1'; // demo düğmeleri (eğitim/test için)
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // bulut barındırmada (Render vb.) gerçek istemci IP'si ve HTTPS bilgisi için
const SEED_DEMO = process.env.YOYO_SEED_DEMO !== '0'; // 0 ise örnek personel ve araç oluşturulmaz
const ENV_PIN = String(process.env.YOYO_ADMIN_PIN || '').replace(/\s+/g, ''); // kopyalarken eklenen boşluk/satır sonlarını temizle
const ADMIN_PIN = ENV_PIN || '1234';
const clientIp = req => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;
const isHttps = req => TRUST_PROXY ? req.headers['x-forwarded-proto'] === 'https' : !!req.socket.encrypted;
const PUB = path.join(__dirname, 'public');
const DATA = process.env.YOYO_DATA || path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });
const store = require('./store')({ DATA });
const { sha256, canon } = require('./store');

/* ---------- yardımcılar ---------- */
const hashPin = (pin, salt = crypto.randomBytes(8).toString('hex')) => salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex');
const checkPin = (pin, h) => {
  try { const [s, k] = h.split(':'); const a = crypto.scryptSync(String(pin), s, 32), b = Buffer.from(k, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
  catch (e) { return false; }
};
const uid = p => p + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const { norm, fmt, pct, VT, PHOTO_STAGES, TOL, isSSCC, scanKey, gs1Check, live, openIssues, ISSUE, isDone, hasLoc } = E;
// label: etiket yazıcısı (Zebra GK420d: 203 dpi, en fazla 104 mm genişlik, direkt termal)
const LABEL_SIZES = ['100x150', '100x100', '102x76', '100x50'];
const DEFAULT_SETTINGS = { gs1Prefix: '', gs1Ext: '0', ssccNext: 1, depot: null, route: Object.assign({}, E.ROUTE_DEF), autoAssign: false, pickupNext: 1, approvalNext: 1, weighTolPct: E.TOL * 100,
  label: { size: '100x150', method: 'tarayici', darkness: 0 }, followNext: 1, tenantId: 'T1', shifts: E.SHIFTS_DEF.map(x => Object.assign({}, x)) };
const ROLES = ['ofis', 'yuklemeci', 'forklift', 'sofor', 'mt'];

/* ---------- veri ---------- */
function seed() {
  const d = {
    products: [
      { id: 'P1', name: 'Deterjan Paleti', l: 120, w: 80, h: 140, kg: 650, stack: true, fragile: false, adr: '' },
      { id: 'P2', name: 'Cam Şişe Paleti', l: 120, w: 80, h: 120, kg: 420, stack: false, fragile: true, adr: '' },
      { id: 'P3', name: 'Boya / Tiner Paleti', l: 120, w: 80, h: 110, kg: 520, stack: false, fragile: false, adr: '3', unNo: '1263', properName: 'BOYA', packingGroup: 'II', tunnelCode: 'D/E', adrCategory: '2', adrQty: 450 },
      { id: 'P4', name: 'Karton Koli Paleti', l: 120, w: 80, h: 100, kg: 280, stack: true, fragile: false, adr: '' },
      { id: 'P5', name: 'Endüstriyel Palet (120×100)', l: 120, w: 100, h: 130, kg: 800, stack: true, fragile: false, adr: '' },
      { id: 'P6', name: 'Elektronik Koli', l: 60, w: 40, h: 50, kg: 25, stack: false, fragile: true, adr: '' }
    ],
    users: [
      { id: 'U1', name: 'Ofis Yöneticisi', role: 'ofis', pin: hashPin(ADMIN_PIN), active: true },
      { id: 'U2', name: 'Ahmet Yılmaz', role: 'yuklemeci', pin: hashPin('1111'), active: true },
      { id: 'U3', name: 'Mehmet Kaya', role: 'yuklemeci', pin: hashPin('2222'), active: true },
      { id: 'U4', name: 'Ali Forklift', role: 'forklift', pin: hashPin('3333'), active: true },
      { id: 'U5', name: 'Hasan Şoför', role: 'sofor', pin: hashPin('4444'), active: true }
    ],
    shipments: [], pickups: []
  };
  if (!SEED_DEMO) { d.users = d.users.slice(0, 1); return d; }
  d.shipments.push(newShipment(d, { plate: '34 YYO 101', vtype: 'tir', loaderId: 'U2', seal: 'MH-778201', tare: 14500, info: { loadSide: 'ARKA', driverAdr: true, driverAdrExpiry: '2030-12-31' },
    orders: [{ no: 'SIP-1001', customer: 'Ege Market Dağıtım', city: 'İzmir', lat: 38.4622, lng: 27.216, windowStart: '09:00', windowEnd: '12:00', lines: [{ pid: 'P1', qty: 6 }, { pid: 'P2', qty: 4 }, { pid: 'P4', qty: 4 }] },
             { no: 'SIP-1002', customer: 'Anadolu Yapı Market', city: 'İzmir', lat: 38.4269, lng: 27.417, priority: 'ACIL', exactTime: '11:00', lines: [{ pid: 'P3', qty: 2 }, { pid: 'P5', qty: 4 }] }] }, 'Sistem'));
  d.shipments.push(newShipment(d, { plate: '06 YYO 202', vtype: 'kamyon', loaderId: 'U3', seal: 'MH-778202', tare: 7500,
    orders: [{ no: 'SIP-1003', customer: 'Karadeniz Toptan', city: 'İzmir', lat: 38.492, lng: 27.057, lines: [{ pid: 'P4', qty: 6 }, { pid: 'P6', qty: 4 }] }] }, 'Sistem'));
  d.shipments[0].driverUserId = 'U5';
  d.settings = { depot: { name: 'Merkez depo', lat: 38.438, lng: 27.233 } };
  return d;
}
/* ---------- GS1 / SSCC ----------
   Firma öneki tanımlıysa her birime yeni bir SSCC verilir (dosyadan gelen SSCC varsa o kullanılır).
   Seri sayacı hiç geri sayılmaz; böylece aynı SSCC iki kez üretilmez. */
function allocSSCC(d) {
  const g = d.settings;
  if (!g || !g.gs1Prefix) return null;
  const len = 16 - g.gs1Prefix.length, used = new Set(d.shipments.flatMap(s => s.units.map(u => u.sscc)).filter(Boolean));
  for (;;) {
    const serial = String(g.ssccNext++);
    if (serial.length > len) throw new Error('SSCC seri numaraları bu firma önekiyle tükendi. GS1 ayarlarını kontrol edin.');
    const d17 = g.gs1Ext + g.gs1Prefix + serial.padStart(len, '0'), c = d17 + gs1Check(d17);
    if (!used.has(c)) return c;
  }
}
const unitBy = (s, key) => s.units.find(u => u.code === key || (u.sscc && u.sscc === key));
const unitName = u => u.sscc ? `${u.code} (SSCC ${u.sscc})` : u.code;

/* Lojistik birim (LogisticUnit): ticari üründen (GTIN) ayrı, taşınan fiziksel birim. Kimliği SSCC (yoksa iç kod).
   Zincir: sipariş (order) → satır (line) → ürün kartı (pid · GTIN, lot, SKT, seri) → birim (SSCC) → araç / sefer (shipment) → teslim (order.delivered) */
function logisticUnit(d, o, l, li, code, sscc) {
  const p = d.products.find(x => x.id === l.pid) || {};
  const u = { code, pid: l.pid, order: norm(o.no), line: li, scanned: null, loaded: null };
  if (sscc) u.sscc = sscc;
  if (p.gtin) u.gtin = p.gtin;
  if (l.lot) u.lot = norm(l.lot);
  if (l.expiry) u.expiry = l.expiry;
  u.content = E.unitContent(p); // birimdeki tekil ürün adedi (birim dönüşüm tablosundan)
  return u;
}
function newShipment(d, x, actor) {
  const units = [];
  x.orders.forEach(o => { let n = 1; o.lines.forEach((l, li) => { for (let i = 0; i < l.qty; i++) {
    const sscc = Array.isArray(l.ssccs) && l.ssccs[i] ? scanKey(l.ssccs[i]) : allocSSCC(d);
    units.push(logisticUnit(d, o, l, li, `${norm(o.no)}-${String(n++).padStart(3, '0')}`, sscc));
  } }); });
  const loader = d.users.find(u => u.id === x.loaderId), plan = !!x.plan;
  const s = {
    id: uid('S'), plate: plan ? '' : norm(x.plate), vtype: x.vtype, loaderId: plan ? null : x.loaderId, loader: plan ? '' : loader ? loader.name : '?', seal: plan ? '' : norm(x.seal),
    facilityId: x.facilityId || 'D1',
    tare: +x.tare || VT[x.vtype].tare,
    orders: x.orders.map(o => Object.assign(E.cleanOrderInfo(o), { no: norm(o.no), customer: String(o.customer || '').trim(), lines: o.lines.map(l => Object.assign({ pid: l.pid, qty: +l.qty }, E.cleanLineInfo(l))) })),
    info: E.cleanInfo(x.info),
    gs1: units.some(u => u.sscc),
    units, status: plan ? 'PLANLANDI' : 'ATANDI', plan: null, step: 0, photos: [], weigh: null, sealCheck: null, errors: 0, log: [], times: { created: Date.now() },
    statusHistory: [{ from: null, to: plan ? 'PLANLANDI' : 'ATANDI', t: Date.now(), by: actor }],
    sealType: E.SEL.sealType[x.sealType] ? x.sealType : 'PLASTIK', sealState: plan ? null : 'ATANDI', sealEvents: [],
    forkliftIds: (Array.isArray(x.forkliftIds) ? x.forkliftIds : []).filter(id => d.users.some(u => u.id === id && u.role === 'forklift'))
  };
  s.log.push({ t: Date.now(), who: actor, msg: plan ? `Sevkiyat planlandı (araç henüz atanmadı): ${s.orders.map(o => o.no).join(', ')} · ${units.length} birim.` : `Araç atandı: ${s.plate} → ${s.loader}, ${units.length} birim.`, type: 'info' });
  return s;
}
let db = null;
let version = Date.now();
const clients = new Set();
// Kayıtlar sırayla yazılır; yazım bitmeden istemciye "tamam" denmez
let saveQ = Promise.resolve();
function changed() {
  version++;
  const p = saveQ.then(() => store.save(db));
  saveQ = p.catch(e => console.error('Kayıt hatası:', e.message));
  p.then(() => INT.flush(), () => {});
  for (const c of clients) c.write(`data: ${version}\n\n`);
  return p;
}
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000);

/* ---------- oturum ---------- */
const sessions = new Map(); // sha256(token) -> {uid, exp}  (ham token saklanmaz)
const fails = new Map();    // 'ip:…' / 'u:…' -> {n, t}  hatalı giriş sayaçları
// Hatalı giriş sınırı hem IP'ye hem kullanıcıya bağlı: X-Forwarded-For istemci tarafından değiştirilebildiği için
// IP sınırı tek başına yeterli değil; kullanıcı sayacı PIN'in tahminle bulunmasını engeller.
// 8 hata / 10 dk → kilit. Art arda gelen her kilitte süre ikiye katlanır (10, 20, 40 dk … en çok 24 saat);
// 24 saat hatasız geçerse kademe sıfırlanır. Güvenilir cihazlar bu sayaçlardan etkilenmediği için meşru kullanıcı erişimini kaybetmez.
const FAIL_MAX = 8, FAIL_WIN = 10 * 60 * 1000, FAIL_CAP = 24 * 3600 * 1000;
const failLocked = k => { const f = fails.get(k); return !!f && f.until > Date.now(); };
const failBump = k => {
  const now = Date.now(), f = fails.get(k) || { n: 0, t: 0, lv: 0, until: 0 };
  if (now - Math.max(f.t, f.until) >= FAIL_CAP) f.lv = 0;   // kilit bittikten sonra 24 saat hatasız → kademe sıfır
  if (f.until && f.until <= now) { f.until = 0; f.n = 0; }   // süresi dolan kilit: sayaç baştan, kademe korunur
  else if (now - f.t >= FAIL_WIN) f.n = 0;
  f.n++; f.t = now;
  if (f.n >= FAIL_MAX) { f.until = now + Math.min(FAIL_WIN * 2 ** f.lv, FAIL_CAP); f.lv++; f.n = 0; }
  fails.set(k, f);
};
const failMins = keys => (Math.max(...keys.map(k => (fails.get(k) || {}).until || 0)) - Date.now()) / 60000;
setInterval(() => { const now = Date.now(); for (const [k, f] of fails) if (now - Math.max(f.t, f.until) >= FAIL_CAP) fails.delete(k); }, FAIL_WIN).unref();
// Güvenilir cihaz çerezi (OWASP "device cookie"): başarılı girişten sonra cihaza kullanıcıya özel, imzalı bir işaret verilir.
// İmza anahtarı kullanıcının sunucudaki PIN özetidir; PIN değişince tüm cihaz işaretleri kendiliğinden geçersiz olur.
// İşareti olan cihaz, başkalarının tetiklediği kullanıcı/IP kilidinden etkilenmez; yalnızca kendi cihaz sayacına tabi olur.
const DEV_TTL = 180 * 24 * 3600 * 1000, DEV_MAX = 8;
const devMac = (u, nonce) => crypto.createHmac('sha256', String(u.pin)).update('yoyo-device:' + u.id + ':' + nonce).digest('hex').slice(0, 32);
const devList = req => { const m = /(?:^|;\s*)yoyo_dv=([A-Za-z0-9.~]{1,800})/.exec(req.headers.cookie || ''); return m ? m[1].split('~').map(e => e.split('.')).filter(e => e.length === 3).slice(0, DEV_MAX) : []; };
const devNonce = (req, u) => {
  const e = devList(req).find(x => x[0] === u.id); if (!e || !/^[a-f0-9]{16}$/.test(e[1]) || !/^[a-f0-9]{32}$/.test(e[2])) return null;
  const a = Buffer.from(e[2], 'hex'), b = Buffer.from(devMac(u, e[1]), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? e[1] : null;
};
const devCookie = (req, u, nonce) => {
  const list = [[u.id, nonce, devMac(u, nonce)], ...devList(req).filter(x => x[0] !== u.id)].slice(0, DEV_MAX);
  return `yoyo_dv=${list.map(x => x.join('.')).join('~')}; HttpOnly; SameSite=Strict; Path=/api/login; Max-Age=${DEV_TTL / 1000}${isHttps(req) ? '; Secure' : ''}`;
};
const TTL = 12 * 3600 * 1000;
const tokenOf = req => { const m = /(?:^|;\s*)yoyo_s=([a-f0-9]+)/.exec(req.headers.cookie || ''); return m ? sha256(m[1]) : null; };
function currentUser(req) {
  const h = tokenOf(req);
  if (!h) return null;
  const s = sessions.get(h);
  if (!s || s.exp < Date.now()) { if (s) { sessions.delete(h); store.deleteSession(h).catch(() => {}); } return null; }
  // süre uzatımı: yalnızca bir saatten fazla ilerlediyse depoya yaz
  const ne = Date.now() + TTL;
  if (ne - s.exp > 3600 * 1000) store.putSession(h, s.uid, ne).catch(() => {});
  s.exp = ne;
  const u = db.users.find(u => u.id === s.uid && u.active);
  return u || null;
}
const pubUser = u => ({ id: u.id, name: u.name, role: u.role, active: u.active });
/* Zorunlu PIN değişimi: PIN'i başka bir kullanıcı (ofis) tarafından belirlenen hesap (yeni açılan ya da PIN'i sıfırlanan),
   sahibi kendi PIN'ini belirleyene kadar yalnızca oturum bilgisini okuyabilir; işlem yapamaz. Böylece PIN'i bilen ofis
   kullanıcısı o hesapla talep açıp kendisi onaylayamaz (görev ayrılığı). credBy tanımsız eski hesaplar etkilenmez. */
const mustChangePin = u => !!u.credBy && u.credBy !== u.id;
const PIN_OPEN = ['/api/state', '/api/events', '/api/logout', '/api/me/pin'];

/* ---------- HTTP yardımcıları ---------- */
function send(res, code, obj, headers = {}) {
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers));
  res.end(JSON.stringify(obj));
}
function body(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Gövde çok büyük')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('Geçersiz JSON')); } });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function serveFile(res, file, extraHeaders = {}) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Bulunamadı'); }
    res.writeHead(200, Object.assign({ 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' }, extraHeaders));
    res.end(buf);
  });
}
// Fotoğrafı doğrular (işlem kurallarından önce, eşzamanlı)
function parsePhoto(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Geçersiz fotoğraf');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 4 * 1024 * 1024) throw new Error('Fotoğraf çok büyük');
  if (buf.length < 64) throw new Error('Fotoğraf dosyası bozuk');
  // dosya doğrulama: bildirilen tür ile dosyanın imzası (magic bytes) aynı olmalı
  const hex = buf.subarray(0, 12).toString('hex'), kind = m[1];
  const real = hex.startsWith('ffd8ff') ? 'jpeg' : hex.startsWith('89504e470d0a1a0a') ? 'png' : hex.startsWith('52494646') && hex.slice(16, 24) === '57454250' ? 'webp' : null;
  if (!real) throw new Error('Dosya bir fotoğraf değil');
  if (real !== kind) throw new Error('Fotoğrafın türü ile içeriği uyuşmuyor');
  return { mime: 'image/' + real, buf };
}
/* Fotoğraf kanıtı: kalıcı depoya yazılır; SHA-256 özeti, sunucu zamanı (güvenilir zaman damgası), yükleyen kişi ve cihaz
   zamanı saklanır ve yükleme olayı denetim kaydına (hash zinciri) bağlanır. */
async function putEvidence(ownerId, tag, parsed, u, ctx) {
  const id = `${ownerId}-${tag}-${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  const r = await store.putPhoto(id, ownerId, parsed.mime, parsed.buf, { uploader_id: u ? u.id : null, client_ts: ctx ? ctx.clientTs : null, kind: tag });
  const a = await audit(ctx || { u }, 'photo', id, 'upload', null, { owner: ownerId, kind: tag, sha256: r.sha256, size: r.size, mime: parsed.mime, server_ts: r.server_ts, client_ts: r.client_ts });
  return { url: '/photos/' + id, sha256: r.sha256, t: r.server_ts, clientT: r.client_ts || undefined, auditHash: a ? a.hash : undefined };
}
async function savePhoto(s, tag, dataUrl, u, ctx) { return putEvidence(s.id, tag, parsePhoto(dataUrl), u, ctx); }
const P = id => db.products.find(p => p.id === id) || { name: '?', kg: 0 };
const log = (s, who, msg, type = 'info') => s.log.push({ t: Date.now(), who, msg, type });
const ok = msg => ({ type: 'ok', msg }), err = msg => ({ type: 'err', msg }), warn = msg => ({ type: 'warn', msg });

/* ---------- Faz 3: sevkiyat durum makinesi ----------
   Durum yalnızca setStatus ile değişir; E.TRANSITIONS tablosunda olmayan geçiş reddedilir (istisna fırlatır, işlem geri alınır).
   Her geçiş statusHistory'ye (kim, ne zaman, gerekçe) yazılır ve entegrasyon webhook kuyruğuna eklenir. */
function setStatus(s, to, u, note) {
  const from = s.status; if (from === to) return false;
  if (!E.canTransition(from, to)) throw new Error(`Geçersiz durum geçişi: ${E.STATUS[from] || from} → ${E.STATUS[to] || to}.`);
  const t = Date.now();
  s.status = to;
  s.statusHistory = (s.statusHistory || []).concat([{ from, to, t, by: u ? u.name : 'Sistem', byId: u && u.id || null, note: note ? String(note).slice(0, 200) : undefined }]);
  INT.emit('shipment.status_changed', s, { from, to, phase: E.PHASE[to], phase_name: E.PHASE_NAME[E.PHASE[to]], at: new Date(t).toISOString() });
  if (to === 'TARTILDI') INT.emit('weighing.recorded', s, { weighing: true });
  return true;
}
// İşlem sonunda durum değiştiyse her adım tabloya göre yeniden doğrulanır (setStatus dışındaki değişikliği de yakalar)
function statusGuard(before, s) {
  if (!before || before.status === s.status) return null;
  const h = (s.statusHistory || []).slice((before.statusHistory || []).length);
  let cur = before.status;
  for (const x of h) { if (x.from !== cur || !E.canTransition(x.from, x.to)) break; cur = x.to; }
  return cur === s.status ? null : `Geçersiz durum geçişi engellendi: ${E.STATUS[before.status] || before.status} → ${E.STATUS[s.status] || s.status}.`;
}
const restore = (s, before) => { for (const k of Object.keys(s)) delete s[k]; Object.assign(s, before); INT.discard(s.id); };
// İlk durak işlemi (mühür kontrolü, teslim, alım): Sevke Hazır → Yola Çıktı → Teslimatta
function enterDelivery(s, u) {
  if (s.status === 'SEVK') { setStatus(s, 'YOLDA', u, 'ilk durak işlemiyle'); s.times.departed = s.times.departed || Date.now(); }
  if (s.status === 'YOLDA') { setStatus(s, 'TESLIMATTA', u); s.times.deliveryStart = Date.now(); }
}
// Tüm siparişlerin teslim kaydı girildi ve araçta bekleyen alım işi yoksa sefer sonuçlanır: Teslim Edildi / Kısmi / Teslim Edilemedi
function finishTrip(s, u) {
  if (s.status !== 'TESLIMATTA') return null;
  const out = E.tripOutcome(s.orders);
  if (!out || db.pickups.some(p => p.shipId === s.id && ['ATANDI', 'ALINDI'].includes(p.status))) return null;
  setStatus(s, out, u); s.times.closed = Date.now();
  log(s, u.name, `SEFER SONUÇLANDI: ${E.PHASE_NAME[out]}.`, out === 'TESLIM' ? 'ok' : 'warn');
  return out;
}
// Teslim istisnasından otomatik takip talebi (yeniden teslimat / depoya iade / hasar tutanağı)
function addFollow(s, o, f, u, reason, note) {
  if (!db.settings.followNext) db.settings.followNext = 1;
  const x = { id: uid('F'), no: 'TK-' + String(db.settings.followNext++).padStart(4, '0'), type: f.type, order: o.no, customer: o.customer, customerCode: o.customerCode || null,
    units: f.units, lines: f.lines, qty: f.qty, short: f.short || undefined, reason: reason || null, note: note || null, status: 'ACIK', t: Date.now(), by: u.name };
  s.followUps = (s.followUps || []).concat([x]);
  log(s, u.name, `TAKİP TALEBİ ${x.no}: ${E.FOLLOW[x.type]} · ${o.no} · ${x.qty} birim`, 'warn');
  INT.emit('followup.created', s, { followup: x });
  return x;
}
// Yeniden teslimat: kalan adetlerle yeni bir "Planlandı" sevkiyatı (sipariş no: SIP-1001-R1, R2 …)
function replanShipment(s, f, u) {
  const o = s.orders.find(x => x.no === f.order); if (!o) return 'Sipariş bulunamadı.';
  const lines = (f.lines || []).filter(l => l.qty > 0 && o.lines[l.line]).map(l => Object.assign({}, E.cleanLineInfo(o.lines[l.line]), { pid: l.pid, qty: Math.min(500, l.qty) }));
  if (!lines.length) return 'Yeniden teslim edilecek adet yok.';
  const used = new Set(db.shipments.filter(x => x.status !== 'IPTAL').flatMap(x => x.orders.map(z => z.no)));
  let k = 1; while (used.has(`${o.no}-R${k}`)) k++;
  const info = E.cleanOrderInfo(o); delete info.stopSeq;
  const ns = newShipment(db, { plan: true, vtype: s.vtype, facilityId: s.facilityId, orders: [Object.assign(info, { no: `${o.no}-R${k}`, customer: o.customer, lines })] }, u.name);
  ns.origin = { shipId: s.id, followUp: f.no, order: o.no };
  return ns;
}

/* ---------- saha işlemi çekirdeği ----------
   HTTP ucu ve entegrasyon API'si aynı yoldan geçer: onay kapısı → işlem → durum koruması → kayıt → denetim. */
// Kayıt (store.save) başarısız: işlem bellekte bırakılmaz, denetime ve işlem kimliğine yazılmaz; istemci aynı opId ile yeniden dener
class SaveError extends Error { constructor(cause) { super('Kayıt yapılamadı; işlem uygulanmadı. Lütfen tekrar deneyin.'); this.saveFail = true; this.cause = cause; } }
async function runAction(s, action, b, ctx) {
  const a = ACTIONS[action], u = ctx.u, before = snap(s);
  // işlemin sevkiyat dışında dokunabileceği kayıtlar (onay talepleri, alımlar): kayıt hatasında birlikte geri alınır
  const side = { approvals: db.approvals.slice(), pickups: JSON.stringify(db.pickups) };
  let flash;
  const gate = approvalGate(s, action);
  if (gate) flash = err(gate);
  else { try { flash = await a.fn(s, u, b, ctx); } catch (e) { restore(s, before); flash = err(e.message); } }
  const bad = statusGuard(before, s); if (bad) { restore(s, before); flash = err(bad); }
  try { await changed(); }
  catch (e) {
    // senkron geri alma: kuyruktaki bir sonraki kayıt bu işlemin değişikliğini yazmadan önce çalışır
    restore(s, before); db.approvals = side.approvals; db.pickups = JSON.parse(side.pickups);
    throw new SaveError(e);
  }
  await auditDiff(ctx, 'shipment', s.id, action, before, s, [b.reason || b.note, ctx.conflict && `çevrimdışı kuyruk: beklenen durum ${ctx.conflict.expected}, gerçek ${ctx.conflict.actual}`, ctx.order && 'sıra dışı gönderim'].filter(Boolean).join(' · ') || null);
  return flash;
}

/* ---------- ERP ürün aktarımı (entegrasyon API'si) ----------
   product_id ya da sku ile eşleşen kart kısmi güncellenir; yoksa yeni kart açılır. commit() çağrılana kadar veri değişmez. */
function productUpsert(raw) {
  const b = E.productFromApi(raw && typeof raw === 'object' ? raw : {});
  const id = raw && (raw.product_id || raw.id);
  const ex = id ? db.products.find(x => x.id === id) : b.sku ? db.products.find(x => x.sku && String(x.sku).toUpperCase() === String(b.sku).toUpperCase()) : null;
  if (id && !ex) return { errors: [`${id}: ürün bulunamadı.`] };
  const src = {}; for (const f of E.PRODUCT_FIELDS) if (Object.prototype.hasOwnProperty.call(b, f.k)) src[f.k] = f.t === 'bool' ? !!b[f.k] : b[f.k];
  const d = mergeProduct(ex || {}, src);
  const v = E.validateProduct(d, db.products.filter(x => x !== ex));
  if (v.errors.length) return { errors: v.errors };
  return { id: ex ? ex.id : null, created: !ex, commit() {
    if (ex) { for (const k of Object.keys(ex)) if (k !== 'id') delete ex[k]; Object.assign(ex, d, { id: ex.id }); this.id = ex.id; }
    else { const nid = nextProductId(); db.products.push(Object.assign({ id: nid }, d)); this.id = nid; }
  } };
}

const INT = require('./integrations')({
  db: () => db, E, sha256, uid, norm, ckey: v => ckey(v),
  send: (...a) => send(...a), body: (...a) => body(...a), changed: () => changed(), audit: (...a) => audit(...a), ctxOf: (...a) => ctxOf(...a), idem: (...a) => idem(...a),
  validateNew: (...a) => validateNew(...a), newShipment: (...a) => newShipment(...a), runAction: (...a) => runAction(...a), productUpsert: x => productUpsert(x)
});

/* ---------- denetim kaydı (AuditLog) ----------
   Her yazma işleminden sonra değişen alanlar (eski → yeni) yoyo_audit'e yalnızca eklenerek yazılır:
   entity_type, entity_id, action, old_values, new_values, actor_id, reason, ip_device_info, sunucu zamanı (t),
   istemci zamanı (client_ts) ve işlem kimliği (op_id). Kayıtlar hash zinciriyle birbirine bağlıdır. */
const snap = x => x === undefined ? undefined : JSON.parse(JSON.stringify(x));
const clip = v => { if (v === undefined) return null; const j = JSON.stringify(v); return j && j.length > 4000 ? { _ozet: sha256(j), _boyut: j.length } : v; };
// Nesne farkı: { old: {yol: eski}, new: {yol: yeni} }. Kimliği (code / id / no) olan dizi öğeleri kimlikle adlandırılır.
function diff(a, b, base = '', out = { old: {}, new: {} }, n = { c: 0 }, skip = ['log']) {
  if (n.c > 300 || JSON.stringify(a) === JSON.stringify(b)) return out;
  const obj = x => x && typeof x === 'object';
  if (obj(a) && obj(b) && Array.isArray(a) === Array.isArray(b)) {
    const idOf = x => x && typeof x === 'object' ? (x.code ?? x.id ?? x.no) : undefined;
    if (Array.isArray(a) && [...a, ...b].length && [...a, ...b].every(x => idOf(x) != null)) {
      const ma = new Map(a.map(x => [String(idOf(x)), x])), mb = new Map(b.map(x => [String(idOf(x)), x]));
      for (const k of new Set([...ma.keys(), ...mb.keys()])) diff(ma.get(k), mb.get(k), `${base}[${k}]`, out, n, []);
      return out;
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (!base && skip.includes(k)) continue; diff(a[k], b[k], base ? base + '.' + k : k, out, n, []); }
    return out;
  }
  n.c++; out.old[base || '.'] = clip(a); out.new[base || '.'] = clip(b); return out;
}
let auditFails = 0;
const OPID = /^[A-Za-z0-9_-]{8,64}$/;
// İstek bağlamı: kişi, IP, cihaz, işlem kimliği ve istemci zamanı
function ctxOf(req, u, b) {
  b = b || {};
  const op = req.headers['idempotency-key'] || b.opId, ct = +b.clientTs;
  const dn = u && devNonce(req, u);
  return { u, ip: clientIp(req), ua: String(req.headers['user-agent'] || '').slice(0, 160), dev: dn ? sha256(dn).slice(0, 12) : null,
    opId: op && OPID.test(String(op)) ? String(op) : null, badOp: op != null && !OPID.test(String(op)),
    clientTs: Number.isFinite(ct) && ct > 1e12 && ct < 1e13 ? Math.round(ct) : null, seq: Number.isInteger(b.seq) ? b.seq : null, baseStatus: typeof b.baseStatus === 'string' ? b.baseStatus.slice(0, 20) : null };
}
const SYS = { u: { id: null, name: 'Sistem', role: 'sistem' } };
function audit(ctx, entity_type, entity_id, action, oldV, newV, reason) {
  const u = (ctx && ctx.u) || SYS.u;
  const rec = { t: Date.now(), entity_type, entity_id: entity_id == null ? null : String(entity_id), action, old_values: oldV ?? null, new_values: newV ?? null,
    actor_id: u.id || null, actor_name: u.name || 'Sistem', actor_role: u.role || null, reason: reason ? String(reason).slice(0, 300) : null,
    ip_device_info: ctx && ctx.ip ? { ip: ctx.ip, ua: ctx.ua, device: ctx.dev } : null, op_id: (ctx && ctx.opId) || null, client_ts: (ctx && ctx.clientTs) || null };
  return store.appendAudit(rec).catch(e => { auditFails++; console.error('Denetim kaydı yazılamadı:', e.message); return null; });
}
// Kayıttaki fark boş değilse denetime yazar
function auditDiff(ctx, type, id, action, before, after, reason) {
  const d = diff(before, after);
  if (!Object.keys(d.new).length && !Object.keys(d.old).length) return null;
  return audit(ctx, type, id, action, d.old, d.new, reason);
}
// Personel kaydı denetime PIN özeti olmadan yazılır (yalnızca "değişti" bilgisi)
const userAudit = x => x && Object.assign({}, x, { pin: x.pin ? 'PIN·' + sha256(x.pin).slice(0, 8) : undefined });

/* ---------- mühür olay geçmişi (SealEvent) ----------
   Mühür kaydı silinmez ve ezilmez: her olay araç kaydına (sealEvents) ve yalnızca eklemeye açık yoyo_seal_events'e yazılır. */
async function sealEvent(s, ctx, event, x = {}) {
  const u = (ctx && ctx.u) || SYS.u;
  const ev = { id: uid('ME'), t: Date.now(), shipment_id: s.id, plate: s.plate, event, seal_number: x.no || s.seal || null, seal_type: x.type || s.sealType || null,
    prev_number: x.prev || null, reason: x.reason ? String(x.reason).slice(0, 300) : null, actor_id: u.id || null, actor_name: u.name || 'Sistem',
    approved_by: x.approvedBy || null, approval_id: x.approvalId || null, photo_url: x.photo ? x.photo.url : null, photo_sha256: x.photo ? x.photo.sha256 : null,
    location: x.at || null, client_ts: (ctx && ctx.clientTs) || null };
  s.sealEvents = (s.sealEvents || []).concat([ev]);
  await store.appendSealEvent(ev).catch(e => console.error('Mühür olayı yazılamadı:', e.message));
  return ev;
}

/* ---------- kayıt düzeyinde kapsam ----------
   Yüklemeci yalnızca kendisine, forklift operatörü yalnızca atandığı sevkiyatları; şoför yalnızca kendi seferini;
   müşteri temsilcisi yalnızca kendi açtığı ve yetkili olduğu müşterilerin işlerini görür ve işler. */
// Ofis kullanıcısına tesis kısıtı tanımlıysa yalnızca o tesislerin sevkiyatları (liste boşsa tüm tesisler)
const officeFacOk = (u, fid) => u.role !== 'ofis' || !(u.facilities || []).length || u.facilities.includes(fid || 'D1');
// Merkez ofis: tesis kısıtı olmayan ofis kullanıcısı. Tüm tesisleri kapsayan kayıtlar (denetim izi, tam yedek), ofis hesapları ve tesis yetkileri yalnızca onda.
const isHQ = u => u.role === 'ofis' && !(u.facilities || []).length;
// Sevkiyatın tesisi (arşive taşınmış kayıtlar dahil); kayıt yoksa null
const shipFac = id => { const s = db.shipments.find(x => x.id === id) || (db.trash || []).find(x => x.id === id); return s ? (s.facilityId || 'D1') : null; };
const facScopeOk = (u, shipId) => { const f = shipFac(shipId); return f ? officeFacOk(u, f) : isHQ(u); };
function shipScopeErr(s, u) {
  if (u.role === 'ofis' && !officeFacOk(u, s.facilityId)) return 'Bu tesis için yetkiniz yok.';
  if (u.role === 'yuklemeci' && s.loaderId !== u.id) return 'Bu araç size atanmamış.';
  if (u.role === 'forklift' && !(s.forkliftIds || []).includes(u.id)) return 'Bu araç size atanmamış.';
  if (u.role === 'sofor' && s.driverUserId !== u.id) return 'Bu araç size atanmamış.';
  if (u.role === 'mt') return 'Bu işlem için yetkiniz yok.';
  return null;
}
const ckey = v => String(v || '').trim().toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ');
// MT kapsamı: ofis müşteri listesi tanımladıysa yalnızca o müşterilerin işleri; liste boşsa (eski kayıtlar) kısıt yok — ofis ekranında "kısıtsız" olarak işaretlenir
const mtCan = (u, p) => !!p.mtId && (p.mtId === u.id || !(u.customers || []).length || u.customers.some(c => ckey(c) === ckey(p.customer)));
const cleanCustomers = v => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n;]/)).map(x => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 50);

/* ---------- oturum iptali ----------
   İşten ayrılma, pasifleştirme, PIN değişimi ya da ofis isteğiyle kullanıcının tüm oturumları ve canlı bağlantıları hemen kapanır. */
async function revokeSessions(uid, keepHash) {
  let n = 0;
  for (const [k, v] of sessions) if (v.uid === uid && k !== keepHash) { sessions.delete(k); n++; }
  for (const c of clients) if (c._uid === uid && c._sh !== keepHash) { try { c.end(); } catch (e) {} clients.delete(c); }
  if (keepHash) { for (const [k, v] of [...sessions]) if (v.uid === uid && k !== keepHash) sessions.delete(k); await store.deleteSessionsOf(uid); const me = sessions.get(keepHash); if (me) await store.putSession(keepHash, uid, me.exp); }
  else await store.deleteSessionsOf(uid);
  return n;
}
const sessionCount = uid => [...sessions.values()].filter(v => v.uid === uid && v.exp > Date.now()).length;

/* ---------- idempotency ----------
   Saha cihazı her işleme benzersiz bir kimlik (opId / Idempotency-Key) verir. Aynı kimlik tekrar gelirse
   (çevrimdışı kuyruktan yeniden gönderim, zayıf ağda tekrar deneme) işlem ikinci kez uygulanmaz; ilk yanıt döner. */
const ops = new Map(), inflight = new Map(), seqSeen = new Map();
async function idem(ctx, action, target, b, run) {
  if (!ctx.opId) return run();
  const rq = Object.assign({}, b); delete rq.opId; delete rq.clientTs; delete rq.seq; delete rq.baseStatus;
  const rh = sha256(canon(rq)).slice(0, 32), prev = ops.get(ctx.opId);
  if (prev) {
    if (prev.uid !== ctx.u.id || prev.action !== action || prev.target !== target || (prev.request_hash && prev.request_hash !== rh))
      return { code: 409, body: { error: 'Bu işlem kimliği başka bir işlem için kullanılmış.', conflict: 'opId' } };
    return { code: prev.code || 200, body: Object.assign({}, prev.response, { replayed: true }) };
  }
  if (inflight.has(ctx.opId)) { const r = await inflight.get(ctx.opId); return { code: r.code, body: Object.assign({}, r.body, { replayed: true }) }; }
  const p = run(); inflight.set(ctx.opId, p);
  try {
    const r = await p;
    if (r.code >= 200 && r.code < 300) {
      const rec = { op_id: ctx.opId, uid: ctx.u.id, action, target, request_hash: rh, response: r.body, code: r.code !== 200 ? r.code : undefined, client_ts: ctx.clientTs, t: Date.now() };
      ops.set(ctx.opId, rec); await store.putOp(rec).catch(e => console.error('İşlem kaydı yazılamadı:', e.message));
    }
    return r;
  } finally { inflight.delete(ctx.opId); }
}
// Sıra kontrolü: aynı cihazın kuyruğundan gelen işlemler artan sıra numarasıyla gelmeli
function seqCheck(ctx) {
  if (ctx.seq == null) return null;
  const k = ctx.u.id + ':' + (ctx.dev || ctx.ip), last = seqSeen.get(k);
  seqSeen.set(k, Math.max(last || 0, ctx.seq));
  return last != null && ctx.seq <= last ? { outOfOrder: true, last } : null;
}

/* ---------- görev ayrılığı: onay talepleri (ApprovalRequest) ----------
   Saha personeli kritik işlemi doğrudan yapamaz; talep açar. Talebi yalnızca ofis, talep sahibinden farklı bir kişi onaylar.
   Bekleyen talep varken araç ilerleyemez (yükleme başlatma/kapama, kantar, mühür, yola çıkış). */
function createApproval(s, u, kind, payload, reason, extra = {}) {
  const a = Object.assign({ id: uid('AP'), no: 'ON-' + String(db.settings.approvalNext++).padStart(4, '0'), kind, shipId: s.id, plate: s.plate, payload: payload || {},
    reason: String(reason || '').trim().slice(0, 300), status: 'BEKLIYOR', requestedBy: { id: u.id, name: u.name, role: u.role }, requestedAt: Date.now() }, extra);
  db.approvals.push(a);
  log(s, u.name, `ONAY TALEBİ ${a.no}: ${E.APPROVAL[kind]}${a.reason ? ' · ' + a.reason : ''}`, 'warn');
  return a;
}
/* Görev ayrılığı (ikinci hesap yoluyla kendi talebini onaylama engeli):
   - talep sahibi kendi talebine karar veremez;
   - PIN'i başka bir kullanıcı tarafından belirlenen ofis hesabı, sahibi kendi PIN'ini belirleyene kadar onay veremez
     (ofis kullanıcısının açtığı ya da PIN'ini sıfırladığı hesapla oturum açıp onay vermesi engellenir);
   - ofis kullanıcısı, PIN'ini kendisinin belirlediği başka bir ofis hesabının talebine karar veremez. */
function sodErr(a, u) {
  if (a.requestedBy.id === u.id) return 'Kendi talebinizi onaylayamazsınız (görev ayrılığı).';
  if (u.credBy && u.credBy !== u.id) return "PIN'iniz başka bir kullanıcı tarafından belirlendi. Onay vermeden önce Kullanıcılar ekranından kendi PIN'inizi değiştirin (görev ayrılığı).";
  const rq = db.users.find(x => x.id === a.requestedBy.id);
  if (rq && rq.role === 'ofis' && rq.credBy === u.id) return "Talebi açan ofis hesabının PIN'ini siz belirlediniz; bu talebe başka bir ofis kullanıcısı karar vermeli (görev ayrılığı).";
  return null;
}
const pendingOf = (s, kind, pred) => db.approvals.filter(a => a.shipId === s.id && a.status === 'BEKLIYOR' && (!kind || a.kind === kind) && (!pred || pred(a)));
const GATED = ['start', 'close', 'weigh', 'seal', 'depart'];
// Depodan çıkışı (SEVK → YOLDA) dolaylı yapan işlemler: ilk durak işlemi de "yola çıkış" sayılır, aynı onay kapısına tabidir
const LEAVE = ['deliver', 'sealVerify', 'pickup', 'empty'];
// Silinebilir durumlar: yükleme başlamadan önce ya da iptal edilmiş; sonrası iptal / iade / teslim akışıyla kapanır
const DELETABLE = ['PLANLANDI', 'ATANDI', 'HAZIR', 'IPTAL'];
function approvalGate(s, action) {
  if (!GATED.includes(action) && !(s.status === 'SEVK' && LEAVE.includes(action))) return null;
  const p = pendingOf(s);
  return p.length ? `Ofis onayı bekleyen talep var: ${p.map(a => `${a.no} (${E.APPROVAL[a.kind]})`).join(', ')}. Onaylanmadan devam edilemez.` : null;
}
function closeApproval(a, u, status, note) {
  a.status = status; a.decidedBy = { id: u.id, name: u.name, role: u.role }; a.decidedAt = Date.now(); if (note) a.decisionNote = String(note).slice(0, 300);
}
// Onay kararının araç üzerindeki etkisi. Durum değiştiyse talep geçersiz sayılır.
async function applyApproval(a, s, ctx, approve, note) {
  const u = ctx.u, who = u.name;
  const stale = msg => { closeApproval(a, u, 'GECERSIZ', msg); log(s, who, `${a.no} geçersiz: ${msg}`, 'warn'); return warn(`${a.no} geçersiz sayıldı: ${msg}`); };
  if (!approve) {
    closeApproval(a, u, 'REDDEDILDI', note);
    if (a.kind === 'KANTAR_SAPMA' && s.weighPending && s.weighPending.approvalId === a.id) { s.weighRejected = (s.weighRejected || []).concat([Object.assign({}, s.weighPending, { rejectedBy: who, rejectedAt: Date.now(), rejectNote: note })]); s.weighPending = null; }
    if (a.kind === 'EKSIK_YUK') { const un = s.units.find(x => x.code === a.payload.code); if (un && un.issue && !un.removed) await ACTIONS.resolve.fn(s, u, { code: un.code, decision: 'ok', note: note || 'Onay reddedildi: birim araçta kalır.' }, ctx, true); }
    log(s, who, `${a.no} REDDEDİLDİ (${E.APPROVAL[a.kind]})${note ? ' · ' + note : ''}`, 'warn');
    return ok(`${a.no} reddedildi.`);
  }
  const P0 = a.payload || {};
  if (a.kind === 'GERI_OKUTMA') {
    const un = s.units.find(x => x.code === P0.code);
    if (!['ATANDI', 'HAZIR'].includes(s.status) || !un || !un.scanned || un.loaded) return stale('Birim artık geri alınabilir durumda değil.');
    un.unscans = (un.unscans || []).concat([{ t: Date.now(), scannedAt: un.scanned, by: a.requestedBy.name, approvedBy: who, reason: a.reason }]);
    un.scanned = null; delete un.scannedBy; if (s.status === 'HAZIR') { setStatus(s, 'ATANDI', u); delete s.times.prepDone; }
    log(s, who, `ONAY ${a.no}: ${unitName(un)} okutması geri alındı; birim yeniden okutulacak.`, 'ok');
  } else if (a.kind === 'PLAN_DISI') {
    if (s.status !== 'YUKLENIYOR' || !s.plan) return stale('Araç yükleme aşamasında değil.');
    const i = s.plan.seq.findIndex(x => x.code === P0.code);
    if (i < s.step) return stale('Birim zaten yerleştirildi.');
    const [it] = s.plan.seq.splice(i, 1); s.plan.seq.splice(s.step, 0, Object.assign(it, { deviation: a.id }));
    s.plan.deviations = (s.plan.deviations || []).concat([{ code: P0.code, from: i, to: s.step, approval: a.no, by: a.requestedBy.name, approvedBy: who, t: Date.now() }]);
    log(s, who, `ONAY ${a.no}: ${P0.code} plan sırası dışında öne alındı (${i + 1}. → ${s.step + 1}. sıra).`, 'warn');
  } else if (a.kind === 'YUKLEME_IPTAL') {
    if (s.status !== 'YUKLENIYOR') return stale('Araç yükleme aşamasında değil.');
    const r = ACTIONS.reset.fn(s, u, { reason: `${a.no} · ${a.reason || 'yükleme iptali'} (talep: ${a.requestedBy.name})` });
    if (r.type === 'err') return stale(r.msg);
  } else if (a.kind === 'FAZLA_YUK') {
    log(s, who, `ONAY ${a.no}: fazla yük (${P0.code}) bu araçtan ayrıldı; depoya iade edilecek.`, 'ok');
  } else if (a.kind === 'EKSIK_YUK') {
    const un = s.units.find(x => x.code === P0.code);
    if (!un || !un.issue || un.removed) return stale('Birim için açık sorun yok.');
    const r = await ACTIONS.resolve.fn(s, u, { code: un.code, decision: 'remove', note: note || 'Eksik / hasarlı yük onaylandı.' }, ctx, true);
    if (r.type === 'err') return stale(r.msg);
  } else if (a.kind === 'KANTAR_SAPMA') {
    if (s.status !== 'YUKLENDI' || !s.weighPending || s.weighPending.approvalId !== a.id) return stale('Kantar kaydı artık beklemede değil.');
    s.weigh = Object.assign({}, s.weighPending, { approvedBy: who, approvedAt: Date.now(), approvalNo: a.no }); s.weighPending = null;
    setStatus(s, 'TARTILDI', u); s.times.weighed = Date.now();
    log(s, who, `ONAY ${a.no}: kantar sonucu (${fmt(s.weigh.gross)} kg, sapma ${fmt(s.weigh.diffPct * 100)}%) onaylandı.`, 'ok');
  } else if (a.kind === 'MUHUR_DEGISIM') {
    const ns = P0.newSeal;
    if (!P0.post) {
      if (s.seal !== P0.oldSeal) return stale('Araçtaki mühür numarası değişmiş.');
      if (usedSeals(s).has(ns)) return stale('Yeni mühür numarası başka bir araçta kullanılmış.');
      const prev = s.seal; s.seal = ns; if (P0.sealType) s.sealType = P0.sealType;
      // depoda henüz takılmamış mühür değiştiyse yeni mühür takılacak; yoldaysa şoför yenisini takmıştır
      // teslimde mühür zaten kontrol edilip açıldıysa (ACIK) geç gelen onay aracı yeniden mühürlü yapmaz
      s.sealState = E.onRoad(s) && s.sealState === 'ACIK' ? 'ACIK' : ['TARTILDI'].includes(s.status) || P0.state === 'ATANDI' ? 'ATANDI' : 'TAKILI';
      await sealEvent(s, ctx, 'DEGISTI', { no: ns, prev, type: s.sealType, reason: a.reason, approvedBy: who, approvalId: a.id, photo: P0.photo, at: P0.at });
      log(s, who, `ONAY ${a.no}: mühür ${prev} → ${ns} değişimi onaylandı.`, 'ok');
    } else log(s, who, `ONAY ${a.no}: alım sonrası yeniden mühürleme (${P0.oldSeal} → ${ns}) onaylandı.`, 'ok');
    s.sealEvents = (s.sealEvents || []).map(e => e.approval_id === a.id && !e.approved_by ? Object.assign({}, e, { approved_by: who }) : e);
  }
  closeApproval(a, u, 'ONAYLANDI', note);
  return ok(`${a.no} onaylandı.`);
}

/* ---------- veri migration'ları (JSON kayıtları) ----------
   Tablo şeması store.js'te; burada kayıtların biçimi yükseltilir. db.schema.version'da tutulur, yalnızca ileri gider. */
const DATA_MIGRATIONS = [
  { v: 1, name: 'Lojistik birim (SSCC) modeli: satır, GTIN, lot, SKT, içerik adedi', up(d) {
    for (const s of d.shipments) for (const o of s.orders) {
      const us = s.units.filter(u => u.order === o.no).sort((a, b) => a.code.localeCompare(b.code)); let k = 0;
      o.lines.forEach((l, li) => { const p = d.products.find(x => x.id === l.pid) || {};
        for (let i = 0; i < l.qty && k < us.length; i++, k++) { const u = us[k]; if (u.pid !== l.pid) continue;
          if (u.line == null) u.line = li; if (p.gtin && !u.gtin) u.gtin = p.gtin; if (l.lot && !u.lot) u.lot = norm(l.lot); if (l.expiry && !u.expiry) u.expiry = l.expiry; if (u.content == null) u.content = E.unitContent(p); } });
    }
  } },
  { v: 2, name: 'Ürün ana verisi: kırılganlık seviyesi, hacim (m³)', up(d) {
    for (const p of d.products) { if (!p.fragility) p.fragility = p.fragile ? 'YUKSEK' : 'YOK'; p.volumeM3 = E.volumeM3(p); }
  } },
  { v: 3, name: 'Mühür modeli: tip, durum, olay geçmişi', async up(d) {
    for (const s of d.shipments) {
      if (!s.sealType) s.sealType = 'DIGER';
      if (!s.sealState) s.sealState = ['SEVK'].includes(s.status) ? 'TAKILI' : s.status === 'YOLDA' ? (s.orders.some(o => o.delivered) || (s.reseals || []).length ? 'ACIK' : 'TAKILI') : s.status === 'BOS' ? 'ACIK' : 'ATANDI';
      if (s.sealEvents) continue;
      s.sealEvents = [];
      const m = 'Geçiş: önceki kayıttan aktarıldı';
      const add = async (event, t, who, x) => { const ev = Object.assign({ id: uid('ME'), t, shipment_id: s.id, plate: s.plate, event, seal_number: null, seal_type: s.sealType, prev_number: null, reason: m, actor_id: null, actor_name: who || 'Sistem', approved_by: null, approval_id: null, photo_url: null, photo_sha256: null, location: null, client_ts: null }, x);
        s.sealEvents.push(ev); await store.appendSealEvent(ev).catch(() => {}); };
      const first = (s.reseals && s.reseals[0] && s.reseals[0].old) || s.seal;
      await add('ATANDI', s.times.created, null, { seal_number: first });
      if (s.sealCheck) await add('TAKILDI', s.sealCheck.t, s.sealCheck.who, { seal_number: s.sealCheck.no, photo_url: s.sealCheck.url, photo_sha256: s.sealCheck.sha256 });
      for (const r of s.reseals || []) await add('DEGISTI', r.t, r.who, { seal_number: r.no, prev_number: r.old, location: 'alim:' + r.at });
    }
  } },
  { v: 4, name: 'Kantar modeli: dara, brüt, net, beklenen net, kaynak', up(d) {
    for (const s of d.shipments) if (s.weigh && s.weigh.gross == null) {
      const w = s.weigh, tare = s.tare, net = w.kg - tare, exp = w.expected - tare;
      Object.assign(w, { gross: w.kg, tare, tareSource: 'KART', net, expectedNet: exp, expectedGross: w.expected, diffKg: net - exp, diffPct: exp ? (net - exp) / exp : 0, tolPct: E.TOL * 100, source: 'manual', migrated: true });
    }
  } },
  { v: 5, name: 'Yetki kapsamı ve onay talepleri', up(d) {
    if (!Array.isArray(d.approvals)) d.approvals = [];
    const fl = d.users.filter(u => u.role === 'forklift' && u.active).map(u => u.id);
    // eskiden tüm forklift operatörleri yüklemedeki her aracı görüyordu: süren işler için bu korunur
    for (const s of d.shipments) if (!Array.isArray(s.forkliftIds)) s.forkliftIds = isDone(s) ? [] : fl.slice();
    for (const u of d.users) if (u.role === 'mt' && !Array.isArray(u.customers)) u.customers = [];
  } },
  { v: 6, name: 'Hazırlık alanları (depo, rampa, hazırlık, karantina)', up(d) {
    d.settings = d.settings || {};
    if (!Array.isArray(d.settings.zones) || !d.settings.zones.length) d.settings.zones = [
      { id: 'Z-DEPO', kind: 'DEPO', name: 'Ana depo', capacity: null, adrAllowed: false, active: true },
      { id: 'Z-R1', kind: 'RAMPA', name: 'Rampa 1', capacity: 34, adrAllowed: true, active: true },
      { id: 'Z-R2', kind: 'RAMPA', name: 'Rampa 2', capacity: 34, adrAllowed: false, active: true },
      { id: 'Z-HA', kind: 'HAZIRLIK', name: 'Hazırlık alanı A', capacity: 40, adrAllowed: false, active: true },
      { id: 'Z-HADR', kind: 'HAZIRLIK', name: 'ADR hazırlık alanı', capacity: 20, adrAllowed: true, active: true },
      { id: 'Z-KAR', kind: 'KARANTINA', name: 'Karantina', capacity: null, adrAllowed: true, active: true }
    ];
  } },
  { v: 7, name: 'Durum geçmişi, çoklu tesis, kiracı, vardiya, teslim sonucu (POD)', up(d) {
    d.settings = d.settings || {};
    if (!d.settings.tenantId) d.settings.tenantId = 'T1';
    if (!Array.isArray(d.settings.facilities) || !d.settings.facilities.length) d.settings.facilities = [{ id: 'D1', name: (d.settings.depot && d.settings.depot.name) || 'Merkez depo', active: true }];
    if (!Array.isArray(d.settings.shifts) || !d.settings.shifts.length) d.settings.shifts = E.SHIFTS_DEF.map(x => Object.assign({}, x));
    for (const z of d.settings.zones || []) if (!z.facilityId) z.facilityId = 'D1';
    for (const s of d.shipments) {
      if (!s.facilityId) s.facilityId = 'D1';
      if (!Array.isArray(s.statusHistory)) s.statusHistory = [{ from: null, to: s.status, t: s.times.created, by: 'Geçiş', note: 'Faz 3 öncesi kayıt' }];
      // eski "teslim edildi" kayıtlarının satır bazlı kanıtı yok: sonuç bilinmiyor olarak işaretlenir (otomatik "teslim edildi" sayılmaz)
      for (const o of s.orders) if (o.delivered && o.delivered.outcome === undefined) o.delivered.outcome = null;
    }
  } }
];
async function migrateData() {
  const cur = (db.schema && db.schema.version) || 0, done = [];
  for (const m of DATA_MIGRATIONS) if (m.v > cur) {
    await m.up(db);
    db.schema = { version: m.v, history: ((db.schema && db.schema.history) || []).concat([{ v: m.v, name: m.name, at: Date.now() }]) };
    done.push(m);
  }
  if (done.length) {
    await store.save(db);
    for (const m of done) await audit(SYS, 'schema', 'data', 'migrate', { version: m.v - 1 }, { version: m.v, name: m.name }, 'Açılışta veri biçimi yükseltildi');
    console.log(`Veri migration'ları uygulandı: ${done.map(m => m.v).join(', ')}`);
  }
}

/* ---------- araç ataması ek bilgileri ---------- */
const todayTR = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const hasAdr = orders => (orders || []).some(o => (o.lines || []).some(l => { const p = db.products.find(x => x.id === l.pid); return p && p.adr; }));
// Siparişlerde tam ADR (1.1.3.6 muafiyeti dışında) yük var mı: sürücü ADR belgesi atamada zorunlu olur
const adrFull = (orders, vtype) => hasAdr(orders) && E.adrAssess((orders || []).flatMap(o => (o.lines || []).flatMap(l => Array.from({ length: Math.min(+l.qty || 0, 500) }, () => ({ pid: l.pid })))), db.products, { vtype }).mode === 'TAM';

/* ---------- yükleme planı: üç bağımsız doğrulama ---------- */
const PLAN_V = { physical: 'Fiziksel yerleşim', weight: 'Ağırlık ve kapasite', access: 'Teslimat erişilebilirliği' };
const planOf = (s, orders, vtype, info, tare) => E.makePlan(s.units, db.products, vtype || s.vtype, orders || s.orders, { access: (info || s.info || {}).loadSide, tare: tare || s.tare });
const planErrs = p => Object.keys(PLAN_V).flatMap(k => p.validation[k].issues.filter(i => i.level === 'err').map(i => `${PLAN_V[k]}: ${i.msg}`));

/* ---------- ADR uygunluğu ve kontrol listesi ---------- */
function adrOf(s) {
  const a = E.adrAssess(s.units, db.products, { vtype: s.vtype });
  if (!a.has) return null;
  const items = E.adrChecklist(a, s.info, { today: todayTR() }), done = (s.adrCheck && s.adrCheck.items) || {}, r = E.adrReady(items, done);
  return { mode: a.mode, modeText: a.modeText, points: a.points, cat0: a.cat0, tunnel: a.tunnel, lqKg: a.lqKg, rows: a.rows, errors: a.errors, warnings: a.warnings, notes: a.notes,
    items: items.map(i => Object.assign({}, i, { done: i.auto ? !!i.ok : !!done[i.id], by: done[i.id] ? done[i.id].by : undefined, t: done[i.id] ? done[i.id].t : undefined })),
    ready: r.ready && !a.errors.length, missing: r.missing.map(i => i.text), doneCount: r.doneCount, total: r.total, completedAt: s.adrCheck ? s.adrCheck.completedAt : undefined };
}

/* ---------- hazırlık alanları (staging) ---------- */
const zoneBy = id => (db.settings.zones || []).find(z => z.id === id);
const zoneCount = id => db.shipments.reduce((a, s) => a + s.units.filter(x => x.zone === id && !x.removed && !x.loaded).length, 0);
function zoneErr(z, un) {
  if (!z || !z.active) return 'Hazırlık alanı bulunamadı ya da pasif.';
  if (!['HAZIRLIK', 'RAMPA'].includes(z.kind)) return `${z.name} bir hazırlık alanı ya da rampa değil.`;
  const pr = P(un.pid);
  if (pr.adr && !z.adrAllowed) return `${un.code} tehlikeli madde (ADR ${pr.adr}); ${z.name} ADR'li yüke uygun değil. ADR hazırlık alanına alın.`;
  return null;
}
// Başka sevkiyata rezerve birim yanlış araca okutuldu: engellenir, rezerve olduğu sevkiyata uyarı yazılır
async function misScan(s, u, code, where, ctx) {
  const other = db.shipments.find(x => x !== s && x.units.some(y => (y.code === code || y.sscc === code) && !y.removed));
  if (!other) return null;
  const un = other.units.find(y => (y.code === code || y.sscc === code) && !y.removed);
  un.misScans = (un.misScans || []).concat([{ t: Date.now(), shipId: s.id, plate: s.plate, by: u.name, where }]).slice(-20);
  log(other, u.name, `UYARI: ${unitName(un)} bu sevkiyata rezerve; yanlış araca (${s.plate}) okutuldu (${where}) ve engellendi.`, 'err');
  await audit(ctx || SYS, 'shipment', other.id, 'misscan', null, { code: un.code, sscc: un.sscc, scannedOn: s.id, plate: s.plate, where }, 'Rezerve birim yanlış araca okutuldu');
  return other;
}
// Diğer araçlarda (birinci veya ikinci mühür olarak) kullanılmış mühürler
const usedSeals = except => new Set(db.shipments.filter(x => x !== except).flatMap(x => [x.seal, x.info && x.info.seal2, ...(x.reseals || []).map(r => r.no)]).filter(Boolean));
function infoErrors(info, ctx, except) {
  const e = E.validateInfo(info, Object.assign({ today: todayTR() }, ctx)).errors;
  if (info.seal2 && usedSeals(except).has(info.seal2)) e.push('İkinci mühür numarası başka bir araçta kullanılmış.');
  return e;
}
const PRIV = E.INFO_FIELDS.filter(f => f.priv).map(f => f.k);
const pubInfo = i => { const o = Object.assign({}, i); PRIV.forEach(k => delete o[k]); return o; };
const OPRIV = E.ORDER_FIELDS.filter(f => f.priv).map(f => f.k);
const pubOrder = o => { const c = Object.assign({}, o); OPRIV.forEach(k => delete c[k]); if (c.pod) c.pod = { outcome: c.pod.outcome, t: c.pod.t, totals: c.pod.totals }; return c; };
// Formdan gelen siparişleri kurallar için temizler
const cleanOrders = orders => (Array.isArray(orders) ? orders : []).map(o => Object.assign(E.cleanOrderInfo(o), { no: norm(o.no),
  lines: (Array.isArray(o.lines) ? o.lines : []).map(l => Object.assign({ pid: l.pid }, E.cleanLineInfo(l))) }));
const orderErrors = orders => E.validateOrders(orders, { today: todayTR(), products: db.products }).errors;

// adresten konum (Nominatim): yazılan adres metni dışarı gider, sonuç önbelleğe alınır
async function geocode(res, url) {
  if (process.env.YOYO_GEOCODE === '0') return send(res, 200, { errors: ['Adres arama kapalı (YOYO_GEOCODE=0).'] });
  const q = String(url.searchParams.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (q.length < 3) return send(res, 200, { errors: ['Aramak için en az 3 karakter girin.'] });
  if (geoCache.has(q)) return send(res, 200, { results: geoCache.get(q) });
  try {
    const j = await getJSON(`${NOMINATIM_URL}/search?format=jsonv2&limit=6&countrycodes=tr&addressdetails=0&q=${encodeURIComponent(q)}`);
    const results = (Array.isArray(j) ? j : []).map(x => ({ lat: +(+x.lat).toFixed(6), lng: +(+x.lon).toFixed(6), label: String(x.display_name || '').slice(0, 200) })).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lng));
    if (geoCache.size > 500) geoCache.clear();
    geoCache.set(q, results); return send(res, 200, { results });
  } catch (e) { return send(res, 200, { errors: ['Adres arama servisine ulaşılamadı. Konumu haritadan işaretleyin.'] }); }
}
/* ---------- görünüm (role göre filtre) ---------- */
// MT ekranı için iş: atanan aracın plakası ve şoför adı eklenir
function mtPickup(p) {
  const s = p.shipId && db.shipments.find(x => x.id === p.shipId), d = s && s.driverUserId && db.users.find(x => x.id === s.driverUserId);
  return Object.assign({}, p, { plate: s ? s.plate : undefined, driver: d ? d.name : (s && s.info && s.info.driverName) || undefined });
}
// Mühür numarası gizlenen sevkiyat için bilinen tüm numaralar (planlanan, takılan, değişen, onay talepleri, olay geçmişi)
const SEAL_MASK = '••••';
function sealNumbers(s) {
  const n = [s.seal, s.info && s.info.seal2, s.sealCheck && s.sealCheck.no, ...(s.reseals || []).flatMap(r => [r.old, r.no]),
    ...(s.sealEvents || []).flatMap(e => [e.seal_number, e.prev_number]),
    ...db.approvals.filter(a => a.shipId === s.id && a.payload).flatMap(a => [a.payload.oldSeal, a.payload.newSeal])];
  return [...new Set(n.filter(x => typeof x === 'string' && x.length >= 2))].sort((a, b) => b.length - a.length);
}
const maskSeals = (txt, nums) => nums.reduce((t, n) => t.split(n).join(SEAL_MASK), String(txt == null ? '' : txt));
function view(u) {
  let sh = db.shipments;
  const sealShown = new Set(); // ofis dışı kullanıcının mühür numarasını görebildiği sevkiyatlar
  if (u.role === 'ofis') sh = sh.filter(s => officeFacOk(u, s.facilityId));
  else if (u.role === 'yuklemeci') sh = sh.filter(s => s.loaderId === u.id);
  else if (u.role === 'forklift') sh = sh.filter(s => s.status === 'YUKLENIYOR' && (s.forkliftIds || []).includes(u.id));
  else if (u.role === 'sofor') sh = sh.filter(s => s.driverUserId === u.id);
  // Mühür numarası sahada fiziksel mühürden okunmalı: ofis dışındakilere gösterilmez
  // Kişisel ve ticari bilgiler (TCKN, VKN, ofis notu) yalnızca ofiste kalır (KVKK)
  if (u.role !== 'ofis') sh = sh.map(s => {
    const info = pubInfo(s.info || {}); if (!isDone(s)) delete info.seal2;
    // şoför teslim alacak kişiye ulaşabilmeli: kendi aracındaki siparişlerin iletişim bilgisi gösterilir
    // şoför teslimde mührü fiziksel olarak okumalı: araç mühürlüyken numara gösterilmez; olay geçmişinde numaralar maskelenir
    const hideSeal = !isDone(s) || (u.role === 'sofor' && ['TAKILI', 'KIRIK'].includes(s.sealState));
    const sealEvents = (s.sealEvents || []).map(e => ({ event: e.event, t: e.t, actor_name: e.actor_name, reason: e.reason, location: e.location }));
    // numara gizliyken takılan mühür kaydı, günlük metinleri ve ikinci mühür de maskelenir
    const nums = hideSeal ? sealNumbers(s) : [];
    if (!hideSeal) sealShown.add(s.id);
    if (hideSeal && info.seal2) info.seal2 = SEAL_MASK;
    return Object.assign({}, s, { seal: hideSeal ? null : s.seal, reseals: hideSeal ? undefined : s.reseals, sealEvents, sealIncident: undefined, info, orders: u.role === 'sofor' ? s.orders : s.orders.map(pubOrder),
      sealCheck: hideSeal && s.sealCheck ? Object.assign({}, s.sealCheck, { no: SEAL_MASK }) : s.sealCheck,
      log: nums.length ? s.log.map(l => Object.assign({}, l, { msg: maskSeals(l.msg, nums) })) : s.log });
  });
  if (u.role === 'mt') sh = [];
  // ADR uygunluğu ve kontrol listesi durumu (sunucuda hesaplanır; kişisel veri içermez)
  sh = sh.map(s => { const A = adrOf(s); return A ? Object.assign({}, s, { adrState: A }) : s; });
  const ids = new Set(sh.map(s => s.id));
  const pickups = u.role === 'ofis' ? db.pickups : u.role === 'mt' ? db.pickups.filter(p => mtCan(u, p)).map(mtPickup) : db.pickups.filter(p => ids.has(p.shipId));
  // ofis dışı rollerde, numarası gösterilmeyen sevkiyatın onay taleplerindeki mühür numaraları (eski / yeni) ve açıklamadaki numaralar maskelenir
  const apMask = a => { if (sealShown.has(a.shipId) || !a.payload || !(a.payload.oldSeal || a.payload.newSeal)) return a; const s = db.shipments.find(x => x.id === a.shipId), nums = s ? sealNumbers(s) : [a.payload.oldSeal, a.payload.newSeal].filter(Boolean);
    return Object.assign({}, a, { payload: Object.assign({}, a.payload, { oldSeal: a.payload.oldSeal && SEAL_MASK, newSeal: a.payload.newSeal && SEAL_MASK }), summary: a.summary && maskSeals(a.summary, nums), reason: a.reason && maskSeals(a.reason, nums) }); };
  const approvals = u.role === 'ofis' ? db.approvals.filter(a => facScopeOk(u, a.shipId)).slice(-400) : db.approvals.filter(a => a.requestedBy.id === u.id || ids.has(a.shipId)).slice(-100).map(apMask);
  const users = u.role === 'ofis' ? db.users.map(x => Object.assign(pubUser(x), { customers: x.customers, facilities: x.facilities, sessions: sessionCount(x.id) })) : db.users.map(pubUser);
  return { me: Object.assign(pubUser(u), mustChangePin(u) ? { mustChangePin: true } : {}, u.role === 'mt' ? { customers: u.customers || [] } : {}, u.role === 'ofis' ? { facilities: u.facilities || [] } : {}), products: db.products, users, shipments: sh, pickups, approvals, version, demo: DEMO,
    settings: { depot: db.settings.depot, route: db.settings.route, zones: ['ofis', 'yuklemeci', 'forklift'].includes(u.role) ? db.settings.zones : undefined, autoAssign: db.settings.autoAssign, label: db.settings.label, weighTolPct: db.settings.weighTolPct,
      road: process.env.YOYO_ROAD !== '0', geocode: process.env.YOYO_GEOCODE !== '0',
      facilities: db.settings.facilities, shifts: u.role === 'ofis' ? db.settings.shifts : undefined,
      // Google harita katmanı: Render'da GOOGLE_MAPS_KEY tanımlıysa (tarayıcı anahtarıdır; Google Cloud'da alan adıyla kısıtlayın)
      mapKey: ['ofis', 'sofor', 'mt'].includes(u.role) ? (process.env.GOOGLE_MAPS_KEY || '') : '' },
    gs1: u.role === 'ofis' ? { prefix: db.settings.gs1Prefix, ext: db.settings.gs1Ext, next: db.settings.ssccNext } : undefined };
}

/* ---------- ofis doğrulaması ---------- */
function validateNew(d, opt = {}) {
  const e = [], plan = !!opt.plan;
  if (!plan && !String(d.plate || '').trim()) e.push('Plaka girin.');
  if (!plan && !String(d.seal || '').trim()) e.push('Mühür numarası girin.');
  if (!VT[d.vtype]) e.push('Araç tipi geçersiz.');
  const ld = db.users.find(u => u.id === d.loaderId && u.role === 'yuklemeci' && u.active);
  if (!plan && !ld) e.push('Geçerli bir yüklemeci seçin.');
  if (d.facilityId != null && !(db.settings.facilities || []).some(f => f.id === d.facilityId)) e.push('Depo / tesis geçersiz.');
  if (!Array.isArray(d.orders) || !d.orders.length) e.push('En az bir sipariş girin.');
  else {
    const nos = d.orders.map(o => norm(o.no));
    if (nos.some(n => !n)) e.push('Her siparişin numarası olmalı.');
    if (new Set(nos).size !== nos.length) e.push('Sipariş numaraları tekrar ediyor.');
    const used = new Set(db.shipments.filter(s => s.status !== 'IPTAL').flatMap(s => s.orders.map(o => o.no)));
    nos.filter(n => used.has(n)).forEach(n => e.push(`${n} başka bir araca zaten atanmış.`));
    if (d.orders.some(o => !Array.isArray(o.lines) || !o.lines.length || o.lines.some(l => !(+l.qty >= 1 && +l.qty <= 500) || !db.products.some(p => p.id === l.pid)))) e.push('Ürün satırları ve adetler (1–500) geçerli olmalı.');
    else {
      const usedS = new Set(db.shipments.flatMap(s => s.units.map(u => u.sscc)).filter(Boolean)), seen = new Set();
      d.orders.forEach(o => o.lines.forEach(l => {
        if (l.ssccs == null) return;
        if (!Array.isArray(l.ssccs) || l.ssccs.length !== +l.qty) return e.push(`${norm(o.no)}: SSCC sayısı adetle aynı olmalı.`);
        l.ssccs.forEach(raw => {
          const c = scanKey(raw);
          if (!isSSCC(c)) e.push(`${norm(o.no)}: ${raw} geçerli bir SSCC değil (18 hane ve doğru kontrol hanesi olmalı).`);
          else if (seen.has(c)) e.push(`${c} SSCC numarası tekrar ediyor.`);
          else if (usedS.has(c)) e.push(`${c} SSCC numarası başka bir araçta kayıtlı.`);
          seen.add(c);
        });
      }));
    }
  }
  if (!plan && db.shipments.some(s => s.plate === norm(d.plate) && !isDone(s))) e.push('Bu plakanın tamamlanmamış bir görevi var.');
  if (!plan && usedSeals().has(norm(d.seal))) e.push('Bu mühür numarası daha önce kullanılmış.');
  if (d.sealType != null && !E.SEL.sealType[d.sealType]) e.push('Mühür tipi geçersiz.');
  if (d.forkliftIds != null && (!Array.isArray(d.forkliftIds) || d.forkliftIds.some(id => !db.users.some(u => u.id === id && u.role === 'forklift' && u.active)))) e.push('Geçerli forklift operatörleri seçin.');
  if (d.info != null && (typeof d.info !== 'object' || Array.isArray(d.info))) e.push('Araç bilgileri geçersiz.');
  else if (!plan) e.push(...infoErrors(E.cleanInfo(d.info), { plate: d.plate, seal: d.seal, adr: adrFull(d.orders, d.vtype) }));
  if (Array.isArray(d.orders) && d.orders.every(o => Array.isArray(o.lines))) e.push(...orderErrors(cleanOrders(d.orders)));
  return e;
}

/* ---------- ürün içe aktarma (Excel/CSV) ----------
   Satırlar istemcide okunur; burada doğrulanır. Hata varsa hiçbir satır uygulanmaz.
   Eşleştirme: önce stok kodu, yoksa ürün adı (büyük/küçük harf duyarsız). */
const nextProductId = () => 'P' + (Math.max(0, ...db.products.map(x => +x.id.slice(1) || 0)) + 1);
const nameKey = s => String(s || '').trim().toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ');
// Kısmi güncelleme: dosyada/formda bulunan alanlar uygulanır, olmayanlar korunur
function mergeProduct(base, src) {
  const c = E.cleanProduct(src), o = Object.assign({}, base);
  for (const f of E.PRODUCT_FIELDS) if (Object.prototype.hasOwnProperty.call(src, f.k)) { if (c[f.k] === undefined) delete o[f.k]; else o[f.k] = c[f.k]; }
  for (const f of E.PRODUCT_FIELDS) if (f.when && !f.when(o)) delete o[f.k];
  if (!o.adr) o.adr = ''; o.stack = !!o.stack;
  // kırılganlık seviyesi esas; eski "kırılgan" işareti ondan türetilir (yükleme planı bu işareti kullanır)
  if (o.fragility) o.fragile = E.FRAGILE_LEVELS.includes(o.fragility); else { o.fragile = !!o.fragile; o.fragility = o.fragile ? 'YUKSEK' : 'YOK'; }
  const v = E.volumeM3(o); if (v != null) o.volumeM3 = v; else delete o.volumeM3;
  return o;
}
function importProducts(rows) {
  const errors = [], plan = [], seenSku = new Set(), seenName = new Set(), seenG = new Set();
  rows.forEach((x, i) => {
    if (!x || typeof x !== 'object') return;
    const line = `Satır ${+x.row || i + 2}`;
    x = E.productFromApi(x);
    const sku = String(x.sku || '').trim().toUpperCase().slice(0, 64), name = String(x.name || '').trim().slice(0, 120);
    if (!name && !sku) return errors.push(`${line}: ürün adı boş.`);
    if (sku) { if (seenSku.has(sku)) return errors.push(`${line}: ${sku} stok kodu dosyada tekrar ediyor.`); seenSku.add(sku); }
    else { const k = nameKey(name); if (seenName.has(k)) return errors.push(`${line}: "${name}" dosyada tekrar ediyor (stok kodu ekleyin).`); seenName.add(k); }
    const ex = (sku && db.products.find(p => p.sku === sku)) || (!sku && db.products.find(p => nameKey(p.name) === nameKey(name))) || null;
    const src = E.productFromApi(x); delete src.row; if (!name) delete src.name;
    const d = mergeProduct(ex || { stack: true }, src);
    for (const g of [d.gtin, d.gtinCase].filter(Boolean)) { if (seenG.has(g)) errors.push(`${line}: ${g} barkodu dosyada tekrar ediyor.`); seenG.add(g); }
    const v = E.validateProduct(d, db.products.filter(p => p !== ex));
    if (v.errors.length) return errors.push(`${line} (${d.name || sku}): ${v.errors.join(' ')}`);
    plan.push({ ex, d });
  });
  if (errors.length) return { errors };
  let created = 0, updated = 0;
  for (const { ex, d } of plan) {
    if (ex) { for (const k of Object.keys(ex)) if (k !== 'id') delete ex[k]; Object.assign(ex, d, { id: ex.id }); updated++; }
    else { db.products.push(Object.assign({ id: nextProductId() }, d)); created++; }
  }
  return { errors, created, updated };
}

/* ---------- yük alım talepleri (V2) ----------
   Ofis alım talebini girer; sistem kapasitesi (her duraktan sonra), uyumluluğu ve rotaya etkisi en uygun aracı önerir.
   Varsayılan: öneriyi ofis onaylar (Dağıtım → Alım talepleri). Ayarlardan otomatik atama açılabilir. */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
function cleanPickup(b) {
  const t = (v, n) => String(v ?? '').trim().slice(0, n), e = [];
  const p = { customer: t(b.customer, 80), address: t(b.address, 160), city: t(b.city, 40), contactName: t(b.contactName, 60), contactPhone: t(b.contactPhone, 20),
    lat: num(b.lat), lng: num(b.lng), readyAt: t(b.readyAt, 5), until: t(b.until, 5), priority: E.SEL.priority[b.priority] ? b.priority : 'NORMAL',
    qty: Math.round(num(b.qty) || 0), l: num(b.l), w: num(b.w), h: num(b.h), kg: num(b.kg), stack: !!b.stack, adr: E.SEL.adr[b.adr] ? b.adr : '', food: !!b.food, cold: !!b.cold,
    note: t(b.note, 300), dest: b.dest === 'ADRES' ? 'ADRES' : 'DEPO', destName: t(b.destName, 80), destAddress: t(b.destAddress, 160), dlat: num(b.dlat), dlng: num(b.dlng), dUntil: t(b.dUntil, 5),
    serviceMin: num(b.serviceMin), kind: E.SEL.pkKind[b.kind] ? b.kind : 'PALET', mode: b.mode === 'KOMPLE' ? 'KOMPLE' : 'PARSIYEL', src: b.src === 'DEPO' ? 'DEPO' : 'ADRES' };
  // depodan çıkan yük: alım noktası depodur
  if (p.src === 'DEPO') { const dp = db.settings.depot || {}; if (E.hasLoc(dp)) { p.lat = dp.lat; p.lng = dp.lng; p.address = dp.name || 'Depo'; } else e.push('Depodan çıkış için önce depo konumu girilmeli (Dağıtım ve Alım › Depo ve rota ayarları).'); }
  if (!p.customer) e.push('Alım yapılacak firma / kişi adını girin.');
  if (!p.address && p.lat == null) e.push('Alım adresini ya da konumunu girin.');
  if ((p.lat == null) !== (p.lng == null) || (p.lat != null && !(Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180))) e.push('Alım konumu için geçerli enlem ve boylam girin.');
  if (!(p.qty >= 1 && p.qty <= 500)) e.push('Parça / palet sayısı 1–500 arası olmalı.');
  if (!(p.l > 0 && p.w > 0 && p.h > 0 && p.l <= 1400 && p.w <= 260 && p.h <= 300)) e.push('Ölçüleri (cm) girin: boy ≤ 1400, en ≤ 260, yükseklik ≤ 300.');
  if (!(p.kg > 0 && p.kg <= 30000)) e.push('Parça başına ağırlığı (kg) girin.');
  for (const k of ['readyAt', 'until', 'dUntil']) if (p[k] && !TIME.test(p[k])) e.push('Saatleri SS:DD biçiminde girin.');
  if (p.readyAt && p.until && p.until <= p.readyAt) e.push('Alım için son saat, hazır olma saatinden sonra olmalı.');
  if (p.dest === 'ADRES' && (p.dlat == null || p.dlng == null)) e.push('Varış adresine teslim için varışın enlem ve boylamını girin.');
  if (p.serviceMin != null && !(p.serviceMin >= 1 && p.serviceMin <= 600)) e.push('Yükleme süresi 1–600 dakika olmalı.');
  if (p.adr && p.food) e.push('Aynı yük hem gıda hem tehlikeli madde olamaz.');
  Object.keys(p).forEach(k => { if (p[k] === '' || p[k] === null) delete p[k]; });
  return { p, e };
}
// Yükleme başlamadan: rotadaki teslimat sırası yükleme planına aktarılır (ilk teslimat kapı tarafına). Plan kurulamazsa hata döner.
function applyStopSeq(s, ids) {
  const del = ids.filter(i => i.startsWith('O:')).map(i => i.slice(2));
  const next = s.orders.map(o => { const k = del.indexOf(o.no), c = Object.assign({}, o); if (k >= 0) c.stopSeq = k + 1; else delete c.stopSeq; return c; });
  const pl = planOf(s, next);
  if (pl.unplaced || pl.overweight) return 'Bu sırayla yükleme planı kurulamıyor: ' + pl.warnings.join(' ');
  s.orders = next; return null;
}
function assignPickup(p, s, who) {
  const f = E.pickupFit(p, s, db.products, db.pickups, db.settings);
  if (!f.ok) return f.why.join(' ');
  Object.assign(p, { status: 'ATANDI', shipId: s.id, assignedAt: Date.now() }); delete p.reason;
  p.log.push({ t: Date.now(), who, msg: `${s.plate} aracına atandı (rotada ${f.stopNo}. durak, +${fmt(f.addKm)} km).` });
  s.route = { seq: f.route.seq.map(x => x.id), at: Date.now(), by: who, km: Math.round(f.route.km) };
  if (['ATANDI', 'HAZIR'].includes(s.status)) applyStopSeq(s, s.route.seq);
  log(s, who, `ALIM EKLENDİ: ${p.no} · ${p.customer} · ${p.qty} parça (${f.stopNo}. durak, +${fmt(f.addKm)} km).${f.notes.length ? ' ' + f.notes.join(' ') : ''}`, f.notes.length ? 'warn' : 'info');
  return null;
}

/* ---------- dış servisler: yol ağı (OSRM) ve adres arama (Nominatim) ----------
   İkisi de OpenStreetMap verisiyle çalışan ücretsiz genel sunuculardır; kullanım kuralları gereği istekler
   seyrek (≥ 1,1 sn arayla), önbellekli ve tanımlı bir User-Agent ile gönderilir. OSRM'e yalnızca koordinat gider
   (müşteri adı / adres gitmez); Nominatim'e yalnızca ofisin aradığı adres metni gider. Kapatmak için
   YOYO_ROAD=0 / YOYO_GEOCODE=0. Adresler değiştirilebilir: OSRM_URL, NOMINATIM_URL. */
const OSRM_URL = (process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
const NOMINATIM_URL = (process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, '');
const UA = 'YOYO-depo-yonetimi/2.0 (+https://github.com/muslumdemiraytr-sys/yoyo)';
let extQ = Promise.resolve(), extLast = 0, roadDown = 0;
function getJSON(u, ms = 6000) {
  // sıraya alınır: iki dış istek arasında en az 1,1 sn
  const run = () => new Promise((resolve, reject) => {
    const wait = Math.max(0, extLast + 1100 - Date.now());
    setTimeout(() => {
      extLast = Date.now();
      const rq = https.get(u, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'tr' }, timeout: ms }, r => {
        let d = ''; r.setEncoding('utf8'); r.on('data', c => { d += c; if (d.length > 4e6) rq.destroy(new Error('yanıt çok büyük')); });
        r.on('end', () => { if (r.statusCode !== 200) return reject(new Error('HTTP ' + r.statusCode)); try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      });
      rq.on('timeout', () => rq.destroy(new Error('zaman aşımı'))); rq.on('error', reject);
    }, wait);
  });
  const p = extQ.then(run, run); extQ = p.catch(() => {}); return p;
}
const roadOn = () => process.env.YOYO_ROAD !== '0' && Date.now() > roadDown;
// Eksik nokta çiftleri için tek bir OSRM "table" isteği (en çok 80 nokta); hata olursa 2 dk kuş uçuşuna düşer
async function ensureRoad(pts) {
  const u = E.roadMissing(pts).slice(0, 80);
  if (u.length < 2 || !roadOn()) return false;
  try {
    const j = await getJSON(`${OSRM_URL}/table/v1/driving/${u.map(p => p.lng.toFixed(5) + ',' + p.lat.toFixed(5)).join(';')}?annotations=distance,duration`);
    if (j.code !== 'Ok') throw new Error(j.code || 'OSRM');
    E.roadPut(u, j.distances.map(r => r.map(v => v == null ? null : v / 1000)), j.durations.map(r => r.map(v => v == null ? null : v / 60)));
    return true;
  } catch (e) { roadDown = Date.now() + 120000; console.warn('Yol ağı verisi alınamadı (kuş uçuşu kullanılacak):', e.message); return false; }
}
// Aktif araçların, alımların ve deponun tüm noktaları
function routePts(extra) {
  const pts = [];
  if (E.hasLoc(db.settings.depot)) pts.push(db.settings.depot);
  db.shipments.filter(s => !E.isClosed(s) && s.status !== 'PLANLANDI').forEach(s => { if (E.hasLoc(s.pos)) pts.push(s.pos); s.orders.forEach(o => { if (!o.delivered && E.hasLoc(o)) pts.push(o); }); });
  db.pickups.filter(p => ['BEKLIYOR', 'ATANDI', 'ALINDI'].includes(p.status)).forEach(p => { if (E.hasLoc(p)) pts.push(p); if (p.dlat != null) pts.push({ lat: p.dlat, lng: p.dlng }); });
  (extra || []).forEach(p => { if (E.hasLoc(p)) pts.push(p); });
  return pts;
}
const geoCache = new Map();

/* ---------- saha işlemleri ---------- */
const ACTIONS = {
  scan: { roles: ['yuklemeci'], async fn(s, u, b, ctx) {
    if (s.status !== 'ATANDI') return warn('Bu araçta barkod doğrulama aşaması tamamlandı.');
    const code = scanKey(b.code); if (!code) return err('Barkod boş.');
    const un = unitBy(s, code);
    if (!un || un.removed) {
      const other = await misScan(s, u, code, 'hazırlık', ctx);
      s.errors++;
      const m = other ? `HATA: ${code} başka araca ait (${other.plate}): o sevkiyata rezerve. Bu araca yüklenmemeli!` : un ? `HATA: ${un.code} ofis tarafından araçtan çıkarıldı. Bu araca yüklenmemeli!` : `HATA: ${code} bu aracın siparişlerinde yok.`;
      log(s, u.name, m, 'err'); return err(m);
    }
    if (un.quarantine) { s.errors++; const m = `HATA: ${un.code} karantinada (${E.SEL.quarantine[un.quarantine.reason]}); ofis kararı olmadan okutulamaz.`; log(s, u.name, m, 'err'); return err(m); }
    if (un.issue) return warn(`${un.code} için bildirilen sorun ofis kararını bekliyor.`);
    if (un.scanned) return warn(`${un.code} zaten okutuldu.`);
    // hazırlık alanı: okutulan alan (ya da ofisin bu sevkiyat için seçtiği alan); ADR'li birim ADR'ye uygun olmayan alanda olamaz
    const zid = b.zone || (!un.zone && s.stagingId) || null;
    if (zid) { const ze = zoneErr(zoneBy(zid), un); if (ze) { s.errors++; log(s, u.name, 'HATA: ' + ze, 'err'); return err('HATA: ' + ze); } }
    // GS1-128 etiketindeki lot / SKT / seri, birimin sipariş satırıyla karşılaştırılır
    const g = E.parseGS1(b.code), pr = P(un.pid);
    if (g) {
      const bad = [];
      if (g.gtin && un.gtin && g.gtin !== un.gtin) bad.push(`GTIN ${g.gtin} ≠ ${un.gtin}`);
      if (g.lot && un.lot && g.lot !== un.lot) bad.push(`lot ${g.lot} ≠ ${un.lot}`);
      if (g.expiry && un.expiry && g.expiry !== un.expiry) bad.push(`SKT ${g.expiry} ≠ ${un.expiry}`);
      if (g.serial && db.shipments.some(x => x.units.some(y => y !== un && y.pid === un.pid && y.serial === g.serial))) bad.push(`seri no ${g.serial} başka bir birimde kayıtlı`);
      if (bad.length) { s.errors++; const m = `HATA: ${un.code} etiketi siparişle uyuşmuyor (${bad.join(', ')}).`; log(s, u.name, m, 'err'); return err(m); }
      if (g.lot && !un.lot) un.lot = g.lot; if (g.expiry && !un.expiry) un.expiry = g.expiry; if (g.serial) un.serial = g.serial;
    }
    if (pr.lotControl && !un.lot) log(s, u.name, `${un.code}: lot takipli ürün, etikette lot bilgisi okunmadı.`, 'warn');
    if (pr.serialControl && !un.serial) log(s, u.name, `${un.code}: seri takipli ürün, etikette seri no okunmadı.`, 'warn');
    un.scanned = Date.now(); un.scannedBy = { id: u.id, name: u.name }; if (ctx && ctx.clientTs) un.scannedClientT = ctx.clientTs;
    if (zid && un.zone !== zid) { un.zone = zid; un.stagedAt = Date.now(); un.stagedBy = { id: u.id, name: u.name }; }
    delete un.picking;
    s.times.prepStart = s.times.prepStart || Date.now();
    log(s, u.name, `Barkod doğrulandı: ${unitName(un)}`, 'ok');
    if (live(s).every(x => x.scanned)) {
      setStatus(s, 'HAZIR', u); s.times.prepDone = Date.now();
      log(s, u.name, 'Tüm ürünler hazırlık alanında doğrulandı.', 'ok');
      return ok('Tüm ürünler doğrulandı. “Yükler Burada” onayını verebilirsiniz.');
    }
    return ok(`✓ ${un.code} · ${P(un.pid).name}`);
  } },
  start: { roles: ['yuklemeci'], fn(s, u) {
    if (s.status !== 'HAZIR') return err('Tüm ürünler doğrulanmadan yükleme başlatılamaz.');
    if (openIssues(s).length) return err('Ofis kararı bekleyen sorun var. Karar verilmeden yükleme başlatılamaz.');
    const p = planOf(s);
    if (!p.valid) { const pe = planErrs(p); log(s, u.name, 'Yükleme planı doğrulanmadı: ' + pe.join(' '), 'err'); return err('Yükleme planı doğrulanmadı: ' + pe.join(' ')); }
    s.plan = p; setStatus(s, 'YUKLENIYOR', u); s.step = 0; s.times.loadStart = Date.now();
    log(s, u.name, `“Yükler Burada” onayı verildi. Yükleme planı: ${p.stats.stacks} istif, taban ${pct(p.stats.floor)}, hacim ${pct(p.stats.volume)}.`, 'ok');
    return ok('Yükleme planı aktif. Önce boş aracın fotoğrafını çekin.');
  } },
  place: { roles: ['forklift', 'yuklemeci'], async fn(s, u, b, ctx) {
    if (s.status !== 'YUKLENIYOR') return err('Araç yükleme aşamasında değil.');
    if (E.pendingPhoto(s)) return err('Önce istenen fotoğrafı ekleyin.');
    const cur = s.plan.seq[s.step]; if (!cur) return warn('Tüm yükler zaten yerleştirildi.');
    const cu = s.units.find(x => x.code === cur.code);
    if (cu && cu.issue) return err(`${cur.code} için bildirilen sorun ofis kararını bekliyor.`);
    const code = scanKey(b.code), un = unitBy(s, code);
    if (un && un.code === cur.code) {
      un.loaded = Date.now(); un.loadedBy = { id: u.id, name: u.name }; if (ctx && ctx.clientTs) un.loadedClientT = ctx.clientTs; s.step++;
      log(s, u.name, `Yerleştirildi: ${unitName(un)} → sıra ${cur.row}, ${cur.side}, kat ${cur.layer}`, 'ok');
      if (s.step >= s.plan.seq.length) log(s, u.name, 'Tüm yükler plana uygun yerleştirildi.', 'ok');
      return ok(`✓ ${un.code} yerleştirildi`);
    }
    // Aynı yükün tekrar okutulması (ör. çevrimdışı kuyruktan yeniden gönderim) hata sayılmaz
    if (un && un.loaded) return warn(`${un.code} zaten yüklendi.`);
    s.errors++;
    const other = !un ? await misScan(s, u, code, 'yükleme', ctx) : null;
    const m = other ? `HATA: ${code} başka sevkiyata rezerve (${other.plate}). Bu araca yüklenmemeli!` : !un ? `HATA: ${code} bu araca ait değil!` : `SIRA DIŞI: önce ${cur.code} yüklenmeli. Plan dışına çıkmak gerekiyorsa ofis onayı isteyin.`;
    log(s, u.name, m + ` (okutulan: ${code})`, 'err'); return err(m);
  } },
  photo: { roles: ['forklift', 'yuklemeci'], async fn(s, u, b, ctx) {
    if (s.status !== 'YUKLENIYOR') return err('Araç yükleme aşamasında değil.');
    const st = E.pendingPhoto(s);
    if (!st || st.id !== b.stage) return warn('Bu aşama için fotoğraf beklenmiyor.');
    const ph = await savePhoto(s, st.id, b.data, u, ctx);
    if (E.pendingPhoto(s) !== st) { const again = E.pendingPhoto(s); if (!again || again.id !== st.id) return warn('Bu fotoğraf başka bir cihazdan zaten eklendi.'); }
    s.photos.push({ id: s.id + '-' + st.id, stage: st.id, name: st.name, url: ph.url, sha256: ph.sha256, t: ph.t, clientT: ph.clientT, who: u.name, whoId: u.id });
    log(s, u.name, `Fotoğraf kanıtı eklendi: ${st.name}`, 'ok');
    return ok(`Fotoğraf kaydedildi: ${st.name}`);
  } },
  close: { roles: ['yuklemeci'], fn(s, u) {
    if (s.status !== 'YUKLENIYOR' || s.step < s.plan.seq.length) return err('Tüm yükler yerleştirilmeden görev kapatılamaz.');
    if (E.pendingPhoto(s)) return err('Son yükleme fotoğrafı eksik.');
    setStatus(s, 'YUKLENDI', u); s.times.loadDone = Date.now();
    log(s, u.name, 'Yükleme görevi kapatıldı, araç kantara yönlendirildi.', 'ok');
    return ok('Görev kapatıldı. Araç kantara gidiyor.');
  } },
  /* Kantar: dara, brüt, net; beklenen net (birim ağırlıkları) ile gerçekleşen net farkı; azami yüklü ağırlık, azami yük ve
     aks kontrolü; kaynak (elle / kantar cihazı). Tolerans dışı sapma ya da aşırı yük ofis onayına gider (görev ayrılığı). */
  weigh: { roles: ['yuklemeci'], async fn(s, u, b, ctx) {
    if (s.status !== 'YUKLENDI') return err('Araç kantar aşamasında değil.');
    if (s.weighPending) return warn('Kantar sonucu ofis onayı bekliyor.');
    const gross = +(b.gross ?? b.kg); if (!(gross > 0 && gross < 100000)) return err('Kantar brüt ağırlığını girin.');
    if (b.tare != null && b.tare !== '' && !(+b.tare > 0 && +b.tare < gross)) return err('Ölçülen dara sıfırdan büyük ve brütten küçük olmalı.');
    const source = b.source === 'integrated' ? 'integrated' : 'manual', ticketNo = String(b.ticketNo || '').trim().slice(0, 40), scaleId = String(b.scaleId || '').trim().slice(0, 40);
    if (source === 'integrated' && (!scaleId || !ticketNo)) return err('Kantar cihazından gelen sonuç için kantar kimliği ve fiş numarası zorunlu.');
    if (source === 'manual' && !b.photo) return err('Kantar fişinin fotoğrafı zorunlu.');
    const c = E.weighCalc(s, db.products, { gross, tare: b.tare, axles: b.axles }, db.settings.weighTolPct), note = String(b.note || '').trim().slice(0, 300);
    const why = [];
    if (c.overTol) why.push(`net sapma ${fmt(c.diffPct * 100)}% (tolerans ±${fmt(c.tolPct)}%)`);
    if (c.overGross) why.push(`brüt ${fmt(c.gross)} kg > azami yüklü ağırlık ${fmt(c.maxGross)} kg`);
    if (c.overPayload) why.push(`net yük ${fmt(c.net)} kg > azami yük ${fmt(c.maxPayload)} kg`);
    if (c.axleOver.length) why.push('aks sınırı aşılıyor');
    if (why.length && !note) return err(`Kantar sonucu sınır dışında: ${why.join(', ')}. Açıklama yazın; sonuç ofis onayına gönderilecek.`);
    const ph = b.photo ? await savePhoto(s, 'kantar', b.photo, u, ctx) : null;
    if (s.status !== 'YUKLENDI' || s.weighPending) return warn('Kantar sonucu başka bir cihazdan zaten kaydedildi.');
    const rec = Object.assign({}, c, { kg: c.gross, expected: c.expectedGross, diff: c.expectedGross ? (c.gross - c.expectedGross) / c.expectedGross : 0, source, ticketNo, scaleId: scaleId || undefined,
      url: ph && ph.url, sha256: ph && ph.sha256, note, t: Date.now(), clientT: ctx && ctx.clientTs, who: u.name, whoId: u.id });
    const sum = `Kantar: brüt ${fmt(c.gross)} kg, dara ${fmt(c.tare)} (${c.tareSource === 'TARTIM' ? 'tartıldı' : 'kart'}), net ${fmt(c.net)} kg · beklenen net ${fmt(c.expectedNet)} · sapma ${c.diffKg >= 0 ? '+' : ''}${fmt(c.diffKg)} kg (${fmt(c.diffPct * 100)}%)${ticketNo ? ' · fiş ' + ticketNo : ''}${note ? ' · Not: ' + note : ''}`;
    if (why.length) {
      const a = createApproval(s, u, 'KANTAR_SAPMA', { gross: c.gross, net: c.net, diffPct: c.diffPct, why }, note);
      s.weighPending = Object.assign(rec, { approvalId: a.id });
      log(s, u.name, sum + ' → ofis onayı bekleniyor.', 'warn');
      return warn(`Kantar sonucu sınır dışında (${why.join(', ')}). Ofis onayı (${a.no}) bekleniyor.`);
    }
    s.weigh = rec; setStatus(s, 'TARTILDI', u); s.times.weighed = Date.now();
    log(s, u.name, sum, 'ok');
    return ok('Kantar sonucu kaydedildi.');
  } },
  // Mühür: ofisin atadığı numara takılır, okutulur ve fotoğraflanır → olay geçmişine TAKILDI
  seal: { roles: ['yuklemeci'], async fn(s, u, b, ctx) {
    if (s.status !== 'TARTILDI') return err('Araç mühür aşamasında değil.');
    // ADR: zorunlu kontrol maddeleri tamamlanmadan ve uygunluk hatası varken araç "Sevke Hazır" olamaz
    const A = adrOf(s);
    if (A && !A.ready) {
      const m = 'ADR: araç sevke hazır yapılamaz. ' + A.errors.join(' ') + (A.missing.length ? ' Eksik kontrol maddeleri: ' + A.missing.join('; ') + '.' : '');
      log(s, u.name, m.trim(), 'err'); return err(m.trim());
    }
    const no = norm(b.no); if (!no) return err('Mühür numarasını okutun veya girin.');
    if (no !== s.seal) { s.errors++; log(s, u.name, `Hatalı mühür numarası girildi: ${no}`, 'err'); return err(`HATA: ${no} bu araca verilen mühür değil. Mühür hatalı ya da hasarlıysa “Mühür değişimi iste” ile ofis onayı isteyin.`); }
    if (!b.photo) return err('Mühür fotoğrafı zorunlu.');
    const ph = await savePhoto(s, 'muhur', b.photo, u, ctx);
    if (s.status !== 'TARTILDI') return warn('Mühür başka bir cihazdan zaten kaydedildi.');
    s.sealCheck = { no, type: s.sealType, url: ph.url, sha256: ph.sha256, t: Date.now(), who: u.name, whoId: u.id }; setStatus(s, 'SEVK', u); s.times.sealed = Date.now(); s.sealState = 'TAKILI';
    await sealEvent(s, ctx, 'TAKILDI', { no, photo: ph, at: 'depo' });
    if (A) s.adrCheck = Object.assign({}, s.adrCheck, { sealedWith: { mode: A.mode, points: A.points, items: A.items.map(i => ({ id: i.id, done: i.done })) } });
    log(s, u.name, `Mühür ${no} (${E.SEL.sealType[s.sealType] || s.sealType}) doğrulandı ve takıldı. Araç SEVKE HAZIR.`, 'ok');
    return ok(`✓ ${s.plate} sevke hazır.`);
  } },

  /* ---------- hazırlık alanı (staging) ---------- */
  // Toplama başladı: birim rafından / stoktan hazırlık alanına getiriliyor
  pick: { roles: ['yuklemeci', 'ofis'], async fn(s, u, b, ctx) {
    if (!['ATANDI', 'HAZIR'].includes(s.status)) return err('Toplama yalnızca yükleme başlamadan işaretlenir.');
    const code = scanKey(b.code), un = unitBy(s, code);
    if (!un || un.removed) { const o = await misScan(s, u, code, 'toplama', ctx); return err(o ? `HATA: ${code} başka sevkiyata rezerve (${o.plate}).` : `${code} bu sevkiyatta yok.`); }
    if (un.quarantine) return err(`${un.code} karantinada.`);
    if (un.scanned || un.zone) return warn(`${un.code} zaten hazırlık alanında.`);
    if (un.picking) return warn(`${un.code} zaten toplanıyor.`);
    un.picking = { t: Date.now(), by: u.name, byId: u.id };
    log(s, u.name, `Toplama başladı: ${unitName(un)}`, 'info');
    return ok(`${un.code} toplanıyor.`);
  } },
  // Birimi hazırlık alanına / rampaya al (kapasite ve ADR uygunluğu denetlenir)
  stage: { roles: ['yuklemeci', 'ofis'], async fn(s, u, b, ctx) {
    if (!['ATANDI', 'HAZIR'].includes(s.status)) return err('Birimler yalnızca yükleme başlamadan hazırlık alanına alınır.');
    const code = scanKey(b.code), un = unitBy(s, code);
    if (!un || un.removed) { const o = await misScan(s, u, code, 'hazırlık alanı', ctx); s.errors++; return err(o ? `HATA: ${code} başka sevkiyata rezerve (${o.plate}). Bu sevkiyatın alanına alınmamalı!` : `${code} bu sevkiyatta yok.`); }
    if (un.quarantine) return err(`${un.code} karantinada; ofis kararı olmadan alana alınamaz.`);
    const z = zoneBy(b.zone), ze = zoneErr(z, un); if (ze) return err(ze);
    if (un.zone === z.id) return warn(`${un.code} zaten ${z.name} alanında.`);
    const full = z.capacity > 0 && zoneCount(z.id) >= z.capacity, prev = zoneBy(un.zone);
    un.zone = z.id; un.stagedAt = Date.now(); un.stagedBy = { id: u.id, name: u.name }; delete un.picking;
    log(s, u.name, `Hazırlık alanı: ${unitName(un)} → ${z.name}${prev ? ' (önceki: ' + prev.name + ')' : ''}${full ? ' · alan kapasitesi aşıldı' : ''}`, full ? 'warn' : 'ok');
    return full ? warn(`${un.code} ${z.name} alanına alındı; alan kapasitesi (${z.capacity}) aşıldı.`) : ok(`${un.code} → ${z.name}`);
  } },
  // Yükleme öncesi hasar / iade karantinası: birim okutulamaz ve yüklenemez; ofis karar verir
  quarantine: { roles: ['yuklemeci', 'ofis'], async fn(s, u, b, ctx) {
    if (!['ATANDI', 'HAZIR'].includes(s.status)) return err('Karantina yalnızca yükleme başlamadan; yükleme sırasında “Sorun bildir” kullanın.');
    const un = unitBy(s, scanKey(b.code)); if (!un || un.removed) return err('Birim bu sevkiyatta bulunamadı.');
    if (un.quarantine) return warn(`${un.code} zaten karantinada.`);
    if (!E.SEL.quarantine[b.reason]) return err('Karantina nedenini seçin.');
    const note = String(b.note || '').trim().slice(0, 300); if (b.reason === 'DIGER' && !note) return err('Karantina nedenini açıklayın.');
    const ph = b.photo ? await savePhoto(s, 'karantina', b.photo, u, ctx) : null;
    if (un.quarantine) return warn(`${un.code} başka bir cihazdan karantinaya alındı.`);
    const qz = (db.settings.zones || []).find(z => z.active && z.kind === 'KARANTINA');
    un.quarantine = { reason: b.reason, note, t: Date.now(), by: u.name, byId: u.id, from: un.zone || null, url: ph ? ph.url : undefined, sha256: ph ? ph.sha256 : undefined };
    if (qz) un.zone = qz.id;
    if (un.scanned) { un.unscans = (un.unscans || []).concat([{ t: Date.now(), scannedAt: un.scanned, by: u.name, reason: 'karantina' }]); un.scanned = null; delete un.scannedBy; }
    delete un.picking;
    if (s.status === 'HAZIR') { setStatus(s, 'ATANDI', u); delete s.times.prepDone; }
    log(s, u.name, `KARANTİNA: ${unitName(un)} · ${E.SEL.quarantine[b.reason]}${note ? ' · ' + note : ''}. Ofis kararı bekleniyor.`, 'warn');
    return ok(`${un.code} karantinaya alındı; ofis kararı bekleniyor.`);
  } },
  release: { roles: ['ofis'], fn(s, u, b) {
    const un = s.units.find(x => x.code === b.code);
    if (!un || !un.quarantine || un.removed) return warn('Bu birim karantinada değil.');
    if (un.quarantine.byId === u.id) return err('Kendi karantinaya aldığınız birim için karar veremezsiniz (görev ayrılığı).');
    const note = String(b.note || '').trim().slice(0, 300), q = un.quarantine, why = E.SEL.quarantine[q.reason];
    if (b.decision === 'remove') {
      if (live(s).length <= 1) return err('Aracın son birimi çıkarılamaz. Görev gereksizse kaydı silin.');
      un.removed = { t: Date.now(), who: u.name, reason: 'Karantina: ' + why + (note ? ' · ' + note : '') };
      log(s, u.name, `KARAR: ${unitName(un)} karantinadan sevkiyattan çıkarıldı (${why})${note ? ' · ' + note : ''}`, 'warn');
    } else if (b.decision === 'return') {
      un.zone = q.from || null;
      log(s, u.name, `KARAR: ${unitName(un)} karantinadan serbest bırakıldı; yeniden okutulacak${note ? ' · ' + note : ''}`, 'ok');
    } else return err('Karar seçin.');
    un.quarantineLog = (un.quarantineLog || []).concat([Object.assign({}, q, { decision: b.decision, decidedBy: u.name, decidedAt: Date.now(), dnote: note })]);
    delete un.quarantine;
    if (s.status === 'ATANDI' && live(s).every(x => x.scanned)) { setStatus(s, 'HAZIR', u); s.times.prepDone = Date.now(); log(s, u.name, 'Tüm ürünler hazırlık alanında doğrulandı.', 'ok'); }
    return ok(b.decision === 'remove' ? `${un.code} sevkiyattan çıkarıldı.` : `${un.code} serbest bırakıldı.`);
  } },
  // Ofis: sevkiyatın rampası ve hazırlık alanı
  setStaging: { roles: ['ofis'], fn(s, u, b) {
    if (isDone(s)) return err('Sevk edilmiş araçta rampa / hazırlık alanı değiştirilemez.');
    const d = b.dock ? zoneBy(b.dock) : null, g = b.staging ? zoneBy(b.staging) : null;
    if (b.dock && (!d || !d.active || d.kind !== 'RAMPA')) return err('Geçerli bir rampa seçin.');
    if (b.staging && (!g || !g.active || g.kind !== 'HAZIRLIK')) return err('Geçerli bir hazırlık alanı seçin.');
    if (g && !g.adrAllowed && live(s).some(x => P(x.pid).adr)) return err(`Bu sevkiyatta ADR'li birim var; ${g.name} ADR'li yüke uygun değil.`);
    s.dockId = d ? d.id : null; s.stagingId = g ? g.id : null;
    log(s, u.name, `Rampa: ${d ? d.name : '—'} · hazırlık alanı: ${g ? g.name : '—'}`, 'info');
    return ok('Rampa ve hazırlık alanı kaydedildi.');
  } },

  /* ---------- ADR yükleme ve sevk öncesi kontrol listesi ---------- */
  adrCheck: { roles: ['yuklemeci', 'ofis'], fn(s, u, b) {
    if (isDone(s)) return err('Sevke hazır araçta ADR kontrol listesi değiştirilemez.');
    const A = adrOf(s); if (!A) return warn('Bu sevkiyatta tehlikeli madde yok.');
    const manual = new Set(A.items.filter(i => !i.auto).map(i => i.id)), set = b.items && typeof b.items === 'object' ? b.items : {};
    const keys = Object.keys(set).filter(k => manual.has(k)); if (!keys.length) return err('İşaretlenecek kontrol maddesi yok.');
    s.adrCheck = Object.assign({ items: {} }, s.adrCheck); s.adrCheck.items = Object.assign({}, s.adrCheck.items);
    keys.forEach(k => { if (set[k]) s.adrCheck.items[k] = s.adrCheck.items[k] || { t: Date.now(), by: u.name, byId: u.id }; else delete s.adrCheck.items[k]; });
    const after = adrOf(s);
    log(s, u.name, 'ADR kontrol listesi: ' + keys.map(k => (set[k] ? '✓ ' : '✗ ') + A.items.find(i => i.id === k).text.replace(/ \(.*$/, '')).join('; '), 'info');
    if (after.ready && !s.adrCheck.completedAt) { s.adrCheck.completedAt = Date.now(); s.adrCheck.completedBy = u.name; log(s, u.name, 'ADR kontrol listesi tamamlandı.', 'ok'); }
    if (!after.ready) { delete s.adrCheck.completedAt; delete s.adrCheck.completedBy; }
    return ok(after.ready ? 'ADR kontrol listesi tamam.' : `ADR kontrol listesi: ${after.doneCount}/${after.total}.`);
  } },

  /* ---------- onay talepleri (saha → ofis) ---------- */
  // Yanlış okutmayı geri alma: okutulan birim hazırlık listesinden düşer (ofis onayıyla)
  reqUnscan: { roles: ['yuklemeci'], fn(s, u, b) {
    if (!['ATANDI', 'HAZIR'].includes(s.status)) return err('Okutma yalnızca yükleme başlamadan geri alınabilir.');
    const un = unitBy(s, scanKey(b.code)); if (!un || un.removed) return err('Birim bu araçta bulunamadı.');
    if (!un.scanned) return warn(`${un.code} henüz okutulmamış.`);
    const reason = String(b.reason || '').trim(); if (!reason) return err('Gerekçe yazın.');
    if (pendingOf(s, 'GERI_OKUTMA', a => a.payload.code === un.code).length) return warn(`${un.code} için bekleyen talep var.`);
    const a = createApproval(s, u, 'GERI_OKUTMA', { code: un.code }, reason);
    return warn(`${un.code} için geri alma talebi (${a.no}) ofise gönderildi.`);
  } },
  // Plan dışına çıkma: sıradaki yük yerine başka bir birimi öne almak
  reqDeviation: { roles: ['yuklemeci', 'forklift'], fn(s, u, b) {
    if (s.status !== 'YUKLENIYOR' || !s.plan) return err('Araç yükleme aşamasında değil.');
    const un = unitBy(s, scanKey(b.code)); if (!un || un.removed) return err('Birim bu araçta bulunamadı.');
    if (un.loaded) return warn(`${un.code} zaten yüklendi.`);
    if ((s.plan.seq[s.step] || {}).code === un.code) return warn(`${un.code} zaten sıradaki yük.`);
    const reason = String(b.reason || '').trim(); if (!reason) return err('Plan dışına çıkma gerekçesini yazın.');
    if (pendingOf(s, 'PLAN_DISI').length) return warn('Bu araçta bekleyen bir plan dışı talep var.');
    const a = createApproval(s, u, 'PLAN_DISI', { code: un.code, current: (s.plan.seq[s.step] || {}).code }, reason);
    return warn(`Plan dışı yükleme talebi (${a.no}) ofise gönderildi.`);
  } },
  // Yükleme iptali (saha talebi): ofis onaylarsa yükleme geri alınır
  reqCancel: { roles: ['yuklemeci'], fn(s, u, b) {
    if (s.status !== 'YUKLENIYOR') return err('Yalnızca süren yükleme iptal edilebilir.');
    const reason = String(b.reason || '').trim(); if (!reason) return err('İptal gerekçesini yazın.');
    if (pendingOf(s, 'YUKLEME_IPTAL').length) return warn('Bekleyen iptal talebi var.');
    const a = createApproval(s, u, 'YUKLEME_IPTAL', {}, reason);
    return warn(`Yükleme iptal talebi (${a.no}) ofise gönderildi.`);
  } },
  // Fazla yük: hazırlık alanında bu araca ait olmayan birim bulundu
  reqExtra: { roles: ['yuklemeci'], async fn(s, u, b, ctx) {
    if (!['ATANDI', 'HAZIR', 'YUKLENIYOR'].includes(s.status)) return err('Bu aşamada fazla yük bildirilemez.');
    const code = scanKey(b.code); if (!code) return err('Fazla birimin barkodunu okutun ya da yazın.');
    if (unitBy(s, code) && !unitBy(s, code).removed) return err(`${code} bu aracın birimi; fazla yük değil.`);
    const reason = String(b.reason || '').trim(); if (!reason) return err('Açıklama yazın.');
    const ph = b.photo ? await savePhoto(s, 'fazla', b.photo, u, ctx) : null;
    const other = db.shipments.find(x => x !== s && unitBy(x, code));
    const a = createApproval(s, u, 'FAZLA_YUK', { code, otherPlate: other ? other.plate : null, photo: ph }, reason);
    return warn(`Fazla yük bildirimi (${a.no}) ofise gönderildi.`);
  } },
  // Mühür değişimi: mühür hasarlı / kırık / numara hatalı. Eski kayıt silinmez; olay geçmişine eklenir, değişim ofis onayıyla.
  reqSeal: { roles: ['yuklemeci', 'sofor'], async fn(s, u, b, ctx) {
    const okSt = u.role === 'yuklemeci' ? ['TARTILDI', 'SEVK'] : ['SEVK', 'YOLDA'];
    if (!okSt.includes(s.status)) return err('Bu aşamada mühür değişimi istenemez.');
    const ns = norm(b.newSeal), reason = String(b.reason || '').trim().slice(0, 300), event = ['KIRIK', 'UYUSMAZ'].includes(b.event) ? b.event : 'KIRIK';
    if (!ns) return err('Yeni mühür numarasını girin.');
    if (ns === s.seal || usedSeals(s).has(ns) || (s.sealEvents || []).some(e => e.seal_number === ns)) return err('Bu mühür numarası daha önce kullanılmış.');
    if (!reason) return err('Mühür değişiminin nedenini yazın.');
    if (!b.photo) return err('Eski (hasarlı) mührün ya da yeni mührün fotoğrafı zorunlu.');
    if (pendingOf(s, 'MUHUR_DEGISIM').length) return warn('Bekleyen mühür değişimi talebi var.');
    const ph = await savePhoto(s, 'muhur-degisim', b.photo, u, ctx), at = u.role === 'sofor' ? 'yol' : 'depo';
    const a = createApproval(s, u, 'MUHUR_DEGISIM', { oldSeal: s.seal, newSeal: ns, sealType: E.SEL.sealType[b.sealType] ? b.sealType : null, photo: ph, at, state: s.status === 'TARTILDI' ? 'ATANDI' : 'TAKILI' }, reason);
    if (s.sealState === 'TAKILI' || s.status === 'TARTILDI') await sealEvent(s, ctx, event, { no: s.seal, reason, photo: ph, at, approvalId: a.id });
    if (s.sealState === 'TAKILI') s.sealState = 'KIRIK';
    return warn(`Mühür değişimi talebi (${a.no}) ofise gönderildi. Onaylanınca yeni mühür ${ns} kayda geçer.`);
  } },

  /* ---------- istisnalar ---------- */
  // Saha: bir birim için sorun bildir (hasarlı / eksik). Birim ofis kararına kadar ilerleyemez.
  issue: { roles: ['yuklemeci', 'forklift'], async fn(s, u, b, ctx) {
    if (!['ATANDI', 'HAZIR', 'YUKLENIYOR'].includes(s.status)) return err('Bu aşamada sorun bildirilemez.');
    const un = unitBy(s, scanKey(b.code));
    if (!un || un.removed) return err('Birim bu araçta bulunamadı.');
    if (un.loaded) return err(`${un.code} zaten araca yüklendi.`);
    if (un.issue) return warn(`${un.code} için zaten açık bir sorun var.`);
    if (!ISSUE[b.type]) return err('Sorun türünü seçin.');
    const note = String(b.note || '').trim().slice(0, 300);
    if (b.type === 'diger' && !note) return err('“Diğer” için açıklama yazın.');
    const ph = b.photo ? await savePhoto(s, 'sorun', b.photo, u, ctx) : null;
    if (un.issue || un.removed) return warn('Bu birim için başka bir cihazdan işlem yapıldı.');
    const ap = createApproval(s, u, 'EKSIK_YUK', { code: un.code, type: b.type }, ISSUE[b.type] + (note ? ' · ' + note : ''));
    un.issue = { type: b.type, note, who: u.name, whoId: u.id, t: Date.now(), url: ph && ph.url, sha256: ph && ph.sha256, approvalId: ap.id };
    if (un.scanned && s.status !== 'YUKLENIYOR') un.scanned = null;
    if (s.status === 'HAZIR') setStatus(s, 'ATANDI', u);
    log(s, u.name, `SORUN: ${unitName(un)} · ${ISSUE[b.type]}${note ? ' · ' + note : ''}`, 'warn');
    return warn(`${un.code} için sorun bildirildi. Ofis kararı bekleniyor.`);
  } },
  // Ofis: soruna karar ver. remove = araçtan çıkar, ok = sorun giderildi (yenisi kondu / bulundu)
  resolve: { roles: ['ofis'], fn(s, u, b, ctx, viaApproval) {
    const un = s.units.find(x => x.code === b.code);
    if (!un || !un.issue || un.removed) return warn('Bu birim için açık sorun yok.');
    if (un.issue.whoId === u.id) return err('Kendi bildirdiğiniz sorunu onaylayamazsınız (görev ayrılığı).');
    const lap = !viaApproval && un.issue.approvalId && db.approvals.find(a => a.id === un.issue.approvalId && a.status === 'BEKLIYOR');
    const note = String(b.note || '').trim().slice(0, 300), iss = un.issue;
    if (b.decision === 'remove') {
      if (live(s).length <= 1) return err('Aracın son birimi çıkarılamaz. Görev gereksizse kaydı silin.');
      un.removed = { t: Date.now(), who: u.name, reason: ISSUE[iss.type] + (note ? ' · ' + note : '') };
      if (s.plan) { const i = s.plan.seq.findIndex(x => x.code === un.code); if (i >= s.step) s.plan.seq.splice(i, 1); }
      log(s, u.name, `KARAR: ${unitName(un)} araçtan çıkarıldı (${ISSUE[iss.type]})${note ? ' · ' + note : ''}`, 'warn');
    } else if (b.decision === 'ok') {
      if (s.status !== 'YUKLENIYOR') un.scanned = null;
      log(s, u.name, `KARAR: ${unitName(un)} sorun giderildi, devam${note ? ' · ' + note : ''}${s.status !== 'YUKLENIYOR' ? ' (yeniden okutulacak)' : ''}`, 'ok');
    } else return err('Karar seçin.');
    un.issueClosed = (un.issueClosed || []).concat([Object.assign({}, iss, { decision: b.decision, by: u.name, at: Date.now(), dnote: note })]);
    if (lap) closeApproval(lap, u, b.decision === 'remove' ? 'ONAYLANDI' : 'REDDEDILDI', note);
    delete un.issue;
    if (s.status === 'ATANDI' && live(s).every(x => x.scanned)) { setStatus(s, 'HAZIR', u); s.times.prepDone = Date.now(); log(s, u.name, 'Tüm ürünler hazırlık alanında doğrulandı.', 'ok'); }
    if (s.status === 'YUKLENIYOR' && s.step >= s.plan.seq.length) log(s, u.name, 'Tüm yükler plana uygun yerleştirildi.', 'ok');
    return ok(b.decision === 'remove' ? `${un.code} araçtan çıkarıldı.` : `${un.code} için devam kararı verildi.`);
  } },
  // Ofis: yükleme başlamadan araç bilgilerini düzenle
  edit: { roles: ['ofis'], async fn(s, u, b, ctx) {
    if (!['ATANDI', 'HAZIR'].includes(s.status)) return err('Yükleme başladıktan sonra araç bilgileri değiştirilemez. Önce yüklemeyi geri alın.');
    const plate = norm(b.plate), seal = norm(b.seal), vtype = b.vtype, tare = +b.tare || (VT[vtype] && VT[vtype].tare);
    const ld = db.users.find(x => x.id === b.loaderId && x.role === 'yuklemeci' && x.active);
    const e = [];
    if (!plate) e.push('Plaka girin.'); if (!seal) e.push('Mühür numarası girin.'); if (!VT[vtype]) e.push('Araç tipi geçersiz.'); if (!ld) e.push('Geçerli bir yüklemeci seçin.');
    if (db.shipments.some(x => x !== s && x.plate === plate && !isDone(x))) e.push('Bu plakanın tamamlanmamış başka bir görevi var.');
    if (usedSeals(s).has(seal)) e.push('Bu mühür numarası başka bir araçta kullanılmış.');
    const info = b.info === undefined ? (s.info || {}) : E.cleanInfo(b.info);
    // Plaka biçimi yalnızca plaka değiştiyse denetlenir (eski kayıtlar bozulmasın)
    if (b.info !== undefined || plate !== s.plate) e.push(...infoErrors(info, { plate: plate !== s.plate ? plate : '', seal, adr: adrFull(s.orders, vtype) }, s));
    const oInfo = {};
    if (b.orderInfo && typeof b.orderInfo === 'object') for (const o of s.orders) {
      const x = b.orderInfo[o.no]; if (!x || typeof x !== 'object') continue;
      oInfo[o.no] = { info: E.cleanOrderInfo(x), lines: o.lines.map((l, i) => Array.isArray(x.lines) ? E.cleanLineInfo(x.lines[i]) : E.cleanLineInfo(l)) };
    }
    // düzenleme sonrası siparişler: kurallar ve plan bunlarla denetlenir
    const nextOrders = s.orders.map(o => { const x = oInfo[o.no]; if (!x) return o;
      return Object.assign({}, x.info, { no: o.no, customer: o.customer, lines: o.lines.map((l, i) => Object.assign({ pid: l.pid, qty: l.qty }, x.lines[i])) }); });
    if (Object.keys(oInfo).length) e.push(...orderErrors(nextOrders));
    if (!e.length) { const p = planOf(s, nextOrders, vtype, info, tare); if (!p.valid) e.push(...planErrs(p)); }
    if (e.length) return err(e.join(' '));
    const ch = [];
    if (plate !== s.plate) ch.push(`plaka ${s.plate} → ${plate}`);
    if (vtype !== s.vtype) ch.push(`araç ${VT[s.vtype].name} → ${VT[vtype].name}`);
    if (ld.id !== s.loaderId) ch.push(`yüklemeci ${s.loader} → ${ld.name}`);
    if (seal !== s.seal) ch.push('mühür numarası değişti');
    if (tare !== s.tare) ch.push(`dara ${fmt(s.tare)} → ${fmt(tare)} kg`);
    const old = s.info || {}, lbl = Object.fromEntries(E.INFO_FIELDS.map(f => [f.k, f.l.replace(/ \(.*\)$/, '')]));
    const ik = [...new Set([...Object.keys(old), ...Object.keys(info)])].filter(k => JSON.stringify(old[k]) !== JSON.stringify(info[k]));
    if (ik.length) ch.push('bilgiler: ' + ik.map(k => lbl[k] || k).join(', '));
    const sig = o => JSON.stringify([E.ORDER_FIELDS.map(f => o[f.k] ?? null), o.lines.map(l => E.LINE_FIELDS.map(f => l[f.k] ?? null))]);
    const ok2 = s.orders.filter((o, i) => sig(o) !== sig(nextOrders[i])).map(o => o.no);
    if (ok2.length) ch.push('sipariş bilgileri: ' + ok2.join(', '));
    const sealType = E.SEL.sealType[b.sealType] ? b.sealType : s.sealType;
    if (sealType !== s.sealType) ch.push(`mühür tipi ${E.SEL.sealType[s.sealType] || s.sealType || '—'} → ${E.SEL.sealType[sealType]}`);
    if (!ch.length) return warn('Değişiklik yok.');
    const prevSeal = s.seal;
    Object.assign(s, { plate, vtype, loaderId: ld.id, loader: ld.name, seal, tare, info, sealType });
    if (seal !== prevSeal) await sealEvent(s, ctx, 'DEGISTI', { no: seal, prev: prevSeal, reason: String(b.reason || 'Ofis düzenlemesi (yükleme öncesi)').slice(0, 300), approvedBy: u.name, at: 'ofis' });
    s.orders = nextOrders;
    log(s, u.name, `Araç bilgileri düzenlendi: ${ch.join(', ')}.`, 'warn');
    return ok('Araç bilgileri güncellendi.');
  } },
  // Ofis: bir siparişi araçtan tamamen çıkar (yükleme başlamadan)
  dropOrder: { roles: ['ofis'], fn(s, u, b) {
    if (!['ATANDI', 'HAZIR'].includes(s.status)) return err('Yükleme başladıktan sonra sipariş çıkarılamaz.');
    const no = norm(b.no);
    if (!s.orders.some(o => o.no === no)) return err('Sipariş bu araçta değil.');
    if (s.orders.length <= 1) return err('Aracın tek siparişi çıkarılamaz. Görev gereksizse kaydı silin.');
    const n = s.units.filter(x => x.order === no).length;
    s.orders = s.orders.filter(o => o.no !== no); s.units = s.units.filter(x => x.order !== no);
    log(s, u.name, `Sipariş araçtan çıkarıldı: ${no} (${n} birim).`, 'warn');
    if (s.status === 'ATANDI' && live(s).every(x => x.scanned) && s.units.some(x => x.scanned)) { setStatus(s, 'HAZIR', u); s.times.prepDone = Date.now(); }
    return ok(`${no} araçtan çıkarıldı.`);
  } },
  // Ofis: yüklemeyi geri al (araç değişikliği vb.). Fotoğraflar silinmez, geçersiz olarak arşivlenir.
  reset: { roles: ['ofis'], fn(s, u, b) {
    if (s.status !== 'YUKLENIYOR') return err('Yalnızca yüklemesi süren araçta geri alma yapılabilir.');
    const reason = String(b.reason || '').trim().slice(0, 300);
    if (!reason) return err('Geri alma gerekçesini yazın.');
    const t = Date.now(), n = s.units.filter(x => x.loaded).length;
    s.photosVoid = (s.photosVoid || []).concat(s.photos.map(p => Object.assign({}, p, { voidAt: t, voidReason: reason })));
    s.photos = []; s.units.forEach(x => { x.loaded = null; }); s.plan = null; s.step = 0; delete s.times.loadStart;
    setStatus(s, 'HAZIR', u);
    log(s, u.name, `YÜKLEME GERİ ALINDI: ${reason} (${n} yerleştirilmiş birim boşaltılacak; fotoğraflar arşivlendi).`, 'err');
    return ok('Yükleme geri alındı. Araç bilgilerini düzenleyip yüklemeyi yeniden başlatabilirsiniz.');
  } },

  /* ---------- dağıtım (V2) ---------- */
  // Ofis: araca şoför ata (şoför kendi ekranında rotayı görür)
  setDriver: { roles: ['ofis'], fn(s, u, b) {
    if (E.isClosed(s)) return err('Kapanmış sevkiyata şoför atanamaz.');
    const d = b.driverUserId ? db.users.find(x => x.id === b.driverUserId && x.role === 'sofor' && x.active) : null;
    if (b.driverUserId && !d) return err('Geçerli bir şoför seçin.');
    if ((s.driverUserId || null) === (d ? d.id : null)) return warn('Değişiklik yok.');
    s.driverUserId = d ? d.id : null; s.driver = d ? d.name : null;
    log(s, u.name, d ? `Şoför atandı: ${d.name}.` : 'Şoför ataması kaldırıldı.', 'info');
    return ok(d ? `${d.name} şoför olarak atandı.` : 'Şoför ataması kaldırıldı.');
  } },
  // Ofis: sevkiyata forklift operatörü ata (forklift yalnızca atandığı araçları görür)
  setForklift: { roles: ['ofis'], fn(s, u, b) {
    if (isDone(s)) return err('Yüklemesi bitmiş araca forklift atanamaz.');
    const ids = [...new Set(Array.isArray(b.ids) ? b.ids.map(String) : [])];
    const bad = ids.filter(id => !db.users.some(x => x.id === id && x.role === 'forklift' && x.active));
    if (bad.length) return err('Geçerli forklift operatörleri seçin.');
    const prev = s.forkliftIds || [];
    if (prev.length === ids.length && prev.every(x => ids.includes(x))) return warn('Değişiklik yok.');
    s.forkliftIds = ids;
    const names = ids.map(id => db.users.find(x => x.id === id).name);
    log(s, u.name, names.length ? `Forklift operatörü atandı: ${names.join(', ')}.` : 'Forklift ataması kaldırıldı.', 'info');
    return ok(names.length ? `Forklift: ${names.join(', ')}.` : 'Forklift ataması kaldırıldı.');
  } },
  // Ofis: rota sırasını kaydet. Yükleme başlamadıysa teslim sırası yükleme planına da aktarılır (ilk durak kapıya).
  route: { roles: ['ofis'], fn(s, u, b) {
    const ids = Array.isArray(b.seq) ? b.seq.map(String).slice(0, 200) : null;
    if (!ids || !ids.length) return err('Rota boş.');
    const valid = new Set([...s.orders.filter(o => !o.delivered).map(o => 'O:' + o.no), ...db.pickups.filter(p => p.shipId === s.id).flatMap(p => ['P:' + p.id, 'X:' + p.id])]);
    if (ids.some(i => !valid.has(i)) || new Set(ids).size !== ids.length) return err('Rota bu aracın duraklarıyla eşleşmiyor. Sayfayı yenileyip tekrar deneyin.');
    const pre = ['ATANDI', 'HAZIR'].includes(s.status);
    if (pre) { const e = applyStopSeq(s, ids); if (e) return err(e); }
    s.route = { seq: ids, at: Date.now(), by: u.name, km: +b.km || null };
    log(s, u.name, `Rota kaydedildi (${ids.length} durak${b.km ? ', ~' + fmt(b.km) + ' km' : ''})${pre ? '; teslim sırası yükleme planına aktarıldı' : '; şoföre bildirildi'}.`, 'info');
    return ok(pre ? 'Rota kaydedildi; teslim sırası yükleme planına aktarıldı.' : 'Rota güncellendi; şoför ekranına bildirildi.');
  } },
  // Araç depodan çıktı (ofis ya da şoför)
  depart: { roles: ['ofis', 'sofor'], fn(s, u) {
    if (s.status !== 'SEVK') return err('Yalnızca sevke hazır araç yola çıkabilir.');
    setStatus(s, 'YOLDA', u); s.times.departed = Date.now(); s.pos = hasLoc(db.settings.depot) ? { lat: db.settings.depot.lat, lng: db.settings.depot.lng } : null;
    log(s, u.name, 'Araç depodan çıktı, dağıtımda.', 'ok');
    return ok(`${s.plate} dağıtımda.`);
  } },
  /* Teslim anında mühür kontrolü: araç mühürlüyken ilk durakta (teslim / alım / bırakma) mühür numarası okunur,
     sağlam olup olmadığı işaretlenir ve fotoğraflanır. Sonra mühür açılır. Uyuşmazlık / kırık mühür ofise bildirilir. */
  sealVerify: { roles: ['ofis', 'sofor'], async fn(s, u, b, ctx) {
    if (!E.onRoad(s)) return err('Araç dağıtımda değil.');
    if (s.sealState !== 'TAKILI' && s.sealState !== 'KIRIK') return warn('Araç şu an mühürlü değil; kontrol gerekmiyor.');
    const no = norm(b.no), intact = b.intact === true || b.intact === 'true', note = String(b.note || '').trim().slice(0, 300);
    if (!no) return err('Mühür üzerindeki numarayı okutun ya da yazın.');
    if (!b.photo) return err('Mührün fotoğrafını çekin.');
    const match = no === s.seal;
    if ((!match || !intact) && !note) return err(match ? 'Mühür sağlam değil: durumu açıklayın.' : `Okunan numara (${no}) araca kayıtlı mühürle uyuşmuyor: durumu açıklayın.`);
    const ph = await savePhoto(s, 'muhur-teslim', b.photo, u, ctx);
    if (s.sealState !== 'TAKILI' && s.sealState !== 'KIRIK') return warn('Mühür kontrolü başka bir cihazdan zaten yapıldı.');
    const stop = String(b.stop || '').slice(0, 40) || null;
    if (match && intact && s.sealState === 'TAKILI') {
      await sealEvent(s, ctx, 'DOGRULANDI', { no, photo: ph, at: stop ? 'teslim:' + stop : 'teslim', reason: note || null });
      log(s, u.name, `Mühür ${no} teslimde sağlam ve doğru; açıldı.`, 'ok');
    } else {
      const ev = !match ? 'UYUSMAZ' : 'KIRIK';
      await sealEvent(s, ctx, ev, { no, prev: s.seal, photo: ph, at: stop ? 'teslim:' + stop : 'teslim', reason: note });
      s.errors++; s.sealIncident = { event: ev, read: no, expected: s.seal, t: Date.now(), who: u.name, note, url: ph.url };
      log(s, u.name, `MÜHÜR SORUNU: ${E.SEAL_EVENT[ev]} · okunan ${no}, kayıtlı ${s.seal}${note ? ' · ' + note : ''}`, 'err');
    }
    await sealEvent(s, ctx, 'ACILDI', { no: s.seal, at: stop ? 'teslim:' + stop : 'teslim' });
    s.sealState = 'ACIK';
    enterDelivery(s, u);
    return match && intact ? ok('Mühür doğrulandı; teslimata geçebilirsiniz.') : warn('Mühür sorunu ofise bildirildi; teslimata devam edebilirsiniz.');
  } },
  /* Şoför / ofis: teslim kanıtı (POD) — sipariş satırı ve SSCC bazında.
     Girdi: lines [{line, delivered, damaged, short, refused, over, photos[]}] ya da units [{code|sscc, result}], fail (hiç teslim edilemedi),
     receiverName / receiverTitle, signature (imza görüntüsü) ya da eApproval {method, ref}, reasonCode, note, gps {lat,lng,acc}, docs[] (irsaliye fotoğrafları).
     Kısmi teslimat siparişi "Teslim Edildi" yapmaz; teslim edilemeyen / eksik / hasarlı birimler için takip talebi otomatik açılır. */
  deliver: { roles: ['ofis', 'sofor'], async fn(s, u, b, ctx) {
    if (!E.onRoad(s)) return err('Araç dağıtımda değil.');
    if (E.sealClosed(s)) return err('Araç mühürlü: önce mühür kontrolünü yapın (numara, sağlamlık, fotoğraf).');
    const o = s.orders.find(x => x.no === norm(b.no)); if (!o) return err('Sipariş bu araçta değil.');
    if (o.delivered) return warn(`${o.no} için teslim kaydı zaten var.`);
    const us = live(s).filter(x => x.order === o.no);
    // geriye uyumluluk: yalnızca "full" ile tüm satırlar eksiksiz teslim (alıcı ve imza yine zorunlu)
    let lines = Array.isArray(b.lines) ? b.lines.slice(0, 200) : null;
    if (!lines && !b.fail && !Array.isArray(b.units) && b.full === true) lines = o.lines.map((l, i) => ({ line: i, delivered: us.filter(x => x.line === i).length }));
    const dmgPh = new Map((lines || []).map(l => [+l.line, (Array.isArray(l.photos) ? l.photos : []).filter(Boolean).slice(0, 4)]));
    const gps = b.gps && Number.isFinite(+b.gps.lat) && Number.isFinite(+b.gps.lng) && Math.abs(+b.gps.lat) <= 90 && Math.abs(+b.gps.lng) <= 180
      ? { lat: +(+b.gps.lat).toFixed(6), lng: +(+b.gps.lng).toFixed(6), acc: Number.isFinite(+b.gps.acc) ? Math.round(+b.gps.acc) : null } : null;
    const eApproval = b.eApproval && E.E_APPROVAL[b.eApproval.method] && String(b.eApproval.ref || '').trim() ? { method: b.eApproval.method, ref: String(b.eApproval.ref).trim().slice(0, 60) } : null;
    const x = { fail: !!b.fail, units: Array.isArray(b.units) ? b.units.slice(0, 2000).map(r => ({ code: scanKey(r && (r.code || r.sscc)), result: r && r.result })) : null,
      lines: lines && lines.map(l => Object.assign({}, l, { damagePhotos: (dmgPh.get(+l.line) || []).length })),
      receiverName: String(b.receiverName || '').trim().slice(0, 60), receiverTitle: String(b.receiverTitle || '').trim().slice(0, 60),
      signature: !!b.signature, eApproval, reasonCode: b.reasonCode || null, note: String(b.note || '').trim().slice(0, 300), gps };
    // SSCC modunda hasar fotoğrafları satır numarasıyla gelir
    if (x.units && Array.isArray(b.lines)) x.lines = b.lines.map(l => ({ line: +l.line, over: l.over, damagePhotos: (dmgPh.get(+l.line) || []).length }));
    const r = E.podEvaluate(o, us, x);
    if (r.errors.length) return err(r.errors.join(' '));
    // fotoğraflar önce doğrulanır (hepsi geçerliyse yazılır)
    const sig = b.signature ? parsePhoto(b.signature) : null;
    const docs = (Array.isArray(b.docs) ? b.docs : []).filter(Boolean).slice(0, 4).map(parsePhoto);
    const dmg = [...dmgPh].map(([i, a]) => [i, a.map(parsePhoto)]);
    const put = (tag, ph) => putEvidence(s.id, tag, ph, u, ctx).then(z => ({ url: z.url, sha256: z.sha256, t: z.t }));
    const sigRec = sig ? await put('imza-' + o.no, sig) : null;
    const docRec = []; for (const d of docs) docRec.push(await put('irsaliye-' + o.no, d));
    const dmgRec = new Map(); for (const [i, a] of dmg) { const out = []; for (const d of a) out.push(await put('hasar-' + o.no, d)); dmgRec.set(i, out); }
    if (o.delivered) return warn(`${o.no} için teslim kaydı başka bir cihazdan girildi.`);
    if (!E.onRoad(s)) return warn('Araç artık dağıtımda değil.');
    enterDelivery(s, u);
    const t = Date.now();
    o.pod = { outcome: r.outcome, reason: r.reason, note: x.note || null, t, clientT: ctx && ctx.clientTs || null, who: u.name, whoId: u.id,
      receiver: r.totals.delivered + r.totals.damaged ? { name: x.receiverName, title: x.receiverTitle || null } : null,
      signature: sigRec, eApproval, gps, gpsMissing: !gps || undefined, docs: docRec,
      lines: r.lines.map(l => Object.assign({}, l, { photos: dmgRec.get(l.line) || [], damagePhotos: undefined })), totals: r.totals, units: r.units, mode: x.units ? 'SSCC' : x.fail ? 'RED' : 'SATIR' };
    us.forEach(z => { if (r.units[z.code]) z.pod = { result: r.units[z.code], t }; });
    o.delivered = { t, who: u.name, note: x.note, outcome: r.outcome };
    if (gps) s.pos = { lat: gps.lat, lng: gps.lng }; else if (hasLoc(o)) s.pos = { lat: o.lat, lng: o.lng };
    const T = r.totals, who = o.shipToName || o.customer;
    const sum = [T.delivered && `${T.delivered} teslim`, T.damaged && `${T.damaged} hasarlı`, T.short && `${T.short} eksik`, T.refused && `${T.refused} red`, T.over && `${T.over} fazla`].filter(Boolean).join(', ');
    log(s, u.name, `POD ${E.POD_OUTCOME[r.outcome].toLocaleUpperCase('tr-TR')}: ${o.no} · ${who} · ${sum}${r.reason ? ' · ' + E.POD_REASON[r.reason] : ''}${o.pod.receiver ? ' · teslim alan ' + o.pod.receiver.name : ''}${x.note ? ' · ' + x.note : ''}`, r.outcome === 'TESLIM' ? 'ok' : 'warn');
    const fol = r.follow.map(f => addFollow(s, o, f, u, r.reason, x.note));
    INT.emit('pod.completed', s, { order: o });
    if (r.outcome !== 'TESLIM') INT.emit('pod.exception', s, { order: o });
    const fin = finishTrip(s, u);
    const left = s.orders.filter(z => !z.delivered).length;
    const tail = fin ? ` Sefer sonucu: ${E.PHASE_NAME[fin]}.` : left ? ` Kalan ${left} teslimat.` : '';
    const fu = fol.length ? ` Takip talebi: ${fol.map(f => f.no).join(', ')}.` : '';
    if (r.outcome === 'TESLIM') return ok(`${o.no} teslim edildi.${tail}`);
    return warn(`${o.no}: ${E.POD_OUTCOME[r.outcome]} (${sum}).${fu}${tail}${r.warnings.length ? ' ' + r.warnings.join(' ') : ''}`);
  } },
  // Şoför / ofis: alım noktasında yük araca alındı. Mühürlü araçta yeni mühür numarası zorunlu.
  pickup: { roles: ['ofis', 'sofor'], async fn(s, u, b, ctx) {
    const p = db.pickups.find(x => x.id === b.pid && x.shipId === s.id);
    if (!p || p.status !== 'ATANDI') return err('Bu araca atanmış bekleyen alım yok.');
    if (!E.onRoad(s)) return err('Araç dağıtımda değil.');
    if (E.sealClosed(s)) return err('Araç mühürlü: önce mühür kontrolünü yapın (numara, sağlamlık, fotoğraf).');
    // sevk edilen araç her zaman mühürlüdür
    const ns = norm(b.newSeal), note = String(b.note || '').trim().slice(0, 300);
    if (!ns) return err('Araç mühürlü: alımdan sonra takılan yeni mühür numarasını girin.');
    if (ns && (usedSeals().has(ns) || (s.reseals || []).some(r => r.no === ns) || (s.sealEvents || []).some(e => e.seal_number === ns))) return err('Bu mühür numarası daha önce kullanılmış.');
    enterDelivery(s, u);
    const old = (s.reseals && s.reseals.length) ? s.reseals[s.reseals.length - 1].no : s.seal;
    if (ns) {
      s.reseals = (s.reseals || []).concat([{ old, no: ns, t: Date.now(), who: u.name, at: p.no }]);
      // alım noktasında yeniden mühürleme sahada yapılır; değişim ofisin sonradan onayına düşer (görev ayrılığı)
      const a = u.role === 'ofis' ? null : createApproval(s, u, 'MUHUR_DEGISIM', { oldSeal: old, newSeal: ns, post: true, at: 'alim:' + p.no }, `Alım sonrası yeniden mühürleme (${p.no})`);
      s.seal = ns; s.sealState = 'TAKILI';
      await sealEvent(s, ctx, 'DEGISTI', { no: ns, prev: old, reason: `Alım sonrası yeniden mühürleme (${p.no})`, at: 'alim:' + p.no, approvalId: a ? a.id : null, approvedBy: a ? null : u.name });
    }
    p.status = 'ALINDI'; p.pickedAt = Date.now(); p.log.push({ t: Date.now(), who: u.name, msg: `Alındı (${s.plate})${ns ? ' · yeni mühür ' + ns : ''}${note ? ' · ' + note : ''}` });
    if (hasLoc(p)) s.pos = { lat: p.lat, lng: p.lng };
    log(s, u.name, `ALIM: ${p.no} · ${p.customer} · ${p.qty} parça, ${fmt(E.pickupLoad(p, VT[s.vtype]).kg)} kg${ns ? ` · mühür ${old} → ${ns}` : ''}${note ? ' · ' + note : ''}`, 'ok');
    return ok(`${p.no} araca alındı.${ns ? ' Yeni mühür ' + ns + ' kaydedildi.' : ''}`);
  } },
  // Şoför / ofis: alınan yük varış adresine (ya da depoya) bırakıldı
  drop: { roles: ['ofis', 'sofor'], fn(s, u, b) {
    const p = db.pickups.find(x => x.id === b.pid && x.shipId === s.id);
    if (!p || p.status !== 'ALINDI') return err('Bu araçta teslim edilecek alınmış yük yok.');
    if (E.sealClosed(s)) return err('Araç mühürlü: önce mühür kontrolünü yapın (numara, sağlamlık, fotoğraf).');
    p.status = 'TESLIM'; p.droppedAt = Date.now(); p.log.push({ t: Date.now(), who: u.name, msg: `Teslim edildi: ${p.dest === 'ADRES' ? p.destName || 'varış adresi' : 'depo'}` });
    if (p.dest === 'ADRES' && hasLoc({ lat: p.dlat, lng: p.dlng })) s.pos = { lat: p.dlat, lng: p.dlng };
    log(s, u.name, `ALIM TESLİM: ${p.no} → ${p.dest === 'ADRES' ? p.destName || 'varış adresi' : 'depo'}`, 'ok');
    finishTrip(s, u);
    return ok(p.mtId ? `${p.no} teslim edildi. Teslim evrakını işleyin.` : `${p.no} teslim edildi.`);
  } },
  // Şoför / ofis: MT işinin teslim evrakı (imzalı irsaliye / teslim belgesi fotoğrafı) → iş tamamlandı
  podoc: { roles: ['ofis', 'sofor'], async fn(s, u, b, ctx) {
    if (u.role === 'sofor' && s.driverUserId !== u.id) return err('Bu araç size atanmamış.');
    const p = db.pickups.find(x => x.id === b.pid && x.shipId === s.id);
    if (!p || !p.mtId) return err('Bu araçta evrak bekleyen iş yok.');
    if (p.status !== 'TESLIM') return err(p.status === 'TAMAMLANDI' || p.status === 'KAPANDI' ? 'Bu işin evrakı zaten işlendi.' : 'Evrak, yük teslim edildikten sonra işlenir.');
    const photos = (Array.isArray(b.photos) ? b.photos : [b.photo]).filter(Boolean).slice(0, 4);
    if (!photos.length) return err('İmzalı teslim belgesinin fotoğrafını ekleyin.');
    const docNo = String(b.docNo || '').trim().slice(0, 40), note = String(b.note || '').trim().slice(0, 300), t = Date.now();
    const parsed = photos.map(parsePhoto), pages = []; // hepsi geçerliyse yazılır
    for (const ph of parsed) { const r = await putEvidence(p.id, 'evrak', ph, u, ctx); pages.push({ url: r.url, sha256: r.sha256, t: r.t }); }
    if (p.status !== 'TESLIM') return warn('Bu işin evrakı zaten işlendi.'); // eşzamanlı ikinci gönderim
    p.docs = (p.docs || []).concat([{ pages, docNo, note, t, who: u.name }]);
    p.status = 'TAMAMLANDI'; p.doneAt = t; delete p.docReturn;
    p.log.push({ t, who: u.name, msg: `Teslim evrakı işlendi${docNo ? ' · belge no ' + docNo : ''} (${pages.length} sayfa). İş tamamlandı; evrak kontrolü bekleniyor.` });
    log(s, u.name, `EVRAK: ${p.no}${docNo ? ' · ' + docNo : ''} · ${pages.length} sayfa`, 'ok');
    return ok(`${p.no} evrakı kaydedildi. İş tamamlandı.`);
  } },
  // Ofis / şoför: araç dağıtımda boşaltıldı → beklemeye alınır (plaka yeni göreve atanabilir)
  empty: { roles: ['ofis', 'sofor'], fn(s, u, b) {
    if (!E.onRoad(s)) return err('Yalnızca sevke hazır ya da dağıtımdaki araç boşaltıldı olarak işaretlenebilir.');
    const note = String(b.note || '').trim().slice(0, 300), left = s.orders.filter(o => !o.delivered).map(o => o.no);
    // depoya gelecek alınmış yük, araç depoda boşaltılınca teslim edilmiş sayılır; başka adrese gidecek yük açıklama ister
    const onboard = db.pickups.filter(p => p.shipId === s.id && p.status === 'ALINDI' && p.dest === 'ADRES');
    const toDepot = db.pickups.filter(p => p.shipId === s.id && p.status === 'ALINDI' && p.dest !== 'ADRES');
    if ((left.length || onboard.length) && !note) return err(`Teslim edilmemiş ${left.length ? 'sipariş (' + left.join(', ') + ')' : ''}${left.length && onboard.length ? ' ve ' : ''}${onboard.length ? 'araçta alınmış yük (' + onboard.map(p => p.no).join(', ') + ')' : ''} var. Boşaltıldı demek için açıklama yazın.`);
    const t = Date.now();
    // teslim kanıtı olmadan kapatılan sipariş "teslim edildi" sayılmaz: sonuç boş kalır (KPI'da ölçülmez, raporda "kanıtsız kapatıldı")
    s.orders.forEach(o => { if (!o.delivered) o.delivered = { t, who: u.name, note: 'Araç boşaltıldı olarak kapatıldı' + (note ? ' · ' + note : ''), bulk: true, outcome: null }; });
    onboard.forEach(p => { p.status = 'TESLIM'; p.droppedAt = t; p.log.push({ t, who: u.name, msg: 'Araç boşaltıldı olarak kapatıldı' + (note ? ' · ' + note : '') }); });
    toDepot.forEach(p => { p.status = 'TESLIM'; p.droppedAt = t; p.log.push({ t, who: u.name, msg: 'Depoya teslim edildi (araç boşaltıldı).' }); });
    const back = db.pickups.filter(p => p.shipId === s.id && p.status === 'ATANDI');
    back.forEach(p => { p.status = 'BEKLIYOR'; p.shipId = null; p.reason = `${s.plate} boşaltıldı; yeni araç bekleniyor.`; p.log.push({ t, who: u.name, msg: `${s.plate} beklemeye alındı; alım yeniden araç bekliyor.` }); });
    setStatus(s, 'BOS', u); s.times.emptied = t; s.emptyNote = note || null;
    if (!s.times.departed) s.times.departed = t;
    log(s, u.name, `Araç dağıtımda BOŞALTILDI, beklemeye alındı${note ? ' · ' + note : ''}${back.length ? ` · ${back.length} alım yeniden araç bekliyor` : ''}.`, 'ok');
    return ok(`${s.plate} boşaltıldı · beklemede. Plaka yeni göreve atanabilir.${back.length ? ` ${back.length} alım talebi yeniden araç bekliyor.` : ''}`);
  } },
  /* ---------- Faz 3: plan, kapı, iptal, takip talepleri, iade ---------- */
  // Ofis: planlanmış sevkiyata araç, yüklemeci ve mühür ata → Araç Atandı
  assign: { roles: ['ofis'], async fn(s, u, b, ctx) {
    if (s.status !== 'PLANLANDI') return err('Yalnızca “Planlandı” durumundaki sevkiyata araç atanır.');
    const plate = norm(b.plate), seal = norm(b.seal), vtype = VT[b.vtype] ? b.vtype : s.vtype, tare = +b.tare || VT[vtype].tare, e = [];
    const ld = db.users.find(x => x.id === b.loaderId && x.role === 'yuklemeci' && x.active);
    if (!plate) e.push('Plaka girin.'); if (!seal) e.push('Mühür numarası girin.'); if (!ld) e.push('Geçerli bir yüklemeci seçin.');
    if (db.shipments.some(x => x !== s && x.plate === plate && !isDone(x))) e.push('Bu plakanın tamamlanmamış bir görevi var.');
    if (seal && usedSeals(s).has(seal)) e.push('Bu mühür numarası daha önce kullanılmış.');
    if (b.sealType != null && !E.SEL.sealType[b.sealType]) e.push('Mühür tipi geçersiz.');
    const info = b.info && typeof b.info === 'object' ? E.cleanInfo(Object.assign({}, s.info, b.info)) : (s.info || {});
    if (plate) e.push(...infoErrors(info, { plate, seal, adr: adrFull(s.orders, vtype) }, s));
    const fl = Array.isArray(b.forkliftIds) ? [...new Set(b.forkliftIds.map(String))] : (s.forkliftIds || []);
    if (fl.some(id => !db.users.some(x => x.id === id && x.role === 'forklift' && x.active))) e.push('Geçerli forklift operatörleri seçin.');
    if (!e.length) { const p = planOf(s, null, vtype, info, tare); if (!p.valid) e.push(...planErrs(p)); }
    if (e.length) return err(e.join(' '));
    Object.assign(s, { plate, vtype, tare, seal, loaderId: ld.id, loader: ld.name, info, sealType: E.SEL.sealType[b.sealType] ? b.sealType : (s.sealType || 'PLASTIK'), sealState: 'ATANDI', forkliftIds: fl });
    setStatus(s, 'ATANDI', u); s.times.assigned = Date.now();
    await sealEvent(s, ctx, 'ATANDI', { no: seal, type: s.sealType, at: 'ofis', approvedBy: u.name });
    log(s, u.name, `Araç atandı: ${plate} (${VT[vtype].name}) → ${ld.name}.`, 'ok');
    return ok(`${plate} sevkiyata atandı.`);
  } },
  // Ofis / yüklemeci: araç depo kapısından girdi (bekleme süresi KPI'ı için)
  gateIn: { roles: ['ofis', 'yuklemeci'], fn(s, u) {
    if (!['ATANDI', 'HAZIR', 'YUKLENIYOR'].includes(s.status)) return err('Kapı girişi yalnızca araç atandıktan sonra ve sevkten önce kaydedilir.');
    if (s.times.gateIn) return warn('Kapı girişi zaten kaydedildi.');
    s.times.gateIn = Date.now();
    log(s, u.name, `Araç kapıdan girdi: ${s.plate}.`, 'info');
    return ok('Kapı girişi kaydedildi.');
  } },
  // Ofis: sevkiyatı iptal et (yalnızca yükleme başlamadan). Birimler alanlardan serbest kalır, mühür kullanılmamış olarak kapanır.
  cancel: { roles: ['ofis'], async fn(s, u, b, ctx) {
    if (!['PLANLANDI', 'ATANDI', 'HAZIR'].includes(s.status)) return err('Yalnızca yükleme başlamadan iptal edilebilir. Yükleme sürüyorsa önce yüklemeyi geri alın.');
    const reason = String(b.reason || '').trim().slice(0, 300); if (!reason) return err('İptal gerekçesini yazın.');
    const t = Date.now();
    s.units.forEach(x => { if (x.zone) { x.zoneAtCancel = x.zone; x.zone = null; } delete x.picking; });
    db.pickups.filter(p => p.shipId === s.id && p.status === 'ATANDI').forEach(p => { p.status = 'BEKLIYOR'; p.shipId = null; p.reason = 'Sevkiyat iptal edildi; yeni araç bekleniyor.'; p.log.push({ t, who: u.name, msg: p.reason }); });
    db.approvals.filter(a => a.shipId === s.id && a.status === 'BEKLIYOR').forEach(a => closeApproval(a, u, 'GECERSIZ', 'Sevkiyat iptal edildi.'));
    if (s.seal && s.sealState === 'ATANDI') { await sealEvent(s, ctx, 'IPTAL', { no: s.seal, reason, at: 'ofis', approvedBy: u.name }); s.sealState = 'IPTAL'; }
    if (!['PLANLANDI', 'ATANDI', 'HAZIR'].includes(s.status)) return warn('Sevkiyatın durumu değişti; iptal edilmedi.');
    setStatus(s, 'IPTAL', u, reason); s.times.cancelled = t; s.cancel = { reason, t, by: u.name };
    log(s, u.name, `SEVKİYAT İPTAL EDİLDİ: ${reason}`, 'err');
    return ok('Sevkiyat iptal edildi.');
  } },
  // Ofis: teslim sonrası takip talebine karar ver (yeniden teslimatı planla / kapat)
  followUp: { roles: ['ofis'], async fn(s, u, b, ctx) {
    const f = (s.followUps || []).find(x => x.id === b.fid); if (!f) return err('Takip talebi bulunamadı.');
    if (f.status !== 'ACIK') return warn(`${f.no} zaten sonuçlandı.`);
    const note = String(b.note || '').trim().slice(0, 300);
    if (b.decision === 'replan') {
      if (f.type !== 'YENIDEN_TESLIM') return err('Yalnızca yeniden teslimat talebi yeniden planlanır.');
      const ns = replanShipment(s, f, u); if (typeof ns === 'string') return err(ns);
      db.shipments.push(ns);
      INT.emit('shipment.status_changed', ns, { from: null, to: 'PLANLANDI', phase: 'PLANLANDI', phase_name: E.PHASE_NAME.PLANLANDI, at: ns.times.created });
      await audit(ctx, 'shipment', ns.id, 'create', null, { source: 'followup', followup: f.no, from: s.id, orders: ns.orders.map(o => ({ no: o.no, customer: o.customer, lines: o.lines })) }, note || null);
      Object.assign(f, { status: 'PLANLANDI', newShipId: ns.id, newOrder: ns.orders[0].no });
      log(s, u.name, `${f.no}: yeniden teslimat planlandı → ${ns.orders[0].no}.`, 'ok');
    } else if (b.decision === 'close') {
      if (!note) return err('Kapatma açıklamasını yazın (ör. tutanak no, müşteriyle mutabakat).');
      f.status = 'KAPANDI';
      log(s, u.name, `${f.no} kapatıldı: ${note}`, 'info');
    } else return err('Karar seçin.');
    Object.assign(f, { closedBy: u.name, closedAt: Date.now(), closeNote: note || null });
    return ok(f.status === 'PLANLANDI' ? `${f.no}: yeni sevkiyat planı oluşturuldu (${f.newOrder}).` : `${f.no} kapatıldı.`);
  } },
  // Ofis: reddedilen / teslim edilemeyen birimler depoya geri alındı → İade
  returnIn: { roles: ['ofis'], fn(s, u, b) {
    if (!['KISMI', 'TESLIM_EDILEMEDI'].includes(s.status)) return err('İade yalnızca kısmi teslimat ya da teslim edilemedi sonucundaki seferde depoya alınır.');
    const back = s.units.filter(x => !x.removed && x.pod && x.pod.result === 'RED' && !x.returned);
    if (!back.length) return err('Depoya geri alınacak (reddedilen / teslim edilemeyen) birim yok.');
    const t = Date.now(), note = String(b.note || '').trim().slice(0, 300);
    back.forEach(x => { x.returned = { t, by: u.name, byId: u.id, note: note || undefined }; });
    (s.followUps || []).filter(f => f.type === 'IADE' && f.status === 'ACIK').forEach(f => Object.assign(f, { status: 'KAPANDI', closedBy: u.name, closedAt: t, closeNote: 'Depoya geri alındı' + (note ? ' · ' + note : '') }));
    setStatus(s, 'IADE', u, note); s.times.returned = t;
    log(s, u.name, `İADE: ${back.length} birim depoya geri alındı${note ? ' · ' + note : ''}.`, 'ok');
    return ok(`${back.length} birim depoya geri alındı. Sefer “İade” olarak kapandı.`);
  } },
  // Şoför: ofise sorun / değişiklik talebi
  request: { roles: ['sofor'], fn(s, u, b) {
    const T = E.DRIVER_REQ; if (!T[b.type]) return err('Talep türünü seçin.');
    const note = String(b.note || '').trim().slice(0, 300);
    if (b.type === 'diger' && !note) return err('“Diğer” için açıklama yazın.');
    const r = { id: uid('R'), type: b.type, note, ref: String(b.ref || '').slice(0, 40), t: Date.now(), who: u.name, open: true };
    s.requests = (s.requests || []).concat([r]);
    log(s, u.name, `ŞOFÖR TALEBİ: ${T[b.type]}${r.ref ? ' · ' + r.ref : ''}${note ? ' · ' + note : ''}`, 'warn');
    return ok('Talebiniz ofise iletildi.');
  } },
  closeRequest: { roles: ['ofis'], fn(s, u, b) {
    const r = (s.requests || []).find(x => x.id === b.rid && x.open); if (!r) return warn('Açık talep bulunamadı.');
    r.open = false; r.closedBy = u.name; r.closedAt = Date.now(); r.answer = String(b.note || '').trim().slice(0, 300);
    log(s, u.name, `Şoför talebi yanıtlandı: ${E.DRIVER_REQ[r.type]}${r.answer ? ' · ' + r.answer : ''}`, 'info');
    return ok('Talep kapatıldı.');
  } }
};

/* ---------- yönlendirme ---------- */
async function api(req, res, url) {
  const p = url.pathname, m = req.method;
  const ip = clientIp(req);

  if (p === '/api/login-users' && m === 'GET') return send(res, 200, db.users.filter(u => u.active).map(pubUser));
  if (p === '/api/login' && m === 'POST') {
    const tooMany = ks => send(res, 429, { error: failMins(ks) <= 10 ? 'Çok fazla hatalı deneme. 10 dakika sonra tekrar deneyin.' : 'Çok fazla hatalı deneme. Daha sonra tekrar deneyin ya da ofisten PIN’inizin yenilenmesini isteyin.' });
    const b = await body(req, 10000);
    const u = db.users.find(x => x.id === b.userId && x.active);
    // Güvenilir cihaz: yalnızca kendi sayacı. Diğerleri: IP sayacı + kullanıcı sayacı (ikisi de 8 hata / 10 dk).
    const dn = u && devNonce(req, u), keys = dn ? ['d:' + u.id + ':' + dn] : ['ip:' + ip, ...(u ? ['u:' + u.id] : [])];
    if (keys.some(failLocked)) return tooMany(keys);
    if (!u || !checkPin(b.pin, u.pin)) {
      keys.forEach(failBump);
      if (keys.some(failLocked)) console.warn(`Giriş kilidi: ${keys.filter(failLocked).map(k => k.replace(/^ip:.*/, 'ip').replace(/^(d:[^:]+):.*/, '$1:cihaz')).join(', ')} · ${Math.round(failMins(keys))} dk`);
      return send(res, 401, { error: 'PIN hatalı.' });
    }
    keys.forEach(k => fails.delete(k));
    const devSet = devCookie(req, u, dn || crypto.randomBytes(8).toString('hex'));
    const tok = crypto.randomBytes(24).toString('hex'), h = sha256(tok), exp = Date.now() + TTL;
    sessions.set(h, { uid: u.id, exp }); await store.putSession(h, u.id, exp);
    audit(ctxOf(req, u, {}), 'session', u.id, 'login', null, { role: u.role }, null);
    return send(res, 200, { ok: true, mustChangePin: mustChangePin(u) }, { 'Set-Cookie': [`yoyo_s=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TTL / 1000}${isHttps(req) ? '; Secure' : ''}`, devSet] });
  }

  // Kurumsal entegrasyon API'si: oturum çerezi değil API anahtarı ile (X-API-Key)
  if (p.startsWith('/api/v1/integrations/') || p === '/api/v1/openapi.json') return INT.handle(req, res, url);

  const u = currentUser(req);
  if (!u) return send(res, 401, { error: 'Oturum açın.' });
  if (mustChangePin(u) && !PIN_OPEN.includes(p)) return send(res, 403, { error: "Devam etmeden önce kendi PIN'inizi belirleyin.", mustChangePin: true });

  // Kullanıcı kendi PIN'ini değiştirir (tüm roller): mevcut PIN doğrulanır, yeni PIN farklı olmalı; diğer oturumlar kapanır
  if (p === '/api/me/pin' && m === 'POST') {
    const b = await body(req, 10000), k = 'u:' + u.id;
    if (failLocked(k)) return send(res, 429, { error: 'Çok fazla hatalı deneme. Daha sonra tekrar deneyin.' });
    if (!checkPin(String(b.current || ''), u.pin)) { failBump(k); return send(res, 200, { errors: ['Mevcut PIN hatalı.'] }); }
    const np = String(b.pin || '');
    if (!/^\d{4,8}$/.test(np)) return send(res, 200, { errors: ['PIN 4–8 haneli rakam olmalı.'] });
    if (checkPin(np, u.pin)) return send(res, 200, { errors: ['Yeni PIN mevcut PIN ile aynı olamaz.'] });
    if (/^(\d)\1+$/.test(np) || '0123456789'.includes(np) || '9876543210'.includes(np)) return send(res, 200, { errors: ['Tahmin edilmesi kolay PIN seçmeyin (1111, 1234 gibi).'] });
    const before = userAudit(snap(u));
    u.pin = hashPin(np); u.credBy = u.id; fails.delete(k);
    const revoked = await revokeSessions(u.id, tokenOf(req));
    await changed();
    await auditDiff(ctxOf(req, u, b), 'user', u.id, 'pin:self', before, userAudit(u), revoked ? `${revoked} oturum kapatıldı` : null);
    return send(res, 200, { ok: true, revoked });
  }

  if (p === '/api/logout' && m === 'POST') {
    const h = tokenOf(req); if (h) { sessions.delete(h); await store.deleteSession(h); }
    audit(ctxOf(req, u, {}), 'session', u.id, 'logout', null, null, null);
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'yoyo_s=; Path=/; Max-Age=0' });
  }
  if (p === '/api/state' && m === 'GET') return send(res, 200, view(u));
  if (p === '/api/events' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res._uid = u.id; res._sh = tokenOf(req);
    res.write(`retry: 3000\ndata: ${version}\n\n`); clients.add(res); req.on('close', () => clients.delete(res)); return;
  }

  // saha işlemleri: /api/shipments/:id/:action
  let mm = /^\/api\/shipments\/([\w-]+)\/(\w+)$/.exec(p);
  if (mm && m === 'POST' && ACTIONS[mm[2]]) {
    const a = ACTIONS[mm[2]], s = db.shipments.find(x => x.id === mm[1]);
    if (!s) return send(res, 404, { error: 'Araç bulunamadı.' });
    if (!a.roles.includes(u.role)) return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const scope = shipScopeErr(s, u); if (scope) return send(res, 403, { error: scope });
    const b = await body(req), ctx = ctxOf(req, u, b), action = mm[2];
    if (ctx.badOp) return send(res, 400, { error: 'İşlem kimliği (opId) geçersiz.' });
    const r = await idem(ctx, action, s.id, b, async () => {
      const order = seqCheck(ctx);
      const conflict = ctx.baseStatus && ctx.baseStatus !== s.status ? { expected: ctx.baseStatus, actual: s.status } : null;
      const flash = await runAction(s, action, b, Object.assign(ctx, { conflict, order }));
      return { code: 200, body: Object.assign({ flash }, conflict ? { conflict } : {}, order ? { outOfOrder: true } : {}) };
    });
    return send(res, r.code, r.body);
  }

  // ---- yükleme planı ve üç doğrulama + ADR durumu (ofis ve sevkiyatın sahadaki kullanıcıları) ----
  mm = /^\/api\/shipments\/([\w-]+)\/plan$/.exec(p);
  if (mm && m === 'GET') {
    const s = db.shipments.find(x => x.id === mm[1]); if (!s) return send(res, 404, { error: 'Araç bulunamadı.' });
    if (!['ofis', 'yuklemeci', 'forklift'].includes(u.role)) return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const scope = shipScopeErr(s, u); if (scope) return send(res, 403, { error: scope });
    const plan = s.plan || planOf(s);
    return send(res, 200, { plan, live: !s.plan, adr: adrOf(s), dock: zoneBy(s.dockId) || null, staging: zoneBy(s.stagingId) || null });
  }

  // ---- onay talepleri: ofis karar verir (talep sahibi kendi talebini onaylayamaz); talep sahibi geri çekebilir ----
  mm = /^\/api\/approvals\/([\w-]+)\/(decide|withdraw)$/.exec(p);
  if (mm && m === 'POST') {
    const a = db.approvals.find(x => x.id === mm[1]); if (!a) return send(res, 404, { error: 'Onay talebi bulunamadı.' });
    if (u.role === 'ofis' && !facScopeOk(u, a.shipId)) return send(res, 403, { error: 'Bu tesis için yetkiniz yok.' });
    const s = db.shipments.find(x => x.id === a.shipId);
    const b = await body(req, 20000), ctx = ctxOf(req, u, b), before = snap(a), sb = snap(s);
    if (a.status !== 'BEKLIYOR') return send(res, 200, { errors: [`${a.no} zaten sonuçlandı (${E.APPROVAL_STATUS[a.status]}).`] });
    let flash;
    if (mm[2] === 'withdraw') {
      if (a.requestedBy.id !== u.id && u.role !== 'ofis') return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
      if (a.kind === 'KANTAR_SAPMA' || a.kind === 'EKSIK_YUK' || a.payload.post) return send(res, 200, { errors: ['Bu talep geri çekilemez; ofis kararı gerekir.'] });
      closeApproval(a, u, 'GERI_CEKILDI', b.note);
      if (a.kind === 'MUHUR_DEGISIM' && s && s.sealState === 'KIRIK') s.sealState = 'TAKILI';
      if (s) log(s, u.name, `${a.no} geri çekildi.`, 'info');
      flash = ok(`${a.no} geri çekildi.`);
    } else {
      if (u.role !== 'ofis') return send(res, 403, { error: 'Onay kararını yalnızca ofis verir.' });
      const sod = sodErr(a, u); if (sod) return send(res, 403, { error: sod });
      const approve = b.decision === 'approve';
      if (!approve && b.decision !== 'reject') return send(res, 200, { errors: ['Karar seçin.'] });
      const note = String(b.note || '').trim().slice(0, 300);
      if (!approve && !note) return send(res, 200, { errors: ['Ret gerekçesini yazın.'] });
      if (!s) { closeApproval(a, u, 'GECERSIZ', 'Araç kaydı bulunamadı.'); flash = warn(`${a.no} geçersiz: araç kaydı yok.`); }
      else { try { flash = await applyApproval(a, s, ctx, approve, note); } catch (e) { restore(s, sb); Object.assign(a, before); flash = err(e.message); }
        const bad = statusGuard(sb, s); if (bad) { restore(s, sb); Object.assign(a, before); flash = err(bad); } }
    }
    await changed();
    await auditDiff(ctx, 'approval', a.id, mm[2] === 'withdraw' ? 'withdraw' : b.decision, before, a, b.note);
    if (s) await auditDiff(ctx, 'shipment', s.id, 'approval:' + a.kind, sb, s, `${a.no} ${E.APPROVAL_STATUS[a.status]}`);
    return send(res, 200, { ok: true, flash });
  }

  /* ---- SSCC / birim izlenebilirlik sorgusu ----
     Okutulan SSCC (ya da iç birim kodu) için: içerik (ürün, GTIN, lot, SKT, seri), sipariş ve satır, müşteri / teslim noktası,
     araç ve sefer, yükleyen ve okutan personel, forklift, şoför, mühür, teslim durumu, sorun / eksik / hasar kayıtları. */
  if (p === '/api/trace' && m === 'GET') {
    if (!['ofis', 'yuklemeci', 'forklift'].includes(u.role)) return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const raw = String(url.searchParams.get('code') || '').slice(0, 120), g = E.parseGS1(raw), key = (g && g.sscc) || scanKey(raw);
    if (!key) return send(res, 200, { errors: ['Barkod girin.'] });
    const hits = db.shipments.filter(x => !shipScopeErr(x, u)).flatMap(x => x.units.filter(y => y.code === key || y.sscc === key).map(y => [x, y]));
    if (!hits.length) return send(res, 200, { errors: [`${key} için kayıt bulunamadı${u.role === 'ofis' ? (isHQ(u) ? '' : ' (yalnızca yetkili olduğunuz tesislerde aranır)') : ' (yalnızca size atanmış araçlarda aranır)'}.`] });
    const out = hits.map(([x, y]) => {
      const o = x.orders.find(z => z.no === y.order) || {}, l = (o.lines || [])[y.line] || {}, pr = P(y.pid), drv = x.driverUserId && db.users.find(z => z.id === x.driverUserId);
      const full = u.role === 'ofis';
      return {
        unit: { code: y.code, sscc: y.sscc || null, gtin: y.gtin || pr.gtin || null, lot: y.lot || l.lot || null, expiry: y.expiry || l.expiry || null, serial: y.serial || null, content: y.content || E.unitContent(pr),
          scanned: y.scanned, scannedBy: y.scannedBy || null, loaded: y.loaded, loadedBy: y.loadedBy || null, removed: y.removed || null, issue: y.issue || null, issueClosed: y.issueClosed || [], unscans: y.unscans || [] },
        product: { id: pr.id, sku: pr.sku || null, name: pr.name, description: pr.description || null, gtin: pr.gtin || null, kg: pr.kg, volumeM3: E.volumeM3(pr), packType: pr.packType || null, adr: pr.adr || null },
        order: { no: o.no, customer: o.customer, shipToName: full ? o.shipToName : undefined, city: o.city, po: full ? o.po : undefined, line: y.line, lineQty: l.qty, delivered: o.delivered || null },
        shipment: { id: x.id, trip: x.info && x.info.loadRef || x.id, plate: x.plate, vtype: x.vtype, status: x.status, created: x.times.created, departed: x.times.departed || null,
          loader: x.loader, forklifts: (x.forkliftIds || []).map(id => (db.users.find(z => z.id === id) || {}).name).filter(Boolean), driver: drv ? drv.name : (x.info && x.info.driverName) || null,
          seal: full || isDone(x) ? x.seal : null, sealState: x.sealState || null, weigh: x.weigh ? { gross: x.weigh.gross ?? x.weigh.kg, net: x.weigh.net, diffPct: x.weigh.diffPct } : null },
        events: x.log.filter(e => e.msg.includes(y.code) || (y.sscc && e.msg.includes(y.sscc))).map(e => ({ t: e.t, who: e.who, msg: e.msg, type: e.type }))
      };
    });
    return send(res, 200, { key, results: out });
  }


  // yol ağı mesafeleri (ofis ve şoför ekranındaki rota hesabı için): yalnızca koordinat alır
  if (p === '/api/road' && m === 'POST') {
    if (!['ofis', 'sofor'].includes(u.role)) return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const b = await body(req, 20000);
    const pts = (Array.isArray(b.pts) ? b.pts : []).slice(0, 80).map(x => ({ lat: num(x && x.lat), lng: num(x && x.lng) })).filter(x => x.lat != null && x.lng != null && Math.abs(x.lat) <= 90 && Math.abs(x.lng) <= 180);
    const okk = await ensureRoad(pts);
    const u2 = [...new Map(pts.map(x => [E.roadKey(x), x])).values()], out = [];
    u2.forEach(a => u2.forEach(c => { if (a !== c) { const k = E.roadKey(a) + '|' + E.roadKey(c), r = E.roadGet(k); if (r) out.push([k, Math.round(r.km * 1000) / 1000, Math.round(r.min * 10) / 10]); } }));
    return send(res, 200, { ok: okk || !E.roadMissing(pts).length, pairs: out });
  }

  // ---- ofis ve müşteri temsilcisi: iş (alım talebi) ----
  if (p === '/api/pickups' && m === 'POST') {
    if (!['ofis', 'mt'].includes(u.role)) return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const pb = await body(req, 20000), { p: x, e } = cleanPickup(pb);
    if (u.role === 'mt' && (u.customers || []).length && x.customer && !u.customers.some(c => ckey(c) === ckey(x.customer))) e.push(`${x.customer} için yetkiniz yok. Yetkili müşterileriniz: ${u.customers.join(', ')}.`);
    if (e.length) return send(res, 200, { errors: e });
    const pk = Object.assign(x, { id: uid('A'), no: 'AL-' + String(db.settings.pickupNext++).padStart(4, '0'), status: 'BEKLIYOR', createdAt: Date.now(), log: [{ t: Date.now(), who: u.name, msg: u.role === 'mt' ? 'İş müşteri temsilcisi tarafından açıldı.' : 'Alım talebi oluşturuldu.' }] });
    if (u.role === 'mt') { pk.mtId = u.id; pk.mtName = u.name; }
    db.pickups.push(pk);
    await ensureRoad(routePts());
    let msg = `${pk.no} oluşturuldu.`;
    const best = E.suggestPickup(pk, db.shipments, db.products, db.pickups, db.settings)[0];
    if (!best || !best.ok) { pk.reason = best ? `Uygun araç yok: ${best.s.plate} · ${best.why.join(' ')}` : 'Uygun araç yok: aktif araç bulunmuyor.'; msg += ' Uygun araç yok; talep beklemede, ofis uyarıldı.'; }
    else if (db.settings.autoAssign && !best.notes.length) { const r = assignPickup(pk, best.s, 'Sistem (otomatik atama)'); msg += r ? ' ' + r : ` ${best.s.plate} aracına otomatik atandı.`; }
    else msg += u.role === 'mt' ? ' Ofis araç atamasını yapacak.' : ` Önerilen araç: ${best.s.plate} (+${fmt(best.addKm)} km). Onaylamak için “Ata” düğmesini kullanın.`;
    await changed(); await audit(ctxOf(req, u, pb), 'pickup', pk.id, 'create', null, snap(Object.assign({}, pk, { log: undefined })), null);
    return send(res, 200, { ok: true, id: pk.id, msg });
  }
  mm = /^\/api\/pickups\/([\w-]+)\/(assign|unassign|cancel|close|reopen)$/.exec(p);
  if (mm && m === 'POST') {
    const pk = db.pickups.find(x => x.id === mm[1]); if (!pk) return send(res, 404, { error: 'Alım talebi bulunamadı.' });
    const op = mm[2], isMt = u.role === 'mt';
    if (!(u.role === 'ofis' || (isMt && pk.mtId && mtCan(u, pk) && (['close', 'reopen'].includes(op) || (op === 'cancel' && pk.mtId === u.id)))))
      return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const b = await body(req, 10000), pctx = ctxOf(req, u, b), pBefore = snap(pk);
    if (op === 'assign') {
      if (pk.status !== 'BEKLIYOR') return send(res, 200, { errors: ['Yalnızca araç bekleyen talep atanabilir.'] });
      const s = db.shipments.find(x => x.id === b.shipId && x.status !== 'BOS'); if (!s) return send(res, 200, { errors: ['Araç bulunamadı ya da boşaltılmış.'] });
      await ensureRoad(routePts());
      const r = assignPickup(pk, s, u.name); if (r) return send(res, 200, { errors: [r] });
    } else if (op === 'unassign') {
      if (pk.status !== 'ATANDI') return send(res, 200, { errors: ['Talep bir araca atanmış değil ya da yük zaten alındı.'] });
      const s = db.shipments.find(x => x.id === pk.shipId);
      if (s) { if (s.route) s.route = Object.assign({}, s.route, { seq: s.route.seq.filter(i => i !== 'P:' + pk.id && i !== 'X:' + pk.id), at: Date.now(), by: u.name }); log(s, u.name, `Alım araçtan çıkarıldı: ${pk.no}.`, 'warn'); }
      pk.status = 'BEKLIYOR'; pk.shipId = null; pk.log.push({ t: Date.now(), who: u.name, msg: 'Araçtan çıkarıldı.' });
    } else if (op === 'cancel') {
      if (!['BEKLIYOR', 'ATANDI'].includes(pk.status)) return send(res, 200, { errors: ['Alınmış yük iptal edilemez.'] });
      const s = db.shipments.find(x => x.id === pk.shipId);
      if (s && s.route) { s.route = Object.assign({}, s.route, { seq: s.route.seq.filter(i => i !== 'P:' + pk.id && i !== 'X:' + pk.id), at: Date.now(), by: u.name }); log(s, u.name, `Alım iptal edildi: ${pk.no}.`, 'warn'); }
      pk.status = 'IPTAL'; pk.shipId = null; pk.log.push({ t: Date.now(), who: u.name, msg: 'İptal edildi' + (b.reason ? ': ' + String(b.reason).slice(0, 200) : '.') });
    } else if (op === 'close') {
      // evrak kontrolü tamam → iş kapandı
      if (!pk.mtId || pk.status !== 'TAMAMLANDI') return send(res, 200, { errors: ['Yalnızca evrakı işlenmiş (tamamlanmış) iş kapatılabilir.'] });
      const note = String(b.note || '').trim().slice(0, 300);
      pk.status = 'KAPANDI'; pk.closedAt = Date.now(); pk.closedBy = u.name;
      pk.log.push({ t: Date.now(), who: u.name, msg: 'Evrak kontrol edildi, iş kapandı' + (note ? ': ' + note : '.') });
    } else {
      // evrak eksik / hatalı → şoföre geri gönderilir, iş yeniden evrak bekler
      if (!pk.mtId || pk.status !== 'TAMAMLANDI') return send(res, 200, { errors: ['Yalnızca evrak kontrolündeki iş geri gönderilebilir.'] });
      const reason = String(b.reason || '').trim().slice(0, 300); if (!reason) return send(res, 200, { errors: ['Evrakta neyin eksik ya da hatalı olduğunu yazın.'] });
      pk.status = 'TESLIM'; pk.docReturn = { reason, t: Date.now(), who: u.name };
      pk.log.push({ t: Date.now(), who: u.name, msg: 'Evrak geri gönderildi: ' + reason });
      const s = db.shipments.find(x => x.id === pk.shipId); if (s) log(s, u.name, `EVRAK GERİ GÖNDERİLDİ: ${pk.no} · ${reason}`, 'warn');
    }
    await changed(); await auditDiff(pctx, 'pickup', pk.id, op, pBefore, pk, b.reason || b.note);
    return send(res, 200, { ok: true });
  }
  mm = /^\/api\/pickups\/([\w-]+)$/.exec(p);
  if (mm && m === 'DELETE') {
    const pk = db.pickups.find(x => x.id === mm[1]); if (!pk) return send(res, 404, { error: 'Alım talebi bulunamadı.' });
    if (!(u.role === 'ofis' || (u.role === 'mt' && pk.mtId === u.id))) return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const okSt = u.role === 'ofis' ? ['BEKLIYOR', 'IPTAL', 'KAPANDI'].concat(pk.mtId ? [] : ['TESLIM']) : ['BEKLIYOR', 'IPTAL'];
    if (!okSt.includes(pk.status)) return send(res, 200, { errors: [
      pk.status === 'ATANDI' ? `${pk.no} bir araca atanmış: önce araçtan çıkarın ya da iptal edin.`
      : pk.status === 'ALINDI' ? `${pk.no} şu an araçta; teslim edilmeden silinemez.`
      : ['TESLIM', 'TAMAMLANDI'].includes(pk.status) && pk.mtId ? `${pk.no} evrak sürecinde; önce evrak kontrolüyle kapatın.`
      : `${pk.no} bu durumda silinemez.`] });
    db.pickups = db.pickups.filter(x => x !== pk);
    await changed();
    await audit(ctxOf(req, u, {}), 'pickup', pk.id, 'delete', snap(pk), null, null);
    await store.deletePhotos(pk.id); // teslim evrakı fotoğrafları
    return send(res, 200, { ok: true });
  }
  // adresten konum: ofis ve MT iş formunda kullanır
  if (p === '/api/geocode' && m === 'GET') return ['ofis', 'mt'].includes(u.role) ? geocode(res, url) : send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });

  // ---- yalnızca ofis ----
  if (u.role !== 'ofis') return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });

  // ---- entegrasyon yönetimi: API anahtarları ve webhook'lar ----
  if (p.startsWith('/api/integrations') && await INT.office(req, res, url, u)) return;

  /* ---- operasyon KPI'ları: filtre (tarih, tesis, rampa, vardiya, araç tipi, ürün grubu, müşteri) ve kırılım ----
     Tanımlar: docs/KPI.md. Satırlar (rows) kırılımın altındaki sevkiyatları verir (drill-down). */
  if (p === '/api/kpi' && m === 'GET') {
    const q = k => { const v = url.searchParams.get(k); return v == null || v === '' ? undefined : String(v).slice(0, 80); };
    const day = (v, end) => { if (!v) return undefined; const t = Date.parse(v + (end ? 'T23:59:59.999+03:00' : 'T00:00:00+03:00')); return Number.isFinite(t) ? t : undefined; };
    const f = { from: day(q('from')), to: day(q('to'), true), facility: q('facility'), dock: q('dock'), shift: q('shift'), vtype: q('vtype'), group: q('group'), customer: q('customer') };
    const by = E.KPI_DIMS[q('by')] ? q('by') : null;
    const ships = db.shipments.filter(s => officeFacOk(u, s.facilityId));
    const r = E.kpiCompute(ships, db.products, f, by, { tolPct: db.settings.weighTolPct, shifts: db.settings.shifts });
    const docks = (db.settings.zones || []).filter(z => z.kind === 'RAMPA');
    const dims = { facility: (db.settings.facilities || []).filter(x => officeFacOk(u, x.id)).map(x => [x.id, x.name]), dock: docks.map(z => [z.id, z.name]),
      shift: (db.settings.shifts || []).map(x => [x.id, `${x.name} (${x.start}–${x.end})`]), vtype: Object.keys(VT).map(k => [k, VT[k].name]),
      group: [...new Set(db.products.map(x => x.category).filter(Boolean))].sort().map(x => [x, x]), customer: [...new Set(ships.flatMap(s => s.orders.map(o => o.customer)))].sort().map(x => [x, x]) };
    // rampa verimliliği: rampa başına sevkiyat, ortalama yükleme süresi ve saatte yüklenen birim
    const dockEff = E.kpiCompute(ships, db.products, f, 'dock', { tolPct: db.settings.weighTolPct, shifts: db.settings.shifts }).groups;
    return send(res, 200, { filters: f, by, total: r.total, groups: r.groups, rows: r.rows.slice(-500).reverse(), dims, dockEff, tolPct: db.settings.weighTolPct });
  }
  // ---- tesisler (çoklu depo) ve vardiyalar ----
  if (p === '/api/settings/facilities' && m === 'POST') {
    const b = await body(req, 20000), list = Array.isArray(b.facilities) ? b.facilities : null;
    if (!list || !list.length || list.length > 30) return send(res, 200, { errors: ['En az bir, en çok 30 tesis tanımlayın.'] });
    const out = [], e = [];
    list.forEach((x, i) => {
      const id = String(x.id || '').trim().toUpperCase().slice(0, 12) || 'D' + (i + 1), name = String(x.name || '').trim().slice(0, 60);
      if (!/^[A-Z0-9-]{1,12}$/.test(id)) e.push(`${i + 1}. tesis kodu geçersiz.`); if (!name) e.push(`${i + 1}. tesisin adını yazın.`);
      out.push({ id, name, active: x.active !== false });
    });
    if (new Set(out.map(x => x.id)).size !== out.length) e.push('Tesis kodları tekrar ediyor.');
    const gone = (db.settings.facilities || []).filter(x => !out.some(y => y.id === x.id) && db.shipments.some(s => (s.facilityId || 'D1') === x.id));
    if (gone.length) e.push(`${gone.map(x => x.name).join(', ')}: kayıtlı sevkiyatı olan tesis silinemez; pasif yapın.`);
    if (e.length) return send(res, 200, { errors: e });
    const before = snap(db.settings.facilities); db.settings.facilities = out;
    await changed(); await audit(ctxOf(req, u, b), 'settings', 'facilities', 'update', before, out, null);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/settings/shifts' && m === 'POST') {
    const b = await body(req, 20000), list = Array.isArray(b.shifts) ? b.shifts : null, tm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!list || !list.length || list.length > 6) return send(res, 200, { errors: ['1–6 vardiya tanımlayın.'] });
    const out = list.map((x, i) => ({ id: 'S' + (i + 1), name: String(x.name || '').trim().slice(0, 30), start: String(x.start || ''), end: String(x.end || '') }));
    if (out.some(x => !x.name || !tm.test(x.start) || !tm.test(x.end) || x.start === x.end)) return send(res, 200, { errors: ['Her vardiyanın adı ile SS:DD biçiminde farklı başlangıç ve bitiş saati olmalı.'] });
    const before = snap(db.settings.shifts); db.settings.shifts = out;
    await changed(); await audit(ctxOf(req, u, b), 'settings', 'shifts', 'update', before, out, null);
    return send(res, 200, { ok: true });
  }


  // ---- hazırlık ve sevkiyat stoku: alanlar, birimlerin anlık durumu, yanlış araca okutma uyarıları ----
  if (p === '/api/staging' && m === 'GET') {
    const units = [];
    for (const s of db.shipments) {
      if (['YOLDA', 'TESLIMATTA'].includes(s.status) || E.isClosed(s) || !officeFacOk(u, s.facilityId)) continue;
      for (const x of s.units) {
        if (x.removed) continue;
        const pr = P(x.pid);
        units.push({ code: x.code, sscc: x.sscc || null, pid: x.pid, product: pr.name, adr: pr.adr || '', order: x.order, lot: x.lot || null, shipId: s.id, plate: s.plate, shipStatus: s.status,
          stage: E.unitStage(x), zone: x.zone || null, stagedAt: x.stagedAt || null, picking: x.picking || null, quarantine: x.quarantine || null, misScans: x.misScans || [] });
      }
    }
    const zones = (db.settings.zones || []).map(z => Object.assign({}, z, { count: units.filter(r => r.zone === z.id && r.stage !== 'YUKLENDI').length }));
    const alerts = units.flatMap(r => r.misScans.map(a => Object.assign({ code: r.code, sscc: r.sscc, reservedPlate: r.plate, reservedShip: r.shipId }, a))).sort((a, b) => b.t - a.t).slice(0, 100);
    const summary = Object.fromEntries(Object.keys(E.STAGE).map(k => [k, units.filter(r => r.stage === k).length]));
    return send(res, 200, { zones, units, alerts, summary });
  }
  if (p === '/api/zones' && m === 'POST') {
    const b = await body(req), zones = db.settings.zones = db.settings.zones || [], before = snap(zones);
    const z0 = b.id ? zones.find(z => z.id === b.id) : null; if (b.id && !z0) return send(res, 404, { error: 'Alan bulunamadı.' });
    const name = String(b.name || '').trim().slice(0, 40), kind = b.kind, cap = b.capacity === '' || b.capacity == null ? null : +b.capacity, e = [];
    if (!name) e.push('Alan adını girin.');
    if (!E.SEL.zoneKind[kind]) e.push('Alan türünü seçin.');
    if (cap != null && !(Number.isInteger(cap) && cap >= 1 && cap <= 9999)) e.push('Kapasite 1–9999 arası tam sayı olmalı (boş: sınırsız).');
    if (zones.some(z => z !== z0 && z.name.toLocaleUpperCase('tr') === name.toLocaleUpperCase('tr'))) e.push('Bu adla başka bir alan var.');
    const active = b.active !== false, used = z0 ? zoneCount(z0.id) : 0;
    if (z0 && !active && used) e.push(`${z0.name} alanında ${used} birim var; boşaltılmadan pasif yapılamaz.`);
    if (z0 && kind !== z0.kind && used) e.push('Birim bulunan alanın türü değiştirilemez.');
    if (z0 && !b.adrAllowed && z0.adrAllowed && db.shipments.some(s => s.units.some(x => x.zone === z0.id && !x.removed && !x.loaded && P(x.pid).adr))) e.push('Alanda ADR\'li birim var; ADR uygunluğu kaldırılamaz.');
    if (e.length) return send(res, 200, { errors: e });
    const z = z0 || { id: uid('Z') }; Object.assign(z, { kind, name, capacity: cap, adrAllowed: !!b.adrAllowed, active });
    if (!z0) zones.push(z);
    await changed(); await audit(ctxOf(req, u, b), 'settings', 'zones', z0 ? 'update' : 'create', before, snap(zones), null);
    return send(res, 200, { ok: true, id: z.id });
  }
  if (p === '/api/preview' && m === 'POST') {
    const b = await body(req);
    const units = [];
    (b.orders || []).forEach((o, i) => { let n = 1; (o.lines || []).forEach(l => { for (let k = 0; k < Math.min(+l.qty || 0, 500); k++) units.push({ code: `O${i}-${n++}`, pid: l.pid, order: 'O' + i }); }); });
    if (!VT[b.vtype]) return send(res, 400, { error: 'Araç tipi geçersiz.' });
    const oi = (b.orders || []).map((o, i) => { const c = E.cleanOrderInfo(o); return { no: 'O' + i, label: norm(o.no) || String(i + 1), stopSeq: c.stopSeq, unloadSide: c.unloadSide }; });
    const plan = E.makePlan(units, db.products, b.vtype, oi, { access: E.cleanInfo(b.info || {}).loadSide, tare: +b.tare || undefined });
    const adr = E.adrAssess(units, db.products, { vtype: b.vtype });
    return send(res, 200, { plan, units, adr: adr.has ? { mode: adr.mode, modeText: adr.modeText, points: adr.points, errors: adr.errors, warnings: adr.warnings, notes: adr.notes } : null });
  }
  if (p === '/api/shipments' && m === 'POST') {
    const b = await body(req), planOnly = !!b.planOnly;
    if (planOnly) { b.plan = true; b.info = {}; }
    if (b.facilityId == null) b.facilityId = (u.facilities && u.facilities[0]) || 'D1';
    if (!officeFacOk(u, b.facilityId)) return send(res, 200, { errors: ['Bu tesis için yetkiniz yok.'] });
    const e = validateNew(b, { plan: planOnly }); if (e.length) return send(res, 200, { errors: e });
    const s = newShipment(db, b, u.name);
    if (!planOnly) { const plan = planOf(s); if (!plan.valid) return send(res, 200, { errors: planErrs(plan) }); }
    const ctx = ctxOf(req, u, b);
    db.shipments.push(s);
    if (!planOnly) await sealEvent(s, ctx, 'ATANDI', { no: s.seal, type: s.sealType, at: 'ofis', approvedBy: u.name });
    INT.emit('shipment.status_changed', s, { from: null, to: s.status, phase: E.PHASE[s.status], phase_name: E.PHASE_NAME[E.PHASE[s.status]], at: new Date().toISOString() });
    await changed();
    await audit(ctx, 'shipment', s.id, 'create', null, { status: s.status, facilityId: s.facilityId, plate: s.plate, vtype: s.vtype, loader: s.loader, forkliftIds: s.forkliftIds, seal: s.seal, sealType: s.sealType, tare: s.tare,
      orders: s.orders.map(o => ({ no: o.no, customer: o.customer, lines: o.lines })), units: s.units.map(x => ({ code: x.code, sscc: x.sscc, pid: x.pid, order: x.order, line: x.line, lot: x.lot })) }, null);
    return send(res, 200, { ok: true, id: s.id });
  }
  mm = /^\/api\/shipments\/([\w-]+)$/.exec(p);
  if (mm && m === 'DELETE') {
    const s = db.shipments.find(x => x.id === mm[1]); if (!s) return send(res, 404, { error: 'Bulunamadı' });
    const se = shipScopeErr(s, u); if (se) return send(res, 403, { error: se });
    const reason = String(url.searchParams.get('reason') || '').trim().slice(0, 300);
    if (reason.length < 5) return send(res, 200, { errors: ['Silme gerekçesini yazın (en az 5 karakter).'] });
    if (!DELETABLE.includes(s.status) || (s.times || {}).departed || (s.units || []).some(x => x.loaded))
      return send(res, 200, { errors: [`${s.plate || s.id} silinemez: yalnızca yükleme başlamadan önceki ya da iptal edilmiş kayıtlar silinir. Yüklenen veya yola çıkan araç için iptal, iade ya da teslim akışını kullanın.`] });
    const hold = db.pickups.filter(x => x.shipId === s.id && (x.status === 'ALINDI' || (x.mtId && x.status === 'TESLIM')));
    if (hold.length) return send(res, 200, { errors: [`${s.plate} silinemez: ${hold.map(x => x.no).join(', ')} için teslim ya da evrak adımı tamamlanmadı.`] });
    db.shipments = db.shipments.filter(x => x !== s);
    // soft delete: kayıt (olay geçmişi, mühür olayları, fotoğraf bağlantıları) arşivde kalır; ekranlardan ve KPI'dan çıkar
    s.deleted = { t: Date.now(), by: { id: u.id, name: u.name }, reason };
    db.trash.push(s);
    db.pickups.filter(x => x.shipId === s.id && x.status === 'ATANDI').forEach(x => { x.status = 'BEKLIYOR'; x.shipId = null; x.reason = `${s.plate} kaydı silindi; yeni araç bekleniyor.`; x.log.push({ t: Date.now(), who: u.name, msg: x.reason }); });
    db.approvals.filter(a => a.shipId === s.id && a.status === 'BEKLIYOR').forEach(a => closeApproval(a, u, 'GECERSIZ', 'Araç kaydı silindi.'));
    await changed();
    // silinen kaydın tamamı (olay kaydı dahil) denetim kaydında kalır
    await audit(ctxOf(req, u, {}), 'shipment', s.id, 'delete', snap(s), { archived: true }, reason);
    return send(res, 200, { ok: true, archived: true });
  }
  if (p === '/api/settings/route' && m === 'POST') {
    const b = await body(req, 10000), e = [];
    const lat = num(b.lat), lng = num(b.lng), speed = num(b.speed), rf = num(b.roadFactor), sv = num(b.service), tf = b.truckFactor == null || b.truckFactor === '' ? E.ROUTE_DEF.truckFactor : num(b.truckFactor);
    if ((lat == null) !== (lng == null) || (lat != null && !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180))) e.push('Depo konumu için geçerli enlem ve boylam girin.');
    if (!(speed >= 10 && speed <= 120)) e.push('Ortalama hız 10–120 km/sa olmalı.');
    if (!(rf >= 1 && rf <= 2.5)) e.push('Yol katsayısı 1,0–2,5 arası olmalı.');
    if (!(sv >= 1 && sv <= 240)) e.push('Varsayılan durak süresi 1–240 dakika olmalı.');
    if (!(tf >= 1 && tf <= 2)) e.push('Kamyon süre katsayısı 1,0–2,0 arası olmalı.');
    if (e.length) return send(res, 200, { errors: e });
    const sBefore = snap(db.settings);
    db.settings.depot = lat == null ? null : { name: String(b.name || 'Depo').trim().slice(0, 60) || 'Depo', lat, lng };
    db.settings.route = { speed, roadFactor: rf, service: sv, truckFactor: tf, returnDepot: b.returnDepot !== false };
    db.settings.autoAssign = !!b.autoAssign;
    await changed(); await auditDiff(ctxOf(req, u, b), 'settings', 'route', 'update', sBefore, db.settings, null);
    return send(res, 200, { ok: true });
  }
  // Kantar toleransı (yüzde): bu sınırın dışındaki sapma ofis onayına gider
  if (p === '/api/settings/weigh' && m === 'POST') {
    const b = await body(req, 10000), t = num(b.tolPct);
    if (!(t >= 0.5 && t <= 10)) return send(res, 200, { errors: ['Kantar toleransı %0,5–10 arası olmalı.'] });
    const before = snap(db.settings); db.settings.weighTolPct = Math.round(t * 10) / 10;
    await changed(); await auditDiff(ctxOf(req, u, b), 'settings', 'weigh', 'update', before, db.settings, b.reason);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/settings/label' && m === 'POST') {
    const b = await body(req, 10000);
    if (!LABEL_SIZES.includes(b.size)) return send(res, 200, { errors: ['Etiket boyutu geçersiz.'] });
    if (!['tarayici', 'zpl', 'browserprint'].includes(b.method)) return send(res, 200, { errors: ['Yazdırma yöntemi geçersiz.'] });
    const dk = Math.round(num(b.darkness) || 0); if (dk < -30 || dk > 30) return send(res, 200, { errors: ['Koyuluk ayarı −30…30 arası olmalı.'] });
    const before = snap(db.settings); db.settings.label = { size: b.size, method: b.method, darkness: dk };
    await changed(); await auditDiff(ctxOf(req, u, b), 'settings', 'label', 'update', before, db.settings, null);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/settings/gs1' && m === 'POST') {
    const b = await body(req, 10000);
    const prefix = String(b.prefix || '').replace(/\s/g, ''), ext = String(b.ext ?? '0');
    if (prefix && !/^\d{7,10}$/.test(prefix)) return send(res, 200, { errors: ['GS1 firma öneki 7–10 haneli rakam olmalı.'] });
    if (!/^\d$/.test(ext)) return send(res, 200, { errors: ['Uzantı hanesi 0–9 arası tek rakam olmalı.'] });
    const before = snap(db.settings); db.settings.gs1Prefix = prefix; db.settings.gs1Ext = ext; await changed();
    await auditDiff(ctxOf(req, u, b), 'settings', 'gs1', 'update', before, db.settings, null);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/products/import' && m === 'POST') {
    const b = await body(req);
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) return send(res, 200, { errors: ['Dosyada ürün satırı bulunamadı.'] });
    if (rows.length > 5000) return send(res, 200, { errors: ['Tek seferde en fazla 5000 ürün aktarılabilir.'] });
    const before = snap(db.products), r = importProducts(rows);
    if (r.errors.length) return send(res, 200, { errors: r.errors.slice(0, 50), errorCount: r.errors.length });
    await changed();
    await auditDiff(ctxOf(req, u, {}), 'product', '*', 'import', { products: before }, { products: db.products }, `${r.created} yeni, ${r.updated} güncellendi`);
    return send(res, 200, { ok: true, created: r.created, updated: r.updated });
  }
  // Ürün kartı: ekle (POST /api/products) veya güncelle (POST /api/products/P3)
  mm = /^\/api\/products(?:\/(P\d+))?$/.exec(p);
  if (mm && m === 'POST') {
    const b = E.productFromApi(await body(req, 50000)); // ERP alan adları (length_cm, gross_weight_kg …) da kabul edilir
    const ex = mm[1] ? db.products.find(x => x.id === mm[1]) : null;
    if (mm[1] && !ex) return send(res, 404, { error: 'Ürün bulunamadı.' });
    const pBefore = snap(ex);
    // form tüm alanları gönderir; ERP gövdesi yalnızca gönderdiği alanları değiştirir (kısmi güncelleme)
    const src = {}; for (const f of E.PRODUCT_FIELDS) if (!b.partial || Object.prototype.hasOwnProperty.call(b, f.k)) src[f.k] = f.t === 'bool' ? !!b[f.k] : b[f.k];
    const d = mergeProduct(ex || {}, src);
    const v = E.validateProduct(d, db.products.filter(x => x !== ex));
    if (v.errors.length) return send(res, 200, { errors: v.errors });
    if (ex) {
      // yüklemesi başlamış araçların planı kayıtlıdır; değişiklik yalnızca başlamamış araçları etkiler
      const busy = db.shipments.filter(s => ['ATANDI', 'HAZIR'].includes(s.status) && s.units.some(u => u.pid === ex.id));
      for (const k of Object.keys(ex)) if (k !== 'id') delete ex[k]; Object.assign(ex, d, { id: ex.id });
      busy.forEach(s => log(s, u.name, `Ürün kartı güncellendi: ${ex.name}. Yükleme planı yeni ölçülerle hesaplanacak.`, 'warn'));
    } else db.products.push(Object.assign({ id: nextProductId() }, d));
    await changed();
    const cur = ex || db.products[db.products.length - 1];
    await auditDiff(ctxOf(req, u, b), 'product', cur.id, ex ? 'update' : 'create', pBefore || {}, cur, null);
    return send(res, 200, { ok: true, id: cur.id, warnings: v.warnings });
  }
  // ERP / WMS için ürün ana verisi (snake_case alan adları, hacim ve birim dönüşüm tablosuyla)
  if (p === '/api/v1/products' && m === 'GET') return send(res, 200, { products: db.products.map(E.productToApi) });
  mm = /^\/api\/v1\/products\/(P\d+)$/.exec(p);
  if (mm && m === 'GET') { const x = db.products.find(y => y.id === mm[1]); return x ? send(res, 200, E.productToApi(x)) : send(res, 404, { error: 'Ürün bulunamadı.' });
  }
  mm = /^\/api\/products\/(P\d+)$/.exec(p);
  if (mm && m === 'DELETE') {
    const ex = db.products.find(x => x.id === mm[1]); if (!ex) return send(res, 404, { error: 'Ürün bulunamadı.' });
    // araç kayıtları (plan, etiket, rapor) ürün kartına bağlıdır: kullanılmış ürün silinmez, pasif yapılır
    const used = db.shipments.filter(s => s.units.some(x => x.pid === ex.id));
    if (used.length) return send(res, 200, { errors: [`${ex.name}: ${used.length} araç kaydında kullanılıyor, silinemez. Yeni siparişlerde görünmemesi için ürün kartında “Pasif” işaretleyin.`] });
    db.products = db.products.filter(x => x !== ex);
    await changed(); await audit(ctxOf(req, u, {}), 'product', ex.id, 'delete', snap(ex), null, null);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/users' && m === 'POST') {
    const b = await body(req);
    const n = String(b.name || '').trim();
    if (!n || !ROLES.includes(b.role) || !/^\d{4,8}$/.test(String(b.pin || ''))) return send(res, 200, { errors: ['Ad, rol ve 4–8 haneli PIN zorunlu.'] });
    if (n.length > 60) return send(res, 200, { errors: ['Ad en fazla 60 karakter olmalı.'] });
    if (b.role === 'ofis' && !isHQ(u)) return send(res, 200, { errors: ['Ofis kullanıcısını yalnızca tesis kısıtı olmayan ofis kullanıcısı oluşturabilir.'] });
    // credBy: PIN'i belirleyen kişi. Hesap sahibi kendi PIN'ini değiştirene kadar bu hesap onay veremez (görev ayrılığı).
    const nu = { id: uid('U'), name: n, role: b.role, pin: hashPin(b.pin), active: true, credBy: u.id };
    if (b.role === 'mt') nu.customers = cleanCustomers(b.customers);
    db.users.push(nu); await changed();
    await audit(ctxOf(req, u, b), 'user', nu.id, 'create', null, userAudit(nu), null);
    return send(res, 200, { ok: true, id: nu.id });
  }
  // Ofis: kullanıcının tüm aktif oturumlarını hemen sonlandır (cihaz kaybı, işten ayrılma vb.)
  mm = /^\/api\/users\/([\w-]+)\/revoke$/.exec(p);
  if (mm && m === 'POST') {
    const t = db.users.find(x => x.id === mm[1]); if (!t) return send(res, 404, { error: 'Bulunamadı' });
    if (t.role === 'ofis' && t.id !== u.id && !isHQ(u)) return send(res, 403, { error: 'Ofis hesaplarını yalnızca tesis kısıtı olmayan ofis kullanıcısı yönetebilir.' });
    const b = await body(req, 10000), n = await revokeSessions(t.id, t.id === u.id ? tokenOf(req) : null);
    await audit(ctxOf(req, u, b), 'session', t.id, 'revoke', { sessions: n }, { sessions: sessionCount(t.id) }, b.reason || 'Ofis oturumları kapattı');
    return send(res, 200, { ok: true, revoked: n });
  }
  mm = /^\/api\/users\/([\w-]+)$/.exec(p);
  if (mm && m === 'POST') {
    const b = await body(req), t = db.users.find(x => x.id === mm[1]);
    if (!t) return send(res, 404, { error: 'Bulunamadı' });
    if (t.role === 'ofis' && t.id !== u.id && !isHQ(u)) return send(res, 200, { errors: ['Ofis hesaplarını yalnızca tesis kısıtı olmayan ofis kullanıcısı yönetebilir.'] });
    if (b.facilities != null && !isHQ(u)) return send(res, 200, { errors: ['Tesis yetkisini yalnızca tesis kısıtı olmayan ofis kullanıcısı değiştirebilir.'] });
    const before = userAudit(snap(t)), ctx = ctxOf(req, u, b);
    if (b.active != null && t.id === u.id) return send(res, 200, { errors: ['Kendi hesabınızı pasifleştiremezsiniz.'] });
    if (b.pin != null && !/^\d{4,8}$/.test(String(b.pin))) return send(res, 200, { errors: ['PIN 4–8 haneli rakam olmalı.'] });
    let revoked = 0;
    if (b.pin != null) {
      t.pin = hashPin(b.pin); t.credBy = u.id; for (const k of [...fails.keys()]) if (k === 'u:' + t.id || k.startsWith('d:' + t.id + ':')) fails.delete(k);
      // PIN değişince eski oturumlar geçersiz olur (kendi PIN'ini değiştiren ofis kullanıcısının bu oturumu kalır)
      revoked += await revokeSessions(t.id, t.id === u.id ? tokenOf(req) : null);
    }
    if (b.active != null) { t.active = !!b.active; if (!t.active) revoked += await revokeSessions(t.id); }
    if (b.customers != null && t.role === 'mt') t.customers = cleanCustomers(b.customers);
    if (b.facilities != null && t.role === 'ofis') {
      const fs = [...new Set((Array.isArray(b.facilities) ? b.facilities : []).map(String))];
      if (fs.some(f => !(db.settings.facilities || []).some(x => x.id === f))) return send(res, 200, { errors: ['Tesis listesi geçersiz.'] });
      if (t.id === u.id && fs.length && !(u.facilities || []).length) return send(res, 200, { errors: ['Kendi tesis yetkinizi kısıtlayamazsınız; başka bir ofis kullanıcısı yapmalı.'] });
      t.facilities = fs;
    }
    await changed();
    await auditDiff(ctx, 'user', t.id, b.pin != null ? 'pin' : b.active != null ? (t.active ? 'activate' : 'deactivate') : 'update', before, userAudit(t), revoked ? `${revoked} oturum kapatıldı` : null);
    return send(res, 200, { ok: true, revoked });
  }
  if (mm && m === 'DELETE') {
    const t = db.users.find(x => x.id === mm[1]); if (!t) return send(res, 404, { error: 'Bulunamadı' });
    if (t.id === u.id) return send(res, 200, { errors: ['Kendi hesabınızı silemezsiniz.'] });
    if (t.role === 'ofis' && !isHQ(u)) return send(res, 200, { errors: ['Ofis hesaplarını yalnızca tesis kısıtı olmayan ofis kullanıcısı yönetebilir.'] });
    // aktif görevi olan personel silinmez; geçmiş kayıtlarda ad olarak kalır
    const busy = [
      ...db.shipments.filter(s => s.loaderId === t.id && !isDone(s) && s.status !== 'BOS').map(s => `${s.plate} (yüklemeci)`),
      ...db.shipments.filter(s => s.driverUserId === t.id && !E.isClosed(s)).map(s => `${s.plate} (şoför)`),
      ...db.pickups.filter(x => x.mtId && x.status === 'TESLIM' && (db.shipments.find(s => s.id === x.shipId) || {}).driverUserId === t.id).map(x => `${x.no} (evrak bekliyor)`)
    ];
    if (busy.length) return send(res, 200, { errors: [`${t.name} silinemez; aktif görevi var: ${[...new Set(busy)].join(', ')}. Önce görevi başka personele aktarın ya da tamamlayın.`] });
    db.users = db.users.filter(x => x !== t);
    await revokeSessions(t.id);
    await audit(ctxOf(req, u, {}), 'user', t.id, 'delete', userAudit(snap(t)), null, null);
    for (const k of [...fails.keys()]) if (k === 'u:' + t.id || k.startsWith('d:' + t.id + ':')) fails.delete(k);
    await changed(); return send(res, 200, { ok: true });
  }
  /* ---- denetim ve kanıt ---- */
  if (p === '/api/audit' && m === 'GET') {
    const q = k => url.searchParams.get(k) || undefined;
    // tesis kısıtlı ofis yalnızca kendi tesisindeki sevkiyatın ya da onay talebinin denetim izini görür
    if (!isHQ(u)) {
      const et = q('entity_type'), ei = q('entity_id'), ap = et === 'approval' && ei && db.approvals.find(x => x.id === ei);
      const okScope = (et === 'shipment' && ei && shipFac(ei) && facScopeOk(u, ei)) || (ap && facScopeOk(u, ap.shipId));
      if (!okScope) return send(res, 403, { error: 'Bu kayıt tüm tesisleri kapsar; yalnızca tesis kısıtı olmayan ofis kullanıcısı görebilir.' });
    }
    const rows = await store.queryAudit({ entity_type: q('entity_type'), entity_id: q('entity_id'), actor_id: q('actor_id'), action: q('action'),
      from: q('from') ? +q('from') : undefined, to: q('to') ? +q('to') : undefined, q: q('q') ? String(q('q')).slice(0, 60) : undefined, limit: q('limit') });
    return send(res, 200, { rows, fails: auditFails });
  }
  if (p === '/api/audit/verify' && m === 'GET') return send(res, 200, await store.verifyAudit());
  if (p === '/api/schema' && m === 'GET') return send(res, 200, { store: await store.schemaInfo(), data: db.schema || null });
  mm = /^\/api\/seal-events\/([\w-]+)$/.exec(p);
  if (mm && m === 'GET') return facScopeOk(u, mm[1]) ? send(res, 200, { events: await store.sealEventsOf(mm[1]) }) : send(res, 403, { error: 'Bu tesis için yetkiniz yok.' });
  // Fotoğraf doğrulama: saklanan dosyanın SHA-256'sı yeniden hesaplanır; kayıttaki özet ve denetim kaydıyla karşılaştırılır
  mm = /^\/api\/photos\/([\w-]+)\/verify$/.exec(p);
  if (mm && m === 'GET') {
    const id = mm[1], meta = await store.getPhotoMeta(id), ph = await store.getPhoto(id);
    if (!ph) return send(res, 404, { error: 'Fotoğraf bulunamadı.' });
    const owner = meta && meta.owner_id;
    if (owner && shipFac(owner) && !facScopeOk(u, owner)) return send(res, 403, { error: 'Bu tesis için yetkiniz yok.' });
    const now = sha256(ph.buf), au = (await store.queryAudit({ entity_type: 'photo', entity_id: id, limit: 5 })).find(r => r.action === 'upload');
    const refs = db.shipments.flatMap(s => [...s.photos, ...(s.photosVoid || []), s.weigh, s.weighPending, s.sealCheck, ...s.units.map(x => x.issue), ...(s.sealEvents || []).map(e => e.photo_url && { url: e.photo_url, sha256: e.photo_sha256 })]
      .filter(x => x && x.url === '/photos/' + id)).concat(db.pickups.flatMap(pk => (pk.docs || []).flatMap(d => d.pages)).filter(x => x.url === '/photos/' + id));
    const stored = meta && meta.sha256, rec = refs[0] && refs[0].sha256, aud = au && au.new_values && au.new_values.sha256;
    const okAll = (!stored || stored === now) && (!rec || rec === now) && (!aud || aud === now);
    return send(res, 200, { id, ok: okAll, sha256: now, stored: stored || null, record: rec || null, audit: au ? { id: au.id, t: au.t, hash: au.hash, sha256: aud, actor: au.actor_name } : null,
      serverTs: meta && meta.server_ts || null, clientTs: meta && meta.client_ts || null, uploader: meta && meta.uploader_id || null, size: ph.buf.length, legacy: !!(meta && meta.legacy) });
  }
  if (p === '/api/export' && m === 'GET') {
    if (!isHQ(u)) return send(res, 403, { error: 'Tam yedek tüm tesisleri kapsar; yalnızca tesis kısıtı olmayan ofis kullanıcısı alabilir.' });
    const out = Object.assign({}, db, { users: db.users.map(pubUser), settings: INT.scrub(db.settings), exportedAt: new Date().toISOString() });
    return send(res, 200, out, { 'Content-Disposition': `attachment; filename="yoyo-kayitlar-${new Date().toISOString().slice(0, 10)}.json"` });
  }
  return send(res, 404, { error: 'Bilinmeyen istek' });
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/photos/')) {
      if (!currentUser(req)) { res.writeHead(401); return res.end('Oturum açın'); }
      const ph = await store.getPhoto(path.basename(url.pathname).replace(/\.(jpe?g|png|webp)$/i, ''));
      if (!ph) { res.writeHead(404); return res.end('Bulunamadı'); }
      res.writeHead(200, { 'Content-Type': ph.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.end(ph.buf);
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.join(PUB, rel);
    if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
    return serveFile(res, file, { 'Cache-Control': 'no-cache' });
  } catch (e) {
    console.error(e.saveFail ? 'Kayıt hatası: ' + (e.cause && e.cause.message) : e);
    // sistem hataları (kayıt, dosya, veritabanı) istemciye iç ayrıntı vermeden 503 olarak döner; istemci işlemi yeniden dener
    if (!res.headersSent) {
      if (e.saveFail || typeof e.code === 'string') send(res, 503, { error: e.saveFail ? e.message : 'Sunucu geçici olarak işlem yapamıyor. Lütfen tekrar deneyin.', retry: true });
      else send(res, 400, { error: e.message });
    }
  }
}

/* ---------- canlı kullanım: örnek verileri temizle ----------
   YOYO_SEED_DEMO=0 iken her açılışta çalışır; yalnızca hiç dokunulmamış örnek kayıtları siler:
   - örnek plakalı, ATANDI durumunda, tek barkodu bile okutulmamış araçlar
   - PIN'i hâlâ varsayılan (1111/2222/3333) olan örnek personel (kayıtlarda adı geçiyorsa silinmez, pasifleşir) */
async function purgeDemo() {
  const plates = ['34 YYO 101', '06 YYO 202'];
  const keep = db.shipments.filter(s => !(plates.includes(s.plate) && s.status === 'ATANDI' && !s.units.some(x => x.scanned)));
  const removedShips = db.shipments.length - keep.length;
  db.shipments = keep;
  let removedUsers = 0, deactivated = 0;
  for (const [id, pin] of [['U2', '1111'], ['U3', '2222'], ['U4', '3333'], ['U5', '4444']]) {
    const u = db.users.find(x => x.id === id);
    if (!u || !checkPin(pin, u.pin)) continue;
    if (db.shipments.some(s => s.loaderId === id || s.driverUserId === id)) { if (u.active) { u.active = false; deactivated++; } }
    else { db.users = db.users.filter(x => x !== u); removedUsers++; }
    await store.deleteSessionsOf(id);
  }
  if (removedShips || removedUsers || deactivated) {
    await store.save(db);
    console.log(`Örnek veriler temizlendi: ${removedShips} araç, ${removedUsers} personel silindi, ${deactivated} personel pasifleştirildi.`);
  }
}

/* ---------- başlat ---------- */
const cert = path.join(DATA, 'cert.pem'), key = path.join(DATA, 'key.pem');
const useTLS = fs.existsSync(cert) && fs.existsSync(key);
const server = useTLS ? https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, handler) : http.createServer(handler);
async function main() {
  const applied = await store.init();
  if (applied && applied.length) console.log(`Şema sürümleri uygulandı: ${applied.join(', ')}`);
  db = await store.load();
  if (!db) { db = seed(); db.approvals = [];
    for (const s of db.shipments) { s.forkliftIds = db.users.filter(u => u.role === 'forklift').map(u => u.id); await sealEvent(s, SYS, 'ATANDI', { no: s.seal, type: s.sealType, at: 'ofis' }); }
    await store.save(db); }
  db.settings = Object.assign({}, DEFAULT_SETTINGS, db.settings);
  db.settings.label = Object.assign({}, DEFAULT_SETTINGS.label, db.settings.label);
  db.settings.route = Object.assign({}, E.ROUTE_DEF, db.settings.route);
  if (!Array.isArray(db.pickups)) db.pickups = [];
  if (!Array.isArray(db.approvals)) db.approvals = [];
  if (!Array.isArray(db.trash)) db.trash = [];
  await migrateData();
  for (const o of await store.loadOps(Date.now() - 7 * 24 * 3600 * 1000)) ops.set(o.op_id, o);
  // YOYO_ADMIN_PIN tanımlıysa ofis yöneticisi PIN'i her açılışta bu değere eşitlenir
  if (ENV_PIN) { const a = db.users.find(u => u.id === 'U1'); if (a && !checkPin(ENV_PIN, a.pin)) { a.pin = hashPin(ENV_PIN); a.active = true; await store.save(db); } }
  if (!SEED_DEMO) await purgeDemo();
  for (const x of await store.loadSessions()) if (x.exp > Date.now()) sessions.set(x.hash, { uid: x.uid, exp: x.exp });
  console.log(`Depo: ${store.name} · Ofis Yöneticisi PIN kaynağı: ${ENV_PIN ? 'YOYO_ADMIN_PIN (' + ENV_PIN.length + ' hane)' : 'varsayılan'}`);
  server.listen(PORT, '0.0.0.0', () => {
  const proto = useTLS ? 'https' : 'http';
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`\nYOYO çalışıyor (${proto}).`);
  console.log(`  Bu bilgisayardan:  ${proto}://localhost:${PORT}`);
  ips.forEach(ip => console.log(`  Depodaki cihazlar: ${proto}://${ip}:${PORT}`));
  console.log(`  ${process.env.DATABASE_URL ? "Veri:              PostgreSQL" : "Veri klasörü:      " + DATA}\n  Durdurmak için Ctrl+C\n`);
});
}
main().catch(e => { console.error('Başlatılamadı:', e.message); process.exit(1); });
