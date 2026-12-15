import { clsx, type ClassValue } from 'clsx';
import Compressor from 'compressorjs';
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

export function shortSubmissionCode(id: string | undefined | null): string {
  const raw = String(id || '').trim();
  if (!raw) return '';
  if (raw.startsWith('offline_')) return '#OFFLINE';
  const alnum = raw.replace(/[^a-zA-Z0-9]/g, '');
  return alnum ? '#' + alnum.slice(-6).toUpperCase() : '';
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Không chuyển đổi được dữ liệu ảnh.'));
    };
    reader.onerror = () => reject(new Error('Không đọc được dữ liệu ảnh.'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mime = /data:([^;]+);base64/.exec(header)?.[1] || 'image/jpeg';
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function compressWithCompressorWebP(file: File | Blob, maxDim: number, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    new Compressor(file, {
      strict: false,
      checkOrientation: true,
      maxWidth: maxDim,
      maxHeight: maxDim,
      quality,
      mimeType: 'image/webp',
      convertTypes: ['image/png', 'image/jpeg', 'image/webp'],
      convertSize: 0,
      success: result => resolve(result),
      error: err => reject(err),
    });
  });
}

async function renderToCanvas(file: File | Blob, maxDim: number): Promise<HTMLCanvasElement> {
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
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function drawWatermark(canvas: HTMLCanvasElement, text: string): void {
  const clean = text.trim();
  if (!clean) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const fontSize = Math.max(11, Math.min(18, Math.round(canvas.width * 0.028)));
  const barHeight = Math.round(fontSize * 1.9);
  const padX = Math.max(8, Math.round(fontSize * 0.65));
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
  ctx.fillRect(0, Math.max(0, canvas.height - barHeight), canvas.width, barHeight);
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(clean, padX, canvas.height - barHeight / 2, Math.max(40, canvas.width - padX * 2));
  ctx.restore();
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: 'image/webp' | 'image/jpeg', quality: number): Promise<Blob | null> {
  return new Promise(resolve => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(blob => resolve(blob), mime, quality);
      return;
    }
    if (mime === 'image/jpeg') {
      resolve(dataUrlToBlob(canvas.toDataURL(mime, quality)));
      return;
    }
    resolve(null);
  });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise(resolve => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(
        blob => resolve(blob || dataUrlToBlob(canvas.toDataURL('image/jpeg', quality))),
        'image/jpeg',
        quality,
      );
      return;
    }
    resolve(dataUrlToBlob(canvas.toDataURL('image/jpeg', quality)));
  });
}

async function compressCanvasJpegDataUrl(
  file: File | Blob,
  maxDim: number,
  maxBytes: number,
  watermark?: string,
): Promise<string> {
  const canvas = await renderToCanvas(file, maxDim);
  if (watermark) drawWatermark(canvas, watermark);
  for (const quality of [0.76, 0.62, 0.48, 0.35]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= maxBytes || quality === 0.35) return dataUrl;
  }
  return canvas.toDataURL('image/jpeg', 0.35);
}

async function canvasToCompressedBlob(
  canvas: HTMLCanvasElement,
  maxBytes: number,
  tryWebP: boolean,
): Promise<{ blob: Blob; ext: string }> {
  if (tryWebP) {
    for (const quality of [0.8, 0.65, 0.5]) {
      const webpBlob = await canvasToBlob(canvas, 'image/webp', quality);
      if (webpBlob && webpBlob.type === 'image/webp' && webpBlob.size > 0 && webpBlob.size <= maxBytes) {
        return { blob: webpBlob, ext: 'webp' };
      }
    }
  }
  for (const quality of [0.76, 0.62, 0.48, 0.35]) {
    const jpegBlob = await canvasToJpegBlob(canvas, quality);
    if (jpegBlob.size <= maxBytes || quality === 0.35) {
      return { blob: jpegBlob, ext: 'jpg' };
    }
  }
  return { blob: await canvasToJpegBlob(canvas, 0.35), ext: 'jpg' };
}

export async function compressPhotoToBlob(
  file: File | Blob,
  maxDim = 900,
  maxBytes = 140000,
  watermark?: string,
): Promise<{ blob: Blob; ext: string }> {
  if (typeof window === 'undefined') throw new Error('Chỉ hỗ trợ trên trình duyệt.');
  if (!watermark) {
    for (const quality of [0.8, 0.65, 0.5]) {
      try {
        const blob = await compressWithCompressorWebP(file, maxDim, quality);
        if (blob.type === 'image/webp' && blob.size > 0 && blob.size <= maxBytes) {
          return { blob, ext: 'webp' };
        }
      } catch {
        break;
      }
    }
  }
  const canvas = await renderToCanvas(file, maxDim);
  if (watermark) drawWatermark(canvas, watermark);
  return canvasToCompressedBlob(canvas, maxBytes, Boolean(watermark));
}

export async function compressPhotoToDataUrl(
  file: File,
  maxDim = 900,
  maxBytes = 140000,
  watermark?: string,
): Promise<string> {
  if (typeof window === 'undefined') throw new Error('Chỉ hỗ trợ trên trình duyệt.');
  try {
    // Base64 expands binary size by ~33%, so target ~72% of maxBytes for the binary blob
    const { blob } = await compressPhotoToBlob(file, maxDim, Math.max(16000, Math.floor(maxBytes * 0.72)), watermark);
    const dataUrl = await blobToDataUrl(blob);
    if (dataUrl.length <= maxBytes) return dataUrl;
  } catch {
    // Fall back to direct Canvas JPEG encoding below
  }
  return compressCanvasJpegDataUrl(file, maxDim, maxBytes, watermark);
}
