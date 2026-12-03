const STORAGE_KEY = 'blackteam_github_v1_data';
const SB_CONFIG_KEY = 'blackteam_supabase_cfg';
const EMBEDDED_SB_URL = 'https://gmyltkwhcxxdhhlcbwyj.supabase.co';
const EMBEDDED_SB_KEY = 'sb_publishable_re-BQaavx19SbqaiwrnM8w_Jn8GFwDx';

const ROLES = [
  '控場',
  '導播',
  '實習導播',
  '實習動態',
  'CAM1',
  'CAM2',
  'CAM3',
  'CAM4',
  'CAM5(滑軌)',
  '靜態攝影',
  '實習靜態',
  'PPR'
];

const SERVICE_ROLES = {
  sat_night: ROLES,
  sun_am: ROLES,
  sun_pm: ['控場', '導播', 'CAM2', '靜態攝影', 'PPR']
};

function getRolesForService(serviceId) {
  return SERVICE_ROLES[serviceId] || ROLES;
}

const SERVICES = [
  { id: 'sat_night', name: '週六晚堂', badgeClass: 'bg-purple-950/90 text-purple-300 border-purple-700/60' },
  { id: 'sun_am', name: '週日上午堂', badgeClass: 'bg-amber-950/90 text-amber-300 border-amber-700/60' },
  { id: 'sun_pm', name: '週日下午堂', badgeClass: 'bg-sky-950/90 text-sky-300 border-sky-700/60' }
];

// Keys that must never be kept in, or written back to, the shared state (legacy admin password)
const FORBIDDEN_STATE_KEYS = ['admin' + 'Password'];

const DEFAULT_STATE = {
  rules: '1. 聚會前 40 分鐘準時抵達導播室／舞台就位試機與對講機測試。\n2. 若臨時無法服事，請提前自行尋找同崗位同工調班，並於群組告知組長與控場。\n3. 請於每月截止日前完成次月無法服事日期登記（劃休）。\n4. 服事期間請穿著深色／黑色系服裝，保持專業團隊形象。',
  serviceLeaders: {
    sat_night: '團隊Cover：守仁 / 組長：洛克 / 副手：羽宸',
    sun_am: '團隊Cover：守仁 / 組長：依寧 / 副手：藝菲、丸子',
    sun_pm: ''
  },
  serviceTimes: {
    sat_night: { start: '19:00', end: '21:00' },
    sun_am: { start: '10:00', end: '12:00' },
    sun_pm: { start: '14:00', end: '16:00' }
  },
  deadlineRules: {
    sat_night: { enabled: true, monthOffset: -1, day: 30, hour: 23, minute: 59 },
    sun_am: { enabled: true, monthOffset: -1, day: 30, hour: 23, minute: 59 },
    sun_pm: { enabled: true, monthOffset: -1, day: 30, hour: 23, minute: 59 }
  },
  volunteers: [], // Cleared initially as requested
  blackouts: {},  // { "YYYY-MM": { "sat_night_YYYY-MM-DD": ["volId1"] } }
  schedules: {},  // { "YYYY-MM": { "sat_night_YYYY-MM-DD": { "控場": { volId: "...", isSupport: false } } } }
  speakers: {},   // { "sat_night_YYYY-MM-DD": "講員姓名" }
  songs: {},      // { "sat_night_YYYY-MM-DD": [{ title: "歌名", url: "https://..." }] }
  specialEvents: {} // { "YYYY-MM": [ { id, title, date, timeNote, leader, slots: [{ role, volId, isSupport }] } ] }
};

let state = loadState();
const now = new Date();
let currentYear = now.getFullYear();
let currentMonth = now.getMonth() + 1; // 1-12
let isAdmin = false;
let activeTab = 'schedule';
let serviceFilter = 'all';
let screenshotScope = 'all';
let currentSongEditKey = '';
let supabaseClient = null;
let adminSession = null;
let pendingRequests = [];

function normalizeState(parsed) {
  const src = (parsed && typeof parsed === 'object') ? { ...parsed } : {};
  FORBIDDEN_STATE_KEYS.forEach(k => { delete src[k]; });
  return {
    ...JSON.parse(JSON.stringify(DEFAULT_STATE)),
    ...src,
    serviceLeaders: { ...DEFAULT_STATE.serviceLeaders, ...(src.serviceLeaders || {}) },
    serviceTimes: { ...DEFAULT_STATE.serviceTimes, ...(src.serviceTimes || {}) },
    deadlineRules: { ...DEFAULT_STATE.deadlineRules, ...(src.deadlineRules || {}) },
    specialEvents: { ...(src.specialEvents || {}) }
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return JSON.parse(JSON.stringify(DEFAULT_STATE));
    const s = normalizeState(JSON.parse(raw));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    return s;
  } catch (e) {
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }
}

// Only an authenticated admin pushes the shared state to the cloud.
function saveState(syncToCloud = true) {
  FORBIDDEN_STATE_KEYS.forEach(k => { delete state[k]; });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (syncToCloud && supabaseClient && isAdmin) {
    pushStateToSupabase();
  }
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => t.classList.add('hidden'), 2400);
}

function getMonthKey(y = currentYear, m = currentMonth) {
  return `${y}-${String(m).padStart(2, '0')}`;
}

function getWeekendSlotKeys(serviceId, isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const sat = new Date(y, m - 1, d);
  const sun = new Date(y, m - 1, d);
  if (serviceId === 'sat_night') {
    sun.setDate(sun.getDate() + 1);
  } else {
    sat.setDate(sat.getDate() - 1);
  }
  const satIso = `${sat.getFullYear()}-${String(sat.getMonth() + 1).padStart(2, '0')}-${String(sat.getDate()).padStart(2, '0')}`;
  const sunIso = `${sun.getFullYear()}-${String(sun.getMonth() + 1).padStart(2, '0')}-${String(sun.getDate()).padStart(2, '0')}`;
  return {
    satKey: `sat_night_${satIso}`,
    sunAmKey: `sun_am_${sunIso}`,
    sunPmKey: `sun_pm_${sunIso}`,
    allKeys: [`sat_night_${satIso}`, `sun_am_${sunIso}`, `sun_pm_${sunIso}`],
    weekendKey: `weekend_${sunIso}`
  };
}

function getWeekendSongKey(serviceId, isoDate) {
  return getWeekendSlotKeys(serviceId, isoDate).weekendKey;
}

function getWeekendLabel(serviceId, isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const sat = new Date(y, m - 1, d);
  const sun = new Date(y, m - 1, d);
  if (serviceId === 'sat_night') {
    sun.setDate(sun.getDate() + 1);
  } else {
    sat.setDate(sat.getDate() - 1);
  }
  return `${sat.getMonth() + 1}/${sat.getDate()}(六)～${sun.getMonth() + 1}/${sun.getDate()}(日) 三場共用`;
}

function getServiceDatesForMonth(serviceId, year, month) {
  const targetDay = serviceId === 'sat_night' ? 6 : 0; // 6=Sat, 0=Sun
  const dates = [];
  const daysInMonth = new Date(year, month, 0).getDate();
  for (let d = 1; d <= daysInMonth; d++) {
    const dt = new Date(year, month - 1, d);
    if (dt.getDay() === targetDay) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      dates.push({
        iso,
        label: `${month}/${d}`,
        dayName: targetDay === 6 ? '六' : '日'
      });
    }
  }
  return dates;
}

function getDeadlineInfo(serviceId, year, month) {
  const rule = state.deadlineRules[serviceId];
  if (!rule || !rule.enabled) {
    return { locked: false, label: '未設定截止限制', countdownText: '開放登記中', isUrgent: false };
  }
  // Deadline is always set in the preceding month (e.g., 11/30 deadline is for December blackout registration)
  const prevMonthDate = new Date(year, (month - 1) - 1, 1);
  const dYear = prevMonthDate.getFullYear();
  const dMonth = prevMonthDate.getMonth() + 1;
  const maxDay = new Date(dYear, dMonth, 0).getDate();
  const clampedDay = Math.min(Number(rule.day), maxDay);
  const deadlineDt = new Date(dYear, dMonth - 1, clampedDay, Number(rule.hour), Number(rule.minute), 59);

  const label = `${dMonth}/${clampedDay} ${String(rule.hour).padStart(2, '0')}:${String(rule.minute).padStart(2, '0')}（針對 ${month}月劃休）`;

  const diffMs = deadlineDt.getTime() - Date.now();
  if (diffMs <= 0) {
    return { locked: true, label, countdownText: '已截止鎖定', isUrgent: true };
  }
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  if (diffHours < 24) {
    return { locked: false, label, countdownText: `今日關閉登記 (剩 ${Math.max(1, diffHours)} 小時)`, isUrgent: true };
  }
  return { locked: false, label, countdownText: `倒數 ${diffDays} 天關閉登記`, isUrgent: true };
}

// Navigation & Tabs
function switchTab(tab) {
  activeTab = tab;
  ['schedule', 'blackout', 'my_schedule', 'manage'].forEach(t => {
    document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== tab);
    const navBtn = document.getElementById(`nav-${t}`);
    if (navBtn) {
      navBtn.classList.toggle('text-amber-400', t === tab);
      navBtn.classList.toggle('font-bold', t === tab);
      navBtn.classList.toggle('text-zinc-400', t !== tab);
    }
  });
  renderAll();
  if (tab === 'manage' && isAdmin) loadPendingRequests();
}

function changeMonth(delta) {
  currentMonth += delta;
  if (currentMonth > 12) {
    currentMonth = 1;
    currentYear++;
  } else if (currentMonth < 1) {
    currentMonth = 12;
    currentYear--;
  }
  renderAll();
}

function resetToTodayMonth() {
  const d = new Date();
  currentYear = d.getFullYear();
  currentMonth = d.getMonth() + 1;
  renderAll();
}

// One-Click Schedule Image Export (Admin Only)
// Renders image and opens preview modal so mobile users can save directly to Photo Album (never Files)
window._lastExportedDataUrl = '';
window._lastExportedFilename = 'BLACK_TEAM_服事表.png';

function closeImagePreviewModal() {
  document.getElementById('imagePreviewModal').classList.add('hidden');
}

async function shareExportedImageToAlbum() {
  const dataUrl = window._lastExportedDataUrl;
  const filename = window._lastExportedFilename || 'BLACK_TEAM_服事表.png';
  if (!dataUrl) return;

  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const file = new File([blob], filename, { type: 'image/png' });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: filename.replace('.png', '')
      });
      showToast('已開啟系統選單，可選「儲存影像」存入相簿！');
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  showToast('請直接「長按上方圖片」→ 點選「加入照片 / 儲存圖片」存入相簿！');
}

function downloadExportedImageFallback() {
  const dataUrl = window._lastExportedDataUrl;
  const filename = window._lastExportedFilename || 'BLACK_TEAM_服事表.png';
  if (!dataUrl) return;
  const link = document.createElement('a');
  link.download = filename;
  link.href = dataUrl;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showToast('已下載圖片檔');
}

async function exportScheduleImage(scopeMode) {
  if (typeof html2canvas === 'undefined') {
    showToast('截圖元件載入中，請稍候再試');
    return;
  }
  const isPrintLight = scopeMode === 'all';
  showToast(isPrintLight ? '正在產生列印版（白底）三場總表...' : '正在產生手機版黑底截圖...');

  const targetFilter = scopeMode === 'all' ? 'all' : serviceFilter;
  const targetServices = SERVICES.filter(s => targetFilter === 'all' || targetFilter === s.id);
  const mKey = getMonthKey();
  const monthSched = state.schedules[mKey] || {};

  // Theme palette: Print Light (White + Black + Amber/Yellow) vs Studio Dark
  const theme = isPrintLight ? {
    pageBg: '#FFFFFF',
    cardBg: '#FFFFFF',
    headerBg: '#FEF3C7',
    subHeaderBg: '#F4F4F5',
    roleColBg: '#FAFAFA',
    border: '#D4D4D8',
    titleMain: '#111827',
    titleAccent: '#D97706',
    subText: '#374151',
    mutedText: '#6B7280',
    serviceBadgeBg: '#FACC15',
    serviceBadgeText: '#111827',
    speakerBg: '#FFFBEB',
    speakerText: '#B45309',
    cellText: '#111827',
    emptyText: '#9CA3AF',
    supportBg: '#FEE2E2',
    supportText: '#991B1B'
  } : {
    pageBg: '#09090B',
    cardBg: '#121215',
    headerBg: '#18181B',
    subHeaderBg: '#18181B',
    roleColBg: '#141417',
    border: '#27272A',
    titleMain: '#FFFFFF',
    titleAccent: '#F59E0B',
    subText: '#A1A1AA',
    mutedText: '#71717A',
    serviceBadgeBg: 'transparent',
    serviceBadgeText: '#F59E0B',
    speakerBg: '#0F0F12',
    speakerText: '#FBBF24',
    cellText: '#F4F4F5',
    emptyText: '#52525B',
    supportBg: '#2A0D12',
    supportText: '#FECACA'
  };

  // Place inside viewport behind page content so iOS Safari / mobile WebView paints reliably
  const wrapper = document.createElement('div');
  wrapper.style.position = 'absolute';
  wrapper.style.left = '0';
  wrapper.style.top = `${window.scrollY}px`;
  wrapper.style.zIndex = '-1';
  wrapper.style.pointerEvents = 'none';
  wrapper.style.width = '820px';
  wrapper.style.backgroundColor = theme.pageBg;
  wrapper.style.color = theme.cellText;
  wrapper.style.padding = '20px';
  wrapper.style.fontFamily = "'Inter', 'Noto Sans TC', sans-serif";

  const titleScope = targetFilter === 'all'
    ? '三場完整服事總表（列印版）'
    : (SERVICES.find(s => s.id === targetFilter)?.name || '服事表');

  let innerHtml = `
    <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid ${isPrintLight ? '#F59E0B' : '#27272A'};padding-bottom:10px;margin-bottom:14px;">
      <div>
        <div style="font-size:20px;font-weight:900;letter-spacing:1.5px;color:${theme.titleMain};">
          BLACK TEAM <span style="color:${theme.titleAccent};">${currentYear}年 ${currentMonth}月</span>
        </div>
        <div style="font-size:12px;color:${theme.subText};font-weight:600;margin-top:2px;">影視團隊服事表 · ${titleScope}</div>
      </div>
      <div style="font-size:11px;color:${theme.mutedText};font-weight:700;">BLACK TEAM PRODUCTION</div>
    </div>
  `;

  targetServices.forEach(srv => {
    const dates = getServiceDatesForMonth(srv.id, currentYear, currentMonth);
    const leaderText = state.serviceLeaders[srv.id] || '';
    const thCols = dates.map(d => `
      <th style="padding:7px 6px;text-align:center;border:1px solid ${theme.border};background:${theme.subHeaderBg};color:${theme.titleMain};font-size:13px;font-weight:800;">
        ${d.label} <span style="font-size:10px;color:${theme.mutedText};font-weight:600;">(週${d.dayName})</span>
      </th>
    `).join('');

    const spkCols = dates.map(d => {
      const spk = state.speakers[`${srv.id}_${d.iso}`] || '-';
      return `<td style="padding:5px 6px;text-align:center;border:1px solid ${theme.border};background:${theme.speakerBg};color:${theme.speakerText};font-size:12px;font-weight:800;">${escapeHtml(spk)}</td>`;
    }).join('');

    const bodyRows = getRolesForService(srv.id).map(role => {
      const tds = dates.map(d => {
        const entry = (monthSched[`${srv.id}_${d.iso}`] || {})[role];
        const vol = entry ? state.volunteers.find(v => v.id === entry.volId) : null;
        if (!vol) {
          return `<td style="padding:5px 6px;text-align:center;border:1px solid ${theme.border};color:${theme.emptyText};font-size:12px;">-</td>`;
        }
        if (entry.isSupport) {
          return `<td style="padding:5px 6px;text-align:center;border:1px solid ${theme.border};background:${theme.supportBg};color:${theme.supportText};font-size:12px;font-weight:800;">${escapeHtml(vol.name)}(支)</td>`;
        }
        return `<td style="padding:5px 6px;text-align:center;border:1px solid ${theme.border};color:${theme.cellText};font-size:12px;font-weight:700;">${escapeHtml(vol.name)}</td>`;
      }).join('');
      return `
        <tr>
          <td style="padding:5px 8px;border:1px solid ${theme.border};background:${theme.roleColBg};color:${theme.titleMain};font-size:12px;font-weight:800;white-space:nowrap;">${escapeHtml(role)}</td>
          ${tds}
        </tr>
      `;
    }).join('');

    const srvBadgeHtml = isPrintLight
      ? `<span style="display:inline-block;padding:2px 8px;border-radius:5px;background:${theme.serviceBadgeBg};color:${theme.serviceBadgeText};font-size:13px;font-weight:900;">${escapeHtml(srv.name)}</span>`
      : `<span style="font-size:13px;font-weight:800;color:${theme.serviceBadgeText};">${escapeHtml(srv.name)}</span>`;

    innerHtml += `
      <div style="margin-bottom:14px;border:1px solid ${theme.border};border-radius:8px;overflow:hidden;background:${theme.cardBg};">
        <div style="padding:7px 12px;background:${theme.headerBg};border-bottom:1px solid ${theme.border};display:flex;justify-content:space-between;align-items:center;">
          <div>
            ${srvBadgeHtml}
            ${leaderText ? `<span style="margin-left:10px;font-size:11px;font-weight:700;color:${theme.titleMain};">${escapeHtml(leaderText)}</span>` : ''}
          </div>
          <span style="font-size:10px;font-weight:700;color:${theme.mutedText};">共 ${dates.length} 週</span>
        </div>
        <table style="width:100%;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="padding:7px 8px;text-align:left;border:1px solid ${theme.border};background:${theme.subHeaderBg};color:${theme.subText};font-size:11px;font-weight:800;width:96px;">崗位 / 日期</th>
              ${thCols}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style="padding:5px 8px;border:1px solid ${theme.border};background:${theme.speakerBg};color:${theme.speakerText};font-size:11px;font-weight:800;">當天講員</td>
              ${spkCols}
            </tr>
            ${bodyRows}
          </tbody>
        </table>
      </div>
    `;
  });

  wrapper.innerHTML = innerHtml;
  document.body.appendChild(wrapper);

  // Give browser a frame to lay out the offscreen DOM before capturing
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 60)));

  try {
    const canvas = await html2canvas(wrapper, {
      backgroundColor: theme.pageBg,
      scale: 2,
      useCORS: true,
      scrollX: 0,
      scrollY: -window.scrollY
    });
    const dataUrl = canvas.toDataURL('image/png');
    const fileScope = targetFilter === 'all' ? '三場總表(列印版)' : titleScope;
    const filename = `BLACK_TEAM_${currentYear}年${currentMonth}月_${fileScope}.png`;

    window._lastExportedDataUrl = dataUrl;
    window._lastExportedFilename = filename;

    document.getElementById('imagePreviewTitle').textContent = `${currentYear}年${currentMonth}月 · ${fileScope}`;
    document.getElementById('exportedPreviewImg').src = dataUrl;
    document.getElementById('imagePreviewModal').classList.remove('hidden');
  } catch (err) {
    console.error(err);
    showToast('截圖產生失敗，請稍後再試');
  } finally {
    if (wrapper.parentNode) {
      document.body.removeChild(wrapper);
    }
  }
}

function getMonthSpecialEvents(y = currentYear, m = currentMonth) {
  const mk = getMonthKey(y, m);
  return (state.specialEvents && state.specialEvents[mk]) || [];
}

function renderServiceFilterBar() {
  const bar = document.getElementById('serviceFilterBar');
  if (!bar) return;
  const specials = getMonthSpecialEvents();
  const hasSpecials = specials.length > 0;

  // If user was on 'special' tab in a month that has no special events, fall back to 'all'
  if (serviceFilter === 'special' && !hasSpecials) {
    serviceFilter = 'all';
  }

  const tabs = [
    { id: 'all', label: '全部三場' },
    { id: 'sat_night', label: '週六晚堂' },
    { id: 'sun_am', label: '週日上午堂' },
    { id: 'sun_pm', label: '週日下午堂' }
  ];
  if (hasSpecials) {
    tabs.push({ id: 'special', label: `特別聚會 (${specials.length})` });
  }

  bar.innerHTML = tabs.map(t => {
    const active = serviceFilter === t.id;
    const cls = t.id === 'special'
      ? (active
          ? 'px-3 py-1.5 rounded-lg text-xs font-extrabold bg-emerald-400 text-black whitespace-nowrap shadow'
          : 'px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-950/90 text-emerald-300 border border-emerald-700/80 whitespace-nowrap')
      : (active
          ? 'px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-500 text-black whitespace-nowrap'
          : 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-900 text-zinc-300 border border-zinc-800 whitespace-nowrap');
    return `<button data-action="setServiceFilter" data-args="${actionArgs(t.id)}" id="flt-${escapeAttr(t.id)}" class="${cls}">${escapeHtml(t.label)}</button>`;
  }).join('') + (isAdmin
    ? `<button data-action="openSpecialEventModal" class="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-zinc-900 hover:bg-zinc-800 text-emerald-300 border border-emerald-700/60 whitespace-nowrap">+ 新增特別聚會</button>`
    : '');
}

function setServiceFilter(flt) {
  serviceFilter = flt;
  renderServiceFilterBar();
  renderScheduleTables();
}

// Admin Auth (Supabase Auth + public.blackteam_admins via is_blackteam_admin())
async function openAdminModal() {
  if (isAdmin || adminSession) {
    await signOutAdmin();
    return;
  }
  if (!supabaseClient) {
    showToast('尚未連線雲端資料庫，暫時無法登入');
    return;
  }
  document.getElementById('adminSecretInput').value = '';
  showAdminLoginError('');
  document.getElementById('adminModal').classList.remove('hidden');
  setTimeout(() => document.getElementById('adminEmailInput').focus(), 50);
}

function closeAdminModal() {
  document.getElementById('adminModal').classList.add('hidden');
  document.getElementById('adminSecretInput').value = '';
}

function showAdminLoginError(msg) {
  const el = document.getElementById('adminLoginError');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
}

async function submitAdminLogin() {
  if (!supabaseClient) {
    showAdminLoginError('尚未連線雲端資料庫，暫時無法登入。');
    return;
  }
  const email = document.getElementById('adminEmailInput').value.trim();
  const secret = document.getElementById('adminSecretInput').value;
  if (!email || !secret) {
    showAdminLoginError('請輸入 Email 與密碼。');
    return;
  }
  const btn = document.getElementById('adminLoginSubmitBtn');
  btn.disabled = true;
  try {
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password: secret });
    if (error || !data || !data.session) {
      showAdminLoginError('登入失敗，請確認 Email 與密碼。');
      return;
    }
    const ok = await refreshAdminStatus(data.session);
    if (!ok) {
      await supabaseClient.auth.signOut();
      showAdminLoginError('此帳號沒有管理者權限，請聯繫系統負責人。');
      return;
    }
    closeAdminModal();
    showToast('管理者登入成功');
  } catch (e) {
    showAdminLoginError('登入時發生錯誤，請稍後再試。');
  } finally {
    btn.disabled = false;
    document.getElementById('adminSecretInput').value = '';
  }
}

async function signOutAdmin() {
  try {
    if (supabaseClient) await supabaseClient.auth.signOut();
  } catch (e) {}
  setAdminState(null, false);
  showToast('已登出管理者模式');
}

async function checkIsAdmin(session) {
  if (!supabaseClient || !session) return false;
  try {
    const { data, error } = await supabaseClient.rpc('is_blackteam_admin');
    return !error && data === true;
  } catch (e) {
    return false;
  }
}

async function refreshAdminStatus(session) {
  const ok = await checkIsAdmin(session);
  setAdminState(session || null, ok);
  return ok;
}

function setAdminState(session, ok) {
  const wasAdmin = isAdmin;
  adminSession = session;
  isAdmin = !!(session && ok);
  if (!isAdmin) {
    pendingRequests = [];
    renderPendingRequests();
  }
  updateAdminUI();
  if (wasAdmin !== isAdmin) renderAll();
  if (isAdmin) loadPendingRequests();
}

function updateAdminUI() {
  const btn = document.getElementById('adminLoginBtn');
  const txt = document.getElementById('adminBtnText');
  if (isAdmin) {
    btn.className = 'px-2.5 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/60 text-xs font-bold text-amber-300 flex items-center gap-1 transition';
    txt.textContent = '管理者已登入 (登出)';
  } else {
    btn.className = 'px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 text-xs font-semibold text-zinc-300 flex items-center gap-1 transition';
    txt.textContent = '管理者登入';
  }
  document.getElementById('adminScheduleActions').classList.toggle('hidden', !isAdmin);
  document.getElementById('editRulesBtn').classList.toggle('hidden', !isAdmin);
  document.getElementById('manageLockedNotice').classList.toggle('hidden', isAdmin);
  document.getElementById('manageAdminContent').classList.toggle('hidden', !isAdmin);
}

// Rules Editing
function toggleRulesCollapse() {
  const body = document.getElementById('rulesBody');
  const chev = document.getElementById('rulesChevron');
  body.classList.toggle('hidden');
  chev.classList.toggle('-rotate-90', body.classList.contains('hidden'));
}

function toggleEditRules() {
  document.getElementById('rulesBody').classList.remove('hidden');
  document.getElementById('rulesDisplay').classList.add('hidden');
  document.getElementById('rulesEditor').classList.remove('hidden');
  document.getElementById('rulesTextarea').value = state.rules;
}

function cancelEditRules() {
  document.getElementById('rulesDisplay').classList.remove('hidden');
  document.getElementById('rulesEditor').classList.add('hidden');
}

function saveRules() {
  state.rules = document.getElementById('rulesTextarea').value;
  saveState();
  cancelEditRules();
  renderRules();
  showToast('團隊規則已更新');
}

function renderRules() {
  document.getElementById('rulesDisplay').textContent = state.rules;
}

// Render Main Schedule Tables
function renderScheduleTables() {
  const container = document.getElementById('servicesContainer');
  const mKey = getMonthKey();
  const monthSched = state.schedules[mKey] || {};
  const monthBlackout = state.blackouts[mKey] || {};
  const activeSupportVolId = document.getElementById('supportVolunteerSelect').value;
  const isScMode = document.body.classList.contains('screenshot-mode');
  const myPendingSupport = (!isAdmin && !isScMode && activeSupportVolId)
    ? getLocalPending().filter(r => r.volunteer_id === activeSupportVolId && (r.request_type === 'support' || r.request_type === 'special_support'))
    : [];
  const pendingFor = (type, key) => myPendingSupport.find(r => r.request_type === type && r.slot_key === key) || null;

  const monthSpecials = getMonthSpecialEvents();
  const showSpecials = !isScMode && (serviceFilter === 'special' || (serviceFilter === 'all' && monthSpecials.length > 0));

  const visibleServices = serviceFilter === 'special'
    ? []
    : SERVICES.filter(s => {
        if (isScMode) return screenshotScope === 'all' || screenshotScope === s.id;
        return serviceFilter === 'all' || serviceFilter === s.id;
      });

  const specialHtml = showSpecials ? renderSpecialEventsSection(monthSpecials, activeSupportVolId, pendingFor) : '';

  container.innerHTML = specialHtml + visibleServices.map(srv => {
    const dates = getServiceDatesForMonth(srv.id, currentYear, currentMonth);
    const leaderText = state.serviceLeaders[srv.id] || '';

    // Header columns
    const dateHeaders = dates.map(d => `
      <th class="px-1.5 py-2 text-center border-l border-zinc-800/90 min-w-[78px] sm:min-w-[96px] bg-zinc-900/90">
        <div class="text-xs sm:text-sm font-black text-white">${d.label}</div>
        <div class="text-[10px] text-zinc-400">週${d.dayName}</div>
      </th>
    `).join('');

    // Speaker row
    const speakerCells = dates.map(d => {
      const slotKey = `${srv.id}_${d.iso}`;
      const spk = state.speakers[slotKey] || '';
      if (isAdmin && !isScMode) {
        return `
          <td class="px-1 py-1.5 border-l border-zinc-800/80 bg-zinc-950/60">
            <div class="flex items-center gap-0.5">
              <input type="text" value="${escapeAttr(spk)}" placeholder="講員"
                data-change="updateSpeaker" data-args="${actionArgs(slotKey)}"
                class="w-full px-1 py-1 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-center text-amber-300 font-semibold focus:outline-none focus:border-amber-500" />
              <button type="button" data-action="syncSpeakerToWeekend" data-args="${actionArgs(slotKey)}" title="將此講員同步至本週三場"
                class="px-1 py-1 rounded bg-zinc-900 hover:bg-amber-500/20 border border-zinc-800 text-[9px] text-zinc-400 hover:text-amber-300 shrink-0">
                同步
              </button>
            </div>
          </td>
        `;
      }
      return `
        <td class="px-1 py-1.5 text-center border-l border-zinc-800/80 bg-zinc-950/60 text-[11px] font-semibold text-amber-300/90">
          ${spk ? escapeHtml(spk) : '<span class="text-zinc-600">-</span>'}
        </td>
      `;
    }).join('');

    // Role rows (Service-specific roles)
    const srvRoles = getRolesForService(srv.id);
    const roleRows = srvRoles.map(role => {
      const cells = dates.map(d => {
        const slotKey = `${srv.id}_${d.iso}`;
        const dayAssign = monthSched[slotKey] || {};
        const entry = dayAssign[role]; // { volId, isSupport } or undefined
        const assignedVol = entry ? state.volunteers.find(v => v.id === entry.volId) : null;

        // Admin edit mode: filtered dropdown showing ONLY volunteers available for this service & not blacked out
        if (isAdmin && !isScMode) {
          const blackedIds = monthBlackout[slotKey] || [];
          const eligibleVols = state.volunteers.filter(v =>
            v.services.includes(srv.id) &&
            !blackedIds.includes(v.id) &&
            (!v.roles || v.roles.length === 0 || v.roles.includes(role))
          );

          const optionsHtml = eligibleVols.map(v => {
            // Check if already assigned to another role in same service/date
            const otherRoles = Object.entries(dayAssign)
              .filter(([r, e]) => r !== role && e && e.volId === v.id)
              .map(([r]) => r);
            // Count total assignments this month
            let monthCount = 0;
            Object.values(monthSched).forEach(sObj => {
              Object.values(sObj).forEach(e => {
                if (e && e.volId === v.id) monthCount++;
              });
            });
            const tag = otherRoles.length > 0 ? ` [同場:${otherRoles.join(',')}]` : ` (${monthCount}場)`;
            const selected = entry && entry.volId === v.id ? 'selected' : '';
            return `<option value="${escapeAttr(v.id)}" ${selected}>${escapeHtml(v.name)}${escapeHtml(tag)}</option>`;
          }).join('');

          // If currently assigned vol is no longer in eligible list, still show them so value isn't lost
          let extraOption = '';
          if (assignedVol && !eligibleVols.some(v => v.id === assignedVol.id)) {
            extraOption = `<option value="${escapeAttr(assignedVol.id)}" selected>${escapeHtml(assignedVol.name)} (已劃休/不符)</option>`;
          }

          const selectBorder = entry && entry.isSupport
            ? 'border-red-700 bg-red-950/70 text-red-200 font-bold'
            : (assignedVol ? 'border-zinc-700 bg-zinc-900 text-white font-semibold' : 'border-zinc-800/80 bg-zinc-950 text-zinc-500');

          return `
            <td class="px-1 py-1 border-l border-zinc-800/80">
              <select data-change="assignSlot" data-args="${actionArgs(slotKey, role)}"
                class="w-full px-1 py-1 rounded border text-[11px] text-center focus:outline-none focus:border-amber-500 ${selectBorder}">
                <option value="">-- 空缺 --</option>
                ${extraOption}
                ${optionsHtml}
              </select>
            </td>
          `;
        }

        // Public / Volunteer View Mode
        if (assignedVol) {
          if (entry.isSupport) {
            const canUnclaim = !isScMode && activeSupportVolId && activeSupportVolId === assignedVol.id;
            const pendUnclaim = canUnclaim && pendingFor('support', `${slotKey}|${role}`);
            return `
              <td class="px-1 py-1.5 screenshot-compact-cell text-center border-l border-zinc-800/80">
                <span ${canUnclaim ? `data-action="toggleVolunteerSupport" data-args="${actionArgs(slotKey, role)}"` : ''}
                  title="${canUnclaim ? (pendUnclaim ? '取消支援 · 待管理者確認' : '點擊申請取消支援') : '義工支援認領'}"
                  class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-red-950/90 border border-red-700/80 text-red-200 text-[11px] font-bold ${canUnclaim ? 'cursor-pointer hover:bg-red-900' : ''}">
                  <span>${escapeHtml(assignedVol.name)}</span>
                  <span class="text-[9px] text-red-300/90">${pendUnclaim ? '(取消待確認)' : '(支)'}</span>
                </span>
              </td>
            `;
          }
          return `
            <td class="px-1 py-1.5 screenshot-compact-cell text-center border-l border-zinc-800/80 text-xs font-semibold text-zinc-100">
              ${escapeHtml(assignedVol.name)}
            </td>
          `;
        }

        // Empty slot: if volunteer selected in Support Bar, show dark crimson "+ 支援" button
        if (!isScMode && activeSupportVolId) {
          if (pendingFor('support', `${slotKey}|${role}`)) {
            return `
              <td class="px-1 py-1 text-center border-l border-zinc-800/80">
                <button data-action="toggleVolunteerSupport" data-args="${actionArgs(slotKey, role)}" title="已送出支援申請，待管理者確認"
                  class="px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-600/70 text-[10px] font-bold text-amber-200 transition">
                  待確認
                </button>
              </td>
            `;
          }
          return `
            <td class="px-1 py-1 text-center border-l border-zinc-800/80">
              <button data-action="toggleVolunteerSupport" data-args="${actionArgs(slotKey, role)}"
                class="px-2 py-0.5 rounded bg-red-950/80 hover:bg-red-900 border border-red-800/80 text-[10px] font-bold text-red-200 transition">
                + 支援
              </button>
            </td>
          `;
        }

        return `
          <td class="px-1 py-1.5 screenshot-compact-cell text-center border-l border-zinc-800/80 text-[11px] text-zinc-600">
            -
          </td>
        `;
      }).join('');

      return `
        <tr class="border-t border-zinc-800/70 hover:bg-zinc-900/40">
          <td class="sticky-col bg-[#121215] px-2 py-1.5 screenshot-compact-cell text-[11px] sm:text-xs font-bold text-zinc-300 whitespace-nowrap border-r border-zinc-800/80">
            ${escapeHtml(role)}
          </td>
          ${cells}
        </tr>
      `;
    }).join('');

    // Worship Songs Section at bottom of each service card (Shared across all 3 services per weekend)
    const worshipCols = dates.map(d => {
      const slotKey = `${srv.id}_${d.iso}`;
      const weekendKey = getWeekendSongKey(srv.id, d.iso);
      const weekendLabel = getWeekendLabel(srv.id, d.iso);
      const songList = state.songs[weekendKey] || state.songs[slotKey] || [];
      const songsHtml = songList.length > 0
        ? songList.map((s, idx) => {
            // Only https: links become clickable; anything else is shown as plain text.
            const songUrl = safeHttpsUrl(s && s.url);
            if (songUrl) {
              return `
                <a href="${escapeAttr(songUrl)}" target="_blank" rel="noopener noreferrer"
                  class="flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200 underline decoration-amber-500/40 truncate">
                  <span class="text-zinc-500">${idx + 1}.</span>
                  <span class="truncate">${escapeHtml(s.title)}</span>
                  <svg class="w-3 h-3 shrink-0 text-red-400" fill="currentColor" viewBox="0 0 24 24"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>
                </a>
              `;
            }
            return `<div class="text-[11px] text-zinc-300 truncate"><span class="text-zinc-500">${idx + 1}.</span> ${escapeHtml(s.title)}</div>`;
          }).join('')
        : '<div class="text-[11px] text-zinc-600">尚未設定歌單</div>';

      return `
        <div class="bg-zinc-950/80 border border-zinc-800/80 rounded-lg p-2 space-y-1">
          <div class="flex items-center justify-between border-b border-zinc-800/80 pb-1">
            <span class="text-[11px] font-bold text-zinc-300">${d.label} (週${d.dayName})</span>
            ${isAdmin && !isScMode ? `<button data-action="openSongModal" data-args="${actionArgs(weekendKey, weekendLabel)}" class="text-[10px] text-amber-400 hover:underline font-semibold">編輯</button>` : ''}
          </div>
          <div class="space-y-1 pt-0.5">${songsHtml}</div>
        </div>
      `;
    }).join('');

    return `
      <section class="bg-[#121215] border border-zinc-800/90 rounded-xl overflow-hidden shadow-lg">
        <!-- Service Header with Team Cover / Leader / Deputy -->
        <div class="px-3 py-2 bg-zinc-900/95 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <span class="px-2.5 py-0.5 rounded-md border text-xs font-extrabold ${srv.badgeClass}">${escapeHtml(srv.name)}</span>
            <span class="text-xs text-zinc-400 font-medium">${currentMonth}月 · 共 ${dates.length} 週</span>
            ${leaderText ? `<span class="text-[11px] sm:text-xs font-semibold text-amber-300/95 bg-zinc-950/90 px-2 py-0.5 rounded border border-zinc-800">${escapeHtml(leaderText)}</span>` : ''}
          </div>
          <span class="text-[11px] font-black tracking-widest text-zinc-500">BLACK TEAM</span>
        </div>

        <!-- Compact Mobile-Friendly Schedule Grid -->
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left">
            <thead>
              <tr class="border-b border-zinc-800">
                <th class="sticky-col bg-zinc-900 px-2 py-2 text-[11px] font-extrabold text-zinc-400 border-r border-zinc-800 min-w-[78px]">崗位 / 日期</th>
                ${dateHeaders}
              </tr>
            </thead>
            <tbody>
              <!-- Speaker Row -->
              <tr class="border-b border-zinc-800 bg-zinc-950/50">
                <td class="sticky-col bg-zinc-950 px-2 py-1.5 text-[11px] font-bold text-amber-400 border-r border-zinc-800">當天講員</td>
                ${speakerCells}
              </tr>
              ${roleRows}
            </tbody>
          </table>
        </div>

        <!-- Worship Songs Footer -->
        <div class="no-screenshot px-3 py-2.5 bg-zinc-900/50 border-t border-zinc-800/90 space-y-2">
          <div class="flex items-center gap-1.5 text-xs font-bold text-zinc-300">
            <svg class="w-3.5 h-3.5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"/></svg>
            <span>當週三場共用敬拜讚美歌單（點擊歌名可開啟 YouTube，編輯後三場同步更新）</span>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2">
            ${worshipCols}
          </div>
        </div>
      </section>
    `;
  }).join('');
}

function renderSpecialEventsSection(specials, activeSupportVolId, pendingFor = () => null) {
  if (!specials || specials.length === 0) return '';
  return specials.map(ev => {
    const dateParts = (ev.date || '').split('-');
    const shortDate = dateParts.length === 3 ? `${Number(dateParts[1])}/${Number(dateParts[2])}` : (ev.date || '');
    const slots = ev.slots || [];

    const rowsHtml = slots.length > 0 ? slots.map((sl, sIdx) => {
      const vol = sl.volId ? state.volunteers.find(v => v.id === sl.volId) : null;
      let assigneeHtml = '';

      if (isAdmin) {
        const opts = state.volunteers.map(v =>
          `<option value="${escapeAttr(v.id)}" ${sl.volId === v.id ? 'selected' : ''}>${escapeHtml(v.name)}</option>`
        ).join('');
        assigneeHtml = `
          <select data-change="assignSpecialSlot" data-args="${actionArgs(ev.id, sIdx)}"
            class="px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-xs text-white focus:outline-none focus:border-amber-500">
            <option value="">-- 空缺 --</option>
            ${opts}
          </select>
        `;
      } else if (vol) {
        if (sl.isSupport) {
          const canUnclaim = activeSupportVolId && activeSupportVolId === vol.id;
          const pendUnclaim = canUnclaim && pendingFor('special_support', `${ev.id}|${sIdx}`);
          assigneeHtml = `
            <span ${canUnclaim ? `data-action="toggleSpecialSlotSupport" data-args="${actionArgs(ev.id, sIdx)}"` : ''}
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-950/90 border border-red-700 text-red-200 text-xs font-bold ${canUnclaim ? 'cursor-pointer hover:bg-red-900' : ''}">
              <span>${escapeHtml(vol.name)}</span>
              <span class="text-[10px] text-red-300">${pendUnclaim ? '(取消待確認)' : '(支援)'}</span>
            </span>
          `;
        } else {
          assigneeHtml = `<span class="text-xs font-bold text-zinc-100">${escapeHtml(vol.name)}</span>`;
        }
      } else if (activeSupportVolId) {
        assigneeHtml = pendingFor('special_support', `${ev.id}|${sIdx}`)
          ? `
          <button data-action="toggleSpecialSlotSupport" data-args="${actionArgs(ev.id, sIdx)}" title="已送出支援申請，待管理者確認"
            class="px-2.5 py-1 rounded bg-amber-950/60 border border-amber-600/70 text-[11px] font-bold text-amber-200 transition">
            待管理者確認
          </button>
        `
          : `
          <button data-action="toggleSpecialSlotSupport" data-args="${actionArgs(ev.id, sIdx)}"
            class="px-2.5 py-1 rounded bg-red-950/80 hover:bg-red-900 border border-red-800 text-[11px] font-bold text-red-200 transition">
            + 支援
          </button>
        `;
      } else {
        assigneeHtml = `<span class="text-xs text-zinc-500">待排／徵求支援</span>`;
      }

      return `
        <div class="py-2 px-3 flex items-center justify-between gap-2 border-t border-zinc-800/80">
          <span class="text-xs font-extrabold text-amber-300">${escapeHtml(sl.role || '支援崗位')}</span>
          <div>${assigneeHtml}</div>
        </div>
      `;
    }).join('') : `<div class="py-3 px-3 text-xs text-zinc-500 border-t border-zinc-800/80">尚未設定崗位</div>`;

    return `
      <section class="bg-[#121215] border border-emerald-700/60 rounded-xl overflow-hidden shadow-lg">
        <div class="px-3 py-2 bg-emerald-950/40 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <span class="px-2.5 py-0.5 rounded-md border text-xs font-extrabold bg-emerald-950 text-emerald-300 border-emerald-700/80">特別聚會</span>
            <span class="text-xs sm:text-sm font-black text-white">${escapeHtml(ev.title)}</span>
            <span class="text-xs font-bold text-amber-300">${escapeHtml(shortDate)}</span>
            ${ev.timeNote ? `<span class="text-[11px] text-zinc-300 bg-zinc-950/80 px-2 py-0.5 rounded border border-zinc-800">${escapeHtml(ev.timeNote)}</span>` : ''}
            ${ev.leader ? `<span class="text-[11px] text-amber-200/90">${escapeHtml(ev.leader)}</span>` : ''}
          </div>
          ${isAdmin ? `
            <div class="flex items-center gap-1.5">
              <button data-action="openSpecialEventModal" data-args="${actionArgs(ev.id)}" class="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-bold text-amber-300">編輯</button>
              <button data-action="deleteSpecialEvent" data-args="${actionArgs(ev.id)}" class="px-2 py-1 rounded bg-zinc-900 hover:bg-red-950 border border-zinc-700 text-[11px] font-bold text-red-400">刪除</button>
            </div>
          ` : ''}
        </div>
        <div class="divide-y divide-zinc-800/40">${rowsHtml}</div>
      </section>
    `;
  }).join('');
}

function openSpecialEventModal(eventId = '') {
  const mk = getMonthKey();
  const list = (state.specialEvents && state.specialEvents[mk]) || [];
  const existing = eventId ? list.find(e => e.id === eventId) : null;

  document.getElementById('editSpecialEventId').value = existing ? existing.id : '';
  document.getElementById('specialEventModalTitle').textContent = existing ? '編輯特別聚會' : `新增特別聚會（${currentYear}年 ${currentMonth}月）`;
  document.getElementById('spEventTitle').value = existing ? existing.title : '';

  const defaultIso = `${currentYear}-${String(currentMonth).padStart(2, '0')}-01`;
  document.getElementById('spEventDate').value = existing && existing.date ? existing.date : defaultIso;
  document.getElementById('spEventTimeNote').value = existing ? (existing.timeNote || '') : '';
  document.getElementById('spEventLeader').value = existing ? (existing.leader || '') : '';

  const rowsBox = document.getElementById('spRolesRowsContainer');
  rowsBox.innerHTML = '';

  if (existing && Array.isArray(existing.slots) && existing.slots.length > 0) {
    existing.slots.forEach(sl => addSpecialRoleRow(sl.role || '', sl.volId || '', !!sl.isSupport));
  } else {
    ['控場', '導播', '靜態攝影', 'PPR'].forEach(r => addSpecialRoleRow(r, '', false));
  }

  document.getElementById('specialEventModal').classList.remove('hidden');
}

function closeSpecialEventModal() {
  document.getElementById('specialEventModal').classList.add('hidden');
}

function addSpecialRoleRow(role = '', volId = '', isSupport = false) {
  const container = document.getElementById('spRolesRowsContainer');
  const volOpts = state.volunteers.map(v =>
    `<option value="${escapeAttr(v.id)}" ${v.id === volId ? 'selected' : ''}>${escapeHtml(v.name)}</option>`
  ).join('');

  const row = document.createElement('div');
  row.className = 'sp-role-row flex items-center gap-1.5';
  row.dataset.isSupport = isSupport ? '1' : '0';
  row.innerHTML = `
    <input type="text" value="${escapeAttr(role)}" placeholder="崗位名稱（如：靜態攝影）"
      class="sp-role-input flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-amber-300 font-bold focus:outline-none focus:border-amber-500" />
    <select class="sp-vol-select px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-white focus:outline-none focus:border-amber-500">
      <option value="">-- 暫不指定 --</option>
      ${volOpts}
    </select>
    <button type="button" data-action="removeSpecialRoleRow"
      class="px-2 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-red-400 text-xs">✕</button>
  `;
  container.appendChild(row);
}

function saveSpecialEvent() {
  const title = document.getElementById('spEventTitle').value.trim();
  const date = document.getElementById('spEventDate').value;
  if (!title) {
    showToast('請輸入特別聚會名稱');
    return;
  }
  if (!date) {
    showToast('請選擇聚會日期');
    return;
  }

  const timeNote = document.getElementById('spEventTimeNote').value.trim();
  const leader = document.getElementById('spEventLeader').value.trim();
  const slots = [];
  document.querySelectorAll('#spRolesRowsContainer .sp-role-row').forEach(row => {
    const role = row.querySelector('.sp-role-input').value.trim();
    const volId = row.querySelector('.sp-vol-select').value;
    const isSupport = row.dataset.isSupport === '1';
    if (role) {
      slots.push({ role, volId, isSupport });
    }
  });

  const [ey, em] = date.split('-').map(Number);
  const targetMk = `${ey}-${String(em).padStart(2, '0')}`;
  if (!state.specialEvents) state.specialEvents = {};
  if (!state.specialEvents[targetMk]) state.specialEvents[targetMk] = [];

  const editId = document.getElementById('editSpecialEventId').value;
  if (editId) {
    // Remove old id across months if date changed month
    Object.keys(state.specialEvents).forEach(k => {
      state.specialEvents[k] = state.specialEvents[k].filter(item => item.id !== editId);
    });
    state.specialEvents[targetMk].push({
      id: editId,
      title,
      date,
      timeNote,
      leader,
      slots
    });
    showToast('已更新特別聚會');
  } else {
    state.specialEvents[targetMk].push({
      id: 'sp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      title,
      date,
      timeNote,
      leader,
      slots
    });
    showToast('已新增特別聚會');
  }

  currentYear = ey;
  currentMonth = em;
  serviceFilter = 'special';
  saveState();
  closeSpecialEventModal();
  renderAll();
}

function deleteSpecialEvent(eventId) {
  const mk = getMonthKey();
  if (!state.specialEvents || !state.specialEvents[mk]) return;
  state.specialEvents[mk] = state.specialEvents[mk].filter(e => e.id !== eventId);
  if (state.specialEvents[mk].length === 0) {
    delete state.specialEvents[mk];
    if (serviceFilter === 'special') serviceFilter = 'all';
  }
  saveState();
  renderAll();
  showToast('已刪除特別聚會');
}

function assignSpecialSlot(eventId, slotIdx, volId) {
  const mk = getMonthKey();
  const ev = (state.specialEvents[mk] || []).find(e => e.id === eventId);
  if (!ev || !ev.slots || !ev.slots[slotIdx]) return;
  ev.slots[slotIdx].volId = volId;
  ev.slots[slotIdx].isSupport = false;
  saveState();
  renderScheduleTables();
}

function toggleSpecialSlotSupport(eventId, slotIdx) {
  const volId = document.getElementById('supportVolunteerSelect').value;
  if (!volId) return;
  const mk = getMonthKey();
  const ev = (state.specialEvents[mk] || []).find(e => e.id === eventId);
  if (!ev || !ev.slots || !ev.slots[slotIdx]) return;
  const sl = ev.slots[slotIdx];
  if (!isAdmin) {
    const slotKey = `${eventId}|${slotIdx}`;
    if (sl.volId === volId && sl.isSupport) {
      submitVolunteerRequest('special_support', volId, slotKey, 'unclaim', renderScheduleTables);
    } else if (!sl.volId) {
      submitVolunteerRequest('special_support', volId, slotKey, 'claim', renderScheduleTables);
    }
    return;
  }
  if (sl.volId === volId && sl.isSupport) {
    sl.volId = '';
    sl.isSupport = false;
    showToast('已取消支援認領');
  } else if (!sl.volId) {
    sl.volId = volId;
    sl.isSupport = true;
    showToast('已認領支援該崗位！');
  }
  saveState();
  renderScheduleTables();
}

    // Schedule Actions
function updateSpeaker(slotKey, val) {
  const trimmed = val.trim();
  const prevVal = (state.speakers[slotKey] || '').trim();
  state.speakers[slotKey] = trimmed;

  // Auto-sync across the 3 services of that weekend if the other services were empty or previously matched this speaker
  const idx = slotKey.lastIndexOf('_');
  if (idx > 0) {
    const srvId = slotKey.slice(0, idx);
    const isoDate = slotKey.slice(idx + 1);
    const { allKeys } = getWeekendSlotKeys(srvId, isoDate);
    let syncedCount = 0;
    allKeys.forEach(k => {
      if (k === slotKey) return;
      const existing = (state.speakers[k] || '').trim();
      if (!existing || (prevVal && existing === prevVal)) {
        state.speakers[k] = trimmed;
        syncedCount++;
      }
    });
    saveState();
    renderScheduleTables();
    showToast(syncedCount > 0 ? '已更新並同步本週三場講員' : '已更新本場講員');
    return;
  }
  saveState();
  showToast('已更新講員');
}

function syncSpeakerToWeekend(slotKey) {
  const val = (state.speakers[slotKey] || '').trim();
  const idx = slotKey.lastIndexOf('_');
  if (idx <= 0) return;
  const srvId = slotKey.slice(0, idx);
  const isoDate = slotKey.slice(idx + 1);
  const { allKeys } = getWeekendSlotKeys(srvId, isoDate);
  allKeys.forEach(k => {
    state.speakers[k] = val;
  });
  saveState();
  renderScheduleTables();
  showToast(val ? `已將「${val}」同步至本週三場` : '已同步清空本週三場講員');
}

function assignSlot(slotKey, role, volId) {
  const mKey = getMonthKey();
  if (!state.schedules[mKey]) state.schedules[mKey] = {};
  if (!state.schedules[mKey][slotKey]) state.schedules[mKey][slotKey] = {};

  if (!volId) {
    delete state.schedules[mKey][slotKey][role];
  } else {
    state.schedules[mKey][slotKey][role] = { volId, isSupport: false };
  }
  saveState();
  renderScheduleTables();
}

function toggleVolunteerSupport(slotKey, role) {
  const volId = document.getElementById('supportVolunteerSelect').value;
  if (!volId) return;
  const mKey = getMonthKey();
  if (!state.schedules[mKey]) state.schedules[mKey] = {};
  if (!state.schedules[mKey][slotKey]) state.schedules[mKey][slotKey] = {};

  const existing = state.schedules[mKey][slotKey][role];
  if (!isAdmin) {
    const reqKey = `${slotKey}|${role}`;
    if (existing && existing.volId === volId && existing.isSupport) {
      submitVolunteerRequest('support', volId, reqKey, 'unclaim', renderScheduleTables);
    } else if (!existing) {
      submitVolunteerRequest('support', volId, reqKey, 'claim', renderScheduleTables);
    }
    return;
  }
  if (existing && existing.volId === volId && existing.isSupport) {
    delete state.schedules[mKey][slotKey][role];
    showToast('已取消支援認領');
  } else if (!existing) {
    state.schedules[mKey][slotKey][role] = { volId, isSupport: true };
    showToast('已認領支援該崗位！');
  }
  saveState();
  renderScheduleTables();
}

function autoScheduleMonth() {
  if (state.volunteers.length === 0) {
    showToast('請先至「團隊管理」新增義工名單');
    return;
  }
  const mKey = getMonthKey();
  if (!state.schedules[mKey]) state.schedules[mKey] = {};
  const monthBlackout = state.blackouts[mKey] || {};

  // Count existing assignments for fairness
  const counts = {};
  state.volunteers.forEach(v => counts[v.id] = 0);
  Object.values(state.schedules[mKey]).forEach(dayObj => {
    Object.values(dayObj).forEach(entry => {
      if (entry && entry.volId && counts[entry.volId] !== undefined) {
        counts[entry.volId]++;
      }
    });
  });

  SERVICES.forEach(srv => {
    const dates = getServiceDatesForMonth(srv.id, currentYear, currentMonth);
    dates.forEach(d => {
      const slotKey = `${srv.id}_${d.iso}`;
      if (!state.schedules[mKey][slotKey]) state.schedules[mKey][slotKey] = {};
      const dayAssign = state.schedules[mKey][slotKey];
      const blackedIds = monthBlackout[slotKey] || [];
      const usedInSameService = new Set(Object.values(dayAssign).filter(Boolean).map(e => e.volId));

      getRolesForService(srv.id).forEach(role => {
        if (dayAssign[role] && dayAssign[role].volId) return; // keep existing manual/support assignments

        const candidates = state.volunteers.filter(v =>
          v.services.includes(srv.id) &&
          !blackedIds.includes(v.id) &&
          !usedInSameService.has(v.id) &&
          (!v.roles || v.roles.length === 0 || v.roles.includes(role))
        );

        if (candidates.length > 0) {
          // Sort by lowest monthly count + slight random tie-breaker
          candidates.sort((a, b) => (counts[a.id] - counts[b.id]) || (Math.random() - 0.5));
          const chosen = candidates[0];
          dayAssign[role] = { volId: chosen.id, isSupport: false };
          usedInSameService.add(chosen.id);
          counts[chosen.id]++;
        }
      });
    });
  });

  saveState();
  renderScheduleTables();
  showToast('已完成本月智慧排班！');
}

function clearMonthSchedule() {
  const mKey = getMonthKey();
  state.schedules[mKey] = {};
  saveState();
  renderScheduleTables();
  showToast('已清空本月排班');
}

// Worship Songs Modal (Interactive Title + YT Search + Paste URL)
function openSongModal(slotKey, titleLabel) {
  currentSongEditKey = slotKey;
  document.getElementById('songModalTitle').textContent = `編輯歌單 — ${titleLabel}`;
  const list = state.songs[slotKey] || [];
  const container = document.getElementById('songRowsContainer');
  container.innerHTML = '';
  if (list.length === 0) {
    for (let i = 0; i < 4; i++) addSongEditorRow('', '');
  } else {
    list.forEach(item => addSongEditorRow(item.title || '', item.url || ''));
  }
  document.getElementById('songModal').classList.remove('hidden');
}

function addSongEditorRow(title = '', url = '') {
  const container = document.getElementById('songRowsContainer');
  const idx = container.children.length + 1;
  const row = document.createElement('div');
  row.className = 'song-edit-row p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2';
  row.innerHTML = `
    <div class="flex items-center gap-1.5">
      <span class="text-xs font-extrabold text-amber-400 w-5 shrink-0 song-row-num">${idx}.</span>
      <input type="text" value="${escapeAttr(title)}" placeholder="輸入歌名（例如：恩典之路）"
        class="song-title-input flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-white focus:outline-none focus:border-amber-500" />
      <button type="button" data-action="searchSongOnYouTube"
        class="px-2.5 py-1.5 rounded-lg bg-red-950/90 hover:bg-red-900 border border-red-700/80 text-[11px] font-bold text-red-200 flex items-center gap-1 shrink-0 transition">
        <svg class="w-3.5 h-3.5 text-red-400" fill="currentColor" viewBox="0 0 24 24"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>
        <span>YT 找歌</span>
      </button>
      <button type="button" data-action="removeSongEditorRow" title="刪除此首"
        class="px-2 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-red-400 text-xs">✕</button>
    </div>
    <div class="pl-6">
      <input type="url" value="${escapeAttr(url)}" placeholder="貼上複製的 YouTube 連結 (https://youtu.be/...)"
        class="song-url-input w-full px-2.5 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800 text-[11px] text-amber-300 placeholder-zinc-600 focus:outline-none focus:border-amber-500" />
    </div>
  `;
  container.appendChild(row);
}

function removeSongEditorRow(btn) {
  const row = btn.closest('.song-edit-row');
  if (row) row.remove();
  document.querySelectorAll('#songRowsContainer .song-row-num').forEach((el, i) => {
    el.textContent = `${i + 1}.`;
  });
}

function searchSongOnYouTube(btn) {
  const row = btn.closest('.song-edit-row');
  const title = row ? row.querySelector('.song-title-input').value.trim() : '';
  if (!title) {
    showToast('請先輸入歌名再按 YT 找歌');
    row?.querySelector('.song-title-input')?.focus();
    return;
  }
  const query = encodeURIComponent(title);
  window.open(`https://www.youtube.com/results?search_query=${query}`, '_blank', 'noopener,noreferrer');
}

function closeSongModal() {
  document.getElementById('songModal').classList.add('hidden');
}

function saveWorshipSongs() {
  const rows = document.querySelectorAll('#songRowsContainer .song-edit-row');
  const result = [];
  rows.forEach(row => {
    const title = row.querySelector('.song-title-input').value.trim();
    const url = row.querySelector('.song-url-input').value.trim();
    if (title) {
      result.push({ title, url });
    }
  });
  state.songs[currentSongEditKey] = result;
  saveState();
  closeSongModal();
  renderScheduleTables();
  showToast('三場共用歌單已儲存！');
}

// LINE Reminder Text Modal (Includes Assigned Roles, Vacant Roles, and Shared Worship Songs)
function openLineReminderModal() {
  const sel = document.getElementById('reminderWeekSelect');
  const satDates = getServiceDatesForMonth('sat_night', currentYear, currentMonth);
  const sunDates = getServiceDatesForMonth('sun_am', currentYear, currentMonth);
  const maxWeeks = Math.max(satDates.length, sunDates.length);

  sel.innerHTML = '';
  for (let i = 0; i < maxWeeks; i++) {
    const sLabel = satDates[i] ? `週六 ${satDates[i].label}` : '';
    const uLabel = sunDates[i] ? `週日 ${sunDates[i].label}` : '';
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = `第 ${i + 1} 週 (${[sLabel, uLabel].filter(Boolean).join(' / ')})`;
    sel.appendChild(opt);
  }
  updateReminderText();
  document.getElementById('lineReminderModal').classList.remove('hidden');
}

function closeLineReminderModal() {
  document.getElementById('lineReminderModal').classList.add('hidden');
}

function updateReminderText() {
  const weekIdx = Number(document.getElementById('reminderWeekSelect').value || 0);
  const selectedSrv = document.getElementById('reminderServiceSelect')?.value || 'all';
  const mKey = getMonthKey();
  const monthSched = state.schedules[mKey] || {};
  const targetServices = SERVICES.filter(s => selectedSrv === 'all' || s.id === selectedSrv);
  const headerTag = selectedSrv === 'all'
    ? '本週服事提醒'
    : `本週${targetServices[0]?.name || ''}服事提醒`;
  let lines = [`【BLACK TEAM ${headerTag}】`, ''];
  let sharedSongList = [];

  targetServices.forEach((srv, srvIdx) => {
    const dates = getServiceDatesForMonth(srv.id, currentYear, currentMonth);
    const d = dates[weekIdx];
    if (!d) return;
    const slotKey = `${srv.id}_${d.iso}`;
    const weekendKey = getWeekendSongKey(srv.id, d.iso);
    const dayAssign = monthSched[slotKey] || {};
    const spk = state.speakers[slotKey] || '';

    if (sharedSongList.length === 0) {
      sharedSongList = state.songs[weekendKey] || state.songs[slotKey] || [];
    }

    if (srvIdx > 0) {
      lines.push('──────────────');
    }
    lines.push(`📅 ${srv.name} ${d.label}(週${d.dayName})`);
    if (spk) {
      lines.push(`🎤 講員：${spk}`);
    }
    lines.push('');

    const assignedLines = [];
    const vacantRoles = [];

    getRolesForService(srv.id).forEach(role => {
      const entry = dayAssign[role];
      const v = (entry && entry.volId) ? state.volunteers.find(x => x.id === entry.volId) : null;
      if (v) {
        assignedLines.push(`• ${role}：${v.name}${entry.isSupport ? ' (支援)' : ''}`);
      } else {
        vacantRoles.push(role);
      }
    });

    if (assignedLines.length > 0) {
      lines.push('👥 服事名單：');
      assignedLines.forEach(item => lines.push(item));
    } else {
      lines.push('👥 服事名單：（尚未排班）');
    }

    lines.push('');
    if (vacantRoles.length > 0) {
      lines.push(`⚠️ 空缺崗位（徵求支援）：`);
      lines.push(vacantRoles.join('、'));
    } else {
      lines.push(`✅ 本場崗位已全數排滿`);
    }
    lines.push('');
  });

  lines.push('──────────────');
  lines.push(`🎵 本週敬拜讚美歌單：`);
  if (sharedSongList.length > 0) {
    sharedSongList.forEach((s, idx) => {
      if (s.url) {
        lines.push(`${idx + 1}. ${s.title}`);
        lines.push(`   ${s.url}`);
      } else {
        lines.push(`${idx + 1}. ${s.title}`);
      }
    });
  } else {
    lines.push('（尚未設定歌單）');
  }
  lines.push('');
  lines.push('請大家準時到場試機，辛苦了！');
  document.getElementById('reminderTextarea').value = lines.join('\n');
}

function copyReminderText() {
  const ta = document.getElementById('reminderTextarea');
  ta.select();
  ta.setSelectionRange(0, 99999);
  navigator.clipboard.writeText(ta.value).then(() => {
    showToast('已複製群組提醒文字，可直接貼上！');
  }).catch(() => {
    document.execCommand('copy');
    showToast('已複製群組提醒文字！');
  });
}

function jumpToNextMonth() {
  const d = new Date();
  let ny = d.getFullYear();
  let nm = d.getMonth() + 2; // Next month (1-12)
  if (nm > 12) {
    nm = 1;
    ny++;
  }
  currentYear = ny;
  currentMonth = nm;
  renderAll();
  showToast(`已切換至 ${currentYear}年 ${currentMonth}月 劃休登記`);
}

// Blackout Tab Rendering
function renderBlackoutTab() {
  const hintEl = document.getElementById('blackoutMonthHint');
  if (hintEl) hintEl.textContent = `${currentYear}年${currentMonth}月`;
  const cardsContainer = document.getElementById('blackoutDeadlineCards');
  cardsContainer.innerHTML = SERVICES.map(srv => {
    const info = getDeadlineInfo(srv.id, currentYear, currentMonth);
    const badgeStyle = info.locked
      ? 'bg-red-950/90 border-red-700/80 text-red-400'
      : 'bg-emerald-950/90 border-emerald-700/80 text-emerald-400';
    return `
      <div class="p-2.5 rounded-xl bg-zinc-950 border ${info.locked ? 'border-red-900/80' : 'border-emerald-900/60'} flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-extrabold text-white">${escapeHtml(srv.name)}</div>
          <div class="text-[11px] text-zinc-400 truncate">截止：${escapeHtml(info.label)}</div>
        </div>
        <span class="shrink-0 px-2 py-1 rounded-md border text-[11px] font-extrabold ${badgeStyle}">
          ${escapeHtml(info.countdownText)}
        </span>
      </div>
    `;
  }).join('');

  renderBlackoutGrid();
}

function renderBlackoutGrid() {
  const container = document.getElementById('blackoutGridContainer');
  const volId = document.getElementById('blackoutVolunteerSelect').value;
  if (!volId) {
    container.innerHTML = `<div class="p-6 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">請先從上方選單選擇您的名字</div>`;
    return;
  }
  const vol = state.volunteers.find(v => v.id === volId);
  if (!vol) return;

  const mKey = getMonthKey();
  const monthBlackout = state.blackouts[mKey] || {};
  const localPending = isAdmin ? [] : getLocalPending().filter(r => r.request_type === 'blackout' && r.volunteer_id === volId);

  container.innerHTML = `<div class="grid grid-cols-1 md:grid-cols-3 gap-3">` + SERVICES.map(srv => {
    const canServe = vol.services.includes(srv.id);
    const info = getDeadlineInfo(srv.id, currentYear, currentMonth);
    const dates = getServiceDatesForMonth(srv.id, currentYear, currentMonth);

    const dateBtns = dates.map(d => {
      const slotKey = `${srv.id}_${d.iso}`;
      const isBlacked = (monthBlackout[slotKey] || []).includes(volId);
      const disabled = !canServe || info.locked;

      let btnClass = 'bg-zinc-900 border-zinc-800 text-zinc-200 hover:border-zinc-600';
      let statusTag = '可服事';
      if (!canServe) {
        btnClass = 'bg-zinc-950/60 border-zinc-900 text-zinc-600 cursor-not-allowed';
        statusTag = '非此堂同工';
      } else if (localPending.some(r => r.slot_key === slotKey)) {
        const pend = localPending.find(r => r.slot_key === slotKey);
        btnClass = 'bg-amber-950/60 border-amber-600/70 text-amber-200 font-bold';
        statusTag = pend.action === 'add' ? '劃休 · 待管理者確認' : '取消劃休 · 待管理者確認';
      } else if (isBlacked) {
        btnClass = 'bg-red-950/90 border-red-700 text-red-200 font-bold';
        statusTag = '已劃休 ✕';
      }

      return `
        <button ${disabled ? 'disabled' : `data-action="toggleBlackout" data-args="${actionArgs(slotKey)}"`}
          class="w-full px-3 py-2 rounded-lg border text-xs flex items-center justify-between transition ${btnClass} ${disabled ? 'opacity-70' : ''}">
          <span>${d.label} (週${d.dayName})</span>
          <span class="text-[11px]">${statusTag}</span>
        </button>
      `;
    }).join('');

    return `
      <div class="bg-zinc-950 border border-zinc-800/90 rounded-xl p-3 space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-extrabold text-white">${escapeHtml(srv.name)}</span>
          <span class="text-[10px] font-bold ${info.locked ? 'text-red-400' : 'text-emerald-400'}">${escapeHtml(info.countdownText)}</span>
        </div>
        <div class="space-y-1.5">${dateBtns}</div>
      </div>
    `;
  }).join('') + `</div>`;
}

function toggleBlackout(slotKey) {
  const volId = document.getElementById('blackoutVolunteerSelect').value;
  if (!volId) return;
  const mKey = getMonthKey();
  const isBlacked = ((state.blackouts[mKey] || {})[slotKey] || []).includes(volId);

  if (!isAdmin) {
    const parsed = parseServiceSlotKey(slotKey);
    if (!parsed) return;
    const [y, m] = parsed.iso.split('-').map(Number);
    if (getDeadlineInfo(parsed.serviceId, y, m).locked) {
      showToast('此場次劃休登記已截止');
      return;
    }
    submitVolunteerRequest('blackout', volId, slotKey, isBlacked ? 'remove' : 'add', renderBlackoutGrid);
    return;
  }

  if (!state.blackouts[mKey]) state.blackouts[mKey] = {};
  if (!state.blackouts[mKey][slotKey]) state.blackouts[mKey][slotKey] = [];
  const arr = state.blackouts[mKey][slotKey];
  const idx = arr.indexOf(volId);
  if (idx >= 0) {
    arr.splice(idx, 1);
  } else {
    arr.push(volId);
  }
  saveState();
  renderBlackoutGrid();
}

// ===== Volunteer Requests (非管理者的劃休 / 支援認領 → 送出申請，待管理者確認) =====
const LOCAL_PENDING_KEY = 'blackteam_my_pending_requests';
const LOCAL_PENDING_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const REQUEST_TYPES = ['blackout', 'support', 'special_support'];
const REQUEST_ACTIONS = { blackout: ['add', 'remove'], support: ['claim', 'unclaim'], special_support: ['claim', 'unclaim'] };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseServiceSlotKey(slotKey) {
  const m = /^(sat_night|sun_am|sun_pm)_(\d{4}-\d{2}-\d{2})$/.exec(String(slotKey || ''));
  return m ? { serviceId: m[1], iso: m[2], monthKey: m[2].slice(0, 7) } : null;
}

function getLocalPending() {
  try {
    const list = JSON.parse(localStorage.getItem(LOCAL_PENDING_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    const cutoff = Date.now() - LOCAL_PENDING_TTL_MS;
    return list.filter(r => r && typeof r === 'object' && Number(r.ts) > cutoff && !isRequestSatisfied(r));
  } catch (e) {
    return [];
  }
}

function setLocalPending(list) {
  try { localStorage.setItem(LOCAL_PENDING_KEY, JSON.stringify(list)); } catch (e) {}
}

function findLocalPending(type, volId, slotKey) {
  return getLocalPending().find(r => r.request_type === type && r.volunteer_id === volId && r.slot_key === slotKey) || null;
}

// True when the shared state already reflects the requested change
function isRequestSatisfied(r) {
  const cur = getRequestCurrentValue(r);
  if (cur === null) return false;
  return (r.action === 'add' || r.action === 'claim') ? cur : !cur;
}

// Returns true/false when the target exists (is the volunteer blacked out / assigned as support), null if not found
function getRequestCurrentValue(r) {
  if (r.request_type === 'blackout') {
    const p = parseServiceSlotKey(r.slot_key);
    if (!p) return null;
    return (((state.blackouts[p.monthKey] || {})[r.slot_key]) || []).includes(r.volunteer_id);
  }
  if (r.request_type === 'support') {
    const [slotKey, role] = String(r.slot_key).split('|');
    const p = parseServiceSlotKey(slotKey);
    if (!p || !role) return null;
    const entry = (((state.schedules[p.monthKey] || {})[slotKey]) || {})[role];
    return !!(entry && entry.volId === r.volunteer_id && entry.isSupport);
  }
  if (r.request_type === 'special_support') {
    const found = findSpecialSlot(r.slot_key);
    if (!found) return null;
    return !!(found.slot.volId === r.volunteer_id && found.slot.isSupport);
  }
  return null;
}

function findSpecialSlot(reqSlotKey) {
  const [eventId, idxStr] = String(reqSlotKey).split('|');
  const idx = Number(idxStr);
  if (!eventId || !Number.isInteger(idx)) return null;
  for (const list of Object.values(state.specialEvents || {})) {
    const ev = (list || []).find(e => e.id === eventId);
    if (ev && ev.slots && ev.slots[idx]) return { ev, slot: ev.slots[idx] };
  }
  return null;
}

async function submitVolunteerRequest(type, volId, slotKey, action, rerender) {
  if (!REQUEST_TYPES.includes(type) || !REQUEST_ACTIONS[type].includes(action)) return;
  if (!supabaseClient) {
    showToast('尚未連線雲端資料庫，無法送出申請');
    return;
  }
  const existing = findLocalPending(type, volId, slotKey);
  if (existing && existing.action === action) {
    if (!confirm('此申請已送出，待管理者確認中。是否要再次送出？')) return;
  }
  const vol = state.volunteers.find(v => v.id === volId);
  const note = vol ? String(vol.name).slice(0, 100) : '';
  try {
    const { error } = await supabaseClient.from('blackteam_requests').insert({
      request_type: type,
      volunteer_id: String(volId).slice(0, 100),
      slot_key: String(slotKey).slice(0, 200),
      action,
      note
    });
    if (error) {
      showToast('申請送出失敗，請稍後再試');
      return;
    }
  } catch (e) {
    showToast('申請送出失敗，請稍後再試');
    return;
  }
  const list = getLocalPending().filter(r => !(r.request_type === type && r.volunteer_id === volId && r.slot_key === slotKey));
  list.push({ request_type: type, volunteer_id: volId, slot_key: slotKey, action, ts: Date.now() });
  setLocalPending(list);
  showToast('已送出申請，待管理者確認');
  if (typeof rerender === 'function') rerender();
}

// ----- Admin side -----
async function loadPendingRequests() {
  if (!isAdmin || !supabaseClient) return;
  try {
    const { data, error } = await supabaseClient
      .from('blackteam_requests')
      .select('id, created_at, request_type, volunteer_id, slot_key, action, note, status')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(200);
    if (error) {
      showToast('無法讀取待確認申請');
      return;
    }
    pendingRequests = (data || []).filter(r => r && UUID_RE.test(String(r.id)));
  } catch (e) {
    showToast('無法讀取待確認申請');
    return;
  }
  renderPendingRequests();
}

function describeRequest(r) {
  const vol = state.volunteers.find(v => v.id === r.volunteer_id);
  const who = vol ? vol.name : `${r.note || '未知義工'}（名單中找不到）`;
  let what = '';
  if (r.request_type === 'blackout') {
    const p = parseServiceSlotKey(r.slot_key);
    const srv = p ? SERVICES.find(s => s.id === p.serviceId) : null;
    const when = p ? `${Number(p.iso.slice(5, 7))}/${Number(p.iso.slice(8, 10))} ${srv ? srv.name : ''}` : r.slot_key;
    what = `${r.action === 'add' ? '劃休' : '取消劃休'}：${when}`;
  } else if (r.request_type === 'support') {
    const [slotKey, role] = String(r.slot_key).split('|');
    const p = parseServiceSlotKey(slotKey);
    const srv = p ? SERVICES.find(s => s.id === p.serviceId) : null;
    const when = p ? `${Number(p.iso.slice(5, 7))}/${Number(p.iso.slice(8, 10))} ${srv ? srv.name : ''}` : slotKey;
    what = `${r.action === 'claim' ? '認領支援' : '取消支援'}：${when} ${role || ''}`;
  } else if (r.request_type === 'special_support') {
    const found = findSpecialSlot(r.slot_key);
    const when = found ? `${found.ev.title || '特別聚會'} ${found.ev.date || ''} ${found.slot.role || ''}` : r.slot_key;
    what = `${r.action === 'claim' ? '認領支援' : '取消支援'}（特別聚會）：${when}`;
  } else {
    what = `${r.request_type} ${r.action} ${r.slot_key}`;
  }
  return { who, what };
}

function renderPendingRequests() {
  const container = document.getElementById('pendingRequestsContainer');
  const countEl = document.getElementById('pendingRequestCount');
  const badge = document.getElementById('manageNavBadge');
  const n = isAdmin ? pendingRequests.length : 0;
  if (countEl) countEl.textContent = n;
  if (badge) {
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.classList.toggle('hidden', n === 0);
  }
  if (!container) return;
  if (n === 0) {
    container.innerHTML = `<div class="py-3 text-center text-xs text-zinc-500">目前沒有待確認的申請</div>`;
    return;
  }
  container.innerHTML = pendingRequests.map(r => {
    const { who, what } = describeRequest(r);
    const ts = r.created_at ? new Date(r.created_at) : null;
    const tsText = ts && !isNaN(ts) ? `${ts.getMonth() + 1}/${ts.getDate()} ${String(ts.getHours()).padStart(2, '0')}:${String(ts.getMinutes()).padStart(2, '0')}` : '';
    return `
      <div class="py-2.5 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs sm:text-sm font-bold text-white">${escapeHtml(who)}</div>
          <div class="text-[11px] text-amber-300/90">${escapeHtml(what)}</div>
          <div class="text-[10px] text-zinc-500">${escapeHtml(tsText)}</div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button data-action="approveRequest" data-args="${actionArgs(r.id)}" class="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold">核准</button>
          <button data-action="rejectRequest" data-args="${actionArgs(r.id)}" class="px-2.5 py-1 rounded bg-zinc-900 hover:bg-red-950 border border-zinc-700 text-xs text-red-400">退回</button>
        </div>
      </div>
    `;
  }).join('');
}

// Applies an approved request to state. Returns '' on success or an error message.
function applyRequestToState(r) {
  const vol = state.volunteers.find(v => v.id === r.volunteer_id);
  if (!vol) return '名單中找不到此義工';
  if (r.request_type === 'blackout') {
    const p = parseServiceSlotKey(r.slot_key);
    if (!p) return '場次資料格式錯誤';
    if (!state.blackouts[p.monthKey]) state.blackouts[p.monthKey] = {};
    const arr = state.blackouts[p.monthKey][r.slot_key] || [];
    const has = arr.includes(vol.id);
    if (r.action === 'add' && !has) arr.push(vol.id);
    if (r.action === 'remove' && has) arr.splice(arr.indexOf(vol.id), 1);
    state.blackouts[p.monthKey][r.slot_key] = arr;
    return '';
  }
  if (r.request_type === 'support') {
    const [slotKey, role] = String(r.slot_key).split('|');
    const p = parseServiceSlotKey(slotKey);
    if (!p || !getRolesForService(p.serviceId).includes(role)) return '場次或崗位資料錯誤';
    if (!state.schedules[p.monthKey]) state.schedules[p.monthKey] = {};
    if (!state.schedules[p.monthKey][slotKey]) state.schedules[p.monthKey][slotKey] = {};
    const day = state.schedules[p.monthKey][slotKey];
    const entry = day[role];
    if (r.action === 'claim') {
      if (entry && entry.volId && entry.volId !== vol.id) return '此崗位已有其他人';
      day[role] = { volId: vol.id, isSupport: true };
    } else if (entry && entry.volId === vol.id && entry.isSupport) {
      delete day[role];
    }
    return '';
  }
  if (r.request_type === 'special_support') {
    const found = findSpecialSlot(r.slot_key);
    if (!found) return '找不到此特別聚會崗位';
    const sl = found.slot;
    if (r.action === 'claim') {
      if (sl.volId && sl.volId !== vol.id) return '此崗位已有其他人';
      sl.volId = vol.id;
      sl.isSupport = true;
    } else if (sl.volId === vol.id && sl.isSupport) {
      sl.volId = '';
      sl.isSupport = false;
    }
    return '';
  }
  return '不支援的申請類型';
}

async function setRequestStatus(id, status) {
  const { error } = await supabaseClient
    .from('blackteam_requests')
    .update({ status, reviewed_at: new Date().toISOString(), reviewed_by: adminSession && adminSession.user ? adminSession.user.id : null })
    .eq('id', id)
    .eq('status', 'pending');
  return !error;
}

async function approveRequest(id) {
  if (!isAdmin || !supabaseClient) return;
  const r = pendingRequests.find(x => x.id === id);
  if (!r) return;
  const backup = JSON.stringify(state);
  const err = applyRequestToState(r);
  if (err) {
    state = normalizeState(JSON.parse(backup));
    showToast(`無法核准：${err}（可選擇退回）`);
    return;
  }
  FORBIDDEN_STATE_KEYS.forEach(k => { delete state[k]; });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  const pushed = await pushStateToSupabase();
  if (!pushed) {
    state = normalizeState(JSON.parse(backup));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    renderAll();
    showToast('寫入雲端失敗，申請未核准');
    return;
  }
  const ok = await setRequestStatus(id, 'approved');
  pendingRequests = pendingRequests.filter(x => x.id !== id);
  renderAll();
  showToast(ok ? '已核准並更新班表' : '班表已更新，但申請狀態更新失敗');
}

async function rejectRequest(id) {
  if (!isAdmin || !supabaseClient) return;
  const ok = await setRequestStatus(id, 'rejected');
  if (!ok) {
    showToast('退回失敗，請稍後再試');
    return;
  }
  pendingRequests = pendingRequests.filter(x => x.id !== id);
  renderPendingRequests();
  showToast('已退回申請');
}

// My Schedule ("與我有關")
function renderMySchedule() {
  const warnEl = document.getElementById('inAppCalendarWarning');
  if (warnEl) warnEl.classList.toggle('hidden', !isInAppBrowser());
  const container = document.getElementById('myScheduleResults');
  const volId = document.getElementById('myScheduleSelect').value;
  if (!volId) {
    container.innerHTML = `<div class="p-6 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">請選擇姓名以查詢本月服事班表</div>`;
    return;
  }

  const mKey = getMonthKey();
  const monthSched = state.schedules[mKey] || {};
  const items = [];

  SERVICES.forEach(srv => {
    const dates = getServiceDatesForMonth(srv.id, currentYear, currentMonth);
    dates.forEach(d => {
      const slotKey = `${srv.id}_${d.iso}`;
      const dayAssign = monthSched[slotKey] || {};
      ROLES.forEach(role => {
        const entry = dayAssign[role];
        if (entry && entry.volId === volId) {
          items.push({
            dateLabel: `${d.label} (週${d.dayName})`,
            iso: d.iso,
            serviceId: srv.id,
            serviceName: srv.name,
            role,
            isSupport: entry.isSupport,
            speaker: state.speakers[slotKey] || ''
          });
        }
      });
    });
  });

  items.sort((a, b) => a.iso.localeCompare(b.iso));

  if (items.length === 0) {
    container.innerHTML = `<div class="p-6 text-center text-xs text-zinc-400 bg-zinc-950 border border-zinc-800 rounded-xl">${currentMonth}月目前尚無您的服事安排。</div>`;
    return;
  }

  window._currentMyScheduleItems = items;
  window._currentMyScheduleVolName = state.volunteers.find(v => v.id === volId)?.name || '';

  container.innerHTML = `
    <div class="flex items-center justify-between mb-2.5 px-1">
      <div class="text-xs font-bold text-zinc-300">
        本月共 <span class="text-amber-400 text-sm">${items.length}</span> 場服事
      </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
      ${items.map((it, idx) => {
        const gcalUrl = safeHttpsUrl(buildGoogleCalendarUrl(it));
        const gcalHtml = gcalUrl
          ? `<a href="${escapeAttr(gcalUrl)}" target="_blank" rel="noopener noreferrer" class="flex-1 py-1.5 px-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-bold text-amber-300 flex items-center justify-center gap-1 transition">
                <span>📅 Google 行事曆</span>
              </a>`
          : '';
        return `
          <div class="p-3 rounded-xl border ${it.isSupport ? 'bg-red-950/30 border-red-800/80' : 'bg-zinc-950 border-zinc-800'} space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <div>
                <div class="text-xs sm:text-sm font-extrabold text-white">${escapeHtml(it.dateLabel)} · ${escapeHtml(it.serviceName)}</div>
                ${it.speaker ? `<div class="text-[11px] text-zinc-400 mt-0.5">講員：${escapeHtml(it.speaker)}</div>` : ''}
              </div>
              <span class="px-2.5 py-1 rounded-lg text-xs font-extrabold shrink-0 ${it.isSupport ? 'bg-red-950 text-red-200 border border-red-700' : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'}">
                ${escapeHtml(it.role)}${it.isSupport ? ' (支援)' : ''}
              </span>
            </div>
            <div class="flex items-center gap-1.5 pt-1 border-t border-zinc-800/80">
              <button data-action="downloadSingleCalendarICS" data-args="${actionArgs(idx)}" class="flex-1 py-1.5 px-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-bold text-zinc-200 flex items-center justify-center gap-1 transition">
                <span>🍎 Apple 行事曆</span>
              </button>
              ${gcalHtml}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

// Team Management Tab
function renderManageTab() {
  // Role checkboxes
  const roleBox = document.getElementById('volRolesCheckboxes');
  roleBox.innerHTML = ROLES.map(r => `
    <label class="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-950 border border-zinc-800 text-[11px] cursor-pointer">
      <input type="checkbox" value="${escapeAttr(r)}" class="vol-role-cb accent-amber-500" />
      <span>${escapeHtml(r)}</span>
    </label>
  `).join('');

  // Volunteer list
  document.getElementById('volCountBadge').textContent = state.volunteers.length;
  const listContainer = document.getElementById('volunteerListContainer');
  if (state.volunteers.length === 0) {
    listContainer.innerHTML = `<div class="py-4 text-center text-xs text-zinc-500">尚未新增任何義工</div>`;
  } else {
    listContainer.innerHTML = state.volunteers.map(v => {
      const srvNames = v.services.map(sid => SERVICES.find(s => s.id === sid)?.name).filter(Boolean).join('、');
      const roleNames = v.roles && v.roles.length > 0 ? v.roles.join('、') : '全崗位皆可';
      return `
        <div class="py-2.5 flex items-center justify-between gap-2">
          <div>
            <div class="text-xs sm:text-sm font-bold text-white">${escapeHtml(v.name)}</div>
            <div class="text-[11px] text-amber-400/90">${escapeHtml(srvNames || '未勾選場次')}</div>
            <div class="text-[10px] text-zinc-400">${escapeHtml(roleNames)}</div>
          </div>
          <div class="flex items-center gap-1.5">
            <button data-action="editVolunteer" data-args="${actionArgs(v.id)}" class="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200">編輯</button>
            <button data-action="deleteVolunteer" data-args="${actionArgs(v.id)}" class="px-2.5 py-1 rounded bg-zinc-900 hover:bg-red-950 border border-zinc-700 text-xs text-red-400">刪除</button>
          </div>
        </div>
      `;
    }).join('');
  }

  // Service Times inputs
  const times = state.serviceTimes || DEFAULT_STATE.serviceTimes;
  ['sat_night', 'sun_am', 'sun_pm'].forEach(sid => {
    const sEl = document.getElementById(`time_start_${sid}`);
    const eEl = document.getElementById(`time_end_${sid}`);
    if (sEl && times[sid]) sEl.value = times[sid].start || '10:00';
    if (eEl && times[sid]) eEl.value = times[sid].end || '12:00';
  });

  // Service Leaders inputs
  document.getElementById('leader_sat_night').value = state.serviceLeaders.sat_night || '';
  document.getElementById('leader_sun_am').value = state.serviceLeaders.sun_am || '';
  document.getElementById('leader_sun_pm').value = state.serviceLeaders.sun_pm || '';

  // Deadline rules inputs (Always closes next month's registration)
  const dlContainer = document.getElementById('deadlineSettingsContainer');
  const nowDt = new Date();
  const thisM = nowDt.getMonth() + 1;
  const nextM = thisM === 12 ? 1 : thisM + 1;

  dlContainer.innerHTML = SERVICES.map(srv => {
    const r = state.deadlineRules[srv.id] || { enabled: true, monthOffset: -1, day: 30, hour: 23, minute: 59 };
    let dayOpts = '';
    for (let d = 1; d <= 31; d++) {
      dayOpts += `<option value="${d}" ${Number(r.day) === d ? 'selected' : ''}>${d} 號</option>`;
    }
    let hourOpts = '';
    for (let h = 0; h <= 23; h++) {
      hourOpts += `<option value="${h}" ${Number(r.hour) === h ? 'selected' : ''}>${String(h).padStart(2, '0')} 時</option>`;
    }
    let minOpts = '';
    [0, 15, 30, 45, 59].forEach(m => {
      minOpts += `<option value="${m}" ${Number(r.minute) === m ? 'selected' : ''}>${String(m).padStart(2, '0')} 分</option>`;
    });

    return `
      <div class="p-2.5 rounded-lg bg-zinc-950 border border-zinc-800 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label class="inline-flex items-center gap-2 text-xs font-bold text-white">
            <input type="checkbox" id="dl_en_${srv.id}" ${r.enabled ? 'checked' : ''} class="accent-amber-500" />
            <span>${escapeHtml(srv.name)}</span>
          </label>
          <div class="flex flex-wrap items-center gap-1.5 text-xs">
            <span class="text-zinc-400">每月</span>
            <select id="dl_day_${srv.id}" data-change="updateDeadlinePreview" data-args="${actionArgs(srv.id)}" class="px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-amber-300 font-bold">${dayOpts}</select>
            <select id="dl_hr_${srv.id}" data-change="updateDeadlinePreview" data-args="${actionArgs(srv.id)}" class="px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-200">${hourOpts}</select>
            <select id="dl_min_${srv.id}" data-change="updateDeadlinePreview" data-args="${actionArgs(srv.id)}" class="px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-200">${minOpts}</select>
            <span class="text-zinc-300 font-semibold">截止下月劃休</span>
          </div>
        </div>
        <div id="dl_preview_${srv.id}" class="text-[11px] text-amber-400/90 pl-5">
          範例：${thisM}/${escapeHtml(r.day)} ${escapeHtml(String(r.hour).padStart(2, '0'))}:${escapeHtml(String(r.minute).padStart(2, '0'))} 截止登記 ${nextM} 月份劃休
        </div>
      </div>
    `;
  }).join('');


}

function saveVolunteer() {
  const name = document.getElementById('volNameInput').value.trim();
  if (!name) {
    showToast('請輸入義工姓名');
    return;
  }
  const services = Array.from(document.querySelectorAll('.vol-service-cb:checked')).map(cb => cb.value);
  if (services.length === 0) {
    showToast('請至少勾選一個可服事場次');
    return;
  }
  const roles = Array.from(document.querySelectorAll('.vol-role-cb:checked')).map(cb => cb.value);
  const editId = document.getElementById('editVolId').value;

  if (editId) {
    const idx = state.volunteers.findIndex(v => v.id === editId);
    if (idx >= 0) {
      state.volunteers[idx] = { id: editId, name, services, roles };
    }
    showToast('已更新義工資料');
  } else {
    state.volunteers.push({
      id: 'vol_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name,
      services,
      roles
    });
    showToast('已新增義工：' + name);
  }
  resetVolunteerForm();
  saveState();
  renderAll();
}

function editVolunteer(id) {
  const v = state.volunteers.find(x => x.id === id);
  if (!v) return;
  document.getElementById('volFormTitle').textContent = '編輯義工資料';
  document.getElementById('cancelEditVolBtn').classList.remove('hidden');
  document.getElementById('editVolId').value = v.id;
  document.getElementById('volNameInput').value = v.name;
  document.querySelectorAll('.vol-service-cb').forEach(cb => cb.checked = v.services.includes(cb.value));
  document.querySelectorAll('.vol-role-cb').forEach(cb => cb.checked = (v.roles || []).includes(cb.value));
}

function resetVolunteerForm() {
  document.getElementById('volFormTitle').textContent = '新增義工名單';
  document.getElementById('cancelEditVolBtn').classList.add('hidden');
  document.getElementById('editVolId').value = '';
  document.getElementById('volNameInput').value = '';
  document.querySelectorAll('.vol-service-cb').forEach(cb => cb.checked = false);
  document.querySelectorAll('.vol-role-cb').forEach(cb => cb.checked = false);
}

function deleteVolunteer(id) {
  state.volunteers = state.volunteers.filter(v => v.id !== id);
  saveState();
  renderAll();
  showToast('已刪除該名義工');
}

function saveServiceTimes() {
  ['sat_night', 'sun_am', 'sun_pm'].forEach(sid => {
    state.serviceTimes[sid] = {
      start: document.getElementById(`time_start_${sid}`).value || '10:00',
      end: document.getElementById(`time_end_${sid}`).value || '12:00'
    };
  });
  saveState();
  showToast('已儲存各堂聚會時間');
}

function saveServiceLeaders() {
  state.serviceLeaders.sat_night = document.getElementById('leader_sat_night').value.trim();
  state.serviceLeaders.sun_am = document.getElementById('leader_sun_am').value.trim();
  state.serviceLeaders.sun_pm = document.getElementById('leader_sun_pm').value.trim();
  saveState();
  renderScheduleTables();
  showToast('已儲存各堂幹部標示');
}

// Calendar Export Helpers (Apple .ics & Google Calendar)
function getServiceTimeWindow(item) {
  const tCfg = (state.serviceTimes && state.serviceTimes[item.serviceId]) || { start: '10:00', end: '12:00' };
  const ymd = item.iso.replace(/-/g, '');
  const startHM = (tCfg.start || '10:00').replace(':', '') + '00';
  const endHM = (tCfg.end || '12:00').replace(':', '') + '00';
  return {
    startLocal: `${ymd}T${startHM}`,
    endLocal: `${ymd}T${endHM}`,
    startTimeStr: tCfg.start || '10:00',
    endTimeStr: tCfg.end || '12:00'
  };
}

function buildGoogleCalendarUrl(item) {
  const { startLocal, endLocal } = getServiceTimeWindow(item);
  const title = encodeURIComponent(`[BLACK TEAM] ${item.serviceName} - ${item.role}${item.isSupport ? '(支援)' : ''}`);
  const detailsParts = [
    `團隊：BLACK TEAM 影視團隊`,
    `場次：${item.serviceName}`,
    `崗位：${item.role}${item.isSupport ? ' (支援)' : ''}`
  ];
  if (item.speaker) detailsParts.push(`講員：${item.speaker}`);
  detailsParts.push('提醒：請於聚會前 40 分鐘準時抵達試機。');
  const details = encodeURIComponent(detailsParts.join('\n'));
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${startLocal}/${endLocal}&ctz=Asia/Taipei&details=${details}`;
}

function generateICSContent(itemsList, volName) {
  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BLACK TEAM//Schedule Calendar//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:BLACK TEAM 服事表',
    'X-WR-TIMEZONE:Asia/Taipei'
  ];

  itemsList.forEach((item, i) => {
    const { startLocal, endLocal } = getServiceTimeWindow(item);
    const summary = `[BLACK TEAM] ${item.serviceName} - ${item.role}${item.isSupport ? '(支援)' : ''}`;
    const desc = [
      `同工：${volName}`,
      `場次：${item.serviceName}`,
      `崗位：${item.role}${item.isSupport ? ' (支援)' : ''}`,
      item.speaker ? `講員：${item.speaker}` : '',
      '提醒：聚會前 40 分鐘準時抵達導播室／舞台就位試機。'
    ].filter(Boolean).join('\\n');

    lines.push(
      'BEGIN:VEVENT',
      `UID:blackteam-${item.iso}-${item.serviceId}-${i}@blackteam.schedule`,
      `DTSTAMP:${nowStamp}`,
      `DTSTART;TZID=Asia/Taipei:${startLocal}`,
      `DTEND;TZID=Asia/Taipei:${endLocal}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${desc}`,
      'BEGIN:VALARM',
      'TRIGGER:-PT60M',
      'ACTION:DISPLAY',
      `DESCRIPTION:BLACK TEAM 服事提醒：${summary}`,
      'END:VALARM',
      'END:VEVENT'
    );
  });

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function isInAppBrowser() {
  return /Line|FBAN|FBAV|Instagram|MicroMessenger/i.test(navigator.userAgent || '');
}

function isIOSDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

async function triggerICSDownload(icsText, filename) {
  if (isInAppBrowser()) {
    showToast('請點右下角「⋯」選擇「以 Safari / 預設瀏覽器開啟」即可一鍵匯入行事曆！');
    return;
  }

  const dataUri = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(icsText);

  // 1. iOS Safari: navigating directly to data:text/calendar pops up native Apple Calendar "加入全部" dialog immediately
  if (isIOSDevice()) {
    window.location.href = dataUri;
    return;
  }

  // 2. Android / Mobile browsers supporting Web Share with .ics file
  try {
    const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
    const file = new File([blob], filename, { type: 'text/calendar' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: filename.replace('.ics', '')
      });
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }

  // 3. Desktop & standard Android Chrome download fallback
  const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.setAttribute('download', filename);
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    if (a.parentNode) document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

function downloadSingleCalendarICS(idx) {
  const items = window._currentMyScheduleItems || [];
  const volName = window._currentMyScheduleVolName || '義工';
  const item = items[idx];
  if (!item) return;
  const ics = generateICSContent([item], volName);
  triggerICSDownload(ics, `BLACK_TEAM_${item.iso}_${item.serviceName}.ics`);
  if (!isInAppBrowser()) {
    showToast('正在開啟 Apple 行事曆...');
  }
}

// Batch 3-Month Import Parser & Modal Controls
let parsedBatchEntries = [];

function openBatchImportModal() {
  document.getElementById('batchImportModal').classList.remove('hidden');
  previewBatchImport();
}

function closeBatchImportModal() {
  document.getElementById('batchImportModal').classList.add('hidden');
}

function fillBatchImportSample() {
  const sample = [
    '12/6 講員：張牧師',
    '歌單：',
    '1. 恩典之路 https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    '2. 滿有能力 https://youtu.be/example2',
    '',
    '12/13',
    '週六講員：李傳道 / 週日講員：王牧師',
    '歌單：',
    '1. 奇異恩典 https://youtu.be/example3',
    '2. 榮耀歸於真神 https://youtu.be/example4',
    '',
    '1/3 講員：陳牧師',
    '歌單：',
    '1. 新的事將要成就 https://youtu.be/example5'
  ].join('\n');
  document.getElementById('batchImportTextarea').value = sample;
  previewBatchImport();
}

function resolveSmartYear(monthNum, explicitYear) {
  if (explicitYear) return Number(explicitYear);
  // If currently viewing late year (e.g. Oct-Dec) and pasted month is Jan-Apr, assume next year
  if (currentMonth >= 9 && monthNum <= 4) {
    return currentYear + 1;
  }
  return currentYear;
}

function parseBatchImportText(rawText) {
  const lines = rawText.split('\n');
  const blocks = [];
  let currentBlock = null;

  // Match a date header line like "12/6", "2026/12/6", "12/06 講員：XXX", "12月6日 講員：XXX"
  const dateHeaderRegex = /^(?:【)?(?:(\d{4})[\/\-年])?(\d{1,2})[\/\-月](\d{1,2})日?(?:\([六日]\))?(?:】)?(.*)$/;

  lines.forEach(rawLine => {
    const line = rawLine.trim();
    if (!line) return;

    const m = line.match(dateHeaderRegex);
    // Ensure it's not a numbered song like "1. 恩典之路" (which has a dot, not / or - or 月)
    if (m && !/^\d+\./.test(line)) {
      if (currentBlock) blocks.push(currentBlock);
      const expYear = m[1] ? Number(m[1]) : null;
      const month = Number(m[2]);
      const day = Number(m[3]);
      const year = resolveSmartYear(month, expYear);
      const dt = new Date(year, month - 1, day);
      const dow = dt.getDay(); // 6 = Sat, 0 = Sun
      const srvId = dow === 6 ? 'sat_night' : 'sun_am';
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const keys = getWeekendSlotKeys(srvId, iso);

      currentBlock = {
        displayDate: `${year}/${month}/${day}`,
        keys,
        speakers: { sat_night: null, sun_am: null, sun_pm: null },
        songs: []
      };

      const rest = (m[4] || '').trim();
      if (rest) {
        extractSpeakersFromLine(rest, currentBlock);
      }
      return;
    }

    if (!currentBlock) return;

    // Check if line specifies speakers
    if (/講員/.test(line)) {
      extractSpeakersFromLine(line, currentBlock);
      return;
    }

    // Ignore pure "歌單：" label line
    if (/^歌單[:：]?$/.test(line)) {
      return;
    }

    // Check if line is ONLY a URL (attach to previous song if missing URL)
    if (/^https?:\/\/\S+$/i.test(line)) {
      if (currentBlock.songs.length > 0 && !currentBlock.songs[currentBlock.songs.length - 1].url) {
        currentBlock.songs[currentBlock.songs.length - 1].url = line;
      }
      return;
    }

    // Otherwise parse as a song line (strip "歌單：" prefix if inline)
    let songLine = line.replace(/^歌單[:：]\s*/, '');
    const urlMatch = songLine.match(/(https?:\/\/\S+)/i);
    const url = urlMatch ? urlMatch[1] : '';
    let title = url ? songLine.replace(url, '') : songLine;
    title = title.replace(/^[\d]+[\.、\)\s]+/, '').replace(/^[•\-\*]\s*/, '').replace(/[|｜\s]+$/, '').trim();
    if (title) {
      currentBlock.songs.push({ title, url });
    }
  });

  if (currentBlock) blocks.push(currentBlock);
  return blocks;
}

function extractSpeakersFromLine(text, block) {
  // Split by "/" or "／" in case multiple service speakers are on one line
  const segments = text.split(/[\/／]/);
  segments.forEach(seg => {
    const s = seg.trim();
    const satM = s.match(/(?:週六|晚堂)講員[:：]\s*(.+)/);
    if (satM) {
      block.speakers.sat_night = satM[1].trim();
      return;
    }
    const sunAmM = s.match(/(?:週日上午|上午堂)講員[:：]\s*(.+)/);
    if (sunAmM) {
      block.speakers.sun_am = sunAmM[1].trim();
      return;
    }
    const sunPmM = s.match(/(?:週日下午|下午堂)講員[:：]\s*(.+)/);
    if (sunPmM) {
      block.speakers.sun_pm = sunPmM[1].trim();
      return;
    }
    const sunAllM = s.match(/週日講員[:：]\s*(.+)/);
    if (sunAllM) {
      block.speakers.sun_am = sunAllM[1].trim();
      block.speakers.sun_pm = sunAllM[1].trim();
      return;
    }
    const genM = s.match(/講員[:：]\s*(.+)/);
    if (genM) {
      const spk = genM[1].trim();
      block.speakers.sat_night = spk;
      block.speakers.sun_am = spk;
      block.speakers.sun_pm = spk;
    }
  });
}

function previewBatchImport() {
  const raw = document.getElementById('batchImportTextarea').value;
  parsedBatchEntries = parseBatchImportText(raw);
  const countEl = document.getElementById('batchPreviewCount');
  const listEl = document.getElementById('batchPreviewList');

  if (parsedBatchEntries.length === 0) {
    countEl.textContent = '尚未偵測到日期';
    listEl.innerHTML = '<div class="py-3 text-center text-[11px] text-zinc-600">請輸入包含日期（例如 12/6）的文字</div>';
    return;
  }

  countEl.textContent = `已解析 ${parsedBatchEntries.length} 個週末場次`;
  listEl.innerHTML = parsedBatchEntries.map(b => {
    const spkParts = [];
    if (b.speakers.sat_night && b.speakers.sat_night === b.speakers.sun_am && b.speakers.sun_am === b.speakers.sun_pm) {
      spkParts.push(`三場講員：${escapeHtml(b.speakers.sat_night)}`);
    } else {
      if (b.speakers.sat_night) spkParts.push(`週六：${escapeHtml(b.speakers.sat_night)}`);
      if (b.speakers.sun_am) spkParts.push(`上午：${escapeHtml(b.speakers.sun_am)}`);
      if (b.speakers.sun_pm) spkParts.push(`下午：${escapeHtml(b.speakers.sun_pm)}`);
    }
    const songSummary = b.songs.length > 0
      ? b.songs.map(s => `${escapeHtml(s.title)}${s.url ? ' 🔗' : ''}`).join('、')
      : '無歌單';

    return `
      <div class="p-2 rounded-lg bg-zinc-900/90 border border-zinc-800 space-y-0.5">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-amber-400">${b.displayDate} 週末三場</span>
          <span class="text-[11px] text-zinc-300">${spkParts.join(' / ') || '未指定講員'}</span>
        </div>
        <div class="text-[11px] text-zinc-400 truncate">歌單 (${b.songs.length}首)：${songSummary}</div>
      </div>
    `;
  }).join('');
}

function applyBatchImport() {
  if (parsedBatchEntries.length === 0) {
    showToast('沒有可匯入的資料，請先貼上內容');
    return;
  }

  parsedBatchEntries.forEach(b => {
    if (b.speakers.sat_night !== null) state.speakers[b.keys.satKey] = b.speakers.sat_night;
    if (b.speakers.sun_am !== null) state.speakers[b.keys.sunAmKey] = b.speakers.sun_am;
    if (b.speakers.sun_pm !== null) state.speakers[b.keys.sunPmKey] = b.speakers.sun_pm;

    if (b.songs.length > 0) {
      state.songs[b.keys.weekendKey] = b.songs;
    }
  });

  saveState();
  closeBatchImportModal();
  renderScheduleTables();
  showToast(`已成功批次更新 ${parsedBatchEntries.length} 個週末的講員與歌單！`);
}

function updateDeadlinePreview(srvId) {
  const nowDt = new Date();
  const thisM = nowDt.getMonth() + 1;
  const nextM = thisM === 12 ? 1 : thisM + 1;
  const d = document.getElementById(`dl_day_${srvId}`).value;
  const h = String(document.getElementById(`dl_hr_${srvId}`).value).padStart(2, '0');
  const m = String(document.getElementById(`dl_min_${srvId}`).value).padStart(2, '0');
  const el = document.getElementById(`dl_preview_${srvId}`);
  if (el) el.textContent = `範例：${thisM}/${d} ${h}:${m} 截止登記 ${nextM} 月份劃休`;
}

function saveDeadlineRules() {
  SERVICES.forEach(srv => {
    state.deadlineRules[srv.id] = {
      enabled: document.getElementById(`dl_en_${srv.id}`).checked,
      monthOffset: -1,
      day: Number(document.getElementById(`dl_day_${srv.id}`).value),
      hour: Number(document.getElementById(`dl_hr_${srv.id}`).value),
      minute: Number(document.getElementById(`dl_min_${srv.id}`).value)
    };
  });
  saveState();
  renderBlackoutTab();
  showToast('已儲存各堂截止日設定');
}

// Populate Volunteer Dropdowns
function syncVolunteerDropdowns() {
  const selects = [
    { id: 'supportVolunteerSelect', placeholder: '-- 選擇我的名字 --' },
    { id: 'blackoutVolunteerSelect', placeholder: '-- 請選擇您的名字 --' },
    { id: 'myScheduleSelect', placeholder: '-- 請選擇姓名 --' }
  ];
  selects.forEach(s => {
    const el = document.getElementById(s.id);
    const prev = el.value;
    el.innerHTML = `<option value="">${s.placeholder}</option>` +
      state.volunteers.map(v => `<option value="${escapeAttr(v.id)}">${escapeHtml(v.name)}</option>`).join('');
    if (state.volunteers.some(v => v.id === prev)) {
      el.value = prev;
    }
  });
}

function onSupportVolunteerChange() {
  renderScheduleTables();
}

// Embedded + Optional Override Supabase Sync
// The page CSP (connect-src) only allows the embedded project, so a local override is honoured
// only when it points at that same project (e.g. testing a rotated publishable key).
// Using another Supabase project requires changing EMBEDDED_SB_URL *and* the CSP meta tag in index.html.
function isAllowedSupabaseUrl(url) {
  const safe = safeHttpsUrl(String(url || ''));
  if (!safe) return false;
  try {
    return new URL(safe).origin === new URL(EMBEDDED_SB_URL).origin;
  } catch (e) {
    return false;
  }
}

function getActiveSupabaseConfig() {
  try {
    const cfg = JSON.parse(localStorage.getItem(SB_CONFIG_KEY) || '{}');
    if (cfg && cfg.url && cfg.key) {
      if (isAllowedSupabaseUrl(cfg.url)) return { url: cfg.url, key: cfg.key };
      console.warn('Ignoring custom Supabase config: URL is not allowed by the page Content-Security-Policy.');
    }
  } catch (e) {}
  if (EMBEDDED_SB_URL && EMBEDDED_SB_KEY) {
    return { url: EMBEDDED_SB_URL, key: EMBEDDED_SB_KEY };
  }
  return {};
}

function initSupabaseFromStorage() {
  try {
    const cfg = getActiveSupabaseConfig();
    if (cfg.url && cfg.key && window.supabase) {
      supabaseClient = window.supabase.createClient(cfg.url, cfg.key);
      // Restore admin session on load and follow sign-in / sign-out / token refresh.
      // Supabase calls are deferred out of the callback to avoid auth lock deadlocks.
      const client = supabaseClient;
      client.auth.onAuthStateChange((event, session) => {
        if (client !== supabaseClient) return;
        setTimeout(() => {
          if (!session) {
            setAdminState(null, false);
          } else {
            refreshAdminStatus(session);
          }
        }, 0);
      });
      pullStateFromSupabase();
      subscribeSupabaseRealtime();
    }
  } catch (e) {}
}

async function pullStateFromSupabase() {
  if (!supabaseClient) return;
  try {
    const { data, error } = await supabaseClient
      .from('blackteam_store')
      .select('payload')
      .eq('id', 'main')
      .single();
    if (!error && data && data.payload) {
      state = normalizeState(data.payload);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      updateSyncBadge(true);
      renderAll();
    } else if (error && error.code === 'PGRST116' && isAdmin) {
      await pushStateToSupabase();
      updateSyncBadge(true);
    }
  } catch (e) {}
}

// Writes the full shared state. Only for authenticated admins (also enforced by RLS).
async function pushStateToSupabase() {
  if (!supabaseClient || !isAdmin) return false;
  try {
    const payload = JSON.parse(JSON.stringify(state));
    FORBIDDEN_STATE_KEYS.forEach(k => { delete payload[k]; });
    const { error } = await supabaseClient
      .from('blackteam_store')
      .upsert({ id: 'main', payload, updated_at: new Date().toISOString() });
    if (error) {
      showToast('雲端儲存失敗，請重新登入或稍後再試');
      return false;
    }
    updateSyncBadge(true);
    return true;
  } catch (e) {
    showToast('雲端儲存失敗，請稍後再試');
    return false;
  }
}

function subscribeSupabaseRealtime() {
  if (!supabaseClient) return;
  supabaseClient
    .channel('blackteam-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'blackteam_store', filter: 'id=eq.main' }, payload => {
      if (payload.new && payload.new.payload) {
        state = normalizeState(payload.new.payload);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        renderAll();
      }
    })
    .subscribe();
}

function updateSyncBadge(connected) {
  // Badge hidden per clean header layout
}

function saveSupabaseConfig() {
  const url = document.getElementById('sbUrlInput').value.trim();
  const key = document.getElementById('sbKeyInput').value.trim();
  if (!url || !key) {
    showToast('請填寫完整的 URL 與 Anon Key');
    return;
  }
  localStorage.setItem(SB_CONFIG_KEY, JSON.stringify({ url, key }));
  initSupabaseFromStorage();
  showToast('已嘗試連線雲端資料庫');
}

function disconnectSupabase() {
  localStorage.removeItem(SB_CONFIG_KEY);
  supabaseClient = null;
  updateSyncBadge(false);
  showToast('已中斷雲端連線，改為本機儲存');
}

function copySupabaseSql() {
  // Table + RLS setup lives in supabase/migrations/*_secure_rls.sql (see SECURITY_MIGRATION.md).
  showToast('請使用專案中的 supabase/migrations 安全設定 SQL（詳見 SECURITY_MIGRATION.md）');
}

// escapeHtml / escapeAttr / safeHttpsUrl live in js/security.js (loaded before this file).

// ===== Event delegation (no inline on* handlers, so the CSP can use script-src 'self') =====
// Markup uses data-action (click), data-change (change), data-input (input) and data-enter (Enter key),
// with optional data-args = JSON array of arguments. Values are never evaluated as code; only
// functions in the allow-lists below can be called.
function actionArgs(...args) {
  return escapeAttr(JSON.stringify(args));
}

function readActionArgs(el) {
  const raw = el.getAttribute('data-args');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function focusAdminSecretInput() {
  document.getElementById('adminSecretInput').focus();
}

function removeSpecialRoleRow(btn) {
  const row = btn.closest('.sp-role-row');
  if (row) row.remove();
}

// Called as fn(...data-args)
const CLICK_ACTIONS = {
  openAdminModal, closeAdminModal, submitAdminLogin,
  changeMonth, resetToTodayMonth, switchTab, jumpToNextMonth,
  autoScheduleMonth, clearMonthSchedule, exportScheduleImage,
  openBatchImportModal, closeBatchImportModal, fillBatchImportSample, applyBatchImport,
  openLineReminderModal, closeLineReminderModal, copyReminderText,
  toggleRulesCollapse, toggleEditRules, cancelEditRules, saveRules,
  setServiceFilter, syncSpeakerToWeekend, toggleVolunteerSupport, toggleBlackout,
  openSongModal, closeSongModal, addSongEditorRow, saveWorshipSongs,
  openSpecialEventModal, closeSpecialEventModal, addSpecialRoleRow, saveSpecialEvent,
  deleteSpecialEvent, toggleSpecialSlotSupport,
  closeImagePreviewModal, shareExportedImageToAlbum, downloadExportedImageFallback,
  loadPendingRequests, approveRequest, rejectRequest,
  saveVolunteer, resetVolunteerForm, editVolunteer, deleteVolunteer,
  saveServiceTimes, saveServiceLeaders, saveDeadlineRules,
  downloadSingleCalendarICS
};
// Called as fn(element) – handlers that work on the clicked row
const ELEMENT_ACTIONS = { searchSongOnYouTube, removeSongEditorRow, removeSpecialRoleRow };
// Called as fn(...data-args, element.value)
const CHANGE_ACTIONS = {
  onSupportVolunteerChange, renderBlackoutGrid, renderMySchedule, updateReminderText,
  updateSpeaker, assignSlot, assignSpecialSlot, updateDeadlinePreview
};
const INPUT_ACTIONS = { previewBatchImport };
const ENTER_ACTIONS = { focusAdminSecretInput, submitAdminLogin };

function own(map, name) {
  return name && Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null;
}

function installEventDelegation() {
  document.addEventListener('click', ev => {
    const el = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el || el.disabled) return;
    const name = el.getAttribute('data-action');
    const elFn = own(ELEMENT_ACTIONS, name);
    if (elFn) { elFn(el); return; }
    const fn = own(CLICK_ACTIONS, name);
    if (fn) fn(...readActionArgs(el));
  });
  document.addEventListener('change', ev => {
    const el = ev.target && ev.target.closest ? ev.target.closest('[data-change]') : null;
    if (!el) return;
    const fn = own(CHANGE_ACTIONS, el.getAttribute('data-change'));
    if (fn) fn(...readActionArgs(el), el.value);
  });
  document.addEventListener('input', ev => {
    const el = ev.target && ev.target.closest ? ev.target.closest('[data-input]') : null;
    if (!el) return;
    const fn = own(INPUT_ACTIONS, el.getAttribute('data-input'));
    if (fn) fn(...readActionArgs(el));
  });
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter') return;
    const el = ev.target && ev.target.closest ? ev.target.closest('[data-enter]') : null;
    if (!el) return;
    const fn = own(ENTER_ACTIONS, el.getAttribute('data-enter'));
    if (fn) fn(...readActionArgs(el));
  });
}

function renderAll() {
  document.getElementById('currentMonthLabel').textContent = `${currentYear}年 ${currentMonth}月`;
  renderServiceFilterBar();
  syncVolunteerDropdowns();
  renderRules();
  renderScheduleTables();
  renderBlackoutTab();
  renderMySchedule();
  renderManageTab();
  renderPendingRequests();
}

// Boot
installEventDelegation();
updateAdminUI();
renderAll();
initSupabaseFromStorage();
