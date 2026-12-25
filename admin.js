// =====================================================================
// منطق لوحة تحكم المدير
// =====================================================================

let pendingRequests = [];
let allPersonsAdmin = [];
let personsByDisplayIdAdmin = {};
let selectedRootPhotoFile = null;

// حالة تبويب شجرة العائلة (تعديل/إضافة/حذف فوري)
let selectedAdminTargetPerson = null;
let selectedAdminRelationType = null;
let selectedAdminEditPhotoFile = null;
let selectedAdminAddPhotoFile = null;
let adminAddedMembersThisSession = [];
// العلامات التجارية (لوحة المدير)
let allBusinessesAdmin = [];
let selectedAdminBizLogoFile = null;
let editingBizId = null; // معرّف العلامة قيد التعديل (null = إضافة جديدة)
const BUSINESS_CATEGORIES_ADMIN = [
  'ترفيه', 'مطاعم', 'كافيهات ومقاهي', 'حلويات ومخبوزات', 'بقالة وتموينات',
  'مستلزمات رجالية', 'مستلزمات نسائية', 'مستلزمات أطفال', 'أزياء وموضة',
  'عطور وتجميل', 'ذهب ومجوهرات', 'مستلزمات بناء', 'مقاولات', 'عقارات',
  'أثاث ومفروشات', 'سيارات وقطع غيار', 'إلكترونيات وأجهزة', 'اتصالات',
  'خدمات تقنية وبرمجة', 'تصميم ودعاية وإعلان', 'تصوير', 'خدمات تعليمية وتدريب',
  'خدمات طبية وصحية', 'صيدليات', 'خدمات مالية ومحاسبة', 'محاماة واستشارات',
  'نقل ولوجستيات', 'سياحة وسفر', 'مزارع ومواشي', 'حرف يدوية', 'رياضة ولياقة', 'أخرى'
];

const RELATION_TO_GENDER_ADMIN = { son: 'male', brother: 'male', daughter: 'female', sister: 'female' };

// ---------------------------------------------------------------------
// حماية أرقام الجوال
// الأرقام الكاملة لا تُحفظ في مجموعة persons (التي يقرؤها كل زائر)، بل في
// مجموعة خاصة personsPrivate/{نفس معرّف مستند الشخص} لا يقرؤها إلا المدير
// (حسب firestore.rules). في persons يُحفظ فقط آخر 4 أرقام (phoneLast4).
// ---------------------------------------------------------------------
const PRIVATE_COLLECTION = 'personsPrivate';
let privatePhonesAdmin = {};          // docId -> phone
let rawPersonsAdmin = [];             // آخر نسخة من persons كما وصلت من القاعدة
let phonesMigrationStarted = false;
let birthPurgeStarted = false;

function phoneLast4Of(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d ? d.slice(-4) : '';
}
// عرض الرقم حسب من يشاهد: المالك يرى الرقم كاملاً، والحساب المُضاف يرى آخر 4 أرقام فقط
function maskPhoneAdmin(phoneOrLast4) {
  const l = phoneLast4Of(phoneOrLast4);
  return l ? '•••• ' + l : '';
}
function phoneForViewer(phone) {
  if (!phone) return '';
  return isOwner() ? String(phone) : maskPhoneAdmin(phone);
}
// رقم الشخص المسجَّل كما يُعرض للمشاهد الحالي
function personPhoneForViewer(p) {
  if (!p) return '';
  if (isOwner()) return p.phone || '';
  return p.phoneLast4 ? '•••• ' + p.phoneLast4 : '';
}
function privatePhoneRef(personDocId) {
  return db.collection(PRIVATE_COLLECTION).doc(personDocId);
}
// يكتب الرقم في المنطقة الخاصة ضمن معاملة أو دفعة (tx أو batch)
function setPrivatePhone(writer, personDocId, phone) {
  writer.set(privatePhoneRef(personDocId), { phone: String(phone || '') }, { merge: true });
}

// ---------------------------------------------------------------------
// سجل نشاط المدير (adminLog): من فعل ماذا ومتى.
// القواعد تسمح للمدير بالإضافة والقراءة فقط — لا تعديل ولا حذف لأي سجل.
// الكتابة «بلا انتظار»: لو فشلت لا تتعطل العملية الأصلية.
// ---------------------------------------------------------------------
function logAdminAction(action, text) {
  try {
    const u = auth.currentUser;
    db.collection('adminLog').add({
      at: firebase.firestore.FieldValue.serverTimestamp(),
      by: (u && u.email) || '',
      action: String(action || ''),
      text: String(text || '').slice(0, 500)
    }).catch(err => console.warn('تعذّر تسجيل النشاط:', err.code || err.message));
  } catch (e) { console.warn('تعذّر تسجيل النشاط:', e); }
}
function describeRequestForLog(r) {
  if (!r) return 'طلب';
  if (r.requestType === 'update') return `طلب تحديث بيانات: ${r.targetPersonName || ''} (#${escapeHtml(String(r.targetPersonId))})`;
  if (r.requestType === 'addBatch') {
    const names = (r.members || []).map(m => m.firstName).filter(Boolean).join('، ');
    return `طلب إضافة ${(r.members || []).length} فرد (${names}) لـ ${r.targetPersonName || ''} (#${escapeHtml(String(r.targetPersonId))})`;
  }
  if (r.requestType === 'business') return `طلب علامة تجارية: ${r.bizName || ''}`;
  return `طلب إضافة: ${r.firstName || ''} لـ ${r.targetPersonName || ''} (#${escapeHtml(String(r.targetPersonId))})`;
}

// ---------------------------------------------------------------------
// تسجيل دخول المدير بحساب Google
// ---------------------------------------------------------------------
// المدير يدخل بحساب Google الخاص به (المحمي بالتحقق بخطوتين عبر Authenticator).
//
// نوعان من المديرين:
//   • المالك (OWNER_EMAILS في firebase-config.js): كل التبويبات + تبويب «الحسابات».
//   • حساب مُضاف من المالك (مجموعة admins): التبويبات المختارة له فقط.
// إخفاء التبويبات هنا للراحة فقط — الحماية الحقيقية في firestore.rules التي تفرض
// نفس الصلاحيات على الخادم، فلا يستطيع أحد تجاوزها من المتصفح.

// التبويبات التي يمكن منحها لحساب (تبويب «الحسابات» للمالك فقط ولا يُمنح)
const ADMIN_TABS = [
  { key: 'requests',   label: 'الطلبات المعلقة' },
  { key: 'persons',    label: 'كل الأشخاص' },
  { key: 'tree',       label: '🌳 شجرة العائلة' },
  { key: 'cards',      label: '🪪 البطاقات التعريفية' },
  { key: 'collect',    label: '📊 جمع البيانات' },
  { key: 'biz',        label: '🏷️ العلامات التجارية' },
  { key: 'reception',  label: '🎫 الاستقبال' },
  { key: 'attendance', label: '📋 الحضور' },
  { key: 'log',        label: '📜 سجل النشاط' }
];
const ADMIN_TAB_KEYS = ADMIN_TABS.map(t => t.key);
const ADMIN_TAB_LABEL = Object.fromEntries(ADMIN_TABS.map(t => [t.key, t.label]));

// دور المستخدم الحالي: { owner, email, name, tabs:Set } — يُحدَّد مرة عند الدخول
let currentRole = null;
let adminPanelShown = false;

function isOwnerEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return OWNER_EMAILS.some(a => a.toLowerCase() === e);
}
function isOwner() { return !!(currentRole && currentRole.owner); }
function canTab(key) {
  if (key === 'accounts') return isOwner();
  return !!(currentRole && (currentRole.owner || currentRole.tabs.has(key)));
}
// reception.js يستخدم هذا لمعرفة هل يعرض الأرقام الكاملة
window.AdminRole = { isOwner, canTab };

/**
 * يحدد دور المستخدم بعد الدخول:
 *   { owner:true,... }  مالك
 *   { owner:false,... } حساب مُفعَّل له تبويبات
 *   { rejected:'...' }  مرفوض مع السبب
 */
async function resolveRole(user) {
  const email = String((user && user.email) || '').toLowerCase();
  if (!user || !user.emailVerified) return { rejected: 'unverified', email };
  if (isOwnerEmail(email)) {
    return { owner: true, email, name: user.displayName || email, tabs: new Set(ADMIN_TAB_KEYS) };
  }
  try {
    const snap = await db.collection('admins').doc(email).get();
    if (!snap.exists) return { rejected: 'unknown', email };
    const d = snap.data();
    if (d.active !== true) return { rejected: 'disabled', email };
    const tabs = new Set((Array.isArray(d.tabs) ? d.tabs : []).filter(k => ADMIN_TAB_KEYS.includes(k)));
    if (!tabs.size) return { rejected: 'notabs', email };
    return { owner: false, email, name: d.name || email, tabs };
  } catch (err) {
    console.error('تعذّر قراءة صلاحيات الحساب:', err);
    return { rejected: err.code === 'permission-denied' ? 'rules' : 'network', email };
  }
}

function roleRejectMessage(role) {
  const who = role && role.email ? `الحساب ${role.email}` : 'هذا الحساب';
  switch (role && role.rejected) {
    case 'disabled':   return `${who} موقوف حالياً. تواصل مع مالك الموقع لإعادة تفعيله.`;
    case 'notabs':     return `${who} لم تُمنح له أي صلاحية بعد. تواصل مع مالك الموقع.`;
    case 'unverified': return `${who} غير مؤكَّد لدى Google.`;
    case 'network':    return 'تعذّر التحقق من الصلاحيات. تحقق من اتصالك وحاول مجدداً.';
    case 'rules':      return 'قواعد الحماية الجديدة لم تُنشر بعد في Firebase. يجب على المالك نشرها أولاً.';
    default:           return `${who} ليس مُضافاً كمدير. اطلب من مالك الموقع إضافته من تبويب «الحسابات».`;
  }
}

function showLoginError(msg) {
  const errBox = document.getElementById('login-error');
  errBox.textContent = msg;
  errBox.style.display = 'block';
}

async function handleLogin(evt) {
  evt.preventDefault();
  document.getElementById('login-error').style.display = 'none';

  const loginBtn = document.getElementById('login-btn');
  const loginTxt = document.getElementById('login-btn-text');
  loginBtn.disabled = true;
  loginTxt.textContent = 'جارٍ التحقق...';

  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await auth.signInWithPopup(provider);
    const role = await resolveRole(result.user);
    if (role.rejected) {
      await auth.signOut();
      showLoginError(roleRejectMessage(role));
      return;
    }
    currentRole = role;
    logAdminAction('login', 'تسجيل دخول للوحة المدير' + (role.owner ? '' : ` (حساب: ${role.name})`));
    showAdminPanel();
  } catch (err) {
    console.error('Admin login error:', err.code, err.message);
    showLoginError(describeAuthError(err));
  } finally {
    loginBtn.disabled = false;
    loginTxt.textContent = 'الدخول بحساب Google';
  }
}

function describeAuthError(err) {
  switch (err.code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'أُغلقت نافذة Google قبل إكمال الدخول. حاول مرة أخرى.';
    case 'auth/popup-blocked':
      return 'المتصفح منع نافذة Google المنبثقة. اسمح بالنوافذ المنبثقة لهذا الموقع ثم حاول مجدداً (أو افتح الصفحة في Chrome/Safari مباشرة وليس من داخل واتساب).';
    case 'auth/operation-not-supported-in-this-environment':
    case 'auth/web-storage-unsupported':
      return 'هذا المتصفح لا يدعم الدخول بحساب Google. افتح صفحة المدير في Chrome أو Safari مباشرة.';
    case 'auth/account-exists-with-different-credential':
      return 'يوجد حساب بنفس البريد بطريقة دخول أخرى. احذف الحساب القديم من Firebase Authentication ثم حاول مجدداً.';
    case 'auth/operation-not-allowed':
      return 'الدخول بحساب Google غير مُفعّل. فعّله من Firebase Console > Authentication > Sign-in method > Google.';
    case 'auth/invalid-api-key':
    case 'auth/api-key-not-valid':
    case 'auth/invalid-app-credential':
      return 'بيانات الاتصال في js/firebase-config.js غير صحيحة أو غير مكتملة. راجعها من إعدادات مشروع Firebase.';
    case 'auth/network-request-failed':
      return 'تعذر الاتصال بالإنترنت أو بخوادم Firebase. تحقق من اتصالك وحاول مجدداً.';
    case 'auth/too-many-requests':
      return 'محاولات كثيرة فاشلة، انتظر قليلاً ثم أعد المحاولة.';
    case 'auth/unauthorized-domain':
      return 'هذا النطاق (الموقع الذي تفتح منه الصفحة) غير مُصرَّح له. أضِفه من Firebase Console > Authentication > Settings > Authorized domains.';
    default:
      return `تعذر تسجيل الدخول (${err.code || err.message}). افتح أدوات المطوّر بالمتصفح (F12) وتبويب Console لمزيد من التفاصيل.`;
  }
}

function handleLogout() {
  // إعادة تحميل الصفحة بالكامل بعد الخروج: تمسح من الذاكرة كل ما حمّله الحساب السابق
  // (مثل أرقام الجوال الكاملة للمالك) حتى لا يراها من يدخل بعده على نفس الجهاز.
  auth.signOut().finally(() => location.reload());
}

function showAdminPanel() {
  if (adminPanelShown) return;           // الدخول وonAuthStateChanged قد يستدعيانها معاً
  adminPanelShown = true;
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('admin-panel').style.display = 'block';
  applyTabPermissions();
  if (canTab('requests')) listenToRequests();
  listenToPersonsAdmin();                 // الشجرة عامة؛ الأرقام الكاملة للمالك فقط (داخل الدالة)
  listenToBusinessesAdmin();              // العلامات عامة القراءة
  if (isOwner()) {
    checkBackupReminder();
    listenToAccounts();
  } else {
    watchOwnRole();
  }
}

// يُظهر للمستخدم التبويبات المسموحة فقط، ويفتح أول تبويب منها
function applyTabPermissions() {
  ADMIN_TAB_KEYS.forEach(key => {
    const btn = document.getElementById('tab-btn-' + key);
    if (btn) btn.hidden = !canTab(key);
  });
  const accBtn = document.getElementById('tab-btn-accounts');
  if (accBtn) accBtn.hidden = !isOwner();
  if (!isOwner()) {
    const accPanel = document.getElementById('tab-panel-accounts');
    if (accPanel) accPanel.remove();
    const backup = document.getElementById('backup-reminder');
    if (backup) backup.remove();
  }

  const who = document.getElementById('whoami');
  if (who && currentRole) {
    who.textContent = currentRole.owner
      ? `👑 المالك · ${currentRole.name}`
      : `${currentRole.name} · ${currentRole.tabs.size} من ${ADMIN_TAB_KEYS.length} تبويبات`;
    who.classList.toggle('is-owner', currentRole.owner);
    who.hidden = false;
  }

  const first = ADMIN_TAB_KEYS.find(canTab);
  if (first) switchTab(first);
}

// الحساب المُضاف يراقب مستنده: لو أوقفه المالك أو غيّر تبويباته أو حذفه،
// تُعاد تحميل الصفحة فوراً لتطبيق الصلاحيات الجديدة (والقواعد تمنعه على الخادم أصلاً).
function watchOwnRole() {
  if (!currentRole || currentRole.owner) return;
  const mine = [...currentRole.tabs].sort().join(',');
  db.collection('admins').doc(currentRole.email).onSnapshot(snap => {
    const d = snap.exists ? snap.data() : null;
    const tabs = d && Array.isArray(d.tabs) ? d.tabs.filter(k => ADMIN_TAB_KEYS.includes(k)).sort().join(',') : '';
    if (!d || d.active !== true || tabs !== mine) location.reload();
  }, () => location.reload());
}

// عند إعادة تحميل الصفحة وهناك جلسة مفتوحة مسبقاً
auth.onAuthStateChanged(async user => {
  if (!user || adminPanelShown) return;
  const role = await resolveRole(user);
  if (adminPanelShown) return;           // handleLogin سبقها
  if (role.rejected) {
    // جلسة قديمة لحساب ليس مديراً، أو أوقفه المالك: نُخرجه ونوضّح السبب
    await auth.signOut();
    showLoginError(roleRejectMessage(role));
    return;
  }
  currentRole = role;
  showAdminPanel();
});

// ---------------------------------------------------------------------
// التبويبات
// ---------------------------------------------------------------------
function switchTab(tabName) {
  if (!canTab(tabName)) return;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('tab-btn-' + tabName).classList.add('active');
  document.getElementById('tab-panel-' + tabName).classList.add('active');

  // إطار الشجرة يكون بلا مقاس وهو مخفي، لذا نوسّط المعرّف 1 بعد ظهوره
  if (tabName === 'tree') {
    setTimeout(() => { adminTreeCenteredOnce = false; centerAdminTreeOnRootSoon(); }, 80);
  }
  if (tabName === 'cards') renderIdCards();
  if (tabName === 'collect') renderCollectPreview();
  if (tabName === 'biz') { setupAdminBizCategoryCombo(); getAdminBizExtrasEditor(); renderAdminBizList(); }
  if (tabName === 'log') listenToAdminLog();
  if (tabName === 'reception' && window.Reception) window.Reception.onShow();
  if (tabName === 'attendance' && window.Attendance) window.Attendance.onShow();
  if (tabName === 'accounts') renderAccounts();
}

// ---------------------------------------------------------------------
// تبويب سجل النشاط
// ---------------------------------------------------------------------
let adminLogEntries = [];
let adminLogListening = false;
const LOG_ICONS = {
  login: '🔑', approve: '✅', reject: '❌', add: '➕', edit: '✏️', delete: '🗑️',
  'biz-add': '🏷️', 'biz-edit': '🏷️', 'biz-delete': '🗑️', renumber: '🔢', backup: '💾', migrate: '🔒', export: '📥', checkin: '🎫'
};
function listenToAdminLog() {
  if (adminLogListening) { renderAdminLog(); return; }
  adminLogListening = true;
  const box = document.getElementById('admin-log-list');
  box.innerHTML = '<div class="empty-state">جارٍ التحميل...</div>';
  db.collection('adminLog').orderBy('at', 'desc').limit(300).onSnapshot(snap => {
    adminLogEntries = [];
    snap.forEach(d => adminLogEntries.push({ id: d.id, ...d.data() }));
    renderAdminLog();
  }, err => {
    adminLogListening = false;
    console.error('adminLog error:', err);
    box.innerHTML = '<div class="empty-state">تعذّر تحميل السجل' +
      (err.code === 'permission-denied' ? ' — انشر قواعد الحماية الجديدة (firestore.rules) في Firebase ثم أعد تحميل الصفحة.' : ': ' + escapeHtml(err.message)) + '</div>';
  });
}
function formatLogTime(ts) {
  if (!ts || !ts.toDate) return 'الآن';
  return ts.toDate().toLocaleString('ar-SA-u-ca-gregory-nu-latn', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function renderAdminLog() {
  const box = document.getElementById('admin-log-list');
  if (!box) return;
  const q = normalizeArabic(document.getElementById('admin-log-filter')?.value || '');
  const rows = adminLogEntries.filter(e => !q || normalizeArabic((e.text || '') + ' ' + (e.by || '')).includes(q));
  if (!rows.length) {
    box.innerHTML = '<div class="empty-state">' + (adminLogEntries.length ? 'لا توجد نتائج مطابقة.' : 'لا توجد عمليات مسجّلة بعد.') + '</div>';
    return;
  }
  box.innerHTML = rows.map(e => `
    <div class="log-row">
      <span class="log-ico">${LOG_ICONS[e.action] || '•'}</span>
      <div class="log-main">
        <div class="log-text">${escapeHtml(e.text || '')}</div>
        <div class="log-meta"><span>${escapeHtml(formatLogTime(e.at))}</span><span dir="ltr">${escapeHtml(e.by || '')}</span></div>
      </div>
    </div>`).join('');
}

// ---------------------------------------------------------------------
// تذكير النسخة الاحتياطية (meta/backup يحفظ وقت آخر نسخة)
// ---------------------------------------------------------------------
const BACKUP_REMIND_DAYS = 30;
async function checkBackupReminder() {
  const bar = document.getElementById('backup-reminder');
  const txt = document.getElementById('backup-reminder-text');
  if (!bar || !txt) return;
  try {
    const snap = await db.collection('meta').doc('backup').get();
    const last = snap.exists && snap.data().lastAt && snap.data().lastAt.toDate ? snap.data().lastAt.toDate() : null;
    const days = last ? Math.floor((Date.now() - last.getTime()) / 86400000) : null;
    if (last && days < BACKUP_REMIND_DAYS) { bar.style.display = 'none'; return; }
    txt.textContent = last
      ? `⚠️ مرّ ${days} يوماً على آخر نسخة احتياطية (${last.toLocaleDateString('ar-SA-u-ca-gregory-nu-latn')}). يُنصح بأخذ نسخة كل شهر.`
      : '⚠️ لا توجد نسخة احتياطية مسجّلة بعد. يُنصح بأخذ نسخة الآن وحفظها في مكان آمن.';
    bar.style.display = 'flex';
  } catch (err) {
    console.warn('تعذّر فحص النسخة الاحتياطية:', err);
  }
}

// ---------------------------------------------------------------------
// جمع البيانات: تقسيم الشجرة إلى فروع + تصدير Excel
// ---------------------------------------------------------------------
function isNumericParent(pk) { return pk != null && /^\d+$/.test(String(pk)); }

// «رأس الفرع» = الابن المباشر للجذر الذي ينحدر منه هذا الشخص
function branchHeadOf(person) {
  const byId = personsByDisplayIdAdmin;
  let cur = person, guard = 0;
  while (guard++ < 500) {
    const pk = String(cur.parentKey || '');
    if (!pk || pk.startsWith('v') || !byId[pk]) return cur;   // cur جذر بذاته
    const parent = byId[pk];
    const ppk = String(parent.parentKey || '');
    if (!ppk || ppk.startsWith('v') || !byId[ppk]) return cur; // والد cur هو الجذر ⇒ cur رأس فرع
    cur = parent;
  }
  return cur;
}

// يجمع الأفراد في فروع حسب رأس كل فرع، مرتّبة
function computeBranches() {
  const groups = new Map();
  allPersonsAdmin.forEach(p => {
    const head = branchHeadOf(p);
    const key = String(head.displayId);
    if (!groups.has(key)) groups.set(key, { head, members: [] });
    groups.get(key).members.push(p);
  });
  const arr = Array.from(groups.values());
  arr.forEach(g => g.members.sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0)));
  arr.sort((a, b) => (Number(a.head.displayId) || 0) - (Number(b.head.displayId) || 0));
  return arr;
}

// =====================================================================
// اكتمال البيانات (أعلى تبويب «جمع البيانات»)
// من ينقصه ماذا، ومن نتصل به للوصول إليه، والأسماء المتشابهة / المكررة.
// قراءة فقط — لا يكتب شيئاً في قاعدة البيانات.
// =====================================================================
const DQ_TYPES = [
  { key: 'phone',  label: '📞 الجوال' },
  { key: 'mother', label: '👩 الأم' },
  { key: 'spouse', label: '💍 الزوج / الزوجة' },
  { key: 'photo',  label: '📷 الصورة' },
  { key: 'unverified', label: '🕓 لم يُتحقّق منه' }
];
const DQ_CORE = ['phone', 'mother', 'spouse'];      // تُحسب بها نسبة الاكتمال (الصورة اختيارية)
const dq = { view: 'missing', types: new Set(DQ_CORE), branch: '', q: '', limit: 60, wired: false };

// ما ينقص هذا الشخص (الجوال لا يُطلب من المتوفى، والصورة للذكور فقط كما في الموقع)
function dqMissingOf(p) {
  const out = [];
  if (p.status !== 'death' && !hasPhoneAdmin(p)) out.push('phone');
  if (isNumericParent(p.parentKey) && personsByDisplayIdAdmin[String(p.parentKey)]
      && p.motherId == null && !p.motherName) out.push('mother');
  if (isMarriedAdmin(p) && !personFamiliesAdmin(p).length
      && !(Array.isArray(p.spouseLinks) && p.spouseLinks.length)) out.push('spouse');
  if (p.gender !== 'female' && !safeImgSrc(p.photoURL)) out.push('photo');
  // «آخر تحقق» يُسجَّل عند الحفظ في الاستقبال — من لم يمرّ بالاستقبال بعد
  if (p.status !== 'death' && !p.verifiedAt) out.push('unverified');
  return out;
}

function dqChildrenMap() {
  const m = new Map();
  allPersonsAdmin.forEach(p => {
    const k = String(p.parentKey || '');
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(p);
  });
  return m;
}

// أقرب قريب لديه رقم جوال — للوصول إلى من لا رقم له
function dqContactFor(p, kidsMap) {
  const her = p.gender === 'female';
  const w = (m, f) => (her ? f : m);
  const byId = personsByDisplayIdAdmin;
  const f = isNumericParent(p.parentKey) ? byId[String(p.parentKey)] : null;
  const gf = f && isNumericParent(f.parentKey) ? byId[String(f.parentKey)] : null;
  const kidsOf = x => (x ? (kidsMap.get(String(x.displayId)) || []) : []);
  const cands = [];
  if (f) cands.push([w('أبوه', 'أبوها'), f]);
  kidsOf(f).filter(s => s.displayId !== p.displayId)
    .forEach(s => cands.push([s.gender === 'female' ? w('أخته', 'أختها') : w('أخوه', 'أخوها'), s]));
  kidsOf(p).forEach(c => cands.push([c.gender === 'female' ? w('ابنته', 'ابنتها') : w('ابنه', 'ابنها'), c]));
  if (gf) cands.push([w('جده', 'جدها'), gf]);
  kidsOf(gf).filter(u => f && u.displayId !== f.displayId && u.gender !== 'female')
    .forEach(u => cands.push([w('عمه', 'عمها'), u]));
  // أقرب اثنين لديهما رقم — بديل إن لم يرد الأول
  return cands.filter(([, x]) => x.status !== 'death' && hasPhoneAdmin(x)).slice(0, 2)
    .map(([rel, person]) => ({ rel, person }));
}

function dqPhoneHtml(x) {
  const shown = personPhoneForViewer(x);
  if (!shown) return '';
  if (!isOwner()) return `<span dir="ltr">${escapeHtml(shown)}</span>`;
  const wa = toWhatsAppNumberAdmin(x.phone);
  return `<span dir="ltr">${escapeHtml(shown)}</span>${wa
    ? ` <a class="dq-wa" href="https://wa.me/${wa}" target="_blank" rel="noopener" title="واتساب">واتساب</a>` : ''}`;
}

function dqName(p, depth) {
  return [p.firstName].concat(ancestorsOfAdmin(p, depth).map(a => a.firstName)).filter(Boolean).join(' ');
}

// المجموعات: «تكرار محتمل» = نفس الاسم تحت نفس الأب. «متشابهة» = نفس الاسم الثلاثي بآباء مختلفين.
function dqSimilarGroups() {
  const dupMap = new Map(), triMap = new Map();
  allPersonsAdmin.forEach(p => {
    if (!p.firstName) return;
    const first = normalizeArabic(p.firstName);
    if (isNumericParent(p.parentKey)) {
      const dk = String(p.parentKey) + '|' + first;
      if (!dupMap.has(dk)) dupMap.set(dk, []);
      dupMap.get(dk).push(p);
    }
    const anc = ancestorsOfAdmin(p, 2);
    if (anc.length < 2) return;
    const tk = [first, normalizeArabic(anc[0].firstName), normalizeArabic(anc[1].firstName), p.gender].join('|');
    if (!triMap.has(tk)) triMap.set(tk, []);
    triMap.get(tk).push(p);
  });
  const dups = [...dupMap.values()].filter(g => g.length > 1);
  const sims = [...triMap.values()].filter(g => g.length > 1 && new Set(g.map(x => String(x.parentKey))).size > 1);
  return { dups, sims };
}

function dqBranchOf(p) { const h = branchHeadOf(p); return h ? String(h.displayId) : ''; }

function renderDataQuality() {
  const panel = document.getElementById('tab-panel-collect');
  if (!panel || !panel.classList.contains('active')) return;     // لا نحسب والتبويب مخفي
  if (!dq.wired) wireDataQuality();
  const people = allPersonsAdmin;
  const kidsMap = dqChildrenMap();
  const branches = computeBranches();

  // ---- الملخّص (الأحياء فقط) ----
  const alive = people.filter(p => p.status !== 'death');
  const missMap = new Map(people.map(p => [p.displayId, dqMissingOf(p)]));
  const complete = alive.filter(p => !missMap.get(p.displayId).some(k => DQ_CORE.includes(k))).length;
  const pct = alive.length ? Math.round((complete / alive.length) * 100) : 0;
  const typeCount = k => people.filter(p => missMap.get(p.displayId).includes(k)).length;
  const verifiedN = alive.filter(p => p.verifiedAt).length;
  const vpct = alive.length ? Math.round((verifiedN / alive.length) * 100) : 0;
  document.getElementById('dq-summary').innerHTML = `
    <div class="dq-meter">
      <div class="dq-meter-top">
        <span class="dq-pct">${pct}%</span>
        <span class="dq-meter-label">من الأحياء بياناتهم الأساسية مكتملة<br><small>${complete} من ${alive.length} — الجوال، الأم، والزوج أو الزوجة</small></span>
      </div>
      <div class="dq-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <div class="dq-verified">
        <span>🕓 تحقّقنا من <b>${verifiedN}</b> من ${alive.length} في الاستقبال (${vpct}%)</span>
        <div class="dq-bar dq-bar-v" role="progressbar" aria-valuenow="${vpct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${vpct}%"></span></div>
      </div>
    </div>`;

  // ---- أزرار أنواع النقص ----
  document.getElementById('dq-types').innerHTML = DQ_TYPES.map(t => `
    <button type="button" class="dq-type ${dq.types.has(t.key) ? 'on' : ''}" data-dqtype="${t.key}" aria-pressed="${dq.types.has(t.key)}">
      ${t.label} <i>${typeCount(t.key)}</i></button>`).join('');

  // ---- الفروع ----
  const sel = document.getElementById('dq-branch');
  const branchMissing = b => b.members.filter(p => missMap.get(p.displayId).some(k => dq.types.has(k))).length;
  sel.innerHTML = `<option value="">كل الفروع</option>` + branches.map(b =>
    `<option value="${b.head.displayId}" ${dq.branch === String(b.head.displayId) ? 'selected' : ''}>فرع ${escapeHtml(b.head.firstName)} (#${b.head.displayId}) — ${branchMissing(b)} ناقص</option>`).join('');

  // ---- التصفية ----
  const q = normalizeArabic(dq.q.trim());
  const tokens = q ? q.split(' ').filter(Boolean).slice(0, 4) : [];
  const matchQ = p => !tokens.length || (/^\d+$/.test(tokens[0]) ? String(p.displayId) === tokens[0] : matchNameTokensAdmin(p, tokens));
  const inBranch = p => !dq.branch || dqBranchOf(p) === dq.branch;

  const missingList = people
    .filter(p => missMap.get(p.displayId).some(k => dq.types.has(k)) && inBranch(p) && matchQ(p))
    .sort((a, b) => missMap.get(b.displayId).length - missMap.get(a.displayId).length || a.displayId - b.displayId);
  document.getElementById('dq-miss-count').textContent = missingList.length;

  const groups = dqSimilarGroups();
  const groupOk = g => g.some(p => inBranch(p) && matchQ(p));
  const dups = groups.dups.filter(groupOk), sims = groups.sims.filter(groupOk);
  document.getElementById('dq-sim-count').textContent = dups.length + sims.length;

  document.querySelectorAll('[data-dqview]').forEach(b => b.classList.toggle('active', b.dataset.dqview === dq.view));
  document.getElementById('dq-types').hidden = dq.view !== 'missing';

  const box = document.getElementById('dq-list');
  if (dq.view === 'missing') box.innerHTML = dqMissingHtml(missingList, missMap, kidsMap);
  else box.innerHTML = dqSimilarHtml(dups, sims);
}

function dqFixButton(p) {
  if (canTab('reception')) return `<button type="button" class="btn btn-primary btn-sm" data-dqfix="${p.displayId}">إكمال في الاستقبال</button>`;
  if (canTab('persons') || canTab('tree')) return `<button type="button" class="btn btn-secondary btn-sm" data-dqedit="${p.displayId}">تعديل</button>`;
  return '';
}

function dqMissingHtml(list, missMap, kidsMap) {
  if (!dq.types.size) return '<div class="dq-empty">اختر نوعاً واحداً على الأقل مما ينقص.</div>';
  if (!list.length) return '<div class="dq-empty">✓ لا أحد ينقصه شيء مما اخترت.</div>';
  const label = Object.fromEntries(DQ_TYPES.map(t => [t.key, t.label]));
  const rows = list.slice(0, dq.limit).map(p => {
    const miss = missMap.get(p.displayId);
    const needContact = miss.includes('phone');
    const cs = needContact ? dqContactFor(p, kidsMap) : [];
    return `
      <div class="dq-row">
        <div class="dq-who">
          <div class="dq-name">${escapeHtml(dqName(p, 3))} <span class="dq-id">${p.displayId}</span>${p.status === 'death' ? ' <span class="dq-dead">متوفى</span>' : ''}</div>
          <div class="dq-miss">${miss.filter(k => DQ_CORE.includes(k) || dq.types.has(k)).map(k => `<span class="dq-tag ${DQ_CORE.includes(k) ? '' : 'soft'}">${label[k]}</span>`).join('')}</div>
          ${needContact ? `<div class="dq-contact">${cs.length
            ? 'للتواصل: ' + cs.map(c => `${escapeHtml(c.rel)} <b>${escapeHtml(dqName(c.person, 1))}</b> ${dqPhoneHtml(c.person)}`).join('<span class="dq-sep"> · أو </span>')
            : '<span class="dq-nocontact">لا يوجد قريب مسجّل برقم جوال</span>'}</div>`
            : (hasPhoneAdmin(p) ? `<div class="dq-contact">جواله: ${dqPhoneHtml(p)}</div>` : '')}
        </div>
        <div class="dq-act">${dqFixButton(p)}</div>
      </div>`;
  }).join('');
  const more = list.length > dq.limit
    ? `<button type="button" class="btn btn-secondary dq-more" data-dqmore="1">عرض المزيد (${list.length - dq.limit} متبقٍ)</button>` : '';
  return rows + more;
}

function dqSimilarHtml(dups, sims) {
  if (!dups.length && !sims.length) return '<div class="dq-empty">✓ لا توجد أسماء متشابهة أو مكررة.</div>';
  const member = p => {
    const motherTxt = p.motherId != null
      ? ((personsByDisplayIdAdmin[String(p.motherId)] || {}).firstName || p.motherName || '')
      : (p.motherName || '');
    const facts = [
      motherTxt ? 'الأم: ' + motherTxt : '',
      personPhoneForViewer(p) ? '📞 ' + personPhoneForViewer(p) : '',
      p.status === 'death' ? 'متوفى' : '',
      'فرع ' + (branchHeadOf(p) || {}).firstName
    ].filter(Boolean);
    return `
      <div class="dq-mem">
        <div><b>${escapeHtml(dqName(p, 4))}</b> <span class="dq-id">${p.displayId}</span></div>
        <div class="dq-facts">${facts.map(escapeHtml).join(' · ')}</div>
        <div class="dq-act">${dqFixButton(p)}</div>
      </div>`;
  };
  const card = (g, dup) => `
    <div class="dq-group ${dup ? 'is-dup' : ''}">
      <div class="dq-group-head">${dup
        ? `⚠️ تكرار محتمل: «${escapeHtml(g[0].firstName)}» مسجّل ${g.length} مرات تحت نفس الأب`
        : `«${escapeHtml(dqName(g[0], 2))}» — ${g.length} أشخاص مختلفون بنفس الاسم الثلاثي`}</div>
      <p class="dq-group-hint">${dup
        ? 'غالباً أُضيف نفس الشخص مرتين. تأكّد ثم احذف الزائد من «كل الأشخاص».'
        : 'للتمييز بينهم انظر الاسم الرابع والخامس، والأم، والفرع. اسأل الشخص عن جده الثاني.'}</p>
      ${g.map(member).join('')}
    </div>`;
  return dups.map(g => card(g, true)).join('') + sims.map(g => card(g, false)).join('');
}

function wireDataQuality() {
  dq.wired = true;
  const panel = document.getElementById('tab-panel-collect');
  panel.addEventListener('click', e => {
    const v = e.target.closest('[data-dqview]');
    if (v) { dq.view = v.dataset.dqview; dq.limit = 60; return renderDataQuality(); }
    const t = e.target.closest('[data-dqtype]');
    if (t) { const k = t.dataset.dqtype; dq.types.has(k) ? dq.types.delete(k) : dq.types.add(k); dq.limit = 60; return renderDataQuality(); }
    if (e.target.closest('[data-dqmore]')) { dq.limit += 60; return renderDataQuality(); }
    const fix = e.target.closest('[data-dqfix]');
    if (fix) {
      switchTab('reception');
      if (window.Reception && window.Reception.open) window.Reception.open(fix.dataset.dqfix);
      return;
    }
    const ed = e.target.closest('[data-dqedit]');
    if (ed) { const p = personsByDisplayIdAdmin[ed.dataset.dqedit]; if (p) openAdminEditModal(p); }
  });
  document.getElementById('dq-branch').addEventListener('change', e => { dq.branch = e.target.value; dq.limit = 60; renderDataQuality(); });
  let tmr;
  document.getElementById('dq-q').addEventListener('input', e => {
    clearTimeout(tmr);
    tmr = setTimeout(() => { dq.q = e.target.value; dq.limit = 60; renderDataQuality(); }, 200);
  });
}

// معاينة الفروع في التبويب
function renderCollectPreview() {
  renderDataQuality();
  const box = document.getElementById('collect-branches-preview');
  if (!box) return;
  if (!allPersonsAdmin.length) { box.innerHTML = '<div class="empty-state">لا توجد بيانات بعد.</div>'; return; }
  const branches = computeBranches();
  box.innerHTML = `<div class="collect-title">الفروع (${branches.length}) — كل فرع ورقة منفصلة في الملف:</div>` +
    branches.map(b => `<div class="collect-branch-row"><b>فرع ${escapeHtml(b.head.firstName)} (#${b.head.displayId})</b><span>${b.members.length} فرد</span></div>`).join('');
}

const COLLECT_COLS = ['الرقم التعريفي', 'الاسم الأول', 'اسم الأب', 'اسم الجد', 'الجنس', 'رقم التواصل', 'الحالة', 'الحالة الاجتماعية', 'اسم عائلة الزوجة', 'معرّف الأب (للربط)'];

function collectPersonRow(p) {
  const anc = ancestorsOfAdmin(p, 2);
  const father = anc[0], grandfather = anc[1];
  const wives = personFamiliesAdmin(p).concat((Array.isArray(p.spouseLinks) ? p.spouseLinks : []).map(s => s.name)).filter(Boolean);
  return {
    'الرقم التعريفي': p.displayId,
    'الاسم الأول': p.firstName || '',
    'اسم الأب': father ? father.firstName : '',
    'اسم الجد': grandfather ? grandfather.firstName : '',
    'الجنس': p.gender === 'female' ? 'أنثى' : 'ذكر',
    'رقم التواصل': p.phone || '',
    'الحالة': p.status === 'death' ? 'متوفى' : 'على قيد الحياة',
    'الحالة الاجتماعية': p.maritalStatus === 'married'
      ? (p.gender === 'female' ? 'متزوجة' : 'متزوج')
      : (p.gender === 'female' ? 'غير متزوجة' : 'غير متزوج'),
    'اسم عائلة الزوجة': wives.join('، '),
    'معرّف الأب (للربط)': isNumericParent(p.parentKey) ? Number(p.parentKey) : ''
  };
}

function sheetSafeName(name, used) {
  let n = String(name).replace(/[\\\/\?\*\[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28);
  if (!n) n = 'فرع';
  let base = n, i = 1;
  while (used.has(n)) { n = (base.slice(0, 24) + ' ' + (++i)); }
  used.add(n);
  return n;
}

async function downloadCollectionXlsx(btnEl) {
  if (!allPersonsAdmin.length) { alert('لا توجد بيانات لتصديرها.'); return; }
  const original = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'جارٍ التجهيز...'; }
  try {
    await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const XLSX = window.XLSX;
    const branches = computeBranches();

    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };   // عرض من اليمين لليسار

    // ورقة التعليمات
    const instr = [
      ['تعليمات جمع البيانات — عائلة الماجد'],
      [''],
      ['• كل ورقة في هذا الملف تمثّل «فرعاً» من العائلة. وزّع كل ورقة على الشخص المسؤول عن ذلك الفرع.'],
      ['• الهدف: التأكّد من البيانات الحالية وتعبئة الناقص (مثل رقم التواصل والحالة الاجتماعية).'],
      ['• لا تُغيّر عمودَي «الرقم التعريفي» و«معرّف الأب (للربط)» — يُستخدمان لربط الأشخاص في الموقع.'],
      ['• عبّئ الأعمدة الفارغة وصحّح أي خطأ في الأسماء أو الحالة.'],
      ['• الجنس: ذكر / أنثى. الحالة: على قيد الحياة / متوفى. الحالة الاجتماعية: متزوج / غير متزوج.'],
      ['• بعد التعبئة أعِد الملف للمدير لإدخال/تحديث البيانات في الموقع.'],
      [''],
      ['راجع ورقة «ملخّص الفروع» لتوزيع المسؤوليات.']
    ];
    const instrWs = XLSX.utils.aoa_to_sheet(instr);
    instrWs['!cols'] = [{ wch: 90 }];
    XLSX.utils.book_append_sheet(wb, instrWs, 'تعليمات');

    // ورقة ملخّص الفروع
    const sumData = [['الفرع', 'عدد الأفراد', 'المسؤول (اكتب الاسم)']]
      .concat(branches.map(b => [`فرع ${b.head.firstName} (#${b.head.displayId})`, b.members.length, '']));
    const sumWs = XLSX.utils.aoa_to_sheet(sumData);
    sumWs['!cols'] = [{ wch: 30 }, { wch: 12 }, { wch: 26 }];
    XLSX.utils.book_append_sheet(wb, sumWs, 'ملخّص الفروع');

    // ورقة لكل فرع
    const used = new Set(['تعليمات', 'ملخّص الفروع']);
    const widths = [{ wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 7 }, { wch: 15 }, { wch: 14 }, { wch: 16 }, { wch: 20 }, { wch: 14 }];
    branches.forEach(b => {
      const rows = b.members.map(collectPersonRow);
      const ws = XLSX.utils.json_to_sheet(rows, { header: COLLECT_COLS });
      ws['!cols'] = widths;
      ws['!views'] = [{ RTL: true }];
      XLSX.utils.book_append_sheet(wb, ws, sheetSafeName(`فرع ${b.head.firstName} ${b.head.displayId}`, used));
    });

    XLSX.writeFile(wb, 'بيانات_عائلة_الماجد.xlsx');
  } catch (err) {
    console.error(err);
    alert('حدث خطأ أثناء إنشاء ملف Excel: ' + err.message);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = original; }
  }
}

// الاسم الثلاثي + «الماجد» للبطاقة التعريفية
function idCardName(person) {
  const names = [person.firstName]
    .concat(ancestorsOfAdmin(person, 2).map(a => a.firstName))
    .filter(Boolean);
  return names.join(' ') + ' الماجد';
}

// فلاتر البطاقات: الحالة (all | alive | death) والجنس (all | male | female)
let idCardsGenderFilter = 'all';
let idCardsStatusFilter = 'alive';
let idCardsPhotoMode = 'off';   // off: كل البطاقات بالتصميم الحالي | on: صورة للذكور الذين لديهم صورة
// هل تظهر صورة هذا الشخص على بطاقته؟ (الذكور فقط، ولديهم صورة صالحة)
function idCardPhotoOf(p) {
  if (idCardsPhotoMode !== 'on' || p.gender !== 'male') return '';
  return safeImgSrc(p.photoURL);
}

function renderIdCards() {
  const box = document.getElementById('id-cards-print');
  if (!box) return;
  const all = allPersonsAdmin;
  const byStatus = all.filter(p => idCardsStatusFilter === 'all' || p.status === idCardsStatusFilter);
  const byGender = all.filter(p => idCardsGenderFilter === 'all' || p.gender === idCardsGenderFilter);
  // أعداد الأزرار: كل فلتر يُحسب مع الفلتر الآخر المختار
  const setN = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = n; };
  setN('cs-all', byGender.length);
  setN('cs-alive', byGender.filter(p => p.status === 'alive').length);
  setN('cs-death', byGender.filter(p => p.status === 'death').length);
  setN('cg-all', byStatus.length);
  setN('cg-male', byStatus.filter(p => p.gender === 'male').length);
  setN('cg-female', byStatus.filter(p => p.gender === 'female').length);

  const list = byStatus
    .filter(p => idCardsGenderFilter === 'all' || p.gender === idCardsGenderFilter)
    .sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0));
  setN('id-cards-count', list.length);
  setN('cp-on', list.filter(p => p.gender === 'male' && safeImgSrc(p.photoURL)).length);
  setN('id-cards-pages', Math.ceil(list.length / 9));
  if (!list.length) {
    box.innerHTML = '<div class="empty-state">لا يوجد أفراد مطابقون لعرض بطاقاتهم.</div>';
    return;
  }
  const cards = list.map(p => {
    const name = idCardName(p);
    const dead = p.status === 'death';
    const photo = idCardPhotoOf(p);
    return `
    <div class="id-card${dead ? ' dead' : ''}${photo ? ' with-photo' : ''}">
      <div class="idc-top"></div>
      <img class="idc-logo" src="logo-header.webp?v=1" alt="">
      ${photo ? `<img class="idc-photo" src="${photo}" alt="">` : '<div class="idc-family">عائلة الماجد</div>'}
      <div class="idc-name"><span>${escapeHtml(name)}</span>${dead ? `<small>${p.gender === 'female' ? 'رحمها الله' : 'رحمه الله'}</small>` : ''}</div>
      <div class="idc-id">الرقم التعريفي<b>${Number(p.displayId)}</b></div>
      <div class="idc-bottom"></div>
    </div>`;
  });
  // كل 9 بطاقات في «صفحة» مستقلة حتى ينقسم الطبع على صفحات A4 بشكل نظيف
  const pages = [];
  for (let i = 0; i < cards.length; i += 9) pages.push('<div class="idc-page">' + cards.slice(i, i + 9).join('') + '</div>');
  box.innerHTML = pages.join('');
}

// ---------------------------------------------------------------------
// تبويب: الطلبات المعلقة
// ---------------------------------------------------------------------
function listenToRequests() {
  // ملاحظة: تم تعمّد عدم استخدام orderBy هنا مع where لتفادي الحاجة لإنشاء
  // فهرس مركّب (composite index) في Firestore. الترتيب يتم يدوياً في المتصفح بدلاً من ذلك.
  db.collection('requests').where('requestStatus', '==', 'pending')
    .onSnapshot(snapshot => {
      pendingRequests = [];
      snapshot.forEach(doc => pendingRequests.push({ id: doc.id, ...doc.data() }));
      pendingRequests.sort((a, b) => {
        const ta = a.createdAt ? a.createdAt.toMillis() : 0;
        const tb = b.createdAt ? b.createdAt.toMillis() : 0;
        return ta - tb;
      });
      renderRequests();
    }, err => {
      console.error('listenToRequests error:', err.code, err.message);
    });
}

const RELATION_LABELS_AR = { son: 'ابن', daughter: 'ابنة', brother: 'أخ', sister: 'أخت' };
const STATUS_LABELS_AR = { alive: 'على قيد الحياة', death: 'متوفى' };
const GENDER_LABELS_AR = { male: 'ذكر', female: 'أنثى' };

// وصف الحالة الاجتماعية بصيغة تناسب جنس الشخص
function maritalLabel(maritalStatus, gender, families) {
  const female = gender === 'female';
  const list = Array.isArray(families) ? families.filter(Boolean) : (families ? [families] : []);
  if (maritalStatus === 'married') {
    const who = female ? 'عائلة الزوج' : (list.length > 1 ? 'عوائل الزوجات' : 'عائلة الزوجة');
    return (female ? 'متزوجة' : 'متزوج') + (list.length ? ` — ${who}: ${list.join('، ')}` : '');
  }
  return female ? 'غير متزوجة' : 'غير متزوج';
}

// اسم الأم للعرض (من العائلة: معرّف واسم؛ من خارجها: نص؛ أو لا يوجد)
function motherDisplay(motherId, motherName) {
  if (motherId) {
    const p = allPersonsAdmin.find(x => x.displayId === Number(motherId)) || {};
    return '(' + motherId + ') ' + (p.firstName || '');
  }
  return motherName || 'لا يوجد';
}

// تفصيل التغييرات في طلب التحديث: قبل ← بعد (يعرض المتغيّر فقط)
function renderUpdateDiff(r) {
  const person = allPersonsAdmin.find(p => p.displayId === r.targetPersonId) || {};
  const g = person.gender;
  const lines = [];
  const row = (label, before, after) =>
    `<div class="req-meta">• <b>${label}:</b> <span class="diff-old">${escapeHtml(before)}</span> ← <span class="diff-new">${escapeHtml(after)}</span></div>`;

  // رقم التواصل (يُرسَل فقط إن طُلب تغييره)
  // المالك يقارن الرقم كاملاً؛ الحساب المُضاف لا يعرف الرقم المسجَّل فيقارن آخر 4 أرقام
  const phoneDiffers = isOwner()
    ? String(person.phone || '') !== String(r.phone || '')
    : String(person.phoneLast4 || '') !== phoneLast4Of(r.phone);
  if (typeof r.phone === 'string' && phoneDiffers) {
    lines.push(row('رقم التواصل', personPhoneForViewer(person) || 'لا يوجد', phoneForViewer(r.phone) || 'حُذف'));
  }
  // تاريخ الميلاد (يُطبَّق فقط إن أُرسلت قيمة جديدة) — يُعرض بالهجري والميلادي

  // الحالة
  if (r.status && r.status !== person.status) {
    lines.push(row('الحالة', STATUS_LABELS_AR[person.status] || person.status || '—', STATUS_LABELS_AR[r.status] || r.status));
  }
  // الحالة الاجتماعية + الأزواج
  const beforeM = maritalLabel(person.maritalStatus, g, person.spouseFamilies) + spouseLinksLabel(g, person.spouseLinks);
  const afterM = maritalLabel(r.maritalStatus, g, r.spouseFamilies || r.spouseFamily) + spouseLinksLabel(g, r.spouseLinks);
  if (beforeM !== afterM) lines.push(row('الحالة الاجتماعية', beforeM, afterM));
  // الأم
  const beforeMo = motherDisplay(person.motherId, person.motherName);
  const afterMo = motherDisplay(r.motherId, r.motherName);
  if (('motherId' in r || 'motherName' in r) && beforeMo !== afterMo) lines.push(row('الأم', beforeMo, afterMo));
  // الصورة
  if (r.photoURL) lines.push(`<div class="req-meta">• <b>الصورة:</b> <span class="diff-new">تم رفع صورة جديدة</span></div>`);

  if (!lines.length) lines.push('<div class="req-meta">لا تغييرات فعلية على البيانات (الطلب مطابق للحالي).</div>');
  return lines.join('');
}

// وصف الأزواج المرتبطين من داخل الشجرة
function spouseLinksLabel(gender, links) {
  const list = Array.isArray(links) ? links.filter(l => l && l.id != null) : [];
  if (!list.length) return '';
  const who = gender === 'female' ? 'الزوج من العائلة' : 'الزوجة من العائلة';
  return ` — ${who}: ${list.map(l => `(${l.id}) ${l.name || ''}`.trim()).join('، ')}`;
}

function renderRequests() {
  const list = document.getElementById('requests-list');
  document.getElementById('requests-count').textContent = pendingRequests.length;

  if (pendingRequests.length === 0) {
    list.innerHTML = '<div class="empty-state">لا توجد طلبات معلقة حالياً</div>';
    return;
  }

  list.innerHTML = '';
  pendingRequests.forEach(r => {
    const row = document.createElement('div');
    row.className = 'request-card';

    if (r.requestType === 'update') {
      row.innerHTML = `
        <img class="req-photo" src="${safeImgSrc(r.photoURL)}" onerror="this.style.visibility='hidden'">
        <div class="req-info">
          <div class="req-name">✏️ طلب تحديث بيانات: <b>${escapeHtml(r.targetPersonName || '')}</b> (#${escapeHtml(String(r.targetPersonId))})</div>
          <div class="req-diff-title">تفاصيل التغييرات المطلوبة (قبل ← بعد):</div>
          ${renderUpdateDiff(r)}
        </div>
        <div class="req-actions">
          <button class="btn btn-primary btn-sm" data-approve-update="${r.id}">قبول</button>
          <button class="btn btn-danger btn-sm" data-reject="${r.id}">رفض</button>
        </div>
      `;
    } else if (r.requestType === 'addBatch') {
      const members = r.members || [];
      const membersHtml = members.map(m =>
        `<div class="req-meta">• ${escapeHtml(m.firstName)}${dupBadgeAdmin(m.parentKey, m.firstName)} — ${escapeHtml(RELATION_LABELS_AR[m.relationType] || m.relationType)} (${GENDER_LABELS_AR[m.gender] || ''})${m.phone ? ' — ' + escapeHtml(phoneForViewer(m.phone)) : ''} —${escapeHtml(maritalLabel(m.maritalStatus, m.gender, m.spouseFamilies || m.spouseFamily) + spouseLinksLabel(m.gender, m.spouseLinks))}${(m.motherId || m.motherName) ? ' — الأم: ' + escapeHtml(m.motherId ? ('(' + m.motherId + ') ' + ((allPersonsAdmin.find(p => p.displayId === Number(m.motherId)) || {}).firstName || '')) : m.motherName) : ''}</div>`
        + (Array.isArray(m.businesses) ? m.businesses.map(b => `<div class="req-meta req-biz-line"><img src="${safeImgSrc(b.logoURL)}" alt="" onerror="this.style.visibility='hidden'">🏷️ علامة تجارية لـ ${escapeHtml(m.firstName)}: <b>${escapeHtml(b.bizName || '')}</b> — ${escapeHtml(b.category || '')}${b.bizPhone ? ' — 📞 ' + escapeHtml(b.bizPhone) : ''}${(window.BizExtras && BizExtras.summary(b.extras)) ? ' — ' + escapeHtml(BizExtras.summary(b.extras)) : ''}</div>`).join('') : '')
      ).join('');
      row.innerHTML = `
        <div class="req-info">
          <div class="req-name">➕ طلب إضافة ${members.length} فرد لـ <b>${escapeHtml(r.targetPersonName || '')}</b> (#${escapeHtml(String(r.targetPersonId))})</div>
          ${membersHtml}
        </div>
        <div class="req-actions">
          <button class="btn btn-primary btn-sm" data-approve-batch="${r.id}">قبول الكل</button>
          <button class="btn btn-danger btn-sm" data-reject="${r.id}">رفض</button>
        </div>
      `;
    } else if (r.requestType === 'business') {
      const owner = (r.ownerId != null && personsByDisplayIdAdmin[String(r.ownerId)])
        ? (personsByDisplayIdAdmin[String(r.ownerId)].firstName + ' (#' + r.ownerId + ')')
        : (r.ownerRef || '—');
      row.innerHTML = `
        <img class="req-photo" src="${safeImgSrc(r.logoURL)}" style="border-radius:10px;" onerror="this.style.visibility='hidden'">
        <div class="req-info">
          <div class="req-name">🏷️ علامة تجارية جديدة: <b>${escapeHtml(r.bizName || '')}</b></div>
          <div class="req-meta">المجال: ${escapeHtml(r.category || '—')}</div>
          <div class="req-meta">المالك: ${escapeHtml(owner)}</div>
          <div class="req-meta">رقم التواصل: ${r.bizPhone ? escapeHtml(r.bizPhone) : (r.bizPhoneFromOwner ? 'رقم المالك المسجّل (يُنسخ عند القبول)' : '—')}</div>
          ${(window.BizExtras && BizExtras.sanitize(r.extras).length) ? `<div class="req-biz-extras">${BizExtras.renderRows(r.extras)}</div>` : ''}
        </div>
        <div class="req-actions">
          <button class="btn btn-primary btn-sm" data-approve-business="${r.id}">قبول</button>
          <button class="btn btn-danger btn-sm" data-reject="${r.id}">رفض</button>
        </div>
      `;
    } else {
      row.innerHTML = `
        <img class="req-photo" src="${safeImgSrc(r.photoURL)}" onerror="this.style.visibility='hidden'">
        <div class="req-info">
          <div class="req-name">${escapeHtml(r.firstName)} <span class="req-gender">(${GENDER_LABELS_AR[r.gender] || ''})</span>${dupBadgeAdmin(r.parentKey, r.firstName)}</div>
          <div class="req-meta">${escapeHtml(RELATION_LABELS_AR[r.relationType] || r.relationType)} لِـ <b>${escapeHtml(r.targetPersonName || '')}</b> (#${escapeHtml(String(r.targetPersonId))})</div>
          <div class="req-meta">الهاتف: ${escapeHtml(phoneForViewer(r.phone) || '—')} | الحالة: ${STATUS_LABELS_AR[r.status] || r.status}</div>
        </div>
        <div class="req-actions">
          <button class="btn btn-primary btn-sm" data-approve="${r.id}">قبول</button>
          <button class="btn btn-danger btn-sm" data-reject="${r.id}">رفض</button>
        </div>
      `;
    }
    list.appendChild(row);
  });

  list.querySelectorAll('[data-approve]').forEach(btn => {
    btn.addEventListener('click', () => approveRequest(btn.dataset.approve, btn));
  });
  list.querySelectorAll('[data-approve-business]').forEach(btn => {
    btn.addEventListener('click', () => approveBusinessRequest(btn.dataset.approveBusiness, btn));
  });
  list.querySelectorAll('[data-approve-update]').forEach(btn => {
    btn.addEventListener('click', () => approveUpdateRequest(btn.dataset.approveUpdate, btn));
  });
  list.querySelectorAll('[data-approve-batch]').forEach(btn => {
    btn.addEventListener('click', () => approveBatchRequest(btn.dataset.approveBatch, btn));
  });
  list.querySelectorAll('[data-reject]').forEach(btn => {
    btn.addEventListener('click', () => rejectRequest(btn.dataset.reject, btn));
  });
}

async function approveRequest(requestId, btnEl) {
  btnEl.disabled = true;
  const reqForLog = pendingRequests.find(x => x.id === requestId);
  try {
    const reqRef = db.collection('requests').doc(requestId);
    const counterRef = db.collection('meta').doc('counter');

    await db.runTransaction(async (tx) => {
      const reqSnap = await tx.get(reqRef);
      if (!reqSnap.exists) throw new Error('الطلب لم يعد موجوداً');
      const reqData = reqSnap.data();
      if (reqData.requestStatus !== 'pending') throw new Error('تمت معالجة هذا الطلب مسبقاً');

      const counterSnap = await tx.get(counterRef);
      const lastId = counterSnap.exists ? (counterSnap.data().lastId || 0) : 0;
      const newId = lastId + 1;

      const personRef = db.collection('persons').doc();
      setPrivatePhone(tx, personRef.id, reqData.phone || '');
      tx.set(personRef, {
        displayId: newId,
        firstName: reqData.firstName,
        gender: reqData.gender,
        photoURL: safeImgSrc(reqData.photoURL),
        phoneLast4: phoneLast4Of(reqData.phone),
        status: reqData.status,
        maritalStatus: reqData.maritalStatus || 'single',
        spouseFamilies: reqData.spouseFamilies || (reqData.spouseFamily ? [reqData.spouseFamily] : []),
        parentKey: reqData.parentKey,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      tx.set(counterRef, { lastId: newId }, { merge: true });
      tx.update(reqRef, { requestStatus: 'approved', approvedAt: firebase.firestore.FieldValue.serverTimestamp() });
    });
    logAdminAction('approve', 'قبول ' + describeRequestForLog(reqForLog));
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btnEl.disabled = false;
  }
}

/**
 * قبول طلب إضافة جماعي (addBatch): ينشئ كل الأفراد الموجودين في القائمة دفعة واحدة
 */
async function approveBatchRequest(requestId, btnEl) {
  btnEl.disabled = true;
  const reqForLog = pendingRequests.find(x => x.id === requestId);
  try {
    const reqRef = db.collection('requests').doc(requestId);
    const counterRef = db.collection('meta').doc('counter');
    const batchReciprocal = [];
    let batchBiz = [];

    await db.runTransaction(async (tx) => {
      batchBiz = [];
      const reqSnap = await tx.get(reqRef);
      if (!reqSnap.exists) throw new Error('الطلب لم يعد موجوداً');
      const reqData = reqSnap.data();
      if (reqData.requestStatus !== 'pending') throw new Error('تمت معالجة هذا الطلب مسبقاً');

      const counterSnap = await tx.get(counterRef);
      let lastId = counterSnap.exists ? (counterSnap.data().lastId || 0) : 0;

      const members = reqData.members || [];
      members.forEach(m => {
        lastId += 1;
        const married = (m.maritalStatus || 'single') === 'married';
        const personRef = db.collection('persons').doc();
        setPrivatePhone(tx, personRef.id, m.phone || '');
        tx.set(personRef, {
          displayId: lastId,
          firstName: m.firstName,
          gender: m.gender,
          photoURL: safeImgSrc(m.photoURL),
          phoneLast4: phoneLast4Of(m.phone),
          status: 'alive',
          maritalStatus: m.maritalStatus || 'single',
          spouseFamilies: married ? (m.spouseFamilies || (m.spouseFamily ? [m.spouseFamily] : [])) : [],
          spouseLinks: married ? (m.spouseLinks || []) : [],
          motherId: (typeof m.motherId === 'number') ? m.motherId : null,
          motherName: (typeof m.motherName === 'string') ? m.motherName : '',
          parentKey: m.parentKey,
          createdAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        // العلامات التجارية المرفقة مع الفرد: تُنشأ برقمه الجديد بعد نجاح المعاملة
        if (Array.isArray(m.businesses) && m.businesses.length) {
          const fa = personsByDisplayIdAdmin[String(m.parentKey)];
          batchBiz.push({ ownerId: lastId, ownerRef: [m.firstName, fa && fa.firstName].filter(Boolean).join(' '), list: m.businesses });
        }
        // نجمع الروابط لتطبيق الربط التبادلي بعد نجاح المعاملة
        if (married && Array.isArray(m.spouseLinks) && m.spouseLinks.length) {
          batchReciprocal.push({ memberId: lastId, memberName: m.firstName, links: m.spouseLinks });
        }
      });

      tx.set(counterRef, { lastId }, { merge: true });
      tx.update(reqRef, { requestStatus: 'approved', approvedAt: firebase.firestore.FieldValue.serverTimestamp() });
    });

    // ربط تبادلي (خارج المعاملة): إضافة كل فرد جديد كزوج لدى زوجاته المرتبطة من العائلة
    for (const rec of batchReciprocal) {
      for (const link of rec.links) {
        try {
          const q = await db.collection('persons').where('displayId', '==', Number(link.id)).limit(1).get();
          if (q.empty) continue;
          const ref = q.docs[0].ref;
          const existing = Array.isArray(q.docs[0].data().spouseLinks) ? q.docs[0].data().spouseLinks : [];
          if (!existing.some(s => Number(s.id) === Number(rec.memberId))) {
            existing.push({ id: Number(rec.memberId), name: rec.memberName || '' });
            await ref.update({ maritalStatus: 'married', spouseLinks: existing });
          }
        } catch (e) { console.error('تعذّر الربط التبادلي (دفعة) مع', link, e); }
      }
    }
    let bizFailed = 0;
    for (const rec of batchBiz) {
      for (const b of rec.list) {
        try {
          await db.collection('businesses').add({
            bizName: String(b.bizName || '').slice(0, 80), category: String(b.category || '').slice(0, 60),
            logoURL: safeImgSrc(b.logoURL), bizPhone: String(b.bizPhone || '').slice(0, 30),
            extras: window.BizExtras ? BizExtras.sanitize(b.extras) : [],
            ownerId: rec.ownerId, ownerRef: rec.ownerRef,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          logAdminAction('biz-add', `علامة تجارية مع قبول الإضافة: ${b.bizName || ''} — المالك ${rec.ownerRef} (#${rec.ownerId})`);
        } catch (e) { console.error('تعذّر إنشاء العلامة التجارية', b, e); bizFailed++; }
      }
    }
    if (bizFailed) alert(`قُبل الطلب، لكن تعذّر إنشاء ${bizFailed} علامة تجارية (تحتاج صلاحية «العلامات التجارية» أو «الطلبات»). أضفها من تبويب العلامات التجارية.`);
    logAdminAction('approve', 'قبول ' + describeRequestForLog(reqForLog));
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btnEl.disabled = false;
  }
}

/**
 * قبول طلب تحديث بيانات: يعدّل مستند الشخص الموجود بدلاً من إنشاء شخص جديد
 */
async function approveUpdateRequest(requestId, btnEl) {
  btnEl.disabled = true;
  const reqForLog = pendingRequests.find(x => x.id === requestId);
  try {
    const reqRef = db.collection('requests').doc(requestId);
    let approvedReq = null;

    await db.runTransaction(async (tx) => {
      const reqSnap = await tx.get(reqRef);
      if (!reqSnap.exists) throw new Error('الطلب لم يعد موجوداً');
      const reqData = reqSnap.data();
      if (reqData.requestStatus !== 'pending') throw new Error('تمت معالجة هذا الطلب مسبقاً');

      const personQuery = await db.collection('persons').where('displayId', '==', reqData.targetPersonId).limit(1).get();
      if (personQuery.empty) throw new Error('الشخص المستهدف لم يعد موجوداً في الشجرة');
      const personRef = personQuery.docs[0].ref;

      const updates = {};
      // نقبل النص الفارغ أيضاً حتى يتمكن المستخدم من حذف رقمه
      if (typeof reqData.phone === 'string') {
        updates.phoneLast4 = phoneLast4Of(reqData.phone);
        setPrivatePhone(tx, personRef.id, reqData.phone);
      }
      // تاريخ الميلاد: نطبّقه فقط إن أرسل المستخدم قيمة (حتى لا نمسح ما سجّلته الإدارة سابقاً)
      if (safeImgSrc(reqData.photoURL)) updates.photoURL = safeImgSrc(reqData.photoURL);
      if (reqData.status) updates.status = reqData.status;
      if (reqData.maritalStatus) {
        updates.maritalStatus = reqData.maritalStatus;
        const married = reqData.maritalStatus === 'married';
        // يمكن الجمع بين النوعين: زوجات من العائلة (روابط) + زوجات من خارجها (أسماء عوائل)
        updates.spouseFamilies = married
          ? (reqData.spouseFamilies || (reqData.spouseFamily ? [reqData.spouseFamily] : []))
          : [];
        updates.spouseLinks = married ? (reqData.spouseLinks || []) : [];
      }
      // الأم (ربط بمعرّف شخص في الشجرة، أو اسم عائلة الأم من خارج الشجرة)
      if (reqData.motherId === null || typeof reqData.motherId === 'number') {
        updates.motherId = reqData.motherId;
      }
      if (typeof reqData.motherName === 'string') {
        updates.motherName = reqData.motherName;
      }

      tx.update(personRef, updates);
      tx.update(reqRef, { requestStatus: 'approved', approvedAt: firebase.firestore.FieldValue.serverTimestamp() });
      approvedReq = reqData;
    });

    // ربط تبادلي (خارج المعاملة): نضيف هذا الشخص كزوج/زوجة لدى كل شخص مرتبط من العائلة
    if (approvedReq && approvedReq.maritalStatus === 'married'
        && Array.isArray(approvedReq.spouseLinks) && approvedReq.spouseLinks.length) {
      for (const link of approvedReq.spouseLinks) {
        try {
          const q = await db.collection('persons').where('displayId', '==', Number(link.id)).limit(1).get();
          if (q.empty) continue;
          const ref = q.docs[0].ref;
          const existing = Array.isArray(q.docs[0].data().spouseLinks) ? q.docs[0].data().spouseLinks : [];
          if (!existing.some(s => Number(s.id) === Number(approvedReq.targetPersonId))) {
            existing.push({ id: Number(approvedReq.targetPersonId), name: approvedReq.targetPersonName || '' });
            await ref.update({ maritalStatus: 'married', spouseLinks: existing });
          }
        } catch (e) { console.error('تعذّر الربط التبادلي مع', link, e); }
      }
    }
    logAdminAction('approve', 'قبول ' + describeRequestForLog(reqForLog));
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btnEl.disabled = false;
  }
}

// قبول طلب علامة تجارية: يُنشئ مستنداً في مجموعة businesses ويعتمد الطلب
async function approveBusinessRequest(requestId, btnEl) {
  btnEl.disabled = true;
  const reqForLog = pendingRequests.find(x => x.id === requestId);
  try {
    const reqRef = db.collection('requests').doc(requestId);
    // «رقمي المسجّل»: الزائر لا يرى رقمه كاملاً، فيُنسخ هنا من بياناته الخاصة (للمالك فقط)
    let ownerPhone = '';
    if (reqForLog && reqForLog.bizPhoneFromOwner && !reqForLog.bizPhone && reqForLog.ownerId != null) {
      const op = personsByDisplayIdAdmin[String(reqForLog.ownerId)];
      if (op && op.id) {
        try { const ps = await db.collection('personsPrivate').doc(op.id).get(); ownerPhone = ps.exists ? String(ps.data().phone || '') : ''; }
        catch (e) { console.warn('لا صلاحية لقراءة رقم المالك', e); }
      }
      if (!ownerPhone && !confirm('صاحب العلامة اختار «رقمي المسجّل»، ولا يمكن قراءة رقمه بصلاحيتك.\nستُضاف العلامة بدون رقم تواصل (يمكن إضافته لاحقاً من تبويب العلامات التجارية).\nمتابعة؟')) return;
    }
    await db.runTransaction(async (tx) => {
      const reqSnap = await tx.get(reqRef);
      if (!reqSnap.exists) throw new Error('الطلب لم يعد موجوداً');
      const r = reqSnap.data();
      if (r.requestStatus !== 'pending') throw new Error('تمت معالجة هذا الطلب مسبقاً');

      const bizRef = db.collection('businesses').doc();
      tx.set(bizRef, {
        bizName: r.bizName || '',
        logoURL: safeImgSrc(r.logoURL),
        ownerRef: r.ownerRef || '',
        ownerId: (typeof r.ownerId === 'number') ? r.ownerId : null,
        bizPhone: r.bizPhone || ownerPhone || '',
        category: r.category || '',
        extras: window.BizExtras ? BizExtras.sanitize(r.extras) : [],
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      tx.update(reqRef, { requestStatus: 'approved', approvedAt: firebase.firestore.FieldValue.serverTimestamp() });
    });
    logAdminAction('approve', 'قبول ' + describeRequestForLog(reqForLog));
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btnEl.disabled = false;
  }
}

// ===== العلامات التجارية: استماع + إضافة مباشرة + إدارة =====
function listenToBusinessesAdmin() {
  db.collection('businesses').onSnapshot(snapshot => {
    allBusinessesAdmin = [];
    snapshot.forEach(doc => allBusinessesAdmin.push({ id: doc.id, ...doc.data() }));
    allBusinessesAdmin.sort((a, b) => (a.bizName || '').localeCompare(b.bizName || '', 'ar'));
    renderAdminBizList();
  }, err => console.error('businesses admin listen error', err));
}

// قائمة مجال النشاط القابلة للبحث (لوحة المدير)
function setupAdminBizCategoryCombo() {
  const input = document.getElementById('admin-biz-category-input');
  const list = document.getElementById('admin-biz-category-list');
  if (!input || !list || input.dataset.wired) return;
  input.dataset.wired = '1';
  function render(filterVal) {
    const q = (filterVal || '').trim().toLowerCase();
    const matches = BUSINESS_CATEGORIES_ADMIN.filter(c => !q || c.toLowerCase().includes(q));
    let html = matches.map(c => `<div class="cat-combo-item" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</div>`).join('');
    if (q && !BUSINESS_CATEGORIES_ADMIN.some(c => c.toLowerCase() === q)) {
      html += `<div class="cat-combo-item" data-cat="${escapeHtml(input.value.trim())}"><span class="cci-new">➕ استخدام: «${escapeHtml(input.value.trim())}»</span></div>`;
    }
    list.innerHTML = html || '<div class="cat-combo-item" style="color:var(--muted);cursor:default;">اكتب مجالاً جديداً</div>';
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
  document.addEventListener('click', (e) => { if (e.target !== input && !list.contains(e.target)) hide(); });
}

function renderAdminBizList() {
  const box = document.getElementById('admin-biz-list');
  const countEl = document.getElementById('admin-biz-count');
  if (!box) return;
  if (countEl) countEl.textContent = allBusinessesAdmin.length;
  if (allBusinessesAdmin.length === 0) {
    box.innerHTML = '<div class="empty-state">لا توجد علامات تجارية بعد.</div>';
    return;
  }
  box.innerHTML = allBusinessesAdmin.map(b => {
    const owner = (b.ownerId != null && personsByDisplayIdAdmin[String(b.ownerId)])
      ? (shortLineageAdmin(personsByDisplayIdAdmin[String(b.ownerId)], 2) + ' (#' + b.ownerId + ')')
      : (b.ownerRef || '—');
    return `<div class="admin-biz-row">
      <img class="admin-biz-thumb" src="${safeImgSrc(b.logoURL)}" onerror="this.style.visibility='hidden'">
      <div class="admin-biz-info">
        <div class="admin-biz-name">${escapeHtml(b.bizName || '')}</div>
        <div class="admin-biz-meta">${escapeHtml(b.category || '')} — المالك: ${escapeHtml(owner)}${b.bizPhone ? ' — 📞 ' + escapeHtml(b.bizPhone) : ''}${(window.BizExtras && BizExtras.summary(b.extras)) ? ' — ' + escapeHtml(BizExtras.summary(b.extras)) : ''}</div>
      </div>
      <div style="display:flex; gap:6px; flex-shrink:0;">
        <button class="btn btn-secondary btn-sm" data-edit-biz="${b.id}">✏️ تعديل</button>
        <button class="btn btn-danger btn-sm" data-del-biz="${b.id}">🗑️ حذف</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-del-biz]').forEach(btn => {
    btn.addEventListener('click', () => deleteBusiness(btn.dataset.delBiz, btn));
  });
  box.querySelectorAll('[data-edit-biz]').forEach(btn => {
    btn.addEventListener('click', () => startEditBusiness(btn.dataset.editBiz));
  });
}

let adminBizExtrasEditor = null;
function getAdminBizExtrasEditor() {
  if (!adminBizExtrasEditor && window.BizExtras) {
    const el = document.getElementById('admin-biz-extras-editor');
    if (el) adminBizExtrasEditor = BizExtras.createEditor(el);
  }
  return adminBizExtrasEditor;
}

// تعبئة النموذج لتعديل علامة موجودة
function startEditBusiness(id) {
  const b = allBusinessesAdmin.find(x => x.id === id);
  if (!b) return;
  editingBizId = id;
  document.getElementById('admin-biz-name').value = b.bizName || '';
  document.getElementById('admin-biz-category-input').value = b.category || '';
  document.getElementById('admin-biz-phone').value = b.bizPhone || '';
  const ownerInput = document.getElementById('admin-biz-owner-input');
  const ownerP = (b.ownerId != null) ? personsByDisplayIdAdmin[String(b.ownerId)] : null;
  ownerInput.value = ownerP ? `(${b.ownerId}) ${shortLineageAdmin(ownerP, 2)}` : (b.ownerRef || '');
  ownerInput.dataset.selectedId = b.ownerId != null ? String(b.ownerId) : '';
  const prev = document.getElementById('admin-biz-logo-preview');
  if (b.logoURL) { prev.src = b.logoURL; prev.style.display = 'block'; } else { prev.style.display = 'none'; }
  selectedAdminBizLogoFile = null; // الاحتفاظ بالشعار الحالي ما لم يُختر جديد
  const exEd = getAdminBizExtrasEditor();
  if (exEd) exEd.setValues(b.extras || []);
  document.getElementById('admin-biz-submit-btn').textContent = '💾 حفظ التعديلات';
  document.getElementById('admin-biz-cancel-edit-btn').style.display = 'block';
  document.getElementById('admin-biz-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelEditBusiness() {
  editingBizId = null;
  document.getElementById('admin-biz-form').reset();
  document.getElementById('admin-biz-category-input').value = '';
  document.getElementById('admin-biz-logo-preview').style.display = 'none';
  const ownerInput = document.getElementById('admin-biz-owner-input');
  ownerInput.value = ''; ownerInput.dataset.selectedId = '';
  selectedAdminBizLogoFile = null;
  const exEd = getAdminBizExtrasEditor();
  if (exEd) exEd.clear();
  document.getElementById('admin-biz-submit-btn').textContent = 'حفظ العلامة مباشرة';
  document.getElementById('admin-biz-cancel-edit-btn').style.display = 'none';
}

async function deleteBusiness(id, btnEl) {
  if (!confirm('حذف هذه العلامة التجارية نهائياً؟')) return;
  if (btnEl) btnEl.disabled = true;
  try {
    const bizNameForLog = ((allBusinessesAdmin.find(x => x.id === id)) || {}).bizName || id;
    await db.collection('businesses').doc(id).delete();
    logAdminAction('biz-delete', 'حذف علامة تجارية: ' + bizNameForLog);
  } catch (err) {
    console.error(err); alert('تعذّر الحذف: ' + err.message);
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

function handleAdminBizLogoSelect(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  selectedAdminBizLogoFile = file;
  const prev = document.getElementById('admin-biz-logo-preview');
  prev.src = URL.createObjectURL(file); prev.style.display = 'block';
}

// منتقي مالك بسيط (بحث بالاسم/المعرّف) للوحة المدير
function attachAdminBizOwnerPicker() {
  const input = document.getElementById('admin-biz-owner-input');
  const box = document.getElementById('admin-biz-owner-sug');
  if (!input || !box) return;
  const hide = () => { box.style.display = 'none'; box.innerHTML = ''; };
  input.addEventListener('input', () => {
    input.dataset.selectedId = '';
    const matches = matchPersonsAdmin(input.value);
    if (!matches.length) { hide(); return; }
    box.innerHTML = matches.map(p =>
      `<div class="search-result-item" data-id="${p.displayId}"><span class="sr-name"><b class="sr-id">(${p.displayId})</b> ${escapeHtml(shortLineageAdmin(p, 2))}</span></div>`
    ).join('');
    box.style.display = 'block';
    box.querySelectorAll('[data-id]').forEach(el => {
      el.addEventListener('click', () => {
        const p = personsByDisplayIdAdmin[el.dataset.id];
        input.value = `(${p.displayId}) ${shortLineageAdmin(p, 2)}`;
        input.dataset.selectedId = String(p.displayId);
        hide();
      });
    });
  });
  document.addEventListener('click', (e) => { if (e.target !== input && !box.contains(e.target)) hide(); });
}

async function submitAdminBiz(evt) {
  evt.preventDefault();
  const bizName = document.getElementById('admin-biz-name').value.trim();
  const category = document.getElementById('admin-biz-category-input').value.trim();
  if (!bizName || !category) { alert('الرجاء تعبئة الحقول المطلوبة'); return; }
  const ownerInput = document.getElementById('admin-biz-owner-input');
  const ownerId = ownerInput.dataset.selectedId ? Number(ownerInput.dataset.selectedId) : null;
  if (!ownerId || !personsByDisplayIdAdmin[String(ownerId)]) { alert('الرجاء اختيار المالك من قائمة البحث'); return; }
  // عند التعديل: الشعار الحالي يبقى ما لم يُختر شعار جديد. عند الإضافة: الشعار مطلوب.
  const existing = editingBizId ? allBusinessesAdmin.find(x => x.id === editingBizId) : null;
  if (!selectedAdminBizLogoFile && !(existing && existing.logoURL)) {
    alert('الرجاء اختيار صورة للعلامة التجارية'); return;
  }

  const ownerRef = shortLineageAdmin(personsByDisplayIdAdmin[String(ownerId)], 2) || String(ownerId);
  const bizPhone = document.getElementById('admin-biz-phone').value.trim();
  const exEd = getAdminBizExtrasEditor();
  const extrasRes = exEd ? exEd.read() : { values: [], error: '' };
  if (extrasRes.error) { alert(extrasRes.error); return; }
  const extras = extrasRes.values;
  const btn = document.getElementById('admin-biz-submit-btn');
  btn.disabled = true; btn.textContent = 'جارٍ الحفظ...';
  try {
    const logoURL = selectedAdminBizLogoFile
      ? await resizeImageToBase64Admin(selectedAdminBizLogoFile, 320, 0.8)
      : existing.logoURL;
    if (editingBizId) {
      await db.collection('businesses').doc(editingBizId).update({ bizName, logoURL, ownerRef, ownerId, bizPhone, category, extras });
    } else {
      await db.collection('businesses').add({
        bizName, logoURL, ownerRef, ownerId, bizPhone, category, extras,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
    logAdminAction(editingBizId ? 'biz-edit' : 'biz-add', (editingBizId ? 'تعديل علامة تجارية: ' : 'إضافة علامة تجارية مباشرة: ') + bizName);
    cancelEditBusiness(); // يفرّغ النموذج ويعيد الحالة للإضافة
    alert('تم الحفظ بنجاح ✅');
  } catch (err) {
    console.error(err); alert('حدث خطأ: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = editingBizId ? '💾 حفظ التعديلات' : 'حفظ العلامة مباشرة';
  }
}

async function rejectRequest(requestId, btnEl) {
  btnEl.disabled = true;
  const reqForLog = pendingRequests.find(x => x.id === requestId);
  try {
    await db.collection('requests').doc(requestId).update({
      requestStatus: 'rejected',
      rejectedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    logAdminAction('reject', 'رفض ' + describeRequestForLog(reqForLog));
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btnEl.disabled = false;
  }
}

// ---------------------------------------------------------------------
// تبويب: كل الأشخاص
// ---------------------------------------------------------------------
let personsListenerStarted = false;
function listenToPersonsAdmin() {
  if (personsListenerStarted) return;   // منع تكرار المستمعين عند الدخول وإعادة التحميل
  personsListenerStarted = true;

  db.collection('persons').orderBy('displayId').onSnapshot(snapshot => {
    rawPersonsAdmin = [];
    snapshot.forEach(doc => rawPersonsAdmin.push({ id: doc.id, ...doc.data() }));
    rebuildAdminPersons();
    // مهام صيانة لمرة واحدة تعيد كتابة كل السجلات: للمالك فقط
    if (isOwner()) {
      migrateLegacyPhones();
      purgeBirthDates();
    }
  }, err => console.error(err));

  // الأرقام الكاملة: للمالك فقط (القواعد ترفض قراءتها لغيره أصلاً)
  if (!isOwner()) return;
  db.collection(PRIVATE_COLLECTION).onSnapshot(snapshot => {
    privatePhonesAdmin = {};
    snapshot.forEach(doc => { privatePhonesAdmin[doc.id] = doc.data().phone || ''; });
    rebuildAdminPersons();
  }, err => console.error('تعذّر قراءة الأرقام الخاصة:', err));
}

// يدمج الرقم الكامل من المنطقة الخاصة داخل كائن الشخص (في ذاكرة المتصفح فقط)
// حتى تعمل بقية شاشات المدير كما هي باستخدام p.phone
function rebuildAdminPersons() {
  allPersonsAdmin = rawPersonsAdmin.map(p => {
    const priv = privatePhonesAdmin[p.id];
    return { ...p, phone: (priv !== undefined && priv !== '') ? priv : (p.phone || '') };
  });
  personsByDisplayIdAdmin = {};
  allPersonsAdmin.forEach(p => { personsByDisplayIdAdmin[String(p.displayId)] = p; });
  applyPersonsFilter();
  // إعادة رسم الطلبات حتى تظهر تنبيهات التكرار بعد وصول قائمة الأشخاص
  if (typeof pendingRequests !== 'undefined' && pendingRequests.length) renderRequests();
  renderAdminTree();
  renderIdCards();
  renderCollectPreview();
  if (window.Reception) window.Reception.onPersonsUpdated();
  if (window.Attendance) window.Attendance.onPersonsUpdated();
}

// نقل تلقائي لمرة واحدة: أي شخص ما زال رقمه الكامل محفوظاً في persons (البيانات القديمة)
// يُنقل رقمه إلى المنطقة الخاصة ويُحذف من persons ويُترك آخر 4 أرقام فقط.
// حذف تواريخ الميلاد نهائياً (قرار العائلة: لا يُجمع تاريخ الميلاد في الموقع)
// يعمل مرة عند دخول المدير: يمسح حقول الميلاد من كل الأشخاص ومن الطلبات القديمة
const BIRTH_FIELDS = ['birthDate', 'birthDateHijri', 'birthDateCal'];
const hasBirthFields = d => BIRTH_FIELDS.some(f => Object.prototype.hasOwnProperty.call(d || {}, f));
async function purgeBirthDates() {
  if (birthPurgeStarted) return;
  birthPurgeStarted = true;
  const people = rawPersonsAdmin.filter(hasBirthFields);
  const del = {}; BIRTH_FIELDS.forEach(f => { del[f] = firebase.firestore.FieldValue.delete(); });
  try {
    const CHUNK = 400;
    for (let i = 0; i < people.length; i += CHUNK) {
      const batch = db.batch();
      people.slice(i, i + CHUNK).forEach(p => batch.update(db.collection('persons').doc(p.id), del));
      await batch.commit();
    }
    // الطلبات القديمة التي فيها تاريخ ميلاد (لشخص أو لأفراد طلب جماعي)
    const reqs = await db.collection('requests').get();
    const reqDocs = reqs.docs.filter(d => {
      const x = d.data();
      return hasBirthFields(x) || (Array.isArray(x.members) && x.members.some(hasBirthFields));
    });
    for (let i = 0; i < reqDocs.length; i += CHUNK) {
      const batch = db.batch();
      reqDocs.slice(i, i + CHUNK).forEach(d => {
        const x = d.data(); const upd = Object.assign({}, del);
        if (Array.isArray(x.members)) upd.members = x.members.map(m => { const c = Object.assign({}, m); BIRTH_FIELDS.forEach(f => delete c[f]); return c; });
        batch.update(d.ref, upd);
      });
      await batch.commit();
    }
    if (people.length || reqDocs.length) {
      logAdminAction('migrate', `حذف تواريخ الميلاد نهائياً: ${people.length} شخص${reqDocs.length ? ' و' + reqDocs.length + ' طلب' : ''}`);
      alert(`🗑️ تم حذف تواريخ الميلاد نهائياً من ${people.length} شخص${reqDocs.length ? ' و' + reqDocs.length + ' طلب قديم' : ''}.`);
    }
  } catch (err) {
    birthPurgeStarted = false;
    console.error('تعذّر حذف تواريخ الميلاد:', err);
  }
}

async function migrateLegacyPhones() {
  if (phonesMigrationStarted) return;
  const legacy = rawPersonsAdmin.filter(p => Object.prototype.hasOwnProperty.call(p, 'phone'));
  if (!legacy.length) return;
  phonesMigrationStarted = true;
  try {
    const CHUNK = 200; // كل شخص = عمليتان، والحد 500 عملية للدفعة
    for (let i = 0; i < legacy.length; i += CHUNK) {
      const batch = db.batch();
      legacy.slice(i, i + CHUNK).forEach(p => {
        const phone = String(p.phone || '');
        // لا نمسح رقماً أحدث موجوداً مسبقاً في المنطقة الخاصة
        if (phone && !privatePhonesAdmin[p.id]) setPrivatePhone(batch, p.id, phone);
        batch.update(db.collection('persons').doc(p.id), {
          phone: firebase.firestore.FieldValue.delete(),
          phoneLast4: phoneLast4Of(privatePhonesAdmin[p.id] || phone)
        });
      });
      await batch.commit();
    }
    logAdminAction('migrate', 'نقل أرقام جوالات ' + legacy.length + ' فرداً إلى المنطقة الخاصة');
    console.log('🔒 تم نقل أرقام ' + legacy.length + ' فرداً إلى المنطقة الخاصة.');
    alert('🔒 تحديث أمني: تم نقل أرقام جوالات ' + legacy.length + ' فرداً إلى منطقة خاصة لا يراها إلا المدير.\nالزوار الآن لا يرون إلا آخر 4 أرقام.');
  } catch (err) {
    phonesMigrationStarted = false;
    console.error('تعذّر نقل الأرقام:', err);
    alert('تعذّر نقل الأرقام إلى المنطقة الخاصة: ' + err.message + '\nتأكد من نشر قواعد الحماية (firestore.rules) ثم أعد تحميل الصفحة.');
  }
}

// ---------------------------------------------------------------------
// تبويب: شجرة العائلة (عرض تفاعلي + تعديل/إضافة/حذف فوري بدون مراجعة)
// ---------------------------------------------------------------------
function defaultAvatarAdmin(gender) {
  const color = gender === 'female' ? '%23b2793b' : '%23175939';
  return `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='50' fill='${color}' opacity='0.25'/><circle cx='50' cy='38' r='18' fill='${color}'/><ellipse cx='50' cy='82' rx='30' ry='22' fill='${color}'/></svg>`;
}

function renderAdminTree() {
  const container = document.getElementById('admin-tree-forest');
  if (!container) return;
  container.innerHTML = '';

  if (allPersonsAdmin.length === 0) {
    container.innerHTML = '<div class="empty-state">لا يوجد أي أفراد في الشجرة بعد. استخدم زر "+ إضافة شخص مباشرة" من تبويب كل الأشخاص لإضافة أول فرد.</div>';
    return;
  }

  const childrenByParentKey = {};
  allPersonsAdmin.forEach(p => {
    const key = String(p.parentKey);
    if (!childrenByParentKey[key]) childrenByParentKey[key] = [];
    childrenByParentKey[key].push(p);
  });

  // عدّاد إجمالي الذرية تحت كل شخص (كما في الصفحة الرئيسية)
  const descMemo = {};
  const descOf = (id) => {
    id = String(id);
    if (descMemo[id] != null) return descMemo[id];
    const ks = childrenByParentKey[id] || [];
    let c = ks.length;
    for (const k of ks) c += descOf(k.displayId);
    descMemo[id] = c; return c;
  };
  renderAdminTree._descOf = descOf;

  // ترتيب الجذور بحسب أصغر معرّف حتى تبدأ الشجرة دائماً بالمعرّف 1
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
    rootPersons.forEach(p => ul.appendChild(buildAdminPersonNode(p, childrenByParentKey)));
    container.appendChild(ul);
  });

  applyAdminTreeZoom();
  enableAdminTreePan(document.getElementById('admin-tree-viewport'));

  // عند أول عرض: توسيط صاحب المعرّف 1 في منتصف الشاشة
  if (!adminTreeCenteredOnce) centerAdminTreeOnRootSoon();
}

// بطاقة مطابقة تماماً لبطاقة الصفحة الرئيسية، مع فتح نافذة المدير (تعديل/إضافة/حذف + كل البيانات) عبر أيقونة ✎
function buildAdminPersonNode(person, childrenByParentKey) {
  const li = document.createElement('li');
  const kids = childrenByParentKey[String(person.displayId)] || [];
  if (kids.length > 0) li.className = 'collapsed';   // مطويّ من الأعلى — يُفتح بالضغط على البطاقة

  const node = document.createElement('div');
  const isDead = person.status === 'death';
  const female = person.gender === 'female';
  node.className = `person-node ${person.gender}${isDead ? ' deceased' : ''}`;
  node.id = 'admin-person-node-' + person.displayId;
  // الضغط على البطاقة/الاسم → إظهار/إخفاء الأبناء (أو فتح نافذة الإدارة إن لم يكن له أبناء)
  node.addEventListener('click', () => {
    if (kids.length) li.classList.toggle('collapsed');
    else openAdminNodeModal(person);
  });

  const photoWrap = document.createElement('div');
  photoWrap.className = 'photo-wrap';
  const img = document.createElement('img');
  img.className = 'person-photo';
  img.src = person.photoURL || defaultAvatarAdmin(person.gender);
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

  // المعرّف داخل حبة ذهبية: ID: N
  const idEl = document.createElement('div');
  idEl.className = 'person-id';
  idEl.textContent = 'ID: ' + person.displayId;
  node.appendChild(idEl);

  // الحالة الاجتماعية فقط
  const marital = person.maritalStatus === 'married' ? (female ? 'متزوجة' : 'متزوج') : '';
  if (marital) {
    const m = document.createElement('div');
    m.className = 'person-meta';
    m.textContent = marital;
    node.appendChild(m);
  }

  // صفّ الإجراءات: عدّاد الذرية الذهبي + أيقونة فتح نافذة الإدارة
  const total = (typeof renderAdminTree._descOf === 'function') ? renderAdminTree._descOf(person.displayId) : kids.length;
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
  gear.title = 'عرض كل البيانات / تعديل / إضافة / حذف';
  gear.textContent = '✎';
  gear.addEventListener('click', (e) => { e.stopPropagation(); openAdminNodeModal(person); });
  actions.appendChild(gear);
  node.appendChild(actions);

  li.appendChild(node);

  if (kids.length > 0) {
    const ul = document.createElement('ul');
    ul.className = 'tree-list';
    kids.forEach(k => ul.appendChild(buildAdminPersonNode(k, childrenByParentKey)));
    li.appendChild(ul);
  }
  return li;
}

function resizeImageToBase64Admin(file, maxSize, quality) {
  return resizeImageToBase64(file, maxSize, quality);
}

// --- نافذة اختيار الإجراء ---
function openAdminNodeModal(person) {
  selectedAdminTargetPerson = person;
  document.getElementById('admin-node-modal-title').textContent = `${person.firstName} (#${person.displayId}) — ماذا تريد أن تفعل؟`;
  renderAdminNodeRelatives(person);
  document.getElementById('admin-node-choice-buttons').style.display = 'flex';
  document.getElementById('admin-delete-confirm').style.display = 'none';
  document.getElementById('admin-node-modal').classList.add('open');
}

// الأب/الأم/الأبناء كشرائح قابلة للضغط تفتح بطاقة ذلك الشخص
function renderAdminNodeRelatives(person) {
  const box = document.getElementById('admin-node-relatives');
  if (!box) return;
  const byId = personsByDisplayIdAdmin;
  const chip = (p, label) => `<button type="button" class="rel-jump" data-jump="${p.displayId}">${label}: ${escapeHtml(p.firstName || '')} <b>#${p.displayId}</b></button>`;
  let rows = '';
  // كل بيانات الشخص تظهر للإدارة
  const maritalFull = (maritalLabel(person.maritalStatus, person.gender, person.spouseFamilies) +
    spouseLinksLabel(person.gender, person.spouseLinks)) || '—';
  const dRow = (icon, label, val, muted) =>
    `<div class="req-meta"${muted ? ' style="color:var(--muted);"' : ''}>${icon} <b>${label}:</b> ${escapeHtml(val)}</div>`;
  const birthLine = `<div class="admin-node-details">
    ${dRow('🆔', 'المعرّف', String(person.displayId))}
    ${dRow('👤', 'الجنس', GENDER_LABELS_AR[person.gender] || '—')}
    ${dRow('❤️', 'الحالة', STATUS_LABELS_AR[person.status] || person.status || '—')}
    ${dRow('📞', 'رقم التواصل', person.phone || 'غير مسجّل', !person.phone)}
    ${dRow('💍', 'الحالة الاجتماعية', maritalFull)}
  </div>`;
  const father = byId[String(person.parentKey || '')];
  if (father) rows += chip(father, 'الأب');
  const mother = person.motherId ? byId[String(person.motherId)] : null;
  if (mother) rows += chip(mother, 'الأم');
  else if (person.motherName) rows += `<span class="rel-jump rel-ext">الأم: ${escapeHtml(person.motherName)} (من خارج العائلة)</span>`;
  const kids = allPersonsAdmin
    .filter(k => String(k.parentKey) === String(person.displayId))
    .sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0));
  kids.forEach(k => { rows += chip(k, 'ابن/بنت'); });
  box.innerHTML = birthLine + (rows
    ? `<div class="rel-jump-label">اضغط على أي قريب للانتقال إليه:</div><div class="rel-jump-wrap">${rows}</div>`
    : '');
  box.querySelectorAll('.rel-jump[data-jump]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = byId[String(btn.getAttribute('data-jump'))];
      if (p) openAdminNodeModal(p);
    });
  });
}
function closeAdminNodeModal() {
  document.getElementById('admin-node-modal').classList.remove('open');
}
function showAdminDeleteConfirm() {
  document.getElementById('admin-node-choice-buttons').style.display = 'none';
  document.getElementById('admin-delete-confirm').style.display = 'block';
}

// --- نافذة تعديل مباشر ---

// ---------------------------------------------------------------------
// حقل يقبل أكثر من اسم عائلة
// ---------------------------------------------------------------------
// \u062A\u0648\u062D\u064A\u062F \u0627\u0644\u062D\u0631\u0648\u0641 \u0627\u0644\u0639\u0631\u0628\u064A\u0629 \u062D\u062A\u0649 \u062A\u062A\u0637\u0627\u0628\u0642 \u0627\u0644\u0635\u064A\u063A \u0627\u0644\u0645\u062E\u062A\u0644\u0641\u0629 \u0641\u064A \u0627\u0644\u0628\u062D\u062B:
// \u0623/\u0625/\u0622/\u0671 \u2192 \u0627 \u060C \u0629 \u2192 \u0647 \u060C \u0649 \u2192 \u064A \u060C \u0624 \u2192 \u0648 \u060C \u0626 \u2192 \u064A \u060C \u0648\u0625\u0632\u0627\u0644\u0629 \u0627\u0644\u062A\u0634\u0643\u064A\u0644 \u0648\u0627\u0644\u062A\u0637\u0648\u064A\u0644
// ===== منع تكرار الأشخاص: نفس الاسم تحت نفس الأب =====
function nameKeyAdmin(name) { return normalizeArabic(name).replace(/\s+/g, ''); }
function findDuplicateAdmin(parentKey, firstName) {
  const k = nameKeyAdmin(firstName);
  if (!k || !parentKey) return null;
  return allPersonsAdmin.find(p => String(p.parentKey) === String(parentKey) && nameKeyAdmin(p.firstName) === k) || null;
}
function dupBadgeAdmin(parentKey, firstName) {
  const d = findDuplicateAdmin(parentKey, firstName);
  return d ? ` <span class="dup-warn">⚠️ قد يكون مكرراً: يوجد (${d.displayId}) ${escapeHtml(shortLineageAdmin(d, 2))}</span>` : '';
}
function confirmNotDuplicateAdmin(parentKey, firstName) {
  const d = findDuplicateAdmin(parentKey, firstName);
  if (!d) return true;
  return confirm(`تنبيه: يوجد في الشجرة مسبقاً تحت نفس الأب:\n(${d.displayId}) ${shortLineageAdmin(d, 2)}\n\nهل تريد إضافته كشخص مختلف رغم ذلك؟`);
}

// يقبل مصدر الصورة فقط إذا كان صورة حقيقية (data:image بترميز base64، أو رابط https عادي)
// ويمنع أي نص قد يحمل كوداً خبيثاً داخل وسم <img> (حماية من XSS)
function safeImgSrc(u, fallback) {
  const s = String(u || '');
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) return s;
  if (/^https?:\/\/[^\s"'<>`]+$/.test(s)) return s;
  return fallback || '';
}

function normalizeArabic(s) {
  return String(s || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function familyKeyAdmin(name) {
  return normalizeArabic(name).replace(/^(\u0627\u0644|\u0622\u0644)\s*/, '').trim();
}

function personFamiliesAdmin(p) {
  if (Array.isArray(p.spouseFamilies)) return p.spouseFamilies.filter(Boolean);
  return p.spouseFamily ? [p.spouseFamily] : [];
}

function createFamilyListAdmin(inputId, addBtnId, chipsId, canAddFn) {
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
      x.textContent = '\u2715';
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
    if (!state.some(x => familyKeyAdmin(x) === familyKeyAdmin(v))) state.push(v);
    input.value = '';
    render();
  }

  if (addBtn) addBtn.addEventListener('click', add);
  if (input) input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); add(); }
  });

  return {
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

let adminEditFamilyList = null;
let adminAddFamilyList = null;
let rootFamilyList = null;

function applyMaritalLabelsAdmin(scopeEl, gender) {
  if (!scopeEl) return;
  const female = gender === 'female';
  scopeEl.querySelectorAll('.marital-single-lbl').forEach(el => { el.textContent = female ? 'غير متزوجة' : 'غير متزوج'; });
  scopeEl.querySelectorAll('.marital-married-lbl').forEach(el => { el.textContent = female ? 'متزوجة' : 'متزوج'; });
  scopeEl.querySelectorAll('.spouse-label').forEach(el => { el.textContent = female ? 'عائلة الزوج' : 'عائلة الزوجة'; });
  scopeEl.querySelectorAll('#admin-edit-spouse-family, #admin-add-spouse-family, #root-spouse-family').forEach(el => { el.placeholder = female ? 'اسم عائلة الزوج' : 'اسم عائلة الزوجة'; });
  scopeEl.querySelectorAll('.spouse-origin-label').forEach(el => { el.textContent = female ? 'هل الزوج من عائلة الماجد؟' : 'هل الزوجة من عائلة الماجد؟'; });
  scopeEl.querySelectorAll('.spouse-link-label').forEach(el => {
    el.textContent = female ? 'ابحث عن الزوج في شجرة العائلة (بالمعرّف أو الاسم)' : 'ابحث عن الزوجة في شجرة العائلة (بالمعرّف أو الاسم)';
  });
  const secLbl = scopeEl.querySelector('#admin-edit-spouse-section-label');
  if (secLbl) secLbl.textContent = female ? 'الزوج المسجّل' : 'الزوجات المسجّلات';
  const multiHint = scopeEl.querySelector('#admin-edit-spouse-multi-hint');
  if (multiHint) multiHint.textContent = female
    ? 'يمكن إضافة زوج واحد فقط: اختر «نعم» للبحث عنه في الشجرة، أو «لا» لكتابة اسم عائلته.'
    : 'أضِف كل زوجة على حدة: اختر «نعم» للبحث عنها في الشجرة، أو «لا» لكتابة اسم عائلتها.';
}

// اقتراحات الأشخاص (معرّف أو اسم) للربط داخل لوحة المدير
function matchPersonsAdmin(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  if (/^\d+$/.test(q)) return allPersonsAdmin.filter(p => String(p.displayId) === q);
  const tokens = nameSearchTokensAdmin(q);
  if (!tokens.length) return [];
  return allPersonsAdmin.filter(p => p.firstName && matchByNameTokensAdmin(p, tokens)).slice(0, 8);
}

// قائمة ربط الأزواج من داخل الشجرة (لوحة المدير) — تخزّن {id, name}
function createSpouseLinkListAdmin(inputId, sugId, chipsId, canAddFn) {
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
      x.type = 'button'; x.className = 'family-chip-remove'; x.textContent = '✕';
      x.addEventListener('click', () => { state.splice(i, 1); renderChips(); });
      chip.appendChild(x);
      chips.appendChild(chip);
    });
  }
  const hide = () => { if (sug) { sug.style.display = 'none'; sug.innerHTML = ''; } };

  if (input) {
    input.addEventListener('input', () => {
      const matches = matchPersonsAdmin(input.value);
      if (!matches.length) { hide(); return; }
      sug.innerHTML = matches.map(p => `
        <div class="search-result-item" data-id="${p.displayId}">
          <span class="sr-name"><b class="sr-id">(${p.displayId})</b> ${escapeHtml(shortLineageAdmin(p, 2))}</span>
        </div>`).join('');
      sug.style.display = 'block';
      sug.querySelectorAll('[data-id]').forEach(el => {
        el.addEventListener('click', () => {
          const p = personsByDisplayIdAdmin[el.dataset.id];
          if (canAddFn && !canAddFn()) { input.value = ''; hide(); return; }
          if (p && !state.some(s => String(s.id) === String(p.displayId))) {
            state.push({ id: Number(p.displayId), name: shortLineageAdmin(p, 2) });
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

// للإناث في لوحة المدير: زوج واحد فقط (حسب الجنس المختار في النموذج)
function adminEditSpouseCanAdd() {
  const female = document.querySelector('input[name="admin-edit-gender"]:checked')?.value === 'female';
  if (female) {
    const total = (adminEditSpouseLinkList ? adminEditSpouseLinkList.size() : 0)
                + (adminEditFamilyList ? adminEditFamilyList.size() : 0);
    if (total >= 1) {
      alert('للإناث يمكن إضافة زوج واحد فقط. احذف الزوج الحالي أولاً إن أردت تغييره.');
      return false;
    }
  }
  return true;
}

function refreshSpouseOriginAdmin(radioName, linkBlockId, familyBlockId) {
  const linkBlock = document.getElementById(linkBlockId);
  const famBlock = document.getElementById(familyBlockId);
  const yes = document.querySelector(`input[name="${radioName}"]:checked`)?.value === 'yes';
  if (linkBlock) linkBlock.style.display = yes ? 'block' : 'none';
  if (famBlock) famBlock.style.display = yes ? 'none' : 'block';
}
function bindSpouseOriginToggleAdmin(radioName, linkBlockId, familyBlockId) {
  document.querySelectorAll(`input[name="${radioName}"]`).forEach(r => {
    r.addEventListener('change', () => refreshSpouseOriginAdmin(radioName, linkBlockId, familyBlockId));
  });
}

// يملأ قائمة "الأم" من زوجات والد الشخص المسجّلات في الشجرة
// يملأ قائمة الأم من زوجات "الأب" المعطى مباشرةً (يُستخدم في جميع نوافذ المدير)
function fillMotherSelectAdmin(selectId, hintId, father, curMotherId, curMotherName) {
  const sel = document.getElementById(selectId);
  const hint = document.getElementById(hintId);
  if (!sel) return;
  sel.innerHTML = '<option value="">— غير محددة —</option>';
  if (!father) {
    sel.disabled = true;
    if (hint) hint.textContent = 'لا يمكن تحديد الأم: لا يوجد أب مسجّل لهذا الفرد في الشجرة.';
    return;
  }
  const links = Array.isArray(father.spouseLinks) ? father.spouseLinks : [];
  const fams = personFamiliesAdmin(father);
  if (!links.length && !fams.length) {
    sel.disabled = true;
    if (hint) hint.textContent = 'لا توجد زوجات مسجّلات لوالد هذا الفرد. أضِف زوجات الأب أولاً.';
    return;
  }
  sel.disabled = false;
  if (hint) hint.textContent = 'تُختار من زوجات والد هذا الفرد (اختيار زوجة من العائلة يُفعّل صلات القرابة تلقائياً).';
  links.forEach(w => {
    const nm = w.name || (personsByDisplayIdAdmin[String(w.id)] ? shortLineageAdmin(personsByDisplayIdAdmin[String(w.id)], 2) : '');
    const opt = document.createElement('option');
    opt.value = 'id:' + w.id;
    opt.dataset.mid = String(w.id);
    opt.dataset.mname = nm;
    opt.textContent = `من العائلة — (${w.id}) ${nm}`;
    sel.appendChild(opt);
  });
  fams.forEach(fname => {
    const label = 'من عائلة ' + fname;
    const opt = document.createElement('option');
    opt.value = 'fam:' + fname;
    opt.dataset.mid = '';
    opt.dataset.mname = label;
    opt.textContent = label;
    sel.appendChild(opt);
  });
  if (curMotherId != null) sel.value = 'id:' + curMotherId;
  else if (curMotherName) {
    const match = Array.from(sel.options).find(o => o.dataset && o.dataset.mname === curMotherName);
    if (match) sel.value = match.value;
  }
}

// نافذة تعديل المدير: الأب من parentKey الخاص بالشخص
function populateMotherOptionsAdmin(person, selectId, hintId) {
  const father = (person.parentKey && !String(person.parentKey).startsWith('v'))
    ? personsByDisplayIdAdmin[String(person.parentKey)] : null;
  fillMotherSelectAdmin(selectId, hintId, father, person.motherId, person.motherName);
}

// يقرأ اختيار الأم من قائمة select ({id, name})
function readMotherSelect(selectId) {
  const opt = document.getElementById(selectId)?.selectedOptions?.[0];
  return {
    motherId: (opt && opt.dataset.mid) ? Number(opt.dataset.mid) : null,
    motherName: (opt && opt.value) ? (opt.dataset.mname || '') : ''
  };
}

// ربط تبادلي: إضافة العضو الجديد كزوج لدى زوجاته المرتبطة من العائلة
async function applyReciprocalSpouse(memberDisplayId, memberName, spouseLinks) {
  for (const link of (spouseLinks || [])) {
    try {
      const q = await db.collection('persons').where('displayId', '==', Number(link.id)).limit(1).get();
      if (q.empty) continue;
      const ref = q.docs[0].ref;
      const existing = Array.isArray(q.docs[0].data().spouseLinks) ? q.docs[0].data().spouseLinks : [];
      if (!existing.some(s => Number(s.id) === Number(memberDisplayId))) {
        existing.push({ id: Number(memberDisplayId), name: memberName || '' });
        await ref.update({ maritalStatus: 'married', spouseLinks: existing });
      }
    } catch (e) { console.error('تعذّر الربط التبادلي مع', link, e); }
  }
}

let adminAddSpouseLinkList = null;
let rootSpouseLinkList = null;

// قيود زوج واحد للإناث في نافذتَي الإضافة
function adminAddSpouseCanAdd() {
  if (RELATION_TO_GENDER_ADMIN[selectedAdminRelationType] === 'female') {
    const total = (adminAddSpouseLinkList ? adminAddSpouseLinkList.size() : 0)
                + (adminAddFamilyList ? adminAddFamilyList.size() : 0);
    if (total >= 1) { alert('للإناث يمكن إضافة زوج واحد فقط. احذف الزوج الحالي أولاً.'); return false; }
  }
  return true;
}
function rootSpouseCanAdd() {
  const female = document.querySelector('input[name="root-gender"]:checked')?.value === 'female';
  if (female) {
    const total = (rootSpouseLinkList ? rootSpouseLinkList.size() : 0)
                + (rootFamilyList ? rootFamilyList.size() : 0);
    if (total >= 1) { alert('للإناث يمكن إضافة زوج واحد فقط. احذف الزوج الحالي أولاً.'); return false; }
  }
  return true;
}

// خيارات الأم في نافذة "إضافة قريب": الأب = الشخص المستهدف (ابن/ابنة) أو والده (أخ/أخت)
function populateAdminAddMotherOptions() {
  let father = null;
  if (selectedAdminRelationType === 'son' || selectedAdminRelationType === 'daughter') {
    father = selectedAdminTargetPerson;
  } else if (selectedAdminTargetPerson && selectedAdminTargetPerson.parentKey
             && !String(selectedAdminTargetPerson.parentKey).startsWith('v')) {
    father = personsByDisplayIdAdmin[String(selectedAdminTargetPerson.parentKey)];
  }
  fillMotherSelectAdmin('admin-add-mother', 'admin-add-mother-hint', father, null, null);
}

// خيارات الأم في نافذة "إضافة شخص مباشرة": الأب = صاحب المعرّف المُدخل في حقل الوالد
function populateRootMotherOptions() {
  const pid = document.getElementById('root-parent-id')?.value.trim();
  const father = pid ? personsByDisplayIdAdmin[String(pid)] : null;
  const hint = document.getElementById('root-mother-hint');
  if (!pid && hint) {
    const sel = document.getElementById('root-mother');
    if (sel) { sel.innerHTML = '<option value="">— غير محددة —</option>'; sel.disabled = true; }
    hint.textContent = 'أدخل معرّف الأب أولاً لعرض زوجاته المسجّلات.';
    return;
  }
  fillMotherSelectAdmin('root-mother', 'root-mother-hint', father, null, null);
}

// ضبط نصوص قسم الأزواج بحسب الجنس (مذكر: تعدد، مؤنث: زوج واحد)
function setSpouseSectionTexts(sectionLabelId, multiHintId, female) {
  const secLbl = document.getElementById(sectionLabelId);
  const multiHint = document.getElementById(multiHintId);
  if (secLbl) secLbl.textContent = female ? 'الزوج المسجّل' : 'الزوجات المسجّلات';
  if (multiHint) multiHint.textContent = female
    ? 'يمكن إضافة زوج واحد فقط: اختر «نعم» للبحث عنه في الشجرة، أو «لا» لكتابة اسم عائلته.'
    : 'أضِف كل زوجة على حدة: اختر «نعم» للبحث عنها في الشجرة، أو «لا» لكتابة اسم عائلتها.';
}
let adminEditSpouseLinkList = null;
function bindMaritalToggleAdmin(radioName, groupId) {
  const group = document.getElementById(groupId);
  if (!group) return;
  document.querySelectorAll(`input[name="${radioName}"]`).forEach(r => {
    r.addEventListener('change', () => {
      group.style.display = (r.checked && r.value === 'married') ? 'block' : 'none';
    });
  });
}
function refreshMaritalGroupAdmin(radioName, groupId) {
  const group = document.getElementById(groupId);
  if (!group) return;
  const checked = document.querySelector(`input[name="${radioName}"]:checked`);
  group.style.display = (checked && checked.value === 'married') ? 'block' : 'none';
}
function readMarital(radioName, listObj) {
  const m = document.querySelector(`input[name="${radioName}"]:checked`)?.value || 'single';
  return {
    maritalStatus: m,
    spouseFamilies: (m === 'married' && listObj) ? listObj.values() : []
  };
}

function openAdminEditModal(person) {
  selectedAdminTargetPerson = person;
  selectedAdminEditPhotoFile = null;
  document.getElementById('admin-edit-modal-title').textContent = `تعديل: ${person.firstName} (#${person.displayId})`;
  document.getElementById('admin-edit-name').value = person.firstName || '';
  const editPhoneEl = document.getElementById('admin-edit-phone');
  editPhoneEl.value = person.phone || '';
  // الحساب المُضاف لا يرى الرقم الكامل: نُظهر آخر 4 أرقام كتلميح فقط
  editPhoneEl.placeholder = (!isOwner() && person.phoneLast4)
    ? `•••• ${person.phoneLast4} — اكتب رقماً جديداً لتغييره`
    : '05xxxxxxxx';

  document.getElementById('admin-edit-photo-preview').style.display = 'none';
  document.querySelectorAll('input[name="admin-edit-gender"]').forEach(r => { r.checked = (r.value === person.gender); });
  document.querySelectorAll('input[name="admin-edit-status"]').forEach(r => { r.checked = (r.value === person.status); });

  applyMaritalLabelsAdmin(document.getElementById('admin-edit-modal'), person.gender);
  const curM = person.maritalStatus === 'married' ? 'married' : 'single';
  document.querySelectorAll('input[name="admin-edit-marital"]').forEach(r => { r.checked = (r.value === curM); });
  if (adminEditFamilyList) adminEditFamilyList.set(personFamiliesAdmin(person));
  refreshMaritalGroupAdmin('admin-edit-marital', 'admin-edit-spouse-group');

  // الزوجات من العائلة (روابط) + سؤال "من عائلة الماجد؟"
  const links = Array.isArray(person.spouseLinks) ? person.spouseLinks : [];
  document.querySelectorAll('input[name="admin-edit-spouse-in-family"]').forEach(r => { r.checked = (r.value === (links.length ? 'yes' : 'no')); });
  if (adminEditSpouseLinkList) adminEditSpouseLinkList.set(links);
  refreshSpouseOriginAdmin('admin-edit-spouse-in-family', 'admin-edit-spouse-link-block', 'admin-edit-spouse-family-block');

  // الأم
  populateMotherOptionsAdmin(person, 'admin-edit-mother', 'admin-edit-mother-hint');

  document.getElementById('admin-edit-modal').classList.add('open');
}
function closeAdminEditModal() {
  document.getElementById('admin-edit-modal').classList.remove('open');
  selectedAdminEditPhotoFile = null;
}
function handleAdminEditPhotoSelect(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  selectedAdminEditPhotoFile = file;
  const preview = document.getElementById('admin-edit-photo-preview');
  preview.src = URL.createObjectURL(file);
  preview.style.display = 'block';
}

async function submitAdminEdit(evt) {
  evt.preventDefault();
  if (!selectedAdminTargetPerson) return;

  const firstName = document.getElementById('admin-edit-name').value.trim();
  const gender = document.querySelector('input[name="admin-edit-gender"]:checked')?.value;
  const phone = document.getElementById('admin-edit-phone').value.trim();
  const status = document.querySelector('input[name="admin-edit-status"]:checked')?.value;
  // المالك يرى الرقم الحالي ويعدّله. الحساب المُضاف لا يرى الرقم، فالحقل الفارغ عنده
  // يعني «بدون تغيير» — وإلا لمُسح رقم الشخص المحفوظ عند تعديل أي حقل آخر.
  const writePhone = isOwner() || phone !== '';

  if (!firstName || !gender || !status) {
    alert('الرجاء تعبئة الحقول المطلوبة');
    return;
  }

  const btn = document.getElementById('admin-edit-submit-btn');
  btn.disabled = true;
  btn.textContent = 'جارٍ الحفظ...';

  try {
    const married = document.querySelector('input[name="admin-edit-marital"]:checked')?.value === 'married';
    const spouseLinks = married && adminEditSpouseLinkList ? adminEditSpouseLinkList.values() : [];
    const spouseFamilies = married && adminEditFamilyList ? adminEditFamilyList.values() : [];
    const motherOpt = document.getElementById('admin-edit-mother')?.selectedOptions?.[0];
    const motherId = (motherOpt && motherOpt.dataset.mid) ? Number(motherOpt.dataset.mid) : null;
    const motherName = (motherOpt && motherOpt.value) ? (motherOpt.dataset.mname || '') : '';

    const updates = {
      firstName, gender, status,
      maritalStatus: married ? 'married' : 'single',
      spouseFamilies, spouseLinks, motherId, motherName
    };
    if (writePhone) {
      updates.phoneLast4 = phoneLast4Of(phone);
      updates.phone = firebase.firestore.FieldValue.delete();   // الرقم الكامل لا يُحفظ في البيانات العامة
    }
    if (selectedAdminEditPhotoFile) {
      updates.photoURL = await resizeImageToBase64Admin(selectedAdminEditPhotoFile);
    }
    const editBatch = db.batch();
    editBatch.update(db.collection('persons').doc(selectedAdminTargetPerson.id), updates);
    if (writePhone) setPrivatePhone(editBatch, selectedAdminTargetPerson.id, phone);
    await editBatch.commit();

    // ربط تبادلي: إضافة هذا الشخص كزوج/زوجة لدى كل زوجة مرتبطة من العائلة
    for (const link of spouseLinks) {
      try {
        const wife = personsByDisplayIdAdmin[String(link.id)];
        if (!wife) continue;
        const existing = Array.isArray(wife.spouseLinks) ? wife.spouseLinks.slice() : [];
        if (!existing.some(s => Number(s.id) === Number(selectedAdminTargetPerson.displayId))) {
          existing.push({ id: Number(selectedAdminTargetPerson.displayId), name: firstName });
          await db.collection('persons').doc(wife.id).update({ maritalStatus: 'married', spouseLinks: existing });
        }
      } catch (e) { console.error('تعذّر الربط التبادلي مع', link, e); }
    }

    logAdminAction('edit', `تعديل بيانات: ${firstName} (#${selectedAdminTargetPerson.displayId})`);
    closeAdminEditModal();
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'حفظ التعديلات';
  }
}

// --- حذف مباشر ---
async function deleteAdminPerson(person) {
  try {
    const delId = Number(person.displayId);
    // تنظيف الإشارات المعلّقة: إزالة هذا الشخص من روابط الأزواج، وإفراغ الأم عند من تشير إليه
    const affected = allPersonsAdmin.filter(p => p.id !== person.id && (
      (Array.isArray(p.spouseLinks) && p.spouseLinks.some(s => Number(s.id) === delId)) ||
      Number(p.motherId) === delId
    ));
    for (const p of affected) {
      const upd = {};
      if (Array.isArray(p.spouseLinks) && p.spouseLinks.some(s => Number(s.id) === delId)) {
        upd.spouseLinks = p.spouseLinks.filter(s => Number(s.id) !== delId);
      }
      if (Number(p.motherId) === delId) { upd.motherId = null; upd.motherName = ''; }
      if (Object.keys(upd).length) await db.collection('persons').doc(p.id).update(upd);
    }

    await db.collection('persons').doc(person.id).delete();
    try { await privatePhoneRef(person.id).delete(); } catch (e) { console.error('تعذّر حذف الرقم الخاص', e); }
    logAdminAction('delete', `حذف: ${person.firstName || ''} (#${person.displayId})`);
    closeAdminNodeModal();
  } catch (err) {
    console.error(err);
    alert('حدث خطأ أثناء الحذف: ' + err.message);
  }
}

// --- نافذة إضافة قريب مباشرة ---
function openAdminQuickAddModal(person) {
  selectedAdminTargetPerson = person;
  selectedAdminRelationType = null;
  selectedAdminAddPhotoFile = null;
  adminAddedMembersThisSession = [];

  document.getElementById('admin-quick-add-title').textContent = `إضافة قريب لـ: ${person.firstName} (#${person.displayId})`;
  document.querySelectorAll('#admin-quick-add-modal .relation-choices button').forEach(b => b.classList.remove('selected'));
  document.getElementById('admin-quick-add-form').reset();
  document.getElementById('admin-quick-add-form').style.display = 'none';
  document.getElementById('admin-add-photo-preview').style.display = 'none';
  if (adminAddFamilyList) adminAddFamilyList.clear();
  if (adminAddSpouseLinkList) adminAddSpouseLinkList.clear();
  renderAdminAddedMembersList();

  document.getElementById('admin-quick-add-modal').classList.add('open');
}
function closeAdminQuickAddModal() {
  document.getElementById('admin-quick-add-modal').classList.remove('open');
  selectedAdminRelationType = null;
  selectedAdminAddPhotoFile = null;
  adminAddedMembersThisSession = [];
  renderAdminAddedMembersList();
}
function chooseAdminRelationType(type, btnEl) {
  selectedAdminRelationType = type;
  document.querySelectorAll('#admin-quick-add-modal .relation-choices button').forEach(b => b.classList.remove('selected'));
  btnEl.classList.add('selected');
  document.getElementById('admin-quick-add-form').style.display = 'block';

  const female = RELATION_TO_GENDER_ADMIN[type] === 'female';
  applyMaritalLabelsAdmin(document.getElementById('admin-quick-add-modal'), RELATION_TO_GENDER_ADMIN[type]);
  setSpouseSectionTexts('admin-add-spouse-section-label', 'admin-add-spouse-multi-hint', female);
  document.querySelectorAll('input[name="admin-add-spouse-in-family"]').forEach(r => { r.checked = (r.value === 'no'); });
  if (adminAddSpouseLinkList) adminAddSpouseLinkList.clear();
  refreshSpouseOriginAdmin('admin-add-spouse-in-family', 'admin-add-spouse-link-block', 'admin-add-spouse-family-block');
  populateAdminAddMotherOptions();
}
function handleAdminAddPhotoSelect(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  selectedAdminAddPhotoFile = file;
  const preview = document.getElementById('admin-add-photo-preview');
  preview.src = URL.createObjectURL(file);
  preview.style.display = 'block';
}
function renderAdminAddedMembersList() {
  const box = document.getElementById('admin-added-members-list');
  if (adminAddedMembersThisSession.length === 0) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'block';
  box.innerHTML = `<div class="added-members-title">تمت إضافة ${adminAddedMembersThisSession.length} فرد حتى الآن:</div>` +
    adminAddedMembersThisSession.map(m => `<div class="added-member-chip">✅ ${escapeHtml(m.name)} <span>(${escapeHtml(RELATION_LABELS_AR[m.relation] || m.relation)})</span></div>`).join('');
}

async function submitAdminQuickAdd(evt) {
  evt.preventDefault();
  if (!selectedAdminTargetPerson || !selectedAdminRelationType) {
    alert('الرجاء اختيار نوع القرابة أولاً');
    return;
  }
  const firstName = document.getElementById('admin-add-name').value.trim();
  const phone = document.getElementById('admin-add-phone').value.trim();
  const status = document.querySelector('input[name="admin-add-status"]:checked')?.value || 'alive';
  const gender = RELATION_TO_GENDER_ADMIN[selectedAdminRelationType];

  if (!firstName) {
    alert('الرجاء إدخال الاسم');
    return;
  }
  const dupParentKey = (selectedAdminRelationType === 'son' || selectedAdminRelationType === 'daughter')
    ? String(selectedAdminTargetPerson.displayId) : String(selectedAdminTargetPerson.parentKey);
  if (!confirmNotDuplicateAdmin(dupParentKey, firstName)) return;

  const btn = document.getElementById('admin-quick-add-submit-btn');
  btn.disabled = true;
  btn.textContent = 'جارٍ الحفظ...';

  try {
    let photoURL = '';
    if (selectedAdminAddPhotoFile) {
      photoURL = await resizeImageToBase64Admin(selectedAdminAddPhotoFile);
    }

    let parentKey;
    if (selectedAdminRelationType === 'son' || selectedAdminRelationType === 'daughter') {
      parentKey = String(selectedAdminTargetPerson.displayId);
    } else {
      parentKey = String(selectedAdminTargetPerson.parentKey);
    }

    const married = document.querySelector('input[name="admin-add-marital"]:checked')?.value === 'married';
    const spouseFamilies = married && adminAddFamilyList ? adminAddFamilyList.values() : [];
    const spouseLinks = married && adminAddSpouseLinkList ? adminAddSpouseLinkList.values() : [];
    const { motherId, motherName } = readMotherSelect('admin-add-mother');

    let createdId = null;
    const counterRef = db.collection('meta').doc('counter');
    await db.runTransaction(async (tx) => {
      const counterSnap = await tx.get(counterRef);
      const lastId = counterSnap.exists ? (counterSnap.data().lastId || 0) : 0;
      const newId = lastId + 1;
      createdId = newId;

      const personRef = db.collection('persons').doc();
      setPrivatePhone(tx, personRef.id, phone);
      tx.set(personRef, {
        displayId: newId,
        firstName, gender, phoneLast4: phoneLast4Of(phone), status, photoURL,
        maritalStatus: married ? 'married' : 'single',
        spouseFamilies, spouseLinks, motherId, motherName,
        parentKey,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      tx.set(counterRef, { lastId: newId }, { merge: true });
    });

    if (married && spouseLinks.length) await applyReciprocalSpouse(createdId, firstName, spouseLinks);

    logAdminAction('add', `إضافة مباشرة: ${firstName} (#${createdId}) — ${selectedAdminRelationType} لـ ${selectedAdminTargetPerson.firstName || ''} (#${selectedAdminTargetPerson.displayId})`);
    adminAddedMembersThisSession.push({ name: firstName, relation: selectedAdminRelationType });
    renderAdminAddedMembersList();

    document.getElementById('admin-add-name').value = '';
    document.getElementById('admin-add-phone').value = '';
    document.getElementById('admin-add-photo-input').value = '';
    document.getElementById('admin-add-photo-preview').style.display = 'none';
    if (adminAddFamilyList) adminAddFamilyList.clear();
    if (adminAddSpouseLinkList) adminAddSpouseLinkList.clear();
    document.querySelectorAll('input[name="admin-add-spouse-in-family"]').forEach(r => { r.checked = (r.value === 'no'); });
    refreshSpouseOriginAdmin('admin-add-spouse-in-family', 'admin-add-spouse-link-block', 'admin-add-spouse-family-block');
    refreshMaritalGroupAdmin('admin-add-marital', 'admin-add-spouse-group');
    populateAdminAddMotherOptions();
    selectedAdminAddPhotoFile = null;
    document.getElementById('admin-add-name').focus();
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '➕ حفظ وإضافة التالي';
  }
}

function renderPersonsList(list) {
  const container = document.getElementById('persons-list');
  if (list.length === 0) {
    container.innerHTML = '<div class="empty-state">لا يوجد أشخاص بعد</div>';
    return;
  }
  const byId = personsByDisplayIdAdmin;
  const kidsCount = {};
  allPersonsAdmin.forEach(k => { if (k.parentKey) kidsCount[String(k.parentKey)] = (kidsCount[String(k.parentKey)] || 0) + 1; });
  const idTag = id => `<i class="pt-id">${Number(id)}</i>`;
  const motherCell = p => {
    const m = p.motherId != null && p.motherId !== '' ? byId[String(p.motherId)] : null;
    if (m) return `${escapeHtml(m.firstName || '')} ${idTag(m.displayId)}`;
    return p.motherName ? escapeHtml(p.motherName) : '<span class="pt-empty">—</span>';
  };
  const spouseCell = p => {
    const links = (Array.isArray(p.spouseLinks) ? p.spouseLinks : []).map(l => `${escapeHtml(l.name || (byId[String(l.id)] || {}).firstName || '')} ${idTag(l.id)}`);
    const fams = personFamiliesAdmin(p).map(f => 'من ' + escapeHtml(f));
    const all = links.concat(fams);
    return all.length ? all.join('<br>') : '<span class="pt-empty">—</span>';
  };
  container.innerHTML = `
    <div class="pt-count">عدد السجلات: <b>${list.length}</b></div>
    <table class="persons-table pt-full">
      <thead><tr>
        <th>المعرّف</th><th>إجراء</th><th>الصورة</th><th>الاسم</th><th>الجنس</th><th>الحالة</th><th>الحالة الاجتماعية</th>
        <th>الزوج / الزوجات</th><th>الأب</th><th>الأم</th><th>الأبناء</th><th>الجوال</th>
      </tr></thead>
      <tbody>
        ${list.map(p => {
          const female = p.gender === 'female';
          const father = isNumericParent(p.parentKey) ? byId[String(p.parentKey)] : null;
          const photo = safeImgSrc(p.photoURL);
          const kids = kidsCount[String(p.displayId)] || 0;
          return `
          <tr class="${p.status === 'death' ? 'pt-dead' : ''}">
            <td><b>${Number(p.displayId)}</b></td>
            <td class="pt-actions">
              <button class="btn btn-secondary btn-sm" data-edit-person="${p.id}" title="تعديل">✏️</button>
              <button class="btn btn-sm pt-del" data-del-person="${p.id}" title="حذف">🗑️</button>
            </td>
            <td>${photo ? `<img class="pt-photo" src="${photo}" alt="">` : '<span class="pt-empty">—</span>'}</td>
            <td class="pt-name"><b>${escapeHtml(p.firstName)}</b> <span class="pf-lineage">${escapeHtml(ancestorsOfAdmin(p, 3).map(a => a.firstName).filter(Boolean).join(' '))}</span></td>
            <td>${GENDER_LABELS_AR[p.gender] || ''}</td>
            <td>${p.status === 'death' ? `<span class="pf-badge pt-badge-dead">${female ? 'متوفاة' : 'متوفى'}</span>` : `<span class="pf-badge pt-badge-alive">حي</span>`}</td>
            <td>${isMarriedAdmin(p)
              ? `<span class="pf-badge pf-married">${female ? 'متزوجة' : 'متزوج'}</span>`
              : `<span class="pf-badge pf-single">${female ? 'غير متزوجة' : 'غير متزوج'}</span>`}</td>
            <td class="pt-wrap">${spouseCell(p)}</td>
            <td class="pt-nowrap">${father ? `${escapeHtml(father.firstName || '')} ${idTag(father.displayId)}` : '<span class="pt-empty">رأس فرع</span>'}</td>
            <td class="pt-wrap">${motherCell(p)}</td>
            <td>${kids ? `<b>${kids}</b>` : '<span class="pt-empty">0</span>'}</td>
            <td dir="ltr" class="pt-phone">${escapeHtml(personPhoneForViewer(p) || '—')}</td>
          </tr>
        `;}).join('')}
      </tbody>
    </table>
  `;
  container.querySelectorAll('[data-edit-person]').forEach(btn => {
    btn.addEventListener('click', () => {
      const person = allPersonsAdmin.find(x => x.id === btn.dataset.editPerson);
      if (person) openAdminEditModal(person);
    });
  });
  container.querySelectorAll('[data-del-person]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const person = allPersonsAdmin.find(x => x.id === btn.dataset.delPerson);
      if (!person) return;
      const kids = allPersonsAdmin.filter(k => String(k.parentKey) === String(person.displayId)).length;
      if (kids) { alert(`لا يمكن حذف ${person.firstName} (${person.displayId}) لأن له ${kids} من الأبناء مسجّلين تحته.\nاحذف أبناءه أولاً أو انقلهم لأب آخر من «تعديل».`); return; }
      if (!confirm(`حذف «${person.firstName}» (${person.displayId}) نهائياً من الشجرة؟\nلا يمكن التراجع عن هذا.`)) return;
      btn.disabled = true;
      await deleteAdminPerson(person);
    });
  });
}

// ---------------------------------------------------------------------
// تصفية جدول «كل الأشخاص»: بحث بالمعرّف أو الاسم + الجنس + الحالة الاجتماعية + الحالة
// ---------------------------------------------------------------------
// آخر 4 أرقام تُحفظ دائماً مع الرقم الكامل، فوجودها يكفي — حتى قبل وصول الأرقام الخاصة للمالك
function hasPhoneAdmin(p) {
  return String(p.phone || '').replace(/\D/g, '').length >= 5 || !!p.phoneLast4;
}
function isMarriedAdmin(p) {
  return p.maritalStatus === 'married'
    || (Array.isArray(p.spouseLinks) && p.spouseLinks.length > 0)
    || (Array.isArray(p.spouseFamilies) && p.spouseFamilies.filter(Boolean).length > 0);
}
// وصف التصفية الحالية (لاسم الملف وسجل النشاط)
function describePersonsFilter() {
  const parts = [];
  const q = (document.getElementById('pf-search')?.value || '').trim();
  const sel = id => { const el = document.getElementById(id); return el && el.value ? el.options[el.selectedIndex].text : ''; };
  if (q) parts.push(q);
  [sel('pf-gender'), sel('pf-marital'), sel('pf-status'), sel('pf-phone')].forEach(t => { if (t) parts.push(t); });
  return parts.join(' - ');
}
async function exportFilteredPersonsXlsx(btnEl) {
  const list = filteredPersonsAdmin;
  if (!list.length) { alert('لا يوجد أشخاص في الجدول لتصديرهم.'); return; }
  const original = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'جارٍ التجهيز...'; }
  try {
    await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const XLSX = window.XLSX;
    const header = ['المعرّف', 'الاسم الأول', 'اسم الأب', 'اسم الجد', 'الاسم الكامل', 'الجنس', 'الحالة الاجتماعية',
                    'عائلة الزوج/الزوجة', 'الزوج/الزوجة من العائلة', 'الأم', 'رقم التواصل', 'الحالة'];
    const rows = list.map(p => {
      const anc = ancestorsOfAdmin(p, 2);
      const female = p.gender === 'female';
      return {
        'المعرّف': p.displayId,
        'الاسم الأول': p.firstName || '',
        'اسم الأب': (anc[0] && anc[0].firstName) || '',
        'اسم الجد': (anc[1] && anc[1].firstName) || '',
        'الاسم الكامل': [p.firstName].concat(ancestorsOfAdmin(p).map(a => a.firstName)).filter(Boolean).join(' '),
        'الجنس': GENDER_LABELS_AR[p.gender] || '',
        'الحالة الاجتماعية': isMarriedAdmin(p) ? (female ? 'متزوجة' : 'متزوج') : (female ? 'غير متزوجة' : 'غير متزوج'),
        'عائلة الزوج/الزوجة': (Array.isArray(p.spouseFamilies) ? p.spouseFamilies.filter(Boolean) : []).join('، '),
        'الزوج/الزوجة من العائلة': (Array.isArray(p.spouseLinks) ? p.spouseLinks : []).map(l => `(${l.id}) ${l.name || ''}`.trim()).join('، '),
        'الأم': motherDisplay(p.motherId, p.motherName) === 'لا يوجد' ? '' : motherDisplay(p.motherId, p.motherName),
        'رقم التواصل': p.phone || '',
        'الحالة': STATUS_LABELS_AR[p.status] || p.status || ''
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows, { header });
    ws['!cols'] = [{ wch: 8 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 40 }, { wch: 7 }, { wch: 14 },
                   { wch: 22 }, { wch: 24 }, { wch: 20 }, { wch: 15 }, { wch: 22 }, { wch: 14 }];
    ws['!views'] = [{ RTL: true }];
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: header.length - 1 } }) };
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'الأشخاص');
    const filt = describePersonsFilter();
    const stamp = new Date().toISOString().slice(0, 10);
    // اسم الملف بالإنجليزية لأن بعض المتصفحات تستبدل الأسماء العربية بـ «download»
    XLSX.writeFile(wb, `almajed-persons_${stamp}${filt ? '_filtered' : ''}.xlsx`);
    logAdminAction('export', `تصدير Excel لـ ${rows.length} فرد${filt ? ' (تصفية: ' + filt + ')' : ''}`);
  } catch (err) {
    console.error(err);
    alert('تعذّر إنشاء ملف Excel: ' + err.message);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = original; }
  }
}

// الاسم الأول ثم الأب ثم الجد (مثل: «حسن علي أحمد»)
function matchNameTokensAdmin(p, tokens) {
  const names = [p.firstName].concat(ancestorsOfAdmin(p, tokens.length - 1).map(a => a.firstName));
  return tokens.every((t, i) => names[i] && normalizeArabic(names[i]).includes(t));
}
let filteredPersonsAdmin = [];   // ما يظهر حالياً في الجدول بعد التصفية (يُصدَّر إلى Excel)
function applyPersonsFilter() {
  const q = (document.getElementById('pf-search')?.value || '').trim();
  const g = document.getElementById('pf-gender')?.value || '';
  const m = document.getElementById('pf-marital')?.value || '';
  const st = document.getElementById('pf-status')?.value || '';
  const ph = document.getElementById('pf-phone')?.value || '';
  let list = allPersonsAdmin;
  if (q) {
    if (/^\d+$/.test(q)) list = list.filter(p => String(p.displayId) === q);
    else {
      const tokens = normalizeArabic(q).split(' ').filter(Boolean).slice(0, 3);
      list = list.filter(p => p.firstName && matchNameTokensAdmin(p, tokens));
    }
  }
  if (g) list = list.filter(p => p.gender === g);
  if (m) list = list.filter(p => (m === 'married') === isMarriedAdmin(p));
  if (st) list = list.filter(p => p.status === st);
  if (ph) list = list.filter(p => (ph === 'yes') === hasPhoneAdmin(p));
  filteredPersonsAdmin = list;
  const countEl = document.getElementById('pf-count');
  if (countEl) countEl.textContent = (list.length === allPersonsAdmin.length)
    ? `عدد الأفراد: ${allPersonsAdmin.length}`
    : `عرض ${list.length} من ${allPersonsAdmin.length}`;
  if (!list.length && allPersonsAdmin.length) {
    document.getElementById('persons-list').innerHTML = '<div class="empty-state">لا يوجد أشخاص مطابقون للتصفية.</div>';
    return;
  }
  renderPersonsList(list);
}

// سلسلة الآباء في لوحة التحكم (مطابقة لمنطق الصفحة الرئيسية)
function adminPersonsById() {
  const map = {};
  allPersonsAdmin.forEach(p => { map[String(p.displayId)] = p; });
  return map;
}
function ancestorsOfAdmin(person, limit) {
  const byId = adminPersonsById();
  const chain = [];
  const seen = new Set([String(person.displayId)]);
  let cur = person;
  const max = limit || 60;
  while (chain.length < max) {
    const pk = String(cur.parentKey || '');
    if (!pk || pk.startsWith('v')) break;
    const parent = byId[pk];
    if (!parent || seen.has(String(parent.displayId))) break;
    seen.add(String(parent.displayId));
    chain.push(parent);
    cur = parent;
  }
  return chain;
}
function shortLineageAdmin(person, depth) {
  return [person.firstName]
    .concat(ancestorsOfAdmin(person, depth || 2).map(a => a.firstName))
    .filter(Boolean).join(' ');
}

// بحث بالنسب: الكلمة الأولى = الاسم، الثانية = الأب، الثالثة = الجد (حتى 3)
function nameSearchTokensAdmin(query) {
  return normalizeArabic(query).split(' ').filter(Boolean).slice(0, 3);
}
function matchByNameTokensAdmin(person, tokens) {
  if (!tokens.length) return false;
  const names = [person.firstName].concat(ancestorsOfAdmin(person, tokens.length - 1).map(a => a.firstName));
  for (let i = 0; i < tokens.length; i++) {
    if (!names[i] || !normalizeArabic(names[i]).includes(tokens[i])) return false;
  }
  return true;
}

// البحث داخل شجرة العائلة بالاسم أو بالمعرّف: فتح الفروع فوق الشخص ثم التمرير إليه وإبرازه
function focusAdminTreeNode(displayId) {
  const el = document.getElementById('admin-person-node-' + displayId);
  if (!el) return false;
  // فتح كل الفروع المطويّة فوق الشخص حتى يظهر
  let li = el.closest('li');
  while (li) {
    li.classList.remove('collapsed');
    const parent = li.parentElement;
    li = parent ? parent.closest('li') : null;
  }
  setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }), 60);
  el.classList.add('highlighted');
  setTimeout(() => el.classList.remove('highlighted'), 2500);
  return true;
}

function handleAdminTreeSearch(evt) {
  evt.preventDefault();
  const box = document.getElementById('admin-tree-search-results');
  const term = document.getElementById('admin-tree-search-input').value.trim();
  if (box) { box.innerHTML = ''; box.style.display = 'none'; }
  if (!term) return;

  let matches;
  if (/^\d+$/.test(term)) {
    matches = allPersonsAdmin.filter(p => String(p.displayId) === term);
  } else {
    const tokens = nameSearchTokensAdmin(term);
    matches = tokens.length ? allPersonsAdmin.filter(p => p.firstName && matchByNameTokensAdmin(p, tokens)) : [];
  }

  if (!box) {
    if (matches.length) focusAdminTreeNode(matches[0].displayId);
    return;
  }

  if (matches.length === 0) {
    box.innerHTML = '<div class="search-no-results">لا توجد نتائج مطابقة</div>';
    box.style.display = 'block';
    return;
  }

  // نفس شكل الصفحة الرئيسية: (المعرّف) الاسم - الأب - الجد
  box.innerHTML = matches.map(p => `
    <div class="search-result-item" data-goto="${p.displayId}">
      <img src="${safeImgSrc(p.photoURL, defaultAvatarAdmin(p.gender))}" alt="">
      <span class="sr-name"><b class="sr-id">(${p.displayId})</b> ${escapeHtml(shortLineageAdmin(p, 2))}</span>
    </div>
  `).join('');
  box.style.display = 'block';

  box.querySelectorAll('[data-goto]').forEach(el => {
    el.addEventListener('click', () => {
      focusAdminTreeNode(el.dataset.goto);
      box.style.display = 'none';
      box.innerHTML = '';
    });
  });
}

// ---------------------------------------------------------------------
// إضافة شخص مباشرة (بدون مراجعة) - لبدء الشجرة أو إضافة فرع مستقل
// ---------------------------------------------------------------------
function openRootModal() {
  document.getElementById('root-add-form').reset();
  document.getElementById('root-photo-preview').style.display = 'none';
  selectedRootPhotoFile = null;

  // إعادة ضبط قسم الأزواج والأم
  if (rootFamilyList) rootFamilyList.clear();
  if (rootSpouseLinkList) rootSpouseLinkList.clear();
  document.querySelectorAll('input[name="root-spouse-in-family"]').forEach(r => { r.checked = (r.value === 'no'); });
  refreshSpouseOriginAdmin('root-spouse-in-family', 'root-spouse-link-block', 'root-spouse-family-block');
  refreshMaritalGroupAdmin('root-marital', 'root-spouse-group');
  setSpouseSectionTexts('root-spouse-section-label', 'root-spouse-multi-hint', false);
  populateRootMotherOptions();
  document.getElementById('root-modal').classList.add('open');
}
function closeRootModal() {
  document.getElementById('root-modal').classList.remove('open');
}

/**
 * يصغّر الصورة داخل المتصفح ويحوّلها إلى نص Base64 لتخزينها مباشرة في Firestore
 * (بدون الحاجة لخدمة تخزين ملفات منفصلة أو ترقية خطة Firebase المدفوعة)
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

function handleRootPhotoSelect(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  selectedRootPhotoFile = file;
  const preview = document.getElementById('root-photo-preview');
  preview.src = URL.createObjectURL(file);
  preview.style.display = 'block';
}

async function submitRootPerson(evt) {
  evt.preventDefault();
  const firstName = document.getElementById('root-first-name').value.trim();
  const gender = document.querySelector('input[name="root-gender"]:checked')?.value;
  const phone = document.getElementById('root-phone').value.trim();
  const status = document.querySelector('input[name="root-status"]:checked')?.value;
  const parentIdRaw = document.getElementById('root-parent-id').value.trim();

  if (!firstName || !gender || !status) {
    alert('الرجاء تعبئة الحقول المطلوبة');
    return;
  }
  if (parentIdRaw && !confirmNotDuplicateAdmin(parentIdRaw, firstName)) return;

  const btn = document.getElementById('root-submit-btn');
  btn.disabled = true;
  btn.textContent = 'جارٍ الحفظ...';

  try {
    let photoURL = '';
    if (selectedRootPhotoFile) {
      photoURL = await resizeImageToBase64(selectedRootPhotoFile);
    }

    // إذا حُدد معرّف أب/شخص مستهدف يُربط به مباشرة كابن/ابنة، وإلا يُنشأ كجذر مستقل جديد
    const married = document.querySelector('input[name="root-marital"]:checked')?.value === 'married';
    const spouseFamilies = married && rootFamilyList ? rootFamilyList.values() : [];
    const spouseLinks = married && rootSpouseLinkList ? rootSpouseLinkList.values() : [];
    const { motherId, motherName } = readMotherSelect('root-mother');

    let createdId = null;
    const counterRef = db.collection('meta').doc('counter');

    await db.runTransaction(async (tx) => {
      const counterSnap = await tx.get(counterRef);
      const lastId = counterSnap.exists ? (counterSnap.data().lastId || 0) : 0;
      const newId = lastId + 1;
      createdId = newId;

      let parentKey;
      if (parentIdRaw) {
        parentKey = parentIdRaw; // يصبح ابناً/ابنة لهذا الشخص مباشرة
      } else {
        parentKey = 'v' + newId; // جذر مستقل جديد
      }

      const personRef = db.collection('persons').doc();
      setPrivatePhone(tx, personRef.id, phone);
      tx.set(personRef, {
        displayId: newId,
        firstName, gender, phoneLast4: phoneLast4Of(phone), status, photoURL, parentKey,
        maritalStatus: married ? 'married' : 'single',
        spouseFamilies, spouseLinks, motherId, motherName,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      tx.set(counterRef, { lastId: newId }, { merge: true });
    });

    if (married && spouseLinks.length) await applyReciprocalSpouse(createdId, firstName, spouseLinks);

    logAdminAction('add', `إضافة مباشرة: ${firstName} (#${createdId})${parentIdRaw ? ' — ابن/ابنة لـ #' + parentIdRaw : ' — جذر مستقل'}`);
    closeRootModal();
  } catch (err) {
    console.error(err);
    alert('حدث خطأ: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'حفظ';
  }
}

// ---------------------------------------------------------------------
// أدوات مساعدة
// ---------------------------------------------------------------------
function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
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

// ---------------------------------------------------------------------
// حفظ الشجرة كاملة كملف PDF
// ---------------------------------------------------------------------
function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('تعذر تحميل ' + src));
    document.head.appendChild(s);
  });
}

// ---------------------------------------------------------------------
// تكبير/تصغير شجرة المدير + السحب باليد
// ---------------------------------------------------------------------
let adminTreeZoom = 0.5;
function applyAdminTreeZoom() {
  const forest = document.getElementById('admin-tree-forest');
  if (forest) forest.style.zoom = adminTreeZoom;
  const lbl = document.getElementById('admin-zoom-level');
  if (lbl) lbl.textContent = Math.round(adminTreeZoom * 100) + '%';
}
function setAdminTreeZoom(z) {
  const vp = document.getElementById('admin-tree-viewport');
  const oldZoom = adminTreeZoom;
  const newZoom = Math.min(3, Math.max(0.1, Math.round(z * 100) / 100));
  if (newZoom === oldZoom) return;

  // نحفظ النقطة التي ينظر إليها المستخدم حتى لا تقفز الشجرة عند التكبير
  let cx = null, cy = null;
  if (vp && vp.clientWidth) {
    cx = (vp.scrollLeft + vp.clientWidth / 2) / oldZoom;
    cy = (vp.scrollTop + vp.clientHeight / 2) / oldZoom;
  }

  adminTreeZoom = newZoom;
  applyAdminTreeZoom();

  if (cx === null) return;
  const restore = () => {
    vp.scrollLeft = cx * adminTreeZoom - vp.clientWidth / 2;
    vp.scrollTop  = cy * adminTreeZoom - vp.clientHeight / 2;
  };
  restore();
  requestAnimationFrame(restore);
}
function fitAdminTreeToViewport() {
  const vp = document.getElementById('admin-tree-viewport');
  const forest = document.getElementById('admin-tree-forest');
  if (!vp || !forest) return;
  const prev = forest.style.zoom;
  forest.style.zoom = 1;
  const contentW = forest.scrollWidth, contentH = forest.scrollHeight;
  forest.style.zoom = prev;
  if (!contentW || !contentH) return;

  // إن لم يكن للإطار مقاس بعد (تبويب مخفي مثلاً) نرجع لمقاس النافذة
  const vpW = vp.clientWidth || window.innerWidth || 0;
  const vpH = vp.clientHeight || Math.round((window.innerHeight || 0) * 0.72);
  if (vpW < 50 || vpH < 50) return;

  setAdminTreeZoom(Math.min(vpW / contentW, vpH / contentH) * 0.97);
  vp.scrollLeft = 0; vp.scrollTop = 0;
}

// توسيط صاحب المعرّف 1 أفقياً داخل إطار شجرة المدير
let adminTreeCenteredOnce = false;
function centerAdminTreeOnRoot() {
  const vp = document.getElementById('admin-tree-viewport');
  if (!vp || !vp.clientWidth) return false;
  const root = document.getElementById('admin-person-node-1') || vp.querySelector('.person-node');
  if (!root || !root.getBoundingClientRect().width) return false;
  const vpRect = vp.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  const rootCenter = (rootRect.left - vpRect.left) + vp.scrollLeft + rootRect.width / 2;
  vp.scrollLeft = rootCenter - vp.clientWidth / 2;
  vp.scrollTop = 0;
  adminTreeCenteredOnce = true;
  return true;
}

function centerAdminTreeOnRootSoon() {
  let tries = 0;
  const attempt = () => {
    if (centerAdminTreeOnRoot()) return;
    if (++tries > 15) return;
    setTimeout(attempt, 120);
  };
  requestAnimationFrame(attempt);
}

let adminTreeJustDragged = false;
function enableAdminTreePan(vp) {
  if (!vp || vp.dataset.panReady === '1') return;
  vp.dataset.panReady = '1';

  let down = false, moved = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;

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
    if (moved) { vp.scrollLeft = startLeft - dx; vp.scrollTop = startTop - dy; e.preventDefault(); }
  });
  const endPan = () => {
    if (!down) return;
    down = false;
    adminTreeJustDragged = moved;
    vp.classList.remove('panning');
  };
  vp.addEventListener('pointerup', endPan);
  vp.addEventListener('pointercancel', endPan);
  vp.addEventListener('pointerleave', endPan);

  vp.addEventListener('click', e => {
    if (adminTreeJustDragged) { e.stopPropagation(); e.preventDefault(); adminTreeJustDragged = false; }
  }, true);

  vp.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setAdminTreeZoom(adminTreeZoom * (e.deltaY < 0 ? 1.12 : 0.89));
  }, { passive: false });

  let pinchStartDist = 0, pinchStartZoom = 1;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  vp.addEventListener('touchstart', e => {
    if (e.touches.length === 2) { pinchStartDist = dist(e.touches); pinchStartZoom = adminTreeZoom; }
  }, { passive: true });
  vp.addEventListener('touchmove', e => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      setAdminTreeZoom(pinchStartZoom * (dist(e.touches) / pinchStartDist));
    }
  }, { passive: false });
  vp.addEventListener('touchend', () => { pinchStartDist = 0; }, { passive: true });
}

// ---------------------------------------------------------------------
// نسخة احتياطية: تنزيل كل البيانات كملف يمكن الرجوع إليه
// ---------------------------------------------------------------------
async function downloadBackup(btnEl) {
  const original = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'جارٍ التجهيز...'; }
  try {
    const snap = await db.collection('persons').get();
    const privSnap = await db.collection(PRIVATE_COLLECTION).get();
    const privPhones = {};
    privSnap.forEach(d => { privPhones[d.id] = d.data().phone || ''; });
    const people = [];
    snap.forEach(d => {
      const data = d.data();
      people.push({ docId: d.id, ...data, phone: privPhones[d.id] || data.phone || '' });
    });
    people.sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0));

    const counterSnap = await db.collection('meta').doc('counter').get();
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');

    // (1) ملف JSON كامل — يصلح للاسترجاع الكامل لاحقاً
    const full = {
      exportedAt: new Date().toISOString(),
      count: people.length,
      counter: counterSnap.exists ? counterSnap.data() : null,
      persons: people
    };
    downloadFile(JSON.stringify(full, null, 1),
      'نسخة_احتياطية_' + stamp + '.json', 'application/json');

    // (2) ملف CSV للقراءة في Excel (بدون الصور حتى يبقى خفيفاً)
    const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const head = ['displayId','firstName','gender','status','phone','parentKey','maritalStatus','spouseFamilies'];
    const rows = [head.join(',')].concat(people.map(p => [
      p.displayId, p.firstName, p.gender, p.status, p.phone, p.parentKey,
      p.maritalStatus, (p.spouseFamilies || []).join(' | ')
    ].map(esc).join(',')));
    // BOM حتى تظهر العربية صحيحة في Excel
    downloadFile('\ufeff' + rows.join('\r\n'),
      'نسخة_احتياطية_' + stamp + '.csv', 'text/csv;charset=utf-8');

    try {
      await db.collection('meta').doc('backup').set({
        lastAt: firebase.firestore.FieldValue.serverTimestamp(),
        by: (auth.currentUser && auth.currentUser.email) || '',
        count: people.length
      }, { merge: true });
    } catch (e) { console.warn('تعذّر حفظ وقت النسخة الاحتياطية:', e); }
    logAdminAction('backup', 'تنزيل نسخة احتياطية (' + people.length + ' فرد)');
    checkBackupReminder();

    alert('تم تنزيل ملفين:\n• JSON يحتوي كل البيانات والصور (للاسترجاع)\n• CSV لفتحه في Excel\n\nعدد الأفراد: ' + people.length + '\nاحفظهما في مكان آمن.');
  } catch (err) {
    console.error(err);
    alert('تعذر إنشاء النسخة الاحتياطية: ' + err.message);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = original; }
  }
}

function downloadFile(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------------------------------------------------------------------
// إعادة ترقيم المعرّفات لتبدأ من 1 بدون فجوات
// ---------------------------------------------------------------------
async function renumberAllIds(btnEl) {
  if (allPersonsAdmin.length === 0) { alert('لا يوجد أفراد لإعادة ترقيمهم.'); return; }

  const count = allPersonsAdmin.length;
  const ok = confirm(
    'سيتم إعادة ترقيم المعرّفات لتصبح متسلسلة من 1 إلى ' + count + ' بدون أي فراغات، مع الحفاظ على الترتيب الحالي للأشخاص.\n' +
    'يملأ هذا الإجراء أي أرقام فارغة (نتجت عن حذف أشخاص) دون تغيير ترتيب بقية الأفراد.\n\n' +
    'سيتم تحديث جميع الروابط تلقائياً: الآباء، الأبناء، الأزواج المرتبطون من العائلة، والأمهات.\n' +
    '⚠️ تنبيه للسلامة: أي رابط كان يشير إلى شخص محذوف سابقاً سيُزال. يُنصح بمراجعة الروابط بعد الترقيم.\n' +
    'لا يمكن التراجع عن هذا الإجراء — يُفضّل تنفيذه بعد الانتهاء من إدخال جميع الأفراد.\n\n' +
    'بضغطك «موافق» فأنت المسؤول عن هذا الإجراء. هل تريد المتابعة؟'
  );
  if (!ok) return;

  const original = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'جارٍ إعادة الترقيم...'; }

  try {
    // نقرأ نسخة طازجة ومرتبة حتى لا نعتمد على حالة الشاشة
    const snap = await db.collection('persons').get();
    const people = [];
    snap.forEach(doc => people.push({ id: doc.id, ...doc.data() }));
    people.sort((a, b) => (Number(a.displayId) || 0) - (Number(b.displayId) || 0));

    // ترقيم متسلسل بلا أي فراغات مع الحفاظ التام على الترتيب الحالي:
    // الأفراد مُرتَّبون تصاعدياً بمعرّفاتهم الحالية (السطر أعلاه)، فنُعطي كل فرد رقماً
    // متتابعاً 1..N بحسب ترتيبه الحالي — هذا يملأ أي فجوات نتجت عن الحذف دون تغيير
    // ترتيب الأشخاص أو نقل أرقامهم بشكل كبير. مضمون: لا يبقى أي رقم فارغ.
    const idMap = {};
    people.forEach((p, i) => { idMap[String(p.displayId)] = i + 1; });

    let orphans = 0;
    const updates = people.map((p) => {
      const newId = idMap[String(p.displayId)];
      const oldKey = String(p.parentKey || '');
      let newParentKey;
      if (oldKey.startsWith('v')) {
        // جذر مستقل: يبقى جذراً بمعرّفه الجديد
        newParentKey = 'v' + newId;
      } else if (idMap[oldKey] !== undefined) {
        newParentKey = String(idMap[oldKey]);
      } else {
        // والد محذوف: نحوّله إلى جذر مستقل بدل أن يختفي من الشجرة
        newParentKey = 'v' + newId;
        orphans++;
      }

      // إعادة تعيين روابط الأزواج من العائلة إلى المعرّفات الجديدة (وإزالة روابط المحذوفين)
      const newSpouseLinks = Array.isArray(p.spouseLinks)
        ? p.spouseLinks.map(s => {
            const nm = idMap[String(s.id)];
            return nm !== undefined ? { id: nm, name: s.name || '' } : null;
          }).filter(Boolean)
        : [];
      // إعادة تعيين معرّف الأم (وإزالته إن كانت محذوفة)
      const newMotherId = (p.motherId != null && idMap[String(p.motherId)] !== undefined)
        ? idMap[String(p.motherId)] : null;

      return { docId: p.id, displayId: newId, parentKey: newParentKey, spouseLinks: newSpouseLinks, motherId: newMotherId };
    });

    // Firestore يسمح بحد أقصى 500 عملية لكل دفعة
    const CHUNK = 400;
    for (let i = 0; i < updates.length; i += CHUNK) {
      const batch = db.batch();
      updates.slice(i, i + CHUNK).forEach(u => {
        batch.update(db.collection('persons').doc(u.docId), {
          displayId: u.displayId,
          parentKey: u.parentKey,
          spouseLinks: u.spouseLinks,
          motherId: u.motherId
        });
      });
      await batch.commit();
    }

    await db.collection('meta').doc('counter').set({ lastId: updates.length }, { merge: true });
    logAdminAction('renumber', 'إعادة ترقيم المعرّفات: ' + updates.length + ' فرد' + (orphans ? ' (' + orphans + ' أصبحوا جذوراً مستقلة)' : ''));

    alert(
      'تمت إعادة الترقيم بنجاح ✅\n' +
      'عدد الأفراد: ' + updates.length + ' (المعرّفات الآن من 1 إلى ' + updates.length + ')' +
      (orphans ? '\nتنبيه: ' + orphans + ' فرد كان والدهم محذوفاً فأصبحوا جذوراً مستقلة.' : '')
    );
  } catch (err) {
    console.error(err);
    alert('حدث خطأ أثناء إعادة الترقيم: ' + err.message);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = original; }
  }
}

// نضمن اكتمال تحميل كل صور الأفراد قبل الالتقاط حتى تظهر في ملف PDF
function waitForTreeImages(container) {
  const imgs = Array.from(container.querySelectorAll('img'));
  return Promise.all(imgs.map(img => {
    if (img.complete && img.naturalWidth > 0) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => resolve();
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
      setTimeout(done, 8000); // لا نعلّق التصدير بسبب صورة واحدة
    });
  }));
}

async function saveTreeAsPdf(btnEl) {
  const el = document.getElementById('admin-tree-forest');
  if (!el || allPersonsAdmin.length === 0) { alert('لا توجد شجرة لحفظها بعد.'); return; }
  const original = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'جارٍ التجهيز...'; }
  const prevZoom = el.style.zoom;
  // فتح كل الفروع المطويّة مؤقتاً حتى تظهر الشجرة كاملة في الملف
  const collapsedNodes = Array.from(el.querySelectorAll('li.collapsed'));
  collapsedNodes.forEach(li => li.classList.remove('collapsed'));
  try {
    await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js');
    await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');

    // نلتقط الشجرة بحجمها الطبيعي (100%) وليس بحجم العرض المصغّر
    el.style.zoom = 1;
    await new Promise(r => setTimeout(r, 150));

    // ننتظر تحميل كل صور الأفراد فعلياً حتى تظهر في الملف
    await waitForTreeImages(el);

    const fullW = el.scrollWidth, fullH = el.scrollHeight;

    // ===== حدود المتصفح للرسم (canvas) =====
    // المتصفحات لا تسمح برسم canvas يتجاوز ~16384 بكسل في أي بُعد، وتفشل
    // (تُرجع مربّعاً أسود) عند تجاوز الذاكرة. لذلك نقسم الشجرة إلى «بلاطات»
    // شبكية (صفوف × أعمدة) بحيث تبقى كل بلاطة أصغر من الحدود الآمنة، ثم
    // نرصّها في *صفحة واحدة* في مواضعها الصحيحة.
    const SAFE_DIM  = 8000;    // أقصى بُعد آمن لكل بلاطة (px) — أقل بكثير من حدّ 16384
    const SAFE_AREA = 30e6;    // أقصى مساحة آمنة لكل بلاطة (~120MB)

    // دقّة عالية للحدّة (3x). نخفّضها تدريجياً فقط للأشجار الضخمة جداً
    // حتى لا تنهار الذاكرة، مع إبقائها ≥ 2x لضمان وضوح النص.
    const PIXEL_BUDGET = 200e6;  // ميزانية إجمالية للبكسلات
    let scale = 3;
    const byBudget = Math.sqrt(PIXEL_BUDGET / Math.max(1, fullW * fullH));
    scale = Math.max(2, Math.min(scale, byBudget));

    // أقصى مقاس بلاطة بالـCSS بحيث تبقى بكسلاتها ضمن حدّ البُعد والمساحة
    const tileCssMax = Math.max(
      300,
      Math.floor(Math.min(SAFE_DIM / scale, Math.sqrt(SAFE_AREA) / scale))
    );

    const cols  = Math.max(1, Math.ceil(fullW / tileCssMax));
    const rows  = Math.max(1, Math.ceil(fullH / tileCssMax));
    const tileW = Math.ceil(fullW / cols);
    const tileH = Math.ceil(fullH / rows);
    const totalTiles = cols * rows;

    // ===== مقاس الصفحة =====
    // معيار PDF لا يسمح بصفحة أكبر من 14400 نقطة (200 بوصة) في أي اتجاه.
    // نُصغّر التخطيط ليناسبها، لكن الصور المدمجة تبقى بدقتها العالية.
    const MAX_PT = 14400;
    const k = Math.min(1, MAX_PT / fullW, MAX_PT / fullH);
    const pageW = fullW * k;
    const pageH = fullH * k;

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({
      orientation: pageW >= pageH ? 'landscape' : 'portrait',
      unit: 'pt',
      format: [pageW, pageH],
      compress: true
    });

    // خلفية بيضاء للصفحة كاملة
    pdf.setFillColor(255, 255, 255);
    pdf.rect(0, 0, pageW, pageH, 'F');

    let done = 0;
    for (let ry = 0; ry < rows; ry++) {
      const y = ry * tileH;
      const h = Math.min(tileH, fullH - y);
      for (let cx = 0; cx < cols; cx++) {
        done++;
        if (btnEl) btnEl.textContent = `جارٍ التجهيز... ${done}/${totalTiles}`;
        await new Promise(r => setTimeout(r, 0)); // نترك المتصفح يتنفّس

        const x = cx * tileW;
        const w = Math.min(tileW, fullW - x);

        const canvas = await html2canvas(el, {
          backgroundColor: '#ffffff',
          scale: scale,
          x: x,
          y: y,
          width: w,
          height: h,
          windowWidth: fullW,
          windowHeight: fullH,
          scrollX: 0,
          scrollY: 0,
          useCORS: true,
          allowTaint: true,
          imageTimeout: 0,
          logging: false
        });

        // PNG يحافظ على حدّة النص والخطوط بلا تشويش ضغط
        const imgData = canvas.toDataURL('image/png');
        pdf.addImage(imgData, 'PNG', x * k, y * k, w * k, h * k, undefined, 'FAST');

        // تحرير ذاكرة البلاطة فوراً
        canvas.width = 0;
        canvas.height = 0;
      }
    }

    if (btnEl) btnEl.textContent = 'جارٍ الحفظ...';
    pdf.save('شجرة_عائلة_الماجد.pdf');
  } catch (err) {
    console.error(err);
    alert('حدث خطأ أثناء إنشاء ملف PDF: ' + err.message);
  } finally {
    // إعادة طيّ الفروع التي كانت مطويّة قبل التصدير
    collapsedNodes.forEach(li => li.classList.add('collapsed'));
    el.style.zoom = prevZoom || adminTreeZoom;
    applyAdminTreeZoom();
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = original; }
  }
}

// ---------------------------------------------------------------------
// تبويب «الحسابات» (للمالك فقط)
// من يستطيع دخول لوحة المدير، وأي التبويبات يرى. البريد هو معرّف المستند (بحروف صغيرة).
// القواعد تمنع غير المالك من القراءة والكتابة هنا، وتمنع منح تبويب «الحسابات» لأحد.
// ---------------------------------------------------------------------
let accountsList = [];
let accountsListenerStarted = false;
let editingAccountEmail = null;      // null = إضافة، وإلا = تعديل هذا البريد

const ADMIN_PAGE_URL = location.origin + location.pathname;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function listenToAccounts() {
  if (accountsListenerStarted || !isOwner()) return;
  accountsListenerStarted = true;
  buildAccountTabsGrid();
  db.collection('admins').onSnapshot(snap => {
    accountsList = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    renderAccounts();
  }, err => {
    console.error('تعذّر قراءة الحسابات:', err);
    const box = document.getElementById('acc-list');
    if (box) box.innerHTML = `<div class="acc-empty acc-error">${err.code === 'permission-denied'
      ? 'قواعد الحماية الجديدة لم تُنشر بعد. انسخ firestore.rules إلى Firebase Console ← Firestore ← Rules ← Publish ثم أعد تحميل الصفحة.'
      : 'تعذّر تحميل الحسابات: ' + escapeHtml(err.message)}</div>`;
  });
}

function buildAccountTabsGrid() {
  const grid = document.getElementById('acc-tabs-grid');
  if (!grid || grid.dataset.built) return;
  grid.dataset.built = '1';
  grid.innerHTML = ADMIN_TABS.map(t => `
    <label class="acc-tab-opt">
      <input type="checkbox" value="${t.key}">
      <span>${escapeHtml(t.label)}</span>
    </label>`).join('');
}

function readAccountTabs() {
  return [...document.querySelectorAll('#acc-tabs-grid input:checked')]
    .map(i => i.value).filter(k => ADMIN_TAB_KEYS.includes(k));
}
function setAccountTabs(keys) {
  const set = new Set(keys || []);
  document.querySelectorAll('#acc-tabs-grid input').forEach(i => { i.checked = set.has(i.value); });
}
function tabsListLabel(keys) {
  return (keys || []).filter(k => ADMIN_TAB_KEYS.includes(k)).map(k => ADMIN_TAB_LABEL[k]).join('، ');
}

function renderAccounts() {
  if (!isOwner()) return;
  const owners = document.getElementById('acc-owners');
  if (owners) {
    owners.innerHTML = OWNER_EMAILS.map(e => `
      <div class="acc-row acc-row-owner">
        <div class="acc-main">
          <div class="acc-name">👑 مالك</div>
          <div class="acc-email" dir="ltr">${escapeHtml(e)}</div>
        </div>
        <div class="acc-tabs-line">كل التبويبات + الحسابات · لا يُحذف من هنا</div>
      </div>`).join('');
  }

  const count = document.getElementById('acc-count');
  const activeN = accountsList.filter(a => a.active === true).length;
  if (count) count.textContent = accountsList.length
    ? `${accountsList.length} حساب · ${activeN} مُفعَّل`
    : '';

  const box = document.getElementById('acc-list');
  if (!box) return;
  if (!accountsList.length) {
    box.innerHTML = '<div class="acc-empty">لا توجد حسابات بعد. أضف أول حساب من النموذج.</div>';
    return;
  }
  box.innerHTML = accountsList.map(a => {
    const on = a.active === true;
    const tabs = Array.isArray(a.tabs) ? a.tabs : [];
    return `
      <div class="acc-row ${on ? '' : 'is-off'}" data-email="${escapeHtml(a.id)}">
        <div class="acc-main">
          <div class="acc-name">${escapeHtml(a.name || '—')}
            <span class="acc-state ${on ? 'on' : 'off'}">${on ? 'مُفعَّل' : 'موقوف'}</span>
          </div>
          <div class="acc-email" dir="ltr">${escapeHtml(a.id)}</div>
          ${a.phone ? `<div class="acc-phone" dir="ltr">${escapeHtml(a.phone)}</div>` : ''}
        </div>
        <div class="acc-tabs-line">${tabs.length
          ? tabs.filter(k => ADMIN_TAB_KEYS.includes(k)).map(k => `<span class="acc-chip">${escapeHtml(ADMIN_TAB_LABEL[k])}</span>`).join('')
          : '<span class="acc-none">بلا تبويبات</span>'}</div>
        <div class="acc-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-acc-edit="${escapeHtml(a.id)}">تعديل</button>
          <button type="button" class="btn btn-secondary btn-sm" data-acc-toggle="${escapeHtml(a.id)}">${on ? 'إيقاف' : 'تفعيل'}</button>
          <button type="button" class="btn btn-danger btn-sm" data-acc-del="${escapeHtml(a.id)}">حذف</button>
        </div>
      </div>`;
  }).join('');
}

function resetAccountForm() {
  editingAccountEmail = null;
  document.getElementById('acc-form').reset();
  document.getElementById('acc-active').checked = true;
  setAccountTabs([]);
  const emailEl = document.getElementById('acc-email');
  emailEl.readOnly = false;
  document.getElementById('acc-form-title').textContent = 'إضافة حساب';
  document.getElementById('acc-submit').textContent = 'إضافة الحساب';
  document.getElementById('acc-cancel').hidden = true;
}

function startEditAccount(email) {
  const a = accountsList.find(x => x.id === email);
  if (!a) return;
  editingAccountEmail = a.id;
  document.getElementById('acc-name').value = a.name || '';
  const emailEl = document.getElementById('acc-email');
  emailEl.value = a.id;
  emailEl.readOnly = true;
  document.getElementById('acc-phone').value = a.phone || '';
  document.getElementById('acc-active').checked = a.active === true;
  setAccountTabs(a.tabs);
  document.getElementById('acc-form-title').textContent = 'تعديل حساب';
  document.getElementById('acc-submit').textContent = 'حفظ التعديلات';
  document.getElementById('acc-cancel').hidden = false;
  document.getElementById('acc-mail-status').innerHTML = '';
  document.getElementById('acc-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('acc-name').focus();
}

async function submitAccount(evt) {
  evt.preventDefault();
  if (!isOwner()) return;
  const name = document.getElementById('acc-name').value.trim();
  const email = (editingAccountEmail || document.getElementById('acc-email').value).trim().toLowerCase();
  const phone = document.getElementById('acc-phone').value.trim();
  const tabs = readAccountTabs();
  const active = document.getElementById('acc-active').checked;
  const status = document.getElementById('acc-mail-status');
  status.innerHTML = '';

  if (!name) { alert('الرجاء كتابة الاسم'); return; }
  if (!EMAIL_RE.test(email)) { alert('البريد غير صحيح'); return; }
  if (isOwnerEmail(email)) { alert('هذا بريد مالك — له كل الصلاحيات أصلاً ولا يُضاف هنا.'); return; }
  if (!tabs.length) { alert('اختر تبويباً واحداً على الأقل'); return; }
  const adding = !editingAccountEmail;
  if (adding && accountsList.some(a => a.id === email)) {
    alert('هذا البريد مُضاف مسبقاً. استخدم «تعديل» من القائمة.');
    return;
  }

  const btn = document.getElementById('acc-submit');
  btn.disabled = true;
  const ref = db.collection('admins').doc(email);
  const ts = firebase.firestore.FieldValue.serverTimestamp();
  try {
    if (adding) {
      await ref.set({ email, name, phone, tabs, active, addedBy: currentRole.email, addedAt: ts, updatedAt: ts });
      logAdminAction('account', `إضافة حساب: ${name} (${email}) — ${tabsListLabel(tabs)}${active ? '' : ' — موقوف'}`);
      const acc = { email, name, phone, tabs };
      resetAccountForm();
      if (active) await notifyNewAccount(acc);
      else status.innerHTML = '<span class="ok">✓ أُضيف الحساب (موقوف — لن يُرسل له إيميل حتى تفعّله).</span>';
    } else {
      const before = accountsList.find(a => a.id === email) || {};
      await ref.update({ name, phone, tabs, active, updatedAt: ts });
      const changes = [];
      if ((before.name || '') !== name) changes.push('الاسم');
      if ((before.phone || '') !== phone) changes.push('الجوال');
      if ((before.tabs || []).slice().sort().join() !== tabs.slice().sort().join()) changes.push('التبويبات: ' + tabsListLabel(tabs));
      if ((before.active === true) !== active) changes.push(active ? 'تفعيل' : 'إيقاف');
      logAdminAction('account', `تعديل حساب: ${name} (${email})${changes.length ? ' — ' + changes.join('، ') : ''}`);
      resetAccountForm();
      status.innerHTML = '<span class="ok">✓ حُفظت التعديلات. تُطبَّق على صاحب الحساب فوراً.</span>';
    }
  } catch (err) {
    console.error('تعذّر حفظ الحساب:', err);
    alert(err.code === 'permission-denied'
      ? 'رفضت قواعد الحماية الحفظ. تأكد أنك نشرت firestore.rules الجديدة في Firebase Console.'
      : 'تعذّر الحفظ: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

async function toggleAccount(email) {
  const a = accountsList.find(x => x.id === email);
  if (!a) return;
  const next = a.active !== true;
  if (!next && !confirm(`إيقاف حساب ${a.name}؟\nيُمنع من الدخول فوراً، ويمكنك إعادة تفعيله لاحقاً.`)) return;
  try {
    await db.collection('admins').doc(email).update({ active: next, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    logAdminAction('account', `${next ? 'تفعيل' : 'إيقاف'} حساب: ${a.name} (${email})`);
  } catch (err) {
    alert('تعذّر التغيير: ' + err.message);
  }
}

async function deleteAccount(email) {
  const a = accountsList.find(x => x.id === email);
  if (!a) return;
  if (!confirm(`حذف حساب ${a.name} (${email}) نهائياً؟\nيُمنع من الدخول فوراً. لإعادته يجب إضافته من جديد.\n\nإن أردت منعه مؤقتاً فقط، استخدم «إيقاف» بدلاً من الحذف.`)) return;
  try {
    await db.collection('admins').doc(email).delete();
    logAdminAction('account', `حذف حساب: ${a.name} (${email})`);
    if (editingAccountEmail === email) resetAccountForm();
  } catch (err) {
    alert('تعذّر الحذف: ' + err.message);
  }
}

// نص الإشعار — يُرسل بالإيميل، أو يُنسخ/يُرسل بالواتساب إن لم يكن قالب الإيميل جاهزاً
function accountInviteText(acc) {
  return `السلام عليكم ${acc.name}،\n\n`
    + `تمت إضافتك مديراً في موقع شجرة عائلة الماجد.\n\n`
    + `صلاحياتك: ${tabsListLabel(acc.tabs)}\n\n`
    + `للدخول: افتح الرابط التالي واضغط «الدخول بحساب Google»، ثم اختر حسابك ${acc.email}\n`
    + `${ADMIN_PAGE_URL}\n\n`
    + `يُنصح بتفعيل التحقق بخطوتين على حساب Google لحمايته.`;
}

// يُرسل إيميل الإضافة عبر EmailJS، وإن تعذّر يعرض رسالة جاهزة للنسخ أو الواتساب
async function notifyNewAccount(acc) {
  const status = document.getElementById('acc-mail-status');
  const tpl = window.EMAILJS_STAFF_TEMPLATE_ID;
  let failReason = '';
  if (typeof emailjs !== 'undefined' && window.EMAILJS_SERVICE_ID && tpl) {
    status.innerHTML = '<span class="muted">جارٍ إرسال الإيميل…</span>';
    try {
      await emailjs.send(window.EMAILJS_SERVICE_ID, tpl, {
        to_email: acc.email,
        to_name: acc.name,
        tabs_list: tabsListLabel(acc.tabs),
        login_url: ADMIN_PAGE_URL,
        owner_name: (currentRole && currentRole.name) || 'مالك الموقع',
        message: accountInviteText(acc)
      });
      status.innerHTML = `<span class="ok">✓ أُضيف الحساب وأُرسل إيميل إلى <b dir="ltr">${escapeHtml(acc.email)}</b></span>`;
      logAdminAction('account', `إرسال إيميل الإضافة إلى ${acc.email}`);
      return;
    } catch (err) {
      console.error('تعذّر إرسال الإيميل:', err);
      failReason = 'تعذّر إرسال الإيميل' + (err && err.text ? ` (${escapeHtml(err.text)})` : '') + '.';
    }
  } else {
    failReason = 'الإيميل التلقائي غير مُفعَّل بعد (قالب EmailJS لم يُضبط).';
  }

  // البديل: رسالة جاهزة
  const text = accountInviteText(acc);
  const wa = acc.phone ? toWhatsAppNumberAdmin(acc.phone) : '';
  status.innerHTML = `
    <span class="ok">✓ أُضيف الحساب.</span>
    <span class="warn">${failReason} أرسل له هذه الرسالة:</span>
    <textarea class="acc-invite" readonly rows="7">${escapeHtml(text)}</textarea>
    <span class="acc-invite-actions">
      <button type="button" class="btn btn-secondary btn-sm" id="acc-copy-invite">📋 نسخ الرسالة</button>
      ${wa ? `<a class="btn btn-sm acc-wa" href="https://wa.me/${wa}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">إرسال بالواتساب</a>` : ''}
      <a class="btn btn-secondary btn-sm" href="mailto:${encodeURIComponent(acc.email)}?subject=${encodeURIComponent('صلاحية لوحة مدير شجرة عائلة الماجد')}&body=${encodeURIComponent(text)}">✉️ فتح في بريدك</a>
    </span>`;
  const copyBtn = document.getElementById('acc-copy-invite');
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text); copyBtn.textContent = '✓ نُسخت'; }
    catch (e) { status.querySelector('.acc-invite').select(); }
  });
}

// تحويل رقم الجوال لصيغة واتساب الدولية (مثل نسخته في app.js)
function toWhatsAppNumberAdmin(phone) {
  let d = String(phone || '')
    .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06F0))
    .replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('966')) return d;
  if (d.startsWith('0')) return '966' + d.slice(1);
  if (d.length === 9 && d.startsWith('5')) return '966' + d;
  return d;
}

function wireAccountsTab() {
  const form = document.getElementById('acc-form');
  if (!form) return;                        // التبويب أُزيل لغير المالك
  form.addEventListener('submit', submitAccount);
  document.getElementById('acc-cancel').addEventListener('click', () => {
    resetAccountForm();
    document.getElementById('acc-mail-status').innerHTML = '';
  });
  document.getElementById('acc-tabs-all').addEventListener('click', () => setAccountTabs(ADMIN_TAB_KEYS));
  document.getElementById('acc-tabs-none').addEventListener('click', () => setAccountTabs([]));
  document.getElementById('acc-list').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.accEdit) startEditAccount(b.dataset.accEdit);
    else if (b.dataset.accToggle) toggleAccount(b.dataset.accToggle);
    else if (b.dataset.accDel) deleteAccount(b.dataset.accDel);
  });
  document.getElementById('tab-btn-accounts').addEventListener('click', () => switchTab('accounts'));
}

// ---------------------------------------------------------------------
// ربط الأحداث
// ---------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  wireAccountsTab();
  document.getElementById('login-form').addEventListener('submit', handleLogin);
  document.getElementById('logout-btn').addEventListener('click', handleLogout);

  document.getElementById('tab-btn-requests').addEventListener('click', () => switchTab('requests'));
  document.getElementById('tab-btn-persons').addEventListener('click', () => switchTab('persons'));
  document.getElementById('tab-btn-tree').addEventListener('click', () => switchTab('tree'));
  document.getElementById('tab-btn-cards').addEventListener('click', () => switchTab('cards'));
  document.getElementById('tab-btn-collect').addEventListener('click', () => switchTab('collect'));
  document.getElementById('tab-btn-biz').addEventListener('click', () => switchTab('biz'));
  document.getElementById('tab-btn-log').addEventListener('click', () => switchTab('log'));
  document.getElementById('tab-btn-reception').addEventListener('click', () => switchTab('reception'));
  document.getElementById('tab-btn-attendance').addEventListener('click', () => switchTab('attendance'));
  document.getElementById('admin-log-filter').addEventListener('input', renderAdminLog);
  document.getElementById('backup-reminder-btn').addEventListener('click', (e) => downloadBackup(e.currentTarget));
  // العلامات التجارية: نموذج الإضافة/التعديل المباشر
  setupAdminBizCategoryCombo();
  attachAdminBizOwnerPicker();
  document.getElementById('admin-biz-form').addEventListener('submit', submitAdminBiz);
  document.getElementById('admin-biz-logo-input').addEventListener('change', handleAdminBizLogoSelect);
  document.getElementById('admin-biz-cancel-edit-btn').addEventListener('click', cancelEditBusiness);
  const dlXlsxBtn = document.getElementById('download-collect-xlsx-btn');
  if (dlXlsxBtn) dlXlsxBtn.addEventListener('click', (e) => downloadCollectionXlsx(e.currentTarget));

  const printCardsBtn = document.getElementById('print-id-cards-btn');
  if (printCardsBtn) printCardsBtn.addEventListener('click', () => window.print());
  document.querySelectorAll('[data-card-gender]').forEach(b => {
    b.addEventListener('click', () => {
      idCardsGenderFilter = b.dataset.cardGender || 'all';
      document.querySelectorAll('[data-card-gender]').forEach(x => x.classList.toggle('active', x === b));
      renderIdCards();
    });
  });
  document.querySelectorAll('[data-card-photo]').forEach(b => {
    b.addEventListener('click', () => {
      idCardsPhotoMode = b.dataset.cardPhoto || 'off';
      document.querySelectorAll('[data-card-photo]').forEach(x => x.classList.toggle('active', x === b));
      renderIdCards();
    });
  });
  document.querySelectorAll('[data-card-status]').forEach(b => {
    b.addEventListener('click', () => {
      idCardsStatusFilter = b.dataset.cardStatus || 'all';
      document.querySelectorAll('[data-card-status]').forEach(x => x.classList.toggle('active', x === b));
      renderIdCards();
    });
  });

  // حفظ الشجرة كاملة PDF
  document.getElementById('save-tree-pdf-btn').addEventListener('click', (e) => saveTreeAsPdf(e.currentTarget));

  // إعادة ترقيم المعرّفات من 1
  const backupBtn = document.getElementById('backup-btn');
  if (backupBtn) backupBtn.addEventListener('click', (e) => downloadBackup(e.currentTarget));

  const renumberBtn = document.getElementById('renumber-ids-btn');
  if (renumberBtn) renumberBtn.addEventListener('click', (e) => renumberAllIds(e.currentTarget));

  // تكبير/تصغير شجرة المدير
  const azIn = document.getElementById('admin-zoom-in');
  const azOut = document.getElementById('admin-zoom-out');
  const azReset = document.getElementById('admin-zoom-reset');
  const azFit = document.getElementById('admin-zoom-fit');
  if (azIn) azIn.addEventListener('click', () => setAdminTreeZoom(adminTreeZoom + 0.1));
  if (azOut) azOut.addEventListener('click', () => setAdminTreeZoom(adminTreeZoom - 0.1));
  if (azReset) azReset.addEventListener('click', () => { setAdminTreeZoom(0.5); centerAdminTreeOnRootSoon(); });
  if (azFit) azFit.addEventListener('click', fitAdminTreeToViewport);
  const centerBtn = document.getElementById('admin-center-root-btn');
  if (centerBtn) centerBtn.addEventListener("click", () => { adminTreeCenteredOnce = false; centerAdminTreeOnRootSoon(); });
  enableAdminTreePan(document.getElementById('admin-tree-viewport'));
  applyAdminTreeZoom();

  // الحالة الاجتماعية: إظهار خانة عائلة الزوج/الزوجة عند اختيار "متزوج"
  bindMaritalToggleAdmin('admin-edit-marital', 'admin-edit-spouse-group');
  bindMaritalToggleAdmin('admin-add-marital', 'admin-add-spouse-group');
  bindMaritalToggleAdmin('root-marital', 'root-spouse-group');
  adminEditFamilyList = createFamilyListAdmin('admin-edit-spouse-family', 'admin-edit-spouse-family-add', 'admin-edit-spouse-family-chips', adminEditSpouseCanAdd);
  adminAddFamilyList = createFamilyListAdmin('admin-add-spouse-family', 'admin-add-spouse-family-add', 'admin-add-spouse-family-chips', adminAddSpouseCanAdd);
  rootFamilyList = createFamilyListAdmin('root-spouse-family', 'root-spouse-family-add', 'root-spouse-family-chips', rootSpouseCanAdd);

  // ربط الزوجة من داخل الشجرة + سؤال "من عائلة الماجد؟"
  adminEditSpouseLinkList = createSpouseLinkListAdmin('admin-edit-spouse-link-input', 'admin-edit-spouse-link-sug', 'admin-edit-spouse-link-chips', adminEditSpouseCanAdd);
  bindSpouseOriginToggleAdmin('admin-edit-spouse-in-family', 'admin-edit-spouse-link-block', 'admin-edit-spouse-family-block');
  adminAddSpouseLinkList = createSpouseLinkListAdmin('admin-add-spouse-link-input', 'admin-add-spouse-link-sug', 'admin-add-spouse-link-chips', adminAddSpouseCanAdd);
  bindSpouseOriginToggleAdmin('admin-add-spouse-in-family', 'admin-add-spouse-link-block', 'admin-add-spouse-family-block');
  rootSpouseLinkList = createSpouseLinkListAdmin('root-spouse-link-input', 'root-spouse-link-sug', 'root-spouse-link-chips', rootSpouseCanAdd);
  bindSpouseOriginToggleAdmin('root-spouse-in-family', 'root-spouse-link-block', 'root-spouse-family-block');

  // نافذة الإضافة المباشرة: تتغيّر الصيغة والحدّ بحسب الجنس، والأم بحسب معرّف الأب
  document.querySelectorAll('input[name="root-gender"]').forEach(r => {
    r.addEventListener('change', () => {
      applyMaritalLabelsAdmin(document.getElementById('root-modal'), r.value);
      setSpouseSectionTexts('root-spouse-section-label', 'root-spouse-multi-hint', r.value === 'female');
    });
  });
  const rootParentInput = document.getElementById('root-parent-id');
  if (rootParentInput) rootParentInput.addEventListener('input', populateRootMotherOptions);
  document.querySelectorAll('input[name="admin-edit-gender"]').forEach(r => {
    r.addEventListener('change', () => {
      applyMaritalLabelsAdmin(document.getElementById('admin-edit-modal'), r.value);
    });
  });

  // البحث داخل الشجرة بالمعرّف
  document.getElementById('admin-tree-search-form').addEventListener('submit', handleAdminTreeSearch);

  // قصر حقول الأسماء على الحروف العربية فقط
  enforceArabicOnly(document.getElementById('admin-edit-name'));
  enforceArabicOnly(document.getElementById('admin-add-name'));
  enforceArabicOnly(document.getElementById('root-first-name'));

  ['pf-search'].forEach(id => document.getElementById(id).addEventListener('input', applyPersonsFilter));
  ['pf-gender', 'pf-marital', 'pf-status', 'pf-phone'].forEach(id => document.getElementById(id).addEventListener('change', applyPersonsFilter));
  document.getElementById('pf-export').addEventListener('click', (e) => exportFilteredPersonsXlsx(e.currentTarget));
  document.getElementById('pf-reset').addEventListener('click', () => {
    ['pf-search', 'pf-gender', 'pf-marital', 'pf-status', 'pf-phone'].forEach(id => { document.getElementById(id).value = ''; });
    applyPersonsFilter();
  });

  document.getElementById('open-root-modal-btn').addEventListener('click', openRootModal);
  document.getElementById('close-root-modal-btn').addEventListener('click', closeRootModal);
  document.getElementById('cancel-root-modal-btn').addEventListener('click', closeRootModal);
  document.getElementById('root-add-form').addEventListener('submit', submitRootPerson);
  document.getElementById('root-photo-input').addEventListener('change', handleRootPhotoSelect);

  // نافذة اختيار الإجراء (شجرة المدير)
  document.getElementById('close-admin-node-modal-btn').addEventListener('click', closeAdminNodeModal);
  document.getElementById('admin-node-modal').addEventListener('click', (e) => {
    if (e.target.id === 'admin-node-modal') closeAdminNodeModal();
  });
  document.getElementById('admin-node-edit-btn').addEventListener('click', () => {
    const person = selectedAdminTargetPerson;
    closeAdminNodeModal();
    openAdminEditModal(person);
  });
  document.getElementById('admin-node-add-btn').addEventListener('click', () => {
    const person = selectedAdminTargetPerson;
    closeAdminNodeModal();
    openAdminQuickAddModal(person);
  });
  document.getElementById('admin-node-delete-btn').addEventListener('click', () => {
    const person = selectedAdminTargetPerson;
    const hasChildren = allPersonsAdmin.some(p => String(p.parentKey) === String(person.displayId));
    if (hasChildren) {
      alert('لا يمكن حذف هذا الشخص لأن لديه أبناء/أقارب مرتبطين به في الشجرة. احذفهم أولاً ثم أعد المحاولة.');
      return;
    }
    showAdminDeleteConfirm();
  });
  document.getElementById('admin-delete-confirm-no').addEventListener('click', () => {
    document.getElementById('admin-node-choice-buttons').style.display = 'flex';
    document.getElementById('admin-delete-confirm').style.display = 'none';
  });
  document.getElementById('admin-delete-confirm-yes').addEventListener('click', () => {
    deleteAdminPerson(selectedAdminTargetPerson);
  });

  // نافذة التعديل المباشر
  document.getElementById('admin-edit-form').addEventListener('submit', submitAdminEdit);
  document.getElementById('admin-edit-photo-input').addEventListener('change', handleAdminEditPhotoSelect);
  document.getElementById('close-admin-edit-modal-btn').addEventListener('click', closeAdminEditModal);
  document.getElementById('cancel-admin-edit-modal-btn').addEventListener('click', closeAdminEditModal);
  document.getElementById('admin-edit-modal').addEventListener('click', (e) => {
    if (e.target.id === 'admin-edit-modal') closeAdminEditModal();
  });

  // نافذة الإضافة المباشرة
  document.querySelectorAll('#admin-quick-add-modal .relation-choices button').forEach(btn => {
    btn.addEventListener('click', () => chooseAdminRelationType(btn.dataset.adminRelation, btn));
  });
  document.getElementById('admin-quick-add-form').addEventListener('submit', submitAdminQuickAdd);
  document.getElementById('admin-add-photo-input').addEventListener('change', handleAdminAddPhotoSelect);
  document.getElementById('close-admin-quick-add-modal-btn').addEventListener('click', closeAdminQuickAddModal);
  document.getElementById('admin-finish-add-btn').addEventListener('click', closeAdminQuickAddModal);
  document.getElementById('admin-quick-add-modal').addEventListener('click', (e) => {
    if (e.target.id === 'admin-quick-add-modal') closeAdminQuickAddModal();
  });
});
