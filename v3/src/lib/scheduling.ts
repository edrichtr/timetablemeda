export {
  cleanRegistration,
  buildSchedule,
  resultToCells,
  type RegistrationRecord,
  type ScheduleAssignment,
  type RawRecordInput,
} from '../../../packages/core/index.mjs';

import type { RegistrationRecord } from '../../../packages/core/index.mjs';

export function isPublishedSchedule(
  schedule: { week?: string; cells?: Record<string, unknown> } | null,
  config: { week?: string } | null,
): boolean {
  return Boolean(schedule && config && schedule.week === config.week && schedule.cells);
}

export function weekRegistrations(
  regs: RegistrationRecord[],
  config: { week?: string } | null,
): RegistrationRecord[] {
  return config ? regs.filter(r => !r.week || r.week === config.week) : [];
}
