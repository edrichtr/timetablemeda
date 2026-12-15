const DAY = 86400000;

const nameKey = name => String(name || '').trim().normalize('NFC').replace(/\p{Diacritic}/gu, '')
  .replace(/[đĐ]/g, 'd').replace(/\s+/g, ' ').toLowerCase();

export function monthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const firstDay = month + '-01';
  const first = new Date(firstDay + 'T00:00:00Z');
  const monday = new Date(first.getTime() - ((first.getUTCDay() + 6) % 7) * DAY);
  const firstWeek = monday.toISOString().slice(0, 10);
  first.setUTCMonth(first.getUTCMonth() + 1);
  return { firstDay, firstWeek, nextMonth: first.toISOString().slice(0, 10) };
}

export function performanceRows(staff, data, range, checklistStart, now = Date.now()) {
  const names = new Map(staff.map(person => [person.code, person.name]));
  const rows = new Map();
  function employee(code, name) {
    if (!rows.has(code)) {
      rows.set(code, {
        code, name: names.get(code) || name, onTime: 0, late: 0, missing: 0,
        registered: 0, missedRegistration: 0, completed: 0, incomplete: 0,
      });
    }
    return rows.get(code);
  }
  for (const person of staff) if (person.active) employee(person.code, person.name);
  for (const week of data.checklists || []) {
    for (const item of Object.values(week.items || {})) {
      if (item.date < range.firstDay || item.date >= range.nextMonth || item.endsAt > now) continue;
      const tracked = item.notified || (Number.isFinite(checklistStart) && item.startsAt >= checklistStart);
      if (item.submittedAt == null && !tracked) continue;
      const row = employee(item.code, item.name);
      if (item.submittedAt == null) row.missing++;
      else if (item.submittedAt <= item.endsAt) row.onTime++;
      else row.late++;
      row.completed += item.assessment?.completed ?? 0;
      row.incomplete += item.assessment?.incomplete ?? 0;
    }
  }
  for (const week of data.registrations || []) {
    for (const result of week.employees || []) {
      const row = employee(result.code, result.name);
      if (result.registered) row.registered++;
      else row.missedRegistration++;
    }
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
}

export function gradeForScore(score) {
  if (score === null || score === undefined) return 'Chưa có dữ liệu';
  if (score >= 90) return 'Xuất sắc';
  if (score >= 75) return 'Tốt';
  if (score >= 60) return 'Cần cải thiện';
  return 'Cảnh báo';
}

export function performanceSummaryRows(staff, data, range, checklistStart, now = Date.now()) {
  return collectPerformanceRows(staff, data, range, checklistStart, now, false);
}

export function dailyPerformanceRows(staff, data, range, checklistStart, now = Date.now()) {
  return collectPerformanceRows(staff, data, range, checklistStart, now, true);
}

function collectPerformanceRows(staff, data, range, checklistStart, now = Date.now(), perDay = false) {
  const names = new Map(staff.map(person => [person.code, person.name]));
  const byName = new Map();
  for (const person of staff) {
    const k = nameKey(person.name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(person);
  }
  const rows = new Map();
  function employee(code, name, date = '') {
    const safeCode = code || ('NAME:' + nameKey(name));
    const mapKey = perDay ? `${date}|${safeCode}` : safeCode;
    if (!rows.has(mapKey)) {
      rows.set(mapKey, {
        ...(perDay ? { date } : {}),
        code: safeCode,
        name: names.get(safeCode) || name || safeCode,
        onTime: 0,
        late: 0,
        missing: 0,
        openOnTime: 0,
        openLate: 0,
        openMissing: 0,
        closeOnTime: 0,
        closeLate: 0,
        closeMissing: 0,
        totalLateMinutes: 0,
        registered: 0,
        missedRegistration: 0,
        completed: 0,
        incomplete: 0,
        seedingCount: 0,
        score: null,
        grade: 'Chưa có dữ liệu',
      });
    }
    return rows.get(mapKey);
  }

  if (!perDay) {
    for (const person of staff) if (person.active) employee(person.code, person.name);
  }

  const coveredEnd = new Set();
  const coveredOpen = new Set();

  for (const week of data.checklists || []) {
    for (const item of Object.values(week.items || {})) {
      if (item.date < range.firstDay || item.date >= range.nextMonth) continue;
      const openDueAt = Number.isFinite(item.openDueAt) ? item.openDueAt : item.startsAt + 30 * 60000;
      const key = [item.date, item.shift, item.code].join('|');

      if (item.openSubmittedAt != null) {
        coveredOpen.add(key);
        const row = employee(item.code, item.name, item.date);
        if (item.openSubmittedAt <= openDueAt) {
          row.openOnTime++;
          row.onTime++;
        } else {
          row.openLate++;
          row.late++;
          row.totalLateMinutes += Math.max(1, Math.ceil((item.openSubmittedAt - openDueAt) / 60000));
        }
      } else if (openDueAt <= now && (item.openNotified || (Number.isFinite(checklistStart) && item.startsAt >= checklistStart))) {
        coveredOpen.add(key);
        const row = employee(item.code, item.name, item.date);
        row.openMissing++;
        row.missing++;
      }

      if (item.endsAt <= now) {
        const tracked = item.notified || (Number.isFinite(checklistStart) && item.startsAt >= checklistStart);
        if (item.submittedAt != null || tracked) {
          coveredEnd.add(key);
          const row = employee(item.code, item.name, item.date);
          if (item.submittedAt == null) {
            row.closeMissing++;
            row.missing++;
          } else if (item.submittedAt <= item.endsAt) {
            row.closeOnTime++;
            row.onTime++;
          } else {
            row.closeLate++;
            row.late++;
          }
          row.completed += item.assessment?.completed ?? 0;
          row.incomplete += item.assessment?.incomplete ?? 0;
        }
      }
    }
  }

  // Merge direct web/form submissions so in-page checklists immediately reflect in performance
  const seenSubKeys = new Set();
  for (const sub of data.submissions || []) {
    if (!sub.date || sub.date < range.firstDay || sub.date >= range.nextMonth) continue;
    let code = sub.matchedCode || null;
    if (!code && sub.employee) {
      const matched = byName.get(nameKey(sub.employee)) || [];
      if (matched.length === 1) code = matched[0].code;
    }
    const safeCode = code || ('NAME:' + nameKey(sub.employee));
    const seeding = Number(sub.seedingCount ?? sub.structured?.seedingCount ?? 0);
    const slotKey = [sub.date, sub.shift || '', safeCode].join('|');
    const reportType = sub.reportType || 'cuoi_ca';
    let row = null;
    const getRow = () => (row || (row = employee(code, sub.employee, sub.date)));

    if (Number.isFinite(seeding) && seeding > 0) getRow().seedingCount += seeding;

    if (reportType === 'dau_ca') {
      if (!coveredOpen.has(slotKey) && !seenSubKeys.has('open|' + slotKey)) {
        seenSubKeys.add('open|' + slotKey);
        const target = getRow();
        if (sub.status === 'late') {
          target.openLate++;
          target.late++;
          target.totalLateMinutes += Number(sub.lateMinutes || 1);
        } else {
          target.openOnTime++;
          target.onTime++;
        }
        target.completed += sub.assessment?.completed ?? 0;
        target.incomplete += sub.assessment?.incomplete ?? 0;
      }
    } else if (!coveredEnd.has(slotKey) && !seenSubKeys.has('end|' + slotKey)) {
      seenSubKeys.add('end|' + slotKey);
      const target = getRow();
      if (sub.status === 'late') {
        target.closeLate++;
        target.late++;
      } else {
        target.closeOnTime++;
        target.onTime++;
      }
      target.completed += sub.assessment?.completed ?? 0;
      target.incomplete += sub.assessment?.incomplete ?? 0;
    }
  }

  if (!perDay) {
    for (const week of data.registrations || []) {
      for (const result of week.employees || []) {
        const row = employee(result.code, result.name);
        if (result.registered) row.registered++;
        else row.missedRegistration++;
      }
    }
  }

  for (const row of rows.values()) {
    const totalTimely = row.onTime + row.late + row.missing;
    const totalAssessed = row.completed + row.incomplete;
    const totalRegs = perDay ? 0 : (row.registered + row.missedRegistration);
    let weighted = 0;
    let weightSum = 0;
    if (totalTimely > 0) {
      const timelyPct = ((row.onTime + row.late * 0.5) / totalTimely) * 100;
      weighted += timelyPct * 0.5;
      weightSum += 0.5;
    }
    if (totalAssessed > 0) {
      const qualityPct = (row.completed / totalAssessed) * 100;
      weighted += qualityPct * 0.4;
      weightSum += 0.4;
    }
    if (totalRegs > 0) {
      const regPct = (row.registered / totalRegs) * 100;
      weighted += regPct * 0.1;
      weightSum += 0.1;
    }
    row.score = weightSum > 0 ? Math.round(weighted / weightSum) : null;
    row.grade = gradeForScore(row.score);
  }

  if (perDay) {
    return [...rows.values()]
      .filter(r => (r.onTime + r.late + r.missing > 0) || (r.completed + r.incomplete > 0) || r.seedingCount > 0)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
}
