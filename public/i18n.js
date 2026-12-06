/* YOYO — Türkçe / English arayüz katmanı.
   Uygulama metinleri kaynakta Türkçe kalır; İngilizce seçiliyken ekrana basılan metin düğümleri ve
   placeholder/title/aria-label/alt öznitelikleri i18n-en.js sözlüğüyle çevrilir.
   Yalnızca sözlükte birebir (ya da {0} kalıbıyla) eşleşen metin değişir; kullanıcı verisi olduğu gibi kalır.
   Sözlük: tools/i18n_extract.py ile çıkarılan metinler + uzman çevirmen ajanının çevirisi. */
(function () {
  'use strict';
  var KEY = 'yoyo-lang';
  var lang = null;
  try { lang = localStorage.getItem(KEY); } catch (e) {}
  if (lang !== 'tr' && lang !== 'en') lang = /^tr\b/i.test(navigator.language || 'tr') ? 'tr' : 'en';
  var EN = window.YOYO_EN || {};
  var on = lang === 'en';

  // {0} kalıpları → düzenli ifade; ilk sabit parçanın ilk iki harfine göre dizinlenir
  var byHead = Object.create(null), wild = [];
  var reEsc = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
  Object.keys(EN).forEach(function (k) {
    if (k.indexOf('{') < 0 || !/\{\d+\}/.test(k)) return;
    var parts = k.split(/\{(\d+)\}/), src = '^', idx = [];
    for (var i = 0; i < parts.length; i++) {
      if (i % 2) { src += '(.*?)'; idx.push(+parts[i]); } else src += reEsc(parts[i]);
    }
    var p = { re: new RegExp(src + '$'), idx: idx, out: EN[k], lit: parts.filter(function (x, i) { return !(i % 2) && x; }).sort(function (a, b) { return b.length - a.length; })[0] || '' };
    if (parts[0].length >= 2) (byHead[parts[0].slice(0, 2)] = byHead[parts[0].slice(0, 2)] || []).push(p);
    else wild.push(p);
  });
  // en uzun sabit metne sahip kalıp önce denenir
  var longest = function (a, b) { return b.lit.length - a.lit.length; };
  Object.keys(byHead).forEach(function (h) { byHead[h].sort(longest); });
  wild.sort(longest);

  var depth = 0;
  function fill(p, m) {
    return p.out.replace(/\{(\d+)\}/g, function (_, n) {
      var v = m[p.idx.indexOf(+n) + 1];
      return v == null ? '' : word(v);
    }).replace(/([^.])\.\.(?!\.)/g, '$1.');
  }
  // yer tutucuya gelen değer de bir arayüz metniyse (durum adı, alan etiketi, iç içe kalıp…) çevrilir;
  // virgüllü etiket listeleri tek tek denenir. Eşleşmeyen değer (kullanıcı verisi) olduğu gibi kalır.
  function word(v) {
    var t = v.trim();
    if (!t || depth > 2 || !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(t)) return v;
    depth++;
    try {
      // " · " ile birleşik listede parçalar önce denenir: "{0} / {1} t" gibi kalıplar ayraç üzerinden taşmasın
      var r = EN.hasOwnProperty(t) ? EN[t] : null;
      if (r == null && t.indexOf(' · ') > 0) {
        var h2 = false, p2 = t.split(' · ').map(function (x) { var y = match(x); if (y != null) { h2 = true; return y; } return x; });
        if (h2) r = p2.join(' · ');
      }
      if (r == null) r = match(t);
      if (r == null && t.indexOf(', ') > 0) {
        var hit = false, parts = t.split(', ').map(function (x) { var y = match(x); if (y != null) { hit = true; return y; } return x; });
        if (hit) r = parts.join(', ');
      }
      return r == null ? v : v.replace(t, r);
    } finally { depth--; }
  }

  function match(s) {
    if (EN.hasOwnProperty(s)) return EN[s];
    var list = (byHead[s.slice(0, 2)] || []).concat(wild);
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.lit && s.indexOf(p.lit) < 0) continue;
      var m = p.re.exec(s);
      if (m) return fill(p, m);
    }
    return null;
  }

  function tr(raw) {
    if (!on || raw == null) return raw;
    var str = String(raw);
    var s = str.replace(/\s+/g, ' ').trim();
    if (!s || !/[A-Za-zÇĞİÖŞÜçğıöşü]{2}/.test(s)) return raw;
    var r = match(s);
    if (r == null) {
      // birleşik metinler: "A · B", "A; B", "A. B", "Etiket: değer"
      var seg = s.split(/( · | — |; |\. (?=[A-ZÇĞİÖŞÜ0-9(])|\n)/);
      if (seg.length > 1) {
        // ayraç ". " ise önceki parça noktasıyla birlikte denenir
        var piece = function (k) { return seg[k] + (seg[k + 1] === '. ' ? '.' : ''); };
        var out = [], hit = false, i = 0;
        while (i < seg.length) {
          // en uzun ardışık parça dizisi önce denenir ("Tır · 13,6 m" gibi sözlükte bütün duran metinler)
          var done = false;
          for (var j = seg.length - 1 - ((seg.length - 1 - i) % 2); j >= i; j -= 2) {
            if (i === 0 && j === seg.length - 1) continue;
            var whole = seg.slice(i, j).join('') + piece(j), t = match(whole);
            if (t == null && seg[j + 1] === '. ') { whole = seg.slice(i, j + 1).join(''); t = match(whole); if (t != null) t += '.'; }
            if (t != null) {
              out.push(seg[j + 1] === '. ' && t.slice(-1) === '.' ? t.slice(0, -1) : t);
              if (j + 1 < seg.length) out.push(seg[j + 1]);
              hit = true; done = true; i = j + 2; break;
            }
          }
          if (!done) { out.push(seg[i]); if (i + 1 < seg.length) out.push(seg[i + 1]); i += 2; }
        }
        if (hit) r = out.join('');
      }
      if (r == null) {
        var c = /^([^:]{2,40}): (.+)$/.exec(s);
        if (c) {
          var a = match(c[1] + ':'), a2 = a == null ? match(c[1]) : null, b = match(c[2]);
          if (a != null) r = a + ' ' + (b != null ? b : c[2]);
          else if (a2 != null) r = a2 + ': ' + (b != null ? b : c[2]);
          else if (b != null) r = c[1] + ': ' + b;
        }
      }
    }
    if (r == null) {
      // simge önekleri (⚠ ✓ …) ve zorunlu alan yıldızı ayrılarak yeniden denenir
      var px = /^([⚠✓✗✔•⏳→←↑↓★·×–—!]+\s*)(.+?)(\s*\*)?$/.exec(s) || /^()(.+?)(\s*\*)$/.exec(s);
      if (px) { var core = tr(px[2]); if (core !== px[2]) r = px[1] + core + (px[3] || ''); }
    }
    if (r == null) return raw;
    // İngilizce tekil: "1 units" → "1 unit" (Türkçede sayıdan sonra isim tekil kaldığı için kalıplar çoğul yazılır)
    r = r.replace(/(^|[^\d.,])1 (unit|error|issue|vehicle|order|product|case|stack|layer|day|row|record|photo|pallet|stop|item|line|scan|minute|task)s\b/g, '$11 $2');
    var lead = /^\s*/.exec(str)[0], trail = /\s*$/.exec(str)[0];
    return lead + r + trail;
  }

  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'label'];
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1 };
  function skip(el) {
    for (var e = el; e && e.nodeType === 1; e = e.parentNode) {
      if (SKIP[e.tagName] || (e.hasAttribute && (e.hasAttribute('data-noi18n') || e.isContentEditable))) return true;
    }
    return false;
  }
  function textNode(n) {
    var v = n.nodeValue;
    if (!v || !v.trim() || skip(n.parentNode)) return;
    var t = tr(v);
    if (t !== v) n.nodeValue = t;
  }
  function attrs(el) {
    if (skip(el)) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i], v = el.getAttribute(a);
      if (v) { var t = tr(v); if (t !== v) el.setAttribute(a, t); }
    }
    if (el.tagName === 'INPUT' && /^(button|submit)$/i.test(el.type) && el.value) { var tv = tr(el.value); if (tv !== el.value) el.value = tv; }
  }
  function tree(root) {
    if (!on || !root) return;
    if (root.nodeType === 3) return textNode(root);
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) { if (skip(root)) return; attrs(root); }
    var doc = root.ownerDocument || root;
    var w = doc.createTreeWalker(root, 5 /* ELEMENT | TEXT */, null), n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) textNode(n);
      else if (ATTRS.some(function (a) { return n.hasAttribute(a); }) || n.tagName === 'INPUT') attrs(n);
    }
  }
  function observe(doc) {
    if (!on) return;
    tree(doc.body);
    new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) {
        var m = ms[i];
        if (m.type === 'characterData') textNode(m.target);
        else if (m.type === 'attributes') attrs(m.target);
        else for (var j = 0; j < m.addedNodes.length; j++) tree(m.addedNodes[j]);
      }
    }).observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  function set(l) {
    try { localStorage.setItem(KEY, l); } catch (e) {}
    location.reload();
  }

  if (on) {
    var oc = window.confirm, op = window.prompt, oa = window.alert;
    var ml = function (m) { return String(m == null ? '' : m).split('\n').map(function (l) { return tr(l); }).join('\n'); };
    window.confirm = function (m) { return oc.call(window, ml(m)); };
    window.prompt = function (m, d) { return op.call(window, ml(m), d); };
    window.alert = function (m) { return oa.call(window, ml(m)); };
  }
  document.documentElement.lang = lang;

  window.I18N = {
    lang: lang,
    loc: on ? 'en-GB' : 'tr-TR',
    t: tr,
    tree: tree,
    set: set,
    toggle: function () { set(on ? 'tr' : 'en'); },
    other: on ? 'Türkçe' : 'English',
    otherShort: on ? 'TR' : 'EN',
    // Excel/CSV başlıkları için: Türkçe etiketin İngilizcesi (dil ne olursa olsun)
    en: function (s) { return EN.hasOwnProperty(s) ? EN[s] : s; }
  };

  var start = function () {
    document.title = tr(document.title);
    var b = document.getElementById('langBtn');
    if (b) { b.textContent = window.I18N.otherShort; b.title = window.I18N.other; b.onclick = window.I18N.toggle; }
    observe(document);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
