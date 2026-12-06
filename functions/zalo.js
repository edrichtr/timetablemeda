const { createHash, randomUUID } = require('node:crypto');

const QUEUE = 'meda_zalo_queue';
const CHUNK_SIZE = 1950;
const CLAIM_MS = 120000;

function messageRef(db, ...identity) {
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return db.collection(QUEUE).doc(id);
}

function splitMessage(message) {
  if (message.length <= 2000) return [message];
  const parts = [];
  while (message.length > CHUNK_SIZE) {
    const newline = message.lastIndexOf('\n', CHUNK_SIZE - 1);
    let cut = newline >= CHUNK_SIZE / 2 ? newline + 1 : CHUNK_SIZE;
    if (/[\uD800-\uDBFF]/.test(message[cut - 1])) cut--;
    parts.push(message.slice(0, cut));
    message = message.slice(cut);
  }
  if (message) parts.push(message);
  return parts.map((part, i) => '[' + (i + 1) + '/' + parts.length + ']\n' + part);
}

function queueEntry(message, nextAttemptAt) {
  return { parts: splitMessage(message), nextPart: 0, attempts: 0, nextAttemptAt, lease: null };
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
        tx.update(ref, { nextAttemptAt: null, lease: null, parts: [] });
        return null;
      }
    }
    tx.update(ref, { nextAttemptAt: now + CLAIM_MS, lease });
    return record;
  });
  if (!entry) return;

  // A newer registration can replace a queued update while delivery is running.
  const update = fields => db.runTransaction(async tx => {
    if ((await tx.get(ref)).get('lease') !== lease) return false;
    tx.update(ref, fields);
    return true;
  });
  let cursor = entry.nextPart;
  try {
    for (const text of entry.parts.slice(cursor, cursor + 6)) {
      await send(text);
      cursor++;
      if (cursor === entry.parts.length) {
        await update({ nextPart: cursor, nextAttemptAt: null, parts: [], lease: null, sentAt: Date.now() });
        return;
      }
      if (!await update({ nextPart: cursor })) return;
    }
    await update({ nextAttemptAt: Date.now(), attempts: 0, lease: null });
  } catch (error) {
    const attempts = entry.attempts + 1;
    await update({ attempts, nextAttemptAt: Date.now() + Math.min(2 ** attempts, 60) * 60000, lease: null });
    throw error;
  }
}

async function deliverPending(db, send, now = Date.now()) {
  const ready = await db.collection(QUEUE).where('nextAttemptAt', '<=', now)
    .orderBy('nextAttemptAt').limit(12).get();
  return Promise.allSettled(ready.docs.map(snapshot => deliverMessage(db, snapshot.ref, send, now)));
}

module.exports = { messageRef, queueEntry, snapshotVersion, splitMessage, deliverMessage, deliverPending };
