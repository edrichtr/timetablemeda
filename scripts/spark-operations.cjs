const { activeMonday, changeCycle, needsCyclePreparation } = require('../functions/cycle');
const { queueRegistration, reviewRegistrationDeadline } = require('../functions/workforce');
const { timestamp } = require('./firestore-rest.cjs');

const MINUTE = 60000;

function workSlot(now) {
  const vietnam = new Date(now + 7 * 3600000);
  const minute = vietnam.getUTCHours() * 60 + vietnam.getUTCMinutes();
  const day = vietnam.getUTCDay();
  const fast = (day === 6 && minute < 3) || (day === 0 && minute >= 23 * 60 + 50 && minute < 23 * 60 + 54) ||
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
  if (!config || config.week < activeMonday(now)) {
    await changeCycle(db, { instant: now });
    config = (await ref.get()).data();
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
