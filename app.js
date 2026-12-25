// =====================================================================
// منطق الصفحة العامة: عرض الشجرة، الإحصائيات، إضافة/تحديث فرد (كطلب)،
// البحث، وحاسبة صلة القرابة.
// =====================================================================

let allPersons = [];              // كل الأشخاص المعتمدين
let personsByDisplayId = {};      // { "3": personObj, ... }
let selectedTargetPerson = null;  // الشخص الذي تم الضغط عليه
let selectedRelationType = null;  // 'son' | 'daughter' | 'brother' | 'sister'
let selectedPhotoFile = null;     // صورة طلب الإضافة
let selectedUpdatePhotoFile = null; // صورة طلب التحديث
let urlPersonOpened = false;
let pendingMembers = []; // قائمة الأفراد المُجهّزين لإرسالهم ضمن طلب واحد

const RELATION_LABELS = {
  son: 'ابن',
  daughter: 'ابنة',
  brother: 'أخ',
  sister: 'أخت'
};

// أي "ابن" أو "أخ" ذكر تلقائياً، وأي "ابنة" أو "أخت" أنثى تلقائياً
const RELATION_TO_GENDER = {
  son: 'male',
  brother: 'male',
  daughter: 'female',
  sister: 'female'
};

// ---------------------------------------------------------------------
// تحميل البيانات (تحديث مباشر Realtime)
// ---------------------------------------------------------------------
// مؤشر التحميل: رسائل تتغير مع طول الانتظار، ويختفي عند وصول أول دفعة من البيانات
const siteLoader = {
  timers: [],
  start() {
    const t = document.getElementById('sl-t');
    if (!t) return;
    this.timers.push(setTimeout(() => { t.textContent = 'لحظات… نتحقق من أمان الاتصال'; }, 3500));
    this.timers.push(setTimeout(() => { t.textContent = 'الاتصال أبطأ من المعتاد — ما زلنا نحمّل البيانات…'; }, 12000));
  },
  done() {
    this.timers.forEach(clearTimeout); this.timers = [];
    document.body.classList.remove('is-loading');
    const el = document.getElementById('site-loader');
    if (el) { el.classList.add('sl-hide'); setTimeout(() => el.remove(), 450); }
  },
  fail() {
    this.timers.forEach(clearTimeout); this.timers = [];
    const el = document.getElementById('site-loader'), t = document.getElementById('sl-t');
    if (!el || !t) return;
    el.classList.add('sl-err');
    t.innerHTML = 'تعذّر تحميل البيانات — تحقق من الاتصال <button type="button" class="sl-retry" onclick="location.reload()">إعادة المحاولة</button>';
  }
};

function listenToPersons() {
  siteLoader.start();
  db.collection('persons').orderBy('displayId').onSnapshot(snapshot => {
    allPersons = [];
    personsByDisplayId = {};
    snapshot.forEach(doc => {
      const p = { id: doc.id, ...doc.data() };
      allPersons.push(p);
      personsByDisplayId[String(p.displayId)] = p;
    });
    renderStats();
    renderTree();
    siteLoader.done();
    if (!urlPersonOpened) { urlPersonOpened = true; openPersonFromUrl(); }
  }, err => {
    console.error(err);
    siteLoader.fail();
    showToast('تعذر تحميل بيانات الشجرة. تحقق من إعدادات Firebase.', true);
  });
}

// ---------------------------------------------------------------------
// الإحصائيات
// ---------------------------------------------------------------------
function renderStats() {
  const total = allPersons.length;
  const male = allPersons.filter(p => p.gender === 'male').length;
  const female = allPersons.filter(p => p.gender === 'female').length;
  const alive = allPersons.filter(p => p.status === 'alive').length;
  const dead = allPersons.filter(p => p.status === 'death').length;

  document.getElementById('stat-total').textContent = total;
  document.getElementById('stat-male').textContent = male;
  document.getElementById('stat-female').textContent = female;
  document.getElementById('stat-alive').textContent = alive;
  document.getElementById('stat-dead').textContent = dead;

  renderRelatedFamilies();
}

/**
 * مفتاح موحّد لمقارنة أسماء العوائل حتى لا تتكرر بسبب اختلاف
 * الهمزات أو التشكيل أو المسافات أو بادئة "آل".
 */
// أسماء عوائل الشخص: تدعم الحقل الجديد (قائمة) والقديم (نص واحد)
function personFamilies(p) {
  if (Array.isArray(p.spouseFamilies)) return p.spouseFamilies.filter(Boolean);
  return p.spouseFamily ? [p.spouseFamily] : [];
}

// توحيد الحروف العربية حتى تتطابق الصيغ المختلفة في البحث:
// أ/إ/آ/ٱ → ا ، ة → ه ، ى → ي ، ؤ → و ، ئ → ي ، وإزالة التشكيل والتطويل
function normalizeArabic(s) {
  return String(s || '')
    .replace(/[ً-ْٰـ]/g, '')   // تشكيل وتطويل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// مفتاح مقارنة الأسماء الأولى لاكتشاف التكرار ("عبد الله" = "عبدالله" = "عبدُالله")
function nameKey(name) {
  return normalizeArabic(name).replace(/\s+/g, '');
}

// يبحث عن شخص بنفس الاسم تحت نفس الأب: في الشجرة، أو ضمن الأفراد المجهّزين في نفس الطلب
function findDuplicateSibling(parentKey, firstName, pending) {
  const k = nameKey(firstName);
  if (!k || !parentKey) return null;
  const inTree = allPersons.find(p => String(p.parentKey) === String(parentKey) && nameKey(p.firstName) === k);
  if (inTree) return { person: inTree };
  const inPending = (pending || []).find(m => String(m.parentKey) === String(parentKey) && nameKey(m.firstName) === k);
  if (inPending) return { pending: inPending };
  return null;
}

function familyKey(name) {
  // نفس التوحيد مع إزالة أداة التعريف "ال/آل" في بداية اسم العائلة
  return normalizeArabic(name).replace(/^(ال|آل)\s*/, '').trim();
}

// عائلتنا نفسها لا تُحسب ضمن "العوائل المنتسبون معهم"
const OWN_FAMILY_KEYS = new Set([familyKey('الماجد'), familyKey('ماجد')]);


// ---------------------------------------------------------------------
// عند الضغط على اسم عائلة: عرض الأفراد المرتبطين بها
// ---------------------------------------------------------------------
function openFamilyMembersModal(displayName, key) {
  const list = document.getElementById('family-members-list');
  const title = document.getElementById('family-members-title');
  const sub = document.getElementById('family-members-sub');
  if (!list) return;

  const members = allPersons.filter(p =>
    personFamilies(p).some(v => familyKey(v) === key)
  ).sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0));

  title.textContent = 'عائلة ' + displayName;
  sub.textContent = members.length === 1
    ? 'فرد واحد من عائلتنا مرتبط بها'
    : members.length + ' أفراد من عائلتنا مرتبطون بها';

  list.innerHTML = members.map(p => {
    const rel = p.gender === 'female' ? 'عائلة الزوج' : 'عائلة الزوجة';
    return `
      <div class="search-result-item" data-goto="${p.displayId}">
        <img src="${safeImgSrc(p.photoURL, defaultAvatar(p.gender))}" alt="">
        <span class="sr-name">
          <b class="sr-id">(${p.displayId})</b> ${escapeHtmlLocal(shortLineage(p, 2))}
          <span class="sr-rel">${rel}</span>
        </span>
      </div>`;
  }).join('');

  list.style.display = 'block';
  list.querySelectorAll('[data-goto]').forEach(el => {
    el.addEventListener('click', () => {
      const id = el.dataset.goto;
      closeFamilyMembersModal();
      setTimeout(() => {
        scrollToPerson(id);
        const p = personsByDisplayId[id];
        if (p) openChoiceModal(p);
      }, 150);
    });
  });

  document.getElementById('family-members-modal').classList.add('open');
}

function closeFamilyMembersModal() {
  document.getElementById('family-members-modal').classList.remove('open');
}

// العوائل المنتسبة: «مجرّة» دوائر حول شعار العائلة.
// لكل عائلة: عدد الروابط، ومنها كم مرة هي «عائلة الزوجة» (رجالنا تزوّجوا منهم)
// وكم مرة هي «عائلة الزوج» (نساؤنا تزوّجن منهم).
const FG_ICON_W = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="5.5"/><path d="M12 14.5V22M8.5 18.5h7"/></svg>';
const FG_ICON_H = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="14" r="5.5"/><path d="M14 10l6-6M15 4h5v5"/></svg>';
let fgFamilies = [], fgLastW = 0, fgResizeT = null, fgWired = false;
let fgView = (() => { try { return localStorage.getItem('fgView') === 'list' ? 'list' : 'galaxy'; } catch (e) { return 'galaxy'; } })();

function renderRelatedFamilies() {
  const stats = new Map();
  allPersons.forEach(p => {
    personFamilies(p).forEach(v => {
      const raw = String(v).trim().replace(/\s+/g, ' ');
      if (!raw) return;
      const key = familyKey(raw);
      if (!key || OWN_FAMILY_KEYS.has(key)) return; // نتجاهل عائلة الماجد نفسها
      if (!stats.has(key)) stats.set(key, { name: raw, count: 0, wives: 0, husbands: 0, key });
      const f = stats.get(key);
      f.count += 1;
      if (p.gender === 'female') f.husbands += 1; else f.wives += 1;
    });
  });
  fgFamilies = Array.from(stats.values())
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));

  const countEl = document.getElementById('stat-families');
  if (countEl) countEl.textContent = fgFamilies.length;
  const c = document.getElementById('fg-count'), l = document.getElementById('fg-links');
  if (c) c.textContent = fgFamilies.length;
  if (l) l.textContent = fgFamilies.reduce((n, f) => n + f.count, 0);
  wireFamilyGalaxy();
  applyFgView();
}

// «شبكة» أو «قائمة» — يُحفظ اختيار الزائر في متصفحه
function applyFgView() {
  const stage = document.getElementById('fg-stage'), list = document.getElementById('fl-wrap');
  const card = document.getElementById('families-card');
  if (!stage || !list) return;
  document.querySelectorAll('[data-fg-view]').forEach(b => {
    const on = b.dataset.fgView === fgView;
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
  });
  if (card) card.classList.toggle('is-list', fgView === 'list');
  stage.hidden = fgView === 'list';
  list.hidden = fgView !== 'list';
  const sub = document.getElementById('fg-sub');
  if (sub) sub.textContent = fgView === 'list'
    ? 'مرتّبة بعدد روابط المصاهرة — اضغط على أي عائلة لمعرفة أفرادنا المرتبطين بها'
    : 'حجم الدائرة = عدد روابط المصاهرة — اضغط على أي عائلة لمعرفة أفرادنا المرتبطين بها';
  if (fgView === 'list') { drawFamilyList(); requestAnimationFrame(updateListHint); } else drawFamilyGalaxy();
}

// القائمة: شريط لكل عائلة مقسوم (وردي: عائلة الزوجة، أزرق: عائلة الزوج) + العدد
function drawFamilyList() {
  const box = document.getElementById('fg-list');
  if (!box) return;
  if (!fgFamilies.length) {
    box.innerHTML = '<div class="families-empty">لم تُسجَّل أي عائلة بعد.</div>';
    return;
  }
  const max = fgFamilies[0].count || 1;
  box.innerHTML = fgFamilies.map((f, i) => {
    const w = (f.count / max) * 100;
    const label = `عائلة ${f.name}: ${f.count} ${f.count === 1 ? 'رابط' : 'روابط'} — ${fgSplitText(f)}`;
    return `<button type="button" class="fl-row" data-fam="${escapeHtmlLocal(f.key)}" title="${escapeHtmlLocal(label)}" aria-label="${escapeHtmlLocal(label)}">
        <span class="fl-rank${i < 3 ? ' top' : ''}">${i + 1}</span>
        <span class="fl-name"><b>${escapeHtmlLocal(f.name)}</b>
          <span class="fl-split">${f.husbands ? `<span class="fg-pill fh">${FG_ICON_H}${f.husbands}</span>` : ''}${f.wives ? `<span class="fg-pill fw">${FG_ICON_W}${f.wives}</span>` : ''}</span></span>
        <span class="fl-track"><span class="fl-bar" style="width:${Math.max(6, w).toFixed(1)}%">${f.wives ? `<span class="fl-w" style="flex:${f.wives}"></span>` : ''}${f.husbands ? `<span class="fl-h" style="flex:${f.husbands}"></span>` : ''}</span></span>
        <span class="fl-total">${f.count}</span>
      </button>`;
  }).join('');
  box.scrollTop = 0;
  updateListHint();
}

// مؤشر «مرّر للأسفل»: يوضّح كم عائلة بقيت تحت، ويختفي عند الوصول للنهاية
function updateListHint() {
  const box = document.getElementById('fg-list'), btn = document.getElementById('fl-down'), t = document.getElementById('fl-down-t');
  const wrap = document.getElementById('fl-wrap');
  if (!box || !btn || !t) return;
  const rows = [...box.querySelectorAll('.fl-row')];
  const lim = box.getBoundingClientRect().bottom;
  const below = rows.filter(r => r.getBoundingClientRect().top >= lim - 8).length;
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  btn.hidden = atEnd || below === 0;
  if (wrap) wrap.classList.toggle('at-end', atEnd);
  t.textContent = below === 1 ? 'عائلة أخرى بالأسفل — اسحب للأسفل' : `${below} ${below <= 10 ? 'عوائل' : 'عائلة'} أخرى بالأسفل — اسحب للأسفل`;
}

// يصغّر خط الاسم حتى يظهر كاملاً داخل الدائرة (بعد الرسم، بقياس فعلي)
function fitFamilyNames() {
  document.querySelectorAll('#fg-stage .fg-b').forEach(b => {
    const n = b.querySelector('.fg-n'); if (!n) return;
    const avail = b.clientWidth * 0.84;
    let fs = parseFloat(getComputedStyle(n).fontSize), guard = 0;
    while (n.scrollWidth > avail && fs > 8 && guard++ < 30) { fs -= 0.5; n.style.fontSize = fs + 'px'; }
    // ضمان أخير: إن لم يتسع المحتوى كله (أيقونات + اسم + عدد) داخل الدائرة نصغّره قليلاً
    const inn = b.querySelector('.fg-in');
    if (inn) {
      inn.style.transform = '';
      const r = Math.hypot(inn.scrollWidth, inn.scrollHeight) / (b.clientWidth * 0.97);
      if (r > 1) inn.style.transform = `scale(${(1 / r).toFixed(3)})`;
    }
  });
}

// يقسم الاسم متعدد الكلمات على سطرين متوازنين
function fgNameLines(name) {
  const w = String(name).trim().split(/\s+/);
  if (w.length < 2 || name.length <= 8) return [name];
  let best = null;
  for (let i = 1; i < w.length; i++) {
    const a = w.slice(0, i).join(' '), b = w.slice(i).join(' ');
    const m = Math.max(a.length, b.length);
    if (!best || m < best.m) best = { m, lines: [a, b] };
  }
  return best.lines;
}

function fgSplitText(f) {
  return [f.wives ? `عائلة الزوجة ${f.wives}` : '', f.husbands ? `عائلة الزوج ${f.husbands}` : ''].filter(Boolean).join(' · ');
}

function wireFamilyGalaxy() {
  if (fgWired) return;
  const stage = document.getElementById('fg-stage');
  if (!stage) return;
  fgWired = true;
  document.querySelectorAll('[data-fg-view]').forEach(b => b.addEventListener('click', () => {
    fgView = b.dataset.fgView;
    try { localStorage.setItem('fgView', fgView); } catch (e) { /* التخزين غير متاح */ }
    applyFgView();
  }));
  const list = document.getElementById('fg-list');
  if (list) list.addEventListener('scroll', () => { window.requestAnimationFrame(updateListHint); }, { passive: true });
  const down = document.getElementById('fl-down');
  if (down && list) down.addEventListener('click', () => list.scrollBy({ top: list.clientHeight * 0.8, behavior: 'smooth' }));
  if (list) list.addEventListener('click', e => {
    const b = e.target.closest('[data-fam]');
    if (!b) return;
    const f = fgFamilies.find(x => x.key === b.dataset.fam);
    if (f) openFamilyMembersModal(f.name, f.key);
  });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (fgView === 'galaxy') fitFamilyNames(); });
  stage.addEventListener('click', e => {
    const b = e.target.closest('[data-fam]');
    if (!b) return;
    const f = fgFamilies.find(x => x.key === b.dataset.fam);
    if (f) openFamilyMembersModal(f.name, f.key);
  });
  window.addEventListener('resize', () => {
    clearTimeout(fgResizeT);
    fgResizeT = setTimeout(() => { if (fgView === 'galaxy' && stage.clientWidth !== fgLastW) drawFamilyGalaxy(); }, 180);
  });
}

// تعبئة الدوائر: الأكبر قرب الشعار، وكل دائرة تُوضع ملاصقة لما سبقها في أقرب مكان للمركز.
// على الشاشة العريضة يتمدّد الشكل أفقياً (بيضوي)، وعلى الجوال يكون دائرياً.
function drawFamilyGalaxy() {
  const stage = document.getElementById('fg-stage');
  if (!stage) return;
  const W = stage.clientWidth;
  fgLastW = W;
  if (!fgFamilies.length) {
    stage.style.height = '';
    stage.innerHTML = '<div class="families-empty">لم تُسجَّل أي عائلة بعد — تُضاف تلقائياً عند تحديد «متزوج/متزوجة» وكتابة اسم عائلة الزوج أو الزوجة.</div>';
    return;
  }
  // من كبّر الخط في متصفحه: نكبّر الدوائر معه بدل أن تضيق الكتابة
  const rootFs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  let mult = Math.min(1.6, Math.max(1, rootFs / 16));
  for (let attempt = 0; attempt < 3; attempt++) {
    renderFamilyGalaxy(stage, W, mult);
    const need = fgOverflowRatio(stage);
    if (need <= 1.03) break;
    mult = Math.min(2, mult * Math.min(1.35, need));
  }
  fitFamilyNames();
}

// كل العوائل في شكل واحد: أحجام الدوائر تُضبط حسب عددها ومساحة الشاشة
// (تصغر كلما زاد العدد، لكن لا تنزل عن حجم يبقي الاسم والأرقام مقروءة).
function renderFamilyGalaxy(stage, W, mult) {
  const mobile = W < 620;
  const n = fgFamilies.length;
  const max = fgFamilies[0].count || 1;
  const rFloor = mobile ? 31 : 39;                          // أصغر دائرة مقروءة
  let rMin = mobile ? 38 : 46, rMax = mobile ? 64 : 86;
  // المساحة المستهدفة: الجوال ≈ مربع ونصف من عرضه، الكمبيوتر ≈ عرضه × 0.7
  const targetArea = mobile ? W * W * 1.15 : W * Math.max(420, W * 0.55);
  const area = fgFamilies.reduce((a, f) => { const r = rMin + (rMax - rMin) * Math.sqrt(f.count / max); return a + Math.PI * r * r; }, 0) * 1.32;
  const shrink = Math.min(1, Math.sqrt(targetArea / area));
  rMin = Math.max(rFloor, rMin * shrink); rMax = Math.max(rMin * 1.45, rMax * Math.max(shrink, 0.72));
  rMin *= mult; rMax *= mult;                                // الخط المكبّر يكبّر الدوائر (ويطول الشكل)
  const core = Math.max(rMin * 1.15, (mobile ? 46 : 62) * Math.min(1.2, Math.max(shrink, 0.8)) * Math.min(mult, 1.3)), gap = mobile ? 2.5 : 4;
  const items = fgFamilies.map((f, i) => ({ f, i, r: rMin + (rMax - rMin) * Math.sqrt(f.count / max) }));
  const step = n > 45 ? 8 : 6;
  // الشكل لا يتجاوز عرض الشاشة أبداً، ويُملأ العرض كاملاً قبل أن يطول (بدل عمود ضيّق)
  const halfW = (W - 8) / 2;
  const ax = mobile ? 1 : Math.min(2.6, Math.max(1.3, W / 470));
  const P = mobile ? 3 : 2;                                  // الجوال: مستطيل بحواف دائرية — الكمبيوتر: بيضوي
  const score = (x, y) => Math.pow(Math.pow(Math.abs(x) / ax, P) + Math.pow(Math.abs(y), P), 1 / P);
  const pack = () => {
    const placed = [{ x: 0, y: 0, r: core + 6, core: true }];
    items.forEach(it => {
      let best = null;
      for (const p of placed) {
        for (let a = 0; a < 360; a += step) {
          const t = a * Math.PI / 180, d = p.r + it.r + gap;
          const x = p.x + Math.cos(t) * d, y = p.y + Math.sin(t) * d;
          if (Math.abs(x) + it.r > halfW) continue;
          let hit = false;
          for (const q of placed) { const dx = q.x - x, dy = q.y - y, m = q.r + it.r + gap - 0.5; if (dx * dx + dy * dy < m * m) { hit = true; break; } }
          if (hit) continue;
          const s = score(x, y);
          if (!best || s < best.s) best = { x, y, s };
        }
      }
      if (!best) best = { x: 0, y: placed.reduce((m, q) => Math.max(m, q.y + q.r), 0) + it.r + gap };
      placed.push({ ...it, x: best.x, y: best.y });
    });
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    placed.forEach(p => { x0 = Math.min(x0, p.x - p.r); x1 = Math.max(x1, p.x + p.r); y0 = Math.min(y0, p.y - p.r); y1 = Math.max(y1, p.y + p.r); });
    return { placed, x0, x1, y0, y1 };
  };
  const L = pack();
  const { placed, x0, x1, y0, y1 } = L;
  const k = Math.min(1.05, (W - 6) / (x1 - x0));
  stage.style.height = Math.ceil((y1 - y0) * k + 10) + 'px';
  const cx = W / 2 - ((x0 + x1) / 2) * k, cy = 5 - y0 * k;
  stage.innerHTML = placed.map(p => {
    const X = (cx + p.x * k).toFixed(1), Y = (cy + p.y * k).toFixed(1), D = p.r * 2 * k;
    if (p.core) {
      const cd = (core * 2 * k).toFixed(1);
      return `<div class="fg-core" style="left:${X}px;top:${Y}px;width:${cd}px;height:${cd}px"><img src="logo-header.webp?v=1" alt="عائلة الماجد"></div>`;
    }
    const f = p.f, tier = p.i === 0 ? 't1' : p.i < 4 ? 't2' : p.i < 10 ? 't3' : 't4';
    // الأسماء الطويلة (مثل «سادة الصالح السلمان») تُقسم على سطرين ويصغر الخط ليتسع داخل الدائرة
    const lines = fgNameLines(f.name);
    const longest = Math.max(...lines.map(x => x.length));
    const fs = Math.max(9.5, Math.min(18 * mult, D / 6, (D * (lines.length > 1 ? 0.74 : 0.8)) / (longest * 0.56)));
    const ps = Math.max(8.5, Math.min(13 * mult, D / 8.6));
    // تحت العدد: ♂ أزرق (عائلة الزوج) و♀ وردي (عائلة الزوجة)
    const pills = [f.husbands ? `<span class="fg-pill fh">${FG_ICON_H}${f.husbands}</span>` : '', f.wives ? `<span class="fg-pill fw">${FG_ICON_W}${f.wives}</span>` : ''].join('');
    const label = `عائلة ${f.name}: ${f.count} ${f.count === 1 ? 'رابط' : 'روابط'} — ${fgSplitText(f)}`;
    return `<button type="button" class="fg-b ${tier}" data-fam="${escapeHtmlLocal(f.key)}" style="left:${X}px;top:${Y}px;width:${D.toFixed(1)}px;height:${D.toFixed(1)}px;--fs:${fs.toFixed(1)}px;--ps:${ps.toFixed(1)}px" title="${escapeHtmlLocal(label)}" aria-label="${escapeHtmlLocal(label)}">
        <span class="fg-in"><span class="fg-n">${lines.map(escapeHtmlLocal).join('<br>')}</span><span class="fg-c">${f.count}</span><span class="fg-ps">${pills}</span></span>
      </button>`;
  }).join('');
}

// هل يخرج المحتوى (الاسم + العدد + الأيقونات) عن الدائرة؟ يُرجع النسبة المطلوبة للتكبير
function fgOverflowRatio(stage) {
  let need = 1;
  stage.querySelectorAll('.fg-b').forEach(b => {
    const inn = b.querySelector('.fg-in'); if (!inn) return;
    const pills = b.querySelector('.fg-ps');
    const w = Math.max(pills ? pills.scrollWidth : 0, 0), h = inn.scrollHeight;
    const D = b.clientWidth;
    need = Math.max(need, Math.hypot(w, h) / (D * 0.98));
  });
  return need;
}

// ---------------------------------------------------------------------
// بناء وعرض الشجرة (من أعلى إلى أسفل، بحسب الأجيال)
// ---------------------------------------------------------------------
function renderTree() {
  const container = document.getElementById('tree-forest');
  container.innerHTML = '';

  if (allPersons.length === 0) {
    container.innerHTML = '<div class="empty-state">لا يوجد أي أفراد في الشجرة بعد. يقوم المدير بإضافة أول فرد (الجد الأول) من لوحة التحكم.</div>';
    return;
  }

  // تجميع الأبناء حسب parentKey
  const childrenByParentKey = {};
  allPersons.forEach(p => {
    const key = String(p.parentKey);
    if (!childrenByParentKey[key]) childrenByParentKey[key] = [];
    childrenByParentKey[key].push(p);
  });

  // عدّاد إجمالي الذرية تحت كل شخص (مع تخزين مؤقّت)
  const descMemo = {};
  const descOf = (id) => {
    id = String(id);
    if (descMemo[id] != null) return descMemo[id];
    const ks = childrenByParentKey[id] || [];
    let c = ks.length;
    for (const k of ks) c += descOf(k.displayId);
    descMemo[id] = c; return c;
  };
  renderTree._descOf = descOf;

  // تحديد الجذور الافتراضية (تبدأ بـ v) ثم عرض كل مجموعة كشجرة منفصلة
  const virtualRootKeys = Object.keys(childrenByParentKey)
    .filter(k => k.startsWith('v'))
    .sort((a, b) => {
      const minOf = key => Math.min(...(childrenByParentKey[key] || []).map(p => Number(p.displayId) || 1e9));
      return minOf(a) - minOf(b);
    });

  virtualRootKeys.forEach(vKey => {
    const rootPersons = (childrenByParentKey[vKey] || [])
      .slice()
      .sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0));
    const ul = document.createElement('ul');
    ul.className = 'tree-list root-list';
    rootPersons.forEach(p => {
      ul.appendChild(buildPersonNode(p, childrenByParentKey));
    });
    container.appendChild(ul);
  });

  applyTreeZoom();
  enableTreePan(document.getElementById('tree-viewport'));

  // توسيط الجذر (المعرّف 1) في منتصف الشاشة بعد اكتمال الرسم
  centerTreeOnRootSoon();
}

// توسيط بطاقة الشخص صاحب المعرّف 1 (أو أول جذر) أفقياً داخل نافذة عرض الشجرة
let treeCenteredOnce = false;
function centerTreeOnRoot() {
  const vp = document.getElementById('tree-viewport');
  // إن لم يكن للإطار مقاس بعد فالتخطيط لم يكتمل — نُعيد false ليُعاد المحاولة
  if (!vp || !vp.clientWidth) return false;

  const root = document.getElementById('person-node-1') || vp.querySelector('.person-node');
  if (!root || !root.getBoundingClientRect().width) return false;

  const vpRect = vp.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  // الموضع الحقيقي لمركز البطاقة داخل المحتوى (يعمل مع RTL وقيم التمرير السالبة)
  const rootCenterInContent = (rootRect.left - vpRect.left) + vp.scrollLeft + rootRect.width / 2;

  vp.scrollLeft = rootCenterInContent - vp.clientWidth / 2;
  vp.scrollTop = 0;
  treeCenteredOnce = true;
  return true;
}

// يحاول التوسيط عدة مرات حتى يكتمل التخطيط والخطوط والصور
// (مهم على الجوال حيث يتأخر حساب المقاسات بعد تدوير الشاشة أو تحميل الخطوط)
function centerTreeOnRootSoon() {
  let tries = 0;
  const attempt = () => {
    // ننجح مرة ثم نعيدها مرة أخيرة بعد استقرار التخطيط تماماً
    if (centerTreeOnRoot()) {
      setTimeout(centerTreeOnRoot, 200);
      return;
    }
    if (++tries > 25) return;
    setTimeout(attempt, 120);
  };
  // لا نعتمد على rAF وحده لأنه متوقّف في التبويبات الخلفية
  setTimeout(attempt, 0);
}

function buildPersonNode(person, childrenByParentKey) {
  const li = document.createElement('li');
  const kids = childrenByParentKey[String(person.displayId)] || [];
  if (kids.length > 0) li.className = 'collapsed';   // مطويّ من الأعلى: يُفتح بالضغط على البطاقة

  const node = document.createElement('div');
  const isDead = person.status === 'death';
  const female = person.gender === 'female';
  node.className = `person-node ${person.gender}${isDead ? ' deceased' : ''}`;
  node.id = 'person-node-' + person.displayId;
  // الضغط على البطاقة/الاسم → إظهار/إخفاء الأبناء (أو فتح البطاقة إن لم يكن له أبناء)
  node.addEventListener('click', () => {
    if (kids.length) li.classList.toggle('collapsed');
    else openChoiceModal(person);
  });

  const photoWrap = document.createElement('div');
  photoWrap.className = 'photo-wrap';
  const img = document.createElement('img');
  img.className = 'person-photo';
  img.src = person.photoURL || defaultAvatar(person.gender);
  img.alt = person.firstName;
  photoWrap.appendChild(img);
  if (isDead) {
    const ribbon = document.createElement('span');
    ribbon.className = 'mourning-ribbon';
    photoWrap.appendChild(ribbon);
  }
  node.appendChild(photoWrap);

  const nameEl = document.createElement('div');
  nameEl.className = 'person-name';
  nameEl.textContent = person.firstName;
  node.appendChild(nameEl);

  // المعرّف داخل حبة ذهبية: ID: 147
  const idEl = document.createElement('div');
  idEl.className = 'person-id';
  idEl.textContent = 'ID: ' + person.displayId;
  node.appendChild(idEl);

  // الحالة الاجتماعية فقط (بدون ذكر الجنس أو كلمة متوفى)
  const marital = person.maritalStatus === 'married' ? (female ? 'متزوجة' : 'متزوج') : '';
  if (marital) {
    const m = document.createElement('div');
    m.className = 'person-meta';
    m.textContent = marital;
    node.appendChild(m);
  }

  // صفّ الإجراءات: عدّاد الذرية الذهبي + أيقونة فتح الصفحة المنفردة
  const total = (typeof renderTree._descOf === 'function') ? renderTree._descOf(person.displayId) : kids.length;
  const actions = document.createElement('div');
  actions.className = 'person-actions';
  if (total > 0) {
    const count = document.createElement('span');
    count.className = 'person-count';
    count.title = 'إجمالي الذرية (أبناء وأحفاد)';
    count.textContent = '👥 ' + total;
    actions.appendChild(count);
  }
  const gear = document.createElement('button');
  gear.type = 'button';
  gear.className = 'person-gear';
  gear.title = 'عرض / تحديث البيانات / إضافة فرد';
  gear.textContent = '✎';
  gear.addEventListener('click', (e) => { e.stopPropagation(); openChoiceModal(person); });
  actions.appendChild(gear);
  node.appendChild(actions);

  li.appendChild(node);

  if (kids.length > 0) {
    const ul = document.createElement('ul');
    ul.className = 'tree-list';
    kids.forEach(k => ul.appendChild(buildPersonNode(k, childrenByParentKey)));
    li.appendChild(ul);
  }
  return li;
}

function defaultAvatar(gender) {
  // صورة افتراضية بسيطة (SVG) حسب الجنس
  const color = gender === 'female' ? '%23b23b6b' : '%232f6f9e';
  return `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='50' fill='${color}' opacity='0.25'/><circle cx='50' cy='38' r='18' fill='${color}'/><ellipse cx='50' cy='82' rx='30' ry='22' fill='${color}'/></svg>`;
}

/**
 * يصغّر الصورة داخل المتصفح ويحوّلها إلى نص Base64 (بدون رفعها لأي خادم خارجي)
 */
function resizeImageToBase64(file, maxSize = 220, quality = 0.7) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let w = img.width, h = img.height;
        if (w > h && w > maxSize) { h = Math.round(h * maxSize / w); w = maxSize; }
        else if (h >= w && h > maxSize) { w = Math.round(w * maxSize / h); h = maxSize; }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('تعذرت قراءة الصورة'));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error('تعذرت قراءة الملف'));
    reader.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------------
// نافذة اختيار الإجراء: تحديث المعلومات / إضافة فرد جديد
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// سلسلة الآباء: الأب ثم الجد ثم جد الأب... حتى أعلى الشجرة
// ---------------------------------------------------------------------
function ancestorsOf(person, limit) {
  const chain = [];
  const seen = new Set([String(person.displayId)]);
  let cur = person;
  const max = limit || 60;

  while (chain.length < max) {
    const pk = String(cur.parentKey || '');
    // الجذر يبدأ مفتاحه بحرف v أي لا والد له
    if (!pk || pk.startsWith('v')) break;
    const parent = personsByDisplayId[pk];
    if (!parent || seen.has(String(parent.displayId))) break;
    seen.add(String(parent.displayId));
    chain.push(parent);
    cur = parent;
  }
  return chain;
}

// الاسم مع عدد محدود من الآباء: "حسن علي أحمد"
function shortLineage(person, depth) {
  const names = [person.firstName].concat(
    ancestorsOf(person, depth || 2).map(a => a.firstName)
  );
  return names.filter(Boolean).join(' ');
}

// عنصر واحد في قائمة اقتراحات الأشخاص (مشترك بين «ابحث عن شخص» و«صلة القرابة»)
function personSuggestionHtml(p, attr) {
  const rest = ancestorsOf(p, 2).map(a => a.firstName).filter(Boolean).join(' ');
  return `
    <div class="search-result-item" ${attr}="${p.displayId}">
      <img src="${safeImgSrc(p.photoURL, defaultAvatar(p.gender))}" alt="">
      <span class="sr-name"><b>${escapeHtmlLocal(p.firstName || '')}</b>${rest ? ' <span class="sr-rest">' + escapeHtmlLocal(rest) + '</span>' : ''}</span>
      <span class="sr-id">${p.displayId}</span>
    </div>`;
}

// يبحث عن الأشخاص بالمعرّف أو بالاسم (الأول، أو الثنائي، أو الثلاثي)
function findPersons(query, limit) {
  const q = String(query || '').trim();
  if (!q) return [];
  if (/^\d+$/.test(q)) return allPersons.filter(p => String(p.displayId) === q);
  const tokens = nameSearchTokens(q);
  if (!tokens.length) return [];
  // الترتيب: الاسم المطابق تماماً أولاً (حسن)، ثم ما يبدأ به (حسنين)، ثم ما يحتويه (محسن)
  const rank = p => {
    const n = normalizeArabic(p.firstName);
    return n === tokens[0] ? 0 : (n.startsWith(tokens[0]) ? 1 : 2);
  };
  const out = allPersons
    .filter(p => p.firstName && matchByNameTokens(p, tokens))
    .map(p => ({ p, r: rank(p) }))
    .sort((a, b) => a.r - b.r || (Number(a.p.displayId) - Number(b.p.displayId)))
    .map(x => x.p);
  return limit ? out.slice(0, limit) : out;
}

// يفكّك نص البحث إلى كلمات مُوحّدة (اسم، اسم الأب، اسم الجد) — حتى 3 كلمات
function nameSearchTokens(query) {
  return normalizeArabic(query).split(' ').filter(Boolean).slice(0, 3);
}

// يطابق الشخص حسب سلسلة النسب: الكلمة الأولى = اسمه، الثانية = أبوه، الثالثة = جدّه
// (الكلمة الأولى تُطابق الاسم الأول فقط، فلا يظهر من اسمه الأول مختلف)
function matchByNameTokens(person, tokens) {
  if (!tokens.length) return false;
  const names = [person.firstName].concat(ancestorsOf(person, tokens.length - 1).map(a => a.firstName));
  for (let i = 0; i < tokens.length; i++) {
    if (!names[i] || !normalizeArabic(names[i]).includes(tokens[i])) return false;
  }
  return true;
}

// الاسم الكامل حتى نهاية الشجرة
function fullLineage(person) {
  const names = [person.firstName].concat(ancestorsOf(person).map(a => a.firstName));
  return names.filter(Boolean).join(' ');
}


// ---------------------------------------------------------------------
// تنقّل داخل النافذة: الأب والأبناء (مفيد جداً على الجوال)
// ---------------------------------------------------------------------
function renderPersonNav(person) {
  const nav = document.getElementById('person-nav');
  if (!nav) return;
  const fatherGroup = document.getElementById('pn-father-group');
  const fatherBox = document.getElementById('pn-father');
  const kidsGroup = document.getElementById('pn-children-group');
  const kidsBox = document.getElementById('pn-children');
  fatherBox.innerHTML = '';
  kidsBox.innerHTML = '';

  const mkBtn = (p) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pn-chip';
    b.textContent = p.firstName + ' (' + p.displayId + ')';
    b.addEventListener('click', () => {
      closeChoiceModal();
      setTimeout(() => { scrollToPerson(p.displayId); openChoiceModal(p); }, 120);
    });
    return b;
  };

  // الشخص نفسه (اسمه ومعرّفه) في أعلى البطاقة، قابل للنقر لتحديد موقعه في الشجرة
  const selfGroup = document.getElementById('pn-self-group');
  const selfBox = document.getElementById('pn-self');
  if (selfGroup && selfBox) {
    selfBox.innerHTML = '';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pn-chip';
    b.textContent = 'ID: ' + person.displayId;
    b.addEventListener('click', () => { closeChoiceModal(); setTimeout(() => scrollToPerson(person.displayId), 120); });
    selfBox.appendChild(b);
    selfGroup.style.display = 'flex';
  }

  const pk = String(person.parentKey || '');
  const father = (!pk || pk.startsWith('v')) ? null : personsByDisplayId[pk];
  if (father) { fatherBox.appendChild(mkBtn(father)); fatherGroup.style.display = 'flex'; }
  else fatherGroup.style.display = 'none';

  // الأم: من داخل الشجرة (قابلة للنقر) أو اسمها فقط إن كانت من خارجها
  const motherGroup = document.getElementById('pn-mother-group');
  const motherBox = document.getElementById('pn-mother');
  const mother = (person.motherId != null) ? personsByDisplayId[String(person.motherId)] : null;
  let hasMotherInfo = false;
  if (motherGroup && motherBox) {
    motherBox.innerHTML = '';
    if (mother) {
      motherBox.appendChild(mkBtn(mother));
      hasMotherInfo = true;
    } else if (person.motherName) {
      const chip = document.createElement('span');
      chip.className = 'pn-chip pn-chip-static';
      chip.textContent = person.motherName;
      motherBox.appendChild(chip);
      hasMotherInfo = true;
    }
    motherGroup.style.display = hasMotherInfo ? 'flex' : 'none';
  }

  const kids = allPersons.filter(p => String(p.parentKey) === String(person.displayId));
  if (kids.length) {
    kids.sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0))
        .forEach(k => kidsBox.appendChild(mkBtn(k)));
    kidsGroup.style.display = 'flex';
  } else kidsGroup.style.display = 'none';

  // عائلة الزوجة/الزوج داخل نفس المربع مع الأب والأبناء
  const spouseGroup = document.getElementById('pn-spouse-group');
  const spouseBox = document.getElementById('pn-spouse');
  const spouseLabel = document.getElementById('pn-spouse-label');
  if (spouseGroup && spouseBox) {
    spouseBox.innerHTML = '';
    const fams = personFamilies(person);
    const links = Array.isArray(person.spouseLinks) ? person.spouseLinks : [];
    const showSpouse = person.maritalStatus === 'married' && (fams.length || links.length);
    if (showSpouse) {
      const female = person.gender === 'female';
      const total = links.length + fams.length;
      // إن كان الزوج/الزوجة من العائلة نعرض الاسم؛ وإلا نعرض اسم العائلة
      spouseLabel.textContent = female
        ? (links.length ? 'الزوج' : 'عائلة الزوج')
        : (total > 1 ? 'الزوجات' : (links.length ? 'الزوجة' : 'عائلة الزوجة'));
      // أزواج مرتبطون من داخل الشجرة — قابلون للنقر للانتقال إليهم
      links.forEach(l => {
        const p = personsByDisplayId[l.id];
        if (p) {
          spouseBox.appendChild(mkBtn(p));
        } else {
          const chip = document.createElement('span');
          chip.className = 'pn-chip pn-chip-static';
          chip.textContent = l.name || ('#' + l.id);
          spouseBox.appendChild(chip);
        }
      });
      // عوائل الزوجات من خارج الشجرة — نص ثابت
      fams.forEach(f => {
        const chip = document.createElement('span');
        chip.className = 'pn-chip pn-chip-static';
        chip.textContent = f;
        spouseBox.appendChild(chip);
      });
      spouseGroup.style.display = 'flex';
    } else spouseGroup.style.display = 'none';
    nav.style.display = 'block';   // يظهر دائماً لأن صفّ "الشخص" حاضر دوماً
    return;
  }

  nav.style.display = 'block';
}

// فتح الموقع على شخص محدد عبر رابط مثل ?id=147
function openPersonFromUrl() {
  const m = location.search.match(/[?&]id=(\d+)/) || location.hash.match(/id=(\d+)/);
  if (!m) return;
  const p = personsByDisplayId[m[1]];
  if (!p) return;
  setTimeout(() => { scrollToPerson(p.displayId); openChoiceModal(p); }, 600);
}

function openChoiceModal(person) {
  selectedTargetPerson = person;
  document.getElementById('choice-modal-title').textContent =
    `${person.firstName} (#${person.displayId}) — ماذا تريد أن تفعل؟`;

  // الاسم الكامل بسلسلة الآباء حتى أعلى الشجرة
  const fullBox = document.getElementById('choice-full-name');
  if (fullBox) {
    const chainLen = ancestorsOf(person).length;
    fullBox.querySelector('.cfn-value').textContent = fullLineage(person);
    fullBox.querySelector('.cfn-meta').textContent =
      chainLen > 0 ? `المعرّف #${person.displayId} • ${chainLen} جيل حتى الجد الأول` : `المعرّف #${person.displayId}`;
    fullBox.style.display = 'block';
  }

  // «إضافة فرد جديد» تظهر للذكور فقط (الأبناء يُضافون تحت الأب)
  const addBtn = document.getElementById('choice-add-btn');
  if (addBtn) addBtn.style.display = (person.gender === 'female') ? 'none' : '';

  renderPersonNav(person);
  document.getElementById('choice-modal').classList.add('open');
}
function closeChoiceModal() {
  document.getElementById('choice-modal').classList.remove('open');
}

// ---------------------------------------------------------------------
// نافذة تحديث المعلومات (هاتف / صورة / حالة)
// ---------------------------------------------------------------------
// يعرض آخر 4 أرقام فقط من رقم الجوال، والباقي نقاطاً
function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '••••';
  return '••• •••• ' + digits.slice(-4);
}

// هل ضغط المستخدم "تغيير الرقم" في هذه الجلسة؟
let phoneChangeRequested = false;

// قسم «العلامة التجارية» داخل نموذجي التحديث والإضافة (bizblocks.js)
let updateBiz = null, addBiz = null;
function bizBlocksOpts(phoneFn) {
  return {
    categories: () => BUSINESS_CATEGORIES,
    resize: f => resizeImageToBase64(f, 320, 0.8),
    phone: phoneFn
  };
}
function getUpdateBiz() {
  const el = document.getElementById('update-biz-blocks');
  if (!updateBiz && el && window.BizBlocks) {
    updateBiz = BizBlocks.create(el, bizBlocksOpts(() => {
      const ph = document.getElementById('update-phone');
      const typed = ph && ph.style.display !== 'none' ? ph.value : '';
      const p = selectedTargetPerson || {};
      return { typed, last4: p.phoneLast4 || String(p.phone || '').replace(/\D/g, '').slice(-4) };
    }));
    const ph = document.getElementById('update-phone');
    if (ph) ph.addEventListener('input', () => updateBiz.refresh());
  }
  return updateBiz;
}
function getAddBiz() {
  const el = document.getElementById('input-biz-blocks');
  if (!addBiz && el && window.BizBlocks) {
    addBiz = BizBlocks.create(el, bizBlocksOpts(() => ({ typed: (document.getElementById('input-phone') || {}).value || '', last4: '' })));
    const ph = document.getElementById('input-phone');
    if (ph) ph.addEventListener('input', () => addBiz.refresh());
  }
  return addBiz;
}

function openUpdateModal(person) {
  selectedTargetPerson = person;
  selectedUpdatePhotoFile = null;
  document.getElementById('update-modal-title').textContent = `تحديث معلومات: ${person.firstName} (#${person.displayId})`;
  document.getElementById('update-info-form').reset();
  document.getElementById('update-photo-preview').style.display = 'none';
  // خيار إرفاق الصورة: يظهر للذكور فقط، ويُخفى للإناث
  const updPhotoGroup = document.getElementById('update-photo-input').closest('.form-group');
  if (updPhotoGroup) updPhotoGroup.style.display = (person.gender === 'female') ? 'none' : '';
  document.querySelectorAll('input[name="update-status"]').forEach(r => {
    r.checked = (r.value === person.status);
  });

  // رقم التواصل: يظهر مخفياً بآخر 4 أرقام حفاظاً على الخصوصية،
  // مع زر لتغييره لمن أراد. الرقم الكامل يظهر للمدير فقط.
  phoneChangeRequested = false;
  const phoneInput = document.getElementById('update-phone');
  const phoneBox = document.getElementById('phone-current');
  const phoneMask = document.getElementById('phone-mask');
  const phoneHint = document.getElementById('update-phone-hint');

  // ملاحظة الصورة: مطلوبة، فإن كانت مسجّلة مسبقاً يكفي إبقاؤها دون رفع صورة جديدة
  const photoHint = document.getElementById('update-photo-hint');
  if (photoHint) {
    photoHint.textContent = person.photoURL
      ? 'الصورة مسجّلة لدينا. ارفع صورة جديدة فقط إن أردت تحديثها.'
      : 'لا توجد صورة مسجّلة — الرجاء إرفاق صورة.';
  }

  phoneInput.value = '';
  // الرقم الكامل لم يعد يصل للزائر أصلاً؛ تصل فقط آخر 4 أرقام (phoneLast4)
  const last4 = person.phoneLast4 || String(person.phone || '').replace(/\D/g, '').slice(-4);
  if (last4) {
    phoneMask.textContent = maskPhone(last4);
    phoneBox.style.display = 'flex';
    phoneInput.style.display = 'none';
    if (phoneHint) phoneHint.textContent = 'رقمك مسجّل لدينا (تظهر آخر 4 أرقام فقط). اضغط «تغيير الرقم» إن أردت تحديثه.';
  } else {
    phoneBox.style.display = 'none';
    phoneInput.style.display = 'block';
    if (phoneHint) phoneHint.textContent = 'لا يوجد رقم مسجّل لهذا الشخص.';
  }

  // الحالة الاجتماعية: النص بحسب جنس الشخص، والقيم الحالية إن وُجدت
  applyMaritalLabels(document.getElementById('update-modal'), person.gender);
  const currentMarital = person.maritalStatus === 'married' ? 'married' : 'single';
  document.querySelectorAll('input[name="update-marital"]').forEach(r => {
    r.checked = (r.value === currentMarital);
  });
  if (updateFamilyList) updateFamilyList.set(personFamilies(person));
  refreshMaritalGroup('update-marital', 'update-spouse-group');

  // الأم: خيارات من زوجات والد هذا الشخص المسجّلات في الشجرة
  populateMotherOptions(person);

  // نصوص قسم الأزواج بحسب الجنس (الأنثى: زوج واحد فقط)
  const female = person.gender === 'female';
  const secLbl = document.getElementById('update-spouse-section-label');
  const multiHint = document.getElementById('update-spouse-multi-hint');
  if (secLbl) secLbl.innerHTML = (female ? 'الزوج المسجّل' : 'الزوجات المسجّلات')
    + ' <span class="req-star">*</span>';
  if (multiHint) multiHint.textContent = female
    ? 'يمكن إضافة زوج واحد فقط: اختر «نعم» للبحث عنه في الشجرة، أو «لا» لكتابة اسم عائلته.'
    : 'أضِف كل زوجة على حدة: اختر «نعم» للبحث عنها في الشجرة، أو «لا» لكتابة اسم عائلتها. يمكنك إضافة أكثر من زوجة.';

  // هل الزوج/الزوجة من عائلة الماجد؟ — نحدّد الحالة من بيانات الشخص
  const links = Array.isArray(person.spouseLinks) ? person.spouseLinks : [];
  const inFamily = links.length ? 'yes' : 'no';
  document.querySelectorAll('input[name="update-spouse-in-family"]').forEach(r => { r.checked = (r.value === inFamily); });
  if (updateSpouseLinkList) updateSpouseLinkList.set(links);
  refreshSpouseOrigin('update-spouse-in-family', 'update-spouse-link-block', 'update-spouse-family-block');

  const ub = getUpdateBiz(); if (ub) ub.reset();
  document.getElementById('update-modal').classList.add('open');
}
function closeUpdateModal() {
  document.getElementById('update-modal').classList.remove('open');
  selectedUpdatePhotoFile = null;
}

// يملأ قائمة "الأم" من زوجات والد الشخص المسجّلات في الشجرة (spouseLinks)
function populateMotherOptions(person) {
  const sel = document.getElementById('update-mother');
  const hint = document.getElementById('update-mother-hint');
  if (!sel) return;
  sel.innerHTML = '<option value="">— غير محددة —</option>';

  const father = (person.parentKey && !String(person.parentKey).startsWith('v'))
    ? personsByDisplayId[String(person.parentKey)] : null;
  if (!father) {
    sel.disabled = true;
    if (hint) hint.textContent = 'لا يمكن تحديد الأم: لا يوجد أب مسجّل لهذا الشخص في الشجرة.';
    return;
  }

  const links = Array.isArray(father.spouseLinks) ? father.spouseLinks : [];
  const fams = personFamilies(father);
  if (!links.length && !fams.length) {
    sel.disabled = true;
    if (hint) hint.textContent = 'لا توجد زوجات مسجّلات لوالد هذا الشخص. أضِف زوجات الأب أولاً في صفحة الأب.';
    return;
  }

  sel.disabled = false;
  if (hint) hint.textContent = 'تُختار من زوجات والد هذا الشخص (اختيار زوجة من العائلة يُفعّل صلات القرابة تلقائياً).';

  // (1) زوجات من العائلة — لها معرّف في الشجرة (تُفعّل صلة القرابة: أم/خال/خالة)
  links.forEach(w => {
    const nm = w.name || (personsByDisplayId[String(w.id)] ? shortLineage(personsByDisplayId[String(w.id)], 2) : '');
    const opt = document.createElement('option');
    opt.value = 'id:' + w.id;
    opt.dataset.mid = String(w.id);
    opt.dataset.mname = nm;
    opt.textContent = `من العائلة — (${w.id}) ${nm}`;
    sel.appendChild(opt);
  });
  // (2) زوجات من خارج العائلة — أسماء عوائل فقط (تُسجَّل كاسم دون ربط)
  fams.forEach(fname => {
    const label = 'من عائلة ' + fname;
    const opt = document.createElement('option');
    opt.value = 'fam:' + fname;
    opt.dataset.mid = '';
    opt.dataset.mname = label;
    opt.textContent = label;
    sel.appendChild(opt);
  });

  // القيمة الحالية إن كانت مسجّلة
  if (person.motherId != null) sel.value = 'id:' + person.motherId;
  else if (person.motherName) {
    const match = Array.from(sel.options).find(o => o.dataset && o.dataset.mname === person.motherName);
    if (match) sel.value = match.value;
  }
}

function handleUpdatePhotoSelect(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) {
    showToast('حجم الصورة كبير جداً (الحد الأقصى 8 ميجابايت)', true);
    evt.target.value = '';
    return;
  }
  selectedUpdatePhotoFile = file;
  const preview = document.getElementById('update-photo-preview');
  preview.src = URL.createObjectURL(file);
  preview.style.display = 'block';
}

async function submitUpdateInfo(evt) {
  evt.preventDefault();
  if (!selectedTargetPerson) return;

  // لا نرسل الهاتف إلا إذا طلب المستخدم تغييره فعلاً (أو لم يكن مسجّلاً أصلاً)
  const phoneEl = document.getElementById('update-phone');
  const phoneTouched = phoneChangeRequested || phoneEl.style.display !== 'none';
  const phone = phoneTouched ? phoneEl.value.trim() : null;
  const status = document.querySelector('input[name="update-status"]:checked')?.value;

  // جميع الحقول إجبارية عدا «الأم»
  // رقم التواصل: مطلوب إن لم يكن مسجّلاً، أو عند طلب تغييره
  if (phoneTouched && !phone) {
    showToast('الرجاء إدخال رقم التواصل', true);
    return;
  }
  // الصورة: مطلوبة للذكور — يكفي وجود صورة مسجّلة مسبقاً
  const isFemalePerson = selectedTargetPerson.gender === 'female';
  if (!isFemalePerson && !selectedUpdatePhotoFile && !selectedTargetPerson.photoURL) {
    showToast('الرجاء إرفاق صورة', true);
    return;
  }
  if (!status) {
    showToast('الرجاء اختيار الحالة', true);
    return;
  }
  const maritalChecked = document.querySelector('input[name="update-marital"]:checked');
  if (!maritalChecked) {
    showToast('الرجاء تحديد الحالة الاجتماعية', true);
    return;
  }

  const isMarried = maritalChecked.value === 'married';
  // عند «متزوج/متزوجة» يجب تسجيل زوج/زوجة واحدة على الأقل
  if (isMarried) {
    const spouseCount = (updateFamilyList ? updateFamilyList.size() : 0)
                      + (updateSpouseLinkList ? updateSpouseLinkList.size() : 0);
    if (spouseCount === 0) {
      showToast(isFemalePerson ? 'الرجاء إضافة بيانات الزوج' : 'الرجاء إضافة بيانات الزوجة', true);
      return;
    }
  }
  // نجمع النوعين معاً: زوجات من العائلة (روابط) + زوجات من خارجها (أسماء عوائل)
  const spouseLinkVals = (isMarried && updateSpouseLinkList) ? updateSpouseLinkList.values() : [];
  const spouseFamilyVals = (isMarried && updateFamilyList) ? updateFamilyList.values() : [];

  // الأم: قد تكون من العائلة (id) أو من خارجها (اسم عائلة فقط)
  const motherChoice = (function () {
    const opt = document.getElementById('update-mother')?.selectedOptions?.[0];
    if (!opt || !opt.value) return { id: null, name: '' };
    return { id: opt.dataset.mid ? Number(opt.dataset.mid) : null, name: opt.dataset.mname || '' };
  })();

  const btn = document.getElementById('submit-update-btn');
  btn.disabled = true;
  btn.textContent = 'جارٍ الإرسال...';

  // العلامات التجارية (إن وُجدت): نتحقق منها قبل إرسال أي شيء
  const ub = getUpdateBiz();
  const bizRes = ub ? await ub.read() : { values: [], error: '' };
  if (bizRes.error) {
    showToast(bizRes.error, true);
    btn.disabled = false; btn.textContent = 'إرسال طلب التحديث';
    return;
  }

  try {
    let photoURL = '';
    if (selectedUpdatePhotoFile) {
      photoURL = await resizeImageToBase64(selectedUpdatePhotoFile);
    }

    const payload = {
      requestType: 'update',
      targetPersonId: selectedTargetPerson.displayId,
      targetPersonName: selectedTargetPerson.firstName,
      photoURL: photoURL || '',
      status,
      maritalStatus: (document.querySelector('input[name="update-marital"]:checked')?.value) || 'single',
      spouseFamilies: spouseFamilyVals,
      spouseLinks: spouseLinkVals,
      spouseInFamily: spouseLinkVals.length > 0,
      motherId: motherChoice.id,
      motherName: motherChoice.name,
      requestStatus: 'pending',
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    // لا نُدرج الهاتف إطلاقاً إن لم يطلب المستخدم تغييره،
    // فيبقى الرقم المسجّل لدى المدير كما هو.
    if (phone !== null) payload.phone = phone;

    await db.collection('requests').add(payload);

    // كل علامة تجارية طلبٌ مستقل للمراجعة، والمالك هو الشخص نفسه
    for (const b of bizRes.values) {
      await db.collection('requests').add({
        requestType: 'business',
        bizName: b.bizName, category: b.category, logoURL: b.logoURL,
        bizPhone: b.bizPhone, bizPhoneFromOwner: !!b.bizPhoneFromOwner, extras: b.extras,
        ownerId: selectedTargetPerson.displayId,
        ownerRef: shortLineage(selectedTargetPerson, 2) || selectedTargetPerson.firstName,
        source: 'update',
        requestStatus: 'pending',
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }

    sendUpdateRequestEmailNotification({
      targetPersonId: selectedTargetPerson.displayId,
      targetPersonName: selectedTargetPerson.firstName,
      phone: phone === null ? 'بدون تغيير' : phone,
      status
    });

    showToast(bizRes.values.length
      ? `تم إرسال طلب التحديث و${bizRes.values.length === 1 ? 'العلامة التجارية' : bizRes.values.length + ' علامات تجارية'} للمراجعة.`
      : 'تم إرسال طلب التحديث بنجاح، سيتم مراجعته من قِبل المدير.');
    closeUpdateModal();
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ أثناء إرسال الطلب: ' + err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'إرسال طلب التحديث';
  }
}

// ---------------------------------------------------------------------
// نافذة إضافة فرد جديد
// ---------------------------------------------------------------------
function openAddModal(person) {
  selectedTargetPerson = person;
  selectedRelationType = null;
  selectedPhotoFile = null;
  pendingMembers = [];

  document.getElementById('modal-target-name').textContent = `إضافة أقارب لـ: ${person.firstName} (#${person.displayId})`;
  document.querySelectorAll('.relation-choices button').forEach(b => b.classList.remove('selected'));
  document.getElementById('add-member-form').reset();
  document.getElementById('add-member-form').style.display = 'none';
  document.getElementById('photo-preview').style.display = 'none';
  renderPendingMembers();
  const ab = getAddBiz(); if (ab) ab.reset();

  document.getElementById('add-modal').classList.add('open');
}

function closeAddModal() {
  document.getElementById('add-modal').classList.remove('open');
  selectedTargetPerson = null;
  selectedRelationType = null;
  selectedPhotoFile = null;
  pendingMembers = [];
  renderPendingMembers();
}

function renderPendingMembers() {
  const box = document.getElementById('added-members-list');
  if (pendingMembers.length === 0) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'block';
  box.innerHTML = `<div class="added-members-title">سيتم إرسال ${pendingMembers.length} فرد ضمن هذا الطلب:</div>` +
    pendingMembers.map((m, i) => `<div class="added-member-chip">✅ ${escapeHtmlLocal(m.firstName)} <span>(${escapeHtmlLocal(RELATION_LABELS[m.relationType] || m.relationType)})</span>${m.businesses && m.businesses.length ? ` <span>🏷️ ${m.businesses.length}</span>` : ''}<button type="button" class="chip-remove" data-remove-member="${i}" aria-label="حذف">✕</button></div>`).join('');
  box.querySelectorAll('[data-remove-member]').forEach(btn => {
    btn.addEventListener('click', () => {
      pendingMembers.splice(parseInt(btn.dataset.removeMember, 10), 1);
      renderPendingMembers();
    });
  });
}

// ---------------------------------------------------------------------
// الحالة الاجتماعية: تغيير النص بحسب الجنس وإظهار خانة عائلة الزوج/الزوجة
// ---------------------------------------------------------------------
function applyMaritalLabels(scopeEl, gender) {
  if (!scopeEl) return;
  const female = gender === 'female';
  scopeEl.querySelectorAll('.marital-single-lbl').forEach(el => {
    el.textContent = female ? 'غير متزوجة' : 'غير متزوج';
  });
  scopeEl.querySelectorAll('.marital-married-lbl').forEach(el => {
    el.textContent = female ? 'متزوجة' : 'متزوج';
  });
  scopeEl.querySelectorAll('.spouse-label').forEach(el => {
    el.textContent = female ? 'عائلة الزوج' : 'عائلة الزوجة';
  });
  scopeEl.querySelectorAll('#update-spouse-family, #input-spouse-family').forEach(el => {
    el.placeholder = female ? 'اسم عائلة الزوج' : 'اسم عائلة الزوجة';
  });
  scopeEl.querySelectorAll('.spouse-origin-label').forEach(el => {
    el.textContent = female ? 'هل الزوج من عائلة الماجد؟' : 'هل الزوجة من عائلة الماجد؟';
  });
  scopeEl.querySelectorAll('.spouse-link-label').forEach(el => {
    el.textContent = female
      ? 'ابحث عن الزوج في شجرة العائلة (بالمعرّف أو الاسم)'
      : 'ابحث عن الزوجة في شجرة العائلة (بالمعرّف أو الاسم)';
  });
}

// إظهار/إخفاء خانة عائلة الزوج أو الزوجة بحسب الاختيار
function bindMaritalToggle(radioName, groupId) {
  const group = document.getElementById(groupId);
  if (!group) return;
  document.querySelectorAll(`input[name="${radioName}"]`).forEach(r => {
    r.addEventListener('change', () => {
      group.style.display = (r.checked && r.value === 'married') ? 'block' : 'none';
    });
  });
}

function refreshMaritalGroup(radioName, groupId) {
  const group = document.getElementById(groupId);
  if (!group) return;
  const checked = document.querySelector(`input[name="${radioName}"]:checked`);
  group.style.display = (checked && checked.value === 'married') ? 'block' : 'none';
}

// سؤال: هل الزوج/الزوجة من عائلة الماجد؟ — يبدّل بين مربّع الربط ومربّع اسم العائلة
function refreshSpouseOrigin(radioName, linkBlockId, familyBlockId) {
  const linkBlock = document.getElementById(linkBlockId);
  const famBlock = document.getElementById(familyBlockId);
  const val = document.querySelector(`input[name="${radioName}"]:checked`)?.value;
  const yes = val === 'yes';
  if (linkBlock) linkBlock.style.display = yes ? 'block' : 'none';
  if (famBlock) famBlock.style.display = yes ? 'none' : 'block';
}
function bindSpouseOriginToggle(radioName, linkBlockId, familyBlockId) {
  document.querySelectorAll(`input[name="${radioName}"]`).forEach(r => {
    r.addEventListener('change', () => refreshSpouseOrigin(radioName, linkBlockId, familyBlockId));
  });
}

// قائمة ربط الأزواج من داخل الشجرة: بحث بالمعرّف أو الاسم ثم اختيار (يخزّن {id, name})
function createSpouseLinkList(inputId, sugId, chipsId, canAddFn) {
  const input = document.getElementById(inputId);
  const sug = document.getElementById(sugId);
  const chips = document.getElementById(chipsId);
  const state = [];

  function renderChips() {
    if (!chips) return;
    chips.innerHTML = '';
    state.forEach((item, i) => {
      const chip = document.createElement('span');
      chip.className = 'family-chip-edit spouse-chip-link';
      const badge = document.createElement('span');
      badge.className = 'chip-origin-badge';
      badge.textContent = 'من العائلة';
      chip.appendChild(badge);
      chip.appendChild(document.createTextNode(` (${item.id}) ${item.name}`));
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'family-chip-remove'; x.textContent = '✕'; x.title = 'إزالة';
      x.addEventListener('click', () => { state.splice(i, 1); renderChips(); });
      chip.appendChild(x);
      chips.appendChild(chip);
    });
  }
  const hide = () => { if (sug) { sug.style.display = 'none'; sug.innerHTML = ''; } };

  if (input) {
    input.addEventListener('input', () => {
      const matches = matchPersonsForRelation(input.value);
      if (!matches.length) { hide(); return; }
      sug.innerHTML = matches.map(p => `
        <div class="search-result-item" data-id="${p.displayId}">
          <img src="${safeImgSrc(p.photoURL, defaultAvatar(p.gender))}" alt="">
          <span class="sr-name"><b class="sr-id">(${p.displayId})</b> ${escapeHtmlLocal(shortLineage(p, 2))}</span>
        </div>`).join('');
      sug.style.display = 'block';
      sug.querySelectorAll('[data-id]').forEach(el => {
        el.addEventListener('click', () => {
          const p = personsByDisplayId[el.dataset.id];
          if (canAddFn && !canAddFn()) { input.value = ''; hide(); return; }
          if (p && !state.some(s => String(s.id) === String(p.displayId))) {
            state.push({ id: Number(p.displayId), name: shortLineage(p, 2) });
            renderChips();
          }
          input.value = ''; hide();
        });
      });
    });
    document.addEventListener('click', e => { if (e.target !== input && sug && !sug.contains(e.target)) hide(); });
  }

  return {
    values() { return state.map(s => ({ id: s.id, name: s.name })); },
    size() { return state.length; },
    set(list) {
      state.length = 0;
      (list || []).forEach(v => { if (v && v.id != null) state.push({ id: Number(v.id), name: String(v.name || '') }); });
      if (input) input.value = '';
      renderChips();
    },
    clear() { this.set([]); }
  };
}
let updateSpouseLinkList = null;

// للإناث: يُسمح بزوج واحد فقط (مجموع الروابط + الأسماء = 1)
function updateSpouseCanAdd() {
  if (selectedTargetPerson && selectedTargetPerson.gender === 'female') {
    const total = (updateSpouseLinkList ? updateSpouseLinkList.size() : 0)
                + (updateFamilyList ? updateFamilyList.size() : 0);
    if (total >= 1) {
      showToast('للإناث يمكن إضافة زوج واحد فقط. احذف الزوج الحالي أولاً إن أردت تغييره.', true);
      return false;
    }
  }
  return true;
}


// ---------------------------------------------------------------------
// حقل يقبل أكثر من اسم عائلة (للزوجات المتعددات أو تعدد الروابط)
// ---------------------------------------------------------------------
function createFamilyList(inputId, addBtnId, chipsId, canAddFn) {
  const input = document.getElementById(inputId);
  const addBtn = document.getElementById(addBtnId);
  const chips = document.getElementById(chipsId);
  const state = [];

  function render() {
    if (!chips) return;
    chips.innerHTML = '';
    state.forEach((name, i) => {
      const chip = document.createElement('span');
      chip.className = 'family-chip-edit';
      chip.appendChild(document.createTextNode(name));
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'family-chip-remove';
      x.textContent = '✕';
      x.title = 'إزالة';
      x.addEventListener('click', () => { state.splice(i, 1); render(); });
      chip.appendChild(x);
      chips.appendChild(chip);
    });
  }

  function add() {
    if (!input) return;
    const v = input.value.trim().replace(/\s+/g, ' ');
    if (!v) return;
    if (canAddFn && !canAddFn()) { input.value = ''; return; }
    // لا نكرّر نفس العائلة حتى لو اختلف الرسم
    if (!state.some(x => familyKey(x) === familyKey(v))) state.push(v);
    input.value = '';
    render();
  }

  if (addBtn) addBtn.addEventListener('click', add);
  if (input) input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); add(); }
  });

  return {
    // نضيف ما تبقّى مكتوباً في الحقل حتى لو نسي المستخدم الضغط على "إضافة"
    values() { add(); return state.slice(); },
    size() { return state.length; },
    set(list) {
      state.length = 0;
      (list || []).forEach(v => { const t = String(v).trim(); if (t) state.push(t); });
      if (input) input.value = '';
      render();
    },
    clear() { this.set([]); }
  };
}

let updateFamilyList = null;
let addFamilyList = null;
let addSpouseLinkList = null;

// للإناث (ابنة/أخت): زوج واحد فقط
function addSpouseCanAdd() {
  if (RELATION_TO_GENDER[selectedRelationType] === 'female') {
    const total = (addSpouseLinkList ? addSpouseLinkList.size() : 0)
                + (addFamilyList ? addFamilyList.size() : 0);
    if (total >= 1) {
      showToast('للإناث يمكن إضافة زوج واحد فقط. احذف الزوج الحالي أولاً إن أردت تغييره.', true);
      return false;
    }
  }
  return true;
}

// يملأ قائمة "الأم" للفرد الجديد من زوجات والده (والده يختلف حسب نوع القرابة)
function populateAddMotherOptions() {
  const sel = document.getElementById('input-mother');
  const hint = document.getElementById('input-mother-hint');
  if (!sel) return;
  sel.innerHTML = '<option value="">— غير محددة —</option>';

  // الابن/الابنة: الأب هو الشخص المستهدف. الأخ/الأخت: الأب هو والد الشخص المستهدف
  let father = null;
  if (selectedRelationType === 'son' || selectedRelationType === 'daughter') {
    father = selectedTargetPerson;
  } else if (selectedTargetPerson && selectedTargetPerson.parentKey
             && !String(selectedTargetPerson.parentKey).startsWith('v')) {
    father = personsByDisplayId[String(selectedTargetPerson.parentKey)];
  }

  if (!father) {
    sel.disabled = true;
    if (hint) hint.textContent = 'لا يمكن تحديد الأم: لا يوجد أب مسجّل لهذا الفرد في الشجرة.';
    return;
  }
  const links = Array.isArray(father.spouseLinks) ? father.spouseLinks : [];
  const fams = personFamilies(father);
  if (!links.length && !fams.length) {
    sel.disabled = true;
    if (hint) hint.textContent = 'لا توجد زوجات مسجّلات لوالد هذا الفرد. أضِف زوجات الأب أولاً.';
    return;
  }
  sel.disabled = false;
  if (hint) hint.textContent = 'تُختار من زوجات والد هذا الفرد (اختيار زوجة من العائلة يُفعّل صلات القرابة).';
  links.forEach(w => {
    const nm = w.name || (personsByDisplayId[String(w.id)] ? shortLineage(personsByDisplayId[String(w.id)], 2) : '');
    const opt = document.createElement('option');
    opt.value = 'id:' + w.id; opt.dataset.mid = String(w.id); opt.dataset.mname = nm;
    opt.textContent = `من العائلة — (${w.id}) ${nm}`;
    sel.appendChild(opt);
  });
  fams.forEach(fname => {
    const label = 'من عائلة ' + fname;
    const opt = document.createElement('option');
    opt.value = 'fam:' + fname; opt.dataset.mid = ''; opt.dataset.mname = label;
    opt.textContent = label;
    sel.appendChild(opt);
  });
}

function chooseRelationType(type, btnEl) {
  selectedRelationType = type;
  document.querySelectorAll('.relation-choices button').forEach(b => b.classList.remove('selected'));
  btnEl.classList.add('selected');
  document.getElementById('add-member-form').style.display = 'block';
  // ابن/أخ ← صيغة المذكر وعائلة الزوجة، ابنة/أخت ← صيغة المؤنث وعائلة الزوج
  const female = RELATION_TO_GENDER[type] === 'female';

  // تاريخ الميلاد أُزيل نهائياً من نموذج الإضافة. الصورة: تُخفى للإناث فقط.
  const photoGroup = document.getElementById('input-photo').closest('.form-group');
  if (photoGroup) photoGroup.style.display = female ? 'none' : '';
  if (female) {
    selectedPhotoFile = null;
    const inpPhoto = document.getElementById('input-photo');
    if (inpPhoto) inpPhoto.value = '';
    const prev = document.getElementById('photo-preview');
    if (prev) prev.style.display = 'none';
  }

  applyMaritalLabels(document.getElementById('add-modal'), RELATION_TO_GENDER[type]);

  // نصوص قسم الأزواج بحسب الجنس
  const secLbl = document.getElementById('input-spouse-section-label');
  const multiHint = document.getElementById('input-spouse-multi-hint');
  if (secLbl) secLbl.innerHTML = (female ? 'الزوج المسجّل' : 'الزوجات المسجّلات')
    + ' <span class="req-star">*</span>';
  if (multiHint) multiHint.textContent = female
    ? 'يمكن إضافة زوج واحد فقط: اختر «نعم» للبحث عنه في الشجرة، أو «لا» لكتابة اسم عائلته.'
    : 'أضِف كل زوجة على حدة: اختر «نعم» للبحث عنها في الشجرة، أو «لا» لكتابة اسم عائلتها.';

  // الحالة الاجتماعية إجبارية: تبدأ بلا اختيار ليختارها المستخدم بنفسه
  document.querySelectorAll('input[name="input-marital"]').forEach(r => { r.checked = false; });
  refreshMaritalGroup('input-marital', 'input-spouse-group');

  // إعادة ضبط سؤال «من عائلة الماجد؟» والقوائم
  document.querySelectorAll('input[name="input-spouse-in-family"]').forEach(r => { r.checked = (r.value === 'no'); });
  if (addFamilyList) addFamilyList.clear();
  if (addSpouseLinkList) addSpouseLinkList.clear();
  refreshSpouseOrigin('input-spouse-in-family', 'input-spouse-link-block', 'input-spouse-family-block');

  // خيارات الأم بحسب والد الفرد الجديد
  populateAddMotherOptions();

  document.getElementById('input-first-name').focus();
}

/**
 * يحفظ الفرد المعبّأ حالياً في قائمة الانتظار (pendingMembers) ضمن نفس الطلب.
 * يُرجع true عند النجاح.
 */
async function stashCurrentMember(showErrors) {
  if (!selectedRelationType) {
    if (showErrors) showToast('الرجاء اختيار نوع القرابة أولاً', true);
    return false;
  }
  const firstName = document.getElementById('input-first-name').value.trim();
  if (!firstName) {
    if (showErrors) showToast('الرجاء إدخال الاسم', true);
    return false;
  }
  // منع التكرار: هل يوجد شخص بنفس الاسم تحت نفس الأب؟
  if (showErrors) {
    const pk = (selectedRelationType === 'son' || selectedRelationType === 'daughter')
      ? String(selectedTargetPerson.displayId)
      : String(selectedTargetPerson.parentKey);
    const dup = findDuplicateSibling(pk, firstName, pendingMembers);
    if (dup && dup.pending) {
      showToast(`«${firstName}» مضاف مسبقاً في هذا الطلب`, true);
      return false;
    }
    if (dup && dup.person) {
      const ok = confirm(
        `تنبيه: يوجد في الشجرة مسبقاً تحت نفس الأب:\n` +
        `(${dup.person.displayId}) ${shortLineage(dup.person, 2)}\n\n` +
        `إذا كان هو نفس الشخص فاضغط «إلغاء»، ويمكنك تحديث بياناته من صفحته بدلاً من إضافته مرة أخرى.\n` +
        `هل تريد إضافته كشخص مختلف رغم ذلك؟`
      );
      if (!ok) return false;
    }
  }
  const phone = document.getElementById('input-phone').value.trim();
  // جميع حقول نموذج الإضافة إجبارية (تاريخ الميلاد أُزيل من النموذج)
  if (!phone) {
    if (showErrors) showToast('الرجاء إدخال رقم التواصل', true);
    return false;
  }
  // الصورة مطلوبة للذكور فقط (تُخفى للإناث)
  if (RELATION_TO_GENDER[selectedRelationType] !== 'female' && !selectedPhotoFile) {
    if (showErrors) showToast('الرجاء إضافة صورة', true);
    return false;
  }
  // الأم: حقل اختياري — يمكن تعبئته لاحقاً بعد إضافة الزوجة للأب
  // الحالة الاجتماعية إجبارية
  const maritalChecked = document.querySelector('input[name="input-marital"]:checked');
  if (!maritalChecked) {
    if (showErrors) showToast('الرجاء تحديد الحالة الاجتماعية', true);
    return false;
  }
  // عند اختيار «متزوج/متزوجة» يجب تسجيل زوج/زوجة واحدة على الأقل
  const femaleNew = RELATION_TO_GENDER[selectedRelationType] === 'female';
  if (maritalChecked.value === 'married') {
    const spouseCount = (addFamilyList ? addFamilyList.size() : 0)
                      + (addSpouseLinkList ? addSpouseLinkList.size() : 0);
    if (spouseCount === 0) {
      if (showErrors) showToast(femaleNew ? 'الرجاء إضافة بيانات الزوج' : 'الرجاء إضافة بيانات الزوجة', true);
      return false;
    }
  }
  const gender = RELATION_TO_GENDER[selectedRelationType];

  // العلامات التجارية للفرد الجديد: تُرفق معه، وتُنشأ برقمه عند قبول الطلب
  const ab = getAddBiz();
  const bizRes = ab ? await ab.read() : { values: [], error: '' };
  if (bizRes.error) {
    if (showErrors) showToast(bizRes.error, true);
    return false;
  }

  let photoURL = '';
  if (selectedPhotoFile) {
    photoURL = await resizeImageToBase64(selectedPhotoFile);
  }

  let parentKey;
  if (selectedRelationType === 'son' || selectedRelationType === 'daughter') {
    parentKey = String(selectedTargetPerson.displayId);
  } else {
    parentKey = String(selectedTargetPerson.parentKey);
  }

  const maritalStatus = document.querySelector('input[name="input-marital"]:checked')?.value || 'single';
  const married = maritalStatus === 'married';
  const spouseFamilies = (married && addFamilyList) ? addFamilyList.values() : [];
  const spouseLinks = (married && addSpouseLinkList) ? addSpouseLinkList.values() : [];
  const spouseInFamily = married &&
    document.querySelector('input[name="input-spouse-in-family"]:checked')?.value === 'yes';

  // الأم (من العائلة id أو من خارجها اسم)
  const motherOpt = document.getElementById('input-mother')?.selectedOptions?.[0];
  const motherId = (motherOpt && motherOpt.dataset.mid) ? Number(motherOpt.dataset.mid) : null;
  const motherName = (motherOpt && motherOpt.value) ? (motherOpt.dataset.mname || '') : '';

  pendingMembers.push({
    firstName, gender, phone, photoURL,
    relationType: selectedRelationType, parentKey,
    maritalStatus, spouseFamilies, spouseLinks, spouseInFamily, motherId, motherName,
    ...(bizRes.values.length ? { businesses: bizRes.values.map(b => ({ bizName: b.bizName, category: b.category, logoURL: b.logoURL, bizPhone: b.bizPhone, extras: b.extras })) } : {})
  });
  renderPendingMembers();
  if (ab) ab.reset();

  // تفريغ النموذج استعداداً للفرد التالي
  document.getElementById('add-member-form').reset();
  document.getElementById('photo-preview').style.display = 'none';
  if (addFamilyList) addFamilyList.clear();
  if (addSpouseLinkList) addSpouseLinkList.clear();
  document.querySelectorAll('input[name="input-marital"]').forEach(r => { r.checked = false; });
  document.querySelectorAll('input[name="input-spouse-in-family"]').forEach(r => { r.checked = (r.value === 'no'); });
  refreshSpouseOrigin('input-spouse-in-family', 'input-spouse-link-block', 'input-spouse-family-block');
  refreshMaritalGroup('input-marital', 'input-spouse-group');
  populateAddMotherOptions();
  selectedPhotoFile = null;
  return true;
}

/**
 * "إضافة فرد آخر": يحفظ الفرد الحالي ثم يعيد إظهار خيارات القرابة لإدخال التالي
 */
async function addAnotherMember() {
  const btn = document.getElementById('add-another-btn');
  btn.disabled = true;
  try {
    const ok = await stashCurrentMember(true);
    if (ok) {
      selectedRelationType = null;
      document.querySelectorAll('.relation-choices button').forEach(b => b.classList.remove('selected'));
      document.getElementById('add-member-form').style.display = 'none';
      showToast('تمت إضافة الفرد للطلب. اختر نوع القرابة للفرد التالي.');
    }
  } finally {
    btn.disabled = false;
  }
}

function handlePhotoSelect(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) {
    showToast('حجم الصورة كبير جداً (الحد الأقصى 8 ميجابايت)', true);
    evt.target.value = '';
    return;
  }
  selectedPhotoFile = file;
  const preview = document.getElementById('photo-preview');
  preview.src = URL.createObjectURL(file);
  preview.style.display = 'block';
}

/** هل نموذج «إضافة فرد» فارغ تماماً (لم يُدخل المستخدم أي بيانات)؟ */
function isAddFormEmpty() {
  const name = document.getElementById('input-first-name')?.value.trim() || '';
  const phone = document.getElementById('input-phone')?.value.trim() || '';
  const marital = document.querySelector('input[name="input-marital"]:checked');
  const motherVal = document.getElementById('input-mother')?.value || '';
  const spouses = (addFamilyList ? addFamilyList.size() : 0)
                + (addSpouseLinkList ? addSpouseLinkList.size() : 0);
  // ملاحظة: «الأم» اختيارية، لكن تعبئتها تعني أن النموذج ليس فارغاً
  return !name && !phone && !marital && !motherVal && !selectedPhotoFile && spouses === 0;
}

/**
 * "إرسال الطلب": يضمّ الفرد المعبّأ حالياً (إن وُجد) إلى القائمة ثم يرسل جميع
 * الأفراد المُجهّزين كطلب واحد (requestType: 'addBatch').
 */
async function submitAddRequest(evt) {
  evt.preventDefault();
  if (!selectedTargetPerson) return;

  const submitBtn = document.getElementById('submit-request-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'جارٍ الإرسال...';

  try {
    // ضمّ الفرد المعبّأ حالياً. جميع الحقول إجبارية، فإن كان النموذج ناقصاً
    // نُظهر الخطأ ونوقف الإرسال. الاستثناء: نموذج فارغ تماماً مع وجود أفراد
    // مُجهّزين مسبقاً — يُتجاهل ويُرسل ما تم تجهيزه.
    if (selectedRelationType && !(pendingMembers.length > 0 && isAddFormEmpty())) {
      const ok = await stashCurrentMember(true);
      if (!ok) return;
    }

    if (pendingMembers.length === 0) {
      showToast('الرجاء إضافة فرد واحد على الأقل قبل الإرسال', true);
      return;
    }

    await db.collection('requests').add({
      requestType: 'addBatch',
      targetPersonId: selectedTargetPerson.displayId,
      targetPersonName: selectedTargetPerson.firstName,
      members: pendingMembers,
      requestStatus: 'pending',
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });

    sendBatchRequestEmailNotification({
      targetPersonId: selectedTargetPerson.displayId,
      targetPersonName: selectedTargetPerson.firstName,
      members: pendingMembers
    });

    showToast(`تم إرسال الطلب بنجاح (${pendingMembers.length} فرد)، سيتم مراجعته من قِبل المدير.`);
    closeAddModal();
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ أثناء إرسال الطلب: ' + err.message, true);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '📨 إرسال الطلب';
  }
}

/**
 * إرسال إشعار بريد إلكتروني للمدير عند تقديم طلب إضافة (فرد واحد أو أكثر)، عبر EmailJS
 */
function sendBatchRequestEmailNotification(data) {
  if (typeof emailjs === 'undefined' || !window.EMAILJS_SERVICE_ID || !window.EMAILJS_TEMPLATE_ID) {
    console.warn('EmailJS غير مهيأ، تم تخطي إرسال إشعار البريد.');
    return;
  }
  const names = data.members
    .map(m => `${m.firstName} (${RELATION_LABELS[m.relationType] || m.relationType})`)
    .join('، ');

  emailjs.send(window.EMAILJS_SERVICE_ID, window.EMAILJS_TEMPLATE_ID, {
    new_person_name: names,
    new_person_gender: '—',
    relation_type: `طلب إضافة ${data.members.length} فرد`,
    target_person_name: data.targetPersonName,
    target_person_id: data.targetPersonId,
    phone: '—',
    status: 'على قيد الحياة'
  }).catch(err => {
    console.error('EmailJS error:', err);
  });
}

/**
 * إرسال إشعار بريد إلكتروني للمدير عند تقديم طلب تحديث معلومات
 */
function sendUpdateRequestEmailNotification(data) {
  if (typeof emailjs === 'undefined' || !window.EMAILJS_SERVICE_ID || !window.EMAILJS_TEMPLATE_ID) {
    console.warn('EmailJS غير مهيأ، تم تخطي إرسال إشعار البريد.');
    return;
  }
  const statusLabel = data.status === 'alive' ? 'على قيد الحياة' : 'متوفى';

  emailjs.send(window.EMAILJS_SERVICE_ID, window.EMAILJS_TEMPLATE_ID, {
    new_person_name: data.targetPersonName,
    new_person_gender: '—',
    relation_type: 'طلب تحديث بيانات',
    target_person_name: data.targetPersonName,
    target_person_id: data.targetPersonId,
    phone: data.phone || 'لم يتم تغييره',
    status: statusLabel
  }).catch(err => {
    console.error('EmailJS error:', err);
  });
}

// ---------------------------------------------------------------------
// حاسبة صلة القرابة
// ---------------------------------------------------------------------
// يبحث عن الأشخاص المطابقين لنص (معرّف أو اسم) لعرضهم كاقتراحات
function matchPersonsForRelation(query) {
  return findPersons(query, 30);
}

// يربط حقل إدخال بقائمة اقتراحات تعمل مثل "ابحث عن شخص"
function attachRelationPicker(inputId, sugId) {
  const input = document.getElementById(inputId);
  const box = document.getElementById(sugId);
  if (!input || !box) return;

  const hide = () => { box.style.display = 'none'; box.innerHTML = ''; };

  input.addEventListener('input', () => {
    input.dataset.selectedId = '';           // مسح أي اختيار سابق عند الكتابة
    const matches = matchPersonsForRelation(input.value);
    if (!matches.length) { hide(); return; }
    box.innerHTML = matches.map(p => personSuggestionHtml(p, 'data-id')).join('');
    box.style.display = 'block';
    box.scrollTop = 0;
    box.querySelectorAll('[data-id]').forEach(el => {
      el.addEventListener('click', () => {
        const p = personsByDisplayId[el.dataset.id];
        input.value = `(${p.displayId}) ${shortLineage(p, 2)}`;
        input.dataset.selectedId = String(p.displayId);
        hide();
      });
    });
  });

  input.addEventListener('focus', () => { if (input.value.trim() && !input.dataset.selectedId) input.dispatchEvent(new Event('input')); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  document.addEventListener('click', (e) => { if (e.target !== input && !box.contains(e.target)) hide(); });
}

// يحوّل ما في الحقل إلى معرّف: اختيار من القائمة، أو رقم، أو اسم فريد
function resolveRelationInput(inputId) {
  const input = document.getElementById(inputId);
  const val = input.value.trim();
  if (input.dataset.selectedId) return { id: input.dataset.selectedId };
  if (!val) return { error: 'الرجاء إدخال المعرّف أو الاسم' };
  if (/^\d+$/.test(val)) {
    if (!personsByDisplayId[val]) return { error: `لا يوجد شخص بالمعرّف ${val}` };
    return { id: val };
  }
  const tokens = nameSearchTokens(val);
  const matches = tokens.length ? allPersons.filter(p => p.firstName && matchByNameTokens(p, tokens)) : [];
  if (matches.length === 1) return { id: String(matches[0].displayId) };
  if (matches.length === 0) return { error: `لا يوجد شخص باسم «${val}»` };
  return { error: `يوجد أكثر من شخص باسم «${val}» — اختر من القائمة` };
}

// شريحة قابلة للنقر تُظهر اسم الشخص ومعرّفه وتنقل إليه في الشجرة
function personChipHtml(id) {
  const p = personsByDisplayId[String(id)];
  const name = p ? p.firstName : ('#' + id);
  return `<button type="button" class="rel-person" data-goto="${id}">${escapeHtmlLocal(name)} (ID:${id})</button>`;
}
// يحوّل الرموز @{id} داخل نص الصلة إلى شرائح أسماء قابلة للنقر
function renderRelText(str) {
  return escapeHtmlLocal(String(str || '')).replace(/@\{(\d+)\}/g, (m, id) => personChipHtml(id));
}
// يربط النقر على شرائح الأشخاص بالانتقال إليهم في الشجرة
function bindRelPersonClicks(scope) {
  scope.querySelectorAll('.rel-person[data-goto]').forEach(el => {
    el.addEventListener('click', () => {
      const p = personsByDisplayId[el.dataset.goto];
      if (!p) return;
      scrollToPerson(p.displayId);
      setTimeout(() => openChoiceModal(p), 320);
    });
  });
}

function handleRelationFinder(evt) {
  evt.preventDefault();
  const resultBox = document.getElementById('relation-result');
  const r1 = resolveRelationInput('rel-id-1');
  const r2 = resolveRelationInput('rel-id-2');

  if (r1.error || r2.error) {
    resultBox.textContent = r1.error || r2.error;
    resultBox.className = 'relation-result error';
    resultBox.style.display = 'block';
    return;
  }
  const id1 = r1.id, id2 = r2.id;

  const result = window.FamilyRelationship.computeRelationship(id1, id2, personsByDisplayId);
  if (result.ok) {
    let html = '';
    // (1) صلة القرابة المباشرة (تشمل الأم: أم/خال/خالة)
    if (result.directTerm) {
      html += `<div class="rel-direct"><b>صلة القرابة المباشرة:</b> ${escapeHtmlLocal(result.directTerm)}</div>`;
    }
    // (2) صلة القرابة من ناحية الأب
    if (result.paternalText) {
      html += `<div class="rel-paternal-title">صلة القرابة من ناحية الأب:</div>`;
      html += `<div>${renderRelText(result.paternalText)}</div>`;
      if (result.linkPerson && String(result.linkPerson.id) !== String(id1) && String(result.linkPerson.id) !== String(id2)) {
        const firstP = personsByDisplayId[String(id1)];
        const title = result.linkPerson.titleForFirst && firstP
          ? ` — ${escapeHtmlLocal(result.linkPerson.titleForFirst)} لـ${escapeHtmlLocal(firstP.firstName || '')}`
          : '';
        html += `<div class="link-person-line">🔗 الشخص الذي يربط بينهما: ${personChipHtml(result.linkPerson.id)}${title}</div>`;
      }
    }
    // (3) صلات إضافية عبر الأخوال/الأعمام
    if (result.extras && result.extras.length) {
      html += `<div class="rel-extra-title">صلات إضافية عبر الأخوال/الأعمام:</div>`;
      result.extras.forEach(s => { html += `<div class="rel-extra">🔸 ${renderRelText(s)}</div>`; });
    }
    resultBox.innerHTML = html;
    resultBox.className = 'relation-result';
    bindRelPersonClicks(resultBox);
  } else {
    resultBox.textContent = result.reason;
    resultBox.className = 'relation-result error';
  }
  resultBox.style.display = 'block';
}

// يقبل مصدر الصورة فقط إذا كان صورة حقيقية (data:image بترميز base64، أو رابط https عادي)
// ويمنع أي نص قد يحمل كوداً خبيثاً داخل وسم <img> (حماية من XSS)
function safeImgSrc(u, fallback) {
  const s = String(u || '');
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) return s;
  if (/^https?:\/\/[^\s"'<>`]+$/.test(s)) return s;
  return fallback || '';
}

function escapeHtmlLocal(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// ---------------------------------------------------------------------
// البحث بالاسم أو المعرّف
// ---------------------------------------------------------------------
// تعرض النتائج أثناء الكتابة (مثل صلة القرابة) وعند الضغط على «بحث»
function handleSearch(evt) {
  if (evt) evt.preventDefault();
  const query = document.getElementById('search-input').value.trim();
  const box = document.getElementById('search-results');

  if (!query) {
    box.innerHTML = '';
    box.style.display = 'none';
    return;
  }

  const matches = findPersons(query);

  if (matches.length === 0) {
    box.innerHTML = '<div class="search-no-results">لا توجد نتائج مطابقة</div>';
    box.style.display = 'block';
    return;
  }

  box.innerHTML = matches.slice(0, 50).map(p => personSuggestionHtml(p, 'data-goto')).join('')
    + (matches.length > 50 ? `<div class="search-no-results">و${matches.length - 50} نتيجة أخرى — أضف اسم الأب أو الجد لتضييق البحث</div>` : '');
  box.style.display = 'block';
  box.scrollTop = 0;

  box.querySelectorAll('[data-goto]').forEach(el => {
    el.addEventListener('click', () => scrollToPerson(el.dataset.goto));
  });
}

// يفتح كل الفروع فوق الشخص (وفرعه) حتى يظهر في الشجرة المطويّة
function revealPersonInTree(displayId) {
  const el = document.getElementById('person-node-' + displayId);
  if (!el) return null;
  let li = el.closest('li');
  while (li) {
    li.classList.remove('collapsed');
    const parent = li.parentElement;
    li = parent ? parent.closest('li') : null;
  }
  return el;
}

function scrollToPerson(displayId) {
  const el = revealPersonInTree(displayId);
  if (!el) {
    showToast('تعذر إيجاد هذا الشخص في الشجرة المعروضة', true);
    return;
  }
  // ننتظر قليلاً حتى تُفتح الفروع ويكتمل التخطيط قبل التمرير
  setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }), 60);
  el.classList.add('highlighted');
  setTimeout(() => el.classList.remove('highlighted'), 2200);

  const results = document.getElementById('search-results');
  if (results) results.style.display = 'none';
  const input = document.getElementById('search-input');
  if (input) input.value = '';
}

// الانتقال إلى موقع مُعِدّ الشجرة (المعرّف 77) من بطاقة "إعداد"
const PREPARED_BY_ID = 77;
function gotoPreparedByPerson() {
  const el = document.getElementById('person-node-' + PREPARED_BY_ID);
  if (!el) {
    showToast('لم يتم العثور على المعرّف ' + PREPARED_BY_ID + ' في الشجرة بعد', true);
    return;
  }
  // نكبّر قليلاً إن كانت الشجرة مصغّرة جداً حتى تظهر البطاقة بوضوح
  if (treeZoom < 0.5) setTreeZoom(0.6);
  setTimeout(() => scrollToPerson(PREPARED_BY_ID), 60);
}

// ---------------------------------------------------------------------
// أدوات مساعدة
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// تكبير/تصغير الشجرة
// ---------------------------------------------------------------------
let treeZoom = 0.5;
function applyTreeZoom() {
  const forest = document.getElementById('tree-forest');
  if (forest) {
    // نستخدم خاصية zoom لأنها تعيد حساب التخطيط فتظهر أشرطة التمرير عند التكبير
    forest.style.zoom = treeZoom;
  }
  const lbl = document.getElementById('zoom-level');
  if (lbl) lbl.textContent = Math.round(treeZoom * 100) + '%';
}
/**
 * تغيير التكبير مع الإبقاء على نفس النقطة التي ينظر إليها المستخدم في المنتصف،
 * حتى لا تقفز الشجرة إلى مكان آخر عند كل ضغطة تكبير أو تصغير.
 */
function setTreeZoom(z) {
  const vp = document.getElementById('tree-viewport');
  const oldZoom = treeZoom;
  const newZoom = Math.min(3, Math.max(0.1, Math.round(z * 100) / 100));
  if (newZoom === oldZoom) return;

  // إحداثيات نقطة المنتصف الحالية بالنسبة للمحتوى غير المكبَّر
  let cx = null, cy = null;
  if (vp && vp.clientWidth) {
    cx = (vp.scrollLeft + vp.clientWidth / 2) / oldZoom;
    cy = (vp.scrollTop + vp.clientHeight / 2) / oldZoom;
  }

  treeZoom = newZoom;
  applyTreeZoom();

  if (cx === null) return;
  const restore = () => {
    vp.scrollLeft = cx * treeZoom - vp.clientWidth / 2;
    vp.scrollTop  = cy * treeZoom - vp.clientHeight / 2;
  };
  restore();
  requestAnimationFrame(restore);
}

// عرض الشجرة كاملة: يحسب التصغير المناسب ليظهر كل شيء داخل الإطار
function fitTreeToViewport() {
  const vp = document.getElementById('tree-viewport');
  const forest = document.getElementById('tree-forest');
  if (!vp || !forest) return;
  const prev = forest.style.zoom;
  forest.style.zoom = 1;
  const contentW = forest.scrollWidth;
  const contentH = forest.scrollHeight;
  forest.style.zoom = prev;
  if (!contentW || !contentH) return;

  // إن لم يكن للإطار مقاس بعد (تبويب مخفي مثلاً) نرجع لمقاس النافذة
  const vpW = vp.clientWidth || window.innerWidth || 0;
  const vpH = vp.clientHeight || Math.round((window.innerHeight || 0) * 0.78);
  if (vpW < 50 || vpH < 50) return;

  const z = Math.min(vpW / contentW, vpH / contentH) * 0.97;
  setTreeZoom(z);
  // في وضع "الشجرة كاملة" نُعيد التوسيط على المعرّف 1
  centerTreeOnRootSoon();
}

// التحريك بالسحب باليد + التكبير بعجلة الفأرة (Ctrl) وبالقرص على الجوال
let treeJustDragged = false;
function enableTreePan(vp) {
  if (!vp || vp.dataset.panReady === '1') return;
  vp.dataset.panReady = '1';

  let down = false, moved = false;
  let startX = 0, startY = 0, startLeft = 0, startTop = 0;

  vp.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    down = true; moved = false;
    startX = e.clientX; startY = e.clientY;
    startLeft = vp.scrollLeft; startTop = vp.scrollTop;
    vp.classList.add('panning');
  });

  vp.addEventListener('pointermove', e => {
    if (!down) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (!moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) moved = true;
    if (moved) {
      vp.scrollLeft = startLeft - dx;
      vp.scrollTop = startTop - dy;
      e.preventDefault();
    }
  });

  const endPan = () => {
    if (!down) return;
    down = false;
    treeJustDragged = moved;
    vp.classList.remove('panning');
  };
  vp.addEventListener('pointerup', endPan);
  vp.addEventListener('pointercancel', endPan);
  vp.addEventListener('pointerleave', endPan);

  // لا نفتح نافذة الشخص إذا كان المستخدم يسحب الشجرة
  vp.addEventListener('click', e => {
    if (treeJustDragged) {
      e.stopPropagation();
      e.preventDefault();
      treeJustDragged = false;
    }
  }, true);

  // Ctrl + عجلة الفأرة = تكبير/تصغير
  vp.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setTreeZoom(treeZoom * (e.deltaY < 0 ? 1.12 : 0.89));
  }, { passive: false });

  // القرص بإصبعين على الشاشات اللمسية
  let pinchStartDist = 0, pinchStartZoom = 1;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  vp.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      pinchStartDist = dist(e.touches);
      pinchStartZoom = treeZoom;
    }
  }, { passive: true });
  vp.addEventListener('touchmove', e => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      setTreeZoom(pinchStartZoom * (dist(e.touches) / pinchStartDist));
    }
  }, { passive: false });
  vp.addEventListener('touchend', () => { pinchStartDist = 0; }, { passive: true });
}

// قصر الإدخال على الحروف العربية والمسافات فقط
function enforceArabicOnly(el) {
  if (!el) return;
  el.setAttribute('lang', 'ar');

  // رسالة تنبيه تظهر أسفل الحقل عند محاولة إدخال حروف غير عربية
  const warn = document.createElement('div');
  warn.className = 'arabic-warning';
  warn.textContent = '⚠️ الرجاء إدخال الاسم بالحروف العربية فقط';
  warn.style.display = 'none';
  el.insertAdjacentElement('afterend', warn);

  let warnTimer = null;
  el.addEventListener('input', () => {
    const cleaned = el.value.replace(/[^؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿\s]/g, '');
    if (cleaned !== el.value) {
      el.value = cleaned;
      warn.style.display = 'block';
      el.classList.add('input-invalid');
      clearTimeout(warnTimer);
      warnTimer = setTimeout(() => {
        warn.style.display = 'none';
        el.classList.remove('input-invalid');
      }, 3000);
    }
  });
}

let toastTimer = null;
function showToast(msg, isError) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className = 'toast'; }, 4000);
}

// ---------------------------------------------------------------------
// العلامات التجارية لأبناء العائلة
// ---------------------------------------------------------------------
const BUSINESS_CATEGORIES = [
  'ترفيه', 'مطاعم', 'كافيهات ومقاهي', 'حلويات ومخبوزات', 'بقالة وتموينات',
  'مستلزمات رجالية', 'مستلزمات نسائية', 'مستلزمات أطفال', 'أزياء وموضة',
  'عطور وتجميل', 'ذهب ومجوهرات', 'مستلزمات بناء', 'مقاولات', 'عقارات',
  'أثاث ومفروشات', 'سيارات وقطع غيار', 'إلكترونيات وأجهزة', 'اتصالات',
  'خدمات تقنية وبرمجة', 'تصميم ودعاية وإعلان', 'تصوير', 'خدمات تعليمية وتدريب',
  'خدمات طبية وصحية', 'صيدليات', 'خدمات مالية ومحاسبة', 'محاماة واستشارات',
  'نقل ولوجستيات', 'سياحة وسفر', 'مزارع ومواشي', 'حرف يدوية', 'رياضة ولياقة', 'أخرى'
];

let bizList = [];
let selectedBizLogoFile = null;

function listenToBusinesses() {
  db.collection('businesses').onSnapshot(snapshot => {
    bizList = [];
    snapshot.forEach(doc => bizList.push({ id: doc.id, ...doc.data() }));
    bizList.sort((a, b) => (a.bizName || '').localeCompare(b.bizName || '', 'ar'));
    renderBusinessGrid();
  }, err => console.error('businesses listen error', err));
}

// العلامات التجارية: شريط متحرك افتراضياً، مع زر «عرض الكل» للشبكة الكاملة
let bizView = 'strip';
let bizResizeTimer = null;
let bizLastWidth = 0;

// محرّك الشريط: الحركة بالـ JavaScript (لا CSS) حتى يمكن سحبه باليد وتثبيته
const bizM = {
  offset: 0, setW: 0, speed: 40,          // بكسل/ثانية — الاتجاه من اليسار إلى اليمين
  hover: false, focus: false, held: false, dragging: false,
  resumeAt: 0, v: 0, raf: 0, last: 0,
  startX: 0, startOff: 0, lastX: 0, lastT: 0, moved: false, pid: null, suppressClick: false
};

function bizCountLabel(n) {
  if (n === 1) return 'علامة واحدة';
  if (n === 2) return 'علامتان';
  if (n >= 3 && n <= 10) return n + ' علامات';
  return n + ' علامة';
}

// زر «عرض الكل» ظاهر دائماً (ما دامت هناك علامات) وبجانبه عدد كل العلامات
function setBizToggle(toggle, mode) {
  if (!toggle) return;
  toggle.hidden = !mode;
  if (!mode) return;
  const n = bizList.length;
  const label = mode === 'all' ? 'عرض الكل' : 'عرض كشريط';
  toggle.innerHTML = `${mode === 'all' ? '▦' : '↔'} ${label} <span class="biz-count" aria-hidden="true">${n}</span>`;
  toggle.setAttribute('aria-label', `${label} — ${bizCountLabel(n)}`);
  toggle.title = bizCountLabel(n);
}

function bizItemHtml(b, i) {
  return `<button type="button" class="biz-item" data-biz="${i}" title="${escapeHtmlLocal(b.bizName || '')}">
      ${safeImgSrc(b.logoURL) ? `<img class="biz-logo" src="${safeImgSrc(b.logoURL)}" alt="" loading="lazy" draggable="false" onerror="this.style.visibility='hidden'">` : `<span class="biz-logo biz-logo-ph" aria-hidden="true">${escapeHtmlLocal((b.bizName || '؟').trim().charAt(0))}</span>`}
      <span class="biz-name">${escapeHtmlLocal(b.bizName || '')}</span>
      ${b.category ? `<span class="biz-cat">${escapeHtmlLocal(b.category)}</span>` : ''}
    </button>`;
}

function renderBusinessGrid() {
  const grid = document.getElementById('biz-grid');
  const toggle = document.getElementById('biz-view-btn');
  if (!grid) return;
  setBizToggle(toggle, bizList.length ? (bizView === 'all' ? 'strip' : 'all') : null);
  stopBizLoop();
  if (bizList.length === 0) {
    grid.className = 'biz-grid';
    grid.innerHTML = '<div class="biz-empty">لا توجد علامات تجارية مضافة بعد. كن أول من يضيف نشاطه عبر زر «➕ إضافة».</div>';
    return;
  }
  const items = bizList.map((b, i) => bizItemHtml(b, i)).join('');
  if (bizView === 'all') {
    grid.className = 'biz-grid';
    grid.innerHTML = items;
    return;
  }
  grid.className = 'biz-marquee';
  grid.innerHTML = `<div class="biz-track"><div class="biz-set">${items}</div></div>`;
  layoutBizMarquee();
}

// يقرر: ثابت (العلامات تتسع في الشاشة) أو متحرك (نسخة ثانية للدوران المتصل)
function layoutBizMarquee() {
  const grid = document.getElementById('biz-grid');
  if (!grid || !grid.classList.contains('biz-marquee')) return;
  const track = grid.querySelector('.biz-track');
  const set = track && track.querySelector('.biz-set');
  if (!set) return;
  stopBizLoop();
  track.querySelectorAll('.biz-set.biz-clone').forEach(n => n.remove());
  track.style.transform = '';
  grid.classList.remove('is-static', 'is-scroll', 'is-moving', 'is-dragging');
  bizLastWidth = grid.clientWidth;
  const setW = set.getBoundingClientRect().width;
  const fits = setW <= grid.clientWidth + 1;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const toggle = document.getElementById('biz-view-btn');
  if (fits) { grid.classList.add('is-static'); return; }
  if (reduce) { grid.classList.add('is-scroll'); return; }
  const clone = set.cloneNode(true);
  clone.classList.add('biz-clone');
  clone.setAttribute('aria-hidden', 'true');
  clone.querySelectorAll('button').forEach(b => { b.tabIndex = -1; });
  track.appendChild(clone);
  bizM.setW = setW;
  bizM.offset = ((bizM.offset % setW) + setW) % setW;
  grid.classList.add('is-moving');
  bizApply(track);
  startBizLoop();
}

function bizApply(track) {
  track = track || document.querySelector('#biz-grid .biz-track');
  if (!track || !bizM.setW) return;
  bizM.offset = ((bizM.offset % bizM.setW) + bizM.setW) % bizM.setW;   // دوران متصل في الاتجاهين
  track.style.transform = `translate3d(${bizM.offset}px,0,0)`;
}
function bizPaused(now) {
  return bizM.hover || bizM.focus || bizM.held || bizM.dragging || now < bizM.resumeAt;
}
function bizTick(now) {
  const dt = Math.min(64, now - (bizM.last || now));
  bizM.last = now;
  if (!bizM.dragging && Math.abs(bizM.v) > 0.02) {          // اندفاع بعد السحب ثم يتباطأ
    bizM.offset += bizM.v * dt;
    bizM.v *= Math.exp(-dt / 250);
    bizApply();
  } else if (!bizPaused(now)) {
    bizM.offset += bizM.speed * dt / 1000;
    bizApply();
  }
  bizM.raf = requestAnimationFrame(bizTick);
}
function startBizLoop() { if (!bizM.raf) { bizM.last = 0; bizM.raf = requestAnimationFrame(bizTick); } }
function stopBizLoop() { if (bizM.raf) cancelAnimationFrame(bizM.raf); bizM.raf = 0; }

function setupBizStrip() {
  const grid = document.getElementById('biz-grid');
  const toggle = document.getElementById('biz-view-btn');
  if (!grid || grid.dataset.wired) return;
  grid.dataset.wired = '1';
  const moving = () => grid.classList.contains('is-moving');

  // بعد السحب لا نفتح العلامة التي رُفع عنها الإصبع
  grid.addEventListener('click', (e) => {
    if (bizM.suppressClick) { bizM.suppressClick = false; e.preventDefault(); e.stopPropagation(); return; }
    const el = e.target.closest('[data-biz]');
    if (el) openBizDetails(bizList[parseInt(el.dataset.biz, 10)]);
  }, true);

  // الضغط = تثبيت، السحب = تحريك باليد (لمس أو فأرة)
  grid.addEventListener('pointerdown', (e) => {
    if (!moving() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    bizM.held = true; bizM.v = 0; bizM.moved = false; bizM.pid = e.pointerId; bizM.suppressClick = false;
    bizM.startX = bizM.lastX = e.clientX; bizM.startOff = bizM.offset; bizM.lastT = performance.now();
  });
  grid.addEventListener('pointermove', (e) => {
    if (!bizM.held || e.pointerId !== bizM.pid) return;
    const dx = e.clientX - bizM.startX;
    if (!bizM.moved && Math.abs(dx) > 6) {
      bizM.moved = true; bizM.dragging = true;
      grid.classList.add('is-dragging');
      try { grid.setPointerCapture(e.pointerId); } catch (_) {}
    }
    if (!bizM.dragging) return;
    const now = performance.now(), dt = Math.max(1, now - bizM.lastT);
    bizM.v = 0.8 * ((e.clientX - bizM.lastX) / dt) + 0.2 * bizM.v;
    bizM.lastX = e.clientX; bizM.lastT = now;
    bizM.offset = bizM.startOff + dx;
    bizApply();
  });
  const release = (e) => {
    if (!bizM.held || (e && e.pointerId !== bizM.pid)) return;
    if (bizM.dragging) {
      bizM.suppressClick = true;
      setTimeout(() => { bizM.suppressClick = false; }, 400);
      if (performance.now() - bizM.lastT > 120) bizM.v = 0;   // توقف قبل الإفلات = بلا اندفاع
      bizM.v = Math.max(-3, Math.min(3, bizM.v));
    } else bizM.v = 0;
    bizM.held = false; bizM.dragging = false; bizM.pid = null;
    grid.classList.remove('is-dragging');
    bizM.resumeAt = performance.now() + 2000;                 // يستأنف بعد ثانيتين من رفع اليد
  };
  grid.addEventListener('pointerup', release);
  grid.addEventListener('pointercancel', release);
  grid.addEventListener('lostpointercapture', release);
  // الفأرة فوقه أو التنقل بلوحة المفاتيح = إيقاف مؤقت
  grid.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') bizM.hover = true; });
  grid.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { bizM.hover = false; if (!bizM.dragging) release(e); } });
  grid.addEventListener('focusin', () => { bizM.focus = true; });
  grid.addEventListener('focusout', () => { bizM.focus = false; });
  grid.addEventListener('dragstart', (e) => e.preventDefault());

  if (toggle) toggle.addEventListener('click', () => {
    bizView = bizView === 'all' ? 'strip' : 'all';
    renderBusinessGrid();
  });
  window.addEventListener('resize', () => {
    clearTimeout(bizResizeTimer);
    bizResizeTimer = setTimeout(() => {
      if (grid.clientWidth !== bizLastWidth) layoutBizMarquee();
    }, 200);
  });
}

// قائمة مجال النشاط القابلة للبحث: تُعرض عند الضغط، تُصفّى بالكتابة، وتسمح بكتابة مجال جديد
function setupBizCategoryCombo() {
  const input = document.getElementById('biz-category-input');
  const list = document.getElementById('biz-category-list');
  if (!input || !list || input.dataset.wired) return;
  input.dataset.wired = '1';

  function render(filterVal) {
    const q = (filterVal || '').trim().toLowerCase();
    const matches = BUSINESS_CATEGORIES.filter(c => !q || c.toLowerCase().includes(q));
    let html = matches.map(c => `<div class="cat-combo-item" data-cat="${escapeHtmlLocal(c)}">${escapeHtmlLocal(c)}</div>`).join('');
    // السماح بإضافة مجال جديد إن لم يطابق أي عنصر تماماً
    if (q && !BUSINESS_CATEGORIES.some(c => c.toLowerCase() === q)) {
      html += `<div class="cat-combo-item" data-cat="${escapeHtmlLocal(input.value.trim())}"><span class="cci-new">➕ استخدام: «${escapeHtmlLocal(input.value.trim())}»</span></div>`;
    }
    list.innerHTML = html || '<div class="cat-combo-item" style="color:var(--muted);cursor:default;">لا نتائج — اكتب مجالاً جديداً</div>';
    list.style.display = 'block';
  }
  const hide = () => { list.style.display = 'none'; };

  input.addEventListener('focus', () => render(''));
  input.addEventListener('click', () => render(input.value));
  input.addEventListener('input', () => render(input.value));
  list.addEventListener('click', (e) => {
    const item = e.target.closest('[data-cat]');
    if (!item) return;
    input.value = item.getAttribute('data-cat');
    hide();
  });
  document.addEventListener('click', (e) => {
    if (e.target !== input && !list.contains(e.target)) hide();
  });
}

let bizExtrasEditor = null;
function openBizAddModal() {
  setupBizCategoryCombo();
  if (!bizExtrasEditor && window.BizExtras) {
    bizExtrasEditor = BizExtras.createEditor(document.getElementById('biz-extras-editor'));
  }
  if (bizExtrasEditor) bizExtrasEditor.clear();
  document.getElementById('biz-add-form').reset();
  selectedBizLogoFile = null;
  const prev = document.getElementById('biz-logo-preview');
  prev.style.display = 'none'; prev.src = '';
  // تفريغ حقل المالك (البحث) والاختيار السابق
  const ownerInput = document.getElementById('biz-owner-input');
  if (ownerInput) { ownerInput.value = ''; ownerInput.dataset.selectedId = ''; }
  const catInput = document.getElementById('biz-category-input');
  if (catInput) catInput.value = '';
  document.getElementById('biz-category-list').style.display = 'none';
  document.getElementById('biz-add-modal').classList.add('open');
}
function closeBizAddModal() {
  document.getElementById('biz-add-modal').classList.remove('open');
}
function handleBizLogoSelect(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) { showToast('حجم الصورة كبير جداً (الحد الأقصى 8 ميجابايت)', true); evt.target.value = ''; return; }
  selectedBizLogoFile = file;
  const prev = document.getElementById('biz-logo-preview');
  prev.src = URL.createObjectURL(file);
  prev.style.display = 'block';
}

async function submitBusinessRequest(evt) {
  evt.preventDefault();
  const bizName = document.getElementById('biz-name').value.trim();
  const category = document.getElementById('biz-category-input').value.trim();
  if (!bizName || !category) { showToast('الرجاء تعبئة جميع الحقول', true); return; }
  // المالك: يُختار من الشجرة (اسم أو معرّف)
  const ownerRes = resolveRelationInput('biz-owner-input');
  if (ownerRes.error) { showToast(ownerRes.error, true); return; }
  const ownerId = Number(ownerRes.id);
  const ownerPerson = personsByDisplayId[String(ownerId)];
  const ownerRef = ownerPerson ? shortLineage(ownerPerson, 2) : String(ownerId);
  const bizPhone = document.getElementById('biz-phone').value.trim();
  if (!bizPhone) { showToast('الرجاء إدخال رقم التواصل', true); return; }
  if (!selectedBizLogoFile) { showToast('الرجاء اختيار صورة للعلامة التجارية', true); return; }
  const extrasRes = bizExtrasEditor ? bizExtrasEditor.read() : { values: [], error: '' };
  if (extrasRes.error) { showToast(extrasRes.error, true); return; }

  const btn = document.getElementById('submit-biz-btn');
  btn.disabled = true; btn.textContent = 'جارٍ الإرسال...';
  try {
    const logoURL = await resizeImageToBase64(selectedBizLogoFile, 320, 0.8);
    await db.collection('requests').add({
      requestType: 'business',
      bizName,
      logoURL,
      ownerRef,
      ownerId,
      bizPhone,
      category,
      extras: extrasRes.values,
      requestStatus: 'pending',
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    showToast('تم إرسال العلامة التجارية بنجاح، ستظهر بعد موافقة المدير.');
    closeBizAddModal();
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ أثناء الإرسال: ' + err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = '📨 إرسال للمراجعة';
  }
}

/**
 * يحوّل رقم الجوال إلى الصيغة الدولية التي يفهمها واتساب (بدون + ولا أصفار).
 * يدعم: 05xxxxxxxx — 5xxxxxxxx — 9665xxxxxxxx — +9665xxxxxxxx — 009665xxxxxxxx
 * والأرقام العربية (٠١٢…). يُرجع '' إن تعذّر التحويل.
 */
function toWhatsAppNumber(phone) {
  if (!phone) return '';
  // تحويل الأرقام العربية والفارسية إلى لاتينية ثم إزالة كل ما ليس رقماً
  let d = String(phone)
    .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06F0))
    .replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('966')) return d;
  if (d.startsWith('0')) return '966' + d.slice(1);
  if (d.length === 9 && d.startsWith('5')) return '966' + d;
  return d; // رقم دولي مكتوب كما هو
}

const WA_ICON_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 18.02h-.01a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.11.82.83-3.04-.2-.31a8.22 8.22 0 0 1-1.26-4.36c0-4.54 3.7-8.24 8.25-8.24 2.2 0 4.27.86 5.83 2.42a8.19 8.19 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.12-.16.25-.64.81-.79.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.51.11-.11.25-.29.37-.43.12-.14.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43l-.48-.01c-.17 0-.43.06-.66.31-.23.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.68-1.18.21-.58.21-1.07.14-1.18-.06-.11-.22-.17-.47-.29z"/></svg>';

const CALL_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.8.6 2.6a2 2 0 0 1-.4 2.1L8 9.8a16 16 0 0 0 6 6l1.4-1.3a2 2 0 0 1 2.1-.5c.8.3 1.7.5 2.6.6a2 2 0 0 1 1.7 2z"/></svg>';

/** صفّان للتواصل: واتساب (بأيقونته) + اتصال مباشر */
function contactActionsHtml(phone) {
  const wa = toWhatsAppNumber(phone);
  const shown = escapeHtmlLocal(phone);
  const parts = [];
  if (wa) {
    parts.push(
      `<a class="wa-chip" href="https://wa.me/${wa}" target="_blank" rel="noopener" title="مراسلة عبر واتساب">` +
      WA_ICON_SVG + `<span dir="ltr">${shown}</span></a>`
    );
  }
  parts.push(
    `<a class="call-chip" href="tel:${shown}" title="اتصال هاتفي" aria-label="اتصال هاتفي">` +
    CALL_ICON_SVG + `<span>اتصال</span></a>`
  );
  return `<span class="contact-actions">${parts.join('')}</span>`;
}

function openBizDetails(b) {
  if (!b) return;
  const owner = (b.ownerId != null) ? personsByDisplayId[String(b.ownerId)] : null;
  const ownerLine = owner
    ? `${escapeHtmlLocal(shortLineage(owner, 2))} (ID: ${b.ownerId})`
    : escapeHtmlLocal(b.ownerRef || '—');
  const body = document.getElementById('biz-details-body');
  body.innerHTML = `
    ${safeImgSrc(b.logoURL) ? `<img class="biz-detail-logo" src="${safeImgSrc(b.logoURL)}" alt="${escapeHtmlLocal(b.bizName || '')}" onerror="this.style.visibility='hidden'">` : ''}
    <div class="biz-detail-name">${escapeHtmlLocal(b.bizName || '')}</div>
    <div style="margin-top:14px;">
      <div class="biz-detail-row"><span class="biz-detail-label">المجال</span><span>${escapeHtmlLocal(b.category || '—')}</span></div>
      <div class="biz-detail-row"><span class="biz-detail-label">المالك</span><span>${ownerLine}</span></div>
      ${b.bizPhone ? `<div class="biz-detail-row"><span class="biz-detail-label">رقم التواصل</span>${contactActionsHtml(b.bizPhone)}</div>` : ''}
      ${window.BizExtras ? BizExtras.renderRows(b.extras) : ''}
    </div>
    ${owner ? `<button type="button" class="btn btn-secondary biz-detail-owner-btn" id="biz-goto-owner">👤 عرض صاحب النشاط في الشجرة</button>` : ''}
  `;
  document.getElementById('biz-details-modal').classList.add('open');
  const gotoBtn = document.getElementById('biz-goto-owner');
  if (gotoBtn) gotoBtn.addEventListener('click', () => {
    closeBizDetails();
    scrollToPerson(b.ownerId);
  });
}
function closeBizDetails() {
  document.getElementById('biz-details-modal').classList.remove('open');
}

// ---------------------------------------------------------------------
// ربط الأحداث عند تحميل الصفحة
// ---------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  setupBizStrip();
  listenToBusinesses();
  document.getElementById('biz-add-btn').addEventListener('click', openBizAddModal);
  document.getElementById('close-biz-add-modal-btn').addEventListener('click', closeBizAddModal);
  document.getElementById('cancel-biz-add-btn').addEventListener('click', closeBizAddModal);
  document.getElementById('biz-add-modal').addEventListener('click', (e) => { if (e.target.id === 'biz-add-modal') closeBizAddModal(); });
  document.getElementById('biz-logo-input').addEventListener('change', handleBizLogoSelect);
  document.getElementById('biz-add-form').addEventListener('submit', submitBusinessRequest);
  setupBizCategoryCombo();
  attachRelationPicker('biz-owner-input', 'biz-owner-sug');
  document.getElementById('close-biz-details-btn').addEventListener('click', closeBizDetails);
  document.getElementById('biz-details-modal').addEventListener('click', (e) => { if (e.target.id === 'biz-details-modal') closeBizDetails(); });
  listenToPersons();

  // نافذة اختيار الإجراء
  document.getElementById('close-choice-modal-btn').addEventListener('click', closeChoiceModal);
  document.getElementById('choice-modal').addEventListener('click', (e) => {
    if (e.target.id === 'choice-modal') closeChoiceModal();
  });
  document.getElementById('choice-update-btn').addEventListener('click', () => {
    const person = selectedTargetPerson;
    closeChoiceModal();
    openUpdateModal(person);
  });
  document.getElementById('choice-add-btn').addEventListener('click', () => {
    const person = selectedTargetPerson;
    closeChoiceModal();
    openAddModal(person);
  });

  // نافذة تحديث المعلومات
  document.getElementById('update-info-form').addEventListener('submit', submitUpdateInfo);
  document.getElementById('update-photo-input').addEventListener('change', handleUpdatePhotoSelect);
  document.getElementById('close-update-modal-btn').addEventListener('click', closeUpdateModal);
  document.getElementById('cancel-update-modal-btn').addEventListener('click', closeUpdateModal);
  document.getElementById('update-modal').addEventListener('click', (e) => {
    if (e.target.id === 'update-modal') closeUpdateModal();
  });

  // نافذة إضافة فرد جديد
  document.querySelectorAll('.relation-choices button').forEach(btn => {
    btn.addEventListener('click', () => chooseRelationType(btn.dataset.relation, btn));
  });
  document.getElementById('add-member-form').addEventListener('submit', submitAddRequest);
  document.getElementById('add-another-btn').addEventListener('click', addAnotherMember);
  document.getElementById('input-photo').addEventListener('change', handlePhotoSelect);
  document.getElementById('close-modal-btn').addEventListener('click', closeAddModal);
  document.getElementById('add-modal').addEventListener('click', (e) => {
    if (e.target.id === 'add-modal') closeAddModal();
  });

  // قصر حقل اسم الفرد الجديد على الحروف العربية فقط
  enforceArabicOnly(document.getElementById('input-first-name'));

  // أزرار تكبير/تصغير الشجرة
  document.getElementById('zoom-in').addEventListener('click', () => setTreeZoom(treeZoom + 0.1));
  document.getElementById('zoom-out').addEventListener('click', () => setTreeZoom(treeZoom - 0.1));
  document.getElementById('zoom-reset').addEventListener('click', () => { setTreeZoom(0.5); centerTreeOnRootSoon(); });
  // ملاحظة: التوسيط على المعرّف 1 يحدث عند الفتح وعند زر الإعادة وزر «الشجرة كاملة» فقط،
  // أما التكبير والتصغير فيحافظان على موضع المستخدم.

  // إعادة التوسيط عند تغيير حجم النافذة أو تدوير شاشة الجوال
  let recenterTimer = null;
  const scheduleRecenter = () => {
    clearTimeout(recenterTimer);
    recenterTimer = setTimeout(centerTreeOnRootSoon, 180);
  };
  window.addEventListener('resize', scheduleRecenter);
  window.addEventListener('orientationchange', scheduleRecenter);
  // بعد اكتمال تحميل الصور والخطوط (الجوال غالباً يتأخر)
  window.addEventListener('load', centerTreeOnRootSoon);
  // إذا فُتح الموقع في تبويب خلفي فلا مقاسات للصفحة — نوسّط عند ظهورها
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') centerTreeOnRootSoon();
  });
  const fitBtn = document.getElementById('zoom-fit');
  if (fitBtn) fitBtn.addEventListener('click', fitTreeToViewport);

  // تفعيل السحب باليد والتكبير باللمس داخل إطار الشجرة
  enableTreePan(document.getElementById('tree-viewport'));
  applyTreeZoom();

  // إظهار خانة عائلة الزوج/الزوجة عند اختيار "متزوج"
  bindMaritalToggle('update-marital', 'update-spouse-group');
  bindMaritalToggle('input-marital', 'input-spouse-group');
  updateFamilyList = createFamilyList('update-spouse-family', 'update-spouse-add', 'update-spouse-chips', updateSpouseCanAdd);
  addFamilyList = createFamilyList('input-spouse-family', 'input-spouse-add', 'input-spouse-chips', addSpouseCanAdd);

  // سؤال "هل الزوج/الزوجة من عائلة الماجد؟" وربط الزوج/الزوجة من الشجرة
  updateSpouseLinkList = createSpouseLinkList('update-spouse-link-input', 'update-spouse-link-sug', 'update-spouse-link-chips', updateSpouseCanAdd);
  bindSpouseOriginToggle('update-spouse-in-family', 'update-spouse-link-block', 'update-spouse-family-block');
  addSpouseLinkList = createSpouseLinkList('input-spouse-link-input', 'input-spouse-link-sug', 'input-spouse-link-chips', addSpouseCanAdd);
  bindSpouseOriginToggle('input-spouse-in-family', 'input-spouse-link-block', 'input-spouse-family-block');

  const closeFamBtn = document.getElementById('close-family-members-btn');
  if (closeFamBtn) closeFamBtn.addEventListener('click', closeFamilyMembersModal);
  const famModal = document.getElementById('family-members-modal');
  if (famModal) famModal.addEventListener('click', e => {
    if (e.target === famModal) closeFamilyMembersModal();
  });

  // زر «تغيير الرقم»: يُظهر حقل إدخال فارغ
  const phoneChangeBtn = document.getElementById('phone-change-btn');
  if (phoneChangeBtn) phoneChangeBtn.addEventListener('click', () => {
    phoneChangeRequested = true;
    document.getElementById('phone-current').style.display = 'none';
    const inp = document.getElementById('update-phone');
    inp.style.display = 'block';
    inp.value = '';
    inp.focus();
    const h = document.getElementById('update-phone-hint');
    if (h) h.textContent = 'اكتب الرقم الجديد، أو اتركه فارغاً لحذف الرقم المسجّل.';
  });

  // نسخ رابط مباشر يفتح الموقع على هذا الشخص
  const copyBtn = document.getElementById('copy-person-link');
  if (copyBtn) copyBtn.addEventListener('click', () => {
    if (!selectedTargetPerson) return;
    const url = location.origin + location.pathname + '?id=' + selectedTargetPerson.displayId;
    navigator.clipboard.writeText(url)
      .then(() => showToast('تم نسخ الرابط: ' + url))
      .catch(() => showToast('تعذر النسخ تلقائياً. الرابط: ' + url, true));
  });

  // بطاقة "إعداد": الضغط على المعرّف ينقل إلى موقعه في الشجرة
  const gotoMeBtn = document.getElementById('pb-goto-me');
  if (gotoMeBtn) gotoMeBtn.addEventListener('click', gotoPreparedByPerson);

  // حاسبة القرابة — البحث بالمعرّف أو الاسم مثل "ابحث عن شخص"
  document.getElementById('relation-finder-form').addEventListener('submit', handleRelationFinder);
  attachRelationPicker('rel-id-1', 'rel-sug-1');
  attachRelationPicker('rel-id-2', 'rel-sug-2');

  // البحث
  document.getElementById('search-form').addEventListener('submit', handleSearch);
  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', () => handleSearch());
  searchInput.addEventListener('focus', () => { if (searchInput.value.trim()) handleSearch(); });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.getElementById('search-results').style.display = 'none';
  });
  document.addEventListener('click', (e) => {
    const box = document.getElementById('search-results');
    if (!box.contains(e.target) && e.target.id !== 'search-input') {
      box.style.display = 'none';
    }
  });
});
