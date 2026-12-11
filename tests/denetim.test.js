// Denetim bulguları (öncelikli 5) için regresyon testleri:
// 1) bekleyen onay varken ilk durak işlemleriyle depodan çıkış ve "kırık" mühürle teslim engellenir; geç onay açılmış mührü kapatmaz
// 2) kayıt (store.save) başarısız olursa işlem bellekte kalmaz, denetime / işlem kimliğine yazılmaz, 503 döner; yeniden deneme bir kez uygular
// 3) müşteri / tesis kısıtlı API anahtarı ürün ana verisi yazamaz (bkz. faz3.test.js)
// 4) alımda ADR birlikte yükleme ve sürücü belgesi denetlenir
// 5) teslim sırası yalnızca bazı siparişlere girildiğinde sırasızlar en son durak sayılır (motor)
// Y-1) mühür numarası gizliyken (şoför, yüklemeci) takılan mühür kaydında, günlükte ve onay talebinde de görünmez
// Y-2) içe aktarmada "1.250" binlik ayırıcıdır (motor trNum; import.js aynı ayrıştırıcıyı kullanır)
// Y-3) raporlardaki kantar sapması net yük ve kayıttaki toleransla hesaplanır (motor weighDev)
// Geçici sunucu (dosya deposu) kullanır; dış servislere çıkmaz.
'use strict';
const fs = require('fs'), path = require('path');
const E = require('../public/engine.js');
const { DEMO, PNG, client } = require('./helpers');

// 5) motor: kısmi teslim sırası
function planTests(R) {
  const P = [{ id: 'P1', name: 'Palet', l: 120, w: 80, h: 140, kg: 650, stack: true }];
  const units = [];
  for (let i = 0; i < 10; i++) units.push({ code: 'A' + i, pid: 'P1', order: 'A' });
  for (let i = 0; i < 10; i++) units.push({ code: 'B' + i, pid: 'P1', order: 'B' });
  const mx = (pl, o) => { const s = pl.stacks.filter(x => x.codes.some(c => c[0] === o)); return s.reduce((a, b) => a + b.x, 0) / s.length; };
  const part = E.makePlan(units, P, 'tir', [{ no: 'A', stopSeq: 1 }, { no: 'B' }], { access: 'ARKA' });
  const full = E.makePlan(units, P, 'tir', [{ no: 'A', stopSeq: 1 }, { no: 'B', stopSeq: 2 }], { access: 'ARKA' });
  R('Kısmi teslim sırası: 1. durak kapı tarafında, sırasız sipariş en içte', mx(part, 'A') > mx(part, 'B'), `A ${mx(part, 'A')} / B ${mx(part, 'B')}`);
  R('Kısmi teslim sırası, tam sırayla aynı yerleşimi verir', mx(part, 'A') === mx(full, 'A') && mx(part, 'B') === mx(full, 'B'));
  R('Kısmi teslim sırasında erişim kontrolü çalışır ("tek durak" denmez)', part.validation.access.perStop.length === 2 && !part.validation.access.notes.some(n => /Tek durak/.test(n)), JSON.stringify(part.validation.access.notes));
  const one = E.makePlan(units, P, 'tir', [{ no: 'A' }, { no: 'B' }], { access: 'ARKA' });
  R('Hiç sıra girilmemişse tek durak sayılır', one.validation.access.notes.some(n => /Tek durak/.test(n)));
  const same = E.makePlan(units, P, 'tir', [{ no: 'A', stopSeq: 1 }, { no: 'B', stopSeq: 1 }], { access: 'ARKA' });
  R('Tüm siparişler aynı durakta ise tek durak sayılır', same.validation.access.notes.some(n => /Tek durak/.test(n)));
}

// Y-2 / Y-3: motor
function numTests(R) {
  const cases = [['1.250', 1250], ['12.500', 12500], ['1.250.000', 1250000], ['1,5', 1.5], ['1.5', 1.5], ['0.125', 0.125], ['1.250,75', 1250.75], ['1,250.75', 1250.75], ['-1.250', -1250], [' 2 500 ', 2500], [42, 42]];
  const bad = cases.filter(([v, n]) => E.trNum(v) !== n);
  R('Sayı okuma: binlik ayırıcı ve ondalık (Türkçe / İngilizce)', !bad.length, JSON.stringify(bad.map(([v]) => [v, E.trNum(v)])));
  R('Sayı okuma: boş ve metin hücre sayı değildir', Number.isNaN(E.trNum('')) && Number.isNaN(E.trNum('abc')));
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'import.js'), 'utf8');
  R('İçe aktarma motorun ayrıştırıcısını kullanır', /YE\.trNum\(/.test(src) && !/s\.replace\(',', '\.'\)/.test(src));
  const s = { vtype: 'tir', tare: 14500, units: Array.from({ length: 10 }, (_, i) => ({ code: 'U' + i, pid: 'P' })) };
  const c = E.weighCalc(s, [{ id: 'P', kg: 1000, l: 120, w: 80, h: 100 }], { gross: 25100 }, 3);
  const rec = Object.assign({}, c, { diff: (c.gross - c.expectedGross) / c.expectedGross });
  const d = E.weighDev(rec, 10);
  R('Kantar raporu: sapma net yük üzerinden (%6), brüt (%2,45) değil', Math.abs(d.pct - 0.06) < 1e-9 && d.net && Math.abs(rec.diff - 0.0245) < 0.001, JSON.stringify(d));
  R('Kantar raporu: kayıttaki tolerans (±%3) kullanılır, tolerans dışı görünür', d.tolPct === 3 && d.over === true);
  const old = E.weighDev({ diff: 0.02 }, 3), old2 = E.weighDev({ diff: 0.05 }, 3);
  R('Kantar raporu: eski kayıtta brüt sapmaya geri dönülür', !old.net && !old.over && old2.over && E.weighDev(null) === null);
}

module.exports = async function denetim({ B, apin, data }, R) {
  planTests(R);
  numTests(R);
  const { login, call } = client(B);
  const F = r => (r.j && r.j.flash) || { type: r.j && r.j.errors ? 'err' : '?', msg: JSON.stringify(r.j).slice(0, 160) };
  const act = (c, s, a, b) => call(c, 'POST', `/api/shipments/${s}/${a}`, b || {});
  const state = c => call(c, 'GET', '/api/state').then(r => r.j);
  const ship = async (c, id) => (await state(c)).shipments.find(x => x.id === id);
  const decide = (c, id, decision) => call(c, 'POST', `/api/approvals/${id}/decide`, { decision, note: 'test' });
  const pending = async (id, kind) => (await state(oc)).approvals.filter(a => a.shipId === id && a.kind === kind && a.status === 'BEKLIYOR');
  const oc = await login('U1', apin), y2 = await login('U2', DEMO.U2), fk = await login('U4', DEMO.U4), d5 = await login('U5', DEMO.U5);
  R('Girişler', oc && y2 && fk && d5);
  const tomorrow = E.trDate(Date.now() + 86400000);

  async function toSevk(sid) {
    let x = await ship(oc, sid);
    for (const un of x.units) await act(y2, sid, 'scan', { code: un.code });
    let q = await act(y2, sid, 'start', {}); if (F(q).type !== 'ok') throw new Error('start ' + F(q).msg);
    for (let g = 0; g < 200; g++) {
      x = await ship(oc, sid); if (x.status !== 'YUKLENIYOR') break;
      const pp = E.pendingPhoto(x);
      if (pp) { await act(fk, sid, 'photo', { stage: pp.id, data: PNG }); continue; }
      if (x.step >= x.plan.seq.length) { await act(y2, sid, 'close', {}); continue; }
      q = await act(fk, sid, 'place', { code: x.plan.seq[x.step].code }); if (F(q).type !== 'ok') throw new Error('place ' + F(q).msg);
    }
    const prods = (await state(oc)).products, exp = E.weighCalc(x, prods, { gross: x.tare + 1 }, 2).expectedGross;
    q = await act(y2, sid, 'weigh', { gross: exp, photo: PNG }); if (F(q).type !== 'ok') throw new Error('weigh ' + F(q).msg);
    x = await ship(oc, sid);
    if (x.adrState) await act(y2, sid, 'adrCheck', { items: Object.fromEntries(x.adrState.items.filter(i => !i.auto).map(i => [i.id, true])) });
    q = await act(y2, sid, 'seal', { no: x.seal, photo: PNG }); if (F(q).type !== 'ok') throw new Error('seal ' + F(q).msg);
    return ship(oc, sid);
  }
  async function newShip(no, plate, seal) {
    const r = await call(oc, 'POST', '/api/shipments', { planOnly: true, vtype: 'kamyon', orders: [{ no, customer: 'Denetim Müşteri', deliveryDate: tomorrow, lines: [{ pid: 'P4', qty: 2 }] }] });
    const id = r.j.id;
    await act(oc, id, 'assign', { plate, seal, loaderId: 'U2', vtype: 'kamyon', forkliftIds: ['U4'] });
    await act(oc, id, 'setDriver', { driverUserId: 'U5' });
    await act(y2, id, 'gateIn', {});
    return id;
  }
  const deliverBody = no => ({ no, full: true, receiverName: 'Alıcı', signature: PNG });

  /* ==== 1a. SEVK'te bekleyen onay: ilk durak işlemleri de engellenir ==== */
  const a1 = await newShip('DN-1', '35 DN 501', 'DN-M1');
  let s = await toSevk(a1);
  R('Hazırlık: Sevke Hazır', s.status === 'SEVK', s.status);
  let r = await act(y2, a1, 'reqSeal', { newSeal: 'DN-M1B', reason: 'Mühür kırıldı', photo: PNG, event: 'KIRIK' });
  R('Mühür değişimi talebi ofise gider', F(r).type === 'warn' && (await pending(a1, 'MUHUR_DEGISIM')).length === 1, F(r).msg);
  { // şoför mührü teslimde fiziksel olarak okur: numara hiçbir alanda görünmez
    const v = await state(d5), vs = v.shipments.find(x => x.id === a1), va = v.approvals.filter(a => a.shipId === a1);
    const leak = JSON.stringify([vs, va]).match(/DN-M1B?/g);
    R('Şoför görünümünde mühür numarası hiçbir alanda yok (kayıt, günlük, onay talebi)', vs && vs.seal === null && vs.sealCheck && vs.sealCheck.no === '••••' && !leak && va.length && va[0].payload.newSeal === '••••', JSON.stringify(leak));
  }
  { // yüklemeci mührü kendisi takar: iş bitince (Sevke Hazır) numarayı görür, onay talebinde de maskelenmez
    const v = await state(y2), vs = v.shipments.find(x => x.id === a1), va = v.approvals.filter(a => a.shipId === a1);
    R('Yüklemeci işi bitince mühür numarasını görür; onay talebi tutarlı', vs.seal === 'DN-M1' && va[0].payload.newSeal === 'DN-M1B', vs.seal + ' ' + va[0].payload.newSeal);
  }
  { const vs = await ship(oc, a1), va = (await pending(a1, 'MUHUR_DEGISIM'))[0];
    R('Ofis mühür numaralarını görür', vs.seal === 'DN-M1' && vs.sealCheck.no === 'DN-M1' && va.payload.newSeal === 'DN-M1B' && vs.log.some(l => /DN-M1/.test(l.msg))); }
  r = await act(d5, a1, 'depart', {}); R('Bekleyen onayda yola çıkış engellenir', F(r).type === 'err' && /onay/i.test(F(r).msg), F(r).msg);
  for (const [a, b] of [['deliver', deliverBody('DN-1')], ['sealVerify', { no: 'DN-M1', intact: true, photo: PNG }], ['empty', { note: 'deneme' }]]) {
    r = await act(d5, a1, a, b);
    R(`Bekleyen onayda "${a}" ile depodan çıkış engellenir`, F(r).type === 'err' && /onay/i.test(F(r).msg), F(r).msg);
  }
  s = await ship(oc, a1); R('Engellenen işlemler durumu değiştirmez', s.status === 'SEVK', s.status);
  r = await decide(oc, (await pending(a1, 'MUHUR_DEGISIM'))[0].id, 'approve');
  s = await ship(oc, a1); R('Onaydan sonra yeni mühür kayıtlı ve takılı', r.j.ok && s.seal === 'DN-M1B' && s.sealState === 'TAKILI', s.seal + ' ' + s.sealState);
  r = await act(d5, a1, 'depart', {}); R('Onaydan sonra yola çıkış', F(r).type === 'ok', F(r).msg);

  /* ==== 1b. Yolda "kırık" mühür: teslimden önce kontrol zorunlu; geç onay açılmış mührü kapatmaz ==== */
  r = await act(d5, a1, 'reqSeal', { newSeal: 'DN-M1C', reason: 'Yolda mühür kırık bulundu', photo: PNG, event: 'KIRIK' });
  s = await ship(oc, a1); R('Şoför yolda mühür kırık bildirir → KIRIK', s.sealState === 'KIRIK', s.sealState + ' ' + F(r).msg);
  r = await act(d5, a1, 'deliver', deliverBody('DN-1'));
  R('Kırık mühürle mühür kontrolü yapılmadan teslim edilemez', F(r).type === 'err' && /mühür/i.test(F(r).msg), F(r).msg);
  r = await act(d5, a1, 'sealVerify', { no: 'DN-M1B', intact: false, photo: PNG, note: 'Mühür kırık' });
  s = await ship(oc, a1); R('Kırık mühür kontrolü kaydedilir, mühür açılır', F(r).type === 'warn' && s.sealState === 'ACIK' && s.status === 'TESLIMATTA', s.sealState + ' ' + s.status);
  r = await decide(oc, (await pending(a1, 'MUHUR_DEGISIM'))[0].id, 'approve');
  s = await ship(oc, a1); R('Geç gelen onay teslimattaki aracı yeniden mühürlü yapmaz', r.j.ok && s.sealState === 'ACIK', s.sealState);
  r = await act(d5, a1, 'deliver', deliverBody('DN-1'));
  R('Mühür açıldıktan sonra teslim yapılır', F(r).type === 'ok', F(r).msg);

  /* ==== 4. Alımda ADR birlikte yükleme ve sürücü belgesi ==== */
  const st0 = await state(oc);
  const adrShip = st0.shipments.find(x => x.units.some(u => u.pid === 'P3') && !E.isClosed(x) && x.status !== 'PLANLANDI');
  R('Hazırlık: sınıf 3 taşıyan araç', !!adrShip);
  if (adrShip) {
    await act(oc, adrShip.id, 'edit', { info: Object.assign({}, adrShip.info, { vehicleAdr: true }) });
    const job = { customer: 'Karadeniz Toptan', address: 'Test cad. 1', city: 'İzmir', lat: 38.46, lng: 27.2, kind: 'VARIL', src: 'ADRES', mode: 'PARSIYEL', qty: 1, l: 60, w: 60, h: 90, kg: 50, dest: 'DEPO' };
    r = await call(oc, 'POST', '/api/pickups', Object.assign({}, job, { adr: '1' }));
    const pk1 = r.j.id;
    r = await call(oc, 'POST', `/api/pickups/${pk1}/assign`, { shipId: adrShip.id });
    R('Sınıf 3 taşıyan araca patlayıcı (sınıf 1) alım atanamaz (ADR 7.5.2)', (r.j.errors || []).some(e => /7\.5\.2/.test(e)), JSON.stringify(r.j).slice(0, 200));
    const fit = E.pickupFit({ no: 'X', adr: '3', lat: 38.46, lng: 27.2, l: 60, w: 60, h: 90, kg: 50, qty: 1 }, Object.assign({}, adrShip, { info: { vehicleAdr: true } }), st0.products, [], st0.settings);
    R('ADR alımı: sürücü ADR belgesi yoksa atanamaz', fit.why.some(w => /sürücü/i.test(w)), JSON.stringify(fit.why));
    const fit2 = E.pickupFit({ no: 'X', adr: '3', lat: 38.46, lng: 27.2, l: 60, w: 60, h: 90, kg: 50, qty: 1 }, Object.assign({}, adrShip, { info: { vehicleAdr: true, driverAdr: true, driverAdrExpiry: '2099-12-31' } }), st0.products, [], st0.settings);
    R('Uyumlu sınıf ve geçerli sürücü belgesinde ADR engeli yok', !fit2.why.some(w => /ADR|sürücü/i.test(w)), JSON.stringify(fit2.why));
  }

  /* ==== 2. Kayıt hatası: geri alınır, denetime yazılmaz, 503; yeniden deneme bir kez uygulanır ==== */
  const a2 = await newShip('DN-2', '35 DN 502', 'DN-M2');
  s = await ship(oc, a2);
  const code = s.units[0].code, opId = 'opDenetim0001';
  const tmp = path.join(data, 'db.json.tmp');
  fs.mkdirSync(tmp); // atomik yazma tmp dosyasını açamaz → store.save hata verir
  try {
    r = await call(y2, 'POST', `/api/shipments/${a2}/scan`, { code, opId });
    R('Kayıt hatası 503 döner, iç ayrıntı (dosya yolu) sızmaz', r.status === 503 && r.j.retry === true && !/db\.json|EISDIR|\//.test(r.j.error || ''), r.status + ' ' + JSON.stringify(r.j));
    s = await ship(oc, a2);
    R('Kayıt hatasında işlem bellekte kalmaz', !s.units.find(u => u.code === code).scanned);
    r = await act(d5, a2, 'request', { type: 'diger', note: 'kayıt hatası testi', opId: 'opDenetim0002' });
    R('Kayıt hatasında talep de geri alınır', r.status === 503 && !((await ship(oc, a2)).requests || []).length, r.status);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  r = await call(y2, 'POST', `/api/shipments/${a2}/scan`, { code, opId });
  R('Aynı işlem kimliğiyle yeniden deneme uygulanır', r.status === 200 && F(r).type === 'ok' && !r.j.replayed, JSON.stringify(r.j));
  r = await act(d5, a2, 'request', { type: 'diger', note: 'kayıt hatası testi', opId: 'opDenetim0002' });
  s = await ship(oc, a2);
  R('Talep yeniden denemede bir kez oluşur', (s.requests || []).length === 1, (s.requests || []).length);
  const disk = JSON.parse(fs.readFileSync(path.join(data, 'db.json'), 'utf8')).shipments.find(x => x.id === a2);
  R('Diskteki kayıt bellekle aynı', disk.units.find(u => u.code === code).scanned && (disk.requests || []).length === 1);
  const rows = (await call(oc, 'GET', '/api/audit?limit=2000')).j.rows || [];
  R('Denetim izinde işlem kimliği başına tek kayıt', rows.filter(x => x.op_id === opId).length === 1 && rows.filter(x => x.op_id === 'opDenetim0002').length === 1,
    rows.filter(x => x.op_id === opId).length + '/' + rows.filter(x => x.op_id === 'opDenetim0002').length);
  r = await call(oc, 'GET', '/api/audit/verify'); R('Denetim zinciri doğrulanır', r.j.ok === true, JSON.stringify(r.j));
};
