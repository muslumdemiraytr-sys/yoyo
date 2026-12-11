// YOYO test çalıştırıcı:  npm test   (ya da: node tests/run.js)
// 1) Faz 1 uçtan uca testleri dosya deposuyla, geçici klasörde (gerçek data/ klasörüne dokunmaz).
// 2) Faz 2: motor birim testleri (sunucusuz) ve uçtan uca testler (ayrı geçici sunucu).
// 3) Faz 3: durum makinesi, POD ve KPI motor testleri; uçtan uca POD, KPI, tesis izolasyonu, entegrasyon API'si ve webhook (ayrı sunucu).
// 4) TEST_DATABASE_URL yerel bir PostgreSQL'i gösteriyorsa aynı testler + PostgreSQL'e özgü kontroller, geçici veritabanında.
'use strict';
const fs = require('fs');
const { startServer, reporter } = require('./helpers');
const faz1 = require('./faz1.test');
const pgTests = require('./pg.test');
const engineTests = require('./engine.test');
const faz2 = require('./faz2.test');
const faz3Engine = require('./faz3.engine.test');
const faz3 = require('./faz3.test');
const security = require('./security.test');
const denetim = require('./denetim.test');
// webhook yeniden denemeleri testte kısa beklesin
process.env.YOYO_WEBHOOK_RETRY_MS = process.env.YOYO_WEBHOOK_RETRY_MS || '100';
// testteki webhook alıcısı 127.0.0.1'de çalışır: iç ağ engeli yalnızca güvenlik testinde (ayrı sunucu) açık
process.env.YOYO_WEBHOOK_ALLOW_PRIVATE = '1';

(async () => {
  let failed = 0;
  const a = reporter('Faz 1 · dosya deposu');
  const srv = await startServer();
  try { await faz1({ B: srv.B, data: srv.data, apin: srv.apin }, a.R); }
  catch (e) { a.R('Test akışı çöktü', false, e.stack); }
  finally { await srv.stop(); }
  failed += a.print();
  if (!failed) fs.rmSync(srv.dir, { recursive: true, force: true }); else console.log('Sunucu günlüğü: ' + srv.logFile);

  const m = reporter('Faz 2 · motor (birim)');
  try { engineTests(m.R); } catch (e) { m.R('Motor testi çöktü', false, e.stack); }
  failed += m.print();

  const f2 = reporter('Faz 2 · hazırlık, yükleme doğrulama, ADR (uçtan uca)');
  const srv2 = await startServer();
  let f2fail = 0;
  try { await faz2({ B: srv2.B, apin: srv2.apin }, f2.R); }
  catch (e) { f2.R('Test akışı çöktü', false, e.stack); }
  finally { await srv2.stop(); }
  f2fail = f2.print(); failed += f2fail;
  if (!f2fail) fs.rmSync(srv2.dir, { recursive: true, force: true }); else console.log('Sunucu günlüğü: ' + srv2.logFile);

  const m3 = reporter('Faz 3 · durum makinesi, POD, KPI (motor)');
  try { faz3Engine(m3.R); } catch (e) { m3.R('Motor testi çöktü', false, e.stack); }
  failed += m3.print();

  const f3 = reporter('Faz 3 · sevkiyat yaşam döngüsü, POD, KPI, entegrasyon API, webhook (uçtan uca)');
  const srv3 = await startServer();
  let f3fail = 0;
  try { await faz3({ B: srv3.B, apin: srv3.apin }, f3.R); }
  catch (e) { f3.R('Test akışı çöktü', false, e.stack); }
  finally { await srv3.stop(); }
  f3fail = f3.print(); failed += f3fail;
  if (!f3fail) fs.rmSync(srv3.dir, { recursive: true, force: true }); else console.log('Sunucu günlüğü: ' + srv3.logFile);

  // Güvenlik denetimi bulguları: görev ayrılığı, tesis izolasyonu, arşivli silme, webhook SSRF (iç ağ engeli açık)
  const sc = reporter('Güvenlik · görev ayrılığı, tesis izolasyonu, silme, webhook SSRF (uçtan uca)');
  const srvS = await startServer({ env: { YOYO_WEBHOOK_ALLOW_PRIVATE: '0' } });
  let scfail = 0;
  try { await security(srvS, sc.R); }
  catch (e) { sc.R('Test akışı çöktü', false, e.stack); }
  finally { await srvS.stop(); }
  scfail = sc.print(); failed += scfail;
  if (!scfail) fs.rmSync(srvS.dir, { recursive: true, force: true }); else console.log('Sunucu günlüğü: ' + srvS.logFile);

  // Denetim bulguları: onay kapısı / mühür, kayıt hatasında geri alma, alım ADR, kısmi teslim sırası
  const dn = reporter('Denetim · onay kapısı, mühür, kayıt hatası, alım ADR, teslim sırası (uçtan uca)');
  const srvD = await startServer();
  let dnfail = 0;
  try { await denetim(srvD, dn.R); }
  catch (e) { dn.R('Test akışı çöktü', false, e.stack); }
  finally { await srvD.stop(); }
  dnfail = dn.print(); failed += dnfail;
  if (!dnfail) fs.rmSync(srvD.dir, { recursive: true, force: true }); else console.log('Sunucu günlüğü: ' + srvD.logFile);

  if (process.env.TEST_DATABASE_URL) {
    const b = reporter('Faz 1 · PostgreSQL'), c = reporter('PostgreSQL bütünlük');
    try { await pgTests(b.R, c.R); } catch (e) { c.R('PostgreSQL testi çöktü', false, e.message); }
    failed += b.print() + c.print();
  } else console.log('\n(PostgreSQL testleri atlandı: TEST_DATABASE_URL tanımlı değil)');
  process.exitCode = failed ? 1 : 0;
})();
