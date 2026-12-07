/* YOYO — Faz 3 arayüzü: sevkiyat yaşam döngüsü, satır / SSCC bazlı teslim kanıtı (POD), takip talepleri,
   KPI raporu (filtre + kırılım + detaya inme), entegrasyon (API anahtarı, webhook), tesis ve vardiya ayarları.
   Kurallar sunucuda uygulanır; buradaki kontroller yalnızca kullanıcı deneyimi içindir. */

/* ---------- ortak ---------- */
const POD_CLS = { TESLIM: 't-st', KISMI: 't-frg', TESLIM_EDILEMEDI: 't-fr' };
function podTag(o) {
  if (!o || !o.delivered) return '';
  const out = (o.pod && o.pod.outcome) || o.delivered.outcome;
  if (!out) return o.delivered.bulk ? '<span class="tag t-frg">Kanıtsız kapatıldı</span>' : '<span class="tag">Eski kayıt</span>';
  return `<span class="tag ${POD_CLS[out] || ''}">${esc(YE.POD_OUTCOME[out] || out)}</span>`;
}
const facName = id => { const f = ((st.settings || {}).facilities || []).find(x => x.id === id); return f ? f.name : (id || 'D1'); };
const multiFac = () => ((st.settings || {}).facilities || []).length > 1;
async function apiOk(method, url, data) {
  const r = await api(method, url, data);
  if (r && r.errors) { toast('⚠ ' + r.errors.join(' ')); return null; }
  return r;
}

/* ---------- yaşam döngüsü ---------- */
function lifeStepper(s) {
  const L = YE.LIFECYCLE, ph = YE.phaseOf(s), exc = YE.EXCEPTION.includes(ph) || ph === 'BOS';
  let k = L.indexOf(ph);
  if (exc) { const h = (s.statusHistory || []).filter(x => L.includes(YE.PHASE[x.from])); k = ph === 'IPTAL' ? (h.length ? L.indexOf(YE.PHASE[h[h.length - 1].from]) : 0) : L.length - 1; }
  const hist = (s.statusHistory || []).slice().reverse();
  return `<div class="life" aria-label="Sevkiyat yaşam döngüsü"><ol>${L.map((p, i) => `<li class="${i < k || (i === k && !exc) ? 'on' : ''}${i === k ? ' cur' : ''}${i === k && exc ? ' x' : ''}">${esc(YE.PHASE_NAME[p])}</li>`).join('')}</ol>
    ${exc ? `<span class="badge b-${esc(s.status)}">${esc(YE.PHASE_NAME[ph])}</span>` : ''}
    ${hist.length ? `<details><summary>Durum geçmişi (${hist.length})</summary><table class="mini"><tbody>${hist.map(h => `<tr><td>${fdt(h.t)}</td><td>${h.from ? '<span>' + esc(YE.STATUS[h.from] || h.from) + '</span> → ' : ''}<b>${esc(YE.STATUS[h.to] || h.to)}</b></td><td>${esc(h.by || '')}${h.note ? ' · ' + esc(h.note) : ''}</td></tr>`).join('')}</tbody></table></details>` : ''}</div>`;
}
function lifeTimes(s) {
  const t = s.times || {}, rows = [];
  if (t.assigned) rows.push(['Araç atandı', fdt(t.assigned)]);
  if (t.gateIn) rows.push(['Kapı girişi', fdt(t.gateIn)]);
  if (t.deliveryStart) rows.push(['Teslimat başladı', fdt(t.deliveryStart)]);
  if (t.closed) rows.push(['Sefer sonuçlandı', fdt(t.closed)]);
  if (t.returned) rows.push(['Depoya iade', fdt(t.returned)]);
  if (t.cancelled) rows.push(['İptal', fdt(t.cancelled) + (s.cancel ? ' · ' + esc(s.cancel.reason) : '')]);
  return rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('');
}

/* ---------- ofis: plan → araç ata, kapı girişi, iptal ---------- */
function planTools(s) {
  const b = [], id = J(s.id);
  if (s.status === 'PLANLANDI') b.push(`<button class="btn sm cta" onclick="assignModal(${id})">${ic('kamyon')}Araç ata</button>`);
  if (['ATANDI', 'HAZIR', 'YUKLENIYOR'].includes(s.status) && !s.times.gateIn) b.push(`<button class="btn sm" onclick="officeAct(${id},'gateIn')">Kapı girişi kaydet</button>`);
  if (['PLANLANDI', 'ATANDI', 'HAZIR'].includes(s.status)) b.push(`<button class="btn sm ghost" onclick="cancelShipment(${id})">Sevkiyatı iptal et</button>`);
  return b.join('');
}
function cancelShipment(id) {
  const s = byId(id); if (!s) return;
  const reason = prompt('Sevkiyat iptal edilecek. Hazırlık alanları serbest kalır, mühür kullanılmamış olarak kapanır. Bu işlem geri alınamaz.\nİptal gerekçesi:', '');
  if (reason === null) return; if (!reason.trim()) return toast('⚠ Gerekçe zorunlu.');
  officeAct(id, 'cancel', { reason });
}
function assignModal(id) {
  const s = byId(id); if (!s) return;
  const loaders = st.users.filter(u => u.role === 'yuklemeci' && u.active), fls = st.users.filter(u => u.role === 'forklift' && u.active);
  const vt = Object.keys(VT).map(k => `<option value="${k}" ${k === s.vtype ? 'selected' : ''}>${esc(VT[k].name)}</option>`).join('');
  const sts = Object.entries(YE.SEL.sealType || {}).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  openModal(`<div class="card-h"><div><h2>${ic('kamyon')}Araç ata</h2><small>${s.orders.map(o => esc(o.no) + ' · ' + esc(o.customer)).join(' / ')}</small></div><button class="btn" onclick="detail(${J(id)})">Vazgeç</button></div>
  <p class="muted" style="margin-top:0">Planlanan sevkiyata araç, yüklemeci ve mühür atanınca durum “Araç Atandı” olur ve yükleme planı kesinleşir.</p>
  <form class="grid g2" onsubmit="event.preventDefault();sendAssign(${J(id)},this)">
    <div><label>Plaka</label><input name="plate" required autocapitalize="characters"></div>
    <div><label>Araç tipi</label><select name="vtype">${vt}</select></div>
    <div><label>Yüklemeci</label><select name="loaderId" required>${loaders.map(u => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</select></div>
    <div><label>Dara (kg, boşsa araç tipinden)</label><input name="tare" type="number" min="0" step="10"></div>
    <div><label>Mühür numarası</label><input name="seal" required autocapitalize="characters"></div>
    <div><label>Mühür tipi</label><select name="sealType">${sts}</select></div>
    ${fls.length ? `<div class="span2"><label>Forklift operatörleri (isteğe bağlı)</label><div class="row">${fls.map(u => `<label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" name="fl" value="${esc(u.id)}" style="width:auto"> ${esc(u.name)}</label>`).join('')}</div></div>` : ''}
    <div class="span2 row" style="justify-content:flex-end"><button class="btn cta">Ata</button></div>
  </form>`);
}
function sendAssign(id, f) {
  officeAct(id, 'assign', { plate: f.plate.value, vtype: f.vtype.value, loaderId: f.loaderId.value, tare: f.tare.value || undefined, seal: f.seal.value, sealType: f.sealType.value,
    forkliftIds: [...f.querySelectorAll('[name=fl]:checked')].map(x => x.value) });
}
async function planShipment(btn) {
  return busy(btn, async () => {
    try {
      const r = await api('POST', '/api/shipments', Object.assign({}, ui.draft, { planOnly: true }));
      if (r.errors) { ui.draftErr = r.errors; render(); return; }
      toast('Sevkiyat planlandı. Araç atanınca yükleme başlayabilir.'); ui.draft = blankDraft(); ui.preview = null; ui.draftErr = null; await refresh();
    } catch (e) {}
  });
}
function facilitySelect() {
  if (!multiFac()) return '';
  const mine = (st.me.facilities || []), list = st.settings.facilities.filter(f => f.active !== false && (!mine.length || mine.includes(f.id)));
  const cur = ui.draft.facilityId || (mine[0] || list[0].id);
  return `<div><label>Depo / tesis</label><select onchange="ui.draft.facilityId=this.value">${list.map(f => `<option value="${esc(f.id)}" ${f.id === cur ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>`;
}

/* ---------- şoför / ofis: teslim kanıtı (POD) ---------- */
function podModal(id, no) {
  const s = byId(id); if (!s) return; const o = s.orders.find(x => x.no === no); if (!o) return;
  const us = (s.units || []).filter(u => u.order === no && !u.removed);
  ui.pod = { id, no, fail: false, sig: null, sigDirty: false, docs: [], gps: null, photos: {},
    lines: o.lines.map((l, i) => { const n = us.filter(u => u.line === i).length; return { line: i, pid: l.pid, ordered: +l.qty, loaded: n, delivered: n, damaged: 0, short: 0, refused: 0, over: 0 }; }) };
  podDraw(s, o);
  podGps();
}
function podDraw(s, o) {
  const P = ui.pod, reasons = Object.entries(YE.POD_REASON).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  const num = (i, k) => `<input type="number" min="0" inputmode="numeric" value="${P.lines[i][k]}" oninput="podSet(${i},'${k}',this.value)" aria-label="${esc(k)}">`;
  openModal(`<div class="card-h"><div><h2>${ic('sevk-tamam')}Teslim kaydı · ${esc(o.no)}</h2><small>${esc(o.shipToName || o.customer)}</small></div><button class="btn" onclick="closeModal()">Vazgeç</button></div>
  <div class="seg" role="tablist"><button type="button" class="${P.fail ? '' : 'on'}" onclick="ui.pod.fail=false;podRedraw()">Teslim edildi / kısmi</button><button type="button" class="${P.fail ? 'on' : ''}" onclick="ui.pod.fail=true;podRedraw()">Hiç teslim edilemedi</button></div>
  <form id="podF" onsubmit="event.preventDefault();podSend(this)">
  ${P.fail ? '<p class="muted">Siparişteki tüm birimler “reddedildi / teslim edilemedi” olarak kaydedilir; sebebe göre yeniden teslimat ya da depoya iade talebi otomatik açılır.</p>' : `
  <p class="muted" style="margin:10px 0">Her satırda araçtaki adet = teslim + hasarlı + eksik + red olmalı. Fazla gelen adet ayrıca yazılır. Kısmi teslimat siparişi “Teslim Edildi” yapmaz.</p>
  <div class="tbl"><table class="pod-tbl"><thead><tr><th>Ürün</th><th>Araçta</th><th>Teslim</th><th>Hasarlı</th><th>Eksik</th><th>Red</th><th>Fazla</th><th>Hasar fotoğrafı</th></tr></thead><tbody>
  ${P.lines.map((l, i) => `<tr><td>${esc(prod(l.pid).name)}<br><small class="muted">Sipariş: ${l.ordered}</small></td><td><b>${l.loaded}</b></td><td>${num(i, 'delivered')}</td><td>${num(i, 'damaged')}</td><td>${num(i, 'short')}</td><td>${num(i, 'refused')}</td><td>${num(i, 'over')}</td>
    <td><button type="button" class="btn sm" onclick="podPhoto('photos',${i})">${ic('kamera')}</button> <small id="podph${i}" class="muted">${(P.photos[i] || []).length || ''}</small></td></tr>`).join('')}
  </tbody></table></div><div id="podSum" class="note" style="margin:8px 0"></div>`}
  <div class="grid g2" style="margin-top:10px">
    <div><label>Sebep kodu (red, eksik ya da teslim edilemedi ise zorunlu)</label><select name="reasonCode"><option value="">—</option>${reasons}</select></div>
    <div><label>Açıklama</label><input name="note" maxlength="300"></div>
  </div>
  ${P.fail ? '' : `<div class="grid g2">
    <div><label>Teslim alan (ad soyad)</label><input name="receiverName" maxlength="60" autocomplete="off"></div>
    <div><label>Ünvanı</label><input name="receiverTitle" maxlength="60" autocomplete="off"></div>
  </div>
  <label style="margin-top:10px">İmza</label>
  <canvas id="podSig" class="sigpad" width="600" height="180" aria-label="İmza alanı"></canvas>
  <div class="row" style="justify-content:space-between"><button type="button" class="btn sm ghost" onclick="podSigClear()">İmzayı temizle</button>
    <details style="flex:1;min-width:240px"><summary>İmza yerine e-onay</summary><div class="grid g2"><div><label>Yöntem</label><select name="eaMethod"><option value="">—</option>${Object.entries(YE.E_APPROVAL).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div><div><label>Onay referansı / kod</label><input name="eaRef" maxlength="60"></div></div></details></div>`}
  <div class="row" style="margin-top:12px"><button type="button" class="btn sm" onclick="podPhoto('docs')">${ic('kamera')}İrsaliye / belge fotoğrafı</button><small id="poddocs" class="muted">${P.docs.length ? P.docs.length + ' belge' : ''}</small>
    <small id="podgps" class="muted">${P.gps ? 'Konum alındı' : 'Konum alınıyor…'}</small></div>
  <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn cta">Teslim kaydını gönder</button></div>
  </form>`);
  if (!P.fail) { podSigInit(); podSum(); }
}
function podRedraw() { const s = byId(ui.pod.id); podDraw(s, s.orders.find(x => x.no === ui.pod.no)); }
function podSet(i, k, v) { ui.pod.lines[i][k] = Math.max(0, parseInt(v, 10) || 0); podSum(); }
function podSum() {
  const el = document.getElementById('podSum'); if (!el) return;
  const bad = ui.pod.lines.filter(l => l.delivered + l.damaged + l.short + l.refused !== l.loaded);
  const T = k => ui.pod.lines.reduce((a, l) => a + l[k], 0);
  el.className = 'note' + (bad.length ? ' w' : '');
  el.textContent = bad.length ? 'Satır toplamı araçtaki adetle uyuşmuyor: ' + bad.map(l => prod(l.pid).name).join(', ')
    : 'Teslim ' + T('delivered') + ' · hasarlı ' + T('damaged') + ' · eksik ' + T('short') + ' · red ' + T('refused') + ' · fazla ' + T('over');
}
function podPhoto(kind, i) {
  const add = d => {
    if (kind === 'docs') { if (ui.pod.docs.length >= 4) return toast('En çok 4 belge fotoğrafı.'); ui.pod.docs.push(d); const e = document.getElementById('poddocs'); if (e) e.textContent = ui.pod.docs.length + ' belge'; }
    else { const a = ui.pod.photos[i] = ui.pod.photos[i] || []; if (a.length >= 4) return toast('Satır başına en çok 4 fotoğraf.'); a.push(d); const e = document.getElementById('podph' + i); if (e) e.textContent = a.length; }
  };
  if (st.demo) return add(demoPhoto(kind === 'docs' ? 'İrsaliye' : 'Hasar'));
  pickPhoto(add);
}
function podGps() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(p => { if (!ui.pod) return; ui.pod.gps = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }; const e = document.getElementById('podgps'); if (e) e.textContent = 'Konum alındı'; },
    () => { const e = document.getElementById('podgps'); if (e) e.textContent = 'Konum alınamadı (kayıt yine gönderilir)'; }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
}
function podSigInit() {
  const c = document.getElementById('podSig'); if (!c) return;
  const x = c.getContext('2d'); x.lineWidth = 2.5; x.lineCap = 'round'; x.strokeStyle = '#111';
  let down = false;
  const at = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  c.onpointerdown = e => { down = true; c.setPointerCapture(e.pointerId); x.beginPath(); x.moveTo(...at(e)); };
  c.onpointermove = e => { if (!down) return; x.lineTo(...at(e)); x.stroke(); ui.pod.sigDirty = true; };
  c.onpointerup = c.onpointercancel = () => { down = false; };
}
function podSigClear() { const c = document.getElementById('podSig'); if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height); ui.pod.sigDirty = false; }
function podSigData() {
  const c = document.getElementById('podSig'); if (!c || !ui.pod.sigDirty) return null;
  const w = document.createElement('canvas'); w.width = c.width; w.height = c.height; const x = w.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w.width, w.height); x.drawImage(c, 0, 0);
  return w.toDataURL('image/jpeg', .8);
}
async function podSend(f) {
  const P = ui.pod; if (!P) return;
  const b = { no: P.no, reasonCode: f.reasonCode.value || null, note: f.note.value, gps: P.gps, docs: P.docs };
  if (P.fail) b.fail = true;
  else {
    b.lines = P.lines.map(l => ({ line: l.line, delivered: l.delivered, damaged: l.damaged, short: l.short, refused: l.refused, over: l.over, photos: P.photos[l.line] || [] }));
    b.receiverName = f.receiverName.value; b.receiverTitle = f.receiverTitle.value;
    const sig = podSigData(); if (sig) b.signature = sig;
    if (f.eaMethod.value) b.eApproval = { method: f.eaMethod.value, ref: f.eaRef.value };
  }
  const fl = await dAct(P.id, 'deliver', b);
  if (!fl || fl.type === 'err') return;
  ui.pod = null; if (ui.tab !== 'ofis') closeModal();
}

/* ---------- detay: POD paneli, takip talepleri, iade ---------- */
function podPanel(s) {
  const ords = s.orders.filter(o => o.pod || (o.delivered && o.delivered.bulk)), fu = s.followUps || [];
  const back = (s.units || []).filter(u => !u.removed && u.pod && u.pod.result === 'RED' && !u.returned).length;
  if (!ords.length && !fu.length) return '';
  const ph = (p, n, k) => `<a href="#" onclick="event.preventDefault();viewPhoto(${J(p.url)},${J(n)})"><span>${esc(n)}</span>${k ? ' <span>' + esc(k) + '</span>' : ''}</a>`;
  return `<div class="sub" style="margin:14px 0"><h3 style="margin-top:0">${ic('sevk-tamam')}Teslim kanıtları (POD)</h3>
  ${ords.map(o => { const p = o.pod; if (!p) return `<p><b>${esc(o.no)}</b> ${podTag(o)} <small class="muted">${fdt(o.delivered.t)} · ${esc(o.delivered.who)}${o.delivered.note ? ' · ' + esc(o.delivered.note) : ''}</small></p>`;
    return `<div class="pod-o"><p style="margin:8px 0 4px"><b>${esc(o.no)}</b> · ${esc(o.shipToName || o.customer)} ${podTag(o)} <small class="muted">${fdt(p.t)} · ${esc(p.who)}</small></p>
    <small class="pod-meta">${p.receiver ? '<span>Teslim alan:</span> <b>' + esc(p.receiver.name) + '</b>' + (p.receiver.title ? ' <i>(' + esc(p.receiver.title) + ')</i>' : '') : ''}${p.eApproval ? '<span>E-onay:</span> <b>' + esc(YE.E_APPROVAL[p.eApproval.method]) + '</b> <i>' + esc(p.eApproval.ref) + '</i>' : ''}${p.reason ? '<span>Sebep:</span> <b>' + esc(YE.POD_REASON[p.reason]) + '</b>' : ''}${p.gps ? '<span>Konum:</span> <i>' + p.gps.lat + ', ' + p.gps.lng + (p.gps.acc ? ' (±' + p.gps.acc + ' m)' : '') + '</i>' : '<span style="color:var(--warn)">Konum yok</span>'}${p.note ? '<i>' + esc(p.note) + '</i>' : ''}</small>
    <div class="row" style="gap:10px;margin:4px 0">${p.signature ? ph(p.signature, 'İmza') : ''}${(p.docs || []).map((d, i) => ph(d, 'Belge', i + 1)).join('')}${(p.lines || []).flatMap(l => (l.photos || []).map((d, i) => ph(d, 'Hasar', prod(l.pid).name + ' ' + (i + 1)))).join('')}</div>
    <div class="tbl"><table class="mini"><thead><tr><th>Ürün</th><th>Sipariş</th><th>Araçta</th><th>Teslim</th><th>Hasarlı</th><th>Eksik</th><th>Red</th><th>Fazla</th></tr></thead><tbody>
    ${(p.lines || []).map(l => `<tr><td>${esc(prod(l.pid).name)}</td><td>${l.ordered}</td><td>${l.loaded}</td><td>${l.delivered}</td><td>${l.damaged || ''}</td><td>${l.short || ''}</td><td>${l.refused || ''}</td><td>${l.over || ''}</td></tr>`).join('')}</tbody></table></div></div>`; }).join('')}
  ${fu.length ? `<h3>Takip talepleri</h3><div class="tbl"><table class="mini"><thead><tr><th>No</th><th>Tür</th><th>Sipariş</th><th>Adet</th><th>Durum</th><th></th></tr></thead><tbody>
    ${fu.map(f => `<tr><td><b>${esc(f.no)}</b><br><small class="muted">${fdt(f.t)}</small></td><td>${esc(YE.FOLLOW[f.type] || f.type)}${f.reason ? '<br><small class="muted">' + esc(YE.POD_REASON[f.reason] || f.reason) + '</small>' : ''}</td><td>${esc(f.order)}</td><td>${f.qty}</td>
      <td>${f.status === 'ACIK' ? '<span class="tag t-frg">Açık</span>' : f.status === 'PLANLANDI' ? '<span class="tag t-st">Planlandı</span> <small>' + esc(f.newOrder || '') + '</small>' : '<span class="tag">Kapandı</span>'}${f.closeNote ? '<br><small class="muted">' + esc(f.closeNote) + '</small>' : ''}</td>
      <td>${f.status === 'ACIK' && st.me.role === 'ofis' ? `<div class="row" style="flex-wrap:nowrap">${f.type === 'YENIDEN_TESLIM' ? `<button class="btn sm cta" onclick="followAct(${J(s.id)},${J(f.id)},'replan')">Yeniden planla</button>` : ''}<button class="btn sm" onclick="followAct(${J(s.id)},${J(f.id)},'close')">Kapat</button></div>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : ''}
  ${back && ['KISMI', 'TESLIM_EDILEMEDI'].includes(s.status) && st.me.role === 'ofis' ? `<div class="row" style="margin-top:10px"><button class="btn" onclick="returnIn(${J(s.id)},${back})">${ic('palet')}${back} birimi depoya geri al (İade)</button></div>` : ''}
  </div>`;
}
function followAct(id, fid, decision) {
  const note = prompt(decision === 'replan' ? 'Kalan adetlerle yeni bir “Planlandı” sevkiyatı oluşturulacak. Not (isteğe bağlı):' : 'Takip talebi kapatılacak. Açıklama (zorunlu; ör. tutanak no, müşteriyle mutabakat):', '');
  if (note === null) return; if (decision === 'close' && !note.trim()) return toast('⚠ Açıklama zorunlu.');
  officeAct(id, 'followUp', { fid, decision, note });
}
function returnIn(id, n) {
  const note = prompt(n + ' birim depoya geri alınacak ve sefer “İade” olarak kapanacak. Not (isteğe bağlı):', '');
  if (note === null) return; officeAct(id, 'returnIn', { note });
}

/* ---------- KPI raporu ---------- */
const KPI_COLS = [
  ['shipments', 'Sevkiyat', v => v], ['loadMin', 'Ort. yükleme (dk)', v => v == null ? '—' : fmt(v)], ['fillW', 'Doluluk (ağırlık)', v => v == null ? '—' : pct(v)], ['fillV', 'Doluluk (hacim)', v => v == null ? '—' : pct(v)],
  ['ftr', 'İlk seferde doğru', v => v == null ? '—' : pct(v)], ['otd', 'Zamanında teslim', v => v == null ? '—' : pct(v)], ['waitMin', 'Kapı → yükleme (dk)', v => v == null ? '—' : fmt(v)],
  ['dwellMin', 'Kapı → çıkış (dk)', v => v == null ? '—' : fmt(v)], ['perfect', 'Hasarsız ve tam teslim', v => v == null ? '—' : pct(v)], ['weighDev', 'Kantar sapması', v => v == null ? '—' : pct(v)], ['sealNc', 'Mühür uygunsuzluğu', v => v == null ? '—' : pct(v)]
];
function kpiCard() {
  if (!ui.kq) ui.kq = { by: 'facility' };
  if (!ui.kpi && !ui.kpiBusy) loadKpi();
  return `<div class="card"><div class="card-h"><h2>${ic('grafik')}Operasyon KPI'ları</h2><div class="row"><a class="btn sm ghost" href="/api-docs.html" target="_blank" rel="noopener">KPI tanımları ve API</a></div></div>
  <div id="kpiBox">${kpiBody()}</div></div>`;
}
async function loadKpi() {
  ui.kpiBusy = true;
  const q = new URLSearchParams(Object.entries(ui.kq).filter(([, v]) => v)).toString();
  try { ui.kpi = await api('GET', '/api/kpi?' + q); } catch (e) {} finally { ui.kpiBusy = false; }
  const b = document.getElementById('kpiBox'); if (b) b.innerHTML = kpiBody();
}
function kpiSet(k, v) { ui.kq[k] = v || undefined; loadKpi(); }
function kpiBody() {
  const r = ui.kpi; if (!r) return '<p class="muted">Yükleniyor…</p>';
  const q = ui.kq, d = r.dims || {}, T = r.total || {};
  const sel = (k, lbl) => `<div><label>${lbl}</label><select onchange="kpiSet('${k}',this.value)"><option value="">Tümü</option>${(d[k] || []).map(([v, n]) => `<option value="${esc(v)}" ${q[k] === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`;
  const kp = (lbl, v, sub, bad) => `<div class="kpi"><small>${lbl}</small><b${bad ? ' class="bad"' : ''}>${v}</b><small>${sub || ''}</small></div>`;
  const P = v => v == null ? '—' : pct(v), M = v => v == null ? '—' : fmt(v) + ' dk';
  return `<div class="grid g4 kpi-f">
    <div><label>Başlangıç</label><input type="date" value="${esc(q.from || '')}" onchange="kpiSet('from',this.value)"></div>
    <div><label>Bitiş</label><input type="date" value="${esc(q.to || '')}" onchange="kpiSet('to',this.value)"></div>
    ${sel('facility', 'Depo / tesis')}${sel('dock', 'Rampa')}${sel('shift', 'Vardiya')}${sel('vtype', 'Araç tipi')}${sel('group', 'Ürün grubu')}${sel('customer', 'Müşteri')}
  </div>
  <div class="grid g4" style="margin-top:12px">
    ${kp('Ort. yükleme süresi', M(T.loadMin), T.shipments + ' sevkiyat')}
    ${kp('Araç doluluğu', P(T.fillW) + ' / ' + P(T.fillV), 'ağırlık / hacim')}
    ${kp('İlk seferde doğru yükleme', P(T.ftr), T.ftrN + ' yükleme', T.ftr != null && T.ftr < .9)}
    ${kp('Zamanında teslim', P(T.otd), T.otdN + ' teslimat', T.otd != null && T.otd < .9)}
    ${kp('Araç bekleme', M(T.waitMin), 'kapı → yükleme · kapı → çıkış ' + M(T.dwellMin))}
    ${kp('Hasarsız ve tam teslim', P(T.perfect), T.perfectN + ' sipariş', T.perfect != null && T.perfect < .95)}
    ${kp('Kantar sapması', P(T.weighDev), T.weighN + ' tartım · tolerans ±%' + fmt(r.tolPct || 2), T.weighDev > .05)}
    ${kp('Mühür uygunsuzluğu', P(T.sealNc), T.sealN + ' mühürlü sevkiyat', T.sealNc > 0)}
  </div>
  <div class="row" style="margin:16px 0 8px;justify-content:space-between"><h3 style="margin:0">Kırılım</h3>
    <select style="width:auto" onchange="kpiSet('by',this.value)"><option value="">Kırılım yok (sevkiyat listesi)</option>${Object.entries(YE.KPI_DIMS).map(([k, v]) => `<option value="${k}" ${q.by === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
  ${r.by && r.groups.length ? `<div class="tbl"><table class="mini kpi-t"><thead><tr><th>${esc(YE.KPI_DIMS[r.by])}</th>${KPI_COLS.map(c => `<th>${c[1]}</th>`).join('')}</tr></thead><tbody>
    ${r.groups.map(g => `<tr class="rowlink" onclick="kpiDrill(${J(r.by)},${J(g.key)})" title="Bu kırılımın sevkiyatlarını göster"><td><b>${esc(kpiLabel(r.by, g.key))}</b></td>${KPI_COLS.map(c => `<td>${c[2](g[c[0]])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : r.by ? '<p class="muted">Bu filtrelerde veri yok.</p>' : kpiRows(r.rows)}
  ${r.dockEff && r.dockEff.length ? `<h3 style="margin:16px 0 8px">Rampa verimliliği</h3><div class="tbl"><table class="mini"><thead><tr><th>Rampa</th><th>Sevkiyat</th><th>Ort. yükleme (dk)</th><th>Saatte yüklenen birim</th><th>Kapı → yükleme (dk)</th></tr></thead><tbody>
    ${r.dockEff.map(g => `<tr><td>${esc(kpiLabel('dock', g.key))}</td><td>${g.shipments}</td><td>${g.loadMin == null ? '—' : fmt(g.loadMin)}</td><td>${g.unitsPerHour == null ? '—' : fmt(g.unitsPerHour)}</td><td>${g.waitMin == null ? '—' : fmt(g.waitMin)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
}
function kpiLabel(k, v) { const d = ((ui.kpi || {}).dims || {})[k] || []; const x = d.find(z => z[0] === v); return x ? x[1] : v; }
function kpiDrill(k, v) { ui.kq[k] = v === '—' ? undefined : v; ui.kq.by = undefined; loadKpi(); }
function kpiRows(rows) {
  if (!rows || !rows.length) return '<p class="muted">Bu filtrelerde sevkiyat yok.</p>';
  const yn = v => v == null ? '—' : v ? '✓' : '✗';
  return `<div class="tbl"><table class="mini"><thead><tr><th>Plaka</th><th>Durum</th><th>Tesis</th><th>Vardiya</th><th>Yükleme (dk)</th><th>Doluluk</th><th>İlk seferde doğru</th><th>Zamanında</th><th>Kantar sapması</th><th>Mühür uygunsuz</th><th></th></tr></thead><tbody>
  ${rows.map(x => { const ot = x.orders.filter(o => o.onTime != null); return `<tr><td><b>${esc(x.plate || '—')}</b></td><td>${badge(x.status)}</td><td>${esc(facName(x.facility))}</td><td>${esc(kpiLabel('shift', x.shift))}</td><td>${x.loadMin == null ? '—' : fmt(x.loadMin)}</td>
    <td>${x.fillW == null ? '—' : pct(x.fillW) + ' / ' + pct(x.fillV)}</td><td>${yn(x.ftr)}</td><td>${ot.length ? ot.filter(o => o.onTime).length + '/' + ot.length : '—'}</td><td>${yn(x.weighDev)}</td><td>${yn(x.sealNc)}</td>
    <td>${byId(x.id) ? `<button class="btn sm" onclick="detail(${J(x.id)})">Detay</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>`;
}

/* ---------- ayarlar: entegrasyon, tesisler, vardiyalar ---------- */
function faz3Settings() {
  if (!ui.intg && !ui.intgBusy) loadIntg();
  const S = st.settings || {}, fs = S.facilities || [], sh = S.shifts || [];
  return `<div class="card"><div class="card-h"><h2>${ic('ileri')}Entegrasyon (ERP / WMS / TMS)</h2><a class="btn sm" href="/api-docs.html" target="_blank" rel="noopener">API belgeleri</a></div>
    <p class="muted" style="margin-top:0">Dış sistemler API anahtarıyla bağlanır. Anahtar yalnızca oluşturulduğu anda bir kez gösterilir; sunucuda özeti saklanır. Durum değişikliklerinde webhook ile imzalı (HMAC-SHA256) bildirim gönderilir.<br>Uç noktalar: <code>/api/v1/integrations/…</code></p>
    <div id="intgBox">${intgBody()}</div></div>
  <div class="card"><div class="card-h"><h2>${ic('konum')}Depolar / tesisler</h2></div>
    <p class="muted" style="margin-top:0">Her sevkiyat bir tesise bağlıdır. Ofis kullanıcısı belirli tesislerle sınırlanabilir; API anahtarı da tesis ve müşteriyle kısıtlanabilir. Sevkiyatı olan tesis silinemez, pasif yapılır.</p>
    <form onsubmit="event.preventDefault();saveFacilities(this)"><textarea name="f" rows="${Math.max(3, fs.length + 1)}" placeholder="D1 | Merkez Depo">${esc(fs.map(f => f.id + ' | ' + f.name + (f.active === false ? ' | pasif' : '')).join('\n'))}</textarea>
    <small class="muted">Her satır: KOD | Ad | (pasif)</small><div class="row" style="justify-content:flex-end;margin-top:8px"><button class="btn cta">Kaydet</button></div></form></div>
  <div class="card"><div class="card-h"><h2>${ic('bekliyor')}Vardiyalar</h2></div>
    <p class="muted" style="margin-top:0">KPI raporundaki vardiya kırılımı yükleme başlangıç saatine (İstanbul saati) göre hesaplanır.</p>
    <form onsubmit="event.preventDefault();saveShifts(this)"><textarea name="s" rows="${Math.max(3, sh.length + 1)}" placeholder="Sabah | 06:00 | 14:00">${esc(sh.map(x => x.name + ' | ' + x.start + ' | ' + x.end).join('\n'))}</textarea>
    <small class="muted">Her satır: Ad | başlangıç SS:DD | bitiş SS:DD</small><div class="row" style="justify-content:flex-end;margin-top:8px"><button class="btn cta">Kaydet</button></div></form></div>`;
}
async function loadIntg() {
  ui.intgBusy = true;
  try { ui.intg = await api('GET', '/api/integrations'); } catch (e) {} finally { ui.intgBusy = false; }
  const b = document.getElementById('intgBox'); if (b) b.innerHTML = intgBody();
}
function intgBody() {
  const r = ui.intg; if (!r) return '<p class="muted">Yükleniyor…</p>';
  const ev = Object.entries(r.events || {}), sc = Object.entries(r.scopes || {});
  return `${ui.intgNew ? `<div class="flash warn"><b>Yeni API anahtarı (bir daha gösterilmeyecek):</b><br><code class="mono" style="word-break:break-all">${esc(ui.intgNew)}</code><div class="row" style="margin-top:6px"><button class="btn sm" onclick="navigator.clipboard&&navigator.clipboard.writeText(${J(ui.intgNew)});toast('Kopyalandı')">Kopyala</button><button class="btn sm ghost" onclick="ui.intgNew=null;loadIntg()">Sakladım, gizle</button></div></div>` : ''}
  <h3>API anahtarları</h3>
  <div class="tbl"><table class="mini"><thead><tr><th>Ad</th><th>Önek</th><th>Yetki</th><th>Kısıt</th><th>Son kullanım</th><th>Durum</th><th></th></tr></thead><tbody>
  ${(r.keys || []).map(k => `<tr${k.active ? '' : ' class="dim"'}><td>${esc(k.name)}<br><small class="muted">${esc(k.createdBy || '')} · ${fdt(k.created)}</small></td><td class="mono">${esc(k.prefix)}…</td><td>${k.scopes.map(esc).join(', ')}</td>
    <td><small>${k.customers.length ? 'Müşteri: ' + esc(k.customers.join(', ')) : 'Tüm müşteriler'}${k.facilities.length ? '<br>Tesis: ' + esc(k.facilities.join(', ')) : ''}</small></td><td>${k.lastUsed ? fdt(k.lastUsed) : '—'}</td>
    <td>${k.active ? '<span class="badge b-SEVK">Aktif</span>' : '<span class="badge b-off">İptal</span>'}</td><td>${k.active ? `<button class="btn sm ghost" onclick="revokeKey(${J(k.id)},${J(k.name)})">İptal et</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Anahtar yok.</td></tr>'}
  </tbody></table></div>
  <form class="grid g4" style="margin-top:10px" onsubmit="event.preventDefault();createKey(this)">
    <div><label>Anahtar adı</label><input name="name" required maxlength="60" placeholder="ERP canlı"></div>
    <div><label>Yetki</label>${sc.map(([k, v]) => `<label class="row" style="margin:0;color:var(--ink)" title="${esc(v)}"><input type="checkbox" name="sc" value="${k}" ${k === 'read' ? 'checked' : ''} style="width:auto"> ${esc(k)}</label>`).join('')}</div>
    <div><label>Müşteriler (virgülle; boş = tümü)</label><input name="customers"></div>
    <div><label>Tesisler (kod, virgülle; boş = tümü)</label><input name="facilities"></div>
    <div class="span4 row" style="justify-content:flex-end"><button class="btn cta">${ic('arti')}Anahtar oluştur</button></div>
  </form>
  <h3>Webhook'lar</h3>
  <div class="tbl"><table class="mini"><thead><tr><th>Ad</th><th>Adres</th><th>Olaylar</th><th>Gizli anahtar</th><th>Son sonuç</th><th></th></tr></thead><tbody>
  ${(r.webhooks || []).map(w => `<tr${w.active ? '' : ' class="dim"'}><td>${esc(w.name)}</td><td class="mono"><small>${esc(w.url)}</small></td><td><small>${w.events.map(esc).join('<br>')}</small></td><td class="mono">${esc(w.secret)}</td>
    <td>${w.lastStatus ? (w.lastStatus.ok ? '<span class="tag t-st">' : '<span class="tag t-fr">') + esc(String(w.lastStatus.status || 'hata')) + '</span><br><small class="muted">' + fdt(w.lastStatus.t) + '</small>' : '—'}</td><td><div class="row" style="flex-wrap:nowrap"><button class="btn sm" onclick="testHook(${J(w.id)},this)">Test gönder</button><button class="btn sm ghost" onclick="toggleHook(${J(w.id)},${!w.active})">${w.active ? 'Durdur' : 'Etkinleştir'}</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Webhook yok.</td></tr>'}
  </tbody></table></div>
  ${ui.hookNew ? `<div class="flash warn"><b>Webhook imza anahtarı (bir daha gösterilmeyecek):</b> <code class="mono" style="word-break:break-all">${esc(ui.hookNew)}</code> <button class="btn sm ghost" onclick="ui.hookNew=null;loadIntg()">Gizle</button></div>` : ''}
  <form class="grid g4" style="margin-top:10px" onsubmit="event.preventDefault();createHook(this)">
    <div><label>Ad</label><input name="name" required maxlength="60"></div>
    <div class="span2"><label>Adres (https://…)</label><input name="url" required type="url" maxlength="300"></div>
    <div><label>Müşteriler (virgülle; boş = tümü)</label><input name="customers"></div>
    <div class="span4"><label>Olaylar</label><div class="row">${ev.map(([k, v]) => `<label class="row" style="margin:0;color:var(--ink)" title="${esc(k)}"><input type="checkbox" name="ev" value="${esc(k)}" checked style="width:auto"> ${esc(v)}</label>`).join('')}</div></div>
    <div class="span4 row" style="justify-content:flex-end"><button class="btn cta">${ic('arti')}Webhook ekle</button></div>
  </form>
  ${(r.deliveries || []).length ? `<details style="margin-top:10px"><summary>Son gönderimler (${r.deliveries.length})</summary><table class="mini"><tbody>${r.deliveries.map(d => `<tr><td>${fdt(d.t)}</td><td>${esc(d.event || '')}</td><td>${esc(d.hookName || d.hook || '')}</td><td>${d.ok ? '<span class="tag t-st">' + esc(String(d.status)) + '</span>' : '<span class="tag t-fr">' + esc(String(d.status || d.error || 'hata')) + '</span>'}</td><td>${d.attempt ? 'deneme ' + d.attempt : ''}</td></tr>`).join('')}</tbody></table></details>` : ''}`;
}
const csv = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
async function createKey(f) {
  const r = await apiOk('POST', '/api/integrations/keys', { name: f.name.value, scopes: [...f.querySelectorAll('[name=sc]:checked')].map(x => x.value), customers: csv(f.customers.value), facilities: csv(f.facilities.value).map(x => x.toUpperCase()) });
  if (!r) return; ui.intgNew = r.plain; toast('API anahtarı oluşturuldu.'); loadIntg();
}
async function revokeKey(id, name) {
  if (!confirm(name + ' anahtarı iptal edilsin mi? Bu anahtarla gelen istekler hemen reddedilir; geri alınamaz.')) return;
  if (await apiOk('POST', '/api/integrations/keys/' + id, { active: false })) { toast('Anahtar iptal edildi.'); loadIntg(); }
}
async function createHook(f) {
  const r = await apiOk('POST', '/api/integrations/webhooks', { name: f.name.value, url: f.url.value, customers: csv(f.customers.value), events: [...f.querySelectorAll('[name=ev]:checked')].map(x => x.value) });
  if (!r) return; ui.hookNew = r.hook.secret; toast('Webhook eklendi.'); loadIntg();
}
async function toggleHook(id, active) {
  const w = ((ui.intg || {}).webhooks || []).find(x => x.id === id); if (!w) return;
  if (await apiOk('POST', '/api/integrations/webhooks', { id, active, name: w.name, url: w.url, events: w.events, customers: w.customers })) loadIntg();
}
async function testHook(id, btn) {
  return busy(btn, async () => { try { const r = await api('POST', '/api/integrations/webhooks/' + id + '/test', {}); toast(r.ok ? 'Test bildirimi teslim edildi (' + r.status + ').' : '⚠ Test bildirimi teslim edilemedi: ' + (r.error || r.status)); loadIntg(); } catch (e) {} });
}
async function saveFacilities(f) {
  const list = f.f.value.split('\n').map(l => l.split('|').map(x => x.trim())).filter(a => a[0]).map(a => ({ id: a[0].toUpperCase(), name: a[1] || a[0], active: !/^pasif$/i.test(a[2] || '') }));
  if (await apiOk('POST', '/api/settings/facilities', { facilities: list })) { toast('Tesisler kaydedildi.'); await refresh(); }
}
async function saveShifts(f) {
  const list = f.s.value.split('\n').map(l => l.split('|').map(x => x.trim())).filter(a => a[0]).map(a => ({ name: a[0], start: a[1], end: a[2] }));
  if (await apiOk('POST', '/api/settings/shifts', { shifts: list })) { toast('Vardiyalar kaydedildi.'); await refresh(); }
}
function editFacilities(id) {
  const u = st.users.find(x => x.id === id); if (!u) return; const fs = (st.settings || {}).facilities || [];
  openModal(`<div class="card-h"><h2>${esc(u.name)} · tesis yetkisi</h2><button class="btn" onclick="closeModal()">Vazgeç</button></div>
    <p class="muted" style="margin-top:0">Hiçbiri seçilmezse kullanıcı tüm tesisleri görür. Kısıtlı kullanıcı yalnızca seçili tesislerin sevkiyatlarını, hazırlık alanlarını ve KPI'larını görür.</p>
    <form onsubmit="event.preventDefault();saveUserFac(${J(id)},this)">${fs.map(f => `<label class="row" style="margin:0 0 6px;color:var(--ink)"><input type="checkbox" name="fc" value="${esc(f.id)}" ${(u.facilities || []).includes(f.id) ? 'checked' : ''} style="width:auto"> ${esc(f.id)} · ${esc(f.name)}</label>`).join('')}
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn cta">Kaydet</button></div></form>`);
}
async function saveUserFac(id, f) {
  if (await apiOk('POST', '/api/users/' + id, { facilities: [...f.querySelectorAll('[name=fc]:checked')].map(x => x.value) })) { closeModal(); toast('Tesis yetkisi güncellendi.'); await refresh(); }
}
