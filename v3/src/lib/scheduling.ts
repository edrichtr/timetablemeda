import { SHIFTS, DAY_NAMES } from './constants';

export interface RegistrationRecord {
  id: string;
  name: string;
  week: string;
  employeeCode: string;
  slots: Record<string, boolean>;
  ts: number;
  owner?: string;
}

export interface ScheduleAssignment {
  name: string;
  employeeCode?: string;
}

export interface RawRecordInput {
  id?: string;
  name?: unknown;
  week?: unknown;
  employeeCode?: unknown;
  slots?: unknown;
  ts?: unknown;
  owner?: string;
}

export function cleanRegistration(record: RawRecordInput): RegistrationRecord {
  const tsVal = (record.ts as { toMillis?: () => number } | null)?.toMillis?.() ?? (Number(record.ts) || 0);
  return {
    id: String(record.id || ''),
    name: String(record.name || ''),
    week: String(record.week || ''),
    employeeCode: String(record.employeeCode || '').trim().toUpperCase(),
    slots: record.slots && typeof record.slots === 'object' ? (record.slots as Record<string, boolean>) : {},
    ts: tsVal,
    ...(record.owner ? { owner: record.owner } : {}),
  };
}

/**
 * Fill slots with the fewest candidates first, prioritizing people with
 * the fewest assignments and breaking ties by earliest submission timestamp.
 */
export function buildSchedule(registrations: RegistrationRecord[], perSlot = 2) {
  const sorted = [...registrations].sort(
    (a, b) => a.ts - b.ts || a.name.localeCompare(b.name, 'vi'),
  );
  const counts: Record<string, number> = Object.fromEntries(sorted.map(record => [record.id, 0]));
  const result: RegistrationRecord[][][] = DAY_NAMES.map(() => SHIFTS.map(() => []));
  const allSlots: Array<{ dayIdx: number; shiftIdx: number; candidates: RegistrationRecord[] }> = [];

  DAY_NAMES.forEach((_, dayIdx) =>
    SHIFTS.forEach(([code], shiftIdx) =>
      allSlots.push({ dayIdx, shiftIdx, candidates: sorted.filter(r => r.slots[dayIdx + code]) }),
    ),
  );
  allSlots.sort((a, b) => a.candidates.length - b.candidates.length || a.dayIdx - b.dayIdx || a.shiftIdx - b.shiftIdx);

  for (const slot of allSlots) {
    const picked = slot.candidates
      .slice()
      .sort((a, b) => counts[a.id] - counts[b.id] || a.ts - b.ts || a.name.localeCompare(b.name, 'vi'))
      .slice(0, perSlot);
    for (const person of picked) counts[person.id]++;
    result[slot.dayIdx][slot.shiftIdx] = picked;
  }
  return { result, counts, registrations: sorted };
}

export function resultToCells<T = string>(
  result: RegistrationRecord[][][],
  value: (record: RegistrationRecord) => T = (r => r.name as unknown as T),
): Record<string, T[]> {
  const cells: Record<string, T[]> = {};
  DAY_NAMES.forEach((_, dayIdx) =>
    SHIFTS.forEach(([code], shiftIdx) => {
      const assigned = result[dayIdx]?.[shiftIdx] || [];
      if (assigned.length) cells[dayIdx + code] = assigned.map(value);
    }),
  );
  return cells;
}

export function isPublishedSchedule(schedule: { week?: string; cells?: Record<string, unknown> } | null, config: { week?: string } | null): boolean {
  return Boolean(schedule && config && schedule.week === config.week && schedule.cells);
}

export function weekRegistrations(regs: RegistrationRecord[], config: { week?: string } | null): RegistrationRecord[] {
  return config ? regs.filter(r => !r.week || r.week === config.week) : [];
}
