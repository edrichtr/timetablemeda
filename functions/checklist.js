const { messageRef, queueEntry } = require('./zalo');
const { settingsRef, checklistWeek, matchChecklist, shiftFor, workWeek, formatInstant,
  nextCheckAt, syncPublication, syncCurrentPublications } = require('./workforce');

async function activateChecklist(db, formId, now) {
  const ref = settingsRef(db);
  const activatedAt = await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current) return current.formId === formId ? current.activatedAt : null;
    tx.create(ref, { formId, activatedAt: now });
    return now;
  });
  if (activatedAt !== null) await syncCurrentPublications(db, now);
  return activatedAt;
}

function isFormSubmission(body, now) {
  return typeof body.responseId === 'string' && body.responseId.length > 0 && body.responseId.length <= 512 &&
    Number.isSafeInteger(body.submittedAt) && body.submittedAt > 0 && body.submittedAt <= now + 60000 &&
    ['employee', 'date', 'shift'].every(field => typeof body[field] === 'string' && body[field].length <= 512) &&
    Array.isArray(body.answers) && body.answers.every(answer =>
      typeof answer?.label === 'string' && typeof answer.value === 'string');
}

async function recordSubmission(db, body, now) {
  if (!isFormSubmission(body, now)) throw new Error('Dữ liệu Google Form không hợp lệ.');
  const { formId, responseId, submittedAt, employee, date, answers } = body;
  const week = workWeek(date);
  const shift = shiftFor(body.shift);
  const config = (await settingsRef(db).get()).data();
  if (config?.formId !== formId) return 'wrong-form';
  if (week && shift) await syncPublication(db, week, now);

  const receipt = messageRef(db, 'checklist', formId, responseId);
  const submission = db.doc('meda_checklist_submissions/' + receipt.id);
  return db.runTransaction(async tx => {
    if ((await tx.get(submission)).exists) return 'duplicate';
    const roster = week && shift ? await tx.get(checklistWeek(db, week)) : null;
    const items = roster?.get('items') || {};
    const match = matchChecklist(items, employee, date, shift);
    const item = match?.startsAt >= config.activatedAt && submittedAt >= match.startsAt ? match : null;
    let status = 'unmatched';
    if (item) {
      status = submittedAt <= item.endsAt ? 'on-time' : 'late';
      item.submittedAt = Math.min(item.submittedAt ?? Infinity, submittedAt);
      tx.update(roster.ref, { items, nextCheckAt: nextCheckAt(items, config.activatedAt) });
    }
    const title = { 'on-time': 'Checklist đúng hạn', late: 'Checklist nộp muộn',
      unmatched: 'Checklist chưa ghép được ca đã công bố' }[status];
    const who = item ? item.name + ' (' + item.code + ')' : employee || 'Chưa xác định nhân viên';
    const message = [title, who, [date, body.shift].filter(Boolean).join(' · '),
      'Giờ nộp: ' + formatInstant(submittedAt),
      ...(item ? ['Hạn nộp: ' + formatInstant(item.endsAt)] : []),
      '', ...answers.map(answer => answer.label + ': ' + (answer.value || '(bỏ trống)')),
    ].join('\n');
    tx.create(submission, { formId, responseId, employee, date, shift: shift || body.shift, submittedAt,
      receivedAt: now, matchedCode: item?.code || null, status, answers });
    tx.create(receipt, queueEntry(message, now));
    return 'accepted';
  });
}

module.exports = { activateChecklist, recordSubmission };
