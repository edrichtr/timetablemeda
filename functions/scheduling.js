const SHIFTS = [
  ['C', 'Chiều', '14:00–16:00'],
  ['T1', 'Ca 1 tối', '18:00–20:00'],
  ['T2', 'Ca 2 tối', '20:00–22:00'],
];
const DAY_NAMES = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];
const EMPLOYEE_CODE = /^[A-Z0-9][A-Z0-9_-]{0,23}$/;

function cleanRegistration(record) {
  return {
    id: String(record.id || ''),
    name: String(record.name || ''),
    week: String(record.week || ''),
    employeeCode: String(record.employeeCode || '').trim().toUpperCase(),
    slots: record.slots && typeof record.slots === 'object' ? record.slots : {},
    ts: record.ts?.toMillis?.() ?? (Number(record.ts) || 0),
  };
}

// Fill the slots with the fewest candidates first, prioritizing the people
// with the fewest assignments and using registration time as the tiebreaker.
function buildSchedule(registrations, perSlot = 2) {
  const sorted = [...registrations].sort(
    (a, b) => a.ts - b.ts || a.name.localeCompare(b.name, 'vi')
  );
  const counts = Object.fromEntries(sorted.map(record => [record.id, 0]));
  const result = DAY_NAMES.map(() => SHIFTS.map(() => []));
  const allSlots = [];
  DAY_NAMES.forEach((_, dayIdx) =>
    SHIFTS.forEach(([code], shiftIdx) =>
      allSlots.push({ dayIdx, shiftIdx, candidates: sorted.filter(r => r.slots[dayIdx + code]) })
    )
  );
  allSlots.sort((a, b) => a.candidates.length - b.candidates.length || a.dayIdx - b.dayIdx || a.shiftIdx - b.shiftIdx);
  for (const slot of allSlots) {
    const picked = slot.candidates.slice()
      .sort((a, b) => counts[a.id] - counts[b.id] || a.ts - b.ts || a.name.localeCompare(b.name, 'vi'))
      .slice(0, perSlot);
    for (const person of picked) counts[person.id]++;
    result[slot.dayIdx][slot.shiftIdx] = picked;
  }
  return { result, counts, registrations: sorted };
}

function resultToCells(result, value = record => record.name) {
  const cells = {};
  DAY_NAMES.forEach((_, dayIdx) =>
    SHIFTS.forEach(([code], shiftIdx) => {
      const assigned = result[dayIdx][shiftIdx];
      if (assigned.length) cells[dayIdx + code] = assigned.map(value);
    })
  );
  return cells;
}

module.exports = { SHIFTS, DAY_NAMES, EMPLOYEE_CODE, cleanRegistration, buildSchedule, resultToCells };
