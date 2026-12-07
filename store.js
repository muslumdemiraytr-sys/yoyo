'use strict';
/* =========================================================
   YOYO – Kalıcı depolama katmanı
   - DATABASE_URL tanımlıysa PostgreSQL (bulut kurulumu)
   - Değilse yerel dosyalar: data/db.json, data/photos, data/sessions.json
   Her iki depo da aynı arayüzü sunar.

   Şema sürümleri (migration): PostgreSQL'de yoyo_schema tablosunda, dosya deposunda data/schema.json'da tutulur.
   Eksik sürümler açılışta sırayla, her biri kendi transaction'ı içinde uygulanır; yalnızca ileri gidilir.

   Yalnızca eklemeye açık (append-only) kayıtlar:
   - yoyo_audit        : denetim kaydı (eski/yeni değer, kişi, gerekçe, cihaz, sunucu zamanı, hash zinciri)
   - yoyo_seal_events  : mühür olay geçmişi (atandı / takıldı / doğrulandı / kırıldı / değiştirildi)
   PostgreSQL'de UPDATE, DELETE ve TRUNCATE tetikleyiciyle reddedilir. Dosya deposunda .ndjson dosyalarına
   yalnızca satır eklenir. Her kayıt bir öncekinin özetini (prev_hash) içerir; araya ekleme / değiştirme
   doğrulamada (verifyAudit) ortaya çıkar.
   ========================================================= */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
// Anahtar sırasından bağımsız JSON (jsonb anahtarları yeniden sıralar; özet yine aynı çıkmalı)
const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);
const AUDIT_COLS = ['t', 'entity_type', 'entity_id', 'action', 'old_values', 'new_values', 'actor_id', 'actor_name', 'actor_role', 'reason', 'ip_device_info', 'op_id', 'client_ts'];
const auditHash = (prev, r) => sha256(prev + '|' + canon(AUDIT_COLS.map(k => r[k] === undefined ? null : r[k])));
const SEAL_COLS = ['id', 't', 'shipment_id', 'plate', 'event', 'seal_number', 'seal_type', 'prev_number', 'reason', 'actor_id', 'actor_name', 'approved_by', 'approval_id', 'photo_url', 'photo_sha256', 'location', 'client_ts'];
const META_KEYS = ['products', 'users', 'settings', 'pickups', 'approvals', 'schema', 'trash'];
const GENESIS = '0'.repeat(64);
const OPS_TTL = 30 * 24 * 3600 * 1000;

// Denetim kaydı sorgusu (her iki depo için ortak süzgeç)
function auditMatch(r, f) {
  if (f.entity_type && r.entity_type !== f.entity_type) return false;
  if (f.entity_id && r.entity_id !== f.entity_id) return false;
  if (f.actor_id && r.actor_id !== f.actor_id) return false;
  if (f.action && r.action !== f.action) return false;
  if (f.from && r.t < f.from) return false;
  if (f.to && r.t > f.to) return false;
  if (f.q && !JSON.stringify([r.entity_id, r.old_values, r.new_values, r.reason]).includes(f.q)) return false;
  return true;
}
// Zinciri baştan doğrular: her kaydın özeti yeniden hesaplanır ve bir öncekine bağlı olmalıdır
function verifyChain(rows) {
  let prev = GENESIS;
  for (const r of rows) {
    if (r.prev_hash !== prev) return { ok: false, count: rows.length, brokenAt: r.id, why: 'Zincir kopuk: önceki kaydın özeti uyuşmuyor (araya kayıt eklenmiş ya da kayıt silinmiş).' };
    if (auditHash(prev, r) !== r.hash) return { ok: false, count: rows.length, brokenAt: r.id, why: 'Kaydın içeriği değiştirilmiş (özet uyuşmuyor).' };
    prev = r.hash;
  }
  return { ok: true, count: rows.length, last: prev };
}

/* ---------------- Dosya deposu ---------------- */
// Dosya deposunda tablo yoktur; sürümler yine kaydedilir ki iki depo aynı geçmişi raporlasın
const FILE_MIGRATIONS = [
  { v: 1, name: 'Temel kayıtlar (db.json, fotoğraflar, oturumlar)' },
  { v: 2, name: 'Denetim kaydı (audit.ndjson, yalnızca ekleme)' },
  { v: 3, name: 'Idempotency işlem kaydı (ops.json)' },
  { v: 4, name: 'Mühür olay geçmişi (seal_events.ndjson, yalnızca ekleme)' },
  { v: 5, name: 'Fotoğraf kanıt bilgisi (yükleyen, cihaz zamanı, tür)' }
];
function fileStore(DATA) {
  const PHOTOS = path.join(DATA, 'photos'), DBF = path.join(DATA, 'db.json'), SESF = path.join(DATA, 'sessions.json');
  const AUDF = path.join(DATA, 'audit.ndjson'), SEALF = path.join(DATA, 'seal_events.ndjson'), OPSF = path.join(DATA, 'ops.json'), SCHF = path.join(DATA, 'schema.json');
  fs.mkdirSync(PHOTOS, { recursive: true });
  const atomic = (file, text) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };
  const readNd = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };
  let sessions = {}, ops = {}, schema = [], auditSeq = 0, lastHash = GENESIS, auditQ = Promise.resolve();
  try { sessions = JSON.parse(fs.readFileSync(SESF, 'utf8')); } catch (e) {}
  try { ops = JSON.parse(fs.readFileSync(OPSF, 'utf8')); } catch (e) {}
  const photoFile = id => { for (const ext of ['jpg', 'png', 'webp']) { const f = path.join(PHOTOS, path.basename(id) + '.' + ext); if (fs.existsSync(f)) return f; } return null; };
  return {
    name: 'dosya (' + DATA + ')',
    async init() {
      try { schema = JSON.parse(fs.readFileSync(SCHF, 'utf8')); } catch (e) { schema = []; }
      const have = new Set(schema.map(x => x.v)), added = FILE_MIGRATIONS.filter(m => !have.has(m.v));
      if (added.length) { schema = schema.concat(added.map(m => ({ v: m.v, name: m.name, at: Date.now() }))); atomic(SCHF, JSON.stringify(schema)); }
      const rows = readNd(AUDF); auditSeq = rows.length; lastHash = rows.length ? rows[rows.length - 1].hash : GENESIS;
      return added.map(m => m.v);
    },
    async schemaInfo() { return schema; },
    async load() {
      try { return JSON.parse(fs.readFileSync(DBF, 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    // Dosya deposunda değişiklik ayrımı yapmadan tüm belge yazılır
    async save(db) { atomic(DBF, JSON.stringify(db)); },
    async putPhoto(id, ownerId, mime, buf, meta = {}) {
      const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
      const rec = { id, owner_id: ownerId, mime, sha256: sha256(buf), size: buf.length, server_ts: Date.now(), uploader_id: meta.uploader_id || null, client_ts: meta.client_ts || null, kind: meta.kind || null };
      fs.writeFileSync(path.join(PHOTOS, id + '.' + ext), buf);
      fs.writeFileSync(path.join(PHOTOS, id + '.json'), JSON.stringify(rec));
      return rec;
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
    async getPhotoMeta(id) {
      try { return JSON.parse(fs.readFileSync(path.join(PHOTOS, path.basename(id) + '.json'), 'utf8')); }
      catch (e) { const f = photoFile(id); return f ? { id, legacy: true } : null; }
    },
    async deletePhotos(ownerId) {
      for (const f of fs.readdirSync(PHOTOS)) if (f.startsWith(ownerId + '-')) fs.unlinkSync(path.join(PHOTOS, f));
    },
    async loadSessions() { return Object.entries(sessions).map(([hash, v]) => ({ hash, uid: v.uid, exp: v.exp })); },
    async putSession(hash, uid, exp) { sessions[hash] = { uid, exp }; atomic(SESF, JSON.stringify(sessions)); },
    async deleteSession(hash) { delete sessions[hash]; atomic(SESF, JSON.stringify(sessions)); },
    async deleteSessionsOf(uid) { for (const k of Object.keys(sessions)) if (sessions[k].uid === uid) delete sessions[k]; atomic(SESF, JSON.stringify(sessions)); },
    // Denetim kaydı: sırayla eklenir (hash zinciri bozulmasın)
    appendAudit(rec) {
      const p = auditQ.then(() => {
        const r = Object.assign({}, rec, { id: ++auditSeq, prev_hash: lastHash });
        r.hash = auditHash(lastHash, r);
        fs.appendFileSync(AUDF, JSON.stringify(r) + '\n');
        lastHash = r.hash; return r;
      });
      auditQ = p.catch(() => {}); return p;
    },
    async queryAudit(f = {}) {
      const rows = readNd(AUDF).filter(r => auditMatch(r, f));
      return rows.reverse().slice(0, Math.min(+f.limit || 200, 2000));
    },
    async verifyAudit() { return verifyChain(readNd(AUDF)); },
    async appendSealEvent(rec) { fs.appendFileSync(SEALF, JSON.stringify(rec) + '\n'); return rec; },
    async sealEventsOf(shipmentId) { return readNd(SEALF).filter(r => !shipmentId || r.shipment_id === shipmentId); },
    async loadOps(since) { return Object.values(ops).filter(o => o.t >= since); },
    async putOp(rec) {
      ops[rec.op_id] = rec;
      const old = Date.now() - OPS_TTL; for (const k of Object.keys(ops)) if (ops[k].t < old) delete ops[k];
      atomic(OPSF, JSON.stringify(ops));
    },
    async close() {}
  };
}

/* ---------------- PostgreSQL deposu ---------------- */
const APPEND_ONLY = t => `
  DROP TRIGGER IF EXISTS ${t}_ro ON ${t};
  CREATE TRIGGER ${t}_ro BEFORE UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION yoyo_append_only();
  DROP TRIGGER IF EXISTS ${t}_tr ON ${t};
  CREATE TRIGGER ${t}_tr BEFORE TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION yoyo_append_only();`;
const PG_MIGRATIONS = [
  { v: 1, name: 'Temel tablolar', sql: `
    CREATE TABLE IF NOT EXISTS yoyo_meta (key text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS yoyo_shipments (id text PRIMARY KEY, status text, data jsonb NOT NULL, created_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS yoyo_photos (id text PRIMARY KEY, shipment_id text, mime text NOT NULL, sha256 text NOT NULL, size int NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS yoyo_photos_ship ON yoyo_photos (shipment_id);
    CREATE TABLE IF NOT EXISTS yoyo_sessions (token_hash text PRIMARY KEY, uid text NOT NULL, exp bigint NOT NULL);` },
  { v: 2, name: 'Denetim kaydı (yalnızca ekleme, hash zinciri)', sql: `
    CREATE TABLE IF NOT EXISTS yoyo_audit (
      id bigserial PRIMARY KEY, t bigint NOT NULL, server_ts timestamptz NOT NULL DEFAULT now(),
      entity_type text NOT NULL, entity_id text, action text NOT NULL, old_values jsonb, new_values jsonb,
      actor_id text, actor_name text, actor_role text, reason text, ip_device_info jsonb, op_id text, client_ts bigint,
      prev_hash text NOT NULL, hash text NOT NULL UNIQUE);
    CREATE INDEX IF NOT EXISTS yoyo_audit_entity ON yoyo_audit (entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS yoyo_audit_t ON yoyo_audit (t);
    CREATE INDEX IF NOT EXISTS yoyo_audit_op ON yoyo_audit (op_id);
    CREATE OR REPLACE FUNCTION yoyo_append_only() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN RAISE EXCEPTION 'YOYO: % tablosu yalnızca eklemeye açıktır (değiştirilemez).', TG_TABLE_NAME; END $f$;
    ${APPEND_ONLY('yoyo_audit')}` },
  { v: 3, name: 'Idempotency işlem kaydı', sql: `
    CREATE TABLE IF NOT EXISTS yoyo_ops (op_id text PRIMARY KEY, uid text NOT NULL, action text NOT NULL, target text,
      request_hash text, response jsonb NOT NULL, client_ts bigint, t bigint NOT NULL);
    CREATE INDEX IF NOT EXISTS yoyo_ops_t ON yoyo_ops (t);` },
  { v: 4, name: 'Mühür olay geçmişi (yalnızca ekleme)', sql: `
    CREATE TABLE IF NOT EXISTS yoyo_seal_events (
      id text PRIMARY KEY, t bigint NOT NULL, server_ts timestamptz NOT NULL DEFAULT now(), shipment_id text NOT NULL, plate text,
      event text NOT NULL, seal_number text, seal_type text, prev_number text, reason text, actor_id text, actor_name text,
      approved_by text, approval_id text, photo_url text, photo_sha256 text, location text, client_ts bigint);
    CREATE INDEX IF NOT EXISTS yoyo_seal_events_ship ON yoyo_seal_events (shipment_id);
    ${APPEND_ONLY('yoyo_seal_events')}` },
  { v: 5, name: 'Fotoğraf kanıt bilgisi', sql: `
    ALTER TABLE yoyo_photos ADD COLUMN IF NOT EXISTS uploader_id text;
    ALTER TABLE yoyo_photos ADD COLUMN IF NOT EXISTS client_ts bigint;
    ALTER TABLE yoyo_photos ADD COLUMN IF NOT EXISTS kind text;
    ALTER TABLE yoyo_photos ADD COLUMN IF NOT EXISTS server_ts bigint;` }
];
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
  let lastHash = GENESIS, auditQ = Promise.resolve();
  const toAudit = r => Object.assign({}, r, { id: +r.id, t: +r.t, client_ts: r.client_ts == null ? null : +r.client_ts });
  return {
    name: 'PostgreSQL',
    async init() {
      const c = await pool.connect(), applied = [];
      try {
        // aynı veritabanına bağlanan iki sunucu aynı anda migration çalıştırmasın
        await c.query('SELECT pg_advisory_lock(727301)');
        await c.query('CREATE TABLE IF NOT EXISTS yoyo_schema (version int PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
        const have = new Set((await c.query('SELECT version FROM yoyo_schema')).rows.map(r => r.version));
        for (const m of PG_MIGRATIONS) {
          if (have.has(m.v)) continue;
          try {
            await c.query('BEGIN'); await c.query(m.sql);
            await c.query('INSERT INTO yoyo_schema (version, name) VALUES ($1, $2)', [m.v, m.name]);
            await c.query('COMMIT'); applied.push(m.v);
          } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw new Error(`Şema sürümü ${m.v} (${m.name}) uygulanamadı: ${e.message}`); }
        }
        const lh = await c.query('SELECT hash FROM yoyo_audit ORDER BY id DESC LIMIT 1');
        lastHash = lh.rows[0] ? lh.rows[0].hash : GENESIS;
      } finally { await c.query('SELECT pg_advisory_unlock(727301)').catch(() => {}); c.release(); }
      return applied;
    },
    async schemaInfo() { return (await pool.query('SELECT version AS v, name, extract(epoch from applied_at)*1000 AS at FROM yoyo_schema ORDER BY version')).rows.map(r => ({ v: r.v, name: r.name, at: +r.at })); },
    async load() {
      const meta = await pool.query('SELECT key, data FROM yoyo_meta');
      if (!meta.rows.length) return null;
      const m = Object.fromEntries(meta.rows.map(r => [r.key, r.data]));
      const sh = await pool.query('SELECT id, data FROM yoyo_shipments ORDER BY created_at, id');
      meta.rows.forEach(r => last.meta.set(r.key, JSON.stringify(r.data)));
      sh.rows.forEach(r => last.ship.set(r.id, JSON.stringify(r.data)));
      return { products: m.products || [], users: m.users || [], settings: m.settings, pickups: m.pickups || [], approvals: m.approvals || [], trash: m.trash || [], schema: m.schema, shipments: sh.rows.map(r => r.data) };
    },
    async save(db) {
      // Anlık görüntü: tüm JSON metinleri ilk await'ten ÖNCE, senkron üretilir. Kayıt sürerken bellekteki db
      // değişirse, veritabanına yazılan ve önbelleğe (last) işlenen metin aynı kalır; yeni değişiklik bir sonraki
      // kayıtta fark olarak görülür ve yazılır (kayıp güncelleme olmaz).
      const metaJ = new Map(), shipJ = new Map(), shipSt = new Map(), shipCr = new Map();
      for (const key of META_KEYS) if (db[key] !== undefined) metaJ.set(key, JSON.stringify(db[key]));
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
    async putPhoto(id, ownerId, mime, buf, meta = {}) {
      const rec = { id, owner_id: ownerId, mime, sha256: sha256(buf), size: buf.length, server_ts: Date.now(), uploader_id: meta.uploader_id || null, client_ts: meta.client_ts || null, kind: meta.kind || null };
      await pool.query('INSERT INTO yoyo_photos (id, shipment_id, mime, sha256, size, data, uploader_id, client_ts, kind, server_ts) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [id, ownerId, mime, rec.sha256, buf.length, buf, rec.uploader_id, rec.client_ts, rec.kind, rec.server_ts]);
      return rec;
    },
    async getPhoto(id) {
      const r = await pool.query('SELECT mime, data FROM yoyo_photos WHERE id = $1', [id]);
      return r.rows[0] ? { mime: r.rows[0].mime, buf: r.rows[0].data } : null;
    },
    async getPhotoMeta(id) {
      const r = await pool.query('SELECT id, shipment_id AS owner_id, mime, sha256, size, uploader_id, client_ts, kind, server_ts, extract(epoch from created_at)*1000 AS created FROM yoyo_photos WHERE id = $1', [id]);
      if (!r.rows[0]) return null;
      const x = r.rows[0];
      return Object.assign(x, { size: +x.size, client_ts: x.client_ts == null ? null : +x.client_ts, server_ts: x.server_ts == null ? Math.round(+x.created) : +x.server_ts, legacy: x.server_ts == null });
    },
    async deletePhotos(ownerId) { await pool.query('DELETE FROM yoyo_photos WHERE shipment_id = $1', [ownerId]); },
    async loadSessions() {
      await pool.query('DELETE FROM yoyo_sessions WHERE exp < $1', [Date.now()]);
      return (await pool.query('SELECT token_hash AS hash, uid, exp FROM yoyo_sessions')).rows.map(r => ({ hash: r.hash, uid: r.uid, exp: +r.exp }));
    },
    async putSession(hash, uid, exp) { await pool.query('INSERT INTO yoyo_sessions (token_hash, uid, exp) VALUES ($1, $2, $3) ON CONFLICT (token_hash) DO UPDATE SET exp = EXCLUDED.exp', [hash, uid, exp]); },
    async deleteSession(hash) { await pool.query('DELETE FROM yoyo_sessions WHERE token_hash = $1', [hash]); },
    async deleteSessionsOf(uid) { await pool.query('DELETE FROM yoyo_sessions WHERE uid = $1', [uid]); },
    appendAudit(rec) {
      const p = auditQ.then(async () => {
        const r = Object.assign({}, rec, { prev_hash: lastHash });
        r.hash = auditHash(lastHash, r);
        const q = await pool.query(`INSERT INTO yoyo_audit (t, server_ts, entity_type, entity_id, action, old_values, new_values, actor_id, actor_name, actor_role, reason, ip_device_info, op_id, client_ts, prev_hash, hash)
          VALUES ($1::bigint, to_timestamp($1::bigint / 1000.0), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
          [r.t, r.entity_type, r.entity_id, r.action, JSON.stringify(r.old_values ?? null), JSON.stringify(r.new_values ?? null), r.actor_id, r.actor_name, r.actor_role, r.reason, JSON.stringify(r.ip_device_info ?? null), r.op_id, r.client_ts, r.prev_hash, r.hash]);
        lastHash = r.hash; r.id = +q.rows[0].id; return r;
      });
      auditQ = p.catch(() => {}); return p;
    },
    async queryAudit(f = {}) {
      const w = [], a = [];
      const add = (sql, v) => { a.push(v); w.push(sql.replace('?', '$' + a.length)); };
      if (f.entity_type) add('entity_type = ?', f.entity_type);
      if (f.entity_id) add('entity_id = ?', f.entity_id);
      if (f.actor_id) add('actor_id = ?', f.actor_id);
      if (f.action) add('action = ?', f.action);
      if (f.from) add('t >= ?', f.from);
      if (f.to) add('t <= ?', f.to);
      if (f.q) add("(coalesce(entity_id,'') || old_values::text || new_values::text || coalesce(reason,'')) LIKE ?", '%' + f.q + '%');
      a.push(Math.min(+f.limit || 200, 2000));
      const r = await pool.query(`SELECT * FROM yoyo_audit ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT $${a.length}`, a);
      return r.rows.map(toAudit);
    },
    async verifyAudit() { return verifyChain((await pool.query('SELECT * FROM yoyo_audit ORDER BY id')).rows.map(toAudit)); },
    async appendSealEvent(rec) {
      await pool.query(`INSERT INTO yoyo_seal_events (${SEAL_COLS.join(', ')}) VALUES (${SEAL_COLS.map((c, i) => '$' + (i + 1)).join(', ')})`, SEAL_COLS.map(c => rec[c] ?? null));
      return rec;
    },
    async sealEventsOf(shipmentId) {
      const r = await pool.query(`SELECT ${SEAL_COLS.join(', ')} FROM yoyo_seal_events ${shipmentId ? 'WHERE shipment_id = $1' : ''} ORDER BY t`, shipmentId ? [shipmentId] : []);
      return r.rows.map(x => Object.assign(x, { t: +x.t, client_ts: x.client_ts == null ? null : +x.client_ts }));
    },
    async loadOps(since) {
      await pool.query('DELETE FROM yoyo_ops WHERE t < $1', [Date.now() - OPS_TTL]);
      return (await pool.query('SELECT * FROM yoyo_ops WHERE t >= $1', [since])).rows.map(r => Object.assign(r, { t: +r.t, client_ts: r.client_ts == null ? null : +r.client_ts }));
    },
    async putOp(rec) {
      await pool.query('INSERT INTO yoyo_ops (op_id, uid, action, target, request_hash, response, client_ts, t) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (op_id) DO NOTHING',
        [rec.op_id, rec.uid, rec.action, rec.target, rec.request_hash, JSON.stringify(rec.response), rec.client_ts, rec.t]);
    },
    async close() { await pool.end(); }
  };
}

module.exports = function createStore({ DATA }) {
  const url = process.env.DATABASE_URL;
  return url ? pgStore(url) : fileStore(DATA);
};
module.exports.sha256 = sha256;
module.exports.canon = canon;
module.exports.verifyChain = verifyChain;
module.exports.PG_MIGRATIONS = PG_MIGRATIONS;
