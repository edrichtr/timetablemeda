const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { changeCycle } = require('./cycle');

initializeApp();
const db = getFirestore();
const region = 'asia-southeast1';

exports.weeklyReset = onSchedule({
  schedule: '0 0 * * 6', timeZone: 'Asia/Ho_Chi_Minh', region, retryCount: 5,
}, event => changeCycle(db, { instant: event.scheduleTime || new Date() }));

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
  const { expectedWeek, settings, lock } = request.data || {};
  if ((typeof expectedWeek !== 'string' && expectedWeek !== null) ||
      (settings == null && typeof lock !== 'boolean')) {
    throw new HttpsError('invalid-argument', 'Thiếu thông tin tuần.');
  }
  try {
    return { week: await changeCycle(db, { expectedWeek, settings, lock }) };
  } catch (error) {
    throw new HttpsError('failed-precondition', error.message);
  }
});
