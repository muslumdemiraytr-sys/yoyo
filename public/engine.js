/* YOYO – ortak kurallar ve yükleme planlama motoru (sunucu + tarayıcı) */
(function (root) {
  const VT = {
    tir:      { name: 'Tır · 13,6 m',     L: 1360, W: 245, H: 270, max: 24000, tare: 14500 },
    kamyon:   { name: 'Kamyon · 7,2 m',   L: 720,  W: 245, H: 250, max: 10000, tare: 7500 },
    kamyonet: { name: 'Kamyonet · 4,2 m', L: 420,  W: 210, H: 220, max: 3000,  tare: 2800 }
  };
  const STATUS = { ATANDI: 'Atandı', HAZIR: 'Yükler Doğrulandı', YUKLENIYOR: 'Yükleniyor', YUKLENDI: 'Kantar Bekliyor', TARTILDI: 'Mühür Bekliyor', SEVK: 'Sevke Hazır', YOLDA: 'Dağıtımda', BOS: 'Boşaltıldı · Beklemede' };
  // Depodaki iş bitmiş araçlar (sevke hazır, dağıtımda, boşaltılıp beklemede): plaka yeni göreve atanabilir
  const DONE = ['SEVK', 'YOLDA', 'BOS'];
  const isDone = s => DONE.includes(typeof s === 'string' ? s : s.status);
  const PHOTO_STAGES = [
    { id: 'bos',  name: 'Boş araç (yükleme öncesi)', at: 0 },
    { id: 'yari', name: 'Yüklemenin yarısı', at: 0.5 },
    { id: 'son',  name: 'Yükleme tamamlandı (kapı kapanmadan)', at: 1 }
  ];
  const TOL = 0.03; // kantar toleransı ±%3
  const norm = s => String(s == null ? '' : s).trim().toUpperCase();
  const fmt = n => Number(n || 0).toLocaleString((typeof window !== 'undefined' && window.I18N && window.I18N.loc) || 'tr-TR', { maximumFractionDigits: 1 });
  const pct = n => (typeof window !== 'undefined' && window.I18N && window.I18N.lang === 'en') ? fmt(n * 100) + '%' : '%' + fmt(n * 100);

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

  /* ---- Aks yükü (tahmini) ----
     x: kasa ön duvarından (kabin tarafı) kapıya doğru cm. Basit kiriş dengesi: yükün ağırlık merkezi akslara
     uzaklıkla ters orantılı dağılır. Boş araç aks yükleri, aks konumları ve sınırlar tipik değerlerdir
     (Karayolları Trafik Yönetmeliği: tahrik aksı 11,5 t, üçlü dorse aks grubu 24 t; ön aks üretici sınırı).
     Ruhsattaki ve tartıdaki gerçek değerin yerini tutmaz; aşım ya da hafif ön aks uyarısı verir. */
  const AXLE = {
    tir:      { kind: 'semi', k: 90, t: 860, kf: 0.17, empty: [5340, 4160, 5000], max: [7500, 11500, 24000], names: ['Çekici ön aksı', 'Çekici tahrik aksı', 'Dorse aks grubu'] },
    kamyon:   { kind: 'rigid', f: -130, r: 430, empty: [4800, 2700], max: [7100, 11500], names: ['Ön aks', 'Arka aks'] },
    kamyonet: { kind: 'rigid', f: -110, r: 250, empty: [1700, 1100], max: [2300, 4000], names: ['Ön aks', 'Arka aks'] }
  };
  // kg: yük toplamı; mom: Σ kg × x (kg·cm)
  function axleLoads(vtype, kg, mom) {
    const a = AXLE[vtype]; if (!a) return null;
    kg = Math.max(0, kg || 0);
    const xc = kg > 0 ? mom / kg : 0;
    let L;
    if (a.kind === 'semi') { const T = kg * (xc - a.k) / (a.t - a.k), K = kg - T; L = [a.empty[0] + K * a.kf, a.empty[1] + K * (1 - a.kf), a.empty[2] + T]; }
    else { const R = kg * (xc - a.f) / (a.r - a.f); L = [a.empty[0] + kg - R, a.empty[1] + R]; }
    const axles = L.map((v, i) => ({ name: a.names[i], kg: v, max: a.max[i], r: v / a.max[i] }));
    // direksiyon aksı, çekici / kamyon brüt ağırlığının en az %20'sini taşımalı
    const lightFront = kg > 0 && L[0] < 0.2 * (L[0] + L[1]);
    return { axles, over: axles.filter(x => x.kg > x.max + 1), lightFront, xc, peak: Math.max(...axles.map(x => x.r)) };
  }
  const axleText = ax => ax.axles.map(x => `${x.name} ${fmt(x.kg / 1000)} / ${fmt(x.max / 1000)} t`).join(' · ');
  // where: "X durağından sonra " gibi önek; her aşım için yükün hangi yöne kaydırılacağı yazılır
  function axleWarn(ax, where) {
    const out = ax.over.map(x => {
      const i = ax.axles.indexOf(x), last = i === ax.axles.length - 1;
      return `${where}tahmini ${x.name.toLocaleLowerCase('tr')} yükü sınırı aşıyor: ${fmt(x.kg)} / ${fmt(x.max)} kg. ${last ? 'Ağır yükleri kabin tarafına alın' : 'Ağır yükleri kapı tarafına kaydırın'} ya da yükü bölün.`;
    });
    if (ax.lightFront) out.push(`${where}ön aks yükü toplamın %20'sinin altında; direksiyon ve fren güvenliği zayıflar. Ağır yükleri kabin tarafına alın.`);
    return out.map(w => w[0].toLocaleUpperCase('tr') + w.slice(1));
  }
  /* Yükleme planı:
     - Ağır ürünler önce, kabine yakın ve tabana
     - İstiflenebilir ürünün üzerine daha hafif ürün (yükseklik sınırı içinde)
     - Kırılgan ürünler en üstte, üzerine yük konmaz
     - ADR'li ürünler istiflenmez, kapı tarafına alınır
     - Taban satır satır, en verimli yön seçilerek doldurulur
     - Çok duraklı teslimatta (siparişlerde teslim sırası varsa) son durağın yükü kabine, ilk durağınki
       kapıya yüklenir (LIFO); farklı durakların yükleri üst üste konmaz */
  function makePlan(units, products, vtype, orders) {
    units = units.filter(u => !u.removed); // ofisin çıkardığı birimler plana girmez
    const vt = VT[vtype];
    const P = id => products.find(p => p.id === id) || { name: '?', l: 0, w: 0, h: 0, kg: 0 };
    const stopOf = new Map((orders || []).filter(o => o.stopSeq).map(o => [o.no, +o.stopSeq]));
    const multi = new Set(stopOf.values()).size > 1;
    // sırası girilmemiş sipariş en son durak sayılır (en içe)
    const items = units.map(u => Object.assign({}, P(u.pid), { code: u.code, pid: u.pid, order: u.order, stop: multi ? (stopOf.get(u.order) || 999) : 0 }));
    const warnings = [], notes = [];
    const totalKg = items.reduce((a, b) => a + b.kg, 0);
    const adr = items.filter(i => i.adr), fr = items.filter(i => !i.adr && i.fragile), nm = items.filter(i => !i.adr && !i.fragile);
    nm.sort((a, b) => b.kg - a.kg || b.l * b.w - a.l * a.w);
    fr.sort((a, b) => b.kg - a.kg);
    const stacks = [];
    const tryStack = it => {
      for (const st of stacks) {
        const top = st.units[st.units.length - 1];
        if (st.adr || !top.stack || top.fragile || st.stop !== it.stop) continue;
        const fits = (it.l <= st.l && it.w <= st.w) || (it.w <= st.l && it.l <= st.w);
        if (!fits || st.h + it.h > vt.H || it.kg > top.kg) continue;
        // ürün kartındaki istif sınırları: azami kat ve üstüne binebilecek azami yük
        const n = st.units.length + 1;
        if ([...st.units, it].some(x => x.maxLayers && n > x.maxLayers)) continue;
        if (st.units.some((x, j) => x.maxTopKg != null && st.units.slice(j + 1).reduce((a, y) => a + y.kg, 0) + it.kg > x.maxTopKg)) continue;
        st.units.push(it); st.h += it.h; st.kg += it.kg; return true;
      }
      return false;
    };
    const newStack = (it, isAdr) => stacks.push({ units: [it], l: it.l, w: it.w, h: it.h, kg: it.kg, adr: isAdr, stop: it.stop });
    nm.forEach(it => { if (!tryStack(it)) newStack(it, false); });
    fr.forEach(it => { if (!tryStack(it)) newStack(it, false); });
    adr.forEach(it => newStack(it, true));
    const order = stacks.slice().sort((a, b) => b.stop - a.stop || a.adr - b.adr || b.kg - a.kg);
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
      st.units.forEach((u, k) => seq.push(Object.assign({ code: u.code, pid: u.pid, name: u.name, order: u.order, kg: u.kg, adr: u.adr, fragile: u.fragile, stack: i, layer: k + 1, row: st.row, side, orient }, multi ? { stop: st.stop === 999 ? null : st.stop } : {})));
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
    if (multi) notes.push(`Çok duraklı teslimat: ${new Set(stopOf.values()).size} durak. Son durağın yükü kabin tarafına, ilk durağınki kapı tarafına yüklendi (LIFO); farklı durakların yükleri üst üste konmadı.`);
    const pkg = placed.reduce((a, st) => a + st.kg, 0), pmom = placed.reduce((a, st) => a + st.kg * (st.x + st.dl / 2), 0);
    stats.axle = axleLoads(vtype, pkg, pmom);
    // Kısa ve ağır yük kabine yığılınca ön / tahrik aksı aşılabilir: blok, sınırlar sağlanana kadar kapıya doğru kaydırılır
    if (stats.axle && (stats.axle.over.length || stats.axle.lightFront) && stats.loadLen < vt.L) {
      let best = { dx: 0, ax: stats.axle };
      for (let dx = 10; dx <= vt.L - stats.loadLen; dx += 10) {
        const ax = axleLoads(vtype, pkg, pmom + pkg * dx);
        if (!ax.over.length && !ax.lightFront) { best = { dx, ax }; break; }
        if (ax.peak < best.ax.peak - 1e-6 && !ax.lightFront) best = { dx, ax };
      }
      if (best.dx) {
        placed.forEach(st => { st.x += best.dx; });
        stats.axle = best.ax; stats.loadLen += best.dx; stats.axleShift = best.dx;
        notes.push(`Aks dengesi için yük kabinden ${fmt(best.dx / 100)} m geride başlatıldı. Öndeki boşluğa takoz / bariyer koyun ve yükü spanzetle sabitleyin.`);
      }
    }
    if (stats.axle) {
      const aw = axleWarn(stats.axle, '');
      if (aw.length) warnings.push(...aw);
      notes.push('Tahmini aks yükleri: ' + axleText(stats.axle) + '.');
    }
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
    // müşteri temsilcisi işleri: yük tipi, toplama (parsiyel) ya da komple araç
    pkKind: { PALET: 'Palet', VARIL: 'Varil', KOLI: 'Koli', IBC: 'IBC tank', CUVAL: 'Çuval / big bag', DIGER: 'Diğer' },
    pkMode: { PARSIYEL: 'Parsiyel · toplama yapılabilir', KOMPLE: 'Komple araç · başka yük alınmaz' },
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
  /* Sipariş (teslimat) bilgileri: SAP EWM teslimat başlığı, Oracle / Infor WMS sevk siparişi (Requested Ship
     Date, Delivery Date, lot rotasyonu), Manhattan dağıtım siparişi ve e-İrsaliye teslim adresi alanları. */
  const ORDER_GROUPS = {
    ref: 'Referanslar', teslim: 'Teslimat noktası', zaman: 'Tarih ve teslim penceresi',
    ozel: 'Elleçleme ve sevk koşulları', ticari: 'Ticari bilgiler', not: 'Notlar'
  };
  Object.assign(SEL, {
    orderType: { SATIS: 'Satış', TRANSFER: 'Depolar arası transfer', IADE: 'Tedarikçiye iade', IHRACAT: 'İhracat', NUMUNE: 'Numune / promosyon' },
    palletType: { EUR: 'EUR / EPAL 120×80', IND: 'Endüstriyel 120×100', TEK: 'Tek yön (one-way)', MUS: 'Müşteri paleti' },
    currency: { TRY: 'TRY', EUR: 'EUR', USD: 'USD', GBP: 'GBP' }
  });
  const ORDER_FIELDS = [
    { k: 'orderType', g: 'ref', l: 'Sipariş türü', t: 'sel', field: true },
    { k: 'po', g: 'ref', l: 'Müşteri sipariş / PO no', max: 30 },
    { k: 'salesOrder', g: 'ref', l: 'ERP satış sipariş no', max: 30 },
    { k: 'customerCode', g: 'ref', l: 'Cari / müşteri kodu', max: 20 },
    { k: 'waybill', g: 'ref', l: 'İrsaliye no', max: 30 },
    { k: 'invoiceNo', g: 'ref', l: 'Fatura no', max: 30 },
    { k: 'priority', g: 'ref', l: 'Öncelik', t: 'sel', field: true },

    { k: 'shipToName', g: 'teslim', l: 'Teslim noktası / alıcı unvanı', max: 80, field: true },
    { k: 'shipToCode', g: 'teslim', l: 'Teslim noktası kodu (şube / GLN)', max: 20 },
    { k: 'address', g: 'teslim', l: 'Teslimat adresi', max: 160 },
    { k: 'district', g: 'teslim', l: 'İlçe', max: 40 },
    { k: 'city', g: 'teslim', l: 'İl', max: 40, field: true },
    { k: 'postcode', g: 'teslim', l: 'Posta kodu', max: 10 },
    { k: 'country', g: 'teslim', l: 'Ülke kodu', ph: 'TR', max: 2 },
    { k: 'contactName', g: 'teslim', l: 'Teslim alacak kişi', max: 60, priv: true },
    { k: 'contactPhone', g: 'teslim', l: 'Teslim alacak kişinin telefonu', t: 'tel', max: 20, priv: true },
    { k: 'stopSeq', g: 'teslim', l: 'Teslim sırası (durak no)', t: 'num', field: true },
    { k: 'lat', g: 'teslim', l: 'Konum · enlem', ph: '38.4237', t: 'num', dp: 6, field: true },
    { k: 'lng', g: 'teslim', l: 'Konum · boylam', ph: '27.1428', t: 'num', dp: 6, field: true },

    { k: 'requestedShipDate', g: 'zaman', l: 'İstenen sevk tarihi', t: 'date' },
    { k: 'deliveryDate', g: 'zaman', l: 'İstenen teslim tarihi', t: 'date', field: true },
    { k: 'windowStart', g: 'zaman', l: 'Teslim penceresi başlangıcı', t: 'time' },
    { k: 'windowEnd', g: 'zaman', l: 'Teslim penceresi bitişi', t: 'time' },
    { k: 'deliveryAppt', g: 'zaman', l: 'Alıcıda boşaltma randevusu gerekli', t: 'bool' },
    { k: 'exactTime', g: 'zaman', l: 'Kesin teslim saati', t: 'time', field: true },
    { k: 'serviceMin', g: 'zaman', l: 'Boşaltma süresi (dk)', t: 'num', field: true },

    { k: 'palletType', g: 'ozel', l: 'Palet tipi', t: 'sel', field: true },
    { k: 'maxPalletHeight', g: 'ozel', l: 'Azami palet yüksekliği (cm)', t: 'num', field: true },
    { k: 'shelfLifeMin', g: 'ozel', l: 'Asgari kalan raf ömrü (gün)', t: 'num' },
    { k: 'customerLabel', g: 'ozel', l: 'Müşteri etiketi yapıştırılacak', t: 'bool', field: true },
    { k: 'mixedPallet', g: 'ozel', l: 'Karışık (çok ürünlü) palet kabul edilir', t: 'bool', field: true },
    { k: 'partialAllowed', g: 'ozel', l: 'Eksik / kısmi sevk kabul edilir', t: 'bool' },

    { k: 'goodsValue', g: 'ticari', l: 'Mal bedeli (sigorta / gümrük)', t: 'num' },
    { k: 'codAmount', g: 'ticari', l: 'Kapıda tahsilat tutarı', t: 'num' },
    { k: 'currency', g: 'ticari', l: 'Para birimi', t: 'sel' },
    { k: 'incoterm', g: 'ticari', l: 'Teslim şekli (Incoterms)', t: 'sel' },

    { k: 'orderNote', g: 'not', l: 'Sipariş notu (sahada görünür)', t: 'area', max: 300, field: true },
    { k: 'deliveryNote', g: 'not', l: 'Teslimat notu (alıcı / sürücü için)', t: 'area', max: 300 }
  ];
  // Satır (ürün) bilgileri: lot/parti ve son kullanma tarihi (FEFO / lot rotasyonu)
  const LINE_FIELDS = [
    { k: 'lot', l: 'Parti / lot no', max: 30, field: true },
    { k: 'expiry', l: 'Son kullanma tarihi', t: 'date', field: true },
    { k: 'customerSku', l: 'Müşteri ürün kodu', max: 30 },
    { k: 'lineNote', l: 'Satır notu', max: 80, field: true }
  ];
  /* Ürün kartı (ürün ana verisi): Oracle WMS item master (barkod, koli adedi, kat başına koli / palet kat sayısı,
     lot zorunluluğu, raf ömrü, tehlikeli madde), Infor WMS ürün (net/brüt ağırlık, giriş/çıkış raf ömrü),
     SAP EWM ürün ana verisi (depolama koşulu, tehlikeli madde) ve ADR / GTİP gereklilikleri. */
  const PRODUCT_GROUPS = {
    kimlik: 'Kimlik ve barkod', olcu: 'Ölçü, ambalaj ve palet', istif: 'İstif ve elleçleme', adr: 'Tehlikeli madde (ADR)',
    saklama: 'Saklama koşulları', izl: 'İzlenebilirlik ve raf ömrü', ticari: 'Ticari ve gümrük', not: 'Notlar'
  };
  Object.assign(SEL, {
    uom: { ADET: 'Adet', KOLI: 'Koli', PALET: 'Palet', KG: 'Kilogram', LT: 'Litre', M: 'Metre' },
    adr: { '1': '1 · Patlayıcılar', '2.1': '2.1 · Yanıcı gazlar', '2.2': '2.2 · Yanıcı olmayan gazlar', '2.3': '2.3 · Zehirli gazlar', '3': '3 · Yanıcı sıvılar',
      '4.1': '4.1 · Yanıcı katılar', '4.2': '4.2 · Kendiliğinden yanabilen', '4.3': '4.3 · Su ile tehlikeli gaz çıkaran', '5.1': '5.1 · Yükseltgen', '5.2': '5.2 · Organik peroksit',
      '6.1': '6.1 · Zehirli', '6.2': '6.2 · Bulaşıcı', '7': '7 · Radyoaktif', '8': '8 · Aşındırıcı', '9': '9 · Çeşitli tehlikeli maddeler' },
    packingGroup: { I: 'I · Yüksek tehlike', II: 'II · Orta tehlike', III: 'III · Düşük tehlike' },
    tunnelCode: { B: 'B', 'B/D': 'B/D', 'B/E': 'B/E', C: 'C', 'C/D': 'C/D', 'C/E': 'C/E', D: 'D', 'D/E': 'D/E', E: 'E', '-': '— (kısıtlama yok)' },
    rotation: { FIFO: 'FIFO · ilk giren ilk çıkar', FEFO: 'FEFO · son kullanma tarihi yakın olan önce', LIFO: 'LIFO · son giren ilk çıkar' },
    storageClass: { ORTAM: 'Ortam (15–25 °C)', SERIN: 'Serin (8–15 °C)', SOGUK: 'Soğuk zincir (2–8 °C)', DONUK: 'Donuk (−18 °C ve altı)' }
  });
  const isADR = i => !!i.adr;
  const PRODUCT_FIELDS = [
    { k: 'sku', g: 'kimlik', l: 'Stok kodu', ph: 'DTJ-001', max: 64 },
    { k: 'name', g: 'kimlik', l: 'Ürün adı', max: 120, req: true },
    { k: 'gtin', g: 'kimlik', l: 'Ürün barkodu (GTIN / EAN-13)', ph: '8690000000000', max: 14 },
    { k: 'gtinCase', g: 'kimlik', l: 'Koli barkodu (GTIN-14 / ITF-14)', max: 14 },
    { k: 'category', g: 'kimlik', l: 'Kategori / ürün grubu', max: 60 },
    { k: 'brand', g: 'kimlik', l: 'Marka', max: 60 },
    { k: 'supplier', g: 'kimlik', l: 'Tedarikçi / üretici', max: 80 },
    { k: 'uom', g: 'kimlik', l: 'Stok birimi', t: 'sel' },
    { k: 'inactive', g: 'kimlik', l: 'Pasif (yeni siparişlerde seçilemez)', t: 'bool' },

    { k: 'l', g: 'olcu', l: 'Boy (cm)', t: 'num', req: true },
    { k: 'w', g: 'olcu', l: 'En (cm)', t: 'num', req: true },
    { k: 'h', g: 'olcu', l: 'Yükseklik (cm)', t: 'num', req: true },
    { k: 'kg', g: 'olcu', l: 'Brüt ağırlık (kg)', t: 'num', req: true },
    { k: 'netKg', g: 'olcu', l: 'Net ağırlık (kg)', t: 'num' },
    { k: 'unitsPerCase', g: 'olcu', l: 'Koli içi adet', t: 'num' },
    { k: 'casesPerLayer', g: 'olcu', l: 'Bir kattaki koli (Ti)', t: 'num' },
    { k: 'layersPerPallet', g: 'olcu', l: 'Palet kat sayısı (Hi)', t: 'num' },
    { k: 'palletType', g: 'olcu', l: 'Palet tipi', t: 'sel' },

    { k: 'stack', g: 'istif', l: 'İstiflenebilir (üstüne yük konabilir)', t: 'bool', def: true },
    { k: 'maxLayers', g: 'istif', l: 'Azami istif katı', t: 'num', when: i => i.stack },
    { k: 'maxTopKg', g: 'istif', l: 'Üstüne binebilecek azami yük (kg)', t: 'num', when: i => i.stack },
    { k: 'fragile', g: 'istif', l: 'Kırılgan', t: 'bool' },
    { k: 'thisSideUp', g: 'istif', l: 'Bu taraf yukarı (devrilmez)', t: 'bool' },

    { k: 'adr', g: 'adr', l: 'ADR sınıfı (tehlikeli değilse boş)', t: 'sel' },
    { k: 'unNo', g: 'adr', l: 'UN numarası', ph: '1263', max: 4, when: isADR },
    { k: 'properName', g: 'adr', l: 'Resmî taşıma adı', ph: 'BOYA', max: 120, when: isADR },
    { k: 'packingGroup', g: 'adr', l: 'Ambalaj grubu', t: 'sel', when: isADR },
    { k: 'tunnelCode', g: 'adr', l: 'Tünel kodu', t: 'sel', when: isADR },
    { k: 'adrLQ', g: 'adr', l: 'Sınırlı miktar (LQ) ambalajı', t: 'bool', when: isADR },

    { k: 'storageClass', g: 'saklama', l: 'Saklama sınıfı', t: 'sel' },
    { k: 'tempMin', g: 'saklama', l: 'En düşük sıcaklık (°C)', t: 'num' },
    { k: 'tempMax', g: 'saklama', l: 'En yüksek sıcaklık (°C)', t: 'num' },
    { k: 'humidity', g: 'saklama', l: 'Nemden korunmalı', t: 'bool' },
    { k: 'food', g: 'saklama', l: 'Gıda / gıdayla temas eden ürün', t: 'bool' },

    { k: 'lotControl', g: 'izl', l: 'Lot / parti takibi zorunlu', t: 'bool' },
    { k: 'expiryControl', g: 'izl', l: 'Son kullanma tarihi takibi', t: 'bool' },
    { k: 'serialControl', g: 'izl', l: 'Seri numarası takibi', t: 'bool' },
    { k: 'rotation', g: 'izl', l: 'Stok çıkış kuralı', t: 'sel' },
    { k: 'shelfLifeDays', g: 'izl', l: 'Toplam raf ömrü (gün)', t: 'num' },
    { k: 'minShelfLifeOut', g: 'izl', l: 'Sevkte asgari kalan raf ömrü (gün)', t: 'num' },

    { k: 'hsCode', g: 'ticari', l: 'GTİP / HS kodu', ph: '340220900000', max: 12 },
    { k: 'origin', g: 'ticari', l: 'Menşe ülke kodu', ph: 'TR', max: 2 },
    { k: 'unitValue', g: 'ticari', l: 'Birim değer', t: 'num' },
    { k: 'currency', g: 'ticari', l: 'Para birimi', t: 'sel' },

    { k: 'handlingNote', g: 'not', l: 'Elleçleme talimatı (sahada görünür)', t: 'area', max: 300 }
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
  // Türkçe sayı: 1.500 / 1.500,75 / 1500,5 / 1,500.75
  const trNum = v => {
    if (typeof v === 'number') return v;
    let t = String(v).replace(/\s/g, '');
    if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    else if (t.includes(',')) t = t.replace(',', '.');
    else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    return t === '' ? NaN : Number(t);
  };

  // İstemciden gelen bilgiyi temizler: yalnızca tanımlı alanlar, doğru türde ve sınırlı uzunlukta
  function cleanInfo(src) {
    const o = {}; src = src || {};
    for (const f of INFO_FIELDS) {
      let v = src[f.k];
      if (f.t === 'bool') { if (v === true || v === 'true' || v === 'on') o[f.k] = true; continue; }
      if (v == null || v === '') continue;
      if (f.t === 'num') { v = trNum(v); if (Number.isFinite(v)) o[f.k] = Math.round(v * 10) / 10; continue; }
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
  const UPPER = ['po', 'salesOrder', 'customerCode', 'waybill', 'invoiceNo', 'shipToCode', 'lot', 'customerSku'];
  function cleanFields(fields, src) {
    const o = {}; src = src || {};
    for (const f of fields) {
      let v = src[f.k];
      if (f.t === 'bool') { if (v === true || v === 'true' || v === 'on') o[f.k] = true; continue; }
      if (v == null || v === '') continue;
      if (f.t === 'num') { v = trNum(v); const m = Math.pow(10, f.dp || 2); if (Number.isFinite(v)) o[f.k] = Math.round(v * m) / m; continue; }
      v = String(v).trim().slice(0, f.max || 40);
      if (f.t === 'sel' && !SEL[f.k][v]) continue;
      if (f.t === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
      if (f.t === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) continue;
      if (UPPER.includes(f.k)) v = norm(v);
      if (f.k === 'country') v = v.toUpperCase().replace(/[^A-Z]/g, '');
      if (f.k === 'postcode') v = v.replace(/\s/g, '');
      if (v) o[f.k] = v;
    }
    return o;
  }
  const cleanOrderInfo = src => cleanFields(ORDER_FIELDS, src);
  const cleanLineInfo = src => cleanFields(LINE_FIELDS, src);
  const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
  /* Sipariş kuralları. orders: temizlenmiş siparişler ({no, ...bilgi, lines:[{pid, ...satır}]});
     ctx: { today, products } */
  function validateOrders(orders, ctx) {
    const e = [], w = []; ctx = ctx || {};
    const P = id => (ctx.products || []).find(p => p.id === id) || {};
    const stops = orders.map(o => o.stopSeq).filter(v => v != null);
    for (const o of orders) {
      const n = (o.no || 'Sipariş') + ': ';
      if (o.stopSeq != null && !(Number.isInteger(o.stopSeq) && o.stopSeq >= 1 && o.stopSeq <= 99)) e.push(n + 'teslim sırası 1–99 arası tam sayı olmalı.');
      if (o.country && o.country.length !== 2) e.push(n + 'ülke kodu 2 harf olmalı (ör. TR, DE).');
      if (o.postcode && (o.country || 'TR') === 'TR' && !/^(0[1-9]|[1-7]\d|8[01])\d{3}$/.test(o.postcode)) e.push(n + 'posta kodu 5 hane olmalı ve il koduyla (01–81) başlamalı.');
      if (o.contactPhone && !/^(\+?90|0)?5\d{9}$|^(\+?90|0)?[2-4]\d{9}$/.test(digits(o.contactPhone)) && !/^\+\d{10,15}$/.test(o.contactPhone.replace(/[\s()-]/g, ''))) e.push(n + 'teslim alacak kişinin telefonu geçersiz.');
      if (o.windowStart && o.windowEnd && o.windowEnd <= o.windowStart) e.push(n + 'teslim penceresinin bitişi başlangıcından sonra olmalı.');
      if ((o.lat == null) !== (o.lng == null)) e.push(n + 'konum için enlem ve boylamın ikisini de girin.');
      else if (o.lat != null && !(o.lat >= -90 && o.lat <= 90 && o.lng >= -180 && o.lng <= 180)) e.push(n + 'konum geçersiz (enlem −90…90, boylam −180…180).');
      if (o.serviceMin != null && !(o.serviceMin >= 1 && o.serviceMin <= 600)) e.push(n + 'boşaltma süresi 1–600 dakika arası olmalı.');
      if (o.exactTime && ((o.windowStart && o.exactTime < o.windowStart) || (o.windowEnd && o.exactTime > o.windowEnd))) w.push(n + 'kesin teslim saati teslim penceresinin dışında.');
      if (o.priority === 'ACIL' && !o.exactTime && !o.windowEnd) w.push(n + 'acil siparişte kesin teslim saati ya da pencere bitişi girilirse rota buna göre önceliklendirilir.');
      if (o.requestedShipDate && o.deliveryDate && o.requestedShipDate > o.deliveryDate) e.push(n + 'istenen sevk tarihi teslim tarihinden sonra olamaz.');
      if (o.goodsValue != null && o.goodsValue < 0 || o.codAmount != null && o.codAmount < 0) e.push(n + 'tutarlar eksi olamaz.');
      if ((o.goodsValue || o.codAmount) && !o.currency) e.push(n + 'tutar girildi; para birimini seçin.');
      if (o.maxPalletHeight != null && !(o.maxPalletHeight >= 50 && o.maxPalletHeight <= 300)) e.push(n + 'azami palet yüksekliği 50–300 cm arası olmalı.');
      if (o.shelfLifeMin != null && !(Number.isInteger(o.shelfLifeMin) && o.shelfLifeMin >= 1 && o.shelfLifeMin <= 3650)) e.push(n + 'asgari kalan raf ömrü 1–3650 gün arası tam sayı olmalı.');
      if (ctx.today && o.deliveryDate && o.deliveryDate < ctx.today) w.push(n + 'istenen teslim tarihi geçmiş.');
      if (ctx.today && o.requestedShipDate && o.requestedShipDate < ctx.today) w.push(n + 'istenen sevk tarihi geçmiş.');
      if (o.orderType === 'IHRACAT' && !o.incoterm) w.push(n + 'ihracat siparişinde teslim şeklini (Incoterms) seçin.');
      if (o.orderType === 'IHRACAT' && (o.country || 'TR') === 'TR') w.push(n + 'ihracat siparişi ama ülke kodu TR.');
      if (o.stopSeq != null && stops.filter(v => v === o.stopSeq).length > 1) w.push(n + `teslim sırası ${o.stopSeq} başka bir siparişte de var; aynı durağa gidiyorlarsa sorun yok.`);
      (o.lines || []).forEach(l => {
        const p = P(l.pid), ln = n + (p.name || 'ürün') + (l.lot ? ` (lot ${l.lot})` : '') + ': ';
        if (l.expiry && ctx.today && l.expiry < ctx.today) e.push(ln + 'son kullanma tarihi geçmiş; sevk edilemez.');
        else if (l.expiry && o.shelfLifeMin) {
          const left = dayDiff(l.expiry, o.deliveryDate || ctx.today);
          if (left < o.shelfLifeMin) w.push(ln + `teslimde kalan raf ömrü ${left} gün; alıcı en az ${o.shelfLifeMin} gün istiyor.`);
        }
        if (p.inactive) e.push(ln + 'ürün kartı pasif; yeni siparişte kullanılamaz.');
        if (p.lotControl && !l.lot) w.push(ln + 'lot takipli ürün; lot / parti no girin.');
        if (p.expiryControl && !l.expiry) w.push(ln + 'SKT takipli ürün; son kullanma tarihini girin.');
        if (l.expiry && p.minShelfLifeOut && ctx.today && !(l.expiry < ctx.today)) {
          const left = dayDiff(l.expiry, ctx.today);
          if (left < p.minShelfLifeOut) w.push(ln + `kalan raf ömrü ${left} gün; ürün kartına göre sevkte en az ${p.minShelfLifeOut} gün olmalı.`);
        }
        if (o.maxPalletHeight && p.h > o.maxPalletHeight) w.push(ln + `palet yüksekliği ${p.h} cm; alıcının sınırı ${o.maxPalletHeight} cm.`);
        if (o.palletType === 'IND' && p.w === 80 && p.l === 120) w.push(ln + 'ürün 120×80 palette; alıcı endüstriyel (120×100) palet istiyor.');
        if (o.palletType === 'EUR' && p.w === 100 && p.l === 120) w.push(ln + 'ürün 120×100 palette; alıcı EUR (120×80) palet istiyor.');
      });
    }
    // araç düzeyi: gıda ile tehlikeli madde, sıcaklık gereksinimi
    const ps = orders.flatMap(o => (o.lines || []).map(l => P(l.pid)));
    if (ps.some(p => p.food) && ps.some(p => p.adr)) w.push('Aynı araçta gıda ürünü ile tehlikeli madde (ADR) var; ayrı yükleme veya ayırıcı gerekir.');
    const cold = ps.filter(p => p.tempMax != null && p.tempMax <= 8);
    if (cold.length && ctx.info && !ctx.info.tempControlled) w.push(`Soğuk zincir ürünü var (${[...new Set(cold.map(p => p.name))].join(', ')}); araç bilgilerinde sıcaklık kontrolünü açın.`);
    if (ctx.info && ctx.info.tempControlled) ps.forEach(p => {
      if (p.tempMin != null && (ctx.info.tempMin < p.tempMin || ctx.info.tempMax > p.tempMax)) w.push(`${p.name}: araç sıcaklığı (${ctx.info.tempMin}…${ctx.info.tempMax} °C) ürünün aralığının (${p.tempMin}…${p.tempMax} °C) dışında.`);
    });
    if (stops.length && stops.length < orders.length) w.push('Bazı siparişlerde teslim sırası yok; bunlar en son durak sayılıp aracın en içine yüklenir.');
    return { errors: e, warnings: w };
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

  // Ürün kartını temizler; yalnızca src'de bulunan alanlar (kısmi güncelleme için 'has' döner)
  function cleanProduct(src) {
    src = src || {};
    const o = cleanFields(PRODUCT_FIELDS, src);
    if (o.sku) o.sku = o.sku.toUpperCase(); if (o.gtin) o.gtin = digits(o.gtin); if (o.gtinCase) o.gtinCase = digits(o.gtinCase);
    if (o.hsCode) o.hsCode = digits(o.hsCode); if (o.unNo) o.unNo = digits(o.unNo);
    if (o.origin) o.origin = o.origin.toUpperCase().replace(/[^A-Z]/g, '');
    if (o.name) o.name = String(src.name).trim().slice(0, 120); // ad büyük harfe çevrilmez
    for (const f of PRODUCT_FIELDS) if (f.when && !f.when(o)) delete o[f.k];
    return o;
  }
  const gtinOk = c => /^(\d{8}|\d{12,14})$/.test(c) && gs1Check(c.slice(0, -1)) === +c.slice(-1);
  const isInt = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
  /* Ürün kuralları. others: diğer ürünler (tekrar kontrolü) */
  function validateProduct(p, others) {
    const e = [], w = []; others = others || [];
    if (!p.name) e.push('Ürün adı zorunlu.');
    if (!(p.l > 0 && p.l <= 1400 && p.w > 0 && p.w <= 260 && p.h > 0 && p.h <= 300)) e.push('Ölçüler geçersiz (boy ≤ 1400, en ≤ 260, yükseklik ≤ 300 cm).');
    if (!(p.kg > 0 && p.kg <= 30000)) e.push('Brüt ağırlık 0–30.000 kg arası olmalı.');
    if (p.netKg != null && !(p.netKg > 0 && p.netKg <= p.kg)) e.push('Net ağırlık sıfırdan büyük ve brüt ağırlıktan küçük olmalı.');
    if (p.sku && others.some(x => x.sku === p.sku)) e.push(`${p.sku} stok kodu başka bir üründe kayıtlı.`);
    if (p.gtin && !gtinOk(p.gtin)) e.push(`Ürün barkodu ${p.gtin} geçersiz (8, 12, 13 veya 14 hane; son hane GS1 kontrol hanesi).`);
    if (p.gtinCase && !gtinOk(p.gtinCase)) e.push(`Koli barkodu ${p.gtinCase} geçersiz.`);
    if (p.gtin && p.gtin === p.gtinCase) e.push('Koli barkodu ürün barkoduyla aynı olamaz.');
    if (p.gtin && others.some(x => x.gtin === p.gtin || x.gtinCase === p.gtin)) e.push(`${p.gtin} barkodu başka bir üründe kayıtlı.`);
    if (p.gtinCase && others.some(x => x.gtin === p.gtinCase || x.gtinCase === p.gtinCase)) e.push(`${p.gtinCase} barkodu başka bir üründe kayıtlı.`);
    for (const [k, l, a, b] of [['unitsPerCase', 'Koli içi adet', 1, 100000], ['casesPerLayer', 'Bir kattaki koli', 1, 200], ['layersPerPallet', 'Palet kat sayısı', 1, 50],
      ['maxLayers', 'Azami istif katı', 1, 10], ['shelfLifeDays', 'Toplam raf ömrü', 1, 36500], ['minShelfLifeOut', 'Sevkte asgari raf ömrü', 1, 36500]])
      if (p[k] != null && !isInt(p[k], a, b)) e.push(`${l} ${a}–${b} arası tam sayı olmalı.`);
    if (p.maxTopKg != null && !(p.maxTopKg >= 0 && p.maxTopKg <= 30000)) e.push('Üstüne binebilecek yük 0–30.000 kg arası olmalı.');
    if (p.stack && p.maxLayers === 1) w.push('Azami istif katı 1: ürün fiilen istiflenmez.');
    if (p.fragile && p.stack) w.push('Kırılgan ürün: planda en üst kata konur, üzerine yük gelmez.');
    if (p.tempMin != null || p.tempMax != null) {
      if (p.tempMin == null || p.tempMax == null) e.push('Sıcaklık aralığının iki ucunu da girin.');
      else if (p.tempMin > p.tempMax) e.push('En düşük sıcaklık en yüksekten büyük olamaz.');
      else if (p.tempMin < -40 || p.tempMax > 50) e.push('Sıcaklık −40 °C ile +50 °C arasında olmalı.');
    }
    const SC = { ORTAM: [15, 25], SERIN: [8, 15], SOGUK: [2, 8], DONUK: [-40, -18] }[p.storageClass];
    if (SC && p.tempMin != null && p.tempMax != null && (p.tempMin < SC[0] - 0.01 || p.tempMax > SC[1] + 0.01)) w.push(`Sıcaklık aralığı ${SEL.storageClass[p.storageClass]} sınıfının dışında.`);
    if (p.adr) {
      if (p.unNo && !/^\d{4}$/.test(p.unNo)) e.push('UN numarası 4 hane olmalı (ör. 1263).');
      if (!p.unNo) w.push('ADR\'li üründe UN numarası girilmedi (taşıma evrakında zorunludur).');
      if (!p.packingGroup && !/^(1|2\.\d|6\.2|7)$/.test(p.adr)) w.push('ADR\'li üründe ambalaj grubu seçilmedi.');
      if (p.food) w.push('Ürün hem gıda hem tehlikeli madde olarak işaretli.');
    }
    if (p.hsCode && !/^\d{6,12}$/.test(p.hsCode)) e.push('GTİP / HS kodu 6–12 hane olmalı.');
    if (p.origin && p.origin.length !== 2) e.push('Menşe ülke kodu 2 harf olmalı (ör. TR).');
    if (p.unitValue != null && p.unitValue < 0) e.push('Birim değer eksi olamaz.');
    if (p.unitValue && !p.currency) e.push('Birim değer girildi; para birimini seçin.');
    if (p.minShelfLifeOut && p.shelfLifeDays && p.minShelfLifeOut >= p.shelfLifeDays) e.push('Sevkte asgari raf ömrü toplam raf ömründen kısa olmalı.');
    if (p.rotation === 'FEFO' && !p.expiryControl) w.push('FEFO kuralı için son kullanma tarihi takibini açın.');
    if (p.expiryControl && p.rotation === 'LIFO') w.push('SKT takipli üründe LIFO çıkış, tarihi geçen stok riskini artırır.');
    if (p.casesPerLayer && p.layersPerPallet && p.unitsPerCase) { /* bilgi amaçlı: palet adedi = Ti × Hi × koli içi */ }
    return { errors: e, warnings: w };
  }
  // Paletteki toplam adet (Ti × Hi × koli içi)
  const palletQty = p => p.casesPerLayer && p.layersPerPallet ? p.casesPerLayer * p.layersPerPallet * (p.unitsPerCase || 1) : null;

  /* ---- Rota planlama ve yük alımı (V2) ----
     Mesafe: yol ağı verisi (OSRM, OpenStreetMap) önbellekte varsa gerçek yol km'si ve süresi (× kamyon katsayısı);
     yoksa kuş uçuşu (haversine) × yol katsayısı ve ortalama hız. Canlı trafik verisi kullanılmaz.
     Öncelik sırası: (1) kapasite ve alım→teslim sırası (ihlal varsa rota geçersiz), (2) acil / yüksek öncelikli
     siparişin kesin saatine ve penceresine yetişmek, (3) toplam yol. Teslim sırası yükleme planına (makePlan)
     aktarılır; ağırlık, istif, kırılganlık ve ADR kuralları makePlan'de yine önce gelir — acil sipariş bunları delmez. */
  const ROUTE_DEF = { speed: 45, roadFactor: 1.3, service: 20, returnDepot: true, truckFactor: 1.2 };
  const PRIO_W = { ACIL: 100, YUKSEK: 10, NORMAL: 1 };
  const hasLoc = o => !!o && Number.isFinite(o.lat) && Number.isFinite(o.lng);
  const hav = (a, b) => {
    const r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
    const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(x)));
  };
  // Yol ağı önbelleği: "enlem,boylam|enlem,boylam" → { km, min } (sunucu ve tarayıcı ayrı doldurur)
  const ROAD = new Map();
  const rk = p => (+p.lat).toFixed(5) + ',' + (+p.lng).toFixed(5);
  function roadPut(pts, km, min) {
    pts.forEach((a, i) => pts.forEach((b, j) => {
      if (i !== j && km[i] && km[i][j] != null && min[i] && min[i][j] != null) ROAD.set(rk(a) + '|' + rk(b), { km: km[i][j], min: min[i][j] });
    }));
  }
  // Önbellekte eksik çift olan noktalar (tekilleştirilmiş); hepsi varsa boş dizi
  function roadMissing(pts) {
    const u = [...new Map(pts.filter(hasLoc).map(p => [rk(p), { lat: +p.lat, lng: +p.lng }])).values()];
    return u.some((a, i) => u.some((b, j) => i !== j && !ROAD.has(rk(a) + '|' + rk(b)))) ? u : [];
  }
  function legOf(a, b, c) {
    const r = ROAD.get(rk(a) + '|' + rk(b));
    if (r) return { km: r.km, min: r.min * (c.truckFactor || 1), road: true };
    const km = hav(a, b) * c.roadFactor; return { km, min: km / c.speed * 60, road: false };
  }
  const hm = t => { const m = /(?:^|T)(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
  const hhmm = m => { if (m == null) return '—'; const r = Math.round(m); return String(Math.floor(r / 60) % 24).padStart(2, '0') + ':' + String(r % 60).padStart(2, '0') + (r >= 1440 ? ' (+1)' : ''); };
  // İstanbul saatiyle günün dakikası (sunucu UTC'de çalışsa da aynı sonuç)
  const trNow = () => hm(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const DRIVER_REQ = { gecikme: 'Gecikme / trafik', adres: 'Adres bulunamadı', musteri: 'Müşteri yok / teslim alınmadı', hasar: 'Hasar / eksik yük', sira: 'Sıra değişikliği isteği', arac: 'Araç arızası', diger: 'Diğer' };
  const PICKUP_STATUS = { BEKLIYOR: 'Araç bekliyor', ATANDI: 'Araca atandı', ALINDI: 'Alındı · araçta', TESLIM: 'Teslim edildi', TAMAMLANDI: 'Tamamlandı · evrak kontrolde', KAPANDI: 'Kapandı', IPTAL: 'İptal' };

  // Birim / alım yükü: kg, hacim (m³), taban alanı (m²)
  function unitLoads(s, products) {
    const P = id => products.find(p => p.id === id) || { l: 0, w: 0, h: 0, kg: 0 };
    const plan = s.plan || makePlan(s.units, products, s.vtype, s.orders), fl = new Map();
    const xs = new Map();
    (plan.stacks || []).forEach(st => st.codes.forEach(c => { fl.set(c, st.dl * st.dw / 1e4 / st.codes.length); if (st.x != null) xs.set(c, st.x + st.dl / 2); }));
    const m = new Map(), vt = VT[s.vtype];
    live(s).forEach(u => { const p = P(u.pid); m.set(u.code, { order: u.order, kg: p.kg, m3: p.l * p.w * p.h / 1e6, fl: fl.has(u.code) ? fl.get(u.code) : p.l * p.w / 1e4, x: xs.has(u.code) ? xs.get(u.code) : vt.L / 2 }); });
    return m;
  }
  function pickupLoad(p, vt) {
    const q = +p.qty || 0, layers = p.stack && p.h ? Math.max(1, Math.floor(vt.H / p.h)) : 1;
    const kg = q * (+p.kg || 0), fl = Math.ceil(q / layers) * p.l * p.w / 1e4;
    // alınan yük kapı tarafındaki boşluğa konur varsayılır
    const len = Math.min(vt.L, fl * 1e4 / vt.W);
    return { kg, m3: q * p.l * p.w * p.h / 1e6, fl, mom: kg * (vt.L - len / 2) };
  }
  function pickupStops(p, vt, cfg) {
    const ld = pickupLoad(p, vt), pr = p.priority || 'NORMAL';
    const a = { id: 'P:' + p.id, kind: 'P', ref: p.id, label: p.customer || p.no, lat: p.lat, lng: p.lng, prio: pr, ws: hm(p.readyAt), we: hm(p.until), at: null,
      service: p.serviceMin || cfg.service, dkg: ld.kg, dm3: ld.m3, dfl: ld.fl, dmom: ld.mom };
    const out = [a];
    if (p.dest === 'ADRES' && hasLoc({ lat: p.dlat, lng: p.dlng })) out.push({ id: 'X:' + p.id, kind: 'X', ref: p.id, label: p.destName || p.no, lat: p.dlat, lng: p.dlng, prio: pr,
      ws: null, we: hm(p.dUntil), at: null, service: p.serviceMin || cfg.service, dkg: -ld.kg, dm3: -ld.m3, dfl: -ld.fl, dmom: -ld.mom, after: a.id });
    return out;
  }
  // Aracın kalan durakları ve başlangıç yükü
  function shipStops(s, products, pickups, cfg) {
    const vt = VT[s.vtype], ul = unitLoads(s, products), info = s.info || {};
    const load = { kg: 0, m3: 0, fl: 0, mom: 0 }, stops = [], noLoc = [];
    for (const o of s.orders) {
      if (o.delivered) continue;
      const l = { kg: 0, m3: 0, fl: 0, mom: 0 };
      ul.forEach(x => { if (x.order === o.no) { l.kg += x.kg; l.m3 += x.m3; l.fl += x.fl; l.mom += x.kg * x.x; } });
      load.kg += l.kg; load.m3 += l.m3; load.fl += l.fl; load.mom += l.mom;
      if (!hasLoc(o)) { noLoc.push(o.no); continue; }
      stops.push({ id: 'O:' + o.no, kind: 'D', ref: o.no, label: o.shipToName || o.customer || o.no, lat: o.lat, lng: o.lng, prio: o.priority || info.priority || 'NORMAL',
        ws: hm(o.windowStart), we: hm(o.windowEnd), at: hm(o.exactTime), service: o.serviceMin || cfg.service, dkg: -l.kg, dm3: -l.m3, dfl: -l.fl, dmom: -l.mom });
    }
    for (const p of (pickups || []).filter(p => p.shipId === s.id)) {
      if (p.status === 'ATANDI') stops.push(...pickupStops(p, vt, cfg));
      else if (p.status === 'ALINDI') {
        const ld = pickupLoad(p, vt); load.kg += ld.kg; load.m3 += ld.m3; load.fl += ld.fl; load.mom += ld.mom;
        const x = pickupStops(p, vt, cfg)[1]; if (x) { delete x.after; stops.push(x); }
      }
    }
    return { stops, noLoc, load, cap: { kg: vt.max, m3: vt.L * vt.W * vt.H / 1e6, fl: vt.L * vt.W / 1e4 } };
  }
  function evalRoute(seq, ctx) {
    const c = ctx.cfg, legs = [], seen = new Set();
    let t = ctx.start, pos = ctx.from, km = 0, kg = ctx.load.kg, m3 = ctx.load.m3, fl = ctx.load.fl, mom = ctx.load.mom || 0, pen = 0, bad = 0, over = null, prec = null, axle = null, est = 0;
    for (const s of seq) {
      const lg = pos ? legOf(pos, s, c) : { km: 0, min: 0, road: true }, d = lg.km; km += d; t += lg.min; if (!lg.road) est++;
      const open = s.ws != null ? s.ws : s.at != null ? s.at - 15 : null, wait = open != null && t < open ? open - t : 0;
      t += wait;
      const arr = t, due = s.at != null ? s.at + 15 : s.we, late = due != null && arr > due ? arr - due : 0, w = PRIO_W[s.prio] || 1;
      pen += late * w * 3 + arr * w * 0.02 + wait * 0.05;
      if (s.after && !seen.has(s.after)) { bad++; prec = prec || s; }
      t += s.service; kg += s.dkg; m3 += s.dm3; fl += s.dfl; mom += s.dmom || 0;
      if (kg > ctx.cap.kg + 1e-6 || m3 > ctx.cap.m3 + 1e-6 || fl > ctx.cap.fl + 1e-6) { bad++; over = over || { s, kg, m3, fl }; }
      // teslimatla ağırlık merkezi kayar: kalan yük aks sınırını aşıyorsa rota geçersiz sayılır
      const ax = ctx.vtype ? axleLoads(ctx.vtype, kg, mom) : null;
      if (ax && ax.over.length && !(ctx.ax0 && ax.over.every(x => ctx.ax0.over.some(y => y.name === x.name && x.kg <= y.kg + 1)))) { bad++; axle = axle || { s, ax }; }
      seen.add(s.id);
      legs.push({ id: s.id, km: d, road: lg.road, arr, wait, late, due, dep: t, kg: Math.max(0, kg), m3: Math.max(0, m3), fl: Math.max(0, fl), ax: ax ? ax.peak : null });
      pos = s;
    }
    const bk = c.returnDepot && ctx.depot && pos && seq.length ? legOf(pos, ctx.depot, c) : { km: 0, min: 0, road: true }, back = bk.km;
    if (!bk.road) est++;
    return { legs, km: km + back, back, end: t + bk.min, cost: bad * 1e7 + km + back + pen, bad, over, prec, axle, road: est === 0 };
  }
  function optimize(stops, ctx) {
    const due = s => s.at != null ? s.at : s.we != null ? s.we : 3000;
    let seq = stops.slice().sort((a, b) => (PRIO_W[b.prio] || 1) - (PRIO_W[a.prio] || 1) || due(a) - due(b) || (ctx.from ? hav(ctx.from, a) - hav(ctx.from, b) : 0));
    seq.filter(x => x.after).forEach(x => { const i = seq.indexOf(x), j = seq.findIndex(y => y.id === x.after); if (j > i) { seq.splice(i, 1); seq.splice(j, 0, x); } });
    if (seq.length < 2) return seq;
    let best = evalRoute(seq, ctx), imp = true, it = 0;
    while (imp && it++ < 50) {
      imp = false;
      for (let i = 0; i < seq.length; i++) for (let j = 0; j < seq.length; j++) {
        if (i === j) continue;
        const t = seq.slice(), x = t.splice(i, 1)[0]; t.splice(j, 0, x);
        const r = evalRoute(t, ctx); if (r.cost < best.cost - 1e-6) { seq = t; best = r; imp = true; }
      }
      for (let i = 0; i < seq.length - 1; i++) for (let j = i + 2; j < seq.length; j++) {
        const t = seq.slice(0, i).concat(seq.slice(i, j + 1).reverse(), seq.slice(j + 1));
        const r = evalRoute(t, ctx); if (r.cost < best.cost - 1e-6) { seq = t; best = r; imp = true; }
      }
    }
    return seq;
  }
  // Yeni durağı mevcut sırayı bozmadan en ucuz yere ekler (sürücünün planı gereksiz yere değişmez)
  function insertBest(seq, x, ctx) {
    let best = null, bc = Infinity;
    for (let i = 0; i <= seq.length; i++) { const t = seq.slice(0, i).concat([x], seq.slice(i)), c = evalRoute(t, ctx).cost; if (c < bc) { bc = c; best = t; } }
    return best;
  }
  function routeFor(s, products, pickups, settings, opts) {
    opts = opts || {}; settings = settings || {};
    const cfg = Object.assign({}, ROUTE_DEF, settings.route), depot = hasLoc(settings.depot) ? settings.depot : null;
    const b = shipStops(s, products, pickups, cfg), info = s.info || {};
    const from = (s.status === 'YOLDA' && hasLoc(s.pos)) ? s.pos : depot;
    const start = opts.start != null ? opts.start : (s.status === 'YOLDA' || !hm(info.plannedDeparture) ? trNow() : Math.max(hm(info.plannedDeparture), 0));
    // yola çıkıştaki aks durumu (yükleme planından): zaten aşılmışsa her rota aynı aşımı taşır, sıra seçimini bozmaz
    const ax0 = axleLoads(s.vtype, b.load.kg, b.load.mom);
    const ctx = { depot, from, start, cap: b.cap, load: b.load, cfg, vtype: s.vtype, ax0 };
    const known = (s.route && s.route.seq) || [];
    let seq;
    if (opts.optimize || !known.length) seq = optimize(b.stops, ctx);
    else {
      seq = known.map(id => b.stops.find(x => x.id === id)).filter(Boolean);
      b.stops.filter(x => !known.includes(x.id)).forEach(x => { seq = insertBest(seq, x, ctx); });
    }
    (opts.extra || []).forEach(x => { seq = insertBest(seq, x, ctx); });
    const r = evalRoute(seq, ctx), warnings = [], PL = { ACIL: 'acil', YUKSEK: 'yüksek öncelikli' };
    if (!depot && !hasLoc(s.pos)) warnings.push('Depo konumu girilmedi; mesafe ilk duraktan itibaren hesaplanır (Dağıtım → Depo ve rota ayarları).');
    seq.forEach((x, i) => {
      const l = r.legs[i];
      if (l.late > 0.5) warnings.push(PL[x.prio]
        ? `${x.label}: ${PL[x.prio]} teslim saatine yetişilemiyor — tahmini varış ${hhmm(l.arr)}, son saat ${hhmm(l.due)} (${Math.round(l.late)} dk gecikme). Ayrı araç, müşteriyle yeni saat ya da sıranın elle değiştirilmesi gerekir; güvenlik ve kapasite kuralları gevşetilmez.`
        : `${x.label}: teslim penceresi dışında varış (${hhmm(l.arr)}, ${Math.round(l.late)} dk gecikme).`);
    });
    if (r.over) warnings.push(`${r.over.s.label} durağından sonra yük kapasiteyi aşıyor: ${fmt(r.over.kg)} / ${fmt(b.cap.kg)} kg, ${fmt(r.over.m3)} / ${fmt(b.cap.m3)} m³, taban ${fmt(r.over.fl)} / ${fmt(b.cap.fl)} m².`);
    if (r.prec) warnings.push(`${r.prec.label}: alınan yük, alım noktasından önce teslim edilemez.`);
    if (ax0 && (ax0.over.length || ax0.lightFront)) warnings.push(...axleWarn(ax0, 'Yola çıkışta '));
    if (r.axle) warnings.push(...axleWarn({ over: r.axle.ax.over, axles: r.axle.ax.axles, lightFront: false }, `${r.axle.s.label} durağından sonra `));
    if (b.noLoc.length) warnings.push(`Konumu girilmemiş sipariş rotaya alınamadı: ${b.noLoc.join(', ')}. Sipariş bilgilerine enlem / boylam ekleyin.`);
    return { seq, legs: r.legs, km: r.km, back: r.back, end: r.end, start, depot, from, bad: r.bad, warnings, noLoc: b.noLoc, cap: b.cap, load0: b.load, road: r.road, ax0 };
  }
  // Alım talebini bir araca eklemeyi dener: kapasite (her duraktan sonra), uyumluluk, acil teslimatlara etkisi
  function pickupFit(p, s, products, pickups, settings) {
    const cfg = Object.assign({}, ROUTE_DEF, settings && settings.route), vt = VT[s.vtype], info = s.info || {}, why = [], notes = [];
    const P = id => products.find(x => x.id === id) || {};
    const ps = live(s).map(u => P(u.pid));
    if (!hasLoc(p)) why.push('Alım noktasının konumu yok.');
    if (p.adr && !info.vehicleAdr) why.push('Araçta ADR uygunluk belgesi işaretli değil; tehlikeli madde alınamaz.');
    if (p.adr && ps.some(x => x.food)) why.push('Araçta gıda ürünü var; tehlikeli madde ile aynı araca alınmaz.');
    if (p.food && ps.some(x => x.adr)) why.push('Araçta tehlikeli madde var; gıda yükü aynı araca alınmaz.');
    if (p.cold && !info.tempControlled) why.push('Soğuk zincir yükü; araç sıcaklık kontrollü değil.');
    if (+p.h > vt.H || Math.min(+p.l, +p.w) > vt.W) why.push('Yükün ölçüsü araç kasasına sığmıyor.');
    // komple araç: araçta başka teslimat ya da alım olamaz; komple işi olan araca da başka yük alınmaz
    const others = (pickups || []).filter(x => x.id !== p.id && x.shipId === s.id && ['ATANDI', 'ALINDI'].includes(x.status));
    if (p.mode === 'KOMPLE' && (s.orders.some(o => !o.delivered) || others.length)) why.push('Komple araç işi: araçta başka teslimat ya da alım var.');
    if (p.mode !== 'KOMPLE' && others.some(x => x.mode === 'KOMPLE')) why.push('Araç komple bir işe ayrılmış; başka yük alınamaz.');
    if (why.length) return { ok: false, why, notes };
    const base = routeFor(s, products, (pickups || []).filter(x => x.id !== p.id), settings);
    const tmp = Object.assign({}, p, { shipId: s.id, status: 'ATANDI' });
    const withP = routeFor(s, products, (pickups || []).filter(x => x.id !== p.id).concat([tmp]), settings);
    if (withP.bad > base.bad) why.push(withP.warnings.find(w => /kapasiteyi aşıyor|alınan yük|durağından sonra tahmini/.test(w)) || 'Kapasite yetersiz.');
    const lateUrgent = r => r.seq.filter((x, i) => x.prio === 'ACIL' && r.legs[i].late > 0.5).map(x => x.id);
    const nb = lateUrgent(withP).filter(id => !lateUrgent(base).includes(id));
    if (nb.length) why.push('Araçtaki acil teslimatı geciktirir: ' + nb.map(id => withP.seq.find(x => x.id === id).label).join(', ') + '.');
    const i = withP.seq.findIndex(x => x.id === 'P:' + p.id), leg = withP.legs[i];
    if (leg && leg.late > 0.5) notes.push(`Alım saatine ${Math.round(leg.late)} dk geç kalınır.`);
    if (['SEVK', 'YOLDA'].includes(s.status)) notes.push('Araç mühürlü: alım noktasında mühür yetkili kişi tarafından açılır, yeni mühür takılır ve numarası kaydedilir.');
    if (info.customsDecl || info.transitDoc) notes.push('Gümrüklü / transit yük: mühür değişimi gümrük yetkilisi gözetiminde yapılmalı.');
    return { ok: !why.length, why, notes, addKm: withP.km - base.km, eta: leg ? leg.arr : null, stopNo: i + 1, route: withP };
  }
  function suggestPickup(p, shipments, products, pickups, settings) {
    return shipments.filter(s => s.status !== 'BOS').map(s => Object.assign({ s }, pickupFit(p, s, products, pickups, settings)))
      .sort((a, b) => (b.ok - a.ok) || ((a.addKm || 0) + (a.notes.length ? 3 : 0)) - ((b.addKm || 0) + (b.notes.length ? 3 : 0)));
  }

  const E = { AXLE, axleLoads, axleText, axleWarn, roadPut, roadMissing, roadKey: rk, roadGet: k => ROAD.get(k), roadSet: (k, km, min) => ROAD.set(k, { km, min }), VT, STATUS, DONE, isDone, ROUTE_DEF, PRIO_W, PICKUP_STATUS, DRIVER_REQ, hasLoc, hav, hm, hhmm, trNow, routeFor, pickupFit, suggestPickup, pickupLoad, PHOTO_STAGES, TOL, norm, fmt, pct, pendingPhoto, makePlan, gs1Check, isSSCC, scanKey, ssccText, live, openIssues, ISSUE,
    INFO_GROUPS, INFO_FIELDS, ORDER_GROUPS, ORDER_FIELDS, LINE_FIELDS, SEL, cleanInfo, cleanOrderInfo, cleanLineInfo, validateInfo, validateOrders, PRODUCT_GROUPS, PRODUCT_FIELDS, cleanProduct, validateProduct, gtinOk, palletQty, isoContainer, isTCKN, isVKN, isTRPlate };
  if (typeof module !== 'undefined' && module.exports) module.exports = E; else root.YE = E;
})(this);
