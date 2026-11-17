/* ========================================
 * Mê Đá Schedule - Scheduling Engine
 * ======================================== */

import { SHIFTS, DAY_NAMES } from './constants.js';

/**
 * Build an auto-scheduled assignment from registrations.
 * Algorithm: slots with fewer candidates are filled first,
 * and employees with fewer assignments are prioritized (fairness).
 *
 * @param {Array} registrations - cleaned registration records for the current week
 * @param {number} perSlot - max people per slot
 * @returns {{ result: Array[][], counts: Object, registrations: Array }}
 */
export function buildSchedule(registrations, perSlot = 2) {
  const sorted = [...registrations].sort(
    (a, b) => a.ts - b.ts || a.name.localeCompare(b.name)
  );
  const counts = {};
  sorted.forEach(r => (counts[r.id] = 0));

  // result[dayIndex][shiftIndex] = array of assigned registrations
  const result = DAY_NAMES.map(() => SHIFTS.map(() => []));

  // Collect all slot candidates
  const allSlots = [];
  DAY_NAMES.forEach((_, dayIdx) =>
    SHIFTS.forEach(([code], shiftIdx) =>
      allSlots.push({
        dayIdx,
        shiftIdx,
        candidates: sorted.filter(r => r.slots[dayIdx + code]),
      })
    )
  );

  // Sort by candidate count (hardest to fill first)
  allSlots
    .sort((a, b) => a.candidates.length - b.candidates.length || a.dayIdx - b.dayIdx || a.shiftIdx - b.shiftIdx)
    .forEach(slot => {
      const picked = slot.candidates
        .slice()
        .sort((a, b) => counts[a.id] - counts[b.id] || a.ts - b.ts || a.name.localeCompare(b.name))
        .slice(0, perSlot);
      picked.forEach(r => counts[r.id]++);
      result[slot.dayIdx][slot.shiftIdx] = picked;
    });

  return { result, counts, registrations: sorted };
}

/**
 * Convert schedule result to a cell map: { "0C": ["Name1"], "1T1": ["Name2"] }
 * @param {Array[][]} result
 * @returns {Object}
 */
export function resultToCells(result) {
  const cells = {};
  DAY_NAMES.forEach((_, dayIdx) =>
    SHIFTS.forEach(([code], shiftIdx) => {
      if (result[dayIdx][shiftIdx].length) {
        cells[dayIdx + code] = result[dayIdx][shiftIdx].map(r => r.name);
      }
    })
  );
  return cells;
}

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
export function isLocked(config) {
  return !!config && (config.locked === true || (!config.forceOpen && Date.now() >= Date.parse(config.deadline)));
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
