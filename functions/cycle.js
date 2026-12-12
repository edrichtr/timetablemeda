// Vietnam uses UTC+07:00 throughout the year.
const DAY = 86400000;
const MINUTE = 60000;
const OFFSET = 7 * 3600000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAY_LABELS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
const DEFAULT_AUTO_SCHEDULE = Object.freeze({
  enabled: true,
  openDay: 6, // Saturday
  openTime: '00:00',
  closeDay: 1, // Monday
  closeTime: '00:00',
});

const isoDay = date => date.toISOString().slice(0, 10);

function parseMinutes(hhmm) {
  const match = typeof hhmm === 'string' && hhmm.trim().match(TIME_RE);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function normalizeAutoSchedule(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AUTO_SCHEDULE };
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_AUTO_SCHEDULE.enabled;
  const openDay = Number.isInteger(raw.openDay) && raw.openDay >= 0 && raw.openDay <= 6
    ? raw.openDay : DEFAULT_AUTO_SCHEDULE.openDay;
  const closeDay = Number.isInteger(raw.closeDay) && raw.closeDay >= 0 && raw.closeDay <= 6
    ? raw.closeDay : DEFAULT_AUTO_SCHEDULE.closeDay;
  const openTime = parseMinutes(raw.openTime) !== null ? raw.openTime.trim() : DEFAULT_AUTO_SCHEDULE.openTime;
  const closeTime = parseMinutes(raw.closeTime) !== null ? raw.closeTime.trim() : DEFAULT_AUTO_SCHEDULE.closeTime;
  return { enabled, openDay, openTime, closeDay, closeTime };
}

function validateAutoSchedule(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Cài đặt lịch tự động không hợp lệ.');
  const { enabled, openDay, openTime, closeDay, closeTime } = raw;
  if (typeof enabled !== 'boolean' ||
      !Number.isInteger(openDay) || openDay < 0 || openDay > 6 ||
      !Number.isInteger(closeDay) || closeDay < 0 || closeDay > 6 ||
      parseMinutes(openTime) === null || parseMinutes(closeTime) === null) {
    throw new Error('Ngày hoặc giờ tự động mở/đóng đơn không hợp lệ.');
  }
  const normalized = { enabled, openDay, openTime: openTime.trim(), closeDay, closeTime: closeTime.trim() };
  if (enabled && normalized.openDay === normalized.closeDay && normalized.openTime === normalized.closeTime) {
    throw new Error('Thời điểm mở đơn và đóng đơn không được trùng nhau.');
  }
  return normalized;
}

function sameAutoSchedule(a, b) {
  const x = normalizeAutoSchedule(a);
  const y = normalizeAutoSchedule(b);
  return x.enabled === y.enabled && x.openDay === y.openDay && x.openTime === y.openTime &&
    x.closeDay === y.closeDay && x.closeTime === y.closeTime;
}

function windowForWeek(week, autoSchedule) {
  const s = normalizeAutoSchedule(autoSchedule);
  const mondayMs = Date.parse(week + 'T00:00:00+07:00');
  const openDaysBeforeMonday = (8 - s.openDay) % 7;
  const openDayMidnight = mondayMs - openDaysBeforeMonday * DAY;
  const opensAtMs = openDayMidnight + parseMinutes(s.openTime) * MINUTE;
  const closeDayOffset = (s.closeDay - s.openDay + 7) % 7;
  let deadlineMs = openDayMidnight + closeDayOffset * DAY + parseMinutes(s.closeTime) * MINUTE;
  if (deadlineMs <= opensAtMs) deadlineMs += 7 * DAY;
  return { opensAtMs, deadlineMs, deadline: new Date(deadlineMs).toISOString() };
}

function activeMonday(instant, autoSchedule) {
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

function defaultSettings(week, per = 2, autoSchedule) {
  const s = normalizeAutoSchedule(autoSchedule);
  const { opensAtMs, deadlineMs, deadline } = windowForWeek(week, s);
  return { week, per, opensAtMs, deadlineMs, deadline, locked: false, autoSchedule: s };
}

function upcomingCycle(config) {
  const s = normalizeAutoSchedule(config?.autoSchedule);
  if (!s.enabled) return null;
  const monday = Date.parse(config.week + 'T00:00:00+07:00');
  const week = isoDay(new Date(monday + OFFSET + 7 * DAY));
  return defaultSettings(week, config.per || 2, s);
}

function registrationSettings(config, now = Date.now()) {
  if (!config) return null;
  const s = normalizeAutoSchedule(config.autoSchedule);
  const next = config.nextCycle;
  if (s.enabled && next && Number.isFinite(next.opensAtMs) && now >= next.opensAtMs) {
    return next;
  }
  return config;
}

function sameNextCycle(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return Object.entries(b).every(([key, value]) =>
    key === 'autoSchedule' ? sameAutoSchedule(a[key], value) : a[key] === value
  );
}

function needsCyclePreparation(config) {
  const expectedNext = upcomingCycle(config);
  return !Number.isFinite(config.deadlineMs) || !config.autoSchedule ||
    !sameAutoSchedule(config.autoSchedule, config.autoSchedule) ||
    !sameNextCycle(config.nextCycle ?? null, expectedNext);
}

function validateSettings({ week, per, deadlineMs, opensAtMs, autoSchedule }) {
  const start = new Date(week + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || start.getUTCDay() !== 1 || isoDay(start) !== week ||
      !Number.isInteger(per) || per < 1 || per > 10 || !Number.isSafeInteger(deadlineMs) ||
      !Number.isFinite(new Date(deadlineMs).getTime())) {
    throw new Error('Cài đặt tuần không hợp lệ.');
  }
  const result = { week, per, deadlineMs, deadline: new Date(deadlineMs).toISOString() };
  if (opensAtMs !== undefined && opensAtMs !== null) {
    if (!Number.isSafeInteger(opensAtMs) || !Number.isFinite(new Date(opensAtMs).getTime())) {
      throw new Error('Thời điểm mở đơn không hợp lệ.');
    }
    result.opensAtMs = opensAtMs;
  }
  if (autoSchedule !== undefined) {
    result.autoSchedule = validateAutoSchedule(autoSchedule);
  }
  return result;
}

// Older clients could switch the config without archiving the published week.
async function readPublishedWeek(db, tx, ref, week, now) {
  const schedule = (await tx.get(ref)).data();
  if (!schedule || schedule.week === week) return schedule || null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(schedule.week)) throw new Error('Kiểm tra tuần của lịch đã công bố.');
  tx.create(db.collection('meda_archive').doc(), { config: { week: schedule.week }, schedule,
    registrationsSource: 'meda_regs', archivedAt: now, status: 'completed' });
  tx.delete(ref);
  return null;
}

// The active week pointer seals the old registrations in place. This avoids a
// roster-sized transaction or a single archive document containing every name.
async function changeCycle(db, {
  instant = new Date(), settings, expectedWeek, lock, prepare = false, autoSchedule, applyToCurrent = false,
} = {}) {
  const now = new Date(instant).getTime();
  const configRef = db.doc('meda/config');
  const scheduleRef = db.doc('meda/schedule');
  return db.runTransaction(async tx => {
    const snap = await tx.get(configRef);
    const old = snap.data();
    const current = old?.week || null;
    if (expectedWeek !== undefined && expectedWeek !== current) {
      throw new Error('Tuần đã thay đổi. Vui lòng kiểm tra lại cài đặt.');
    }
    if (old && prepare) {
      await readPublishedWeek(db, tx, scheduleRef, current, now);
      if (needsCyclePreparation(old)) {
        const deadlineMs = Number.isFinite(old.deadlineMs) ? old.deadlineMs : Date.parse(old.deadline);
        if (!Number.isFinite(deadlineMs)) throw new Error('Kiểm tra hạn chót của tuần hiện tại.');
        const normalizedAuto = normalizeAutoSchedule(old.autoSchedule);
        const prepared = { ...old, deadlineMs, autoSchedule: normalizedAuto };
        tx.update(configRef, {
          deadlineMs,
          autoSchedule: normalizedAuto,
          nextCycle: upcomingCycle(prepared),
        });
      }
      return current;
    }
    if (autoSchedule !== undefined && !settings && lock === undefined) {
      const validAuto = validateAutoSchedule(autoSchedule);
      if (!old) {
        const initial = defaultSettings(activeMonday(instant, validAuto), 2, validAuto);
        initial.nextCycle = upcomingCycle(initial);
        tx.set(configRef, initial);
        tx.set(db.doc('meda/cycle'), { week: initial.week, createdAt: now });
        tx.set(db.doc('meda/lastReset'), { previousWeek: null, newWeek: initial.week, performedAt: now, type: 'administrator' });
        return initial.week;
      }
      const patch = { autoSchedule: validAuto };
      if (applyToCurrent) {
        const win = windowForWeek(current, validAuto);
        patch.opensAtMs = win.opensAtMs;
        patch.deadlineMs = win.deadlineMs;
        patch.deadline = win.deadline;
        patch.locked = false;
        patch.forceOpen = false;
      }
      const updated = { ...old, ...patch };
      patch.nextCycle = upcomingCycle(updated);
      tx.update(configRef, patch);
      return current;
    }
    if (lock !== undefined) {
      if (!current || typeof lock !== 'boolean') throw new Error('Chưa có tuần làm việc.');
      // Reopening after the deadline is an explicit override until the next
      // deadline edit or rollover. An early unlock still honors a future deadline.
      const normalizedAuto = normalizeAutoSchedule(old.autoSchedule);
      const deadlineMs = Number.isFinite(old.deadlineMs) ? old.deadlineMs : Date.parse(old.deadline);
      const beforeOpen = Number.isFinite(old.opensAtMs) && now < old.opensAtMs;
      tx.update(configRef, {
        locked: lock,
        forceOpen: !lock && (deadlineMs <= now || beforeOpen),
        deadlineMs,
        autoSchedule: normalizedAuto,
        nextCycle: upcomingCycle({ ...old, autoSchedule: normalizedAuto }),
      });
      return current;
    }
    const existingAuto = normalizeAutoSchedule(old?.autoSchedule);
    const next = settings
      ? validateSettings(settings)
      : defaultSettings(activeMonday(instant, existingAuto), old?.per, existingAuto);
    const nextAuto = next.autoSchedule ?? existingAuto;
    if (current && current >= next.week) {
      if (!settings) return current; // duplicate, delayed event, or manually advanced
      if (current > next.week) throw new Error('Chỉ có thể chuyển sang tuần sau.');
      const merged = {
        ...next,
        autoSchedule: nextAuto,
        forceOpen: old.deadlineMs === next.deadlineMs && old.forceOpen === true,
      };
      merged.nextCycle = upcomingCycle({ ...old, ...merged });
      tx.update(configRef, merged);
      return current;
    }
    if (current) {
      let archive = db.doc('meda_archive/' + current);
      if ((await tx.get(archive)).data()) archive = db.doc('meda_archive/' + current + '~' + next.week);
      const schedule = await readPublishedWeek(db, tx, scheduleRef, current, now);
      tx.create(archive, { config: old, schedule,
        registrationsSource: 'meda_regs', archivedAt: now, status: 'completed' });
      if (schedule) tx.delete(scheduleRef);
    } else {
      await readPublishedWeek(db, tx, scheduleRef, next.week, now);
    }
    const created = { ...next, autoSchedule: nextAuto, locked: false, forceOpen: false };
    created.nextCycle = upcomingCycle(created);
    tx.set(configRef, created);
    tx.set(db.doc('meda/cycle'), { week: next.week, createdAt: now });
    tx.set(db.doc('meda/lastReset'), { previousWeek: current, newWeek: next.week,
      performedAt: now, type: settings ? 'administrator' : 'server' });
    return next.week;
  });
}

module.exports = {
  DEFAULT_AUTO_SCHEDULE, WEEKDAY_LABELS, normalizeAutoSchedule, validateAutoSchedule, windowForWeek,
  activeMonday, defaultSettings, upcomingCycle, registrationSettings, needsCyclePreparation, changeCycle,
};
