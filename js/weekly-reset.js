import { TIMEZONE } from './constants.js';

const WEEKDAY_LABELS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
const DAY = 86400000;
const MINUTE = 60000;

function parseMinutes(hhmm, fallback = 0) {
  const m = typeof hhmm === 'string' && hhmm.trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

function formatClock(totalMinutes) {
  const h = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const m = String(totalMinutes % 60).padStart(2, '0');
  return h + ':' + m;
}

export function getNextResetTime(now = new Date(), autoSchedule) {
  const enabled = autoSchedule?.enabled !== false;
  const openDay = Number.isInteger(autoSchedule?.openDay) && autoSchedule.openDay >= 0 && autoSchedule.openDay <= 6
    ? autoSchedule.openDay : 6;
  const closeDay = Number.isInteger(autoSchedule?.closeDay) && autoSchedule.closeDay >= 0 && autoSchedule.closeDay <= 6
    ? autoSchedule.closeDay : 1;
  const openMin = parseMinutes(autoSchedule?.openTime, 0);
  const closeMin = parseMinutes(autoSchedule?.closeTime, 0);
  const openTime = formatClock(openMin);
  const closeTime = formatClock(closeMin);
  const scheduleLabel = WEEKDAY_LABELS[openDay] + ' ' + openTime + ' → ' + WEEKDAY_LABELS[closeDay] + ' ' + closeTime;

  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(new Date(nowMs));
  const midnight = Date.parse(localDay + 'T00:00:00+07:00');
  const weekday = new Date(localDay + 'T00:00:00Z').getUTCDay();

  const offsetDays = (openDay - weekday + 7) % 7;
  let candidateMs = midnight + offsetDays * DAY + openMin * MINUTE;
  if (candidateMs <= nowMs) candidateMs += 7 * DAY;
  const date = new Date(candidateMs);
  const formatted = enabled
    ? WEEKDAY_LABELS[openDay] + ', ' + date.toLocaleDateString('vi-VN', { timeZone: TIMEZONE }) + ' lúc ' + openTime
    : 'Đang tắt tự động';

  const closeOffset = (closeDay - openDay + 7) % 7;
  let closeMs = candidateMs - openMin * MINUTE + closeOffset * DAY + closeMin * MINUTE;
  if (closeMs <= candidateMs) closeMs += 7 * DAY;
  const closeDate = new Date(closeMs);
  const closeFormatted = WEEKDAY_LABELS[closeDay] + ', ' + closeDate.toLocaleDateString('vi-VN', { timeZone: TIMEZONE }) + ' lúc ' + closeTime;

  return { date, formatted, closeDate, closeFormatted, enabled, scheduleLabel };
}
