'use strict';
/* =========================================================
   YOYO – Yükleme ve Operasyon Yönetim Platformu · Sunucu
   Bağımlılıksız Node.js (v18+) sunucusu:
   - Ortak veri: data/db.json (her değişiklikte güvenli yazım)
   - Fotoğraf kanıtları: data/photos/*.jpg
   - Canlı güncelleme: Server-Sent Events (/api/events)
   - Rol tabanlı yetki: ofis / yuklemeci / forklift (PIN ile giriş)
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
const PHOTOS = path.join(DATA, 'photos');
const DBF = path.join(DATA, 'db.json');
fs.mkdirSync(PHOTOS, { recursive: true });

/* ---------- yardımcılar ---------- */
const hashPin = (pin, salt = crypto.randomBytes(8).toString('hex')) => salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex');
const checkPin = (pin, h) => {
  try { const [s, k] = h.split(':'); const a = crypto.scryptSync(String(pin), s, 32), b = Buffer.from(k, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
  catch (e) { return false; }
};
const uid = p => p + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const { norm, fmt, pct, VT, PHOTO_STAGES, TOL } = E;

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
      { id: 'U4', name: 'Ali Forklift', role: 'forklift', pin: hashPin('3333'), active: true }
    ],
    shipments: []
  };
  if (!SEED_DEMO) { d.users = d.users.slice(0, 1); return d; }
  d.shipments.push(newShipment(d, { plate: '34 YYO 101', vtype: 'tir', loaderId: 'U2', seal: 'MH-778201', tare: 14500,
    orders: [{ no: 'SIP-1001', customer: 'Ege Market Dağıtım', lines: [{ pid: 'P1', qty: 6 }, { pid: 'P2', qty: 4 }, { pid: 'P4', qty: 4 }] },
             { no: 'SIP-1002', customer: 'Anadolu Yapı Market', lines: [{ pid: 'P3', qty: 2 }, { pid: 'P5', qty: 4 }] }] }, 'Sistem'));
  d.shipments.push(newShipment(d, { plate: '06 YYO 202', vtype: 'kamyon', loaderId: 'U3', seal: 'MH-778202', tare: 7500,
    orders: [{ no: 'SIP-1003', customer: 'Karadeniz Toptan', lines: [{ pid: 'P4', qty: 6 }, { pid: 'P6', qty: 4 }] }] }, 'Sistem'));
  return d;
}
function newShipment(d, x, actor) {
  const units = [];
  x.orders.forEach(o => { let n = 1; o.lines.forEach(l => { for (let i = 0; i < l.qty; i++) units.push({ code: `${norm(o.no)}-${String(n++).padStart(3, '0')}`, pid: l.pid, order: norm(o.no), scanned: null, loaded: null }); }); });
  const loader = d.users.find(u => u.id === x.loaderId);
  const s = {
    id: uid('S'), plate: norm(x.plate), vtype: x.vtype, loaderId: x.loaderId, loader: loader ? loader.name : '?', seal: norm(x.seal),
    tare: +x.tare || VT[x.vtype].tare,
    orders: x.orders.map(o => ({ no: norm(o.no), customer: String(o.customer || '').trim(), lines: o.lines.map(l => ({ pid: l.pid, qty: +l.qty })) })),
    units, status: 'ATANDI', plan: null, step: 0, photos: [], weigh: null, sealCheck: null, errors: 0, log: [], times: { created: Date.now() }
  };
  s.log.push({ t: Date.now(), who: actor, msg: `Araç atandı: ${s.plate} → ${s.loader}, ${units.length} birim.`, type: 'info' });
  return s;
}
function load() {
  try { return JSON.parse(fs.readFileSync(DBF, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') { console.error('db.json okunamadı:', e.message); process.exit(1); } const d = seed(); write(d); return d; }
}
function write(d) { const tmp = DBF + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d)); fs.renameSync(tmp, DBF); }
let db = load();
// YOYO_ADMIN_PIN tanımlıysa ofis yöneticisi PIN'i her açılışta bu değere eşitlenir (unutulan PIN'i sıfırlamak için de kullanılır)
if (ENV_PIN) { const a = db.users.find(u => u.id === 'U1'); if (a && !checkPin(ENV_PIN, a.pin)) { a.pin = hashPin(ENV_PIN); a.active = true; write(db); } }
console.log(`Ofis Yöneticisi PIN kaynağı: ${ENV_PIN ? 'YOYO_ADMIN_PIN (' + ENV_PIN.length + ' hane)' : 'varsayılan'}`);
let version = Date.now();
const clients = new Set();
function changed() { version++; write(db); for (const c of clients) c.write(`data: ${version}\n\n`); }
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000);

/* ---------- oturum ---------- */
const sessions = new Map(); // token -> {uid, exp}
const fails = new Map();    // ip -> {n, t}
const TTL = 12 * 3600 * 1000;
function currentUser(req) {
  const m = /(?:^|;\s*)yoyo_s=([a-f0-9]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = sessions.get(m[1]);
  if (!s || s.exp < Date.now()) { sessions.delete(m && m[1]); return null; }
  s.exp = Date.now() + TTL;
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
function savePhoto(s, tag, dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Geçersiz fotoğraf');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 4 * 1024 * 1024) throw new Error('Fotoğraf çok büyük');
  const magic = buf.subarray(0, 4).toString('hex');
  if (!(magic.startsWith('ffd8') || magic === '89504e47' || magic === '52494646')) throw new Error('Dosya bir fotoğraf değil');
  const file = `${s.id}-${tag}-${Date.now()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(PHOTOS, file), buf);
  return '/photos/' + file;
}
const P = id => db.products.find(p => p.id === id) || { name: '?', kg: 0 };
const log = (s, who, msg, type = 'info') => s.log.push({ t: Date.now(), who, msg, type });
const ok = msg => ({ type: 'ok', msg }), err = msg => ({ type: 'err', msg }), warn = msg => ({ type: 'warn', msg });

/* ---------- görünüm (role göre filtre) ---------- */
function view(u) {
  let sh = db.shipments;
  if (u.role === 'yuklemeci') sh = sh.filter(s => s.loaderId === u.id);
  else if (u.role === 'forklift') sh = sh.filter(s => s.status === 'YUKLENIYOR');
  // Mühür numarası sahada fiziksel mühürden okunmalı: ofis dışındakilere gösterilmez
  if (u.role !== 'ofis') sh = sh.map(s => Object.assign({}, s, { seal: s.status === 'SEVK' ? s.seal : null }));
  return { me: pubUser(u), products: db.products, users: db.users.map(pubUser), shipments: sh, version, demo: DEMO };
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
  }
  if (db.shipments.some(s => s.plate === norm(d.plate) && s.status !== 'SEVK')) e.push('Bu plakanın tamamlanmamış bir görevi var.');
  if (db.shipments.some(s => s.seal === norm(d.seal))) e.push('Bu mühür numarası daha önce kullanılmış.');
  return e;
}

/* ---------- saha işlemleri ---------- */
const ACTIONS = {
  scan: { roles: ['yuklemeci'], fn(s, u, b) {
    if (s.status !== 'ATANDI') return warn('Bu araçta barkod doğrulama aşaması tamamlandı.');
    const code = norm(b.code); if (!code) return err('Barkod boş.');
    const un = s.units.find(x => x.code === code);
    if (!un) {
      const other = db.shipments.find(x => x !== s && x.units.some(y => y.code === code));
      s.errors++;
      const m = other ? `HATA: ${code} başka araca ait (${other.plate}). Bu araca yüklenmemeli!` : `HATA: ${code} bu aracın siparişlerinde yok.`;
      log(s, u.name, m, 'err'); return err(m);
    }
    if (un.scanned) return warn(`${code} zaten okutuldu.`);
    un.scanned = Date.now(); s.times.prepStart = s.times.prepStart || Date.now();
    log(s, u.name, `Barkod doğrulandı: ${code}`, 'ok');
    if (s.units.every(x => x.scanned)) {
      s.status = 'HAZIR'; s.times.prepDone = Date.now();
      log(s, u.name, 'Tüm ürünler hazırlık alanında doğrulandı.', 'ok');
      return ok('Tüm ürünler doğrulandı. “Yükler Burada” onayını verebilirsiniz.');
    }
    return ok(`✓ ${code} · ${P(un.pid).name}`);
  } },
  start: { roles: ['yuklemeci'], fn(s, u) {
    if (s.status !== 'HAZIR') return err('Tüm ürünler doğrulanmadan yükleme başlatılamaz.');
    const p = E.makePlan(s.units, db.products, s.vtype);
    if (p.unplaced || p.overweight) return err('Plan oluşturulamadı: ' + p.warnings.join(' '));
    s.plan = p; s.status = 'YUKLENIYOR'; s.step = 0; s.times.loadStart = Date.now();
    log(s, u.name, `“Yükler Burada” onayı verildi. Yükleme planı: ${p.stats.stacks} istif, taban ${pct(p.stats.floor)}, hacim ${pct(p.stats.volume)}.`, 'ok');
    return ok('Yükleme planı aktif. Önce boş aracın fotoğrafını çekin.');
  } },
  place: { roles: ['forklift', 'yuklemeci'], fn(s, u, b) {
    if (s.status !== 'YUKLENIYOR') return err('Araç yükleme aşamasında değil.');
    if (E.pendingPhoto(s)) return err('Önce istenen fotoğrafı ekleyin.');
    const cur = s.plan.seq[s.step]; if (!cur) return warn('Tüm yükler zaten yerleştirildi.');
    const code = norm(b.code);
    if (code === cur.code) {
      s.units.find(x => x.code === code).loaded = Date.now(); s.step++;
      log(s, u.name, `Yerleştirildi: ${code} → sıra ${cur.row}, ${cur.side}, kat ${cur.layer}`, 'ok');
      if (s.step >= s.plan.seq.length) log(s, u.name, 'Tüm yükler plana uygun yerleştirildi.', 'ok');
      return ok(`✓ ${code} yerleştirildi`);
    }
    s.errors++;
    const un = s.units.find(x => x.code === code);
    const m = !un ? `HATA: ${code} bu araca ait değil!` : un.loaded ? `${code} zaten yüklendi.` : `SIRA DIŞI: önce ${cur.code} yüklenmeli.`;
    log(s, u.name, m + ` (okutulan: ${code})`, 'err'); return err(m);
  } },
  photo: { roles: ['forklift', 'yuklemeci'], fn(s, u, b) {
    if (s.status !== 'YUKLENIYOR') return err('Araç yükleme aşamasında değil.');
    const st = E.pendingPhoto(s);
    if (!st || st.id !== b.stage) return warn('Bu aşama için fotoğraf beklenmiyor.');
    const url = savePhoto(s, st.id, b.data);
    s.photos.push({ id: s.id + '-' + st.id, stage: st.id, name: st.name, url, t: Date.now(), who: u.name });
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
  weigh: { roles: ['yuklemeci'], fn(s, u, b) {
    if (s.status !== 'YUKLENDI') return err('Araç kantar aşamasında değil.');
    const kg = +b.kg; if (!(kg > 0)) return err('Kantar ağırlığını girin.');
    if (!b.photo) return err('Kantar fotoğrafı zorunlu.');
    const exp = s.tare + s.units.reduce((a, x) => a + P(x.pid).kg, 0), diff = (kg - exp) / exp, note = String(b.note || '').trim();
    if (Math.abs(diff) > TOL && !note) return err(`Sapma ${fmt(diff * 100)}% (tolerans ±${TOL * 100}%). Devam etmek için açıklama yazın veya yükü kontrol edin.`);
    const url = savePhoto(s, 'kantar', b.photo);
    s.weigh = { kg, expected: exp, diff, url, note, t: Date.now(), who: u.name }; s.status = 'TARTILDI'; s.times.weighed = Date.now();
    log(s, u.name, `Kantar: ${fmt(kg)} kg (beklenen ${fmt(exp)}, sapma ${fmt(diff * 100)}%)${note ? ' · Not: ' + note : ''}`, Math.abs(diff) > TOL ? 'warn' : 'ok');
    return ok('Kantar sonucu kaydedildi.');
  } },
  seal: { roles: ['yuklemeci'], fn(s, u, b) {
    if (s.status !== 'TARTILDI') return err('Araç mühür aşamasında değil.');
    const no = norm(b.no); if (!no) return err('Mühür numarasını okutun veya girin.');
    if (no !== s.seal) { s.errors++; log(s, u.name, `Hatalı mühür numarası girildi: ${no}`, 'err'); return err(`HATA: ${no} bu araca verilen mühür değil. Ofisle iletişime geçin.`); }
    if (!b.photo) return err('Mühür fotoğrafı zorunlu.');
    const url = savePhoto(s, 'muhur', b.photo);
    s.sealCheck = { no, url, t: Date.now(), who: u.name }; s.status = 'SEVK'; s.times.sealed = Date.now();
    log(s, u.name, `Mühür ${no} doğrulandı ve takıldı. Araç SEVKE HAZIR.`, 'ok');
    return ok(`✓ ${s.plate} sevke hazır.`);
  } }
};

/* ---------- yönlendirme ---------- */
async function api(req, res, url) {
  const p = url.pathname, m = req.method;
  const ip = clientIp(req);

  if (p === '/api/login-users' && m === 'GET') return send(res, 200, db.users.filter(u => u.active).map(pubUser));
  if (p === '/api/login' && m === 'POST') {
    const f = fails.get(ip);
    if (f && f.n >= 8 && Date.now() - f.t < 10 * 60 * 1000) return send(res, 429, { error: 'Çok fazla hatalı deneme. 10 dakika sonra tekrar deneyin.' });
    const b = await body(req, 10000);
    const u = db.users.find(x => x.id === b.userId && x.active);
    if (!u || !checkPin(b.pin, u.pin)) { fails.set(ip, { n: (f && Date.now() - f.t < 600000 ? f.n : 0) + 1, t: Date.now() }); return send(res, 401, { error: 'PIN hatalı.' }); }
    fails.delete(ip);
    const tok = crypto.randomBytes(24).toString('hex');
    sessions.set(tok, { uid: u.id, exp: Date.now() + TTL });
    return send(res, 200, { ok: true }, { 'Set-Cookie': `yoyo_s=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TTL / 1000}${isHttps(req) ? '; Secure' : ''}` });
  }

  const u = currentUser(req);
  if (!u) return send(res, 401, { error: 'Oturum açın.' });

  if (p === '/api/logout' && m === 'POST') {
    const t = /(?:^|;\s*)yoyo_s=([a-f0-9]+)/.exec(req.headers.cookie || ''); if (t) sessions.delete(t[1]);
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
    try { flash = a.fn(s, u, b); } catch (e) { flash = err(e.message); }
    changed();
    return send(res, 200, { flash });
  }

  // ---- yalnızca ofis ----
  if (u.role !== 'ofis') return send(res, 403, { error: 'Bu işlem için yetkiniz yok.' });

  if (p === '/api/preview' && m === 'POST') {
    const b = await body(req);
    const units = [];
    (b.orders || []).forEach((o, i) => { let n = 1; (o.lines || []).forEach(l => { for (let k = 0; k < Math.min(+l.qty || 0, 500); k++) units.push({ code: `O${i}-${n++}`, pid: l.pid, order: 'O' + i }); }); });
    if (!VT[b.vtype]) return send(res, 400, { error: 'Araç tipi geçersiz.' });
    return send(res, 200, { plan: E.makePlan(units, db.products, b.vtype), units });
  }
  if (p === '/api/shipments' && m === 'POST') {
    const b = await body(req);
    const e = validateNew(b); if (e.length) return send(res, 200, { errors: e });
    const s = newShipment(db, b, u.name);
    const plan = E.makePlan(s.units, db.products, s.vtype);
    if (plan.unplaced || plan.overweight) return send(res, 200, { errors: ['Araç kapasitesi yetersiz: ' + plan.warnings.join(' ')] });
    db.shipments.push(s); changed();
    return send(res, 200, { ok: true, id: s.id });
  }
  mm = /^\/api\/shipments\/([\w-]+)$/.exec(p);
  if (mm && m === 'DELETE') {
    const s = db.shipments.find(x => x.id === mm[1]); if (!s) return send(res, 404, { error: 'Bulunamadı' });
    db.shipments = db.shipments.filter(x => x !== s); changed();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/products' && m === 'POST') {
    const b = await body(req);
    const n = String(b.name || '').trim(), l = +b.l, w = +b.w, h = +b.h, kg = +b.kg;
    if (!n || !(l > 0 && w > 0 && h > 0 && kg > 0)) return send(res, 200, { errors: ['Ad, ölçüler ve ağırlık zorunlu.'] });
    const id = 'P' + (Math.max(0, ...db.products.map(x => +x.id.slice(1) || 0)) + 1);
    db.products.push({ id, name: n, l, w, h, kg, stack: !!b.stack, fragile: !!b.fragile, adr: String(b.adr || '').trim() }); changed();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/users' && m === 'POST') {
    const b = await body(req);
    const n = String(b.name || '').trim();
    if (!n || !['ofis', 'yuklemeci', 'forklift'].includes(b.role) || !/^\d{4,8}$/.test(String(b.pin || ''))) return send(res, 200, { errors: ['Ad, rol ve 4–8 haneli PIN zorunlu.'] });
    db.users.push({ id: uid('U'), name: n, role: b.role, pin: hashPin(b.pin), active: true }); changed();
    return send(res, 200, { ok: true });
  }
  mm = /^\/api\/users\/([\w-]+)$/.exec(p);
  if (mm && m === 'POST') {
    const b = await body(req), t = db.users.find(x => x.id === mm[1]);
    if (!t) return send(res, 404, { error: 'Bulunamadı' });
    if (b.pin != null) { if (!/^\d{4,8}$/.test(String(b.pin))) return send(res, 200, { errors: ['PIN 4–8 haneli rakam olmalı.'] }); t.pin = hashPin(b.pin); }
    if (b.active != null) {
      if (t.id === u.id) return send(res, 200, { errors: ['Kendi hesabınızı pasifleştiremezsiniz.'] });
      t.active = !!b.active; if (!t.active) for (const [k, v] of sessions) if (v.uid === t.id) sessions.delete(k);
    }
    changed(); return send(res, 200, { ok: true });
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
      return serveFile(res, path.join(PHOTOS, path.basename(url.pathname)), { 'Cache-Control': 'private, max-age=86400' });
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

/* ---------- başlat ---------- */
const cert = path.join(DATA, 'cert.pem'), key = path.join(DATA, 'key.pem');
const useTLS = fs.existsSync(cert) && fs.existsSync(key);
const server = useTLS ? https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, handler) : http.createServer(handler);
server.listen(PORT, '0.0.0.0', () => {
  const proto = useTLS ? 'https' : 'http';
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`\nYOYO çalışıyor (${proto}).`);
  console.log(`  Bu bilgisayardan:  ${proto}://localhost:${PORT}`);
  ips.forEach(ip => console.log(`  Depodaki cihazlar: ${proto}://${ip}:${PORT}`));
  console.log(`  Veri klasörü:      ${DATA}\n  Durdurmak için Ctrl+C\n`);
});
