import { SHIFTS, TIMEZONE } from './constants';
import { ChecklistSubmission, PerformanceSummaryRow } from './workforce-report';

export const DAU_CA_HEADERS = [
  'Mã phiếu', 'Ngày làm', 'Ca làm', 'Giờ nộp (VN)', 'Nhân viên', 'Mã NV',
  'Trạng thái', 'Muộn (phút)', 'Số mục đạt', 'Số mục chưa đạt',
  'Check-in Zalo', 'Mở cửa & đèn chung', 'Dọn phòng học',
  'Bật điều hòa phòng học', 'Trông & xếp xe', 'Set up quầy Mê Đá',
  'Ảnh nghiệm thu', 'Ghi chú',
];

export const CUOI_CA_HEADERS = [
  'Mã phiếu', 'Ngày làm', 'Ca làm', 'Giờ nộp (VN)', 'Nhân viên', 'Mã NV',
  'Trạng thái', 'Số mục đạt', 'Số mục chưa đạt',
  'Giao tiếp khách', 'Dọn khi vắng khách', 'Thử món mới',
  'Rửa & bảo quản cuối ca', 'Thu rác & tắt điện',
  'Tồn kho NGUYÊN LIỆU NƯỚC', 'Tồn kho SIRO', 'Tồn kho KHÔ / ĐỒ ĂN / VẬT DỤNG',
  'Cảnh báo SẮP HẾT / ĐÃ HẾT', 'Số đơn hàng bán trong ngày',
  'Tổng bài Seeding', 'Kênh Seeding', 'Link minh chứng Seeding',
  'Ảnh cuối ca & kho', 'Ghi chú phát sinh',
];

export const PERFORMANCE_HEADERS = [
  'Tháng', 'Ngày / Tổng hợp', 'Mã NV', 'Nhân viên', 'Tổng ca phân công',
  'Đầu ca đúng hạn (<=30p)', 'Đầu ca muộn (>30p)', 'Thiếu đầu ca',
  'Cuối ca đúng hạn', 'Cuối ca muộn',
  'Mục đạt', 'Mục chưa đạt', '% Hoàn thành mục',
  'Điểm Leader (%)', 'Cốc bán / KPI (5/ngày)', 'Seeding / KPI (5/ngày)',
  'Điểm hiệu suất (/100)', 'Xếp loại',
];

const fmtVn = (ms?: number) => (Number.isFinite(ms)
  ? new Date(ms!).toLocaleString('vi-VN', { timeZone: TIMEZONE })
  : '');

const shiftLabel = (code?: string) => SHIFTS.find(([c]) => c === code)?.[1] || code || '';

const statusText = (sub: ChecklistSubmission) => {
  if (sub.reportType === 'dau_ca' && sub.status === 'late') {
    return 'Muộn quá 30p (+' + (sub.lateMinutes || 1) + 'p)';
  }
  return ({
    'on-time': 'Đúng hạn',
    late: 'Nộp muộn',
    submitted: 'Đã nộp',
    unmatched: 'Chưa ghép ca',
  }[sub.status] || 'Đã nộp');
};

function answerByKeyword(answers: ChecklistSubmission['answers'], keyword: string): string {
  if (!Array.isArray(answers)) return '';
  const needle = keyword.toLowerCase();
  const hit = answers.find(ans => String(ans?.label || '').toLowerCase().includes(needle));
  return hit?.value || '';
}

function formatPhotoCell(sub: ChecklistSubmission): string {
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

export function submissionToDauCaRow(sub: ChecklistSubmission) {
  const s = (sub.structured || {}) as Record<string, string>;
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

export function submissionToCuoiCaRow(sub: ChecklistSubmission) {
  const s = (sub.structured || {}) as Record<string, unknown>;
  const channels = Array.isArray(s.seedingChannels)
    ? s.seedingChannels.join(', ')
    : String(s.seedingChannels || answerByKeyword(sub.answers, 'kênh'));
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
    String(s.closeGreet || answerByKeyword(sub.answers, 'giao tiếp')),
    String(s.closeCleanShift || answerByKeyword(sub.answers, 'vắng khách')),
    String(s.closeNewDrink || answerByKeyword(sub.answers, 'món mới')),
    String(s.closeWashCounter || answerByKeyword(sub.answers, 'rửa sạch')),
    String(s.closeTrashPower || answerByKeyword(sub.answers, 'thu gom rác')),
    String(s.waterStock || answerByKeyword(sub.answers, 'nguyên liệu nước')),
    String(s.syrupStock || answerByKeyword(sub.answers, 'siro')),
    String(s.dryStock || answerByKeyword(sub.answers, 'nguyên liệu khô')),
    String(sub.lowStockAlert || s.lowStockAlert || answerByKeyword(sub.answers, 'sắp hết')),
    String(s.dailyOrders || answerByKeyword(sub.answers, 'số đơn hàng')),
    Number(sub.seedingCount ?? s.seedingCount ?? (Number(answerByKeyword(sub.answers, 'tổng số bài seeding')) || 0)),
    channels,
    String(s.seedingLinks || answerByKeyword(sub.answers, 'link minh chứng')),
    formatPhotoCell(sub),
    String(s.extraNotes || answerByKeyword(sub.answers, 'ghi chú phát sinh')),
  ];
}

export function performanceToSheetRow(month: string, row: PerformanceSummaryRow) {
  const assessed = (row.completed || 0) + (row.incomplete || 0);
  const pct = assessed ? Math.round((row.completed / assessed) * 100) + '%' : '—';
  const totalShifts = (row.onTime || 0) + (row.late || 0) + (row.missing || 0);
  const periodLabel = row.date ? row.date : ('TỔNG THÁNG ' + (month || ''));
  const leaderCell = row.leaderAvgScore !== null && row.leaderAvgScore !== undefined && Number.isFinite(Number(row.leaderAvgScore))
    ? Number(row.leaderAvgScore).toFixed(1).replace('.', ',') + '%'
    : '—';
  const cupsCell = row.cupsTarget > 0
    ? `${row.cupsSold || 0}/${row.cupsTarget} (${row.cupsKpiPct}%)`
    : (row.cupsSold > 0 ? String(row.cupsSold) : '—');
  const seedingCell = row.seedingTarget > 0
    ? `${row.seedingCount || 0}/${row.seedingTarget} (${row.seedingKpiPct}%)`
    : (row.seedingCount > 0 ? String(row.seedingCount) : '—');
  return [
    month || '',
    periodLabel,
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
    leaderCell,
    cupsCell,
    seedingCell,
    row.score ?? '—',
    row.grade || '—',
  ];
}

export function parseSheetId(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{15,128})/);
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{15,128}$/.test(trimmed) ? trimmed : null;
}

export const sheetUrlFromId = (id: string | null | undefined) => (id ? 'https://docs.google.com/spreadsheets/d/' + id + '/edit' : '');

export function toCsvContent(headers: string[], rows: Array<Array<string | number>>): string {
  const escapeCell = (value: unknown) => '"' + String(value ?? '').replace(/"/g, '""') + '"';
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) lines.push(row.map(escapeCell).join(','));
  return '\uFEFF' + lines.join('\r\n');
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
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

export interface SheetWebhookResponse {
  ok: boolean;
  added: number;
  dauCaAdded: number;
  cuoiCaAdded: number;
  perfCount: number;
  leaderCount: number;
  sheetTitle: string;
  leaderSheetTitle: string;
  tabNames: string[];
  skipped?: boolean;
  reason?: string;
  error?: string;
}

interface RawSheetJson {
  ok?: boolean;
  status?: number;
  error?: string;
  added?: number;
  data?: {
    added?: number;
    dauCaAdded?: number;
    cuoiCaAdded?: number;
    perfCount?: number;
    leaderCount?: number;
    sheetTitle?: string;
    leaderSheetTitle?: string;
    tabNames?: string[];
    skipped?: boolean;
    reason?: string;
  };
}

function validateWebhookUrl(webhookUrl: string): URL {
  const parsed = new URL(webhookUrl);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
    throw new Error('Webhook URL phải là HTTPS.');
  }
  return parsed;
}

async function parseSheetJsonResponse(response: Response): Promise<RawSheetJson | null> {
  if (typeof response.text === 'function') {
    const raw = await response.text();
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as RawSheetJson) : null;
    } catch {
      return null;
    }
  }
  if (typeof response.json === 'function') {
    try {
      const parsed = await response.json();
      return parsed && typeof parsed === 'object' ? (parsed as RawSheetJson) : null;
    } catch {
      return null;
    }
  }
  return null;
}

function toSheetResponse(json: RawSheetJson, fallbackPerfCount = 0): SheetWebhookResponse {
  return {
    ok: true,
    added: Number(json.data?.added ?? json.added ?? 0),
    dauCaAdded: Number(json.data?.dauCaAdded ?? 0),
    cuoiCaAdded: Number(json.data?.cuoiCaAdded ?? 0),
    perfCount: Number(json.data?.perfCount ?? fallbackPerfCount),
    leaderCount: Number(json.data?.leaderCount ?? 0),
    sheetTitle: String(json.data?.sheetTitle || ''),
    leaderSheetTitle: String(json.data?.leaderSheetTitle || ''),
    tabNames: Array.isArray(json.data?.tabNames) ? json.data.tabNames : [],
    skipped: Boolean(json.data?.skipped),
    reason: String(json.data?.reason || ''),
  };
}

export async function syncToGoogleSheetWebhook(
  webhookUrl: string,
  secret: string | undefined,
  {
    sheetId,
    month,
    submissions = [],
    performanceRows = [],
    pullFromFirestore = true,
    forceFullBackfill = false,
    autoSync,
  }: {
    sheetId: string;
    month: string;
    submissions?: ChecklistSubmission[];
    performanceRows?: PerformanceSummaryRow[];
    pullFromFirestore?: boolean;
    forceFullBackfill?: boolean;
    autoSync?: boolean;
  },
): Promise<SheetWebhookResponse> {
  const parsed = validateWebhookUrl(webhookUrl);
  const dauCaRows = submissions.filter(s => s.reportType === 'dau_ca').map(submissionToDauCaRow);
  const cuoiCaRows = submissions.filter(s => s.reportType !== 'dau_ca').map(submissionToCuoiCaRow);
  const perfRows = performanceRows.map(r => performanceToSheetRow(month, r));

  const response = await fetch(parsed.href, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'sync-sheet',
      secret: secret || undefined,
      sheetId,
      month,
      pullFromFirestore: pullFromFirestore !== false,
      forceFullBackfill: Boolean(forceFullBackfill),
      ...(typeof autoSync === 'boolean' ? { autoSync } : {}),
      dauCaHeaders: DAU_CA_HEADERS,
      dauCaRows,
      cuoiCaHeaders: CUOI_CA_HEADERS,
      cuoiCaRows,
      performanceHeaders: PERFORMANCE_HEADERS,
      performanceRows: perfRows,
    }),
  });
  const json = await parseSheetJsonResponse(response);
  if (!json) {
    throw new Error('Apps Script không trả về JSON hợp lệ (có thể URL /exec sai, cần deploy lại bản mới hoặc chưa cấp quyền Anyone).');
  }
  if (!response.ok || json.ok === false) {
    const err = new Error(json.error || ('Sync Sheet HTTP ' + (json.status || response.status)));
    (err as Error & { status?: number }).status = Number(json.status || response.status);
    throw err;
  }
  return toSheetResponse(json, perfRows.length);
}

export async function triggerAutoSheetSync(
  relayUrl: string | undefined,
  {
    secret,
    month,
    forceFullBackfill = false,
    forceManual = false,
    throwOnError = false,
  }: {
    secret?: string;
    month?: string;
    forceFullBackfill?: boolean;
    forceManual?: boolean;
    throwOnError?: boolean;
  } = {},
): Promise<SheetWebhookResponse> {
  const empty: SheetWebhookResponse = {
    ok: false,
    added: 0,
    dauCaAdded: 0,
    cuoiCaAdded: 0,
    perfCount: 0,
    leaderCount: 0,
    sheetTitle: '',
    leaderSheetTitle: '',
    tabNames: [],
    skipped: true,
    error: '',
  };
  if (!relayUrl || !String(relayUrl).trim()) return empty;

  let parsed: URL;
  try {
    parsed = validateWebhookUrl(String(relayUrl).trim());
  } catch (err) {
    const msg = (err as Error)?.message || 'URL Apps Script không hợp lệ.';
    if (throwOnError) throw new Error(msg);
    return { ...empty, error: msg };
  }

  try {
    const response = await fetch(parsed.href, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'syncSheetAuto',
        secret: secret || undefined,
        ...(month ? { month } : {}),
        forceFullBackfill: Boolean(forceFullBackfill),
        forceManual: Boolean(forceManual),
      }),
    });
    const json = await parseSheetJsonResponse(response);
    if (!json) {
      const msg = 'Apps Script không trả về JSON hợp lệ (có thể URL /exec sai hoặc cần deploy lại bản mới).';
      if (throwOnError) throw new Error(msg);
      return { ...empty, skipped: false, error: msg };
    }
    if (!response.ok || json.ok === false) {
      const msg = json.error || ('Sync Sheet HTTP ' + (json.status || response.status));
      if (throwOnError) {
        const err = new Error(msg);
        (err as Error & { status?: number }).status = Number(json.status || response.status);
        throw err;
      }
      return { ...empty, skipped: false, error: msg };
    }
    return toSheetResponse(json, 0);
  } catch (err) {
    if (throwOnError) throw err;
    return { ...empty, skipped: false, error: (err as Error)?.message || 'Không gọi được Apps Script.' };
  }
}
