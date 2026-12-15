export declare const SHIFTS: readonly [
  readonly ['C', 'Chiều', '14:00–16:00'],
  readonly ['T1', 'Ca 1 tối', '18:00–20:00'],
  readonly ['T2', 'Ca 2 tối', '20:00–22:00'],
];

export type ShiftCode = (typeof SHIFTS)[number][0];

export declare const DAY_NAMES: readonly ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6'];

export declare const EMPLOYEE_CODE: RegExp;

export declare const TIMEZONE: 'Asia/Ho_Chi_Minh';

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

export declare function cleanRegistration(record: RawRecordInput): RegistrationRecord;

export declare function buildSchedule(
  registrations: RegistrationRecord[],
  perSlot?: number,
): {
  result: RegistrationRecord[][][];
  counts: Record<string, number>;
  registrations: RegistrationRecord[];
};

export declare function resultToCells<T = string>(
  result: RegistrationRecord[][][],
  value?: (record: RegistrationRecord) => T,
): Record<string, T[]>;
