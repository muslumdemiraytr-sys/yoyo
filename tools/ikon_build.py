#!/usr/bin/env python3
"""YOYO ikon seti — tek kaynak.

Kullanım:  python3 tools/ikon_build.py
Yazar:     public/img/ikonlar/sprite.svg, public/img/ikonlar/<ad>.svg, public/img/onizleme.html

Çizim kuralları (tüm set için ortak): 24×24 ızgara, 2 px kontur, yuvarlak uç ve köşe,
dolgu yok, renk currentColor; canlı alan 2–22 px. Yeni ikon eklerken aynı kurallara uyun.
"""
from pathlib import Path
import html

ROOT = Path(__file__).resolve().parent.parent
DIR = ROOT / 'public' / 'img' / 'ikonlar'
ILL = ROOT / 'public' / 'img' / 'illustrasyonlar'

# ad: (başlık, [çizim öğeleri])
ICONS = {
    # --- alan ikonları ---
    'kamyon': ('Kamyon', [
        '<path d="M5 18H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v12"/>',
        '<path d="M13 9h4l4 4.5V17a1 1 0 0 1-1 1h-1"/>',
        '<path d="M9 18h6"/>',
        '<circle cx="7" cy="18" r="2"/>',
        '<circle cx="17" cy="18" r="2"/>']),
    'barkod-okut': ('Barkod okut', [
        '<path d="M3 7.5V5a2 2 0 0 1 2-2h2.5M16.5 3H19a2 2 0 0 1 2 2v2.5M21 16.5V19a2 2 0 0 1-2 2h-2.5M7.5 21H5a2 2 0 0 1-2-2v-2.5"/>',
        '<path d="M7.5 8v8M10.5 8v8M13.5 8v8M16.5 8v8"/>']),
    'palet': ('Palet', [  # koli paletin üst tablasına oturur
        '<path d="M5 15V5a1.5 1.5 0 0 1 1.5-1.5h11A1.5 1.5 0 0 1 19 5v10"/>',
        '<path d="M10 3.5V8h4V3.5"/>',
        '<path d="M2.5 15h19M2.5 20.5h19M4.5 15v5.5M12 15v5.5M19.5 15v5.5"/>']),
    'forklift': ('Forklift', [
        '<path d="M3 16v-4.5a1 1 0 0 1 1-1h8.5V16"/>',
        '<path d="M5 10.5V4h4.5l3 6.5"/>',
        '<path d="M17 3v17h4.5"/>',
        '<path d="M12.5 13h4.5"/>',
        '<circle cx="5.5" cy="18.5" r="2"/>',
        '<circle cx="12.5" cy="18.5" r="2"/>']),
    'kamera-kanit': ('Fotoğraf kanıtı', [
        '<path d="M3 9a2 2 0 0 1 2-2h2l1.5-2.5h7L17 7h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
        '<circle cx="12" cy="13.5" r="4"/>',
        '<path d="m10.4 13.6 1.1 1.1 2.1-2.2"/>']),
    'kantar': ('Kantar', [  # ağırlık bloğu + tutamak
        '<circle cx="12" cy="5.5" r="2.5"/>',
        '<path d="M7.2 9h9.6a1.5 1.5 0 0 1 1.45 1.1l2.6 9A1.5 1.5 0 0 1 19.4 21H4.6a1.5 1.5 0 0 1-1.45-1.9l2.6-9A1.5 1.5 0 0 1 7.2 9z"/>',
        '<path d="M10 15h4"/>']),
    'muhur': ('Mühür', [  # onay mührü (rozet) + tik
        '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76z"/>',
        '<path d="m9 12 2 2 4-4"/>']),
    'plan-ustten': ('Yükleme planı (üstten)', [  # dorse üstten: tekerlekler, yerleşmiş paletler, boş alan
        '<rect x="2" y="6" width="14.5" height="12" rx="1.5"/>',
        '<path d="M16.5 8.5h3.2l2.3 2v3l-2.3 2h-3.2"/>',
        '<path d="M3.5 3.5h3M10 3.5h3M3.5 20.5h3M10 20.5h3"/>',
        '<path d="M7 6v12M11.5 6v6M2 12h9.5"/>']),
    'sorun-uyari': ('Sorun bildirimi', [
        '<path d="M10.3 4.2 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/>',
        '<path d="M12 9.5v4"/>',
        '<path d="M12 17h.01"/>']),
    'excel-ice-aktar': ('Excel/CSV içe aktar', [
        '<path d="M12 2.5V9M9 6.5 12 9.5l3-3"/>',
        '<path d="M8 11H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-3"/>',
        '<path d="M3 16h18M9.5 16v5M14.5 16v5"/>']),
    'rapor-pdf': ('PDF teslim raporu', [
        '<path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/>',
        '<path d="M14 2.5V8h5.5"/>',
        '<path d="M8.5 12.5h7M8.5 16.5h4.5"/>']),
    'sevk-tamam': ('Sevk tamam', [
        '<circle cx="14" cy="12" r="7.5"/>',
        '<path d="m10.8 12.2 2.2 2.2 4.2-4.4"/>',
        '<path d="M2 8.5h2.5M2 12h1.5M2 15.5h2.5"/>']),
    # --- kavram ikonları ---
    'kvkk': ('Kişisel veri gizliliği (KVKK)', [
        '<path d="M12 21.5s7.5-3.2 7.5-9.5V5.5L12 2.5l-7.5 3V12c0 6.3 7.5 9.5 7.5 9.5z"/>',
        '<rect x="9" y="11" width="6" height="5" rx="1"/>',
        '<path d="M10.25 11V9.75a1.75 1.75 0 0 1 3.5 0V11"/>']),
    'dogru-yuk': ('Doğru yük', [
        '<path d="M12 21.5s7.5-3.2 7.5-9.5V5.5L12 2.5l-7.5 3V12c0 6.3 7.5 9.5 7.5 9.5z"/>',
        '<path d="m8.8 12 2.2 2.2 4.2-4.4"/>']),
    'cevrimdisi': ('Çevrimdışı', [
        '<path d="M12 19.5h.01"/>',
        '<path d="M8.5 15.9a5 5 0 0 1 7 0"/>',
        '<path d="M5 12.4a10 10 0 0 1 5.2-2.7"/>',
        '<path d="M19 12.4a10 10 0 0 0-2-1.5"/>',
        '<path d="M2 8.3a15 15 0 0 1 4.2-2.6"/>',
        '<path d="M22 8.3a15 15 0 0 0-11.3-3.8"/>',
        '<path d="m2.5 2.5 19 19"/>']),
    'talimat': ('Talimat', [
        '<rect x="8" y="2.5" width="8" height="4" rx="1"/>',
        '<path d="M16 4.5h2a2 2 0 0 1 2 2V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2h2"/>',
        '<path d="M8.5 11.5h7M8.5 15.5h7M8.5 19h4"/>']),
    'bekliyor': ('Bekliyor', [
        '<circle cx="12" cy="12" r="9.5"/>',
        '<path d="M12 7v5l3.5 2"/>']),
    'roller': ('Roller', [
        '<circle cx="9" cy="8" r="3.5"/>',
        '<path d="M2.5 20.5v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1"/>',
        '<path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/>',
        '<path d="M21.5 20.5v-1a5 5 0 0 0-3.3-4.7"/>']),
    'doldurma': ('Doluluk', [
        '<path d="M12 2.5 21.5 7 12 11.5 2.5 7z"/>',
        '<path d="m2.5 12 9.5 4.5 9.5-4.5"/>',
        '<path d="m2.5 17 9.5 4.5 9.5-4.5"/>']),
    'kayit': ('Olay kaydı', [
        '<path d="M3 12a9 9 0 1 0 2.7-6.4L3 8.3"/>',
        '<path d="M3 3.5v4.8h4.8"/>',
        '<path d="M12 7.5V12l3.2 1.8"/>']),
    'kilit': ('Kilitli', [
        '<rect x="4" y="10.5" width="16" height="11" rx="2"/>',
        '<path d="M7.5 10.5V7a4.5 4.5 0 0 1 9 0v3.5"/>',
        '<path d="M12 15v2.5"/>']),
    'kamera': ('Fotoğraf', [
        '<path d="M3 9a2 2 0 0 1 2-2h2l1.5-2.5h7L17 7h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
        '<circle cx="12" cy="13.5" r="3.5"/>']),
    'tema': ('Tema', [
        '<circle cx="12" cy="12" r="9.5"/>',
        '<path d="M12 2.5a9.5 9.5 0 0 1 0 19z" fill="currentColor"/>']),
    'grafik': ('Rapor grafiği', [
        '<path d="M3 3v16a2 2 0 0 0 2 2h16"/>',
        '<path d="M8 17v-4M12.5 17V8M17 17v-6.5"/>']),
    # --- dağıtım (V2) ---
    'rota': ('Rota', [  # iki durak arasında kıvrımlı yol
        '<circle cx="6" cy="19" r="2.5"/>',
        '<path d="M8.5 19H16a3.5 3.5 0 0 0 0-7H8a3.5 3.5 0 0 1 0-7h7.5"/>',
        '<path d="M18 2.5 20.5 5 18 7.5"/>']),
    'konum': ('Konum', [
        '<path d="M20 10c0 5-8 12-8 12s-8-7-8-12a8 8 0 0 1 16 0z"/>',
        '<circle cx="12" cy="10" r="3"/>']),
    'alim': ('Yük alımı', [  # kutu + yukarı ok: araca alınan yük
        '<path d="M3.5 11.5v8a1.5 1.5 0 0 0 1.5 1.5h14a1.5 1.5 0 0 0 1.5-1.5v-8"/>',
        '<path d="M2.5 11.5h19"/>',
        '<path d="M12 8V2.5M9 5.5l3-3 3 3"/>']),
    'yazici': ('Etiket yazıcısı', [
        '<path d="M6 9V3h12v6"/>',
        '<rect x="2.5" y="9" width="19" height="8" rx="1.5"/>',
        '<path d="M6 14h12v7H6z"/>',
        '<path d="M17.5 12h.01"/>']),
    'sofor': ('Şoför', [  # direksiyon
        '<circle cx="12" cy="12" r="9.5"/>',
        '<circle cx="12" cy="12" r="2.5"/>',
        '<path d="M2.7 10.5 9.6 12M21.3 10.5 14.4 12M12 14.5v7"/>']),
    # --- arayüz imleri (mesaj önekleri) ---
    'tamam': ('Tamam', ['<path d="M20 6 9 17l-5-5"/>']),
    'uyari': ('Uyarı', [
        '<circle cx="12" cy="12" r="9.5"/>',
        '<path d="M12 7.5v5"/>',
        '<path d="M12 16.5h.01"/>']),
    'kapat': ('Kapat', ['<path d="M18 6 6 18M6 6l12 12"/>']),
    'ileri': ('İleri', ['<path d="m9 18 6-6-6-6"/>']),
    'arti': ('Ekle', ['<path d="M12 5v14M5 12h14"/>']),
    'menu': ('Diğer işlemler', ['<circle cx="5" cy="12" r="1"/>', '<circle cx="12" cy="12" r="1"/>', '<circle cx="19" cy="12" r="1"/>']),
    'indir': ('İndir', ['<path d="M12 4v11"/>', '<path d="m7 10 5 5 5-5"/>', '<path d="M4 19.5h16"/>']),
}

ATT = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'


def sprite():
    out = ['<svg xmlns="http://www.w3.org/2000/svg" style="display:none">',
           '  <!-- tools/ikon_build.py ile üretilir; elle düzenlemeyin. Kullanım: <svg class="yi"><use href="#yi-kamyon"/></svg> -->']
    for n, (t, els) in ICONS.items():
        out.append(f'  <symbol id="yi-{n}" {ATT}>')
        out.append(f'    <title>{html.escape(t)}</title>')
        out += ['    ' + e for e in els]
        out.append('  </symbol>')
    out.append('</svg>\n')
    return '\n'.join(out)


def single(n, t, els):
    return '\n'.join([f'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" {ATT} role="img" aria-labelledby="yi-{n}-t">',
                      f'  <title id="yi-{n}-t">{html.escape(t)}</title>'] + ['  ' + e for e in els] + ['</svg>\n'])


def preview():
    def icons(cls, title):
        figs = ''.join(f'<figure><div class="ic"><svg width="24" height="24"><use href="ikonlar/sprite.svg#yi-{n}"/></svg>'
                       f'<svg width="48" height="48"><use href="ikonlar/sprite.svg#yi-{n}"/></svg></div><figcaption>{n}</figcaption></figure>'
                       for n in ICONS)
        return f'<section class="{cls}"><h2>{title}</h2><div class="grid">{figs}</div></section>'

    ills = sorted(ILL.glob('*.svg'))

    def illus(cls, title):
        figs = ''.join(f'<figure>{p.read_text(encoding="utf-8")}<figcaption>{p.stem}</figcaption></figure>' for p in ills)
        return f'<section class="{cls} ill"><h2>{title}</h2><div class="grid">{figs}</div></section>'

    return '\n'.join([
        '<!DOCTYPE html>', '<html lang="tr"><head><meta charset="utf-8"><title>YOYO görsel seti — önizleme</title>',
        '<meta name="viewport" content="width=device-width,initial-scale=1">', '<style>',
        ' body{margin:0;font:14px/1.4 system-ui,-apple-system,sans-serif;background:#f7f6f2;color:#14103f}',
        ' h1{font-size:20px;margin:24px} h2{font-size:15px;margin:0 0 12px}', ' section{padding:20px 24px}',
        ' .light{background:#ffffff;color:#14103f} .dark{background:#14103f;color:#e8e6f5}',
        ' .grid{display:flex;flex-wrap:wrap;gap:12px}',
        ' figure{margin:0;text-align:center} figcaption{font-size:12px;opacity:.75;margin-top:6px}',
        ' .ic{display:flex;align-items:center;gap:14px;justify-content:center;width:120px;height:72px;border:1px solid rgba(127,127,160,.25);border-radius:10px}',
        ' .acc .ic svg{color:#1b6f73} .dark.acc .ic svg{color:#85ced1} .coral .ic svg{color:#bd4428}',
        ' .ill svg{display:block}', '</style></head><body>',
        '<h1>YOYO — ikon seti ve boş durum illüstrasyonları</h1>',
        icons('light', 'İkonlar — 24 px ve 48 px, açık tema'),
        icons('dark', 'İkonlar — koyu tema'),
        icons('light acc', 'İkonlar — vurgu rengi (#1b6f73)'),
        icons('dark acc', 'İkonlar — koyu tema vurgu (#85ced1)'),
        icons('light coral', 'İkonlar — mercan (#bd4428)'),
        illus('light', 'İllüstrasyonlar — açık (#ffffff / #14103f)'),
        illus('dark', 'İllüstrasyonlar — koyu (#14103f / #e8e6f5)'),
        '<section class="light"><h2>Kullanım</h2>',
        '<pre>&lt;svg class="yi" width="24" height="24" aria-hidden="true"&gt;&lt;use href="img/ikonlar/sprite.svg#yi-kamyon"/&gt;&lt;/svg&gt;',
        "İllüstrasyonlarda currentColor için SVG'yi satır içi (inline) kullanın; &lt;img&gt; ile çizgiler siyah görünür.",
        'İkonlar tools/ikon_build.py ile üretilir.</pre></section>', '</body></html>\n'])


(DIR / 'sprite.svg').write_text(sprite(), encoding='utf-8')
for n, (t, els) in ICONS.items():
    (DIR / f'{n}.svg').write_text(single(n, t, els), encoding='utf-8')
(ROOT / 'public' / 'img' / 'onizleme.html').write_text(preview(), encoding='utf-8')
print(len(ICONS), 'ikon →', DIR)
