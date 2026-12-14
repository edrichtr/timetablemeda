import { SHIFTS, DAY_NAMES, TIMEZONE } from './constants.js';
import { dayDate } from './utils.js';

const CHUNK_SIZE = 1950;

export const ZALO_EVENT_LABELS = {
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

export const ZALO_EVENT_KEYS = {
  'window-opened': 'windowOpened',
  'window-closed': 'windowClosed',
  registration: 'registrationSaved',
  published: 'schedulePublished',
  checklist: 'checklistSubmitted',
  'missing-checklists': 'checklistMissing',
  'late-30m': 'checklistMissing',
};

export const DEFAULT_ZALO_PUBLIC = {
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

export const DEFAULT_ZALO_OPERATIONS = {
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

export function normalizeZaloPublic(raw) {
  const events = { ...DEFAULT_ZALO_PUBLIC.events };
  if (raw?.events && typeof raw.events === 'object') {
    for (const key of Object.keys(events)) {
      if (typeof raw.events[key] === 'boolean') events[key] = raw.events[key];
    }
  }
  return {
    enabled: raw?.enabled !== false,
    botName: typeof raw?.botName === 'string' && raw.botName.trim() ? raw.botName.trim().slice(0, 40) : DEFAULT_ZALO_PUBLIC.botName,
    siteUrl: typeof raw?.siteUrl === 'string' ? raw.siteUrl.trim().slice(0, 200) : '',
    relayUrl: safeWebhookUrl(raw?.relayUrl) || '',
    events,
  };
}

export function normalizeZaloOperations(raw) {
  const apiType = ['zalo-bot', 'webhook'].includes(raw?.apiType) ? raw.apiType : 'zalo-bot';
  const modeRaw = raw?.deliveryMode;
  const deliveryMode = ['direct-with-queue', 'webhook', 'queue', 'both'].includes(modeRaw)
    ? (modeRaw === 'both' ? 'direct-with-queue' : modeRaw)
    : 'direct-with-queue';
  return {
    apiType,
    botToken: typeof raw?.botToken === 'string' ? raw.botToken.trim().slice(0, 300) : '',
    apiEndpoint: typeof raw?.apiEndpoint === 'string' && raw.apiEndpoint.trim()
      ? raw.apiEndpoint.trim().slice(0, 500) : DEFAULT_ZALO_API_ENDPOINT,
    deliveryMode,
    webhookUrl: typeof raw?.webhookUrl === 'string' ? raw.webhookUrl.trim().slice(0, 500) : '',
    webhookSecret: typeof raw?.webhookSecret === 'string' ? raw.webhookSecret.trim().slice(0, 128) : '',
    adminChatId: typeof raw?.adminChatId === 'string' ? raw.adminChatId.trim().slice(0, 128) : '',
    groupChatId: typeof raw?.groupChatId === 'string' ? raw.groupChatId.trim().slice(0, 128) : '',
    lastTestedAt: Number.isFinite(raw?.lastTestedAt) ? raw.lastTestedAt : null,
    lastTestError: typeof raw?.lastTestError === 'string' ? raw.lastTestError.slice(0, 300) : '',
  };
}

const INVALID_CHAT_IDS = new Set([
  'admin', 'administrator', 'root', 'user', 'username',
  'manager', 'quanly', 'test', 'null', 'undefined', 'none',
]);

export function normalizeBotToken(token) {
  const trimmed = String(token || '').trim();
  if (!trimmed) return '';
  return /^bot\d+:/i.test(trimmed) ? trimmed.slice(3) : trimmed;
}

export function validateChatId(raw, { required = true, label = 'Admin Chat ID' } = {}) {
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
      error: label + ' không hợp lệ (chỉ gồm chữ, số, dấu gạch/chấm, tối thiểu 3 ký tự, không có khoảng trắng).',
    };
  }
  return { valid: true, value: val, error: '' };
}

function parseAllowedUrl(rawUrl) {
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

function isZaloBotEndpoint(raw, parsed) {
  return String(raw).includes('{TOKEN}') ||
    /zaloplatforms\.com/i.test(parsed?.hostname || '') ||
    /\/bot(?:[^/]|$)/i.test(parsed?.pathname || '');
}

export function resolveZaloBaseUrl(apiEndpoint, botToken) {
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

export function resolveZaloEndpoint(apiEndpoint, botToken) {
  const raw = String(apiEndpoint || DEFAULT_ZALO_API_ENDPOINT).trim() || DEFAULT_ZALO_API_ENDPOINT;
  if (!raw.includes('{TOKEN}')) {
    const parsed = parseAllowedUrl(raw);
    if (parsed && !isZaloBotEndpoint(raw, parsed)) {
      return parsed.origin + parsed.pathname.replace(/\/{2,}/g, '/') + (parsed.search || '');
    }
  }
  const base = resolveZaloBaseUrl(raw, botToken);
  return base ? base + '/sendMessage' : null;
}

export function resolveGetUpdatesUrl(apiEndpoint, botToken) {
  const base = resolveZaloBaseUrl(apiEndpoint, botToken);
  if (!base) return null;
  if (!/\/bot[^/]+$/i.test(base) && !/zaloplatforms\.com/i.test(base)) return null;
  return base + '/getUpdates';
}

export function resolveZaloRecipients(ops, target = 'admin') {
  const adminCheck = validateChatId(ops?.adminChatId, { required: false });
  const groupCheck = validateChatId(ops?.groupChatId, { required: false });
  const adminId = adminCheck.valid ? adminCheck.value : '';
  const groupId = groupCheck.valid ? groupCheck.value : '';
  const list = [];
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

export function parseZaloUpdatesPayload(payload) {
  if (!payload || typeof payload !== 'object') return [];
  let items = [];
  if (Array.isArray(payload)) items = payload;
  else if (Array.isArray(payload?.data?.chats)) items = payload.data.chats;
  else if (Array.isArray(payload?.result)) items = payload.result;
  else if (payload?.result && typeof payload.result === 'object') items = [payload.result];
  else if (payload.message || payload.chat || payload.from || payload.my_chat_member) items = [payload];

  const byId = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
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
    const msg = item.message || item.edited_message || item.channel_post || item;
    const chat = msg?.chat || item.my_chat_member?.chat || item.chat;
    const from = msg?.from || item.sender || item.from || item.my_chat_member?.from;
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
      from?.display_name || from?.name || from?.username || ('Chat ' + id)
    ).trim();
    const lastText = typeof msg?.text === 'string' ? msg.text.trim().slice(0, 80) : '';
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

export function isZaloEventActive(publicConfig, eventType, manual = false) {
  if (manual || eventType === 'test' || eventType === 'checklist-summary') return true;
  const cfg = normalizeZaloPublic(publicConfig);
  if (!cfg.enabled) return false;
  const key = ZALO_EVENT_KEYS[eventType];
  return key ? cfg.events[key] !== false : true;
}

export function splitMessage(message) {
  const text = String(message || '');
  if (text.length <= 2000) return [text];
  const parts = [];
  let rest = text;
  while (rest.length > CHUNK_SIZE) {
    const newline = rest.lastIndexOf('\n', CHUNK_SIZE - 1);
    let cut = newline >= CHUNK_SIZE / 2 ? newline + 1 : CHUNK_SIZE;
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts.map((part, i) => '[' + (i + 1) + '/' + parts.length + ']\n' + part);
}

const fmtTime = ms => new Date(ms).toLocaleString('vi-VN', { timeZone: TIMEZONE });

const dateIso = (week, idx) => {
  const d = dayDate(week, idx);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};

export function formatZaloMessage(eventType, payload = {}, publicConfig) {
  const cfg = normalizeZaloPublic(publicConfig);
  const tag = '[' + cfg.botName + '] ';
  switch (eventType) {
    case 'window-opened': {
      return [
        tag + 'MỞ ĐƠN ĐĂNG KÝ CA TUẦN MỚI',
        'Tuần: ' + (payload.week || '—'),
        payload.opensAt ? 'Mở đơn: ' + fmtTime(payload.opensAt) : null,
        payload.deadline ? 'Đóng đơn: ' + fmtTime(payload.deadline) : null,
        payload.per ? 'Số người mỗi ca: ' + payload.per : null,
        cfg.siteUrl ? 'Link đăng ký: ' + cfg.siteUrl : null,
      ].filter(Boolean).join('\n');
    }
    case 'window-closed': {
      return [
        tag + 'ĐÓNG ĐƠN ĐĂNG KÝ CA',
        'Tuần: ' + (payload.week || '—'),
        payload.deadline ? 'Hạn chốt: ' + fmtTime(payload.deadline) : null,
        payload.summary || null,
      ].filter(Boolean).join('\n');
    }
    case 'registration': {
      const identity = payload.employeeCode ? payload.name + ' (' + payload.employeeCode + ')' : payload.name;
      const lines = [];
      if (payload.week && payload.slots) {
        DAY_NAMES.forEach((dayName, dayIdx) => {
          const picked = SHIFTS.filter(([code]) => payload.slots[dayIdx + code]).map(([, label]) => label);
          if (picked.length) lines.push(dayName + ' (' + dateIso(payload.week, dayIdx) + '): ' + picked.join(', '));
        });
      }
      const shiftCount = payload.slots ? Object.values(payload.slots).filter(Boolean).length : 0;
      return [
        tag + 'ĐĂNG KÝ CA · Tuần ' + (payload.week || '—'),
        'Nhân viên: ' + (identity || '—'),
        'Tổng số ca chọn: ' + shiftCount + ' ca',
        ...lines,
      ].join('\n');
    }
    case 'published': {
      const days = payload.week && payload.cells
        ? DAY_NAMES.map((dayName, dayIdx) => {
          const perShift = SHIFTS.map(([code, shiftLabel]) =>
            '  • ' + shiftLabel + ': ' + ((payload.cells[dayIdx + code] || []).join(', ') || 'Trống')
          );
          return dayName + ' (' + dateIso(payload.week, dayIdx) + ')\n' + perShift.join('\n');
        })
        : [];
      return [
        tag + 'LỊCH LÀM VIỆC ĐÃ CÔNG BỐ · Tuần ' + (payload.week || '—'),
        '',
        ...days,
        cfg.siteUrl ? '\nXem chi tiết tại: ' + cfg.siteUrl : null,
      ].filter(v => v !== null).join('\n');
    }
    case 'checklist': {
      const isLateOpen = payload.reportType === 'dau_ca' && payload.status === 'late';
      const statusLabel = isLateOpen
        ? '🚨 MUỘN QUÁ 30 PHÚT (+' + (payload.lateMinutes || 1) + 'p)'
        : ({
          'on-time': 'Đúng hạn',
          late: 'Nộp muộn',
          submitted: 'Đã nộp',
          unmatched: 'Chưa ghép ca',
        }[payload.status] || 'Đã nộp');
      const shiftLabel = SHIFTS.find(([code]) => code === payload.shift)?.[1] || payload.shift || '—';
      const who = payload.matchedCode ? payload.employee + ' (' + payload.matchedCode + ')' : payload.employee;
      const completed = payload.assessment?.completed ?? 0;
      const incomplete = payload.assessment?.incomplete ?? 0;
      const total = completed + incomplete;
      const alertText = payload.lowStockAlert && !['đầy đủ', 'day du', 'đủ', 'không có', 'không', 'ok']
        .includes(String(payload.lowStockAlert).trim().toLowerCase())
        ? payload.lowStockAlert : '';
      const photoCount = Array.isArray(payload.photos) ? payload.photos.length : 0;
      const answerLines = (payload.answers || []).map(ans => ans.label + ': ' + (ans.value || '(bỏ trống)'));
      return [
        tag + (payload.templateTitle || 'CHECKLIST') + ' · ' + statusLabel,
        'Nhân viên: ' + (who || '—'),
        'Ngày & Ca: ' + (payload.date || '—') + ' · Ca ' + shiftLabel,
        'Giờ nộp: ' + fmtTime(payload.submittedAt || Date.now()),
        payload.dueAtMs ? 'Hạn chuẩn: ' + fmtTime(payload.dueAtMs) : null,
        total ? 'Kết quả đầu việc: ' + completed + '/' + total + ' đạt' : null,
        photoCount ? 'Hình ảnh đính kèm: ' + photoCount + ' ảnh chụp thực tế' : null,
        Number(payload.seedingCount) > 0 ? 'Seeding trong ca: ' + payload.seedingCount + ' bài' : null,
        alertText ? '⚠️ NGUYÊN LIỆU SẮP HẾT: ' + alertText : null,
        '',
        ...answerLines,
      ].filter(v => v !== null).join('\n');
    }
    case 'late-30m': {
      const list = Array.isArray(payload.items) ? payload.items : [];
      const lines = list.map(entry =>
        '• ' + entry.name + (entry.code ? ' (' + entry.code + ')' : '') +
        ' · Ca ' + (SHIFTS.find(([c]) => c === entry.shift)?.[1] || entry.shift) +
        ' · Trễ +' + entry.lateMinutes + 'p (đã quá mốc 30p vào ca)'
      );
      return [
        tag + '🚨 CẢNH BÁO CHECKLIST ĐẦU CA MUỘN > 30 PHÚT',
        'Ngày: ' + (payload.date || '—'),
        ...(lines.length ? lines : ['Không có nhân viên trễ.']),
      ].join('\n');
    }
    case 'performance-report': {
      const rows = Array.isArray(payload.rows) ? payload.rows : [];
      const lines = rows.map((r, i) =>
        (i + 1) + '. ' + r.name + ' (' + r.code + '): ' + r.score + '/100đ (' + r.grade + ') · ' +
        'Đúng hạn ' + r.onTime + ', Muộn ' + r.late + ', Thiếu ' + r.missing +
        (r.seedingCount ? ', Seeding ' + r.seedingCount : '')
      );
      return [
        tag + 'ĐÁNH GIÁ HIỆU SUẤT THÁNG ' + (payload.month || ''),
        ...(lines.length ? lines : ['Chưa có dữ liệu hiệu suất.']),
      ].join('\n');
    }
    case 'checklist-summary': {
      const items = Array.isArray(payload.submissions) ? payload.submissions : [];
      const lines = items.map((item, idx) => {
        const shiftLabel = SHIFTS.find(([c]) => c === item.shift)?.[1] || item.shift || '';
        const ok = item.assessment?.completed ?? 0;
        const fail = item.assessment?.incomplete ?? 0;
        const score = ok + fail > 0 ? ' · ' + ok + '/' + (ok + fail) + ' đạt' : '';
        return (idx + 1) + '. [' + (item.templateTitle || 'Checklist') + '] ' + item.employee +
          (shiftLabel ? ' · Ca ' + shiftLabel : '') + score;
      });
      return [
        tag + 'TỔNG HỢP CHECKLIST NGÀY ' + (payload.date || 'HÔM NAY'),
        'Tổng số phiếu: ' + items.length,
        ...(lines.length ? lines : ['Chưa có phiếu checklist nào được nộp.']),
      ].join('\n');
    }
    case 'test':
      return [
        tag + 'KIỂM TRA KẾT NỐI CHATBOT ZALO',
        'Thời gian: ' + fmtTime(payload.now || Date.now()),
        'Luồng thông báo Zalo Mê Đá sẵn sàng hoạt động.',
        cfg.siteUrl ? 'Trang lịch: ' + cfg.siteUrl : null,
      ].filter(Boolean).join('\n');
    default:
      return String(payload.text || '');
  }
}

export function safeWebhookUrl(url) {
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

export async function fetchZaloUpdatesViaProxy({ webhookUrl, webhookSecret, apiEndpoint, botToken } = {}) {
  const url = safeWebhookUrl(webhookUrl);
  if (!url) throw new Error('URL Apps Script Web App trung gian không hợp lệ (cần HTTPS).');
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'getUpdates',
      secret: webhookSecret || undefined,
      apiEndpoint: apiEndpoint || DEFAULT_ZALO_API_ENDPOINT,
      botToken: normalizeBotToken(botToken) || undefined,
    }),
  });
  const rawText = typeof response.text === 'function' ? await response.text() : '';
  let data = null;
  if (rawText) {
    try { data = JSON.parse(rawText); } catch { /* non-JSON */ }
  } else if (typeof response.json === 'function') {
    try { data = await response.json(); } catch { /* ignore */ }
  }
  if (!response.ok || (data && data.ok === false)) {
    const htmlHint = !data && /<!DOCTYPE|<html/i.test(rawText)
      ? 'Apps Script trả về trang HTML — hãy kiểm tra quyền Deploy Web App phải chọn "Anyone".'
      : null;
    return {
      ok: false,
      status: data?.status || response.status,
      chats: parseZaloUpdatesPayload(data),
      webhookConflict: Boolean(data?.data?.webhookConflict),
      error: data?.error || htmlHint || ('Proxy trả về HTTP ' + response.status),
    };
  }
  if (!data) {
    return {
      ok: false,
      status: response.status,
      chats: [],
      webhookConflict: false,
      error: 'Phản hồi từ Apps Script không phải JSON hợp lệ.',
    };
  }
  return {
    ok: true,
    status: data.status || response.status,
    chats: parseZaloUpdatesPayload(data),
    source: data?.data?.source || 'getUpdates',
    webhookConflict: Boolean(data?.data?.webhookConflict),
    note: data?.data?.note || '',
    error: data?.error || null,
  };
}

export async function syncZaloConfigToProxy({ webhookUrl, webhookSecret, apiEndpoint, botToken, adminChatId, groupChatId } = {}) {
  const url = safeWebhookUrl(webhookUrl);
  if (!url) return { skipped: true };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'syncConfig',
      secret: webhookSecret || undefined,
      apiEndpoint: apiEndpoint || DEFAULT_ZALO_API_ENDPOINT,
      botToken: normalizeBotToken(botToken),
      adminChatId: String(adminChatId || '').trim(),
      groupChatId: String(groupChatId || '').trim(),
    }),
  });
  const rawText = typeof response.text === 'function' ? await response.text() : '';
  let data = null;
  if (rawText) {
    try { data = JSON.parse(rawText); } catch { /* ignore */ }
  } else if (typeof response.json === 'function') {
    try { data = await response.json(); } catch { /* ignore */ }
  }
  if (!response.ok || (data && data.ok === false)) {
    throw new Error(data?.error || ('Proxy HTTP ' + response.status));
  }
  return data || { ok: true };
}

async function parseProxyResponse(response) {
  const rawText = typeof response.text === 'function' ? await response.text() : '';
  let data = null;
  if (rawText) {
    try { data = JSON.parse(rawText); } catch { /* non-JSON */ }
  } else if (typeof response.json === 'function') {
    try { data = await response.json(); } catch { /* ignore */ }
  }
  const htmlHint = !data && /<!DOCTYPE|<html/i.test(rawText)
    ? 'Apps Script trả về HTML — kiểm tra lại quyền Web App "Anyone".'
    : null;
  return { rawText, data, htmlHint };
}

export async function flushZaloQueueViaRelay(relayUrl, { queueDocId, secret, force = false } = {}) {
  const url = safeWebhookUrl(relayUrl);
  if (!url) return { ok: false, skipped: true, error: 'Chưa cấu hình URL Apps Script Proxy (/exec).' };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'flushQueue',
      queueDocId: queueDocId || undefined,
      secret: secret || undefined,
      force: Boolean(force),
    }),
  });
  const { data, htmlHint } = await parseProxyResponse(response);
  if (!response.ok || (data && data.ok === false)) {
    return {
      ok: false,
      status: data?.status || response.status,
      delivered: Number(data?.data?.delivered || 0),
      failed: Number(data?.data?.failed || 0),
      skipped: Number(data?.data?.skipped || 0),
      error: data?.error || htmlHint || ('Proxy HTTP ' + response.status),
    };
  }
  return {
    ok: true,
    status: data?.status || response.status,
    delivered: Number(data?.data?.delivered || 0),
    failed: Number(data?.data?.failed || 0),
    skipped: Number(data?.data?.skipped || 0),
    total: Number(data?.data?.total || 0),
    error: data?.error || null,
  };
}

export async function fetchZaloWorkerStatus(relayUrl) {
  const url = safeWebhookUrl(relayUrl);
  if (!url) return { ok: false, skipped: true, error: 'Chưa cấu hình URL Apps Script Proxy (/exec).' };
  const targetUrl = url + (url.includes('?') ? '&' : '?') + '_t=' + Date.now();
  const response = await fetch(targetUrl);
  const { data, htmlHint } = await parseProxyResponse(response);
  if (!response.ok || !data || data.ok === false) {
    return {
      ok: false,
      status: data?.status || response.status,
      hasBotToken: false,
      hasChatId: false,
      capturedChats: 0,
      worker: null,
      error: data?.error || htmlHint || (!data ? 'Phản hồi từ Apps Script không phải JSON hợp lệ.' : 'Proxy HTTP ' + response.status),
    };
  }
  return {
    ok: true,
    status: data.status || response.status,
    hasBotToken: Boolean(data?.data?.hasBotToken),
    hasChatId: Boolean(data?.data?.hasChatId),
    capturedChats: Number(data?.data?.capturedChats || 0),
    worker: data?.data?.worker || null,
    error: data?.error || null,
  };
}

export async function controlZaloWorker(relayUrl, { mode = 'status', secret, force = false } = {}) {
  const url = safeWebhookUrl(relayUrl);
  if (!url) return { ok: false, skipped: true, error: 'Chưa cấu hình URL Apps Script Proxy (/exec).' };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'workerControl',
      mode,
      secret: secret || undefined,
      force: Boolean(force),
    }),
  });
  const { data, htmlHint } = await parseProxyResponse(response);
  if (!response.ok || !data || data.ok === false) {
    return {
      ok: false,
      status: data?.status || response.status,
      worker: data?.data?.worker || null,
      flushed: data?.data?.flushed || null,
      error: data?.error || htmlHint || (!data ? 'Phản hồi từ Apps Script không phải JSON hợp lệ.' : 'Proxy HTTP ' + response.status),
    };
  }
  return {
    ok: true,
    status: data.status || response.status,
    worker: data?.data?.worker || null,
    flushed: data?.data?.flushed || null,
    scheduledCycle: Boolean(data?.data?.scheduledCycle),
    error: data?.error || null,
  };
}

export async function dispatchZaloNotification(api, {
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
} = {}) {
  if (!text || !String(text).trim()) return { skipped: true, reason: 'empty' };
  const pub = normalizeZaloPublic(publicConfig);
  if (!isZaloEventActive(pub, eventType, manual)) {
    return { skipped: true, reason: 'disabled' };
  }
  const now = Date.now();
  const cleanText = String(text).trim();
  const parts = splitMessage(cleanText);
  const entry = {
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
  };
  if (owner) entry.owner = owner;

  const docId = await api.enqueueZaloMessage(entry, dedupId);

  const ops = normalizeZaloOperations(opsConfig);
  if (ops.deliveryMode === 'queue') {
    return { queued: true, docId, delivered: false, mode: 'queue' };
  }

  const webhook = safeWebhookUrl(ops.webhookUrl);
  const useWebhook = Boolean(isAdmin && webhook && (ops.apiType === 'webhook' || ops.deliveryMode === 'webhook' || ops.deliveryMode === 'direct-with-queue'));
  const directUrl = isAdmin && ops.apiType === 'zalo-bot' ? resolveZaloEndpoint(ops.apiEndpoint, ops.botToken) : null;
  const recipients = isAdmin ? resolveZaloRecipients(ops, target) : [];
  const hasDirectAdminPath = Boolean(useWebhook || (directUrl && recipients.length));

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
        return {
          queued: true,
          docId,
          delivered: false,
          mode: 'queue-fallback',
          error: String(error?.message || error || 'Lỗi gọi Relay'),
        };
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

  if (useWebhook) {
    try {
      const response = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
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
        }),
      });
      const rawText = typeof response.text === 'function' ? await response.text() : '';
      let data = null;
      if (rawText) {
        try { data = JSON.parse(rawText); } catch { /* custom endpoint or HTML error */ }
      } else if (typeof response.json === 'function') {
        try { data = await response.json(); } catch { /* ignore */ }
      }
      if (!response.ok) throw new Error('Webhook HTTP ' + response.status);
      if (!data && /<!DOCTYPE|<html/i.test(rawText)) {
        throw new Error('Apps Script trả về HTML — hãy Deploy Web App với quyền "Anyone".');
      }
      if (data && data.ok === false) throw new Error(data.error || 'Webhook trả về lỗi');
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
      const reason = String(error?.message || error || 'Lỗi gửi webhook').slice(0, 260);
      await api.updateZaloQueueItem(docId, {
        lastError: 'Proxy Apps Script chưa gửi được (' + reason + ') · giữ trong hàng đợi.',
      }).catch(() => {});
      return { queued: true, docId, delivered: false, mode: 'queue-fallback', error: reason };
    }
  }

  if (!directUrl || !recipients.length) {
    return { queued: true, docId, delivered: false, mode: 'queue' };
  }

  try {
    for (const chatId of recipients) {
      for (const partText of parts) {
        const response = await fetch(directUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: partText }),
        });
        if (!response.ok) throw new Error('Zalo API HTTP ' + response.status);
        let data = null;
        try { data = await response.json(); } catch { /* ignore */ }
        if (data && data.ok === false) throw new Error(data.description || data.message || 'Zalo Bot từ chối');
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
      } catch { /* fall through to queue fallback */ }
    }
    const reason = String(error?.message || error || 'Lỗi gọi Zalo API').slice(0, 260);
    await api.updateZaloQueueItem(docId, {
      lastError: 'Gọi trực tiếp từ trình duyệt chưa qua (' + reason + ') · đã giữ trong hàng đợi để Apps Script gửi tự động.',
    }).catch(() => {});
    return { queued: true, docId, delivered: false, mode: 'queue-fallback', error: reason };
  }
}
