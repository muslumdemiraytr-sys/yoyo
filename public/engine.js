/* YOYO – ortak kurallar ve yükleme planlama motoru (sunucu + tarayıcı) */
(function (root) {
  const VT = {
    tir:      { name: 'Tır · 13,6 m',     L: 1360, W: 245, H: 270, max: 24000, tare: 14500 },
    kamyon:   { name: 'Kamyon · 7,2 m',   L: 720,  W: 245, H: 250, max: 10000, tare: 7500 },
    kamyonet: { name: 'Kamyonet · 4,2 m', L: 420,  W: 210, H: 220, max: 3000,  tare: 2800 }
  };
  const STATUS = { ATANDI: 'Atandı', HAZIR: 'Yükler Doğrulandı', YUKLENIYOR: 'Yükleniyor', YUKLENDI: 'Kantar Bekliyor', TARTILDI: 'Mühür Bekliyor', SEVK: 'Sevke Hazır' };
  const PHOTO_STAGES = [
    { id: 'bos',  name: 'Boş araç (yükleme öncesi)', at: 0 },
    { id: 'yari', name: 'Yüklemenin yarısı', at: 0.5 },
    { id: 'son',  name: 'Yükleme tamamlandı (kapı kapanmadan)', at: 1 }
  ];
  const TOL = 0.03; // kantar toleransı ±%3
  const norm = s => String(s == null ? '' : s).trim().toUpperCase();
  const fmt = n => Number(n || 0).toLocaleString('tr-TR', { maximumFractionDigits: 1 });
  const pct = n => '%' + fmt(n * 100);

  /* ---- GS1 / SSCC ----
     SSCC: 18 hane = uzantı hanesi (1) + GS1 firma öneki (7–10) + seri (kalan) + kontrol hanesi (1) */
  const gs1Check = d => { let t = 0; for (let i = 0; i < d.length; i++) t += +d[d.length - 1 - i] * (i % 2 ? 1 : 3); return (10 - t % 10) % 10; };
  const isSSCC = c => /^\d{18}$/.test(c) && gs1Check(c.slice(0, 17)) === +c[17];
  // Okutulan değeri çözer: GS1-128 / GS1 DataMatrix içindeki (00) SSCC'yi ayıklar; değilse kodu olduğu gibi (büyük harf) döner.
  // Kabul edilen biçimler: "(00)086912345600000018", "00086912345600000018", "]C100086…", "086912345600000018", ardından gelen başka AI'lar
  function scanKey(raw) {
    const s = String(raw == null ? '' : raw).trim().replace(/^\][A-Za-z]\d/, '');
    const c = s.replace(/[()\s\u001d]/g, '');
    const m = /^00(\d{18})/.exec(c);
    if (m && isSSCC(m[1])) return m[1];
    if (/^\d{18}$/.test(c) && isSSCC(c)) return c;
    return norm(s);
  }
  // Araçta kalan (ofisin çıkarmadığı) birimler ve kararı bekleyen sorunlar
  const live = s => s.units.filter(u => !u.removed);
  const openIssues = s => s.units.filter(u => u.issue && !u.removed);
  const ISSUE = { hasarli: 'Hasarlı', eksik: 'Eksik / bulunamadı', diger: 'Diğer' };
  const ssccText = c => c ? `(00) ${c[0]} ${c.slice(1, 17)} ${c[17]}` : '';

  function pendingPhoto(s) {
    if (!s.plan) return null;
    const n = s.plan.seq.length;
    for (const st of PHOTO_STAGES) if (s.step >= Math.ceil(st.at * n) && !s.photos.some(p => p.stage === st.id)) return st;
    return null;
  }

  /* Yükleme planı:
     - Ağır ürünler önce, kabine yakın ve tabana
     - İstiflenebilir ürünün üzerine daha hafif ürün (yükseklik sınırı içinde)
     - Kırılgan ürünler en üstte, üzerine yük konmaz
     - ADR'li ürünler istiflenmez, kapı tarafına alınır
     - Taban satır satır, en verimli yön seçilerek doldurulur */
  function makePlan(units, products, vtype) {
    units = units.filter(u => !u.removed); // ofisin çıkardığı birimler plana girmez
    const vt = VT[vtype];
    const P = id => products.find(p => p.id === id) || { name: '?', l: 0, w: 0, h: 0, kg: 0 };
    const items = units.map(u => Object.assign({}, P(u.pid), { code: u.code, pid: u.pid, order: u.order }));
    const warnings = [], notes = [];
    const totalKg = items.reduce((a, b) => a + b.kg, 0);
    const adr = items.filter(i => i.adr), fr = items.filter(i => !i.adr && i.fragile), nm = items.filter(i => !i.adr && !i.fragile);
    nm.sort((a, b) => b.kg - a.kg || b.l * b.w - a.l * a.w);
    fr.sort((a, b) => b.kg - a.kg);
    const stacks = [];
    const tryStack = it => {
      for (const st of stacks) {
        const top = st.units[st.units.length - 1];
        if (st.adr || !top.stack || top.fragile) continue;
        const fits = (it.l <= st.l && it.w <= st.w) || (it.w <= st.l && it.l <= st.w);
        if (!fits || st.h + it.h > vt.H || it.kg > top.kg) continue;
        st.units.push(it); st.h += it.h; st.kg += it.kg; return true;
      }
      return false;
    };
    const newStack = (it, isAdr) => stacks.push({ units: [it], l: it.l, w: it.w, h: it.h, kg: it.kg, adr: isAdr });
    nm.forEach(it => { if (!tryStack(it)) newStack(it, false); });
    fr.forEach(it => { if (!tryStack(it)) newStack(it, false); });
    adr.forEach(it => newStack(it, true));
    const order = stacks.filter(x => !x.adr).sort((a, b) => b.kg - a.kg).concat(stacks.filter(x => x.adr));
    let rowX = 0, rowDepth = 0, rowY = 0, row = 0;
    const placed = [], unplaced = [];
    for (const st of order) {
      const opts = [[st.l, st.w], [st.w, st.l]].filter(([, c]) => c <= vt.W);
      if (!opts.length) { unplaced.push(st); continue; }
      let ch = null;
      if (rowDepth > 0) ch = opts.filter(([a, c]) => a <= rowDepth && rowY + c <= vt.W).sort((p, q) => q[0] - p[0])[0] || null;
      if (!ch) {
        const best = opts.map(([a, c]) => ({ a, c, sc: Math.floor(vt.W / c) * st.l * st.w / a })).sort((p, q) => q.sc - p.sc || p.c - q.c)[0];
        if (rowX + rowDepth + best.a > vt.L) { unplaced.push(st); continue; }
        rowX += rowDepth; rowY = 0; rowDepth = best.a; row++; ch = [best.a, best.c];
      }
      Object.assign(st, { x: rowX, y: rowY, dl: ch[0], dw: ch[1], row });
      rowY += ch[1]; placed.push(st);
    }
    const seq = [];
    placed.forEach((st, i) => {
      const cy = st.y + st.dw / 2;
      const side = cy < vt.W / 3 ? 'Sol' : cy > vt.W * 2 / 3 ? 'Sağ' : 'Orta';
      const orient = st.dl === st.dw ? 'Kare taban' : (st.dl > st.dw ? 'Uzun kenar araç boyunca' : 'Uzun kenar araç enine');
      st.units.forEach((u, k) => seq.push({ code: u.code, pid: u.pid, name: u.name, order: u.order, kg: u.kg, adr: u.adr, fragile: u.fragile, stack: i, layer: k + 1, row: st.row, side, orient }));
    });
    const area = vt.L * vt.W, vol = area * vt.H;
    const stats = {
      floor: placed.reduce((a, s) => a + s.dl * s.dw, 0) / area,
      volume: items.reduce((a, i) => a + i.l * i.w * i.h, 0) / vol,
      weight: totalKg / vt.max, totalKg, stacks: placed.length,
      loadLen: placed.reduce((a, s) => Math.max(a, s.x + s.dl), 0)
    };
    if (totalKg > vt.max) warnings.push(`Toplam yük ${fmt(totalKg)} kg; araç limiti ${fmt(vt.max)} kg aşılıyor.`);
    if (unplaced.length) warnings.push(`${unplaced.reduce((a, s) => a + s.units.length, 0)} birim araca sığmıyor. Daha büyük araç atayın veya siparişi bölün.`);
    if (adr.length) notes.push(`ADR: ${adr.length} tehlikeli madde birimi kapı tarafına yerleştirildi, üzerlerine yük konmadı. ADR evrakı ve turuncu plakaları kontrol edin.`);
    if (fr.length) notes.push(`Kırılgan: ${fr.length} birim en üst katta veya tek başına; üzerine yük konmaz.`);
    if (stats.weight > 0.5) notes.push('Ağır yükler kabin tarafına alınarak aks yükü dengelendi.');
    return {
      seq, stats, warnings, notes, unplaced: unplaced.length, overweight: totalKg > vt.max, createdAt: Date.now(),
      stacks: placed.map(st => ({ x: st.x, y: st.y, dl: st.dl, dw: st.dw, adr: st.adr, codes: st.units.map(u => u.code) }))
    };
  }

  /* ---- Sevkiyat (araç ataması) ek bilgileri ----
     WMS'lerdeki (SAP EWM taşıma birimi, Manhattan/Blue Yonder yük ve randevu, Oracle WMS load) ve
     e-İrsaliye / CMR / ADR pratiğindeki alanlar. Hepsi isteğe bağlıdır; kurallar validateInfo'da.
     g: bölüm · t: tür · priv: yalnızca ofis görür (KVKK / ticari) · field: sahada yüklemeciye gösterilir */
  const INFO_GROUPS = {
    arac: 'Araç ve taşıyıcı', surucu: 'Sürücü', rampa: 'Rampa ve randevu', yuk: 'Yükleme koşulları',
    belge: 'Belgeler ve referanslar', varis: 'Varış ve rota', not: 'Notlar'
  };
  const SEL = {
    mode: { FTL: 'Komple araç (FTL)', LTL: 'Parsiyel (LTL)', KONT: 'Konteyner', FRIGO: 'Frigorifik (soğuk zincir)', DAG: 'Dağıtım / milk-run' },
    containerType: { '20DC': "20' Dry (20DC)", '40DC': "40' Dry (40DC)", '40HC': "40' High Cube (40HC)", '45HC': "45' High Cube", '20RF': "20' Reefer (20RF)", '40RF': "40' Reefer (40RH)", '20OT': "20' Open Top", '40OT': "40' Open Top", '40FR': "40' Flat Rack" },
    apptType: { CANLI: 'Canlı yükleme (araç bekler)', BIRAK: 'Dorse bırak / al (drop)' },
    driverSrc: { SRC4: 'SRC 4 (yurt içi eşya)', SRC3: 'SRC 3 (uluslararası eşya)', SRC5: 'SRC 5 (tehlikeli madde)' },
    priority: { NORMAL: 'Normal', YUKSEK: 'Yüksek', ACIL: 'Acil' },
    loadSide: { ARKA: 'Arkadan (rampa)', YAN: 'Yandan (tenteli)', UST: 'Üstten (vinç)' },
    incoterm: { EXW: 'EXW', FCA: 'FCA', FAS: 'FAS', FOB: 'FOB', CFR: 'CFR', CIF: 'CIF', CPT: 'CPT', CIP: 'CIP', DAP: 'DAP', DPU: 'DPU', DDP: 'DDP' }
  };
  const INFO_FIELDS = [
    { k: 'trailer', g: 'arac', l: 'Dorse / römork plakası', ph: '34 DRS 123', max: 15, field: true },
    { k: 'foreignPlate', g: 'arac', l: 'Yabancı plakalı araç', t: 'bool' },
    { k: 'plateCountry', g: 'arac', l: 'Plaka ülkesi', ph: 'DE, BG, IR…', max: 3, when: i => i.foreignPlate },
    { k: 'mode', g: 'arac', l: 'Taşıma şekli', t: 'sel', field: true },
    { k: 'carrier', g: 'arac', l: 'Taşıyıcı firma', ph: 'Örnek Lojistik A.Ş.', max: 80, field: true },
    { k: 'carrierTaxNo', g: 'arac', l: 'Taşıyıcı VKN / TCKN', ph: '10 veya 11 hane', max: 11, priv: true },
    { k: 'containerNo', g: 'arac', l: 'Konteyner no (ISO 6346)', ph: 'MSCU1234565', max: 13, when: i => i.mode === 'KONT', field: true },
    { k: 'containerType', g: 'arac', l: 'Konteyner tipi', t: 'sel', when: i => i.mode === 'KONT', field: true },
    { k: 'vehicleAdr', g: 'arac', l: 'Araç ADR uygunluk belgesi var', t: 'bool' },
    { k: 'vehicleAdrExpiry', g: 'arac', l: 'Araç ADR belgesi geçerlilik', t: 'date', when: i => i.vehicleAdr },
    { k: 'vehicleClean', g: 'arac', l: 'Araç temiz, kuru ve kokusuz (kontrol edildi)', t: 'bool', field: true },

    { k: 'driverName', g: 'surucu', l: 'Sürücü adı soyadı', max: 60, field: true },
    { k: 'driverPhone', g: 'surucu', l: 'Sürücü telefonu', ph: '05xx xxx xx xx', max: 20, t: 'tel', field: true },
    { k: 'driverId', g: 'surucu', l: 'Sürücü TCKN (e-İrsaliye için)', ph: '11 hane', max: 11, priv: true },
    { k: 'driverSrc', g: 'surucu', l: 'SRC belge türü', t: 'sel' },
    { k: 'driverSrcExpiry', g: 'surucu', l: 'SRC belgesi geçerlilik', t: 'date', when: i => i.driverSrc },
    { k: 'driverAdr', g: 'surucu', l: 'Sürücünün ADR eğitim belgesi var', t: 'bool' },
    { k: 'driverAdrExpiry', g: 'surucu', l: 'ADR belgesi geçerlilik', t: 'date', when: i => i.driverAdr },

    { k: 'dock', g: 'rampa', l: 'Rampa / kapı no', ph: 'R-04', max: 10, field: true },
    { k: 'apptType', g: 'rampa', l: 'Randevu türü', t: 'sel', field: true },
    { k: 'apptStart', g: 'rampa', l: 'Randevu başlangıcı', t: 'dt', field: true },
    { k: 'apptEnd', g: 'rampa', l: 'Randevu bitişi', t: 'dt', field: true },
    { k: 'plannedDeparture', g: 'rampa', l: 'Planlanan çıkış', t: 'dt', field: true },
    { k: 'priority', g: 'rampa', l: 'Öncelik', t: 'sel', field: true },

    { k: 'loadSide', g: 'yuk', l: 'Yükleme şekli', t: 'sel', field: true },
    { k: 'tempControlled', g: 'yuk', l: 'Sıcaklık kontrollü yük', t: 'bool', field: true },
    { k: 'tempMin', g: 'yuk', l: 'En düşük sıcaklık (°C)', t: 'num', when: i => i.tempControlled, field: true },
    { k: 'tempMax', g: 'yuk', l: 'En yüksek sıcaklık (°C)', t: 'num', when: i => i.tempControlled, field: true },
    { k: 'palletExchange', g: 'yuk', l: 'Palet takası yapılacak', t: 'bool', field: true },
    { k: 'palletCount', g: 'yuk', l: 'Takas palet adedi', t: 'num', when: i => i.palletExchange, field: true },
    { k: 'seal2', g: 'yuk', l: 'İkinci mühür no (varsa)', max: 30 },

    { k: 'waybill', g: 'belge', l: 'Sevk irsaliyesi / e-İrsaliye no', ph: 'ABC2026000000001', max: 30 },
    { k: 'loadRef', g: 'belge', l: 'Sefer / yükleme referansı', max: 30, field: true },
    { k: 'bookingNo', g: 'belge', l: 'Booking / taşıma sipariş no', max: 30 },
    { k: 'cmrNo', g: 'belge', l: 'CMR no (uluslararası)', max: 30 },
    { k: 'incoterm', g: 'belge', l: 'Teslim şekli (Incoterms 2020)', t: 'sel' },
    { k: 'customsDecl', g: 'belge', l: 'Gümrük beyannamesi no', max: 30 },
    { k: 'transitDoc', g: 'belge', l: 'Transit belge (T1 / TIR karnesi)', max: 30 },

    { k: 'destination', g: 'varis', l: 'Varış yeri (il / ülke)', ph: 'İzmir / TR', max: 60, field: true },
    { k: 'route', g: 'varis', l: 'Güzergâh / rota', ph: 'Gebze → Bursa → İzmir', max: 120, field: true },

    { k: 'instructions', g: 'not', l: 'Yükleme talimatı (sahada görünür)', t: 'area', max: 500, field: true },
    { k: 'officeNote', g: 'not', l: 'Ofis notu (yalnızca ofis)', t: 'area', max: 500, priv: true }
  ];
  const ORDER_FIELDS = [
    { k: 'po', l: 'Müşteri sipariş / PO no', max: 30 },
    { k: 'waybill', l: 'İrsaliye no', max: 30 },
    { k: 'address', l: 'Teslimat adresi', max: 160 },
    { k: 'deliveryDate', l: 'İstenen teslim tarihi', t: 'date' }
  ];
  // ISO 6346: 4 harf (3 sahip kodu + U/J/Z) + 6 rakam + kontrol hanesi
  const isoContainer = c => {
    if (!/^[A-Z]{3}[UJZ]\d{7}$/.test(c)) return false;
    // A=10 … 11, 22, 33 atlanır
    const tab = ch => { const v = 10 + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.indexOf(ch); return v + (v > 10 ? 1 : 0) + (v > 20 ? 1 : 0) + (v > 30 ? 1 : 0); };
    let t = 0; for (let i = 0; i < 10; i++) t += (i < 4 ? tab(c[i]) : +c[i]) * Math.pow(2, i);
    return (t % 11) % 10 === +c[10];
  };
  const isTCKN = n => {
    if (!/^[1-9]\d{10}$/.test(n)) return false;
    const d = n.split('').map(Number);
    const c10 = ((d[0] + d[2] + d[4] + d[6] + d[8]) * 7 - (d[1] + d[3] + d[5] + d[7])) % 10;
    return (c10 + 10) % 10 === d[9] && d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10];
  };
  const isVKN = n => {
    if (!/^\d{10}$/.test(n)) return false;
    const d = n.split('').map(Number); let s = 0;
    for (let i = 0; i < 9; i++) { const t = (d[i] + 10 - (i + 1)) % 10; let v = (t * Math.pow(2, 10 - (i + 1))) % 9; if (t !== 0 && v === 0) v = 9; s += v; }
    return (10 - (s % 10)) % 10 === d[9];
  };
  // Türk plakası: il kodu (01–81) + 1–3 harf + 2–4 rakam
  const isTRPlate = p => /^(0[1-9]|[1-7]\d|8[01]) ?[A-Z]{1,3} ?\d{2,5}$/.test(String(p).replace(/\s+/g, ' ').trim());
  const digits = s => String(s || '').replace(/\D/g, '');

  // İstemciden gelen bilgiyi temizler: yalnızca tanımlı alanlar, doğru türde ve sınırlı uzunlukta
  function cleanInfo(src) {
    const o = {}; src = src || {};
    for (const f of INFO_FIELDS) {
      let v = src[f.k];
      if (f.t === 'bool') { if (v === true || v === 'true' || v === 'on') o[f.k] = true; continue; }
      if (v == null || v === '') continue;
      if (f.t === 'num') { v = Number(String(v).replace(',', '.')); if (Number.isFinite(v)) o[f.k] = Math.round(v * 10) / 10; continue; }
      v = String(v).trim().slice(0, f.max || 40);
      if (f.t === 'sel' && !SEL[f.k][v]) continue;
      if (f.t === 'dt' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) continue;
      if (f.t === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
      if (['trailer', 'containerNo', 'dock', 'seal2', 'waybill', 'cmrNo', 'customsDecl', 'transitDoc', 'bookingNo', 'loadRef'].includes(f.k)) v = norm(v);
      if (f.k === 'plateCountry') v = v.toUpperCase().replace(/[^A-Z]/g, '');
      if (f.k === 'containerNo') v = v.replace(/[\s-]/g, '');
      if (f.k === 'carrierTaxNo' || f.k === 'driverId') v = digits(v);
      if (v) o[f.k] = v;
    }
    // koşula bağlı alanlar (ör. konteyner tipi yalnız konteynerde) dışarıda kalır
    for (const f of INFO_FIELDS) if (f.when && !f.when(o)) delete o[f.k];
    return o;
  }
  function cleanOrderInfo(src) {
    const o = {}; src = src || {};
    for (const f of ORDER_FIELDS) {
      let v = src[f.k]; if (v == null || v === '') continue;
      v = String(v).trim().slice(0, f.max || 40);
      if (f.t === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
      if (v) o[f.k] = f.k === 'address' ? v : norm(v);
    }
    return o;
  }
  /* Kurallar. ctx: { plate, seal, adr (ADR'li ürün var mı), today ('YYYY-MM-DD') }
     Hatalar atamayı durdurur; uyarılar yalnızca gösterilir. */
  function validateInfo(i, ctx) {
    const e = [], w = []; ctx = ctx || {};
    if (ctx.plate && !i.foreignPlate && !isTRPlate(norm(ctx.plate))) e.push('Plaka Türk plakası biçiminde değil (ör. 34 ABC 123). Yabancı plakalıysa "Yabancı plakalı araç" kutusunu işaretleyin.');
    if (i.trailer && !i.foreignPlate && !isTRPlate(i.trailer)) e.push('Dorse plakası Türk plakası biçiminde değil.');
    if (i.trailer && ctx.plate && norm(ctx.plate).replace(/\s/g, '') === i.trailer.replace(/\s/g, '')) e.push('Dorse plakası çekici plakasıyla aynı olamaz.');
    if (i.containerNo && !isoContainer(i.containerNo)) e.push(`Konteyner no ${i.containerNo} ISO 6346'ya uymuyor (4 harf + 7 rakam, son hane kontrol hanesi).`);
    if (i.mode === 'KONT' && !i.containerNo) w.push('Konteyner taşımasında konteyner numarası girilmedi.');
    if (i.carrierTaxNo && !(i.carrierTaxNo.length === 10 ? isVKN(i.carrierTaxNo) : isTCKN(i.carrierTaxNo))) e.push('Taşıyıcı VKN (10 hane) veya TCKN (11 hane) geçersiz.');
    if (i.driverId && !isTCKN(i.driverId)) e.push('Sürücü TCKN geçersiz.');
    if (i.driverPhone && !/^(\+?90|0)?5\d{9}$/.test(digits(i.driverPhone)) && !/^\+?\d{10,15}$/.test(i.driverPhone.replace(/[\s()-]/g, ''))) e.push('Sürücü telefonu geçersiz.');
    if (i.apptStart && i.apptEnd && i.apptEnd <= i.apptStart) e.push('Randevu bitişi başlangıçtan sonra olmalı.');
    if (i.apptStart && i.plannedDeparture && i.plannedDeparture < i.apptStart) e.push('Planlanan çıkış randevu başlangıcından önce olamaz.');
    if (i.tempControlled) {
      if (i.tempMin == null || i.tempMax == null) e.push('Sıcaklık kontrollü yükte en düşük ve en yüksek sıcaklığı girin.');
      else if (i.tempMin > i.tempMax) e.push('En düşük sıcaklık en yüksekten büyük olamaz.');
      else if (i.tempMin < -30 || i.tempMax > 30) e.push('Sıcaklık aralığı −30 °C ile +30 °C arasında olmalı.');
    }
    if ((i.mode === 'FRIGO' || /RF$/.test(i.containerType || '')) && !i.tempControlled) e.push('Frigorifik / reefer taşımada sıcaklık aralığını girin.');
    if (i.palletExchange && !(i.palletCount >= 1 && i.palletCount <= 99 && Number.isInteger(i.palletCount))) e.push('Takas palet adedi 1–99 arası tam sayı olmalı.');
    if (i.seal2 && ctx.seal && i.seal2 === norm(ctx.seal)) e.push('İkinci mühür birinci mühürle aynı olamaz.');
    if (ctx.adr) {
      if (!i.driverAdr) e.push('Siparişlerde ADR\'li (tehlikeli) ürün var: sürücünün ADR eğitim belgesini kontrol edip işaretleyin.');
      else if (!i.driverAdrExpiry) e.push('Sürücünün ADR belgesinin geçerlilik tarihini girin.');
      else if (ctx.today && i.driverAdrExpiry < ctx.today) e.push('Sürücünün ADR belgesinin süresi dolmuş.');
      if (i.driverSrc && i.driverSrc !== 'SRC5') w.push('ADR\'li yük: sürücünün SRC belgesi SRC 5 değil.');
      if (i.vehicleAdr && i.vehicleAdrExpiry && ctx.today && i.vehicleAdrExpiry < ctx.today) e.push('Aracın ADR uygunluk belgesinin süresi dolmuş.');
      if (!i.vehicleAdr) w.push('ADR\'li yük: aracın ADR uygunluk belgesi işaretlenmedi (tanker ve bazı sınıflarda zorunludur).');
    }
    if (i.driverSrcExpiry && ctx.today && i.driverSrcExpiry < ctx.today) e.push('Sürücünün SRC belgesinin süresi dolmuş.');
    if (i.driverSrc === 'SRC4' && (i.foreignPlate || i.cmrNo || i.transitDoc)) w.push('Uluslararası taşıma görünüyor; sürücünün SRC 3 belgesi gerekir.');
    if ((i.cmrNo || i.customsDecl || i.transitDoc) && !i.incoterm) w.push('Uluslararası belge girildi; teslim şeklini (Incoterms) seçin.');
    if (i.foreignPlate && !i.cmrNo) w.push('Yabancı plakalı araç: CMR numarası girilmedi.');
    return { errors: e, warnings: w };
  }

  const E = { VT, STATUS, PHOTO_STAGES, TOL, norm, fmt, pct, pendingPhoto, makePlan, gs1Check, isSSCC, scanKey, ssccText, live, openIssues, ISSUE,
    INFO_GROUPS, INFO_FIELDS, ORDER_FIELDS, SEL, cleanInfo, cleanOrderInfo, validateInfo, isoContainer, isTCKN, isVKN, isTRPlate };
  if (typeof module !== 'undefined' && module.exports) module.exports = E; else root.YE = E;
})(this);
