const { messageRef, queueEntry } = require('./zalo');
const { OPEN_GRACE_MS, settingsRef, checklistWeek, matchChecklist, shiftFor, workWeek, formatInstant,
  checklistTrackingStart, nextCheckAt, nextOpenCheckAt, syncPublication, syncCurrentPublications } = require('./workforce');
const { assessChecklist, describeAnswer } = require('./checklist-results');
const { checklistResponderUrl } = require('../js/checklist-form-url.js');

function detectReportType(answers) {
  for (const answer of answers || []) {
    const text = (String(answer?.label || '') + ' ' + String(answer?.value || '')).toLowerCase();
    if (text.includes('đầu ca')) return 'dau_ca';
    if (text.includes('cuối ca')) return 'cuoi_ca';
  }
  return 'unknown';
}

async function activateChecklist(db, formId, now, { replacesFormId, publishedUrl, matchingEnabled = true } = {}) {
  const url = publishedUrl && checklistResponderUrl(publishedUrl);
  if (publishedUrl && !url) throw new Error('Google Form cần một link trả lời dạng /viewform để nhúng vào website.');
  const ref = settingsRef(db);
  const activatedAt = await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.formId && current.formId !== formId && current.formId !== replacesFormId) return null;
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
    const reportType = detectReportType(answers);
    let status = 'unmatched';
    let dueAtMs = null;
    let lateMinutes = 0;
    if (item) {
      const openDueAt = Number.isFinite(item.openDueAt) ? item.openDueAt : item.startsAt + OPEN_GRACE_MS;
      dueAtMs = reportType === 'dau_ca' ? openDueAt : item.endsAt;
      status = submittedAt <= dueAtMs ? 'on-time' : 'late';
      lateMinutes = submittedAt > dueAtMs ? Math.max(1, Math.ceil((submittedAt - dueAtMs) / 60000)) : 0;
      if (reportType === 'dau_ca') {
        item.openSubmittedAt = Math.min(item.openSubmittedAt ?? Infinity, submittedAt);
      } else {
        item.submittedAt = Math.min(item.submittedAt ?? Infinity, submittedAt);
        if (reportType === 'unknown') {
          item.openSubmittedAt = Math.min(item.openSubmittedAt ?? Infinity, submittedAt);
        }
      }
      const last = item.assessmentAt ?? 0;
      if (submittedAt > last || (submittedAt === last && receipt.id > (item.assessmentRef || ''))) {
        item.assessment = assessment;
        item.assessmentAt = submittedAt;
        item.assessmentRef = receipt.id;
      }
      tx.update(roster.ref, {
        items,
        nextCheckAt: nextCheckAt(items, matchingSince),
        nextOpenCheckAt: nextOpenCheckAt(items, matchingSince),
      });
    }
    const title = reportType === 'dau_ca' && status === 'late'
      ? '🚨 Checklist ĐẦU CA muộn quá 30p (+' + lateMinutes + 'p)'
      : { 'on-time': 'Checklist đúng hạn', late: 'Checklist nộp muộn',
        unmatched: 'Checklist chưa ghép được ca đã công bố' }[status];
    const who = item ? item.name + ' (' + item.code + ')' : employee || 'Chưa xác định nhân viên';
    const total = assessment.completed + assessment.incomplete;
    const message = [title, who, [date, body.shift].filter(Boolean).join(' · '),
      'Giờ nộp: ' + formatInstant(submittedAt),
      ...(dueAtMs ? ['Hạn nộp: ' + formatInstant(dueAtMs)] : []),
      ...(total ? ['Mục đạt: ' + assessment.completed + '/' + total] : []),
      '', ...answers.map(describeAnswer),
    ].join('\n');
    tx.create(submission, {
      formId, responseId, employee, date, shift: shift || body.shift, submittedAt,
      receivedAt: now, matchedCode: item?.code || null, status, reportType,
      dueAtMs, lateMinutes, assessment, answers, source: 'google-form',
    });
    tx.create(receipt, queueEntry(message, now, {
      eventType: 'checklist',
      target: 'admin',
      title: title + ' · ' + who,
      createdAt: now,
    }));
    return 'accepted';
  });
}

module.exports = { activateChecklist, recordSubmission };
