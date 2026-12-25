// =====================================================================
// «هل لديك علامة تجارية أو نشاط تجاري؟» — قسم يُضاف داخل نموذجي
// «تحديث البيانات» و«إضافة فرد» في شجرة العائلة.
//
// - يمكن إضافة أكثر من علامة تحت اسم الشخص نفسه.
// - المالك هو الشخص نفسه تلقائياً، ورقم التواصل من بياناته (أو رقم آخر).
// - إجباري: الاسم، المجال (نفس قائمة العلامات التجارية)، الشعار،
//   وموقع المحل أو رابط المتجر الإلكتروني (واحد على الأقل).
// يعتمد على BizExtras (bizextras.js) لمحرّر «موقع المحل / المتجر / أخرى».
// =====================================================================
(function () {
  let uid = 0;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const digits = s => String(s || '').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/\D/g, '');

  /**
   * opts.categories(): قائمة المجالات
   * opts.resize(file): يحوّل الصورة إلى data URL مصغّرة
   * opts.phone(): { typed: 'الرقم المكتوب في النموذج' , last4: 'آخر 4 أرقام المسجّلة' }
   */
  function create(container, opts) {
    const id = ++uid;
    container.classList.add('bb');
    container.innerHTML = `
      <div class="bb-q">
        <span class="bb-qt">🏷️ هل لديك علامة تجارية أو نشاط تجاري؟</span>
        <div class="status-toggle bb-yn">
          <label><input type="radio" name="bb-has-${id}" value="no" checked> لا</label>
          <label><input type="radio" name="bb-has-${id}" value="yes"> نعم</label>
        </div>
      </div>
      <div class="bb-body" hidden>
        <p class="hint-text">تظهر في «العلامات التجارية لأبناء العائلة» بعد موافقة المدير. أنت المالك تلقائياً، ورقم التواصل من بياناتك.</p>
        <div class="bb-list"></div>
        <button type="button" class="btn btn-secondary btn-sm bb-more">＋ علامة تجارية أخرى</button>
      </div>`;
    const body = container.querySelector('.bb-body');
    const list = container.querySelector('.bb-list');
    const cards = [];

    const yes = () => container.querySelector(`input[name="bb-has-${id}"][value="yes"]`).checked;
    container.querySelectorAll(`input[name="bb-has-${id}"]`).forEach(r => r.addEventListener('change', () => {
      body.hidden = !yes();
      if (yes() && !cards.length) addCard();
      refreshPhones();
    }));
    container.querySelector('.bb-more').addEventListener('click', () => addCard(true));

    function phoneInfo() {
      const p = (opts.phone && opts.phone()) || {};
      return { typed: String(p.typed || '').trim(), last4: String(p.last4 || '').trim() };
    }
    function refreshPhones() {
      const p = phoneInfo();
      cards.forEach(c => {
        const mineLbl = c.el.querySelector('.bb-mine-lbl');
        const mineOpt = c.el.querySelector('.bb-mine');
        const has = !!(digits(p.typed).length >= 5 || p.last4);
        mineLbl.innerHTML = digits(p.typed).length >= 5 ? `رقمي <bdi dir="ltr">${esc(p.typed)}</bdi>` : (p.last4 ? `رقمي المسجّل <bdi dir="ltr">•••• ${esc(p.last4)}</bdi>` : 'رقمي');
        mineOpt.hidden = !has;
        if (!has) c.el.querySelector('input[value="other"]').checked = true;
        c.el.querySelector('.bb-phone').hidden = !c.el.querySelector('input[value="other"]').checked;
      });
    }

    function addCard(focus) {
      const n = cards.length + 1, cid = id + '-' + (++uid);
      const el = document.createElement('div');
      el.className = 'bb-card';
      el.innerHTML = `
        <div class="bb-card-h"><b class="bb-card-t">العلامة التجارية ${n}</b><button type="button" class="bb-rm">✕ حذف</button></div>
        <div class="form-group"><label>اسم النشاط أو العلامة <span class="req-star">*</span></label><input type="text" class="bb-name" placeholder="مثال: مطعم الأصالة" maxlength="80"></div>
        <div class="form-group"><label>مجال النشاط <span class="req-star">*</span></label>
          <div class="cat-combo"><input type="text" class="cat-combo-input bb-cat" placeholder="ابحث أو اكتب مجال النشاط" autocomplete="off"><span class="cat-combo-caret">▾</span><div class="cat-combo-list"></div></div></div>
        <div class="form-group"><label>صورة العلامة التجارية (الشعار) <span class="req-star">*</span></label>
          <input type="file" accept="image/*" class="bb-logo"><img class="bb-prev" alt="" hidden></div>
        <div class="form-group"><label>رقم التواصل للنشاط <span class="req-star">*</span></label>
          <div class="status-toggle">
            <label class="bb-mine"><input type="radio" name="bb-ph-${cid}" value="mine" checked> <span class="bb-mine-lbl">رقمي</span></label>
            <label><input type="radio" name="bb-ph-${cid}" value="other"> رقم آخر</label>
          </div>
          <input type="tel" class="bb-phone" dir="ltr" placeholder="05xxxxxxxx" hidden></div>
        <div class="form-group"><label>موقع المحل أو المتجر الإلكتروني <span class="req-star">*</span> <small class="bb-sm">(واحد على الأقل)</small></label>
          <div class="bb-extras"></div></div>`;
      list.appendChild(el);
      const card = { el, file: null, editor: window.BizExtras ? BizExtras.createEditor(el.querySelector('.bb-extras')) : null };
      cards.push(card);
      wireCombo(el.querySelector('.cat-combo'));
      el.querySelector('.bb-logo').addEventListener('change', e => {
        const f = e.target.files[0]; if (!f) return;
        if (f.size > 8 * 1024 * 1024) { alert('حجم الصورة كبير جداً (الحد الأقصى 8 ميجابايت)'); e.target.value = ''; return; }
        card.file = f;
        const prev = el.querySelector('.bb-prev'); prev.src = URL.createObjectURL(f); prev.hidden = false;
      });
      el.querySelectorAll(`input[name="bb-ph-${cid}"]`).forEach(r => r.addEventListener('change', refreshPhones));
      el.querySelector('.bb-rm').addEventListener('click', () => {
        cards.splice(cards.indexOf(card), 1); el.remove();
        cards.forEach((c, i) => { c.el.querySelector('.bb-card-t').textContent = 'العلامة التجارية ' + (i + 1); });
        if (!cards.length) { container.querySelector(`input[name="bb-has-${id}"][value="no"]`).checked = true; body.hidden = true; }
      });
      refreshPhones();
      if (focus) el.querySelector('.bb-name').focus();
    }

    // قائمة المجال: نفس قائمة «العلامات التجارية» مع البحث وإمكانية كتابة مجال جديد
    function wireCombo(box) {
      const input = box.querySelector('input'), lst = box.querySelector('.cat-combo-list');
      const draw = () => {
        const q = input.value.trim().toLowerCase(), cats = (opts.categories && opts.categories()) || [];
        let h = cats.filter(c => !q || c.toLowerCase().includes(q)).map(c => `<div class="cat-combo-item" data-cat="${esc(c)}">${esc(c)}</div>`).join('');
        if (q && !cats.some(c => c.toLowerCase() === q)) h += `<div class="cat-combo-item" data-cat="${esc(input.value.trim())}"><span class="cci-new">➕ استخدام: «${esc(input.value.trim())}»</span></div>`;
        lst.innerHTML = h || '<div class="cat-combo-item" style="color:var(--muted);cursor:default;">لا نتائج — اكتب مجالاً جديداً</div>';
        lst.style.display = 'block';
      };
      input.addEventListener('focus', draw); input.addEventListener('input', draw);
      lst.addEventListener('mousedown', e => e.preventDefault());
      lst.addEventListener('click', e => { const it = e.target.closest('[data-cat]'); if (!it) return; input.value = it.getAttribute('data-cat'); lst.style.display = 'none'; });
      input.addEventListener('blur', () => setTimeout(() => { lst.style.display = 'none'; }, 120));
    }

    return {
      reset() {
        cards.splice(0).forEach(c => c.el.remove());
        container.querySelector(`input[name="bb-has-${id}"][value="no"]`).checked = true;
        body.hidden = true;
      },
      refresh: refreshPhones,
      wants: () => yes() && cards.length > 0,
      // يتحقق من كل الحقول ثم يجهّز القيم (مع تصغير الشعارات) — { values, error }
      async read() {
        if (!yes()) return { values: [], error: '' };
        if (!cards.length) return { values: [], error: 'أضف بيانات العلامة التجارية أو اختر «لا».' };
        const p = phoneInfo(), out = [];
        for (let i = 0; i < cards.length; i++) {
          const c = cards[i], el = c.el, tag = cards.length > 1 ? `العلامة ${i + 1}: ` : '';
          const name = el.querySelector('.bb-name').value.trim();
          const cat = el.querySelector('.bb-cat').value.trim();
          if (!name) return { values: [], error: tag + 'اكتب اسم النشاط أو العلامة.' };
          if (!cat) return { values: [], error: tag + 'اختر مجال النشاط.' };
          if (!c.file) return { values: [], error: tag + 'أرفق صورة العلامة التجارية (الشعار).' };
          const ex = c.editor ? c.editor.read() : { values: [], error: '' };
          if (ex.error) return { values: [], error: tag + ex.error };
          if (!ex.values.some(x => x.type === 'location' || x.type === 'store')) {
            return { values: [], error: tag + 'أضف موقع المحل (📍) أو رابط المتجر الإلكتروني (🛒) — واحد على الأقل.' };
          }
          const other = el.querySelector('input[value="other"]').checked;
          let bizPhone = '', fromOwner = false;
          if (other) {
            bizPhone = el.querySelector('.bb-phone').value.trim();
            if (digits(bizPhone).length < 5) return { values: [], error: tag + 'اكتب رقم التواصل للنشاط.' };
          } else if (digits(p.typed).length >= 5) bizPhone = p.typed;
          else if (p.last4) fromOwner = true;
          else return { values: [], error: tag + 'اكتب رقم التواصل للنشاط.' };
          out.push({ c, rec: { bizName: name.slice(0, 80), category: cat.slice(0, 60), bizPhone, bizPhoneFromOwner: fromOwner, extras: ex.values } });
        }
        for (const o of out) {
          try { o.rec.logoURL = await opts.resize(o.c.file); }
          catch (e) { return { values: [], error: 'تعذّرت قراءة صورة «' + o.rec.bizName + '».' }; }
        }
        return { values: out.map(o => o.rec), error: '' };
      }
    };
  }

  window.BizBlocks = { create };
})();
