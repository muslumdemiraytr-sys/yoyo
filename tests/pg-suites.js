// Faz 2 ve Faz 3 uçtan uca takımlarını PostgreSQL deposuyla koşturur (npm test bunları dosya deposuyla koşturur;
// Faz 1 ve PostgreSQL bütünlük testleri zaten npm test içinde PostgreSQL'de de çalışır).
// Kullanım: TEST_DATABASE_URL=postgres://kullanici@127.0.0.1:5432/postgres node tests/pg-suites.js
// Yalnızca yerel bir sunucuya bağlanır; her takım için geçici bir yoyo_test_* veritabanı açar ve sonunda siler.
// Güvenlik takımı (security.test.js) burada yoktur: veri dosyasını (db.json) doğrudan düzenleyen adımları
// yalnızca dosya deposunda anlamlıdır, bu yüzden npm test içinde dosya moduyla koşar.
'use strict';
const pg = require('pg'), crypto = require('crypto'), fs = require('fs');
const { startServer, reporter } = require('./helpers');
const faz2 = require('./faz2.test');
const faz3 = require('./faz3.test');

process.env.YOYO_WEBHOOK_RETRY_MS = process.env.YOYO_WEBHOOK_RETRY_MS || '100';
// testteki webhook alıcısı 127.0.0.1'de çalışır
process.env.YOYO_WEBHOOK_ALLOW_PRIVATE = '1';

function baseUrl() {
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) return null;
  const u = new URL(raw);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname)) throw new Error('TEST_DATABASE_URL yalnızca yerel bir PostgreSQL sunucusunu gösterebilir.');
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === raw) throw new Error('TEST_DATABASE_URL, DATABASE_URL ile aynı olamaz.');
  u.pathname = '/postgres';
  return u;
}

async function q(url, sql) {
  const c = new pg.Client(url.toString());
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

(async () => {
  const base = baseUrl();
  if (!base) { console.log('PostgreSQL takımları atlandı: TEST_DATABASE_URL tanımlı değil'); return; }
  const suites = [
    ['Faz 2 · hazırlık, yükleme doğrulama, ADR (PostgreSQL)', faz2],
    ['Faz 3 · yaşam döngüsü, POD, KPI, entegrasyon API, webhook (PostgreSQL)', faz3],
  ];
  let failed = 0;
  for (const [title, fn] of suites) {
    const name = 'yoyo_test_' + crypto.randomBytes(4).toString('hex');
    await q(base, `CREATE DATABASE ${name}`);
    const dbu = new URL(base); dbu.pathname = '/' + name;
    const r = reporter(title);
    let srv = null;
    try {
      srv = await startServer({ databaseUrl: dbu.toString() });
      await fn({ B: srv.B, apin: srv.apin }, r.R);
    } catch (e) { r.R('Test akışı çöktü', false, e.stack); }
    finally { if (srv) await srv.stop(); }
    const f = r.print(); failed += f;
    if (srv) { if (f) console.log('Sunucu günlüğü: ' + srv.logFile); else fs.rmSync(srv.dir, { recursive: true, force: true }); }
    await q(base, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
  }
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
