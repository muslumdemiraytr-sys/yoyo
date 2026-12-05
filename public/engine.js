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

  const E = { VT, STATUS, PHOTO_STAGES, TOL, norm, fmt, pct, pendingPhoto, makePlan, gs1Check, isSSCC, scanKey, ssccText, live, openIssues, ISSUE };
  if (typeof module !== 'undefined' && module.exports) module.exports = E; else root.YE = E;
})(this);
