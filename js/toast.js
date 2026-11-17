/* ========================================
 * Mê Đá Schedule - Toast Notification System
 * ======================================== */

let toastTimer = null;

/**
 * Show a toast notification.
 * @param {string} message
 * @param {boolean} [isError=false]
 * @param {number} [duration=3000]
 */
export function toast(message, isError = false, duration = 3000) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, duration);
}
