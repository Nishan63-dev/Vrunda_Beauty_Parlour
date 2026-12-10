// ─────────────────────────────────────────────
// VRUNDA BEAUTY PARLOUR — FRONTEND CONTROLLER
// ─────────────────────────────────────────────

// Auth token kept strictly in JS memory (never localStorage/sessionStorage)
let authToken = null;
let authNeedsSetup = false;

let parlourTitle = 'Vrunda Beauty Parlour';
let currentFilter = 'all';
let currentOrdersPage = 1;
const ORDERS_PAGE_SIZE = 10;
let appointmentsCache = new Map(); // id -> appointment object (for safe Edit / actions)

let availableServices = [];
let editingServiceId = null;

let editingAppointmentId = null;
let currentBookingMode = 'single';
let bridalSessions = [];
let bridalCholis = [];

let availableCholisOptions = [];
let cholisListCache = [];
let currentCholiFilter = 'all';
let currentCholiPage = 1;
const CHOLIS_PAGE_SIZE = 12;
let currentCholiPhotoData = '';
let editingCholiId = null;
let rentingCholiId = null;

let availableStaff = [];
let editingStaffId = null;
let expensesCache = [];
let editingExpenseId = null;
let financeSubView = 'expenses';
let remindersData = { tomorrowAppointments: [], dueCholis: [], pendingBalances: [] };
let activeReminderTab = 'tomorrow';

// ─────────────────────────────────────────────
// DATE & FORMATTING HELPERS (LOCAL TIMEZONE SAFE)
// ─────────────────────────────────────────────
function formatLocalDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getLocalTodayStr() {
  return formatLocalDate(new Date());
}

function getLocalMonthStr() {
  return getLocalTodayStr().slice(0, 7);
}

function parseLocalDate(dateStr) {
  const [y, m, d] = String(dateStr || getLocalTodayStr()).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDaysLocal(dateStr, deltaDays) {
  const dt = parseLocalDate(dateStr);
  dt.setDate(dt.getDate() + deltaDays);
  return formatLocalDate(dt);
}

function formatWhatsAppPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return '91' + digits;
  if (digits.length === 11 && digits.startsWith('0')) return '91' + digits.slice(1);
  return digits;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(str) {
  return escapeHtml(str);
}

function isSafeImageDataUrl(url) {
  return typeof url === 'string' && /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(url);
}

// ─────────────────────────────────────────────
// TOAST NOTIFICATIONS & CONFIRM MODAL
// ─────────────────────────────────────────────
function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const styles = {
    success: 'bg-emerald-800 text-white',
    error: 'bg-[#9F1239] text-white',
    info: 'bg-[#1C1917] text-white',
  };
  const icons = {
    success: 'fa-circle-check',
    error: 'fa-circle-exclamation',
    info: 'fa-circle-info',
  };
  const toast = document.createElement('div');
  toast.className = `toast-anim pointer-events-auto px-4 py-3 rounded-xl shadow-xl text-xs font-medium flex items-center gap-2.5 ${styles[type] || styles.info}`;
  toast.innerHTML = `<i class="fa-solid ${icons[type] || icons.info}"></i><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, 3200);
}

function showConfirm(title, message) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirmDialogModal');
    const titleEl = document.getElementById('confirmDialogTitle');
    const msgEl = document.getElementById('confirmDialogMsg');
    const okBtn = document.getElementById('confirmDialogOkBtn');
    const cancelBtn = document.getElementById('confirmDialogCancelBtn');

    titleEl.textContent = title || 'Confirm Action';
    msgEl.textContent = message || 'Are you sure?';
    modal.classList.remove('hidden');

    const cleanup = (result) => {
      modal.classList.add('hidden');
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      resolve(result);
    };

    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
  });
}

// ─────────────────────────────────────────────
// AUTHENTICATED FETCH WRAPPER
// ─────────────────────────────────────────────
async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && authToken) {
    handleLogout('Session expired. Please unlock again.');
    throw new Error('Unauthorized');
  }
  return res;
}

// ─────────────────────────────────────────────
// BOOT & LOCK SCREEN (FIRST-RUN SETUP OR UNLOCK)
// ─────────────────────────────────────────────
let dashboardCurrentDate = getLocalTodayStr();
let currentCalendarMonth = getLocalMonthStr();
let selectedCalendarDate = getLocalTodayStr();
let calendarSummaryData = {};
let ordersSubView = 'list';

window.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('bDate').value = getLocalTodayStr();
  document.getElementById('bTime').value = '11:00';
  populateDynamicYears();

  try {
    const [profileRes, statusRes] = await Promise.all([
      fetch('/api/public-profile'),
      fetch('/api/auth/status'),
    ]);
    const profile = await profileRes.json();
    const status = await statusRes.json();

    if (profile?.parlourName) {
      parlourTitle = profile.parlourName;
      document.getElementById('lockParlourTitle').textContent = parlourTitle;
      document.getElementById('headerParlourName').textContent = parlourTitle;
      const sideTitle = document.getElementById('sidebarParlourName');
      if (sideTitle) sideTitle.textContent = parlourTitle;
    }

    authNeedsSetup = Boolean(status?.needsSetup);
    updateLockScreenMode();
  } catch (err) {
    console.error('Failed to check auth status:', err);
  }
});

function updateLockScreenMode() {
  const subtitle = document.getElementById('lockSubtitle');
  const label = document.getElementById('pinPromptLabel');
  const hint = document.getElementById('pinSetupHint');
  const btn = document.getElementById('pinSubmitBtn');

  if (authNeedsSetup) {
    subtitle.textContent = 'First-Time Owner Setup';
    label.textContent = 'Create Your Security PIN (4–6 digits)';
    hint.classList.remove('hidden');
    btn.innerHTML = 'Save PIN & Unlock <i class="fa-solid fa-check ml-2 text-sm"></i>';
  } else {
    subtitle.textContent = 'Owner Access Only';
    label.textContent = 'Enter Security PIN (4–6 digits)';
    hint.classList.add('hidden');
    btn.innerHTML = 'Unlock Parlour <i class="fa-solid fa-arrow-right ml-2 text-sm"></i>';
  }
}

async function handleAuthSubmit() {
  const input = document.getElementById('pinInput');
  const pin = input.value.trim();
  const errEl = document.getElementById('pinError');
  errEl.classList.add('hidden');

  if (!/^\d{4,6}$/.test(pin)) {
    errEl.textContent = 'Please enter a 4 to 6 digit numeric PIN.';
    errEl.classList.remove('hidden');
    return;
  }

  const endpoint = authNeedsSetup ? '/api/auth/setup' : '/api/auth/login';

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json();

    if (res.ok && data.success && data.token) {
      authToken = data.token;
      const wasSetup = authNeedsSetup;
      authNeedsSetup = false;
      updateLockScreenMode();
      input.value = '';
      document.getElementById('pinScreen').classList.add('hidden');
      document.getElementById('appScreen').classList.remove('hidden');
      if (wasSetup) {
        showToast('Owner PIN created and secured!', 'success');
      }
      initApp();
    } else {
      if (data.needsSetup) {
        authNeedsSetup = true;
        updateLockScreenMode();
      }
      errEl.textContent = data.message || data.error || 'Incorrect PIN. Please try again.';
      errEl.classList.remove('hidden');
    }
  } catch {
    errEl.textContent = 'Connection error. Please try again.';
    errEl.classList.remove('hidden');
  }
}

function pressPinDigit(digit) {
  const input = document.getElementById('pinInput');
  if (input.value.length < 6) {
    input.value += digit;
    document.getElementById('pinError').classList.add('hidden');
  }
}

function clearPinInput() {
  document.getElementById('pinInput').value = '';
  document.getElementById('pinError').classList.add('hidden');
}

function backspacePinInput() {
  const input = document.getElementById('pinInput');
  input.value = input.value.slice(0, -1);
  document.getElementById('pinError').classList.add('hidden');
}

function handleLogout(toastMsg) {
  authToken = null;
  document.getElementById('pinInput').value = '';
  document.getElementById('pinScreen').classList.remove('hidden');
  document.getElementById('appScreen').classList.add('hidden');
  if (toastMsg) showToast(toastMsg, 'info');
}

function initApp() {
  dashboardCurrentDate = getLocalTodayStr();
  currentCalendarMonth = getLocalMonthStr();
  selectedCalendarDate = getLocalTodayStr();
  const expMonthEl = document.getElementById('expenseMonthPicker');
  const stMonthEl = document.getElementById('staffMonthPicker');
  if (expMonthEl) expMonthEl.value = getLocalMonthStr();
  if (stMonthEl) stMonthEl.value = getLocalMonthStr();

  loadSettings();
  loadDashboard();
  loadReminders();
  loadServices();
  loadStaff();
  loadExpenses();
  loadAppointments();
  loadCholis();
  loadCholiOptions();
  initReportPickers();
  loadCalendarSummary();
  loadCalendarDateOrders(selectedCalendarDate);
}

// ─────────────────────────────────────────────
// TAB NAVIGATION
// ─────────────────────────────────────────────
function openMobileMoreSheet() {
  const sheet = document.getElementById('mobileMoreSheet');
  if (sheet) sheet.classList.remove('hidden');
}

function closeMobileMoreSheet() {
  const sheet = document.getElementById('mobileMoreSheet');
  if (sheet) sheet.classList.add('hidden');
}

function selectMobileMoreTab(tabId) {
  closeMobileMoreSheet();
  switchTab(tabId);
}

const WORKSPACE_TAB_TITLES = {
  dashboard: 'Dashboard',
  appointments: 'Orders & Calendar',
  cholis: 'Choli Wardrobe',
  finance: 'Expenses & Staff',
  reports: 'Reports & PDF',
  services: 'Services Menu',
  settings: 'Settings',
};

function switchTab(tabId) {
  const allTabs = ['dashboard', 'appointments', 'cholis', 'finance', 'reports', 'services', 'settings'];
  allTabs.forEach((t) => {
    const el = document.getElementById('tab-' + t);
    if (el) el.classList.add('hidden');

    const btn = document.getElementById('tabBtn-' + t);
    if (btn) {
      btn.classList.remove('bg-[#FDF2F4]', 'text-[#9F1239]', 'font-semibold');
      btn.classList.add('text-[#6B645E]', 'font-medium');
    }

    const mobBtn = document.getElementById('mobNav-' + t);
    if (mobBtn && ['dashboard', 'appointments', 'cholis'].includes(t)) {
      mobBtn.classList.remove('text-[#9F1239]', 'font-semibold');
      mobBtn.classList.add('text-[#6B645E]', 'font-medium');
    } else if (mobBtn) {
      mobBtn.classList.remove('border-[#9F1239]', 'bg-[#FDF2F4]');
      mobBtn.classList.add('border-[#E8E2DC]', 'bg-[#FAF8F6]');
    }
  });

  const target = document.getElementById('tab-' + tabId);
  if (target) target.classList.remove('hidden');

  const activeBtn = document.getElementById('tabBtn-' + tabId);
  if (activeBtn) {
    activeBtn.classList.add('bg-[#FDF2F4]', 'text-[#9F1239]', 'font-semibold');
    activeBtn.classList.remove('text-[#6B645E]', 'font-medium');
  }

  const mobMoreBtn = document.getElementById('mobNav-more');
  const isMoreTab = ['finance', 'reports', 'services', 'settings'].includes(tabId);
  if (mobMoreBtn) {
    if (isMoreTab) {
      mobMoreBtn.classList.add('text-[#9F1239]', 'font-semibold');
      mobMoreBtn.classList.remove('text-[#6B645E]', 'font-medium');
    } else {
      mobMoreBtn.classList.remove('text-[#9F1239]', 'font-semibold');
      mobMoreBtn.classList.add('text-[#6B645E]', 'font-medium');
    }
  }

  const activeMobBtn = document.getElementById('mobNav-' + tabId);
  if (activeMobBtn && ['dashboard', 'appointments', 'cholis'].includes(tabId)) {
    activeMobBtn.classList.add('text-[#9F1239]', 'font-semibold');
    activeMobBtn.classList.remove('text-[#6B645E]', 'font-medium');
  } else if (activeMobBtn) {
    activeMobBtn.classList.add('border-[#9F1239]', 'bg-[#FDF2F4]');
    activeMobBtn.classList.remove('border-[#E8E2DC]', 'bg-[#FAF8F6]');
  }

  const pageTitleEl = document.getElementById('workspacePageTitle');
  if (pageTitleEl) {
    pageTitleEl.textContent = WORKSPACE_TAB_TITLES[tabId] || 'Dashboard';
  }

  const headerRepBtn = document.getElementById('headerReportsBtn');
  if (headerRepBtn) {
    if (tabId === 'reports') {
      headerRepBtn.classList.add('bg-[#FDF2F4]', 'text-[#9F1239]', 'border-[#F9C9D3]');
      headerRepBtn.classList.remove('bg-white', 'text-[#1A1715]', 'border-[#E8E2DC]');
    } else {
      headerRepBtn.classList.remove('bg-[#FDF2F4]', 'text-[#9F1239]', 'border-[#F9C9D3]');
      headerRepBtn.classList.add('bg-white', 'text-[#1A1715]', 'border-[#E8E2DC]');
    }
  }

  if (tabId === 'dashboard') {
    loadDashboard();
    loadReminders();
  }
  if (tabId === 'appointments') {
    if (ordersSubView === 'calendar') {
      loadCalendarSummary();
      loadCalendarDateOrders(selectedCalendarDate);
    } else {
      loadAppointments();
    }
  }
  if (tabId === 'cholis') loadCholis();
  if (tabId === 'finance') {
    loadExpenses();
    loadStaff();
  }
  if (tabId === 'reports') loadReportData();
  if (tabId === 'services') loadServices();

  window.scrollTo({ top: 0, behavior: 'instant' });
}

// ─────────────────────────────────────────────
// DASHBOARD & LOCAL-TIME SCHEDULE
// ─────────────────────────────────────────────
async function loadDashboard() {
  try {
    const todayStr = getLocalTodayStr();
    const res = await apiFetch('/api/dashboard?date=' + encodeURIComponent(todayStr));
    const data = await res.json();

    document.getElementById('mTodayCount').textContent = data.todayCount ?? 0;
    document.getElementById('mTodayCollected').textContent = '₹' + Number(data.todayCollected || 0).toLocaleString('en-IN');
    document.getElementById('mTodayExpected').textContent = '₹' + Number(data.todayExpected || 0).toLocaleString('en-IN');
    document.getElementById('mMonthRevenue').textContent = '₹' + Number(data.monthRevenue || 0).toLocaleString('en-IN');
    document.getElementById('mMonthCount').textContent = data.monthCount ?? 0;
    document.getElementById('mPendingAmount').textContent = '₹' + Number(data.pendingPaymentsAmount || 0).toLocaleString('en-IN');
    document.getElementById('mPendingCount').textContent = data.pendingPaymentsCount ?? 0;

    const monthExp = Number(data.monthExpenses || 0);
    const todayExp = Number(data.todayExpenses || 0);
    const netProfit = Number(data.monthNetProfit ?? ((data.monthRevenue || 0) - monthExp));
    const mExpEl = document.getElementById('mMonthExpenses');
    const tExpEl = document.getElementById('mTodayExpenses');
    const netEl = document.getElementById('mMonthNetProfit');
    if (mExpEl) mExpEl.textContent = '₹' + monthExp.toLocaleString('en-IN');
    if (tExpEl) tExpEl.textContent = '₹' + todayExp.toLocaleString('en-IN');
    if (netEl) {
      netEl.textContent = (netProfit < 0 ? '-₹' : '₹') + Math.abs(netProfit).toLocaleString('en-IN');
      netEl.className = netProfit < 0 ? 'text-lg md:text-xl font-bold text-rose-600' : 'text-lg md:text-xl font-bold text-emerald-700';
    }

    if (dashboardCurrentDate === todayStr) {
      updateDashboardDateHeader(todayStr);
      (data.todayAppointments || []).forEach((a) => appointmentsCache.set(a.id, a));
      renderTodaySchedule(data.todayAppointments || []);
    } else {
      loadDashboardScheduleForDate(dashboardCurrentDate);
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Dashboard load failed', err);
  }
}

function updateDashboardDateHeader(dateStr) {
  const todayStr = getLocalTodayStr();
  const badge = document.getElementById('scheduleDateBadge');
  const dateObj = parseLocalDate(dateStr);

  if (badge) {
    if (dateStr === todayStr) {
      badge.textContent = 'Today';
      badge.className = 'text-[10px] font-bold uppercase tracking-wider text-rose-600 bg-rose-50 px-2 py-0.5 rounded-md';
    } else {
      badge.textContent = `${dateObj.getDate()}/${dateObj.getMonth() + 1}`;
      badge.className = 'text-[10px] font-bold uppercase tracking-wider text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md';
    }
  }

  const label = document.getElementById('currentDateLabel');
  if (label) {
    label.textContent = dateObj.toLocaleDateString('en-IN', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }
}

function changeDashboardDate(delta) {
  dashboardCurrentDate = delta === 0 ? getLocalTodayStr() : addDaysLocal(dashboardCurrentDate, delta);
  loadDashboardScheduleForDate(dashboardCurrentDate);
}

async function loadDashboardScheduleForDate(dateStr) {
  updateDashboardDateHeader(dateStr);
  try {
    const res = await apiFetch('/api/appointments?date=' + encodeURIComponent(dateStr));
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data.items || []);
    list.forEach((a) => appointmentsCache.set(a.id, a));
    renderTodaySchedule(list);
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load schedule', err);
  }
}

function renderTodaySchedule(list) {
  const container = document.getElementById('todayScheduleList');
  if (!Array.isArray(list) || list.length === 0) {
    container.innerHTML = `
      <div class="py-10 text-center space-y-2.5">
        <p class="text-sm font-medium text-[#1A1715]">No appointments on this date</p>
        <p class="text-xs text-[#6B645E]">Tap Quick Book to schedule a client or bridal session.</p>
      </div>`;
    return;
  }

  container.innerHTML = list
    .map((a) => {
      const isCancelled = a.status === 'cancelled';
      const sessForDate = (a.sessions || []).find((s) => s.session_date === dashboardCurrentDate);
      const displayTime = escapeHtml(sessForDate ? sessForDate.session_time : a.appointment_time);
      const safeName = escapeHtml(a.customer_name);
      const safePhone = escapeHtml(a.customer_phone);
      const waPhone = formatWhatsAppPhone(a.customer_phone);
      const waText = encodeURIComponent(
        `Hello ${a.customer_name}! Your appointment at ${parlourTitle} is scheduled for ${sessForDate ? sessForDate.session_date : a.appointment_date} at ${sessForDate ? sessForDate.session_time : a.appointment_time}. See you soon!`
      );

      return `
      <div class="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 w-full min-w-0 ${isCancelled ? 'opacity-55' : ''}">
        <div class="flex items-start sm:items-center gap-3 min-w-0 flex-1">
          <span class="font-mono tabular-nums text-xs font-semibold ${isCancelled ? 'text-[#6B645E]' : 'text-[#9F1239]'} pt-0.5 sm:pt-0 w-12 shrink-0">
            ${displayTime}
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <button type="button" onclick="openCustomerHistoryByAppt(${a.id})" class="text-left font-semibold text-[#1A1715] hover:text-[#9F1239] text-sm leading-snug truncate max-w-full ${isCancelled ? 'line-through text-[#6B645E]' : ''}">
                ${safeName}
              </button>
              ${sessForDate ? `<span class="text-xs font-medium text-[#9F1239]">· ${escapeHtml(sessForDate.session_title)}</span>` : ''}
            </div>
            <p class="text-xs text-[#6B645E] flex items-center gap-1.5 flex-wrap mt-0.5 tabular-nums">
              <span class="font-mono">${safePhone}</span>
              <span aria-hidden="true">·</span>
              <span class="font-semibold text-[#1A1715]">₹${Number(a.total_amount || 0).toLocaleString('en-IN')}</span>
              <span aria-hidden="true">·</span>
              ${renderStatusBadge(a.status)}
              ${a.staff_name ? `<span aria-hidden="true">·</span><span class="text-[#1A1715]">${escapeHtml(a.staff_name)}</span>` : ''}
            </p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0 pl-15 sm:pl-0">
          <button type="button" onclick="openBillModal(${a.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] flex items-center justify-center text-xs transition" title="View Bill" aria-label="View Bill">
            <i class="fa-solid fa-file-invoice text-[11px]"></i>
          </button>
          <button type="button" onclick="openEditBookingModal(${a.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] hover:text-[#1A1715] hover:bg-[#F4EFEA] flex items-center justify-center text-xs transition" title="Edit Booking" aria-label="Edit Booking">
            <i class="fa-solid fa-pen text-[11px]"></i>
          </button>
          <a href="tel:${safePhone}" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] flex items-center justify-center text-xs transition" title="Call" aria-label="Call">
            <i class="fa-solid fa-phone text-[11px]"></i>
          </a>
          <a href="https://wa.me/${waPhone}?text=${waText}" target="_blank" rel="noopener" class="min-h-[38px] min-w-[38px] rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 flex items-center justify-center text-xs transition" title="WhatsApp" aria-label="WhatsApp">
            <i class="fa-brands fa-whatsapp text-sm"></i>
          </a>
          ${!isCancelled ? `
          <button type="button" onclick="confirmCancelAppointment(${a.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#9F1239] hover:bg-[#FDF2F4] flex items-center justify-center text-xs transition" title="Cancel Booking" aria-label="Cancel Booking">
            <i class="fa-solid fa-ban text-[11px]"></i>
          </button>` : ''}
        </div>
      </div>`;
    })
    .join('');
}

// ─────────────────────────────────────────────
// ORDER CARDS & SERVER-PAGINATED ORDERS LIST
// ─────────────────────────────────────────────
function generateOrderCardHtml(a) {
  appointmentsCache.set(a.id, a);
  const totalAmt = Number(a.total_amount) || 0;
  const paid = Number(a.paid_amount) || 0;
  const due = a.due_amount !== undefined ? Number(a.due_amount) : Math.max(0, totalAmt - paid);
  const isCancelled = a.status === 'cancelled';
  const isCompleted = a.status === 'completed';
  const isBridal = a.is_bridal === 1 || (a.sessions && a.sessions.length > 0);

  let paymentMetaHtml = '';
  if (isCancelled) {
    paymentMetaHtml = `<span class="text-[#6B645E] font-medium">Cancelled</span>`;
  } else if (due <= 0 && totalAmt > 0) {
    paymentMetaHtml = `<span class="text-emerald-700 font-semibold">Paid ₹${paid.toLocaleString('en-IN')}</span>`;
  } else if (paid > 0) {
    paymentMetaHtml = `<span class="text-amber-700 font-semibold">Paid ₹${paid.toLocaleString('en-IN')} · Due ₹${due.toLocaleString('en-IN')}</span>`;
  } else {
    paymentMetaHtml = `<span class="text-[#9F1239] font-semibold">Unpaid</span>`;
  }

  const safeCustomerName = escapeHtml(a.customer_name);
  const safePhone = escapeHtml(a.customer_phone);
  const waPhone = formatWhatsAppPhone(a.customer_phone);

  const choliNamesSummary =
    a.cholis && a.cholis.length > 0
      ? ` (Cholis: ${a.cholis.map((ch) => ch.choli_name).join(', ')})`
      : '';

  let waText = '';
  if (isCancelled) {
    waText = encodeURIComponent(`Hello ${a.customer_name}! Your appointment at ${parlourTitle} has been cancelled. Contact us if you need to reschedule.`);
  } else if (due <= 0 && totalAmt > 0) {
    waText = encodeURIComponent(`Hello ${a.customer_name}! Your ${isBridal ? 'Bridal Package' : 'booking'}${choliNamesSummary} of ₹${totalAmt.toLocaleString('en-IN')} at ${parlourTitle} is confirmed & fully paid. Thank you!`);
  } else if (paid > 0) {
    waText = encodeURIComponent(`Hello ${a.customer_name}! Thank you for your advance payment of ₹${paid.toLocaleString('en-IN')} at ${parlourTitle}${choliNamesSummary}. Remaining balance is ₹${due.toLocaleString('en-IN')}. See you soon!`);
  } else {
    waText = encodeURIComponent(`Hello ${a.customer_name}! Your ${isBridal ? 'Bridal Package' : 'booking'}${choliNamesSummary} of ₹${totalAmt.toLocaleString('en-IN')} at ${parlourTitle} on ${a.appointment_date} is confirmed. See you soon!`);
  }

  const metaParts = [];
  if (isBridal) {
    metaParts.push(`<span class="font-semibold text-[#9F1239]">Bridal${a.sessions && a.sessions.length > 0 ? ' (' + a.sessions.length + ' Days)' : ''}</span>`);
  }
  if (a.cholis && a.cholis.length > 0) {
    metaParts.push(`<span class="font-medium text-[#1A1715]">${a.cholis.length} ${a.cholis.length === 1 ? 'Choli' : 'Cholis'}</span>`);
  }
  metaParts.push(renderStatusBadge(a.status));
  metaParts.push(paymentMetaHtml);
  if (a.staff_name) {
    metaParts.push(`<span class="text-[#6B645E]">${escapeHtml(a.staff_name)}</span>`);
  }

  return `
  <article class="surface-card rounded-2xl ${isCancelled ? 'opacity-70' : ''} p-4 sm:p-5 flex flex-col justify-between gap-3.5 w-full min-w-0">
    <div class="space-y-3">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0 flex-1">
          <button type="button" onclick="openCustomerHistoryByAppt(${a.id})" class="text-left font-semibold text-[#1A1715] hover:text-[#9F1239] text-base leading-snug truncate max-w-full ${isCancelled ? 'line-through text-[#6B645E]' : ''}" title="View customer history">
            ${safeCustomerName}
          </button>
          <div class="mt-1 flex items-center gap-1.5 flex-wrap text-xs text-[#6B645E] tabular-nums">
            ${metaParts.join('<span aria-hidden="true" class="text-[#C8BFB6]">·</span>')}
          </div>
        </div>
        <div class="text-right shrink-0 tabular-nums">
          <p class="text-lg font-bold ${isCancelled ? 'text-[#6B645E] line-through' : 'text-[#1A1715]'}">₹${totalAmt.toLocaleString('en-IN')}</p>
          ${!isCancelled && paid > 0 && due > 0 ? `<p class="text-[11px] font-semibold text-amber-700">Due ₹${due.toLocaleString('en-IN')}</p>` : ''}
        </div>
      </div>

      <div class="flex items-center justify-between gap-3 text-xs text-[#6B645E] py-2 border-y border-[#EFEAE4] tabular-nums">
        <span class="font-mono truncate">${escapeHtml(a.appointment_date)} <strong class="text-[#1A1715] font-semibold">${escapeHtml(a.appointment_time)}</strong></span>
        <span class="font-mono text-[#1A1715] shrink-0">${safePhone}</span>
      </div>

      ${a.sessions && a.sessions.length > 0 ? `
      <div class="space-y-1.5">
        <p class="text-xs font-semibold text-[#1A1715]">Scheduled Sessions (${a.sessions.length})</p>
        <div class="divide-y divide-[#EFEAE4] bg-[#FAF8F6] rounded-xl border border-[#EFEAE4] px-3">
          ${a.sessions
            .map(
              (sess, idx) => `
            <div class="py-2 text-xs flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <p class="font-semibold text-[#1A1715] truncate">${idx + 1}. ${escapeHtml(sess.session_title || 'Day ' + (idx + 1))}</p>
                ${sess.services_list ? `<p class="text-[11px] text-[#6B645E] truncate mt-0.5">${escapeHtml(sess.services_list)}</p>` : ''}
              </div>
              <div class="text-right shrink-0 font-mono text-[11px] text-[#6B645E] tabular-nums">
                <div>${escapeHtml(sess.session_date)}</div>
                <div class="text-[#9F1239] font-semibold">${escapeHtml(sess.session_time)}</div>
              </div>
            </div>`
            )
            .join('')}
        </div>
      </div>` : ''}

      ${a.cholis && a.cholis.length > 0 ? `
      <div class="space-y-1.5">
        <p class="text-xs font-semibold text-[#1A1715]">Bridal Cholis (${a.cholis.length})</p>
        <div class="divide-y divide-[#EFEAE4] bg-[#FAF8F6] rounded-xl border border-[#EFEAE4] px-3">
          ${a.cholis
            .map(
              (ch) => `
            <div class="py-2 text-xs flex items-center justify-between gap-2">
              <div class="min-w-0 flex-1">
                <p class="font-medium text-[#1A1715] truncate">${escapeHtml(ch.choli_name)}</p>
                ${ch.return_date ? `<p class="text-[11px] text-[#6B645E] font-mono tabular-nums">Return ${escapeHtml(ch.return_date)}</p>` : ''}
              </div>
              <span class="font-semibold font-mono tabular-nums text-[#9F1239] shrink-0">₹${Number(ch.rent_price || 0).toLocaleString('en-IN')}</span>
            </div>`
            )
            .join('')}
        </div>
      </div>` : ''}

      ${(!a.sessions || a.sessions.length === 0) && (a.services_list || a.notes) ? `
      <p class="text-xs text-[#6B645E] leading-relaxed line-clamp-2">
        <span class="font-medium text-[#1A1715]">Services:</span> ${escapeHtml(a.services_list || a.notes)}
      </p>` : ''}
    </div>

    <div class="space-y-2 pt-2 border-t border-[#EFEAE4]">
      <div class="grid grid-cols-4 gap-1.5 text-xs font-semibold">
        <a href="tel:${safePhone}" class="min-h-[40px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] flex items-center justify-center gap-1.5 transition whitespace-nowrap">
          <i class="fa-solid fa-phone text-[11px] text-[#6B645E]"></i><span>Call</span>
        </a>
        <a href="https://wa.me/${waPhone}?text=${waText}" target="_blank" rel="noopener" class="min-h-[40px] rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 flex items-center justify-center gap-1.5 transition whitespace-nowrap">
          <i class="fa-brands fa-whatsapp text-sm"></i><span>Chat</span>
        </a>
        ${isCancelled ? `
        <button type="button" onclick="updateOrderStatus(${a.id}, 'confirmed')" class="min-h-[40px] rounded-xl bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100 flex items-center justify-center gap-1 transition whitespace-nowrap">
          <i class="fa-solid fa-rotate-left text-[11px]"></i><span>Reopen</span>
        </button>
        <button type="button" onclick="deleteAppointment(${a.id})" class="min-h-[40px] rounded-xl bg-[#FDF2F4] border border-[#F9C9D3] text-[#9F1239] hover:bg-[#FCE4E8] flex items-center justify-center gap-1 transition whitespace-nowrap">
          <i class="fa-solid fa-trash-can text-[11px]"></i><span>Delete</span>
        </button>` : `
        <button type="button" onclick="openPaymentModal(${a.id})" class="min-h-[40px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] flex items-center justify-center gap-1.5 transition whitespace-nowrap">
          <i class="fa-solid fa-wallet text-[11px] text-[#9F1239]"></i><span>Pay</span>
        </button>
        <button type="button" onclick="updateOrderStatus(${a.id}, '${isCompleted ? 'confirmed' : 'completed'}')" class="min-h-[40px] rounded-xl ${isCompleted ? 'bg-[#F4EFEA] border border-[#DDD5CC] text-[#1A1715]' : 'bg-[#FDF2F4] border border-[#F9C9D3] text-[#9F1239] hover:bg-[#FCE4E8]'} flex items-center justify-center gap-1.5 transition whitespace-nowrap">
          <i class="fa-solid ${isCompleted ? 'fa-rotate-left' : 'fa-check'} text-[11px]"></i><span>${isCompleted ? 'Undo' : 'Done'}</span>
        </button>`}
      </div>
      ${!isCancelled ? `
      <div class="flex items-center justify-between gap-2 text-xs pt-0.5">
        <button type="button" onclick="openBillModal(${a.id})" class="text-emerald-700 hover:text-emerald-900 font-semibold py-1 flex items-center gap-1.5 transition">
          <i class="fa-solid fa-file-invoice text-[11px]"></i> Bill / WhatsApp Receipt
        </button>
        <div class="flex items-center gap-3">
          <button type="button" onclick="openEditBookingModal(${a.id})" class="text-[#6B645E] hover:text-[#1A1715] font-medium py-1 transition">Edit</button>
          ${!isCompleted ? `<button type="button" onclick="confirmCancelAppointment(${a.id})" class="text-[#9F1239] hover:text-[#6D0F2D] font-medium py-1 transition">Cancel</button>` : ''}
        </div>
      </div>` : ''}
    </div>
  </article>`;
}

let ordersSearchTimer = null;
function debouncedLoadAppointments() {
  clearTimeout(ordersSearchTimer);
  ordersSearchTimer = setTimeout(() => {
    currentOrdersPage = 1;
    loadAppointments();
  }, 250);
}

async function loadAppointments() {
  try {
    const search = document.getElementById('orderSearch').value.trim();
    const url = `/api/appointments?filter=${encodeURIComponent(currentFilter)}&search=${encodeURIComponent(search)}&page=${currentOrdersPage}&limit=${ORDERS_PAGE_SIZE}`;
    const res = await apiFetch(url);
    const data = await res.json();

    const items = Array.isArray(data) ? data : (data.items || []);
    const total = data.total ?? items.length;
    const totalPages = data.totalPages ?? 1;
    const page = data.page ?? currentOrdersPage;

    const banner = document.getElementById('duplicateNoticeBanner');
    if (banner) {
      banner.classList.toggle('hidden', !data.hasDuplicates);
    }

    renderOrdersPage(items, total, page, totalPages);
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load appointments:', err);
  }
}

function renderOrdersPage(items, total, page, totalPages) {
  const container = document.getElementById('appointmentsList');
  const paginationContainer = document.getElementById('appointmentsPagination');

  if (!items || items.length === 0) {
    if (paginationContainer) paginationContainer.classList.add('hidden');
    container.innerHTML = `
      <div class="col-span-full surface-card p-10 rounded-2xl text-center space-y-3 w-full">
        <h4 class="font-semibold text-[#1A1715] text-lg serif">No Orders Found</h4>
        <p class="text-xs text-[#6B645E] max-w-xs mx-auto">No bookings match your current filter or search query.</p>
        <button type="button" onclick="openBookingModal()" class="min-h-[42px] px-5 rounded-xl atelier-btn text-xs font-semibold">
          <i class="fa-solid fa-plus mr-1.5"></i> Book New Order
        </button>
      </div>`;
    return;
  }

  container.innerHTML = items.map((a) => generateOrderCardHtml(a)).join('');

  if (paginationContainer) {
    if (totalPages <= 1) {
      paginationContainer.classList.add('hidden');
    } else {
      const startIndex = (page - 1) * ORDERS_PAGE_SIZE + 1;
      const endIndex = Math.min(page * ORDERS_PAGE_SIZE, total);
      paginationContainer.classList.remove('hidden');
      paginationContainer.innerHTML = `
        <div class="surface-card px-4 py-3 rounded-2xl flex items-center justify-between text-xs tabular-nums">
          <div class="text-[#6B645E]">
            Showing <strong class="text-[#1A1715]">${startIndex}–${endIndex}</strong> of <strong class="text-[#1A1715]">${total}</strong>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" onclick="changeOrdersPage(${page - 1})" ${page <= 1 ? 'disabled class="opacity-40 cursor-not-allowed min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] font-medium"' : 'class="min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] font-semibold transition"'}>
              Prev
            </button>
            <span class="px-2 text-[#1A1715] font-mono font-semibold">${page} / ${totalPages}</span>
            <button type="button" onclick="changeOrdersPage(${page + 1})" ${page >= totalPages ? 'disabled class="opacity-40 cursor-not-allowed min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] font-medium"' : 'class="min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] font-semibold transition"'}>
              Next
            </button>
          </div>
        </div>`;
    }
  }
}

function changeOrdersPage(newPage) {
  if (newPage < 1) return;
  currentOrdersPage = newPage;
  loadAppointments();
  const target = document.getElementById('tab-appointments');
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setOrderFilter(filter) {
  currentFilter = filter;
  currentOrdersPage = 1;
  document.querySelectorAll('.order-filter-btn').forEach((btn) => {
    btn.classList.remove('bg-white', 'text-[#1A1715]', 'shadow-sm', 'font-semibold');
    btn.classList.add('text-[#6B645E]', 'font-medium');
  });
  const active = document.getElementById('filter-' + filter);
  if (active) {
    active.classList.add('bg-white', 'text-[#1A1715]', 'shadow-sm', 'font-semibold');
    active.classList.remove('text-[#6B645E]', 'font-medium');
  }
  loadAppointments();
}

function renderStatusBadge(status) {
  const labels = {
    confirmed: '<span class="text-indigo-700 font-medium">Confirmed</span>',
    completed: '<span class="text-emerald-700 font-semibold">Completed</span>',
    pending: '<span class="text-amber-700 font-medium">Pending</span>',
    cancelled: '<span class="text-[#9F1239] font-medium">Cancelled</span>',
  };
  return labels[status] || labels.confirmed;
}

async function confirmCancelAppointment(id) {
  const appt = appointmentsCache.get(id);
  const name = appt?.customer_name || 'this customer';
  const confirmed = await showConfirm('Cancel Booking', `Are you sure you want to cancel the appointment for "${name}"?`);
  if (confirmed) {
    await updateOrderStatus(id, 'cancelled');
    showToast('Appointment cancelled.', 'info');
  }
}

async function updateOrderStatus(id, newStatus) {
  try {
    const res = await apiFetch('/api/appointments/' + id, {
      method: 'PATCH',
      body: JSON.stringify({ status: newStatus }),
    });
    if (!res.ok) {
      const err = await res.json();
      showToast(err.error || 'Failed to update status', 'error');
      return;
    }
    refreshAllOrderViews();
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error updating order', 'error');
  }
}

async function deleteAppointment(id) {
  const confirmed = await showConfirm('Delete Permanently', 'Delete this order and all its payment records? This cannot be undone.');
  if (!confirmed) return;
  try {
    const res = await apiFetch('/api/appointments/' + id, { method: 'DELETE' });
    if (res.ok) {
      showToast('Order permanently deleted.', 'success');
      refreshAllOrderViews();
    } else {
      showToast('Failed to delete order.', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error deleting order', 'error');
  }
}

async function mergeDuplicatesFromUi(btn) {
  const originalText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Merging...';
  }
  try {
    const res = await apiFetch('/api/appointments/merge-duplicates', { method: 'POST' });
    const data = await res.json();
    if (res.ok && data.success) {
      const count = data.removedCount || 0;
      const groups = data.mergedGroups || 0;
      const msg = count > 0
        ? `Merged ${groups} duplicate group(s) (removed ${count} duplicate order(s)).`
        : 'All orders are already clean — no duplicates found.';
      const statusEl = document.getElementById('mergeStatusMsg');
      if (statusEl) {
        statusEl.textContent = msg;
        statusEl.classList.remove('hidden');
        setTimeout(() => statusEl.classList.add('hidden'), 5000);
      }
      showToast(msg, 'success');
      refreshAllOrderViews();
    } else {
      showToast(data.error || 'Failed to merge duplicates', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Error merging duplicates', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalText;
    }
  }
}

function refreshAllOrderViews() {
  loadAppointments();
  loadDashboard();
  loadReminders();
  loadStaff();
  loadCholis();
  loadCholiOptions();
  loadCalendarSummary();
  loadCalendarDateOrders(selectedCalendarDate);
}

// ─────────────────────────────────────────────
// CALENDAR VIEW
// ─────────────────────────────────────────────
function switchOrdersSubView(view) {
  ordersSubView = view;
  const listBtn = document.getElementById('ordersSubViewBtn-list');
  const calBtn = document.getElementById('ordersSubViewBtn-calendar');
  const listView = document.getElementById('ordersListView');
  const calView = document.getElementById('ordersCalendarView');

  if (view === 'calendar') {
    listBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition text-[#6B645E] hover:text-[#1A1715] flex items-center justify-center gap-1.5 whitespace-nowrap';
    calBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition bg-white text-[#1A1715] shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap';
    listView.classList.add('hidden');
    calView.classList.remove('hidden');
    loadCalendarSummary();
    loadCalendarDateOrders(selectedCalendarDate);
  } else {
    listBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition bg-white text-[#1A1715] shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap';
    calBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition text-[#6B645E] hover:text-[#1A1715] flex items-center justify-center gap-1.5 whitespace-nowrap';
    listView.classList.remove('hidden');
    calView.classList.add('hidden');
    loadAppointments();
  }
}

async function loadCalendarSummary() {
  try {
    const res = await apiFetch('/api/calendar-summary?month=' + encodeURIComponent(currentCalendarMonth));
    const data = await res.json();
    calendarSummaryData = data.summary || {};
    renderCalendarGrid();
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load calendar summary', err);
  }
}

function renderCalendarGrid() {
  const [yearStr, monthStr] = currentCalendarMonth.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10) - 1;
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const titleEl = document.getElementById('calMonthTitle');
  if (titleEl) titleEl.textContent = `${monthNames[month]} ${year}`;
  const directPicker = document.getElementById('calDirectMonthPicker');
  if (directPicker) directPicker.value = currentCalendarMonth;

  const daysInMonth = new Date(year, month + 1, 0).getDate();
  let firstDay = new Date(year, month, 1).getDay();
  firstDay = firstDay === 0 ? 6 : firstDay - 1;

  const todayStr = getLocalTodayStr();
  const gridContainer = document.getElementById('calendarDaysGrid');
  if (!gridContainer) return;

  let html = '';
  for (let i = 0; i < firstDay; i++) {
    html += `<div class="h-14 sm:h-16 rounded-xl bg-[#FAF8F6]/50"></div>`;
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dayStr = String(day).padStart(2, '0');
    const dateStr = `${yearStr}-${monthStr}-${dayStr}`;
    const isToday = dateStr === todayStr;
    const isSelected = dateStr === selectedCalendarDate;
    const orderCount = calendarSummaryData[dateStr]?.total_orders || 0;

    let cellBg = 'bg-[#FAF8F6] border-[#EFEAE4] text-[#1A1715] hover:bg-[#F4EFEA]';
    if (isSelected) {
      cellBg = 'bg-[#9F1239] border-[#9F1239] text-white font-semibold';
    } else if (isToday) {
      cellBg = 'bg-[#FDF2F4] border-[#9F1239] font-semibold text-[#9F1239]';
    }

    const countHtml = orderCount > 0
      ? `<span class="text-[10px] font-mono font-semibold tabular-nums ${isSelected ? 'text-white/95' : 'text-[#9F1239]'}">${orderCount}</span>`
      : '';

    html += `
      <button type="button" onclick="selectCalendarDate('${dateStr}')"
        class="h-14 sm:h-16 p-1.5 rounded-xl border flex flex-col items-center justify-between transition active:scale-95 tabular-nums ${cellBg}">
        <span class="text-xs">${day}</span>
        <div class="h-4 flex items-center justify-center">${countHtml}</div>
      </button>`;
  }

  gridContainer.innerHTML = html;
}

function selectCalendarDate(dateStr) {
  selectedCalendarDate = dateStr;
  renderCalendarGrid();
  loadCalendarDateOrders(dateStr);
}

function changeCalendarMonth(delta) {
  const [yearStr, monthStr] = currentCalendarMonth.split('-');
  let year = parseInt(yearStr, 10);
  let month = parseInt(monthStr, 10) - 1 + delta;
  if (month < 0) { month = 11; year -= 1; }
  else if (month > 11) { month = 0; year += 1; }
  currentCalendarMonth = `${year}-${String(month + 1).padStart(2, '0')}`;
  loadCalendarSummary();
}

function onDirectMonthPick(val) {
  if (!val) return;
  currentCalendarMonth = val;
  loadCalendarSummary();
}

function jumpToToday() {
  currentCalendarMonth = getLocalMonthStr();
  selectedCalendarDate = getLocalTodayStr();
  loadCalendarSummary();
  loadCalendarDateOrders(selectedCalendarDate);
}

function openBookingForSelectedDate() {
  openBookingModal(selectedCalendarDate);
}

async function loadCalendarDateOrders(dateStr) {
  const targetDate = dateStr || selectedCalendarDate;
  const listContainer = document.getElementById('calendarDateAppointmentsList');
  if (!listContainer) return;

  listContainer.innerHTML = '<div class="py-6 text-center text-xs text-slate-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading bookings...</div>';

  try {
    const res = await apiFetch('/api/appointments?date=' + encodeURIComponent(targetDate));
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data.items || []);

    const dateObj = parseLocalDate(targetDate);
    document.getElementById('calSelectedDateTitle').textContent = dateObj.toLocaleDateString('en-IN', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    });

    const todayStr = getLocalTodayStr();
    const tagEl = document.getElementById('calSelectedDateTag');
    if (targetDate === todayStr) {
      tagEl.textContent = 'Today';
      tagEl.className = 'text-xs font-semibold text-[#9F1239]';
    } else {
      tagEl.textContent = targetDate;
      tagEl.className = 'text-xs font-mono text-[#6B645E]';
    }

    let count = 0, totalAmt = 0, paidAmt = 0;
    list.forEach((a) => {
      if (a.status !== 'cancelled') {
        count++;
        totalAmt += Number(a.total_amount || 0);
        paidAmt += Number(a.paid_amount || 0);
      }
    });
    const dueAmt = Math.max(0, totalAmt - paidAmt);

    document.getElementById('calDispOrderCount').textContent = `${count} ${count === 1 ? 'Order' : 'Orders'}`;
    document.getElementById('calDispTotalAmt').textContent = '₹' + totalAmt.toLocaleString('en-IN');
    document.getElementById('calDispPaidAmt').textContent = '₹' + paidAmt.toLocaleString('en-IN');
    document.getElementById('calDispDueAmt').textContent = '₹' + dueAmt.toLocaleString('en-IN');

    renderCalendarTimeSlots(targetDate, list);

    if (list.length === 0) {
      listContainer.innerHTML = `
        <div class="p-6 rounded-2xl bg-[#FAF8F6] border border-[#EFEAE4] text-center space-y-2.5">
          <p class="text-xs font-medium text-[#6B645E]">No appointments scheduled for this date.</p>
          <button type="button" onclick="openBookingForSelectedDate()" class="min-h-[40px] px-4 rounded-xl atelier-btn font-semibold text-xs">
            <i class="fa-solid fa-plus text-[10px] mr-1"></i> Add Booking
          </button>
        </div>`;
      return;
    }

    listContainer.innerHTML = list.map((a) => generateOrderCardHtml(a)).join('');
  } catch (err) {
    if (err.message !== 'Unauthorized') {
      listContainer.innerHTML = '<p class="text-xs text-[#9F1239] text-center py-4">Failed to load bookings for this date.</p>';
    }
  }
}

function renderCalendarTimeSlots(dateStr, appointments) {
  const container = document.getElementById('calendarSlotTimeline');
  if (!container) return;

  const hours = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'];
  const active = (appointments || []).filter((a) => a.status !== 'cancelled');

  const slotMap = {};
  active.forEach((a) => {
    const sess = (a.sessions || []).find((s) => s.session_date === dateStr);
    const t = sess ? sess.session_time : a.appointment_time;
    const hr = String(t || '').slice(0, 2);
    if (!slotMap[hr]) slotMap[hr] = [];
    slotMap[hr].push({ id: a.id, name: a.customer_name, time: t });
  });

  container.innerHTML = hours
    .map((slot) => {
      const hr = slot.slice(0, 2);
      const booked = slotMap[hr] || [];
      if (booked.length > 0) {
        const label = booked.length === 1 ? booked[0].name : `${booked.length} Booked`;
        return `
          <button type="button" onclick="openBookingModal('${dateStr}', '${slot}')"
            class="min-h-[54px] p-2.5 rounded-xl bg-[#FDF2F4] border border-[#F9C9D3] text-left hover:bg-[#FCE4E8] transition">
            <span class="font-mono font-semibold text-[#9F1239] tabular-nums block">${slot}</span>
            <p class="text-[11px] font-medium text-[#1A1715] truncate mt-0.5">${escapeHtml(label)}</p>
          </button>`;
      }
      return `
        <button type="button" onclick="openBookingModal('${dateStr}', '${slot}')"
          class="min-h-[54px] p-2.5 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-left hover:bg-[#F4EFEA] transition">
          <span class="font-mono font-semibold text-[#1A1715] tabular-nums block">${slot}</span>
          <p class="text-[11px] text-emerald-700 font-medium mt-0.5">Open</p>
        </button>`;
    })
    .join('');
}

// ─────────────────────────────────────────────
// CUSTOMER AUTOFILL & HISTORY MODAL
// ─────────────────────────────────────────────
let custSuggestTimer = null;
let lastCustomerSuggestions = [];

function handleCustomerSuggest(query) {
  clearTimeout(custSuggestTimer);
  const trimmed = String(query || '').trim();
  const box = document.getElementById('customerSuggestBox');
  if (trimmed.length < 2) {
    box.classList.add('hidden');
    return;
  }
  custSuggestTimer = setTimeout(async () => {
    try {
      const res = await apiFetch('/api/customers?search=' + encodeURIComponent(trimmed));
      const list = await res.json();
      lastCustomerSuggestions = Array.isArray(list) ? list : [];
      if (lastCustomerSuggestions.length === 0) {
        box.classList.add('hidden');
        return;
      }
      box.innerHTML = lastCustomerSuggestions
        .slice(0, 6)
        .map(
          (c, idx) => `
          <button type="button" onclick="pickSuggestedCustomer(${idx})" class="w-full px-3 py-2 text-left hover:bg-rose-50 flex items-center justify-between gap-2 text-xs transition">
            <div class="min-w-0">
              <p class="font-bold text-slate-900 truncate">${escapeHtml(c.customer_name)}</p>
              <p class="text-[10px] text-slate-500 font-mono">${escapeHtml(c.customer_phone)}</p>
            </div>
            <div class="text-right shrink-0">
              <span class="text-[10px] font-bold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full">${c.visit_count} ${c.visit_count === 1 ? 'visit' : 'visits'}</span>
              ${c.total_due > 0 ? `<p class="text-[10px] font-bold text-amber-600 mt-0.5">Due ₹${Number(c.total_due).toLocaleString('en-IN')}</p>` : ''}
            </div>
          </button>`
        )
        .join('');
      box.classList.remove('hidden');
    } catch {}
  }, 220);
}

function pickSuggestedCustomer(idx) {
  const c = lastCustomerSuggestions[idx];
  if (!c) return;
  document.getElementById('bCustomerName').value = c.customer_name;
  document.getElementById('bCustomerPhone').value = c.customer_phone;
  document.getElementById('customerSuggestBox').classList.add('hidden');

  const badge = document.getElementById('returningCustomerBadge');
  const txt = document.getElementById('returningCustomerText');
  const histBtn = document.getElementById('returningCustomerHistoryBtn');
  txt.textContent = `Returning client • ${c.visit_count} visit(s) • Total ₹${Number(c.total_spend || 0).toLocaleString('en-IN')}${c.total_due > 0 ? ` • Due ₹${Number(c.total_due).toLocaleString('en-IN')}` : ''}`;
  histBtn.onclick = () => openCustomerHistory(c.customer_phone);
  badge.classList.remove('hidden');
}

function openCustomerHistoryByAppt(apptId) {
  const appt = appointmentsCache.get(apptId);
  if (appt?.customer_phone) {
    openCustomerHistory(appt.customer_phone);
  }
}

async function openCustomerHistory(phone) {
  const modal = document.getElementById('customerHistoryModal');
  modal.classList.remove('hidden');
  document.getElementById('custHistList').innerHTML =
    '<p class="text-xs text-slate-400 text-center py-6"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading visit history...</p>';

  try {
    const res = await apiFetch('/api/customers/' + encodeURIComponent(phone) + '/history');
    const data = await res.json();
    document.getElementById('custHistName').textContent = data.customerName || 'Customer History';
    document.getElementById('custHistPhone').textContent = data.customerPhone || phone;
    document.getElementById('custHistVisits').textContent = data.summary?.visits ?? 0;
    document.getElementById('custHistSpend').textContent = '₹' + Number(data.summary?.totalSpend || 0).toLocaleString('en-IN');
    document.getElementById('custHistDue').textContent = '₹' + Number(data.summary?.totalDue || 0).toLocaleString('en-IN');

    const visits = data.visits || [];
    if (visits.length === 0) {
      document.getElementById('custHistList').innerHTML = '<p class="text-xs text-slate-400 text-center py-4">No past bookings found.</p>';
      return;
    }

    document.getElementById('custHistList').innerHTML = visits
      .map(
        (v) => `
        <div class="p-3 bg-slate-50 border border-slate-200/80 rounded-2xl text-xs space-y-1">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-slate-800">${escapeHtml(v.appointment_date)} <span class="text-slate-400 font-normal">${escapeHtml(v.appointment_time)}</span></span>
            ${renderStatusBadge(v.status)}
          </div>
          <p class="text-[11px] text-slate-600 truncate">${escapeHtml(v.services_list || v.notes || 'General Booking')}</p>
          <div class="flex items-center justify-between text-[11px] pt-1 border-t border-slate-200/60">
            <span>Bill: <strong>₹${Number(v.total_amount || 0).toLocaleString('en-IN')}</strong></span>
            <span class="text-emerald-700 font-semibold">Paid: ₹${Number(v.paid_amount || 0).toLocaleString('en-IN')}</span>
            <span class="${Number(v.due_amount || 0) > 0 ? 'text-amber-600 font-bold' : 'text-slate-400'}">Due: ₹${Number(v.due_amount || 0).toLocaleString('en-IN')}</span>
          </div>
        </div>`
      )
      .join('');
  } catch (err) {
    if (err.message !== 'Unauthorized') {
      document.getElementById('custHistList').innerHTML = '<p class="text-xs text-rose-500 text-center py-4">Failed to load history.</p>';
    }
  }
}

function closeCustomerHistoryModal() {
  document.getElementById('customerHistoryModal').classList.add('hidden');
}

// ─────────────────────────────────────────────
// PAYMENT & EMI INSTALLMENTS MODAL
// ─────────────────────────────────────────────
let currentPaymentAppointmentId = null;
let currentPaymentAppointment = null;

function openPaymentModal(apptId) {
  currentPaymentAppointmentId = apptId;
  document.getElementById('paymentModal').classList.remove('hidden');
  document.getElementById('payRecordAmount').value = '';
  document.getElementById('payRecordNote').value = '';
  loadPaymentHistory(apptId);
}

function closePaymentModal() {
  document.getElementById('paymentModal').classList.add('hidden');
  currentPaymentAppointmentId = null;
  currentPaymentAppointment = null;
}

function openBillFromPaymentModal() {
  const apptId = currentPaymentAppointmentId;
  if (!apptId) return;
  closePaymentModal();
  openBillModal(apptId);
}

// ─────────────────────────────────────────────
// CUSTOMER BILL & OPTIONAL WHATSAPP RECEIPT
// ─────────────────────────────────────────────
let currentBillData = null;

async function openBillModal(apptId) {
  const modal = document.getElementById('billModal');
  const preview = document.getElementById('billPreviewContainer');
  if (!modal || !preview) return;

  currentBillData = null;
  document.getElementById('billModalNumber').textContent = `Invoice #VBP-${String(apptId).padStart(4, '0')}`;
  preview.innerHTML = '<p class="text-center text-slate-400 py-6"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading bill...</p>';
  modal.classList.remove('hidden');

  try {
    const res = await apiFetch(`/api/appointments/${apptId}/bill`);
    const data = await res.json();
    if (!res.ok || !data.appointment) {
      preview.innerHTML = `<p class="text-center text-rose-500 py-4">${escapeHtml(data.error || 'Could not load bill details.')}</p>`;
      return;
    }

    currentBillData = data;
    document.getElementById('billModalNumber').textContent = `Invoice #${data.billNo} • ${data.appointment.appointment_date}`;
    const phoneInput = document.getElementById('billRecipientPhone');
    if (phoneInput) phoneInput.value = data.appointment.customer_phone || '';
    const incPay = document.getElementById('billIncludePayments');
    if (incPay) incPay.checked = (data.payments || []).length > 0;

    renderBillPreviewCard(data);
    updateBillWhatsappLink();

    const shareBtn = document.getElementById('billSharePdfBtn');
    if (shareBtn) {
      const canNativeShareFile = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function';
      shareBtn.classList.toggle('hidden', !canNativeShareFile);
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') {
      preview.innerHTML = '<p class="text-center text-rose-500 py-4">Network error loading bill.</p>';
    }
  }
}

function closeBillModal() {
  document.getElementById('billModal')?.classList.add('hidden');
  currentBillData = null;
}

function renderBillPreviewCard(data) {
  const preview = document.getElementById('billPreviewContainer');
  if (!preview || !data) return;

  const a = data.appointment;
  const isBridal = a.is_bridal === 1 || (a.sessions && a.sessions.length > 0) || (a.cholis && a.cholis.length > 0);
  const total = Number(data.total || 0);
  const paid = Number(data.paid || 0);
  const due = Number(data.balanceDue || 0);
  const statusLabel = due <= 0 && total > 0 ? 'PAID IN FULL' : paid > 0 ? 'PARTIAL PAID' : 'PAYMENT DUE';
  const statusClass =
    due <= 0 && total > 0
      ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
      : paid > 0
      ? 'bg-amber-100 text-amber-800 border-amber-200'
      : 'bg-rose-100 text-rose-800 border-rose-200';

  const servicesHtml = (a.services || []).length > 0
    ? a.services
        .map(
          (s) => `
        <div class="flex items-center justify-between gap-2 text-[11px] py-0.5">
          <span class="text-slate-700 truncate">${escapeHtml(s.service_name)}</span>
          <span class="font-semibold text-slate-900 shrink-0">₹${Number(s.price || 0).toLocaleString('en-IN')}</span>
        </div>`
        )
        .join('')
    : a.services_list
    ? `<p class="text-[11px] text-slate-700">${escapeHtml(a.services_list)}</p>`
    : '';

  const sessionsHtml =
    a.sessions && a.sessions.length > 0
      ? `
      <div class="pt-2 border-t border-slate-100 space-y-1">
        <p class="text-[10px] font-bold text-rose-700 uppercase tracking-wider">Bridal Schedule (${a.sessions.length} Days)</p>
        ${a.sessions
          .map(
            (s, i) => `
          <div class="bg-rose-50/60 border border-rose-100 rounded-lg px-2 py-1 text-[11px]">
            <div class="flex items-center justify-between gap-2 font-bold text-slate-800">
              <span class="truncate">${i + 1}. ${escapeHtml(s.session_title || 'Day ' + (i + 1))}</span>
              <span class="text-[10px] text-rose-700 shrink-0">${escapeHtml(s.session_date)} ${escapeHtml(s.session_time)}</span>
            </div>
            ${s.services_list ? `<p class="text-[10px] text-slate-500 mt-0.5">${escapeHtml(s.services_list)}</p>` : ''}
          </div>`
          )
          .join('')}
      </div>`
      : '';

  const cholisHtml =
    a.cholis && a.cholis.length > 0
      ? `
      <div class="pt-2 border-t border-slate-100 space-y-1">
        <p class="text-[10px] font-bold text-amber-800 uppercase tracking-wider">Bridal Cholis (${a.cholis.length})</p>
        ${a.cholis
          .map(
            (ch) => `
          <div class="flex items-center justify-between gap-2 text-[11px] bg-amber-50/60 border border-amber-100 rounded-lg px-2 py-1">
            <div class="min-w-0">
              <p class="font-bold text-slate-800 truncate">${escapeHtml(ch.choli_name)}</p>
              ${ch.return_date ? `<p class="text-[10px] text-amber-800">Return: ${escapeHtml(ch.return_date)}</p>` : ''}
            </div>
            <span class="font-bold text-rose-700 shrink-0">₹${Number(ch.rent_price || 0).toLocaleString('en-IN')}</span>
          </div>`
          )
          .join('')}
      </div>`
      : '';

  const paymentsHtml =
    (data.payments || []).length > 0
      ? `
      <div class="pt-2 border-t border-slate-100 space-y-1">
        <p class="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Payments Received</p>
        ${data.payments
          .map(
            (p) => `
          <div class="flex items-center justify-between text-[11px] text-slate-600">
            <span class="truncate">${escapeHtml(String(p.payment_date || '').slice(0, 10))} (${escapeHtml(String(p.payment_method || 'cash').toUpperCase())})${p.note ? ' - ' + escapeHtml(p.note) : ''}</span>
            <span class="font-bold text-emerald-700 shrink-0">₹${Number(p.amount || 0).toLocaleString('en-IN')}</span>
          </div>`
          )
          .join('')}
      </div>`
      : '';

  preview.innerHTML = `
    <div class="text-center border-b border-dashed border-rose-200 pb-2.5">
      <h4 class="font-bold text-slate-900 serif text-base">${escapeHtml(data.parlourName || parlourTitle)}</h4>
      ${data.parlourPhone ? `<p class="text-[11px] text-slate-500 font-mono">${escapeHtml(data.parlourPhone)}</p>` : ''}
      <div class="mt-1.5 flex items-center justify-center gap-1.5 flex-wrap">
        <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">${isBridal ? 'Bridal Package Bill' : 'Service Bill'}</span>
        <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${statusClass}">${statusLabel}</span>
      </div>
    </div>

    <div class="grid grid-cols-2 gap-1.5 text-[11px] bg-slate-50 rounded-xl p-2 border border-slate-100">
      <div><span class="text-slate-400">Customer:</span> <strong class="text-slate-900">${escapeHtml(a.customer_name)}</strong></div>
      <div class="text-right font-mono"><span class="text-slate-400">Bill:</span> <strong>${escapeHtml(data.billNo)}</strong></div>
      <div><span class="text-slate-400">Phone:</span> <span class="font-mono text-slate-700">${escapeHtml(a.customer_phone)}</span></div>
      <div class="text-right"><span class="text-slate-400">Date:</span> <span class="text-slate-700">${escapeHtml(a.appointment_date)}</span></div>
    </div>

    ${sessionsHtml}
    ${servicesHtml ? `<div class="pt-1.5 border-t border-slate-100"><p class="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">Services</p>${servicesHtml}</div>` : ''}
    ${cholisHtml}
    ${paymentsHtml}

    <div class="pt-2.5 border-t-2 border-dashed border-rose-200 space-y-1 text-xs">
      <div class="flex items-center justify-between font-bold text-slate-900">
        <span>Total Bill</span>
        <span>₹${total.toLocaleString('en-IN')}</span>
      </div>
      <div class="flex items-center justify-between text-emerald-700 font-semibold">
        <span>Amount Paid</span>
        <span>₹${paid.toLocaleString('en-IN')}</span>
      </div>
      <div class="flex items-center justify-between ${due > 0 ? 'text-amber-700' : 'text-emerald-700'} font-extrabold text-sm pt-1 border-t border-slate-100">
        <span>Balance Due</span>
        <span>₹${due.toLocaleString('en-IN')}</span>
      </div>
    </div>
  `;
}

function buildCustomerBillWhatsAppText(data, includePayments = true) {
  const a = data.appointment;
  const isBridal = a.is_bridal === 1 || (a.sessions && a.sessions.length > 0) || (a.cholis && a.cholis.length > 0);
  const total = Number(data.total || 0);
  const paid = Number(data.paid || 0);
  const due = Number(data.balanceDue || 0);
  const statusText = due <= 0 && total > 0 ? 'PAID IN FULL' : paid > 0 ? 'PARTIAL PAID' : 'UNPAID';

  const lines = [];
  lines.push(`*${data.parlourName || parlourTitle}*`);
  if (data.parlourPhone) lines.push(`Phone: ${data.parlourPhone}`);
  lines.push(`--------------------------`);
  lines.push(`*${isBridal ? 'BRIDAL PACKAGE BILL' : 'CUSTOMER BILL'}* (${data.billNo})`);
  lines.push(`Customer: *${a.customer_name}*`);
  lines.push(`Date: ${a.appointment_date} at ${a.appointment_time}`);

  if (a.sessions && a.sessions.length > 0) {
    lines.push(``);
    lines.push(`*Bridal Schedule:*`);
    a.sessions.forEach((s, idx) => {
      const srv = s.services_list ? ` - ${s.services_list}` : '';
      lines.push(`${idx + 1}. ${s.session_title || 'Day ' + (idx + 1)} (${s.session_date} ${s.session_time})${srv}`);
    });
  } else if (a.services && a.services.length > 0) {
    lines.push(``);
    lines.push(`*Services:*`);
    a.services.forEach((s) => {
      lines.push(`- ${s.service_name}: ₹${Number(s.price || 0).toLocaleString('en-IN')}`);
    });
  } else if (a.services_list) {
    lines.push(`Services: ${a.services_list}`);
  }

  if (a.cholis && a.cholis.length > 0) {
    lines.push(``);
    lines.push(`*Bridal Cholis:*`);
    a.cholis.forEach((ch) => {
      const ret = ch.return_date ? ` (Return: ${ch.return_date})` : '';
      lines.push(`- ${ch.choli_name}: ₹${Number(ch.rent_price || 0).toLocaleString('en-IN')}${ret}`);
    });
  }

  lines.push(``);
  lines.push(`*Bill Summary:*`);
  lines.push(`Total Bill: *₹${total.toLocaleString('en-IN')}*`);
  lines.push(`Paid: ₹${paid.toLocaleString('en-IN')}`);
  lines.push(`Balance Due: *₹${due.toLocaleString('en-IN')}*`);
  lines.push(`Status: ${statusText}`);

  if (includePayments && data.payments && data.payments.length > 0) {
    lines.push(``);
    lines.push(`*Payments Received:*`);
    data.payments.forEach((p) => {
      const dt = String(p.payment_date || '').slice(0, 10);
      const method = String(p.payment_method || 'cash').toUpperCase();
      lines.push(`- ₹${Number(p.amount || 0).toLocaleString('en-IN')} (${method}) on ${dt}`);
    });
  }

  lines.push(`--------------------------`);
  lines.push(`Thank you for choosing ${data.parlourName || parlourTitle}!`);
  return lines.join('\n');
}

function updateBillWhatsappLink() {
  if (!currentBillData) return;
  const link = document.getElementById('billWhatsappSendLink');
  const label = document.getElementById('billWhatsappBtnLabel');
  if (!link) return;

  const rawPhone = (document.getElementById('billRecipientPhone')?.value || '').trim();
  const waPhone = formatWhatsAppPhone(rawPhone);
  const includePayments = Boolean(document.getElementById('billIncludePayments')?.checked);
  const text = encodeURIComponent(buildCustomerBillWhatsAppText(currentBillData, includePayments));

  link.href = waPhone ? `https://wa.me/${waPhone}?text=${text}` : `https://wa.me/?text=${text}`;
  if (label) {
    label.textContent = rawPhone ? `Send Bill on WhatsApp (${rawPhone})` : 'Send Bill on WhatsApp (Choose Contact)';
  }
}

async function copyCustomerBillText() {
  if (!currentBillData) return;
  const includePayments = Boolean(document.getElementById('billIncludePayments')?.checked);
  const text = buildCustomerBillWhatsAppText(currentBillData, includePayments);
  try {
    await navigator.clipboard.writeText(text);
    showToast('Bill text copied! Paste anywhere to share.', 'success');
  } catch {
    showToast('Could not copy automatically. Use Send on WhatsApp.', 'info');
  }
}

function buildCustomerBillPdfDoc(data) {
  if (!window.jspdf || !window.jspdf.jsPDF) {
    showToast('PDF generator is still loading. Please try again.', 'error');
    return null;
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const a = data.appointment;
  const isBridal = a.is_bridal === 1 || (a.sessions && a.sessions.length > 0) || (a.cholis && a.cholis.length > 0);
  const total = Number(data.total || 0);
  const paid = Number(data.paid || 0);
  const due = Number(data.balanceDue || 0);

  // Header band
  doc.setFillColor(190, 18, 60);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont(undefined, 'bold');
  doc.text(data.parlourName || parlourTitle, 14, 15);
  doc.setFontSize(10);
  doc.setFont(undefined, 'normal');
  doc.text(`Phone: ${data.parlourPhone || ''}`, 14, 23);
  doc.setFontSize(12);
  doc.setFont(undefined, 'bold');
  doc.text(isBridal ? 'BRIDAL PACKAGE BILL' : 'CUSTOMER BILL', 196, 15, { align: 'right' });
  doc.setFontSize(9.5);
  doc.setFont(undefined, 'normal');
  doc.text(`Invoice: ${data.billNo}`, 196, 23, { align: 'right' });

  // Customer info box
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10);
  doc.setFont(undefined, 'bold');
  doc.text(`Billed To: ${a.customer_name}`, 14, 42);
  doc.setFont(undefined, 'normal');
  doc.text(`Mobile: ${a.customer_phone}`, 14, 48);
  if (a.staff_name) doc.text(`Beautician: ${a.staff_name}`, 14, 54);

  doc.text(`Booking Date: ${a.appointment_date} ${a.appointment_time}`, 196, 42, { align: 'right' });
  const statusStr = due <= 0 && total > 0 ? 'PAID IN FULL' : paid > 0 ? 'PARTIAL PAID' : 'PAYMENT DUE';
  doc.setFont(undefined, 'bold');
  doc.text(`Payment Status: ${statusStr}`, 196, 48, { align: 'right' });

  let cursorY = a.staff_name ? 61 : 56;

  // Sessions table (if Bridal)
  if (a.sessions && a.sessions.length > 0) {
    doc.autoTable({
      startY: cursorY,
      head: [['Day / Session', 'Date & Time', 'Included Services']],
      body: a.sessions.map((s, i) => [
        s.session_title || `Day ${i + 1}`,
        `${s.session_date} ${s.session_time}`,
        s.services_list || '-',
      ]),
      headStyles: { fillColor: [190, 18, 60], textColor: 255, fontSize: 9 },
      styles: { fontSize: 9, cellPadding: 3 },
      margin: { left: 14, right: 14 },
    });
    cursorY = doc.lastAutoTable.finalY + 6;
  }

  // Itemized Services & Cholis table
  const itemRows = [];
  if (a.services && a.services.length > 0) {
    a.services.forEach((s) => {
      itemRows.push(['Service', s.service_name, `Rs. ${Number(s.price || 0).toLocaleString('en-IN')}`]);
    });
  } else if (a.services_list) {
    itemRows.push(['Services', a.services_list, '-']);
  }
  if (a.cholis && a.cholis.length > 0) {
    a.cholis.forEach((ch) => {
      const desc = ch.return_date ? `${ch.choli_name} (Return: ${ch.return_date})` : ch.choli_name;
      itemRows.push(['Bridal Choli', desc, `Rs. ${Number(ch.rent_price || 0).toLocaleString('en-IN')}`]);
    });
  }

  if (itemRows.length > 0) {
    doc.autoTable({
      startY: cursorY,
      head: [['Type', 'Description', 'Amount']],
      body: itemRows,
      headStyles: { fillColor: [51, 65, 85], textColor: 255, fontSize: 9 },
      columnStyles: { 2: { halign: 'right', fontStyle: 'bold' } },
      styles: { fontSize: 9, cellPadding: 3 },
      margin: { left: 14, right: 14 },
    });
    cursorY = doc.lastAutoTable.finalY + 6;
  }

  // Payment history table
  const includePayments = Boolean(document.getElementById('billIncludePayments')?.checked);
  if (includePayments && data.payments && data.payments.length > 0) {
    doc.autoTable({
      startY: cursorY,
      head: [['Payment Date', 'Method', 'Note', 'Paid']],
      body: data.payments.map((p) => [
        String(p.payment_date || '').slice(0, 10),
        String(p.payment_method || 'cash').toUpperCase(),
        p.note || '-',
        `Rs. ${Number(p.amount || 0).toLocaleString('en-IN')}`,
      ]),
      headStyles: { fillColor: [16, 185, 129], textColor: 255, fontSize: 9 },
      columnStyles: { 3: { halign: 'right', fontStyle: 'bold' } },
      styles: { fontSize: 8.5, cellPadding: 2.5 },
      margin: { left: 14, right: 14 },
    });
    cursorY = doc.lastAutoTable.finalY + 8;
  }

  // Totals box
  doc.setFillColor(255, 241, 242);
  doc.roundedRect(120, cursorY, 76, 28, 3, 3, 'F');
  doc.setFontSize(10);
  doc.setTextColor(30, 41, 59);
  doc.setFont(undefined, 'normal');
  doc.text('Total Bill:', 125, cursorY + 8);
  doc.setFont(undefined, 'bold');
  doc.text(`Rs. ${total.toLocaleString('en-IN')}`, 191, cursorY + 8, { align: 'right' });

  doc.setFont(undefined, 'normal');
  doc.setTextColor(4, 120, 87);
  doc.text('Amount Paid:', 125, cursorY + 15);
  doc.setFont(undefined, 'bold');
  doc.text(`Rs. ${paid.toLocaleString('en-IN')}`, 191, cursorY + 15, { align: 'right' });

  doc.setFontSize(11);
  doc.setTextColor(due > 0 ? 180 : 4, due > 0 ? 83 : 120, due > 0 ? 9 : 87);
  doc.text('Balance Due:', 125, cursorY + 23);
  doc.text(`Rs. ${due.toLocaleString('en-IN')}`, 191, cursorY + 23, { align: 'right' });

  doc.setTextColor(100, 116, 139);
  doc.setFontSize(9);
  doc.setFont(undefined, 'italic');
  doc.text(`Thank you for visiting ${data.parlourName || parlourTitle}!`, 105, cursorY + 38, { align: 'center' });

  return doc;
}

function downloadCustomerBillPdf() {
  if (!currentBillData) return;
  const doc = buildCustomerBillPdfDoc(currentBillData);
  if (!doc) return;
  const safeName = (currentBillData.appointment.customer_name || 'Customer').replace(/[^a-zA-Z0-9]/g, '_');
  doc.save(`${currentBillData.billNo}_${safeName}.pdf`);
  showToast('PDF Bill downloaded!', 'success');
}

async function shareCustomerBillPdf() {
  if (!currentBillData) return;
  const doc = buildCustomerBillPdfDoc(currentBillData);
  if (!doc) return;
  try {
    const safeName = (currentBillData.appointment.customer_name || 'Customer').replace(/[^a-zA-Z0-9]/g, '_');
    const filename = `${currentBillData.billNo}_${safeName}.pdf`;
    const blob = doc.output('blob');
    const file = new File([blob], filename, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: `${currentBillData.parlourName || parlourTitle} Bill (${currentBillData.billNo})`,
        text: `Bill for ${currentBillData.appointment.customer_name}`,
        files: [file],
      });
    } else {
      doc.save(filename);
      showToast('PDF saved. Attach it in WhatsApp to send.', 'info');
    }
  } catch (err) {
    if (err && err.name !== 'AbortError') {
      showToast('Could not share PDF directly. Use Download PDF instead.', 'info');
    }
  }
}

async function loadPaymentHistory(apptId) {
  try {
    const res = await apiFetch('/api/appointments/' + apptId + '/payments');
    const data = await res.json();
    currentPaymentAppointment = data;

    const a = data.appointment;
    const total = Number(data.total || 0);
    const paid = Number(data.paid || 0);
    const due = Number(data.balanceDue || 0);

    document.getElementById('payModalCustomerInfo').textContent = `${a.customer_name} • ${a.customer_phone} • ${a.appointment_date} ${a.appointment_time}`;
    document.getElementById('payModalTotal').textContent = '₹' + total.toLocaleString('en-IN');
    document.getElementById('payModalPaid').textContent = '₹' + paid.toLocaleString('en-IN');
    document.getElementById('payModalDue').textContent = '₹' + due.toLocaleString('en-IN');

    const newPaySec = document.getElementById('newPaymentSection');
    const settledNote = document.getElementById('settledNotification');

    if (due <= 0) {
      newPaySec.classList.add('hidden');
      settledNote.classList.remove('hidden');
    } else {
      newPaySec.classList.remove('hidden');
      settledNote.classList.add('hidden');
      document.getElementById('payRecordAmount').value = due;
    }

    renderPaymentHistoryList(data.payments || []);
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load payments', err);
  }
}

function fillFullRemaining() {
  if (currentPaymentAppointment) {
    document.getElementById('payRecordAmount').value = currentPaymentAppointment.balanceDue;
  }
}

function renderPaymentHistoryList(payments) {
  const container = document.getElementById('paymentHistoryList');
  if (!payments || payments.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400 py-3 text-center">No payment installments recorded yet.</p>';
    return;
  }

  const methodBadges = {
    cash: '<span class="bg-emerald-100 text-emerald-800 text-[10px] font-semibold px-2 py-0.5 rounded-full">Cash</span>',
    upi: '<span class="bg-purple-100 text-purple-800 text-[10px] font-semibold px-2 py-0.5 rounded-full">UPI</span>',
    card: '<span class="bg-indigo-100 text-indigo-800 text-[10px] font-semibold px-2 py-0.5 rounded-full">Card</span>',
  };

  container.innerHTML = payments
    .map((p) => {
      const badge = methodBadges[(p.payment_method || 'cash').toLowerCase()] || methodBadges.cash;
      return `
      <div class="p-2.5 bg-slate-50 border border-slate-200/80 rounded-xl flex items-center justify-between text-xs">
        <div class="min-w-0 pr-2">
          <div class="flex items-center gap-1.5">
            <span class="font-extrabold text-slate-900">+₹${Number(p.amount).toLocaleString('en-IN')}</span>
            ${badge}
          </div>
          <p class="text-[11px] text-slate-500 mt-0.5 truncate">
            <span>${escapeHtml(p.payment_date || p.created_at || 'Recorded')}</span>
            ${p.note ? ` • <em>${escapeHtml(p.note)}</em>` : ''}
          </p>
        </div>
        <button type="button" onclick="deleteInstallment(${p.id})" class="text-slate-300 hover:text-rose-500 p-1.5 transition shrink-0" title="Delete payment entry">
          <i class="fa-solid fa-trash-can text-xs"></i>
        </button>
      </div>`;
    })
    .join('');
}

async function submitInstallmentPayment() {
  if (!currentPaymentAppointmentId) return;
  const amount = Number(document.getElementById('payRecordAmount').value);
  const payment_method = document.getElementById('payRecordMethod').value;
  const note = document.getElementById('payRecordNote').value.trim();

  if (!Number.isFinite(amount) || amount <= 0) {
    showToast('Please enter a valid payment amount.', 'error');
    return;
  }

  try {
    const res = await apiFetch(`/api/appointments/${currentPaymentAppointmentId}/payments`, {
      method: 'POST',
      body: JSON.stringify({ amount, payment_method, note }),
    });
    if (res.ok) {
      document.getElementById('payRecordAmount').value = '';
      document.getElementById('payRecordNote').value = '';
      showToast(`Recorded ₹${amount.toLocaleString('en-IN')} payment!`, 'success');
      await loadPaymentHistory(currentPaymentAppointmentId);
      refreshAllOrderViews();
    } else {
      const err = await res.json();
      showToast(err.error || 'Failed to record payment', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error recording payment', 'error');
  }
}

async function deleteInstallment(paymentId) {
  const confirmed = await showConfirm('Delete Payment', 'Revert and remove this payment installment?');
  if (!confirmed) return;
  try {
    const res = await apiFetch('/api/payments/' + paymentId, { method: 'DELETE' });
    if (res.ok) {
      showToast('Payment entry removed.', 'info');
      await loadPaymentHistory(currentPaymentAppointmentId);
      refreshAllOrderViews();
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Failed to delete payment', 'error');
  }
}

// ─────────────────────────────────────────────
// SERVICES MENU (CREATE, EDIT, DELETE)
// ─────────────────────────────────────────────
async function loadServices() {
  try {
    const res = await apiFetch('/api/services');
    const data = await res.json();
    availableServices = Array.isArray(data) ? data : [];
    renderServices(availableServices);
    renderBookingServiceCheckboxes(availableServices);
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load services', err);
  }
}

function renderServices(list) {
  const container = document.getElementById('servicesList');
  if (!Array.isArray(list) || list.length === 0) {
    container.innerHTML = '<div class="col-span-full surface-card p-8 rounded-2xl text-center text-xs text-[#6B645E]">No services in menu yet. Tap Add Service to create one.</div>';
    return;
  }
  container.innerHTML = list
    .map(
      (s) => `
      <div class="surface-card p-4 rounded-2xl flex items-center justify-between gap-3 min-w-0">
        <div class="min-w-0 flex-1">
          <p class="text-xs text-[#6B645E]">${escapeHtml(s.category)} <span aria-hidden="true">·</span> ${Number(s.duration_minutes || 30)} mins</p>
          <h4 class="font-semibold text-[#1A1715] text-sm mt-0.5 truncate">${escapeHtml(s.name)}</h4>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <span class="text-sm font-bold font-mono tabular-nums text-[#1A1715] mr-1.5">₹${Number(s.price || 0).toLocaleString('en-IN')}</span>
          <button type="button" onclick="openEditServiceModal(${s.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] hover:text-[#1A1715] flex items-center justify-center transition" title="Edit service" aria-label="Edit service">
            <i class="fa-solid fa-pen text-xs"></i>
          </button>
          <button type="button" onclick="deleteService(${s.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] hover:text-[#9F1239] flex items-center justify-center transition" title="Remove service" aria-label="Remove service">
            <i class="fa-solid fa-trash-can text-xs"></i>
          </button>
        </div>
      </div>`
    )
    .join('');
}

function renderBookingServiceCheckboxes(list) {
  const container = document.getElementById('serviceSelectOptions');
  if (!Array.isArray(list) || list.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400 p-2 text-center">No services available. Tap Add Service first.</p>';
    return;
  }
  const seen = new Set();
  const uniqueList = [];
  list.forEach((s) => {
    const key = String(s.name || '').trim().toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      uniqueList.push(s);
    }
  });

  container.innerHTML = uniqueList
    .map(
      (s) => `
      <label class="flex items-center justify-between p-1.5 hover:bg-rose-50/50 rounded-lg cursor-pointer">
        <div class="flex items-center gap-2">
          <input type="checkbox" value="${s.id}" data-name="${escapeAttr(s.name)}" data-price="${Number(s.price || 0)}" onchange="calculateBookingTotal()" class="service-checkbox accent-rose-600 rounded">
          <span class="text-xs text-slate-700 font-medium">${escapeHtml(s.name)}</span>
        </div>
        <span class="text-xs font-bold text-slate-900">₹${Number(s.price || 0).toLocaleString('en-IN')}</span>
      </label>`
    )
    .join('');
}

function openServiceModal() {
  editingServiceId = null;
  document.getElementById('serviceForm').reset();
  document.getElementById('serviceModalTitle').textContent = 'Add New Service';
  document.getElementById('saveServiceSubmitBtn').textContent = 'Add to Menu';
  document.getElementById('serviceModal').classList.remove('hidden');
}

function openEditServiceModal(id) {
  const srv = availableServices.find((s) => s.id === id);
  if (!srv) return;
  editingServiceId = id;
  document.getElementById('sName').value = srv.name || '';
  document.getElementById('sCategory').value = srv.category || 'Hair';
  document.getElementById('sPrice').value = srv.price ?? 0;
  document.getElementById('sDuration').value = srv.duration_minutes ?? 30;
  document.getElementById('serviceModalTitle').textContent = 'Edit Service';
  document.getElementById('saveServiceSubmitBtn').textContent = 'Save Changes';
  document.getElementById('serviceModal').classList.remove('hidden');
}

function closeServiceModal() {
  editingServiceId = null;
  document.getElementById('serviceModal').classList.add('hidden');
  document.getElementById('serviceForm').reset();
}

let isSavingService = false;
async function handleSaveService(e) {
  e.preventDefault();
  if (isSavingService) return;

  const name = document.getElementById('sName').value.trim();
  const category = document.getElementById('sCategory').value;
  const price = Number(document.getElementById('sPrice').value);
  const duration_minutes = Number(document.getElementById('sDuration').value) || 30;

  if (!name || !Number.isFinite(price) || price < 0) {
    showToast('Please provide a valid service name and price.', 'error');
    return;
  }

  const submitBtn = document.getElementById('saveServiceSubmitBtn');
  const originalText = submitBtn.innerHTML;

  try {
    isSavingService = true;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Saving...';

    const url = editingServiceId ? `/api/services/${editingServiceId}` : '/api/services';
    const method = editingServiceId ? 'PATCH' : 'POST';

    const res = await apiFetch(url, {
      method,
      body: JSON.stringify({ name, category, price, duration_minutes }),
    });
    const data = await res.json();
    if (res.ok && (data.success || data.id)) {
      showToast(editingServiceId ? 'Service updated!' : 'Service added to menu!', 'success');
      closeServiceModal();
      await loadServices();
    } else {
      showToast(data.error || 'Failed to save service', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error saving service', 'error');
  } finally {
    isSavingService = false;
    submitBtn.disabled = false;
    submitBtn.innerHTML = originalText;
  }
}

async function deleteService(id) {
  const confirmed = await showConfirm('Remove Service', 'Remove this service from your active menu?');
  if (!confirmed) return;
  try {
    const res = await apiFetch('/api/services/' + id, { method: 'DELETE' });
    if (res.ok) {
      showToast('Service removed.', 'info');
      await loadServices();
    } else {
      showToast('Failed to remove service', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error removing service', 'error');
  }
}

// ─────────────────────────────────────────────
// BOOKING MODAL (CREATE & EDIT, SINGLE & BRIDAL)
// ─────────────────────────────────────────────
function calculateBookingTotal() {
  const checked = document.querySelectorAll('.service-checkbox:checked');
  let sum = 0;
  checked.forEach((cb) => (sum += Number(cb.dataset.price || 0)));
  if (checked.length > 0 || !editingAppointmentId) {
    document.getElementById('bTotal').value = sum;
  }
  updateAdvanceCalc();
}

function handlePaymentTypeChange() {
  const type = document.getElementById('bPaymentType').value;
  const box = document.getElementById('advanceFieldsBox');
  const total = Number(document.getElementById('bTotal').value) || 0;
  const advInput = document.getElementById('bAdvanceAmount');
  const label = document.getElementById('advanceAmtLabel');

  if (type === 'unpaid') {
    box.classList.add('hidden');
    advInput.value = 0;
  } else if (type === 'full') {
    box.classList.remove('hidden');
    label.textContent = 'Amount Paid (₹)';
    advInput.value = total;
  } else {
    box.classList.remove('hidden');
    label.textContent = 'Advance / EMI Paid (₹)';
    if (Number(advInput.value) <= 0 || Number(advInput.value) >= total) {
      advInput.value = total > 0 ? Math.round(total / 2) : 500;
    }
  }
  updateAdvanceCalc();
}

function updateAdvanceCalc() {
  const total = Number(document.getElementById('bTotal').value) || 0;
  const type = document.getElementById('bPaymentType').value;
  let adv = Number(document.getElementById('bAdvanceAmount').value) || 0;

  if (type === 'full') {
    adv = total;
    document.getElementById('bAdvanceAmount').value = total;
  } else if (type === 'unpaid') {
    adv = 0;
  }

  const due = Math.max(0, total - adv);
  document.getElementById('bDispAdvance').textContent = '₹' + adv.toLocaleString('en-IN');
  document.getElementById('bDispDue').textContent = '₹' + due.toLocaleString('en-IN');
}

function setBookingMode(mode) {
  currentBookingMode = mode;
  const singleBtn = document.getElementById('bModeSingleBtn');
  const bridalBtn = document.getElementById('bModeBridalBtn');
  const singleBox = document.getElementById('singleBookingBox');
  const bridalBox = document.getElementById('bridalBookingBox');
  const nameLabel = document.getElementById('bCustomerNameLabel');

  if (mode === 'bridal') {
    bridalBtn.className = 'min-h-[38px] rounded-lg text-center transition bg-white text-[#1A1715] shadow-sm whitespace-nowrap';
    singleBtn.className = 'min-h-[38px] rounded-lg text-center transition text-[#6B645E] hover:text-[#1A1715] whitespace-nowrap';
    singleBox.classList.add('hidden');
    bridalBox.classList.remove('hidden');
    nameLabel.textContent = 'Bride / Customer Name *';
    document.getElementById('bDate').required = false;
    document.getElementById('bTime').required = false;

    if (bridalSessions.length === 0) {
      initDefaultBridalSessions();
    } else {
      renderBridalSessions();
    }
    renderBridalCholiPickerOptions();
    renderBridalSelectedCholis();
    updateBridalBillBreakdown();
  } else {
    singleBtn.className = 'min-h-[38px] rounded-lg text-center transition bg-white text-[#1A1715] shadow-sm whitespace-nowrap';
    bridalBtn.className = 'min-h-[38px] rounded-lg text-center transition text-[#6B645E] hover:text-[#1A1715] whitespace-nowrap';
    singleBox.classList.remove('hidden');
    bridalBox.classList.add('hidden');
    document.getElementById('bridalBillBreakdown')?.classList.add('hidden');
    nameLabel.textContent = 'Customer Name *';
    document.getElementById('bDate').required = true;
    document.getElementById('bTime').required = true;
    calculateBookingTotal();
  }
}

function initDefaultBridalSessions() {
  const baseDate = document.getElementById('bDate').value || getLocalTodayStr();
  bridalSessions = [
    { id: Date.now(), title: 'Day 1: Pre-Bridal (Waxing & Cleanup)', date: baseDate, time: '10:00', services: [] },
    { id: Date.now() + 1, title: 'Day 2: Wedding Makeup & Draping', date: addDaysLocal(baseDate, 1), time: '09:00', services: [] },
  ];
  renderBridalSessions();
}

function addBridalSession() {
  const nextNum = bridalSessions.length + 1;
  const defaults = [
    'Day 1: Pre-Bridal (Wax & Cleanup)',
    'Day 2: Mehndi & Nails',
    'Day 3: Haldi & Sangeet',
    'Day 4: Wedding Bridal Makeup',
    'Day 5: Reception Look',
  ];
  const lastDate = bridalSessions.length > 0 ? bridalSessions[bridalSessions.length - 1].date : getLocalTodayStr();
  bridalSessions.push({
    id: Date.now(),
    title: defaults[nextNum - 1] || `Day ${nextNum}: Extra Session`,
    date: addDaysLocal(lastDate, 1),
    time: '10:00',
    services: [],
  });
  renderBridalSessions();
  calcBridalTotal();
}

function removeBridalSession(idx) {
  if (bridalSessions.length <= 1) {
    showToast('At least one session is required in a bridal booking.', 'info');
    return;
  }
  bridalSessions.splice(idx, 1);
  renderBridalSessions();
  calcBridalTotal();
}

function updateSessionField(idx, field, value) {
  if (bridalSessions[idx]) {
    bridalSessions[idx][field] = value;
    if (field === 'date' && currentBookingMode === 'bridal') {
      renderBridalCholiPickerOptions();
      renderBridalSelectedCholis();
    }
  }
}

function toggleSessionService(sessIdx, srvId) {
  const session = bridalSessions[sessIdx];
  const srv = availableServices.find((s) => s.id === srvId);
  if (!session || !srv) return;
  if (!session.services) session.services = [];

  const existingIdx = session.services.findIndex((s) => s.id === srvId);
  if (existingIdx >= 0) {
    session.services.splice(existingIdx, 1);
  } else {
    session.services.push({ id: srv.id, name: srv.name, price: Number(srv.price || 0) });
  }
  renderBridalSessions();
  calcBridalTotal();
}

function toggleSessionServiceDropdown(idx) {
  const el = document.getElementById(`sessionServicesDropdown-${idx}`);
  if (el) el.classList.toggle('hidden');
}

function getBridalSubtotals() {
  let servicesSum = 0;
  bridalSessions.forEach((sess) => {
    (sess.services || []).forEach((s) => (servicesSum += Number(s.price) || 0));
  });
  let cholisSum = 0;
  bridalCholis.forEach((ch) => {
    cholisSum += Math.max(0, Number(ch.rent_price) || 0);
  });
  return { servicesSum, cholisSum, total: servicesSum + cholisSum };
}

function updateBridalBillBreakdown() {
  const box = document.getElementById('bridalBillBreakdown');
  if (!box) return;
  if (currentBookingMode !== 'bridal') {
    box.classList.add('hidden');
    return;
  }
  const { servicesSum, cholisSum } = getBridalSubtotals();
  if (servicesSum > 0 || cholisSum > 0) {
    box.classList.remove('hidden');
    const srvEl = document.getElementById('bridalServicesSubDisp');
    const chEl = document.getElementById('bridalCholisSubDisp');
    if (srvEl) srvEl.textContent = '₹' + servicesSum.toLocaleString('en-IN');
    if (chEl) chEl.textContent = '₹' + cholisSum.toLocaleString('en-IN');
  } else {
    box.classList.add('hidden');
  }
}

function calcBridalTotal(forceUpdate = false) {
  const { total } = getBridalSubtotals();
  updateBridalBillBreakdown();
  if (forceUpdate || total > 0 || !editingAppointmentId) {
    document.getElementById('bTotal').value = total;
  }
  updateAdvanceCalc();
}

async function loadCholiOptions() {
  try {
    const res = await apiFetch('/api/cholis?compact=1&limit=200');
    const data = await res.json();
    availableCholisOptions = Array.isArray(data) ? data : (data.items || []);
    if (currentBookingMode === 'bridal') {
      renderBridalCholiPickerOptions();
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load choli options:', err);
  }
}

function getBridalPackageStartDate() {
  const dates = bridalSessions
    .map((s) => s.date)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || ''))
    .sort();
  return dates[0] || getLocalTodayStr();
}

function getDefaultBridalCholiReturnDate() {
  const dates = bridalSessions
    .map((s) => s.date)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || ''))
    .sort();
  const base = dates.length > 0 ? dates[dates.length - 1] : getLocalTodayStr();
  return addDaysLocal(base, 1);
}

function datesOverlap(startA, endA, startB, endB) {
  if (!startA || !endA || !startB || !endB) return false;
  return startA <= endB && endA >= startB;
}

function formatShortDate(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '';
  const dt = parseLocalDate(dateStr);
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function formatShortDateRange(startDate, endDate) {
  if (!startDate) return '';
  if (!endDate || endDate === startDate) return formatShortDate(startDate);
  return `${formatShortDate(startDate)} → ${formatShortDate(endDate)}`;
}

function getCholiConflictsLocal(choliItem, startDate, endDate) {
  if (!choliItem) return [];
  const start = startDate || getLocalTodayStr();
  const end = !endDate || endDate < start ? start : endDate;
  const conflicts = [];
  const bookings = Array.isArray(choliItem.upcoming_bookings) ? choliItem.upcoming_bookings : [];

  bookings.forEach((b) => {
    if (editingAppointmentId && Number(b.appointment_id) === Number(editingAppointmentId)) return;
    if (datesOverlap(start, end, b.start_date, b.end_date)) {
      conflicts.push({
        customer_name: b.customer_name || 'Another Bride',
        start_date: b.start_date,
        end_date: b.end_date,
        source: 'bridal',
        appointment_id: b.appointment_id,
      });
    }
  });

  if (choliItem.status === 'rented') {
    const today = getLocalTodayStr();
    const rentEnd = choliItem.return_date && choliItem.return_date >= today ? choliItem.return_date : today;
    if (datesOverlap(start, end, today, rentEnd)) {
      const already = conflicts.some(
        (c) => c.customer_name.trim().toLowerCase() === String(choliItem.rented_to || '').trim().toLowerCase() && c.end_date === rentEnd
      );
      if (!already) {
        conflicts.push({
          customer_name: choliItem.rented_to || 'Current Renter',
          start_date: today,
          end_date: rentEnd,
          source: 'rental',
          appointment_id: null,
        });
      }
    }
  }

  return conflicts;
}

function toggleBridalCholiPicker() {
  const el = document.getElementById('bridalCholiPickerDropdown');
  if (!el) return;
  el.classList.toggle('hidden');
  if (!el.classList.contains('hidden')) {
    renderBridalCholiPickerOptions();
  }
}

function toggleBridalCustomCholiForm() {
  const box = document.getElementById('bridalCustomCholiBox');
  if (!box) return;
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) {
    const retInput = document.getElementById('customBridalCholiReturn');
    if (retInput && !retInput.value) retInput.value = getDefaultBridalCholiReturnDate();
    document.getElementById('customBridalCholiName')?.focus();
  }
}

function renderBridalCholiPickerOptions() {
  const container = document.getElementById('bridalCholiPickerOptions');
  if (!container) return;

  const q = (document.getElementById('bridalCholiPickerSearch')?.value || '').trim().toLowerCase();
  const filtered = availableCholisOptions.filter((item) => {
    if (!q) return true;
    return (
      String(item.name || '').toLowerCase().includes(q) ||
      String(item.category || '').toLowerCase().includes(q) ||
      String(item.notes || '').toLowerCase().includes(q)
    );
  });

  if (filtered.length === 0) {
    container.innerHTML = `<p class="text-[11px] text-slate-400 text-center py-3">No wardrobe cholis found. Use "+ Custom" above or add items in the Cholis tab.</p>`;
    return;
  }

  const selectedIds = new Set(bridalCholis.filter((c) => c.choli_id).map((c) => Number(c.choli_id)));
  const pkgStart = getBridalPackageStartDate();
  const pkgDefaultEnd = getDefaultBridalCholiReturnDate();

  container.innerHTML = filtered
    .map((item) => {
      const isChecked = selectedIds.has(Number(item.id));
      const existingSel = bridalCholis.find((c) => Number(c.choli_id) === Number(item.id));
      const checkEnd = existingSel?.return_date || pkgDefaultEnd;
      const clashes = getCholiConflictsLocal(item, pkgStart, checkEnd);
      const otherUpcoming = (item.upcoming_bookings || []).filter(
        (b) => !(editingAppointmentId && Number(b.appointment_id) === Number(editingAppointmentId))
      );
      const hasClash = clashes.length > 0;
      const isAvail = item.status === 'available';
      const rent = Number(item.rent_price || 0);
      const deposit = Number(item.sale_price || 0);

      let statusBadgesHtml = '';
      if (hasClash) {
        const firstClash = clashes[0];
        statusBadgesHtml = `
          <span class="text-rose-700 bg-rose-100 border border-rose-300 px-1.5 rounded-full font-extrabold">
            <i class="fa-solid fa-triangle-exclamation text-[9px] mr-0.5"></i>Clash: ${escapeHtml(formatShortDateRange(firstClash.start_date, firstClash.end_date))} (${escapeHtml(firstClash.customer_name)})
          </span>`;
      } else if (otherUpcoming.length > 0) {
        const nextB = otherUpcoming[0];
        statusBadgesHtml = `
          <span class="text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 rounded-full font-bold">Free for your dates</span>
          <span class="text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 rounded-full font-semibold">Booked: ${escapeHtml(formatShortDateRange(nextB.start_date, nextB.end_date))}</span>`;
      } else {
        statusBadgesHtml = `
          <span class="${isAvail ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : 'text-amber-800 bg-amber-50 border-amber-200'} border px-1.5 rounded-full font-bold">
            ${isAvail ? 'Available' : 'Rented Today' + (item.rented_to ? ': ' + escapeHtml(item.rented_to) : '')}
          </span>`;
      }

      return `
      <label class="flex items-center justify-between gap-2 p-2 rounded-xl border ${hasClash ? 'bg-rose-50/90 border-rose-300' : isChecked ? 'bg-rose-50/80 border-rose-300' : 'bg-slate-50/70 border-slate-100 hover:bg-rose-50/40'} cursor-pointer text-[11px] transition">
        <div class="flex items-center gap-2 min-w-0 flex-1">
          <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="toggleBridalCholi(${item.id})" class="rounded accent-rose-600 shrink-0">
          <div class="min-w-0 flex-1">
            <p class="${isChecked || hasClash ? 'font-bold text-rose-950' : 'font-semibold text-slate-800'} truncate">${escapeHtml(item.name)}</p>
            <div class="flex items-center gap-1 flex-wrap text-[10px] mt-0.5">
              <span class="text-slate-500">${escapeHtml(item.category || 'Bridal')}</span>
              ${statusBadgesHtml}
              ${deposit > 0 ? `<span class="text-slate-400">Dep ₹${deposit.toLocaleString('en-IN')}</span>` : ''}
            </div>
          </div>
        </div>
        <span class="font-extrabold text-rose-700 shrink-0">₹${rent.toLocaleString('en-IN')}</span>
      </label>`;
    })
    .join('');
}

function toggleBridalCholi(choliId) {
  const cid = Number(choliId);
  const existingIdx = bridalCholis.findIndex((c) => Number(c.choli_id) === cid);
  if (existingIdx >= 0) {
    bridalCholis.splice(existingIdx, 1);
  } else {
    const item = availableCholisOptions.find((c) => Number(c.id) === cid);
    if (!item) return;
    bridalCholis.push({
      choli_id: item.id,
      choli_name: item.name,
      rent_price: Number(item.rent_price || 0),
      deposit_amount: Number(item.sale_price || 0),
      return_date: getDefaultBridalCholiReturnDate(),
    });
  }
  renderBridalCholiPickerOptions();
  renderBridalSelectedCholis();
  calcBridalTotal(true);
}

function addCustomBridalCholi() {
  const nameEl = document.getElementById('customBridalCholiName');
  const rentEl = document.getElementById('customBridalCholiRent');
  const retEl = document.getElementById('customBridalCholiReturn');
  const name = (nameEl?.value || '').trim();
  const rent = Math.max(0, Number(rentEl?.value || 0));
  const returnDate = retEl?.value || getDefaultBridalCholiReturnDate();

  if (!name) {
    showToast('Please enter a choli name.', 'error');
    return;
  }

  bridalCholis.push({
    choli_id: null,
    choli_name: name,
    rent_price: rent,
    deposit_amount: 0,
    return_date: returnDate,
  });

  if (nameEl) nameEl.value = '';
  if (rentEl) rentEl.value = '';
  document.getElementById('bridalCustomCholiBox')?.classList.add('hidden');
  renderBridalSelectedCholis();
  calcBridalTotal(true);
}

function updateBridalCholiField(idx, field, val) {
  if (!bridalCholis[idx]) return;
  if (field === 'rent_price') {
    bridalCholis[idx].rent_price = Math.max(0, Number(val) || 0);
    calcBridalTotal(true);
  } else {
    bridalCholis[idx][field] = val;
    if (field === 'return_date') {
      renderBridalCholiPickerOptions();
      renderBridalSelectedCholis();
    }
  }
}

function removeBridalCholi(idx) {
  bridalCholis.splice(idx, 1);
  renderBridalCholiPickerOptions();
  renderBridalSelectedCholis();
  calcBridalTotal(true);
}

function updateBridalCholiConflictBanner() {
  const warnBox = document.getElementById('bridalCholiConflictWarning');
  const warnTxt = document.getElementById('bridalCholiConflictText');
  if (!warnBox || !warnTxt) return;

  if (currentBookingMode !== 'bridal' || bridalCholis.length === 0) {
    warnBox.classList.add('hidden');
    return;
  }

  const pkgStart = getBridalPackageStartDate();
  const defaultEnd = getDefaultBridalCholiReturnDate();
  const conflictSummaries = [];

  bridalCholis.forEach((ch) => {
    if (!ch.choli_id) return;
    const item = availableCholisOptions.find((o) => Number(o.id) === Number(ch.choli_id));
    if (!item) return;
    const clashes = getCholiConflictsLocal(item, pkgStart, ch.return_date || defaultEnd);
    clashes.forEach((c) => {
      conflictSummaries.push(
        `<strong>${escapeHtml(ch.choli_name)}</strong> overlaps with <strong>${escapeHtml(c.customer_name)}</strong> (${escapeHtml(formatShortDateRange(c.start_date, c.end_date))})`
      );
    });
  });

  if (conflictSummaries.length === 0) {
    warnBox.classList.add('hidden');
  } else {
    warnTxt.innerHTML = `<strong>Choli Date Clash Warning:</strong> ${conflictSummaries.join('; ')}. Choose another choli or adjust return dates to avoid double-booking.`;
    warnBox.classList.remove('hidden');
  }
}

function renderBridalSelectedCholis() {
  const container = document.getElementById('bridalSelectedCholisContainer');
  const badge = document.getElementById('bridalCholiCountBadge');
  const autoRentRow = document.getElementById('bridalAutoRentRow');
  if (badge) badge.textContent = String(bridalCholis.length);

  const hasWardrobeCholi = bridalCholis.some((c) => Boolean(c.choli_id));
  if (autoRentRow) {
    autoRentRow.classList.toggle('hidden', !hasWardrobeCholi);
  }

  if (!container) return;
  if (bridalCholis.length === 0) {
    container.innerHTML = `<p class="text-[11px] text-slate-400 italic">No cholis added yet. Tap "Choose Cholis" to include bridal outfits in this package.</p>`;
    updateBridalCholiConflictBanner();
    return;
  }

  const pkgStart = getBridalPackageStartDate();
  const defaultEnd = getDefaultBridalCholiReturnDate();

  container.innerHTML = bridalCholis
    .map((ch, idx) => {
      const opt = ch.choli_id ? availableCholisOptions.find((o) => Number(o.id) === Number(ch.choli_id)) : null;
      const clashes = opt ? getCholiConflictsLocal(opt, pkgStart, ch.return_date || defaultEnd) : [];
      const hasClash = clashes.length > 0;

      return `
      <div class="${hasClash ? 'bg-rose-50/80 border-rose-300' : 'bg-amber-50/60 border-amber-200/80'} border rounded-xl p-2 space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <i class="fa-solid fa-person-dress text-rose-600 text-[11px] shrink-0"></i>
            <span class="font-bold text-slate-900 text-[11px] truncate">${escapeHtml(ch.choli_name)}</span>
            ${ch.choli_id ? `<span class="text-[9px] font-bold bg-white border border-amber-200 text-amber-800 px-1.5 py-0.2 rounded-full shrink-0">Wardrobe</span>` : `<span class="text-[9px] font-bold bg-white border border-slate-200 text-slate-600 px-1.5 py-0.2 rounded-full shrink-0">Custom</span>`}
          </div>
          <button type="button" onclick="removeBridalCholi(${idx})" class="text-rose-500 hover:text-rose-700 text-xs p-0.5 shrink-0" title="Remove choli">
            <i class="fa-solid fa-trash-can"></i>
          </button>
        </div>
        ${hasClash ? `
        <div class="text-[10px] font-bold text-rose-700 bg-white/90 border border-rose-200 rounded-lg px-2 py-1 flex items-center gap-1.5">
          <i class="fa-solid fa-triangle-exclamation text-rose-600 shrink-0"></i>
          <span>Date clash with ${escapeHtml(clashes[0].customer_name)} (${escapeHtml(formatShortDateRange(clashes[0].start_date, clashes[0].end_date))})</span>
        </div>` : ''}
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label class="block text-[9px] font-semibold text-slate-500 mb-0.5">Rent (₹)</label>
            <input type="number" min="0" value="${Number(ch.rent_price || 0)}" onchange="updateBridalCholiField(${idx}, 'rent_price', this.value)"
              class="w-full px-2 py-1 bg-white border border-amber-200 rounded-lg text-[11px] font-bold text-rose-700 focus:outline-none focus:border-rose-400">
          </div>
          <div>
            <label class="block text-[9px] font-semibold text-slate-500 mb-0.5">Return Date</label>
            <input type="date" value="${escapeAttr(ch.return_date || '')}" onchange="updateBridalCholiField(${idx}, 'return_date', this.value)"
              class="w-full px-2 py-1 bg-white border border-amber-200 rounded-lg text-[11px] font-medium text-slate-700 focus:outline-none focus:border-rose-400">
          </div>
        </div>
      </div>`;
    })
    .join('');

  updateBridalCholiConflictBanner();
}

function renderBridalSessions() {
  const container = document.getElementById('bridalSessionsContainer');
  if (!container) return;

  container.innerHTML = bridalSessions
    .map((sess, idx) => {
      const selectedSrvIds = new Set((sess.services || []).map((s) => s.id));
      const selectedText = (sess.services || []).map((s) => s.name).join(', ') || sess.rawServicesText || 'No services chosen yet';

      return `
      <div class="bg-white p-3 rounded-2xl border border-rose-200/90 shadow-sm space-y-2.5">
        <div class="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
          <div class="flex items-center gap-1.5 flex-1 min-w-0">
            <span class="w-5 h-5 rounded-full bg-rose-600 text-white font-bold text-[10px] flex items-center justify-center shrink-0">${idx + 1}</span>
            <input type="text" value="${escapeAttr(sess.title)}" onchange="updateSessionField(${idx}, 'title', this.value)"
              placeholder="e.g. Day ${idx + 1}: Pre-Bridal"
              class="w-full text-xs font-bold text-slate-800 bg-slate-50 px-2 py-1 rounded-lg border border-slate-200 focus:outline-none focus:border-rose-400 truncate">
          </div>
          ${bridalSessions.length > 1 ? `
          <button type="button" onclick="removeBridalSession(${idx})" class="text-rose-500 hover:text-rose-700 text-xs p-1 shrink-0" title="Remove day">
            <i class="fa-solid fa-trash-can"></i>
          </button>` : ''}
        </div>

        <div class="grid grid-cols-2 gap-2 text-xs">
          <div>
            <label class="block text-[10px] font-semibold text-slate-500 mb-0.5">Date *</label>
            <input type="date" value="${escapeAttr(sess.date)}" required onchange="updateSessionField(${idx}, 'date', this.value)"
              class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-rose-400 font-medium">
          </div>
          <div>
            <label class="block text-[10px] font-semibold text-slate-500 mb-0.5">Time Slot *</label>
            <input type="time" value="${escapeAttr(sess.time)}" required onchange="updateSessionField(${idx}, 'time', this.value)"
              class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-rose-400 font-medium">
          </div>
        </div>

        <div class="bg-rose-50/50 rounded-xl p-2.5 border border-rose-100 text-xs space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-bold text-rose-900 uppercase tracking-wide">
              <i class="fa-solid fa-sparkles text-rose-500 mr-1"></i> Services for Day ${idx + 1} (${sess.services ? sess.services.length : 0})
            </span>
            <button type="button" onclick="toggleSessionServiceDropdown(${idx})" class="text-[10px] font-bold text-rose-600 hover:underline">Choose Services ▼</button>
          </div>
          <p class="text-[11px] text-slate-600 italic truncate">${escapeHtml(selectedText)}</p>
          <div id="sessionServicesDropdown-${idx}" class="hidden max-h-36 overflow-y-auto no-scrollbar pt-1.5 border-t border-rose-200/60 space-y-1">
            ${availableServices
              .map((srv) => {
                const isChecked = selectedSrvIds.has(srv.id);
                return `
                <label class="flex items-center justify-between p-1.5 rounded-lg hover:bg-rose-100/60 cursor-pointer text-[11px]">
                  <div class="flex items-center gap-2">
                    <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="toggleSessionService(${idx}, ${srv.id})" class="rounded accent-rose-600">
                    <span class="${isChecked ? 'font-bold text-rose-900' : 'text-slate-700'}">${escapeHtml(srv.name)}</span>
                  </div>
                  <span class="font-bold text-slate-800">₹${Number(srv.price || 0).toLocaleString('en-IN')}</span>
                </label>`;
              })
              .join('')}
          </div>
        </div>
      </div>`;
    })
    .join('');
}

async function checkBookingConflict() {
  const warnBox = document.getElementById('bookingConflictWarning');
  const warnTxt = document.getElementById('bookingConflictText');
  if (!warnBox || !warnTxt) return;

  const date = document.getElementById('bDate').value;
  const time = document.getElementById('bTime').value;
  if (!date || !time || currentBookingMode !== 'single') {
    warnBox.classList.add('hidden');
    return;
  }

  try {
    const excludeParam = editingAppointmentId ? `&excludeId=${editingAppointmentId}` : '';
    const res = await apiFetch(`/api/appointments/conflicts?date=${encodeURIComponent(date)}&time=${encodeURIComponent(time)}${excludeParam}`);
    const data = await res.json();
    const conflicts = data.conflicts || [];
    if (conflicts.length === 0) {
      warnBox.classList.add('hidden');
      return;
    }

    const summary = conflicts
      .map((c) => `<strong>${escapeHtml(c.customer_name)}</strong> at ${escapeHtml(c.time)}${c.staff_name ? ` (${escapeHtml(c.staff_name)})` : ''}`)
      .join(', ');
    warnTxt.innerHTML = `<strong>Overlap Alert:</strong> Another booking is within 45 mins: ${summary}. You can still save if another beautician is available.`;
    warnBox.classList.remove('hidden');
  } catch {
    warnBox.classList.add('hidden');
  }
}

function openBookingModal(prefilledDate, prefilledTime) {
  editingAppointmentId = null;
  document.getElementById('bookingForm').reset();
  document.querySelectorAll('.service-checkbox').forEach((cb) => (cb.checked = false));
  document.getElementById('customerSuggestBox').classList.add('hidden');
  document.getElementById('returningCustomerBadge').classList.add('hidden');
  document.getElementById('bookingConflictWarning')?.classList.add('hidden');

  document.getElementById('bookingModalTitle').textContent = 'New Appointment / Order';
  document.getElementById('saveBookingSubmitBtn').textContent = 'Confirm & Save';
  document.getElementById('bPaymentTypeCol').classList.remove('hidden');
  document.getElementById('bEditPaymentHint').classList.add('hidden');
  document.getElementById('bPaymentType').value = 'unpaid';
  document.getElementById('advanceFieldsBox').classList.add('hidden');
  const staffSel = document.getElementById('bStaffId');
  if (staffSel) staffSel.value = '';
  const sendBillCb = document.getElementById('bSendBillAfterSave');
  if (sendBillCb) sendBillCb.checked = false;

  bridalSessions = [];
  bridalCholis = [];
  document.getElementById('bridalCholiPickerDropdown')?.classList.add('hidden');
  document.getElementById('bridalCustomCholiBox')?.classList.add('hidden');
  document.getElementById('bridalCholiConflictWarning')?.classList.add('hidden');
  const choliSearchEl = document.getElementById('bridalCholiPickerSearch');
  if (choliSearchEl) choliSearchEl.value = '';
  const autoRentEl = document.getElementById('bAutoRentCholis');
  if (autoRentEl) autoRentEl.checked = true;
  loadCholiOptions();

  document.getElementById('bDate').value = prefilledDate || getLocalTodayStr();
  document.getElementById('bTime').value = prefilledTime || '11:00';
  document.getElementById('bTotal').value = 0;

  setBookingMode('single');
  document.getElementById('bookingModal').classList.remove('hidden');
  updateAdvanceCalc();
  checkBookingConflict();
}

function openEditBookingModal(apptId) {
  const appt = appointmentsCache.get(apptId);
  if (!appt) return;

  editingAppointmentId = apptId;
  document.getElementById('bookingForm').reset();
  document.getElementById('customerSuggestBox').classList.add('hidden');
  document.getElementById('returningCustomerBadge').classList.add('hidden');
  document.getElementById('bookingConflictWarning')?.classList.add('hidden');
  document.getElementById('bridalCholiPickerDropdown')?.classList.add('hidden');
  document.getElementById('bridalCustomCholiBox')?.classList.add('hidden');
  document.getElementById('bridalCholiConflictWarning')?.classList.add('hidden');
  const choliSearchEl = document.getElementById('bridalCholiPickerSearch');
  if (choliSearchEl) choliSearchEl.value = '';
  const autoRentEl = document.getElementById('bAutoRentCholis');
  if (autoRentEl) autoRentEl.checked = true;
  loadCholiOptions();

  document.getElementById('bookingModalTitle').textContent = 'Edit Appointment / Order';
  document.getElementById('saveBookingSubmitBtn').textContent = 'Save Changes';
  document.getElementById('bPaymentTypeCol').classList.add('hidden');
  document.getElementById('advanceFieldsBox').classList.add('hidden');
  document.getElementById('bEditPaymentHint').classList.remove('hidden');

  document.getElementById('bCustomerName').value = appt.customer_name || '';
  document.getElementById('bCustomerPhone').value = appt.customer_phone || '';
  document.getElementById('bDate').value = appt.appointment_date || getLocalTodayStr();
  document.getElementById('bTime').value = appt.appointment_time || '11:00';
  document.getElementById('bNotes').value = appt.notes || '';
  const staffSel = document.getElementById('bStaffId');
  if (staffSel) staffSel.value = appt.staff_id ? String(appt.staff_id) : '';

  bridalCholis = (appt.cholis || []).map((ch) => ({
    choli_id: ch.choli_id ? Number(ch.choli_id) : null,
    choli_name: ch.choli_name || '',
    rent_price: Number(ch.rent_price || 0),
    deposit_amount: Number(ch.deposit_amount || 0),
    return_date: ch.return_date || '',
  }));

  const isBridal = appt.is_bridal === 1 || (appt.sessions && appt.sessions.length > 0) || bridalCholis.length > 0;
  if (isBridal && appt.sessions && appt.sessions.length > 0) {
    bridalSessions = appt.sessions.map((s, idx) => {
      const names = String(s.services_list || '')
        .split(',')
        .map((n) => n.trim().toLowerCase())
        .filter(Boolean);
      const matched = availableServices
        .filter((srv) => names.includes(srv.name.trim().toLowerCase()))
        .map((srv) => ({ id: srv.id, name: srv.name, price: Number(srv.price || 0) }));
      return {
        id: Date.now() + idx,
        title: s.session_title || `Day ${idx + 1}`,
        date: s.session_date,
        time: s.session_time,
        services: matched,
        rawServicesText: s.services_list || '',
      };
    });
    setBookingMode('bridal');
  } else if (isBridal) {
    bridalSessions = [
      {
        id: Date.now(),
        title: 'Day 1: Bridal Package',
        date: appt.appointment_date || getLocalTodayStr(),
        time: appt.appointment_time || '10:00',
        services: (appt.services || []).map((s) => ({
          id: s.service_id || null,
          name: s.service_name,
          price: Number(s.price || 0),
        })),
        rawServicesText: appt.services_list || '',
      },
    ];
    setBookingMode('bridal');
  } else {
    bridalSessions = [];
    bridalCholis = [];
    const existingNames = new Set(
      (appt.services || []).map((s) => String(s.service_name || '').trim().toLowerCase())
    );
    document.querySelectorAll('.service-checkbox').forEach((cb) => {
      cb.checked = existingNames.has(String(cb.dataset.name || '').trim().toLowerCase());
    });
    setBookingMode('single');
  }

  document.getElementById('bTotal').value = Number(appt.total_amount || 0);
  document.getElementById('bookingModal').classList.remove('hidden');
  checkBookingConflict();
}

function closeBookingModal() {
  editingAppointmentId = null;
  document.getElementById('bookingModal').classList.add('hidden');
  document.getElementById('bookingForm').reset();
  document.getElementById('bPaymentType').value = 'unpaid';
  document.getElementById('advanceFieldsBox').classList.add('hidden');
  document.getElementById('customerSuggestBox').classList.add('hidden');
  document.getElementById('returningCustomerBadge').classList.add('hidden');
  document.getElementById('bookingConflictWarning')?.classList.add('hidden');
  document.getElementById('bridalCholiPickerDropdown')?.classList.add('hidden');
  document.getElementById('bridalCustomCholiBox')?.classList.add('hidden');
  document.getElementById('bridalCholiConflictWarning')?.classList.add('hidden');
  document.getElementById('bridalBillBreakdown')?.classList.add('hidden');
  bridalSessions = [];
  bridalCholis = [];
}

let isSavingBooking = false;
async function handleSaveBooking(e) {
  e.preventDefault();
  if (isSavingBooking) return;

  const customer_name = document.getElementById('bCustomerName').value.trim();
  const customer_phone = document.getElementById('bCustomerPhone').value.trim();
  const total_amount = Number(document.getElementById('bTotal').value);
  const payment_type = document.getElementById('bPaymentType').value;
  const advance_amount = payment_type === 'unpaid' ? 0 : Number(document.getElementById('bAdvanceAmount').value || 0);
  const payment_method = document.getElementById('bPaymentMethod')?.value || 'upi';
  const notes = document.getElementById('bNotes').value.trim();
  const rawStaffVal = document.getElementById('bStaffId')?.value || '';
  const staff_id = rawStaffVal ? Number(rawStaffVal) : null;

  let appointment_date = '';
  let appointment_time = '';
  let selectedServices = [];
  let sessionsPayload = null;
  let is_bridal = 0;

  if (currentBookingMode === 'bridal') {
    if (!bridalSessions || bridalSessions.length === 0) {
      showToast('Please add at least one bridal session.', 'error');
      return;
    }
    for (let i = 0; i < bridalSessions.length; i++) {
      if (!bridalSessions[i].date || !bridalSessions[i].time) {
        showToast(`Please specify date and time for Session ${i + 1}.`, 'error');
        return;
      }
    }
    is_bridal = 1;
    appointment_date = bridalSessions[0].date;
    appointment_time = bridalSessions[0].time;

    const seenSrv = new Set();
    bridalSessions.forEach((sess) => {
      (sess.services || []).forEach((srv) => {
        const key = `${srv.id || ''}_${srv.name.trim().toLowerCase()}`;
        if (!seenSrv.has(key)) {
          seenSrv.add(key);
          selectedServices.push({ id: srv.id, name: srv.name, price: Number(srv.price) || 0 });
        }
      });
    });

    sessionsPayload = bridalSessions.map((s, idx) => ({
      session_title: s.title || `Day ${idx + 1}`,
      session_date: s.date,
      session_time: s.time,
      services_list: s.services && s.services.length > 0 ? s.services.map((srv) => srv.name).join(', ') : (s.rawServicesText || ''),
    }));
  } else {
    appointment_date = document.getElementById('bDate').value;
    appointment_time = document.getElementById('bTime').value;

    const checked = document.querySelectorAll('.service-checkbox:checked');
    const seenIds = new Set();
    checked.forEach((cb) => {
      const id = Number(cb.value);
      if (!seenIds.has(id)) {
        seenIds.add(id);
        selectedServices.push({ id, name: cb.dataset.name, price: Number(cb.dataset.price || 0) });
      }
    });
  }

  const submitBtn = document.getElementById('saveBookingSubmitBtn');
  const originalText = submitBtn.innerHTML;

  try {
    isSavingBooking = true;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Saving...';

    const cholisPayload = is_bridal
      ? bridalCholis.map((ch) => ({
          choli_id: ch.choli_id || null,
          choli_name: ch.choli_name,
          rent_price: Math.max(0, Number(ch.rent_price) || 0),
          deposit_amount: Math.max(0, Number(ch.deposit_amount) || 0),
          return_date: ch.return_date || '',
        }))
      : [];
    const auto_rent_cholis = Boolean(document.getElementById('bAutoRentCholis')?.checked);

    // Server-side date-clash check for selected wardrobe cholis before saving
    const wardrobeChecks = cholisPayload
      .filter((ch) => ch.choli_id)
      .map((ch) => ({
        choli_id: Number(ch.choli_id),
        start_date: getBridalPackageStartDate(),
        end_date: ch.return_date || getDefaultBridalCholiReturnDate(),
      }));
    if (wardrobeChecks.length > 0) {
      try {
        const cfRes = await apiFetch('/api/cholis/check-conflicts', {
          method: 'POST',
          body: JSON.stringify({
            items: wardrobeChecks,
            exclude_appointment_id: editingAppointmentId || null,
          }),
        });
        const cfData = await cfRes.json();
        const clashes = cfData.conflicts || [];
        if (clashes.length > 0) {
          const msg = clashes
            .map((c) => `${c.choli_name} is already booked for ${c.customer_name} (${formatShortDateRange(c.start_date, c.end_date)})`)
            .join('\n');
          const proceed = await showConfirm(
            'Choli Date Clash Detected',
            `${msg}\n\nDo you still want to save this booking?`
          );
          if (!proceed) {
            return;
          }
        }
      } catch {
        // Non-fatal: continue save if conflict endpoint unreachable
      }
    }

    let res;
    if (editingAppointmentId) {
      res = await apiFetch(`/api/appointments/${editingAppointmentId}`, {
        method: 'PUT',
        body: JSON.stringify({
          customer_name,
          customer_phone,
          appointment_date,
          appointment_time,
          total_amount,
          notes,
          is_bridal,
          staff_id,
          services: selectedServices,
          sessions: sessionsPayload || [],
          cholis: cholisPayload,
          auto_rent_cholis,
        }),
      });
    } else {
      res = await apiFetch('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          customer_name,
          customer_phone,
          appointment_date,
          appointment_time,
          total_amount,
          advance_amount,
          payment_method,
          payment_note:
            advance_amount >= total_amount && total_amount > 0
              ? is_bridal ? 'Full payment on bridal booking' : 'Full payment on booking'
              : advance_amount > 0
              ? is_bridal ? 'Bridal booking advance' : 'Advance booking deposit'
              : undefined,
          notes,
          is_bridal,
          staff_id,
          services: selectedServices,
          sessions: sessionsPayload,
          cholis: cholisPayload,
          auto_rent_cholis,
        }),
      });
    }

    const data = await res.json();
    if (res.ok && data.success) {
      const shouldOpenBill = Boolean(document.getElementById('bSendBillAfterSave')?.checked);
      const savedApptId = editingAppointmentId || data.id;
      showToast(editingAppointmentId ? 'Booking updated!' : 'Booking confirmed & saved!', 'success');
      closeBookingModal();
      refreshAllOrderViews();
      if (shouldOpenBill && savedApptId) {
        openBillModal(savedApptId);
      }
    } else {
      showToast(data.error || 'Failed to save booking', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error saving booking', 'error');
  } finally {
    isSavingBooking = false;
    submitBtn.disabled = false;
    submitBtn.innerHTML = originalText;
  }
}

// ─────────────────────────────────────────────
// CHOLIS & WARDROBE (PAGINATED, EDIT & RENTAL TRACKING)
// ─────────────────────────────────────────────
let choliSearchTimer = null;
function debouncedLoadCholis() {
  clearTimeout(choliSearchTimer);
  choliSearchTimer = setTimeout(() => {
    currentCholiPage = 1;
    loadCholis();
  }, 250);
}

function setCholiCategoryFilter(cat) {
  currentCholiFilter = cat;
  currentCholiPage = 1;
  document.querySelectorAll('.choli-filter-btn').forEach((btn) => {
    if (btn.dataset.cat === cat) {
      btn.className = 'choli-filter-btn min-h-[34px] px-3.5 rounded-lg font-semibold bg-white text-[#1A1715] shadow-sm whitespace-nowrap transition';
    } else {
      btn.className = 'choli-filter-btn min-h-[34px] px-3.5 rounded-lg font-medium text-[#6B645E] hover:text-[#1A1715] whitespace-nowrap transition';
    }
  });
  loadCholis();
}

async function loadCholis() {
  try {
    const search = (document.getElementById('choliSearch')?.value || '').trim();
    const params = new URLSearchParams({ page: String(currentCholiPage), limit: String(CHOLIS_PAGE_SIZE) });
    if (currentCholiFilter === 'available' || currentCholiFilter === 'rented' || currentCholiFilter === 'reserved') {
      params.set('status', currentCholiFilter);
    } else if (currentCholiFilter !== 'all') {
      params.set('category', currentCholiFilter);
    }
    if (search) params.set('search', search);

    const res = await apiFetch('/api/cholis?' + params.toString());
    const data = await res.json();
    cholisListCache = Array.isArray(data) ? data : (data.items || []);
    renderCholisList(cholisListCache, data.total ?? cholisListCache.length, data.page ?? 1, data.totalPages ?? 1);
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load cholis:', err);
  }
}

function changeCholiPage(p) {
  if (p < 1) return;
  currentCholiPage = p;
  loadCholis();
}

function renderCholisList(list, total, page, totalPages) {
  const container = document.getElementById('cholisList');
  const pagEl = document.getElementById('cholisPagination');
  if (!container) return;

  if (!list || list.length === 0) {
    if (pagEl) pagEl.classList.add('hidden');
    container.innerHTML = `
      <div class="col-span-full surface-card p-10 rounded-2xl text-center space-y-2.5">
        <p class="text-sm font-semibold text-[#1A1715]">No cholis found in this view</p>
        <p class="text-xs text-[#6B645E]">Add bridal or party outfits to track rentals and reserved wedding dates.</p>
        <button type="button" onclick="openCholiModal()" class="min-h-[40px] px-4 rounded-xl atelier-btn text-xs font-semibold">
          + Add Choli
        </button>
      </div>`;
    return;
  }

  const todayStr = getLocalTodayStr();

  container.innerHTML = list
    .map((item) => {
      const isAvail = item.status === 'available';
      const rentPrice = Number(item.rent_price) || 0;
      const salePrice = Number(item.sale_price) || 0;
      const safeName = escapeHtml(item.name);
      const safeNotes = escapeHtml(item.notes || '');
      const photoSrc = isSafeImageDataUrl(item.photo_data) ? item.photo_data : '';
      const isOverdue = !isAvail && item.return_date && item.return_date < todayStr;

      const upcomingBookings = Array.isArray(item.upcoming_bookings) ? item.upcoming_bookings : [];
      const hasUpcoming = upcomingBookings.length > 0;

      const waMsg = encodeURIComponent(
        `Hello! Check out "${item.name}" from ${parlourTitle}.\nCategory: ${item.category}\nRent: ₹${rentPrice.toLocaleString('en-IN')}${salePrice > 0 ? '\nDeposit: ₹' + salePrice.toLocaleString('en-IN') : ''}\nStatus: ${isAvail ? (hasUpcoming ? 'Available (Some dates reserved)' : 'Available Now') : 'Currently Rented'}`
      );

      const metaLine = [
        escapeHtml(item.category || 'Bridal'),
        isAvail
          ? '<span class="text-emerald-700 font-semibold">Available</span>'
          : `<span class="text-[#9F1239] font-semibold">${isOverdue ? 'Overdue' : 'Rented'}</span>`,
        hasUpcoming ? `<span class="text-indigo-700 font-semibold">${upcomingBookings.length} Reserved</span>` : '',
      ].filter(Boolean).join(' <span aria-hidden="true" class="text-[#C8BFB6]">·</span> ');

      return `
      <article class="surface-card rounded-2xl ${isOverdue ? 'border-[#9F1239]' : ''} overflow-hidden flex flex-col justify-between group">
        <div>
          <div class="relative bg-[#F4EFEA] aspect-[4/3] w-full overflow-hidden ${photoSrc ? 'cursor-pointer' : ''}" ${photoSrc ? `onclick="openCholiLightbox(${item.id})"` : ''}>
            ${photoSrc ? `
              <img src="${photoSrc}" alt="${safeName}" referrerPolicy="no-referrer" class="w-full h-full object-cover object-top group-hover:scale-[1.03] transition duration-300">
              <div class="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/55 to-transparent pointer-events-none"></div>
              <span class="absolute bottom-2.5 right-3 text-white text-[11px] font-medium flex items-center gap-1">
                <i class="fa-solid fa-expand text-[10px]"></i> Preview
              </span>` : `
              <div class="w-full h-full flex flex-col items-center justify-center text-[#9A928B] gap-1.5">
                <i class="fa-solid fa-person-dress text-3xl text-[#D6CEC5]"></i>
                <span class="text-[11px]">No photo uploaded</span>
              </div>`}
          </div>

          <div class="p-4 space-y-2.5">
            <div>
              <p class="text-xs text-[#6B645E]">${metaLine}</p>
              <h4 class="font-semibold text-[#1A1715] text-sm leading-snug mt-1 line-clamp-2" title="${safeName}">${safeName}</h4>
              ${safeNotes ? `<p class="text-xs text-[#6B645E] line-clamp-1 mt-0.5">${safeNotes}</p>` : ''}
            </div>

            ${!isAvail && (item.rented_to || item.return_date) ? `
            <div class="p-2.5 rounded-xl text-xs ${isOverdue ? 'bg-rose-50 text-[#9F1239] border border-rose-200' : 'bg-amber-50 text-amber-900 border border-amber-200'}">
              ${item.rented_to ? `<p class="font-semibold truncate">${escapeHtml(item.rented_to)}</p>` : ''}
              ${item.return_date ? `<p class="font-mono tabular-nums text-[11px] mt-0.5">${isOverdue ? 'Overdue' : 'Return'} ${escapeHtml(item.return_date)}</p>` : ''}
            </div>` : ''}

            ${hasUpcoming ? `
            <div class="p-2.5 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-xs space-y-1.5">
              <p class="font-semibold text-indigo-800 text-[11px]">Upcoming Reserved Dates</p>
              ${upcomingBookings
                .slice(0, 3)
                .map(
                  (ub) => `
                <button type="button" onclick="openBillModal(${ub.appointment_id})" class="w-full min-h-[32px] text-left flex items-center justify-between gap-2 bg-white hover:bg-[#FDF2F4] px-2.5 py-1 rounded-lg border border-[#EFEAE4] transition">
                  <span class="font-mono tabular-nums font-semibold text-indigo-700 text-[11px] shrink-0">${escapeHtml(formatShortDateRange(ub.start_date, ub.end_date))}</span>
                  <span class="truncate text-[#1A1715] text-[11px]">${escapeHtml(ub.customer_name)}</span>
                </button>`
                )
                .join('')}
              ${upcomingBookings.length > 3 ? `<p class="text-[11px] text-[#6B645E] text-center">+${upcomingBookings.length - 3} more bookings</p>` : ''}
            </div>` : ''}
          </div>
        </div>

        <div class="px-4 pb-4 pt-2 border-t border-[#EFEAE4] space-y-2.5">
          <div class="flex items-baseline justify-between tabular-nums">
            <div>
              <span class="text-[11px] text-[#6B645E]">Rent</span>
              <p class="font-bold font-mono text-[#1A1715] text-base leading-tight">₹${rentPrice.toLocaleString('en-IN')}</p>
            </div>
            ${salePrice > 0 ? `
            <div class="text-right">
              <span class="text-[11px] text-[#6B645E]">Deposit</span>
              <p class="font-medium font-mono text-[#6B645E] text-xs leading-tight">₹${salePrice.toLocaleString('en-IN')}</p>
            </div>` : ''}
          </div>

          <div class="grid grid-cols-4 gap-1.5 text-xs">
            <button type="button" onclick="${isAvail ? `openRentCholiModal(${item.id})` : `returnCholi(${item.id})`}"
              class="col-span-2 min-h-[40px] rounded-xl ${isAvail ? 'bg-[#FDF2F4] border border-[#F9C9D3] text-[#9F1239] hover:bg-[#FCE4E8]' : 'bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100'} font-semibold flex items-center justify-center gap-1.5 transition whitespace-nowrap">
              <i class="fa-solid ${isAvail ? 'fa-handshake' : 'fa-rotate-left'} text-[11px]"></i> ${isAvail ? 'Rent' : 'Return'}
            </button>
            <button type="button" onclick="openEditCholiModal(${item.id})"
              class="min-h-[40px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] flex items-center justify-center transition" title="Edit Choli" aria-label="Edit Choli">
              <i class="fa-solid fa-pen text-[11px]"></i>
            </button>
            <a href="https://wa.me/?text=${waMsg}" target="_blank" rel="noopener"
              class="min-h-[40px] rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 flex items-center justify-center transition" title="Share on WhatsApp" aria-label="Share on WhatsApp">
              <i class="fa-brands fa-whatsapp text-sm"></i>
            </a>
          </div>
          <button type="button" onclick="deleteCholi(${item.id})" class="w-full py-1 text-[11px] text-[#6B645E] hover:text-[#9F1239] transition font-medium">
            Remove Item
          </button>
        </div>
      </article>`;
    })
    .join('');

  if (pagEl) {
    if (totalPages <= 1) {
      pagEl.classList.add('hidden');
    } else {
      pagEl.classList.remove('hidden');
      pagEl.innerHTML = `
        <div class="surface-card px-4 py-3 rounded-2xl flex items-center justify-between text-xs tabular-nums">
          <span class="text-[#6B645E]">Total <strong class="text-[#1A1715]">${total}</strong> items</span>
          <div class="flex items-center gap-2">
            <button type="button" onclick="changeCholiPage(${page - 1})" ${page <= 1 ? 'disabled class="opacity-40 min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E]"' : 'class="min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] font-semibold"'}>Prev</button>
            <span class="px-2 font-mono font-semibold text-[#1A1715]">${page} / ${totalPages}</span>
            <button type="button" onclick="changeCholiPage(${page + 1})" ${page >= totalPages ? 'disabled class="opacity-40 min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E]"' : 'class="min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#1A1715] hover:bg-[#F4EFEA] font-semibold"'}>Next</button>
          </div>
        </div>`;
    }
  }
}

function openCholiModal() {
  editingCholiId = null;
  document.getElementById('choliForm').reset();
  removeCholiPhoto();
  document.getElementById('choliModalTitle').textContent = 'Add Choli / Wardrobe Item';
  document.getElementById('saveCholiSubmitBtn').textContent = 'Save Choli';
  document.getElementById('choliModal').classList.remove('hidden');
}

function openEditCholiModal(id) {
  const item = cholisListCache.find((c) => c.id === id);
  if (!item) return;
  editingCholiId = id;
  document.getElementById('choliForm').reset();
  document.getElementById('choliName').value = item.name || '';
  document.getElementById('choliCategory').value = item.category || 'Bridal';
  document.getElementById('choliStatus').value = item.status || 'available';
  document.getElementById('choliRentPrice').value = item.rent_price ?? 0;
  document.getElementById('choliSalePrice').value = item.sale_price ?? '';
  document.getElementById('choliNotes').value = item.notes || '';

  if (isSafeImageDataUrl(item.photo_data)) {
    currentCholiPhotoData = item.photo_data;
    document.getElementById('choliPreviewImg').src = item.photo_data;
    document.getElementById('choliPhotoPreviewBox').classList.remove('hidden');
    document.getElementById('choliUploadTrigger').classList.add('hidden');
  } else {
    removeCholiPhoto();
  }

  document.getElementById('choliModalTitle').textContent = 'Edit Choli Item';
  document.getElementById('saveCholiSubmitBtn').textContent = 'Save Changes';
  document.getElementById('choliModal').classList.remove('hidden');
}

function closeCholiModal() {
  editingCholiId = null;
  document.getElementById('choliModal').classList.add('hidden');
  removeCholiPhoto();
  document.getElementById('choliForm').reset();
}

function handleCholiFileSelect(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function (evt) {
    const img = new Image();
    img.onload = function () {
      const maxDim = 900;
      let width = img.width;
      let height = img.height;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);

      let dataUrl = canvas.toDataURL('image/webp', 0.72);
      if (!dataUrl.startsWith('data:image/webp')) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      }
      currentCholiPhotoData = dataUrl;
      document.getElementById('choliPreviewImg').src = dataUrl;
      document.getElementById('choliPhotoPreviewBox').classList.remove('hidden');
      document.getElementById('choliUploadTrigger').classList.add('hidden');
    };
    img.src = evt.target.result;
  };
  reader.readAsDataURL(file);
}

function removeCholiPhoto() {
  currentCholiPhotoData = '';
  document.getElementById('choliPreviewImg').src = '';
  document.getElementById('choliPhotoPreviewBox').classList.add('hidden');
  document.getElementById('choliUploadTrigger').classList.remove('hidden');
  document.getElementById('choliFileInput').value = '';
}

let isSavingCholi = false;
async function handleSaveCholi(e) {
  e.preventDefault();
  if (isSavingCholi) return;

  const name = document.getElementById('choliName').value.trim();
  const category = document.getElementById('choliCategory').value;
  const status = document.getElementById('choliStatus').value;
  const rent_price = Number(document.getElementById('choliRentPrice').value);
  const sale_price = Number(document.getElementById('choliSalePrice').value) || 0;
  const notes = document.getElementById('choliNotes').value.trim();

  if (!name || !Number.isFinite(rent_price) || rent_price < 0) {
    showToast('Please enter choli name and valid rent price.', 'error');
    return;
  }

  const submitBtn = document.getElementById('saveCholiSubmitBtn');
  const originalText = submitBtn.innerHTML;

  try {
    isSavingCholi = true;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Saving...';

    const url = editingCholiId ? `/api/cholis/${editingCholiId}` : '/api/cholis';
    const method = editingCholiId ? 'PATCH' : 'POST';

    const res = await apiFetch(url, {
      method,
      body: JSON.stringify({
        name,
        category,
        status,
        rent_price,
        sale_price,
        notes,
        photo_data: currentCholiPhotoData || null,
      }),
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast(editingCholiId ? 'Choli updated!' : 'Choli added to wardrobe!', 'success');
      closeCholiModal();
      loadCholis();
      loadCholiOptions();
    } else {
      showToast(data.error || 'Failed to save choli', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Error saving choli', 'error');
  } finally {
    isSavingCholi = false;
    submitBtn.disabled = false;
    submitBtn.innerHTML = originalText;
  }
}

function openRentCholiModal(id) {
  const item = cholisListCache.find((c) => c.id === id);
  if (!item) return;
  rentingCholiId = id;
  document.getElementById('rentCholiForm').reset();
  document.getElementById('rentCholiItemTitle').textContent = item.name;
  document.getElementById('rentReturnDate').value = addDaysLocal(getLocalTodayStr(), 3);
  document.getElementById('rentCholiModal').classList.remove('hidden');
  checkRentCholiModalConflict();
}

function checkRentCholiModalConflict() {
  const warnBox = document.getElementById('rentCholiConflictWarning');
  const warnTxt = document.getElementById('rentCholiConflictText');
  if (!warnBox || !warnTxt || !rentingCholiId) return;

  const item = cholisListCache.find((c) => c.id === rentingCholiId);
  const returnDate = document.getElementById('rentReturnDate')?.value || getLocalTodayStr();
  const today = getLocalTodayStr();
  const bookings = Array.isArray(item?.upcoming_bookings) ? item.upcoming_bookings : [];
  const clashes = bookings.filter((b) => datesOverlap(today, returnDate, b.start_date, b.end_date));

  if (clashes.length === 0) {
    warnBox.classList.add('hidden');
  } else {
    const summary = clashes
      .map((c) => `<strong>${escapeHtml(c.customer_name)}</strong> (${escapeHtml(formatShortDateRange(c.start_date, c.end_date))})`)
      .join(', ');
    warnTxt.innerHTML = `<strong>Upcoming Bridal Booking Clash:</strong> This choli is reserved for ${summary}. Set an earlier return date if needed.`;
    warnBox.classList.remove('hidden');
  }
}

function closeRentCholiModal() {
  rentingCholiId = null;
  document.getElementById('rentCholiModal').classList.add('hidden');
  document.getElementById('rentCholiConflictWarning')?.classList.add('hidden');
}

async function handleSubmitRentCholi(e) {
  e.preventDefault();
  if (!rentingCholiId) return;
  const rented_to = document.getElementById('rentCustomerName').value.trim();
  const rented_phone = document.getElementById('rentCustomerPhone').value.trim();
  const return_date = document.getElementById('rentReturnDate').value;

  try {
    const res = await apiFetch('/api/cholis/' + rentingCholiId, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'rented', rented_to, rented_phone, return_date }),
    });
    if (res.ok) {
      showToast(`Marked rented to ${rented_to}!`, 'success');
      closeRentCholiModal();
      loadCholis();
      loadCholiOptions();
    } else {
      showToast('Failed to update rental status', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error updating rental', 'error');
  }
}

async function returnCholi(id) {
  const confirmed = await showConfirm('Mark Returned', 'Mark this choli as returned and available again?');
  if (!confirmed) return;
  try {
    const res = await apiFetch('/api/cholis/' + id, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'available' }),
    });
    if (res.ok) {
      showToast('Choli marked as available!', 'success');
      loadCholis();
      loadCholiOptions();
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Failed to update choli', 'error');
  }
}

async function deleteCholi(id) {
  const confirmed = await showConfirm('Delete Choli', 'Remove this choli permanently from your wardrobe catalog?');
  if (!confirmed) return;
  try {
    const res = await apiFetch('/api/cholis/' + id, { method: 'DELETE' });
    if (res.ok) {
      showToast('Choli deleted.', 'info');
      loadCholis();
      loadCholiOptions();
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Failed to delete choli', 'error');
  }
}

function openCholiLightbox(choliId) {
  const item = cholisListCache.find((c) => c.id === choliId);
  if (!item || !isSafeImageDataUrl(item.photo_data)) return;
  document.getElementById('choliLightboxImg').src = item.photo_data;
  document.getElementById('choliLightboxCaption').innerHTML = `<strong>${escapeHtml(item.name)}</strong> • Rent ₹${Number(item.rent_price || 0).toLocaleString('en-IN')}`;
  document.getElementById('choliLightboxModal').classList.remove('hidden');
}

function closeCholiLightbox() {
  document.getElementById('choliLightboxModal').classList.add('hidden');
}

// ─────────────────────────────────────────────
// SETTINGS
// ─────────────────────────────────────────────
async function loadSettings() {
  try {
    const res = await apiFetch('/api/settings');
    const data = await res.json();
    if (data.parlourName) {
      parlourTitle = data.parlourName;
      document.getElementById('settingsName').value = data.parlourName;
      document.getElementById('settingsPhone').value = data.parlourPhone || '';
      document.getElementById('headerParlourName').textContent = data.parlourName;
      document.getElementById('lockParlourTitle').textContent = data.parlourName;
      const sideTitle = document.getElementById('sidebarParlourName');
      if (sideTitle) sideTitle.textContent = data.parlourName;
    }
    const pinSec = document.getElementById('settingsPinSection');
    if (pinSec) pinSec.classList.toggle('hidden', Boolean(data.envManagedPin));
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load settings', err);
  }
}

async function saveSettings() {
  const parlourName = document.getElementById('settingsName').value.trim();
  const parlourPhone = document.getElementById('settingsPhone').value.trim();
  const passcode = document.getElementById('settingsPin').value.trim();

  if (passcode && !/^\d{4,6}$/.test(passcode)) {
    showToast('Security PIN must be 4 to 6 digits.', 'error');
    return;
  }

  try {
    const res = await apiFetch('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ parlourName, parlourPhone, passcode: passcode || undefined }),
    });
    const data = await res.json();
    if (res.ok && data.success) {
      document.getElementById('settingsPin').value = '';
      showToast('Settings updated successfully!', 'success');
      loadSettings();
    } else {
      showToast(data.error || 'Failed to save settings', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error saving settings', 'error');
  }
}

// ─────────────────────────────────────────────
// REPORTS & PDF GENERATOR (DYNAMIC YEARS + ESCAPED HTML)
// ─────────────────────────────────────────────
let reportType = 'weekly';
let currentReportData = null;

function populateDynamicYears() {
  const sel = document.getElementById('repYearInput');
  if (!sel) return;
  const currentYear = new Date().getFullYear();
  sel.innerHTML = '';
  for (let y = currentYear + 1; y >= currentYear - 4; y--) {
    const opt = document.createElement('option');
    opt.value = String(y);
    opt.textContent = String(y);
    if (y === currentYear) opt.selected = true;
    sel.appendChild(opt);
  }
}

function initReportPickers() {
  const todayStr = getLocalTodayStr();
  const mInput = document.getElementById('repMonthInput');
  if (mInput) mInput.value = todayStr.slice(0, 7);

  const cStart = document.getElementById('repCustomStart');
  const cEnd = document.getElementById('repCustomEnd');
  if (cStart) cStart.value = addDaysLocal(todayStr, -6);
  if (cEnd) cEnd.value = todayStr;
}

function setReportType(type) {
  reportType = type;
  ['weekly', 'monthly', 'yearly', 'custom'].forEach((t) => {
    const btn = document.getElementById('repBtn-' + t);
    if (btn) {
      btn.className =
        t === type
          ? 'min-h-[38px] px-3 rounded-lg transition text-center bg-white text-[#1A1715] shadow-sm font-semibold whitespace-nowrap'
          : 'min-h-[38px] px-3 rounded-lg transition text-center text-[#6B645E] hover:text-[#1A1715] font-medium whitespace-nowrap';
    }
  });
  document.getElementById('repInput-weekly').classList.toggle('hidden', type !== 'weekly');
  document.getElementById('repInput-monthly').classList.toggle('hidden', type !== 'monthly');
  document.getElementById('repInput-yearly').classList.toggle('hidden', type !== 'yearly');
  document.getElementById('repInput-custom').classList.toggle('hidden', type !== 'custom');
  loadReportData();
}

async function loadReportData() {
  let url = '/api/reports?type=' + encodeURIComponent(reportType);
  if (reportType === 'monthly') {
    const month = document.getElementById('repMonthInput').value;
    if (month) url += '&month=' + encodeURIComponent(month);
  } else if (reportType === 'yearly') {
    const year = document.getElementById('repYearInput').value;
    if (year) url += '&year=' + encodeURIComponent(year);
  } else if (reportType === 'custom') {
    const start = document.getElementById('repCustomStart').value;
    const end = document.getElementById('repCustomEnd').value;
    if (start) url += '&startDate=' + encodeURIComponent(start);
    if (end) url += '&endDate=' + encodeURIComponent(end);
  }

  try {
    const res = await apiFetch(url);
    const data = await res.json();
    currentReportData = data;
    renderReportPreview(data);
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load report data', err);
  }
}

function renderReportPreview(data) {
  const s = data.summary || {};
  document.getElementById('repPreviewPeriod').textContent = `${data.startDate} to ${data.endDate}`;
  document.getElementById('repTotalOrders').textContent = s.total_orders || 0;
  document.getElementById('repCancelledNote').textContent = `${s.cancelled_count || 0} cancelled`;
  document.getElementById('repTotalExpected').textContent = '₹' + Number(s.total_expected || 0).toLocaleString('en-IN');
  document.getElementById('repTotalCollected').textContent = '₹' + Number(s.total_collected || 0).toLocaleString('en-IN');
  document.getElementById('repTotalPending').textContent = '₹' + Number(s.total_pending || 0).toLocaleString('en-IN');
  document.getElementById('repCash').textContent = '₹' + Number(s.paid_cash || 0).toLocaleString('en-IN');
  document.getElementById('repUpi').textContent = '₹' + Number(s.paid_upi || 0).toLocaleString('en-IN');
  document.getElementById('repCard').textContent = '₹' + Number(s.paid_card || 0).toLocaleString('en-IN');

  const totalExp = Number(s.total_expenses || 0);
  const netProfit = Number(s.net_profit ?? (Number(s.total_collected || 0) - totalExp));
  const repExpEl = document.getElementById('repTotalExpenses');
  const repExpCnt = document.getElementById('repExpenseCountNote');
  const repNetEl = document.getElementById('repNetProfit');
  if (repExpEl) repExpEl.textContent = '₹' + totalExp.toLocaleString('en-IN');
  if (repExpCnt) repExpCnt.textContent = `${(data.expenses || []).length} entries`;
  if (repNetEl) {
    repNetEl.textContent = (netProfit < 0 ? '-₹' : '₹') + Math.abs(netProfit).toLocaleString('en-IN');
    repNetEl.className = netProfit < 0 ? 'text-xl font-bold text-[#9F1239] tabular-nums mt-1.5' : 'text-xl font-bold text-emerald-700 tabular-nums mt-1.5';
  }

  const staffSec = document.getElementById('repStaffSection');
  const staffListEl = document.getElementById('repStaffSummaryList');
  const activeStaff = (data.staffSummary || []).filter((st) => st.orders_count > 0);
  if (staffSec && staffListEl) {
    if (activeStaff.length === 0) {
      staffSec.classList.add('hidden');
    } else {
      staffSec.classList.remove('hidden');
      staffListEl.innerHTML = activeStaff
        .map(
          (st) => `
          <div class="px-5 py-3.5 flex items-center justify-between gap-3 tabular-nums">
            <div class="min-w-0">
              <p class="font-semibold text-[#1A1715]">${escapeHtml(st.name)} <span class="font-normal text-[#6B645E]">· ${escapeHtml(st.role || 'Staff')}</span></p>
              <p class="text-xs text-[#6B645E] mt-0.5">${st.orders_count} order(s) · Sales ₹${Number(st.revenue_generated || 0).toLocaleString('en-IN')}</p>
            </div>
            <div class="text-right shrink-0">
              <p class="text-[11px] text-[#6B645E]">Commission (${st.commission_rate}%)</p>
              <p class="font-bold font-mono text-[#9F1239]">₹${Number(st.commission_earned || 0).toLocaleString('en-IN')}</p>
            </div>
          </div>`
        )
        .join('');
    }
  }

  const tbody = document.getElementById('repTableBody');
  if (!data.appointments || data.appointments.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="py-10 text-center text-xs text-[#6B645E]">No appointments recorded for this period.</td></tr>';
    return;
  }

  tbody.innerHTML = data.appointments
    .map((a, i) => {
      const total = Number(a.total_amount || 0);
      const paid = Number(a.paid_amount || 0);
      const due = a.due_amount !== undefined ? Number(a.due_amount) : Math.max(0, total - paid);
      const srvText = a.services_list || a.notes || 'General Treatment';
      return `
      <tr class="hover:bg-[#FAF8F6] transition ${a.status === 'cancelled' ? 'opacity-50 line-through' : ''}">
        <td class="py-3 px-4 font-mono text-[#9A928B]">${i + 1}</td>
        <td class="py-3 px-4 whitespace-nowrap font-mono text-[#1A1715]">${escapeHtml(a.appointment_date)} <span class="text-[#6B645E]">${escapeHtml(a.appointment_time)}</span></td>
        <td class="py-3 px-4 font-semibold text-[#1A1715]">${escapeHtml(a.customer_name)}</td>
        <td class="py-3 px-4 text-[#6B645E] font-mono">${escapeHtml(a.customer_phone)}</td>
        <td class="py-3 px-4 text-[#6B645E] max-w-[240px]">
          <div class="truncate text-[#1A1715]" title="${escapeAttr(srvText)}">${escapeHtml(srvText)}</div>
          ${a.staff_name ? `<div class="text-[11px] text-[#6B645E] mt-0.5">${escapeHtml(a.staff_name)}</div>` : ''}
        </td>
        <td class="py-3 px-4 font-mono font-semibold text-[#1A1715] text-right">₹${total.toLocaleString('en-IN')}</td>
        <td class="py-3 px-4 font-mono font-semibold text-emerald-700 text-right">₹${paid.toLocaleString('en-IN')}</td>
        <td class="py-3 px-4 font-mono font-semibold ${due > 0 ? 'text-amber-700' : 'text-[#9A928B]'} text-right">₹${due.toLocaleString('en-IN')}</td>
        <td class="py-3 px-4 text-right whitespace-nowrap">${renderStatusBadge(a.status)}</td>
      </tr>`;
    })
    .join('');
}

function downloadPdfReport() {
  if (!currentReportData) {
    showToast('Report data is still loading.', 'info');
    return;
  }
  if (!window.jspdf || !window.jspdf.jsPDF) {
    showToast('PDF library is still loading. Please try again.', 'error');
    return;
  }

  const data = currentReportData;
  const s = data.summary || {};
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  const parlourName = (data.parlourName || 'Vrunda Beauty Parlour').toUpperCase();
  const parlourPhone = data.parlourPhone || '+91 9876543210';
  const periodTitle = reportType.toUpperCase() + ' PERFORMANCE REPORT';

  doc.setFillColor(190, 18, 60);
  doc.rect(0, 0, 210, 30, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(parlourName, 14, 13);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('OFFICIAL BUSINESS SALES, EXPENSE & NET PROFIT REPORT', 14, 20);
  doc.setFontSize(8);
  doc.text(`Phone: ${parlourPhone}`, 14, 25);

  doc.setFillColor(255, 241, 242);
  doc.setDrawColor(254, 205, 211);
  doc.roundedRect(14, 34, 182, 13, 2, 2, 'FD');
  doc.setTextColor(136, 19, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(`${periodTitle}: ${data.startDate} to ${data.endDate}`, 18, 42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(`Generated: ${new Date().toLocaleString('en-IN')}`, 142, 42);

  const cardY = 51, cardW = 43, cardH = 20;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, cardY, cardW, cardH, 2, 2, 'FD');
  doc.setFontSize(7); doc.setTextColor(100, 116, 139); doc.setFont('helvetica', 'bold');
  doc.text('ACTIVE ORDERS', 18, cardY + 6);
  doc.setFontSize(13); doc.setTextColor(15, 23, 42);
  doc.text(String(s.total_orders || 0), 18, cardY + 15);

  doc.setFillColor(240, 253, 244); doc.setDrawColor(187, 247, 208);
  doc.roundedRect(60, cardY, cardW, cardH, 2, 2, 'FD');
  doc.setFontSize(7); doc.setTextColor(22, 101, 52);
  doc.text('TOTAL COLLECTED', 64, cardY + 6);
  doc.setFontSize(11); doc.setTextColor(21, 128, 61);
  doc.text(`Rs. ${Number(s.total_collected || 0).toLocaleString('en-IN')}`, 64, cardY + 15);

  doc.setFillColor(255, 241, 242); doc.setDrawColor(254, 205, 211);
  doc.roundedRect(106, cardY, cardW, cardH, 2, 2, 'FD');
  doc.setFontSize(7); doc.setTextColor(159, 18, 57);
  doc.text('TOTAL EXPENSES', 110, cardY + 6);
  doc.setFontSize(11); doc.setTextColor(190, 18, 60);
  doc.text(`Rs. ${Number(s.total_expenses || 0).toLocaleString('en-IN')}`, 110, cardY + 15);

  const netP = Number(s.net_profit ?? (Number(s.total_collected || 0) - Number(s.total_expenses || 0)));
  doc.setFillColor(236, 253, 245); doc.setDrawColor(167, 243, 208);
  doc.roundedRect(152, cardY, cardW, cardH, 2, 2, 'FD');
  doc.setFontSize(7); doc.setTextColor(6, 95, 70);
  doc.text('NET PROFIT', 156, cardY + 6);
  doc.setFontSize(11); doc.setTextColor(4, 120, 87);
  doc.text(`${netP < 0 ? '-Rs. ' : 'Rs. '}${Math.abs(netP).toLocaleString('en-IN')}`, 156, cardY + 15);

  doc.setFontSize(7.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(71, 85, 105);
  doc.text(
    `Cash: Rs. ${Number(s.paid_cash || 0).toLocaleString('en-IN')} | UPI: Rs. ${Number(s.paid_upi || 0).toLocaleString('en-IN')} | Card: Rs. ${Number(s.paid_card || 0).toLocaleString('en-IN')} | Pending Due: Rs. ${Number(s.total_pending || 0).toLocaleString('en-IN')} | Cancelled: ${s.cancelled_count || 0}`,
    14,
    cardY + 26
  );

  const tableRows = (data.appointments || []).map((a, i) => {
    const total = Number(a.total_amount || 0);
    const paid = Number(a.paid_amount || 0);
    const due = a.due_amount !== undefined ? Number(a.due_amount) : Math.max(0, total - paid);
    const srvAndStaff = (a.services_list || a.notes || 'General Treatment') + (a.staff_name ? ` [${a.staff_name}]` : '');
    return [
      i + 1,
      `${a.appointment_date}\n${a.appointment_time}`,
      a.customer_name,
      a.customer_phone,
      srvAndStaff,
      `Rs. ${total.toLocaleString('en-IN')}`,
      `Rs. ${paid.toLocaleString('en-IN')}`,
      `Rs. ${due.toLocaleString('en-IN')}`,
      a.status.charAt(0).toUpperCase() + a.status.slice(1),
    ];
  });

  doc.autoTable({
    startY: cardY + 30,
    head: [['#', 'Date & Time', 'Customer', 'Phone', 'Services & Staff', 'Total Bill', 'Paid (EMI)', 'Balance Due', 'Status']],
    body: tableRows.length > 0 ? tableRows : [['-', '-', 'No appointments found in this range', '-', '-', 'Rs. 0', 'Rs. 0', 'Rs. 0', '-']],
    theme: 'striped',
    headStyles: { fillColor: [190, 18, 60], textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold' },
    styles: { fontSize: 7, cellPadding: 2, textColor: [30, 41, 59], valign: 'middle', overflow: 'linebreak' },
    alternateRowStyles: { fillColor: [255, 245, 247] },
    didDrawPage: (dataHook) => {
      const pageCount = doc.internal.getNumberOfPages();
      doc.setFontSize(7.5);
      doc.setTextColor(148, 163, 184);
      doc.text(`Report: ${parlourName} • Page ${dataHook.pageNumber} of ${pageCount}`, 14, 290);
      doc.text('Confidential Management Report', 160, 290);
    },
  });

  const cleanName = parlourName.replace(/[^a-zA-Z0-9]/g, '_');
  doc.save(`${cleanName}_${reportType.toUpperCase()}_REPORT_${data.startDate}_to_${data.endDate}.pdf`);
  showToast('PDF report downloaded!', 'success');
}

// ─────────────────────────────────────────────
// CSV EXPORT (FORMULA-INJECTION SAFE) & JSON BACKUP / RESTORE
// ─────────────────────────────────────────────
function sanitizeCsvCell(val) {
  let s = val === null || val === undefined ? '' : String(val);
  // Neutralize Excel formula injection
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (/[",\n\r]/.test(s)) {
    s = '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function triggerFileDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadReportCsv() {
  if (!currentReportData) {
    showToast('Report data is still loading.', 'info');
    return;
  }
  const rows = [
    ['Date', 'Time', 'Customer', 'Phone', 'Services', 'Staff', 'Total Bill', 'Paid', 'Balance Due', 'Status'],
    ...(currentReportData.appointments || []).map((a) => [
      a.appointment_date,
      a.appointment_time,
      a.customer_name,
      a.customer_phone,
      a.services_list || a.notes || '',
      a.staff_name || '',
      Number(a.total_amount || 0),
      Number(a.paid_amount || 0),
      Math.max(0, Number(a.total_amount || 0) - Number(a.paid_amount || 0)),
      a.status,
    ]),
  ];
  const csv = '\uFEFF' + rows.map((r) => r.map(sanitizeCsvCell).join(',')).join('\r\n');
  const cleanName = (parlourTitle || 'Parlour').replace(/[^a-zA-Z0-9]/g, '_');
  triggerFileDownload(csv, `${cleanName}_${reportType}_${currentReportData.startDate}_to_${currentReportData.endDate}.csv`, 'text/csv;charset=utf-8;');
  showToast('CSV report exported for Excel!', 'success');
}

async function exportAllOrdersCsv() {
  try {
    const res = await apiFetch('/api/backup');
    if (!res.ok) {
      showToast('Failed to export orders', 'error');
      return;
    }
    const backup = await res.json();
    const appts = backup?.data?.appointments || [];
    const srvMap = {};
    (backup?.data?.appointment_services || []).forEach((s) => {
      if (!srvMap[s.appointment_id]) srvMap[s.appointment_id] = [];
      srvMap[s.appointment_id].push(s.service_name);
    });

    const rows = [
      ['Order ID', 'Date', 'Time', 'Customer', 'Phone', 'Services', 'Staff', 'Total', 'Paid', 'Due', 'Status', 'Notes'],
      ...appts.map((a) => [
        a.id,
        a.appointment_date,
        a.appointment_time,
        a.customer_name,
        a.customer_phone,
        (srvMap[a.id] || []).join(', '),
        a.staff_name || '',
        Number(a.total_amount || 0),
        Number(a.paid_amount || 0),
        Math.max(0, Number(a.total_amount || 0) - Number(a.paid_amount || 0)),
        a.status,
        a.notes || '',
      ]),
    ];
    const csv = '\uFEFF' + rows.map((r) => r.map(sanitizeCsvCell).join(',')).join('\r\n');
    const cleanName = (parlourTitle || 'Parlour').replace(/[^a-zA-Z0-9]/g, '_');
    triggerFileDownload(csv, `${cleanName}_ALL_ORDERS_${getLocalTodayStr()}.csv`, 'text/csv;charset=utf-8;');
    showToast(`Exported ${appts.length} order(s) to CSV!`, 'success');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Error exporting CSV', 'error');
  }
}

async function downloadFullBackup() {
  try {
    const res = await apiFetch('/api/backup');
    if (!res.ok) {
      showToast('Failed to download backup', 'error');
      return;
    }
    const backup = await res.json();
    const cleanName = (parlourTitle || 'Parlour').replace(/[^a-zA-Z0-9]/g, '_');
    triggerFileDownload(JSON.stringify(backup, null, 2), `${cleanName}_BACKUP_${getLocalTodayStr()}.json`, 'application/json');
    showToast('Full backup downloaded!', 'success');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Error generating backup', 'error');
  }
}

async function handleRestoreBackupFile(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;

  const confirmed = await showConfirm(
    'Restore Backup',
    `Restore data from "${file.name}"? This replaces current bookings, services, staff, cholis, and expenses (your security PIN stays unchanged).`
  );
  if (!confirmed) {
    input.value = '';
    return;
  }

  try {
    const text = await file.text();
    const res = await apiFetch('/api/restore', {
      method: 'POST',
      body: text,
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast(`Backup restored (${data.restored?.appointments || 0} orders, ${data.restored?.services || 0} services)!`, 'success');
      initApp();
    } else {
      showToast(data.error || 'Failed to restore backup file', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Invalid backup file or connection error', 'error');
  } finally {
    input.value = '';
  }
}

// ─────────────────────────────────────────────
// FOLLOW-UP REMINDERS (1-TAP WHATSAPP)
// ─────────────────────────────────────────────
async function loadReminders() {
  try {
    const res = await apiFetch('/api/reminders?today=' + encodeURIComponent(getLocalTodayStr()));
    const data = await res.json();
    remindersData = {
      tomorrow: data.tomorrow || addDaysLocal(getLocalTodayStr(), 1),
      tomorrowAppointments: data.tomorrowAppointments || [],
      dueCholis: data.dueCholis || [],
      pendingBalances: data.pendingBalances || [],
    };
    const c1 = document.getElementById('remCount-tomorrow');
    const c2 = document.getElementById('remCount-cholis');
    const c3 = document.getElementById('remCount-dues');
    if (c1) c1.textContent = remindersData.tomorrowAppointments.length;
    if (c2) c2.textContent = remindersData.dueCholis.length;
    if (c3) c3.textContent = remindersData.pendingBalances.length;
    renderRemindersList();
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load reminders', err);
  }
}

function setReminderTab(tab) {
  activeReminderTab = tab;
  ['tomorrow', 'cholis', 'dues'].forEach((t) => {
    const btn = document.getElementById('remTab-' + t);
    if (!btn) return;
    if (t === tab) {
      btn.className = 'rem-tab-btn flex-1 min-h-[36px] px-2.5 rounded-lg bg-white text-[#1A1715] shadow-sm whitespace-nowrap transition font-semibold';
    } else {
      btn.className = 'rem-tab-btn flex-1 min-h-[36px] px-2.5 rounded-lg text-[#6B645E] hover:text-[#1A1715] whitespace-nowrap transition font-medium';
    }
  });
  renderRemindersList();
}

function renderRemindersList() {
  const container = document.getElementById('remindersListContainer');
  if (!container) return;

  if (activeReminderTab === 'tomorrow') {
    const list = remindersData.tomorrowAppointments || [];
    if (list.length === 0) {
      container.innerHTML = '<p class="text-xs text-[#6B645E] py-8 text-center">No appointments scheduled for tomorrow.</p>';
      return;
    }
    container.innerHTML = list
      .map((a) => {
        const sess = (a.sessions || []).find((s) => s.session_date === remindersData.tomorrow);
        const timeStr = sess ? sess.session_time : a.appointment_time;
        const waPhone = formatWhatsAppPhone(a.customer_phone);
        const msg = encodeURIComponent(
          `Hello ${a.customer_name}! Friendly reminder from ${parlourTitle}: your appointment is tomorrow (${remindersData.tomorrow}) at ${timeStr}. Looking forward to seeing you!`
        );
        return `
          <div class="py-3 flex items-center justify-between gap-3 text-xs">
            <div class="min-w-0 flex-1">
              <p class="font-semibold text-[#1A1715] truncate">${escapeHtml(a.customer_name)} <span class="font-mono text-[#9F1239] ml-1.5 tabular-nums">${escapeHtml(timeStr)}</span></p>
              <p class="text-xs text-[#6B645E] truncate mt-0.5">${escapeHtml(a.services_list || 'Appointment')} · <span class="font-mono">${escapeHtml(a.customer_phone)}</span></p>
            </div>
            <a href="https://wa.me/${waPhone}?text=${msg}" target="_blank" rel="noopener"
              class="min-h-[38px] px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold text-xs flex items-center gap-1.5 shrink-0 transition whitespace-nowrap">
              <i class="fa-brands fa-whatsapp text-sm"></i> Remind
            </a>
          </div>`;
      })
      .join('');
    return;
  }

  if (activeReminderTab === 'cholis') {
    const list = remindersData.dueCholis || [];
    if (list.length === 0) {
      container.innerHTML = '<p class="text-xs text-[#6B645E] py-8 text-center">All rented cholis are on schedule — no overdue returns.</p>';
      return;
    }
    const todayStr = getLocalTodayStr();
    container.innerHTML = list
      .map((c) => {
        const isOverdue = c.return_date && c.return_date < todayStr;
        const waPhone = formatWhatsAppPhone(c.rented_phone);
        const msg = encodeURIComponent(
          `Hello ${c.rented_to || ''}! Reminder from ${parlourTitle}: your rented outfit "${c.name}" was due for return on ${c.return_date}. Please arrange return at your convenience. Thank you!`
        );
        return `
          <div class="py-3 flex items-center justify-between gap-2.5 text-xs">
            <div class="min-w-0 flex-1">
              <p class="font-semibold text-[#1A1715] truncate">${escapeHtml(c.name)} <span class="${isOverdue ? 'text-[#9F1239]' : 'text-amber-700'} ml-1.5">${isOverdue ? 'Overdue' : 'Due Today'}</span></p>
              <p class="text-xs text-[#6B645E] truncate mt-0.5">${escapeHtml(c.rented_to || 'Client')} · Return <span class="font-mono">${escapeHtml(c.return_date)}</span></p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              ${waPhone ? `
              <a href="https://wa.me/${waPhone}?text=${msg}" target="_blank" rel="noopener"
                class="min-h-[38px] px-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold flex items-center gap-1 transition whitespace-nowrap">
                <i class="fa-brands fa-whatsapp text-sm"></i>
              </a>` : ''}
              <button type="button" onclick="returnCholi(${c.id}).then(() => loadReminders())" class="min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] hover:bg-[#F4EFEA] text-[#1A1715] font-semibold transition whitespace-nowrap">
                Returned
              </button>
            </div>
          </div>`;
      })
      .join('');
    return;
  }

  const dues = remindersData.pendingBalances || [];
  if (dues.length === 0) {
    container.innerHTML = '<p class="text-xs text-[#6B645E] py-8 text-center">No pending balances — all active orders are settled.</p>';
    return;
  }
  container.innerHTML = dues
    .map((a) => {
      const due = Number(a.due_amount || 0);
      const waPhone = formatWhatsAppPhone(a.customer_phone);
      const msg = encodeURIComponent(
        `Hello ${a.customer_name}! Gentle reminder from ${parlourTitle}: a remaining balance of ₹${due.toLocaleString('en-IN')} is pending for your booking on ${a.appointment_date}. Thank you!`
      );
      return `
        <div class="py-3 flex items-center justify-between gap-2.5 text-xs tabular-nums">
          <div class="min-w-0 flex-1">
            <p class="font-semibold text-[#1A1715] truncate">${escapeHtml(a.customer_name)} <span class="text-amber-700 font-mono ml-1.5">Due ₹${due.toLocaleString('en-IN')}</span></p>
            <p class="text-xs text-[#6B645E] truncate mt-0.5 font-mono">${escapeHtml(a.appointment_date)} · Paid ₹${Number(a.paid_amount || 0).toLocaleString('en-IN')} / ₹${Number(a.total_amount || 0).toLocaleString('en-IN')}</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" onclick="openPaymentModal(${a.id})" class="min-h-[38px] px-3 rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] hover:bg-[#F4EFEA] text-[#1A1715] font-semibold transition whitespace-nowrap">Pay</button>
            <a href="https://wa.me/${waPhone}?text=${msg}" target="_blank" rel="noopener"
              class="min-h-[38px] px-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold flex items-center transition" aria-label="Send WhatsApp Reminder">
              <i class="fa-brands fa-whatsapp text-sm"></i>
            </a>
          </div>
        </div>`;
    })
    .join('');
}

// ─────────────────────────────────────────────
// EXPENSES & STAFF TAB (CRUD + COMMISSIONS)
// ─────────────────────────────────────────────
function switchFinanceSubView(view) {
  financeSubView = view;
  const expBtn = document.getElementById('finSubBtn-expenses');
  const stBtn = document.getElementById('finSubBtn-staff');
  const expView = document.getElementById('financeExpensesView');
  const stView = document.getElementById('financeStaffView');

  if (view === 'staff') {
    stBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition bg-white text-[#1A1715] shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap';
    expBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition text-[#6B645E] hover:text-[#1A1715] flex items-center justify-center gap-1.5 whitespace-nowrap';
    expView.classList.add('hidden');
    stView.classList.remove('hidden');
    loadStaff();
  } else {
    expBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition bg-white text-[#1A1715] shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap';
    stBtn.className = 'flex-1 sm:flex-initial min-h-[38px] px-4 rounded-lg transition text-[#6B645E] hover:text-[#1A1715] flex items-center justify-center gap-1.5 whitespace-nowrap';
    stView.classList.add('hidden');
    expView.classList.remove('hidden');
    loadExpenses();
  }
}

async function loadExpenses() {
  try {
    const month = document.getElementById('expenseMonthPicker')?.value || getLocalMonthStr();
    const category = document.getElementById('expenseCategoryFilter')?.value || 'all';
    const res = await apiFetch(`/api/expenses?month=${encodeURIComponent(month)}&category=${encodeURIComponent(category)}`);
    const data = await res.json();
    expensesCache = data.items || [];

    const totalEl = document.getElementById('expensesMonthTotal');
    if (totalEl) totalEl.textContent = '₹' + Number(data.total || 0).toLocaleString('en-IN');

    const catBox = document.getElementById('expenseCategoryBreakdown');
    if (catBox) {
      const entries = Object.entries(data.byCategory || {});
      catBox.innerHTML = entries
        .map(
          ([cat, amt]) => `
          <span class="tabular-nums">${escapeHtml(cat)} <strong class="text-[#1A1715] font-mono">₹${Number(amt).toLocaleString('en-IN')}</strong></span>`
        )
        .join('<span aria-hidden="true" class="text-[#C8BFB6]">·</span>');
    }

    const container = document.getElementById('expensesList');
    if (!container) return;
    if (expensesCache.length === 0) {
      container.innerHTML = `
        <div class="p-10 text-center space-y-2.5">
          <p class="text-sm font-medium text-[#1A1715]">No expenses logged for ${escapeHtml(month)}</p>
          <button type="button" onclick="openExpenseModal()" class="min-h-[40px] px-4 rounded-xl atelier-btn text-xs font-semibold">+ Log First Expense</button>
        </div>`;
      return;
    }

    container.innerHTML = expensesCache
      .map(
        (ex) => `
        <div class="p-4 flex items-center justify-between gap-3 text-xs hover:bg-[#FAF8F6] transition">
          <div class="min-w-0 flex-1">
            <p class="text-xs text-[#6B645E]">
              <span class="font-medium text-[#9F1239]">${escapeHtml(ex.category)}</span>
              <span aria-hidden="true" class="mx-1 text-[#C8BFB6]">·</span>
              <span class="uppercase">${escapeHtml(ex.payment_method)}</span>
              <span aria-hidden="true" class="mx-1 text-[#C8BFB6]">·</span>
              <span class="font-mono tabular-nums">${escapeHtml(ex.expense_date)}</span>
            </p>
            <h4 class="font-semibold text-[#1A1715] text-sm mt-0.5 truncate">${escapeHtml(ex.title)}</h4>
            ${ex.notes ? `<p class="text-xs text-[#6B645E] truncate mt-0.5">${escapeHtml(ex.notes)}</p>` : ''}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="text-sm font-bold font-mono tabular-nums text-[#9F1239] mr-1.5">₹${Number(ex.amount || 0).toLocaleString('en-IN')}</span>
            <button type="button" onclick="openEditExpenseModal(${ex.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] hover:text-[#1A1715] flex items-center justify-center transition" title="Edit expense" aria-label="Edit expense">
              <i class="fa-solid fa-pen text-xs"></i>
            </button>
            <button type="button" onclick="deleteExpense(${ex.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] hover:text-[#9F1239] flex items-center justify-center transition" title="Delete expense" aria-label="Delete expense">
              <i class="fa-solid fa-trash-can text-xs"></i>
            </button>
          </div>
        </div>`
      )
      .join('');
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load expenses', err);
  }
}

function openExpenseModal() {
  editingExpenseId = null;
  document.getElementById('expenseForm').reset();
  document.getElementById('expDate').value = getLocalTodayStr();
  document.getElementById('expenseModalTitle').textContent = 'Log Parlour Expense';
  document.getElementById('saveExpenseSubmitBtn').textContent = 'Save Expense';
  document.getElementById('expenseModal').classList.remove('hidden');
}

function openEditExpenseModal(id) {
  const ex = expensesCache.find((e) => e.id === id);
  if (!ex) return;
  editingExpenseId = id;
  document.getElementById('expTitle').value = ex.title || '';
  document.getElementById('expCategory').value = ex.category || 'Other';
  document.getElementById('expAmount').value = ex.amount ?? 0;
  document.getElementById('expDate').value = ex.expense_date || getLocalTodayStr();
  document.getElementById('expMethod').value = ex.payment_method || 'cash';
  document.getElementById('expNotes').value = ex.notes || '';
  document.getElementById('expenseModalTitle').textContent = 'Edit Expense';
  document.getElementById('saveExpenseSubmitBtn').textContent = 'Save Changes';
  document.getElementById('expenseModal').classList.remove('hidden');
}

function closeExpenseModal() {
  editingExpenseId = null;
  document.getElementById('expenseModal').classList.add('hidden');
  document.getElementById('expenseForm').reset();
}

async function handleSaveExpense(e) {
  e.preventDefault();
  const payload = {
    title: document.getElementById('expTitle').value.trim(),
    category: document.getElementById('expCategory').value,
    amount: Number(document.getElementById('expAmount').value),
    expense_date: document.getElementById('expDate').value,
    payment_method: document.getElementById('expMethod').value,
    notes: document.getElementById('expNotes').value.trim(),
  };

  try {
    const url = editingExpenseId ? `/api/expenses/${editingExpenseId}` : '/api/expenses';
    const method = editingExpenseId ? 'PATCH' : 'POST';
    const res = await apiFetch(url, { method, body: JSON.stringify(payload) });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast(editingExpenseId ? 'Expense updated!' : 'Expense logged!', 'success');
      closeExpenseModal();
      loadExpenses();
      loadDashboard();
    } else {
      showToast(data.error || 'Failed to save expense', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error saving expense', 'error');
  }
}

async function deleteExpense(id) {
  const confirmed = await showConfirm('Delete Expense', 'Remove this expense entry permanently?');
  if (!confirmed) return;
  try {
    const res = await apiFetch('/api/expenses/' + id, { method: 'DELETE' });
    if (res.ok) {
      showToast('Expense removed.', 'info');
      loadExpenses();
      loadDashboard();
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Failed to delete expense', 'error');
  }
}

async function loadStaff() {
  try {
    const month = document.getElementById('staffMonthPicker')?.value || getLocalMonthStr();
    const res = await apiFetch('/api/staff?month=' + encodeURIComponent(month));
    const data = await res.json();
    availableStaff = data.items || [];
    populateStaffDropdown();
    renderStaffList(availableStaff);
  } catch (err) {
    if (err.message !== 'Unauthorized') console.error('Failed to load staff', err);
  }
}

function populateStaffDropdown() {
  const sel = document.getElementById('bStaffId');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML =
    '<option value="">Unassigned / Owner</option>' +
    availableStaff
      .map((st) => `<option value="${st.id}">${escapeHtml(st.name)} (${escapeHtml(st.role || 'Staff')})</option>`)
      .join('');
  if (prev) sel.value = prev;
}

function renderStaffList(list) {
  const container = document.getElementById('staffList');
  if (!container) return;

  if (!list || list.length === 0) {
    container.innerHTML = `
      <div class="col-span-full surface-card p-10 rounded-2xl text-center space-y-2.5">
        <p class="text-sm font-semibold text-[#1A1715]">No staff members added yet</p>
        <p class="text-xs text-[#6B645E]">Add beauticians or stylists to assign bookings and auto-calculate monthly commissions.</p>
        <button type="button" onclick="openStaffModal()" class="min-h-[40px] px-4 rounded-xl atelier-btn text-xs font-semibold">+ Add Staff Member</button>
      </div>`;
    return;
  }

  container.innerHTML = list
    .map(
      (st) => `
      <div class="surface-card p-5 rounded-2xl space-y-3.5 text-xs">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs text-[#6B645E]">${escapeHtml(st.role || 'Beautician')}${st.phone ? ` · <span class="font-mono">${escapeHtml(st.phone)}</span>` : ''}</p>
            <h4 class="font-semibold text-[#1A1715] text-base mt-0.5 truncate">${escapeHtml(st.name)}</h4>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" onclick="openEditStaffModal(${st.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] hover:text-[#1A1715] flex items-center justify-center transition" title="Edit staff" aria-label="Edit staff">
              <i class="fa-solid fa-pen text-xs"></i>
            </button>
            <button type="button" onclick="deleteStaff(${st.id})" class="min-h-[38px] min-w-[38px] rounded-xl bg-[#FAF8F6] border border-[#E8E2DC] text-[#6B645E] hover:text-[#9F1239] flex items-center justify-center transition" title="Remove staff" aria-label="Remove staff">
              <i class="fa-solid fa-trash-can text-xs"></i>
            </button>
          </div>
        </div>
        <div class="grid grid-cols-3 gap-2.5 pt-3 border-t border-[#EFEAE4] tabular-nums">
          <div>
            <p class="text-[11px] text-[#6B645E]">Orders</p>
            <p class="text-base font-bold font-mono text-[#1A1715] mt-0.5">${st.orders_count || 0}</p>
          </div>
          <div>
            <p class="text-[11px] text-[#6B645E]">Comm (${st.commission_rate || 0}%)</p>
            <p class="text-base font-bold font-mono text-[#9F1239] mt-0.5">₹${Number(st.commission_earned || 0).toLocaleString('en-IN')}</p>
          </div>
          <div>
            <p class="text-[11px] text-[#6B645E]">Total Payout</p>
            <p class="text-base font-bold font-mono text-emerald-700 mt-0.5">₹${Number(st.total_payout || 0).toLocaleString('en-IN')}</p>
          </div>
        </div>
        <p class="text-xs text-[#6B645E] flex items-center justify-between pt-2 border-t border-[#EFEAE4] tabular-nums">
          <span>Sales <strong class="text-[#1A1715] font-mono">₹${Number(st.revenue_generated || 0).toLocaleString('en-IN')}</strong></span>
          <span>Base Salary <strong class="text-[#1A1715] font-mono">₹${Number(st.base_salary || 0).toLocaleString('en-IN')}</strong></span>
        </p>
      </div>`
    )
    .join('');
}

function openStaffModal() {
  editingStaffId = null;
  document.getElementById('staffForm').reset();
  document.getElementById('stCommission').value = 10;
  document.getElementById('stBaseSalary').value = 0;
  document.getElementById('staffModalTitle').textContent = 'Add Staff Member';
  document.getElementById('saveStaffSubmitBtn').textContent = 'Save Staff';
  document.getElementById('staffModal').classList.remove('hidden');
}

function openEditStaffModal(id) {
  const st = availableStaff.find((s) => s.id === id);
  if (!st) return;
  editingStaffId = id;
  document.getElementById('stName').value = st.name || '';
  document.getElementById('stRole').value = st.role || 'Beautician';
  document.getElementById('stPhone').value = st.phone || '';
  document.getElementById('stCommission').value = st.commission_rate ?? 0;
  document.getElementById('stBaseSalary').value = st.base_salary ?? 0;
  document.getElementById('staffModalTitle').textContent = 'Edit Staff Member';
  document.getElementById('saveStaffSubmitBtn').textContent = 'Save Changes';
  document.getElementById('staffModal').classList.remove('hidden');
}

function closeStaffModal() {
  editingStaffId = null;
  document.getElementById('staffModal').classList.add('hidden');
  document.getElementById('staffForm').reset();
}

async function handleSaveStaff(e) {
  e.preventDefault();
  const payload = {
    name: document.getElementById('stName').value.trim(),
    role: document.getElementById('stRole').value,
    phone: document.getElementById('stPhone').value.trim(),
    commission_rate: Number(document.getElementById('stCommission').value) || 0,
    base_salary: Number(document.getElementById('stBaseSalary').value) || 0,
  };
  if (!payload.name) {
    showToast('Please enter staff member name.', 'error');
    return;
  }

  try {
    const url = editingStaffId ? `/api/staff/${editingStaffId}` : '/api/staff';
    const method = editingStaffId ? 'PATCH' : 'POST';
    const res = await apiFetch(url, { method, body: JSON.stringify(payload) });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast(editingStaffId ? 'Staff member updated!' : 'Staff member added!', 'success');
      closeStaffModal();
      loadStaff();
    } else {
      showToast(data.error || 'Failed to save staff member', 'error');
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Network error saving staff', 'error');
  }
}

async function deleteStaff(id) {
  const confirmed = await showConfirm('Remove Staff Member', 'Remove this person from active staff? Past booking history will remain intact.');
  if (!confirmed) return;
  try {
    const res = await apiFetch('/api/staff/' + id, { method: 'DELETE' });
    if (res.ok) {
      showToast('Staff member removed.', 'info');
      loadStaff();
    }
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast('Failed to remove staff', 'error');
  }
}
