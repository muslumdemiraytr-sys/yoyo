'use strict';
/* =========================================================
   YOYO – Yükleme ve Operasyon Yönetim Platformu · Sunucu
   Bağımlılıksız Node.js (v18+) sunucusu:
   - Kalıcı depo (store.js): DATABASE_URL varsa PostgreSQL, yoksa data/ klasörü
   - Fotoğraf kanıtları SHA-256 parmak iziyle saklanır
   - Canlı güncelleme: Server-Sent Events (/api/events)
   - Rol tabanlı yetki: ofis / yuklemeci / forklift / sofor (PIN ile giriş)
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
const { sha256 } = require('./store');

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
const DEFAULT_SETTINGS = { gs1Prefix: '', gs1Ext: '0', ssccNext: 1, depot: null, route: Object.assign({}, E.ROUTE_DEF), autoAssign: false, pickupNext: 1,
  label: { size: '100x150', method: 'tarayici', darkness: 0 } };
const ROLES = ['ofis', 'yuklemeci', 'forklift', 'sofor', 'mt'];

/* ---------- veri ---------- */
function seed() {
  const d = {
    products: [
      { id: 'P1', name: 'Deterjan Paleti', l: 120, w: 80, h: 140, kg: 650, stack: true, fragile: false, adr: '' },
      { id: 'P2', name: 'Cam Şişe Paleti', l: 120, w: 80, h: 120, kg: 420, stack: false, fragile: true, adr: '' },
      { id: 'P3', name: 'Boya / Tiner Paleti', l: 120, w: 80, h: 110, kg: 520, stack: false, fragile: false, adr: '3' },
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
  d.shipments.push(newShipment(d, { plate: '34 YYO 101', vtype: 'tir', loaderId: 'U2', seal: 'MH-778201', tare: 14500,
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

function newShipment(d, x, actor) {
  const units = [];
  x.orders.forEach(o => { let n = 1; o.lines.forEach(l => { for (let i = 0; i < l.qty; i++) {
    const sscc = Array.isArray(l.ssccs) && l.ssccs[i] ? scanKey(l.ssccs[i]) : allocSSCC(d);
    units.push(Object.assign({ code: `${norm(o.no)}-${String(n++).padStart(3, '0')}`, pid: l.pid, order: norm(o.no), scanned: null, loaded: null }, sscc ? { sscc } : {}));
  } }); });
  const loader = d.users.find(u => u.id === x.loaderId);
  const s = {
    id: uid('S'), plate: norm(x.plate), vtype: x.vtype, loaderId: x.loaderId, loader: loader ? loader.name : '?', seal: norm(x.seal),
    tare: +x.tare || VT[x.vtype].tare,
    orders: x.orders.map(o => Object.assign(E.cleanOrderInfo(o), { no: norm(o.no), customer: String(o.customer || '').trim(), lines: o.lines.map(l => Object.assign({ pid: l.pid, qty: +l.qty }, E.cleanLineInfo(l))) })),
    info: E.cleanInfo(x.info),
    gs1: units.some(u => u.sscc),
    units, status: 'ATANDI', plan: null, step: 0, photos: [], weigh: null, sealCheck: null, errors: 0, log: [], times: { created: Date.now() }
  };
  s.log.push({ t: Date.now(), who: actor, msg: `Araç atandı: ${s.plate} → ${s.loader}, ${units.length} birim.`, type: 'info' });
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
  const magic = buf.subarray(0, 4).toString('hex');
  if (!(magic.startsWith('ffd8') || magic === '89504e47' || magic === '52494646')) throw new Error('Dosya bir fotoğraf değil');
  return { mime: 'image/' + m[1], buf };
}
// Fotoğrafı kalıcı depoya yazar; adres ve SHA-256 parmak izi döner
async function savePhoto(s, tag, dataUrl) {
  const { mime, buf } = parsePhoto(dataUrl);
  const id = `${s.id}-${tag}-${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  const r = await store.putPhoto(id, s.id, mime, buf);
  return { url: '/photos/' + id, sha256: r.sha256 };
}
const P = id => db.products.find(p => p.id === id) || { name: '?', kg: 0 };
const log = (s, who, msg, type = 'info') => s.log.push({ t: Date.now(), who, msg, type });
const ok = msg => ({ type: 'ok', msg }), err = msg => ({ type: 'err', msg }), warn = msg => ({ type: 'warn', msg });

/* ---------- araç ataması ek bilgileri ---------- */
const todayTR = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const hasAdr = orders => (orders || []).some(o => (o.lines || []).some(l => { const p = db.products.find(x => x.id === l.pid); return p && p.adr; }));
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
const pubOrder = o => { const c = Object.assign({}, o); OPRIV.forEach(k => delete c[k]); return c; };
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
function view(u) {
  let sh = db.shipments;
  if (u.role === 'yuklemeci') sh = sh.filter(s => s.loaderId === u.id);
  else if (u.role === 'forklift') sh = sh.filter(s => s.status === 'YUKLENIYOR');
  else if (u.role === 'sofor') sh = sh.filter(s => s.driverUserId === u.id);
  // Mühür numarası sahada fiziksel mühürden okunmalı: ofis dışındakilere gösterilmez
  // Kişisel ve ticari bilgiler (TCKN, VKN, ofis notu) yalnızca ofiste kalır (KVKK)
  if (u.role !== 'ofis') sh = sh.map(s => {
    const info = pubInfo(s.info || {}); if (!isDone(s)) delete info.seal2;
    // şoför teslim alacak kişiye ulaşabilmeli: kendi aracındaki siparişlerin iletişim bilgisi gösterilir
    return Object.assign({}, s, { seal: isDone(s) ? s.seal : null, info, orders: u.role === 'sofor' ? s.orders : s.orders.map(pubOrder) });
  });
  if (u.role === 'mt') sh = [];
  const ids = new Set(sh.map(s => s.id));
  const pickups = u.role === 'ofis' ? db.pickups : u.role === 'mt' ? db.pickups.filter(p => p.mtId).map(mtPickup) : db.pickups.filter(p => ids.has(p.shipId));
  return { me: pubUser(u), products: db.products, users: db.users.map(pubUser), shipments: sh, pickups, version, demo: DEMO,
    settings: { depot: db.settings.depot, route: db.settings.route, autoAssign: db.settings.autoAssign, label: db.settings.label,
      road: process.env.YOYO_ROAD !== '0', geocode: process.env.YOYO_GEOCODE !== '0',
      // Google harita katmanı: Render'da GOOGLE_MAPS_KEY tanımlıysa (tarayıcı anahtarıdır; Google Cloud'da alan adıyla kısıtlayın)
      mapKey: ['ofis', 'sofor', 'mt'].includes(u.role) ? (process.env.GOOGLE_MAPS_KEY || '') : '' },
    gs1: u.role === 'ofis' ? { prefix: db.settings.gs1Prefix, ext: db.settings.gs1Ext, next: db.settings.ssccNext } : undefined };
}

/* ---------- ofis doğrulaması ---------- */
function validateNew(d) {
  const e = [];
  if (!String(d.plate || '').trim()) e.push('Plaka girin.');
  if (!String(d.seal || '').trim()) e.push('Mühür numarası girin.');
  if (!VT[d.vtype]) e.push('Araç tipi geçersiz.');
  const ld = db.users.find(u => u.id === d.loaderId && u.role === 'yuklemeci' && u.active);
  if (!ld) e.push('Geçerli bir yüklemeci seçin.');
  if (!Array.isArray(d.orders) || !d.orders.length) e.push('En az bir sipariş girin.');
  else {
    const nos = d.orders.map(o => norm(o.no));
    if (nos.some(n => !n)) e.push('Her siparişin numarası olmalı.');
    if (new Set(nos).size !== nos.length) e.push('Sipariş numaraları tekrar ediyor.');
    const used = new Set(db.shipments.flatMap(s => s.orders.map(o => o.no)));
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
  if (db.shipments.some(s => s.plate === norm(d.plate) && !isDone(s))) e.push('Bu plakanın tamamlanmamış bir görevi var.');
  if (usedSeals().has(norm(d.seal))) e.push('Bu mühür numarası daha önce kullanılmış.');
  if (d.info != null && (typeof d.info !== 'object' || Array.isArray(d.info))) e.push('Araç bilgileri geçersiz.');
  else e.push(...infoErrors(E.cleanInfo(d.info), { plate: d.plate, seal: d.seal, adr: hasAdr(d.orders) }));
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
  if (!o.adr) o.adr = ''; o.stack = !!o.stack; o.fragile = !!o.fragile;
  return o;
}
function importProducts(rows) {
  const errors = [], plan = [], seenSku = new Set(), seenName = new Set(), seenG = new Set();
  rows.forEach((x, i) => {
    if (!x || typeof x !== 'object') return;
    const line = `Satır ${+x.row || i + 2}`;
    const sku = String(x.sku || '').trim().toUpperCase().slice(0, 64), name = String(x.name || '').trim().slice(0, 120);
    if (!name && !sku) return errors.push(`${line}: ürün adı boş.`);
    if (sku) { if (seenSku.has(sku)) return errors.push(`${line}: ${sku} stok kodu dosyada tekrar ediyor.`); seenSku.add(sku); }
    else { const k = nameKey(name); if (seenName.has(k)) return errors.push(`${line}: "${name}" dosyada tekrar ediyor (stok kodu ekleyin).`); seenName.add(k); }
    const ex = (sku && db.products.find(p => p.sku === sku)) || (!sku && db.products.find(p => nameKey(p.name) === nameKey(name))) || null;
    const src = Object.assign({}, x); delete src.row; if (!name) delete src.name;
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
  const pl = E.makePlan(s.units, db.products, s.vtype, next);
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
  db.shipments.filter(s => s.status !== 'BOS').forEach(s => { if (E.hasLoc(s.pos)) pts.push(s.pos); s.orders.forEach(o => { if (!o.delivered && E.hasLoc(o)) pts.push(o); }); });
  db.pickups.filter(p => ['BEKLIYOR', 'ATANDI', 'ALINDI'].includes(p.status)).forEach(p => { if (E.hasLoc(p)) pts.push(p); if (p.dlat != null) pts.push({ lat: p.dlat, lng: p.dlng }); });
  (extra || []).forEach(p => { if (E.hasLoc(p)) pts.push(p); });
  return pts;
}
const geoCache = new Map();

/* ---------- saha işlemleri ---------- */
const ACTIONS = {
  scan: { roles: ['yuklemeci'], fn(s, u, b) {
    if (s.status !== 'ATANDI') return warn('Bu araçta barkod doğrulama aşaması tamamlandı.');
    const code = scanKey(b.code); if (!code) return err('Barkod boş.');
    const un = unitBy(s, code);
    if (!un) {
      const other = db.shipments.find(x => x !== s && unitBy(x, code));
      s.errors++;
      const m = other ? `HATA: ${code} başka araca ait (${other.plate}). Bu araca yüklenmemeli!` : `HATA: ${code} bu aracın siparişlerinde yok.`;
      log(s, u.name, m, 'err'); return err(m);
    }
    if (un.removed) { s.errors++; log(s, u.name, `Çıkarılmış birim okutuldu: ${unitName(un)}`, 'err'); return err(`HATA: ${un.code} ofis tarafından araçtan çıkarıldı. Bu araca yüklenmemeli!`); }
    if (un.issue) return warn(`${un.code} için bildirilen sorun ofis kararını bekliyor.`);
    if (un.scanned) return warn(`${un.code} zaten okutuldu.`);
    un.scanned = Date.now(); s.times.prepStart = s.times.prepStart || Date.now();
    log(s, u.name, `Barkod doğrulandı: ${unitName(un)}`, 'ok');
    if (live(s).every(x => x.scanned)) {
      s.status = 'HAZIR'; s.times.prepDone = Date.now();
      log(s, u.name, 'Tüm ürünler hazırlık alanında doğrulandı.', 'ok');
      return ok('Tüm ürünler doğrulandı. “Yükler Burada” onayını verebilirsiniz.');
    }
    return ok(`✓ ${un.code} · ${P(un.pid).name}`);
  } },
  start: { roles: ['yuklemeci'], fn(s, u) {
    if (s.status !== 'HAZIR') return err('Tüm ürünler doğrulanmadan yükleme başlatılamaz.');
    if (openIssues(s).length) return err('Ofis kararı bekleyen sorun var. Karar verilmeden yükleme başlatılamaz.');
    const p = E.makePlan(s.units, db.products, s.vtype, s.orders);
    if (p.unplaced || p.overweight) return err('Plan oluşturulamadı: ' + p.warnings.join(' '));
    s.plan = p; s.status = 'YUKLENIYOR'; s.step = 0; s.times.loadStart = Date.now();
    log(s, u.name, `“Yükler Burada” onayı verildi. Yükleme planı: ${p.stats.stacks} istif, taban ${pct(p.stats.floor)}, hacim ${pct(p.stats.volume)}.`, 'ok');
    return ok('Yükleme planı aktif. Önce boş aracın fotoğrafını çekin.');
  } },
  place: { roles: ['forklift', 'yuklemeci'], fn(s, u, b) {
    if (s.status !== 'YUKLENIYOR') return err('Araç yükleme aşamasında değil.');
    if (E.pendingPhoto(s)) return err('Önce istenen fotoğrafı ekleyin.');
    const cur = s.plan.seq[s.step]; if (!cur) return warn('Tüm yükler zaten yerleştirildi.');
    const cu = s.units.find(x => x.code === cur.code);
    if (cu && cu.issue) return err(`${cur.code} için bildirilen sorun ofis kararını bekliyor.`);
    const code = scanKey(b.code), un = unitBy(s, code);
    if (un && un.code === cur.code) {
      un.loaded = Date.now(); s.step++;
      log(s, u.name, `Yerleştirildi: ${unitName(un)} → sıra ${cur.row}, ${cur.side}, kat ${cur.layer}`, 'ok');
      if (s.step >= s.plan.seq.length) log(s, u.name, 'Tüm yükler plana uygun yerleştirildi.', 'ok');
      return ok(`✓ ${un.code} yerleştirildi`);
    }
    // Aynı yükün tekrar okutulması (ör. çevrimdışı kuyruktan yeniden gönderim) hata sayılmaz
    if (un && un.loaded) return warn(`${un.code} zaten yüklendi.`);
    s.errors++;
    const m = !un ? `HATA: ${code} bu araca ait değil!` : `SIRA DIŞI: önce ${cur.code} yüklenmeli.`;
    log(s, u.name, m + ` (okutulan: ${code})`, 'err'); return err(m);
  } },
  photo: { roles: ['forklift', 'yuklemeci'], async fn(s, u, b) {
    if (s.status !== 'YUKLENIYOR') return err('Araç yükleme aşamasında değil.');
    const st = E.pendingPhoto(s);
    if (!st || st.id !== b.stage) return warn('Bu aşama için fotoğraf beklenmiyor.');
    const ph = await savePhoto(s, st.id, b.data);
    if (E.pendingPhoto(s) !== st) { const again = E.pendingPhoto(s); if (!again || again.id !== st.id) return warn('Bu fotoğraf başka bir cihazdan zaten eklendi.'); }
    s.photos.push({ id: s.id + '-' + st.id, stage: st.id, name: st.name, url: ph.url, sha256: ph.sha256, t: Date.now(), who: u.name });
    log(s, u.name, `Fotoğraf kanıtı eklendi: ${st.name}`, 'ok');
    return ok(`Fotoğraf kaydedildi: ${st.name}`);
  } },
  close: { roles: ['yuklemeci'], fn(s, u) {
    if (s.status !== 'YUKLENIYOR' || s.step < s.plan.seq.length) return err('Tüm yükler yerleştirilmeden görev kapatılamaz.');
    if (E.pendingPhoto(s)) return err('Son yükleme fotoğrafı eksik.');
    s.status = 'YUKLENDI'; s.times.loadDone = Date.now();
    log(s, u.name, 'Yükleme görevi kapatıldı, araç kantara yönlendirildi.', 'ok');
    return ok('Görev kapatıldı. Araç kantara gidiyor.');
  } },
  weigh: { roles: ['yuklemeci'], async fn(s, u, b) {
    if (s.status !== 'YUKLENDI') return err('Araç kantar aşamasında değil.');
    const kg = +b.kg; if (!(kg > 0)) return err('Kantar ağırlığını girin.');
    if (!b.photo) return err('Kantar fotoğrafı zorunlu.');
    const exp = s.tare + live(s).reduce((a, x) => a + P(x.pid).kg, 0), diff = (kg - exp) / exp, note = String(b.note || '').trim();
    if (Math.abs(diff) > TOL && !note) return err(`Sapma ${fmt(diff * 100)}% (tolerans ±${TOL * 100}%). Devam etmek için açıklama yazın veya yükü kontrol edin.`);
    const ph = await savePhoto(s, 'kantar', b.photo);
    if (s.status !== 'YUKLENDI') return warn('Kantar sonucu başka bir cihazdan zaten kaydedildi.');
    s.weigh = { kg, expected: exp, diff, url: ph.url, sha256: ph.sha256, note, t: Date.now(), who: u.name }; s.status = 'TARTILDI'; s.times.weighed = Date.now();
    log(s, u.name, `Kantar: ${fmt(kg)} kg (beklenen ${fmt(exp)}, sapma ${fmt(diff * 100)}%)${note ? ' · Not: ' + note : ''}`, Math.abs(diff) > TOL ? 'warn' : 'ok');
    return ok('Kantar sonucu kaydedildi.');
  } },
  seal: { roles: ['yuklemeci'], async fn(s, u, b) {
    if (s.status !== 'TARTILDI') return err('Araç mühür aşamasında değil.');
    const no = norm(b.no); if (!no) return err('Mühür numarasını okutun veya girin.');
    if (no !== s.seal) { s.errors++; log(s, u.name, `Hatalı mühür numarası girildi: ${no}`, 'err'); return err(`HATA: ${no} bu araca verilen mühür değil. Ofisle iletişime geçin.`); }
    if (!b.photo) return err('Mühür fotoğrafı zorunlu.');
    const ph = await savePhoto(s, 'muhur', b.photo);
    if (s.status !== 'TARTILDI') return warn('Mühür başka bir cihazdan zaten kaydedildi.');
    s.sealCheck = { no, url: ph.url, sha256: ph.sha256, t: Date.now(), who: u.name }; s.status = 'SEVK'; s.times.sealed = Date.now();
    log(s, u.name, `Mühür ${no} doğrulandı ve takıldı. Araç SEVKE HAZIR.`, 'ok');
    return ok(`✓ ${s.plate} sevke hazır.`);
  } },

  /* ---------- istisnalar ---------- */
  // Saha: bir birim için sorun bildir (hasarlı / eksik). Birim ofis kararına kadar ilerleyemez.
  issue: { roles: ['yuklemeci', 'forklift'], async fn(s, u, b) {
    if (!['ATANDI', 'HAZIR', 'YUKLENIYOR'].includes(s.status)) return err('Bu aşamada sorun bildirilemez.');
    const un = unitBy(s, scanKey(b.code));
    if (!un || un.removed) return err('Birim bu araçta bulunamadı.');
    if (un.loaded) return err(`${un.code} zaten araca yüklendi.`);
    if (un.issue) return warn(`${un.code} için zaten açık bir sorun var.`);
    if (!ISSUE[b.type]) return err('Sorun türünü seçin.');
    const note = String(b.note || '').trim().slice(0, 300);
    if (b.type === 'diger' && !note) return err('“Diğer” için açıklama yazın.');
    const ph = b.photo ? await savePhoto(s, 'sorun', b.photo) : null;
    if (un.issue || un.removed) return warn('Bu birim için başka bir cihazdan işlem yapıldı.');
    un.issue = { type: b.type, note, who: u.name, t: Date.now(), url: ph && ph.url, sha256: ph && ph.sha256 };
    if (un.scanned && s.status !== 'YUKLENIYOR') un.scanned = null;
    if (s.status === 'HAZIR') s.status = 'ATANDI';
    log(s, u.name, `SORUN: ${unitName(un)} · ${ISSUE[b.type]}${note ? ' · ' + note : ''}`, 'warn');
    return warn(`${un.code} için sorun bildirildi. Ofis kararı bekleniyor.`);
  } },
  // Ofis: soruna karar ver. remove = araçtan çıkar, ok = sorun giderildi (yenisi kondu / bulundu)
  resolve: { roles: ['ofis'], fn(s, u, b) {
    const un = s.units.find(x => x.code === b.code);
    if (!un || !un.issue || un.removed) return warn('Bu birim için açık sorun yok.');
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
    delete un.issue;
    if (s.status === 'ATANDI' && live(s).every(x => x.scanned)) { s.status = 'HAZIR'; s.times.prepDone = Date.now(); log(s, u.name, 'Tüm ürünler hazırlık alanında doğrulandı.', 'ok'); }
    if (s.status === 'YUKLENIYOR' && s.step >= s.plan.seq.length) log(s, u.name, 'Tüm yükler plana uygun yerleştirildi.', 'ok');
    return ok(b.decision === 'remove' ? `${un.code} araçtan çıkarıldı.` : `${un.code} için devam kararı verildi.`);
  } },
  // Ofis: yükleme başlamadan araç bilgilerini düzenle
  edit: { roles: ['ofis'], fn(s, u, b) {
    if (!['ATANDI', 'HAZIR'].includes(s.status)) return err('Yükleme başladıktan sonra araç bilgileri değiştirilemez. Önce yüklemeyi geri alın.');
    const plate = norm(b.plate), seal = norm(b.seal), vtype = b.vtype, tare = +b.tare || (VT[vtype] && VT[vtype].tare);
    const ld = db.users.find(x => x.id === b.loaderId && x.role === 'yuklemeci' && x.active);
    const e = [];
    if (!plate) e.push('Plaka girin.'); if (!seal) e.push('Mühür numarası girin.'); if (!VT[vtype]) e.push('Araç tipi geçersiz.'); if (!ld) e.push('Geçerli bir yüklemeci seçin.');
    if (db.shipments.some(x => x !== s && x.plate === plate && !isDone(x))) e.push('Bu plakanın tamamlanmamış başka bir görevi var.');
    if (usedSeals(s).has(seal)) e.push('Bu mühür numarası başka bir araçta kullanılmış.');
    const info = b.info === undefined ? (s.info || {}) : E.cleanInfo(b.info);
    // Plaka biçimi yalnızca plaka değiştiyse denetlenir (eski kayıtlar bozulmasın)
    if (b.info !== undefined || plate !== s.plate) e.push(...infoErrors(info, { plate: plate !== s.plate ? plate : '', seal, adr: hasAdr(s.orders) }, s));
    const oInfo = {};
    if (b.orderInfo && typeof b.orderInfo === 'object') for (const o of s.orders) {
      const x = b.orderInfo[o.no]; if (!x || typeof x !== 'object') continue;
      oInfo[o.no] = { info: E.cleanOrderInfo(x), lines: o.lines.map((l, i) => Array.isArray(x.lines) ? E.cleanLineInfo(x.lines[i]) : E.cleanLineInfo(l)) };
    }
    // düzenleme sonrası siparişler: kurallar ve plan bunlarla denetlenir
    const nextOrders = s.orders.map(o => { const x = oInfo[o.no]; if (!x) return o;
      return Object.assign({}, x.info, { no: o.no, customer: o.customer, lines: o.lines.map((l, i) => Object.assign({ pid: l.pid, qty: l.qty }, x.lines[i])) }); });
    if (Object.keys(oInfo).length) e.push(...orderErrors(nextOrders));
    if (!e.length) { const p = E.makePlan(s.units, db.products, vtype, nextOrders); if (p.unplaced || p.overweight) e.push('Araç kapasitesi yetersiz: ' + p.warnings.join(' ')); }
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
    if (!ch.length) return warn('Değişiklik yok.');
    Object.assign(s, { plate, vtype, loaderId: ld.id, loader: ld.name, seal, tare, info });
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
    if (s.status === 'ATANDI' && live(s).every(x => x.scanned) && s.units.some(x => x.scanned)) { s.status = 'HAZIR'; s.times.prepDone = Date.now(); }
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
    s.status = 'HAZIR';
    log(s, u.name, `YÜKLEME GERİ ALINDI: ${reason} (${n} yerleştirilmiş birim boşaltılacak; fotoğraflar arşivlendi).`, 'err');
    return ok('Yükleme geri alındı. Araç bilgilerini düzenleyip yüklemeyi yeniden başlatabilirsiniz.');
  } },

  /* ---------- dağıtım (V2) ---------- */
  // Ofis: araca şoför ata (şoför kendi ekranında rotayı görür)
  setDriver: { roles: ['ofis'], fn(s, u, b) {
    if (s.status === 'BOS') return err('Boşaltılmış araca şoför atanamaz.');
    const d = b.driverUserId ? db.users.find(x => x.id === b.driverUserId && x.role === 'sofor' && x.active) : null;
    if (b.driverUserId && !d) return err('Geçerli bir şoför seçin.');
    if ((s.driverUserId || null) === (d ? d.id : null)) return warn('Değişiklik yok.');
    s.driverUserId = d ? d.id : null; s.driver = d ? d.name : null;
    log(s, u.name, d ? `Şoför atandı: ${d.name}.` : 'Şoför ataması kaldırıldı.', 'info');
    return ok(d ? `${d.name} şoför olarak atandı.` : 'Şoför ataması kaldırıldı.');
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
    s.status = 'YOLDA'; s.times.departed = Date.now(); s.pos = hasLoc(db.settings.depot) ? { lat: db.settings.depot.lat, lng: db.settings.depot.lng } : null;
    log(s, u.name, 'Araç depodan çıktı, dağıtımda.', 'ok');
    return ok(`${s.plate} dağıtımda.`);
  } },
  // Şoför / ofis: sipariş teslim edildi
  deliver: { roles: ['ofis', 'sofor'], fn(s, u, b) {
    if (!['SEVK', 'YOLDA'].includes(s.status)) return err('Araç dağıtımda değil.');
    const o = s.orders.find(x => x.no === norm(b.no)); if (!o) return err('Sipariş bu araçta değil.');
    if (o.delivered) return warn(`${o.no} zaten teslim edildi.`);
    if (s.status === 'SEVK') { s.status = 'YOLDA'; s.times.departed = Date.now(); log(s, u.name, 'Araç dağıtımda (ilk teslimatla).', 'info'); }
    const note = String(b.note || '').trim().slice(0, 300);
    o.delivered = { t: Date.now(), who: u.name, note };
    if (hasLoc(o)) s.pos = { lat: o.lat, lng: o.lng };
    log(s, u.name, `TESLİM: ${o.no} · ${o.shipToName || o.customer}${note ? ' · ' + note : ''}`, 'ok');
    const left = s.orders.filter(x => !x.delivered).length;
    return ok(left ? `${o.no} teslim edildi. Kalan ${left} teslimat.` : `${o.no} teslim edildi. Tüm teslimatlar tamam.`);
  } },
  // Şoför / ofis: alım noktasında yük araca alındı. Mühürlü araçta yeni mühür numarası zorunlu.
  pickup: { roles: ['ofis', 'sofor'], fn(s, u, b) {
    const p = db.pickups.find(x => x.id === b.pid && x.shipId === s.id);
    if (!p || p.status !== 'ATANDI') return err('Bu araca atanmış bekleyen alım yok.');
    if (!['SEVK', 'YOLDA'].includes(s.status)) return err('Araç dağıtımda değil.');
    // sevk edilen araç her zaman mühürlüdür
    const ns = norm(b.newSeal), note = String(b.note || '').trim().slice(0, 300);
    if (!ns) return err('Araç mühürlü: alımdan sonra takılan yeni mühür numarasını girin.');
    if (ns && (usedSeals().has(ns) || (s.reseals || []).some(r => r.no === ns))) return err('Bu mühür numarası daha önce kullanılmış.');
    if (s.status === 'SEVK') { s.status = 'YOLDA'; s.times.departed = Date.now(); }
    const old = (s.reseals && s.reseals.length) ? s.reseals[s.reseals.length - 1].no : s.seal;
    if (ns) s.reseals = (s.reseals || []).concat([{ old, no: ns, t: Date.now(), who: u.name, at: p.no }]);
    p.status = 'ALINDI'; p.pickedAt = Date.now(); p.log.push({ t: Date.now(), who: u.name, msg: `Alındı (${s.plate})${ns ? ' · yeni mühür ' + ns : ''}${note ? ' · ' + note : ''}` });
    if (hasLoc(p)) s.pos = { lat: p.lat, lng: p.lng };
    log(s, u.name, `ALIM: ${p.no} · ${p.customer} · ${p.qty} parça, ${fmt(E.pickupLoad(p, VT[s.vtype]).kg)} kg${ns ? ` · mühür ${old} → ${ns}` : ''}${note ? ' · ' + note : ''}`, 'ok');
    return ok(`${p.no} araca alındı.${ns ? ' Yeni mühür ' + ns + ' kaydedildi.' : ''}`);
  } },
  // Şoför / ofis: alınan yük varış adresine (ya da depoya) bırakıldı
  drop: { roles: ['ofis', 'sofor'], fn(s, u, b) {
    const p = db.pickups.find(x => x.id === b.pid && x.shipId === s.id);
    if (!p || p.status !== 'ALINDI') return err('Bu araçta teslim edilecek alınmış yük yok.');
    p.status = 'TESLIM'; p.droppedAt = Date.now(); p.log.push({ t: Date.now(), who: u.name, msg: `Teslim edildi: ${p.dest === 'ADRES' ? p.destName || 'varış adresi' : 'depo'}` });
    if (p.dest === 'ADRES' && hasLoc({ lat: p.dlat, lng: p.dlng })) s.pos = { lat: p.dlat, lng: p.dlng };
    log(s, u.name, `ALIM TESLİM: ${p.no} → ${p.dest === 'ADRES' ? p.destName || 'varış adresi' : 'depo'}`, 'ok');
    return ok(p.mtId ? `${p.no} teslim edildi. Teslim evrakını işleyin.` : `${p.no} teslim edildi.`);
  } },
  // Şoför / ofis: MT işinin teslim evrakı (imzalı irsaliye / teslim belgesi fotoğrafı) → iş tamamlandı
  podoc: { roles: ['ofis', 'sofor'], async fn(s, u, b) {
    if (u.role === 'sofor' && s.driverUserId !== u.id) return err('Bu araç size atanmamış.');
    const p = db.pickups.find(x => x.id === b.pid && x.shipId === s.id);
    if (!p || !p.mtId) return err('Bu araçta evrak bekleyen iş yok.');
    if (p.status !== 'TESLIM') return err(p.status === 'TAMAMLANDI' || p.status === 'KAPANDI' ? 'Bu işin evrakı zaten işlendi.' : 'Evrak, yük teslim edildikten sonra işlenir.');
    const photos = (Array.isArray(b.photos) ? b.photos : [b.photo]).filter(Boolean).slice(0, 4);
    if (!photos.length) return err('İmzalı teslim belgesinin fotoğrafını ekleyin.');
    const docNo = String(b.docNo || '').trim().slice(0, 40), note = String(b.note || '').trim().slice(0, 300), t = Date.now();
    const parsed = photos.map(parsePhoto), pages = []; // hepsi geçerliyse yazılır
    for (const [i, { mime, buf }] of parsed.entries()) {
      const id = `${p.id}-evrak-${t.toString(36)}${i}${crypto.randomBytes(2).toString('hex')}`;
      const r = await store.putPhoto(id, p.id, mime, buf);
      pages.push({ url: '/photos/' + id, sha256: r.sha256 });
    }
    if (p.status !== 'TESLIM') return warn('Bu işin evrakı zaten işlendi.'); // eşzamanlı ikinci gönderim
    p.docs = (p.docs || []).concat([{ pages, docNo, note, t, who: u.name }]);
    p.status = 'TAMAMLANDI'; p.doneAt = t; delete p.docReturn;
    p.log.push({ t, who: u.name, msg: `Teslim evrakı işlendi${docNo ? ' · belge no ' + docNo : ''} (${pages.length} sayfa). İş tamamlandı; evrak kontrolü bekleniyor.` });
    log(s, u.name, `EVRAK: ${p.no}${docNo ? ' · ' + docNo : ''} · ${pages.length} sayfa`, 'ok');
    return ok(`${p.no} evrakı kaydedildi. İş tamamlandı.`);
  } },
  // Ofis / şoför: araç dağıtımda boşaltıldı → beklemeye alınır (plaka yeni göreve atanabilir)
  empty: { roles: ['ofis', 'sofor'], fn(s, u, b) {
    if (!['SEVK', 'YOLDA'].includes(s.status)) return err('Yalnızca sevke hazır ya da dağıtımdaki araç boşaltıldı olarak işaretlenebilir.');
    const note = String(b.note || '').trim().slice(0, 300), left = s.orders.filter(o => !o.delivered).map(o => o.no);
    // depoya gelecek alınmış yük, araç depoda boşaltılınca teslim edilmiş sayılır; başka adrese gidecek yük açıklama ister
    const onboard = db.pickups.filter(p => p.shipId === s.id && p.status === 'ALINDI' && p.dest === 'ADRES');
    const toDepot = db.pickups.filter(p => p.shipId === s.id && p.status === 'ALINDI' && p.dest !== 'ADRES');
    if ((left.length || onboard.length) && !note) return err(`Teslim edilmemiş ${left.length ? 'sipariş (' + left.join(', ') + ')' : ''}${left.length && onboard.length ? ' ve ' : ''}${onboard.length ? 'araçta alınmış yük (' + onboard.map(p => p.no).join(', ') + ')' : ''} var. Boşaltıldı demek için açıklama yazın.`);
    const t = Date.now();
    s.orders.forEach(o => { if (!o.delivered) o.delivered = { t, who: u.name, note: 'Araç boşaltıldı olarak kapatıldı' + (note ? ' · ' + note : ''), bulk: true }; });
    onboard.forEach(p => { p.status = 'TESLIM'; p.droppedAt = t; p.log.push({ t, who: u.name, msg: 'Araç boşaltıldı olarak kapatıldı' + (note ? ' · ' + note : '') }); });
    toDepot.forEach(p => { p.status = 'TESLIM'; p.droppedAt = t; p.log.push({ t, who: u.name, msg: 'Depoya teslim edildi (araç boşaltıldı).' }); });
    const back = db.pickups.filter(p => p.shipId === s.id && p.status === 'ATANDI');
    back.forEach(p => { p.status = 'BEKLIYOR'; p.shipId = null; p.reason = `${s.plate} boşaltıldı; yeni araç bekleniyor.`; p.log.push({ t, who: u.name, msg: `${s.plate} beklemeye alındı; alım yeniden araç bekliyor.` }); });
    s.status = 'BOS'; s.times.emptied = t; s.emptyNote = note || null;
    if (!s.times.departed) s.times.departed = t;
    log(s, u.name, `Araç dağıtımda BOŞALTILDI, beklemeye alındı${note ? ' · ' + note : ''}${back.length ? ` · ${back.length} alım yeniden araç bekliyor` : ''}.`, 'ok');
    return ok(`${s.plate} boşaltıldı · beklemede. Plaka yeni göreve atanabilir.${back.length ? ` ${back.length} alım talebi yeniden araç bekliyor.` : ''}`);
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
    return send(res, 200, { ok: true }, { 'Set-Cookie': [`yoyo_s=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TTL / 1000}${isHttps(req) ? '; Secure' : ''}`, devSet] });
  }

  const u = currentUser(req);
  if (!u) return send(res, 401, { error: 'Oturum açın.' });

  if (p === '/api/logout' && m === 'POST') {
    const h = tokenOf(req); if (h) { sessions.delete(h); await store.deleteSession(h); }
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'yoyo_s=; Path=/; Max-Age=0' });
  }
  if (p === '/api/state' && m === 'GET') return send(res, 200, view(u));
  if (p === '/api/events' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`retry: 3000\ndata: ${version}\n\n`); clients.add(res); req.on('close', () => clients.delete(res)); return;
  }

  // saha işlemleri: /api/shipments/:id/:action
  let mm = /^\/api\/shipments\/([\w-]+)\/(\w+)$/.exec(p);
  if (mm && m === 'POST' && ACTIONS[mm[2]]) {
    const a = ACTIONS[mm[2]], s = db.shipments.find(x => x.id === mm[1]);
    if (!s) return send(res, 404, { error: 'Araç bulunamadı.' });
    if (!a.roles.includes(u.role)) return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    if (u.role === 'yuklemeci' && s.loaderId !== u.id) return send(res, 403, { error: 'Bu araç size atanmamış.' });
    const b = await body(req);
    let flash;
    try { flash = await a.fn(s, u, b); } catch (e) { flash = err(e.message); }
    await changed();
    return send(res, 200, { flash });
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
    const { p: x, e } = cleanPickup(await body(req, 20000)); if (e.length) return send(res, 200, { errors: e });
    const pk = Object.assign(x, { id: uid('A'), no: 'AL-' + String(db.settings.pickupNext++).padStart(4, '0'), status: 'BEKLIYOR', createdAt: Date.now(), log: [{ t: Date.now(), who: u.name, msg: u.role === 'mt' ? 'İş müşteri temsilcisi tarafından açıldı.' : 'Alım talebi oluşturuldu.' }] });
    if (u.role === 'mt') { pk.mtId = u.id; pk.mtName = u.name; }
    db.pickups.push(pk);
    await ensureRoad(routePts());
    let msg = `${pk.no} oluşturuldu.`;
    const best = E.suggestPickup(pk, db.shipments, db.products, db.pickups, db.settings)[0];
    if (!best || !best.ok) { pk.reason = best ? `Uygun araç yok: ${best.s.plate} · ${best.why.join(' ')}` : 'Uygun araç yok: aktif araç bulunmuyor.'; msg += ' Uygun araç yok; talep beklemede, ofis uyarıldı.'; }
    else if (db.settings.autoAssign && !best.notes.length) { const r = assignPickup(pk, best.s, 'Sistem (otomatik atama)'); msg += r ? ' ' + r : ` ${best.s.plate} aracına otomatik atandı.`; }
    else msg += u.role === 'mt' ? ' Ofis araç atamasını yapacak.' : ` Önerilen araç: ${best.s.plate} (+${fmt(best.addKm)} km). Onaylamak için “Ata” düğmesini kullanın.`;
    await changed(); return send(res, 200, { ok: true, id: pk.id, msg });
  }
  mm = /^\/api\/pickups\/([\w-]+)\/(assign|unassign|cancel|close|reopen)$/.exec(p);
  if (mm && m === 'POST') {
    const pk = db.pickups.find(x => x.id === mm[1]); if (!pk) return send(res, 404, { error: 'Alım talebi bulunamadı.' });
    const op = mm[2], isMt = u.role === 'mt';
    if (!(u.role === 'ofis' || (isMt && pk.mtId && (['close', 'reopen'].includes(op) || (op === 'cancel' && pk.mtId === u.id)))))
      return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });
    const b = await body(req, 10000);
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
    await changed(); return send(res, 200, { ok: true });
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
    await store.deletePhotos(pk.id); // teslim evrakı fotoğrafları
    return send(res, 200, { ok: true });
  }
  // adresten konum: ofis ve MT iş formunda kullanır
  if (p === '/api/geocode' && m === 'GET') return ['ofis', 'mt'].includes(u.role) ? geocode(res, url) : send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });

  // ---- yalnızca ofis ----
  if (u.role !== 'ofis') return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });


  if (p === '/api/preview' && m === 'POST') {
    const b = await body(req);
    const units = [];
    (b.orders || []).forEach((o, i) => { let n = 1; (o.lines || []).forEach(l => { for (let k = 0; k < Math.min(+l.qty || 0, 500); k++) units.push({ code: `O${i}-${n++}`, pid: l.pid, order: 'O' + i }); }); });
    if (!VT[b.vtype]) return send(res, 400, { error: 'Araç tipi geçersiz.' });
    return send(res, 200, { plan: E.makePlan(units, db.products, b.vtype, (b.orders || []).map((o, i) => ({ no: 'O' + i, stopSeq: E.cleanOrderInfo(o).stopSeq }))), units });
  }
  if (p === '/api/shipments' && m === 'POST') {
    const b = await body(req);
    const e = validateNew(b); if (e.length) return send(res, 200, { errors: e });
    const s = newShipment(db, b, u.name);
    const plan = E.makePlan(s.units, db.products, s.vtype, s.orders);
    if (plan.unplaced || plan.overweight) return send(res, 200, { errors: ['Araç kapasitesi yetersiz: ' + plan.warnings.join(' ')] });
    db.shipments.push(s); await changed();
    return send(res, 200, { ok: true, id: s.id });
  }
  mm = /^\/api\/shipments\/([\w-]+)$/.exec(p);
  if (mm && m === 'DELETE') {
    const s = db.shipments.find(x => x.id === mm[1]); if (!s) return send(res, 404, { error: 'Bulunamadı' });
    const hold = db.pickups.filter(x => x.shipId === s.id && (x.status === 'ALINDI' || (x.mtId && x.status === 'TESLIM')));
    if (hold.length) return send(res, 200, { errors: [`${s.plate} silinemez: ${hold.map(x => x.no).join(', ')} için teslim ya da evrak adımı tamamlanmadı.`] });
    db.shipments = db.shipments.filter(x => x !== s);
    db.pickups.filter(x => x.shipId === s.id && x.status === 'ATANDI').forEach(x => { x.status = 'BEKLIYOR'; x.shipId = null; x.reason = `${s.plate} kaydı silindi; yeni araç bekleniyor.`; x.log.push({ t: Date.now(), who: u.name, msg: x.reason }); });
    await changed();
    await store.deletePhotos(s.id);
    return send(res, 200, { ok: true });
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
    db.settings.depot = lat == null ? null : { name: String(b.name || 'Depo').trim().slice(0, 60) || 'Depo', lat, lng };
    db.settings.route = { speed, roadFactor: rf, service: sv, truckFactor: tf, returnDepot: b.returnDepot !== false };
    db.settings.autoAssign = !!b.autoAssign;
    await changed(); return send(res, 200, { ok: true });
  }
  if (p === '/api/settings/label' && m === 'POST') {
    const b = await body(req, 10000);
    if (!LABEL_SIZES.includes(b.size)) return send(res, 200, { errors: ['Etiket boyutu geçersiz.'] });
    if (!['tarayici', 'zpl', 'browserprint'].includes(b.method)) return send(res, 200, { errors: ['Yazdırma yöntemi geçersiz.'] });
    const dk = Math.round(num(b.darkness) || 0); if (dk < -30 || dk > 30) return send(res, 200, { errors: ['Koyuluk ayarı −30…30 arası olmalı.'] });
    db.settings.label = { size: b.size, method: b.method, darkness: dk };
    await changed(); return send(res, 200, { ok: true });
  }
  if (p === '/api/settings/gs1' && m === 'POST') {
    const b = await body(req, 10000);
    const prefix = String(b.prefix || '').replace(/\s/g, ''), ext = String(b.ext ?? '0');
    if (prefix && !/^\d{7,10}$/.test(prefix)) return send(res, 200, { errors: ['GS1 firma öneki 7–10 haneli rakam olmalı.'] });
    if (!/^\d$/.test(ext)) return send(res, 200, { errors: ['Uzantı hanesi 0–9 arası tek rakam olmalı.'] });
    db.settings.gs1Prefix = prefix; db.settings.gs1Ext = ext; await changed();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/products/import' && m === 'POST') {
    const b = await body(req);
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) return send(res, 200, { errors: ['Dosyada ürün satırı bulunamadı.'] });
    if (rows.length > 5000) return send(res, 200, { errors: ['Tek seferde en fazla 5000 ürün aktarılabilir.'] });
    const r = importProducts(rows);
    if (r.errors.length) return send(res, 200, { errors: r.errors.slice(0, 50), errorCount: r.errors.length });
    await changed();
    return send(res, 200, { ok: true, created: r.created, updated: r.updated });
  }
  // Ürün kartı: ekle (POST /api/products) veya güncelle (POST /api/products/P3)
  mm = /^\/api\/products(?:\/(P\d+))?$/.exec(p);
  if (mm && m === 'POST') {
    const b = await body(req, 50000);
    const ex = mm[1] ? db.products.find(x => x.id === mm[1]) : null;
    if (mm[1] && !ex) return send(res, 404, { error: 'Ürün bulunamadı.' });
    const src = {}; for (const f of E.PRODUCT_FIELDS) src[f.k] = f.t === 'bool' ? !!b[f.k] : b[f.k]; // form tüm alanları gönderir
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
    return send(res, 200, { ok: true, warnings: v.warnings });
  }
  mm = /^\/api\/products\/(P\d+)$/.exec(p);
  if (mm && m === 'DELETE') {
    const ex = db.products.find(x => x.id === mm[1]); if (!ex) return send(res, 404, { error: 'Ürün bulunamadı.' });
    // araç kayıtları (plan, etiket, rapor) ürün kartına bağlıdır: kullanılmış ürün silinmez, pasif yapılır
    const used = db.shipments.filter(s => s.units.some(x => x.pid === ex.id));
    if (used.length) return send(res, 200, { errors: [`${ex.name}: ${used.length} araç kaydında kullanılıyor, silinemez. Yeni siparişlerde görünmemesi için ürün kartında “Pasif” işaretleyin.`] });
    db.products = db.products.filter(x => x !== ex);
    await changed(); return send(res, 200, { ok: true });
  }
  if (p === '/api/users' && m === 'POST') {
    const b = await body(req);
    const n = String(b.name || '').trim();
    if (!n || !ROLES.includes(b.role) || !/^\d{4,8}$/.test(String(b.pin || ''))) return send(res, 200, { errors: ['Ad, rol ve 4–8 haneli PIN zorunlu.'] });
    db.users.push({ id: uid('U'), name: n, role: b.role, pin: hashPin(b.pin), active: true }); await changed();
    return send(res, 200, { ok: true });
  }
  mm = /^\/api\/users\/([\w-]+)$/.exec(p);
  if (mm && m === 'POST') {
    const b = await body(req), t = db.users.find(x => x.id === mm[1]);
    if (!t) return send(res, 404, { error: 'Bulunamadı' });
    if (b.pin != null) { if (!/^\d{4,8}$/.test(String(b.pin))) return send(res, 200, { errors: ['PIN 4–8 haneli rakam olmalı.'] }); t.pin = hashPin(b.pin); for (const k of [...fails.keys()]) if (k === 'u:' + t.id || k.startsWith('d:' + t.id + ':')) fails.delete(k); }
    if (b.active != null) {
      if (t.id === u.id) return send(res, 200, { errors: ['Kendi hesabınızı pasifleştiremezsiniz.'] });
      t.active = !!b.active;
      if (!t.active) { for (const [k, v] of sessions) if (v.uid === t.id) sessions.delete(k); await store.deleteSessionsOf(t.id); }
    }
    await changed(); return send(res, 200, { ok: true });
  }
  if (mm && m === 'DELETE') {
    const t = db.users.find(x => x.id === mm[1]); if (!t) return send(res, 404, { error: 'Bulunamadı' });
    if (t.id === u.id) return send(res, 200, { errors: ['Kendi hesabınızı silemezsiniz.'] });
    // aktif görevi olan personel silinmez; geçmiş kayıtlarda ad olarak kalır
    const busy = [
      ...db.shipments.filter(s => s.loaderId === t.id && !isDone(s) && s.status !== 'BOS').map(s => `${s.plate} (yüklemeci)`),
      ...db.shipments.filter(s => s.driverUserId === t.id && s.status !== 'BOS').map(s => `${s.plate} (şoför)`),
      ...db.pickups.filter(x => x.mtId && x.status === 'TESLIM' && (db.shipments.find(s => s.id === x.shipId) || {}).driverUserId === t.id).map(x => `${x.no} (evrak bekliyor)`)
    ];
    if (busy.length) return send(res, 200, { errors: [`${t.name} silinemez; aktif görevi var: ${[...new Set(busy)].join(', ')}. Önce görevi başka personele aktarın ya da tamamlayın.`] });
    db.users = db.users.filter(x => x !== t);
    for (const [k, v] of sessions) if (v.uid === t.id) sessions.delete(k);
    await store.deleteSessionsOf(t.id);
    for (const k of [...fails.keys()]) if (k === 'u:' + t.id || k.startsWith('d:' + t.id + ':')) fails.delete(k);
    await changed(); return send(res, 200, { ok: true });
  }
  if (p === '/api/export' && m === 'GET') {
    const out = Object.assign({}, db, { users: db.users.map(pubUser), exportedAt: new Date().toISOString() });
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
    console.error(e);
    if (!res.headersSent) send(res, 400, { error: e.message });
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
  await store.init();
  db = await store.load();
  if (!db) { db = seed(); await store.save(db); }
  db.settings = Object.assign({}, DEFAULT_SETTINGS, db.settings);
  db.settings.label = Object.assign({}, DEFAULT_SETTINGS.label, db.settings.label);
  db.settings.route = Object.assign({}, E.ROUTE_DEF, db.settings.route);
  if (!Array.isArray(db.pickups)) db.pickups = [];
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
  console.log(`  Veri klasörü:      ${DATA}\n  Durdurmak için Ctrl+C\n`);
});
}
main().catch(e => { console.error('Başlatılamadı:', e.message); process.exit(1); });
