// Test yardımcıları: geçici veriyle yerel sunucu başlatma, giriş, istek, sonuç toplama.
// Bağımlılık yok (Node ≥ 18 yerleşik fetch). Gerçek veriye, canlı siteye ya da dış servislere dokunmaz.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');

const APP = path.join(__dirname, '..');
// Demo kullanıcıların PIN'leri server.js içindeki seed() verisidir (YOYO_DEMO=1); yalnızca yerel test sunucusunda kullanılır.
const DEMO = { U2: '1111', U3: '2222', U4: '3333', U5: '4444' };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Geçici klasör + rastgele port + rastgele ofis PIN'i ile sunucu (PIN ekrana yazılmaz)
async function startServer(opts = {}) {
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'yoyo-test-'));
  const data = path.join(dir, 'data'); fs.mkdirSync(data, { recursive: true });
  const port = opts.port || 18000 + Math.floor(Math.random() * 2000);
  const apin = opts.apin || String(crypto.randomInt(10000000, 99999999));
  const env = Object.assign({}, process.env, { PORT: String(port), YOYO_DEMO: '1', TRUST_PROXY: '1', YOYO_ROAD: '0', YOYO_GEOCODE: '0', YOYO_DATA: data, YOYO_ADMIN_PIN: apin });
  Object.assign(env, opts.env || {});
  delete env.DATABASE_URL; if (opts.databaseUrl) env.DATABASE_URL = opts.databaseUrl;
  const logFile = path.join(dir, 'server.log'), out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [path.join(APP, 'server.js')], { cwd: APP, env, stdio: ['ignore', out, out] });
  const B = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode != null) throw new Error('Sunucu açılmadı; günlük: ' + logFile);
    try { const r = await fetch(B + '/api/login-users'); if (r.ok) break; } catch (e) {}
    await sleep(150);
  }
  const stop = async () => { if (child.exitCode == null) { child.kill('SIGTERM'); for (let i = 0; i < 40 && child.exitCode == null; i++) await sleep(50); } };
  return { B, dir, data, apin, logFile, stop, restart: async () => { await stop(); return startServer(Object.assign({}, opts, { dir, port, apin })); } };
}

function client(B) {
  // Ofisin açtığı / PIN'ini sıfırladığı hesap ilk girişte kendi PIN'ini belirlemek zorundadır (mustChangePin).
  // Varsayılan olarak yardımcı bunu kullanıcı adına yapar: PIN'i geçici bir değere, sonra aynı PIN'e geri çevirir
  // (sahiplik kullanıcıya geçer, test PIN'i değişmez). raw: true ise zorunlu değişim yapılmaz (kuralın kendisini test etmek için).
  async function login(id, pin, opts = {}) {
    const r = await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.77.' + crypto.randomInt(1, 250) + '.' + crypto.randomInt(1, 250) }, body: JSON.stringify({ userId: id, pin }) });
    const m = /yoyo_s=([a-f0-9]+)/.exec(r.headers.get('set-cookie') || '');
    const c = m ? 'yoyo_s=' + m[1] : null, j = await r.json().catch(() => ({}));
    if (c && j.mustChangePin && !opts.raw) await adoptPin(c, pin);
    return c;
  }
  async function adoptPin(c, pin) {
    const tmp = pin === '58293716' ? '61839275' : '58293716';
    for (const [cur, np] of [[pin, tmp], [tmp, pin]]) {
      const x = await call(c, 'POST', '/api/me/pin', { current: cur, pin: np });
      if (!x.j || !x.j.ok) throw new Error('PIN belirlenemedi: ' + JSON.stringify(x.j));
    }
  }
  async function call(c, method, p, body, h) {
    const r = await fetch(B + p, { method, headers: Object.assign({ Cookie: c || '', 'Content-Type': 'application/json' }, h || {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
    return { status: r.status, j };
  }
  return { login, call, adoptPin };
}

function reporter(title) {
  const res = [];
  const R = (name, pass, info) => { res.push({ name, pass: !!pass, info: info === undefined ? '' : String(info) }); };
  const print = () => {
    console.log(`\n== ${title}`);
    for (const x of res) console.log(`${x.pass ? 'GEÇTİ' : 'KALDI'} | ${x.name}${x.info && !x.pass ? ' | ' + x.info.slice(0, 160) : ''}`);
    const f = res.filter(x => !x.pass).length;
    console.log(`Toplam: ${res.length - f} geçti / ${f} kaldı`);
    return f;
  };
  return { R, res, print };
}

module.exports = { APP, DEMO, PNG, sleep, startServer, client, reporter };
