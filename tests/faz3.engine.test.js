// Faz 3 birim testleri (sunucusuz): sevkiyat durum makinesi, satır / SSCC bazlı POD değerlendirmesi, sefer sonucu,
// zamanında teslim, vardiya ve KPI hesapları. Yalnızca public/engine.js'i çağırır.
'use strict';
const E = require('../public/engine.js');

module.exports = function faz3EngineTests(R) {
  /* ---- durum makinesi ---- */
  const L = E.LIFECYCLE;
  R('Yaşam döngüsü: Planlandı → … → Teslim Edildi (8 evre, adları)', L.length === 8 && L.map(k => E.PHASE_NAME[k]).join(' → ') === 'Planlandı → Araç Atandı → Yükleme Başladı → Yüklendi → Sevke Hazır → Yola Çıktı → Teslimatta → Teslim Edildi', L.map(k => E.PHASE_NAME[k]).join(' → '));
  R('İstisnalar: Kısmi Teslimat, Teslim Edilemedi, İade, İptal', E.EXCEPTION.map(k => E.PHASE_NAME[k]).join(', ') === 'Kısmi Teslimat, Teslim Edilemedi, İade, İptal');
  // her ardışık evre çifti tablodaki geçişlerle (alt adımlar dahil) ulaşılabilir
  const reach = (a, b) => { const seen = new Set([a]), q = [a]; while (q.length) { const x = q.shift(); if (E.PHASE[x] === b && x !== a) return true; for (const y of E.TRANSITIONS[x] || []) { if (E.PHASE[y] === b) return true; if (!seen.has(y) && E.PHASE[y] === E.PHASE[a]) { seen.add(y); q.push(y); } } } return false; };
  R('Ardışık her evreye geçiş tanımlı', L.slice(0, -1).every((k, i) => reach(k, L[i + 1])), L.slice(0, -1).filter((k, i) => !reach(k, L[i + 1])).join(','));
  const bad = [['PLANLANDI', 'YUKLENIYOR'], ['PLANLANDI', 'SEVK'], ['ATANDI', 'YUKLENIYOR'], ['ATANDI', 'YOLDA'], ['HAZIR', 'SEVK'], ['YUKLENIYOR', 'SEVK'], ['YUKLENDI', 'SEVK'], ['SEVK', 'TESLIM'],
    ['YOLDA', 'TESLIM'], ['TESLIM', 'YOLDA'], ['TESLIM', 'IADE'], ['IPTAL', 'ATANDI'], ['IADE', 'TESLIMATTA'], ['KISMI', 'TESLIM'], ['YUKLENIYOR', 'IPTAL'], ['SEVK', 'IPTAL']];
  R('Geçersiz atlamalar tabloda yok', bad.every(([a, b]) => !E.canTransition(a, b)), bad.filter(([a, b]) => E.canTransition(a, b)).map(x => x.join('→')).join(', '));
  R('Kapanış durumları son durumdur (TESLIM, İADE, İPTAL, BOS)', ['TESLIM', 'IADE', 'IPTAL', 'BOS'].every(k => !E.TRANSITIONS[k].length));
  R('İptal yalnızca yükleme başlamadan', ['PLANLANDI', 'ATANDI', 'HAZIR'].every(k => E.canTransition(k, 'IPTAL')) && Object.keys(E.TRANSITIONS).filter(k => E.canTransition(k, 'IPTAL')).length === 3);
  R('Alt adımlar evreye eşlenir (HAZIR → Araç Atandı, TARTILDI → Yüklendi)', E.phaseOf('HAZIR') === 'ATANDI' && E.phaseOf('TARTILDI') === 'YUKLENDI' && E.phaseOf({ status: 'TESLIMATTA' }) === 'TESLIMATTA');
  R('Her durum kodunun etiketi ve evresi var', Object.keys(E.TRANSITIONS).every(k => E.STATUS[k] && E.PHASE[k]), Object.keys(E.TRANSITIONS).filter(k => !E.STATUS[k] || !E.PHASE[k]).join(','));

  /* ---- POD ---- */
  const order = { no: 'S1', customer: 'X', lines: [{ pid: 'A', qty: 3 }, { pid: 'B', qty: 2 }] };
  const us = [0, 0, 0, 1, 1].map((line, i) => ({ code: 'S1-00' + (i + 1), sscc: '00000000000000000' + i, line }));
  const ok = { receiverName: 'Ayşe', receiverTitle: 'Depo sorumlusu', signature: true, gps: { lat: 38.4, lng: 27.1 } };
  let r = E.podEvaluate(order, us, Object.assign({ lines: [{ line: 0, delivered: 3 }, { line: 1, delivered: 2 }] }, ok));
  R('POD: tam teslim → Teslim Edildi, takip yok', !r.errors.length && r.outcome === 'TESLIM' && !r.follow.length && Object.values(r.units).every(x => x === 'TESLIM'), r.errors.join(' '));
  r = E.podEvaluate(order, us, Object.assign({ lines: [{ line: 0, delivered: 2, short: 1 }, { line: 1, delivered: 2 }], reasonCode: 'EKSIK_YUKLEME' }, ok));
  R('POD: 1 eksik → Kısmi Teslimat (asla Teslim Edildi değil)', r.outcome === 'KISMI' && r.totals.short === 1, r.outcome);
  R('POD: eksik için otomatik yeniden teslimat talebi (satır ve adet)', r.follow.length === 1 && r.follow[0].type === 'YENIDEN_TESLIM' && r.follow[0].qty === 1 && r.follow[0].lines[0].line === 0, JSON.stringify(r.follow));
  r = E.podEvaluate(order, us, Object.assign({ lines: [{ line: 0, delivered: 2, short: 1 }, { line: 1, delivered: 2 }] }, ok));
  R('POD: eksik / red için sebep kodu zorunlu', r.errors.some(e => /sebep kodu/.test(e)), r.errors.join(' '));
  r = E.podEvaluate(order, us, Object.assign({ lines: [{ line: 0, delivered: 3 }, { line: 1, delivered: 1, damaged: 1 }] }, ok));
  R('POD: hasarlı adet için hasar fotoğrafı zorunlu', r.errors.some(e => /hasar fotoğrafı/.test(e)), r.errors.join(' '));
  r = E.podEvaluate(order, us, Object.assign({ lines: [{ line: 0, delivered: 3 }, { line: 1, delivered: 1, damaged: 1, damagePhotos: 1 }] }, ok));
  R('POD: hasarlı teslim → Kısmi + hasar tutanağı talebi', !r.errors.length && r.outcome === 'KISMI' && r.follow.some(f => f.type === 'HASAR' && f.qty === 1), r.errors.join(' '));
  r = E.podEvaluate(order, us, Object.assign({ lines: [{ line: 0, delivered: 3, over: 1 }, { line: 1, delivered: 2 }] }, ok));
  R('POD: fazla adet → Kısmi (istisna olarak işaretlenir)', r.outcome === 'KISMI' && r.totals.over === 1);
  r = E.podEvaluate(order, us, Object.assign({ lines: [{ line: 0, delivered: 2 }, { line: 1, delivered: 2 }] }, ok));
  R('POD: satır toplamı araçtaki birime eşit olmalı', r.errors.some(e => /toplamı araçtaki 3 birime/.test(e)), r.errors.join(' '));
  r = E.podEvaluate(order, us, { lines: [{ line: 0, delivered: 3 }, { line: 1, delivered: 2 }], gps: ok.gps });
  R('POD: teslim alan adı ve imza / e-onay zorunlu', r.errors.some(e => /adını/.test(e)) && r.errors.some(e => /imza/.test(e)), r.errors.join(' '));
  r = E.podEvaluate(order, us, { lines: [{ line: 0, delivered: 3 }, { line: 1, delivered: 2 }], receiverName: 'Ali', eApproval: { method: 'SMS', ref: '482913' } });
  R('POD: imza yerine e-onay referansı kabul edilir; konumsuz kayıt uyarı verir', !r.errors.length && r.warnings.some(w => /Konum/.test(w)), r.errors.join(' '));
  r = E.podEvaluate(order, us, { fail: true });
  R('POD: teslim edilemedi → sebep kodu zorunlu', r.errors.some(e => /sebep kodunu/.test(e)));
  r = E.podEvaluate(order, us, { fail: true, reasonCode: 'RED_SIPARIS' });
  R('POD: red (sipariş edilmedi) → Teslim Edilemedi + depoya iade talebi; imza gerekmez', !r.errors.length && r.outcome === 'TESLIM_EDILEMEDI' && r.follow.length === 1 && r.follow[0].type === 'IADE' && r.follow[0].qty === 5, JSON.stringify(r.follow) + r.errors.join(' '));
  r = E.podEvaluate(order, us, { fail: true, reasonCode: 'MUSTERI_YOK' });
  R('POD: alıcı yok → yeniden teslimat talebi', r.follow[0].type === 'YENIDEN_TESLIM');
  r = E.podEvaluate(order, us, { fail: true, reasonCode: 'DIGER' });
  R('POD: "Diğer" sebebinde açıklama zorunlu', r.errors.some(e => /açıklama/.test(e)));
  r = E.podEvaluate(order, us, Object.assign({ units: us.map((u, i) => ({ code: i === 4 ? u.sscc : u.code, result: i === 4 ? 'RED' : 'TESLIM' })), reasonCode: 'RED_KALITE' }, ok));
  R('POD (SSCC): birim sonucundan satır adetleri hesaplanır; SSCC ile de eşleşir', !r.errors.length && r.outcome === 'KISMI' && r.lines[1].refused === 1 && r.lines[0].delivered === 3 && r.units['S1-005'] === 'RED', r.errors.join(' '));
  r = E.podEvaluate(order, us, Object.assign({ units: us.slice(0, 4).map(u => ({ code: u.code, result: 'TESLIM' })) }, ok));
  R('POD (SSCC): sonucu girilmeyen birim hata', r.errors.some(e => /sonucu girilmedi/.test(e)), r.errors.join(' '));
  r = E.podEvaluate(order, us, Object.assign({ units: [{ code: 'YOK-1', result: 'TESLIM' }] }, ok));
  R('POD (SSCC): siparişe ait olmayan birim reddedilir', r.errors.some(e => /YOK-1/.test(e)));
  r = E.podEvaluate({ no: 'S2', lines: [{ pid: 'A', qty: 3 }] }, us.slice(0, 2), Object.assign({ lines: [{ line: 0, delivered: 2 }] }, ok));
  R('POD: araca hiç yüklenmeyen adet de eksik sayılır (Kısmi + yeniden teslimat)', r.outcome === 'KISMI' && r.totals.notLoaded === 1 && r.follow.some(f => f.type === 'YENIDEN_TESLIM' && f.qty === 1), JSON.stringify(r.totals));

  /* ---- sefer sonucu ---- */
  const po = o => ({ pod: { outcome: o } });
  R('Sefer: tüm siparişler teslim → Teslim Edildi', E.tripOutcome([po('TESLIM'), po('TESLIM')]) === 'TESLIM');
  R('Sefer: biri kısmi → Kısmi Teslimat', E.tripOutcome([po('TESLIM'), po('KISMI')]) === 'KISMI');
  R('Sefer: teslim + teslim edilemedi → Kısmi', E.tripOutcome([po('TESLIM'), po('TESLIM_EDILEMEDI')]) === 'KISMI');
  R('Sefer: hiçbiri teslim edilemedi → Teslim Edilemedi', E.tripOutcome([po('TESLIM_EDILEMEDI')]) === 'TESLIM_EDILEMEDI');
  R('Sefer: açık sipariş varken sonuç yok', E.tripOutcome([po('TESLIM'), {}]) === null);

  /* ---- zamanında teslim ve vardiya ---- */
  const at = (d, hm) => Date.parse(`${d}T${hm}:00+03:00`);
  R('Zamanında: pencere bitişinden önce', E.onTimeOf({ deliveryDate: '2026-03-10', windowEnd: '12:00' }, at('2026-03-10', '11:59')) === true);
  R('Zamanında değil: pencere bitişinden sonra', E.onTimeOf({ deliveryDate: '2026-03-10', windowEnd: '12:00' }, at('2026-03-10', '12:01')) === false);
  R('Kesin saatte 15 dk tolerans', E.onTimeOf({ deliveryDate: '2026-03-10', exactTime: '10:00' }, at('2026-03-10', '10:15')) === true && E.onTimeOf({ deliveryDate: '2026-03-10', exactTime: '10:00' }, at('2026-03-10', '10:16')) === false);
  R('Ertesi güne kalan teslim geç sayılır; önceki gün zamanında', E.onTimeOf({ deliveryDate: '2026-03-10', windowEnd: '23:00' }, at('2026-03-11', '08:00')) === false && E.onTimeOf({ deliveryDate: '2026-03-10', windowEnd: '09:00' }, at('2026-03-09', '18:00')) === true);
  R('Pencere / tarih yoksa ölçülmez (null)', E.onTimeOf({}, Date.now()) === null);
  R('Pencere var, tarih yok: yola çıkış günü esas alınır', E.onTimeOf({ windowEnd: '12:00' }, at('2026-03-11', '09:00'), at('2026-03-10', '07:00')) === false);
  R('Vardiya: 07:00 sabah, 15:00 akşam, 23:30 ve 03:00 gece', E.shiftOf(at('2026-03-10', '07:00')) === 'S1' && E.shiftOf(at('2026-03-10', '15:00')) === 'S2' && E.shiftOf(at('2026-03-10', '23:30')) === 'S3' && E.shiftOf(at('2026-03-10', '03:00')) === 'S3');

  /* ---- KPI ---- */
  const prods = [{ id: 'A', category: 'Kimya' }, { id: 'B', category: 'Gıda' }];
  const t0 = at('2026-03-10', '07:00'), m = n => t0 + n * 60000;
  const mk = (id, o) => Object.assign({ id, plate: id, vtype: 'tir', status: 'TESLIM', facilityId: 'D1', dockId: 'R1', errors: 0, units: [{ code: id + '1', pid: 'A' }, { code: id + '2', pid: 'A' }],
    orders: [{ no: id + '-O', customer: 'C1', deliveryDate: '2026-03-10', windowEnd: '12:00', pod: { outcome: 'TESLIM', t: at('2026-03-10', '11:00'), totals: {} } }],
    plan: { stats: { weight: 0.5, volume: 0.6 } }, times: { created: m(0), gateIn: m(0), loadStart: m(20), loadDone: m(50), sealed: m(60), departed: m(70) },
    weigh: { diffPct: 0.01 }, sealCheck: { no: 'x' }, sealEvents: [] }, o);
  const ships = [
    mk('A'),
    mk('B', { dockId: 'R2', vtype: 'kamyon', errors: 1, units: [{ code: 'B1', pid: 'B' }], plan: { stats: { weight: 0.9, volume: 0.8 } }, times: { created: m(0), gateIn: m(0), loadStart: m(40), loadDone: m(100), sealed: m(110), departed: m(120) },
      orders: [{ no: 'B-O', customer: 'C2', deliveryDate: '2026-03-10', windowEnd: '10:00', pod: { outcome: 'KISMI', t: at('2026-03-10', '11:00'), totals: { short: 1 } } }], weigh: { diffPct: 0.08 }, sealIncident: { event: 'KIRIK' } }),
    mk('C', { status: 'PLANLANDI' }), mk('D', { status: 'IPTAL' })
  ];
  let k = E.kpiCompute(ships, prods, {}, null, { tolPct: 3 });
  const T = k.total, near = (a, b) => Math.abs(a - b) < 1e-9;
  R('KPI: planlanan ve iptal sevkiyatlar ölçülmez', T.shipments === 2, T.shipments);
  R('KPI: ortalama yükleme süresi (başlangıç→bitiş, dk)', near(T.loadMin, 45), T.loadMin);
  R('KPI: doluluk ağırlık ve hacim ayrı', near(T.fillW, 0.7) && near(T.fillV, 0.7), T.fillW + ' / ' + T.fillV);
  R('KPI: ilk seferde doğru yükleme (hatalı okutma ya da yeniden yükleme yok)', near(T.ftr, 0.5) && T.ftrN === 2, T.ftr);
  R('KPI: zamanında teslim (planlanan pencereye göre)', near(T.otd, 0.5) && T.otdN === 2, T.otd);
  R('KPI: araç bekleme süresi (kapı → yükleme) ve kapıda kalış (kapı → çıkış)', near(T.waitMin, 30) && near(T.dwellMin, 95), T.waitMin + ' / ' + T.dwellMin);
  R('KPI: hasarsız ve eksiksiz teslim oranı', near(T.perfect, 0.5), T.perfect);
  R('KPI: kantar sapma oranı (tolerans dışı)', near(T.weighDev, 0.5) && T.weighN === 2, T.weighDev);
  R('KPI: mühür uygunsuzluğu oranı', near(T.sealNc, 0.5), T.sealNc);
  R('KPI: saatte yüklenen birim (rampa verimliliği)', near(T.unitsPerHour, 3 / 1.5), T.unitsPerHour);
  k = E.kpiCompute(ships, prods, {}, 'dock');
  R('KPI kırılımı: rampa', k.groups.length === 2 && k.groups.find(g => g.key === 'R2').loadMin === 60, JSON.stringify(k.groups.map(g => [g.key, g.shipments])));
  k = E.kpiCompute(ships, prods, {}, 'group');
  R('KPI kırılımı: ürün grubu (ürün kartı kategorisi)', k.groups.map(g => g.key).sort().join(',') === 'Gıda,Kimya');
  k = E.kpiCompute(ships, prods, { vtype: 'kamyon' }, 'customer');
  R('KPI filtresi: araç tipi + müşteri kırılımı', k.total.shipments === 1 && k.groups.length === 1 && k.groups[0].key === 'C2');
  k = E.kpiCompute(ships, prods, { shift: 'S1' });
  R('KPI filtresi: vardiya', k.total.shipments === 2);
  k = E.kpiCompute(ships, prods, { facility: 'D2' });
  R('KPI filtresi: depo / tesis', k.total.shipments === 0 && k.total.loadMin === null);
};
