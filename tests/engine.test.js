// Faz 2 birim testleri (sunucusuz): yükleme planının üç bağımsız doğrulaması, ADR uygunluk motoru,
// ADR kontrol listesi, ürün kartı ADR alanları ve hazırlık durumu. Yalnızca public/engine.js'i çağırır.
'use strict';
const E = require('../public/engine.js');

module.exports = function engineTests(R) {
  const vt = E.VT;
  const pal = (id, o) => Object.assign({ id, name: id, l: 120, w: 80, h: 140, kg: 650, stack: true }, o);
  const units = (pid, n, order) => Array.from({ length: n }, (_, i) => ({ code: `${order || 'O1'}-${pid}-${i + 1}`, pid, order: order || 'O1' }));
  const issues = (o, lvl) => o.issues.filter(i => !lvl || i.level === lvl).map(i => i.msg).join(' | ');
  // planValidation için elle kurulmuş istifler (doğrulamanın planlayıcıdan bağımsız çalıştığını gösterir)
  const stack = (x, y, us, o) => Object.assign({ x, y, dl: 120, dw: 80, units: us, h: us.reduce((a, u) => a + u.h, 0), kg: us.reduce((a, u) => a + u.kg, 0), adr: us.some(u => u.adr), stop: 0 }, o);
  const stats = (placed, vtype) => { const kg = placed.reduce((a, s) => a + s.kg, 0); return { volume: 0.1, floor: 0.1, totalKg: kg, axle: E.axleLoads(vtype, kg, placed.reduce((a, s) => a + s.kg * (s.x + s.dl / 2), 0)) }; };
  const items = placed => placed.flatMap(s => s.units);
  const validate = (placed, vtype, opts, multi) => E.planValidation(placed, [], items(placed), vt[vtype], vtype, Object.assign({ access: 'ARKA' }, opts), stats(placed, vtype), !!multi);

  /* ---- a) Fiziksel yerleşim ---- */
  let P = [pal('A')], p = E.makePlan(units('A', 10), P, 'tir', [], {});
  R('Plan: üç doğrulama çıktısı ayrı ayrı üretilir', p.validation && ['physical', 'weight', 'access'].every(k => typeof p.validation[k].ok === 'boolean' && Array.isArray(p.validation[k].issues)), Object.keys(p.validation || {}).join(','));
  R('Plan: normal yük üç doğrulamadan da geçer', p.valid === true && p.validation.physical.ok && p.validation.weight.ok && p.validation.access.ok, JSON.stringify(p.validation.physical.issues));
  R('Fiziksel: hacim kullanımı ve sabitleme gereksinimi raporlanır', p.validation.physical.volume > 0 && p.validation.physical.securing.straps > 0 && /EN 12195-1/.test(p.validation.physical.notes.join(' ')));

  P = [pal('T', { h: 210, kg: 300 })];
  p = E.makePlan(units('T', 2), P, 'kamyonet', [], { access: 'ARKA' });
  R('Fiziksel: arka kapı açıklığından geçmeyen yük hata', !p.validation.physical.ok && /kapı açıklığından/.test(issues(p.validation.physical)), issues(p.validation.physical));
  p = E.makePlan(units('T', 2), P, 'kamyonet', [], { access: 'UST' });
  R('Fiziksel: aynı yük üstten yüklemede geçer', p.validation.physical.ok, issues(p.validation.physical));
  p = E.makePlan(units('B', 1), [pal('B', { h: 280 })], 'tir', [], {});
  R('Fiziksel: kasa iç yüksekliğini aşan yük hata', !p.validation.physical.ok && /sığmıyor|yerleşmiyor/.test(issues(p.validation.physical)), issues(p.validation.physical));

  const base = { name: 'Alt', l: 120, w: 80, h: 100, kg: 400, stack: true, maxTopKg: 300 }, top = { name: 'Üst', l: 120, w: 80, h: 100, kg: 350, stack: true };
  let v = validate([stack(0, 0, [base, top])], 'tir');
  R('Fiziksel: istif dayanımı (azami üst yük) aşımı hata (ezilme)', !v.physical.ok && /ezilme/.test(issues(v.physical)), issues(v.physical));
  v = validate([stack(0, 0, [Object.assign({}, base, { stack: false, maxTopKg: null }), Object.assign({}, top, { kg: 100 })])], 'tir');
  R('Fiziksel: istiflenemez ürünün üstünde yük hata', !v.physical.ok && /istiflenemez/.test(issues(v.physical)), issues(v.physical));
  v = validate([stack(0, 0, [Object.assign({}, base, { fragile: true, maxTopKg: null }), Object.assign({}, top, { kg: 100 })])], 'tir');
  R('Fiziksel: kırılgan ürünün üstünde yük hata', !v.physical.ok && /kırılgan/.test(issues(v.physical)), issues(v.physical));
  v = validate([stack(0, 0, [Object.assign({}, base, { maxLayers: 1, maxTopKg: null }), Object.assign({}, top, { kg: 100 })])], 'tir');
  R('Fiziksel: azami istif katı aşımı hata', !v.physical.ok && /kat/.test(issues(v.physical)), issues(v.physical));
  // planlayıcı, ürün kartındaki üst yük sınırına uyar (doğrulama da bunu onaylar)
  p = E.makePlan(units('S', 6), [pal('S', { kg: 500, maxTopKg: 0 })], 'tir', [], {});
  R('Planlayıcı üst yük sınırı 0 olan ürünü istiflemez', p.stats.stacks === 6 && p.validation.physical.ok, p.stats.stacks);

  const expl = { id: 'X', name: 'Patlayıcı', l: 60, w: 40, h: 50, kg: 80, adr: '1', adrCompat: 'D', unNo: '0081', properName: 'EXPLOSIVE, BLASTING', adrCategory: '1', adrQty: 25 };
  const paint = { id: 'B', name: 'Boya', l: 120, w: 80, h: 110, kg: 520, adr: '3', unNo: '1263', properName: 'BOYA', packingGroup: 'II', adrCategory: '2', adrQty: 400, stack: false };
  p = E.makePlan(units('X', 1).concat(units('B', 1)), [expl, paint], 'tir', [], {});
  R('Fiziksel: ADR 7.5.2.1 birlikte yükleme yasağı plan hatası', !p.validation.physical.ok && /7\.5\.2\.1/.test(issues(p.validation.physical)), issues(p.validation.physical));
  p = E.makePlan(units('B', 2), [paint], 'tir', [], {});
  R('Fiziksel: ADR kolileri istiflenmez', p.stats.stacks === 2 && p.validation.physical.ok);
  p = E.makePlan(units('B', 1).concat(units('F', 2)), [Object.assign({}, paint, { adr: '6.1', unNo: '2810', properName: 'TOXIC LIQUID' }), pal('F', { food: true })], 'tir', [], {});
  R('Fiziksel: gıda ile zehirli madde ayrımı uyarısı (7.5.4)', p.validation.physical.ok && /7\.5\.4/.test(issues(p.validation.physical, 'warn')), issues(p.validation.physical));

  /* ---- b) Ağırlık ve kapasite ---- */
  p = E.makePlan(units('H', 6), [pal('H', { kg: 2000, stack: false })], 'kamyonet', [], {});
  R('Ağırlık: azami yük aşımı hata', !p.validation.weight.ok && /azami yük/.test(issues(p.validation.weight)), issues(p.validation.weight));
  R('Ağırlık: diğer doğrulamalardan bağımsız (fiziksel yerleşim yine değerlendirilir)', typeof p.validation.physical.ok === 'boolean' && p.validation.access.ok);
  p = E.makePlan(units('A', 10), [pal('A')], 'tir', [], { tare: 34000 });
  R('Ağırlık: azami yüklü ağırlık (dara + yük) aşımı hata', !p.validation.weight.ok && /yüklü ağırlık/.test(issues(p.validation.weight)), issues(p.validation.weight));
  p = E.makePlan(units('A', 10), [pal('A')], 'tir', [], {});
  R('Ağırlık: aks yükleri ve ağırlık merkezi (x, y, z) hesaplanır', p.validation.weight.axles.length === 3 && ['x', 'y', 'z'].every(k => p.validation.weight.cog[k] > 0), JSON.stringify(p.validation.weight.cog));
  R('Ağırlık: eksik sıralar ortalanır, yanal denge korunur', Math.abs(p.validation.weight.cog.y - vt.tir.W / 2) < vt.tir.W * 0.1, p.validation.weight.cog.y);
  const heavy = { name: 'Ağır', l: 120, w: 80, h: 120, kg: 4000 };
  v = validate([0, 120, 240, 360].map(x => stack(x, 0, [Object.assign({}, heavy)])), 'tir');
  R('Ağırlık: yanal ağırlık merkezi kayıklığı uyarısı', /yanal|sola|sağa/.test(issues(v.weight, 'warn')), issues(v.weight));
  v = validate([stack(0, 0, [{ name: 'Ağır', l: 120, w: 80, h: 100, kg: 9000 }], { dl: 120 }), stack(0, 80, [{ name: 'Ağır', l: 120, w: 80, h: 100, kg: 9000 }])], 'tir');
  R('Ağırlık: aks sınırı aşımı hata', !v.weight.ok && /sınır/.test(issues(v.weight)), issues(v.weight));

  /* ---- c) Teslimat erişilebilirliği ---- */
  const orders2 = [{ no: 'O1', stopSeq: 1 }, { no: 'O2', stopSeq: 2 }];
  p = E.makePlan(units('A', 4, 'O1').concat(units('A', 4, 'O2')), [pal('A')], 'tir', orders2, {});
  R('Erişim: planlayıcı LIFO ile her durağı erişilebilir yerleştirir', p.validation.access.ok && p.validation.access.perStop.length === 2 && p.validation.access.perStop.every(x => x.ok), JSON.stringify(p.validation.access.perStop));
  const u1 = { name: 'D1', l: 120, w: 80, h: 100, kg: 500, order: 'O1' }, u2 = { name: 'D2', l: 120, w: 80, h: 100, kg: 500, order: 'O2' };
  v = validate([stack(0, 80, [u1], { stop: 1 }), stack(300, 80, [u2], { stop: 2 })], 'tir', {}, true);
  R('Erişim: ilk durağın yükü sonraki durağın arkasında kalırsa hata (arkadan)', !v.access.ok && v.access.perStop.find(x => x.stop === 1).blockedBy.includes(2), issues(v.access));
  v = validate([stack(0, 80, [u1], { stop: 1 }), stack(300, 80, [u2], { stop: 2 })], 'tir', { access: 'UST' }, true);
  R('Erişim: üstten boşaltmada aynı yerleşim engel değil', v.access.ok, issues(v.access));
  v = validate([stack(0, 80, [u1], { stop: 1 }), stack(0, 0, [u2], { stop: 2 }), stack(0, 160, [Object.assign({}, u2)], { stop: 2, dw: 80 })], 'tir', { access: 'YAN' }, true);
  R('Erişim: yandan boşaltmada iki yanı kapalı yük hata', !v.access.ok, issues(v.access));
  v = validate([stack(0, 80, [u1], { stop: 1 }), stack(0, 0, [u2], { stop: 2 })], 'tir', { access: 'YAN' }, true);
  R('Erişim: yandan boşaltmada bir yanı açık yük geçer', v.access.ok, issues(v.access));
  p = E.makePlan(units('A', 3, 'O1').concat(units('A', 3, 'O2')), [pal('A', { stack: false })], 'tir', orders2, { access: 'YAN' });
  const rowsOf = k => new Set(p.stacks.filter(x => x.stop === k).map(x => Math.round(x.x)));
  R('Erişim: yandan yüklemede bir sıra tek durağa ayrılır', [...rowsOf(1)].every(x => !rowsOf(2).has(x)) && p.validation.access.ok, JSON.stringify(p.stacks.map(x => [x.x, x.stop])));
  p = E.makePlan(units('A', 2, 'O1'), [pal('A')], 'tir', [{ no: 'O1', unloadSide: 'YAN', label: 'SIP-9' }], { access: 'ARKA' });
  R('Erişim: alıcı yandan boşaltma isterken araç yalnız arkadan açılıyorsa hata', !p.validation.access.ok && /SIP-9/.test(issues(p.validation.access)), issues(p.validation.access));
  R('Erişim hatası yalnızca erişim doğrulamasını düşürür', p.validation.physical.ok && p.validation.weight.ok && !p.valid);

  /* ---- ADR uygunluk motoru ---- */
  const mk = o => Object.assign({ id: 'Q', name: 'Ürün', l: 60, w: 40, h: 50, kg: 50, unNo: '1993', properName: 'X' }, o);
  R('ADR 7.5.2.1: sınıf 1 + sınıf 3 yasak', (E.adrMixPair(expl, paint) || {}).level === 'err');
  R('ADR 7.5.2.1: sınıf 3 + sınıf 8 serbest', E.adrMixPair(paint, mk({ adr: '8' })) === null);
  R('ADR: ek tehlike etiketi sınıf 1 ise (ör. 4.1+1) yasak', (E.adrMixPair(mk({ adr: '4.1', secondaryHazard: '1' }), paint) || {}).level === 'warn' || (E.adrMixPair(mk({ adr: '4.1', secondaryHazard: '1', adrCompat: 'C' }), paint) || {}).level === 'err');
  R('ADR: 1.4S (uyumluluk grubu S) diğer sınıflarla yüklenebilir', E.adrMixPair(Object.assign({}, expl, { adrCompat: 'S' }), paint) === null);
  R('ADR: UN 3536 istisnası', E.adrMixPair(expl, mk({ adr: '9', unNo: '3536' })) === null);
  R('ADR 7.5.2.4: sınırlı miktar + patlayıcı yasak', /7\.5\.2\.4/.test((E.adrMixPair(expl, Object.assign({}, paint, { adrLQ: true })) || {}).msg || ''));
  R('ADR 3.5: istisnai miktar ayrıştırmaya tabi değil', E.adrMixPair(expl, Object.assign({}, paint, { adrEQ: true })) === null);
  R('ADR 7.5.2.2: uyumluluk grupları D + D serbest, D + B yasak', E.adrMixPair(expl, Object.assign({}, expl, { id: 'X2' })) === null && (E.adrMixPair(expl, Object.assign({}, expl, { id: 'X2', adrCompat: 'B' })) || {}).level === 'err');
  R('ADR 7.5.2.2: uyumluluk grubu eksikse uyarı', (E.adrMixPair(Object.assign({}, expl, { adrCompat: '' }), Object.assign({}, expl, { id: 'X2' })) || {}).level === 'warn');
  R('ADR: ek tehlike etiketleri okunur', E.adrLabels(mk({ adr: '3', secondaryHazard: '6.1, 8' })).join('+') === '3+6.1+8');

  let a = E.adrAssess(units('B', 1), [paint], { vtype: 'tir' });
  R('1.1.3.6: 400 L × kategori 2 (×3) = 1200 puan → tam ADR', a.mode === 'TAM' && a.points === 1200 && !a.exempt, a.mode + ' ' + a.points);
  a = E.adrAssess(units('B', 2), [Object.assign({}, paint, { adrCategory: '3', adrQty: 450 })], { vtype: 'tir' });
  R('1.1.3.6: 900 puan → muafiyet', a.mode === 'MUAF' && a.points === 900 && a.exempt, a.mode + ' ' + a.points);
  a = E.adrAssess(units('B', 1), [Object.assign({}, paint, { adrCategory: '0', adrQty: 1 })], { vtype: 'tir' });
  R('1.1.3.6: 0. kategori her miktarda tam ADR', a.mode === 'TAM' && a.cat0);
  a = E.adrAssess(units('B', 1), [Object.assign({}, paint, { adrCategory: '4', adrQty: 5000 })], { vtype: 'tir' });
  R('1.1.3.6: 4. kategori puan 0 → muafiyet', a.mode === 'MUAF' && a.points === 0);
  a = E.adrAssess(units('B', 3), [Object.assign({}, paint, { adrLQ: true })], { vtype: 'tir' });
  R('Sınırlı miktar (LQ) yalnız: puana girmez', a.mode === 'LQ' && a.points === 0);
  a = E.adrAssess(units('B', 20), [Object.assign({}, paint, { adrLQ: true, kg: 500 })], { vtype: 'tir' });
  R('LQ 8 tonu aşınca araç LQ işareti gerekir (3.4.13)', a.lqVehicleMark === true && E.adrChecklist(a, {}, {}).some(i => i.id === 'lqVehicle'));
  a = E.adrAssess(units('B', 1), [Object.assign({}, paint, { adrEQ: true })], { vtype: 'tir' });
  R('İstisnai miktar (EQ) yalnız', a.mode === 'EQ');
  a = E.adrAssess(units('B', 1), [Object.assign({}, paint, { adrCategory: undefined })], { vtype: 'tir' });
  R('Taşıma kategorisi yoksa ambalaj grubundan tahmin ve uyarı', a.rows[0].cat === 2 && a.rows[0].catEst && /tahmini/.test(a.warnings.join(' ')));
  a = E.adrAssess(units('B', 1), [Object.assign({}, paint, { unNo: '', properName: '' })], { vtype: 'tir' });
  R('UN no / resmî taşıma adı eksikse uygunluk hatası (5.4.1)', a.errors.some(e => /5\.4\.1/.test(e)));
  a = E.adrAssess(units('B', 1).concat(units('X', 1)), [paint, expl], { vtype: 'tir' });
  R('Yasak karışım değerlendirmede hata ve kontrol listesinde başarısız sistem maddesi', a.errors.some(e => /7\.5\.2\.1/.test(e)) && E.adrChecklist(a, {}, {}).find(i => i.id === 'mix').ok === false);
  a = E.adrAssess(units('B', 1).concat(units('C', 1)), [Object.assign({}, paint, { tunnelCode: 'D/E' }), Object.assign({}, paint, { id: 'C', tunnelCode: 'C/E' })], { vtype: 'tir' });
  R('Tünel kodu: en kısıtlayıcı seçilir', a.tunnel === 'C/E', a.tunnel);

  /* ---- ADR kontrol listesi (sınıf ve muafiyete göre dinamik) ---- */
  const full = E.adrAssess(units('B', 1), [paint], { vtype: 'tir' }), exem = E.adrAssess(units('B', 1), [Object.assign({}, paint, { adrQty: 100 })], { vtype: 'tir' });
  const ids = (a, info) => E.adrChecklist(a, info || {}, { today: '2026-12-07' }).map(i => i.id);
  R('Tam ADR: turuncu plaka, yazılı talimat, sürücü belgesi, ekipman maddeleri', ['orange', 'instructions', 'driverCert', 'equipment', 'doc', 'labels'].every(k => ids(full).includes(k)), ids(full).join(','));
  R('Muafiyet: turuncu plaka ve yazılı talimat yok, farkındalık eğitimi ve evrak var', !ids(exem).includes('orange') && !ids(exem).includes('instructions') && ids(exem).includes('awareness') && ids(exem).includes('doc'), ids(exem).join(','));
  const lqA = E.adrAssess(units('B', 1), [Object.assign({}, paint, { adrLQ: true })], { vtype: 'tir' });
  R('Yalnız LQ: LQ işareti ve sabitleme; taşıma evrakı yok', ids(lqA).includes('lqMark') && !ids(lqA).includes('doc'), ids(lqA).join(','));
  let cl = E.adrChecklist(full, { driverAdr: true, driverAdrExpiry: '2027-01-01' }, { today: '2026-12-07' });
  R('Sürücü ADR belgesi geçerliyse sistem maddesi tamam', cl.find(i => i.id === 'driverCert').ok === true);
  cl = E.adrChecklist(full, { driverAdr: true, driverAdrExpiry: '2026-01-01' }, { today: '2026-12-07' });
  R('Süresi dolmuş sürücü belgesi sistem maddesini düşürür', cl.find(i => i.id === 'driverCert').ok === false && /dolmuş/.test(cl.find(i => i.id === 'driverCert').why));
  cl = E.adrChecklist(full, { vehicleAdr: true, vehicleAdrExpiry: '2026-01-01' }, { today: '2026-12-07' });
  R('Araç ADR belgesi süresi dolmuşsa sistem maddesi düşer', cl.find(i => i.id === 'vehicleCert').ok === false);
  const food = E.adrAssess(units('B', 1).concat(units('F', 1)), [Object.assign({}, paint, { adr: '6.1' }), pal('F', { food: true })], { vtype: 'tir' });
  R('Gıda + 6.1: gıda ayrımı maddesi eklenir', ids(food).includes('foodSep'));
  cl = E.adrChecklist(full, { driverAdr: true, driverAdrExpiry: '2027-01-01' }, { today: '2026-12-07' });
  const man = cl.filter(i => !i.auto);
  let rd = E.adrReady(cl, Object.fromEntries(man.slice(1).map(i => [i.id, { t: 1 }])));
  R('Kontrol listesi: tek zorunlu madde eksikse hazır değil', !rd.ready && rd.missing.length === 1 && rd.missing[0].id === man[0].id);
  rd = E.adrReady(cl, Object.fromEntries(man.map(i => [i.id, { t: 1 }])));
  R('Kontrol listesi: tüm zorunlu maddelerle hazır', rd.ready && rd.doneCount === rd.total);

  /* ---- Ürün kartı ADR alanları ve API eşlemesi ---- */
  const vp = x => E.validateProduct(Object.assign({ name: 'A', l: 10, w: 10, h: 10, kg: 5, adr: '3', unNo: '1263', properName: 'BOYA', packingGroup: 'II', adrCategory: '2' }, x), []);
  R('Ürün: LQ ve EQ birlikte işaretlenemez', vp({ adrLQ: true, adrEQ: true }).errors.some(e => /LQ/.test(e)));
  R('Ürün: geçersiz ek tehlike etiketi hata', vp({ secondaryHazard: '11' }).errors.length > 0 && vp({ secondaryHazard: '3' }).errors.length > 0 && vp({ secondaryHazard: '6.1' }).errors.length === 0);
  R('Ürün: resmî taşıma adı eksikse uyarı', vp({ properName: undefined }).warnings.some(w => /resmî taşıma adı/.test(w)));
  const api = E.productFromApi({ adr_class: '3', un_number: '1263', proper_shipping_name: 'PAINT', secondary_hazard: '8', packing_group: 'III', transport_category: '3', limited_excepted_quantity: 'LQ', adr_quantity: 20 });
  R('API: ADR alanları (un_number, proper_shipping_name, secondary_hazard, packing_group, limited_excepted_quantity) iç alanlara eşlenir', api.unNo === '1263' && api.properName === 'PAINT' && api.secondaryHazard === '8' && api.packingGroup === 'III' && api.adrCategory === '3' && api.adrLQ === true && api.adrEQ === false && api.adrQty === 20, JSON.stringify(api));
  const out = E.productToApi(Object.assign({ id: 'P9' }, api));
  R('API: çıktı snake_case ADR alanlarıyla döner', out.limited_excepted_quantity === 'LQ' && out.proper_shipping_name === 'PAINT' && out.secondary_hazard === '8', JSON.stringify(out));

  /* ---- Hazırlık durumu ---- */
  const S = E.unitStage;
  R('Hazırlık durumu: rezerve → toplanıyor → hazır → yüklendi; karantina; çıkarıldı',
    S({}) === 'REZERVE' && S({ picking: {} }) === 'TOPLANIYOR' && S({ zone: 'Z' }) === 'HAZIR' && S({ scanned: 1 }) === 'HAZIR' && S({ scanned: 1, loaded: 2 }) === 'YUKLENDI' && S({ quarantine: {}, zone: 'Z' }) === 'KARANTINA' && S({ removed: {} }) === 'CIKARILDI');
};
