const { activeMonday, normalizeAutoSchedule, changeCycle, needsCyclePreparation } = require('../functions/cycle');
const { queueRegistration, reviewRegistrationDeadline, notifyWindowOpened } = require('../functions/workforce');
const { timestamp } = require('./firestore-rest.cjs');

const MINUTE = 60000;

function parseMinutes(hhmm) {
  const match = typeof hhmm === 'string' && hhmm.trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

function workSlot(now, autoSchedule) {
  const s = normalizeAutoSchedule(autoSchedule);
  const vietnam = new Date(now + 7 * 3600000);
  const minute = vietnam.getUTCHours() * 60 + vietnam.getUTCMinutes();
  const day = vietnam.getUTCDay();
  const openMin = parseMinutes(s.openTime);
  const closeMin = parseMinutes(s.closeTime);
  const near = (targetDay, targetMin) => {
    const diff = ((day - targetDay) * 1440 + (minute - targetMin) + 7 * 1440) % (7 * 1440);
    return diff >= 0 && diff < 3;
  };
  const fast = (s.enabled && (near(s.openDay, openMin) || near(s.closeDay, closeMin))) ||
    [14 * 60 + 30, 18 * 60 + 30, 20 * 60 + 30].some(due => minute >= due + 1 && minute <= due + 3) ||
    [16, 20, 22].some(end => minute >= end * 60 + 1 && minute <= end * 60 + 3);
  const interval = fast ? MINUTE : 5 * MINUTE;
  return Math.floor(now / interval) * interval;
}

async function maintainRegistrationWindow(db, now, lastReview) {
  const ref = db.doc('meda/config');
  let config = (await ref.get()).data();
  let reviewed = lastReview;
  if (Number.isFinite(config?.deadlineMs) && config.deadlineMs <= now && !config.forceOpen &&
      lastReview !== config.week + ':' + config.deadlineMs) {
    const result = await reviewRegistrationDeadline(db, now);
    if (result) reviewed = result.week + ':' + result.deadline;
  }
  const auto = normalizeAutoSchedule(config?.autoSchedule);
  const previousWeek = config?.week;
  if (!config || (auto.enabled && config.week < activeMonday(now, auto))) {
    await changeCycle(db, { instant: now });
    config = (await ref.get()).data();
    if (config && config.week !== previousWeek && auto.enabled) {
      await notifyWindowOpened(db, config, now);
    }
  } else if (needsCyclePreparation(config)) {
    await changeCycle(db, { instant: now, prepare: true });
    config = (await ref.get()).data();
  }
  return { config, reviewed };
}

async function pollRegistrations(db, activatedAt, cursor, now) {
  // Allow a short overlap for concurrent commits and deduplicate by document version.
  const since = timestamp(Math.max(activatedAt, cursor - MINUTE));
  const through = timestamp(now);
  const regs = db.collection('meda_regs');
  const [recent, created] = await Promise.all(['updatedAt', 'ts'].map(field =>
    regs.where(field, '>=', since).where(field, '<=', through).get()));
  const ids = new Set([...recent.docs, ...created.docs].map(snapshot => snapshot.id));
  for (const id of ids) await queueRegistration(db, id, now);
}

module.exports = { workSlot, maintainRegistrationWindow, pollRegistrations };
