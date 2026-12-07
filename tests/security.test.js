// Güvenlik denetimi bulguları için uçtan uca testler (denetim raporu, Yüksek 1–4):
// 1) Görev ayrılığı: PIN'i ofis tarafından belirlenen hesap (yeni / sıfırlanmış, ofis ya da saha) kendi PIN'ini belirlemeden işlem ve onay yapamaz;
//    kendi PIN'ini değiştirme kuralları (mevcut PIN, aynı / kolay PIN); ofis hesabı ve tesis yetkisi yalnızca merkez ofiste.
// 2) Tesis izolasyonu: onay listesi / kararı, SSCC izlenebilirlik, mühür olayları, denetim izi, tam yedek ve sevkiyat silme.
// 3) Sevkiyat silme: zorunlu gerekçe, yalnızca yükleme öncesi, kayıt arşive taşınır (soft delete), fotoğraf ve mühür olayları korunur.
// 4) Webhook SSRF: iç ağ / döngü / metadata / ayrılmış adresler reddedilir.
// Geçici sunucu (dosya deposu) kullanır; iç ağ engeli açık (YOYO_WEBHOOK_ALLOW_PRIVATE=0). Dış servislere çıkmaz.
'use strict';
const fs = require('fs'), path = require('path');
const { DEMO, client } = require('./helpers');

module.exports = async function security(srv, R) {
  const { B, apin, data } = srv;
  const { login, call } = client(B);
  const F = r => (r.j && r.j.flash) || { type: r.j && r.j.errors ? 'err' : '?', msg: JSON.stringify(r.j).slice(0, 160) };
  const state = c => call(c, 'GET', '/api/state').then(r => r.j);
  const oc = await login('U1', apin), y2 = await login('U2', DEMO.U2);
  R('Girişler', oc && y2);

  /* ---- hazırlık: tesisler, saha talebi (geri okutma) ---- */
  let r = await call(oc, 'POST', '/api/settings/facilities', { facilities: [{ id: 'D1', name: 'Merkez depo' }, { id: 'D2', name: 'Ankara depo' }] });
  R('Tesis tanımı', r.j.ok, JSON.stringify(r.j));
  let st = await state(oc);
  const s0 = st.shipments.find(s => s.loaderId === 'U2' && s.units.length > 1 && ['ATANDI', 'HAZIR'].includes(s.status));
  R('Demo sevkiyatı bulundu', !!s0);
  const code = s0.units[0].code;
  r = await call(y2, 'POST', `/api/shipments/${s0.id}/scan`, { code });
  r = await call(y2, 'POST', `/api/shipments/${s0.id}/reqUnscan`, { code, reason: 'Güvenlik testi geri alma' });
  st = await state(oc);
  const ap = st.approvals.find(a => a.shipId === s0.id && a.status === 'BEKLIYOR');
  R('Saha onay talebi açıldı', !!ap, F(r).msg);

  /* ==== 1. Görev ayrılığı: ikinci ofis hesabı ==== */
  r = await call(oc, 'POST', '/api/users', { name: 'Ofis B', role: 'ofis', pin: '73519046' }); const ob = r.j.id;
  R('Merkez ofis yeni ofis kullanıcısı açar', r.j.ok && ob, JSON.stringify(r.j));
  let bc = await login(ob, '73519046', { raw: true });
  st = await state(bc);
  R('Yeni hesap: ilk girişte PIN değişimi zorunlu (oturum bilgisi okunur)', st && st.me && st.me.mustChangePin === true, JSON.stringify(st && st.me));
  r = await call(bc, 'POST', `/api/approvals/${ap.id}/decide`, { decision: 'approve' });
  R('PIN\'i başkasınca belirlenen ofis hesabı onay veremez', r.status === 403 && r.j.mustChangePin === true, JSON.stringify(r.j));
  r = await call(bc, 'POST', `/api/approvals/${ap.id}/decide`, { decision: 'reject', note: 'deneme' });
  R('… ret kararı da veremez', r.status === 403, 'status ' + r.status);
  r = await call(bc, 'GET', '/api/trace?code=' + encodeURIComponent(code));
  R('… başka bir işlem de yapamaz', r.status === 403 && r.j.mustChangePin === true, 'status ' + r.status);
  r = await call(bc, 'POST', '/api/me/pin', { current: '00000000', pin: '91827364' }); R('Kendi PIN\'i: mevcut PIN hatalıysa reddedilir', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(bc, 'POST', '/api/me/pin', { current: '73519046', pin: '73519046' }); R('Kendi PIN\'i: aynı PIN reddedilir', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(bc, 'POST', '/api/me/pin', { current: '73519046', pin: '1234' }); R('Kendi PIN\'i: kolay tahmin edilen PIN reddedilir', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(bc, 'POST', '/api/me/pin', { current: '73519046', pin: '12a4' }); R('Kendi PIN\'i: rakam dışı reddedilir', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(bc, 'POST', '/api/me/pin', { current: '73519046', pin: '91827364' });
  st = await state(bc);
  R('Kullanıcı kendi PIN\'ini belirler; oturumu korunur, zorunluluk kalkar', r.j.ok && st.me && !st.me.mustChangePin, JSON.stringify(r.j));
  r = await call(oc, 'GET', '/api/audit?entity_type=user&entity_id=' + ob);
  R('Kendi PIN\'ini değiştirme denetim izinde (PIN özeti yok)', (r.j.rows || []).some(x => x.action === 'pin:self') && !/"pin":"[^"]{20,}/.test(JSON.stringify(r.j)));
  r = await call(oc, 'POST', '/api/users/' + ob, { pin: '64281937' });
  r = await call(bc, 'GET', '/api/state'); R('Merkez PIN\'i sıfırlayınca eski oturum kapanır', r.status === 401, 'status ' + r.status);
  bc = await login(ob, '64281937', { raw: true });
  r = await call(bc, 'POST', `/api/approvals/${ap.id}/decide`, { decision: 'approve' });
  R('PIN merkez tarafından sıfırlanınca yine onay veremez', r.status === 403 && r.j.mustChangePin === true, JSON.stringify(r.j));
  r = await call(bc, 'POST', '/api/me/pin', { current: '64281937', pin: '91827364' });
  R('Sıfırlamadan sonra kendi PIN\'ini yeniden belirler', r.j.ok, JSON.stringify(r.j));

  /* ==== 2. Tesis izolasyonu ==== */
  r = await call(oc, 'POST', '/api/users', { name: 'Ankara Ofis', role: 'ofis', pin: '55667711' }); const ank = r.j.id;
  r = await call(oc, 'POST', '/api/users/' + ank, { facilities: ['D2'] }); R('Ofis kullanıcısına tesis kısıtı', r.j.ok, JSON.stringify(r.j));
  const ac = await login(ank, '55667711');
  st = await state(ac);
  R('Tesis kısıtlı ofis başka tesisin onay talebini görmez', !st.approvals.some(a => a.shipId === s0.id), st.approvals.length);
  r = await call(ac, 'POST', `/api/approvals/${ap.id}/decide`, { decision: 'reject', note: 'başka tesis' });
  R('… başka tesisin talebine karar veremez', r.status === 403 && /tesis/.test(r.j.error || ''), JSON.stringify(r.j));
  r = await call(ac, 'POST', `/api/approvals/${ap.id}/withdraw`, {});
  R('… başka tesisin talebini geri çekemez', r.status === 403, 'status ' + r.status);
  r = await call(ac, 'GET', '/api/trace?code=' + encodeURIComponent(code));
  R('SSCC izlenebilirlik başka tesisi göstermez', !r.j.results && (r.j.errors || []).length === 1, JSON.stringify(r.j).slice(0, 160));
  r = await call(oc, 'GET', '/api/trace?code=' + encodeURIComponent(code));
  R('Merkez ofis izlenebilirlik sonucunu görür', (r.j.results || []).length === 1);
  r = await call(ac, 'GET', '/api/seal-events/' + s0.id); R('Mühür olayları başka tesise kapalı', r.status === 403, 'status ' + r.status);
  r = await call(oc, 'GET', '/api/seal-events/' + s0.id); R('Merkez ofis mühür olaylarını görür', r.status === 200 && Array.isArray(r.j.events));
  r = await call(ac, 'GET', '/api/audit?entity_type=shipment&entity_id=' + s0.id); R('Denetim izi: başka tesisin sevkiyatı kapalı', r.status === 403, 'status ' + r.status);
  r = await call(ac, 'GET', '/api/audit'); R('Denetim izi: tüm kayıtlar tesis kısıtlıya kapalı', r.status === 403, 'status ' + r.status);
  r = await call(ac, 'GET', '/api/audit?entity_type=approval&entity_id=' + ap.id); R('Denetim izi: başka tesisin onay talebi kapalı', r.status === 403, 'status ' + r.status);
  r = await call(oc, 'GET', '/api/audit?entity_type=shipment&entity_id=' + s0.id); R('Merkez ofis sevkiyat denetim izini görür', r.status === 200 && Array.isArray(r.j.rows));
  r = await call(ac, 'GET', '/api/export'); R('Tam yedek tesis kısıtlıya kapalı', r.status === 403, 'status ' + r.status);
  r = await call(ac, 'DELETE', `/api/shipments/${s0.id}?reason=baska%20tesis%20silme`); R('Başka tesisin sevkiyatı silinemez', r.status === 403, 'status ' + r.status);
  r = await call(ac, 'POST', '/api/users', { name: 'Gizli Ofis', role: 'ofis', pin: '11229988' });
  R('Tesis kısıtlı ofis ofis kullanıcısı açamaz', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(ac, 'POST', '/api/users', { name: 'Ankara Yükleyici', role: 'yuklemeci', pin: '11229988' });
  R('… saha kullanıcısı açabilir', r.j.ok, JSON.stringify(r.j));
  r = await call(ac, 'POST', '/api/users/' + ank, { facilities: [] });
  R('Tesis kısıtlı ofis kendi kısıtını kaldıramaz', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(ac, 'POST', '/api/users/' + ob, { pin: '12121212' });
  R('Tesis kısıtlı ofis başka ofisin PIN\'ini değiştiremez', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(ac, 'POST', `/api/users/${ob}/revoke`, {}); R('… oturumlarını kapatamaz', r.status === 403, 'status ' + r.status);
  r = await call(ac, 'DELETE', '/api/users/' + ob); R('… silemez', (r.j.errors || []).length === 1, JSON.stringify(r.j));

  // kendi PIN'ini belirleyen ikinci ofis kullanıcısı artık karar verebilir
  r = await call(bc, 'POST', `/api/approvals/${ap.id}/decide`, { decision: 'approve' });
  R('Kendi PIN\'ini belirleyen ofis kullanıcısı onay verir', r.status === 200 && F(r).type !== 'err', JSON.stringify(r.j));
  // saha kullanıcısının PIN'ini ofis sıfırlarsa: ofis o PIN'le saha adına işlem / talep yapamaz; kullanıcı önce kendi PIN'ini belirler
  r = await call(oc, 'POST', '/api/users/U2', { pin: '27364819' });
  r = await call(y2, 'GET', '/api/state'); R('Saha PIN\'i sıfırlanınca eski oturum kapanır', r.status === 401, 'status ' + r.status);
  const y2b = await login('U2', '27364819', { raw: true });
  r = await call(y2b, 'POST', `/api/shipments/${s0.id}/scan`, { code: s0.units[1].code });
  R('Ofisin belirlediği PIN\'le saha işlemi yapılamaz (kimliğe bürünme engeli)', r.status === 403 && r.j.mustChangePin === true, JSON.stringify(r.j));
  r = await call(y2b, 'POST', '/api/me/pin', { current: '27364819', pin: '73920461' });
  R('Saha kullanıcısı kendi PIN\'ini belirler', r.j.ok, JSON.stringify(r.j));
  await call(y2b, 'POST', `/api/shipments/${s0.id}/scan`, { code: s0.units[1].code });
  await call(y2b, 'POST', `/api/shipments/${s0.id}/reqUnscan`, { code: s0.units[1].code, reason: 'İkinci geri alma' });
  st = await state(oc);
  const ap2 = st.approvals.find(a => a.shipId === s0.id && a.status === 'BEKLIYOR');
  r = await call(oc, 'POST', `/api/approvals/${ap2.id}/decide`, { decision: 'approve' });
  R('Kendi PIN\'ini belirleyen saha kullanıcısının talebini ofis onaylar', r.status === 200 && F(r).type !== 'err', JSON.stringify(r.j));

  /* ==== 3. Sevkiyat silme: gerekçe, durum kısıtı, arşiv ==== */
  r = await call(oc, 'POST', '/api/shipments', { planOnly: true, vtype: 'kamyon', orders: [{ no: 'SEC-1', customer: 'Güvenlik Müşteri', lines: [{ pid: 'P1', qty: 1 }] }] });
  const pl = r.j.id; R('Planlanmış sevkiyat oluşturuldu', r.j.ok && pl, JSON.stringify(r.j));
  r = await call(oc, 'DELETE', `/api/shipments/${pl}`); R('Gerekçesiz silme reddedilir', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  r = await call(oc, 'DELETE', `/api/shipments/${pl}?reason=yok`); R('Kısa gerekçe reddedilir', (r.j.errors || []).length === 1);
  r = await call(oc, 'DELETE', `/api/shipments/${pl}?reason=${encodeURIComponent('Müşteri siparişi iptal etti')}`);
  R('Gerekçeli silme: kayıt arşive taşınır', r.j.ok && r.j.archived === true, JSON.stringify(r.j));
  st = await state(oc); R('Silinen kayıt listeden çıkar', !st.shipments.some(s => s.id === pl));
  r = await call(oc, 'GET', '/api/audit?entity_type=shipment&entity_id=' + pl);
  const del = (r.j.rows || []).find(x => x.action === 'delete');
  R('Silme denetim izinde: gerekçe ve tam kayıt', del && del.reason === 'Müşteri siparişi iptal etti' && del.old_values && del.old_values.id === pl, JSON.stringify(del || {}).slice(0, 160));
  r = await call(oc, 'GET', '/api/export'); const tr = (r.j.trash || []).find(s => s.id === pl);
  R('Arşivde silen kişi, zaman ve gerekçe saklanır', tr && tr.deleted && tr.deleted.by.id === 'U1' && tr.deleted.reason === 'Müşteri siparişi iptal etti', JSON.stringify((tr || {}).deleted || null));
  const dbf = JSON.parse(fs.readFileSync(path.join(data, 'db.json'), 'utf8'));
  R('Arşiv kalıcı depoya yazılır', (dbf.trash || []).some(s => s.id === pl));

  // yola çıkmış / yüklemesi başlamış araç silinemez (durumu doğrudan dosyada ilerletip sunucu yeniden başlatılır)
  const s1 = st.shipments.find(s => s.id !== s0.id && s.units.length);
  await srv.stop();
  const d2 = JSON.parse(fs.readFileSync(path.join(data, 'db.json'), 'utf8'));
  const x1 = d2.shipments.find(s => s.id === s1.id); x1.status = 'YOLDA'; x1.times.departed = Date.now();
  const x2 = d2.shipments.find(s => s.id === s0.id); x2.status = 'YUKLENIYOR';
  fs.writeFileSync(path.join(data, 'db.json'), JSON.stringify(d2));
  const srv2 = await srv.restart(); srv.stop = srv2.stop;
  const oc2 = await login('U1', apin);
  r = await call(oc2, 'DELETE', `/api/shipments/${s1.id}?reason=${encodeURIComponent('Yola çıkmış araç silme denemesi')}`);
  R('Yola çıkmış araç silinemez', (r.j.errors || []).length === 1 && /silinemez/.test(r.j.errors[0]), JSON.stringify(r.j));
  r = await call(oc2, 'DELETE', `/api/shipments/${s0.id}?reason=${encodeURIComponent('Yüklenen araç silme denemesi')}`);
  R('Yüklemesi başlamış araç silinemez', (r.j.errors || []).length === 1, JSON.stringify(r.j));
  st = await state(oc2); R('Engellenen silmeler kaydı değiştirmez', st.shipments.some(s => s.id === s1.id) && st.shipments.some(s => s.id === s0.id));
  R('Arşiv yeniden başlatmada korunur', (JSON.parse(fs.readFileSync(path.join(data, 'db.json'), 'utf8')).trash || []).some(s => s.id === pl));

  /* ==== 4. Webhook SSRF ==== */
  const bad = ['http://127.0.0.1:8080/x', 'http://localhost/x', 'http://10.0.0.5/x', 'http://192.168.1.10/x', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/x',
    'http://[::ffff:127.0.0.1]/x', 'http://2130706433/x', 'http://metadata.google.internal/x', 'http://servis.local/x', 'http://0.0.0.0/x'];
  for (const u of bad) {
    r = await call(oc2, 'POST', '/api/integrations/webhooks', { name: 'SSRF', url: u, events: ['*'] });
    R(`Webhook iç adres reddedilir: ${u}`, !r.j.ok && (r.j.errors || []).some(e => /İç ağ/.test(e)), JSON.stringify(r.j));
  }
  r = await call(oc2, 'POST', '/api/integrations/webhooks', { name: 'Dış alıcı', url: 'https://example.com/yoyo-hook', events: ['*'] });
  R('Dış https adresi kabul edilir', r.j.ok, JSON.stringify(r.j));
  if (r.j.ok) await call(oc2, 'POST', '/api/integrations/webhooks', { id: r.j.hook.id, name: 'Dış alıcı', url: 'https://example.com/yoyo-hook', events: ['*'], active: false });
};
