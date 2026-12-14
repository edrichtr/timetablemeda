const { createHash, randomUUID } = require('node:crypto');

const QUEUE = 'meda_zalo_queue';
const CHUNK_SIZE = 1950;
const CLAIM_MS = 120000;
const TIME_ZONE = 'Asia/Ho_Chi_Minh';

const formatInstant = ms => new Date(ms).toLocaleString('vi-VN', { timeZone: TIME_ZONE });

function messageRef(db, ...identity) {
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return db.collection(QUEUE).doc(id);
}

function splitMessage(message) {
  const text = String(message || '');
  if (text.length <= 2000) return [text];
  const parts = [];
  let rest = text;
  while (rest.length > CHUNK_SIZE) {
    const newline = rest.lastIndexOf('\n', CHUNK_SIZE - 1);
    let cut = newline >= CHUNK_SIZE / 2 ? newline + 1 : CHUNK_SIZE;
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts.map((part, i) => '[' + (i + 1) + '/' + parts.length + ']\n' + part);
}

function queueEntry(message, nextAttemptAt, meta = {}) {
  const text = String(message || '');
  return {
    parts: splitMessage(text),
    nextPart: 0,
    attempts: 0,
    nextAttemptAt,
    lease: null,
    status: 'queued',
    createdAt: Number.isFinite(meta.createdAt) ? meta.createdAt : Date.now(),
    eventType: meta.eventType || 'general',
    target: meta.target || 'admin',
    title: meta.title || '',
    preview: text.slice(0, 220),
    fullText: text.slice(0, 4000),
    sentAt: null,
    lastError: null,
  };
}

function buildZaloEventMessage(eventType, payload = {}) {
  const header = payload.botName ? '[' + payload.botName + '] ' : '[Mê Đá] ';
  switch (eventType) {
    case 'window-opened':
      return [
        header + 'MỞ ĐƠN ĐĂNG KÝ CA TUẦN MỚI',
        'Tuần làm việc: ' + (payload.week || '—'),
        payload.opensAt ? 'Mở đơn lúc: ' + formatInstant(payload.opensAt) : null,
        payload.deadline ? 'Hạn đóng đơn: ' + formatInstant(payload.deadline) : null,
        payload.per ? 'Định mức mỗi ca: ' + payload.per + ' nhân viên' : null,
        payload.siteUrl ? 'Link đăng ký: ' + payload.siteUrl : null,
      ].filter(Boolean).join('\n');
    case 'window-closed':
      return [
        header + 'ĐÃ ĐÓNG ĐƠN ĐĂNG KÝ CA',
        'Tuần làm việc: ' + (payload.week || '—'),
        payload.deadline ? 'Thời điểm chốt: ' + formatInstant(payload.deadline) : null,
        payload.summary || '',
      ].filter(Boolean).join('\n');
    case 'test':
      return [
        header + 'Kiểm tra kết nối Chatbot Zalo',
        'Thời gian: ' + formatInstant(payload.now || Date.now()),
        'Luồng thông báo Mê Đá đang hoạt động.',
      ].join('\n');
    default:
      return String(payload.text || '');
  }
}

const snapshotVersion = snapshot => snapshot.updateTime.seconds + '.' + snapshot.updateTime.nanoseconds;

async function deliverMessage(db, ref, send, now = Date.now()) {
  const lease = randomUUID();
  const entry = await db.runTransaction(async tx => {
    const record = (await tx.get(ref)).data();
    if (!Number.isFinite(record?.nextAttemptAt) || record.nextAttemptAt > now) return null;
    if (record.registrationPath) {
      const registration = await tx.get(db.doc(record.registrationPath));
      if (!registration.exists || snapshotVersion(registration) !== record.sourceVersion) {
        tx.update(ref, { nextAttemptAt: null, lease: null, parts: [], status: 'cancelled' });
        return null;
      }
    }
    tx.update(ref, { nextAttemptAt: now + CLAIM_MS, lease });
    return record;
  });
  if (!entry) return false;

  // A newer registration can replace a queued update while delivery is running.
  const update = fields => db.runTransaction(async tx => {
    if ((await tx.get(ref)).get('lease') !== lease) return false;
    tx.update(ref, fields);
    return true;
  });
  let cursor = entry.nextPart;
  try {
    for (const text of entry.parts.slice(cursor, cursor + 6)) {
      await send(text, entry);
      cursor++;
      if (cursor === entry.parts.length) {
        await update({
          nextPart: cursor,
          nextAttemptAt: null,
          parts: [],
          lease: null,
          sentAt: Date.now(),
          status: 'sent',
          lastError: null,
        });
        return true;
      }
      if (!await update({ nextPart: cursor })) return;
    }
    await update({ nextAttemptAt: Date.now(), attempts: 0, lease: null });
  } catch (error) {
    const attempts = entry.attempts + 1;
    await update({
      attempts,
      nextAttemptAt: Date.now() + Math.min(2 ** attempts, 60) * 60000,
      lease: null,
      status: 'failed',
      lastError: String(error?.message || error || 'Zalo delivery error').slice(0, 300),
    });
    throw error;
  }
}

async function deliverPending(db, send, now = Date.now()) {
  const ready = await db.collection(QUEUE).where('nextAttemptAt', '<=', now)
    .orderBy('nextAttemptAt').limit(12).get();
  return Promise.allSettled(ready.docs.map(snapshot => deliverMessage(db, snapshot.ref, send, now)));
}

module.exports = {
  messageRef, queueEntry, buildZaloEventMessage, snapshotVersion, splitMessage, deliverMessage, deliverPending,
};
