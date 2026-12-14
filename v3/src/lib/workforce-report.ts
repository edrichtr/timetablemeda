import { FormattedAnswer, PhotoEvidence } from './checklist-templates';

const DAY = 86400000;

const nameKey = (name: unknown) => String(name || '').trim().normalize('NFC').replace(/\p{Diacritic}/gu, '')
  .replace(/[đĐ]/g, 'd').replace(/\s+/g, ' ').toLowerCase();

export interface StaffMember {
  code: string;
  name: string;
  active: boolean;
  activeSince?: number | { toMillis?: () => number } | null;
}

export interface ChecklistSubmission {
  id?: string;
  source?: string;
  formId?: string;
  responseId?: string;
  templateId?: string;
  templateTitle?: string;
  reportType?: string;
  employee: string;
  matchedCode?: string | null;
  date: string;
  shift: string;
  submittedAt: number;
  receivedAt?: number;
  dueAtMs?: number | null;
  lateMinutes?: number;
  status: string;
  assessment?: { completed?: number; incomplete?: number };
  seedingCount?: number;
  lowStockAlert?: string;
  photos?: PhotoEvidence[];
  structured?: Record<string, unknown>;
  answers?: FormattedAnswer[];
}

export interface PerformanceSummaryRow {
  code: string;
  name: string;
  onTime: number;
  late: number;
  missing: number;
  openOnTime: number;
  openLate: number;
  openMissing: number;
  closeOnTime: number;
  closeLate: number;
  closeMissing: number;
  totalLateMinutes: number;
  registered: number;
  missedRegistration: number;
  completed: number;
  incomplete: number;
  seedingCount: number;
  score: number | null;
  grade: string;
}

export function monthRange(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const firstDay = month + '-01';
  const first = new Date(firstDay + 'T00:00:00Z');
  const monday = new Date(first.getTime() - ((first.getUTCDay() + 6) % 7) * DAY);
  const firstWeek = monday.toISOString().slice(0, 10);
  first.setUTCMonth(first.getUTCMonth() + 1);
  return { firstDay, firstWeek, nextMonth: first.toISOString().slice(0, 10) };
}

export function gradeForScore(score: number | null | undefined): string {
  if (score === null || score === undefined) return 'Chưa có dữ liệu';
  if (score >= 90) return 'Xuất sắc';
  if (score >= 75) return 'Tốt';
  if (score >= 60) return 'Cần cải thiện';
  return 'Cảnh báo';
}

export function performanceSummaryRows(
  staff: StaffMember[],
  data: {
    checklists?: Array<{ items?: Record<string, Record<string, unknown>> }>;
    registrations?: Array<{ employees?: Array<{ code: string; name: string; registered: boolean }> }>;
    submissions?: ChecklistSubmission[];
  },
  range: { firstDay: string; firstWeek: string; nextMonth: string },
  checklistStart: number | null,
  now = Date.now(),
): PerformanceSummaryRow[] {
  const names = new Map(staff.map(person => [person.code, person.name]));
  const byName = new Map<string, StaffMember[]>();
  for (const person of staff) {
    const k = nameKey(person.name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k)!.push(person);
  }

  const rows = new Map<string, PerformanceSummaryRow>();
  function employee(code: string | null | undefined, name: string): PerformanceSummaryRow {
    const safeCode = code || ('NAME:' + nameKey(name));
    if (!rows.has(safeCode)) {
      rows.set(safeCode, {
        code: safeCode,
        name: names.get(safeCode) || name || safeCode,
        onTime: 0, late: 0, missing: 0,
        openOnTime: 0, openLate: 0, openMissing: 0,
        closeOnTime: 0, closeLate: 0, closeMissing: 0,
        totalLateMinutes: 0,
        registered: 0, missedRegistration: 0,
        completed: 0, incomplete: 0, seedingCount: 0,
        score: null, grade: 'Chưa có dữ liệu',
      });
    }
    return rows.get(safeCode)!;
  }

  for (const person of staff) if (person.active) employee(person.code, person.name);

  const coveredEnd = new Set<string>();
  const coveredOpen = new Set<string>();

  for (const week of data.checklists || []) {
    for (const rawItem of Object.values(week.items || {})) {
      const item = rawItem as {
        code: string; name: string; date: string; shift: string;
        startsAt: number; endsAt: number; openDueAt?: number;
        openSubmittedAt?: number | null; openNotified?: boolean;
        submittedAt?: number | null; notified?: boolean;
        assessment?: { completed?: number; incomplete?: number };
      };
      if (item.date < range.firstDay || item.date >= range.nextMonth) continue;
      const openDueAt = Number.isFinite(item.openDueAt) ? item.openDueAt! : item.startsAt + 30 * 60000;
      const key = [item.date, item.shift, item.code].join('|');

      if (item.openSubmittedAt != null) {
        coveredOpen.add(key);
        const row = employee(item.code, item.name);
        if (item.openSubmittedAt <= openDueAt) {
          row.openOnTime++;
          row.onTime++;
        } else {
          row.openLate++;
          row.late++;
          row.totalLateMinutes += Math.max(1, Math.ceil((item.openSubmittedAt - openDueAt) / 60000));
        }
      } else if (openDueAt <= now && (item.openNotified || (checklistStart != null && Number.isFinite(checklistStart) && item.startsAt >= checklistStart))) {
        coveredOpen.add(key);
        const row = employee(item.code, item.name);
        row.openMissing++;
        row.missing++;
      }

      if (item.endsAt <= now) {
        const tracked = item.notified || (checklistStart != null && Number.isFinite(checklistStart) && item.startsAt >= checklistStart);
        if (item.submittedAt != null || tracked) {
          coveredEnd.add(key);
          const row = employee(item.code, item.name);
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

  const seenSubKeys = new Set<string>();
  for (const sub of data.submissions || []) {
    if (!sub.date || sub.date < range.firstDay || sub.date >= range.nextMonth) continue;
    let code = sub.matchedCode || null;
    if (!code && sub.employee) {
      const matched = byName.get(nameKey(sub.employee)) || [];
      if (matched.length === 1) code = matched[0].code;
    }
    const row = employee(code, sub.employee);
    const seeding = Number(sub.seedingCount ?? sub.structured?.seedingCount ?? 0);
    if (Number.isFinite(seeding) && seeding > 0) row.seedingCount += seeding;

    const slotKey = [sub.date, sub.shift || '', row.code].join('|');
    const reportType = sub.reportType || 'cuoi_ca';
    if (reportType === 'dau_ca') {
      if (!coveredOpen.has(slotKey) && !seenSubKeys.has('open|' + slotKey)) {
        seenSubKeys.add('open|' + slotKey);
        if (sub.status === 'late') {
          row.openLate++;
          row.late++;
          row.totalLateMinutes += Number(sub.lateMinutes || 1);
        } else {
          row.openOnTime++;
          row.onTime++;
        }
        row.completed += sub.assessment?.completed ?? 0;
        row.incomplete += sub.assessment?.incomplete ?? 0;
      }
    } else if (!coveredEnd.has(slotKey) && !seenSubKeys.has('end|' + slotKey)) {
      seenSubKeys.add('end|' + slotKey);
      if (sub.status === 'late') {
        row.closeLate++;
        row.late++;
      } else {
        row.closeOnTime++;
        row.onTime++;
      }
      row.completed += sub.assessment?.completed ?? 0;
      row.incomplete += sub.assessment?.incomplete ?? 0;
    }
  }

  for (const week of data.registrations || []) {
    for (const result of week.employees || []) {
      const row = employee(result.code, result.name);
      if (result.registered) row.registered++;
      else row.missedRegistration++;
    }
  }

  for (const row of rows.values()) {
    const totalTimely = row.onTime + row.late + row.missing;
    const totalAssessed = row.completed + row.incomplete;
    const totalRegs = row.registered + row.missedRegistration;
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

  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
}
