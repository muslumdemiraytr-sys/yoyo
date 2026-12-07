#!/usr/bin/env python3
"""YOYO arayüz metinlerini çıkarır (Türkçe → çeviri anahtarları).

Kullanım:  python3 tools/i18n_extract.py            → i18n/strings.json yazar
           python3 tools/i18n_extract.py --missing  → public/i18n-en.js'de karşılığı olmayanları listeler

Kaynaklar: public/app.js, import.js, engine.js, index.html ve server.js.
- Düz metin ('...' / "...") ve şablon (`...${x}...`) dizgileri taranır.
- Şablondaki ${...} ifadeleri metin değeri üretiyorsa {0}, {1}… yer tutucusuna dönüşür;
  HTML üretiyorsa (ic(), .map(), '<' içeren dallar) metni orada böler — çalışma anında
  tarayıcıda ayrı metin düğümleri oluşacağı için.
- HTML etiketleri metni böler; placeholder / title / aria-label / alt değerleri ayrıca alınır.
Anahtarlar tarayıcıdaki gibi boşlukları tekleştirilmiş, kırpılmış metindir.
"""
import json, re, sys, html
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = ['public/app.js', 'public/dagitim.js', 'public/import.js', 'public/engine.js', 'public/faz3.js', 'server.js', 'integrations.js']
TR = re.compile(r'[çğıöşüÇĞİÖŞÜ]')
WORD = re.compile(r'[A-Za-zçğıöşüÇĞİÖŞÜ]{2,}')
HTML_FUNCS = ('ic(', 'ill(', 'badge(', 'tags(', 'bar(', 'stepper(', 'planSVG(', 'planSummary(', 'flashHTML(', 'issueBanner(',
              'issuePanel(', 'officeTools(', 'photoTile', 'photoPicker(', 'photoPrompt(', 'scanForm(', 'kvList(', 'infoSections(',
              'orderDetails(', 'orderChecks(', 'orderField(', 'fieldInfo(', 'infoInput(', 'offlineBanner(', 'pageHead(', 'gs1Card(',
              'productRows(', 'errBox(', 'prioTag(', 'routeTable(', 'pickupRow', 'nextStop(', 'loadCard(', 'dispatchPanel(', 'routeSettingsCard(', 'labelCard(', 'win(', 'row(', 'loaderFlow(', 'lab', 'groups', 'ls', 'opts', 'body', 'main', 'th(', 'td(')
TEXT_FUNCS = ('esc(', 'fmt(', 'pct(', 'fdt(', 'norm(', 'mins(', 'String(', 'Math.', 'Number(', 'ssccText(', 'xPct(')


def lex(src):
    """JS kaynağından dizgileri çıkarır: ('str', metin) veya ('tpl', [parçalar]) — parça: ('t', metin) | ('e', ifade, alt_dizgiler)."""
    out, i, n, prev = [], 0, len(src), ''

    def read_tpl(i):
        parts, buf = [], ''
        i += 1
        while i < n:
            c = src[i]
            if c == '\\':
                buf += src[i:i + 2]; i += 2; continue
            if c == '`':
                if buf: parts.append(('t', buf))
                return parts, i + 1
            if c == '$' and i + 1 < n and src[i + 1] == '{':
                if buf: parts.append(('t', buf)); buf = ''
                j, depth = i + 2, 1
                start = j
                sub = []
                while j < n and depth:
                    cj = src[j]
                    if cj in '\'"':
                        k = j + 1
                        while k < n and src[k] != cj:
                            k += 2 if src[k] == '\\' else 1
                        sub.append(('str', src[j + 1:k])); j = k + 1; continue
                    if cj == '`':
                        p, j = read_tpl(j); sub.append(('tpl', p)); continue
                    if cj == '/' and src[j + 1] not in '/*':
                        b = src[start:j].rstrip()
                        if not b or b[-1] in '(,=:[!&|?{;+-*%<>~^' or re.search(r'\breturn$', b):
                            k, cls = j + 1, False
                            while k < n and src[k] != '\n':
                                if src[k] == '\\': k += 2; continue
                                if src[k] == '[': cls = True
                                elif src[k] == ']': cls = False
                                elif src[k] == '/' and not cls: break
                                k += 1
                            j = k + 1; continue
                    if cj == '{': depth += 1
                    elif cj == '}': depth -= 1
                    j += 1
                parts.append(('e', src[start:j - 1], sub))
                i = j; continue
            buf += c; i += 1
        return parts, i

    while i < n:
        c = src[i]
        if src.startswith('//', i):
            i = src.find('\n', i); i = n if i < 0 else i; continue
        if src.startswith('/*', i):
            i = src.find('*/', i + 2); i = n if i < 0 else i + 2; continue
        if c in '\'"':
            k = i + 1
            while k < n and src[k] != c and src[k] != '\n':
                k += 2 if src[k] == '\\' else 1
            out.append(('str', src[i + 1:k])); i = k + 1; prev = 'x'; continue
        if c == '`':
            p, i = read_tpl(i); out.append(('tpl', p)); prev = 'x'; continue
        if c == '/' and prev in '(,=:[!&|?{};+-*%<>~^' :
            # düzenli ifade
            k, cls = i + 1, False
            while k < n:
                ck = src[k]
                if ck == '\\': k += 2; continue
                if ck == '[': cls = True
                elif ck == ']': cls = False
                elif ck == '/' and not cls: break
                elif ck == '\n': break
                k += 1
            i = k + 1; prev = 'x'; continue
        if not c.isspace():
            prev = c if not (c.isalnum() or c in '_$.)]') else 'x'
            # 'return /re/' durumu
            if src.startswith('return', i) and not src[i + 6:i + 7].isalnum() and not (i and (src[i-1].isalnum() or src[i-1] in '_$.')):
                prev = '('; i += 6; continue
        i += 1
    return out


def unescape_js(s):
    s = s.replace("\\'", "'").replace('\\"', '"').replace('\\`', '`').replace('\\n', '\n').replace('\\\\', '\\')
    return re.sub(r'\\u([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), s)


def is_html_expr(expr, sub):
    e = expr.strip()
    if '.map(' in e or '.join(' in e and '<' in e: return True
    if any(e.startswith(f) for f in HTML_FUNCS): return True
    for kind, v in sub:
        if kind == 'str' and '<' in v: return True
        if kind == 'tpl' and any(p[0] == 't' and '<' in p[1] for p in v): return True
    return False


EXTRA = set(['ADET', 'ARKA', 'ATANDI', 'Acil', 'Ad', 'Adet', 'Adres', 'Aktif', 'Ambalaj', 'Atama', 'Atanan', 'BOYA', 'Barkod', 'Bekliyor', 'Bildiren', 'Bilgi', 'Birim', 'Birimler', 'Boy', 'Boya', 'CANLI', 'Dara', 'Detay', 'Durum', 'Eklendi', 'En', 'Etiket', 'Evet', 'FARKLI', 'FRIGO', 'GIDA', 'Gerekli', 'Gizli', 'HAZIR', 'Hata', 'IHRACAT', 'KAPI', 'KAT', 'KIRILGAN', 'KONT', 'Kantar', 'Kapat', 'Karar', 'Kat', 'Kategori', 'Kaydet', 'Kilogram', 'Koli', 'Konteyner', 'Konum', 'Litre', 'Marka', 'Metre', 'NEM', 'NORMAL', 'Normal', 'Not', 'Notlar', 'Numune', 'Ofis', 'Okut', 'Okutma', 'Olay', 'Olaylar', 'Orta', 'Ortam', 'Palet', 'Pasif', 'Personel', 'Plaka', 'Raporlar', 'Referanslar', 'Rol', 'SEVK', 'Sahada', 'Sapma', 'Sevk', 'Sevkiyatlar', 'Sistem', 'Sol', 'Sorun', 'Sorunlar', 'TARTILDI', 'TASLAK', 'Taban', 'Tamam', 'Tamamlanan', 'Temizlik', 'Uygun', 'Veri', 'YUKLENDI', 'YUKLENIYOR', 'Zaman'])
EXTRA |= {w + ':' for w in EXTRA}
ATTR = re.compile(r'\b(?:placeholder|title|aria-label|alt|label)="([^"]*)"')
keys = {}


def add(text, where):
    t = html.unescape(text)
    t = re.sub(r'\s+', ' ', t).strip()
    bare = re.sub(r'\{\d+\}', '', t)
    if bare in EXTRA or re.sub(r' ?\(.*\)$', '', bare) in EXTRA: keys.setdefault(t, where); return
    if not WORD.search(bare): return
    if not TR.search(bare) and not re.search(r'[a-zA-Z]{2,} [a-zA-Z]{2,}', bare): return
    if re.fullmatch(r'[A-Za-z0-9_.\-/#:%]+', bare): return  # kod / sınıf adı
    if re.search(r'^(function|const|let|return)\b|=>|\bdocument\.|\bwindow\.', bare): return
    if re.search(r'[{};]\s*$', bare) and ':' in bare and re.search(r'[a-z-]+\s*:\s*[^ ]', bare) and not TR.search(bare): return  # CSS
    keys.setdefault(t, where)


def emit_chunks(flat, ph, where):
    """flat: \x00N\x00 yer tutuculu metin. HTML etiketlerine ve HTML ifadelerine göre böler."""
    for m in ATTR.finditer(flat):
        emit_text(m.group(1), ph, where)
    for chunk in re.split(r'<[^>]*>', flat):
        emit_text(chunk, ph, where)


def emit_text(chunk, ph, where):
    pieces = re.split(r'(\x00\d+\x00)', chunk)
    cur, idx = '', 0
    for p in pieces:
        m = re.fullmatch(r'\x00(\d+)\x00', p)
        if m:
            k = int(m.group(1))
            if ph[k] == 'H':
                finish(cur, where); cur, idx = '', 0
            else:
                cur += '{%d}' % idx; idx += 1
        else:
            cur += p
    finish(cur, where)


def finish(t, where):
    # baştaki/sondaki yalnız yer tutucular ve noktalama korunur; metnin kendisi yoksa atlanır
    if t.strip(): add(t, where)


def walk(tok, where):
    kind, v = tok
    if kind == 'str':
        s = unescape_js(v)
        if '<' in s: emit_chunks(s, [], where)
        else: add(s, where)
        return
    flat, ph = '', []
    for p in v:
        if p[0] == 't':
            flat += unescape_js(p[1])
        else:
            expr, sub = p[1], p[2]
            ph.append('H' if is_html_expr(expr, sub) else 'T')
            flat += '\x00%d\x00' % (len(ph) - 1)
            for s in sub: walk(s, where)
    emit_chunks(flat, ph, where)


for f in FILES:
    for tok in lex((ROOT / f).read_text(encoding='utf-8')):
        walk(tok, f)

# index.html: script dışı metin + gömülü script
ih = (ROOT / 'public/index.html').read_text(encoding='utf-8')
body = re.sub(r'<style.*?</style>', '', ih, flags=re.S)
for sc in re.findall(r'<script[^>]*>(.*?)</script>', body, flags=re.S):
    for tok in lex(sc): walk(tok, 'public/index.html')
body = re.sub(r'<script.*?</script>', '', body, flags=re.S)
tm = re.search(r'<title>(.*?)</title>', body, flags=re.S)
if tm: add(tm.group(1), 'public/index.html')
for m in re.finditer(r'<meta[^>]+content="([^"]+)"', body): add(m.group(1), 'public/index.html')
emit_chunks(body, [], 'public/index.html')

out = ROOT / 'i18n' / 'strings.json'
out.parent.mkdir(exist_ok=True)
data = sorted(keys)
if '--missing' in sys.argv:
    en = (ROOT / 'public' / 'i18n-en.js').read_text(encoding='utf-8')
    d = json.loads(en[en.index('{'):en.rindex('}') + 1])
    miss = [k for k in data if k not in d]
    print(json.dumps(miss, ensure_ascii=False, indent=1)); print(len(miss), 'eksik', file=sys.stderr)
else:
    out.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
    print(len(data), 'metin →', out)
