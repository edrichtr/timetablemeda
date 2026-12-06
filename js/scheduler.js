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
 * Check if a config's deadline has passed (registration is locked).
 * @param {Object} config
 * @returns {boolean}
 */
export function isLocked(config, now = Date.now()) {
  return !!config && (config.locked === true ||
    (!config.forceOpen && now >= (config.deadlineMs ?? Date.parse(config.deadline))));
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
