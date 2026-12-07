// Faz 1 uçtan uca testleri: migration, ürün API'si, idempotency, onay akışları ve görev ayrılığı, kayıt kapsamı,
// kantar toleransı, mühür olay geçmişi, teslimde mühür kontrolü, SSCC izlenebilirliği, GS1 lot/seri, denetim izi ve fotoğraf kanıtı.
// Tek başına: node tests/run.js  (sunucuyu geçici veriyle kendisi başlatır)
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const E = require('../public/engine.js');
const { DEMO, PNG, client } = require('./helpers');

// data: dosya deposunun klasörü (oynama testleri yalnızca dosya deposunda çalışır); PostgreSQL'de null
module.exports = async function faz1({ B, data, apin }, R) {
  const { login, call } = client(B);
  const opid = () => crypto.randomUUID();
  const F = r => (r.j && r.j.flash) || { type: r.j && r.j.errors ? 'err' : '?', msg: JSON.stringify(r.j).slice(0, 120) };
  const act = (c, s, a, b, h) => call(c, 'POST', `/api/shipments/${s}/${a}`, b || {}, h);
  const state = c => call(c, 'GET', '/api/state').then(r => r.j);
  const ship = async (c, id) => (await state(c)).shipments.find(x => x.id === id);
  const apOf = async (c, shipId, kind) => (await state(c)).approvals.filter(a => a.shipId === shipId && (!kind || a.kind === kind) && a.status === 'BEKLIYOR');
  const decide = (c, id, decision, note) => call(c, 'POST', `/api/approvals/${id}/decide`, { decision, note });
  async function loadAll(oc, lc, fk, sid) {
    for (let g = 0; g < 300; g++) {
      const s = await ship(oc, sid); if (s.status !== 'YUKLENIYOR') return s;
      const pp = E.pendingPhoto(s);
      if (pp) { const r = await act(fk, sid, 'photo', { stage: pp.id, data: PNG }); if (F(r).type !== 'ok') throw new Error('photo ' + F(r).msg); continue; }
      if (s.step >= s.plan.seq.length) { const r = await act(lc, sid, 'close', {}); if (F(r).type !== 'ok') throw new Error('close ' + F(r).msg); continue; }
      const r = await act(fk, sid, 'place', { code: s.plan.seq[s.step].code }); if (F(r).type !== 'ok') throw new Error('place ' + F(r).msg);
    }
  }

  const oc = await login('U1', apin), y2 = await login('U2', DEMO.U2), y3 = await login('U3', DEMO.U3), fk = await login('U4', DEMO.U4);
  let d5 = await login('U5', DEMO.U5);
  R('Girişler', oc && y2 && y3 && fk && d5);
  let st = await state(oc); const s0 = st.shipments[0], s1 = st.shipments[1];

  /* 1. Migration */
  let r = await call(oc, 'GET', '/api/schema');
  R('Veri şeması v5+ uygulanmış', r.j.data && r.j.data.version >= 5, JSON.stringify(r.j.data));
  r = await call(y2, 'GET', '/api/schema'); R('Şema bilgisi yalnızca ofise', r.status === 403, 'status ' + r.status);
  R('Seed birimlerinde satır ve içerik alanı', s0.units.every(u => u.line != null && u.content >= 1));
  R('Seed araçta mühür olay geçmişi (ATANDI)', (s0.sealEvents || []).some(e => e.event === 'ATANDI'));

  /* 2. Ürün ana verisi API */
  r = await call(oc, 'POST', '/api/products', { name: 'API Test Koli', sku: 'API-001', gtin: '8690000000012', length_cm: 40, width_cm: 30, height_cm: 25, gross_weight_kg: 12, net_weight_kg: 11, packaging_type: 'KOLI', fragility_level: 'YUKSEK', is_stackable: true, max_stack_height: 150, min_temp_c: 2, max_temp_c: 8, lot_tracking_enabled: true, units_per_case: 12 });
  const newPid = r.j.id; R('Ürün snake_case alanlarla eklenir', r.j.ok === true && newPid, JSON.stringify(r.j));
  r = await call(oc, 'GET', '/api/v1/products/' + newPid);
  R('v1 ürün çıktısı snake_case (hacim, kırılganlık, takip)', r.j.sku === 'API-001' && r.j.length_cm === 40 && r.j.fragility_level === 'YUKSEK' && Math.abs(r.j.volume_m3 - 0.03) < 1e-6 && r.j.lot_tracking_enabled === true, JSON.stringify(r.j));
  r = await call(oc, 'POST', '/api/products', { name: 'Kötü', sku: 'X', length_cm: 40, width_cm: 30, height_cm: 25, gross_weight_kg: 12, net_weight_kg: 20 });
  R('Net ağırlık brütten büyükse reddedilir', !r.j.ok, JSON.stringify(r.j));
  r = await call(y2, 'GET', '/api/v1/products'); R('Ürün API yalnızca ofise', r.status === 403, 'status ' + r.status);

  /* 3. Idempotency ve sıra */
  const u0 = s0.units[0].code, k1 = opid();
  r = await act(y2, s0.id, 'scan', { code: u0, opId: k1, clientTs: Date.now() - 5000, seq: 10 });
  R('Okutma (opId ile) uygulanır', F(r).type === 'ok', F(r).msg);
  const before = (await ship(oc, s0.id)).log.length;
  r = await act(y2, s0.id, 'scan', { code: u0, opId: k1, clientTs: Date.now() - 5000, seq: 10 });
  R('Aynı opId tekrarında ilk yanıt döner (replayed)', r.j.replayed === true && F(r).type === 'ok', JSON.stringify(r.j));
  R('Tekrar gönderim ikinci kayıt oluşturmaz', (await ship(oc, s0.id)).log.length === before);
  r = await act(y2, s0.id, 'scan', { code: s0.units[1].code, opId: k1 }); R('Aynı opId başka gövdeyle → 409', r.status === 409 && r.j.conflict === 'opId', 'status ' + r.status);
  r = await act(y2, s0.id, 'scan', { code: s0.units[1].code }, { 'Idempotency-Key': 'x' }); R('Geçersiz işlem kimliği → 400', r.status === 400, 'status ' + r.status);
  r = await act(y2, s0.id, 'scan', { code: s0.units[1].code, opId: opid(), seq: 4 }); R('Sırasız (eski seq) işlem işaretlenir', r.j.outOfOrder === true, JSON.stringify(r.j));
  const sc = (await ship(oc, s0.id)).units.find(x => x.code === u0);
  R('Okutan personel + cihaz zamanı saklanır', sc.scannedBy && sc.scannedBy.id === 'U2' && sc.scannedClientT > 0);
  const k2 = opid(); const pr = await Promise.all([1, 2, 3].map(() => act(y2, s0.id, 'scan', { code: s0.units[2].code, opId: k2 })));
  R('Eşzamanlı aynı opId: tek uygulama', pr.filter(x => !x.j.replayed).length === 1, pr.map(x => F(x).type + (x.j.replayed ? '*' : '')).join(','));

  /* 4. Geri okutma talebi + görev ayrılığı */
  r = await act(y2, s0.id, 'reqUnscan', { code: u0, reason: '' }); R('Geri alma gerekçesiz reddedilir', F(r).type === 'err');
  r = await act(y2, s0.id, 'reqUnscan', { code: u0, reason: 'Yanlış palet okutuldu' }); R('Geri alma talebi oluşur', F(r).type === 'warn' && /ON-/.test(F(r).msg), F(r).msg);
  let ap = (await apOf(oc, s0.id, 'GERI_OKUTMA'))[0];
  r = await decide(y2, ap.id, 'approve'); R('Yüklemeci onay veremez → 403', r.status === 403, 'status ' + r.status);
  R('Yüklemeci kendi talebini görür', ((await state(y2)).approvals || []).some(a => a.id === ap.id));
  R('Başka yüklemeci bu talebi görmez', !((await state(y3)).approvals || []).some(a => a.id === ap.id));
  r = await decide(oc, ap.id, 'reject'); R('Gerekçesiz ret reddedilir', (r.j.errors || []).length > 0);
  r = await decide(oc, ap.id, 'approve', 'uygun'); R('Ofis onayı', r.j.ok && F(r).type === 'ok', F(r).msg);
  let un = (await ship(oc, s0.id)).units.find(x => x.code === u0);
  R('Onayla okutma geri alındı, geçmiş korunur', !un.scanned && (un.unscans || []).length === 1 && un.unscans[0].approvedBy);
  r = await decide(oc, ap.id, 'approve'); R('Sonuçlanmış talep yeniden karara açılmaz', (r.j.errors || []).length > 0);

  // Kendi talebini onaylayamaz: yüklemeci ofise terfi ettirilir, kendi talebine karar vermeye çalışır
  r = await call(oc, 'POST', '/api/users', { name: 'Test Yükleyici Z', role: 'yuklemeci', pin: '55667788' }); const zid = r.j.id;
  r = await call(oc, 'POST', '/api/shipments', { plate: '35 TST 901', vtype: 'kamyonet', loaderId: zid, seal: 'MH-T901', tare: 2500, orders: [{ no: 'SIP-T901', customer: 'Ege Market Dağıtım', city: 'İzmir', lines: [{ pid: 'P1', qty: 2 }] }] });
  const sz = r.j.id; R('Test aracı oluşturuldu', r.j.ok, JSON.stringify(r.j));
  let zc = await login(zid, '55667788'); const zs = await ship(oc, sz);
  await act(zc, sz, 'scan', { code: zs.units[0].code });
  await act(zc, sz, 'reqUnscan', { code: zs.units[0].code, reason: 'test' }); const zap = (await apOf(oc, sz))[0];
  r = await call(oc, 'POST', `/api/users/${zid}`, { role: 'ofis' }); R('Rol değişimi', r.j.ok, JSON.stringify(r.j));
  if ((await call(zc, 'GET', '/api/state')).status === 401) zc = await login(zid, '55667788');
  r = await decide(zc, zap.id, 'approve', 'kendim'); R('Talep sahibi kendi talebini onaylayamaz (görev ayrılığı)', r.status === 403, 'status ' + r.status);
  r = await decide(oc, zap.id, 'reject', 'test bitti'); R('Başka ofis kullanıcısı reddeder', r.j.ok);

  /* 5. Kapsam: müşteri temsilcisi, forklift */
  r = await call(oc, 'POST', '/api/users', { name: 'Test MT', role: 'mt', pin: '44556677', customers: ['Karadeniz Toptan'] }); const mtid = r.j.id;
  const mc = await login(mtid, '44556677');
  const job = { customer: 'Karadeniz Toptan', address: 'Test cad. 1', city: 'İzmir', lat: 38.46, lng: 27.2, kind: 'VARIL', src: 'ADRES', mode: 'PARSIYEL', qty: 4, l: 60, w: 60, h: 90, kg: 220, dest: 'ADRES', destName: 'Varış A', dlat: 38.42, dlng: 27.15 };
  r = await call(mc, 'POST', '/api/pickups', job); R('MT yetkili müşterisi için iş açar', r.j.ok, JSON.stringify(r.j));
  r = await call(mc, 'POST', '/api/pickups', Object.assign({}, job, { customer: 'Ege Market Dağıtım' })); R('MT yetkisiz müşteri için iş açamaz', !r.j.ok && /yetkiniz yok/.test((r.j.errors || []).join(' ')));
  r = await call(oc, 'POST', '/api/users', { name: 'Test MT Kısıtsız', role: 'mt', pin: '44556678' }); const mc2 = await login(r.j.id, '44556678');
  r = await call(mc2, 'POST', '/api/pickups', Object.assign({}, job, { customer: 'Ege Market Dağıtım' })); R('Müşteri listesi boş MT kısıtsızdır (eski kayıtlar kilitlenmez)', r.j.ok);
  r = await call(oc, 'POST', '/api/pickups', Object.assign({}, job, { customer: 'Karadeniz Toptan' })); R('Ofis iş açar', r.j.ok);
  const ms = await state(mc), custs = [...new Set(ms.pickups.map(p => p.customer))];
  R('MT yalnızca yetkili müşterisinin temsilci işlerini görür', custs.length === 1 && custs[0] === 'Karadeniz Toptan' && ms.pickups.every(p => p.mtId), custs.join(','));
  R('MT oturum bilgisinde müşteri listesi', JSON.stringify(ms.me.customers) === '["Karadeniz Toptan"]');
  r = await call(oc, 'POST', '/api/users', { name: 'Test Forklift 2', role: 'forklift', pin: '33445566' });
  const f2 = await login(r.j.id, '33445566');

  /* 6. Yükleme: plan dışı talep, forklift kapsamı, iptal, fazla yük */
  for (const x of s0.units) await act(y2, s0.id, 'scan', { code: x.code });
  r = await act(y2, s0.id, 'start', {}); R('Yükleme başladı', F(r).type === 'ok', F(r).msg);
  R('Atanmamış forklift yükleme aracını görmez', (await state(f2)).shipments.length === 0);
  let s = await ship(oc, s0.id);
  r = await act(f2, s0.id, 'place', { code: s.plan.seq[0].code }); R('Atanmamış forklift yerleştiremez → 403', r.status === 403, 'status ' + r.status);
  R('Atanmış forklift görür', (await state(fk)).shipments.some(x => x.id === s0.id));
  if (E.pendingPhoto(s)) await act(fk, s0.id, 'photo', { stage: E.pendingPhoto(s).id, data: PNG });
  s = await ship(oc, s0.id);
  const last = s.plan.seq[s.plan.seq.length - 1].code;
  r = await act(fk, s0.id, 'place', { code: last }); R('Sıra dışı yerleştirme reddedilir', F(r).type === 'err');
  r = await act(fk, s0.id, 'reqDeviation', { code: last, reason: 'Ön taraf erişilemiyor' }); R('Plan dışı yükleme talebi', F(r).type === 'warn', F(r).msg);
  ap = (await apOf(oc, s0.id, 'PLAN_DISI'))[0];
  r = await act(y2, s0.id, 'close', {}); R('Bekleyen talep varken görev kapatılamaz', F(r).type === 'err' && /onay/i.test(F(r).msg), F(r).msg);
  r = await decide(oc, ap.id, 'approve', 'tamam'); s = await ship(oc, s0.id);
  R('Onayla plan sırası değişir ve sapma kaydı tutulur', s.plan.seq[s.step].code === last && (s.plan.deviations || []).length === 1, F(r).msg);
  r = await act(fk, s0.id, 'place', { code: last }); R('Onaylı sapma yerleştirilir', F(r).type === 'ok', F(r).msg);
  un = (await ship(oc, s0.id)).units.find(x => x.code === last); R('Yükleyen personel kaydı (loadedBy)', un.loadedBy && un.loadedBy.id === 'U4');
  r = await act(y2, s0.id, 'reqCancel', { reason: 'Araç değişecek' }); ap = (await apOf(oc, s0.id, 'YUKLEME_IPTAL'))[0];
  R('Yükleme iptal talebi', !!ap, F(r).msg);
  await decide(oc, ap.id, 'reject', 'Devam edin'); R('İptal talebi reddedildi, yükleme sürer', (await ship(oc, s0.id)).status === 'YUKLENIYOR');
  r = await act(y2, s0.id, 'reqExtra', { code: s1.units[0].code, reason: 'Rampada fazladan palet', photo: PNG }); ap = (await apOf(oc, s0.id, 'FAZLA_YUK'))[0];
  R('Fazla yük bildirimi (başka aracın birimi tespit edilir)', ap && ap.payload.otherPlate === s1.plate, F(r).msg);
  await decide(oc, ap.id, 'approve', 'depoya iade');
  s = await loadAll(oc, y2, fk, s0.id); R('Yükleme tamamlandı (YUKLENDI)', s.status === 'YUKLENDI', s.status);

  /* 7. Kantar */
  const prods = (await state(oc)).products, expGross = E.weighCalc(s, prods, { gross: s.tare + 1 }, 2).expectedGross;
  r = await act(y2, s0.id, 'weigh', { gross: expGross, source: 'manual' }); R('Elle kantar girişinde fiş fotoğrafı zorunlu', F(r).type === 'err', F(r).msg);
  r = await act(y2, s0.id, 'weigh', { gross: expGross, source: 'integrated', ticketNo: 'F1' }); R('Kantar cihazı sonucunda cihaz kimliği zorunlu', F(r).type === 'err', F(r).msg);
  r = await act(y2, s0.id, 'weigh', { gross: Math.round(expGross * 1.2), photo: PNG }); R('Tolerans dışı + açıklamasız reddedilir', F(r).type === 'err', F(r).msg);
  const kw = opid(), wb = { gross: Math.round(expGross * 1.2), tare: s.tare, photo: PNG, note: 'Palet ağır geldi', ticketNo: 'KF-77', axles: [7000, 11000, 8000], opId: kw };
  r = await act(y2, s0.id, 'weigh', wb); R('Tolerans dışı tartım ofis onayına gider', F(r).type === 'warn' && /ON-/.test(F(r).msg), F(r).msg);
  s = await ship(oc, s0.id); R('Bekleyen tartım: durum YUKLENDI kalır, ölçülen dara kullanılır', s.status === 'YUKLENDI' && s.weighPending && s.weighPending.overTol && s.weighPending.tareSource === 'TARTIM', s.status);
  r = await act(y2, s0.id, 'weigh', wb); R('Tartım tekrar gönderimi (aynı opId) ikinci talep açmaz', r.j.replayed === true && (await apOf(oc, s0.id, 'KANTAR_SAPMA')).length === 1);
  ap = (await apOf(oc, s0.id, 'KANTAR_SAPMA'))[0];
  await decide(oc, ap.id, 'reject', 'Yeniden tartın'); s = await ship(oc, s0.id);
  R('Ret: tartım reddedilenlere taşınır (silinmez)', !s.weighPending && (s.weighRejected || []).length === 1);
  await act(y2, s0.id, 'weigh', { gross: Math.round(expGross * 1.2), photo: PNG, note: 'İkinci tartım aynı' }); ap = (await apOf(oc, s0.id, 'KANTAR_SAPMA'))[0];
  await decide(oc, ap.id, 'approve', 'Kabul'); s = await ship(oc, s0.id);
  R('Onayla TARTILDI; onaylayan kayıtlı', s.status === 'TARTILDI' && s.weigh.approvedBy && s.weigh.approvalNo === ap.no, s.status);
  R('Kantar kaydı: brüt/dara/net/beklenen/sapma/azami', ['gross', 'tare', 'net', 'expectedNet', 'diffKg', 'diffPct', 'maxGross'].every(k => s.weigh[k] != null), Object.keys(s.weigh).join(','));

  /* 8. Mühür değişimi (depo) */
  r = await act(y2, s0.id, 'reqSeal', { newSeal: 'MH-NEW-1', reason: 'Mühür takılırken kırıldı' }); R('Mühür değişimi fotoğrafsız reddedilir', F(r).type === 'err');
  r = await act(y2, s0.id, 'reqSeal', { newSeal: s1.seal, reason: 'x', photo: PNG }); R('Kullanılmış mühür numarası reddedilir', F(r).type === 'err', F(r).msg);
  r = await act(y2, s0.id, 'reqSeal', { newSeal: 'MH-NEW-1', reason: 'Mühür takılırken kırıldı', photo: PNG, event: 'KIRIK' }); ap = (await apOf(oc, s0.id, 'MUHUR_DEGISIM'))[0];
  R('Mühür değişim talebi', !!ap, F(r).msg);
  r = await act(y2, s0.id, 'seal', { no: s0.seal, photo: PNG }); R('Bekleyen mühür talebiyle mühürleme engellenir', F(r).type === 'err', F(r).msg);
  await decide(oc, ap.id, 'approve', 'yeni mühür verildi'); s = await ship(oc, s0.id);
  R('Onayla mühür no güncellenir', s.seal === 'MH-NEW-1');
  // Faz 2: ADR'li sevkiyatta kontrol listesi tamamlanmadan mühürlenemez (ayrıntılı testler faz2.test.js)
  s = await ship(oc, s0.id);
  if (s.adrState) await act(y2, s0.id, 'adrCheck', { items: Object.fromEntries(s.adrState.items.filter(i => !i.auto).map(i => [i.id, true])) });
  r = await act(y2, s0.id, 'seal', { no: s0.seal, photo: PNG }); R('Eski mühür artık kabul edilmez', F(r).type === 'err' && /mühür/.test(F(r).msg), F(r).msg);
  r = await act(y2, s0.id, 'seal', { no: 'MH-NEW-1', photo: PNG }); R('Yeni mühürle SEVK', F(r).type === 'ok', F(r).msg);
  s = await ship(oc, s0.id); const evs = s.sealEvents.map(e => e.event);
  R('Mühür olay geçmişi üzerine yazılmaz', ['ATANDI', 'KIRIK', 'DEGISTI', 'TAKILDI'].every(e => evs.includes(e)) && s.sealState === 'TAKILI', evs.join('>'));
  r = await call(oc, 'GET', '/api/seal-events/' + s0.id); R('Kalıcı mühür olay kaydı', (r.j.events || []).length >= 4, (r.j.events || []).length);

  /* 9. Şoför: oturum iptali, teslimde mühür kontrolü */
  await call(oc, 'POST', '/api/users/U5/revoke', {}); r = await call(d5, 'GET', '/api/state'); R('Ofis şoförün oturumlarını anında kapatır', r.status === 401, 'status ' + r.status);
  d5 = await login('U5', DEMO.U5);
  const dv = (await state(d5)).shipments.find(x => x.id === s0.id);
  R('Şoföre mühürlüyken mühür no gösterilmez', dv && !dv.seal, dv && String(dv.seal));
  r = await act(d5, s0.id, 'deliver', { no: s0.orders[0].no }); R('Mühür kontrolü yapılmadan teslim edilemez', F(r).type === 'err', F(r).msg);
  r = await act(d5, s0.id, 'sealVerify', { no: 'MH-YANLIS', intact: true, photo: PNG }); R('Uyuşmayan mühür açıklamasız reddedilir', F(r).type === 'err');
  r = await act(d5, s0.id, 'sealVerify', { no: 'MH-YANLIS', intact: true, photo: PNG, note: 'Numara farklı', stop: s0.orders[0].no }); R('Mühür uyuşmazlığı ofise bildirilir', F(r).type === 'warn', F(r).msg);
  s = await ship(oc, s0.id); R('Olay: UYUSMAZ + ACILDI, sealIncident', s.sealIncident && s.sealIncident.event === 'UYUSMAZ' && s.sealState === 'ACIK' && s.status === 'TESLIMATTA', s.sealEvents.map(e => e.event).join('>'));
  r = await act(d5, s0.id, 'deliver', { no: s0.orders[0].no, full: true, receiverName: 'Test Alıcı', signature: PNG, gps: { lat: 38.46, lng: 27.21 } }); R('Mühür kontrolünden sonra teslim', F(r).type === 'ok', F(r).msg);

  /* 10. İzlenebilirlik */
  r = await call(oc, 'GET', '/api/trace?code=' + encodeURIComponent(last));
  const t = r.j.results && r.j.results[0];
  R('SSCC/birim sorgusu: içerik, sipariş, müşteri, araç, personel, teslim', t && t.product.name && t.order.no && t.order.customer && t.shipment.plate === s0.plate && t.unit.loadedBy && t.unit.scannedBy && t.shipment.driver && t.order.delivered !== undefined && t.shipment.sealState, JSON.stringify(r.j).slice(0, 160));
  r = await call(y3, 'GET', '/api/trace?code=' + encodeURIComponent(last)); R('Yetkisiz yüklemeci başka aracın birimini sorgulayamaz', !(r.j.results || []).length);
  r = await call(d5, 'GET', '/api/trace?code=' + encodeURIComponent(last)); R('Şoför izlenebilirlik sorgusu yapamaz → 403', r.status === 403);

  /* 11. GS1 lot / seri doğrulaması */
  await call(oc, 'POST', '/api/settings/gs1', { prefix: '8690000', ext: '0' });
  r = await call(oc, 'POST', '/api/shipments', { plate: '35 TST 902', vtype: 'kamyonet', loaderId: 'U3', seal: 'MH-T902', tare: 2500, orders: [{ no: 'SIP-T902', customer: 'Karadeniz Toptan', city: 'İzmir', lines: [{ pid: 'P1', qty: 2, lot: 'LOTA' }] }] });
  const sg = await ship(oc, r.j.id), g0 = sg.units[0];
  R('GS1 önekiyle SSCC ve lot atanır', g0.sscc && g0.sscc.length === 18 && g0.lot === 'LOTA', `${g0.sscc} ${g0.lot}`);
  r = await act(y3, sg.id, 'scan', { code: `(00)${g0.sscc}(10)LOTB` }); R('Etiketteki lot siparişle uyuşmazsa reddedilir', F(r).type === 'err' && /lot/.test(F(r).msg), F(r).msg);
  r = await act(y3, sg.id, 'scan', { code: `(00)${g0.sscc}(10)LOTA(21)SN1` }); R('Doğru lot + seri okutulur', F(r).type === 'ok', F(r).msg);
  r = await act(y3, sg.id, 'scan', { code: `(00)${sg.units[1].sscc}(10)LOTA(21)SN1` }); R('Aynı seri no ikinci birimde reddedilir', F(r).type === 'err' && /seri/.test(F(r).msg), F(r).msg);
  R('parseGS1 FNC1 önekli yalın biçim', (() => { const g = E.parseGS1('\u001d00' + g0.sscc + '10LOTA\u001d21SN9'); return g && g.sscc === g0.sscc && g.lot === 'LOTA' && g.serial === 'SN9'; })());

  /* 12. Denetim izi ve fotoğraf kanıtı */
  r = await call(oc, 'GET', '/api/audit?entity_type=approval&limit=50'); R('Onay kararları denetim izinde', (r.j.rows || []).length >= 5, (r.j.rows || []).length);
  r = await call(oc, 'GET', `/api/audit?entity_type=shipment&entity_id=${s0.id}&limit=500`);
  const rows = r.j.rows || [], wr = rows.find(x => x.action === 'weigh');
  R('Araç işlemleri eski/yeni değer, aktör, IP/cihaz, opId ile', wr && wr.actor_id === 'U2' && wr.new_values && wr.ip_device_info && rows.some(x => x.op_id), wr ? 'var' : 'yok');
  r = await call(oc, 'GET', '/api/audit?entity_type=user&limit=50'); R('Kullanıcı denetim kayıtlarında PIN özeti yok', !/"pin":"[^"]{20,}/.test(JSON.stringify(r.j)));
  r = await call(oc, 'GET', '/api/audit?entity_type=session&limit=50'); R('Giriş ve oturum iptali denetlenir', (r.j.rows || []).some(x => x.action === 'login') && (r.j.rows || []).some(x => x.action === 'revoke'));
  r = await call(y2, 'GET', '/api/audit'); R('Denetim izi yalnızca ofise', r.status === 403);
  r = await call(oc, 'GET', '/api/audit/verify'); R('Denetim zinciri doğrulanır', r.j.ok === true, JSON.stringify(r.j));
  s = await ship(oc, s0.id); const pid = s.weigh.url.split('/').pop();
  r = await call(oc, 'GET', `/api/photos/${pid}/verify`); R('Kantar fotoğrafı: SHA-256 dosya = kayıt = denetim', r.j.ok && r.j.sha256 === s.weigh.sha256 && r.j.audit && r.j.serverTs, JSON.stringify(r.j).slice(0, 160));
  r = await act(y2, s1.id, 'photo', { stage: 'x', data: 'data:image/jpeg;base64,' + Buffer.from('GIF89a' + 'x'.repeat(100)).toString('base64') });
  R('Türü JPEG görünen ama içeriği farklı dosya reddedilir', r.status !== 200 || F(r).type === 'err', F(r).msg);

  if (data) { // değiştirme tespiti: yalnızca bu testin geçici dosya verisinde
    const pdir = path.join(data, 'photos'), pf = path.join(pdir, fs.readdirSync(pdir).find(f => f.startsWith(pid) && !f.endsWith('.json')));
    const orig = fs.readFileSync(pf); fs.writeFileSync(pf, Buffer.concat([orig, Buffer.from('x')]));
    r = await call(oc, 'GET', `/api/photos/${pid}/verify`); R('Değiştirilmiş fotoğraf tespit edilir', r.j.ok === false); fs.writeFileSync(pf, orig);
    const af = path.join(data, 'audit.ndjson'), lines = fs.readFileSync(af, 'utf8').split('\n');
    const i = lines.findIndex(l => l.includes('"action":"weigh"')), tam = lines.slice(); tam[i] = tam[i].replace('"actor_id":"U2"', '"actor_id":"U1"');
    fs.writeFileSync(af, tam.join('\n')); r = await call(oc, 'GET', '/api/audit/verify'); R('Denetim kaydında oynama tespit edilir', r.j.ok === false, JSON.stringify(r.j));
    fs.writeFileSync(af, lines.join('\n')); r = await call(oc, 'GET', '/api/audit/verify'); R('Geri yüklenince zincir yeniden geçerli', r.j.ok === true);
  }

  /* 13. Silme: bekleyen talepler geçersiz olur */
  await act(y3, sg.id, 'reqUnscan', { code: g0.code, reason: 'test' });
  await call(oc, 'DELETE', `/api/shipments/${sg.id}?reason=test%20silme`); st = await state(oc);
  R('Silinen aracın bekleyen talepleri GECERSIZ', st.approvals.filter(a => a.shipId === sg.id).every(a => a.status !== 'BEKLIYOR'));
};
