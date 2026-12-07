// PostgreSQL'e özgü testler: şema sürümleri, yalnızca ekleme tabloları (UPDATE/DELETE/TRUNCATE reddi),
// kalıcı işlem kimlikleri, fotoğraf metası, yeniden başlatmada migration'ın tekrarlanmaması ve zincirin sürmesi.
// Yalnızca TEST_DATABASE_URL yerel bir sunucuyu (localhost / 127.0.0.1) gösteriyorsa çalışır; her koşuda
// geçici bir veritabanı (yoyo_test_*) oluşturur ve sonunda siler. Canlı veritabanına asla bağlanmaz.
'use strict';
const pg = require('pg'), crypto = require('crypto');
const { startServer, client } = require('./helpers');
const faz1 = require('./faz1.test');

function testUrl() {
  const raw = process.env.TEST_DATABASE_URL; if (!raw) return null;
  const u = new URL(raw);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname)) throw new Error('TEST_DATABASE_URL yalnızca yerel bir PostgreSQL sunucusunu gösterebilir.');
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === raw) throw new Error('TEST_DATABASE_URL, DATABASE_URL ile aynı olamaz.');
  return u;
}

module.exports = async function pgTests(R1, R2) {
  const base = testUrl(); if (!base) return false;
  const name = 'yoyo_test_' + crypto.randomBytes(4).toString('hex');
  const admin = new URL(base); admin.pathname = '/postgres';
  const ac = new pg.Client(admin.toString()); await ac.connect(); await ac.query(`CREATE DATABASE ${name}`); await ac.end();
  const dbu = new URL(base); dbu.pathname = '/' + name;
  let srv = await startServer({ databaseUrl: dbu.toString() });
  const c = new pg.Client(dbu.toString());
  try {
    await faz1({ B: srv.B, data: null, apin: srv.apin }, R1);
    await c.connect();
    const R = R2, tryq = async q => { try { await c.query(q); return null; } catch (e) { return e.message; } };
    const v = (await c.query('SELECT version FROM yoyo_schema ORDER BY version')).rows.map(r => r.version);
    R('yoyo_schema v1–v5', v.join(',') === '1,2,3,4,5', v.join(','));
    const n = +(await c.query('SELECT count(*) FROM yoyo_audit')).rows[0].count; R('Denetim kayıtları PG tablosunda', n > 50, n);
    for (const [t, q] of [['yoyo_audit', 'UPDATE yoyo_audit SET actor_id = NULL WHERE id = 1'], ['yoyo_audit', 'DELETE FROM yoyo_audit WHERE id = 1'], ['yoyo_audit', 'TRUNCATE yoyo_audit'],
      ['yoyo_seal_events', 'UPDATE yoyo_seal_events SET seal_number = NULL'], ['yoyo_seal_events', 'DELETE FROM yoyo_seal_events']]) {
      const e = await tryq(q); R(`${t}: ${q.split(' ')[0]} reddedilir`, !!e, e);
    }
    R('Mühür olayları PG tablosunda', +(await c.query('SELECT count(*) FROM yoyo_seal_events')).rows[0].count >= 6);
    R('İşlem kimlikleri (yoyo_ops) kalıcı', +(await c.query('SELECT count(*) FROM yoyo_ops')).rows[0].count > 3);
    const ph = (await c.query('SELECT count(*) FILTER (WHERE uploader_id IS NOT NULL AND server_ts IS NOT NULL) AS a, count(*) AS b FROM yoyo_photos')).rows[0];
    R('Fotoğraf meta (yükleyen, sunucu zamanı)', +ph.a > 0 && ph.a === ph.b, ph.a + '/' + ph.b);
    let { login, call } = client(srv.B); let oc = await login('U1', srv.apin);
    let r = await call(oc, 'GET', '/api/audit/verify'); R('Zincir doğrulama (PG)', r.j.ok === true, JSON.stringify(r.j));
    const op = (await c.query("SELECT op_id FROM yoyo_ops WHERE action = 'scan' LIMIT 1")).rows[0];
    srv = await srv.restart(); ({ login, call } = client(srv.B)); oc = await login('U1', srv.apin);
    const log = require('fs').readFileSync(srv.logFile, 'utf8');
    R('Yeniden açılışta migration tekrar uygulanmaz', (log.match(/Şema sürümleri uygulandı/g) || []).length === 1 && (log.match(/Veri migration/g) || []).length === 1);
    r = await call(oc, 'GET', '/api/audit/verify'); R('Yeniden açılışta zincir sürer', r.j.ok === true && r.j.count >= n, JSON.stringify(r.j));
    R('Onay talepleri kalıcı', (await call(oc, 'GET', '/api/state')).j.approvals.length >= 8);
    R('İşlem kimliği kaydı yeniden açılışta korunur', !!op);
  } finally {
    await c.end().catch(() => {}); await srv.stop();
    const ac2 = new pg.Client(admin.toString()); await ac2.connect(); await ac2.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {}); await ac2.end();
  }
  return true;
};
