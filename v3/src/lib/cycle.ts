import { DAY_NAMES, TIMEZONE } from './constants';

const DAY = 86400000;
const MINUTE = 60000;
const OFFSET = 7 * 3600000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const WEEKDAY_LABELS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'] as const;

export interface AutoSchedule {
  enabled: boolean;
  openDay: number;
  openTime: string;
  closeDay: number;
  closeTime: string;
}

export const DEFAULT_AUTO_SCHEDULE: Readonly<AutoSchedule> = Object.freeze({
  enabled: true,
  openDay: 6,
  openTime: '00:00',
  closeDay: 1,
  closeTime: '00:00',
});

export interface WeekConfig {
  week: string;
  per: number;
  opensAtMs?: number;
  deadlineMs: number;
  deadline: string;
  locked?: boolean;
  forceOpen?: boolean;
  autoSchedule?: AutoSchedule;
  nextCycle?: WeekConfig | null;
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export function parseMinutes(hhmm: unknown): number | null {
  const match = typeof hhmm === 'string' && hhmm.trim().match(TIME_RE);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function normalizeAutoSchedule(raw: unknown): AutoSchedule {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AUTO_SCHEDULE };
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_AUTO_SCHEDULE.enabled;
  const openDay = typeof obj.openDay === 'number' && Number.isInteger(obj.openDay) && obj.openDay >= 0 && obj.openDay <= 6
    ? obj.openDay : DEFAULT_AUTO_SCHEDULE.openDay;
  const closeDay = typeof obj.closeDay === 'number' && Number.isInteger(obj.closeDay) && obj.closeDay >= 0 && obj.closeDay <= 6
    ? obj.closeDay : DEFAULT_AUTO_SCHEDULE.closeDay;
  const openTime = parseMinutes(obj.openTime) !== null ? String(obj.openTime).trim() : DEFAULT_AUTO_SCHEDULE.openTime;
  const closeTime = parseMinutes(obj.closeTime) !== null ? String(obj.closeTime).trim() : DEFAULT_AUTO_SCHEDULE.closeTime;
  return { enabled, openDay, openTime, closeDay, closeTime };
}

export function validateAutoSchedule(raw: unknown): AutoSchedule {
  if (!raw || typeof raw !== 'object') throw new Error('Cài đặt lịch tự động không hợp lệ.');
  const { enabled, openDay, openTime, closeDay, closeTime } = raw as Record<string, unknown>;
  if (typeof enabled !== 'boolean' ||
      typeof openDay !== 'number' || !Number.isInteger(openDay) || openDay < 0 || openDay > 6 ||
      typeof closeDay !== 'number' || !Number.isInteger(closeDay) || closeDay < 0 || closeDay > 6 ||
      parseMinutes(openTime) === null || parseMinutes(closeTime) === null) {
    throw new Error('Ngày hoặc giờ tự động mở/đóng đơn không hợp lệ.');
  }
  const normalized: AutoSchedule = {
    enabled,
    openDay,
    openTime: String(openTime).trim(),
    closeDay,
    closeTime: String(closeTime).trim(),
  };
  if (enabled && normalized.openDay === normalized.closeDay && normalized.openTime === normalized.closeTime) {
    throw new Error('Thời điểm mở đơn và đóng đơn không được trùng nhau.');
  }
  return normalized;
}

export function windowForWeek(week: string, autoSchedule?: unknown) {
  const s = normalizeAutoSchedule(autoSchedule);
  const mondayMs = Date.parse(week + 'T00:00:00+07:00');
  const openDaysBeforeMonday = (8 - s.openDay) % 7;
  const openDayMidnight = mondayMs - openDaysBeforeMonday * DAY;
  const opensAtMs = openDayMidnight + (parseMinutes(s.openTime) ?? 0) * MINUTE;
  const closeDayOffset = (s.closeDay - s.openDay + 7) % 7;
  let deadlineMs = openDayMidnight + closeDayOffset * DAY + (parseMinutes(s.closeTime) ?? 0) * MINUTE;
  if (deadlineMs <= opensAtMs) deadlineMs += 7 * DAY;
  return { opensAtMs, deadlineMs, deadline: new Date(deadlineMs).toISOString() };
}

export function activeMonday(instant: Date | number | string = new Date(), autoSchedule?: unknown): string {
  const s = normalizeAutoSchedule(autoSchedule);
  const instantMs = new Date(instant).getTime();
  const local = new Date(instantMs + OFFSET);
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  const currentMonMs = localMidnight - daysSinceMonday * DAY;
  const currentMon = isoDay(new Date(currentMonMs));
  const nextMon = isoDay(new Date(currentMonMs + 7 * DAY));
  const prevMon = isoDay(new Date(currentMonMs - 7 * DAY));
  if (instantMs >= windowForWeek(nextMon, s).opensAtMs) return nextMon;
  if (instantMs >= windowForWeek(currentMon, s).opensAtMs) return currentMon;
  return prevMon;
}

export function defaultSettings(week: string, per = 2, autoSchedule?: unknown): WeekConfig {
  const s = normalizeAutoSchedule(autoSchedule);
  const { opensAtMs, deadlineMs, deadline } = windowForWeek(week, s);
  return { week, per, opensAtMs, deadlineMs, deadline, locked: false, autoSchedule: s };
}

export function upcomingCycle(config: Partial<WeekConfig> | null): WeekConfig | null {
  if (!config?.week) return null;
  const s = normalizeAutoSchedule(config.autoSchedule);
  if (!s.enabled) return null;
  const monday = Date.parse(config.week + 'T00:00:00+07:00');
  const week = isoDay(new Date(monday + OFFSET + 7 * DAY));
  return defaultSettings(week, config.per || 2, s);
}

export function registrationSettings(config: WeekConfig | null, now = Date.now()): WeekConfig | null {
  if (!config) return null;
  const s = normalizeAutoSchedule(config.autoSchedule);
  const next = config.nextCycle;
  if (s.enabled && next && Number.isFinite(next.opensAtMs) && now >= (next.opensAtMs ?? 0)) {
    return next;
  }
  return config;
}

export function isRegistrationOpen(config: WeekConfig | null, now = Date.now()): boolean {
  if (!config || config.locked) return false;
  if (config.forceOpen) return true;
  if (Number.isFinite(config.opensAtMs) && now < (config.opensAtMs ?? 0)) return false;
  const dl = Number.isFinite(config.deadlineMs) ? config.deadlineMs : Date.parse(config.deadline);
  return now < dl;
}

export function getNextResetTime(now = new Date(), autoSchedule?: unknown) {
  const s = normalizeAutoSchedule(autoSchedule);
  const nowMs = now.getTime();
  const baseMon = activeMonday(nowMs, s);
  const monMs = Date.parse(baseMon + 'T00:00:00+07:00');
  let targetMs = windowForWeek(baseMon, s).opensAtMs;
  if (targetMs <= nowMs) {
    const followingMon = isoDay(new Date(monMs + OFFSET + 7 * DAY));
    targetMs = windowForWeek(followingMon, s).opensAtMs;
  }
  const target = new Date(targetMs);
  const vnStr = target.toLocaleString('vi-VN', {
    timeZone: TIMEZONE,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const scheduleLabel = `${WEEKDAY_LABELS[s.openDay]} ${s.openTime} → ${WEEKDAY_LABELS[s.closeDay]} ${s.closeTime}`;
  return {
    ms: targetMs,
    enabled: s.enabled,
    scheduleLabel,
    formatted: s.enabled ? vnStr : 'Đang tắt tự động',
  };
}

export function formatDeadlineVietnam(deadlineMsOrIso: number | string | undefined): string {
  if (deadlineMsOrIso == null) return '—';
  const ms = typeof deadlineMsOrIso === 'number' ? deadlineMsOrIso : Date.parse(deadlineMsOrIso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('vi-VN', {
    timeZone: TIMEZONE,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function workDateOfSlot(week: string, dayIdx: number): Date {
  const d = new Date(week + 'T00:00:00+07:00');
  d.setTime(d.getTime() + dayIdx * DAY);
  return d;
}

export function formatIsoDate(date: Date): string {
  return date.toLocaleDateString('sv-SE', { timeZone: TIMEZONE });
}

export function validateWeekSettings({ week, per, deadlineMs, opensAtMs, autoSchedule }: {
  week: string;
  per: number;
  deadlineMs: number;
  opensAtMs?: number | null;
  autoSchedule?: AutoSchedule;
}) {
  const start = new Date(week + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || start.getUTCDay() !== 1 || isoDay(start) !== week ||
      !Number.isInteger(per) || per < 1 || per > 10 || !Number.isSafeInteger(deadlineMs) ||
      !Number.isFinite(new Date(deadlineMs).getTime())) {
    throw new Error('Cài đặt tuần không hợp lệ (Thứ 2, định mức 1–10).');
  }
  const res: Record<string, unknown> = { week, per, deadlineMs, deadline: new Date(deadlineMs).toISOString() };
  if (opensAtMs !== undefined && opensAtMs !== null) {
    if (!Number.isSafeInteger(opensAtMs) || !Number.isFinite(new Date(opensAtMs).getTime())) {
      throw new Error('Thời điểm mở đơn không hợp lệ.');
    }
    res.opensAtMs = opensAtMs;
  }
  if (autoSchedule !== undefined) res.autoSchedule = validateAutoSchedule(autoSchedule);
  return res;
}

export { DAY_NAMES };
