/* ========================================
 * Mê Đá Schedule - Scheduling Engine
 * ======================================== */

import { SHIFTS, DAY_NAMES } from './constants.js';

export { buildSchedule, resultToCells } from './vendor/scheduling.js';

/**
 * Compare two cell maps for equality.
 * @param {Object} a
 * @param {Object} b
 * @returns {boolean}
 */
export function sameCells(a, b) {
  return DAY_NAMES.every((_, dayIdx) =>
    SHIFTS.every(([code]) =>
      JSON.stringify(a[dayIdx + code] || []) === JSON.stringify(b[dayIdx + code] || [])
    )
  );
}

/**
 * Determine current registration phase for a config.
 * @param {Object} config
 * @param {number} [now]
 * @returns {'none'|'scheduled'|'open'|'closed'}
 */
export function registrationPhase(config, now = Date.now()) {
  if (!config) return 'none';
  if (config.locked === true) return 'closed';
  if (config.forceOpen === true) return 'open';
  if (Number.isFinite(config.opensAtMs) && now < config.opensAtMs) return 'scheduled';
  if (now >= (config.deadlineMs ?? Date.parse(config.deadline))) return 'closed';
  return 'open';
}

/**
 * Check if registration is currently locked (either manually, before opensAtMs, or after deadline).
 * @param {Object} config
 * @returns {boolean}
 */
export function isLocked(config, now = Date.now()) {
  return !!config && registrationPhase(config, now) !== 'open';
}

/**
 * Filter registrations for the current week.
 * @param {Array} allRegs
 * @param {Object} config
 * @returns {Array}
 */
export function weekRegistrations(allRegs, config) {
  return config ? allRegs.filter(r => r.week === config.week) : [];
}

/**
 * Check if a schedule is published for the current week.
 * @param {Object} schedule
 * @param {Object} config
 * @returns {boolean}
 */
export function isPublished(schedule, config) {
  return !!schedule && !!config && schedule.week === config.week && !!schedule.cells;
}
