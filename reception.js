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
  function resetDraft() { D = {}; O = {}; tempN = 1; openCards = new Set(); kidMother = {}; }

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
    const s = [{ k: 'who', t: 'التأكد من الشخص' }, { k: 'self', t: W(p, 'بياناته', 'بياناتها') }];
    if (get(p.father)) s.push({ k: 'parents', t: W(p, 'والداه', 'والداها') });
    if (p.married) s.push({ k: 'spouse', t: W(p, 'زوجاته', 'زوجها') });
    if (p.married && !her(p)) s.push({ k: 'kids', t: 'أبناؤه وبناته' });
    if (get(p.father)) s.push({ k: 'sibs', t: W(p, 'إخوانه وأخواته', 'إخوانها وأخواتها') });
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
      <div>اكتب رقمه التعريفي أو اسمه، ثم مرّ معه على الصفحات بالترتيب — لا يُحفظ شيء حتى تضغط «حفظ» في آخر صفحة.</div></div>`;
  }
  function navHtml(p, k) {
    if (k === 'who') return `<div class="rw-nav"><button type="button" class="btn btn-secondary" data-rw="cancel">ليس هو</button><button type="button" class="btn btn-primary rw-grow" data-rw="next">✓ نعم، هذا هو — ابدأ</button></div>`;
    if (k === 'review') {
      const n = changeList().length;
      return `<div class="rw-nav"><button type="button" class="btn btn-secondary" data-rw="prev">→ السابق</button><button type="button" class="btn btn-primary rw-grow" data-rw="save" ${saving ? 'disabled' : ''}>${saving ? 'جارٍ الحفظ…' : (n ? `💾 حفظ ${n} تعديل` : '✓ تأكيد بدون تعديل')}</button></div>`;
    }
    return `<div class="rw-nav"><button type="button" class="btn btn-secondary" data-rw="prev">→ السابق</button><button type="button" class="btn btn-primary rw-grow" data-rw="next">${k === 'sibs' ? 'تخطي / التالي ←' : 'التالي ←'}</button></div>`;
  }

  function pageHtml(p, k) {
    if (k === 'who') return whoHtml(p);
    if (k === 'self') return `<div class="rw-box">${personFields(p, true)}</div>${p.married ? `<p class="rw-note">${her(p) ? 'زوجها' : 'زوجاته وأبناؤه'} في الصفحات التالية.</p>` : ''}`;
    if (k === 'parents') return parentsHtml(p);
    if (k === 'spouse') return spouseBox(p, true);
    if (k === 'kids') return childrenHtml(p, p, false);
    if (k === 'sibs') return childrenHtml(get(p.father), p, true);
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
  function whoHtml(p) {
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

  function parentsHtml(p) {
    const f = get(p.father);
    const m = p.mother && p.mother.in != null ? get(p.mother.in) : null;
    const inList = p.mother && f.wives.some(w => sameSp(w, p.mother));
    return `
      <div class="rw-box">
        <div class="rw-box-h"><span class="rw-box-t">👤 الأب: ${esc(chain(f, 3))}</span>${idTag(f)}</div>
        ${liteFields(f)}
      </div>
      <div class="rw-box">
        <div class="rw-box-h"><span class="rw-box-t">👩 الأم</span>${p.mother ? '' : '<span class="rw-miss">ناقص</span>'}</div>
        ${f.wives.length ? `<div class="rw-lbl">زوجات أبيه — اضغط للاختيار</div>
          <div class="rw-chips">${f.wives.map((w, i) => `<button type="button" class="rw-chip ${p.mother && sameSp(p.mother, w) ? 'on' : ''}" data-rw="mother-wife" data-id="${p.id}" data-i="${i}">${esc(spLabel(w))}</button>`).join('')}</div>` : ''}
        ${p.mother && !inList ? `<div class="rw-chips"><span class="rw-chip on">${esc(spLabel(p.mother))}</span></div>` : ''}
        <button type="button" class="rw-chip add" data-rw="sheet" data-kind="mother" data-id="${p.id}">${f.wives.length ? '+ أم أخرى (من الماجد أو من عائلة أخرى)' : '+ تحديد الأم'}</button>
        ${m ? `<div class="rw-sub"><span class="rw-lbl">بيانات أمه ${idTag(m)}</span>${liteFields(m)}</div>` : ''}
        <p class="rw-note">الأم التي تختارها تُسجَّل زوجةً لأبيه تلقائياً إن لم تكن مسجّلة.</p>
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
      out.push({ add: true, who: f ? chain(f, 2) : '', text: `إضافة ${W(d, 'ابن', 'ابنة')}: «${d.name}»${bits.length ? ' — ' + bits.join(' — ') : ''}` });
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
  function doneHtml() {
    const s = view.done;
    return `
      <div class="rw rw-done">
        <div class="rw-done-ic">✓</div>
        <div class="rw-done-t">${s.count ? `حُفظ ${s.count} تعديل` : 'تم التحقق من البيانات'}</div>
        <p class="rw-note">${esc(s.name)} — سُجّل أنه تم التحقق من بياناته اليوم.</p>
        ${s.ids.length ? `<p class="rw-note">الأشخاص الجدد وأرقامهم: ${s.ids.map(x => `${esc(x.name)} <b>${x.id}</b>`).join('، ')}</p>` : ''}
        ${s.errors ? `<p class="rw-note rw-miss-t">⚠ ${esc(s.errors)}</p>` : ''}
        <div class="rw-done-actions">
          <button type="button" class="btn btn-primary" id="rc-checkin" data-rw="checkin"></button>
          <button type="button" class="btn btn-secondary" data-rw="print">🖨️ طباعة بطاقته</button>
          <button type="button" class="btn btn-secondary" data-rw="next-person">الشخص التالي ←</button>
        </div>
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
    const map = {}, created = {}, ids = [];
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
    } catch (err) {
      console.error(err);
      errors += 'توقّف الحفظ: ' + (err.message || err) + ' — ما لم يُحفظ يمكن إعادته من صفحته.';
    } finally {
      saving = false;
    }
    view.done = { count: ch.length, ids, name: chain(main, 3), errors, mainId: Object.keys(map).length && isNew(main.id) ? map[main.id] : main.id };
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
  function closeSheet() { S = null; const { bd, sh } = sheetEls(); bd.hidden = true; sh.hidden = true; sh.innerHTML = ''; render(); }
  function wantG() { const p = get(S.id); return S.kind === 'mother' ? 'f' : (her(p) ? 'm' : 'f'); }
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
    const sh = $('rw-sheet'); const p = get(S.id), g = wantG(), isM = S.kind === 'mother';
    const who = isM ? 'أم ' + p.name : (her(p) ? 'زوج ' + p.name : 'زوجة ' + p.name);
    let body;
    if (S.step === 'new') body = newPersonHtml(p, g);
    else body = `
      <h3>${esc(who)}</h3>
      <div class="rw-seg" data-seg="tab"><button type="button" class="${S.tab === 'in' ? 'on' : ''}" data-v="in">من الماجد</button><button type="button" class="${S.tab === 'out' ? 'on' : ''}" data-v="out">من عائلة أخرى</button></div>
      ${S.tab === 'in' ? `
        <input class="rw-inp" id="rw-sq" type="search" placeholder="${g === 'f' ? 'اسمها واسم أبيها، مثل: فاطمة محمد' : 'اسمه واسم أبيه'}" value="${esc(S.q || '')}" autocomplete="off" aria-label="بحث">
        <div class="rw-sres" id="rw-sres"></div>
        <button type="button" class="rw-addnew" data-rw="go-new" id="rw-go-new">＋ ${g === 'f' ? 'ليست في الشجرة؟ أضفها الآن' : 'ليس في الشجرة؟ أضفه الآن'}</button>
      ` : `
        <label class="rw-field"><span class="rw-lbl">اسم العائلة</span><input class="rw-inp" id="rw-ofam" placeholder="مثل: القحطاني" autocomplete="off"></label>
        <button type="button" class="btn btn-primary" data-rw="pick-out">${isM ? 'اختيار' : 'إضافة'}</button>
      `}
      <button type="button" class="btn btn-secondary" data-rw="close">إغلاق</button>`;
    sh.innerHTML = '<div class="rw-grip"></div>' + body;
    if (S.step !== 'new' && S.tab === 'in') { drawSres(); setTimeout(() => { const i = $('rw-sq'); if (i) i.focus(); }, 40); }
    else if (S.step !== 'new') setTimeout(() => { const i = $('rw-ofam'); if (i) i.focus(); }, 40);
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
  // يمنع العلاقات المستحيلة: أبو الأم/الزوجة لا يكون الشخص نفسه ولا أباه ولا أخاه ولا ابنه
  function clash(p, fa) {
    if (!fa) return '';
    if (String(fa.id) === String(p.id)) return p.name + ' نفسه';
    if (String(fa.id) === String(p.father)) return 'أبو ' + p.name;
    if (p.father != null && String(fa.father) === String(p.father)) return 'أخو ' + p.name;
    if (String(fa.father) === String(p.id)) return 'ابن ' + p.name;
    return '';
  }
  function newPersonHtml(p, g) {
    const fa = S.newFather != null ? get(S.newFather) : null;
    const name = (S.newName || '').trim();
    const bad = clash(p, fa);
    const dup = fa && name ? kidsOf(fa.id).find(k => k.g === g && nrm(k.name) === nrm(name)) : null;
    const same = fa ? kidsOf(fa.id).filter(k => k.g === g) : [];
    const sf = g === 'f';
    return `
      <h3>إضافة ${sf ? 'ابنة' : 'ابن'} من الماجد للشجرة</h3>
      <p class="rw-note">${sf ? 'تُضاف تحت أبيها' : 'يُضاف تحت أبيه'} في فرعه، ثم ${sf ? 'تُربط' : 'يُربط'} مباشرة — بدون مغادرة صفحة ${esc(get(view.id).name)}.</p>
      <label class="rw-field"><span class="rw-lbl">الاسم الأول</span><input class="rw-inp" id="rw-nn" value="${esc(name)}" autocomplete="off"></label>
      ${fa ? `
        <span class="rw-lbl">${sf ? 'أبوها' : 'أبوه'}</span>
        <div class="rw-chosen"><span><b>${esc(chain(fa, 4))}</b> · ${idTag(fa)}</span><button type="button" data-rw="clear-father">تغيير</button></div>
        ${bad ? `<div class="rw-preview"><span class="rw-miss-t"><b>⛔ ${esc(fa.name)} هذا هو ${esc(bad)} — لا يمكن.</b></span><span class="rw-note">يوجد أكثر من «${esc(fa.name)}». اضغط «تغيير» واختر الصحيح بالنظر لاسم أبيه وجده.</span></div>` : `
        <div class="rw-preview">
          <span>${sf ? 'ستُضاف' : 'سيُضاف'}: <b>${esc(name || '…')} ${esc(chain(fa, 3))}</b></span>
          ${dup ? `<span class="rw-miss-t"><b>⚠ يوجد «${esc(dup.name)}» تحت نفس الأب ${isNew(dup.id) ? '(أُضيف الآن)' : 'برقم ' + dup.id} — قد ${sf ? 'تكون هي' : 'يكون هو'}.</b></span>` : ''}
          ${same.length && !dup ? `<span class="rw-note">المسجّلون من ${sf ? 'بناته' : 'أبنائه'}: ${esc(same.map(s => s.name).join('، '))} — تأكّد أنه ليس منهم.</span>` : ''}
          ${S.kind === 'mother' && get(p.father) ? `<span class="rw-note">وتُسجَّل زوجةً لـ ${esc(chain(get(p.father), 2))} تلقائياً.</span>` : ''}
        </div>
        <div class="rw-row">
          ${dup ? `<button type="button" class="btn btn-secondary" data-rw="pick-in" data-pid="${dup.id}">نعم، ${sf ? 'هي' : 'هو'}</button>` : ''}
          <button type="button" class="btn btn-primary" data-rw="create-new" ${name ? '' : 'disabled'}>${dup ? 'لا، أضف جديد' + (sf ? 'ة' : '') : 'إضافة وربط'}</button>
        </div>`}
      ` : `
        <label class="rw-field"><span class="rw-lbl">${sf ? 'أبوها' : 'أبوه'} — ابحث باسمه واسم أبيه أو برقمه</span><input class="rw-inp" id="rw-fq" type="search" placeholder="مثل: محمد عبدالله" value="${esc(S.fq || '')}" autocomplete="off"></label>
        <div class="rw-sres" id="rw-fres">${fatherRes()}</div>
      `}
      <button type="button" class="btn btn-secondary" data-rw="back-pick">رجوع</button>`;
  }
  function fatherRes() {
    const q = (S.fq || '').trim(); if (!q) return '';
    const r = searchDrafts(q, 'm');
    return r.length ? r.map(x => resRow(x, 'set-father')).join('') : '<div class="rw-empty">لا يوجد. جرّب اسمه واسم أبيه.</div>';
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
      case 'goto': view.step = Number(b.dataset.i); render(); scrollTop(); break;
      case 'next': view.step++; render(); scrollTop(); break;
      case 'prev': view.step = Math.max(0, view.step - 1); render(); scrollTop(); break;
      case 'cancel': resetDraft(); view = { id: null, step: 0, done: null }; render(); setTimeout(() => $('rc-search').focus(), 30); break;
      case 'switch': select(b.dataset.id, true); break;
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
      case 'rm-sp': removeSpouse(d, Number(b.dataset.i)); render(); break;
      case 'sheet': openSheet({ kind: b.dataset.kind, id: d.id, tab: 'in', q: '', step: 'pick' }); break;
      case 'close': closeSheet(); break;
      case 'pick-in': {
        const t = get(S.id), w = { in: asId(b.dataset.pid) };
        const tgt = get(w.in), husband = S.kind === 'mother' ? get(t.father) : t;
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
      case 'back-pick': S.step = 'pick'; drawSheet(); break;
      case 'set-father': S.newFather = asId(b.dataset.pid); drawSheet(); break;
      case 'clear-father': S.newFather = null; drawSheet(); break;
      case 'create-new': {
        const t = get(S.id), name = (S.newName || '').trim(), fa = get(S.newFather);
        if (!name || !fa || clash(t, fa)) return;
        const nd = createDraft(name, wantG(), fa.id);
        if (S.kind === 'mother') setMother(t, { in: nd.id }); else addSpouse(t, { in: nd.id });
        closeSheet(); break;
      }
      case 'save': saveAll(); break;
      case 'checkin': toggleCheckin(); break;
      case 'photo': { const r = realP(view.id); if (r) openAdminEditModal(r); break; }
      case 'print': { const r = realP(view.done && view.done.mainId); if (r) printCard(r); break; }
      case 'next-person': view = { id: null, step: 0, done: null }; render(); setTimeout(() => $('rc-search').focus(), 30); break;
    }
  }
  function onInput(e) {
    const t = e.target;
    if (t.dataset && t.dataset.phone) { const d = get(t.dataset.phone); if (d) d.phone = t.value.trim(); return; }
    if (!S) return;
    if (t.id === 'rw-sq') { S.q = t.value; drawSres(); const g = $('rw-go-new'); if (g && t.value.trim()) g.textContent = `＋ أضف «${t.value.trim().split(/\s+/)[0]}» للشجرة الآن`; }
    else if (t.id === 'rw-nn') { S.newName = t.value; const c = document.querySelector('#rw-sheet [data-rw="create-new"]'); if (c) c.disabled = !t.value.trim(); }
    else if (t.id === 'rw-fq') { S.fq = t.value; $('rw-fres').innerHTML = fatherRes(); }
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
        $('rc-results').addEventListener('click', e => { const it = e.target.closest('.rc-item'); if (it) select(it.dataset.id); });
        document.addEventListener('click', e => { if (!e.target.closest('.rc-search-wrap')) $('rc-results').style.display = 'none'; });
        const panel = $('rc-panel');
        panel.addEventListener('click', onClick);
        panel.addEventListener('input', onInput);
        document.addEventListener('keydown', onKey);
        window.addEventListener('beforeunload', e => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
      }
      listenAttendance();
      if (view.id == null && !view.done) setTimeout(() => $('rc-search').focus(), 50);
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
