import { SHIFTS, DAY_NAMES, TIMEZONE } from './constants';
import { dayDate } from './utils';
import { ChecklistSubmission, PerformanceSummaryRow } from './workforce-report';

const CHUNK_SIZE = 1950;

export const ZALO_EVENT_LABELS: Record<string, string> = {
  'window-opened': 'Mở đơn đăng ký',
  'window-closed': 'Đóng đơn đăng ký',
  registration: 'Đăng ký ca mới',
  published: 'Công bố lịch tuần',
  checklist: 'Nộp checklist',
  'missing-checklists': 'Thiếu / Muộn >30p checklist',
  'late-30m': 'Cảnh báo muộn >30p vào ca',
  'checklist-summary': 'Tổng hợp checklist',
  'performance-report': 'Báo cáo hiệu suất',
  test: 'Kiểm tra kết nối',
  general: 'Thông báo chung',
};

export const ZALO_EVENT_KEYS: Record<string, keyof ZaloPublicConfig['events']> = {
  'window-opened': 'windowOpened',
  'window-closed': 'windowClosed',
  registration: 'registrationSaved',
  published: 'schedulePublished',
  checklist: 'checklistSubmitted',
  'missing-checklists': 'checklistMissing',
  'late-30m': 'checklistMissing',
};

export interface ZaloPublicConfig {
  enabled: boolean;
  botName: string;
  siteUrl: string;
  relayUrl: string;
  events: {
    windowOpened: boolean;
    windowClosed: boolean;
    registrationSaved: boolean;
    schedulePublished: boolean;
    checklistSubmitted: boolean;
    checklistMissing: boolean;
  };
}

export interface ZaloOperationsConfig {
  apiType: 'zalo-bot' | 'webhook';
  botToken: string;
  apiEndpoint: string;
  deliveryMode: 'direct-with-queue' | 'webhook' | 'queue';
  webhookUrl: string;
  webhookSecret: string;
  adminChatId: string;
  groupChatId: string;
  lastTestedAt: number | null;
  lastTestError: string;
}

export interface ZaloQueueEntry {
  id: string;
  parts: string[];
  nextPart: number;
  attempts: number;
  nextAttemptAt: number | null;
  lease: string | null;
  status: 'queued' | 'sent' | 'failed' | 'cancelled';
  createdAt: number;
  eventType: string;
  target: 'admin' | 'group' | 'both';
  title: string;
  preview: string;
  fullText: string;
  sentAt: number | null;
  lastError: string | null;
  owner?: string;
}

export interface ZaloChatCandidate {
  id: string;
  name: string;
  type: 'private' | 'group';
  lastText: string;
}

export interface WorkerStatus {
  enabled: boolean;
  intervalMinutes: number;
  triggerCount: number;
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastError: string;
  runCount: number;
  lastDelivered: number;
}

export const DEFAULT_ZALO_PUBLIC: ZaloPublicConfig = {
  enabled: true,
  botName: 'Mê Đá Bot',
  siteUrl: '',
  relayUrl: '',
  events: {
    windowOpened: true,
    windowClosed: true,
    registrationSaved: true,
    schedulePublished: true,
    checklistSubmitted: true,
    checklistMissing: true,
  },
};

export const DEFAULT_ZALO_API_ENDPOINT = 'https://bot-api.zaloplatforms.com/bot{TOKEN}/sendMessage';

export const DEFAULT_ZALO_OPERATIONS: ZaloOperationsConfig = {
  apiType: 'zalo-bot',
  botToken: '',
  apiEndpoint: DEFAULT_ZALO_API_ENDPOINT,
  deliveryMode: 'direct-with-queue',
  webhookUrl: '',
  webhookSecret: '',
  adminChatId: '',
  groupChatId: '',
  lastTestedAt: null,
  lastTestError: '',
};

const INVALID_CHAT_IDS = new Set([
  'admin', 'administrator', 'root', 'user', 'username',
  'manager', 'quanly', 'test', 'null', 'undefined', 'none',
]);

export function safeWebhookUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'https:') return parsed.href;
    if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)) return parsed.href;
    return null;
  } catch {
    return null;
  }
}

export function normalizeZaloPublic(raw: unknown): ZaloPublicConfig {
  const obj = (raw || {}) as Record<string, unknown>;
  const events = { ...DEFAULT_ZALO_PUBLIC.events };
  if (obj.events && typeof obj.events === 'object') {
    const rawEvents = obj.events as Record<string, unknown>;
    for (const key of Object.keys(events) as Array<keyof typeof events>) {
      if (typeof rawEvents[key] === 'boolean') events[key] = rawEvents[key] as boolean;
    }
  }
  return {
    enabled: obj.enabled !== false,
    botName: typeof obj.botName === 'string' && obj.botName.trim() ? obj.botName.trim().slice(0, 40) : DEFAULT_ZALO_PUBLIC.botName,
    siteUrl: typeof obj.siteUrl === 'string' ? obj.siteUrl.trim().slice(0, 200) : '',
    relayUrl: safeWebhookUrl(obj.relayUrl) || '',
    events,
  };
}

export function normalizeZaloOperations(raw: unknown): ZaloOperationsConfig {
  const obj = (raw || {}) as Record<string, unknown>;
  const apiType = obj.apiType === 'webhook' ? 'webhook' : 'zalo-bot';
  const modeRaw = String(obj.deliveryMode || '');
  const deliveryMode: ZaloOperationsConfig['deliveryMode'] =
    modeRaw === 'webhook' || modeRaw === 'queue' || modeRaw === 'direct-with-queue'
      ? modeRaw
      : 'direct-with-queue';
  return {
    apiType,
    botToken: typeof obj.botToken === 'string' ? obj.botToken.trim().slice(0, 300) : '',
    apiEndpoint: typeof obj.apiEndpoint === 'string' && obj.apiEndpoint.trim()
      ? obj.apiEndpoint.trim().slice(0, 500) : DEFAULT_ZALO_API_ENDPOINT,
    deliveryMode,
    webhookUrl: typeof obj.webhookUrl === 'string' ? obj.webhookUrl.trim().slice(0, 500) : '',
    webhookSecret: typeof obj.webhookSecret === 'string' ? obj.webhookSecret.trim().slice(0, 128) : '',
    adminChatId: typeof obj.adminChatId === 'string' ? obj.adminChatId.trim().slice(0, 128) : '',
    groupChatId: typeof obj.groupChatId === 'string' ? obj.groupChatId.trim().slice(0, 128) : '',
    lastTestedAt: typeof obj.lastTestedAt === 'number' && Number.isFinite(obj.lastTestedAt) ? obj.lastTestedAt : null,
    lastTestError: typeof obj.lastTestError === 'string' ? obj.lastTestError.slice(0, 300) : '',
  };
}

export function normalizeBotToken(token: unknown): string {
  const trimmed = String(token || '').trim();
  if (!trimmed) return '';
  return /^bot\d+:/i.test(trimmed) ? trimmed.slice(3) : trimmed;
}

export function validateChatId(raw: unknown, { required = true, label = 'Admin Chat ID' } = {}) {
  const val = String(raw == null ? '' : raw).trim();
  if (!val) {
    return required
      ? { valid: false, value: '', error: 'Vui lòng nhập ' + label + '.' }
      : { valid: true, value: '', error: '' };
  }
  if (INVALID_CHAT_IDS.has(val.toLowerCase())) {
    return {
      valid: false,
      value: val,
      error: label + ' không được là "' + val + '" (giá trị trình duyệt tự điền). Hãy nhập Mã ID thật từ Bot Zalo.',
    };
  }
  if (/\s|@/.test(val) || !/^[A-Za-z0-9._:-]{3,128}$/.test(val)) {
    return {
      valid: false,
      value: val,
      error: label + ' không đúng định dạng (cần 3–128 ký tự liền mạch, không chứa khoảng trắng hoặc @).',
    };
  }
  return { valid: true, value: val, error: '' };
}

function parseAllowedUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function resolveZaloBaseUrl(apiEndpoint: string, botToken: string): string | null {
  let raw = String(apiEndpoint || DEFAULT_ZALO_API_ENDPOINT).trim() || DEFAULT_ZALO_API_ENDPOINT;
  const cleanToken = normalizeBotToken(botToken);
  const encodedToken = cleanToken ? encodeURIComponent(cleanToken).replace(/%3A/gi, ':') : '';
  if (raw.includes('{TOKEN}')) {
    if (!encodedToken) return null;
    raw = raw.replace(/\{TOKEN\}/g, encodedToken);
  }
  const parsed = parseAllowedUrl(raw);
  if (!parsed) return null;
  let cleanPath = parsed.pathname
    .replace(/\/{2,}/g, '/')
    .replace(/\/botbot(\d+:)/gi, '/bot$1')
    .replace(/\/(?:sendMessage|getUpdates|getMe|setWebhook|deleteWebhook)\/?$/i, '')
    .replace(/\/+$/, '');
  if (/\/bot$/i.test(cleanPath)) {
    if (!encodedToken) return null;
    cleanPath = cleanPath + encodedToken;
  }
  if (!cleanPath || cleanPath.includes('{TOKEN}') || /\/bot$/i.test(cleanPath)) return null;
  return parsed.origin + cleanPath;
}

export function resolveZaloEndpoint(apiEndpoint: string, botToken: string): string | null {
  const base = resolveZaloBaseUrl(apiEndpoint, botToken);
  return base ? base + '/sendMessage' : null;
}

export function resolveGetUpdatesUrl(apiEndpoint: string, botToken: string): string | null {
  const base = resolveZaloBaseUrl(apiEndpoint, botToken);
  if (!base) return null;
  return base + '/getUpdates';
}

export function resolveZaloRecipients(ops: Partial<ZaloOperationsConfig>, target: 'admin' | 'group' | 'both' = 'admin'): string[] {
  const adminCheck = validateChatId(ops.adminChatId, { required: false });
  const groupCheck = validateChatId(ops.groupChatId, { required: false });
  const adminId = adminCheck.valid ? adminCheck.value : '';
  const groupId = groupCheck.valid ? groupCheck.value : '';
  const list: string[] = [];
  if (target === 'group') {
    if (groupId) list.push(groupId);
    else if (adminId) list.push(adminId);
  } else if (target === 'both') {
    if (adminId) list.push(adminId);
    if (groupId && groupId !== adminId) list.push(groupId);
  } else {
    if (adminId) list.push(adminId);
    else if (groupId) list.push(groupId);
  }
  return list;
}

export function parseZaloUpdatesPayload(payload: unknown): ZaloChatCandidate[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  let items: unknown[] = [];
  if (Array.isArray(payload)) items = payload;
  else if (Array.isArray((obj.data as Record<string, unknown> | undefined)?.chats)) {
    items = (obj.data as { chats: unknown[] }).chats;
  } else if (Array.isArray(obj.result)) items = obj.result;
  else if (obj.result && typeof obj.result === 'object') items = [obj.result];
  else if (obj.message || obj.chat || obj.from || obj.my_chat_member) items = [payload];

  const byId = new Map<string, ZaloChatCandidate>();
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    if (item.id != null && !item.message && !item.chat && !item.from && !item.my_chat_member) {
      const id = String(item.id).trim();
      if (!id) continue;
      byId.set(id, {
        id,
        name: String(item.name || item.label || ('Chat ' + id)).trim(),
        type: item.type === 'group' ? 'group' : 'private',
        lastText: String(item.lastText || '').slice(0, 80),
      });
      continue;
    }
    const msg = (item.message || item.edited_message || item.channel_post || item) as Record<string, unknown>;
    const member = item.my_chat_member as Record<string, unknown> | undefined;
    const chat = (msg.chat || member?.chat || item.chat) as Record<string, unknown> | undefined;
    const from = (msg.from || item.sender || item.from || member?.from) as Record<string, unknown> | undefined;
    const rawId = chat?.id ?? from?.id;
    if (rawId == null) continue;
    const id = String(rawId).trim();
    if (!id) continue;
    const rawType = String(chat?.chat_type || chat?.type || '').toLowerCase();
    const isGroup = ['group', 'supergroup', 'channel', 'nhom'].includes(rawType) || Boolean(chat?.title);
    const fullName = [chat?.first_name, chat?.last_name].filter(Boolean).join(' ')
      || [from?.first_name, from?.last_name].filter(Boolean).join(' ');
    const name = String(
      chat?.title || chat?.name || chat?.display_name || fullName || chat?.username ||
      from?.display_name || from?.name || from?.username || ('Chat ' + id),
    ).trim();
    const lastText = typeof msg.text === 'string' ? msg.text.trim().slice(0, 80) : '';
    const prev = byId.get(id);
    if (!prev || (prev.name === 'Chat ' + id && name !== 'Chat ' + id) || (lastText && !prev.lastText)) {
      byId.set(id, {
        id,
        name: name || prev?.name || ('Chat ' + id),
        type: isGroup ? 'group' : (prev?.type || 'private'),
        lastText: lastText || prev?.lastText || '',
      });
    }
  }
  return [...byId.values()];
}

export function isZaloEventActive(publicConfig: unknown, eventType: string, manual = false): boolean {
  if (manual || eventType === 'test' || eventType === 'checklist-summary' || eventType === 'performance-report') return true;
  const cfg = normalizeZaloPublic(publicConfig);
  if (!cfg.enabled) return false;
  const key = ZALO_EVENT_KEYS[eventType];
  return key ? cfg.events[key] !== false : true;
}

export function splitMessage(message: string): string[] {
  const text = String(message || '');
  if (text.length <= 2000) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > CHUNK_SIZE) {
    const newline = rest.lastIndexOf('\n', CHUNK_SIZE - 1);
    let cut = newline >= CHUNK_SIZE / 2 ? newline + 1 : CHUNK_SIZE;
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts.map((part, i) => `[${i + 1}/${parts.length}]\n${part}`);
}

const fmtTime = (ms: number) => new Date(ms).toLocaleString('vi-VN', { timeZone: TIMEZONE });

const dateIso = (week: string, idx: number) => dayDate(week, idx).toLocaleDateString('sv-SE', { timeZone: TIMEZONE });

export function formatZaloMessage(
  eventType: string,
  payload: Record<string, unknown> = {},
  publicConfig?: Partial<ZaloPublicConfig>,
): string {
  const cfg = normalizeZaloPublic(publicConfig);
  const tag = `[${cfg.botName}] `;
  switch (eventType) {
    case 'window-opened':
      return [
        tag + 'MỞ ĐƠN ĐĂNG KÝ CA TUẦN MỚI',
        'Tuần: ' + (payload.week || '—'),
        payload.opensAt ? 'Mở đơn: ' + fmtTime(Number(payload.opensAt)) : null,
        payload.deadline ? 'Đóng đơn: ' + fmtTime(Number(payload.deadline)) : null,
        payload.per ? 'Số người mỗi ca: ' + payload.per : null,
        cfg.siteUrl ? 'Link đăng ký: ' + cfg.siteUrl : null,
      ].filter(Boolean).join('\n');
    case 'window-closed':
      return [
        tag + 'ĐÓNG ĐƠN ĐĂNG KÝ CA',
        'Tuần: ' + (payload.week || '—'),
        payload.deadline ? 'Hạn chốt: ' + fmtTime(Number(payload.deadline)) : null,
        payload.summary ? String(payload.summary) : null,
      ].filter(Boolean).join('\n');
    case 'registration': {
      const identity = payload.employeeCode ? `${payload.name} (${payload.employeeCode})` : payload.name;
      const lines: string[] = [];
      const slots = payload.slots as Record<string, boolean> | undefined;
      const week = String(payload.week || '');
      if (week && slots) {
        DAY_NAMES.forEach((dayName, dayIdx) => {
          const picked = SHIFTS.filter(([code]) => slots[dayIdx + code]).map(([, label]) => label);
          if (picked.length) lines.push(`${dayName} (${dateIso(week, dayIdx)}): ${picked.join(', ')}`);
        });
      }
      const shiftCount = slots ? Object.values(slots).filter(Boolean).length : 0;
      return [
        tag + 'ĐĂNG KÝ CA · Tuần ' + (week || '—'),
        'Nhân viên: ' + (identity || '—'),
        'Tổng số ca chọn: ' + shiftCount + ' ca',
        ...lines,
      ].join('\n');
    }
    case 'published': {
      const week = String(payload.week || '');
      const cells = payload.cells as Record<string, string[]> | undefined;
      const days = week && cells
        ? DAY_NAMES.map((dayName, dayIdx) => {
          const perShift = SHIFTS.map(([code, shiftLabel]) =>
            `  • ${shiftLabel}: ${(cells[dayIdx + code] || []).join(', ') || 'Trống'}`,
          );
          return `${dayName} (${dateIso(week, dayIdx)})\n${perShift.join('\n')}`;
        })
        : [];
      return [
        tag + 'LỊCH LÀM VIỆC ĐÃ CÔNG BỐ · Tuần ' + (week || '—'),
        '',
        ...days,
        cfg.siteUrl ? '\nXem chi tiết tại: ' + cfg.siteUrl : null,
      ].filter(v => v !== null).join('\n');
    }
    case 'checklist': {
      const isLateOpen = payload.reportType === 'dau_ca' && payload.status === 'late';
      const statusLabel = isLateOpen
        ? `🚨 MUỘN QUÁ 30 PHÚT (+${payload.lateMinutes || 1}p)`
        : ({
          'on-time': 'Đúng hạn',
          late: 'Nộp muộn',
          submitted: 'Đã nộp',
          unmatched: 'Chưa ghép ca',
        }[String(payload.status || '')] || 'Đã nộp');
      const shiftLabel = SHIFTS.find(([code]) => code === payload.shift)?.[1] || String(payload.shift || '—');
      const who = payload.matchedCode ? `${payload.employee} (${payload.matchedCode})` : String(payload.employee || '—');
      const assessment = payload.assessment as { completed?: number; incomplete?: number } | undefined;
      const completed = assessment?.completed ?? 0;
      const incomplete = assessment?.incomplete ?? 0;
      const total = completed + incomplete;
      const lowStockRaw = String(payload.lowStockAlert || '');
      const alertText = lowStockRaw && !['đầy đủ', 'day du', 'đủ', 'không có', 'không', 'ok'].includes(lowStockRaw.trim().toLowerCase())
        ? lowStockRaw : '';
      const photoCount = Array.isArray(payload.photos) ? payload.photos.length : 0;
      const answers = Array.isArray(payload.answers) ? (payload.answers as Array<{ label: string; value?: string }>) : [];
      const answerLines = answers.map(ans => `${ans.label}: ${ans.value || '(bỏ trống)'}`);
      return [
        `${tag}${payload.templateTitle || 'CHECKLIST'} · ${statusLabel}`,
        `Nhân viên: ${who}`,
        `Ngày & Ca: ${payload.date || '—'} · Ca ${shiftLabel}`,
        `Giờ nộp: ${fmtTime(Number(payload.submittedAt || Date.now()))}`,
        payload.dueAtMs ? `Hạn chuẩn: ${fmtTime(Number(payload.dueAtMs))}` : null,
        total ? `Kết quả đầu việc: ${completed}/${total} đạt` : null,
        photoCount ? `Hình ảnh đính kèm: ${photoCount} ảnh chụp thực tế` : null,
        Number(payload.seedingCount) > 0 ? `Seeding trong ca: ${payload.seedingCount} bài` : null,
        alertText ? `⚠️ NGUYÊN LIỆU SẮP HẾT: ${alertText}` : null,
        '',
        ...answerLines,
      ].filter((v): v is string => v !== null).join('\n');
    }
    case 'checklist-summary': {
      const items = Array.isArray(payload.submissions) ? (payload.submissions as ChecklistSubmission[]) : [];
      const lines = items.map((item, idx) => {
        const shiftLabel = SHIFTS.find(([c]) => c === item.shift)?.[1] || item.shift || '';
        const ok = item.assessment?.completed ?? 0;
        const fail = item.assessment?.incomplete ?? 0;
        const score = ok + fail > 0 ? ` · ${ok}/${ok + fail} đạt` : '';
        return `${idx + 1}. [${item.templateTitle || 'Checklist'}] ${item.employee}${shiftLabel ? ' · Ca ' + shiftLabel : ''}${score}`;
      });
      return [
        tag + 'TỔNG HỢP CHECKLIST NGÀY ' + (payload.date || 'HÔM NAY'),
        'Tổng số phiếu: ' + items.length,
        ...(lines.length ? lines : ['Chưa có phiếu checklist nào được nộp.']),
      ].join('\n');
    }
    case 'performance-report': {
      const rows = Array.isArray(payload.rows) ? (payload.rows as PerformanceSummaryRow[]) : [];
      const lines = rows.map((r, i) => {
        const extras: string[] = [];
        if (r.leaderAvgScore != null) extras.push(`Leader ${Number(r.leaderAvgScore).toFixed(1).replace('.', ',')}%`);
        if (r.cupsTarget > 0) extras.push(`Cốc ${r.cupsSold}/${r.cupsTarget}`);
        if (r.seedingTarget > 0 || r.seedingCount > 0) {
          extras.push(r.seedingTarget > 0 ? `Seeding ${r.seedingCount}/${r.seedingTarget}` : `Seeding ${r.seedingCount}`);
        }
        return `${i + 1}. ${r.name} (${r.code}): ${r.score ?? '—'}/100đ (${r.grade}) · Đúng hạn ${r.onTime}, Muộn ${r.late}, Thiếu ${r.missing}${extras.length ? ', ' + extras.join(', ') : ''}`;
      });
      return [
        tag + 'ĐÁNH GIÁ HIỆU SUẤT THÁNG ' + (payload.month || ''),
        ...(lines.length ? lines : ['Chưa có dữ liệu hiệu suất.']),
      ].join('\n');
    }
    case 'test':
      return [
        tag + 'KIỂM TRA KẾT NỐI CHATBOT ZALO (V3)',
        'Thời gian: ' + fmtTime(Number(payload.now || Date.now())),
        'Luồng thông báo Zalo Mê Đá v3 sẵn sàng hoạt động.',
        cfg.siteUrl ? 'Trang lịch: ' + cfg.siteUrl : null,
      ].filter(Boolean).join('\n');
    default:
      return String(payload.text || '');
  }
}

async function parseJsonResponse(response: Response) {
  const rawText = await response.text();
  let data: Record<string, unknown> | null = null;
  if (rawText) {
    try { data = JSON.parse(rawText) as Record<string, unknown>; } catch { /* non-JSON */ }
  }
  const htmlHint = !data && /<!DOCTYPE|<html/i.test(rawText)
    ? 'Apps Script trả về HTML — kiểm tra lại quyền Deploy Web App phải chọn "Anyone".'
    : null;
  return { rawText, data, htmlHint };
}

async function postGasProxy(relayUrl: string, payload: Record<string, unknown>) {
  const response = await fetch(relayUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  const parsed = await parseJsonResponse(response);
  return { response, ...parsed };
}

export async function fetchZaloUpdatesViaServerOrProxy({ webhookUrl, webhookSecret, apiEndpoint, botToken }: {
  webhookUrl?: string;
  webhookSecret?: string;
  apiEndpoint?: string;
  botToken?: string;
} = {}) {
  const cleanToken = normalizeBotToken(botToken);
  const endpoint = apiEndpoint || DEFAULT_ZALO_API_ENDPOINT;
  const proxyUrl = safeWebhookUrl(webhookUrl);

  if (proxyUrl) {
    const { response, data, htmlHint } = await postGasProxy(proxyUrl, {
      action: 'getUpdates',
      secret: webhookSecret || undefined,
      apiEndpoint: endpoint,
      botToken: cleanToken || undefined,
    });
    const innerData = data?.data as Record<string, unknown> | undefined;
    if (!response.ok || !data || data.ok === false) {
      return {
        ok: false,
        status: Number(data?.status || response.status),
        chats: parseZaloUpdatesPayload(data),
        webhookConflict: Boolean(innerData?.webhookConflict),
        error: String(data?.error || htmlHint || ('Proxy HTTP ' + response.status)),
      };
    }
    return {
      ok: true,
      status: Number(data.status || response.status),
      chats: parseZaloUpdatesPayload(data),
      source: String(innerData?.source || 'getUpdates'),
      webhookConflict: Boolean(innerData?.webhookConflict),
      note: String(innerData?.note || ''),
      error: data.error ? String(data.error) : null,
    };
  }

  const directUrl = resolveGetUpdatesUrl(endpoint, cleanToken);
  if (!directUrl) {
    return {
      ok: false,
      status: 400,
      chats: [],
      webhookConflict: false,
      error: 'Hãy nhập API Token Chatbot Zalo hoặc dán URL Apps Script Proxy (/exec) trước khi lấy Mã ID.',
    };
  }
  try {
    const response = await fetch(directUrl);
    const { data } = await parseJsonResponse(response);
    if (!response.ok || data?.ok === false) {
      return {
        ok: false,
        status: response.status,
        chats: [],
        webhookConflict: false,
        error: String(data?.description || data?.message || ('Zalo HTTP ' + response.status)),
      };
    }
    return {
      ok: true,
      status: response.status,
      chats: parseZaloUpdatesPayload(data),
      source: 'direct',
      webhookConflict: false,
      note: '',
      error: null,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      chats: [],
      webhookConflict: false,
      error: 'Trình duyệt chặn gọi trực tiếp getUpdates (CORS). Hãy dán URL Apps Script 24/7 (/exec) ở dưới rồi bấm lại "Lấy ID".',
    };
  }
}

export async function syncZaloConfigToProxy({ webhookUrl, webhookSecret, apiEndpoint, botToken, adminChatId, groupChatId }: {
  webhookUrl?: string;
  webhookSecret?: string;
  apiEndpoint?: string;
  botToken?: string;
  adminChatId?: string;
  groupChatId?: string;
}) {
  const url = safeWebhookUrl(webhookUrl);
  if (!url) return { skipped: true };
  const { response, data } = await postGasProxy(url, {
    action: 'syncConfig',
    secret: webhookSecret || undefined,
    apiEndpoint: apiEndpoint || DEFAULT_ZALO_API_ENDPOINT,
    botToken: normalizeBotToken(botToken),
    adminChatId: String(adminChatId || '').trim(),
    groupChatId: String(groupChatId || '').trim(),
  });
  if (!response.ok || (data && data.ok === false)) {
    throw new Error(String(data?.error || ('Proxy HTTP ' + response.status)));
  }
  return data || { ok: true };
}

export async function flushZaloQueueViaRelay(relayUrl: string, { queueDocId, secret, force = false }: {
  queueDocId?: string;
  secret?: string;
  force?: boolean;
} = {}) {
  const url = safeWebhookUrl(relayUrl);
  if (!url) return { ok: false, skipped: true, delivered: 0, failed: 0, skippedCount: 0, error: 'Chưa cấu hình URL Apps Script Proxy (/exec).' };
  const { response, data, htmlHint } = await postGasProxy(url, {
    action: 'flushQueue',
    queueDocId: queueDocId || undefined,
    secret: secret || undefined,
    force: Boolean(force),
  });
  const d = data?.data as Record<string, unknown> | undefined;
  if (!response.ok || (data && data.ok === false)) {
    return {
      ok: false,
      status: Number(data?.status || response.status),
      delivered: Number(d?.delivered || 0),
      failed: Number(d?.failed || 0),
      skipped: Number(d?.skipped || 0),
      error: String(data?.error || htmlHint || ('Proxy HTTP ' + response.status)),
    };
  }
  return {
    ok: true,
    status: Number(data?.status || response.status),
    delivered: Number(d?.delivered || 0),
    failed: Number(d?.failed || 0),
    skipped: Number(d?.skipped || 0),
    error: data?.error ? String(data.error) : null,
  };
}

export async function fetchZaloWorkerStatus(relayUrl: string) {
  const url = safeWebhookUrl(relayUrl);
  if (!url) return { ok: false, skipped: true, hasBotToken: false, hasChatId: false, capturedChats: 0, worker: null as WorkerStatus | null, error: 'Chưa cấu hình URL Apps Script Proxy (/exec).' };
  const targetUrl = url + (url.includes('?') ? '&' : '?') + '_t=' + Date.now();
  const response = await fetch(targetUrl);
  const { data, htmlHint } = await parseJsonResponse(response);
  const d = data?.data as Record<string, unknown> | undefined;
  if (!response.ok || !data || data.ok === false) {
    return {
      ok: false,
      status: Number(data?.status || response.status),
      hasBotToken: false,
      hasChatId: false,
      capturedChats: 0,
      worker: null as WorkerStatus | null,
      error: String(data?.error || htmlHint || 'Không đọc được trạng thái Apps Script.'),
    };
  }
  return {
    ok: true,
    status: Number(data.status || response.status),
    hasBotToken: Boolean(d?.hasBotToken),
    hasChatId: Boolean(d?.hasChatId),
    capturedChats: Number(d?.capturedChats || 0),
    worker: (d?.worker as WorkerStatus) || null,
    error: data.error ? String(data.error) : null,
  };
}

export async function controlZaloWorker(relayUrl: string, { mode = 'status', secret, force = false }: {
  mode?: 'status' | 'enable' | 'disable' | 'runNow';
  secret?: string;
  force?: boolean;
} = {}) {
  const url = safeWebhookUrl(relayUrl);
  if (!url) return { ok: false, worker: null as WorkerStatus | null, flushed: null as { delivered?: number } | null, error: 'Chưa cấu hình URL Apps Script Proxy (/exec).' };
  const { response, data, htmlHint } = await postGasProxy(url, {
    action: 'workerControl',
    mode,
    secret: secret || undefined,
    force: Boolean(force),
  });
  const d = data?.data as Record<string, unknown> | undefined;
  if (!response.ok || !data || data.ok === false) {
    return {
      ok: false,
      worker: (d?.worker as WorkerStatus) || null,
      flushed: (d?.flushed as { delivered?: number }) || null,
      error: String(data?.error || htmlHint || ('Proxy HTTP ' + response.status)),
    };
  }
  return {
    ok: true,
    worker: (d?.worker as WorkerStatus) || null,
    flushed: (d?.flushed as { delivered?: number }) || null,
    error: data.error ? String(data.error) : null,
  };
}

export interface ZaloQueueApi {
  enqueueZaloMessage: (entry: Omit<ZaloQueueEntry, 'id'>, dedupId?: string) => Promise<string>;
  updateZaloQueueItem: (id: string, patch: Record<string, unknown>) => Promise<void>;
}

export async function dispatchZaloNotification(api: ZaloQueueApi, {
  eventType = 'general',
  target = 'admin',
  title = '',
  text,
  dedupId,
  delayMs = 0,
  owner,
  isAdmin = false,
  manual = false,
  publicConfig,
  opsConfig,
}: {
  eventType?: string;
  target?: 'admin' | 'group' | 'both';
  title?: string;
  text: string;
  dedupId?: string;
  delayMs?: number;
  owner?: string;
  isAdmin?: boolean;
  manual?: boolean;
  publicConfig?: Partial<ZaloPublicConfig>;
  opsConfig?: Partial<ZaloOperationsConfig>;
}) {
  if (!text || !String(text).trim()) return { skipped: true, reason: 'empty', delivered: false };
  const pub = normalizeZaloPublic(publicConfig);
  if (!isZaloEventActive(pub, eventType, manual)) {
    return { skipped: true, reason: 'disabled', delivered: false };
  }

  const now = Date.now();
  const cleanText = String(text).trim();
  const parts = splitMessage(cleanText);
  const entry: Omit<ZaloQueueEntry, 'id'> = {
    parts,
    nextPart: 0,
    attempts: 0,
    nextAttemptAt: now + Math.max(0, Number(delayMs) || 0),
    lease: null,
    status: 'queued',
    createdAt: now,
    eventType,
    target,
    title: title || ZALO_EVENT_LABELS[eventType] || 'Thông báo',
    preview: cleanText.slice(0, 220),
    fullText: cleanText.slice(0, 4000),
    sentAt: null,
    lastError: null,
    ...(owner ? { owner } : {}),
  };

  const docId = await api.enqueueZaloMessage(entry, dedupId);
  const ops = normalizeZaloOperations(opsConfig);
  if (ops.deliveryMode === 'queue') {
    return { queued: true, docId, delivered: false, mode: 'queue' };
  }

  const webhook = safeWebhookUrl(ops.webhookUrl);
  const useWebhook = Boolean(isAdmin && webhook && (ops.apiType === 'webhook' || ops.deliveryMode === 'webhook' || ops.deliveryMode === 'direct-with-queue'));
  const directEndpoint = isAdmin && ops.apiType === 'zalo-bot' ? resolveZaloEndpoint(ops.apiEndpoint, ops.botToken) : null;
  const recipients = isAdmin ? resolveZaloRecipients(ops, target) : [];
  const hasDirectAdminPath = Boolean(useWebhook || (directEndpoint && recipients.length));

  if (!hasDirectAdminPath) {
    const relayUrl = safeWebhookUrl(pub.relayUrl) || webhook;
    if (relayUrl && Number(delayMs) <= 0) {
      try {
        const res = await flushZaloQueueViaRelay(relayUrl, { queueDocId: docId });
        if (res.ok && res.delivered > 0) {
          return { queued: true, docId, delivered: true, mode: 'relay-flush' };
        }
        return { queued: true, docId, delivered: false, mode: 'queue-fallback', error: res.error || undefined };
      } catch (error) {
        return { queued: true, docId, delivered: false, mode: 'queue-fallback', error: String((error as Error)?.message || error) };
      }
    }
    return { queued: true, docId, delivered: false, mode: 'queue' };
  }

  const adminCheck = validateChatId(ops.adminChatId, { required: false, label: 'Admin Chat ID' });
  const groupCheck = validateChatId(ops.groupChatId, { required: false, label: 'Mã ID Nhóm Zalo' });
  if (!adminCheck.valid || !groupCheck.valid) {
    const errMsg = !adminCheck.valid ? adminCheck.error : groupCheck.error;
    await api.updateZaloQueueItem(docId, { lastError: errMsg }).catch(() => {});
    return { queued: true, docId, delivered: false, mode: 'validation-error', error: errMsg };
  }

  if (useWebhook && webhook) {
    try {
      const { response, data, htmlHint } = await postGasProxy(webhook, {
        action: 'sendMessage',
        secret: ops.webhookSecret || undefined,
        eventType,
        target,
        chat_id: recipients.length === 1 ? recipients[0] : undefined,
        title: entry.title,
        text: cleanText,
        parts,
        botToken: normalizeBotToken(ops.botToken) || undefined,
        apiEndpoint: ops.apiEndpoint || undefined,
        adminChatId: ops.adminChatId || undefined,
        groupChatId: ops.groupChatId || undefined,
        queueDocId: docId,
        createdAt: now,
      });
      if (!response.ok || (data && data.ok === false)) {
        throw new Error(String(data?.error || htmlHint || ('Webhook HTTP ' + response.status)));
      }
      await api.updateZaloQueueItem(docId, {
        status: 'sent',
        nextPart: parts.length,
        parts: [],
        nextAttemptAt: null,
        sentAt: Date.now(),
        lastError: null,
      });
      return { queued: true, docId, delivered: true, mode: 'webhook' };
    } catch (error) {
      const reason = String((error as Error)?.message || error || 'Lỗi gửi Proxy').slice(0, 260);
      await api.updateZaloQueueItem(docId, {
        lastError: 'Proxy Apps Script chưa gửi được (' + reason + ') · giữ trong hàng đợi 24/7.',
      }).catch(() => {});
      return { queued: true, docId, delivered: false, mode: 'queue-fallback', error: reason };
    }
  }

  if (!directEndpoint || !recipients.length) {
    return { queued: true, docId, delivered: false, mode: 'queue' };
  }

  try {
    for (const chatId of recipients) {
      for (const partText of parts) {
        const res = await fetch(directEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: partText }),
        });
        const { data } = await parseJsonResponse(res);
        if (!res.ok || (data && data.ok === false)) {
          throw new Error(String(data?.description || data?.message || ('Zalo HTTP ' + res.status)));
        }
      }
    }
    await api.updateZaloQueueItem(docId, {
      status: 'sent',
      nextPart: parts.length,
      parts: [],
      nextAttemptAt: null,
      sentAt: Date.now(),
      lastError: null,
    });
    return { queued: true, docId, delivered: true, mode: 'direct-api' };
  } catch (error) {
    const relayUrl = safeWebhookUrl(pub.relayUrl);
    if (relayUrl && Number(delayMs) <= 0) {
      try {
        const res = await flushZaloQueueViaRelay(relayUrl, { queueDocId: docId });
        if (res.ok && res.delivered > 0) {
          return { queued: true, docId, delivered: true, mode: 'relay-flush' };
        }
      } catch { /* fall through */ }
    }
    const reason = String((error as Error)?.message || error || 'Lỗi gọi Zalo API').slice(0, 260);
    await api.updateZaloQueueItem(docId, {
      lastError: 'Chưa gửi trực tiếp được (' + reason + ') · đã giữ trong hàng đợi 24/7.',
    }).catch(() => {});
    return { queued: true, docId, delivered: false, mode: 'queue-fallback', error: reason };
  }
}
