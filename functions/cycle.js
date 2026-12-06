// Vietnam uses UTC+07:00 throughout the year.
const DAY = 86400000;
const OFFSET = 7 * 3600000;
const isoDay = date => date.toISOString().slice(0, 10);

function activeMonday(instant) {
  const local = new Date(new Date(instant).getTime() + OFFSET);
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const sinceSaturday = (local.getUTCDay() + 1) % 7;
  return isoDay(new Date(day + (2 - sinceSaturday) * DAY));
}

function defaultSettings(week, per = 2) {
  const deadlineMs = Date.parse(week + 'T00:00:00+07:00') - 10 * 60000;
  return { week, per, deadlineMs, deadline: new Date(deadlineMs).toISOString(), locked: false };
}

function upcomingCycle(config) {
  const monday = Date.parse(config.week + 'T00:00:00+07:00');
  const week = isoDay(new Date(monday + OFFSET + 7 * DAY));
  return { ...defaultSettings(week, config.per), opensAtMs: monday + 5 * DAY };
}

function registrationSettings(config, now = Date.now()) {
  const next = config?.nextCycle;
  return next && now >= next.opensAtMs ? next : config;
}

function needsCyclePreparation(config) {
  return !Number.isFinite(config.deadlineMs) || !config.nextCycle ||
    Object.entries(upcomingCycle(config)).some(([key, value]) => config.nextCycle[key] !== value);
}

function validateSettings({ week, per, deadlineMs }) {
  const start = new Date(week + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || start.getUTCDay() !== 1 || isoDay(start) !== week ||
      !Number.isInteger(per) || per < 1 || per > 10 || !Number.isSafeInteger(deadlineMs) ||
      !Number.isFinite(new Date(deadlineMs).getTime())) {
    throw new Error('Cài đặt tuần không hợp lệ.');
  }
  return { week, per, deadlineMs, deadline: new Date(deadlineMs).toISOString() };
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
async function changeCycle(db, { instant = new Date(), settings, expectedWeek, lock, prepare = false } = {}) {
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
        tx.update(configRef, { deadlineMs, nextCycle: upcomingCycle(old) });
      }
      return current;
    }
    if (lock !== undefined) {
      if (!current || typeof lock !== 'boolean') throw new Error('Chưa có tuần làm việc.');
      // Reopening after the deadline is an explicit override until the next
      // deadline edit or rollover. An early unlock still honors a future deadline.
      tx.update(configRef, { locked: lock, forceOpen: !lock && Date.parse(old.deadline) <= now,
        deadlineMs: Date.parse(old.deadline), nextCycle: upcomingCycle(old) });
      return current;
    }
    const next = settings ? validateSettings(settings) : defaultSettings(activeMonday(instant), old?.per);
    if (current && current >= next.week) {
      if (!settings) return current; // duplicate, delayed event, or manually advanced
      if (current > next.week) throw new Error('Chỉ có thể chuyển sang tuần sau.');
      tx.update(configRef, { ...next, forceOpen: old.deadlineMs === next.deadlineMs && old.forceOpen === true,
        nextCycle: upcomingCycle(next) });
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
    tx.set(configRef, { ...next, locked: false, forceOpen: false, nextCycle: upcomingCycle(next) });
    tx.set(db.doc('meda/cycle'), { week: next.week, createdAt: now });
    tx.set(db.doc('meda/lastReset'), { previousWeek: current, newWeek: next.week,
      performedAt: now, type: settings ? 'administrator' : 'server' });
    return next.week;
  });
}

module.exports = { activeMonday, defaultSettings, upcomingCycle, registrationSettings, needsCyclePreparation, changeCycle };
