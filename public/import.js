/* =========================================================
   YOYO – Excel / CSV içe aktarma (ofis)
   - .xlsx / .xls: SheetJS (yalnızca gerektiğinde yüklenir)
   - .csv / .txt : yerleşik okuyucu (; , sekme ayraçları; UTF-8 ve Windows-1254)
   - Başlıklar esnek eşleşir: "Stok Kodu", "ÜRÜN KODU", "stok_kodu" aynı sütundur.
   ========================================================= */
'use strict';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';

/* ---------- sütun tanımları ---------- */
const PRODUCT_COLS = {
  sku: ['stokkodu', 'urunkodu', 'malzemekodu', 'kod', 'sku', 'stokno', 'barkod'],
  name: ['urunadi', 'urun', 'ad', 'adi', 'malzemeadi', 'malzeme', 'aciklama', 'tanim', 'stokadi'],
  l: ['boy', 'boycm', 'uzunluk', 'uzunlukcm', 'l'],
  w: ['en', 'encm', 'genislik', 'genislikcm', 'w'],
  h: ['yukseklik', 'yukseklikcm', 'h'],
  kg: ['agirlik', 'agirlikkg', 'kg', 'brut', 'brutkg', 'brutagirlik'],
  stack: ['istif', 'istiflenebilir', 'istiflenir', 'ustusteistif'],
  fragile: ['kirilgan', 'hassas'],
  adr: ['adr', 'adrsinifi', 'tehlikelimadde'],
  gtin: ['gtin', 'ean', 'ean13', 'barkodno', 'urunbarkodu'],
  gtinCase: ['kolibarkodu', 'itf14', 'gtin14'],
  category: ['kategori', 'urungrubu', 'grup'],
  brand: ['marka'],
  supplier: ['tedarikci', 'uretici'],
  uom: ['birim', 'olcubirimi', 'stokbirimi'],
  unitsPerCase: ['koliiciadet', 'koliadedi', 'koliici'],
  casesPerLayer: ['katkoli', 'kattakikoli', 'ti'],
  layersPerPallet: ['paletkat', 'paletkatsayisi', 'hi'],
  unNo: ['un', 'unno', 'unnumarasi'],
  hsCode: ['gtip', 'hs', 'hskodu', 'gtipkodu'],
  origin: ['mense', 'menseulke', 'menseulkekodu'],
  shelfLifeDays: ['rafomru', 'toplamrafomru'],
  tempMin: ['minsicaklik', 'endusuksicaklik'],
  tempMax: ['maxsicaklik', 'enyuksekscaklik', 'enyukseksicaklik']
};
const ORDER_COLS = {
  no: ['siparisno', 'siparis', 'sipno', 'siparisnumarasi', 'belgeno', 'orderno'],
  customer: ['musteri', 'musteriadi', 'cari', 'cariadi', 'cariunvan', 'alici', 'unvan'],
  sku: PRODUCT_COLS.sku,
  name: PRODUCT_COLS.name,
  qty: ['adet', 'miktar', 'qty', 'paletadedi', 'palet', 'kap', 'kapadedi'],
  sscc: ['sscc', 'ssccno', 'ssccnumarasi', 'paletno', 'paletnumarasi', 'paletbarkodu', 'nakliyekabino'],
  // sipariş bilgileri (YE.ORDER_FIELDS anahtarlarıyla)
  orderType: ['siparisturu', 'siparistipi', 'ordertype'],
  po: ['po', 'pono', 'musteripo', 'musterisiparisno', 'musterisiparis', 'musterireferansi', 'musterirefno', 'purchaseorder'],
  salesOrder: ['satissiparisno', 'erpsiparisno', 'erpsatissiparisno', 'salesorder'],
  customerCode: ['carikod', 'carikodu', 'musterikodu', 'musterino', 'customercode'],
  waybill: ['irsaliye', 'irsaliyeno', 'eirsaliye', 'eirsaliyeno', 'sevkirsaliyesi', 'sevkirsaliyesino'],
  invoiceNo: ['fatura', 'faturano', 'invoiceno'],
  priority: ['oncelik', 'priority'],
  shipToName: ['teslimnoktasi', 'aliciunvani', 'teslimalici', 'teslimnoktasiunvani', 'shiptoname', 'magaza', 'subeadi'],
  shipToCode: ['teslimnoktasikodu', 'subekodu', 'magazakodu', 'gln', 'shiptocode'],
  address: ['adres', 'teslimatadresi', 'teslimadresi', 'sevkadresi', 'shipto'],
  district: ['ilce', 'district'],
  city: ['il', 'sehir', 'city'],
  postcode: ['postakodu', 'pk', 'postcode', 'zip'],
  country: ['ulke', 'ulkekodu', 'country'],
  contactName: ['ilgilikisi', 'teslimalacakkisi', 'yetkili', 'contact'],
  contactPhone: ['ilgilitelefon', 'teslimalacakkisitelefonu', 'yetkilitelefon', 'telefon', 'tel'],
  stopSeq: ['teslimsirasi', 'duraksirasi', 'durak', 'durakno', 'stop'],
  requestedShipDate: ['istenensevktarihi', 'sevktarihi', 'yuklemetarihi', 'requestedshipdate'],
  deliveryDate: ['teslimtarihi', 'teslimattarihi', 'istenenteslimtarihi', 'termin', 'termintarihi'],
  windowStart: ['teslimpenceresibaslangici', 'pencerebaslangic', 'teslimsaatibaslangic', 'saatbaslangic'],
  windowEnd: ['teslimpenceresibitisi', 'pencerebitis', 'teslimsaatibitis', 'saatbitis'],
  deliveryAppt: ['randevugerekli', 'bosaltmarandevusu', 'teslimrandevusu'],
  palletType: ['palettipi', 'pallettype'],
  maxPalletHeight: ['azamipaletyuksekligi', 'maxpaletyuksekligi', 'paletyuksekligi'],
  shelfLifeMin: ['asgarirafomru', 'asgarikalanrafomru', 'kalanrafomru', 'minrafomru'],
  customerLabel: ['musterietiketi', 'etiket'],
  mixedPallet: ['karisikpalet'],
  partialAllowed: ['kismisevk', 'eksiksevk'],
  goodsValue: ['malbedeli', 'tutar', 'goodsvalue'],
  codAmount: ['kapidatahsilat', 'tahsilat', 'cod'],
  currency: ['parabirimi', 'doviz', 'currency'],
  incoterm: ['incoterm', 'incoterms', 'teslimsekli'],
  orderNote: ['siparisnotu', 'not', 'notlar'],
  deliveryNote: ['teslimatnotu', 'teslimnotu'],
  // satır bilgileri (YE.LINE_FIELDS)
  lot: ['lot', 'lotno', 'parti', 'partino', 'batch'],
  expiry: ['skt', 'sonkullanmatarihi', 'sonkullanma', 'expiry', 'tett'],
  customerSku: ['musteriurunkodu', 'musteristokkodu'],
  lineNote: ['satirnotu']
};
// Excel saat (gün kesri), Date veya "9:00" → "09:00"
function isoTime(v) {
  if (v instanceof Date && !isNaN(v)) return v.toTimeString().slice(0, 5);
  if (typeof v === 'number' && v >= 0 && v < 1) { const m = Math.round(v * 1440); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
  const s = cellStr(v), m = /^(\d{1,2})[:.](\d{2})$/.exec(s);
  return m && +m[1] < 24 ? m[1].padStart(2, '0') + ':' + m[2] : s ? null : '';
}
// Seçenekli alan: kod ("FTL") veya ad ("Satış") yazılabilir
function selVal(k, v) {
  const h = hkey(v); if (!h) return '';
  if (k === 'currency' && ['tl', 'try', 'ytl'].includes(h)) return 'TRY';
  const e = Object.entries(YE.SEL[k]).find(([c, n]) => hkey(c) === h || hkey(n) === h || hkey(n).startsWith(h) || (window.I18N && (hkey(I18N.en(n)) === h || hkey(I18N.en(n)).startsWith(h))));
  return e ? e[0] : null;
}
// Hücreyi alan türüne çevirir; okunamazsa null
function fieldVal(f, v) {
  if (f.t === 'bool') return cellStr(v) ? bool(v, false) : '';
  if (f.t === 'date') return isoDate(v);
  if (f.t === 'time') return isoTime(v);
  if (f.t === 'sel') return selVal(f.k, v);
  if (f.t === 'num') { if (!cellStr(v)) return ''; const n = num(v); return Number.isFinite(n) ? n : null; }
  return cellStr(v);
}
// Excel tarih seri no, Date nesnesi, gg.aa.yyyy veya yyyy-aa-gg → yyyy-aa-gg
function isoDate(v) {
  if (v instanceof Date && !isNaN(v)) return v.toLocaleDateString('sv-SE');
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const s = cellStr(v); let m;
  if ((m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s ? null : '';
}


/* ---------- dil (TR/EN) ---------- */
// Arayüz İngilizceyken şablon/Excel başlıkları, sayfa adları ve sabit değerler İngilizce yazılır
const XT = s => window.I18N ? I18N.t(s) : s;
// Şablon satırları: başlık ve açıklama satırları ile Evet/Hayır, Satış gibi sabit değerler çevrilir; örnek kodlar/sayılar olduğu gibi kalır
const XFIX = new Set(['Evet', 'Hayır', 'Satış', 'Ortam']);
const xtRows = rows => rows.map((r, i) => r.map(v => typeof v === 'string' && (i === 0 || String(r[0]).startsWith('#') || XFIX.has(v)) ? XT(v) : v));
const PT_HEAD = ['Stok Kodu', 'Ürün Adı', 'Boy (cm)', 'En (cm)', 'Yükseklik (cm)', 'Ağırlık (kg)', 'İstiflenebilir', 'Azami İstif Katı', 'Kırılgan', 'ADR Sınıfı', 'UN No', 'Barkod No', 'Kategori', 'Marka', 'Koli İçi Adet', 'Kattaki Koli', 'Palet Kat Sayısı', 'Saklama Sınıfı', 'Min Sıcaklık', 'Max Sıcaklık', 'Lot / parti takibi zorunlu', 'Son kullanma tarihi takibi', 'Raf Ömrü', 'GTİP', 'Menşe'];
const OT_HEAD = ['Sipariş No', 'Müşteri', 'Stok Kodu', 'Ürün Adı', 'Adet', 'SSCC', 'Lot', 'SKT', 'Sipariş Türü', 'Müşteri PO', 'İrsaliye No', 'Teslim Noktası', 'Teslimat Adresi', 'İlçe', 'İl', 'Posta Kodu', 'Teslim Sırası', 'İstenen Sevk Tarihi', 'Teslim Tarihi', 'Pencere Başlangıç', 'Pencere Bitiş', 'Palet Tipi', 'Sipariş Notu'];

/* ---------- yardımcılar ---------- */
const hkey = s => String(s ?? '').toLocaleLowerCase('tr-TR')
  .replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
// Excel'e aktarılan ürün sayfasının başlıkları da geri okunabilsin: her alanın etiketi takma ad olur
YE.PRODUCT_FIELDS.forEach(f => { const a = PRODUCT_COLS[f.k] = PRODUCT_COLS[f.k] || []; for (const k of [hkey(f.l), hkey(f.l.replace(/ \(.*\)$/, '')).replace(/\*$/, '')]) if (k && !a.includes(k)) a.push(k); });
// İngilizce başlıklar da okunur (dil seçiminden bağımsız): alan etiketlerinin ve şablon başlıklarının İngilizcesi takma ad olur
(function addEnAliases() {
  if (!window.I18N) return;
  const add = (cols, k, label) => { const a = cols[k] = cols[k] || []; for (const t of [I18N.en(label), I18N.en(label).replace(/ \(.*\)$/, '')]) { const h = hkey(t).replace(/\*$/, ''); if (h && !a.includes(h)) a.push(h); } };
  YE.PRODUCT_FIELDS.forEach(f => add(PRODUCT_COLS, f.k, f.l));
  [...YE.ORDER_FIELDS, ...YE.LINE_FIELDS].forEach(f => { if (ORDER_COLS[f.k]) add(ORDER_COLS, f.k, f.l); });
  for (const [cols, head] of [[PRODUCT_COLS, PT_HEAD], [ORDER_COLS, OT_HEAD]]) head.forEach(h => {
    const k = Object.keys(cols).find(c => cols[c].includes(hkey(h))); if (k) add(cols, k, h);
  });
  const base = { sku: ['sku', 'itemcode', 'productcode', 'articleno'], name: ['productname', 'description', 'itemname', 'product'], l: ['length', 'lengthcm'], w: ['width', 'widthcm'], h: ['height', 'heightcm'], kg: ['weight', 'weightkg', 'grossweight', 'grossweightkg'], qty: ['quantity', 'qty', 'units'], no: ['orderno', 'ordernumber', 'order'], customer: ['customer', 'customername'] };
  for (const cols of [PRODUCT_COLS, ORDER_COLS]) for (const [k, al] of Object.entries(base)) if (cols[k]) al.forEach(a => { if (!cols[k].includes(a)) cols[k].push(a); });
})();
function num(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').trim().replace(/\s/g, '');
  if (!s) return NaN;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  return +s;
}
const bool = (v, def) => { const k = hkey(v); if (!k) return def; return ['evet', 'e', 'var', 'x', '1', 'true', 'yes', 'y'].includes(k); };
const cellStr = v => String(v ?? '').trim();

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Excel okuyucu yüklenemedi. İnternet bağlantısını kontrol edin veya dosyayı CSV olarak kaydedin.')); document.head.appendChild(s); });
}
function decodeText(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
  catch (e) { return new TextDecoder('windows-1254').decode(buf); } // Türkçe Excel'in CSV kodlaması
}
function parseCSV(text) {
  const first = text.split(/\r?\n/).find(l => l.trim()) || '';
  const d = [';', '\t', ','].map(c => [c, first.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === d) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
async function readTable(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error('Dosya 10 MB\'tan büyük.');
  const buf = await file.arrayBuffer();
  if (/\.(xlsx|xlsm|xls|ods)$/i.test(file.name)) {
    if (!window.XLSX) await loadScript(XLSX_URL);
    const wb = XLSX.read(buf, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  }
  return parseCSV(decodeText(buf));
}
// İlk 10 satırda en çok tanınan başlığı içeren satırı başlık kabul eder
function findHeader(rows, spec) {
  let best = { idx: -1, map: {}, hits: 0 };
  rows.slice(0, 10).forEach((r, idx) => {
    const map = {}; let hits = 0;
    r.forEach((c, ci) => { const k = hkey(c); for (const [f, al] of Object.entries(spec)) if (map[f] == null && al.includes(k)) { map[f] = ci; hits++; break; } });
    if (hits > best.hits) best = { idx, map, hits };
  });
  return best;
}
function pickFile(cb) {
  const i = document.createElement('input'); i.type = 'file'; i.accept = '.xlsx,.xls,.xlsm,.ods,.csv,.txt';
  i.onchange = () => i.files[0] && cb(i.files[0]); i.click();
}
function downloadCSV(name, rows) {
  const text = '﻿' + rows.map(r => r.map(v => /[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(';')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const errBox = list => `<div class="flash err" style="max-height:220px;overflow:auto">${list.map(esc).join('<br>')}</div>`;

/* ---------- şablonlar ---------- */
function templateProducts() {
  downloadCSV(XT('yoyo-urun-sablonu.csv'), xtRows([
    PT_HEAD,
    ['DTJ-001', 'Deterjan Paleti', 120, 80, 140, 650, 'Evet', 2, 'Hayır', '', '', '8691234567890', 'Temizlik', 'Örnek', 12, 8, 5, 'Ortam', '', '', 'Evet', 'Hayır', '', '340220900000', 'TR'],
    ['CAM-010', 'Cam Şişe Paleti', 120, 80, 120, '420,5', 'Hayır', '', 'Evet', '', '', '', 'Ambalaj', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['BOY-3', 'Boya / Tiner Paleti', 120, 80, 110, 520, 'Hayır', '', 'Hayır', '3', '1263', '', 'Boya', '', '', '', '', '', '', '', 'Evet', 'Evet', 730, '320890910000', 'TR'],
    ['# Zorunlu: Ürün Adı, ölçüler, Ağırlık. Diğer sütunlar isteğe bağlıdır; Excel\'e aktar ile indirilen Ürünler sayfası da doğrudan geri yüklenebilir.']
  ]));
}
function templateOrders() {
  const p = st.products.slice(0, 2);
  downloadCSV(XT('yoyo-siparis-sablonu.csv'), xtRows([
    OT_HEAD,
    ['SIP-2001', 'Örnek Müşteri A.Ş.', p[0] ? p[0].sku || '' : '', p[0] ? p[0].name : 'Ürün adı', 4, '', 'L2611-04', '30.06.2027', 'Satış', 'PO-7781', '', 'Örnek Market Bornova Şube', 'Atatürk Cad. No:1', 'Bornova', 'İzmir', '35040', 2, '14.12.2026', '15.12.2026', '08:00', '12:00', 'EUR', 'Rampa 3\'e yanaşılacak'],
    ['SIP-2001', 'Örnek Müşteri A.Ş.', p[1] ? p[1].sku || '' : '', p[1] ? p[1].name : 'Ürün adı', 2, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['SIP-2002', 'Diğer Müşteri Ltd.', p[0] ? p[0].sku || '' : '', p[0] ? p[0].name : 'Ürün adı', 6, '', '', '', 'Satış', '', '', 'Diğer Müşteri Depo', '', 'Kemalpaşa', 'İzmir', '35730', 1, '', '16.12.2026', '', '', '', ''],
    ['# Lot ve SKT satıra aittir. Diğer sipariş sütunları isteğe bağlıdır; siparişin ilk satırına yazmanız yeterli. Teslim sırası çok duraklı araçta yükleme sırasını belirler (son durak en içe).'],
    ['# SSCC sütunu isteğe bağlıdır: depo sisteminiz palet etiketi bastıysa her paleti ayrı satıra yazın (Adet 1) ve 18 haneli SSCC numarasını girin.']
  ]));
}

/* ---------- ürün içe aktarma ---------- */
function importProductsUI() {
  pickFile(async file => {
    let rows;
    try { rows = await readTable(file); } catch (e) { return toast(e.message); }
    const h = findHeader(rows, PRODUCT_COLS);
    // yeni ürün için ad, ölçüler ve ağırlık gerekir; yalnızca stok koduyla güncellemede diğer sütunlar isteğe bağlıdır
    const missing = h.map.sku == null && h.map.name == null ? ['name'] : h.map.sku == null ? ['l', 'w', 'h', 'kg'].filter(f => h.map[f] == null) : [];
    if (h.idx < 0 || missing.length) return openModal(`<div class="card-h"><h2>Ürün dosyası okunamadı</h2><button class="btn" onclick="closeModal()">Kapat</button></div>
      ${errBox([`Bulunamayan sütunlar: ${missing.map(f => ({ name: 'Stok Kodu veya Ürün Adı', l: 'Boy', w: 'En', h: 'Yükseklik', kg: 'Ağırlık' }[f])).join(', ')}.`, 'İlk satırda sütun başlıkları olmalı. Şablonu indirip ona göre doldurabilirsiniz.'])}
      <button class="btn" onclick="templateProducts()">Şablonu indir</button>`);
    const g = (r, f) => h.map[f] == null ? '' : r[h.map[f]];
    // yalnızca dosyada bulunan sütunlar gönderilir; güncellemede diğer alanlar korunur
    const bad = [];
    const data = rows.slice(h.idx + 1).map((r, i) => ({ r, row: h.idx + i + 2 })).filter(x => x.r.some(c => cellStr(c)) && !cellStr(x.r[0]).startsWith('#'))
      .map(({ r, row }) => { const d = { row };
        for (const f of YE.PRODUCT_FIELDS) { if (h.map[f.k] == null) continue;
          const v = f.t === 'bool' ? (cellStr(g(r, f.k)) ? bool(g(r, f.k), false) : (f.k === 'stack' ? true : false)) : fieldVal(f, g(r, f.k));
          if (v === null) { bad.push(`Satır ${row}: ${f.l} okunamadı (${cellStr(g(r, f.k))}).`); d[f.k] = ''; } else d[f.k] = v; }
        return d; });
    if (!data.length) return toast('Dosyada ürün satırı yok.');
    if (bad.length) return openModal(`<div class="card-h"><h2>Ürün dosyasında hatalı hücreler</h2><button class="btn" onclick="closeModal()">Kapat</button></div>${errBox(bad.slice(0, 50))}`);
    const known = new Set(st.products.map(p => p.sku).filter(Boolean)), names = new Set(st.products.map(p => p.name.toLocaleUpperCase('tr-TR')));
    const upd = data.filter(d => d.sku ? known.has(String(d.sku).toUpperCase()) : names.has(String(d.name || '').toLocaleUpperCase('tr-TR'))).length;
    ui.tmp.importProducts = data;
    openModal(`<div class="card-h"><h2>Ürün içe aktarma</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
      <p class="muted" style="margin-top:0"><b>${esc(file.name)}</b> · ${data.length} ürün · ${data.length - upd} yeni, ${upd} güncellenecek · ${Object.keys(h.map).length} sütun tanındı. Dosyada olmayan alanlar mevcut ürünlerde korunur.</p>
      <div class="tbl" style="max-height:340px;overflow:auto"><table><thead><tr><th>Satır</th><th>Stok kodu</th><th>Ürün</th><th>Ölçü (cm)</th><th>Ağırlık</th><th>Özellik</th></tr></thead><tbody>
      ${data.slice(0, 200).map(d => `<tr><td>${d.row}</td><td>${esc(d.sku) || '<span class="muted">—</span>'}</td><td>${esc(d.name)}</td><td>${[d.l, d.w, d.h].map(v => v == null || v === '' ? '<span class="muted">·</span>' : fmt(v)).join('×')}</td><td>${d.kg == null || d.kg === '' ? '<span class="muted">·</span>' : fmt(d.kg) + ' kg'}</td><td>${tags(d) || '<span class="muted">—</span>'}</td></tr>`).join('')}
      </tbody></table></div>${data.length > 200 ? `<p class="muted">… ve ${data.length - 200} satır daha</p>` : ''}
      <div id="impErr"></div>
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn primary" onclick="sendProducts(this)">${data.length} ürünü içe aktar</button></div>`);
  });
}
async function sendProducts(btn) {
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/products/import', { rows: ui.tmp.importProducts });
    if (r.errors) { $('#impErr').innerHTML = errBox((r.errorCount > r.errors.length ? [`${r.errorCount} hatalı satır var; ilk ${r.errors.length} tanesi:`] : []).concat(r.errors, ['Hiçbir ürün aktarılmadı. Dosyayı düzeltip tekrar deneyin.'])); btn.disabled = false; return; }
    ui.tmp.importProducts = null; closeModal(); toast(`${r.created} ürün eklendi, ${r.updated} ürün güncellendi.`); await refresh();
  } catch (e) { btn.disabled = false; }
}

/* ---------- sipariş içe aktarma (yeni araç formuna) ---------- */
function importOrdersUI() {
  pickFile(async file => {
    let rows;
    try { rows = await readTable(file); } catch (e) { return toast(e.message); }
    const h = findHeader(rows, ORDER_COLS);
    const missing = [];
    if (h.map.no == null) missing.push('Sipariş No');
    if (h.map.sku == null && h.map.name == null) missing.push('Stok Kodu veya Ürün Adı');
    if (h.map.qty == null && h.map.sscc == null) missing.push('Adet');
    if (h.idx < 0 || missing.length) return openModal(`<div class="card-h"><h2>Sipariş dosyası okunamadı</h2><button class="btn" onclick="closeModal()">Kapat</button></div>
      ${errBox([`Bulunamayan sütunlar: ${missing.join(', ')}.`, 'İlk satırda sütun başlıkları olmalı. Şablonu indirip ona göre doldurabilirsiniz.'])}
      <button class="btn" onclick="templateOrders()">Şablonu indir</button>`);
    const g = (r, f) => h.map[f] == null ? '' : r[h.map[f]];
    const bySku = new Map(st.products.filter(p => p.sku).map(p => [p.sku.toUpperCase(), p]));
    const byName = new Map(st.products.map(p => [p.name.toLocaleUpperCase('tr-TR').replace(/\s+/g, ' '), p]));
    const used = new Set(st.shipments.flatMap(s => s.orders.map(o => o.no)));
    const usedS = new Set(st.shipments.flatMap(s => s.units.map(u => u.sscc)).filter(Boolean)), seenS = new Set();
    const errors = [], orders = new Map();
    rows.slice(h.idx + 1).forEach((r, i) => {
      if (!r.some(c => cellStr(c)) || cellStr(r[0]).startsWith('#')) return; // boş ve açıklama (#) satırları atlanır
      const line = `Satır ${h.idx + i + 2}`, no = norm(cellStr(g(r, 'no'))), sku = cellStr(g(r, 'sku')).toUpperCase(), name = cellStr(g(r, 'name'));
      const rawS = cellStr(g(r, 'sscc')), sscc = rawS ? YE.scanKey(rawS) : '';
      const qty = sscc && !cellStr(g(r, 'qty')) ? 1 : num(g(r, 'qty'));
      if (!no) return errors.push(`${line}: sipariş numarası boş.`);
      const p = (sku && bySku.get(sku)) || (name && byName.get(name.toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ')));
      if (!p) return errors.push(`${line}: ürün bulunamadı (${sku || name || 'boş'}). Önce ürün kartını ekleyin.`);
      if (!(Number.isInteger(qty) && qty >= 1 && qty <= 500)) return errors.push(`${line}: adet 1–500 arasında tam sayı olmalı.`);
      if (rawS) {
        if (!isSSCC(sscc)) return errors.push(`${line}: ${rawS} geçerli bir SSCC değil (18 hane, kontrol hanesi tutmalı).`);
        if (qty !== 1) return errors.push(`${line}: SSCC'li satırda adet 1 olmalı (her palet ayrı satır).`);
        if (seenS.has(sscc)) return errors.push(`${line}: ${sscc} dosyada tekrar ediyor.`);
        if (usedS.has(sscc)) return errors.push(`${line}: ${sscc} başka bir araçta kayıtlı.`);
        seenS.add(sscc);
      }
      const oi = {}, li = {}, bad = [];
      for (const [fs, into] of [[YE.ORDER_FIELDS, oi], [YE.LINE_FIELDS, li]]) for (const f of fs) {
        if (h.map[f.k] == null) continue;
        const v = fieldVal(f, g(r, f.k));
        if (v === null) bad.push(`${f.l} okunamadı (${cellStr(g(r, f.k))})`); else if (v !== '' && v !== false) into[f.k] = v;
      }
      if (bad.length) return errors.push(`${line}: ${bad.join('; ')}.`);
      if (!orders.has(no)) orders.set(no, { no, customer: cellStr(g(r, 'customer')), lines: [] });
      const o = orders.get(no);
      for (const [k, v] of Object.entries(oi)) if (o[k] == null) o[k] = v; // siparişin ilk dolu satırı geçerli
      // aynı ürün, aynı lot ve SKT ise satırlar birleşir
      const lk = l => YE.LINE_FIELDS.map(f => l[f.k] || '').join('|');
      const ex = o.lines.find(l => l.pid === p.id && !!l.ssccs === !!sscc && lk(l) === lk(li));
      if (ex) { ex.qty += qty; if (sscc) ex.ssccs.push(sscc); } else o.lines.push(Object.assign(sscc ? { pid: p.id, qty, ssccs: [sscc] } : { pid: p.id, qty }, li));
      if (!o.customer) o.customer = cellStr(g(r, 'customer'));
    });
    const list = [...orders.values()];
    const chk = YE.validateOrders(cleanOrdersC(list), { today: todayTR(), products: st.products });
    errors.push(...chk.errors);
    list.filter(o => used.has(o.no)).forEach(o => errors.push(`${o.no} başka bir araca zaten atanmış.`));
    const units = list.reduce((a, o) => a + o.lines.reduce((b, l) => b + l.qty, 0), 0);
    const kg = list.reduce((a, o) => a + o.lines.reduce((b, l) => b + l.qty * prod(l.pid).kg, 0), 0);
    ui.tmp.importOrders = list;
    openModal(`<div class="card-h"><h2>Sipariş içe aktarma</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
      <p class="muted" style="margin-top:0"><b>${esc(file.name)}</b> · ${list.length} sipariş · ${units} birim · ${fmt(kg)} kg</p>
      ${errors.length ? errBox(errors.slice(0, 50).concat(errors.length > 50 ? [`… ve ${errors.length - 50} hata daha`] : [])) : ''}
      <div class="tbl" style="max-height:320px;overflow:auto"><table><thead><tr><th>Sipariş</th><th>Müşteri</th><th>Ürünler</th></tr></thead><tbody>
      ${list.map(o => `<tr><td><b>${esc(o.no)}</b></td><td>${esc(o.customer) || '<span class="muted">—</span>'}</td><td>${o.lines.map(l => `${esc(lineText(l))}${l.ssccs ? ` <span class="tag t-st">${l.ssccs.length} SSCC</span>` : ''}`).join('<br>')}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="row" style="justify-content:flex-end;margin-top:12px">
      ${errors.length ? '<span class="muted">Hataları düzeltip dosyayı yeniden yükleyin.</span>' : `<button class="btn primary" onclick="applyOrders()">${list.length} siparişi forma aktar</button>`}</div>`);
  });
}
function applyOrders() {
  const list = ui.tmp.importOrders; if (!list || !list.length) return;
  ui.draft.orders = list; ui.tmp.importOrders = null; ui.preview = null; ui.draftErr = null;
  closeModal(); render(); toast(`${list.length} sipariş forma aktarıldı. Plaka, yüklemeci ve mühürü girip aracı atayın.`);
}

/* =================== Excel dışa aktarma ===================
   Ofisin gördüğü tüm sevkiyatları çok sayfalı bir .xlsx dosyasına yazar.
   Tarihler gerçek Excel tarih hücresidir (yerel saat), sayılar sayı olarak yazılır. */
const XD = t => t ? { d: t } : '';                  // tarih işaretçisi
const xPct = v => v == null ? '' : Math.round(v * 1000) / 10; // 0,123 → 12,3
const xYesNo = v => XT(v ? 'Evet' : 'Hayır');
// Alan değerini Excel hücresine çevirir (tarih gerçek tarih hücresi olur)
const xVal = (f, v) => v == null ? '' : f.t === 'bool' ? xYesNo(v) : f.t === 'sel' ? XT(YE.SEL[f.k][v] || v) : f.t === 'dt' ? XD(new Date(v).getTime()) : f.t === 'date' ? XD(new Date(v + 'T00:00').getTime()) : v;
function xSheet(rows, widths) {
  rows[0] = rows[0].map(XT);
  const ws = XLSX.utils.aoa_to_sheet(rows.map(r => r.map(v => v && typeof v === 'object' && 'd' in v ? '' : v)));
  // Tarih hücreleri: yerel saate göre Excel seri numarası + biçim
  rows.forEach((r, i) => r.forEach((v, j) => {
    if (!(v && typeof v === 'object' && 'd' in v)) return;
    const dt = new Date(v.d), ref = XLSX.utils.encode_cell({ r: i, c: j });
    ws[ref] = { t: 'n', v: (v.d - dt.getTimezoneOffset() * 60000) / 86400000 + 25569, z: 'dd.mm.yyyy hh:mm:ss' };
  }));
  ws['!cols'] = rows[0].map((h, j) => ({ wch: widths && widths[j] || Math.min(48, Math.max(String(h).length + 2, ...rows.slice(1, 200).map(r => r[j] && typeof r[j] === 'object' ? 19 : String(r[j] ?? '').length + 1))) }));
  if (rows.length > 1) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: rows[0].length - 1 } }) };
  return ws;
}
async function exportExcel() {
  try {
    if (!window.XLSX) { toast('Excel hazırlanıyor…'); await loadScript(XLSX_URL); }
  } catch (e) { toast(e.message.replace('okuyucu', 'yazıcısı')); return; }
  const O = location.origin, all = st.shipments, P = id => st.products.find(p => p.id === id) || {};
  const issueRows = [], photoRows = [], logRows = [], unitRows = [];
  const ship = [['Rapor no', 'Plaka', 'Araç tipi', 'Yüklemeci', 'Siparişler', 'Müşteriler', 'Durum', 'Birim', 'Çıkarılan birim', 'Yük (kg)', 'Dara (kg)', 'Beklenen brüt (kg)', 'Kantar (kg)', 'Sapma (%)', 'Kantar notu', 'Planlanan mühür', 'Takılan mühür', 'Mühür uyumu', 'Taban doluluğu (%)', 'Hacim doluluğu (%)', 'Atama', 'Doğrulama tamam', 'Yükleme başladı', 'Yükleme bitti', 'Tartım', 'Sevk', 'Yükleme süresi (dk)', 'Toplam süre (dk)', 'Engellenen hata', 'Açık sorun', 'Fotoğraf', ...YE.INFO_FIELDS.map(f => f.l)]];
  const orderRows = [], lineRows = [];
  for (const s of all) {
    const L = live(s), T = s.times || {}, cust = o => (s.orders.find(x => x.no === o) || {}).customer || '';
    const pos = new Map(((s.plan && s.plan.seq) || []).map(q => [q.code, q]));
    const photos = [...s.photos.map(p => [p.name, p]), ...(s.weigh ? [['Kantar', s.weigh]] : []), ...(s.sealCheck ? [['Mühür ' + s.sealCheck.no, s.sealCheck]] : []),
      ...(s.photosVoid || []).map(p => ['GEÇERSİZ · ' + p.name, p])];
    s.units.forEach(u => [].concat(u.issueClosed || [], u.issue ? [Object.assign({ open: true }, u.issue)] : []).forEach(i => {
      issueRows.push([s.id, s.plate, u.code, ISSUE[i.type] || i.type, i.note || '', i.who || '', XD(i.t), i.open ? 'Karar bekliyor' : i.decision === 'remove' ? 'Araçtan çıkarıldı' : i.decision === 'ok' ? 'Giderildi, devam' : (i.decision || ''), i.by || '', XD(i.at), i.dnote || '']);
      if (i.url) photos.push([`Sorun · ${u.code} · ${ISSUE[i.type] || ''}`, i]);
    }));
    photos.forEach(([name, p]) => photoRows.push([s.id, s.plate, name, XD(p.t), p.who || '', p.sha256 || '', p.url ? O + p.url : '']));
    s.log.forEach(l => logRows.push([s.id, s.plate, XD(l.t), l.who, { ok: 'Bilgi', warn: 'Uyarı', err: 'Hata' }[l.type] || l.type || '', l.msg]));
    s.units.forEach(u => { const p = P(u.pid), q = pos.get(u.code);
      unitRows.push([s.id, s.plate, u.order, cust(u.order), u.code, u.sscc || '', p.sku || '', p.name || '', p.kg ?? '', q ? q.row : '', q ? q.side : '', q ? q.layer : '',
        XD(u.scanned), XD(u.loaded), u.removed ? XT('Çıkarıldı') : u.issue ? XT('Sorun:') + ' ' + XT(ISSUE[u.issue.type] || '') : u.loaded ? XT('Yüklendi') : u.scanned ? XT('Doğrulandı') : XT('Bekliyor'), u.removed ? u.removed.reason : '']); });
    const kg = L.reduce((a, u) => a + (P(u.pid).kg || 0), 0);
    ship.push([s.id, s.plate, VT[s.vtype] ? XT(VT[s.vtype].name) : s.vtype, s.loader, s.orders.map(o => o.no).join(', '), [...new Set(s.orders.map(o => o.customer))].join(', '),
      XT(STATUS[s.status]) || s.status, L.length, s.units.length - L.length, kg, s.tare, s.tare + kg,
      s.weigh ? s.weigh.kg : '', s.weigh ? Math.round(s.weigh.diff * 1000) / 10 : '', s.weigh ? s.weigh.note || '' : '',
      s.seal || '', s.sealCheck ? s.sealCheck.no : '', s.sealCheck ? (s.sealCheck.no === s.seal ? XT('Uygun') : XT('FARKLI')) : '',
      s.plan ? xPct(s.plan.stats.floor) : '', s.plan ? xPct(s.plan.stats.volume) : '',
      XD(T.created), XD(T.prepDone), XD(T.loadStart), XD(T.loadDone), XD(T.weighed), XD(T.sealed),
      mins(T.loadStart, T.loadDone) ?? '', mins(T.created, T.sealed) ?? '', s.errors || 0, openIssues(s).length, photos.length,
      ...YE.INFO_FIELDS.map(f => { const v = (s.info || {})[f.k]; if (v == null) return '';
        return xVal(f, v); })]);
    s.orders.forEach(o => { const us = s.units.filter(u => u.order === o.no);
      orderRows.push([s.id, s.plate, o.no, o.customer, ...YE.ORDER_FIELDS.map(f => xVal(f, o[f.k])),
        o.lines.map(l => `${l.qty} × ${P(l.pid).name || '?'}`).join('; '), us.filter(u => !u.removed).length, us.filter(u => u.removed).length]);
      o.lines.forEach(l => lineRows.push([s.id, s.plate, o.no, P(l.pid).sku || '', P(l.pid).name || '?', l.qty, ...YE.LINE_FIELDS.map(f => xVal(f, l[f.k]))])); });
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, xSheet(ship), XT('Sevkiyatlar'));
  XLSX.utils.book_append_sheet(wb, xSheet([['Rapor no', 'Plaka', 'Sipariş', 'Müşteri', ...YE.ORDER_FIELDS.map(f => f.l), 'İçerik', 'Birim', 'Çıkarılan'], ...orderRows]), XT('Siparişler'));
  XLSX.utils.book_append_sheet(wb, xSheet([['Rapor no', 'Plaka', 'Sipariş', 'Stok kodu', 'Ürün', 'Adet', ...YE.LINE_FIELDS.map(f => f.l)], ...lineRows]), XT('Sipariş satırları'));
  XLSX.utils.book_append_sheet(wb, xSheet([['Rapor no', 'Plaka', 'Sipariş', 'Müşteri', 'Birim kodu', 'SSCC', 'Stok kodu', 'Ürün', 'Ağırlık (kg)', 'Sıra', 'Konum', 'Kat', 'Okutma', 'Yükleme', 'Durum', 'Çıkarılma nedeni'], ...unitRows]), XT('Birimler'));
  XLSX.utils.book_append_sheet(wb, xSheet([['Rapor no', 'Plaka', 'Birim', 'Sorun', 'Not', 'Bildiren', 'Bildirim zamanı', 'Karar', 'Karar veren', 'Karar zamanı', 'Karar notu'], ...issueRows]), XT('Sorunlar'));
  XLSX.utils.book_append_sheet(wb, xSheet([['Rapor no', 'Plaka', 'Fotoğraf', 'Zaman', 'Çeken', 'SHA-256', 'Adres'], ...photoRows], [16, 12, 34, 19, 18, 66, 60]), XT('Fotoğraflar'));
  XLSX.utils.book_append_sheet(wb, xSheet([['Rapor no', 'Plaka', 'Zaman', 'Kişi', 'Tür', 'Olay'], ...logRows], [16, 12, 19, 18, 8, 90]), XT('Olaylar'));
  XLSX.utils.book_append_sheet(wb, xSheet([YE.PRODUCT_FIELDS.map(f => f.l), ...st.products.map(p => YE.PRODUCT_FIELDS.map(f => f.t === 'bool' ? xYesNo(p[f.k]) : xVal(f, p[f.k])))]), XT('Ürünler'));
  const d = new Date(), pad = n => String(n).padStart(2, '0');
  XLSX.writeFile(wb, `${XT('yoyo-sevkiyatlar')}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.xlsx`, { compression: true });
  toast(`Excel hazır: ${all.length} sevkiyat, ${unitRows.length} birim.`);
}
