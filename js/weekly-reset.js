import { TIMEZONE } from './constants.js';

export function getNextResetTime(now = new Date()) {
  const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(now);
  const midnight = Date.parse(localDay + 'T00:00:00+07:00');
  const weekday = new Date(localDay + 'T00:00:00Z').getUTCDay();
  const date = new Date(midnight + ((6 - weekday + 7) % 7 || 7) * 86400000);
  const formatted = 'Thứ 7, ' + date.toLocaleDateString('vi-VN', { timeZone: TIMEZONE }) + ' lúc 00:00';
  return { date, formatted };
}
