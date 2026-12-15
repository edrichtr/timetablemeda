const { createFirestore, timestamp, encodeFields, decodeFields } = require('./firestore-rest.cjs');
const { maintainRegistrationWindow, pollRegistrations } = require('./spark-operations.cjs');
const { activateChecklist, recordSubmission } = require('../functions/checklist');
const { checklistResponderUrl } = require('../js/checklist-form-url.js');
const { syncCurrentPublications, reviewRegistrationDeadline, reviewMissingChecklists } = require('../functions/workforce');
const { messageRef, buildZaloEventMessage, splitMessage, deliverMessage, deliverPending } = require('../functions/zalo');
const { DAU_CA_HEADERS, CUOI_CA_HEADERS, PERFORMANCE_HEADERS, submissionToDauCaRow, submissionToCuoiCaRow, performanceToSheetRow, parseSheetId } = require('../js/sheets-export.js');
const { LEADER_EVAL_HEADERS, leaderEvalToSheetRow } = require('../js/leader-evaluation.js');
const { monthRange, performanceSummaryRows, dailyPerformanceRows } = require('../js/workforce-report.js');

const PROJECT = 'lichlammeda';
const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const MINUTE = 60000;
const WORKER_INTERVAL_MIN = 5;
const MIN_CYCLE_GAP_MS = 45 * 1000;
const WORKER_KEYS = {
  interval: 'MEDA_WORKER_INTERVAL_MIN',
  lastRunAt: 'MEDA_WORKER_LAST_RUN_AT',
  lastOkAt: 'MEDA_WORKER_LAST_OK_AT',
  lastError: 'MEDA_WORKER_LAST_ERROR',
  runCount: 'MEDA_WORKER_RUN_COUNT',
  lastDelivered: 'MEDA_WORKER_LAST_DELIVERED',
};
const SHEET_KEYS = {
  sheetId: 'MEDA_SHEET_ID',
  autoSync: 'MEDA_SHEET_AUTO_SYNC',
  cursor: 'MEDA_SHEET_CURSOR',
  cursorSheetId: 'MEDA_SHEET_CURSOR_ID',
  lastSyncAt: 'MEDA_SHEET_LAST_SYNC_AT',
  lastSyncCount: 'MEDA_SHEET_LAST_SYNC_COUNT',
  lastError: 'MEDA_SHEET_LAST_ERROR',
  title: 'MEDA_SHEET_TITLE',
};
const SHEET_TAB_NAMES = ['Checklist_DauCa', 'Checklist_CuoiCa_KiemKe', 'DanhGia_HieuSuat', 'DanhGia_Leader'];
const FIELDS = {
  employee: ['EMPLOYEE_ITEM_ID', ['Mã nhân viên', 'Tên nhân viên', 'Họ tên nhân viên', 'Họ và tên nhân viên',
    'Họ và tên', 'Họ tên', 'Nhân viên thực hiện', 'Người thực hiện', 'Người kiểm kê']],
  date: ['DATE_ITEM_ID', ['Ngày làm', 'Ngày làm việc', 'Ngày kiểm kê', 'Ngày thực hiện', 'Ngày trực', 'Ngày']],
  shift: ['SHIFT_ITEM_ID', ['Ca làm', 'Ca làm việc', 'Ca trực', 'Ca kiểm kê', 'Ca thực hiện', 'Ca']],
};
const CHECKBOX_IDS = 'MEDA_REQUIRED_CHECKBOX_IDS';
const settings = () => PropertiesService.getScriptProperties();

function formId(props) {
  const value = props.getProperty('MEDA_FORM_ID')?.trim();
  if (!/^[A-Za-z0-9_-]{5,256}$/.test(value || '')) throw new Error('Đặt MEDA_FORM_ID theo link chỉnh sửa của Google Form.');
  return value;
}

const form = props => FormApp.openById(formId(props));

function firestore() {
  const token = ScriptApp.getOAuthToken();
  return createFirestore({
    projectId: PROJECT,
    newId: () => Utilities.getUuid(),
    wait: milliseconds => Utilities.sleep(milliseconds),
    request(path, data) {
      let result;
      try {
        result = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/' + path, {
          method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token },
          payload: JSON.stringify(data), followRedirects: false, muteHttpExceptions: true,
        });
      } catch {
        throw new Error('Không kết nối được Firestore.');
      }
      const status = result.getResponseCode();
      const body = JSON.parse(result.getContentText() || '{}');
      if (status >= 200 && status < 300) return body;
      const error = new Error('Firestore trả về HTTP ' + status + ' (' + (body.error?.status || 'ERROR') + ').');
      error.code = body.error?.status;
      throw error;
    },
  });
}

const DEFAULT_ZALO_BASE_URL = 'https://bot-api.zaloplatforms.com/bot{TOKEN}';
const WEBHOOK_CHATS_KEY = 'MEDA_WEBHOOK_CHATS';
const INVALID_CHAT_IDS = new Set([
  'admin', 'administrator', 'root', 'user', 'username',
  'manager', 'quanly', 'test', 'null', 'undefined', 'none',
]);

function normalizeBotToken(token) {
  const trimmed = String(token || '').trim();
  if (!trimmed) return '';
  return /^bot\d+:/i.test(trimmed) ? trimmed.slice(3) : trimmed;
}

function validateChatId(raw, { required = true, label = 'Mã ID chat Zalo' } = {}) {
  const val = String(raw == null ? '' : raw).trim();
  if (!val) {
    return required
      ? { valid: false, value: '', error: 'Thiếu ' + label + ' (Chat ID).' }
      : { valid: true, value: '', error: '' };
  }
  if (INVALID_CHAT_IDS.has(val.toLowerCase())) {
    return {
      valid: false,
      value: val,
      error: label + ' "' + val + '" không hợp lệ (có thể bị trình duyệt tự điền). Hãy nhập Mã ID thật từ Bot.',
    };
  }
  if (/\s|@/.test(val) || !/^[A-Za-z0-9._:-]{3,128}$/.test(val)) {
    return {
      valid: false,
      value: val,
      error: label + ' không đúng định dạng (cần 3-128 ký tự liền mạch, không chứa khoảng trắng hoặc @).',
    };
  }
  return { valid: true, value: val, error: null };
}

function splitOriginUrl(rawUrl) {
  const match = String(rawUrl || '').trim().match(/^(https?:\/\/[^/?#]+)([^?#]*)([?#].*)?$/i);
  if (!match) return null;
  const origin = match[1];
  const lowerOrigin = origin.toLowerCase();
  const isHttps = lowerOrigin.startsWith('https://');
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (!isHttps && !isLocal) return null;
  const rawPath = match[2] || '';
  const cleanPath = rawPath
    .replace(/\/{2,}/g, '/')
    .replace(/\/botbot(\d+:)/gi, '/bot$1')
    .replace(/\/+$/, '');
  return { origin, path: cleanPath };
}

function resolveZaloBaseUrl(apiEndpoint, botToken) {
  let raw = String(apiEndpoint || DEFAULT_ZALO_BASE_URL).trim() || DEFAULT_ZALO_BASE_URL;
  const cleanToken = normalizeBotToken(botToken);
  const encodedToken = cleanToken ? encodeURIComponent(cleanToken).replace(/%3A/gi, ':') : '';
  if (raw.includes('{TOKEN}')) {
    if (!encodedToken) return null;
    raw = raw.replace(/\{TOKEN\}/g, encodedToken);
  }
  const parts = splitOriginUrl(raw);
  if (!parts) return null;
  let cleanPath = parts.path
    .replace(/\/(?:sendMessage|getUpdates|getMe|setWebhook|deleteWebhook)$/i, '')
    .replace(/\/+$/, '');
  if (/\/bot$/i.test(cleanPath)) {
    if (!encodedToken) return null;
    cleanPath = cleanPath + encodedToken;
  }
  if (!cleanPath || cleanPath.includes('{TOKEN}') || /\/bot$/i.test(cleanPath)) return null;
  return parts.origin + cleanPath;
}

function resolveZaloActionUrl(apiEndpoint, botToken, action = 'sendMessage') {
  const raw = String(apiEndpoint || DEFAULT_ZALO_BASE_URL).trim() || DEFAULT_ZALO_BASE_URL;
  const parts = splitOriginUrl(raw);
  const looksLikeBotUrl = raw.includes('{TOKEN}') ||
    /zaloplatforms\.com/i.test(parts?.origin || '') ||
    /\/bot(?:[^/]|$)/i.test(parts?.path || '');
  if (!looksLikeBotUrl) {
    if (!parts || action !== 'sendMessage') return null;
    return parts.origin + parts.path;
  }
  const base = resolveZaloBaseUrl(raw, botToken);
  return base ? base + '/' + action : null;
}

function resolveEndpoint(apiEndpoint, botToken) {
  return resolveZaloActionUrl(apiEndpoint, botToken, 'sendMessage');
}

function safeJsonParse(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

function sendZaloTextDetailed(endpointUrl, chatId, text) {
  let result;
  try {
    result = UrlFetchApp.fetch(endpointUrl, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ chat_id: chatId, text }),
      followRedirects: false,
      muteHttpExceptions: true,
    });
  } catch (err) {
    // The URL contains the Bot Token; never include it in errors.
    return { ok: false, status: 502, data: null, error: 'Không kết nối được máy chủ Zalo Bot API.' };
  }
  const status = result.getResponseCode();
  const body = safeJsonParse(result.getContentText() || '');
  if (status >= 200 && status < 300 && body?.ok !== false) {
    return { ok: true, status, data: body, error: null };
  }
  const apiDetail = body?.description || body?.message || '';
  let error = 'Zalo từ chối tin nhắn (HTTP ' + status + ')' + (apiDetail ? ': ' + apiDetail : '.');
  if (status === 401 || status === 403 || status === 404) {
    error = 'Sai API Token Chatbot Zalo hoặc URL Bot API không tồn tại (HTTP ' + status + ').';
  } else if (status === 400 && apiDetail) {
    error = 'Zalo báo lỗi (400): ' + apiDetail + '. Hãy kiểm tra lại Mã ID chat hoặc nhắn 1 tin cho Bot trước.';
  }
  return { ok: false, status, data: body, error };
}

function sendZaloText(endpointUrl, chatId, text) {
  const res = sendZaloTextDetailed(endpointUrl, chatId, text);
  if (!res.ok) throw new Error(res.error);
  return res;
}

function zaloSender(props, opsConfig = null) {
  const token = normalizeBotToken(opsConfig?.botToken) || normalizeBotToken(props.getProperty('ZALO_BOT_TOKEN'));
  const apiEndpoint = String(opsConfig?.apiEndpoint || '').trim() || props.getProperty('ZALO_API_ENDPOINT')?.trim();
  const endpointUrl = resolveEndpoint(apiEndpoint, token);
  const adminCheck = validateChatId(
    String(opsConfig?.adminChatId || '').trim() || props.getProperty('ZALO_ADMIN_CHAT_ID'),
    { required: false },
  );
  const groupCheck = validateChatId(
    String(opsConfig?.groupChatId || '').trim() || props.getProperty('ZALO_GROUP_CHAT_ID'),
    { required: false },
  );
  const adminChatId = adminCheck.valid ? adminCheck.value : '';
  const groupChatId = groupCheck.valid ? groupCheck.value : '';
  if (!endpointUrl || (!adminChatId && !groupChatId)) return null;
  return (text, entry) => {
    const target = entry?.target || 'admin';
    const recipients = [];
    if (target === 'group') {
      if (groupChatId) recipients.push(groupChatId);
      else if (adminChatId) recipients.push(adminChatId);
    } else if (target === 'both') {
      if (adminChatId) recipients.push(adminChatId);
      if (groupChatId && groupChatId !== adminChatId) recipients.push(groupChatId);
    } else {
      if (adminChatId) recipients.push(adminChatId);
      else if (groupChatId) recipients.push(groupChatId);
    }
    for (const chatId of recipients) sendZaloText(endpointUrl, chatId, text);
  };
}

const titleKey = text => text.trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ').replace(/\s*[:*]+$/, '');

function fieldIds(googleForm, props, switching) {
  const items = googleForm.getItems();
  const found = {};
  for (const [key, [property, aliases]] of Object.entries(FIELDS)) {
    const explicit = !switching && props.getProperty(property)?.trim();
    const matching = items.filter(item => explicit ? explicit === String(item.getId()) :
      aliases.some(label => titleKey(label) === titleKey(item.getTitle())));
    if (explicit && matching.length !== 1) throw new Error('Đặt ' + property + ' theo ID trong nhật ký medaListQuestions.');
    if (matching.length === 1) found[key] = matching[0].getId();
  }
  if (new Set(Object.values(found)).size !== Object.keys(found).length) {
    throw new Error('Nhân viên, ngày và ca cần các câu hỏi riêng.');
  }
  return found;
}

function listQuestions(targetFormId) {
  const googleForm = targetFormId ? FormApp.openById(targetFormId) : form(settings());
  console.log(googleForm.getTitle() + '\n' + googleForm.getPublishedUrl());
  for (const item of googleForm.getItems()) console.log(item.getId() + ' ' + item.getTitle() + ' (' + item.getType() + ')');
}

function answerText(value) {
  if (value instanceof Date) return Utilities.formatDate(value, TIME_ZONE, 'yyyy-MM-dd HH:mm:ss');
  if (Array.isArray(value)) return JSON.stringify(value);
  return value == null ? '' : String(value);
}

function checklistDate(value, order) {
  if (value instanceof Date) return Utilities.formatDate(value, TIME_ZONE, 'yyyy-MM-dd');
  const text = answerText(value).trim();
  const iso = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (iso) return [iso[1], iso[2].padStart(2, '0'), iso[3].padStart(2, '0')].join('-');
  const local = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!local) return text;
  const [day, month] = order === 'MDY' ? [local[2], local[1]] : [local[1], local[2]];
  return [local[3], month.padStart(2, '0'), day.padStart(2, '0')].join('-');
}

function formAnswer(item, value, checkedTasks) {
  const label = item.getTitle();
  const type = String(item.getType());
  if (type === 'GRID' || type === 'CHECKBOX_GRID') {
    const grid = type === 'GRID' ? item.asGridItem() : item.asCheckboxGridItem();
    return { label, type, value: '', rows: grid.getRows().map((row, index) => ({
      label: row, value: Array.isArray(value?.[index]) ? value[index].join('\n') : answerText(value?.[index]),
    })) };
  }
  if (type === 'FILE_UPLOAD' && Array.isArray(value)) {
    return { label, type, value: value.map(id => 'https://drive.google.com/open?id=' + encodeURIComponent(id)).join('\n') };
  }
  const answer = { label, type, value: Array.isArray(value) ? value.map(answerText).join('\n') : answerText(value) };
  if (type === 'CHECKBOX' && checkedTasks.has(String(item.getId())) && Array.isArray(value)) {
    answer.selected = value.map(answerText);
    answer.requiredChoices = item.asCheckboxItem().getChoices().map(choice => choice.getValue());
  }
  return answer;
}

async function saveResponse(db, response, props, fields, now) {
  const values = {};
  const fieldsForScore = new Set((props.getProperty(CHECKBOX_IDS) || '').split(/[\s,]+/));
  const answers = response.getItemResponses().map(answer => {
    const item = answer.getItem();
    const value = answer.getResponse();
    values[item.getId()] = value;
    return formAnswer(item, value, fieldsForScore);
  });
  const email = response.getRespondentEmail();
  if (email) answers.unshift({ label: 'Email Google Form', value: email });
  const data = {
    formId: formId(props), responseId: response.getId(), submittedAt: response.getTimestamp().getTime(), answers,
    employee: answerText(values[fields.employee]).slice(0, 512),
    date: checklistDate(values[fields.date], props.getProperty('CHECKLIST_DATE_ORDER')).slice(0, 512),
    shift: answerText(values[fields.shift]).slice(0, 512),
  };
  if (Utilities.newBlob(JSON.stringify(data)).getBytes().length > 384 * 1024) {
    throw new Error('Phản hồi quá lớn để chuyển. Câu trả lời vẫn có trong Google Form.');
  }
  const status = await recordSubmission(db, data, now);
  if (status === 'wrong-form') throw new Error('Chưa kích hoạt đúng Form Mê Đá.');
  return status;
}

async function install({ targetFormId, replacesFormId } = {}) {
  const props = settings();
  const previous = props.getProperty('MEDA_FORM_ID');
  const id = targetFormId || formId(props);
  const switching = !!previous && previous !== id;
  if (switching && previous !== replacesFormId) throw new Error('Script đang được cấu hình cho một Google Form khác.');
  const googleForm = FormApp.openById(id);
  if ((googleForm.supportsAdvancedResponderPermissions() && !googleForm.isPublished()) || !googleForm.isAcceptingResponses()) {
    throw new Error('Hãy xuất bản Google Form cho nhân viên và cho phép nhận câu trả lời, sau đó chạy lại medaInstall.');
  }
  const publishedUrl = checklistResponderUrl(googleForm.getPublishedUrl());
  if (!publishedUrl) throw new Error('Chưa lấy được link trả lời Google Form.');
  const fields = fieldIds(googleForm, props, switching);
  const matchingEnabled = Object.keys(fields).length === Object.keys(FIELDS).length;
  const db = firestore();
  const now = Date.now();
  await maintainRegistrationWindow(db, now);
  await reviewRegistrationDeadline(db, now);
  const activatedAt = await activateChecklist(db, id, now, { replacesFormId, publishedUrl, matchingEnabled });
  if (activatedAt === null) throw new Error('Dự án đang được nối với một Google Form khác.');
  if (switching) {
    for (const [property] of Object.values(FIELDS)) props.deleteProperty(property);
    props.deleteProperty(CHECKBOX_IDS);
    props.deleteProperty('CHECKLIST_DATE_ORDER');
  }
  props.setProperties({ MEDA_FORM_ID: id, MEDA_FIELD_IDS: JSON.stringify(fields), MEDA_FORM_ACTIVATED_AT: String(activatedAt) });
  if (previous !== id || !props.getProperty('MEDA_CHECKLIST_CURSOR')) {
    props.setProperty('MEDA_CHECKLIST_CURSOR', String(activatedAt));
  }
  if (!props.getProperty('MEDA_ACTIVATED_AT')) props.setProperty('MEDA_ACTIVATED_AT', String(activatedAt));
  if (!props.getProperty('MEDA_REGISTRATION_CURSOR')) props.setProperty('MEDA_REGISTRATION_CURSOR', String(activatedAt));

  const triggers = ScriptApp.getProjectTriggers();
  const submitTriggers = triggers.filter(trigger => trigger.getHandlerFunction() === 'medaOnChecklistSubmit');
  if (!submitTriggers.some(trigger => trigger.getTriggerSourceId() === id)) {
    ScriptApp.newTrigger('medaOnChecklistSubmit').forForm(googleForm).onFormSubmit().create();
  }
  for (const trigger of submitTriggers) {
    if (trigger.getTriggerSourceId() !== id) ScriptApp.deleteTrigger(trigger);
  }
  ensureScheduledTrigger(props, { scheduleImmediate: false });
  console.log('Đã bật Apps Script cho ' + googleForm.getTitle() + '. URL dành cho nhân viên ' + publishedUrl);
  if (!matchingEnabled) {
    const missing = Object.keys(FIELDS).filter(key => fields[key] == null).map(key => FIELDS[key][0]);
    console.log('Đang đồng bộ phản hồi. Để ghép với lịch và theo dõi hạn ca, chạy medaListQuestions và đặt ' + missing.join(', ') + '.');
  }
  if (!zaloSender(props)) console.log('Tin nhắn được giữ trong hàng đợi đến khi cấu hình ZALO_BOT_TOKEN và ZALO_ADMIN_CHAT_ID.');
}

async function onSubmit(event) {
  const props = settings();
  const id = formId(props);
  if (event.source.getId() !== id) return;
  const db = firestore();
  const status = await saveResponse(db, event.response, props, JSON.parse(props.getProperty('MEDA_FIELD_IDS') || '{}'), Date.now());
  const send = zaloSender(props);
  if (status === 'accepted' && send) {
    await deliverMessage(db, messageRef(db, 'checklist', id, event.response.getId()), send);
  }
}

async function recoverChecklists(db, props, activatedAt, now) {
  const cursor = Number(props.getProperty('MEDA_CHECKLIST_CURSOR'));
  const since = Math.max(activatedAt - 1, cursor - MINUTE);
  const fields = JSON.parse(props.getProperty('MEDA_FIELD_IDS'));
  for (const response of form(props).getResponses(new Date(since))) {
    if (response.getTimestamp().getTime() <= now) await saveResponse(db, response, props, fields, now);
  }
  props.setProperty('MEDA_CHECKLIST_CURSOR', String(now));
}

async function ensureWebChecklistTracking(db, now) {
  const ref = db.doc('meda_operations/checklist');
  const existing = await ref.get();
  if (existing.exists) return;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) return;
    tx.create(ref, {
      activatedAt: now,
      matchingEnabled: true,
      matchingSince: now,
      source: 'web-worker',
    });
  });
}

function getWorkerStatus(props) {
  let triggerCount = 0;
  let triggerError = '';
  try {
    triggerCount = ScriptApp.getProjectTriggers()
      .filter(trigger => trigger.getHandlerFunction() === 'medaScheduledWork').length;
  } catch (err) {
    triggerError = String(err?.message || err || '');
  }
  const storedInterval = Number(props.getProperty(WORKER_KEYS.interval)) || WORKER_INTERVAL_MIN;
  const lastRunAt = Number(props.getProperty(WORKER_KEYS.lastRunAt)) || null;
  const lastOkAt = Number(props.getProperty(WORKER_KEYS.lastOkAt)) || null;
  const lastError = props.getProperty(WORKER_KEYS.lastError) || triggerError || '';
  const runCount = Number(props.getProperty(WORKER_KEYS.runCount)) || 0;
  const rawDelivered = props.getProperty(WORKER_KEYS.lastDelivered);
  const lastDelivered = rawDelivered != null && rawDelivered !== '' ? Number(rawDelivered) : 0;
  return {
    enabled: triggerCount > 0,
    intervalMinutes: triggerCount > 0 ? storedInterval : WORKER_INTERVAL_MIN,
    triggerCount,
    lastRunAt,
    lastOkAt,
    lastError,
    runCount,
    lastDelivered,
  };
}

function scheduleImmediateCycle(triggers = ScriptApp.getProjectTriggers()) {
  for (const trigger of triggers) {
    if (trigger.getHandlerFunction() === 'medaRunCycleOnce') ScriptApp.deleteTrigger(trigger);
  }
  ScriptApp.newTrigger('medaRunCycleOnce').timeBased().after(1000).create();
}

function ensureScheduledTrigger(props, { scheduleImmediate = false } = {}) {
  const now = Date.now();
  if (!props.getProperty('MEDA_ACTIVATED_AT')) props.setProperty('MEDA_ACTIVATED_AT', String(now));
  if (!props.getProperty('MEDA_REGISTRATION_CURSOR')) props.setProperty('MEDA_REGISTRATION_CURSOR', String(now));

  const triggers = ScriptApp.getProjectTriggers();
  const existingWork = triggers.filter(trigger => trigger.getHandlerFunction() === 'medaScheduledWork');
  const storedInterval = Number(props.getProperty(WORKER_KEYS.interval));
  if (existingWork.length !== 1 || storedInterval !== WORKER_INTERVAL_MIN) {
    for (const trigger of existingWork) ScriptApp.deleteTrigger(trigger);
    ScriptApp.newTrigger('medaScheduledWork').timeBased().everyMinutes(WORKER_INTERVAL_MIN).create();
    props.setProperty(WORKER_KEYS.interval, String(WORKER_INTERVAL_MIN));
  }

  if (scheduleImmediate) scheduleImmediateCycle(triggers);
}

function disableScheduledTrigger() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    const fn = trigger.getHandlerFunction();
    if (fn === 'medaScheduledWork' || fn === 'medaRunCycleOnce') {
      ScriptApp.deleteTrigger(trigger);
    }
  }
}

async function runCycleOnce() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'medaRunCycleOnce') ScriptApp.deleteTrigger(trigger);
  }
  return scheduledWork(null);
}

async function scheduledWork(event) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  const props = settings();
  try {
    const now = Date.now();
    props.setProperty(WORKER_KEYS.lastRunAt, String(now));
    const db = firestore();

    let deliveredTotal = 0;
    const countDelivered = deliveries => {
      let count = 0;
      for (const result of deliveries || []) {
        if (result.status === 'fulfilled' && result.value === true) count++;
        else if (result.status === 'rejected') console.warn(result.reason?.message || result.reason);
      }
      return count;
    };

    // Always flush any ready Zalo queue messages first.
    const send = zaloSender(props);
    if (send) {
      try {
        deliveredTotal += countDelivered(await deliverPending(db, send, now));
      } catch (err) {
        console.warn('Zalo queue worker:', err?.message || err);
      }
    }

    const lastCycleAt = Number(props.getProperty('MEDA_LAST_CYCLE_AT')) || 0;
    if (event && now - lastCycleAt < MIN_CYCLE_GAP_MS) {
      props.setProperties({
        [WORKER_KEYS.lastOkAt]: String(Date.now()),
        [WORKER_KEYS.lastError]: '',
        [WORKER_KEYS.runCount]: String((Number(props.getProperty(WORKER_KEYS.runCount)) || 0) + 1),
        [WORKER_KEYS.lastDelivered]: String(deliveredTotal),
      });
      return;
    }

    let activatedAt = Number(props.getProperty('MEDA_ACTIVATED_AT'));
    if (!activatedAt) {
      activatedAt = now;
      props.setProperty('MEDA_ACTIVATED_AT', String(activatedAt));
    }
    const previousReview = props.getProperty('MEDA_REGISTRATION_REVIEW');
    const cycle = await maintainRegistrationWindow(db, now, previousReview);
    if (cycle.reviewed && cycle.reviewed !== previousReview) props.setProperty('MEDA_REGISTRATION_REVIEW', cycle.reviewed);
    if (cycle.config?.autoSchedule) {
      props.setProperty('MEDA_AUTO_SCHEDULE', JSON.stringify(cycle.config.autoSchedule));
    }

    await ensureWebChecklistTracking(db, now);

    const hasFormId = /^[A-Za-z0-9_-]{5,256}$/.test(props.getProperty('MEDA_FORM_ID')?.trim() || '');
    const refreshStaff = now - Number(props.getProperty('MEDA_STAFF_REFRESH')) >= 60 * MINUTE;
    const regCursor = Number(props.getProperty('MEDA_REGISTRATION_CURSOR')) || activatedAt;
    const reviews = await Promise.allSettled([
      syncCurrentPublications(db, now, refreshStaff, cycle.config).then(() => {
        if (refreshStaff) props.setProperty('MEDA_STAFF_REFRESH', String(now));
      }),
      pollRegistrations(db, activatedAt, regCursor, now)
        .then(() => props.setProperty('MEDA_REGISTRATION_CURSOR', String(now))),
      hasFormId
        ? recoverChecklists(db, props, Number(props.getProperty('MEDA_FORM_ACTIVATED_AT')) || activatedAt, now)
        : Promise.resolve(),
    ]);
    if (reviews[2].status === 'fulfilled') await reviewMissingChecklists(db, now);
    if (send) {
      try {
        deliveredTotal += countDelivered(await deliverPending(db, send, Date.now()));
      } catch (err) {
        console.warn('Zalo queue worker:', err?.message || err);
      }
    }
    try { await syncChecklistsToSheet(db, props, now); } catch (err) { console.warn('Sheet sync:', err.message); }
    for (const result of reviews) if (result.status === 'rejected') throw result.reason;

    props.setProperties({
      MEDA_LAST_CYCLE_AT: String(now),
      [WORKER_KEYS.lastOkAt]: String(Date.now()),
      [WORKER_KEYS.lastError]: '',
      [WORKER_KEYS.runCount]: String((Number(props.getProperty(WORKER_KEYS.runCount)) || 0) + 1),
      [WORKER_KEYS.lastDelivered]: String(deliveredTotal),
    });
  } catch (err) {
    props.setProperty(WORKER_KEYS.lastError, String(err?.message || err || 'Lỗi worker nền').slice(0, 300));
    throw err;
  } finally {
    lock.releaseLock();
  }
}

async function enableZaloWorker() {
  const props = settings();
  ensureScheduledTrigger(props, { scheduleImmediate: false });
  await scheduledWork(null);
  console.log('Đã bật worker nền 5 phút (24/7) cho Zalo & mở/đóng đơn tự động.');
}

function fitSheetRow(row, width) {
  const out = Array.isArray(row) ? row.slice(0, width) : [];
  while (out.length < width) out.push('');
  return out.map(v => (v === undefined || v === null ? '' : v));
}

function ensureSheet(spreadsheet, name, headers) {
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
  return sheet;
}

function ensureAllMedaSheets(spreadsheet, {
  dauCaHeaders = DAU_CA_HEADERS,
  cuoiCaHeaders = CUOI_CA_HEADERS,
  performanceHeaders = PERFORMANCE_HEADERS,
  leaderHeaders = LEADER_EVAL_HEADERS,
} = {}) {
  return {
    dauCaSheet: ensureSheet(spreadsheet, 'Checklist_DauCa', dauCaHeaders),
    cuoiCaSheet: ensureSheet(spreadsheet, 'Checklist_CuoiCa_KiemKe', cuoiCaHeaders),
    perfSheet: ensureSheet(spreadsheet, 'DanhGia_HieuSuat', performanceHeaders),
    leaderSheet: ensureSheet(spreadsheet, 'DanhGia_Leader', leaderHeaders),
  };
}

function replaceSheetBodyRows(sheet, headers, rows) {
  const width = headers.length;
  const lastRow = sheet.getLastRow();
  const fitted = (Array.isArray(rows) ? rows : []).map(r => fitSheetRow(r, width));
  if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, width).clearContent();
  if (fitted.length) sheet.getRange(2, 1, fitted.length, width).setValues(fitted);
  return fitted.length;
}

function fetchLeaderEvalSheetRowsSync() {
  const docs = fsRunQuerySync({
    from: [{ collectionId: 'meda_leader_evaluations' }],
    limit: 400,
  });
  docs.sort((a, b) => {
    const da = String(a.data?.date || '');
    const db = String(b.data?.date || '');
    if (da !== db) return da.localeCompare(db);
    return (Number(a.data?.createdAt) || 0) - (Number(b.data?.createdAt) || 0);
  });
  return docs.map(d => leaderEvalToSheetRow({ ...d.data, id: d.id }));
}

function appendUniqueRows(sheet, headers, rows) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  const lastRow = sheet.getLastRow();
  const existing = new Set();
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (const [id] of ids) if (id != null && String(id) !== '') existing.add(String(id));
  }
  const seenBatch = new Set();
  const toInsert = [];
  for (const row of rows) {
    const fitted = fitSheetRow(row, headers.length);
    const key = String(fitted[0] || '');
    if (!key || existing.has(key) || seenBatch.has(key)) continue;
    seenBatch.add(key);
    toInsert.push(fitted);
  }
  if (!toInsert.length) return 0;
  sheet.getRange(lastRow + 1, 1, toInsert.length, headers.length).setValues(toInsert);
  return toInsert.length;
}

function cellToMonthKey(val) {
  if (val instanceof Date && Number.isFinite(val.getTime())) {
    try {
      return new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE }).format(val).slice(0, 7);
    } catch {
      return new Date(val.getTime() + 7 * 3600000).toISOString().slice(0, 7);
    }
  }
  const m = String(val ?? '').trim().match(/^(\d{4}-\d{2})/);
  return m ? m[1] : '';
}

function cellToDateOrPeriod(val) {
  if (val instanceof Date && Number.isFinite(val.getTime())) {
    try {
      return new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE }).format(val).slice(0, 10);
    } catch {
      return new Date(val.getTime() + 7 * 3600000).toISOString().slice(0, 10);
    }
  }
  return String(val ?? '');
}

function upsertPerformanceRows(sheet, perfHeaders, month, perfRows) {
  if (!Array.isArray(perfRows) || !perfRows.length) return 0;
  const width = perfHeaders.length;
  const lastRow = sheet.getLastRow();
  const lastCol = typeof sheet.getLastColumn === 'function' ? Math.max(sheet.getLastColumn(), width) : width;

  let hadOldLayout = false;
  if (lastRow >= 1) {
    const headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0] || [];
    const headerMismatch = perfHeaders.some((h, idx) => String(headerRow[idx] || '') !== String(h || ''));
    if (headerMismatch) {
      hadOldLayout = String(headerRow[1] || '') !== String(perfHeaders[1] || '');
      const hdrRange = sheet.getRange(1, 1, 1, width);
      hdrRange.setValues([perfHeaders]);
      if (typeof hdrRange.setFontWeight === 'function') hdrRange.setFontWeight('bold');
      if (typeof sheet.setFrozenRows === 'function') sheet.setFrozenRows(1);
    }
  }

  const existing = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, lastCol).getValues() : [];
  const monthKey = cellToMonthKey(month);
  const otherMonths = [];
  if (monthKey) {
    for (const rawRow of existing) {
      const rowMonth = cellToMonthKey(rawRow[0]);
      if (!rowMonth || rowMonth === monthKey) continue;
      const periodCell = cellToDateOrPeriod(rawRow[1]);
      const isNewFormat = !hadOldLayout && (periodCell.startsWith('TỔNG THÁNG') || /^\d{4}-\d{2}-\d{2}$/.test(periodCell));
      const upgraded = isNewFormat
        ? [rowMonth, periodCell, ...rawRow.slice(2)]
        : [rowMonth, 'TỔNG THÁNG ' + rowMonth, ...rawRow.slice(1)];
      otherMonths.push(fitSheetRow(upgraded, width));
    }
  }

  const fittedIncoming = perfRows.map(r => {
    const fitted = fitSheetRow(r, width);
    fitted[0] = cellToMonthKey(fitted[0]) || String(fitted[0] || '');
    fitted[1] = cellToDateOrPeriod(fitted[1]);
    return fitted;
  });

  const deduped = [];
  const seen = new Set();
  for (const row of [...otherMonths, ...fittedIncoming]) {
    const k = `${row[0]}|${row[1]}|${row[2]}`;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(row);
  }

  if (lastRow > 1) {
    const oldBody = sheet.getRange(2, 1, lastRow - 1, lastCol);
    oldBody.clearContent();
    if (typeof oldBody.setBackground === 'function') oldBody.setBackground(null);
    if (typeof oldBody.setFontWeight === 'function') oldBody.setFontWeight('normal');
  }

  if (deduped.length) {
    const textCols = sheet.getRange(2, 1, deduped.length, 2);
    if (typeof textCols.setNumberFormat === 'function') textCols.setNumberFormat('@');
    const bodyRange = sheet.getRange(2, 1, deduped.length, width);
    bodyRange.setValues(deduped);
    if (typeof bodyRange.setFontWeights === 'function') {
      bodyRange.setFontWeights(
        deduped.map(r => Array(width).fill(String(r[1]).startsWith('TỔNG THÁNG') ? 'bold' : 'normal')),
      );
    }
    if (typeof bodyRange.setBackgrounds === 'function') {
      bodyRange.setBackgrounds(
        deduped.map(r => Array(width).fill(String(r[1]).startsWith('TỔNG THÁNG') ? '#eef6f0' : '#ffffff')),
      );
    }
  }
  return fittedIncoming.length;
}

function getAppsScriptAccountEmail() {
  try {
    return typeof Session !== 'undefined' && Session?.getEffectiveUser ? (Session.getEffectiveUser().getEmail() || '') : '';
  } catch {
    return '';
  }
}

function openSpreadsheetOrError(sheetId) {
  try {
    return SpreadsheetApp.openById(sheetId);
  } catch (err) {
    const email = getAppsScriptAccountEmail();
    const rawMsg = String(err?.message || err || '');
    const hint = email
      ? ' Hãy mở Google Sheet -> Chia sẻ (Share) quyền Người chỉnh sửa (Editor) cho "' + email + '".'
      : ' Hãy kiểm tra lại ID Google Sheet và chia sẻ quyền Người chỉnh sửa (Editor) cho tài khoản Google đã deploy Apps Script.';
    throw new Error('Không mở được Google Sheet (' + sheetId + ').' + hint + (rawMsg ? ' [' + rawMsg + ']' : ''));
  }
}

function getSheetStatus(props) {
  return {
    configured: Boolean(parseSheetId(props.getProperty(SHEET_KEYS.sheetId) || '')),
    autoSync: props.getProperty(SHEET_KEYS.autoSync) !== 'false',
    sheetTitle: props.getProperty(SHEET_KEYS.title) || '',
    lastSyncedAt: Number(props.getProperty(SHEET_KEYS.lastSyncAt)) || null,
    lastSyncedCount: Number(props.getProperty(SHEET_KEYS.lastSyncCount)) || 0,
    lastError: props.getProperty(SHEET_KEYS.lastError) || '',
  };
}

function uploadDataUrlPhotosToDrive(sub) {
  if (!Array.isArray(sub.photos) || !sub.photos.some(p => typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/'))) {
    return sub;
  }
  try {
    const folders = DriveApp.getFoldersByName('MeDa_Checklist_Photos');
    const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder('MeDa_Checklist_Photos');
    const updatedPhotos = sub.photos.map((p, idx) => {
      if (typeof p.dataUrl !== 'string' || !p.dataUrl.startsWith('data:image/')) return p;
      const match = p.dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!match) return p;
      const bytes = Utilities.base64Decode(match[2]);
      const ext = match[1].includes('png') ? 'png' : 'jpg';
      const filename = [sub.date || 'photo', sub.shift || '', sub.employee || 'nv', (idx + 1) + '.' + ext].join('_');
      const file = folder.createFile(Utilities.newBlob(bytes, match[1], filename));
      return { ...p, dataUrl: 'https://drive.google.com/open?id=' + file.getId() };
    });
    return { ...sub, photos: updatedPhotos };
  } catch {
    return sub;
  }
}

async function syncChecklistsToSheet(db, props, now = Date.now()) {
  const res = runSheetAutoSyncSync(props, { now, forceManual: false, syncPerformance: true });
  if (!res.ok && res.error) throw new Error(res.error);
  if (res.data?.skipped) return { skipped: true, reason: res.data.reason };
  return { synced: res.data?.added || 0, sheetTitle: res.data?.sheetTitle || '' };
}

async function syncSheetNow() {
  const props = settings();
  return syncChecklistsToSheet(firestore(), props, Date.now());
}

async function testZalo() {
  const props = settings();
  const send = zaloSender(props);
  if (!send) throw new Error('Chưa cấu hình ZALO_BOT_TOKEN và ZALO_ADMIN_CHAT_ID (hoặc ZALO_GROUP_CHAT_ID).');
  const message = buildZaloEventMessage('test', { now: Date.now() });
  for (const part of splitMessage(message)) await send(part, { target: 'both' });
  console.log('Đã gửi tin nhắn kiểm tra Zalo thành công.');
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

function extractChatsFromZaloPayload(payload) {
  if (!payload || typeof payload !== 'object') return [];
  let items = [];
  if (Array.isArray(payload)) items = payload;
  else if (Array.isArray(payload?.data?.chats)) items = payload.data.chats;
  else if (Array.isArray(payload?.result)) items = payload.result;
  else if (payload?.result && typeof payload.result === 'object') items = [payload.result];
  else items = [payload];

  const byId = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (item.id != null && !item.message && !item.chat && !item.from && !item.my_chat_member) {
      const normId = String(item.id).trim();
      if (!normId) continue;
      byId.set(normId, {
        id: normId,
        name: String(item.name || item.label || ('Chat ' + normId)).trim(),
        type: item.type === 'group' ? 'group' : 'private',
        lastText: String(item.lastText || '').slice(0, 80),
        updatedAt: Number(item.updatedAt) || Date.now(),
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
    const dateVal = Number(msg?.date || item.timestamp);
    const updatedAt = Number.isFinite(dateVal) && dateVal > 0
      ? (dateVal < 1e12 ? dateVal * 1000 : dateVal)
      : Date.now();

    const prev = byId.get(id);
    if (!prev || updatedAt >= prev.updatedAt || (prev.name === 'Chat ' + id && name !== 'Chat ' + id)) {
      byId.set(id, {
        id,
        name: name || prev?.name || ('Chat ' + id),
        type: isGroup ? 'group' : (prev?.type || 'private'),
        lastText: lastText || prev?.lastText || '',
        updatedAt: Math.max(updatedAt, prev?.updatedAt || 0),
      });
    }
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

function mergeChatLists(primary, secondary) {
  const byId = new Map();
  for (const list of [secondary || [], primary || []]) {
    for (const c of list) {
      if (!c?.id) continue;
      const prev = byId.get(c.id);
      if (!prev) {
        byId.set(c.id, c);
      } else {
        byId.set(c.id, {
          id: c.id,
          name: (c.name && c.name !== 'Chat ' + c.id) ? c.name : prev.name,
          type: c.type || prev.type,
          lastText: c.lastText || prev.lastText,
          updatedAt: Math.max(Number(c.updatedAt) || 0, Number(prev.updatedAt) || 0),
        });
      }
    }
  }
  return [...byId.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 20);
}

function readCapturedWebhookChats(props) {
  try {
    const raw = props.getProperty(WEBHOOK_CHATS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCapturedWebhookChats(props, chats) {
  if (!Array.isArray(chats) || !chats.length) return [];
  const merged = mergeChatLists(chats, readCapturedWebhookChats(props));
  props.setProperty(WEBHOOK_CHATS_KEY, JSON.stringify(merged));
  return merged;
}

function handleGet() {
  const props = settings();
  const hasBotToken = Boolean(normalizeBotToken(props.getProperty('ZALO_BOT_TOKEN')));
  const hasAdminChat = Boolean(validateChatId(props.getProperty('ZALO_ADMIN_CHAT_ID'), { required: false }).value);
  const hasGroupChat = Boolean(validateChatId(props.getProperty('ZALO_GROUP_CHAT_ID'), { required: false }).value);
  return jsonResponse({
    ok: true,
    status: 200,
    data: {
      service: 'meda-zalo-proxy',
      hasBotToken,
      hasChatId: hasAdminChat || hasGroupChat,
      capturedChats: readCapturedWebhookChats(props).length,
      worker: getWorkerStatus(props),
      sheets: getSheetStatus(props),
    },
    error: null,
  });
}

function handleGetUpdatesAction(props, body) {
  const botToken = normalizeBotToken(body.botToken) || normalizeBotToken(props.getProperty('ZALO_BOT_TOKEN'));
  const cachedChats = readCapturedWebhookChats(props);
  const getUpdatesUrl = resolveZaloActionUrl(body.apiEndpoint, botToken, 'getUpdates');

  if (!getUpdatesUrl) {
    if (cachedChats.length) {
      return jsonResponse({
        ok: true,
        status: 200,
        data: { chats: cachedChats, source: 'webhook-cache' },
        error: null,
      });
    }
    return jsonResponse({
      ok: false,
      status: 400,
      data: null,
      error: 'Thiếu API Token hoặc URL API Chatbot Zalo hợp lệ để gọi getUpdates.',
    });
  }

  let res;
  try {
    res = UrlFetchApp.fetch(getUpdatesUrl, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ timeout: 5 }),
      followRedirects: false,
      muteHttpExceptions: true,
    });
  } catch {
    if (cachedChats.length) {
      return jsonResponse({
        ok: true,
        status: 200,
        data: { chats: cachedChats, source: 'webhook-cache' },
        error: null,
      });
    }
    return jsonResponse({
      ok: false,
      status: 502,
      data: null,
      error: 'Apps Script không kết nối được máy chủ Zalo Bot API.',
    });
  }

  const status = res.getResponseCode();
  const parsed = safeJsonParse(res.getContentText() || '') || {};
  const errDesc = String(parsed?.description || parsed?.message || '');

  if (status === 401 || status === 403 || status === 404 || parsed?.error_code === 401 || parsed?.error_code === 404) {
    return jsonResponse({
      ok: false,
      status,
      data: parsed,
      error: 'Sai API Token Chatbot Zalo hoặc URL Bot API không tồn tại (HTTP ' + status + '). Hãy kiểm tra lại Token.',
    });
  }

  if (status === 409 || /webhook/i.test(errDesc)) {
    if (cachedChats.length) {
      return jsonResponse({
        ok: true,
        status: 200,
        data: {
          chats: cachedChats,
          source: 'webhook-cache',
          webhookConflict: true,
          note: 'Bot đang bật Webhook nên Zalo tắt getUpdates; đã tự lấy Mã ID từ lịch sử Webhook gần nhất.',
        },
        error: null,
      });
    }
    return jsonResponse({
      ok: false,
      status: 409,
      data: { chats: [], webhookConflict: true },
      error: 'Bot đang bật Webhook nên Zalo không cho gọi getUpdates (HTTP 409). Hãy trỏ Webhook của Bot về chính URL Web App Apps Script này rồi nhắn 1 tin cho Bot, hoặc tắt Webhook để dùng getUpdates.',
    });
  }

  if (status === 408 || /timeout/i.test(errDesc)) {
    if (cachedChats.length) {
      return jsonResponse({
        ok: true,
        status: 200,
        data: { chats: cachedChats, source: 'webhook-cache' },
        error: null,
      });
    }
    return jsonResponse({
      ok: true,
      status: 200,
      data: { chats: [], source: 'getUpdates' },
      error: 'Chưa thấy tin nhắn mới tới Bot. Hãy mở Zalo nhắn 1 tin bất kỳ (VD: "hello") cho Bot rồi bấm "Lấy mã ID từ Bot" lại.',
    });
  }

  if (status >= 200 && status < 300 && parsed?.ok !== false) {
    const liveChats = extractChatsFromZaloPayload(parsed);
    const merged = liveChats.length ? saveCapturedWebhookChats(props, liveChats) : cachedChats;
    if (!merged.length) {
      return jsonResponse({
        ok: true,
        status: 200,
        data: { chats: [], source: 'getUpdates' },
        error: 'Chưa thấy tin nhắn mới tới Bot. Hãy mở Zalo nhắn 1 tin bất kỳ cho Bot rồi bấm lại.',
      });
    }
    return jsonResponse({
      ok: true,
      status: 200,
      data: {
        chats: merged,
        source: liveChats.length ? 'getUpdates' : 'webhook-cache',
      },
      error: null,
    });
  }

  return jsonResponse({
    ok: false,
    status,
    data: parsed,
    error: 'Zalo API trả về lỗi (HTTP ' + status + ')' + (errDesc ? ': ' + errDesc : '.'),
  });
}

function handleSyncSheetAction(props, body) {
  return jsonResponse(runSheetAutoSyncSync(props, {
    now: Date.now(),
    sheetIdOverride: body.sheetId || '',
    forceFullBackfill: Boolean(body.forceFullBackfill),
    forceManual: true,
    month: typeof body.month === 'string' ? body.month.trim() : '',
    syncPerformance: true,
    clientDauCaRows: body.dauCaRows,
    clientCuoiCaRows: body.cuoiCaRows,
    clientPerformanceRows: body.performanceRows,
    dauCaHeaders: body.dauCaHeaders || DAU_CA_HEADERS,
    cuoiCaHeaders: body.cuoiCaHeaders || CUOI_CA_HEADERS,
    performanceHeaders: body.performanceHeaders || PERFORMANCE_HEADERS,
    autoSyncOverride: typeof body.autoSync === 'boolean' ? body.autoSync : undefined,
    pullFromFirestore: body.pullFromFirestore !== false,
  }));
}

function handleSyncSheetAutoAction(props, body, { allowForce = false } = {}) {
  const month = typeof body.month === 'string' && /^\d{4}-\d{2}$/.test(body.month.trim()) ? body.month.trim() : '';
  return jsonResponse(runSheetAutoSyncSync(props, {
    now: Date.now(),
    forceFullBackfill: Boolean(allowForce && body.forceFullBackfill),
    forceManual: Boolean(allowForce && body.forceManual),
    month,
    syncPerformance: true,
    pullFromFirestore: true,
  }));
}

function handleSendMessageAction(props, body) {
  const token = normalizeBotToken(body.botToken) || normalizeBotToken(props.getProperty('ZALO_BOT_TOKEN'));
  const sendUrl = resolveZaloActionUrl(body.apiEndpoint, token, 'sendMessage');
  if (!sendUrl) {
    return jsonResponse({ ok: false, status: 400, data: null, error: 'Thiếu API Token hoặc URL API Chatbot Zalo hợp lệ.' });
  }

  let recipients = [];
  if (body.chat_id != null && String(body.chat_id).trim() !== '') {
    const check = validateChatId(body.chat_id, { required: true, label: 'chat_id' });
    if (!check.valid) return jsonResponse({ ok: false, status: 400, data: null, error: check.error });
    recipients = [check.value];
  } else {
    const rawAdmin = body.adminChatId !== undefined ? body.adminChatId : props.getProperty('ZALO_ADMIN_CHAT_ID');
    const rawGroup = body.groupChatId !== undefined ? body.groupChatId : props.getProperty('ZALO_GROUP_CHAT_ID');
    const adminCheck = validateChatId(rawAdmin, { required: false, label: 'Admin Chat ID' });
    if (!adminCheck.valid) return jsonResponse({ ok: false, status: 400, data: null, error: adminCheck.error });
    const groupCheck = validateChatId(rawGroup, { required: false, label: 'Group Chat ID' });
    if (!groupCheck.valid) return jsonResponse({ ok: false, status: 400, data: null, error: groupCheck.error });

    const target = body.target || 'admin';
    if (target === 'group') {
      if (groupCheck.value) recipients.push(groupCheck.value);
      else if (adminCheck.value) recipients.push(adminCheck.value);
    } else if (target === 'both') {
      if (adminCheck.value) recipients.push(adminCheck.value);
      if (groupCheck.value && groupCheck.value !== adminCheck.value) recipients.push(groupCheck.value);
    } else {
      if (adminCheck.value) recipients.push(adminCheck.value);
      else if (groupCheck.value) recipients.push(groupCheck.value);
    }
  }

  if (!recipients.length) {
    return jsonResponse({ ok: false, status: 400, data: null, error: 'Thiếu Mã ID chat Zalo hợp lệ (Admin Chat ID hoặc Nhóm ID).' });
  }

  const parts = Array.isArray(body.parts) && body.parts.length ? body.parts : splitMessage(body.text || '');
  const nonEmptyParts = parts.map(p => String(p || '')).filter(p => p.trim().length > 0);
  if (!nonEmptyParts.length) {
    return jsonResponse({ ok: false, status: 400, data: null, error: 'Nội dung tin nhắn trống.' });
  }

  for (const chatId of recipients) {
    for (const part of nonEmptyParts) {
      const sent = sendZaloTextDetailed(sendUrl, chatId, part);
      if (!sent.ok) {
        return jsonResponse({ ok: false, status: sent.status || 502, data: sent.data, error: sent.error });
      }
    }
  }
  return jsonResponse({
    ok: true,
    status: 200,
    data: { sentParts: nonEmptyParts.length, recipients },
    sentParts: nonEmptyParts.length,
    error: null,
  });
}

function handleSyncConfigAction(props, body) {
  const cleanToken = normalizeBotToken(body.botToken);
  const endpoint = String(body.apiEndpoint || '').trim();
  const adminCheck = validateChatId(body.adminChatId, { required: false, label: 'Admin Chat ID' });
  if (!adminCheck.valid) return jsonResponse({ ok: false, status: 400, data: null, error: adminCheck.error });
  const groupCheck = validateChatId(body.groupChatId, { required: false, label: 'Group Chat ID' });
  if (!groupCheck.valid) return jsonResponse({ ok: false, status: 400, data: null, error: groupCheck.error });

  if (cleanToken) props.setProperty('ZALO_BOT_TOKEN', cleanToken);
  else if (body.botToken === '') props.deleteProperty('ZALO_BOT_TOKEN');

  if (endpoint) props.setProperty('ZALO_API_ENDPOINT', endpoint);
  else if (body.apiEndpoint === '') props.deleteProperty('ZALO_API_ENDPOINT');

  if (adminCheck.value) props.setProperty('ZALO_ADMIN_CHAT_ID', adminCheck.value);
  else if (body.adminChatId === '') props.deleteProperty('ZALO_ADMIN_CHAT_ID');

  if (groupCheck.value) props.setProperty('ZALO_GROUP_CHAT_ID', groupCheck.value);
  else if (body.groupChatId === '') props.deleteProperty('ZALO_GROUP_CHAT_ID');

  const hasToken = Boolean(normalizeBotToken(props.getProperty('ZALO_BOT_TOKEN')));
  const hasAdmin = Boolean(validateChatId(props.getProperty('ZALO_ADMIN_CHAT_ID'), { required: false }).value);
  const hasGroup = Boolean(validateChatId(props.getProperty('ZALO_GROUP_CHAT_ID'), { required: false }).value);
  if (hasToken && (hasAdmin || hasGroup)) {
    try {
      ensureScheduledTrigger(props, { scheduleImmediate: false });
    } catch { /* keep saved credentials even if trigger creation hits quota/auth limits */ }
  }

  return jsonResponse({
    ok: true,
    status: 200,
    data: { synced: true, worker: getWorkerStatus(props) },
    error: null,
  });
}

const FS_DOCS_ROOT = 'projects/' + PROJECT + '/databases/(default)/documents';
const FS_BASE_URL = 'https://firestore.googleapis.com/v1/' + FS_DOCS_ROOT;

function fsSyncRequest(pathOrSuffix, { method = 'get', body = null } = {}) {
  const token = ScriptApp.getOAuthToken();
  const url = pathOrSuffix.startsWith('https://') ? pathOrSuffix : FS_BASE_URL + pathOrSuffix;
  const opts = {
    method,
    headers: { Authorization: 'Bearer ' + token },
    followRedirects: false,
    muteHttpExceptions: true,
  };
  if (body !== null) {
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(body);
  }
  const res = UrlFetchApp.fetch(url, opts);
  const status = res.getResponseCode();
  const parsed = safeJsonParse(res.getContentText() || '') || {};
  return { status, body: parsed };
}

const fsEncodeValue = value => encodeFields({ v: value }).v;

function fsGetDocSync(docPath) {
  const clean = String(docPath || '').replace(/^\/+/, '');
  const res = fsSyncRequest('/' + clean, { method: 'get' });
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    throw new Error('Firestore GET ' + clean + ' lỗi (HTTP ' + res.status + ').');
  }
  return res.body?.fields ? decodeFields(res.body.fields) : {};
}

function fsPatchDocSync(docPath, fields) {
  const clean = String(docPath || '').replace(/^\/+/, '');
  const keys = Object.keys(fields || {});
  if (!keys.length) return;
  const mask = keys.map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  const res = fsSyncRequest('/' + clean + '?' + mask, {
    method: 'patch',
    body: { fields: encodeFields(fields) },
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error('Firestore PATCH ' + clean + ' lỗi (HTTP ' + res.status + ').');
  }
}

function fsRunQuerySync(structuredQuery) {
  const res = fsSyncRequest(':runQuery', { method: 'post', body: { structuredQuery } });
  if (res.status < 200 || res.status >= 300) {
    throw new Error('Firestore runQuery lỗi (HTTP ' + res.status + ').');
  }
  const rows = Array.isArray(res.body) ? res.body : [];
  return rows
    .filter(row => row?.document?.fields && row?.document?.name)
    .map(row => ({
      id: row.document.name.split('/').pop(),
      data: decodeFields(row.document.fields),
    }));
}

function fsGetQueueDocSync(docId) {
  const data = fsGetDocSync('meda_zalo_queue/' + encodeURIComponent(docId));
  return data ? { id: docId, data } : null;
}

function fsRunQueueQuerySync(structuredQuery) {
  return fsRunQuerySync(structuredQuery);
}

function fsPatchQueueDocSync(docId, fields) {
  return fsPatchDocSync('meda_zalo_queue/' + encodeURIComponent(docId), fields);
}

function computePerformanceSheetRowsSync(targetMonth, now) {
  const range = monthRange(targetMonth);
  if (!range) return [];
  const staffDocs = fsRunQuerySync({ from: [{ collectionId: 'meda_staff' }], limit: 200 });
  const staff = staffDocs.map(d => ({ ...d.data, code: d.id }));
  const checklistDocs = fsRunQuerySync({
    from: [{ collectionId: 'meda_checklist_weeks' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'week' }, op: 'GREATER_THAN_OR_EQUAL', value: fsEncodeValue(range.firstWeek) } },
          { fieldFilter: { field: { fieldPath: 'week' }, op: 'LESS_THAN', value: fsEncodeValue(range.nextMonth) } },
        ],
      },
    },
    limit: 20,
  });
  const regDocs = fsRunQuerySync({
    from: [{ collectionId: 'meda_registration_weeks' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'week' }, op: 'GREATER_THAN_OR_EQUAL', value: fsEncodeValue(range.firstDay) } },
          { fieldFilter: { field: { fieldPath: 'week' }, op: 'LESS_THAN', value: fsEncodeValue(range.nextMonth) } },
        ],
      },
    },
    limit: 20,
  });
  const firstDayMs = Date.parse(range.firstDay + 'T00:00:00+07:00');
  const nextMonthMs = Date.parse(range.nextMonth + 'T00:00:00+07:00');
  const subDocs = fsRunQuerySync({
    from: [{ collectionId: 'meda_checklist_submissions' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          { fieldFilter: { field: { fieldPath: 'submittedAt' }, op: 'GREATER_THAN_OR_EQUAL', value: fsEncodeValue(firstDayMs) } },
          { fieldFilter: { field: { fieldPath: 'submittedAt' }, op: 'LESS_THAN', value: fsEncodeValue(nextMonthMs) } },
        ],
      },
    },
    orderBy: [{ field: { fieldPath: 'submittedAt' }, direction: 'DESCENDING' }],
    limit: 400,
  });
  let leaderEvalDocs = [];
  try {
    leaderEvalDocs = fsRunQuerySync({
      from: [{ collectionId: 'meda_leader_evaluations' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'date' }, op: 'GREATER_THAN_OR_EQUAL', value: fsEncodeValue(range.firstDay) } },
            { fieldFilter: { field: { fieldPath: 'date' }, op: 'LESS_THAN', value: fsEncodeValue(range.nextMonth) } },
          ],
        },
      },
      limit: 400,
    });
  } catch { /* optional */ }

  let connDoc = null;
  try { connDoc = fsGetDocSync('meda_operations/checklist'); } catch { /* optional */ }
  const rawStart = connDoc?.matchingSince ?? connDoc?.activatedAt;
  const checklistStart = connDoc?.matchingEnabled === false
    ? null
    : (typeof rawStart === 'number' && Number.isFinite(rawStart) ? Number(rawStart) : null);

  const perfData = {
    checklists: checklistDocs.map(d => d.data),
    registrations: regDocs.map(d => d.data),
    submissions: subDocs.map(d => ({ ...d.data, id: d.id })),
    leaderEvaluations: leaderEvalDocs.map(d => ({ ...d.data, id: d.id })),
  };
  const daily = dailyPerformanceRows(staff, perfData, range, checklistStart, now);
  const summary = performanceSummaryRows(staff, perfData, range, checklistStart, now);
  return [...daily, ...summary].map(r => performanceToSheetRow(targetMonth, r));
}

function _syncSpreadsheetUnlocked(props, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  let sheetsOps = null;
  try { sheetsOps = fsGetDocSync('meda_operations/sheets'); } catch { /* optional */ }

  let autoSync = props.getProperty(SHEET_KEYS.autoSync) !== 'false';
  if (typeof sheetsOps?.autoSync === 'boolean') autoSync = sheetsOps.autoSync;
  if (typeof opts.autoSyncOverride === 'boolean') autoSync = opts.autoSyncOverride;

  if (!opts.forceManual && !autoSync) {
    props.setProperty(SHEET_KEYS.autoSync, 'false');
    return {
      ok: true,
      status: 200,
      data: { skipped: true, reason: 'autoSync-disabled', autoSync: false },
      added: 0,
      error: null,
    };
  }

  const sheetId = parseSheetId(
    opts.sheetIdOverride || sheetsOps?.sheetId || props.getProperty(SHEET_KEYS.sheetId) || '',
  );
  if (!sheetId) {
    if (opts.forceManual) {
      return { ok: false, status: 400, data: null, error: 'Thiếu MEDA_SHEET_ID hợp lệ.' };
    }
    return { ok: true, status: 200, data: { skipped: true, reason: 'no-sheet-id' }, added: 0, error: null };
  }

  props.setProperty(SHEET_KEYS.sheetId, sheetId);
  props.setProperty(SHEET_KEYS.autoSync, String(autoSync));

  let spreadsheet;
  try {
    spreadsheet = openSpreadsheetOrError(sheetId);
  } catch (err) {
    const errMsg = String(err?.message || err || 'Không mở được Google Sheet.').slice(0, 300);
    props.setProperty(SHEET_KEYS.lastError, errMsg);
    try {
      fsPatchDocSync('meda_operations/sheets', { sheetId, autoSync, lastSyncError: errMsg, updatedAt: now });
    } catch { /* metadata best-effort */ }
    return { ok: false, status: 400, data: null, error: errMsg };
  }

  const dauCaHeaders = opts.dauCaHeaders || DAU_CA_HEADERS;
  const cuoiCaHeaders = opts.cuoiCaHeaders || CUOI_CA_HEADERS;
  const performanceHeaders = opts.performanceHeaders || PERFORMANCE_HEADERS;
  const leaderHeaders = opts.leaderHeaders || LEADER_EVAL_HEADERS;
  const { dauCaSheet, cuoiCaSheet, perfSheet, leaderSheet } = ensureAllMedaSheets(spreadsheet, {
    dauCaHeaders,
    cuoiCaHeaders,
    performanceHeaders,
    leaderHeaders,
  });

  let dauCaAdded = 0;
  let cuoiCaAdded = 0;
  let perfCount = 0;
  let leaderCount = 0;
  let leaderRows = null;

  const prevCursorSheetId = props.getProperty(SHEET_KEYS.cursorSheetId) || '';
  let cursor = (opts.forceFullBackfill || prevCursorSheetId !== sheetId)
    ? 0
    : (Number(props.getProperty(SHEET_KEYS.cursor)) || 0);
  props.setProperty(SHEET_KEYS.cursorSheetId, sheetId);

  if (opts.pullFromFirestore !== false) {
    const BATCH_LIMIT = 150;
    for (let page = 0; page < 4; page++) {
      const queryCursor = cursor;
      const structuredQuery = {
        from: [{ collectionId: 'meda_checklist_submissions' }],
        orderBy: [{ field: { fieldPath: 'submittedAt' }, direction: 'ASCENDING' }],
        limit: BATCH_LIMIT,
      };
      if (queryCursor > 0) {
        structuredQuery.where = {
          fieldFilter: {
            field: { fieldPath: 'submittedAt' },
            op: 'GREATER_THAN',
            value: fsEncodeValue(queryCursor),
          },
        };
      }
      const batchDocs = fsRunQuerySync(structuredQuery);
      if (!batchDocs.length) break;

      const fsDauRows = [];
      const fsCuoiRows = [];
      let maxTs = queryCursor;
      for (const docItem of batchDocs) {
        const raw = { ...docItem.data, id: docItem.id };
        maxTs = Math.max(maxTs, Number(raw.submittedAt) || 0);
        const withDriveLinks = uploadDataUrlPhotosToDrive(raw);
        if (withDriveLinks.reportType === 'dau_ca') {
          fsDauRows.push(submissionToDauCaRow(withDriveLinks));
        } else {
          fsCuoiRows.push(submissionToCuoiCaRow(withDriveLinks));
        }
      }
      dauCaAdded += appendUniqueRows(dauCaSheet, dauCaHeaders, fsDauRows);
      cuoiCaAdded += appendUniqueRows(cuoiCaSheet, cuoiCaHeaders, fsCuoiRows);
      cursor = maxTs;
      props.setProperty(SHEET_KEYS.cursor, String(maxTs));
      if (batchDocs.length < BATCH_LIMIT || maxTs <= queryCursor) break;
    }
  }

  if (Array.isArray(opts.clientDauCaRows) && opts.clientDauCaRows.length) {
    dauCaAdded += appendUniqueRows(dauCaSheet, dauCaHeaders, opts.clientDauCaRows);
  }
  if (Array.isArray(opts.clientCuoiCaRows) && opts.clientCuoiCaRows.length) {
    cuoiCaAdded += appendUniqueRows(cuoiCaSheet, cuoiCaHeaders, opts.clientCuoiCaRows);
  }

  const targetMonth = String(opts.month || '').trim() ||
    new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE }).format(new Date(now)).slice(0, 7);

  if (opts.pullFromFirestore === false && Array.isArray(opts.clientPerformanceRows) && opts.clientPerformanceRows.length) {
    perfCount = upsertPerformanceRows(perfSheet, performanceHeaders, targetMonth, opts.clientPerformanceRows);
  } else if (opts.syncPerformance !== false) {
    try {
      const perfRows = computePerformanceSheetRowsSync(targetMonth, now);
      if (perfRows.length) {
        perfCount = upsertPerformanceRows(perfSheet, performanceHeaders, targetMonth, perfRows);
      } else if (Array.isArray(opts.clientPerformanceRows) && opts.clientPerformanceRows.length) {
        perfCount = upsertPerformanceRows(perfSheet, performanceHeaders, targetMonth, opts.clientPerformanceRows);
      }
    } catch (perfErr) {
      console.warn('Sheet perf sync:', perfErr?.message || perfErr);
    }
  }

  try {
    leaderRows = fetchLeaderEvalSheetRowsSync();
    leaderCount = replaceSheetBodyRows(leaderSheet, leaderHeaders, leaderRows);
  } catch (leaderErr) {
    console.warn('Sheet leader sync:', leaderErr?.message || leaderErr);
  }

  const added = dauCaAdded + cuoiCaAdded;
  const sheetTitle = typeof spreadsheet.getName === 'function' ? String(spreadsheet.getName() || '') : '';
  const extraLeaderSheetId = parseSheetId(sheetsOps?.leaderSheetId || '');
  let leaderSheetTitle = '';
  let leaderSheetErr = '';
  if (extraLeaderSheetId && extraLeaderSheetId !== sheetId) {
    try {
      const extraBook = openSpreadsheetOrError(extraLeaderSheetId);
      leaderSheetTitle = typeof extraBook.getName === 'function' ? String(extraBook.getName() || '') : '';
      const extraTab = ensureSheet(extraBook, 'DanhGia_Leader', leaderHeaders);
      if (leaderRows !== null) {
        leaderCount = replaceSheetBodyRows(extraTab, leaderHeaders, leaderRows);
      }
    } catch (err) {
      leaderSheetErr = String(err?.message || err || 'Không mở được Sheet Leader.').slice(0, 300);
    }
  }

  const hasPrevSync = Boolean(sheetsOps?.lastSyncedAt);
  const persistCount = (added > 0 || opts.forceManual) ? added : (Number(sheetsOps?.lastSyncedCount) || 0);
  props.setProperties({
    [SHEET_KEYS.sheetId]: sheetId,
    [SHEET_KEYS.autoSync]: String(autoSync),
    [SHEET_KEYS.lastSyncAt]: String(now),
    [SHEET_KEYS.lastSyncCount]: String(persistCount),
    [SHEET_KEYS.lastError]: leaderSheetErr,
    [SHEET_KEYS.title]: sheetTitle,
  });

  if (
    opts.forceManual ||
    added > 0 ||
    perfCount > 0 ||
    leaderCount > 0 ||
    leaderSheetErr !== (sheetsOps?.lastSyncError || '') ||
    Boolean(sheetsOps?.lastSyncError && !leaderSheetErr) ||
    sheetTitle !== (sheetsOps?.sheetTitle || '') ||
    leaderSheetTitle !== (sheetsOps?.leaderSheetTitle || '') ||
    typeof opts.autoSyncOverride === 'boolean' ||
    !hasPrevSync
  ) {
    try {
      fsPatchDocSync('meda_operations/sheets', {
        sheetId,
        autoSync,
        sheetTitle,
        ...(extraLeaderSheetId ? { leaderSheetTitle } : {}),
        lastSyncedAt: now,
        lastSyncedCount: persistCount,
        lastSyncError: leaderSheetErr,
      });
    } catch { /* metadata best-effort */ }
  }

  if (autoSync) {
    try {
      ensureScheduledTrigger(props, { scheduleImmediate: false });
    } catch { /* non-fatal */ }
  }

  if (leaderSheetErr) {
    return {
      ok: false,
      status: 400,
      data: {
        added,
        dauCaAdded,
        cuoiCaAdded,
        perfCount,
        leaderCount,
        sheetTitle,
        leaderSheetTitle,
        autoSync,
        tabNames: SHEET_TAB_NAMES,
        syncedAt: now,
      },
      added,
      error: leaderSheetErr,
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      added,
      dauCaAdded,
      cuoiCaAdded,
      perfCount,
      leaderCount,
      sheetTitle,
      leaderSheetTitle,
      autoSync,
      tabNames: SHEET_TAB_NAMES,
      syncedAt: now,
    },
    added,
    error: null,
  };
}

function runSheetAutoSyncSync(props, opts = {}) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return {
      ok: false,
      status: 429,
      data: null,
      error: 'Google Sheet đang được đồng bộ bởi lượt khác, thử lại sau vài giây.',
    };
  }
  try {
    return _syncSpreadsheetUnlocked(props, opts);
  } catch (error) {
    const errMsg = String(error?.message || error || 'Lỗi đồng bộ Google Sheet.').slice(0, 300);
    try {
      props.setProperty(SHEET_KEYS.lastError, errMsg);
      fsPatchDocSync('meda_operations/sheets', { lastSyncError: errMsg, updatedAt: Date.now() });
    } catch { /* best-effort */ }
    return { ok: false, status: 500, data: null, error: errMsg };
  } finally {
    lock.releaseLock();
  }
}

function resolvePropRecipients(props, target = 'admin') {
  const adminCheck = validateChatId(props.getProperty('ZALO_ADMIN_CHAT_ID'), { required: false });
  const groupCheck = validateChatId(props.getProperty('ZALO_GROUP_CHAT_ID'), { required: false });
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

function deliverQueueRecordSync(props, doc, now, { force = false } = {}) {
  const data = doc?.data;
  if (!data || data.status === 'sent' || data.status === 'cancelled') {
    return { skipped: true };
  }
  if (!force && (!Number.isFinite(data.nextAttemptAt) || data.nextAttemptAt > now + 5000)) {
    return { skipped: true };
  }

  const token = normalizeBotToken(props.getProperty('ZALO_BOT_TOKEN'));
  const apiEndpoint = props.getProperty('ZALO_API_ENDPOINT')?.trim();
  const sendUrl = resolveEndpoint(apiEndpoint, token);
  const recipients = resolvePropRecipients(props, data.target || 'admin');
  if (!sendUrl || !recipients.length) {
    return {
      configMissing: true,
      error: 'Apps Script chưa có API Token hoặc Mã ID nhận tin (hãy mở khóa tab 🤖 Luồng Zalo -> bấm Lưu kết nối để đồng bộ lên Apps Script).',
    };
  }

  const fallbackText = String(data.fullText || data.preview || '').trim();
  const parts = Array.isArray(data.parts) && data.parts.length ? data.parts : splitMessage(fallbackText);
  const nonEmptyParts = parts.map(p => String(p || '')).filter(p => p.trim().length > 0);
  if (!nonEmptyParts.length) {
    fsPatchQueueDocSync(doc.id, { status: 'cancelled', nextAttemptAt: null, parts: [], lease: null });
    return { skipped: true };
  }

  const cursorStart = force ? 0 : Math.min(Number(data.nextPart) || 0, nonEmptyParts.length);
  for (let i = cursorStart; i < nonEmptyParts.length; i++) {
    const partText = nonEmptyParts[i];
    for (const chatId of recipients) {
      const sent = sendZaloTextDetailed(sendUrl, chatId, partText);
      if (!sent.ok) {
        const attempts = (Number(data.attempts) || 0) + 1;
        const backoff = Math.min(Math.pow(2, attempts), 60) * MINUTE;
        fsPatchQueueDocSync(doc.id, {
          attempts,
          nextPart: i,
          nextAttemptAt: Date.now() + backoff,
          lease: null,
          status: 'failed',
          lastError: String(sent.error || 'Zalo API lỗi').slice(0, 300),
        });
        return { failed: true, error: sent.error };
      }
    }
  }

  fsPatchQueueDocSync(doc.id, {
    nextPart: nonEmptyParts.length,
    nextAttemptAt: null,
    parts: [],
    lease: null,
    sentAt: Date.now(),
    status: 'sent',
    lastError: null,
  });
  return { delivered: true };
}

function runFlushQueueSync(props, body = {}, { allowForce = false } = {}) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return {
      ok: false,
      status: 429,
      data: null,
      error: 'Hệ thống đang xử lý hàng đợi khác, thử lại sau vài giây.',
    };
  }
  try {
    const now = Date.now();
    const force = Boolean(allowForce && body.force);
    const docsById = new Map();
    const targetDocId = typeof body.queueDocId === 'string' && /^[A-Za-z0-9_-]{3,128}$/.test(body.queueDocId.trim())
      ? body.queueDocId.trim() : '';

    if (targetDocId) {
      const one = fsGetQueueDocSync(targetDocId);
      if (one) docsById.set(one.id, one);
    }

    if (!targetDocId || force) {
      if (force) {
        for (const st of ['queued', 'failed']) {
          const rows = fsRunQueueQuerySync({
            from: [{ collectionId: 'meda_zalo_queue' }],
            where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: st } } },
            limit: 12,
          });
          for (const row of rows) if (!docsById.has(row.id) && docsById.size < 12) docsById.set(row.id, row);
        }
      } else {
        const due = fsRunQueueQuerySync({
          from: [{ collectionId: 'meda_zalo_queue' }],
          where: { fieldFilter: { field: { fieldPath: 'nextAttemptAt' }, op: 'LESS_THAN_OR_EQUAL', value: { integerValue: String(now + 5000) } } },
          orderBy: [{ field: { fieldPath: 'nextAttemptAt' }, direction: 'ASCENDING' }],
          limit: 12,
        });
        for (const row of due) if (!docsById.has(row.id)) docsById.set(row.id, row);
      }
    }

    let delivered = 0;
    let failed = 0;
    let skipped = 0;
    const errors = [];

    for (const doc of docsById.values()) {
      const outcome = deliverQueueRecordSync(props, doc, now, { force });
      if (outcome.configMissing) {
        return { ok: false, status: 400, data: { delivered, failed, skipped }, error: outcome.error };
      }
      if (outcome.delivered) delivered++;
      else if (outcome.failed) {
        failed++;
        if (outcome.error) errors.push(outcome.error);
      } else {
        skipped++;
      }
    }

    return {
      ok: failed === 0 || delivered > 0,
      status: failed > 0 && delivered === 0 ? 502 : 200,
      data: { delivered, failed, skipped, total: docsById.size },
      error: failed > 0 && delivered === 0 ? (errors[0] || 'Gửi tin Zalo thất bại.') : null,
    };
  } catch (error) {
    return { ok: false, status: 500, data: null, error: String(error?.message || error) };
  } finally {
    lock.releaseLock();
  }
}

function handleFlushQueueAction(props, body, opts) {
  return jsonResponse(runFlushQueueSync(props, body, opts));
}

function handleWorkerControlAction(props, body) {
  const mode = String(body.mode || 'status').trim();
  if (mode === 'enable') {
    ensureScheduledTrigger(props, { scheduleImmediate: true });
    let flushed = null;
    try { flushed = runFlushQueueSync(props, { force: false }, { allowForce: true }).data; } catch { /* best-effort */ }
    return jsonResponse({ ok: true, status: 200, data: { worker: getWorkerStatus(props), flushed }, error: null });
  }
  if (mode === 'disable') {
    disableScheduledTrigger();
    return jsonResponse({ ok: true, status: 200, data: { worker: getWorkerStatus(props) }, error: null });
  }
  if (mode === 'runNow') {
    const flushedRes = runFlushQueueSync(props, { force: Boolean(body.force) }, { allowForce: true });
    let scheduledCycle = false;
    try {
      scheduleImmediateCycle();
      scheduledCycle = true;
    } catch { /* ignore one-shot trigger limits if any */ }
    return jsonResponse({
      ok: flushedRes.ok,
      status: flushedRes.status,
      data: { worker: getWorkerStatus(props), flushed: flushedRes.data, scheduledCycle },
      error: flushedRes.error,
    });
  }
  return jsonResponse({ ok: true, status: 200, data: { worker: getWorkerStatus(props) }, error: null });
}

function handleWebhook(e) {
  try {
    const props = settings();
    const raw = e?.postData?.contents || '';
    if (!String(raw).trim()) {
      return jsonResponse({ ok: false, status: 400, data: null, error: 'Thiếu dữ liệu payload.' });
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return jsonResponse({ ok: false, status: 400, data: null, error: 'Payload JSON không hợp lệ.' });
    }

    // Incoming Zalo Bot Webhook push (automatically capture recent chat.id)
    if (!body.action && !body.parts && !body.text && (body.event_name || body.message || body.update_id != null || body.chat || body.sender)) {
      const captured = extractChatsFromZaloPayload(body);
      if (captured.length) saveCapturedWebhookChats(props, captured);
      return jsonResponse({ ok: true, status: 200, data: { captured: captured.length, chats: captured }, error: null });
    }

    const expectedSecret = props.getProperty('MEDA_WEBHOOK_SECRET')?.trim();
    // Flush queue & auto Sheet sync only read/write authenticated Firestore records directly.
    if (body.action === 'flushQueue') {
      const allowForce = !expectedSecret || body.secret === expectedSecret;
      return handleFlushQueueAction(props, body, { allowForce });
    }
    if (body.action === 'syncSheetAuto') {
      const allowForce = !expectedSecret || body.secret === expectedSecret;
      return handleSyncSheetAutoAction(props, body, { allowForce });
    }

    if (expectedSecret && body.secret !== expectedSecret) {
      return jsonResponse({ ok: false, status: 403, data: null, error: 'Sai webhook secret (MEDA_WEBHOOK_SECRET).' });
    }

    if (body.action === 'getUpdates') return handleGetUpdatesAction(props, body);
    if (body.action === 'syncConfig') return handleSyncConfigAction(props, body);
    if (body.action === 'workerControl') return handleWorkerControlAction(props, body);
    if (body.action === 'sync-sheet') return handleSyncSheetAction(props, body);
    return handleSendMessageAction(props, body);
  } catch (error) {
    return jsonResponse({ ok: false, status: 500, data: null, error: String(error?.message || error) });
  }
}

module.exports = { install, enableZaloWorker, runCycleOnce, listQuestions, onSubmit, scheduledWork, syncSheetNow, testZalo, handleWebhook, handleGet };
