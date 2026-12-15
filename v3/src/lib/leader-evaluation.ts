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
