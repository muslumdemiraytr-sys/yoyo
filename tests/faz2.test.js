// Faz 2 uçtan uca testleri (sunucu + dosya deposu): hazırlık alanları ve rezervasyon, yanlış araca okutma engeli,
// karantina, üç doğrulamalı yükleme planının atama / başlatma kapısı, ADR uygunluk ve "Sevke Hazır" öncesi kontrol listesi.
'use strict';
const crypto = require('crypto');
const E = require('../public/engine.js');
const { DEMO, PNG, client } = require('./helpers');

module.exports = async function faz2({ B, apin }, R) {
  const { login, call } = client(B);
  const F = r => (r.j && r.j.flash) || { type: r.j && r.j.errors ? 'err' : '?', msg: JSON.stringify(r.j).slice(0, 200) };
  const act = (c, s, a, b) => call(c, 'POST', `/api/shipments/${s}/${a}`, Object.assign({ opId: crypto.randomUUID() }, b || {}));
  const state = c => call(c, 'GET', '/api/state').then(r => r.j);
  const ship = async (c, id) => (await state(c)).shipments.find(x => x.id === id);
  const unit = (s, code) => s.units.find(u => u.code === code);
  const errs = r => (r.j.errors || []).join(' | ');
  async function loadAll(lc, fk, sid) {
    for (let g = 0; g < 300; g++) {
      const s = await ship(lc, sid); if (s.status !== 'YUKLENIYOR') return s;
      const pp = E.pendingPhoto(s);
      if (pp) { await act(fk, sid, 'photo', { stage: pp.id, data: PNG }); continue; }
      if (s.step >= s.plan.seq.length) { await act(lc, sid, 'close'); continue; }
      const r = await act(fk, sid, 'place', { code: s.plan.seq[s.step].code }); if (F(r).type !== 'ok') throw new Error('place ' + F(r).msg);
    }
  }
  const newShip = (o, b) => call(o, 'POST', '/api/shipments', Object.assign({ vtype: 'tir', loaderId: 'U3', seal: 'MH-F2-' + crypto.randomInt(1e5, 1e6), forkliftIds: ['U4'], info: { loadSide: 'ARKA' } }, b));

  const oc = await login('U1', apin), y2 = await login('U2', DEMO.U2), y3 = await login('U3', DEMO.U3), fk = await login('U4', DEMO.U4), d5 = await login('U5', DEMO.U5);
  R('Girişler', oc && y2 && y3 && fk && d5);
  let st = await state(oc); const s0 = st.shipments[0];

  /* 1. Migration ve alan tanımları */
  let r = await call(oc, 'GET', '/api/schema');
  R('Veri şeması ≥ v6 (hazırlık alanları)', r.j.data && r.j.data.version >= 6, JSON.stringify(r.j.data && r.j.data.version));
  const kinds = (st.settings.zones || []).map(z => z.kind);
  R('Varsayılan depo / rampa / hazırlık / karantina alanları', ['DEPO', 'RAMPA', 'HAZIRLIK', 'KARANTINA'].every(k => kinds.includes(k)), kinds.join(','));
  R('Yüklemeci alanları görür, şoför görmez', !!(await state(y3)).settings.zones && !(await state(d5)).settings.zones);
  r = await call(y3, 'POST', '/api/zones', { name: 'X', kind: 'HAZIRLIK' }); R('Alan tanımı yalnızca ofiste', r.status === 403, r.status);
  r = await call(oc, 'POST', '/api/zones', { name: 'Hazırlık B', kind: 'HAZIRLIK', capacity: 1, adrAllowed: false });
  const ZB = r.j.id; R('Yeni hazırlık alanı (kapasite 1)', r.j.ok && ZB, JSON.stringify(r.j));
  r = await call(oc, 'POST', '/api/zones', { name: 'hazırlık b', kind: 'HAZIRLIK' }); R('Aynı adla ikinci alan reddedilir', !!r.j.errors, JSON.stringify(r.j));
  r = await call(oc, 'POST', '/api/zones', { name: 'Y', kind: 'RAF', capacity: 0 }); R('Geçersiz tür ve kapasite reddedilir', (r.j.errors || []).length >= 2, JSON.stringify(r.j));

  /* 2. Plan uç noktası: üç doğrulama + ADR durumu, kayıt kapsamı */
  r = await call(oc, 'GET', `/api/shipments/${s0.id}/plan`);
  R('Plan uç noktası: fiziksel / ağırlık / erişim ayrı sonuç', r.j.plan && ['physical', 'weight', 'access'].every(k => r.j.plan.validation[k] && typeof r.j.plan.validation[k].ok === 'boolean') && r.j.live === true, JSON.stringify(Object.keys(r.j)));
  R('Plan uç noktası: ADR durumu (tam ADR, puan)', r.j.adr && r.j.adr.mode === 'TAM' && r.j.adr.points === 2700, JSON.stringify(r.j.adr && [r.j.adr.mode, r.j.adr.points]));
  r = await call(y3, 'GET', `/api/shipments/${s0.id}/plan`); R('Başka yüklemecinin aracının planı görülemez', r.status === 403, r.status);
  r = await call(d5, 'GET', `/api/shipments/${s0.id}/plan`); R('Şoför plan uç noktasını kullanamaz', r.status === 403, r.status);

  /* 3. Atamada doğrulama: fiziksel / erişim / ADR */
  r = await call(oc, 'POST', '/api/products', { name: 'Uzun Rulo', l: 120, w: 80, h: 210, kg: 300 }); const PT = r.j.id;
  r = await newShip(oc, { plate: '35 FZ 001', vtype: 'kamyonet', orders: [{ no: 'F2-K1', customer: 'A', lines: [{ pid: PT, qty: 2 }] }] });
  R('Atama: arka kapıdan geçmeyen yük reddedilir (fiziksel yerleşim)', /Fiziksel yerleşim/.test(errs(r)) && /kapı/.test(errs(r)), errs(r));
  r = await newShip(oc, { plate: '35 FZ 001', vtype: 'kamyonet', info: { loadSide: 'UST' }, orders: [{ no: 'F2-K1', customer: 'A', lines: [{ pid: PT, qty: 2 }] }] });
  R('Atama: aynı yük üstten yüklemeyle kabul edilir', r.j.ok === true, JSON.stringify(r.j));
  r = await call(oc, 'POST', '/api/products', { name: 'Patlayıcı', l: 60, w: 40, h: 50, kg: 80, adr_class: '1', compatibility_group: 'D', un_number: '0081', proper_shipping_name: 'EXPLOSIVE, BLASTING, TYPE A', transport_category: '1', adr_quantity: 5 });
  const PX = r.j.id; R('ADR ürün kartı (ERP alan adlarıyla)', !!PX, JSON.stringify(r.j));
  r = await newShip(oc, { plate: '35 FZ 002', info: { loadSide: 'ARKA', driverAdr: true, driverAdrExpiry: '2030-01-01' }, orders: [{ no: 'F2-X1', customer: 'A', lines: [{ pid: PX, qty: 1 }, { pid: 'P3', qty: 1 }] }] });
  R('Atama: ADR 7.5.2.1 yasak karışım reddedilir', /7\.5\.2\.1/.test(errs(r)), errs(r));
  r = await newShip(oc, { plate: '35 FZ 003', orders: [{ no: 'F2-Y1', customer: 'A', stopSeq: 1, unloadSide: 'YAN', lines: [{ pid: 'P1', qty: 2 }] }, { no: 'F2-Y2', customer: 'B', stopSeq: 2, lines: [{ pid: 'P1', qty: 2 }] }] });
  R('Atama: alıcının boşaltma yönü araçla uyumsuzsa reddedilir (erişilebilirlik)', /Teslimat erişilebilirliği/.test(errs(r)) && /F2-Y1/.test(errs(r)), errs(r));
  r = await newShip(oc, { plate: '35 FZ 004', orders: [{ no: 'F2-A1', customer: 'A', lines: [{ pid: 'P3', qty: 2 }] }] });
  R('Atama: tam ADR yükte sürücü ADR belgesi zorunlu', /ADR/.test(errs(r)) && /belge/.test(errs(r)), errs(r));
  r = await call(oc, 'POST', '/api/products', { name: 'Yapıştırıcı Paleti', l: 120, w: 80, h: 100, kg: 300, adr_class: '3', un_number: '1133', proper_shipping_name: 'ADHESIVES', packing_group: 'III', transport_category: '3', adr_quantity: 200 });
  const PM = r.j.id;
  r = await call(oc, 'POST', '/api/products', { name: 'LQ Koli', l: 60, w: 40, h: 40, kg: 20, adr_class: '8', un_number: '1760', proper_shipping_name: 'CORROSIVE LIQUID, N.O.S.', packing_group: 'II', limited_excepted_quantity: 'LQ' });
  r = await call(oc, 'GET', '/api/v1/products/' + r.j.id);
  R('Ürün API: limited_excepted_quantity / proper_shipping_name döner', r.j.limited_excepted_quantity === 'LQ' && r.j.proper_shipping_name === 'CORROSIVE LIQUID, N.O.S.', JSON.stringify(r.j).slice(0, 200));
  r = await newShip(oc, { plate: '35 FZ 005', orders: [{ no: 'F2-M1', customer: 'Muaf Müşteri', lines: [{ pid: PM, qty: 2 }, { pid: 'P1', qty: 2 }] }] });
  const sM = r.j.id; R('Atama: 1.1.3.6 muaf ADR yük sürücü belgesi olmadan atanır', r.j.ok === true, JSON.stringify(r.j));
  let s = await ship(y3, sM);
  const ids = s.adrState.items.map(i => i.id);
  R('Muaf yükte kontrol listesi: farkındalık eğitimi ve evrak var, turuncu plaka yok', s.adrState.mode === 'MUAF' && ids.includes('awareness') && ids.includes('doc') && !ids.includes('orange') && !s.adrState.ready, ids.join(','));
  const [m1, m2] = s.units.filter(u => u.pid === PM).map(u => u.code), [n1, n2] = s.units.filter(u => u.pid === 'P1').map(u => u.code);

  /* 4. Rampa / hazırlık alanı ataması */
  r = await act(y3, sM, 'setStaging', { staging: 'Z-HA' }); R('Rampa / alan atamasını yalnızca ofis yapar', r.status === 403, r.status);
  r = await act(oc, sM, 'setStaging', { staging: 'Z-HA' }); R('ADR\'li sevkiyat ADR\'ye uygun olmayan alana atanamaz', F(r).type === 'err', F(r).msg);
  r = await act(oc, sM, 'setStaging', { dock: 'Z-HA' }); R('Rampa olarak hazırlık alanı seçilemez', F(r).type === 'err', F(r).msg);
  r = await act(oc, sM, 'setStaging', { dock: 'Z-R1', staging: 'Z-HADR' }); s = await ship(oc, sM);
  R('Rampa ve ADR hazırlık alanı atanır', F(r).type === 'ok' && s.dockId === 'Z-R1' && s.stagingId === 'Z-HADR', F(r).msg);

  /* 5. Toplama, alan, kapasite, ADR alan kuralı */
  r = await act(y3, sM, 'pick', { code: n1 }); s = await ship(y3, sM);
  R('Toplama başladı → durum Toplanıyor', F(r).type === 'ok' && E.unitStage(unit(s, n1)) === 'TOPLANIYOR', F(r).msg);
  r = await act(y3, sM, 'stage', { code: n1, zone: ZB }); s = await ship(y3, sM);
  R('Alana alındı → durum Hazırlık alanında', F(r).type === 'ok' && unit(s, n1).zone === ZB && E.unitStage(unit(s, n1)) === 'HAZIR', F(r).msg);
  r = await act(y3, sM, 'stage', { code: n2, zone: ZB }); R('Alan kapasitesi aşılınca uyarı', F(r).type === 'warn' && /kapasite/.test(F(r).msg), F(r).msg);
  r = await act(y3, sM, 'stage', { code: m1, zone: ZB }); R('ADR\'li birim ADR\'ye uygun olmayan alana alınamaz', F(r).type === 'err' && /ADR/.test(F(r).msg), F(r).msg);
  r = await act(y3, sM, 'scan', { code: m2, zone: ZB }); R('ADR\'li birim uygun olmayan alanda okutulamaz', F(r).type === 'err', F(r).msg);
  r = await act(y3, sM, 'scan', { code: m1 }); s = await ship(y3, sM);
  R('Okutmada ofisin seçtiği ADR alanı kaydedilir', F(r).type === 'ok' && unit(s, m1).zone === 'Z-HADR', F(r).msg);

  /* 6. Başka sevkiyata rezerve SSCC / birim yanlış araca okutulur */
  const foreign = s0.units[1].code;
  r = await act(y3, sM, 'scan', { code: foreign });
  R('Rezerve birim yanlış araçta okutulunca engellenir', F(r).type === 'err' && /34 YYO 101/.test(F(r).msg) && /rezerve/.test(F(r).msg), F(r).msg);
  let o0 = await ship(oc, s0.id);
  R('Rezerve olduğu sevkiyata uyarı yazılır (birim + olay kaydı)', (unit(o0, foreign).misScans || []).some(m => m.shipId === sM) && o0.log.some(l => /yanlış araca/.test(l.msg)));
  r = await act(y3, sM, 'stage', { code: foreign, zone: ZB }); R('Rezerve birim başka sevkiyatın alanına da alınamaz', F(r).type === 'err', F(r).msg);
  r = await call(oc, 'GET', '/api/audit?entity_type=shipment&entity_id=' + s0.id + '&action=misscan');
  R('Yanlış araca okutma denetim izinde', (r.j.rows || []).length >= 1, JSON.stringify(r.j).slice(0, 150));
  r = await call(oc, 'GET', '/api/staging');
  R('Hazırlık stoku: birimler, alanlar, uyarılar, özet', Array.isArray(r.j.units) && r.j.alerts.some(a => a.code === foreign && a.plate === '35 FZ 005') && r.j.summary.HAZIR >= 3 && r.j.zones.find(z => z.id === ZB).count === 2, JSON.stringify(r.j.summary));
  R('Hazırlık stoku: her birimin rezerve sevkiyatı belli', r.j.units.filter(x => x.shipId === sM).length === 4 && r.j.units.every(x => x.plate && x.stage));
  r = await call(y3, 'GET', '/api/staging'); R('Hazırlık stoku yalnızca ofiste', r.status === 403, r.status);

  /* 7. Karantina */
  for (const c of [m2, n1, n2]) await act(y3, sM, 'scan', { code: c });
  s = await ship(y3, sM); R('Tüm birimler doğrulandı (HAZIR)', s.status === 'HAZIR', s.status);
  r = await act(y3, sM, 'quarantine', { code: n2, reason: 'YOK' }); R('Karantina nedeni zorunlu', F(r).type === 'err', F(r).msg);
  r = await act(y3, sM, 'quarantine', { code: n2, reason: 'DIGER' }); R('"Diğer" nedeninde açıklama zorunlu', F(r).type === 'err', F(r).msg);
  r = await act(y3, sM, 'quarantine', { code: n2, reason: 'HASAR', note: 'Streç yırtık', photo: PNG }); s = await ship(y3, sM);
  const q = unit(s, n2);
  R('Hasarlı birim karantinaya alınır; okutma düşer, araç ATANDI\'ya döner', F(r).type === 'ok' && s.status === 'ATANDI' && !q.scanned && q.zone === 'Z-KAR' && E.unitStage(q) === 'KARANTINA' && q.quarantine.url, F(r).msg);
  r = await act(y3, sM, 'scan', { code: n2 }); R('Karantinadaki birim okutulamaz', F(r).type === 'err' && /karantina/.test(F(r).msg), F(r).msg);
  r = await act(y3, sM, 'start'); R('Karantinada birim varken yükleme başlatılamaz', F(r).type === 'err', F(r).msg);
  r = await act(y3, sM, 'release', { code: n2, decision: 'return' }); R('Karantina kararını yalnızca ofis verir', r.status === 403, r.status);
  r = await act(oc, sM, 'release', { code: n2, decision: 'return', note: 'Yeniden sarıldı' }); s = await ship(y3, sM);
  R('Ofis serbest bırakır: önceki alana döner, yeniden okutulacak', F(r).type === 'ok' && !unit(s, n2).quarantine && unit(s, n2).zone === ZB && (unit(s, n2).quarantineLog || []).length === 1 && s.status === 'ATANDI', F(r).msg);
  r = await act(oc, sM, 'quarantine', { code: n1, reason: 'IADE', note: 'Müşteri iadesi' });
  r = await act(oc, sM, 'release', { code: n1, decision: 'return' }); R('Karantinaya alan kişi kararı veremez (görev ayrılığı)', F(r).type === 'err' && /görev ayrılığı/.test(F(r).msg), F(r).msg);
  r = await call(oc, 'POST', '/api/users', { name: 'Test Ofis 2', role: 'ofis', pin: '66778899' }); const o2 = await login(r.j.id, '66778899');
  r = await act(o2, sM, 'release', { code: n1, decision: 'return' }); R('İkinci ofis kullanıcısı karar verir', F(r).type === 'ok', F(r).msg);
  for (const c of [n1, n2]) await act(y3, sM, 'scan', { code: c });
  s = await ship(y3, sM); R('Yeniden okutmayla HAZIR', s.status === 'HAZIR', s.status);

  /* 8. Yükleme: plan doğrulaması kaydedilir; yükleme sırasında yanlış araç okutması */
  r = await act(y3, sM, 'start'); s = await ship(y3, sM);
  R('Yükleme başlar; kayıtlı plan üç doğrulamayı taşır', F(r).type === 'ok' && s.plan.valid === true && s.plan.validation.access.ok, F(r).msg);
  await act(fk, sM, 'photo', { stage: 'bos', data: PNG });
  r = await act(fk, sM, 'place', { code: s0.units[2].code });
  o0 = await ship(oc, s0.id);
  R('Yüklemede rezerve birim yanlış araca okutulunca engellenir ve uyarı yazılır', F(r).type === 'err' && /rezerve/.test(F(r).msg) && (unit(o0, s0.units[2].code).misScans || []).some(m => m.where === 'yükleme'), F(r).msg);
  s = await loadAll(y3, fk, sM);
  R('Yükleme tamam (Loaded)', s.status === 'YUKLENDI' && s.units.filter(u => !u.removed).every(u => E.unitStage(u) === 'YUKLENDI'), s.status);
  const prods = (await state(oc)).products, exp = E.weighCalc(s, prods, { gross: s.tare + 1 }, 3).expectedGross;
  r = await act(y3, sM, 'weigh', { gross: exp, photo: PNG }); R('Kantar', F(r).type === 'ok', F(r).msg);

  /* 9. ADR kontrol listesi "Sevke Hazır" kapısı */
  s = await ship(y3, sM); const seal = (await ship(oc, sM)).seal;
  r = await act(y3, sM, 'seal', { no: seal, photo: PNG }); s = await ship(y3, sM);
  R('Kontrol listesi eksikken sevke hazır yapılamaz', F(r).type === 'err' && /Eksik kontrol maddeleri/.test(F(r).msg) && s.status === 'TARTILDI', F(r).msg);
  R('Engelleme olay kaydına yazılır', s.log.some(l => l.type === 'err' && /ADR/.test(l.msg)));
  r = await act(y2, sM, 'adrCheck', { items: { doc: true } }); R('Başka yüklemeci kontrol listesini işaretleyemez', r.status === 403, r.status);
  r = await act(y3, sM, 'adrCheck', { items: { yok: true, mix: true } }); R('Bilinmeyen ve sistem maddeleri elle işaretlenemez', F(r).type === 'err', F(r).msg);
  const manual = s.adrState.items.filter(i => !i.auto).map(i => i.id);
  r = await act(y3, sM, 'adrCheck', { items: Object.fromEntries(manual.slice(1).map(k => [k, true])) });
  r = await act(y3, sM, 'seal', { no: seal, photo: PNG }); const miss = s.adrState.items.find(i => i.id === manual[0]).text;
  R('Tek zorunlu madde eksikken de engellenir ve eksik madde yazılır', F(r).type === 'err' && F(r).msg.includes(miss.slice(0, 30)), F(r).msg);
  r = await act(y3, sM, 'adrCheck', { items: { [manual[0]]: true } }); s = await ship(y3, sM);
  R('Tüm maddelerle liste tamam (kim / ne zaman kayıtlı)', /tamam/.test(F(r).msg) && s.adrState.ready && s.adrCheck.completedAt && s.adrState.items.filter(i => !i.auto).every(i => i.by), F(r).msg);
  r = await act(y3, sM, 'adrCheck', { items: { [manual[0]]: false } }); s = await ship(y3, sM);
  R('Madde geri alınınca liste yeniden eksik', !s.adrState.ready && !s.adrCheck.completedAt);
  await act(y3, sM, 'adrCheck', { items: { [manual[0]]: true } });
  r = await act(y3, sM, 'seal', { no: seal, photo: PNG }); s = await ship(oc, sM);
  R('Liste tamamken mühürle "Sevke Hazır"', F(r).type === 'ok' && s.status === 'SEVK' && s.adrCheck.sealedWith && s.adrCheck.sealedWith.mode === 'MUAF', F(r).msg);
  r = await act(y3, sM, 'adrCheck', { items: { [manual[0]]: false } }); R('Sevke hazır araçta liste değiştirilemez', F(r).type === 'err', F(r).msg);

  /* 10. Başlatma kapısı: atamadan sonra bozulan plan yüklemeyi durdurur; ofis düzeltir */
  r = await call(oc, 'POST', '/api/products', { name: 'Bobin', l: 120, w: 80, h: 150, kg: 400 }); const PZ = r.j.id;
  r = await newShip(oc, { plate: '35 FZ 006', vtype: 'kamyonet', orders: [{ no: 'F2-Z1', customer: 'Z', lines: [{ pid: PZ, qty: 2 }] }] });
  const sK = r.j.id; R('Kamyonet ataması', r.j.ok === true, JSON.stringify(r.j));
  r = await call(oc, 'POST', '/api/products/' + PZ, { name: 'Bobin', l: 120, w: 80, h: 215, kg: 400 });
  s = await ship(y3, sK); for (const u of s.units) await act(y3, sK, 'scan', { code: u.code });
  r = await act(y3, sK, 'start'); s = await ship(y3, sK);
  R('Doğrulanmayan plan yüklemeyi başlatmaz (fiziksel: kapı)', F(r).type === 'err' && /Yükleme planı doğrulanmadı/.test(F(r).msg) && /kapı/.test(F(r).msg) && s.status === 'HAZIR', F(r).msg);
  r = await call(y3, 'GET', `/api/shipments/${sK}/plan`);
  R('Plan uç noktası yalnızca fiziksel doğrulamayı düşürür', !r.j.plan.validation.physical.ok && r.j.plan.validation.weight.ok && r.j.plan.validation.access.ok);
  const ok = await ship(oc, sK);
  r = await act(oc, sK, 'edit', { plate: ok.plate, seal: ok.seal, vtype: 'tir', loaderId: 'U3', tare: '' });
  r = await act(y3, sK, 'start'); R('Ofis aracı değiştirince yükleme başlar', F(r).type === 'ok', F(r).msg);
};
