// =====================================================================
// إعدادات Firebase - تم ملؤها تلقائياً لمشروعك family-tree-hasan
// =====================================================================

const firebaseConfig = {
  apiKey: "AIzaSyD6l_dKMIgYxkW0AJfrLC-4YWeJqY6xIGA",
  authDomain: "family-tree-hasan.firebaseapp.com",
  projectId: "family-tree-hasan",
  storageBucket: "family-tree-hasan.firebasestorage.app",
  messagingSenderId: "932265240190",
  appId: "1:932265240190:web:a0983ec1b76ff2dfab1a2f"
};

// المالكان: صلاحية كاملة دائماً على كل التبويبات، ويديران «الحسابات».
// الدخول بزر «الدخول بحساب Google»، ويُنصح بتفعيل التحقق بخطوتين على الحساب.
// ⚠️ لتغيير المالكين: عدّل القائمة هنا وفي ownerEmails() داخل firestore.rules معاً، ثم Publish.
// بقية المديرين لا يُكتبون هنا — يضيفهم المالك من تبويب «👥 الحسابات» في لوحة المدير.
// لا توجد أي كلمة سر في ملفات الموقع، والحماية الحقيقية في firestore.rules.
const OWNER_EMAILS = [
  "almajedhsn@gmail.com",
  "almajedov@gmail.com"
];

firebase.initializeApp(firebaseConfig);

// =====================================================================
// App Check: يجعل قاعدة البيانات تقبل الطلبات القادمة من موقعنا فقط (عبر Fraud Defense / reCAPTCHA Enterprise)،
// فلا تستطيع البرامج الآلية سحب بيانات العائلة أو إغراق لوحة المدير بطلبات مزيفة.
// مفتاح الموقع (Site key) المسجَّل في Firebase ← App Check ← Fraud Defense.
// المفتاح العام هذا ليس سراً، ومكانه الطبيعي في كود الموقع.
// إذا تُرك فارغاً يعمل الموقع بدون App Check.
// =====================================================================
const APP_CHECK_SITE_KEY = "6Ldi7g8uAAAAAMW1sp_cQsg3FZXzNwcnMbzGfUN8";

if (APP_CHECK_SITE_KEY && typeof firebase.appCheck === 'function') {
  try {
    // Fraud Defense (reCAPTCHA Enterprise) — البديل الحديث لـ reCAPTCHA v3 الكلاسيكي
    firebase.appCheck().activate(
      new firebase.appCheck.ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY),
      true
    );
  } catch (e) {
    console.error('تعذّر تفعيل App Check:', e);
  }
}

const db = firebase.firestore();
const auth = firebase.auth();

// =====================================================================
// إعدادات EmailJS - لإرسال إشعار بريد إلكتروني للمدير عند تقديم طلب جديد
// (خدمة مجانية بالكامل، الإرسال يتم مباشرة من متصفح الزائر)
// =====================================================================
const EMAILJS_PUBLIC_KEY = "1HznykUk_prutffGW";
window.EMAILJS_SERVICE_ID = "service_ry5gkbs";
window.EMAILJS_TEMPLATE_ID = "template_19vqicl";
// قالب إيميل «تمت إضافتك كمدير» — يُرسل تلقائياً للشخص عند إضافته من تبويب الحسابات.
// اتركه فارغاً حتى تنشئ القالب في EmailJS، وعندها تظهر لك رسالة جاهزة لترسلها يدوياً بدلاً منه.
window.EMAILJS_STAFF_TEMPLATE_ID = "";

if (typeof emailjs !== 'undefined') {
  emailjs.init({ publicKey: EMAILJS_PUBLIC_KEY });
}
