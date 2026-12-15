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

export const DAILY_CUPS_KPI = 5;
export const DAILY_SEEDING_KPI = 5;

function leaderEvalScore(ev = {}) {
  if (ev.complianceRate !== null && ev.complianceRate !== undefined && ev.complianceRate !== '' && Number.isFinite(Number(ev.complianceRate))) {
    return Number(ev.complianceRate);
  }
  const s1 = ev.stage1PreShift === 'Đúng giờ' ? 1 : (ev.stage1PreShift === 'Đi muộn có phép' ? 0.5 : 0);
  const s2 = ev.stage2Setup === 'Đạt' ? 1 : 0;
  const s3 = ev.stage3Service === 'Tốt' ? 1 : (ev.stage3Service === 'Đạt' ? 0.8 : 0.4);
  const s4 = ev.stage4Closing === 'Đạt' ? 1 : 0;
  return Math.round(((s1 + s2 + s3 + s4) / 4) * 1000) / 10;
}

function parseLeadingCups(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === 'string') {
    const m = raw.trim().match(/^(\d+(?:\.\d+)?)\b/);
    if (m) return Number(m[1]);
  }
  return null;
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
  const resolveCode = (rawCode, rawName) => {
    if (rawCode) return rawCode;
    if (rawName) {
      const matched = byName.get(nameKey(rawName)) || [];
      if (matched.length === 1) return matched[0].code;
    }
    return null;
  };

  const rows = new Map();
  const accByRow = new Map();
  function employee(code, name, date = '') {
    const safeCode = code || ('NAME:' + nameKey(name));
    const mapKey = perDay ? `${date}|${safeCode}` : safeCode;
    if (!rows.has(mapKey)) {
      const entry = {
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
        leaderEvalCount: 0,
        leaderAvgScore: null,
        cupsSold: 0,
        cupsDays: 0,
        cupsTarget: 0,
        cupsKpiPct: null,
        seedingDays: 0,
        seedingTarget: 0,
        seedingKpiPct: null,
        score: null,
        grade: 'Chưa có dữ liệu',
      };
      rows.set(mapKey, entry);
      accByRow.set(entry, {
        leaderScoreSum: 0,
        leaderCupsByDate: new Map(),
        orderCupsByDate: new Map(),
        seedingDateSet: new Set(),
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
          accByRow.get(row).seedingDateSet.add(item.date);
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
    const code = resolveCode(sub.matchedCode || null, sub.employee);
    const safeCode = code || ('NAME:' + nameKey(sub.employee));
    const seeding = Number(sub.seedingCount ?? sub.structured?.seedingCount ?? 0);
    const slotKey = [sub.date, sub.shift || '', safeCode].join('|');
    const reportType = sub.reportType || 'cuoi_ca';
    let row = null;
    const getRow = () => (row || (row = employee(code, sub.employee, sub.date)));

    if (Number.isFinite(seeding) && seeding > 0) {
      const target = getRow();
      target.seedingCount += seeding;
      accByRow.get(target).seedingDateSet.add(sub.date);
    }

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
      const acc = accByRow.get(target);
      acc.seedingDateSet.add(sub.date);
      const parsedCups = parseLeadingCups(sub.structured?.dailyOrders);
      if (parsedCups !== null) {
        acc.orderCupsByDate.set(sub.date, Math.max(acc.orderCupsByDate.get(sub.date) || 0, parsedCups));
      }
      if (sub.status === 'late') {
        target.closeLate++;
        target.late++;
      } else {
        target.closeOnTime++;
        target.onTime++;
      }
      target.completed += sub.assessment?.completed ?? 0;
      target.incomplete += sub.assessment?.incomplete ?? 0;
    } else if (reportType !== 'dau_ca') {
      const parsedCups = parseLeadingCups(sub.structured?.dailyOrders);
      if (parsedCups !== null) {
        const target = getRow();
        const acc = accByRow.get(target);
        acc.orderCupsByDate.set(sub.date, Math.max(acc.orderCupsByDate.get(sub.date) || 0, parsedCups));
      }
    }
  }

  for (const ev of data.leaderEvaluations || []) {
    if (!ev?.date || ev.date < range.firstDay || ev.date >= range.nextMonth) continue;
    const code = resolveCode(ev.employeeCode || null, ev.employee);
    const row = employee(code, ev.employee || '', ev.date);
    const acc = accByRow.get(row);
    row.leaderEvalCount++;
    acc.leaderScoreSum += leaderEvalScore(ev);
    const hasCups = ev.cupsSold !== null && ev.cupsSold !== undefined && ev.cupsSold !== '' && Number.isFinite(Number(ev.cupsSold));
    if (hasCups) {
      const cupsVal = Math.max(0, Number(ev.cupsSold));
      acc.leaderCupsByDate.set(ev.date, (acc.leaderCupsByDate.get(ev.date) || 0) + cupsVal);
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
    const acc = accByRow.get(row);
    if (row.leaderEvalCount > 0) {
      row.leaderAvgScore = Math.round((acc.leaderScoreSum / row.leaderEvalCount) * 10) / 10;
    }

    const cupDates = new Set([...acc.leaderCupsByDate.keys(), ...acc.orderCupsByDate.keys()]);
    row.cupsDays = cupDates.size;
    let totalCups = 0;
    for (const d of cupDates) {
      totalCups += acc.leaderCupsByDate.has(d) ? acc.leaderCupsByDate.get(d) : acc.orderCupsByDate.get(d);
    }
    row.cupsSold = Math.round(totalCups * 10) / 10;
    row.cupsTarget = row.cupsDays * DAILY_CUPS_KPI;
    row.cupsKpiPct = row.cupsTarget > 0 ? Math.min(100, Math.round((row.cupsSold / row.cupsTarget) * 100)) : null;

    row.seedingDays = acc.seedingDateSet.size;
    row.seedingTarget = row.seedingDays * DAILY_SEEDING_KPI;
    row.seedingKpiPct = row.seedingTarget > 0 ? Math.min(100, Math.round((row.seedingCount / row.seedingTarget) * 100)) : null;

    const totalTimely = row.onTime + row.late + row.missing;
    const totalAssessed = row.completed + row.incomplete;
    const totalRegs = perDay ? 0 : (row.registered + row.missedRegistration);
    let weighted = 0;
    let weightSum = 0;
    if (totalTimely > 0) {
      const timelyPct = ((row.onTime + row.late * 0.5) / totalTimely) * 100;
      weighted += timelyPct * 0.2;
      weightSum += 0.2;
    }
    if (totalAssessed > 0) {
      const qualityPct = (row.completed / totalAssessed) * 100;
      weighted += qualityPct * 0.15;
      weightSum += 0.15;
    }
    if (row.leaderAvgScore !== null) {
      weighted += row.leaderAvgScore * 0.3;
      weightSum += 0.3;
    }
    if (row.cupsKpiPct !== null) {
      weighted += row.cupsKpiPct * 0.15;
      weightSum += 0.15;
    }
    if (row.seedingKpiPct !== null) {
      weighted += row.seedingKpiPct * 0.15;
      weightSum += 0.15;
    }
    if (totalRegs > 0) {
      const regPct = (row.registered / totalRegs) * 100;
      weighted += regPct * 0.05;
      weightSum += 0.05;
    }
    row.score = weightSum > 0 ? Math.round(weighted / weightSum) : null;
    row.grade = gradeForScore(row.score);
  }

  if (perDay) {
    return [...rows.values()]
      .filter(r =>
        (r.onTime + r.late + r.missing > 0) ||
        (r.completed + r.incomplete > 0) ||
        r.seedingCount > 0 ||
        r.leaderEvalCount > 0 ||
        r.cupsDays > 0 ||
        r.seedingDays > 0,
      )
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
}
