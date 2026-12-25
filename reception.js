// =====================================================================
// تبويب «الاستقبال» — لاجتماعات العائلة
// عند وصول الشخص: ابحث عنه، ثم مرّ معه على صفحات قصيرة بالترتيب:
//   1. التأكد من الشخص (للأسماء المتشابهة)   2. بياناته   3. والداه
//   4. زوجاته / زوجها   5. أبناؤه وبناته (وزواجهم وأحفاده)   6. إخوانه (اختياري)
//   7. المراجعة والحفظ — ثم تسليم البطاقة.
// كل التعديلات تُجمع في «مسودة» داخل المتصفح، ولا يُكتب شيء في الشجرة إلا عند «حفظ».
// عند الحفظ يُسجَّل للشخص «آخر تحقق» (verifiedAt / verifiedBy).
// يعتمد على دوال لوحة المدير في admin.js.
// =====================================================================
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => escapeHtml(String(s == null ? '' : s));
  const nrm = s => normalizeArabic(String(s || ''));
  const clone = o => JSON.parse(JSON.stringify(o));
  const isNew = id => String(id).startsWith('n');
  const asId = v => (/^\d+$/.test(String(v)) ? Number(v) : String(v));
  const realP = id => (typeof personsByDisplayIdAdmin !== 'undefined' ? personsByDisplayIdAdmin[String(id)] : null) || null;
  const ownerView = () => !window.AdminRole || window.AdminRole.isOwner();
  const myEmail = () => (auth.currentUser && auth.currentUser.email) || '';

  // ------------------------------------------------------------------
  // المسودة: نسخة قابلة للتعديل من كل شخص نلمسه، وأشخاص جدد بأرقام مؤقتة (n1, n2…)
  // wives / mother: {in: رقم} من العائلة، أو {out: 'العائلة'} من خارجها، أو {raw: نص قديم}
  // ------------------------------------------------------------------
  let D = {}, O = {}, tempN = 1;
  let view = { id: null, step: 0, done: null };
  let openCards = new Set();
  let kidMother = {};
  let bizD = [], bizForm = null;   // أنشطة تجارية تُضاف مع الحفظ، والنموذج المفتوح
  let S = null;                      // حالة النافذة السفلية
  let saving = false;
  let attendance = {}, attendanceUnsub = null;

  function toDraft(p) {
    let mother = null;
    if (p.motherId != null && p.motherId !== '') mother = { in: Number(p.motherId) };
    else if (p.motherName) {
      const m = /^من عائلة (.+)$/.exec(p.motherName);
      mother = m ? { out: m[1].trim() } : { raw: p.motherName };
    }
    return {
      id: Number(p.displayId), docId: p.id, name: p.firstName || '', g: p.gender === 'female' ? 'f' : 'm',
      father: isNumericParent(p.parentKey) ? Number(p.parentKey) : null,
      status: p.status === 'death' ? 'death' : 'alive',
      married: isMarriedAdmin(p),
      phone: ownerView() ? String(p.phone || '') : '',      // الحساب المُضاف لا يرى الرقم: الفارغ = بلا تغيير
      last4: p.phoneLast4 || '',
      wives: [
        ...(Array.isArray(p.spouseLinks) ? p.spouseLinks : []).map(l => ({ in: Number(l.id) })),
        ...personFamiliesAdmin(p).map(f => ({ out: f }))
      ],
      mother,
      verifiedAt: p.verifiedAt || null, verifiedBy: p.verifiedBy || '',
      photo: p.photoURL || ''
    };
  }
  function get(id) {
    if (id == null) return null;
    id = asId(id);
    if (D[id]) return D[id].removed ? null : D[id];
    const r = realP(id);
    if (!r) return null;
    D[id] = toDraft(r); O[id] = clone(D[id]);
    return D[id];
  }
  function resetDraft() { D = {}; O = {}; tempN = 1; openCards = new Set(); kidMother = {}; bizD = []; bizForm = null; }

  const her = d => d.g === 'f';
  const W = (d, m, f) => (her(d) ? f : m);
  const hasPhone = d => !!(String(d.phone || '').replace(/\D/g, '').length >= 5 || (!d.phone && d.last4));
  function chain(d, n) {
    const out = [d.name]; let f = get(d.father), guard = 0;
    while (f && out.length < n && guard++ < 60) { out.push(f.name); f = get(f.father); }
    return out.join(' ');
  }
  function kidsOf(id) {
    const ids = new Set();
    allPersonsAdmin.filter(c => String(c.parentKey) === String(id)).forEach(c => ids.add(Number(c.displayId)));
    Object.values(D).filter(d => isNew(d.id) && !d.removed && String(d.father) === String(id)).forEach(d => ids.add(d.id));
    return [...ids].map(get).filter(Boolean)
      .sort((a, b) => (isNew(a.id) - isNew(b.id)) || (Number(a.id) - Number(b.id)) || String(a.id).localeCompare(String(b.id)));
  }
  const idTag = d => isNew(d.id) ? '<span class="rw-id new">جديد</span>' : `<span class="rw-id">${d.id}</span>`;
  const sameSp = (a, b) => (a.in != null && b.in != null && String(a.in) === String(b.in)) || (a.out && b.out && nrm(a.out) === nrm(b.out));
  function spLabel(w, n) {
    if (!w) return '';
    if (w.in != null) { const x = get(w.in); return x ? chain(x, n || 3) + (isNew(x.id) ? (her(x) ? ' (جديدة)' : ' (جديد)') : '') : '#' + w.in; }
    if (w.out) return 'من عائلة ' + w.out;
    return w.raw || '';
  }
  function phoneShown(d) {
    if (d.phone) return d.phone;
    return d.last4 ? '•••• ' + d.last4 : '';
  }
  function fmtDate(ts) {
    try { const d = ts && ts.toDate ? ts.toDate() : (ts ? new Date(ts) : null); return d ? d.toLocaleDateString('ar-SA-u-nu-latn-ca-gregory', { year: 'numeric', month: 'short', day: 'numeric' }) : ''; }
    catch (e) { return ''; }
  }

  // ------------------------------------------------------------------
  // تعديلات المسودة
  // ------------------------------------------------------------------
  function addSpouse(p, w) {
    if (p.wives.some(x => sameSp(x, w))) return;
    if (her(p)) p.wives = [w]; else p.wives.push(w);
    p.married = true;
    if (w.in != null) {                       // ربط تبادلي داخل المسودة
      const o = get(w.in);
      if (o && !o.wives.some(x => String(x.in) === String(p.id))) { o.wives.push({ in: p.id }); o.married = true; }
    }
  }
  function removeSpouse(p, i) {
    const w = p.wives[i]; if (!w) return;
    p.wives.splice(i, 1);
    if (w.in != null) { const o = get(w.in); if (o) o.wives = o.wives.filter(x => String(x.in) !== String(p.id)); }
  }
  // اختيار الأم يجعلها زوجةً للأب تلقائياً إن لم تكن مسجّلة
  function setMother(c, w) {
    c.mother = w;
    const f = get(c.father);
    if (f) addSpouse(f, w);
  }
  function createDraft(name, g, father) {
    const id = 'n' + (tempN++);
    D[id] = { id, docId: null, name, g, father: asId(father), status: 'alive', married: false, phone: '', last4: '', wives: [], mother: null, verifiedAt: null, verifiedBy: '', photo: '' };
    return D[id];
  }
  function removeDraft(id) {
    kidsOf(id).forEach(k => removeDraft(k.id));
    const d = D[id]; if (!d) return;
    Object.values(D).forEach(x => {                         // فك أي إشارة إليه
      x.wives = x.wives.filter(w => String(w.in) !== String(id));
      if (x.mother && String(x.mother.in) === String(id)) x.mother = null;
    });
    d.removed = true;
  }

  // ------------------------------------------------------------------
  // الخطوات
  // ------------------------------------------------------------------
  function stepsFor(p) {
    const s = [{ k: 'who', t: isNew(p.id) ? 'تسجيل جديد' : 'التأكد من الشخص' }, { k: 'self', t: W(p, 'بياناته', 'بياناتها') }];
    if (get(p.father)) s.push({ k: 'parents', t: W(p, 'والداه', 'والداها') });
    if (p.married) s.push({ k: 'spouse', t: W(p, 'زوجاته', 'زوجها') });
    if (p.married && !her(p)) s.push({ k: 'kids', t: 'أبناؤه وبناته' });
    if (get(p.father)) s.push({ k: 'sibs', t: W(p, 'إخوانه وأخواته', 'إخوانها وأخواتها') });
    if (p.status !== 'death') s.push({ k: 'biz', t: W(p, 'نشاطه التجاري', 'نشاطها التجاري') });
    s.push({ k: 'review', t: 'المراجعة والحفظ' });
    return s;
  }
  function stepMissing(p, k) {
    if (k === 'self') return p.status !== 'death' && !hasPhone(p);
    if (k === 'parents') return !p.mother;
    if (k === 'spouse') return p.married && !p.wives.length;
    if (k === 'kids') return p.wives.length > 0 && kidsOf(p.id).some(c => !c.mother);
    return false;
  }

  // ------------------------------------------------------------------
  // العرض
  // ------------------------------------------------------------------
  function render() {
    const panel = $('rc-panel'); if (!panel) return;
    if (view.done) { panel.innerHTML = doneHtml(); updateCheckinButton(); return; }
    const p = get(view.id);
    if (!p) { panel.innerHTML = emptyHtml(); return; }
    const steps = stepsFor(p);
    if (view.step >= steps.length) view.step = steps.length - 1;
    const st = steps[view.step];
    panel.innerHTML = `
      <div class="rw">
        <div class="rw-stepper">
          <div class="rw-stepper-top"><span class="rw-step-t">${esc(st.t)}</span><span class="rw-step-n">الخطوة ${view.step + 1} من ${steps.length}</span></div>
          <div class="rw-step-who">${esc(chain(p, 3))} · ${idTag(p)}</div>
          <div class="rw-segs">${steps.map((s, i) => `<button type="button" class="${i < view.step ? 'done' : i === view.step ? 'cur' : ''}" data-rw="goto" data-i="${i}" title="${esc(s.t)}" aria-label="${esc(s.t)}">${stepMissing(p, s.k) ? '<span class="dot"></span>' : ''}</button>`).join('')}</div>
          <div class="rw-seglabels">${steps.map((s, i) => `<span class="${i === view.step ? 'cur' : ''}">${esc(s.t.split(' ')[0])}</span>`).join('')}</div>
        </div>
        <div class="rw-page">${pageHtml(p, st.k)}</div>
        ${navHtml(p, st.k)}
      </div>`;
    const af = panel.querySelector('[data-autofocus]');
    if (af) setTimeout(() => af.focus({ preventScroll: true }), 30);
  }
  function emptyHtml() {
    return `<div class="rc-empty"><div class="rc-empty-ico">🎫</div><div><b>ابحث عن الشخص عند وصوله</b></div>
      <div>اكتب رقمه التعريفي أو اسمه، ثم مرّ معه على الصفحات بالترتيب — لا يُحفظ شيء حتى تضغط «حفظ» في آخر صفحة.</div>
      <button type="button" class="btn btn-secondary rc-reg-btn" data-rw="reg">＋ غير مسجّل في الشجرة؟ سجّله الآن</button></div>`;
  }
  function navHtml(p, k) {
    if (k === 'who' && isNew(p.id)) return `<div class="rw-nav"><button type="button" class="btn btn-secondary" data-rw="cancel">إلغاء التسجيل</button><button type="button" class="btn btn-primary rw-grow" data-rw="next">✓ ليس مسجّلاً — تابع</button></div>`;
    if (k === 'who') return `<div class="rw-nav"><button type="button" class="btn btn-secondary" data-rw="cancel">ليس هو</button><button type="button" class="btn btn-primary rw-grow" data-rw="next">✓ نعم، هذا هو — ابدأ</button></div>`;
    if (k === 'review') {
      const n = changeList().length;
      return `<div class="rw-nav"><button type="button" class="btn btn-secondary" data-rw="prev">→ السابق</button><button type="button" class="btn btn-primary rw-grow" data-rw="save" ${saving ? 'disabled' : ''}>${saving ? 'جارٍ الحفظ…' : (n ? `💾 حفظ ${n} تعديل` : '✓ تأكيد بدون تعديل')}</button></div>`;
    }
    return `<div class="rw-nav"><button type="button" class="btn btn-secondary" data-rw="prev">→ السابق</button><button type="button" class="btn btn-primary rw-grow" data-rw="next">${k === 'sibs' || (k === 'biz' && !bizD.length && !bizForm) ? 'تخطي / التالي ←' : 'التالي ←'}</button></div>`;
  }

  function pageHtml(p, k) {
    if (k === 'who') return whoHtml(p);
    if (k === 'self') return `<div class="rw-box">${personFields(p, true)}</div>${p.married ? `<p class="rw-note">${her(p) ? 'زوجها' : 'زوجاته وأبناؤه'} في الصفحات التالية.</p>` : ''}`;
    if (k === 'parents') return parentsHtml(p);
    if (k === 'spouse') return spouseBox(p, true);
    if (k === 'kids') return childrenHtml(p, p, false);
    if (k === 'sibs') return childrenHtml(get(p.father), p, true);
    if (k === 'biz') return bizHtml(p);
    if (k === 'review') return reviewHtml();
    return '';
  }

  function namesakes(p) {
    const r = realP(p.id); if (!r) return [];
    const k3 = x => { const a = ancestorsOfAdmin(x, 2); return a.length < 2 ? null : [x.firstName, a[0].firstName, a[1].firstName].map(nrm).join('|'); };
    const key = k3(r); if (!key) return [];
    const first = nrm(r.firstName);
    return allPersonsAdmin
      .filter(x => x.displayId !== r.displayId && x.gender === r.gender && nrm(x.firstName) === first && k3(x) === key)
      .map(x => get(x.displayId)).filter(Boolean);
  }
  // أقرب جد مسجّل فعلاً (لمعرفة الفرع عند تسجيل شخص جديد)
  function realAncestor(d) { let a = d, n = 0; while (a && isNew(a.id) && n++ < 40) a = get(a.father); return a && !isNew(a.id) ? realP(a.id) : null; }
  // شخص جديد: نعرض اسمه كما سيُسجَّل، ونبحث عن تشابه قد يعني أنه مسجّل باسم قريب
  function regWhoHtml(p) {
    const f = get(p.father), ra = realAncestor(f), head = ra ? branchHeadOf(ra) : null;
    const first = nrm(p.name), fname = f ? nrm(f.name) : '';
    const sameFather = f ? kidsOf(f.id).filter(k => k.id !== p.id && k.g === p.g) : [];
    const similar = allPersonsAdmin.filter(x => (x.gender === 'female' ? 'f' : 'm') === p.g && nrm(x.firstName) === first && String(x.parentKey) !== String(p.father))
      .filter(x => { const a = ancestorsOfAdmin(x, 1)[0]; return a && nrm(a.firstName) === fname; })
      .slice(0, 6).map(x => get(x.displayId)).filter(Boolean);
    return `
      <div class="rw-box rw-newreg">
        <div class="rw-idcard"><div class="rw-newic" aria-hidden="true">🆕</div>
          <div><div class="rw-idname">${esc(chain(p, 6))}</div><span class="rw-id new">${W(p, 'جديد — يأخذ رقمه عند الحفظ', 'جديدة — تأخذ رقمها عند الحفظ')}</span></div></div>
        <div class="rw-facts">
          <div><span>الأب</span><span>${f ? esc(chain(f, 4)) + ' ' + idTag(f) : ''}</span></div>
          <div><span>الفرع</span><span>${head ? 'فرع ' + esc(head.firstName || '') : '—'}</span></div>
        </div>
      </div>
      ${sameFather.length ? `<div class="rw-box"><div class="rw-lbl">${W(p, 'إخوانه', 'أخواتها')} المسجّلون تحت نفس الأب — تأكّد أنه ليس أحدهم باسم مختلف قليلاً:</div>
        ${sameFather.map(t => `<div class="rw-res"><span><b>${esc(t.name)}</b> ${idTag(t)}</span>${isNew(t.id) ? '' : `<button type="button" class="btn btn-secondary btn-sm" data-rw="switch" data-id="${t.id}">${W(p, 'هو هذا', 'هي هذه')}</button>`}</div>`).join('')}</div>` : ''}
      ${similar.length ? `<div class="rw-similar"><div class="rw-similar-t">⚠ يوجد بنفس الاسم واسم الأب في مكان آخر من الشجرة</div>
        <p class="rw-note">ربما سُجّل تحت أب آخر بالخطأ — اسأله عن جده:</p>
        ${similar.map(t => `<div class="rw-res"><span><b>${esc(chain(t, 6))}</b> ${idTag(t)}</span><button type="button" class="btn btn-secondary btn-sm" data-rw="switch" data-id="${t.id}">${W(p, 'هذا هو', 'هذه هي')}</button></div>`).join('')}</div>` : ''}
      <p class="rw-tip">اقرأ عليه اسمه كاملاً كما سيُسجَّل. بعد الصفحات يُحفظ ويأخذ رقمه التعريفي، ثم تطبع بطاقته.</p>`;
  }
  function whoHtml(p) {
    if (isNew(p.id)) return regWhoHtml(p);
    const f = get(p.father), twins = namesakes(p), real = realP(p.id);
    const photo = real ? safeImgSrc(real.photoURL, defaultAvatarAdmin(real.gender)) : '';
    return `
      <div class="rw-box">
        <div class="rw-idcard">
          ${photo ? `<img class="rw-photo" src="${photo}" alt="">` : ''}
          <div><div class="rw-idname">${esc(chain(p, 6))}</div>${idTag(p)} ${p.status === 'death' ? `<span class="rw-note">${W(p, 'متوفى', 'متوفاة')}</span>` : ''}</div>
        </div>
        <div class="rw-facts">
          <div><span>الأب</span><span>${f ? esc(chain(f, 3)) + (f.status === 'death' ? ' (متوفى)' : '') : 'رأس فرع'}</span></div>
          <div><span>الأم</span><span>${p.mother ? esc(spLabel(p.mother, 3)) : '<span class="rw-miss-t">غير مسجّلة</span>'}</span></div>
          <div><span>الفرع</span><span>فرع ${esc((branchHeadOf(realP(p.id) || {}) || {}).firstName || '')}</span></div>
          <div><span>آخر تحقق</span><span>${p.verifiedAt ? esc(fmtDate(p.verifiedAt)) + (p.verifiedBy ? ' · ' + esc(p.verifiedBy) : '') : '<span class="rw-miss-t">لم يُتحقّق من بياناته بعد</span>'}</span></div>
        </div>
      </div>
      ${twins.length ? `
      <div class="rw-similar">
        <div class="rw-similar-t">⚠ يوجد ${twins.length === 1 ? 'شخص آخر' : twins.length + ' أشخاص'} بنفس الاسم الثلاثي</div>
        <p class="rw-note">اسأله عن اسم جده الثاني أو أمه للتأكد:</p>
        ${twins.map(t => `<div class="rw-res"><span><b>${esc(chain(t, 6))}</b> ${idTag(t)}<small>${t.mother ? 'الأم: ' + esc(spLabel(t.mother)) : ''}</small></span><button type="button" class="btn btn-secondary btn-sm" data-rw="switch" data-id="${t.id}">هذا هو</button></div>`).join('')}
      </div>` : ''}
      <p class="rw-tip">اقرأ عليه اسمه كاملاً واسم أمه قبل أي تعديل — هذا يمنع تحديث بيانات شخص آخر بالخطأ.</p>
      <div class="rw-tools">
        <button type="button" class="btn btn-secondary btn-sm" data-rw="checkin" id="rc-checkin"></button>
        <button type="button" class="btn btn-secondary btn-sm" data-rw="photo">📷 الصورة وتصحيح الاسم</button>
      </div>`;
  }

  function phoneInput(d, label) {
    const hint = (!ownerView() && d.last4 && !d.phone) ? `•••• ${d.last4} — اكتب رقماً جديداً لتغييره` : '05xxxxxxxx';
    return `<input class="rw-inp" type="tel" dir="ltr" inputmode="tel" placeholder="${esc(hint)}" value="${esc(d.phone)}" data-phone="${d.id}" aria-label="${esc(label || 'الجوال')}">`;
  }
  function segHtml(d, f, opts, cur) {
    return `<div class="rw-seg" data-seg="${f}" data-id="${d.id}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${String(cur) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  }
  function personFields(d, big) {
    return `
      <div class="rw-fields">
        <label class="rw-field"><span class="rw-lbl">رقم الجوال${d.status === 'death' ? ' (لا يلزم)' : ''}</span>${phoneInput(d)}</label>
        <div class="rw-grid2">
          <div class="rw-field"><span class="rw-lbl">الحالة</span>${segHtml(d, 'status', [['alive', W(d, 'حي', 'حية')], ['death', W(d, 'متوفى', 'متوفاة')]], d.status)}</div>
          <div class="rw-field"><span class="rw-lbl">الحالة الاجتماعية</span>${segHtml(d, 'married', [['0', W(d, 'غير متزوج', 'غير متزوجة')], ['1', W(d, 'متزوج', 'متزوجة')]], d.married ? '1' : '0')}</div>
        </div>
      </div>`;
  }
  function liteFields(d) {
    return `<div class="rw-grid2">${phoneInput(d, 'جوال ' + d.name)}${segHtml(d, 'status', [['alive', W(d, 'حي', 'حية')], ['death', W(d, 'متوفى', 'متوفاة')]], d.status)}</div>`;
  }

  // الوالدان: الأب، ثم زوجات الأب كقائمة واحدة يُختار منها «أمه».
  // إن لم تكن للأب زوجات مسجّلة تُضاف هنا (من الماجد — حتى لو غير مسجّلة في الشجرة — أو من عائلة أخرى)
  function addedNow(owner, w) { return !O[owner.id] || !O[owner.id].wives.some(x => sameSp(x, w)); }
  function parentsHtml(p) {
    const f = get(p.father);
    const m = p.mother && p.mother.in != null ? get(p.mother.in) : null;
    const inList = !!(p.mother && f.wives.some(w => sameSp(w, p.mother)));
    const mfa = m ? get(m.father) : null;
    const wifeRow = (w, i) => {
      const on = !!(p.mother && sameSp(p.mother, w)), x = w.in != null ? get(w.in) : null;
      const src = w.in != null ? (x && isNew(x.id) ? 'من الماجد · تُضاف للشجرة الآن' : 'من الماجد') : 'من خارج العائلة';
      return `<div class="rw-wife ${on ? 'on' : ''}">
          <button type="button" class="rw-wife-pick" data-rw="mother-wife" data-id="${p.id}" data-i="${i}" aria-pressed="${on}">
            <span class="rw-radio" aria-hidden="true"></span>
            <span class="rw-wife-name"><b>${esc(spLabel(w, 3))}</b><small>${esc(src)}${addedNow(f, w) ? ' · <i>أُضيفت الآن</i>' : ''}</small></span>
            ${on ? `<span class="rw-wife-tag">${W(p, 'أمه', 'أمها')}</span>` : ''}
          </button>
          ${addedNow(f, w) ? `<button type="button" class="rw-x" data-rw="rm-sp" data-id="${f.id}" data-i="${i}" aria-label="إزالة">✕</button>` : ''}
          ${x && !isNew(x.id) ? idTag(x) : ''}
        </div>`;
    };
    return `
      <div class="rw-box">
        <div class="rw-box-h"><span class="rw-box-t">👤 الأب: ${esc(chain(f, 3))}</span>${idTag(f)}</div>
        ${liteFields(f)}
      </div>
      <div class="rw-box">
        <div class="rw-box-h"><span class="rw-box-t">👩 ${W(p, 'أمه', 'أمها')}</span>${p.mother ? '<span class="rw-ok">✓ محددة</span>' : '<span class="rw-miss">ناقص</span>'}</div>
        ${f.wives.length ? `
          <div class="rw-lbl">${f.wives.length > 1 ? `زوجات ${esc(f.name)} (${f.wives.length}) — اضغط على ${W(p, 'أمه', 'أمها')}` : `زوجة ${esc(f.name)} — اضغط عليها إن كانت ${W(p, 'أمه', 'أمها')}`}</div>
          <div class="rw-wives">${f.wives.map(wifeRow).join('')}</div>`
        : `<div class="rw-emptybox"><b>لا توجد زوجات مسجّلة لـ ${esc(chain(f, 2))}.</b><br>أضف ${W(p, 'أمه', 'أمها')} هنا: تُسجَّل زوجةً لأبيه و${W(p, 'أمّاً له', 'أمّاً لها')} في خطوة واحدة.</div>`}
        ${p.mother && !inList ? `<div class="rw-wives"><div class="rw-wife on"><span class="rw-wife-pick"><span class="rw-radio" aria-hidden="true"></span><span class="rw-wife-name"><b>${esc(spLabel(p.mother, 3))}</b><small>مسجّلة سابقاً كنص — اخترها من القائمة أو أضفها لربطها بشكل صحيح</small></span></span></div></div>` : ''}
        <div class="rw-addrow">
          ${!inList ? `<button type="button" class="btn btn-primary rw-grow" data-rw="sheet" data-kind="mother" data-id="${p.id}">＋ ${f.wives.length ? W(p, 'أمه ليست بينهن — أضفها', 'أمها ليست بينهن — أضفها') : W(p, 'إضافة أمه', 'إضافة أمها')}</button>` : ''}
          <button type="button" class="btn btn-secondary ${inList ? 'rw-grow' : ''}" data-rw="sheet" data-kind="spouse" data-id="${f.id}">＋ ${f.wives.length ? 'زوجة أخرى لأبيه' : 'زوجة لأبيه (ليست أمه)'}</button>
        </div>
        <p class="rw-note">من الماجد وغير مسجّلة في الشجرة؟ اختر «من الماجد» ثم «أضفها الآن»: تُسجَّل تحت أبيها في فرعه، ثم تُربط زوجةً لأبيه و${W(p, 'أمّاً له', 'أمّاً لها')}.</p>
        ${m ? `<div class="rw-sub"><span class="rw-lbl">بيانات ${W(p, 'أمه', 'أمها')}: ${esc(chain(m, 5))} ${idTag(m)}${mfa ? '' : ''}</span>${liteFields(m)}</div>` : ''}
      </div>`;
  }

  function spouseBox(p, big) {
    const list = p.wives;
    const chips = `
      <div class="rw-chips">
        ${list.map((w, i) => `<span class="rw-chip on">${esc(spLabel(w))}<button type="button" class="rw-x" data-rw="rm-sp" data-id="${p.id}" data-i="${i}" aria-label="إزالة">✕</button></span>`).join('')}
        ${her(p) && list.length ? '' : `<button type="button" class="rw-chip add" data-rw="sheet" data-kind="spouse" data-id="${p.id}">+ ${her(p) ? 'إضافة الزوج' : (list.length ? 'زوجة أخرى' : 'إضافة زوجة')}</button>`}
      </div>`;
    if (!big) return `<div class="rw-sub"><span class="rw-lbl">💍 ${W(p, 'زوجاته', 'زوجها')}</span>${chips}</div>`;
    return `
      <div class="rw-box">
        <div class="rw-box-h"><span class="rw-box-t">💍 ${W(p, 'الزوجات', 'الزوج')}</span>${p.married && !list.length ? '<span class="rw-miss">ناقص</span>' : ''}</div>
        ${chips}
        <p class="rw-note">${her(p) ? 'من الماجد: يُربط بها تلقائياً. من خارجها: اسم عائلته.' : 'من الماجد: ابحث عنها أو أضفها في مكانها. من خارجها: اسم عائلتها.'}</p>
      </div>
      ${list.filter(w => w.in != null).map(w => { const x = get(w.in); return x ? `<div class="rw-box"><div class="rw-box-h"><span class="rw-box-t">${esc(chain(x, 3))}</span>${idTag(x)}</div>${liteFields(x)}</div>` : ''; }).join('')}`;
  }

  function addBar(parent, sibs, small) {
    return `
      <div class="rw-addbar">
        <input class="rw-inp" id="rw-add-${parent.id}" placeholder="${small ? 'اسم ابنه أو ابنته' : 'الاسم الأول'}" autocomplete="off" aria-label="الاسم" ${small ? '' : 'data-autofocus'}>
        <button type="button" class="btn rw-btn-m" data-rw="add-kid" data-pid="${parent.id}" data-g="m">+ ${sibs ? 'أخ' : 'ابن'}</button>
        <button type="button" class="btn rw-btn-f" data-rw="add-kid" data-pid="${parent.id}" data-g="f">+ ${sibs ? 'أخت' : 'ابنة'}</button>
      </div>`;
  }
  function motherPick(parent, labelPrefix) {
    const wives = parent.wives;
    if (!wives.length) return '';
    const mi = kidMother[parent.id] != null ? kidMother[parent.id] : (wives.length === 1 ? 0 : null);
    return `<div class="rw-chips">${wives.map((w, i) => `<button type="button" class="rw-chip ${mi === i ? 'on' : ''}" data-rw="kid-mother" data-pid="${parent.id}" data-i="${i}">${labelPrefix || ''}${esc(spLabel(w))}</button>`).join('')}</div>`;
  }
  function childrenHtml(parent, me, sibs) {
    const list = kidsOf(parent.id).filter(c => !sibs || c.id !== me.id);
    return `
      ${sibs ? '<p class="rw-tip">اختياري: إن كان إخوانه حاضرين فسيحدّثون بياناتهم بأنفسهم. يمكنك «تخطي».</p>' : ''}
      <div class="rw-box">
        <div class="rw-box-h"><span class="rw-box-t">${sibs ? '+ إضافة أخ أو أخت' : '+ إضافة ابن أو ابنة'}</span></div>
        ${parent.wives.length
          ? `<span class="rw-lbl">الأم ${parent.wives.length > 1 ? '— اخترها قبل الإضافة' : ''}</span>${motherPick(parent)}`
          : `<p class="rw-note rw-miss-t">لم تُسجَّل ${sibs ? 'زوجات للأب — حدّدهن في صفحة الوالدين' : 'زوجة — أضفها في الصفحة السابقة'} لتحديد الأم.</p>`}
        ${addBar(parent, sibs, false)}
        <p class="rw-note">اكتب الاسم ثم اضغط الزر المناسب — الزر يحدّد ${sibs ? 'أخ أو أخت' : 'ابن أو ابنة'}.</p>
      </div>
      <div class="rw-lbl">${sibs ? 'الإخوة والأخوات' : 'الأبناء والبنات'} (${list.length}) — اضغط على أي اسم لإكمال بياناته</div>
      <div class="rw-people">${list.length ? list.map(c => personCard(c, parent)).join('') : '<div class="rw-empty">لا يوجد مسجّلون بعد.</div>'}</div>`;
  }
  function cardMissing(c, parent) {
    const m = [];
    if (c.status !== 'death' && !hasPhone(c)) m.push('الجوال');
    if (!c.mother && parent && parent.wives.length) m.push('الأم');
    if (c.married && !c.wives.length) m.push(W(c, 'الزوجة', 'الزوج'));
    return m;
  }
  function personCard(c, parent) {
    const open = openCards.has(String(c.id));
    const miss = cardMissing(c, parent);
    const grand = !her(c) ? kidsOf(c.id) : [];
    const sum = [
      c.mother ? 'الأم: ' + spLabel(c.mother, 2) : '',
      phoneShown(c) ? '📞 ' + phoneShown(c) : '',
      c.status === 'death' ? W(c, 'متوفى', 'متوفاة') : '',
      c.married ? (c.wives.length ? W(c, 'زوجاته: ', 'زوجها: ') + c.wives.map(w => spLabel(w, 2)).join('، ') : W(c, 'متزوج', 'متزوجة')) : '',
      grand.length ? 'أبناؤه: ' + grand.map(g => g.name).join('، ') : ''
    ].filter(Boolean).join(' · ');
    return `
      <div class="rw-card ${open ? 'open' : ''} ${isNew(c.id) ? 'isnew' : ''}">
        <button type="button" class="rw-card-h" data-rw="toggle" data-id="${c.id}" aria-expanded="${open}">
          <span><span class="rw-card-n">${her(c) ? '👧' : '👦'} ${esc(c.name)}</span> ${idTag(c)}<span class="rw-card-s">${esc(sum || 'اضغط لإكمال البيانات')}</span></span>
          <span class="rw-card-m">${miss.length ? `<span class="rw-miss">ينقص ${miss.length}</span>` : ''}<span class="rw-chev" aria-hidden="true">▾</span></span>
        </button>
        ${open ? `
        <div class="rw-card-b">
          ${parent && parent.wives.length ? `<div class="rw-field"><span class="rw-lbl">الأم</span><div class="rw-chips">${parent.wives.map((w, i) => `<button type="button" class="rw-chip ${c.mother && sameSp(c.mother, w) ? 'on' : ''}" data-rw="card-mother" data-id="${c.id}" data-i="${i}">${esc(spLabel(w))}</button>`).join('')}</div></div>` : ''}
          ${personFields(c, false)}
          ${c.married ? spouseBox(c, false) : ''}
          ${c.married && !her(c) ? `
          <div class="rw-sub">
            <span class="rw-lbl">👶 أبناء ${esc(c.name)} وبناته (${grand.length})</span>
            ${grand.length ? `<div class="rw-chips">${grand.map(g => `<span class="rw-chip">${her(g) ? '👧' : '👦'} ${esc(g.name)} ${isNew(g.id) ? '<span class="rw-id new">جديد</span>' : ''}${isNew(g.id) ? `<button type="button" class="rw-x" data-rw="rm-new" data-id="${g.id}" aria-label="حذف">✕</button>` : ''}</span>`).join('')}</div>` : ''}
            ${c.wives.length > 1 ? motherPick(c, 'أمهم: ') : ''}
            ${addBar(c, false, true)}
            <p class="rw-note">لتفاصيل أحفاده (جوال، زواج) افتح ${esc(c.name)} نفسه في الاستقبال.</p>
          </div>` : ''}
          ${isNew(c.id) ? `<button type="button" class="rw-remove" data-rw="rm-new" data-id="${c.id}">✕ حذف — أُضيف بالخطأ</button>` : ''}
        </div>` : ''}
      </div>`;
  }

  // ------------------------------------------------------------------
  // النشاط التجاري: يُسأل عنه في الاستقبال، والمالك ورقم التواصل يُعبَّآن تلقائياً من الشخص نفسه
  // ------------------------------------------------------------------
  const BX_T = { location: { icon: '📍', title: 'موقع المحل', add: '📍 موقع المحل' }, store: { icon: '🛒', title: 'المتجر الإلكتروني', add: '🛒 موقع المتجر' }, other: { icon: '📝', title: 'أخرى', add: '➕ أخرى' } };
  // قائمة المجال: نفس قائمة «العلامات التجارية» مع البحث وإمكانية كتابة مجال جديد
  function catListHtml(v) {
    const cats = typeof BUSINESS_CATEGORIES_ADMIN !== 'undefined' ? BUSINESS_CATEGORIES_ADMIN : [];
    const q = String(v || '').trim().toLowerCase();
    let h = cats.filter(c => !q || c.toLowerCase().includes(q)).map(c => `<div class="cat-combo-item" data-rw="biz-cat" data-v="${esc(c)}">${esc(c)}</div>`).join('');
    if (q && !cats.some(c => c.toLowerCase() === q)) h += `<div class="cat-combo-item" data-rw="biz-cat" data-v="${esc(String(v).trim())}"><span class="cci-new">➕ استخدام: «${esc(String(v).trim())}»</span></div>`;
    return h || '<div class="cat-combo-item" style="color:var(--muted);cursor:default;">لا نتائج — اكتب مجالاً جديداً</div>';
  }
  function showCats(open) {
    const l = $('rw-catlist'), i = $('rw-cat'); if (!l || !i) return;
    if (open) { l.innerHTML = catListHtml(i.value); l.style.display = 'block'; } else l.style.display = 'none';
  }
  const canWriteBiz = () => ownerView() || !!(window.AdminRole && (window.AdminRole.canTab('biz') || window.AdminRole.canTab('requests')));
  const knownPhone = d => (String(d.phone || '').replace(/\D/g, '').length >= 5 ? d.phone : '');
  function bizHtml(p) {
    const mine = isNew(p.id) ? [] : (typeof allBusinessesAdmin !== 'undefined' ? allBusinessesAdmin : []).filter(b => String(b.ownerId) === String(p.id));
    const f = bizForm;
    const ph = knownPhone(p);
    return `
      <div class="rw-box">
        <div class="rw-box-h"><span class="rw-box-t">🏷️ هل ${W(p, 'لديه', 'لديها')} علامة تجارية أو نشاط تجاري؟</span></div>
        <p class="rw-note">مشروع، متجر، مكتب، حساب يبيع فيه… يُعرض في «العلامات التجارية لأبناء العائلة» في الموقع.</p>
        ${mine.length ? `<div class="rw-lbl">مسجّل ${W(p, 'له', 'لها')} في الموقع:</div><div class="rw-chips">${mine.map(b => `<span class="rw-chip">✓ ${esc(b.bizName || '')}${b.category ? ' · ' + esc(b.category) : ''}</span>`).join('')}</div>` : ''}
        ${bizD.length ? `<div class="rw-lbl">سيُضاف عند الحفظ:</div>${bizD.map((b, i) => `
          <div class="rw-bizrow">${b.logo ? `<img src="${b.logo}" alt="">` : `<span class="rw-bizph">${esc((b.name || '؟').trim().charAt(0))}</span>`}
            <span><b>${esc(b.name)}</b><small>${esc(b.cat)}${b.phone ? ' · 📞 ' + esc(b.phone) : ''}${b.logo ? '' : ' · بدون شعار'}${(b.extras || []).length && window.BizExtras ? ' · ' + esc(BizExtras.summary(b.extras)) : ''}</small></span>
            <button type="button" class="rw-x" data-rw="biz-rm" data-i="${i}" aria-label="حذف">✕</button></div>`).join('')}` : ''}
        ${!f ? `<div class="rw-addrow">
            ${bizD.length || mine.length ? '' : `<button type="button" class="btn btn-secondary" data-rw="next">لا</button>`}
            <button type="button" class="btn btn-primary rw-grow" data-rw="biz-new">＋ ${bizD.length || mine.length ? 'نشاط آخر' : 'نعم — أضف نشاطه'}</button>
          </div>` : `
        <div class="rw-bizform">
          <label class="rw-field"><span class="rw-lbl">اسم النشاط أو العلامة <span class="rw-req">*</span></span><input class="rw-inp" data-bizf="name" value="${esc(f.name)}" placeholder="مثل: مطعم الأصالة" autocomplete="off" ${f.name ? '' : 'data-autofocus'}></label>
          <div class="rw-field"><span class="rw-lbl">مجال النشاط <span class="rw-req">*</span></span>
            <div class="cat-combo"><input class="cat-combo-input" data-bizf="cat" id="rw-cat" value="${esc(f.cat)}" placeholder="ابحث أو اكتب مجال النشاط" autocomplete="off"><span class="cat-combo-caret">▾</span><div class="cat-combo-list" id="rw-catlist"></div></div></div>
          <label class="rw-field"><span class="rw-lbl">رقم التواصل للنشاط <span class="rw-req">*</span></span>
            <input class="rw-inp" type="tel" dir="ltr" inputmode="tel" data-bizf="phone" value="${esc(f.phone)}" placeholder="05xxxxxxxx">
            <span class="rw-note">${ph ? (f.phone === ph ? '✓ عُبّئ تلقائياً من جواله — غيّره إن كان للنشاط رقم آخر.' : `<button type="button" class="rw-link" data-rw="biz-ph">استخدام جواله ${esc(ph)}</button>`) : (p.last4 ? `رقمه المسجّل (•••• ${esc(p.last4)}) مخفي عنك — اكتب رقم النشاط.` : 'اكتب رقم النشاط.')}</span></label>
          <div class="rw-field"><span class="rw-lbl">المالك</span><div class="rw-chosen"><span><b>${esc(chain(p, 4))}</b> · ${idTag(p)}</span><span class="rw-note">تلقائياً</span></div></div>
          <div class="rw-field"><span class="rw-lbl">الشعار (اختياري)</span>
            <div class="rw-logo">${f.logo ? `<img src="${f.logo}" alt=""><button type="button" class="rw-link" data-rw="biz-logo-rm">إزالة</button>` : ''}
              <label class="btn btn-secondary btn-sm rw-filebtn">📷 ${f.logo ? 'تغيير' : 'إضافة صورة'}<input type="file" accept="image/*" data-bizf="logo" hidden></label></div>
            <span class="rw-note">يمكن إضافته لاحقاً من تبويب «العلامات التجارية».</span></div>
          <div class="rw-field"><span class="rw-lbl">موقع المحل والمتجر الإلكتروني (اختياري)</span>
            ${(f.extras || []).map((x, i) => `
              <div class="bx-row"><div class="bx-row-head"><span class="bx-row-title">${BX_T[x.type].icon} ${BX_T[x.type].title}</span><button type="button" class="bx-remove" data-rw="biz-x-rm" data-i="${i}" aria-label="حذف">✕</button></div>
                <div class="bx-fields">
                  ${x.type !== 'store' ? `<input class="rw-inp" data-bx="${i}" data-k="label" value="${esc(x.label)}" placeholder="${x.type === 'location' ? 'اسم الفرع (اختياري) — مثال: فرع الهفوف' : 'اسم المعلومة — مثال: حساب إنستقرام'}">` : ''}
                  <input class="rw-inp" data-bx="${i}" data-k="value" value="${esc(x.value)}" ${x.type === 'other' ? 'dir="auto"' : 'dir="ltr" inputmode="url"'} placeholder="${x.type === 'location' ? 'https://maps.app.goo.gl/...' : (x.type === 'store' ? 'https://example.com' : 'القيمة — رقم أو رابط أو اسم حساب')}">
                </div></div>`).join('')}
            <div class="bx-add-btns">${Object.keys(BX_T).map(t => `<button type="button" class="bx-add" data-rw="biz-x-add" data-t="${t}">${BX_T[t].add}</button>`).join('')}</div>
          </div>
          ${f.err ? `<p class="rw-miss-t">${esc(f.err)}</p>` : ''}
          <div class="rw-row"><button type="button" class="btn btn-secondary" data-rw="biz-cancel">إلغاء</button><button type="button" class="btn btn-primary rw-grow" data-rw="biz-ok">✓ إضافة النشاط</button></div>
        </div>`}
        <p class="rw-note">${canWriteBiz() ? 'يظهر في الموقع مباشرة بعد الحفظ.' : 'يُرسل عند الحفظ للمراجعة في تبويب «الطلبات»، ثم يظهر في الموقع بعد الموافقة.'} الروابط والموقع وغيرها تُضاف لاحقاً من تبويب «العلامات التجارية».</p>
      </div>`;
  }
  // يحفظ النموذج المفتوح في القائمة؛ quiet = عند «التالي» (لا يُزعج إن كان فارغاً)
  function commitBizForm(quiet) {
    const f = bizForm; if (!f) return true;
    const name = f.name.trim(), cat = f.cat.trim(), phone = f.phone.trim();
    if (quiet && !name && !cat) { bizForm = null; return true; }
    const miss = [!name && 'اسم النشاط', !cat && 'المجال', String(phone).replace(/\D/g, '').length < 5 && 'رقم التواصل'].filter(Boolean);
    if (miss.length) { f.err = 'ينقص: ' + miss.join('، '); render(); return false; }
    if (bizD.some(b => nrm(b.name) === nrm(name))) { f.err = 'هذا النشاط مضاف مسبقاً في القائمة.'; render(); return false; }
    const extras = [];
    for (const x of (f.extras || [])) {
      const label = String(x.label || '').trim(), raw = String(x.value || '').trim();
      if (!label && !raw) continue;
      if (x.type !== 'other') {
        const url = window.BizExtras ? BizExtras.normalizeUrl(raw) : raw;
        if (!url) { f.err = `رابط «${BX_T[x.type].title}» غير صحيح — الصق رابطاً كاملاً أو احذفه.`; render(); return false; }
        extras.push({ type: x.type, label: x.type === 'location' ? label : '', value: url });
      } else {
        if (!label || !raw) { f.err = 'في «أخرى»: اكتب اسم المعلومة وقيمتها معاً، أو احذفها.'; render(); return false; }
        extras.push({ type: 'other', label, value: raw });
      }
    }
    bizD.push({ name, cat, phone, logo: f.logo || '', extras: window.BizExtras ? BizExtras.sanitize(extras) : extras });
    bizForm = null; return true;
  }

  // ------------------------------------------------------------------
  // التغييرات (للمراجعة وللحفظ)
  // ------------------------------------------------------------------
  // حقول Firestore المستخرجة من المسودة (مع تحويل الأرقام المؤقتة إلى الحقيقية عند الحفظ)
  function fieldsOf(d, map) {
    const rm = v => (map && map[v] != null ? map[v] : v);
    const links = d.wives.filter(w => w.in != null && !isNew(rm(w.in))).map(w => ({ id: Number(rm(w.in)), name: (get(w.in) || {}).name || '' }));
    const fams = d.wives.filter(w => w.out).map(w => w.out);
    let motherId = null, motherName = '';
    if (d.mother) {
      if (d.mother.in != null) { if (!isNew(rm(d.mother.in))) { motherId = Number(rm(d.mother.in)); motherName = (get(d.mother.in) || {}).name || ''; } }
      else if (d.mother.out) motherName = 'من عائلة ' + d.mother.out;
      else if (d.mother.raw) motherName = d.mother.raw;
    }
    return { status: d.status, maritalStatus: d.married ? 'married' : 'single', spouseLinks: links, spouseFamilies: fams, motherId, motherName };
  }
  const phoneChanged = d => !isNew(d.id) && O[d.id] && String(d.phone || '') !== String(O[d.id].phone || '');

  function changeList() {
    const out = [];
    const touched = Object.values(D).filter(d => !d.removed);
    touched.filter(d => isNew(d.id)).forEach(d => {
      const f = get(d.father);
      const bits = [d.mother ? 'الأم: ' + spLabel(d.mother, 2) : '', d.phone ? '📞 ' + d.phone : '', d.status === 'death' ? W(d, 'متوفى', 'متوفاة') : '',
        d.married ? W(d, 'متزوج', 'متزوجة') + (d.wives.length ? ' — ' + d.wives.map(w => spLabel(w, 2)).join('، ') : '') : ''].filter(Boolean);
      const main = String(d.id) === String(view.id);
      out.push({ add: true, who: f ? chain(f, 2) : '', text: `${main ? '🆕 تسجيل' : 'إضافة'} ${W(d, 'ابن', 'ابنة')}: «${d.name}»${bits.length ? ' — ' + bits.join(' — ') : ''}` });
    });
    touched.filter(d => !isNew(d.id) && O[d.id]).forEach(d => {
      const o = O[d.id], who = chain(d, 2) + ' (' + d.id + ')';
      if (phoneChanged(d)) out.push({ who, text: '📞 الجوال: ' + (d.phone || 'حذف') });
      if (d.status !== o.status) out.push({ who, text: d.status === 'death' ? '🕊️ ' + W(d, 'متوفى', 'متوفاة') : 'على قيد الحياة' });
      if (d.married !== o.married) out.push({ who, text: d.married ? '💍 ' + W(d, 'متزوج', 'متزوجة') : W(d, 'غير متزوج', 'غير متزوجة') });
      d.wives.filter(w => !o.wives.some(x => sameSp(x, w))).forEach(w => out.push({ who, text: `💍 ${W(d, 'زوجة', 'الزوج')}: ${spLabel(w, 3)}` }));
      o.wives.filter(w => !d.wives.some(x => sameSp(x, w))).forEach(w => out.push({ who, text: `✕ إزالة ${spLabel(w, 2)}` }));
      if (JSON.stringify(d.mother) !== JSON.stringify(o.mother)) out.push({ who, text: '👩 الأم: ' + (spLabel(d.mother, 3) || 'غير محددة') });
    });
    const main = get(view.id);
    bizD.forEach(b => out.push({ add: true, who: main ? chain(main, 2) : '', text: `🏷️ نشاط تجاري: «${b.name}» — ${b.cat} — 📞 ${b.phone}${b.logo ? '' : ' — بدون شعار'}${canWriteBiz() ? '' : ' (للمراجعة)'}` }));
    return out;
  }
  function reviewHtml() {
    const ch = changeList();
    if (!ch.length) return `<div class="rw-box"><p class="rw-note">لم يتغيّر شيء. عند التأكيد يُسجَّل أنه تم التحقق من بياناته اليوم.</p></div>`;
    const groups = {};
    ch.forEach(c => { const k = c.add ? 'إضافات جديدة' : c.who; (groups[k] = groups[k] || []).push(c); });
    return `<p class="rw-tip">اقرأ التعديلات على الشخص قبل الحفظ — ${ch.length} تعديل.</p>` +
      Object.entries(groups).map(([k, arr]) => `<div class="rw-rgroup"><div class="rw-rgroup-t">${esc(k)}</div><ul>${arr.map(c => `<li class="${c.add ? 'add' : ''}"><span>${c.add ? '➕' : '•'}</span><span>${esc(c.add ? c.who + ' ← ' + c.text : c.text)}</span></li>`).join('')}</ul></div>`).join('');
  }
  function waLink(phone, text) {
    const n = typeof toWhatsAppNumberAdmin === 'function' ? toWhatsAppNumberAdmin(phone) : '';
    return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : '';
  }
  function doneHtml() {
    const s = view.done;
    const site = location.origin + location.pathname.replace(/admin\.html$/, '');
    const msg = `${s.isReg ? 'أهلاً وسهلاً، تم تسجيلك في شجرة عائلة الماجد.' : 'شكراً لتحديث بياناتك في شجرة عائلة الماجد.'}\n${s.first}، رقمك التعريفي: ${s.mainId}\nالشجرة: ${site}`;
    const wa = s.phone ? waLink(s.phone, msg) : '';
    return `
      <div class="rw rw-done">
        <div class="rw-done-ic">✓</div>
        <div class="rw-done-t">${s.isReg ? 'تم التسجيل في الشجرة' : (s.count ? `حُفظ ${s.count} تعديل` : 'تم التحقق من البيانات')}</div>
        <p class="rw-note">${esc(s.name)} — سُجّل أنه تم التحقق من بياناته اليوم.</p>
        ${s.isReg && s.mainId != null ? `<div class="rw-bigid"><span>الرقم التعريفي</span><b>${s.mainId}</b><small>اكتبه له أو اطبع بطاقته الآن</small></div>` : ''}
        ${s.ids.filter(x => !s.isReg || String(x.id) !== String(s.mainId)).length ? `<p class="rw-note">الأشخاص الجدد وأرقامهم: ${s.ids.filter(x => !s.isReg || String(x.id) !== String(s.mainId)).map(x => `${esc(x.name)} <b>${x.id}</b>`).join('، ')}</p>` : ''}
        ${(s.biz || []).length ? `<p class="rw-note">🏷️ ${s.biz.map(b => `«${esc(b.name)}» ${b.direct ? 'أُضيف للموقع' : 'أُرسل للمراجعة في «الطلبات»'}`).join('، ')}</p>` : ''}
        ${s.errors ? `<p class="rw-note rw-miss-t">⚠ ${esc(s.errors)}</p>` : ''}
        <div class="rw-done-actions">
          <button type="button" class="btn btn-primary" data-rw="print">🖨️ طباعة بطاقته</button>
          <button type="button" class="btn btn-secondary" id="rc-checkin" data-rw="checkin"></button>
          ${wa ? `<a class="btn btn-secondary rw-wa" href="${wa}" target="_blank" rel="noopener">📲 إرسال رقمه له واتساب</a>` : ''}
          <button type="button" class="btn btn-secondary" data-rw="next-person">الشخص التالي ←</button>
        </div>
        <p class="rw-note">بعد تسليمه البطاقة اضغط «تم تسليم البطاقة» ليُحتسب حضوره.</p>
      </div>`;
  }

  // ------------------------------------------------------------------
  // الحفظ
  // ------------------------------------------------------------------
  async function createPersonFromDraft(d, fatherDisplayId, map) {
    const f0 = fieldsOf(d, map);
    let result = null;
    const counterRef = db.collection('meta').doc('counter');
    await db.runTransaction(async tx => {
      const snap = await tx.get(counterRef);
      const newId = (snap.exists ? (snap.data().lastId || 0) : 0) + 1;
      const ref = db.collection('persons').doc();
      setPrivatePhone(tx, ref.id, d.phone || '');
      tx.set(ref, {
        displayId: newId, firstName: d.name, gender: d.g === 'f' ? 'female' : 'male',
        phoneLast4: phoneLast4Of(d.phone || ''), status: d.status, photoURL: '',
        maritalStatus: f0.maritalStatus, spouseFamilies: f0.spouseFamilies, spouseLinks: f0.spouseLinks,
        motherId: f0.motherId, motherName: f0.motherName, parentKey: String(fatherDisplayId),
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      tx.set(counterRef, { lastId: newId }, { merge: true });
      result = { displayId: newId, docId: ref.id, written: f0 };
    });
    return result;
  }

  async function saveAll() {
    if (saving) return;
    const main = get(view.id); if (!main) return;
    const ch = changeList();
    saving = true; render();
    const map = {}, created = {}, ids = [], bizDone = [];
    let errors = '';
    try {
      // 1) الأشخاص الجدد: الأب قبل الابن
      const news = Object.values(D).filter(d => isNew(d.id) && !d.removed);
      for (let round = 0; round < 20 && news.some(d => map[d.id] == null); round++) {
        for (const d of news) {
          if (map[d.id] != null) continue;
          const fReal = isNew(d.father) ? map[d.father] : d.father;
          if (fReal == null) continue;
          const r = await createPersonFromDraft(d, fReal, map);
          map[d.id] = r.displayId; d.docId = r.docId; created[d.id] = r.written;
          ids.push({ name: d.name + ' ' + chain(get(d.father), 2), id: r.displayId });
          logAdminAction('add', `الاستقبال: إضافة ${W(d, 'ابن', 'ابنة')} «${d.name}» (#${r.displayId}) — تحت ${(get(d.father) || {}).name || ''} (#${fReal})`);
        }
      }
      // 2) تحديث كل من تغيّر (مع ربط الجدد بأرقامهم الحقيقية)
      for (const d of Object.values(D)) {
        if (d.removed || !d.docId) continue;
        const now = fieldsOf(d, map);
        const before = isNew(d.id) ? created[d.id] : fieldsOf(O[d.id], {});
        const upd = {};
        Object.keys(now).forEach(k => { if (JSON.stringify(now[k]) !== JSON.stringify(before[k])) upd[k] = now[k]; });
        const ph = phoneChanged(d);
        if (ph) { upd.phoneLast4 = phoneLast4Of(d.phone); upd.phone = firebase.firestore.FieldValue.delete(); }
        if (d === main) { upd.verifiedAt = firebase.firestore.FieldValue.serverTimestamp(); upd.verifiedBy = myEmail(); }
        if (!Object.keys(upd).length) continue;
        try {
          const batch = db.batch();
          batch.update(db.collection('persons').doc(d.docId), upd);
          if (ph) setPrivatePhone(batch, d.docId, d.phone);
          await batch.commit();
          const realId = isNew(d.id) ? map[d.id] : d.id;
          const what = changeList().filter(c => !c.add && c.who.endsWith('(' + d.id + ')')).map(c => c.text).join('، ');
          if (what || !isNew(d.id)) logAdminAction('edit', `الاستقبال: ${d === main ? 'تحقق من بيانات' : 'تحديث'} ${d.name} (#${realId})${what ? ' — ' + what : ''}`);
        } catch (e) {
          console.error('تعذّر تحديث', d.name, e);
          errors += `تعذّر حفظ تعديلات ${d.name}. `;
        }
      }
      // 3) الأنشطة التجارية: المالك هو الشخص نفسه (برقمه الحقيقي بعد الإنشاء)
      const ownerId = isNew(main.id) ? map[main.id] : main.id;
      for (const b of bizD) {
        if (ownerId == null) { errors += `لم يُحفظ نشاط «${b.name}» لأن الشخص لم يُسجَّل. `; continue; }
        const rec = { bizName: b.name, category: b.cat, bizPhone: b.phone, logoURL: b.logo || '', ownerId: Number(ownerId), ownerRef: chain(main, 3), extras: b.extras || [] };
        try {
          if (canWriteBiz()) {
            await db.collection('businesses').add({ ...rec, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
            logAdminAction('biz-add', `الاستقبال: إضافة علامة تجارية «${b.name}» — المالك ${rec.ownerRef} (#${ownerId})`);
            bizDone.push({ name: b.name, direct: true });
          } else {
            await db.collection('requests').add({ ...rec, requestType: 'business', requestStatus: 'pending', source: 'reception', submittedBy: myEmail(), createdAt: firebase.firestore.FieldValue.serverTimestamp() });
            logAdminAction('request', `الاستقبال: طلب علامة تجارية «${b.name}» — المالك ${rec.ownerRef} (#${ownerId})`);
            bizDone.push({ name: b.name, direct: false });
          }
        } catch (e) { console.error(e); errors += `تعذّر حفظ نشاط «${b.name}». `; }
      }
    } catch (err) {
      console.error(err);
      errors += 'توقّف الحفظ: ' + (err.message || err) + ' — ما لم يُحفظ يمكن إعادته من صفحته.';
    } finally {
      saving = false;
    }
    const isReg = isNew(main.id);
    view.done = { count: ch.length, ids, name: chain(main, 3), first: main.name, errors, isReg, phone: main.phone || '', biz: bizDone,
      mainId: isReg ? (map[main.id] != null ? map[main.id] : null) : main.id };
    resetDraft();
    render();
    flash(errors ? '⚠ حُفظ بعضها — راجع الرسالة' : '✅ تم الحفظ — ظهر في الشجرة');
  }

  // ------------------------------------------------------------------
  // النافذة السفلية: اختيار الأم أو الزوج(ة) — من الماجد (بحث/إضافة في مكانها) أو من عائلة أخرى
  // ------------------------------------------------------------------
  function sheetEls() {
    let bd = $('rw-backdrop'), sh = $('rw-sheet');
    if (!sh) {
      bd = document.createElement('div'); bd.id = 'rw-backdrop'; bd.className = 'rw-backdrop'; bd.hidden = true;
      sh = document.createElement('section'); sh.id = 'rw-sheet'; sh.className = 'rw-sheet'; sh.hidden = true;
      sh.setAttribute('role', 'dialog'); sh.setAttribute('aria-modal', 'true');
      document.body.appendChild(bd); document.body.appendChild(sh);
      bd.addEventListener('click', closeSheet);
      sh.addEventListener('click', onClick);
      sh.addEventListener('input', onInput);
    }
    return { bd, sh };
  }
  function openSheet(st) { S = st; const { bd, sh } = sheetEls(); bd.hidden = false; sh.hidden = false; drawSheet(); }
  function closeSheet() { dropTmpFather(); S = null; const { bd, sh } = sheetEls(); bd.hidden = true; sh.hidden = true; sh.innerHTML = ''; render(); }
  function wantG() { if (S.kind === 'reg') return S.g; const p = get(S.id); return S.kind === 'mother' ? 'f' : (her(p) ? 'm' : 'f'); }
  function searchDrafts(q, g, exclude) {
    q = String(q || '').trim(); if (!q) return [];
    let list;
    if (/^\d+$/.test(q)) list = allPersonsAdmin.filter(p => String(p.displayId) === q);
    else {
      const t = nrm(q).split(' ').filter(x => x && x !== 'بن' && x !== 'بنت').slice(0, 4);
      if (!t.length) return [];
      list = allPersonsAdmin.filter(p => p.firstName && matchNameTokensAdmin(p, t));
    }
    const out = list.filter(p => (!g || (p.gender === 'female' ? 'f' : 'm') === g) && Number(p.displayId) !== exclude)
      .slice(0, 10).map(p => get(p.displayId)).filter(Boolean);
    // الجدد في المسودة أيضاً
    Object.values(D).filter(d => isNew(d.id) && !d.removed && (!g || d.g === g) && nrm(d.name).startsWith(nrm(q).split(' ')[0])).forEach(d => out.push(d));
    return out.slice(0, 10);
  }
  function drawSheet() {
    const sh = $('rw-sheet');
    let body;
    if (S.step === 'newfa') body = newFatherHtml();
    else if (S.kind === 'reg' || S.step === 'new') body = newPersonHtml(S.kind === 'reg' ? null : get(S.id), wantG());
    else {
      const p = get(S.id), g = wantG(), isM = S.kind === 'mother';
      const who = isM ? W(p, 'أم ', 'أم ') + p.name : (her(p) ? 'زوج ' + p.name : 'زوجة ' + chain(p, 2));
      body = `
      <h3>${esc(who)}</h3>
      ${isM ? `<p class="rw-note">تُسجَّل زوجةً لـ ${esc(chain(get(p.father), 2))} و${W(p, 'أمّاً له', 'أمّاً لها')} معاً.</p>` : ''}
      <div class="rw-seg" data-seg="tab"><button type="button" class="${S.tab === 'in' ? 'on' : ''}" data-v="in">من الماجد</button><button type="button" class="${S.tab === 'out' ? 'on' : ''}" data-v="out">من عائلة أخرى</button></div>
      ${S.tab === 'in' ? `
        <input class="rw-inp" id="rw-sq" type="search" placeholder="${g === 'f' ? 'اسمها واسم أبيها، مثل: فاطمة محمد' : 'اسمه واسم أبيه'}" value="${esc(S.q || '')}" autocomplete="off" aria-label="بحث">
        <div class="rw-sres" id="rw-sres"></div>
        <button type="button" class="rw-addnew" data-rw="go-new" id="rw-go-new">＋ ${g === 'f' ? 'من الماجد وليست في الشجرة؟ أضفها الآن تحت أبيها' : 'من الماجد وليس في الشجرة؟ أضفه الآن تحت أبيه'}</button>
      ` : `
        <label class="rw-field"><span class="rw-lbl">اسم العائلة</span><input class="rw-inp" id="rw-ofam" placeholder="مثل: القحطاني" autocomplete="off"></label>
        <button type="button" class="btn btn-primary" data-rw="pick-out">${isM ? 'اختيار' : 'إضافة'}</button>
      `}`;
    }
    sh.innerHTML = '<div class="rw-grip"></div>' + body + '<button type="button" class="btn btn-secondary" data-rw="close">إغلاق</button>';
    const focusId = S.step === 'newfa' ? (S.fname ? 'rw-gq' : 'rw-fn')
      : (S.kind === 'reg' || S.step === 'new') ? (S.newName ? (S.newFather != null ? null : 'rw-fq') : 'rw-nn')
      : (S.tab === 'in' ? 'rw-sq' : 'rw-ofam');
    if (S.step !== 'new' && S.step !== 'newfa' && S.kind !== 'reg' && S.tab === 'in') drawSres();
    if (focusId) setTimeout(() => { const i = $(focusId); if (i) i.focus(); }, 40);
  }
  function resRow(x, act) {
    return `<button type="button" class="rw-res" data-rw="${act}" data-pid="${x.id}"><span><b>${esc(x.name)}</b> <span class="rw-rest">${esc(chain(x, 5).split(' ').slice(1).join(' '))}</span>${x.mother ? `<small>الأم: ${esc(spLabel(x.mother, 2))}</small>` : ''}</span>${idTag(x)}</button>`;
  }
  function drawSres() {
    const box = $('rw-sres'); if (!box) return;
    const q = (S.q || '').trim(), p = get(S.id);
    if (!q) { box.innerHTML = ''; return; }
    const r = searchDrafts(q, wantG(), p.id);
    box.innerHTML = r.length ? r.map(x => resRow(x, 'pick-in')).join('') : `<div class="rw-empty">لا يوجد «${esc(q)}» في الشجرة.</div>`;
  }
  // يمنع العلاقات المستحيلة: أبو الأم/الزوجة لا يكون الشخص نفسه ولا أحد أجداده ولا أخاه ولا ابنه
  function clash(p, fa) {
    if (!fa || !p) return '';
    if (String(fa.id) === String(p.id)) return p.name + ' نفسه';
    let a = get(p.father), n = 0;
    while (a && n++ < 40) {
      if (String(a.id) === String(fa.id)) return (n === 1 ? 'أبو ' : 'جد ') + p.name;
      a = get(a.father);
    }
    if (p.father != null && String(fa.father) === String(p.father)) return 'أخو ' + p.name;
    if (String(fa.father) === String(p.id)) return 'ابن ' + p.name;
    return '';
  }
  // للأم نتحقق من الشخص ومن أبيه (زوجها)؛ للزوج(ة) من الشخص نفسه
  function sheetClash(fa) {
    if (!S || S.kind === 'reg') return '';
    const p = get(S.id);
    return clash(p, fa) || (S.kind === 'mother' ? clash(get(p.father), fa) : '');
  }
  // الأب المؤقت الذي أُضيف داخل النافذة ولم يُستخدم يُحذف حتى لا يُنشأ بلا داعٍ
  function dropTmpFather() {
    if (!S || S.tmpFather == null) return;
    const t = S.tmpFather;
    const used = Object.values(D).some(d => !d.removed && String(d.father) === String(t));
    if (!used) removeDraft(t);
    if (String(S.newFather) === String(t)) S.newFather = null;
    S.tmpFather = null;
  }

  // إضافة شخص من الماجد في مكانه الصحيح (تحت أبيه) — لأم/زوجة/زوج غير مسجّلين، أو لتسجيل شخص جديد كلياً
  function newPersonHtml(p, g) {
    const reg = S.kind === 'reg';
    const fa = S.newFather != null ? get(S.newFather) : null;
    const name = (S.newName || '').trim();
    const bad = sheetClash(fa);
    const sf = g === 'f';
    const dup = fa && name ? kidsOf(fa.id).find(k => k.g === g && nrm(k.name) === nrm(name)) : null;
    const same = fa ? kidsOf(fa.id).filter(k => k.g === g && (!dup || k.id !== dup.id)) : [];
    const head = reg ? 'تسجيل شخص جديد في الشجرة' : `إضافة ${sf ? 'ابنة' : 'ابن'} من الماجد للشجرة`;
    const note = reg ? 'لمن ليس مسجّلاً نهائياً: حدّد اسمه وأباه، ثم تكمل بياناته في الصفحات المعتادة ويأخذ رقمه التعريفي عند الحفظ.'
      : `${sf ? 'تُضاف تحت أبيها' : 'يُضاف تحت أبيه'} في فرعه، ثم ${sf ? 'تُربط' : 'يُربط'} مباشرة — بدون مغادرة صفحة ${esc(get(view.id).name)}.`;
    return `
      <h3>${head}</h3>
      <p class="rw-note">${note}</p>
      ${reg ? `<div class="rw-field"><span class="rw-lbl">الجنس</span><div class="rw-seg" data-seg="reg-g"><button type="button" data-v="m" class="${g === 'm' ? 'on' : ''}">👦 ذكر</button><button type="button" data-v="f" class="${g === 'f' ? 'on' : ''}">👧 أنثى</button></div></div>` : ''}
      <label class="rw-field"><span class="rw-lbl">الاسم الأول</span><input class="rw-inp" id="rw-nn" value="${esc(name)}" autocomplete="off"></label>
      ${fa ? `
        <span class="rw-lbl">${sf ? 'أبوها' : 'أبوه'}</span>
        <div class="rw-chosen"><span><b>${esc(chain(fa, 4))}</b> · ${idTag(fa)}</span><button type="button" data-rw="clear-father">تغيير</button></div>
        ${bad ? `<div class="rw-preview"><span class="rw-miss-t"><b>⛔ ${esc(fa.name)} هذا هو ${esc(bad)} — لا يمكن.</b></span><span class="rw-note">قد يوجد أكثر من «${esc(fa.name)}». اضغط «تغيير» واختر الصحيح بالنظر لاسم أبيه وجده.</span></div>` : `
        <div class="rw-preview">
          <span>${sf ? 'ستُضاف' : 'سيُضاف'}: <b>${esc(name || '…')} ${esc(chain(fa, 4))}</b></span>
          ${dup ? `<span class="rw-miss-t"><b>⚠ يوجد «${esc(dup.name)}» تحت نفس الأب ${isNew(dup.id) ? '(أُضيف الآن)' : 'برقم ' + dup.id} — غالباً ${sf ? 'هي نفسها' : 'هو نفسه'}.</b></span>` : ''}
          ${same.length ? `<span class="rw-note">المسجّلون من ${sf ? 'بناته' : 'أبنائه'}: ${esc(same.map(s => s.name).join('، '))} — تأكّد أنه ليس منهم.</span>` : ''}
          ${S.kind === 'mother' ? `<span class="rw-note">وتُسجَّل زوجةً لـ ${esc(chain(get(get(S.id).father), 2))} وأمّاً لـ ${esc(get(S.id).name)}.</span>` : ''}
          ${S.kind === 'spouse' ? `<span class="rw-note">${sf ? 'وتُسجَّل زوجةً لـ' : 'ويُسجَّل زوجاً لـ'} ${esc(chain(get(S.id), 2))}.</span>` : ''}
        </div>
        <div class="rw-row">
          ${dup && !(reg && isNew(dup.id)) ? `<button type="button" class="btn btn-secondary" data-rw="${reg ? 'switch' : 'pick-in'}" data-pid="${dup.id}" data-id="${dup.id}">${reg ? 'نعم — افتح سجله' : `نعم، ${sf ? 'هي' : 'هو'}`}</button>` : ''}
          <button type="button" class="btn btn-primary" data-rw="create-new" ${name ? '' : 'disabled'}>${dup ? 'لا، ' + (reg ? 'سجّل شخصاً آخر' : 'أضف جديد' + (sf ? 'ة' : '')) : (reg ? 'متابعة التسجيل ←' : 'إضافة وربط')}</button>
        </div>`}
      ` : `
        <label class="rw-field"><span class="rw-lbl">${sf ? 'أبوها' : 'أبوه'} — ابحث باسمه واسم أبيه أو برقمه</span><input class="rw-inp" id="rw-fq" type="search" placeholder="مثل: محمد عبدالله" value="${esc(S.fq || '')}" autocomplete="off"></label>
        <div class="rw-sres" id="rw-fres">${fatherRes()}</div>
        <button type="button" class="rw-addnew" data-rw="go-newfa">＋ ${sf ? 'أبوها' : 'أبوه'} غير مسجّل أيضاً؟ أضفه أولاً تحت أبيه</button>
      `}
      ${reg ? '' : '<button type="button" class="btn btn-secondary" data-rw="back-pick">رجوع</button>'}`;
  }
  function fatherRes() {
    const q = (S.fq || '').trim(); if (!q) return '';
    const r = searchDrafts(q, 'm');
    return r.length ? r.map(x => resRow(x, 'set-father')).join('') : '<div class="rw-empty">لا يوجد. جرّب اسمه واسم أبيه، أو أضفه من الزر بالأسفل.</div>';
  }
  // إضافة الأب نفسه إن لم يكن مسجّلاً (مستوى واحد: تحت جدّه)
  function newFatherHtml() {
    const gf = S.gf != null ? get(S.gf) : null;
    const name = (S.fname || '').trim();
    const dup = gf && name ? kidsOf(gf.id).find(k => k.g === 'm' && nrm(k.name) === nrm(name)) : null;
    const forWhom = (S.newName || '').trim() || (wantG() === 'f' ? 'ها' : 'ه');
    return `
      <h3>إضافة أبي «${esc(forWhom)}» أولاً</h3>
      <p class="rw-note">يُضاف تحت أبيه (الجد)، ثم نعود لإضافة «${esc(forWhom)}» تحته.</p>
      <label class="rw-field"><span class="rw-lbl">اسم الأب الأول</span><input class="rw-inp" id="rw-fn" value="${esc(name)}" autocomplete="off"></label>
      ${gf ? `
        <span class="rw-lbl">أبوه (الجد)</span>
        <div class="rw-chosen"><span><b>${esc(chain(gf, 4))}</b> · ${idTag(gf)}</span><button type="button" data-rw="clear-gf">تغيير</button></div>
        <div class="rw-preview"><span>سيُضاف: <b>${esc(name || '…')} ${esc(chain(gf, 4))}</b></span>
          ${dup ? `<span class="rw-miss-t"><b>⚠ «${esc(dup.name)}» مسجّل تحت نفس الجد ${isNew(dup.id) ? '(أُضيف الآن)' : 'برقم ' + dup.id} — غالباً هو نفسه.</b></span>` : ''}</div>
        <div class="rw-row">
          ${dup ? `<button type="button" class="btn btn-secondary" data-rw="set-father" data-pid="${dup.id}">نعم، هو</button>` : ''}
          <button type="button" class="btn btn-primary" data-rw="create-fa" ${name ? '' : 'disabled'}>${dup ? 'لا، أضف جديداً' : 'إضافة واختياره أباً'}</button>
        </div>
      ` : `
        <label class="rw-field"><span class="rw-lbl">أبوه (الجد) — ابحث باسمه واسم أبيه أو برقمه</span><input class="rw-inp" id="rw-gq" type="search" value="${esc(S.gq || '')}" autocomplete="off"></label>
        <div class="rw-sres" id="rw-gres">${gfRes()}</div>
      `}
      <button type="button" class="btn btn-secondary" data-rw="back-new">رجوع</button>`;
  }
  function gfRes() {
    const q = (S.gq || '').trim(); if (!q) return '';
    const r = searchDrafts(q, 'm');
    return r.length ? r.map(x => resRow(x, 'set-gf')).join('') : '<div class="rw-empty">لا يوجد. جرّب اسمه واسم أبيه.</div>';
  }

  // ------------------------------------------------------------------
  // الأحداث
  // ------------------------------------------------------------------
  function dirty() { return changeList().length > 0; }

  function onClick(e) {
    const b = e.target.closest('[data-rw], [data-seg] button');
    if (!b) return;
    const sg = b.parentElement && b.parentElement.dataset.seg;
    if (sg) {
      if (sg === 'tab') { S.tab = b.dataset.v; S.q = ''; return drawSheet(); }
      if (sg === 'reg-g') { S.g = b.dataset.v; return drawSheet(); }
      const d = get(b.parentElement.dataset.id); if (!d) return;
      if (sg === 'status') d.status = b.dataset.v;
      if (sg === 'married') {
        const m = b.dataset.v === '1';
        if (!m && d.wives.length && !confirm(`سيُزال تسجيل ${W(d, 'زوجاته', 'زوجها')} (${d.wives.map(w => spLabel(w, 2)).join('، ')}).\nمتأكد؟`)) return;
        d.married = m;
        if (!m) [...d.wives].forEach(() => removeSpouse(d, 0));
      }
      return render();
    }
    const a = b.dataset.rw;
    const d = b.dataset.id != null ? get(b.dataset.id) : null;
    switch (a) {
      case 'goto': if (bizForm && !commitBizForm(true)) return; view.step = Number(b.dataset.i); render(); scrollTop(); break;
      case 'next': if (bizForm && !commitBizForm(true)) return; view.step++; render(); scrollTop(); break;
      case 'prev': bizForm = null; view.step = Math.max(0, view.step - 1); render(); scrollTop(); break;
      case 'cancel': resetDraft(); view = { id: null, step: 0, done: null }; render(); setTimeout(() => $('rc-search').focus(), 30); break;
      case 'switch': if (S) closeSheet(); select(b.dataset.id, true); break;
      case 'toggle': { const k = String(d.id); openCards.has(k) ? openCards.delete(k) : openCards.add(k); render(); break; }
      case 'mother-wife': case 'card-mother': setMother(d, get(d.father).wives[Number(b.dataset.i)]); render(); break;
      case 'kid-mother': kidMother[asId(b.dataset.pid)] = Number(b.dataset.i); render(); break;
      case 'add-kid': {
        const pid = asId(b.dataset.pid), parent = get(pid), inp = $('rw-add-' + pid);
        const name = (inp && inp.value || '').trim();
        if (!name) { if (inp) { inp.focus(); inp.placeholder = 'اكتب الاسم أولاً'; } return; }
        const dup = kidsOf(pid).find(k => nrm(k.name) === nrm(name) && k.g === b.dataset.g);
        if (dup) { inp.value = ''; inp.placeholder = `«${dup.name}» موجود مسبقاً (${isNew(dup.id) ? 'جديد' : dup.id})`; inp.focus(); return; }
        const k = createDraft(name, b.dataset.g, pid);
        const mi = kidMother[pid] != null ? kidMother[pid] : (parent.wives.length === 1 ? 0 : null);
        if (mi != null && parent.wives[mi]) k.mother = parent.wives[mi];
        render();
        const again = $('rw-add-' + pid); if (again) again.focus({ preventScroll: true });
        break;
      }
      case 'rm-new': removeDraft(d.id); openCards.delete(String(d.id)); render(); break;
      case 'rm-sp': {
        const w = d.wives[Number(b.dataset.i)];
        removeSpouse(d, Number(b.dataset.i));
        if (w) {
          // من اختيرت أمّاً في هذه الجلسة فقط تُلغى (لا نمسّ ما هو محفوظ سابقاً)
          Object.values(D).forEach(x => {
            if (x.removed || !x.mother || !sameSp(x.mother, w) || String(x.father) !== String(d.id)) return;
            const was = O[x.id] && O[x.id].mother;
            if (!was || !sameSp(was, w)) x.mother = was || null;
          });
          if (w.in != null && isNew(w.in)) removeDraft(w.in);   // أُضيفت للشجرة الآن ثم أُزيلت: لا تُنشأ
        }
        render(); break;
      }
      case 'sheet': openSheet({ kind: b.dataset.kind, id: d.id, tab: 'in', q: '', step: 'pick' }); break;
      case 'close': closeSheet(); break;
      case 'pick-in': {
        const t = get(S.id), w = { in: asId(b.dataset.pid) };
        const tgt = get(w.in), husband = S.kind === 'mother' ? get(t.father) : t;
        const why = tgt ? sheetClash(get(tgt.father)) : '';
        if (why) { alert(`لا يمكن: أبو ${tgt.name} هو ${why}.\nتأكّد أنك اخترت الشخص الصحيح.`); return; }
        if (tgt && her(tgt) && husband && tgt.wives.length && !tgt.wives.some(x => String(x.in) === String(husband.id))
            && !confirm(`${tgt.name} مسجّل لها زوج آخر: ${tgt.wives.map(x => spLabel(x, 2)).join('، ')}.\nهل أنت متأكد من ربطها بـ ${husband.name}؟`)) return;
        if (S.kind === 'mother') setMother(t, w); else addSpouse(t, w);
        closeSheet(); break;
      }
      case 'pick-out': {
        const fam = ($('rw-ofam').value || '').trim().replace(/^من عائلة\s+/, '').replace(/^(ال)?عائلة\s+/, '');
        if (!fam) { $('rw-ofam').focus(); return; }
        const t = get(S.id), w = { out: fam };
        if (S.kind === 'mother') setMother(t, w); else addSpouse(t, w);
        closeSheet(); break;
      }
      case 'go-new': { const parts = (S.q || '').trim().split(/\s+/); S.step = 'new'; S.newName = parts[0] || ''; S.fq = parts.slice(1).join(' '); S.newFather = null; drawSheet(); break; }
      case 'back-pick': dropTmpFather(); S.step = 'pick'; drawSheet(); break;
      case 'set-father': {
        const id = asId(b.dataset.pid);
        if (S.tmpFather != null && String(S.tmpFather) !== String(id)) dropTmpFather();
        S.newFather = id; S.step = 'new'; drawSheet(); break;
      }
      case 'clear-father': dropTmpFather(); S.newFather = null; drawSheet(); break;
      case 'go-newfa': { const parts = (S.fq || '').trim().split(/\s+/).filter(Boolean); S.step = 'newfa'; S.fname = parts[0] || ''; S.gq = parts.slice(1).join(' '); S.gf = null; drawSheet(); break; }
      case 'back-new': S.step = 'new'; drawSheet(); break;
      case 'set-gf': S.gf = asId(b.dataset.pid); drawSheet(); break;
      case 'clear-gf': S.gf = null; drawSheet(); break;
      case 'create-fa': {
        const gf = get(S.gf), name = (S.fname || '').trim();
        if (!gf || !name) return;
        dropTmpFather();
        const nf = createDraft(name, 'm', gf.id);
        nf.married = true;
        S.tmpFather = nf.id; S.newFather = nf.id; S.step = 'new'; S.fq = '';
        drawSheet(); break;
      }
      case 'reg': startReg(''); break;
      case 'biz-new': { const p = get(view.id); bizForm = { name: '', cat: '', phone: knownPhone(p), logo: '', err: '', extras: [] }; render(); break; }
      case 'biz-ok': if (commitBizForm(false)) render(); break;
      case 'biz-cat': if (bizForm) { bizForm.cat = b.dataset.v; bizForm.err = ''; render(); } break;
      case 'biz-x-add': if (bizForm) { bizForm.extras.push({ type: b.dataset.t, label: '', value: '' }); render(); setTimeout(() => { const ins = document.querySelectorAll(`[data-bx="${bizForm.extras.length - 1}"]`); if (ins.length) ins[0].focus(); }, 60); } break;
      case 'biz-x-rm': if (bizForm) { bizForm.extras.splice(Number(b.dataset.i), 1); render(); } break;
      case 'biz-cancel': bizForm = null; render(); break;
      case 'biz-rm': bizD.splice(Number(b.dataset.i), 1); render(); break;
      case 'biz-ph': if (bizForm) { bizForm.phone = knownPhone(get(view.id)); render(); } break;
      case 'biz-logo-rm': if (bizForm) { bizForm.logo = ''; render(); } break;
      case 'create-new': {
        const name = (S.newName || '').trim(), fa = get(S.newFather);
        if (!name || !fa || sheetClash(fa)) return;
        const nd = createDraft(name, wantG(), fa.id);
        if (S.kind === 'reg') {                          // شخص غير مسجّل نهائياً: يصبح هو صاحب الصفحات
          view = { id: nd.id, step: 0, done: null };
          closeSheet(); scrollTop(); break;
        }
        const t = get(S.id);
        if (S.kind === 'mother') setMother(t, { in: nd.id }); else addSpouse(t, { in: nd.id });
        closeSheet(); break;
      }
      case 'save': saveAll(); break;
      case 'checkin': toggleCheckin(); break;
      case 'photo': { const r = realP(view.id); if (r) openAdminEditModal(r); break; }
      case 'print': { const r = realP(view.done && view.done.mainId); if (r) printCard(r); else flash('لحظة… البطاقة تُجهَّز، أعد المحاولة'); break; }
      case 'next-person': view = { id: null, step: 0, done: null }; render(); setTimeout(() => $('rc-search').focus(), 30); break;
    }
  }
  function onInput(e) {
    const t = e.target;
    if (t.dataset && t.dataset.phone) { const d = get(t.dataset.phone); if (d) d.phone = t.value.trim(); return; }
    if (t.dataset && t.dataset.bizf && bizForm && t.dataset.bizf !== 'logo') { bizForm[t.dataset.bizf] = t.value; bizForm.err = ''; if (t.id === 'rw-cat') showCats(true); return; }
    if (t.dataset && t.dataset.bx != null && bizForm && bizForm.extras[Number(t.dataset.bx)]) { bizForm.extras[Number(t.dataset.bx)][t.dataset.k] = t.value; bizForm.err = ''; return; }
    if (!S) return;
    if (t.id === 'rw-sq') { S.q = t.value; drawSres(); const g = $('rw-go-new'); if (g && t.value.trim()) g.textContent = `＋ أضف «${t.value.trim().split(/\s+/)[0]}» للشجرة الآن`; }
    else if (t.id === 'rw-nn') { S.newName = t.value; const c = document.querySelector('#rw-sheet [data-rw="create-new"]'); if (c) c.disabled = !t.value.trim(); }
    else if (t.id === 'rw-fq') { S.fq = t.value; $('rw-fres').innerHTML = fatherRes(); }
    else if (t.id === 'rw-fn') { S.fname = t.value; const c = document.querySelector('#rw-sheet [data-rw="create-fa"]'); if (c) c.disabled = !t.value.trim(); }
    else if (t.id === 'rw-gq') { S.gq = t.value; $('rw-gres').innerHTML = gfRes(); }
  }
  function onKey(e) {
    if (e.key === 'Escape' && S) return closeSheet();
    const t = e.target;
    if (e.key === 'Enter' && t.id && t.id.startsWith('rw-add-')) { e.preventDefault(); t.placeholder = 'اضغط «+ ابن» أو «+ ابنة»'; }
    if (e.key === 'Enter' && t.id === 'rw-ofam') { e.preventDefault(); const x = document.querySelector('#rw-sheet [data-rw="pick-out"]'); if (x) x.click(); }
  }
  function scrollTop() { const p = $('tab-panel-reception'); if (p) p.scrollIntoView({ behavior: 'smooth', block: 'start' }); }

  // ------------------------------------------------------------------
  // البحث عن الشخص عند وصوله
  // ------------------------------------------------------------------
  function searchPersons(q) {
    q = String(q || '').trim(); if (!q) return [];
    if (/^\d+$/.test(q)) return allPersonsAdmin.filter(p => String(p.displayId) === q);
    const tokens = nrm(q).split(' ').filter(Boolean).slice(0, 4);
    const rank = p => { const n = nrm(p.firstName); return n === tokens[0] ? 0 : (n.startsWith(tokens[0]) ? 1 : 2); };
    return allPersonsAdmin.filter(p => p.firstName && matchNameTokensAdmin(p, tokens))
      .sort((a, b) => rank(a) - rank(b) || (Number(a.displayId) - Number(b.displayId))).slice(0, 40);
  }
  function renderResults() {
    const box = $('rc-results'), q = $('rc-search').value;
    if (!q.trim()) { box.style.display = 'none'; box.innerHTML = ''; return; }
    const list = searchPersons(q);
    box.innerHTML = list.length ? list.map(p => `
      <button type="button" class="rc-item" data-id="${Number(p.displayId)}">
        <img src="${safeImgSrc(p.photoURL, defaultAvatarAdmin(p.gender))}" alt="">
        <span class="rc-item-name"><b>${esc(p.firstName)}</b> ${esc(ancestorsOfAdmin(p, 4).map(a => a.firstName).filter(Boolean).join(' '))}</span>
        ${attendance[p.displayId] ? '<span class="rc-item-done" title="استلم بطاقته">✅</span>' : ''}
        ${p.verifiedAt ? '<span class="rc-item-done" title="تم التحقق من بياناته">☑️</span>' : ''}
        ${p.status === 'death' ? '<span class="rc-item-dead">متوفى</span>' : ''}
        <span class="rc-item-id">${Number(p.displayId)}</span>
      </button>`).join('') : '<div class="rc-noresult">لا يوجد شخص بهذا الرقم أو الاسم</div>';
    if (!/^\d+$/.test(q.trim())) box.innerHTML += `<button type="button" class="rc-reg" data-reg="1">＋ ${list.length ? 'ليس منهم؟' : 'غير مسجّل؟'} سجّل «${esc(q.trim().split(/\s+/)[0])}» في الشجرة</button>`;
    box.style.display = 'block';
  }
  function select(id, force) {
    if (!realP(id)) return;
    if (!force && view.id != null && String(id) !== String(view.id) && dirty()
        && !confirm(`لديك ${changeList().length} تعديل غير محفوظ على ${get(view.id).name}.\nإذا انتقلت الآن ستُلغى.\n\nالانتقال بدون حفظ؟`)) return;
    resetDraft();
    view = { id: Number(id), step: 0, done: null };
    $('rc-results').style.display = 'none';
    $('rc-search').value = '';
    render();
    scrollTop();
  }

  // تسجيل شخص غير موجود في الشجرة نهائياً: الاسم والجنس والأب، ثم نفس الصفحات
  function startReg(q) {
    if (view.id != null && !view.done && dirty()
        && !confirm(`لديك ${changeList().length} تعديل غير محفوظ على ${get(view.id).name}.\nإذا بدأت تسجيلاً جديداً ستُلغى.\n\nالمتابعة؟`)) return;
    resetDraft();
    view = { id: null, step: 0, done: null };
    const parts = String(q || '').trim().split(/\s+/).filter(x => x && x !== 'بن' && x !== 'بنت');
    if (/^\d+$/.test(parts[0] || '')) parts.length = 0;
    $('rc-results').style.display = 'none';
    $('rc-search').value = '';
    render();
    openSheet({ kind: 'reg', id: null, g: 'm', step: 'new', newName: parts[0] || '', fq: parts.slice(1).join(' '), newFather: null });
  }

  // ------------------------------------------------------------------
  // تسليم البطاقات (meta/attendance_YYYY-MM-DD)
  // ------------------------------------------------------------------
  const todayKey = () => new Date().toLocaleDateString('en-CA');
  const attendanceRef = () => db.collection('meta').doc('attendance_' + todayKey());
  function listenAttendance() {
    if (attendanceUnsub) return;
    attendanceUnsub = attendanceRef().onSnapshot(snap => {
      const data = snap.exists ? (snap.data().checked || {}) : {};
      attendance = {};
      Object.keys(data).forEach(k => { const v = data[k] || {}; attendance[k] = { at: v.at && v.at.toDate ? v.at.toDate().getTime() : Date.now(), by: v.by || '' }; });
      if ($('rc-count')) $('rc-count').textContent = Object.keys(attendance).length;
      updateCheckinButton();
      if ($('rc-search') && $('rc-search').value.trim()) renderResults();
    }, err => console.warn('تعذّر قراءة الحضور:', err));
  }
  function currentPersonId() { return view.done ? view.done.mainId : view.id; }
  function updateCheckinButton() {
    const btn = $('rc-checkin'), id = currentPersonId(); if (!btn || id == null) return;
    const done = attendance[id];
    btn.textContent = done
      ? `✅ استلم بطاقته (${new Date(done.at).toLocaleTimeString('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit' })}) — إلغاء`
      : '🎫 تم تسليم البطاقة';
    btn.classList.toggle('rw-checked', !!done);
  }
  async function toggleCheckin() {
    const id = currentPersonId(), p = realP(id); if (!p) return;
    const btn = $('rc-checkin'); if (btn) btn.disabled = true;
    const key = 'checked.' + Number(id);
    try {
      if (attendance[id]) {
        if (!confirm('إلغاء تسجيل استلام البطاقة؟')) return;
        await attendanceRef().update({ [key]: firebase.firestore.FieldValue.delete() });
        logAdminAction('checkin', `الاستقبال: إلغاء تسليم بطاقة ${p.firstName || ''} (#${id})`);
      } else {
        await attendanceRef().set({ date: todayKey(), checked: { [Number(id)]: { at: firebase.firestore.FieldValue.serverTimestamp(), by: myEmail() } } }, { merge: true });
        logAdminAction('checkin', `الاستقبال: تسليم بطاقة ${p.firstName || ''} (#${id})`);
        flash('🎫 تم تسجيل الاستلام');
      }
    } catch (err) { console.error(err); alert('تعذّر الحفظ: ' + err.message); }
    finally { if (btn) btn.disabled = false; }
  }

  // طباعة بطاقة واحدة (نفس تصميم تبويب البطاقات)
  function printCard(p) {
    const box = $('id-cards-print'); if (!box) return;
    const name = idCardName(p), dead = p.status === 'death';
    const photo = (p.gender === 'male') ? safeImgSrc(p.photoURL) : '';
    box.innerHTML = `<div class="idc-page"><div class="id-card${dead ? ' dead' : ''}${photo ? ' with-photo' : ''}">
      <div class="idc-top"></div><img class="idc-logo" src="logo-header.webp?v=1" alt="">
      ${photo ? `<img class="idc-photo" src="${photo}" alt="">` : '<div class="idc-family">عائلة الماجد</div>'}
      <div class="idc-name"><span>${esc(name)}</span>${dead ? `<small>${p.gender === 'female' ? 'رحمها الله' : 'رحمه الله'}</small>` : ''}</div>
      <div class="idc-id">الرقم التعريفي<b>${Number(p.displayId)}</b></div><div class="idc-bottom"></div></div></div>`;
    const restore = () => { window.removeEventListener('afterprint', restore); renderIdCards(); };
    window.addEventListener('afterprint', restore);
    const imgs = Array.from(box.querySelectorAll('img'));
    Promise.all(imgs.map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r; }))).then(() => window.print());
  }

  function flash(msg) {
    let el = $('rc-flash');
    if (!el) { el = document.createElement('div'); el.id = 'rc-flash'; el.className = 'rc-flash'; document.body.appendChild(el); }
    el.textContent = msg; el.classList.add('show');
    clearTimeout(flash._t); flash._t = setTimeout(() => el.classList.remove('show'), 2400);
  }

  // ------------------------------------------------------------------
  let wired = false;
  window.Reception = {
    onShow() {
      if (!wired) {
        wired = true;
        const s = $('rc-search');
        s.addEventListener('input', renderResults);
        s.addEventListener('focus', renderResults);
        s.addEventListener('keydown', e => {
          if (e.key === 'Enter') { const first = $('rc-results').querySelector('.rc-item'); if (first) { e.preventDefault(); select(first.dataset.id); } }
          if (e.key === 'Escape') $('rc-results').style.display = 'none';
        });
        const nb = $('rc-new'); if (nb) nb.addEventListener('click', () => startReg($('rc-search').value));
        $('rc-results').addEventListener('click', e => {
          if (e.target.closest('[data-reg]')) return startReg($('rc-search').value);
          const it = e.target.closest('.rc-item'); if (it) select(it.dataset.id);
        });
        document.addEventListener('click', e => { if (!e.target.closest('.rc-search-wrap')) $('rc-results').style.display = 'none'; });
        const panel = $('rc-panel');
        panel.addEventListener('click', onClick);
        panel.addEventListener('input', onInput);
        panel.addEventListener('focusin', e => { if (e.target.id === 'rw-cat') showCats(true); });
        panel.addEventListener('focusout', e => { if (e.target.id === 'rw-cat') setTimeout(() => showCats(false), 150); });
        panel.addEventListener('mousedown', e => { if (e.target.closest('#rw-catlist')) e.preventDefault(); });
        panel.addEventListener('change', async e => {
          const t = e.target;
          if (!(t.dataset && t.dataset.bizf === 'logo' && t.files && t.files[0] && bizForm)) return;
          const file = t.files[0];
          if (file.size > 8 * 1024 * 1024) { bizForm.err = 'الصورة كبيرة جداً (الحد 8 ميجابايت).'; return render(); }
          try { bizForm.logo = await resizeImageToBase64Admin(file, 320, 0.8); bizForm.err = ''; }
          catch (err) { bizForm.err = 'تعذّرت قراءة الصورة.'; }
          render();
        });
        document.addEventListener('keydown', onKey);
        window.addEventListener('beforeunload', e => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
      }
      listenAttendance();
      if (view.id == null && !view.done) { if (!S) render(); setTimeout(() => $('rc-search').focus(), 50); }
    },
    // فتح شخص مباشرة (من «جمع البيانات» أو تبويب الحضور)
    open(id) { this.onShow(); select(id); },
    // تحديث من الشجرة (شخص آخر عدّل البيانات): نعيد الرسم إن لم يكن المستخدم يكتب
    onPersonsUpdated() {
      const tab = $('tab-panel-reception');
      if (!tab || !tab.classList.contains('active') || S || saving) return;
      const a = document.activeElement;
      const typing = a && a.closest && a.closest('#rc-panel') && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName);
      if (!typing) render();
    }
  };
})();
