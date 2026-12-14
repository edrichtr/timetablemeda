import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { DAY_NAMES, TIMEZONE } from './constants';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function dayDate(weekMonday: string, dayIndex: number): Date {
  const base = Date.parse(weekMonday + 'T00:00:00+07:00');
  return new Date(base + dayIndex * 86400000);
}

export function fmtDayMonth(date: Date): string {
  return date.toLocaleDateString('vi-VN', { timeZone: TIMEZONE, day: '2-digit', month: '2-digit' });
}

export function formatWeekRange(weekMonday: string | undefined): string {
  if (!weekMonday) return '—';
  const start = dayDate(weekMonday, 0);
  const end = dayDate(weekMonday, DAY_NAMES.length - 1);
  return fmtDayMonth(start) + ' – ' + end.toLocaleDateString('vi-VN', { timeZone: TIMEZONE, day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function fmtDateTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('vi-VN', {
    timeZone: TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false,
  });
}

export function fmtCountdown(msRemaining: number): string {
  if (!Number.isFinite(msRemaining) || msRemaining <= 0) return '00:00';
  const totalSec = Math.floor(msRemaining / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) return `${days}n ${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

export async function compressPhotoToDataUrl(file: File, maxDim = 900, maxBytes = 140000): Promise<string> {
  if (typeof window === 'undefined') throw new Error('Chỉ hỗ trợ trên trình duyệt.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không đọc được tệp ảnh.'));
      el.src = url;
    });
    const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round(img.width * ratio));
    const height = Math.max(1, Math.round(img.height * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Trình duyệt không hỗ trợ nén ảnh.');
    ctx.drawImage(img, 0, 0, width, height);

    for (const quality of [0.76, 0.62, 0.48, 0.35]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= maxBytes || quality === 0.35) return dataUrl;
    }
    return canvas.toDataURL('image/jpeg', 0.35);
  } finally {
    URL.revokeObjectURL(url);
  }
}
