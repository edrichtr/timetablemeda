/* ========================================
 * Mê Đá Schedule - Utility Functions
 * ======================================== */

/**
 * Pad a number to 2 digits.
 * @param {number} n
 * @returns {string}
 */
export function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * Format a Date as YYYY-MM-DD.
 * @param {Date} d
 * @returns {string}
 */
export function ymd(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

/**
 * Parse a YYYY-MM-DD string into a Date (local timezone).
 * @param {string} s
 * @returns {Date}
 */
export function fromYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/**
 * Get the Monday of the week containing the given date.
 * @param {Date} d
 * @returns {Date}
 */
export function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

/**
 * Format date as DD/MM.
 * @param {Date} d
 * @returns {string}
 */
export function fmtDayMonth(d) {
  return pad(d.getDate()) + '/' + pad(d.getMonth() + 1);
}

/**
 * Format timestamp as HH:MM ngày DD/MM.
 * @param {number} t - timestamp in ms
 * @returns {string}
 */
export function fmtDateTime(t) {
  return new Date(t?.toMillis?.() ?? t).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
}

/**
 * Sanitize a registration record.
 * @param {Object} x
 * @returns {Object}
 */
export function cleanRegistration(x) {
  return {
    id: String(x.id || ''),
    name: String(x.name || ''),
    week: String(x.week || ''),
    slots: x.slots && typeof x.slots === 'object' ? x.slots : {},
    ts: x.ts?.toMillis?.() ?? (Number(x.ts) || 0),
  };
}

/**
 * Shorthand to create a DOM element.
 * @param {string} tag
 * @param {Object} attrs
 * @param  {...any} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const key in attrs || {}) {
    const val = attrs[key];
    if (val == null || val === false) continue;
    if (key === 'class') el.className = val;
    else if (key.slice(0, 2) === 'on') el[key] = val;
    else el.setAttribute(key, val === true ? '' : val);
  }
  children.flat().forEach(c => {
    if (c != null && c !== false) el.append(c);
  });
  return el;
}

/**
 * Query selector shorthand.
 * @param {string} sel
 * @returns {Element}
 */
export function $(sel) {
  return document.querySelector(sel);
}

/**
 * Get the date for a specific day offset from a week start.
 * @param {string} weekStart - YYYY-MM-DD of the Monday
 * @param {number} dayIndex - 0=Mon, 6=Sun
 * @returns {Date}
 */
export function dayDate(weekStart, dayIndex) {
  const x = fromYmd(weekStart);
  x.setDate(x.getDate() + dayIndex);
  return x;
}
