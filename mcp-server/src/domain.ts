// Pure domain logic for the BLACK TEAM state JSON.
// Constants and rules mirror js/app.js (ROLES, SERVICE_ROLES, SERVICES, slot keys,
// applyRequestToState, autoScheduleMonth). Keep them in sync when the site changes.

export const ROLES = [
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
] as const;

export const SERVICE_IDS = ['sat_night', 'sun_am', 'sun_pm'] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];

export const SERVICE_ROLES: Record<ServiceId, readonly string[]> = {
  sat_night: ROLES,
  sun_am: ROLES,
  sun_pm: ['控場', '導播', 'CAM2', '靜態攝影', 'PPR']
};

export const SERVICES: ReadonlyArray<{ id: ServiceId; name: string }> = [
  { id: 'sat_night', name: '週六晚堂' },
  { id: 'sun_am', name: '週日上午堂' },
  { id: 'sun_pm', name: '週日下午堂' }
];

export const REQUEST_TYPES = ['blackout', 'support', 'special_support'] as const;
export const REQUEST_ACTIONS: Record<string, readonly string[]> = {
  blackout: ['add', 'remove'],
  support: ['claim', 'unclaim'],
  special_support: ['claim', 'unclaim']
};

export interface Volunteer {
  id: string;
  name: string;
  services: string[];
  roles: string[];
}

export interface Assignment {
  volId: string;
  isSupport?: boolean;
}

export interface SpecialSlot {
  role?: string;
  volId?: string;
  isSupport?: boolean;
}

export interface SpecialEvent {
  id: string;
  title?: string;
  date?: string;
  timeNote?: string;
  leader?: string;
  slots?: SpecialSlot[];
}

export interface AppState {
  rules: string;
  serviceLeaders: Record<string, string>;
  serviceTimes: Record<string, { start: string; end: string }>;
  deadlineRules: Record<string, { enabled: boolean; monthOffset?: number; day: number; hour: number; minute: number }>;
  volunteers: Volunteer[];
  blackouts: Record<string, Record<string, string[]>>;
  schedules: Record<string, Record<string, Record<string, Assignment | null | undefined>>>;
  speakers: Record<string, string>;
  songs: Record<string, Array<{ title?: string; url?: string }>>;
  specialEvents: Record<string, SpecialEvent[]>;
  [key: string]: unknown;
}

export interface VolunteerRequest {
  id: string;
  created_at?: string | null;
  request_type: string;
  volunteer_id: string;
  slot_key: string;
  action: string;
  note?: string | null;
  status?: string;
}

const DEFAULT_STATE: AppState = {
  rules: '',
  serviceLeaders: { sat_night: '', sun_am: '', sun_pm: '' },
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
  volunteers: [],
  blackouts: {},
  schedules: {},
  speakers: {},
  songs: {},
  specialEvents: {}
};

// Keys whose *names* look like secrets. They are stripped from anything we expose
// and never written back. ('admin' + 'Password' is the legacy key; see the migration.)
const SECRET_KEY_RE = /pass(word|wd)?|secret|token|api[_-]?key|credential|private[_-]?key/i;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

/** Deep copy that drops password-like keys at any depth. */
export function sanitize<T>(value: T): T {
  if (Array.isArray(value)) return value.map(v => sanitize(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretKey(k)) continue;
      out[k] = sanitize(v);
    }
    return out as T;
  }
  return value;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Same merge rules as normalizeState() in js/app.js, plus top-level secret-key removal. */
export function normalizeState(parsed: unknown): AppState {
  const src: Record<string, unknown> = isObj(parsed) ? { ...parsed } : {};
  for (const k of Object.keys(src)) if (isSecretKey(k)) delete src[k];
  const base = JSON.parse(JSON.stringify(DEFAULT_STATE)) as AppState;
  const state = {
    ...base,
    ...src,
    serviceLeaders: { ...base.serviceLeaders, ...(isObj(src.serviceLeaders) ? src.serviceLeaders : {}) },
    serviceTimes: { ...base.serviceTimes, ...(isObj(src.serviceTimes) ? src.serviceTimes : {}) },
    deadlineRules: { ...base.deadlineRules, ...(isObj(src.deadlineRules) ? src.deadlineRules : {}) },
    specialEvents: { ...(isObj(src.specialEvents) ? src.specialEvents : {}) }
  } as AppState;
  if (!Array.isArray(state.volunteers)) state.volunteers = [];
  for (const k of ['blackouts', 'schedules', 'speakers', 'songs'] as const) {
    if (!isObj(state[k])) (state as Record<string, unknown>)[k] = {};
  }
  if (typeof state.rules !== 'string') state.rules = '';
  return state;
}

export function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function isoOf(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Dates (YYYY-MM-DD) of a service in the month: Saturdays for sat_night, Sundays otherwise. */
export function serviceDates(serviceId: ServiceId, year: number, month: number): string[] {
  const targetDay = serviceId === 'sat_night' ? 6 : 0;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const out: string[] = [];
  for (let d = 1; d <= days; d++) {
    if (new Date(Date.UTC(year, month - 1, d)).getUTCDay() === targetDay) out.push(isoOf(year, month, d));
  }
  return out;
}

function addDaysIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return isoOf(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Shared song key of a weekend (same as getWeekendSlotKeys().weekendKey). */
export function weekendKey(serviceId: ServiceId, iso: string): string {
  return `weekend_${serviceId === 'sat_night' ? addDaysIso(iso, 1) : iso}`;
}

export function parseServiceSlotKey(slotKey: string): { serviceId: ServiceId; iso: string; monthKey: string } | null {
  const m = /^(sat_night|sun_am|sun_pm)_(\d{4}-\d{2}-\d{2})$/.exec(String(slotKey || ''));
  return m ? { serviceId: m[1] as ServiceId, iso: m[2], monthKey: m[2].slice(0, 7) } : null;
}

function serviceName(id: string): string {
  return SERVICES.find(s => s.id === id)?.name ?? id;
}

export function volunteerName(state: AppState, volId: string | undefined | null): string | null {
  if (!volId) return null;
  const v = state.volunteers.find(x => x && x.id === volId);
  return v ? String(v.name) : null;
}

/** Public volunteer fields only (explicit allowlist, so no contact data can leak). */
export function publicVolunteer(v: Volunteer) {
  return {
    id: String(v.id),
    name: String(v.name),
    roles: Array.isArray(v.roles) ? v.roles.map(String) : [],
    services: Array.isArray(v.services) ? v.services.map(String) : []
  };
}

export type ResolveResult =
  | { ok: true; volunteer: Volunteer }
  | { ok: false; error: string; candidates?: Array<{ id: string; name: string }> };

/** Resolve by exact id, exact name, case-insensitive name, then a unique partial match. */
export function resolveVolunteer(state: AppState, query: string): ResolveResult {
  const q = query.trim();
  const list = state.volunteers.filter(v => v && typeof v.id === 'string');
  const byId = list.find(v => v.id === q);
  if (byId) return { ok: true, volunteer: byId };
  const exact = list.filter(v => String(v.name).trim() === q);
  if (exact.length === 1) return { ok: true, volunteer: exact[0] };
  const lower = q.toLowerCase();
  const ci = exact.length > 1 ? exact : list.filter(v => String(v.name).trim().toLowerCase() === lower);
  if (ci.length === 1) return { ok: true, volunteer: ci[0] };
  const partial = ci.length > 1 ? ci : list.filter(v => String(v.name).toLowerCase().includes(lower));
  if (partial.length === 1) return { ok: true, volunteer: partial[0] };
  if (partial.length > 1) {
    return {
      ok: false,
      error: `找到多位符合「${q}」的義工，請改用 ID 指定`,
      candidates: partial.slice(0, 20).map(v => ({ id: v.id, name: String(v.name) }))
    };
  }
  return { ok: false, error: `名單中找不到義工「${q}」` };
}

function selectedServices(service?: ServiceId) {
  return SERVICES.filter(s => !service || s.id === service);
}

export function getMonthSchedule(state: AppState, year: number, month: number, service?: ServiceId) {
  const mKey = monthKey(year, month);
  const monthSched = state.schedules[mKey] || {};
  const services = selectedServices(service).map(srv => {
    const roles = SERVICE_ROLES[srv.id];
    const slots = serviceDates(srv.id, year, month).map(iso => {
      const slotKey = `${srv.id}_${iso}`;
      const day = monthSched[slotKey] || {};
      const assignments = roles.map(role => {
        const e = day[role];
        return e && e.volId
          ? { role, volunteerId: e.volId, volunteerName: volunteerName(state, e.volId), isSupport: !!e.isSupport }
          : { role, volunteerId: null, volunteerName: null, isSupport: false };
      });
      const wk = weekendKey(srv.id, iso);
      const songs = (state.songs[wk] || state.songs[slotKey] || []).map(s => ({ title: String(s?.title ?? ''), url: String(s?.url ?? '') }));
      return {
        slotKey,
        date: iso,
        speaker: state.speakers[slotKey] || '',
        songs,
        assignments,
        unfilledRoles: assignments.filter(a => !a.volunteerId).map(a => a.role)
      };
    });
    return {
      id: srv.id,
      name: srv.name,
      time: state.serviceTimes[srv.id] || null,
      leaders: state.serviceLeaders[srv.id] || '',
      roles: [...roles],
      slots
    };
  });
  const specialEvents = service ? [] : (state.specialEvents[mKey] || []).map(ev => describeSpecialEvent(state, ev));
  return { month: mKey, services, specialEvents };
}

function describeSpecialEvent(state: AppState, ev: SpecialEvent) {
  return {
    id: String(ev.id),
    title: String(ev.title ?? ''),
    date: String(ev.date ?? ''),
    timeNote: String(ev.timeNote ?? ''),
    leader: String(ev.leader ?? ''),
    slots: (ev.slots || []).map((sl, index) => ({
      index,
      role: String(sl?.role ?? ''),
      volunteerId: sl?.volId || null,
      volunteerName: volunteerName(state, sl?.volId),
      isSupport: !!sl?.isSupport
    }))
  };
}

export function getVolunteerSchedule(state: AppState, vol: Volunteer, year: number, month: number) {
  const mKey = monthKey(year, month);
  const monthSched = state.schedules[mKey] || {};
  const monthBlackouts = state.blackouts[mKey] || {};
  const assignments: Array<Record<string, unknown>> = [];
  const blackouts: Array<Record<string, unknown>> = [];
  for (const srv of SERVICES) {
    for (const iso of serviceDates(srv.id, year, month)) {
      const slotKey = `${srv.id}_${iso}`;
      const day = monthSched[slotKey] || {};
      for (const role of ROLES) {
        const e = day[role];
        if (e && e.volId === vol.id) {
          assignments.push({
            date: iso,
            service: srv.id,
            serviceName: srv.name,
            time: state.serviceTimes[srv.id] || null,
            role,
            isSupport: !!e.isSupport,
            speaker: state.speakers[slotKey] || ''
          });
        }
      }
      if ((monthBlackouts[slotKey] || []).includes(vol.id)) {
        blackouts.push({ date: iso, service: srv.id, serviceName: srv.name });
      }
    }
  }
  for (const ev of state.specialEvents[mKey] || []) {
    (ev.slots || []).forEach((sl, index) => {
      if (sl && sl.volId === vol.id) {
        assignments.push({
          date: String(ev.date ?? ''),
          service: 'special',
          serviceName: `特別聚會：${String(ev.title ?? '')}`,
          timeNote: String(ev.timeNote ?? ''),
          role: String(sl.role ?? ''),
          isSupport: !!sl.isSupport,
          specialEventId: String(ev.id),
          slotIndex: index
        });
      }
    });
  }
  assignments.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { month: mKey, volunteer: publicVolunteer(vol), assignments, blackouts };
}

export function getDeadline(state: AppState, serviceId: ServiceId, year: number, month: number, now = new Date()) {
  const rule = state.deadlineRules[serviceId];
  if (!rule || !rule.enabled) return { enabled: false, deadline: null, locked: false };
  const prev = new Date(Date.UTC(year, month - 2, 1));
  const dY = prev.getUTCFullYear();
  const dM = prev.getUTCMonth() + 1;
  const maxDay = new Date(Date.UTC(dY, dM, 0)).getUTCDate();
  const day = Math.min(Number(rule.day), maxDay);
  // The site evaluates the deadline in the visitor's local time zone (Asia/Taipei in practice).
  const deadline = `${isoOf(dY, dM, day)} ${String(rule.hour).padStart(2, '0')}:${String(rule.minute).padStart(2, '0')}`;
  const localDeadline = new Date(dY, dM - 1, day, Number(rule.hour), Number(rule.minute), 59);
  return { enabled: true, deadline, locked: localDeadline.getTime() <= now.getTime() };
}

export function getBlackouts(state: AppState, year: number, month: number) {
  const mKey = monthKey(year, month);
  const monthBlackouts = state.blackouts[mKey] || {};
  const services = SERVICES.map(srv => ({
    id: srv.id,
    name: srv.name,
    registration: getDeadline(state, srv.id, year, month),
    slots: serviceDates(srv.id, year, month).map(iso => {
      const slotKey = `${srv.id}_${iso}`;
      const ids = Array.isArray(monthBlackouts[slotKey]) ? monthBlackouts[slotKey] : [];
      return {
        slotKey,
        date: iso,
        volunteers: ids.map(id => ({ id, name: volunteerName(state, id) }))
      };
    })
  }));
  return { month: mKey, services };
}

export function getRules(state: AppState) {
  return {
    rules: state.rules,
    services: SERVICES.map(s => ({
      id: s.id,
      name: s.name,
      time: state.serviceTimes[s.id] || null,
      leaders: state.serviceLeaders[s.id] || '',
      roles: [...SERVICE_ROLES[s.id]],
      blackoutDeadlineRule: state.deadlineRules[s.id] || null
    }))
  };
}

function findSpecialSlot(state: AppState, reqSlotKey: string) {
  const [eventId, idxStr] = String(reqSlotKey).split('|');
  const idx = Number(idxStr);
  if (!eventId || !Number.isInteger(idx)) return null;
  for (const list of Object.values(state.specialEvents || {})) {
    const ev = (list || []).find(e => e && e.id === eventId);
    if (ev && ev.slots && ev.slots[idx]) return { ev, slot: ev.slots[idx] };
  }
  return null;
}

/** Human readable request summary (same wording as describeRequest() in js/app.js). */
export function describeRequest(state: AppState, r: VolunteerRequest) {
  const name = volunteerName(state, r.volunteer_id);
  const who = name ?? `${r.note || '未知義工'}（名單中找不到）`;
  const when = (slotKey: string) => {
    const p = parseServiceSlotKey(slotKey);
    return p ? `${Number(p.iso.slice(5, 7))}/${Number(p.iso.slice(8, 10))} ${serviceName(p.serviceId)}` : slotKey;
  };
  let what: string;
  if (r.request_type === 'blackout') {
    what = `${r.action === 'add' ? '劃休' : '取消劃休'}：${when(r.slot_key)}`;
  } else if (r.request_type === 'support') {
    const [slotKey, role] = String(r.slot_key).split('|');
    what = `${r.action === 'claim' ? '認領支援' : '取消支援'}：${when(slotKey)} ${role || ''}`;
  } else if (r.request_type === 'special_support') {
    const found = findSpecialSlot(state, r.slot_key);
    const w = found ? `${found.ev.title || '特別聚會'} ${found.ev.date || ''} ${found.slot.role || ''}` : r.slot_key;
    what = `${r.action === 'claim' ? '認領支援' : '取消支援'}（特別聚會）：${w}`;
  } else {
    what = `${r.request_type} ${r.action} ${r.slot_key}`;
  }
  return { who, what };
}

/** Applies an approved request to state (port of applyRequestToState). Returns '' or an error. */
export function applyRequestToState(state: AppState, r: VolunteerRequest): string {
  const vol = state.volunteers.find(v => v && v.id === r.volunteer_id);
  if (!vol) return '名單中找不到此義工';
  if (!REQUEST_ACTIONS[r.request_type]?.includes(r.action)) return '不支援的申請類型';
  if (r.request_type === 'blackout') {
    const p = parseServiceSlotKey(r.slot_key);
    if (!p) return '場次資料格式錯誤';
    if (!state.blackouts[p.monthKey]) state.blackouts[p.monthKey] = {};
    const arr = Array.isArray(state.blackouts[p.monthKey][r.slot_key]) ? state.blackouts[p.monthKey][r.slot_key] : [];
    const has = arr.includes(vol.id);
    if (r.action === 'add' && !has) arr.push(vol.id);
    if (r.action === 'remove' && has) arr.splice(arr.indexOf(vol.id), 1);
    state.blackouts[p.monthKey][r.slot_key] = arr;
    return '';
  }
  if (r.request_type === 'support') {
    const [slotKey, role] = String(r.slot_key).split('|');
    const p = parseServiceSlotKey(slotKey);
    if (!p || !SERVICE_ROLES[p.serviceId].includes(role)) return '場次或崗位資料錯誤';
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
    const found = findSpecialSlot(state, r.slot_key);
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

/** Sets or clears one regular-service assignment. Returns '' or an error message. */
export function setAssignment(
  state: AppState,
  args: { service: ServiceId; date: string; role: string; volunteerId: string | null; isSupport: boolean }
): string {
  const { service, date, role, volunteerId, isSupport } = args;
  const [y, m] = date.split('-').map(Number);
  if (!serviceDates(service, y, m).includes(date)) return `${date} 不是${serviceName(service)}的聚會日期`;
  if (!SERVICE_ROLES[service].includes(role)) return `${serviceName(service)}沒有「${role}」崗位`;
  const mKey = monthKey(y, m);
  const slotKey = `${service}_${date}`;
  if (!state.schedules[mKey]) state.schedules[mKey] = {};
  if (!state.schedules[mKey][slotKey]) state.schedules[mKey][slotKey] = {};
  const day = state.schedules[mKey][slotKey];
  if (volunteerId === null) {
    delete day[role];
    return '';
  }
  const vol = state.volunteers.find(v => v && v.id === volunteerId);
  if (!vol) return '名單中找不到此義工';
  for (const [r, e] of Object.entries(day)) {
    if (r !== role && e && e.volId === vol.id) return `${vol.name} 在同一場已擔任「${r}」`;
  }
  day[role] = { volId: vol.id, isSupport };
  return '';
}

/**
 * Dry-run of autoScheduleMonth(): fills only empty roles, never writes.
 * The site breaks ties randomly; the preview breaks ties by volunteer list order.
 */
export function previewAutoSchedule(state: AppState, year: number, month: number) {
  const mKey = monthKey(year, month);
  const existing = state.schedules[mKey] || {};
  const monthBlackout = state.blackouts[mKey] || {};
  const volunteers = state.volunteers.filter(v => v && typeof v.id === 'string');
  const counts: Record<string, number> = {};
  volunteers.forEach(v => (counts[v.id] = 0));
  for (const day of Object.values(existing)) {
    for (const e of Object.values(day || {})) {
      if (e && e.volId && counts[e.volId] !== undefined) counts[e.volId]++;
    }
  }
  const order = new Map(volunteers.map((v, i) => [v.id, i]));
  const proposed: Array<Record<string, unknown>> = [];
  const unfillable: Array<Record<string, unknown>> = [];
  for (const srv of SERVICES) {
    for (const iso of serviceDates(srv.id, year, month)) {
      const slotKey = `${srv.id}_${iso}`;
      const day = { ...(existing[slotKey] || {}) };
      const blacked = Array.isArray(monthBlackout[slotKey]) ? monthBlackout[slotKey] : [];
      const used = new Set(Object.values(day).filter(Boolean).map(e => (e as Assignment).volId));
      for (const role of SERVICE_ROLES[srv.id]) {
        if (day[role] && day[role]!.volId) continue;
        const candidates = volunteers.filter(v =>
          Array.isArray(v.services) && v.services.includes(srv.id) &&
          !blacked.includes(v.id) &&
          !used.has(v.id) &&
          (!v.roles || v.roles.length === 0 || v.roles.includes(role))
        );
        if (candidates.length === 0) {
          unfillable.push({ date: iso, service: srv.id, role });
          continue;
        }
        candidates.sort((a, b) => counts[a.id] - counts[b.id] || order.get(a.id)! - order.get(b.id)!);
        const chosen = candidates[0];
        day[role] = { volId: chosen.id, isSupport: false };
        used.add(chosen.id);
        counts[chosen.id]++;
        proposed.push({ date: iso, service: srv.id, serviceName: srv.name, role, volunteerId: chosen.id, volunteerName: String(chosen.name) });
      }
    }
  }
  const load = volunteers
    .map(v => ({ id: v.id, name: String(v.name), totalAssignments: counts[v.id] }))
    .sort((a, b) => b.totalAssignments - a.totalAssignments);
  return {
    month: mKey,
    note: '僅預覽，不會寫入。網站的「智慧排班」在同分時會隨機挑選，實際結果可能不同。',
    proposed,
    unfillable,
    loadAfterPreview: load
  };
}
