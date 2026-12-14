import test from 'node:test';
import assert from 'node:assert/strict';
import workforce from '../functions/workforce.js';
import zalo from '../functions/zalo.js';
import spark from '../scripts/spark-operations.cjs';
import checklistResults from '../functions/checklist-results.js';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { monthRange, performanceRows } from '../js/workforce-report.js';
import { checklistEmbedUrl, checklistResponderUrl } from '../js/checklist-form-url.js';

const roster = [
  { code: 'NV01', name: 'Đỗ Hà', active: true },
  { code: 'NV02', name: 'Đỗ Hà', active: true },
  { code: 'NV03', name: 'Minh An', active: true },
];
const monday = '2027-01-04';

test('published shifts use stable codes and keep completed shifts during schedule changes', () => {
  const start = Date.parse('2027-01-04T00:00:00+07:00');
  const { items, unmatched } = workforce.checklistItems(monday, {
    '0C': [{ employeeCode: 'NV01', name: 'Đỗ Hà' }, { name: 'Đỗ Hà' }],
    '4T2': [{ name: 'Minh An' }],
  }, roster, {}, start);
  assert.deepEqual(unmatched, ['Đỗ Hà']);
  assert.equal(Object.keys(items).length, 2);
  const shift = workforce.matchChecklist(items, 'nv01', monday, 'C');
  assert.equal(shift.endsAt, Date.parse('2027-01-04T16:00:00+07:00'));
  assert.equal(workforce.nextCheckAt(items, start), shift.endsAt + 60000);
  assert.equal(workforce.shiftFor('Ca 2 tối'), 'T2');
  assert.equal(workforce.shiftFor('Ca Chiều'), 'C');
  assert.equal(workforce.shiftFor('Ca Tối'), 'T1');
  assert.equal(workforce.workWeek('2027-01-10'), monday);
  assert.equal(workforce.workWeek('2027-02-30'), null);

  const remaining = workforce.checklistItems(monday, {}, roster, items, shift.endsAt).items;
  assert.deepEqual(Object.values(remaining), [shift]);
});

test('monthly totals use actual shift dates and exclude shifts before the form was connected', () => {
  const december = monthRange('2026-12');
  assert.deepEqual(december, { firstWeek: '2026-11-30', firstDay: '2026-12-01', nextMonth: '2027-01-01' });
  const item = (date, submittedAt, startsAt = 3, endsAt = 4) =>
    ({ code: 'NV01', name: 'Đỗ Hà', date, startsAt, endsAt, submittedAt });
  const data = { checklists: [{ items: {
    first: { ...item('2026-12-04', 4), assessment: { completed: 2, incomplete: 1 } },
    late: item('2026-12-05', 5), missing: item('2026-12-06', null),
    earlier: item('2026-12-03', null, 1), other: item('2027-01-01', null),
    future: item('2026-12-18', null, 5, 12),
  } }], registrations: [{ employees: [{ ...roster[0], registered: true }, { ...roster[1], registered: false }] }] };
  const first = performanceRows(roster, data, december, 2, 10).find(row => row.code === 'NV01');
  assert.deepEqual(first, {
    code: 'NV01', name: 'Đỗ Hà', onTime: 1, late: 1, missing: 1, registered: 1, missedRegistration: 0,
    completed: 2, incomplete: 1,
  });
  const paused = performanceRows(roster, data, december, null, 10).find(row => row.code === 'NV01');
  assert.deepEqual(paused, { ...first, missing: 0 });
});

test('performance counts explicit answers and configured tasks while preserving all response text', () => {
  const grid = { label: 'Cuối ca', type: 'GRID', value: '', rows: [
    { label: 'Vệ sinh', value: 'Chưa hoàn thành' }, { label: 'Bàn giao', value: 'Đã làm' },
    { label: 'Tủ lạnh', value: 'Không áp dụng' },
  ] };
  const answers = [
    grid, { type: 'MULTIPLE_CHOICE', value: ' ĐẠT YÊU CẦU ' }, { type: 'LIST', value: 'Không' },
    { type: 'TEXT', value: 'Không đạt' }, { type: 'CHECKBOX', value: 'Đạt' },
    { type: 'CHECKBOX', value: 'Lau quầy', selected: ['Lau quầy'], requiredChoices: ['Lau quầy', 'Chốt sổ'] },
  ];
  assert.deepEqual(checklistResults.assessChecklist(answers), { completed: 3, incomplete: 2 });
  assert.match(checklistResults.describeAnswer(grid), /Tủ lạnh: Không áp dụng/);
});

test('only official Google Forms responder URLs can be embedded', () => {
  const response = 'https://docs.google.com/forms/d/e/a-demo_form/viewform';
  assert.equal(checklistEmbedUrl(response + '?resourcekey=needed&usp=share'), response + '?resourcekey=needed&embedded=true');
  assert.equal(checklistEmbedUrl(response), response + '?embedded=true');
  for (const url of ['https://docs.google.com/forms/d/a-demo_form/edit', 'https://docs.google.com.example.com/forms/d/demo/viewform',
    'https://docs.google.com/forms/d/demo/viewform?continue=http://other#fragment', 'https://example.com/form']) {
    assert.equal(checklistResponderUrl(url), null);
  }
});

test('Zalo message parts fit the API limit and preserve Vietnamese text and emoji', () => {
  const original = 'â'.repeat(1949) + '🍵\n' + 'Đã vệ sinh máy.\n'.repeat(400);
  const parts = zalo.splitMessage(original);
  assert.ok(parts.length > 1);
  assert.ok(parts.every(part => part.length <= 2000 && !/[\uD800-\uDBFF]$/.test(part)));
  assert.equal(parts.map(part => part.replace(/^\[\d+\/\d+\]\n/, '')).join(''), original);
});

test('the Spark worker polls regularly and checks near shift and registration boundaries', () => {
  const at = (day, clock) => Date.parse(day + 'T' + clock + ':30+07:00');
  assert.equal(spark.workSlot(at('2027-01-03', '12:02')), at('2027-01-03', '12:00') - 30000);
  assert.equal(spark.workSlot(at('2027-01-03', '14:31')), at('2027-01-03', '14:31') - 30000);
  assert.equal(spark.workSlot(at('2027-01-03', '16:01')), at('2027-01-03', '16:01') - 30000);
  assert.equal(spark.workSlot(at('2027-01-04', '00:01')), at('2027-01-04', '00:01') - 30000);
  assert.equal(spark.workSlot(at('2027-01-01', '18:31'), { enabled: true, openDay: 5, openTime: '18:30', closeDay: 1, closeTime: '00:00' }), at('2027-01-01', '18:31') - 30000);
});

test('the Apps Script bundle lists only the supplied Form without a Node runtime', async () => {
  const code = await readFile(new URL('../scripts/google-form-checklist.gs', import.meta.url), 'utf8');
  const log = [];
  const context = {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => key === 'MEDA_FORM_ID' ? 'demo_checklist_form' : null,
    }) },
    FormApp: { openById: id => {
      assert.equal(id, 'demo_checklist_form');
      return { getTitle: () => 'Checklist Mê Đá', getPublishedUrl: () => 'https://forms.gle/bcHCH4hJnaB5nGZ36',
        getItems: () => [{ getId: () => 101, getTitle: () => 'Mã nhân viên', getType: () => 'TEXT' }] };
    } },
    console: { log: value => log.push(value) },
  };
  runInNewContext(code, context);
  assert.equal(typeof context.medaInstall, 'function');
  assert.equal(typeof context.medaScheduledWork, 'function');
  context.medaListQuestions();
  assert.ok(log.some(value => value.includes('101 Mã nhân viên')));
});

test('the built Apps Script doGet/doPost proxies getUpdates, sendMessage, and captures webhook chats', async () => {
  const code = await readFile(new URL('../scripts/google-form-checklist.gs', import.meta.url), 'utf8');
  const scriptProps = new Map();
  const fetchCalls = [];
  let mockFetchImpl = () => ({ getResponseCode: () => 200, getContentText: () => '{}' });
  const fsDocs = new Map([
    ['meda_zalo_queue/q_emp_1', {
      name: 'projects/lichlammeda/databases/(default)/documents/meda_zalo_queue/q_emp_1',
      fields: {
        status: { stringValue: 'queued' },
        target: { stringValue: 'admin' },
        nextPart: { integerValue: '0' },
        attempts: { integerValue: '0' },
        nextAttemptAt: { integerValue: String(Date.now() - 1000) },
        parts: { arrayValue: { values: [{ stringValue: 'Checklist từ Firestore thật' }] } },
        fullText: { stringValue: 'Checklist từ Firestore thật' },
      },
    }],
  ]);

  const activeTriggers = [];
  let triggerSeq = 0;

  const context = {
    ScriptApp: {
      getOAuthToken: () => 'oauth-demo-token',
      getProjectTriggers: () => activeTriggers.map(t => ({
        getHandlerFunction: () => t.fn,
        getUniqueId: () => t.id,
        _meta: t,
      })),
      deleteTrigger: trigger => {
        const id = trigger.getUniqueId();
        const idx = activeTriggers.findIndex(t => t.id === id);
        if (idx >= 0) activeTriggers.splice(idx, 1);
      },
      newTrigger: fn => ({
        timeBased: () => ({
          everyMinutes: mins => ({
            create: () => activeTriggers.push({ id: 'trg_' + (++triggerSeq), fn, everyMinutes: mins }),
          }),
          after: ms => ({
            create: () => activeTriggers.push({ id: 'trg_' + (++triggerSeq), fn, afterMs: ms }),
          }),
        }),
      }),
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => (scriptProps.has(key) ? scriptProps.get(key) : null),
        setProperty: (key, val) => scriptProps.set(key, String(val)),
        setProperties: obj => Object.entries(obj).forEach(([k, v]) => scriptProps.set(k, String(v))),
        deleteProperty: key => scriptProps.delete(key),
      }),
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: text => ({
        _text: text,
        setMimeType() { return this; },
        getContent() { return this._text; },
      }),
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        if (url.endsWith(':runQuery')) {
          const req = JSON.parse(opts.payload || '{}').structuredQuery || {};
          const filter = req.where?.fieldFilter;
          const field = filter?.field?.fieldPath;
          const op = filter?.op;
          const val = filter?.value;
          const rows = [];
          for (const [k, doc] of fsDocs.entries()) {
            if (!k.startsWith('meda_zalo_queue/')) continue;
            const f = doc.fields || {};
            let match = true;
            if (field === 'status' && op === 'EQUAL') {
              match = f.status?.stringValue === val?.stringValue;
            } else if (field === 'nextAttemptAt' && op === 'LESS_THAN_OR_EQUAL') {
              const num = f.nextAttemptAt?.integerValue != null ? Number(f.nextAttemptAt.integerValue) : null;
              match = num !== null && num <= Number(val?.integerValue);
            }
            if (match) rows.push({ document: doc });
          }
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify(rows) };
        }
        if (url.includes('/meda_zalo_queue/')) {
          const docId = decodeURIComponent(url.split('/meda_zalo_queue/')[1].split('?')[0]);
          const method = String(opts?.method || 'get').toLowerCase();
          if (method === 'get') {
            const doc = fsDocs.get('meda_zalo_queue/' + docId);
            return {
              getResponseCode: () => (doc ? 200 : 404),
              getContentText: () => JSON.stringify(doc || { error: { status: 'NOT_FOUND' } }),
            };
          }
          if (method === 'patch') {
            const doc = fsDocs.get('meda_zalo_queue/' + docId);
            const patchFields = JSON.parse(opts.payload).fields;
            Object.assign(doc.fields, patchFields);
            return { getResponseCode: () => 200, getContentText: () => JSON.stringify(doc) };
          }
        }
        fetchCalls.push({ url, opts });
        return mockFetchImpl(url, opts);
      },
    },
    console: { log: () => {}, warn: () => {} },
  };
  runInNewContext(code, context);

  const post = body => JSON.parse(context.doPost({ postData: { contents: JSON.stringify(body) } }).getContent());

  assert.equal(typeof context.medaEnableZaloWorker, 'function');
  assert.equal(typeof context.medaRunCycleOnce, 'function');

  // 1. doGet health check (exposes only boolean readiness and worker status, never secrets)
  const getRes = JSON.parse(context.doGet({}).getContent());
  assert.equal(getRes.ok, true);
  assert.equal(getRes.data.service, 'meda-zalo-proxy');
  assert.equal(getRes.data.hasBotToken, false);
  assert.equal(getRes.data.hasChatId, false);
  assert.equal(getRes.data.worker.enabled, false);
  assert.equal(getRes.data.worker.triggerCount, 0);

  // 2. Incoming Zalo Webhook push auto-captures chat ID without requiring secret
  scriptProps.set('MEDA_WEBHOOK_SECRET', 'my-secret');
  const whRes = post({
    event_name: 'message.text.received',
    message: {
      chat: { id: 'wh_group_77', chat_type: 'GROUP', title: 'Ca Mê Đá' },
      from: { id: 'wh_user_1', display_name: 'Huy' },
      text: 'Xin chào bot',
    },
  });
  assert.equal(whRes.ok, true);
  assert.equal(whRes.data.captured, 1);

  // 3. getUpdates handles single-object result from Zalo API
  mockFetchImpl = () => ({
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({
      ok: true,
      result: {
        message: {
          chat: { id: 'z_admin_11', chat_type: 'PRIVATE' },
          from: { id: 'z_admin_11', display_name: 'Admin Lan' },
          text: 'test',
        },
      },
    }),
  });
  const updRes = post({
    action: 'getUpdates',
    secret: 'my-secret',
    apiEndpoint: 'https://bot-api.zaloplatforms.com/bot{TOKEN}/sendMessage',
    botToken: 'bot555:TOKEN',
  });
  assert.equal(updRes.ok, true);
  assert.equal(fetchCalls[0].url, 'https://bot-api.zaloplatforms.com/bot555:TOKEN/getUpdates');
  assert.equal(JSON.parse(fetchCalls[0].opts.payload).timeout, 5);
  assert.ok(updRes.data.chats.some(c => c.id === 'z_admin_11' && c.type === 'private'));
  assert.ok(updRes.data.chats.some(c => c.id === 'wh_group_77' && c.type === 'group'));

  // 4. getUpdates conflict (409 webhook enabled) falls back cleanly to captured webhook chats
  mockFetchImpl = () => ({
    getResponseCode: () => 409,
    getContentText: () => JSON.stringify({ ok: false, error_code: 409, description: "Conflict: can't use getUpdates while webhook is set" }),
  });
  const conflictRes = post({
    action: 'getUpdates',
    secret: 'my-secret',
    botToken: '555:TOKEN',
  });
  assert.equal(conflictRes.ok, true);
  assert.equal(conflictRes.data.webhookConflict, true);
  assert.ok(conflictRes.data.chats.length >= 2);

  // 5. sendMessage validates against 'admin' and sends real chat_id
  const invalidSend = post({
    action: 'sendMessage',
    secret: 'my-secret',
    botToken: '555:TOKEN',
    chat_id: 'admin',
    text: 'Test',
  });
  assert.equal(invalidSend.ok, false);
  assert.equal(invalidSend.status, 400);

  mockFetchImpl = () => ({
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({ ok: true, result: { message_id: 'm1' } }),
  });
  const sendRes = post({
    action: 'sendMessage',
    secret: 'my-secret',
    botToken: '555:TOKEN',
    chat_id: 'z_admin_11',
    text: 'Xin chào từ proxy',
  });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.sentParts, 1);
  assert.equal(fetchCalls.at(-1).url, 'https://bot-api.zaloplatforms.com/bot555:TOKEN/sendMessage');
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.payload), { chat_id: 'z_admin_11', text: 'Xin chào từ proxy' });

  // 6. syncConfig saves Zalo credentials into Script Properties and rejects 'admin'
  const badSync = post({
    action: 'syncConfig',
    secret: 'my-secret',
    botToken: 'bot555:TOKEN',
    adminChatId: 'admin',
  });
  assert.equal(badSync.ok, false);
  assert.equal(badSync.status, 400);

  const okSync = post({
    action: 'syncConfig',
    secret: 'my-secret',
    botToken: 'bot555:NewToken',
    apiEndpoint: 'https://bot-api.zaloplatforms.com/bot{TOKEN}/sendMessage',
    adminChatId: 'z_new_admin',
    groupChatId: '',
  });
  assert.equal(okSync.ok, true);
  assert.equal(scriptProps.get('ZALO_BOT_TOKEN'), '555:NewToken');
  assert.equal(scriptProps.get('ZALO_ADMIN_CHAT_ID'), 'z_new_admin');
  assert.equal(scriptProps.has('ZALO_GROUP_CHAT_ID'), false);

  // 7. flushQueue delivers real Firestore queue doc without secret (ignores forged text in body) and deduplicates second flush
  mockFetchImpl = () => ({
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({ ok: true, result: { message_id: 'm_flush_1' } }),
  });
  const flushRes = post({
    action: 'flushQueue',
    queueDocId: 'q_emp_1',
    text: 'Nội dung giả mạo từ client',
  });
  assert.equal(flushRes.ok, true);
  assert.equal(flushRes.data.delivered, 1);
  assert.equal(fetchCalls.at(-1).url, 'https://bot-api.zaloplatforms.com/bot555:NewToken/sendMessage');
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.payload), {
    chat_id: 'z_new_admin',
    text: 'Checklist từ Firestore thật',
  });
  assert.equal(fsDocs.get('meda_zalo_queue/q_emp_1').fields.status.stringValue, 'sent');

  const secondFlush = post({ action: 'flushQueue', queueDocId: 'q_emp_1' });
  assert.equal(secondFlush.ok, true);
  assert.equal(secondFlush.data.delivered, 0);
  assert.equal(secondFlush.data.skipped, 1);

  const getAfter = JSON.parse(context.doGet({}).getContent());
  assert.equal(getAfter.data.hasBotToken, true);
  assert.equal(getAfter.data.hasChatId, true);
  // syncConfig automatically activated a single 5-minute 24/7 trigger without duplicating
  assert.equal(getAfter.data.worker.enabled, true);
  assert.equal(getAfter.data.worker.intervalMinutes, 5);
  assert.equal(getAfter.data.worker.triggerCount, 1);

  // 8. workerControl enforces secret, disables, enables without duplicates, and runNow flushes due docs + queues one-shot cycle
  const unauthCtrl = post({ action: 'workerControl', mode: 'disable' });
  assert.equal(unauthCtrl.ok, false);
  assert.equal(unauthCtrl.status, 403);

  const disableCtrl = post({ action: 'workerControl', mode: 'disable', secret: 'my-secret' });
  assert.equal(disableCtrl.ok, true);
  assert.equal(disableCtrl.data.worker.enabled, false);
  assert.equal(disableCtrl.data.worker.triggerCount, 0);

  const enableCtrl1 = post({ action: 'workerControl', mode: 'enable', secret: 'my-secret' });
  assert.equal(enableCtrl1.ok, true);
  assert.equal(enableCtrl1.data.worker.enabled, true);
  assert.equal(enableCtrl1.data.worker.triggerCount, 1);
  assert.equal(enableCtrl1.data.worker.intervalMinutes, 5);
  assert.equal(activeTriggers.filter(t => t.fn === 'medaScheduledWork').length, 1);
  assert.equal(activeTriggers.filter(t => t.fn === 'medaRunCycleOnce').length, 1);

  const enableCtrl2 = post({ action: 'workerControl', mode: 'enable', secret: 'my-secret' });
  assert.equal(enableCtrl2.data.worker.triggerCount, 1);

  fsDocs.set('meda_zalo_queue/q_emp_2', {
    name: 'projects/lichlammeda/databases/(default)/documents/meda_zalo_queue/q_emp_2',
    fields: {
      status: { stringValue: 'queued' },
      target: { stringValue: 'admin' },
      nextPart: { integerValue: '0' },
      attempts: { integerValue: '0' },
      nextAttemptAt: { integerValue: String(Date.now() - 1000) },
      parts: { arrayValue: { values: [{ stringValue: 'Tin chờ quét ngay' }] } },
      fullText: { stringValue: 'Tin chờ quét ngay' },
    },
  });
  const runNowCtrl = post({ action: 'workerControl', mode: 'runNow', secret: 'my-secret', force: false });
  assert.equal(runNowCtrl.ok, true);
  assert.equal(runNowCtrl.data.flushed.delivered, 1);
  assert.equal(runNowCtrl.data.scheduledCycle, true);
  assert.equal(fsDocs.get('meda_zalo_queue/q_emp_2').fields.status.stringValue, 'sent');
});
