const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { activeMonday, normalizeAutoSchedule, changeCycle, needsCyclePreparation } = require('./cycle');
const { reviewRegistrationDeadline, notifyWindowOpened } = require('./workforce');

initializeApp();
const db = getFirestore();
const region = 'asia-southeast1';

exports.weeklyReset = onSchedule({
  schedule: 'every 15 minutes', timeZone: 'Asia/Ho_Chi_Minh', region, retryCount: 5,
}, async event => {
  const now = event.scheduleTime ? Date.parse(event.scheduleTime) : Date.now();
  const ref = db.doc('meda/config');
  let config = (await ref.get()).data();
  if (Number.isFinite(config?.deadlineMs) && config.deadlineMs <= now && !config.forceOpen) {
    await reviewRegistrationDeadline(db, now);
  }
  const auto = normalizeAutoSchedule(config?.autoSchedule);
  const previousWeek = config?.week;
  if (!config || (auto.enabled && config.week < activeMonday(now, auto))) {
    const week = await changeCycle(db, { instant: now });
    config = (await ref.get()).data();
    if (config && config.week !== previousWeek && auto.enabled) {
      await notifyWindowOpened(db, config, now);
    }
    return week;
  }
  if (needsCyclePreparation(config)) {
    return changeCycle(db, { instant: now, prepare: true });
  }
  return config.week;
});

// Keep the existing operational endpoint private to Cloud Run IAM invokers.
exports.manualReset = onRequest({ region, invoker: 'private' }, async (req, res) => {
  if (req.method !== 'POST') return res.sendStatus(405);
  res.json({ week: await changeCycle(db) });
});

exports.updateWeek = onCall({ region }, async request => {
  const uid = request.auth?.uid;
  if (!uid || request.auth.token.firebase?.sign_in_provider === 'anonymous' ||
      (await db.doc('meda_roles/' + uid).get()).get('role') !== 'admin') {
    throw new HttpsError('permission-denied', 'Chỉ quản trị viên được quản lý tuần.');
  }
  const { expectedWeek, settings, lock, autoSchedule, applyToCurrent } = request.data || {};
  if ((typeof expectedWeek !== 'string' && expectedWeek !== null && expectedWeek !== undefined) ||
      (settings == null && typeof lock !== 'boolean' && autoSchedule == null)) {
    throw new HttpsError('invalid-argument', 'Thiếu thông tin tuần.');
  }
  try {
    return { week: await changeCycle(db, { expectedWeek, settings, lock, autoSchedule, applyToCurrent: !!applyToCurrent }) };
  } catch (error) {
    throw new HttpsError('failed-precondition', error.message);
  }
});
