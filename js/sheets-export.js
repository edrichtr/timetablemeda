import { SHIFTS, TIMEZONE } from './constants.js';

export const DAU_CA_HEADERS = [
  'Mã phiếu',
  'Ngày làm',
  'Ca làm',
  'Giờ nộp (VN)',
  'Nhân viên',
  'Mã NV',
  'Trạng thái',
  'Muộn (phút)',
  'Số mục đạt',
  'Số mục chưa đạt',
  'Check-in Zalo',
  'Mở cửa & đèn chung',
  'Dọn phòng học',
  'Bật điều hòa phòng học',
  'Trông & xếp xe',
  'Set up quầy Mê Đá',
  'Ảnh nghiệm thu',
  'Ghi chú',
];

export const CUOI_CA_HEADERS = [
  'Mã phiếu',
  'Ngày làm',
  'Ca làm',
  'Giờ nộp (VN)',
  'Nhân viên',
  'Mã NV',
  'Trạng thái',
  'Số mục đạt',
  'Số mục chưa đạt',
  'Giao tiếp khách',
  'Dọn khi vắng khách',
  'Thử món mới',
  'Rửa & bảo quản cuối ca',
  'Thu rác & tắt điện',
  'Tồn kho NGUYÊN LIỆU NƯỚC',
  'Tồn kho SIRO',
  'Tồn kho KHÔ / ĐỒ ĂN / VẬT DỤNG',
  'Cảnh báo SẮP HẾT / ĐÃ HẾT',
  'Số đơn hàng bán trong ngày',
  'Tổng bài Seeding',
  'Kênh Seeding',
  'Link minh chứng Seeding',
  'Ảnh cuối ca & kho',
  'Ghi chú phát sinh',
];

export const PERFORMANCE_HEADERS = [
  'Tháng',
  'Mã NV',
  'Nhân viên',
  'Tổng ca phân công',
  'Đầu ca đúng hạn (<=30p)',
  'Đầu ca muộn (>30p)',
  'Thiếu đầu ca',
  'Cuối ca đúng hạn',
  'Cuối ca muộn',
  'Mục đạt',
  'Mục chưa đạt',
  '% Hoàn thành mục',
  'Tổng bài Seeding',
  'Điểm hiệu suất (/100)',
  'Xếp loại',
];

const fmtVn = ms => (Number.isFinite(ms)
  ? new Date(ms).toLocaleString('vi-VN', { timeZone: TIMEZONE })
  : '');

const shiftLabel = code => SHIFTS.find(([c]) => c === code)?.[1] || code || '';

const statusText = sub => {
  if (sub.reportType === 'dau_ca' && sub.status === 'late') {
    return 'Muộn quá 30p (+' + (sub.lateMinutes || 1) + 'p)';
  }
  return {
    'on-time': 'Đúng hạn',
    late: 'Nộp muộn',
    submitted: 'Đã nộp',
    unmatched: 'Chưa ghép ca',
  }[sub.status] || 'Đã nộp';
};

function answerByKeyword(answers, keyword) {
  if (!Array.isArray(answers)) return '';
  const needle = keyword.toLowerCase();
  const hit = answers.find(ans => String(ans?.label || '').toLowerCase().includes(needle));
  return hit?.value || '';
}

function formatPhotoCell(sub) {
  if (Array.isArray(sub.photos) && sub.photos.length) {
    return sub.photos.map((p, idx) => {
      const tag = p.label || ('Ảnh ' + (idx + 1));
      if (typeof p.dataUrl === 'string' && p.dataUrl.startsWith('https://')) return tag + ': ' + p.dataUrl;
      if (typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')) return tag + ': [Ảnh đính kèm]';
      return tag + (p.note ? ': ' + p.note : '');
    }).join(' | ');
  }
  return answerByKeyword(sub.answers, 'chụp ảnh');
}

export function submissionToDauCaRow(sub) {
  const s = sub.structured || {};
  return [
    sub.id || sub.responseId || '',
    sub.date || '',
    shiftLabel(sub.shift),
    fmtVn(sub.submittedAt),
    sub.employee || '',
    sub.matchedCode || '',
    statusText(sub),
    Number(sub.lateMinutes || 0),
    Number(sub.assessment?.completed || 0),
    Number(sub.assessment?.incomplete || 0),
    s.openCheckin || answerByKeyword(sub.answers, 'check-in'),
    s.openLights || answerByKeyword(sub.answers, 'chiếu sáng'),
    s.openClassrooms || answerByKeyword(sub.answers, 'phòng học'),
    s.openAc || answerByKeyword(sub.answers, 'điều hòa'),
    s.openParking || answerByKeyword(sub.answers, 'xếp xe'),
    s.openCounter || answerByKeyword(sub.answers, 'quầy đồ'),
    formatPhotoCell(sub),
    answerByKeyword(sub.answers, 'ghi chú chung'),
  ];
}

export function submissionToCuoiCaRow(sub) {
  const s = sub.structured || {};
  const channels = Array.isArray(s.seedingChannels)
    ? s.seedingChannels.join(', ')
    : (s.seedingChannels || answerByKeyword(sub.answers, 'kênh'));
  return [
    sub.id || sub.responseId || '',
    sub.date || '',
    shiftLabel(sub.shift),
    fmtVn(sub.submittedAt),
    sub.employee || '',
    sub.matchedCode || '',
    statusText(sub),
    Number(sub.assessment?.completed || 0),
    Number(sub.assessment?.incomplete || 0),
    s.closeGreet || answerByKeyword(sub.answers, 'giao tiếp'),
    s.closeCleanShift || answerByKeyword(sub.answers, 'vắng khách'),
    s.closeNewDrink || answerByKeyword(sub.answers, 'món mới'),
    s.closeWashCounter || answerByKeyword(sub.answers, 'rửa sạch'),
    s.closeTrashPower || answerByKeyword(sub.answers, 'thu gom rác'),
    s.waterStock || answerByKeyword(sub.answers, 'nguyên liệu nước'),
    s.syrupStock || answerByKeyword(sub.answers, 'siro'),
    s.dryStock || answerByKeyword(sub.answers, 'nguyên liệu khô'),
    sub.lowStockAlert || s.lowStockAlert || answerByKeyword(sub.answers, 'sắp hết'),
    s.dailyOrders || answerByKeyword(sub.answers, 'số đơn hàng'),
    Number(sub.seedingCount ?? s.seedingCount ?? (Number(answerByKeyword(sub.answers, 'tổng số bài seeding')) || 0)),
    channels,
    s.seedingLinks || answerByKeyword(sub.answers, 'link minh chứng'),
    formatPhotoCell(sub),
    s.extraNotes || answerByKeyword(sub.answers, 'ghi chú phát sinh'),
  ];
}

export function performanceToSheetRow(month, row) {
  const assessed = (row.completed || 0) + (row.incomplete || 0);
  const pct = assessed ? Math.round((row.completed / assessed) * 100) + '%' : '—';
  const totalShifts = (row.onTime || 0) + (row.late || 0) + (row.missing || 0);
  return [
    month || '',
    row.code || '',
    row.name || '',
    totalShifts,
    row.openOnTime || 0,
    row.openLate || 0,
    row.openMissing || 0,
    row.closeOnTime || 0,
    row.closeLate || 0,
    row.completed || 0,
    row.incomplete || 0,
    pct,
    row.seedingCount || 0,
    row.score ?? '—',
    row.grade || '—',
  ];
}

export function parseSheetId(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{15,128})/);
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{15,128}$/.test(trimmed) ? trimmed : null;
}

export const sheetUrlFromId = id => (id ? 'https://docs.google.com/spreadsheets/d/' + id + '/edit' : '');

export function toCsvContent(headers, rows) {
  const escapeCell = value => '"' + String(value ?? '').replace(/"/g, '""') + '"';
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) lines.push(row.map(escapeCell).join(','));
  return '\uFEFF' + lines.join('\r\n');
}

export function downloadCsv(filename, headers, rows) {
  const csv = toCsvContent(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function syncToGoogleSheetWebhook(webhookUrl, secret, { sheetId, month, submissions = [], performanceRows = [] }) {
  const parsed = new URL(webhookUrl);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
    throw new Error('Webhook URL phải là HTTPS.');
  }
  const dauCaRows = submissions.filter(s => s.reportType === 'dau_ca').map(submissionToDauCaRow);
  const cuoiCaRows = submissions.filter(s => s.reportType !== 'dau_ca').map(submissionToCuoiCaRow);
  const perfRows = performanceRows.map(row => performanceToSheetRow(month, row));

  const response = await fetch(parsed.href, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'sync-sheet',
      secret: secret || undefined,
      sheetId,
      month,
      dauCaHeaders: DAU_CA_HEADERS,
      dauCaRows,
      cuoiCaHeaders: CUOI_CA_HEADERS,
      cuoiCaRows,
      performanceHeaders: PERFORMANCE_HEADERS,
      performanceRows: perfRows,
    }),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  let data = null;
  try { data = await response.json(); } catch { /* ignore */ }
  if (data && data.ok === false) throw new Error(data.error || 'Google Sheet trả về lỗi');
  return data || { ok: true, dauCaCount: dauCaRows.length, cuoiCaCount: cuoiCaRows.length, perfCount: perfRows.length };
}
