'use strict';
/* =========================================================
   YOYO – Kalıcı depolama katmanı
   - DATABASE_URL tanımlıysa PostgreSQL (bulut kurulumu)
   - Değilse yerel dosyalar: data/db.json, data/photos, data/sessions.json
   Her iki depo da aynı arayüzü sunar.
   ========================================================= */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

/* ---------------- Dosya deposu ---------------- */
function fileStore(DATA) {
  const PHOTOS = path.join(DATA, 'photos'), DBF = path.join(DATA, 'db.json'), SESF = path.join(DATA, 'sessions.json');
  fs.mkdirSync(PHOTOS, { recursive: true });
  const atomic = (file, text) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };
  let sessions = {};
  try { sessions = JSON.parse(fs.readFileSync(SESF, 'utf8')); } catch (e) {}
  return {
    name: 'dosya (' + DATA + ')',
    async init() {},
    async load() {
      try { return JSON.parse(fs.readFileSync(DBF, 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    // Dosya deposunda değişiklik ayrımı yapmadan tüm belge yazılır
    async save(db) { atomic(DBF, JSON.stringify(db)); },
    async putPhoto(id, shipmentId, mime, buf) {
      const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
      fs.writeFileSync(path.join(PHOTOS, id + '.' + ext), buf);
      return { sha256: sha256(buf), size: buf.length };
    },
    async getPhoto(id) {
      for (const [ext, mime] of [['jpg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']]) {
        const f = path.join(PHOTOS, path.basename(id) + '.' + ext);
        if (fs.existsSync(f)) return { mime, buf: fs.readFileSync(f) };
      }
      // önceki sürümde dosya adı uzantısıyla birlikte kayıtlıydı
      const legacy = path.join(PHOTOS, path.basename(id));
      if (fs.existsSync(legacy)) return { mime: 'image/jpeg', buf: fs.readFileSync(legacy) };
      return null;
    },
    async deletePhotos(shipmentId) {
      for (const f of fs.readdirSync(PHOTOS)) if (f.startsWith(shipmentId + '-')) fs.unlinkSync(path.join(PHOTOS, f));
    },
    async loadSessions() { return Object.entries(sessions).map(([hash, v]) => ({ hash, uid: v.uid, exp: v.exp })); },
    async putSession(hash, uid, exp) { sessions[hash] = { uid, exp }; atomic(SESF, JSON.stringify(sessions)); },
    async deleteSession(hash) { delete sessions[hash]; atomic(SESF, JSON.stringify(sessions)); },
    async deleteSessionsOf(uid) { for (const k of Object.keys(sessions)) if (sessions[k].uid === uid) delete sessions[k]; atomic(SESF, JSON.stringify(sessions)); },
    async close() {}
  };
}

/* ---------------- PostgreSQL deposu ---------------- */
function pgStore(url) {
  let Pool;
  try { ({ Pool } = require('pg')); }
  catch (e) { throw new Error('PostgreSQL için "pg" paketi gerekli. Proje klasöründe "npm install" çalıştırın.'); }
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  // Bulut sağlayıcıların verdiği sslmode=require yerine sertifikayı da doğrulayan verify-full kullan
  if (!local) url = url.replace(/sslmode=(require|prefer|verify-ca)/, 'sslmode=verify-full');
  const pool = new Pool({ connectionString: url, ssl: local || /sslmode=disable/.test(url) ? false : { rejectUnauthorized: false }, max: 5 });
  pool.on('error', e => console.error('PostgreSQL bağlantı hatası:', e.message));
  // Son kaydedilen hâlleri tutarak yalnızca değişen kayıtlar yazılır
  const last = { meta: new Map(), ship: new Map() };
  return {
    name: 'PostgreSQL',
    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS yoyo_meta (key text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS yoyo_shipments (id text PRIMARY KEY, status text, data jsonb NOT NULL, created_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS yoyo_photos (id text PRIMARY KEY, shipment_id text, mime text NOT NULL, sha256 text NOT NULL, size int NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
        CREATE INDEX IF NOT EXISTS yoyo_photos_ship ON yoyo_photos (shipment_id);
        CREATE TABLE IF NOT EXISTS yoyo_sessions (token_hash text PRIMARY KEY, uid text NOT NULL, exp bigint NOT NULL);`);
    },
    async load() {
      const meta = await pool.query('SELECT key, data FROM yoyo_meta');
      if (!meta.rows.length) return null;
      const m = Object.fromEntries(meta.rows.map(r => [r.key, r.data]));
      const sh = await pool.query('SELECT id, data FROM yoyo_shipments ORDER BY created_at, id');
      meta.rows.forEach(r => last.meta.set(r.key, JSON.stringify(r.data)));
      sh.rows.forEach(r => last.ship.set(r.id, JSON.stringify(r.data)));
      return { products: m.products || [], users: m.users || [], settings: m.settings, pickups: m.pickups || [], shipments: sh.rows.map(r => r.data) };
    },
    async save(db) {
      // Anlık görüntü: tüm JSON metinleri ilk await'ten ÖNCE, senkron üretilir. Kayıt sürerken bellekteki db
      // değişirse, veritabanına yazılan ve önbelleğe (last) işlenen metin aynı kalır; yeni değişiklik bir sonraki
      // kayıtta fark olarak görülür ve yazılır (kayıp güncelleme olmaz).
      const metaJ = new Map(), shipJ = new Map(), shipSt = new Map(), shipCr = new Map();
      for (const key of ['products', 'users', 'settings', 'pickups']) if (db[key] !== undefined) metaJ.set(key, JSON.stringify(db[key]));
      for (const s of db.shipments) { shipJ.set(s.id, JSON.stringify(s)); shipSt.set(s.id, s.status); shipCr.set(s.id, (s.times && s.times.created) || Date.now()); }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const [key, j] of metaJ) {
          if (last.meta.get(key) !== j) {
            await client.query('INSERT INTO yoyo_meta (key, data, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()', [key, j]);
          }
        }
        for (const [id, j] of shipJ) {
          if (last.ship.get(id) !== j) {
            await client.query(
              'INSERT INTO yoyo_shipments (id, status, data, created_at, updated_at) VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), now()) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data = EXCLUDED.data, updated_at = now()',
              [id, shipSt.get(id), j, shipCr.get(id)]);
          }
        }
        const removed = [...last.ship.keys()].filter(id => !shipJ.has(id));
        if (removed.length) await client.query('DELETE FROM yoyo_shipments WHERE id = ANY($1)', [removed]);
        await client.query('COMMIT');
        // yalnızca başarılı işlemden sonra önbelleği güncelle
        for (const [key, j] of metaJ) last.meta.set(key, j);
        for (const [id, j] of shipJ) last.ship.set(id, j);
        removed.forEach(id => last.ship.delete(id));
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
    },
    async putPhoto(id, shipmentId, mime, buf) {
      const h = sha256(buf);
      await pool.query('INSERT INTO yoyo_photos (id, shipment_id, mime, sha256, size, data) VALUES ($1, $2, $3, $4, $5, $6)', [id, shipmentId, mime, h, buf.length, buf]);
      return { sha256: h, size: buf.length };
    },
    async getPhoto(id) {
      const r = await pool.query('SELECT mime, data FROM yoyo_photos WHERE id = $1', [id]);
      return r.rows[0] ? { mime: r.rows[0].mime, buf: r.rows[0].data } : null;
    },
    async deletePhotos(shipmentId) { await pool.query('DELETE FROM yoyo_photos WHERE shipment_id = $1', [shipmentId]); },
    async loadSessions() {
      await pool.query('DELETE FROM yoyo_sessions WHERE exp < $1', [Date.now()]);
      return (await pool.query('SELECT token_hash AS hash, uid, exp FROM yoyo_sessions')).rows.map(r => ({ hash: r.hash, uid: r.uid, exp: +r.exp }));
    },
    async putSession(hash, uid, exp) { await pool.query('INSERT INTO yoyo_sessions (token_hash, uid, exp) VALUES ($1, $2, $3) ON CONFLICT (token_hash) DO UPDATE SET exp = EXCLUDED.exp', [hash, uid, exp]); },
    async deleteSession(hash) { await pool.query('DELETE FROM yoyo_sessions WHERE token_hash = $1', [hash]); },
    async deleteSessionsOf(uid) { await pool.query('DELETE FROM yoyo_sessions WHERE uid = $1', [uid]); },
    async close() { await pool.end(); }
  };
}

module.exports = function createStore({ DATA }) {
  const url = process.env.DATABASE_URL;
  return url ? pgStore(url) : fileStore(DATA);
};
module.exports.sha256 = sha256;
