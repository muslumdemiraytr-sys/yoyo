#!/usr/bin/env python3
"""i18n/en_part*.json + i18n/en_manual.json → public/i18n-en.js (örnek/demo veriler hariç)."""
import json, glob
from pathlib import Path
R = Path(__file__).resolve().parent.parent
d = {}
for f in sorted(glob.glob(str(R / 'i18n' / 'en_part*.json'))): d.update(json.load(open(f, encoding='utf-8')))
d.update(json.load(open(R / 'i18n' / 'en_manual.json', encoding='utf-8')))
# Örnek veri (kişi, müşteri, ürün adları) sözlüğe girmez: kullanıcı verisi asla çevrilmemeli
DROP = {'Ahmet Yılmaz', 'Ali Forklift', 'Mehmet Kaya', 'Ofis Yöneticisi', 'Anadolu Yapı Market', 'Ege Market Dağıtım', 'Karadeniz Toptan',
        'Boya / Tiner Paleti', 'Cam Şişe Paleti', 'Deterjan Paleti', 'Elektronik Koli', 'Endüstriyel Palet (120×100)', 'Karton Koli Paleti',
        'Temizlik', 'Ambalaj', 'Boya', 'Örnek', 'Örnek Müşteri A.Ş.', 'Örnek Market Bornova Şube', 'Atatürk Cad. No:1',
        'Diğer Müşteri Ltd.', 'Diğer Müşteri Depo', 'Bornova', 'Kemalpaşa', 'İzmir'}
d = {k: v for k, v in d.items() if k not in DROP and v and v != k}
# Arayüz, metin başındaki simgeleri (✓ ⚠ …) SVG ikona çevirir; ikondan sonraki metin simgesiz anahtarla eşleşmeli
for k, v in list(d.items()):
    for g in ('✓', '⚠', '⏳', '📷', '📋', '🔒', '✕'):
        if k.startswith(g) and v.startswith(g):
            d.setdefault(k[len(g):].lstrip(), v[len(g):].lstrip())
out = R / 'public' / 'i18n-en.js'
out.write_text('/* YOYO İngilizce arayüz sözlüğü — tools/i18n_build.py üretir; elle düzenleme i18n/en_manual.json üzerinden. */\nwindow.YOYO_EN = '
               + json.dumps(d, ensure_ascii=False, indent=0, sort_keys=True) + ';\n', encoding='utf-8')
print(len(d), 'çeviri →', out)
