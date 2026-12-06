const { SHIFTS, DAY_NAMES, buildSchedule, resultToCells, cleanRegistration } = require('./scheduling');
const { messageRef, queueEntry, snapshotVersion } = require('./zalo');

const DAY = 86400000;
const MINUTE = 60000;
const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const settingsRef = db => db.doc('meda_operations/checklist');
const checklistWeek = (db, week) => db.doc('meda_checklist_weeks/' + week);
const regsIn = (db, week) => db.collection('meda_regs').where('week', '==', week);
const staffFrom = snapshot => snapshot.docs.map(doc => ({ ...doc.data(), code: doc.id }));
const regsFrom = snapshot => snapshot.docs.map(doc => cleanRegistration({ ...doc.data(), id: doc.id }));
const dateInVietnam = now => new Date(now + 7 * 3600000).toISOString().slice(0, 10);
const formatInstant = now => new Date(now).toLocaleString('vi-VN', { timeZone: TIME_ZONE });
const nameKey = name => name.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  .replace(/[đĐ]/g, 'd').replace(/\s+/g, ' ').toLowerCase();

function parseDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const utc = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(utc) && new Date(utc).toISOString().slice(0, 10) === date ? utc : null;
}

function workWeek(date) {
  const utc = parseDate(date);
  if (utc === null) return null;
  const weekday = (new Date(utc).getUTCDay() + 6) % 7;
  return new Date(utc - weekday * DAY).toISOString().slice(0, 10);
}

const dateOfSlot = (week, index) => new Date(parseDate(week) + index * DAY).toISOString().slice(0, 10);
const assignmentsKey = (code, date, shift) => [date, shift, code].join('|');

function matchStaff(staff, value) {
  const code = value.trim().toUpperCase();
  const exact = staff.find(person => person.code === code);
  if (exact) return exact;
  const matches = staff.filter(person => nameKey(person.name) === nameKey(value));
  return matches.length === 1 ? matches[0] : null;
}

function staffForRegistration(staff, registration) {
  if (registration.employeeCode) {
    return staff.find(person => person.code === registration.employeeCode);
  }
  return matchStaff(staff, registration.name);
}

function matchChecklist(items, employee, date, shift) {
  const byCode = items[assignmentsKey(employee.trim().toUpperCase(), date, shift)];
  if (byCode) return byCode;
  const matches = Object.values(items).filter(item =>
    item.date === date && item.shift === shift && nameKey(item.name) === nameKey(employee));
  return matches.length === 1 ? matches[0] : null;
}

function shiftFor(value) {
  const key = nameKey(value);
  return SHIFTS.find(([code, label, time]) =>
    [code, label, time, 'Ca ' + label, code + ' - ' + label, label + ' (' + time + ')']
      .some(choice => nameKey(choice) === key))?.[0];
}

function scheduleMessage(title, week, cells) {
  const days = DAY_NAMES.map((label, day) => {
    const perShift = SHIFTS.map(([code, shiftLabel]) =>
      shiftLabel + ': ' + ((cells[day + code] || []).join(', ') || 'Trống'));
    return label + ' ' + dateOfSlot(week, day) + '\n' + perShift.join('\n');
  });
  return title + ' · Tuần ' + week + '\n\n' + days.join('\n\n');
}

function checklistItems(week, cells, staff, oldItems, changedAt) {
  // Keep obligations already due or fulfilled when a manager republishes a week.
  const items = Object.fromEntries(Object.entries(oldItems).filter(([, item]) =>
    item.endsAt <= changedAt || item.submittedAt != null));
  const unmatched = new Set();
  for (const [slot, registrations] of Object.entries(cells)) {
    const [day, code] = [Number(slot[0]), slot.slice(1)];
    const shift = SHIFTS.find(([key]) => key === code);
    if (!shift || !Number.isInteger(day) || day < 0 || day > 6) continue;
    const date = dateOfSlot(week, day);
    const [start, end] = shift[2].split('–');
    const startsAt = Date.parse(date + 'T' + start + ':00+07:00');
    const endsAt = Date.parse(date + 'T' + end + ':00+07:00');
    if (endsAt <= changedAt) continue;
    for (const registration of registrations) {
      const person = staffForRegistration(staff, registration);
      if (!person) {
        unmatched.add(registration.name);
        continue;
      }
      const key = assignmentsKey(person.code, date, code);
      items[key] = { ...oldItems[key], code: person.code, name: person.name, date, shift: code, startsAt, endsAt,
        submittedAt: oldItems[key]?.submittedAt ?? null, notified: oldItems[key]?.notified ?? false };
    }
  }
  return { items, unmatched: [...unmatched] };
}

function checklistTrackingStart(settings) {
  return settings?.matchingEnabled === false ? null : settings?.matchingSince ?? settings?.activatedAt ?? null;
}

function nextCheckAt(items, activatedAt) {
  if (!Number.isFinite(activatedAt)) return null;
  let next = Infinity;
  for (const item of Object.values(items)) {
    if (item.startsAt >= activatedAt && item.submittedAt == null && !item.notified) {
      // Allow the submit trigger one minute to arrive. Lateness uses Google's timestamp.
      next = Math.min(next, item.endsAt + MINUTE);
    }
  }
  return Number.isFinite(next) ? next : null;
}

async function syncPublication(db, week, now = Date.now(), refreshStaff = false) {
  if (!week || workWeek(week) !== week) return;
  const ref = checklistWeek(db, week);
  const publicationRef = db.doc('meda_publications/' + week);
  if (!refreshStaff) {
    const [publication, tracked] = await db.getAll(publicationRef, ref);
    if (publication.exists && tracked.get('version') === 'publication:' + snapshotVersion(publication)) return;
    if (!publication.exists && (!tracked.exists || !tracked.get('version')?.startsWith('publication:'))) return;
  }
  return db.runTransaction(async tx => {
    const [publication, tracked] = await tx.getAll(publicationRef, ref);
    const old = tracked.data();
    let version = publication.exists ? 'publication:' + snapshotVersion(publication) : null;
    let changedAt = publication.updateTime?.toMillis() ?? now;
    let cells = {};
    if (!publication.exists && !old?.version?.startsWith('publication:')) {
      // A schedule published by the previous site has names but no employee codes.
      const current = (await tx.get(db.doc('meda/schedule'))).data();
      const legacy = current?.week === week ? current : (await tx.get(db.doc('meda_archive/' + week))).get('schedule');
      if (legacy?.week === week) {
        version = 'legacy:' + (legacy.at ?? 0);
        changedAt = Number(legacy.at) || now;
        cells = Object.fromEntries(Object.entries(legacy.cells || {}).map(([slot, names]) =>
          [slot, Array.isArray(names) ? names.map(name => ({ name: String(name) })) : []]));
      }
    }
    if ((!old && !version) || (!refreshStaff && old?.version === version)) return;
    if (refreshStaff && old?.version === version) changedAt = now;
    const [staff, settings] = await Promise.all([tx.get(db.collection('meda_staff')), tx.get(settingsRef(db))]);
    if (publication.exists) {
      cells = Object.fromEntries(Object.entries(publication.get('assignments')).map(([slot, people]) =>
        [slot, Array.isArray(people) ? people.filter(person => typeof person?.name === 'string') : []]));
    }
    const { items, unmatched } = checklistItems(week, cells, staffFrom(staff), old?.items || {}, changedAt);
    tx.set(ref, { week, version, items, nextCheckAt: nextCheckAt(items, checklistTrackingStart(settings.data())) });
    if (publication.exists && version !== old?.version) {
      const names = Object.fromEntries(Object.entries(cells).map(([slot, regs]) => [slot, regs.map(reg => reg.name)]));
      const note = unmatched.length ? '\n\nChưa ghép được mã nhân viên: ' + unmatched.join(', ') : '';
      tx.create(messageRef(db, 'published', week, version), queueEntry(
        scheduleMessage('Lịch đã công bố', week, names) + note, now));
    }
  });
}

async function syncCurrentPublications(db, now = Date.now(), refreshStaff = true, currentConfig) {
  const week = workWeek(dateInVietnam(now));
  const configWeek = currentConfig ? currentConfig.week : (await db.doc('meda/config').get()).get('week');
  await Promise.all([...new Set([week, configWeek].filter(Boolean))].map(value =>
    syncPublication(db, value, now, refreshStaff)));
}

async function queueRegistration(db, registrationId, now = Date.now()) {
  const notice = messageRef(db, 'registration', registrationId);
  return db.runTransaction(async tx => {
    const [source, previous] = await tx.getAll(db.doc('meda_regs/' + registrationId), notice);
    if (!source.exists) {
      if (previous.exists && Number.isFinite(previous.get('nextAttemptAt'))) {
        tx.update(notice, { nextAttemptAt: null, lease: null, parts: [] });
      }
      return;
    }
    const sourceVersion = snapshotVersion(source);
    if (previous.get('sourceVersion') === sourceVersion) return;
    const record = cleanRegistration({ ...source.data(), id: source.id });
    if (workWeek(record.week) !== record.week) return;
    const slots = [];
    DAY_NAMES.forEach((label, day) => {
      const selected = SHIFTS.filter(([code]) => record.slots[day + code]).map(([, shift]) => shift);
      if (selected.length) slots.push(label + ' ' + dateOfSlot(record.week, day) + ': ' + selected.join(', '));
    });
    const identity = record.employeeCode ? record.name + ' (' + record.employeeCode + ')' : record.name;
    const text = ['Đăng ký ca · Tuần ' + record.week, identity, ...slots].join('\n');
    tx.set(notice, { ...queueEntry(text, Math.max(now, source.updateTime.toMillis() + 45000)),
      sourceVersion, registrationPath: source.ref.path });
  });
}

async function reviewRegistrationDeadline(db, now) {
  return db.runTransaction(async tx => {
    const trackingRef = db.doc('meda_operations/registration');
    const [config, tracking] = await tx.getAll(db.doc('meda/config'), trackingRef);
    const week = config.get('week');
    const deadline = config.get('deadlineMs');
    const activatedAt = tracking.get('activatedAt') ?? now;
    if (!week || workWeek(week) !== week || !Number.isFinite(deadline) ||
        deadline < activatedAt || deadline > now || config.get('forceOpen') === true) {
      if (!tracking.exists) tx.create(trackingRef, { activatedAt });
      return;
    }
    const resultRef = db.doc('meda_registration_weeks/' + week);
    if ((await tx.get(resultRef)).get('deadline') === deadline) return { week, deadline };
    const [staff, regs] = await Promise.all([tx.get(db.collection('meda_staff')), tx.get(regsIn(db, week))]);
    const notice = messageRef(db, 'registration-closed', week, deadline);
    const alreadyQueued = (await tx.get(notice)).exists;
    const people = staffFrom(staff);
    const registrations = regsFrom(regs).filter(record => record.ts > 0 && record.ts < deadline);
    const matched = new Set();
    const unmatched = [];
    for (const record of registrations) {
      const person = staffForRegistration(people, record);
      if (person) matched.add(person.code);
      else unmatched.push(record.name);
    }
    const employees = people.filter(person => person.active && person.activeSince?.toMillis() <= deadline)
      .map(person => ({ code: person.code, name: person.name, registered: matched.has(person.code) }));
    const missing = employees.filter(person => !person.registered).map(person => person.name + ' (' + person.code + ')');
    const schedule = buildSchedule(registrations, config.get('per') || 2);
    const report = [scheduleMessage('Lịch dự kiến sau khi chốt đăng ký', week, resultToCells(schedule.result)),
      'Hạn chót: ' + formatInstant(deadline),
      employees.length ? 'Chưa đăng ký đúng hạn: ' + (missing.join(', ') || 'Không có.') : 'Chưa có nhân viên được theo dõi.',
      ...(unmatched.length ? ['Phiếu cần đối chiếu: ' + [...new Set(unmatched)].join(', ')] : []),
    ].join('\n\n');
    if (!tracking.exists) tx.create(trackingRef, { activatedAt });
    tx.set(resultRef, { week, deadline, employees, recordedAt: now });
    if (!alreadyQueued) tx.create(notice, queueEntry(report, now));
    return { week, deadline };
  });
}

async function reviewMissingChecklists(db, now) {
  const activatedAt = checklistTrackingStart((await settingsRef(db).get()).data());
  if (!Number.isFinite(activatedAt)) return;
  const ready = await db.collection('meda_checklist_weeks').where('nextCheckAt', '<=', now).limit(12).get();
  for (const snapshot of ready.docs) {
    await db.runTransaction(async tx => {
      const data = (await tx.get(snapshot.ref)).data();
      if (!Number.isFinite(data?.nextCheckAt) || data.nextCheckAt > now) return;
      const due = Object.entries(data.items).filter(([, item]) => item.startsAt >= activatedAt &&
        item.endsAt + MINUTE <= now && item.submittedAt == null && !item.notified);
      if (due.length) {
        const lines = due.map(([, item]) => {
          const shift = SHIFTS.find(([key]) => key === item.shift)[1];
          item.notified = true;
          return item.name + ' (' + item.code + ') · ' + shift + ' · ' + item.date;
        });
        tx.create(messageRef(db, 'missing-checklists', data.week, due.map(([key]) => key).sort()),
          queueEntry(['Thiếu checklist cuối ca', ...lines].join('\n'), now));
      }
      tx.update(snapshot.ref, { items: data.items, nextCheckAt: nextCheckAt(data.items, activatedAt) });
    });
  }
}

module.exports = {
  settingsRef, checklistWeek, matchChecklist, shiftFor, workWeek, formatInstant, checklistTrackingStart, nextCheckAt,
  checklistItems, syncPublication, syncCurrentPublications, queueRegistration,
  reviewRegistrationDeadline, reviewMissingChecklists,
};
