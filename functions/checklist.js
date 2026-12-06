const { messageRef, queueEntry } = require('./zalo');
const { settingsRef, checklistWeek, matchChecklist, shiftFor, workWeek, formatInstant,
  checklistTrackingStart, nextCheckAt, syncPublication, syncCurrentPublications } = require('./workforce');
const { assessChecklist, describeAnswer } = require('./checklist-results');
const { checklistResponderUrl } = require('../js/checklist-form-url.js');

async function activateChecklist(db, formId, now, { replacesFormId, publishedUrl, matchingEnabled = true } = {}) {
  const url = publishedUrl && checklistResponderUrl(publishedUrl);
  if (publishedUrl && !url) throw new Error('Google Form cần một link trả lời dạng /viewform để nhúng vào website.');
  const ref = settingsRef(db);
  const activatedAt = await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current && current.formId !== formId && current.formId !== replacesFormId) return null;
    const formActivatedAt = current?.formId === formId ? current.formActivatedAt ?? current.activatedAt : now;
    const settings = { formId, formActivatedAt, activatedAt: current?.activatedAt ?? now, matchingEnabled,
      matchingSince: matchingEnabled ? checklistTrackingStart(current) ?? now : null };
    if (current) tx.update(ref, settings);
    else tx.create(ref, settings);
    if (url) tx.set(db.doc('meda/checklistForm'), { url });
    return formActivatedAt;
  });
  if (activatedAt !== null) await syncCurrentPublications(db, now);
  return activatedAt;
}

function isFormSubmission(body, now) {
  return typeof body.responseId === 'string' && body.responseId.length > 0 && body.responseId.length <= 512 &&
    Number.isSafeInteger(body.submittedAt) && body.submittedAt > 0 && body.submittedAt <= now + 60000 &&
    ['employee', 'date', 'shift'].every(field => typeof body[field] === 'string' && body[field].length <= 512) &&
    Array.isArray(body.answers) && body.answers.every(answer =>
      typeof answer?.label === 'string' && typeof answer.value === 'string' &&
      (answer.rows === undefined || (Array.isArray(answer.rows) &&
        answer.rows.every(row => typeof row?.label === 'string' && typeof row.value === 'string'))) &&
      [answer.selected, answer.requiredChoices].every(values =>
        values === undefined || (Array.isArray(values) && values.every(value => typeof value === 'string'))));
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
  const refs = [submission, settingsRef(db)];
  if (week && shift) refs.push(checklistWeek(db, week));
  return db.runTransaction(async tx => {
    const [stored, connection, roster] = await tx.getAll(...refs);
    if (connection.get('formId') !== formId) return 'wrong-form';
    if (stored.exists) return 'duplicate';
    const items = roster?.get('items') || {};
    const match = matchChecklist(items, employee, date, shift);
    const matchingSince = checklistTrackingStart(connection.data());
    const item = matchingSince != null && match?.startsAt >= matchingSince && submittedAt >= match.startsAt ? match : null;
    const assessment = assessChecklist(answers);
    let status = 'unmatched';
    if (item) {
      status = submittedAt <= item.endsAt ? 'on-time' : 'late';
      item.submittedAt = Math.min(item.submittedAt ?? Infinity, submittedAt);
      const last = item.assessmentAt ?? 0;
      if (submittedAt > last || (submittedAt === last && receipt.id > (item.assessmentRef || ''))) {
        item.assessment = assessment;
        item.assessmentAt = submittedAt;
        item.assessmentRef = receipt.id;
      }
      tx.update(roster.ref, { items, nextCheckAt: nextCheckAt(items, matchingSince) });
    }
    const title = { 'on-time': 'Checklist đúng hạn', late: 'Checklist nộp muộn',
      unmatched: 'Checklist chưa ghép được ca đã công bố' }[status];
    const who = item ? item.name + ' (' + item.code + ')' : employee || 'Chưa xác định nhân viên';
    const total = assessment.completed + assessment.incomplete;
    const message = [title, who, [date, body.shift].filter(Boolean).join(' · '),
      'Giờ nộp: ' + formatInstant(submittedAt),
      ...(item ? ['Hạn nộp: ' + formatInstant(item.endsAt)] : []),
      ...(total ? ['Mục đạt: ' + assessment.completed + '/' + total] : []),
      '', ...answers.map(describeAnswer),
    ].join('\n');
    tx.create(submission, { formId, responseId, employee, date, shift: shift || body.shift, submittedAt,
      receivedAt: now, matchedCode: item?.code || null, status, assessment, answers });
    tx.create(receipt, queueEntry(message, now));
    return 'accepted';
  });
}

module.exports = { activateChecklist, recordSubmission };
