// Faz 3 uçtan uca testleri: sevkiyat durum makinesi (geçersiz atlamaların sunucuda engellenmesi), planlanmış sevkiyat ve araç
// ataması, iptal, satır / SSCC bazlı POD ve istisnalar (kısmi, hasar, red, teslim edilemedi), otomatik takip talepleri,
// iade, KPI ucu, tesis izolasyonu, API anahtarlı entegrasyon uçları, webhook (HMAC) ve OpenAPI belgesi.
// Geçici sunucu ve yerel webhook alıcısı kullanır; dış servislere çıkmaz.
'use strict';
const http = require('http'), crypto = require('crypto');
const E = require('../public/engine.js');
const { DEMO, PNG, client, sleep } = require('./helpers');

module.exports = async function faz3({ B, apin }, R) {
  const { login, call } = client(B);
  const F = r => (r.j && r.j.flash) || { type: r.j && r.j.errors ? 'err' : '?', msg: JSON.stringify(r.j).slice(0, 160) };
  const act = (c, s, a, b) => call(c, 'POST', `/api/shipments/${s}/${a}`, b || {});
  const state = c => call(c, 'GET', '/api/state').then(r => r.j);
  const ship = async (c, id) => (await state(c)).shipments.find(x => x.id === id);
  const oc = await login('U1', apin), y2 = await login('U2', DEMO.U2), fk = await login('U4', DEMO.U4), d5 = await login('U5', DEMO.U5);
  R('Girişler', oc && y2 && fk && d5);
  const today = E.trDate(Date.now()), tomorrow = E.trDate(Date.now() + 86400000);

  /* ---- yerel webhook alıcısı ---- */
  const got = [];
  const hs = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { got.push({ path: req.url, h: req.headers, raw: b, j: JSON.parse(b || '{}') }); res.writeHead(req.url === '/fail' ? 500 : 200); res.end('ok'); }); });
  await new Promise(r => hs.listen(0, '127.0.0.1', r));
  const HP = `http://127.0.0.1:${hs.address().port}`;
  try {
    let r = await call(oc, 'POST', '/api/integrations/webhooks', { name: 'Test tümü', url: HP + '/all', events: ['*'] });
    const wAll = r.j.hook; R('Webhook kaydı; gizli anahtar yalnızca oluştururken görünür', r.j.ok && /^whsec_/.test(wAll.secret), JSON.stringify(r.j).slice(0, 120));
    r = await call(oc, 'POST', '/api/integrations/webhooks', { name: 'Müşteri A', url: HP + '/custA', events: ['pod.completed', 'shipment.status_changed'], customers: ['Test Müşteri A'] });
    R('Müşteriye kısıtlı webhook', r.j.ok);
    r = await call(oc, 'POST', '/api/integrations/webhooks', { name: 'Hatalı', url: 'ftp://x', events: [] });
    R('Webhook doğrulaması (adres, olay)', (r.j.errors || []).length === 2, JSON.stringify(r.j));
    r = await call(oc, 'GET', '/api/integrations');
    R('Webhook listesinde gizli anahtar maskeli', r.j.webhooks.every(w => w.secret.startsWith('••••')));

    /* ==== 1. Planlanmış sevkiyat, araç ataması, geçersiz atlamalar ==== */
    const ordA = { no: 'F3-A1', customer: 'Test Müşteri A', customerCode: 'CA01', deliveryDate: tomorrow, windowStart: '08:00', windowEnd: '18:00', lines: [{ pid: 'P4', qty: 3 }, { pid: 'P1', qty: 2 }] };
    r = await call(oc, 'POST', '/api/shipments', { planOnly: true, vtype: 'kamyon', orders: [ordA] });
    const pa = r.j.id; let s = await ship(oc, pa);
    R('Yalnızca plan: durum Planlandı, araç / mühür yok', r.j.ok && s.status === 'PLANLANDI' && !s.plate && !s.seal && s.statusHistory[0].to === 'PLANLANDI', JSON.stringify(r.j).slice(0, 160));
    for (const [a, b] of [['start', {}], ['depart', {}], ['seal', { no: 'X', photo: PNG }], ['deliver', { no: 'F3-A1', full: true }], ['gateIn', {}], ['returnIn', {}]]) {
      r = await act(a === 'start' || a === 'seal' ? y2 : oc, pa, a, b);
      R(`Planlandı → "${a}" engellenir`, F(r).type === 'err' || r.status === 403, F(r).msg);
    }
    s = await ship(oc, pa); R('Engellenen işlemler durumu değiştirmez', s.status === 'PLANLANDI');
    r = await act(oc, pa, 'assign', { plate: '35 FZ 301', loaderId: 'U2', vtype: 'kamyon' });
    R('Araç ataması: mühür zorunlu', F(r).type === 'err' && /Mühür/.test(F(r).msg), F(r).msg);
    r = await act(oc, pa, 'assign', { plate: '34 YYO 101', seal: 'F3-M1', loaderId: 'U2' });
    R('Araç ataması: işi süren plaka reddedilir', F(r).type === 'err' && /plakanın/.test(F(r).msg), F(r).msg);
    r = await act(oc, pa, 'assign', { plate: '35 FZ 301', seal: 'F3-M1', loaderId: 'U2', vtype: 'kamyon', forkliftIds: ['U4'] });
    s = await ship(oc, pa);
    R('Araç ataması → Araç Atandı; mühür olayı ATANDI', F(r).type === 'ok' && s.status === 'ATANDI' && s.plate === '35 FZ 301' && s.sealEvents.some(e => e.event === 'ATANDI'), F(r).msg);
    r = await act(oc, pa, 'assign', { plate: '35 FZ 302', seal: 'F3-M9', loaderId: 'U2' });
    R('Atanmış sevkiyata ikinci atama engellenir', F(r).type === 'err');
    r = await act(y2, pa, 'gateIn', {}); R('Kapı girişi (yüklemeci)', F(r).type === 'ok');
    r = await act(y2, pa, 'gateIn', {}); R('Kapı girişi bir kez kaydedilir', F(r).type === 'warn');
    r = await act(y2, pa, 'start', {}); R('Doğrulama bitmeden yükleme başlamaz', F(r).type === 'err');

    // tam yükleme döngüsü
    async function toSevk(sid, lc) {
      let x = await ship(oc, sid);
      for (const un of x.units) await act(lc, sid, 'scan', { code: un.code });
      let q = await act(lc, sid, 'start', {}); if (F(q).type !== 'ok') throw new Error('start ' + F(q).msg);
      for (let g = 0; g < 200; g++) {
        x = await ship(oc, sid); if (x.status !== 'YUKLENIYOR') break;
        const pp = E.pendingPhoto(x);
        if (pp) { q = await act(fk, sid, 'photo', { stage: pp.id, data: PNG }); continue; }
        if (x.step >= x.plan.seq.length) { q = await act(lc, sid, 'close', {}); continue; }
        q = await act(fk, sid, 'place', { code: x.plan.seq[x.step].code }); if (F(q).type !== 'ok') throw new Error('place ' + F(q).msg);
      }
      const prods = (await state(oc)).products, exp = E.weighCalc(x, prods, { gross: x.tare + 1 }, 2).expectedGross;
      q = await act(lc, sid, 'weigh', { gross: exp, photo: PNG }); if (F(q).type !== 'ok') throw new Error('weigh ' + F(q).msg);
      x = await ship(oc, sid);
      if (x.adrState) await act(lc, sid, 'adrCheck', { items: Object.fromEntries(x.adrState.items.filter(i => !i.auto).map(i => [i.id, true])) });
      const full = await ship(oc, sid);
      q = await act(lc, sid, 'seal', { no: full.seal, photo: PNG }); if (F(q).type !== 'ok') throw new Error('seal ' + F(q).msg);
      return ship(oc, sid);
    }
    s = await toSevk(pa, y2);
    R('Yükleme döngüsü → Sevke Hazır', s.status === 'SEVK', s.status);
    r = await act(oc, pa, 'cancel', { reason: 'deneme' }); R('Sevke hazır araç iptal edilemez', F(r).type === 'err', F(r).msg);
    r = await act(oc, pa, 'empty', {}); // sevk edilmiş araç, teslim edilmemiş sipariş: açıklama zorunlu → reddedilir
    R('Açıklamasız boşaltma reddedilir', F(r).type === 'err');
    await act(oc, pa, 'setDriver', { driverUserId: 'U5' });
    r = await act(d5, pa, 'deliver', { no: 'F3-A1', full: true, receiverName: 'X', signature: PNG });
    R('Mühür kontrolü yapılmadan teslim edilemez', F(r).type === 'err' && /mühür/i.test(F(r).msg), F(r).msg);
    r = await act(d5, pa, 'depart', {}); s = await ship(oc, pa);
    R('Yola Çıktı', F(r).type === 'ok' && s.status === 'YOLDA', s.status);
    r = await act(d5, pa, 'depart', {}); R('Yola çıkmış araç tekrar çıkamaz', F(r).type === 'err');
    r = await act(d5, pa, 'sealVerify', { no: 'F3-M1', intact: true, photo: PNG }); s = await ship(oc, pa);
    R('İlk durakta mühür kontrolü → Teslimatta', F(r).type === 'ok' && s.status === 'TESLIMATTA', s.status + ' ' + F(r).msg);

    /* ==== 2. Satır / SSCC bazlı POD ve istisnalar ==== */
    const base = { no: 'F3-A1', receiverName: 'Ayşe Kaya', receiverTitle: 'Mal kabul sorumlusu', signature: PNG, gps: { lat: 38.41, lng: 27.13, acc: 12 }, docs: [PNG] };
    r = await act(d5, pa, 'deliver', Object.assign({}, base, { lines: [{ line: 0, delivered: 2 }, { line: 1, delivered: 2 }] }));
    R('POD: satır toplamı araçtakiyle uyuşmazsa reddedilir', F(r).type === 'err' && /toplamı/.test(F(r).msg), F(r).msg);
    r = await act(d5, pa, 'deliver', Object.assign({}, base, { lines: [{ line: 0, delivered: 2, damaged: 1 }, { line: 1, delivered: 2 }] }));
    R('POD: hasarlı adet fotoğrafsız reddedilir', F(r).type === 'err' && /hasar fotoğrafı/.test(F(r).msg), F(r).msg);
    r = await act(d5, pa, 'deliver', Object.assign({}, base, { receiverName: '', lines: [{ line: 0, delivered: 3 }, { line: 1, delivered: 2 }] }));
    R('POD: teslim alan adı zorunlu', F(r).type === 'err' && /adını/.test(F(r).msg), F(r).msg);
    r = await act(d5, pa, 'deliver', Object.assign({}, base, { signature: 'data:image/png;base64,AAAA', lines: [{ line: 0, delivered: 3 }, { line: 1, delivered: 2 }] }));
    s = await ship(oc, pa);
    R('POD: bozuk imza dosyası reddedilir, kayıt oluşmaz', F(r).type === 'err' && !s.orders[0].pod && s.status === 'TESLIMATTA', F(r).msg);
    r = await act(d5, pa, 'deliver', Object.assign({}, base, { reasonCode: 'EKSIK_YUKLEME', note: 'Bir koli eksik', lines: [{ line: 0, delivered: 1, damaged: 1, short: 1, photos: [PNG] }, { line: 1, delivered: 2 }] }));
    s = await ship(oc, pa); let o = s.orders[0];
    R('POD kısmi teslim: uyarı ve takip talepleri', F(r).type === 'warn' && /Kısmi/.test(F(r).msg) && /TK-/.test(F(r).msg), F(r).msg);
    R('Kısmi teslim siparişi "Teslim Edildi" yapmaz', o.pod.outcome === 'KISMI' && o.delivered.outcome === 'KISMI', o.pod.outcome);
    R('POD satır adetleri (teslim / hasarlı / eksik)', o.pod.lines[0].delivered === 1 && o.pod.lines[0].damaged === 1 && o.pod.lines[0].short === 1 && o.pod.lines[1].delivered === 2);
    R('POD: alıcı adı-ünvanı, imza, GPS, sunucu zamanı, irsaliye ve hasar fotoğrafı', o.pod.receiver.name === 'Ayşe Kaya' && o.pod.receiver.title && o.pod.signature.sha256 && o.pod.gps.lat === 38.41 && o.pod.t > 0 && o.pod.docs.length === 1 && o.pod.lines[0].photos.length === 1);
    const us = s.units.filter(x => x.order === 'F3-A1');
    R('SSCC bazında sonuç: her birimde POD sonucu', us.every(x => x.pod && E.UNIT_POD[x.pod.result]) && us.filter(x => x.pod.result === 'EKSIK').length === 1, us.map(x => x.pod && x.pod.result).join(','));
    R('Otomatik takip talepleri: yeniden teslimat (eksik) + hasar tutanağı', s.followUps.length === 2 && s.followUps.some(f => f.type === 'YENIDEN_TESLIM' && f.qty === 1) && s.followUps.some(f => f.type === 'HASAR'), JSON.stringify(s.followUps.map(f => [f.type, f.qty])));
    R('Tek siparişli sefer → Kısmi Teslimat', s.status === 'KISMI', s.status);
    const chain = s.statusHistory.map(h => h.to).join('>');
    R('Durum geçmişi tüm evreleri sırayla içerir', chain === 'PLANLANDI>ATANDI>HAZIR>YUKLENIYOR>YUKLENDI>TARTILDI>SEVK>YOLDA>TESLIMATTA>KISMI', chain);
    R('Her geçişte kim / ne zaman', s.statusHistory.every(h => h.t && h.by));
    r = await act(d5, pa, 'deliver', Object.assign({}, base, { full: true }));
    R('Aynı siparişe ikinci POD girilemez', F(r).type !== 'ok', F(r).msg);
    for (const a of ['depart', 'empty', 'sealVerify']) { r = await act(oc, pa, a, { note: 'x', no: 'x', photo: PNG }); R(`Kapanmış seferde "${a}" engellenir`, F(r).type === 'err' || F(r).type === 'warn', F(r).msg); }
    r = await act(oc, pa, 'returnIn', {}); R('Reddedilen birim yokken iade alınamaz', F(r).type === 'err', F(r).msg);
    // yükleyiciye POD kişisel verisi gitmez
    const yv = (await state(y2)).shipments.find(x => x.id === pa);
    R('Yüklemeci görünümünde POD alıcı / imza / konum yok', yv && yv.orders[0].pod && !yv.orders[0].pod.receiver && !yv.orders[0].pod.signature && !yv.orders[0].pod.gps);
    // takip talebi: yeniden planla
    const fRe = s.followUps.find(f => f.type === 'YENIDEN_TESLIM'), fDm = s.followUps.find(f => f.type === 'HASAR');
    r = await act(oc, pa, 'followUp', { fid: fDm.id, decision: 'replan' }); R('Hasar talebi yeniden planlanamaz', F(r).type === 'err');
    r = await act(oc, pa, 'followUp', { fid: fDm.id, decision: 'close' }); R('Kapatmada açıklama zorunlu', F(r).type === 'err');
    r = await act(oc, pa, 'followUp', { fid: fDm.id, decision: 'close', note: 'Tutanak HT-12' }); R('Hasar talebi kapatılır', F(r).type === 'ok');
    r = await act(oc, pa, 'followUp', { fid: fRe.id, decision: 'replan' });
    let st = await state(oc); const re = st.shipments.find(x => x.orders.some(z => z.no === 'F3-A1-R1'));
    R('Yeniden teslimat → yeni "Planlandı" sevkiyat (kalan adetle)', F(r).type === 'ok' && re && re.status === 'PLANLANDI' && re.units.length === 1 && re.orders[0].lines[0].pid === 'P4' && re.origin.followUp === fRe.no, F(r).msg);
    r = await act(oc, pa, 'followUp', { fid: fRe.id, decision: 'replan' }); R('Talep ikinci kez planlanmaz', F(r).type === 'warn');

    /* ==== 3. İptal ==== */
    r = await call(oc, 'POST', '/api/shipments', { plate: '35 FZ 303', vtype: 'kamyonet', loaderId: 'U2', seal: 'F3-M3', forkliftIds: ['U4'], orders: [{ no: 'F3-C1', customer: 'Test Müşteri C', lines: [{ pid: 'P4', qty: 2 }] }] });
    const pc = r.j.id;
    r = await act(oc, pc, 'cancel', {}); R('İptal gerekçesi zorunlu', F(r).type === 'err');
    r = await act(oc, pc, 'cancel', { reason: 'Müşteri siparişi geri çekti' }); s = await ship(oc, pc);
    R('İptal → İptal durumu, mühür kullanılmadı olarak kapanır', F(r).type === 'ok' && s.status === 'IPTAL' && s.sealEvents.some(e => e.event === 'IPTAL'), s.status);
    for (const [a, c] of [['assign', oc], ['scan', y2], ['cancel', oc]]) { r = await act(c, pc, a, { reason: 'x', code: s.units[0].code, plate: '35 FZ 309', seal: 'Z', loaderId: 'U2' }); R(`İptal sevkiyatta "${a}" engellenir`, F(r).type !== 'ok', F(r).msg); }
    r = await call(oc, 'POST', '/api/shipments', { planOnly: true, vtype: 'kamyonet', orders: [{ no: 'F3-C1', customer: 'Test Müşteri C', lines: [{ pid: 'P4', qty: 1 }] }] });
    R('İptal edilen siparişin numarası yeniden kullanılabilir', r.j.ok, JSON.stringify(r.j).slice(0, 160));

    /* ==== 4. Teslim edilemedi → İade; tam teslim → Teslim Edildi ==== */
    r = await call(oc, 'POST', '/api/shipments', { plate: '35 FZ 304', vtype: 'kamyonet', loaderId: 'U2', seal: 'F3-M4', forkliftIds: ['U4'], orders: [{ no: 'F3-D1', customer: 'Test Müşteri D', deliveryDate: today, windowStart: '00:00', windowEnd: '00:01', lines: [{ pid: 'P4', qty: 2 }] }] });
    const pd = r.j.id; R('Kamyonet sevkiyatı oluşturuldu', !!pd, JSON.stringify(r.j).slice(0, 160));
    await act(y2, pd, 'gateIn', {}); await toSevk(pd, y2); await act(oc, pd, 'setDriver', { driverUserId: 'U5' });
    await act(d5, pd, 'sealVerify', { no: 'F3-M4', intact: true, photo: PNG });
    r = await act(d5, pd, 'deliver', { no: 'F3-D1', fail: true }); R('Teslim edilemedi: sebep kodu zorunlu', F(r).type === 'err');
    r = await act(d5, pd, 'deliver', { no: 'F3-D1', fail: true, reasonCode: 'RED_SIPARIS', note: 'Alıcı sipariş vermediğini söyledi', docs: [PNG], gps: { lat: 38.4, lng: 27.2 } });
    s = await ship(oc, pd);
    R('Teslim edilemedi → sefer "Teslim Edilemedi", depoya iade talebi', s.status === 'TESLIM_EDILEMEDI' && s.orders[0].pod.outcome === 'TESLIM_EDILEMEDI' && s.followUps[0].type === 'IADE', s.status + ' ' + F(r).msg);
    r = await act(oc, pd, 'returnIn', { note: 'Rampa 2' }); s = await ship(oc, pd);
    R('İade depoya alındı → İade; birimler işaretli, talep kapandı', F(r).type === 'ok' && s.status === 'IADE' && s.units.every(x => x.returned) && s.followUps[0].status === 'KAPANDI', s.status);
    r = await act(oc, pd, 'returnIn', {}); R('İade iki kez alınamaz', F(r).type === 'err');

    r = await call(oc, 'POST', '/api/shipments', { plate: '35 FZ 305', vtype: 'kamyonet', loaderId: 'U2', seal: 'F3-M5', forkliftIds: ['U4'],
      orders: [{ no: 'F3-E1', customer: 'Test Müşteri A', deliveryDate: tomorrow, windowEnd: '18:00', lines: [{ pid: 'P4', qty: 1 }] }, { no: 'F3-E2', customer: 'Test Müşteri E', lines: [{ pid: 'P4', qty: 1 }] }] });
    const pe = r.j.id;
    await act(y2, pe, 'gateIn', {}); await toSevk(pe, y2); await act(oc, pe, 'setDriver', { driverUserId: 'U5' }); await act(d5, pe, 'depart', {});
    await act(d5, pe, 'sealVerify', { no: 'F3-M5', intact: true, photo: PNG });
    r = await act(d5, pe, 'deliver', { no: 'F3-E1', full: true, receiverName: 'Bora', eApproval: { method: 'SMS', ref: '551203' } }); s = await ship(oc, pe);
    R('E-onayla teslim; diğer sipariş açıkken sefer Teslimatta kalır', F(r).type === 'ok' && s.status === 'TESLIMATTA' && s.orders[0].pod.eApproval.ref === '551203', F(r).msg);
    const e2 = s.units.find(x => x.order === 'F3-E2');
    r = await act(d5, pe, 'deliver', { no: 'F3-E2', units: [{ code: e2.sscc || e2.code, result: 'TESLIM' }], receiverName: 'Cem', signature: PNG }); s = await ship(oc, pe);
    R('SSCC ile teslim; tüm siparişler teslim → sefer Teslim Edildi', F(r).type === 'ok' && s.status === 'TESLIM' && s.orders.every(z => z.pod.outcome === 'TESLIM'), s.status + ' ' + F(r).msg);

    /* ==== 5. Durum koruması (denetim izi) ==== */
    r = await call(oc, 'GET', `/api/audit?entity_id=${pe}&action=deliver`);
    R('Durum değişimi denetim izinde (eski → yeni)', (r.j.rows || []).some(x => x.new_values && x.new_values.status === 'TESLIM' && x.old_values.status === 'TESLIMATTA'), JSON.stringify((r.j.rows || []).map(x => x.new_values && x.new_values.status)));

    /* ==== 6. KPI ==== */
    r = await call(y2, 'GET', '/api/kpi'); R('KPI yalnızca ofiste', r.status === 403);
    r = await call(oc, 'GET', '/api/kpi'); const K = r.j.total;
    R('KPI: ölçülen sevkiyatlar (plan ve iptal hariç)', K.shipments >= 3 && !r.j.rows.some(x => ['PLANLANDI', 'IPTAL'].includes(x.status)), K.shipments);
    R('KPI: yükleme süresi, ağırlık / hacim doluluğu', K.loadMin != null && K.fillW > 0 && K.fillV > 0, JSON.stringify([K.loadMin, K.fillW, K.fillV]));
    R('KPI: ilk seferde doğru yükleme, bekleme süresi', K.ftr != null && K.ftrN >= 3 && K.waitMin != null && K.dwellMin != null, JSON.stringify([K.ftr, K.waitMin]));
    R('KPI: zamanında teslim (penceresi olan siparişler)', K.otdN >= 3 && K.otd > 0 && K.otd < 1, JSON.stringify([K.otd, K.otdN]));
    R('KPI: hasarsız-eksiksiz teslim, kantar sapması, mühür uygunsuzluğu', K.perfect > 0 && K.perfect < 1 && K.weighDev === 0 && K.sealNc === 0, JSON.stringify([K.perfect, K.weighDev, K.sealNc]));
    r = await call(oc, 'GET', '/api/kpi?by=vtype&vtype=kamyonet');
    R('KPI filtresi ve kırılımı (araç tipi)', r.j.groups.length === 1 && r.j.groups[0].key === 'kamyonet' && r.j.total.shipments === 2, JSON.stringify(r.j.groups.map(g => [g.key, g.shipments])));
    r = await call(oc, 'GET', '/api/kpi?by=customer');
    R('KPI kırılımı: müşteri; drill-down satırları ve seçenekler', r.j.groups.some(g => g.key === 'Test Müşteri D' && g.otd === 0) && r.j.rows.length && r.j.dims.dock.length && r.j.dims.shift.length, JSON.stringify(r.j.groups.map(g => [g.key, g.otd])));
    r = await call(oc, 'GET', `/api/kpi?from=${tomorrow}`); R('KPI tarih filtresi', r.j.total.shipments === 0, r.j.total.shipments);

    /* ==== 7. Webhook teslimatı ==== */
    await sleep(600);
    const all = got.filter(g => g.path === '/all');
    const sigOk = g => g.h['x-yoyo-signature'] === 'sha256=' + crypto.createHmac('sha256', wAll.secret).update(g.h['x-yoyo-timestamp'] + '.' + g.raw).digest('hex');
    R('Webhook: durum değişikliği olayları geldi', all.filter(g => g.j.event === 'shipment.status_changed').length >= 10, all.length);
    R('Webhook: HMAC-SHA256 imzası doğrulanır', all.length && all.every(sigOk));
    R('Webhook: geçiş verisi (from → to, evre adı)', all.some(g => g.j.event === 'shipment.status_changed' && g.j.data.from === 'TESLIMATTA' && g.j.data.to === 'KISMI' && g.j.data.phase_name === 'Kısmi Teslimat'));
    R('Webhook: POD ve istisna olayları (satır bazlı)', all.some(g => g.j.event === 'pod.exception' && g.j.data.order.pod.lines.length === 2) && all.some(g => g.j.event === 'pod.completed'));
    R('Webhook: takip talebi ve kantar olayları', all.some(g => g.j.event === 'followup.created' && g.j.data.followup.type === 'IADE') && all.some(g => g.j.event === 'weighing.recorded' && g.j.data.weighing.net_kg > 0));
    const ca = got.filter(g => g.path === '/custA');
    R('Müşteri kısıtlı webhook yalnızca kendi müşterisinin olaylarını alır', ca.length > 0 && ca.every(g => g.j.data.shipment && (g.j.data.order ? g.j.data.order.customer === 'Test Müşteri A' : true)) && !ca.some(g => g.j.data.shipment.id === pd), ca.length);
    R('Webhook POD yükünde imza görüntüsü yok, yalnızca özet', all.filter(g => g.j.event === 'pod.completed').every(g => !g.raw.includes('/photos/')));

    /* ==== 8. Entegrasyon API ==== */
    r = await call('', 'GET', '/api/v1/openapi.json');
    R('OpenAPI 3 belgesi (anahtarsız erişim)', r.status === 200 && r.j.openapi === '3.0.3' && ['/api/v1/integrations/orders', '/api/v1/integrations/products', '/api/v1/integrations/sscc/{code}', '/api/v1/integrations/weighings', '/api/v1/integrations/pod', '/api/v1/integrations/shipments/{id}'].every(k => r.j.paths[k]) && r.j.webhooks['pod.exception'] && r.j.components.securitySchemes.ApiKey);
    r = await call('', 'GET', '/api/v1/integrations/ping'); R('Anahtarsız istek → 401', r.status === 401);
    r = await call('', 'GET', '/api/v1/integrations/ping', undefined, { 'X-API-Key': 'yoyo_Kxx_aaaaaaaaaaaaaaaaaaaaaaaa' }); R('Geçersiz anahtar → 401', r.status === 401);
    r = await call(y2, 'POST', '/api/integrations/keys', { name: 'x' }); R('Anahtarı yalnızca ofis oluşturur', r.status === 403);
    r = await call(oc, 'POST', '/api/integrations/keys', { name: 'ERP A', scopes: ['read', 'write'], customers: ['Test Müşteri A'] }); const kA = r.j.plain;
    R('API anahtarı bir kez düz metin verilir', r.j.ok && /^yoyo_K/.test(kA) && !r.j.key.hash, JSON.stringify(r.j).slice(0, 80));
    r = await call(oc, 'POST', '/api/integrations/keys', { name: 'BI okuma', scopes: ['read'] }); const kR = r.j.plain, kRid = r.j.key.id;
    const H = k => ({ 'X-API-Key': k });
    r = await call('', 'GET', '/api/v1/integrations/ping', undefined, H(kA)); R('Ping: kapsam bilgisi', r.status === 200 && r.j.customers[0] === 'Test Müşteri A' && r.j.tenant_id, JSON.stringify(r.j));
    r = await call('', 'GET', '/api/v1/integrations/orders', undefined, H(kA));
    R('Müşteri kısıtlı anahtar yalnızca kendi siparişlerini görür', r.j.orders.length >= 2 && r.j.orders.every(x => x.customer === 'Test Müşteri A'), JSON.stringify(r.j.orders.map(x => x.order_no)));
    r = await call('', 'GET', '/api/v1/integrations/orders/F3-A1', undefined, H(kA));
    R('Sipariş: satır ve SSCC bazlı POD sonucu', r.j.orders[0].status === 'KISMI' && r.j.orders[0].pod.lines[0].short === 1 && r.j.orders[0].pod.units.length === 5 && r.j.orders[0].pod.receiver.name === 'Ayşe Kaya', JSON.stringify(r.j).slice(0, 200));
    r = await call('', 'GET', `/api/v1/integrations/shipments/${pd}`, undefined, H(kA)); R('Başka müşterinin sevkiyatı → 404 (izolasyon)', r.status === 404);
    r = await call('', 'GET', `/api/v1/integrations/shipments/${pa}`, undefined, H(kR));
    R('Sevkiyat: durum, evre, durum geçmişi, takip talepleri', r.j.phase === 'KISMI' && r.j.status_history.length === 10 && r.j.followups.length === 2, JSON.stringify(r.j).slice(0, 160));
    const ex = { orders: [{ order_no: 'ERP-9001', customer_name: 'Test Müşteri A', customer_code: 'CA01', delivery_date: tomorrow, lines: [{ product_id: 'P4', qty: 2 }, { sku: 'YOK-SKU', qty: 1 }] }] };
    r = await call('', 'POST', '/api/v1/integrations/orders', ex, H(kA)); R('Sipariş aktarımı: bilinmeyen ürün → 422', r.status === 422, JSON.stringify(r.j).slice(0, 160));
    ex.orders[0].lines.pop();
    r = await call('', 'POST', '/api/v1/integrations/orders', ex, H(kR)); R('Okuma anahtarı yazamaz → 403', r.status === 403);
    r = await call('', 'POST', '/api/v1/integrations/orders', { orders: [{ order_no: 'ERP-9002', customer_name: 'Başka Müşteri', lines: [{ product_id: 'P4', qty: 1 }] }] }, H(kA));
    R('Yetkisiz müşteri için sipariş aktarılamaz → 403', r.status === 403);
    const idk = crypto.randomUUID();
    r = await call('', 'POST', '/api/v1/integrations/orders', ex, Object.assign(H(kA), { 'Idempotency-Key': idk }));
    const apiShip = r.j.shipment && r.j.shipment.id;
    R('Sipariş aktarımı → Planlandı sevkiyat (201)', r.status === 201 && r.j.shipment.status === 'PLANLANDI' && r.j.shipment.orders[0].order_no === 'ERP-9001', JSON.stringify(r.j).slice(0, 160));
    r = await call('', 'POST', '/api/v1/integrations/orders', ex, Object.assign(H(kA), { 'Idempotency-Key': idk }));
    st = await state(oc);
    R('Aynı Idempotency-Key ikinci sevkiyat açmaz', r.j.replayed === true && st.shipments.filter(x => x.orders.some(z => z.no === 'ERP-9001')).length === 1);
    r = await call('', 'POST', '/api/v1/integrations/orders', ex, H(kA)); R('Aynı sipariş no ikinci kez aktarılamaz → 422', r.status === 422);
    r = await call('', 'GET', '/api/v1/integrations/pod?outcome=TESLIM_EDILEMEDI', undefined, H(kR));
    R('POD listesi (sonuca göre filtre, sebep kodu)', r.j.pod.length === 1 && r.j.pod[0].reason_code === 'RED_SIPARIS', JSON.stringify(r.j).slice(0, 120));
    r = await call('', 'GET', '/api/v1/integrations/weighings', undefined, H(kR));
    R('Kantar tartımları (brüt / dara / net / sapma)', r.j.weighings.length >= 3 && r.j.weighings.every(w => w.gross_kg > 0 && w.within_tolerance === true), r.j.weighings.length);
    const sc = (await ship(oc, pe)).units.find(x => x.order === 'F3-E1');
    r = await call('', 'GET', '/api/v1/integrations/sscc/' + encodeURIComponent(sc.sscc || sc.code), undefined, H(kA));
    R('SSCC izlenebilirliği: sipariş, sevkiyat, POD sonucu', r.status === 200 && r.j.units[0].order_no === 'F3-E1' && r.j.units[0].pod_result === 'TESLIM', JSON.stringify(r.j).slice(0, 160));
    const e2u = (await ship(oc, pe)).units.find(x => x.order === 'F3-E2');
    r = await call('', 'GET', '/api/v1/integrations/sscc/' + encodeURIComponent(e2u.sscc || e2u.code), undefined, H(kA)); R('Başka müşterinin SSCC kaydı görünmez', r.status === 404);
    // ürün ana verisi tüm müşterileri etkiler: müşteri kısıtlı anahtar yazamaz, kapsamsız yazma anahtarı gerekir
    r = await call('', 'POST', '/api/v1/integrations/products', { products: [{ sku: 'ERP-SKU-1', name: 'ERP Koli', length_cm: 60, width_cm: 40, height_cm: 40, gross_weight_kg: 12 }] }, H(kA));
    R('Müşteri kısıtlı anahtar ürün ana verisi yazamaz (403)', r.status === 403 && !(await state(oc)).products.some(x => x.sku === 'ERP-SKU-1'), JSON.stringify(r.j).slice(0, 120));
    r = await call(oc, 'POST', '/api/integrations/keys', { name: 'ERP ana veri', scopes: ['read', 'write'] }); const kW = r.j.plain;
    r = await call('', 'POST', '/api/v1/integrations/products', { products: [{ sku: 'ERP-SKU-1', name: 'ERP Koli', length_cm: 60, width_cm: 40, height_cm: 40, gross_weight_kg: 12, category: 'Ambalaj' }] }, H(kW));
    R('Ürün aktarımı (yeni)', r.j.ok && r.j.results[0].created, JSON.stringify(r.j).slice(0, 160));
    r = await call('', 'POST', '/api/v1/integrations/products', { products: [{ sku: 'ERP-SKU-1', gross_weight_kg: 13 }] }, H(kW));
    st = await state(oc); const ep = st.products.find(x => x.sku === 'ERP-SKU-1');
    R('Ürün aktarımı: sku ile kısmi güncelleme', r.j.ok && !r.j.results[0].created && ep.kg === 13 && ep.l === 60, JSON.stringify(r.j).slice(0, 120));
    r = await call('', 'POST', '/api/v1/integrations/products', { products: [{ sku: 'ERP-SKU-2', name: '' }] }, H(kW)); R('Geçersiz ürün → 422', r.status === 422);
    r = await call('', 'POST', `/api/v1/integrations/shipments/${apiShip}/cancel`, { reason: 'ERP iptali' }, H(kA));
    R('API ile iptal', r.status === 200 && r.j.shipment.status === 'IPTAL', JSON.stringify(r.j).slice(0, 120));
    r = await call('', 'POST', `/api/v1/integrations/shipments/${apiShip}/cancel`, { reason: 'tekrar' }, H(kA)); R('İptal sevkiyat tekrar iptal edilemez → 409', r.status === 409);
    r = await call('', 'POST', `/api/v1/integrations/shipments/${pe}/cancel`, {}, H(kA)); R('Kısmen yetkili sevkiyat API ile iptal edilemez → 403', r.status === 403);
    r = await call(oc, 'GET', `/api/audit?entity_id=${apiShip}`);
    R('API işlemleri denetimde anahtar adıyla', (r.j.rows || []).some(x => x.actor_name === 'API · ERP A' && x.action === 'cancel'));
    r = await call(oc, 'POST', '/api/integrations/keys/' + kRid, { active: false }); R('Anahtar iptali', r.j.ok && r.j.key.active === false);
    r = await call('', 'GET', '/api/v1/integrations/ping', undefined, H(kR)); R('İptal edilen anahtar → 401', r.status === 401);
    r = await call(oc, 'GET', '/api/export');
    R('Yedekte anahtar özeti ve webhook sırrı yok', !JSON.stringify(r.j.settings).includes(wAll.secret) && r.j.settings.apiKeys.every(k => !k.hash));

    /* ==== 9. Çoklu tesis izolasyonu ==== */
    r = await call(oc, 'POST', '/api/settings/facilities', { facilities: [{ id: 'D1', name: 'Merkez depo' }, { id: 'D2', name: 'Ankara depo' }] }); R('Tesis tanımı', r.j.ok, JSON.stringify(r.j));
    r = await call(oc, 'POST', '/api/settings/facilities', { facilities: [{ id: 'D2', name: 'Ankara depo' }] }); R('Sevkiyatı olan tesis silinemez', (r.j.errors || []).length === 1);
    r = await call(oc, 'POST', '/api/users', { name: 'Ankara Ofis', role: 'ofis', pin: '55667711' }); const ank = r.j.id;
    r = await call(oc, 'POST', '/api/users/' + ank, { facilities: ['D2'] }); R('Ofis kullanıcısına tesis kısıtı', r.j.ok);
    const ac = await login(ank, '55667711');
    st = await state(ac); R('Tesis kısıtlı ofis yalnızca kendi tesisini görür', st.shipments.length === 0 && st.me.facilities[0] === 'D2', st.shipments.length);
    r = await act(ac, pa, 'followUp', { fid: fRe.id, decision: 'close', note: 'x' }); R('Başka tesisin sevkiyatında işlem → 403', r.status === 403);
    r = await call(ac, 'POST', '/api/shipments', { planOnly: true, vtype: 'tir', facilityId: 'D1', orders: [{ no: 'F3-G1', customer: 'G', lines: [{ pid: 'P4', qty: 1 }] }] });
    R('Yetkisiz tesise sevkiyat açılamaz', (r.j.errors || []).some(e => /tesis/.test(e)), JSON.stringify(r.j));
    r = await call(ac, 'POST', '/api/shipments', { planOnly: true, vtype: 'tir', orders: [{ no: 'F3-G1', customer: 'G', lines: [{ pid: 'P4', qty: 1 }] }] });
    st = await state(ac); R('Kendi tesisinde sevkiyat açar (varsayılan tesis)', r.j.ok && st.shipments.length === 1 && st.shipments[0].facilityId === 'D2');
    r = await call(ac, 'GET', '/api/kpi'); R('KPI tesis kısıtına uyar', r.j.total.shipments === 0 && r.j.dims.facility.length === 1);
    st = await state(oc); R('Kısıtsız ofis tüm tesisleri görür', st.shipments.some(x => x.facilityId === 'D2') && st.shipments.some(x => x.facilityId === 'D1'));
  } finally { hs.close(); }
};
