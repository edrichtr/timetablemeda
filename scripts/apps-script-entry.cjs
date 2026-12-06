const { createFirestore } = require('./firestore-rest.cjs');
const { workSlot, maintainRegistrationWindow, pollRegistrations } = require('./spark-operations.cjs');
const { activateChecklist, recordSubmission } = require('../functions/checklist');
const { syncCurrentPublications, reviewRegistrationDeadline, reviewMissingChecklists } = require('../functions/workforce');
const { messageRef, deliverMessage, deliverPending } = require('../functions/zalo');

const PROJECT = 'lichlammeda';
const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const MINUTE = 60000;
const FIELDS = {
  employee: ['EMPLOYEE_ITEM_ID', ['Mã nhân viên', 'Tên nhân viên', 'Họ tên nhân viên', 'Họ và tên', 'Người thực hiện']],
  date: ['DATE_ITEM_ID', ['Ngày làm', 'Ngày làm việc', 'Ngày kiểm kê', 'Ngày thực hiện', 'Ngày']],
  shift: ['SHIFT_ITEM_ID', ['Ca làm', 'Ca làm việc', 'Ca trực', 'Ca kiểm kê', 'Ca']],
};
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

function zaloSender(props) {
  const token = props.getProperty('ZALO_BOT_TOKEN')?.trim();
  const chatId = props.getProperty('ZALO_ADMIN_CHAT_ID')?.trim();
  if (!token || !chatId) return null;
  const bot = encodeURIComponent(token).replace(/%3A/gi, ':');
  return text => {
    let result;
    try {
      result = UrlFetchApp.fetch('https://bot-api.zaloplatforms.com/bot' + bot + '/sendMessage', {
        method: 'post', contentType: 'application/json', payload: JSON.stringify({ chat_id: chatId, text }),
        followRedirects: false, muteHttpExceptions: true,
      });
    } catch {
      // The URL contains the Bot Token.
      throw new Error('Không kết nối được Zalo Bot API.');
    }
    const status = result.getResponseCode();
    const body = JSON.parse(result.getContentText() || '{}');
    if (status < 200 || status >= 300 || body.ok !== true) throw new Error('Zalo từ chối tin nhắn (HTTP ' + status + ').');
  };
}

const titleKey = text => text.trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ');

function fieldIds(googleForm, props) {
  const items = googleForm.getItems();
  const found = {};
  for (const [key, [property, aliases]] of Object.entries(FIELDS)) {
    const explicit = props.getProperty(property)?.trim();
    const matching = items.filter(item => explicit ? explicit === String(item.getId()) :
      aliases.some(label => titleKey(label) === titleKey(item.getTitle())));
    if (matching.length !== 1) throw new Error('Đặt ' + property + ' theo ID trong nhật ký medaListQuestions.');
    found[key] = matching[0].getId();
  }
  if (new Set(Object.values(found)).size !== 3) throw new Error('Nhân viên, ngày và ca cần ba câu hỏi riêng.');
  return found;
}

function listQuestions() {
  const googleForm = form(settings());
  console.log(googleForm.getTitle() + '\n' + googleForm.getPublishedUrl());
  for (const item of googleForm.getItems()) console.log(item.getId() + ' ' + item.getTitle());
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

async function saveResponse(db, response, props, fields, now) {
  const values = {};
  const answers = response.getItemResponses().map(answer => {
    const item = answer.getItem();
    const value = answer.getResponse();
    values[item.getId()] = value;
    const text = String(item.getType()) === 'FILE_UPLOAD' && Array.isArray(value)
      ? value.map(id => 'https://drive.google.com/open?id=' + encodeURIComponent(id)).join('\n')
      : answerText(value);
    return { label: item.getTitle(), value: text };
  });
  const email = response.getRespondentEmail();
  if (email) answers.unshift({ label: 'Email Google Form', value: email });
  const data = {
    formId: formId(props), responseId: response.getId(), submittedAt: response.getTimestamp().getTime(), answers,
    employee: answerText(values[fields.employee]),
    date: checklistDate(values[fields.date], props.getProperty('CHECKLIST_DATE_ORDER')),
    shift: answerText(values[fields.shift]),
  };
  if (Utilities.newBlob(JSON.stringify(data)).getBytes().length > 384 * 1024) {
    throw new Error('Phản hồi quá lớn để chuyển. Câu trả lời vẫn có trong Google Form.');
  }
  const status = await recordSubmission(db, data, now);
  if (status === 'wrong-form') throw new Error('Chưa kích hoạt đúng Form Mê Đá.');
  return status;
}

async function install() {
  const props = settings();
  const googleForm = form(props);
  const fields = fieldIds(googleForm, props);
  const db = firestore();
  const now = Date.now();
  await maintainRegistrationWindow(db, now);
  await reviewRegistrationDeadline(db, now);
  const activatedAt = await activateChecklist(db, googleForm.getId(), now);
  if (activatedAt === null) throw new Error('Dự án đang được nối với một Google Form khác.');
  props.setProperty('MEDA_FIELD_IDS', JSON.stringify(fields));
  for (const name of ['MEDA_REGISTRATION_CURSOR', 'MEDA_CHECKLIST_CURSOR']) {
    if (!props.getProperty(name)) props.setProperty(name, String(activatedAt));
  }
  props.setProperty('MEDA_ACTIVATED_AT', String(activatedAt));

  const triggers = ScriptApp.getProjectTriggers().map(trigger => trigger.getHandlerFunction());
  if (!triggers.includes('medaOnChecklistSubmit')) {
    ScriptApp.newTrigger('medaOnChecklistSubmit').forForm(googleForm).onFormSubmit().create();
  }
  if (!triggers.includes('medaScheduledWork')) {
    ScriptApp.newTrigger('medaScheduledWork').timeBased().everyMinutes(1).create();
  }
  console.log('Đã bật Apps Script cho ' + googleForm.getTitle() + '. URL dành cho nhân viên ' + googleForm.getPublishedUrl());
  if (!zaloSender(props)) console.log('Tin nhắn được giữ trong hàng đợi đến khi cấu hình ZALO_BOT_TOKEN và ZALO_ADMIN_CHAT_ID.');
}

async function onSubmit(event) {
  const props = settings();
  const id = formId(props);
  if (event.source.getId() !== id) return;
  const db = firestore();
  const status = await saveResponse(db, event.response, props, JSON.parse(props.getProperty('MEDA_FIELD_IDS')), Date.now());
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

async function scheduledWork(event) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = settings();
    const now = Date.now();
    const slot = workSlot(now);
    if (event && Number(props.getProperty('MEDA_WORK_SLOT')) >= slot) return;
    const activatedAt = Number(props.getProperty('MEDA_ACTIVATED_AT'));
    if (!activatedAt) throw new Error('Chạy medaInstall trước khi bật lịch kiểm tra.');
    props.setProperty('MEDA_WORK_SLOT', String(slot));
    const db = firestore();
    const previousReview = props.getProperty('MEDA_REGISTRATION_REVIEW');
    const cycle = await maintainRegistrationWindow(db, now, previousReview);
    if (cycle.reviewed && cycle.reviewed !== previousReview) props.setProperty('MEDA_REGISTRATION_REVIEW', cycle.reviewed);

    const refreshStaff = now - Number(props.getProperty('MEDA_STAFF_REFRESH')) >= 60 * MINUTE;
    const reviews = await Promise.allSettled([
      syncCurrentPublications(db, now, refreshStaff, cycle.config).then(() => {
        if (refreshStaff) props.setProperty('MEDA_STAFF_REFRESH', String(now));
      }),
      pollRegistrations(db, activatedAt, Number(props.getProperty('MEDA_REGISTRATION_CURSOR')), now)
        .then(() => props.setProperty('MEDA_REGISTRATION_CURSOR', String(now))),
      recoverChecklists(db, props, activatedAt, now),
    ]);
    if (reviews[2].status === 'fulfilled') await reviewMissingChecklists(db, now);
    const send = zaloSender(props);
    if (send) {
      const deliveries = await deliverPending(db, send);
      for (const result of deliveries) if (result.status === 'rejected') console.warn(result.reason.message);
    }
    for (const result of reviews) if (result.status === 'rejected') throw result.reason;
  } finally {
    lock.releaseLock();
  }
}

module.exports = { install, listQuestions, onSubmit, scheduledWork };
