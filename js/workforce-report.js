const DAY = 86400000;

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
  for (const week of data.checklists) {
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
  for (const week of data.registrations) {
    for (const result of week.employees) {
      const row = employee(result.code, result.name);
      if (result.registered) row.registered++;
      else row.missedRegistration++;
    }
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
}
