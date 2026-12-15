import { TIMEZONE } from './constants';

export const LEADER_SHIFT_LABELS = ['Ca sáng', 'Ca chiều', 'Ca tối'] as const;
export const LEADER_WORKING_HOURS_PRESETS = ['18h - 22h', '14h - 16h', '18h - 20h', '20h - 22h', 'Ca gãy'] as const;
export const STAGE1_OPTIONS = ['Đúng giờ', 'Đi muộn có phép', 'Đi muộn không phép', 'Nghỉ có phép'] as const;
export const STAGE2_OPTIONS = ['Đạt', 'Muộn', 'Chưa đạt'] as const;
export const STAGE3_OPTIONS = ['Tốt', 'Đạt', 'Chưa đạt'] as const;
export const STAGE4_OPTIONS = ['Đạt', 'Muộn', 'Chưa đạt'] as const;

export type LeaderShiftLabel = (typeof LEADER_SHIFT_LABELS)[number];
export type Stage1Option = (typeof STAGE1_OPTIONS)[number];
export type Stage2Option = (typeof STAGE2_OPTIONS)[number];
export type Stage3Option = (typeof STAGE3_OPTIONS)[number];
export type Stage4Option = (typeof STAGE4_OPTIONS)[number];
export type LeaderGrade = 'Xuất sắc' | 'Đạt chuẩn' | 'Cần nhắc nhở';

export interface LeaderEvaluationEntry {
  id: string;
  date: string;
  employee: string;
  employeeCode?: string;
  shiftLabel: string;
  workingHours: string;
  stage1PreShift: string;
  stage2Setup: string;
  stage3Service: string;
  stage4Closing: string;
  cupsSold?: number | null;
  complianceRate?: number;
  grade?: string;
  notes?: string;
  evaluator?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface LeaderEmployeeSummary {
  employee: string;
  employeeCode: string;
  count: number;
  avgCompliance: number;
  totalCups: number;
  excellentCount: number;
}

export interface LeaderSummary {
  totalShifts: number;
  onTimeRate: number;
  totalCups: number;
  excellentCount: number;
  byEmployee: LeaderEmployeeSummary[];
}

export const LEADER_EVAL_HEADERS: string[] = [
  'Mã đánh giá',
  'Ngày',
  'Nhân viên',
  'Mã NV',
  'Ca làm việc',
  'Giờ làm việc',
  'I. Trước ca (Giờ giấc)',
  'II. Đầu ca (Setup)',
  'III. Trong ca (Phục vụ)',
  'IV. Cuối ca (Báo cáo)',
  'Cốc bán ra',
  'Tỷ lệ tuân thủ',
  'Xếp loại ca',
  'Ghi chú vận hành',
  'Người đánh giá',
  'Cập nhật lúc (VN)',
];

const fmtVn = (ms?: number) => (Number.isFinite(ms)
  ? new Date(ms!).toLocaleString('vi-VN', { timeZone: TIMEZONE })
  : '');

export function evaluateLeaderShift(input: {
  stage1PreShift?: string;
  stage2Setup?: string;
  stage3Service?: string;
  stage4Closing?: string;
}): { complianceRate: number; grade: LeaderGrade } {
  const s1 = input.stage1PreShift === 'Đúng giờ' ? 1 : (input.stage1PreShift === 'Đi muộn có phép' ? 0.5 : 0);
  const s2 = input.stage2Setup === 'Đạt' ? 1 : 0;
  const s3 = input.stage3Service === 'Tốt' ? 1 : (input.stage3Service === 'Đạt' ? 0.8 : 0.4);
  const s4 = input.stage4Closing === 'Đạt' ? 1 : 0;
  const complianceRate = Math.round(((s1 + s2 + s3 + s4) / 4) * 1000) / 10;
  const grade: LeaderGrade = complianceRate >= 90
    ? 'Xuất sắc'
    : (complianceRate >= 75 ? 'Đạt chuẩn' : 'Cần nhắc nhở');
  return { complianceRate, grade };
}

export function formatCompliancePct(rate?: number): string {
  if (!Number.isFinite(Number(rate))) return '0,0%';
  return Number(rate).toFixed(1).replace('.', ',') + '%';
}

export function leaderEvalToSheetRow(entry: Partial<LeaderEvaluationEntry>): Array<string | number> {
  const evalRes = evaluateLeaderShift(entry);
  const rate = Number.isFinite(Number(entry.complianceRate))
    ? Number(entry.complianceRate)
    : evalRes.complianceRate;
  const grade = entry.grade || evalRes.grade;
  const rawCups = entry.cupsSold;
  const cupsCell = rawCups === null || rawCups === undefined || !Number.isFinite(Number(rawCups))
    ? ''
    : Number(rawCups);
  return [
    entry.id || '',
    entry.date || '',
    entry.employee || '',
    entry.employeeCode || '',
    entry.shiftLabel || '',
    entry.workingHours || '',
    entry.stage1PreShift || '',
    entry.stage2Setup || '',
    entry.stage3Service || '',
    entry.stage4Closing || '',
    cupsCell,
    formatCompliancePct(rate),
    grade,
    entry.notes || '',
    entry.evaluator || '',
    fmtVn(Number(entry.updatedAt ?? entry.createdAt)),
  ];
}

export function summarizeLeaderEvaluations(entries: LeaderEvaluationEntry[]): LeaderSummary {
  const list = Array.isArray(entries) ? entries : [];
  const totalShifts = list.length;
  let onTimeCount = 0;
  let totalCups = 0;
  let excellentCount = 0;
  const empMap = new Map<string, {
    employee: string;
    employeeCode: string;
    count: number;
    sumRate: number;
    totalCups: number;
    excellentCount: number;
  }>();

  for (const item of list) {
    const evalRes = evaluateLeaderShift(item);
    const rate = Number.isFinite(Number(item.complianceRate))
      ? Number(item.complianceRate)
      : evalRes.complianceRate;
    const grade = item.grade || evalRes.grade;
    if (item.stage1PreShift === 'Đúng giờ') onTimeCount++;
    if (grade === 'Xuất sắc') excellentCount++;
    const cups = Number(item.cupsSold);
    if (Number.isFinite(cups) && cups > 0) totalCups += cups;

    const name = String(item.employee || '').trim() || 'Chưa rõ';
    const code = String(item.employeeCode || '').trim();
    const key = code || name.toLowerCase();
    const bucket = empMap.get(key) || {
      employee: name,
      employeeCode: code,
      count: 0,
      sumRate: 0,
      totalCups: 0,
      excellentCount: 0,
    };
    bucket.count++;
    bucket.sumRate += rate;
    if (Number.isFinite(cups) && cups > 0) bucket.totalCups += cups;
    if (grade === 'Xuất sắc') bucket.excellentCount++;
    if (!bucket.employeeCode && code) bucket.employeeCode = code;
    empMap.set(key, bucket);
  }

  const onTimeRate = totalShifts ? Math.round((onTimeCount / totalShifts) * 1000) / 10 : 0;
  const byEmployee = [...empMap.values()]
    .map(b => ({
      employee: b.employee,
      employeeCode: b.employeeCode,
      count: b.count,
      avgCompliance: Math.round((b.sumRate / b.count) * 10) / 10,
      totalCups: b.totalCups,
      excellentCount: b.excellentCount,
    }))
    .sort((a, b) => a.employee.localeCompare(b.employee, 'vi'));

  return { totalShifts, onTimeRate, totalCups, excellentCount, byEmployee };
}

export interface DailyShiftRosterItem {
  key: string;
  date: string;
  employee: string;
  employeeCode: string;
  shiftLabel: LeaderShiftLabel;
  workingHours: string;
  shiftCodes: Array<'C' | 'T1' | 'T2'>;
}

export interface DailyShiftRosterResult {
  date: string;
  week: string;
  dayIdx: number;
  source: 'schedule' | 'registration' | 'none';
  items: DailyShiftRosterItem[];
}

export interface RosterScheduleLike {
  week?: string;
  cells?: Record<string, Array<string | { name?: string; employeeCode?: string }>>;
}

export interface RosterRegistrationLike {
  week?: string;
  name?: string;
  employeeCode?: string;
  slots?: Record<string, boolean>;
}

export interface RosterStaffLike {
  code: string;
  name: string;
}

const DAY_MS = 86400000;
const normName = (value: unknown) =>
  String(value || '')
    .trim()
    .normalize('NFC')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/\s+/g, ' ')
    .toLowerCase();

function mondayOfIsoDate(dateStr: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
  const utc = Date.parse(dateStr + 'T00:00:00Z');
  if (!Number.isFinite(utc)) return null;
  const dayIdx = (new Date(utc).getUTCDay() + 6) % 7;
  const monday = new Date(utc - dayIdx * DAY_MS).toISOString().slice(0, 10);
  return { monday, dayIdx };
}

function resolvePersonIdentity(rawName: unknown, rawCode: unknown, staff: RosterStaffLike[] = []) {
  let name = String(rawName || '').trim();
  let code = String(rawCode || '').trim().toUpperCase();
  const paren = name.match(/^(.+?)\s*\(([A-Z0-9][A-Z0-9_-]{0,23})\)$/i);
  if (paren) {
    name = paren[1].trim();
    if (!code) code = paren[2].toUpperCase();
  }
  const byCode = code ? staff.find(s => String(s.code || '').toUpperCase() === code) : null;
  if (byCode) return { employee: byCode.name || name || byCode.code, employeeCode: byCode.code };
  const targetNorm = normName(name);
  if (targetNorm) {
    const matches = staff.filter(s => normName(s.name) === targetNorm);
    if (matches.length === 1) {
      return { employee: matches[0].name || name, employeeCode: matches[0].code || code };
    }
  }
  return { employee: name, employeeCode: code };
}

export function buildDailyShiftRoster({
  date,
  configWeek,
  schedule,
  registrations = [],
  staff = [],
}: {
  date: string;
  configWeek?: string | null;
  schedule?: RosterScheduleLike | null;
  registrations?: RosterRegistrationLike[];
  staff?: RosterStaffLike[];
}): DailyShiftRosterResult {
  const parsed = mondayOfIsoDate(date);
  if (!parsed || parsed.dayIdx < 0 || parsed.dayIdx > 4) {
    return { date: String(date || ''), week: parsed?.monday || '', dayIdx: parsed?.dayIdx ?? -1, source: 'none', items: [] };
  }
  const { monday: weekStr, dayIdx } = parsed;
  const slots = ['C', 'T1', 'T2'] as const;

  const perEmployee = new Map<string, { employee: string; employeeCode: string; codes: Set<'C' | 'T1' | 'T2'> }>();
  const addPersonSlot = (person: { employee: string; employeeCode: string }, code: 'C' | 'T1' | 'T2') => {
    if (!person.employee && !person.employeeCode) return;
    const empKey = person.employeeCode || normName(person.employee);
    if (!empKey) return;
    let bucket = perEmployee.get(empKey);
    if (!bucket) {
      bucket = { employee: person.employee, employeeCode: person.employeeCode, codes: new Set() };
      perEmployee.set(empKey, bucket);
    }
    if (!bucket.employee && person.employee) bucket.employee = person.employee;
    if (!bucket.employeeCode && person.employeeCode) bucket.employeeCode = person.employeeCode;
    bucket.codes.add(code);
  };

  let source: 'schedule' | 'registration' | 'none' = 'none';
  if (schedule?.week === weekStr && schedule?.cells) {
    let anySchedule = false;
    for (const code of slots) {
      const list = schedule.cells[dayIdx + code];
      if (!Array.isArray(list) || !list.length) continue;
      anySchedule = true;
      for (const raw of list) {
        const identity = typeof raw === 'string'
          ? resolvePersonIdentity(raw, '', staff)
          : resolvePersonIdentity(raw?.name, raw?.employeeCode, staff);
        addPersonSlot(identity, code);
      }
    }
    if (anySchedule) source = 'schedule';
  }

  if (source === 'none' && Array.isArray(registrations) && registrations.length > 0 && (!configWeek || configWeek === weekStr)) {
    let anyReg = false;
    for (const reg of registrations) {
      if (reg?.week && reg.week !== weekStr) continue;
      const identity = resolvePersonIdentity(reg?.name, reg?.employeeCode, staff);
      for (const code of slots) {
        if (reg?.slots?.[dayIdx + code] === true) {
          anyReg = true;
          addPersonSlot(identity, code);
        }
      }
    }
    if (anyReg) source = 'registration';
  }

  const items: DailyShiftRosterItem[] = [];
  for (const [empKey, bucket] of perEmployee.entries()) {
    if (bucket.codes.has('C')) {
      items.push({
        key: `${date}|${empKey}|Ca chiều`,
        date,
        employee: bucket.employee,
        employeeCode: bucket.employeeCode,
        shiftLabel: 'Ca chiều',
        workingHours: '14h - 16h',
        shiftCodes: ['C'],
      });
    }
    const hasT1 = bucket.codes.has('T1');
    const hasT2 = bucket.codes.has('T2');
    if (hasT1 || hasT2) {
      const shiftCodes: Array<'C' | 'T1' | 'T2'> = hasT1 && hasT2 ? ['T1', 'T2'] : (hasT1 ? ['T1'] : ['T2']);
      const workingHours = hasT1 && hasT2 ? '18h - 22h' : (hasT1 ? '18h - 20h' : '20h - 22h');
      items.push({
        key: `${date}|${empKey}|Ca tối`,
        date,
        employee: bucket.employee,
        employeeCode: bucket.employeeCode,
        shiftLabel: 'Ca tối',
        workingHours,
        shiftCodes,
      });
    }
  }

  const shiftOrder: Record<string, number> = { 'Ca sáng': 0, 'Ca chiều': 1, 'Ca tối': 2 };
  items.sort((a, b) => {
    const diff = (shiftOrder[a.shiftLabel] ?? 9) - (shiftOrder[b.shiftLabel] ?? 9);
    if (diff !== 0) return diff;
    return a.employee.localeCompare(b.employee, 'vi');
  });

  return { date, week: weekStr, dayIdx, source, items };
}

export function findMatchingEvaluation(
  evaluations: LeaderEvaluationEntry[],
  item: Pick<DailyShiftRosterItem, 'date' | 'shiftLabel' | 'employee' | 'employeeCode'> | null | undefined,
): LeaderEvaluationEntry | null {
  if (!item || !Array.isArray(evaluations)) return null;
  const itemCode = String(item.employeeCode || '').trim().toUpperCase();
  const itemNorm = normName(item.employee);
  return evaluations.find(e => {
    if (e.date !== item.date || e.shiftLabel !== item.shiftLabel) return false;
    const evalCode = String(e.employeeCode || '').trim().toUpperCase();
    if (itemCode && evalCode) return evalCode === itemCode;
    return Boolean(itemNorm && normName(e.employee) === itemNorm);
  }) || null;
}
