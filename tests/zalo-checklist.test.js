import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import cycle from '../functions/cycle.js';
import scheduling from '../functions/scheduling.js';
import zalo from '../functions/zalo.js';
import workforce from '../functions/workforce.js';
import checklist from '../functions/checklist.js';
import spark from '../scripts/spark-operations.cjs';
import firestoreRest from '../scripts/firestore-rest.cjs';
import {
  DEFAULT_CHECKLIST_TEMPLATES,
  cloneDefaultTemplates,
  normalizeTemplates,
  assessWebAnswers,
  extractStructuredFields,
  buildAnswersList,
  evaluateSubmissionTimeliness,
  shiftStartMs,
  shiftOpenDeadlineMs,
  guessCurrentShift,
  shiftDeadlineMs,
  isLowStockWarning,
} from '../js/checklist-templates.js';
import {
  DEFAULT_ZALO_PUBLIC,
  DEFAULT_ZALO_API_ENDPOINT,
  normalizeZaloPublic,
  normalizeZaloOperations,
  normalizeBotToken,
  validateChatId,
  resolveZaloBaseUrl,
  resolveZaloEndpoint,
  resolveGetUpdatesUrl,
  resolveZaloRecipients,
  parseZaloUpdatesPayload,
  fetchZaloUpdatesViaProxy,
  flushZaloQueueViaRelay,
  fetchZaloWorkerStatus,
  controlZaloWorker,
  formatZaloMessage,
  splitMessage,
  dispatchZaloNotification,
} from '../js/zalo-flow.js';
import {
  DAU_CA_HEADERS,
  CUOI_CA_HEADERS,
  PERFORMANCE_HEADERS,
  submissionToDauCaRow,
  submissionToCuoiCaRow,
  performanceToSheetRow,
  parseSheetId,
  toCsvContent,
  syncToGoogleSheetWebhook,
  triggerAutoSheetSync,
} from '../js/sheets-export.js';
import {
  LEADER_EVAL_HEADERS,
  evaluateLeaderShift,
  formatCompliancePct,
  leaderEvalToSheetRow,
  summarizeLeaderEvaluations,
  buildDailyShiftRoster,
  findMatchingEvaluation,
} from '../js/leader-evaluation.js';
import { DAILY_CUPS_KPI, DAILY_SEEDING_KPI, monthRange, performanceSummaryRows, dailyPerformanceRows } from '../js/workforce-report.js';
import {
  INITIAL_ZALO_VERIFY_HASH,
  deriveVaultDocId,
  deriveVerifyHash,
  validateNewPasscode,
  unlockZaloVault,
  changeZaloVaultPasscode,
} from '../js/zalo-vault.js';

function createMemoryDb(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, structuredClone(v)]));
  let seq = 0;
  function makeSnap(ref, data) {
    return {
      ref,
      id: ref.id,
      exists: data !== undefined,
      updateTime: { seconds: 1000, nanoseconds: 0, toMillis: () => 1000000 },
      data: () => (data !== undefined ? structuredClone(data) : undefined),
      get: field => data?.[field],
    };
  }
  function makeRef(path) {
    const id = path.split('/').pop();
    return {
      path,
      id,
      async get() {
        return makeSnap(this, store.get(path));
      },
    };
  }
  function makeQuery(name, filters = []) {
    return {
      where(field, op, value) {
        return makeQuery(name, [...filters, { field, op, value }]);
      },
      orderBy() { return this; },
      limit() { return this; },
      async get() {
        const docs = [];
        for (const [k, v] of store.entries()) {
          if (!k.startsWith(name + '/')) continue;
          const ok = filters.every(({ field, op, value }) => {
            const cur = v?.[field];
            if (op === '<=') return Number.isFinite(cur) && cur <= value;
            if (op === '>=') return Number.isFinite(cur) && cur >= value;
            if (op === '==') return cur === value;
            return true;
          });
          if (ok) docs.push(makeSnap(makeRef(k), v));
        }
        return { docs, empty: docs.length === 0 };
      },
    };
  }
  return {
    store,
    doc: path => makeRef(path),
    collection: name => ({
      ...makeQuery(name),
      doc: id => makeRef(name + '/' + (id || 'auto_' + (++seq))),
    }),
    async getAll(...refs) {
      return Promise.all(refs.map(ref => ref.get()));
    },
    async runTransaction(apply) {
      const writes = [];
      const tx = {
        get: target => target.get(),
        getAll: (...refs) => Promise.all(refs.map(ref => ref.get())),
        set: (ref, val) => writes.push(() => store.set(ref.path, structuredClone(val))),
        create: (ref, val) => writes.push(() => {
          if (store.has(ref.path)) throw new Error('already exists: ' + ref.path);
          store.set(ref.path, structuredClone(val));
        }),
        update: (ref, fields) => writes.push(() => {
          const prev = store.get(ref.path) || {};
          store.set(ref.path, { ...prev, ...structuredClone(fields) });
        }),
        delete: ref => writes.push(() => store.delete(ref.path)),
      };
      const result = await apply(tx);
      for (const w of writes) w();
      return result;
    },
  };
}

test('Google Form checklist templates replicate Dau Ca and Cuoi Ca / Kiem Ke / Seeding accurately', () => {
  assert.equal(DEFAULT_CHECKLIST_TEMPLATES.length, 2);
  const [dauCa, cuoiCa] = cloneDefaultTemplates();
  assert.equal(dauCa.id, 'dau_ca');
  assert.equal(dauCa.dueMode, 'start+30m');
  assert.equal(dauCa.items.filter(i => i.type === 'status').length, 6);
  assert.equal(dauCa.items.filter(i => i.type === 'photo').length, 3);

  assert.equal(cuoiCa.id, 'cuoi_ca');
  assert.equal(cuoiCa.dueMode, 'end');
  assert.equal(cuoiCa.items.filter(i => i.type === 'status').length, 5);
  assert.ok(cuoiCa.items.some(i => i.fieldKey === 'lowStockAlert'));
  assert.ok(cuoiCa.items.some(i => i.fieldKey === 'seedingCount' && i.type === 'number'));
  assert.ok(cuoiCa.items.some(i => i.fieldKey === 'seedingChannels' && i.type === 'multi'));

  const normalized = normalizeTemplates([
    { id: 'bad id!', title: '  Ca đặc biệt  ', shifts: ['C', 'INVALID'], items: [{ label: 'Kiểm máy', type: 'status' }] },
  ]);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].id, 'bad_id_');
  assert.deepEqual(normalized[0].shifts, ['C']);
  assert.equal(normalizeTemplates([]).length, 2);
});

test('30-minute open-shift rule marks on-time vs late and extracts structured fields', () => {
  const start = shiftStartMs('2027-01-04', 'C');
  const due = shiftOpenDeadlineMs('2027-01-04', 'C', 30);
  assert.equal(start, Date.parse('2027-01-04T14:00:00+07:00'));
  assert.equal(due, Date.parse('2027-01-04T14:30:00+07:00'));

  assert.deepEqual(
    evaluateSubmissionTimeliness({ reportType: 'dau_ca', date: '2027-01-04', shift: 'C', submittedAt: due }),
    { dueAtMs: due, status: 'on-time', lateMinutes: 0 },
  );
  assert.deepEqual(
    evaluateSubmissionTimeliness({ reportType: 'dau_ca', date: '2027-01-04', shift: 'C', submittedAt: due + 12 * 60000 }),
    { dueAtMs: due, status: 'late', lateMinutes: 12 },
  );

  const [dauCa, cuoiCa] = cloneDefaultTemplates();
  const dauCaValues = {
    dc_1: { status: 'Đạt' },
    dc_2: { status: 'Chưa hoàn thành', note: 'Quên bật đèn khu 2' },
    dc_photo_room: { dataUrl: 'data:image/jpeg;base64,AAAA' },
    dc_photo_counter: { note: 'Đã gửi Zalo' },
  };
  assert.deepEqual(assessWebAnswers(dauCa.items, dauCaValues), { completed: 3, incomplete: 2 });

  const cuoiCaValues = {
    cc_1: { status: 'Đạt' },
    cc_alert: { value: 'Sữa đặc còn 1 hộp, Soda còn 2 lon' },
    cc_seed_count: { value: '4' },
    cc_seed_channels: { selected: ['Group Facebook', 'TikTok'] },
    cc_seed_links: { value: 'https://facebook.com/post/1' },
  };
  const extracted = extractStructuredFields(cuoiCa, cuoiCaValues);
  assert.equal(extracted.seedingCount, 4);
  assert.equal(isLowStockWarning(extracted.lowStockAlert), true);
  assert.equal(isLowStockWarning('Đầy đủ'), false);
  const answers = buildAnswersList(cuoiCa, cuoiCaValues, 'Giao ca ổn');
  assert.equal(answers.at(-1).label, 'Ghi chú chung cuối phiếu');

  assert.equal(guessCurrentShift(new Date('2027-01-04T15:00:00+07:00')), 'C');
  assert.equal(guessCurrentShift(new Date('2027-01-04T19:00:00+07:00')), 'T1');
  assert.equal(guessCurrentShift(new Date('2027-01-04T21:00:00+07:00')), 'T2');
  assert.equal(shiftDeadlineMs('2027-01-04', 'C'), Date.parse('2027-01-04T16:00:00+07:00'));
});

test('reviewMissingChecklists emits 30m overdue open alerts and skips employees who submitted on web', async () => {
  const start = Date.parse('2027-01-04T00:00:00+07:00');
  const shiftStart = Date.parse('2027-01-04T14:00:00+07:00');
  const openCheckDue = shiftStart + 31 * 60000;
  const roster = [
    { code: 'NV01', name: 'Đỗ Hà', active: true },
    { code: 'NV02', name: 'Minh An', active: true },
  ];
  const { items } = workforce.checklistItems('2027-01-04', {
    '0C': [{ employeeCode: 'NV01', name: 'Đỗ Hà' }, { employeeCode: 'NV02', name: 'Minh An' }],
  }, roster, {}, start);

  const db = createMemoryDb({
    'meda_operations/checklist': { formId: 'f1', activatedAt: start, matchingEnabled: true },
    'meda_checklist_weeks/2027-01-04': {
      week: '2027-01-04',
      items,
      nextCheckAt: workforce.nextCheckAt(items, start),
      nextOpenCheckAt: workforce.nextOpenCheckAt(items, start),
    },
    'meda_checklist_submissions/web_1': {
      reportType: 'dau_ca',
      employee: 'Đỗ Hà',
      matchedCode: 'NV01',
      date: '2027-01-04',
      shift: 'C',
      submittedAt: shiftStart + 10 * 60000,
    },
  });

  await workforce.reviewMissingChecklists(db, openCheckDue);
  const queueMsgs = [...db.store.entries()]
    .filter(([k]) => k.startsWith('meda_zalo_queue/'))
    .map(([, v]) => v);
  assert.equal(queueMsgs.length, 1);
  assert.match(queueMsgs[0].fullText, /ĐẦU CA muộn quá 30 phút/);
  assert.match(queueMsgs[0].fullText, /Minh An \(NV02\)/);
  assert.doesNotMatch(queueMsgs[0].fullText, /NV01/);
});

test('Google Sheet row formatters, CSV builder, and performance scoring work together', () => {
  assert.equal(parseSheetId('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_12345/edit#gid=0'), '1AbCdEfGhIjKlMnOpQrStUvWxYz_12345');
  assert.equal(parseSheetId('invalid'), null);

  const month = '2027-01';
  const range = monthRange(month);
  const staff = [
    { code: 'NV01', name: 'Đỗ Hà', active: true },
    { code: 'NV02', name: 'Minh An', active: true },
  ];
  const submissions = [
    {
      id: 'sub1',
      reportType: 'dau_ca',
      employee: 'Đỗ Hà',
      matchedCode: 'NV01',
      date: '2027-01-04',
      shift: 'C',
      submittedAt: Date.parse('2027-01-04T14:40:00+07:00'),
      status: 'late',
      lateMinutes: 10,
      assessment: { completed: 9, incomplete: 0 },
      structured: { openCheckin: 'Đạt' },
      photos: [{ label: 'Phòng học', dataUrl: 'https://drive.google.com/open?id=abc' }],
    },
    {
      id: 'sub2',
      reportType: 'cuoi_ca',
      employee: 'Minh An',
      matchedCode: 'NV02',
      date: '2027-01-04',
      shift: 'C',
      submittedAt: Date.parse('2027-01-04T15:55:00+07:00'),
      status: 'on-time',
      seedingCount: 5,
      lowStockAlert: 'Soda còn 2 lon',
      assessment: { completed: 6, incomplete: 0 },
      structured: { waterStock: 'Soda: 2 lon', seedingChannels: ['TikTok'], seedingLinks: 'https://tiktok.com/1' },
    },
  ];
  const dauRow = submissionToDauCaRow(submissions[0]);
  assert.equal(dauRow.length, DAU_CA_HEADERS.length);
  assert.match(dauRow[6], /Muộn quá 30p/);
  const cuoiRow = submissionToCuoiCaRow(submissions[1]);
  assert.equal(cuoiRow.length, CUOI_CA_HEADERS.length);
  assert.equal(cuoiRow[19], 5);

  const summary = performanceSummaryRows(staff, { checklists: [], registrations: [], submissions }, range, null);
  const ha = summary.find(r => r.code === 'NV01');
  const an = summary.find(r => r.code === 'NV02');
  assert.equal(ha.openLate, 1);
  assert.equal(ha.totalLateMinutes, 10);
  assert.equal(ha.score, 71);
  assert.equal(ha.grade, 'Cần cải thiện'); // (50 * 0.20 + 100 * 0.15) / 0.35 = 71
  assert.equal(an.seedingCount, 5);
  assert.equal(an.score, 100);
  assert.equal(an.grade, 'Xuất sắc');

  const perfRow = performanceToSheetRow(month, an);
  assert.equal(perfRow.length, PERFORMANCE_HEADERS.length);
  assert.equal(perfRow[1], 'TỔNG THÁNG 2027-01');
  const csv = toCsvContent(PERFORMANCE_HEADERS, [perfRow]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /Minh An/);
});

test('Zalo flow formats all event types, chunks safely, and handles queue/webhook dispatch', async () => {
  const pub = { ...DEFAULT_ZALO_PUBLIC, siteUrl: 'https://meda.example/' };
  const opened = formatZaloMessage('window-opened', {
    week: '2027-01-04',
    opensAt: Date.parse('2027-01-02T00:00:00+07:00'),
    deadline: Date.parse('2027-01-04T00:00:00+07:00'),
    per: 2,
  }, pub);
  assert.match(opened, /MỞ ĐƠN ĐĂNG KÝ/);
  assert.match(opened, /2027-01-04/);

  const checklistMsg = formatZaloMessage('checklist', {
    templateTitle: 'Báo cáo ĐẦU CA',
    reportType: 'dau_ca',
    employee: 'Minh An',
    matchedCode: 'NV03',
    date: '2027-01-04',
    shift: 'T2',
    submittedAt: Date.parse('2027-01-04T20:45:00+07:00'),
    status: 'late',
    lateMinutes: 15,
    assessment: { completed: 8, incomplete: 1 },
    photos: [{ label: 'Quầy' }],
    answers: [{ label: 'Check-in', value: 'Đạt' }],
  }, pub);
  assert.match(checklistMsg, /MUỘN QUÁ 30 PHÚT \(\+15p\)/);
  assert.match(checklistMsg, /1 ảnh chụp thực tế/);

  const longParts = splitMessage('Dòng kiểm tra Zalo.\n'.repeat(250));
  assert.ok(longParts.length > 1);
  assert.ok(longParts.every(p => p.length <= 2000));

  const queued = [];
  const mockApi = {
    enqueueZaloMessage: async (entry, dedupId) => {
      queued.push({ entry, dedupId });
      return dedupId || 'doc-1';
    },
    updateZaloQueueItem: async () => {},
  };

  const disabledRes = await dispatchZaloNotification(mockApi, {
    eventType: 'checklist',
    text: checklistMsg,
    publicConfig: { ...pub, events: { ...pub.events, checklistSubmitted: false } },
  });
  assert.equal(disabledRes.skipped, true);
  assert.equal(queued.length, 0);

  const queuedRes = await dispatchZaloNotification(mockApi, {
    eventType: 'checklist',
    target: 'admin',
    title: 'Báo cáo ĐẦU CA',
    text: checklistMsg,
    dedupId: 'cl_1',
    owner: 'uid-1',
    publicConfig: pub,
  });
  assert.equal(queuedRes.queued, true);
  assert.equal(queuedRes.docId, 'cl_1');

  const serverEntry = zalo.queueEntry('Xin chào', 1000, { eventType: 'window-opened', target: 'both', title: 'Mở đơn' });
  assert.equal(serverEntry.status, 'queued');
  assert.equal(serverEntry.eventType, 'window-opened');
});

test('workweek covers Monday through Friday and Zalo API + Chat ID helpers resolve and dispatch', async () => {
  assert.deepEqual(scheduling.DAY_NAMES, ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6']);
  const { result } = scheduling.buildSchedule([{ id: 'r1', name: 'An', slots: { '0C': true, '4T2': true }, ts: 1 }], 2);
  assert.equal(result.length, 5);
  assert.equal(result[4][2][0].name, 'An');

  // After Friday 23:59:59 -> Saturday 00:00 opens next week automatically
  const friEnd = new Date('2027-01-01T23:59:59+07:00');
  const satStart = new Date('2027-01-02T00:00:00+07:00');
  assert.equal(cycle.activeMonday(friEnd), '2026-12-28');
  assert.equal(cycle.activeMonday(satStart), '2027-01-04');

  // Zalo API token, endpoint & Chat ID resolution
  const ops = normalizeZaloOperations({
    apiType: 'zalo-bot',
    botToken: '12345:TokenABC',
    apiEndpoint: DEFAULT_ZALO_API_ENDPOINT,
    adminChatId: 'chat_admin_99',
    groupChatId: 'chat_group_88',
  });
  assert.equal(
    resolveZaloEndpoint(ops.apiEndpoint, ops.botToken),
    'https://bot-api.zaloplatforms.com/bot12345:TokenABC/sendMessage',
  );
  assert.equal(
    resolveGetUpdatesUrl(ops.apiEndpoint, ops.botToken),
    'https://bot-api.zaloplatforms.com/bot12345:TokenABC/getUpdates',
  );
  assert.deepEqual(resolveZaloRecipients(ops, 'both'), ['chat_admin_99', 'chat_group_88']);

  // Direct API delivery using mocked global fetch
  const fetchCalls = [];
  const updates = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  try {
    const res = await dispatchZaloNotification({
      enqueueZaloMessage: async () => 'z_direct_1',
      updateZaloQueueItem: async (id, patch) => updates.push({ id, patch }),
    }, {
      eventType: 'test',
      target: 'both',
      text: 'Xin chào Zalo',
      isAdmin: true,
      manual: true,
      publicConfig: DEFAULT_ZALO_PUBLIC,
      opsConfig: ops,
    });
    assert.equal(res.delivered, true);
    assert.equal(res.mode, 'direct-api');
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[0].url, 'https://bot-api.zaloplatforms.com/bot12345:TokenABC/sendMessage');
    assert.equal(fetchCalls[0].body.chat_id, 'chat_admin_99');
    assert.equal(fetchCalls[1].body.chat_id, 'chat_group_88');
    assert.equal(updates[0].patch.status, 'sent');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('changeCycle supports admin autoSchedule edits, applyToCurrent, and worker rollover notifications', async () => {
  const week1 = '2027-01-04';
  const db = createMemoryDb({
    'meda/config': cycle.defaultSettings(week1, 2),
  });

  await cycle.changeCycle(db, {
    expectedWeek: week1,
    autoSchedule: { enabled: true, openDay: 5, openTime: '19:00', closeDay: 1, closeTime: '09:00' },
    applyToCurrent: true,
  });
  const afterEdit = db.store.get('meda/config');
  assert.equal(afterEdit.opensAtMs, Date.parse('2027-01-01T19:00:00+07:00'));
  assert.equal(afterEdit.deadlineMs, Date.parse('2027-01-04T09:00:00+07:00'));
  assert.equal(afterEdit.nextCycle.week, '2027-01-11');

  await cycle.changeCycle(db, {
    expectedWeek: week1,
    autoSchedule: { enabled: false, openDay: 5, openTime: '19:00', closeDay: 1, closeTime: '09:00' },
  });
  const satAfter = Date.parse('2027-01-09T10:00:00+07:00');
  await spark.maintainRegistrationWindow(db, satAfter, null);
  assert.equal(db.store.get('meda/config').week, week1);

  await cycle.changeCycle(db, {
    expectedWeek: week1,
    autoSchedule: { enabled: true, openDay: 6, openTime: '00:00', closeDay: 1, closeTime: '00:00' },
  });
  const result = await spark.maintainRegistrationWindow(db, satAfter, null);
  assert.equal(result.config.week, '2027-01-11');
  const queueDocs = [...db.store.entries()].filter(([k]) => k.startsWith('meda_zalo_queue/')).map(([, v]) => v);
  assert.ok(queueDocs.some(d => d.eventType === 'window-opened' && d.target === 'both' && d.status === 'queued'));

  const sentList = [];
  const docPath = [...db.store.keys()].find(k => k.startsWith('meda_zalo_queue/'));
  await zalo.deliverMessage(db, db.doc(docPath), async (text, entry) => {
    sentList.push({ text, target: entry.target });
  }, satAfter + 1000);
  assert.equal(sentList.length, 1);
  assert.equal(db.store.get(docPath).status, 'sent');
});

test('Zalo URL normalization, Chat ID validation, update parsing, and text/plain proxy calls', async () => {
  assert.equal(normalizeBotToken('bot12345:AbCd'), '12345:AbCd');
  assert.equal(normalizeBotToken(' 12345:AbCd '), '12345:AbCd');

  // Template with {TOKEN}, full URL, duplicate slashes, and duplicate /botbot prefix
  assert.equal(
    resolveZaloBaseUrl('https://bot-api.zaloplatforms.com//bot{TOKEN}//sendMessage/', 'bot999:XYZ'),
    'https://bot-api.zaloplatforms.com/bot999:XYZ',
  );
  assert.equal(
    resolveZaloEndpoint('https://bot-api.zaloplatforms.com/botbot999:XYZ/getUpdates/', ''),
    'https://bot-api.zaloplatforms.com/bot999:XYZ/sendMessage',
  );
  assert.equal(
    resolveGetUpdatesUrl('https://bot-api.zaloplatforms.com/bot999:XYZ/', ''),
    'https://bot-api.zaloplatforms.com/bot999:XYZ/getUpdates',
  );
  assert.equal(resolveZaloEndpoint(DEFAULT_ZALO_API_ENDPOINT, ''), null);
  assert.equal(resolveZaloEndpoint('https://my-hook.example.com/notify//', ''), 'https://my-hook.example.com/notify/');

  // Reject autofill/invalid chat IDs and accept valid Zalo chat IDs
  assert.equal(validateChatId('').valid, false);
  assert.equal(validateChatId('admin').valid, false);
  assert.equal(validateChatId('ADMIN').valid, false);
  assert.equal(validateChatId('user').valid, false);
  assert.equal(validateChatId('bad id with spaces').valid, false);
  assert.equal(validateChatId('4a8b9c12d3e4').valid, true);
  assert.deepEqual(resolveZaloRecipients({ adminChatId: 'admin', groupChatId: 'grp_99' }, 'both'), ['grp_99']);

  // Parse both single-object result and array result and proxy chats
  const singleObjChats = parseZaloUpdatesPayload({
    ok: true,
    result: {
      message: {
        chat: { id: 'u_101', chat_type: 'PRIVATE' },
        from: { id: 'u_101', display_name: 'Quản lý Huy' },
        text: 'hello bot',
      },
    },
  });
  assert.deepEqual(singleObjChats, [
    { id: 'u_101', name: 'Quản lý Huy', type: 'private', lastText: 'hello bot' },
  ]);

  const arrayChats = parseZaloUpdatesPayload({
    ok: true,
    result: [
      { message: { chat: { id: 'u_101', chat_type: 'PRIVATE' }, from: { display_name: 'Huy' }, text: 'hi' } },
      { message: { chat: { id: 'g_202', chat_type: 'GROUP', title: 'Nhóm Mê Đá' }, text: 'lịch tuần' } },
      { message: { chat: { id: 'u_101', chat_type: 'PRIVATE' }, from: { display_name: 'Huy' }, text: 'hi 2' } },
    ],
  });
  assert.equal(arrayChats.length, 2);
  assert.deepEqual(arrayChats[1], { id: 'g_202', name: 'Nhóm Mê Đá', type: 'group', lastText: 'lịch tuần' });

  // Verify text/plain;charset=utf-8 header for getUpdates, sendMessage, and sync-sheet proxy calls
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    if (calls.length === 1) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, status: 200, data: { chats: arrayChats, source: 'getUpdates' }, error: null }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, status: 200, data: { sentParts: 1 }, error: null }),
      json: async () => ({ ok: true, added: 0 }),
    };
  };
  try {
    const proxyRes = await fetchZaloUpdatesViaProxy({
      webhookUrl: 'https://script.google.com/macros/s/demo-deploy/exec',
      apiEndpoint: DEFAULT_ZALO_API_ENDPOINT,
      botToken: 'bot999:XYZ',
    });
    assert.equal(proxyRes.ok, true);
    assert.equal(proxyRes.chats.length, 2);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers['Content-Type'], 'text/plain;charset=utf-8');
    assert.equal(calls[0].body.action, 'getUpdates');
    assert.equal(calls[0].body.botToken, '999:XYZ');

    const sendRes = await dispatchZaloNotification({
      enqueueZaloMessage: async () => 'proxy_doc_1',
      updateZaloQueueItem: async () => {},
    }, {
      eventType: 'test',
      target: 'admin',
      text: 'Kiểm tra proxy',
      isAdmin: true,
      manual: true,
      publicConfig: DEFAULT_ZALO_PUBLIC,
      opsConfig: {
        apiType: 'zalo-bot',
        deliveryMode: 'direct-with-queue',
        webhookUrl: 'https://script.google.com/macros/s/demo-deploy/exec',
        botToken: 'bot999:XYZ',
        adminChatId: 'u_101',
      },
    });
    assert.equal(sendRes.delivered, true);
    assert.equal(sendRes.mode, 'webhook');
    assert.equal(calls[1].headers['Content-Type'], 'text/plain;charset=utf-8');
    assert.equal(calls[1].body.action, 'sendMessage');
    assert.equal(calls[1].body.chat_id, 'u_101');

    await syncToGoogleSheetWebhook('https://script.google.com/macros/s/demo-deploy/exec', '', {
      sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz_12345',
      month: '2027-01',
      submissions: [],
      performanceRows: [],
    });
    assert.equal(calls[2].headers['Content-Type'], 'text/plain;charset=utf-8');
    assert.equal(calls[2].body.action, 'sync-sheet');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Zalo SHA-256 vault initializes securely, blocks wrong passcodes, and rotates config without data loss', async () => {
  assert.match(INITIAL_ZALO_VERIFY_HASH, /^[a-f0-9]{64}$/);
  const demoCode = 'DemoVaultPass_99';
  const [docId, verifyHash] = await Promise.all([deriveVaultDocId(demoCode), deriveVerifyHash(demoCode)]);
  assert.match(docId, /^[a-f0-9]{64}$/);
  assert.match(verifyHash, /^[a-f0-9]{64}$/);
  assert.notEqual(docId, verifyHash);

  assert.equal(validateNewPasscode('short').valid, false);
  assert.equal(validateNewPasscode('has space 123').valid, false);
  assert.equal(validateNewPasscode('ValidPass_123').valid, true);

  const vaultStore = new Map();
  let metaDoc = null;
  const mockApi = {
    getZaloVault: async id => ({ exists: vaultStore.has(id), data: vaultStore.get(id) || null }),
    getZaloVaultMeta: async () => ({ exists: Boolean(metaDoc), data: metaDoc }),
    initZaloVault: async (id, ops) => {
      if (metaDoc) throw new Error('already initialized');
      vaultStore.set(id, structuredClone(ops));
      metaDoc = { initialized: true, updatedAt: Date.now() };
    },
    saveZaloVault: async (id, ops) => {
      vaultStore.set(id, structuredClone(ops));
    },
    rotateZaloVault: async (oldId, newId, ops) => {
      assert.equal(vaultStore.has(oldId), true);
      vaultStore.delete(oldId);
      vaultStore.set(newId, structuredClone(ops));
    },
  };

  // Wrong code before init is rejected
  const badInit = await unlockZaloVault(mockApi, 'WrongPasscode_123', verifyHash);
  assert.equal(badInit.ok, false);
  assert.equal(vaultStore.size, 0);

  // Correct initial code initializes empty vault (no hardcoded tokens/IDs)
  const firstUnlock = await unlockZaloVault(mockApi, demoCode, verifyHash);
  assert.equal(firstUnlock.ok, true);
  assert.equal(firstUnlock.initialized, true);
  assert.equal(firstUnlock.ops.botToken, '');
  assert.equal(firstUnlock.ops.adminChatId, '');

  // Save bot settings under docId
  const savedOps = normalizeZaloOperations({ botToken: '777:LiveBot', adminChatId: 'adm_88', groupChatId: 'grp_99' });
  await mockApi.saveZaloVault(firstUnlock.docId, savedOps);

  // Rotate passcode -> moves settings to new hash and invalidates old code
  const newCode = 'RotatedVaultPass_88';
  const wrongRotate = await changeZaloVaultPasscode(mockApi, {
    currentPasscode: 'WrongOldCode',
    currentDocId: firstUnlock.docId,
    newPasscode: newCode,
    ops: savedOps,
  });
  assert.equal(wrongRotate.ok, false);

  const okRotate = await changeZaloVaultPasscode(mockApi, {
    currentPasscode: demoCode,
    currentDocId: firstUnlock.docId,
    newPasscode: newCode,
    ops: savedOps,
  });
  assert.equal(okRotate.ok, true);
  assert.notEqual(okRotate.docId, firstUnlock.docId);

  // Old passcode now fails even with initial verifyHash because metaDoc is initialized
  const oldUnlock = await unlockZaloVault(mockApi, demoCode, verifyHash);
  assert.equal(oldUnlock.ok, false);

  // New passcode unlocks and preserves bot settings
  const newUnlock = await unlockZaloVault(mockApi, newCode, verifyHash);
  assert.equal(newUnlock.ok, true);
  assert.equal(newUnlock.ops.botToken, '777:LiveBot');
  assert.equal(newUnlock.ops.adminChatId, 'adm_88');
});

test('public relayUrl enables instant Zalo flush for employee & locked-admin events without waiting in queue', async () => {
  const pub = normalizeZaloPublic({
    enabled: true,
    relayUrl: 'https://script.google.com/macros/s/demo-relay/exec',
  });
  assert.equal(pub.relayUrl, 'https://script.google.com/macros/s/demo-relay/exec');
  assert.equal(normalizeZaloPublic({ relayUrl: 'http://insecure.example.com/exec' }).relayUrl, '');

  const calls = [];
  let updateCalled = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, status: 200, data: { delivered: 1, failed: 0, skipped: 0 }, error: null }),
    };
  };
  try {
    const empRes = await dispatchZaloNotification({
      enqueueZaloMessage: async () => 'cl_instant_1',
      updateZaloQueueItem: async () => { updateCalled++; },
    }, {
      eventType: 'checklist',
      target: 'admin',
      text: 'Nhân viên vừa nộp checklist đầu ca',
      dedupId: 'cl_instant_1',
      owner: 'emp-uid',
      isAdmin: false,
      publicConfig: pub,
    });
    assert.equal(empRes.delivered, true);
    assert.equal(empRes.mode, 'relay-flush');
    assert.equal(updateCalled, 0);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers['Content-Type'], 'text/plain;charset=utf-8');
    assert.deepEqual(calls[0].body, {
      action: 'flushQueue',
      queueDocId: 'cl_instant_1',
      force: false,
    });

    const forceRes = await flushZaloQueueViaRelay(pub.relayUrl, { secret: 's1', force: true });
    assert.equal(forceRes.ok, true);
    assert.equal(forceRes.delivered, 1);
    assert.deepEqual(calls[1].body, {
      action: 'flushQueue',
      secret: 's1',
      force: true,
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('24/7 worker status/control client helpers, web checklist bootstrap, and publish dedup work cleanly', async () => {
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        status: 200,
        data: {
          service: 'meda-zalo-proxy',
          hasBotToken: true,
          hasChatId: true,
          capturedChats: 1,
          worker: { enabled: true, intervalMinutes: 5, triggerCount: 1, runCount: 4, lastDelivered: 2, lastError: '' },
          flushed: { delivered: 1, failed: 0, skipped: 0 },
          scheduledCycle: true,
        },
        error: null,
      }),
    };
  };
  try {
    const statusRes = await fetchZaloWorkerStatus('https://script.google.com/macros/s/demo-247/exec');
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.worker.enabled, true);
    assert.equal(statusRes.worker.intervalMinutes, 5);
    assert.equal(calls[0].method, 'GET');
    assert.match(calls[0].url, /\?_t=\d+$/);
    assert.equal(calls[0].headers, undefined);

    const ctrlRes = await controlZaloWorker('https://script.google.com/macros/s/demo-247/exec', {
      mode: 'runNow',
      secret: 'sec_123',
      force: true,
    });
    assert.equal(ctrlRes.ok, true);
    assert.equal(ctrlRes.worker.runCount, 4);
    assert.equal(ctrlRes.flushed.delivered, 1);
    assert.equal(ctrlRes.scheduledCycle, true);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].headers['Content-Type'], 'text/plain;charset=utf-8');
    assert.deepEqual(calls[1].body, {
      action: 'workerControl',
      mode: 'runNow',
      secret: 'sec_123',
      force: true,
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  // Web-bootstrapped meda_operations/checklist (without formId) must not block future Form activation
  const week = '2027-01-04';
  const db = createMemoryDb({
    'meda_operations/checklist': { activatedAt: 1000, matchingEnabled: true, matchingSince: 1000, source: 'web-worker' },
    'meda_staff/NV01': { name: 'Đỗ Hà', active: true },
    ['meda_publications/' + week]: { week, at: 555666, assignments: { '0C': [{ employeeCode: 'NV01', name: 'Đỗ Hà' }] } },
    ['meda_zalo_queue/pub_' + week + '_555666']: { status: 'sent', eventType: 'published' },
    'meda/zaloPublic': { enabled: true, events: { schedulePublished: true } },
  });

  // syncPublication sees existing client pub doc -> skips duplicate queue creation while updating checklist_weeks
  await workforce.syncPublication(db, week, Date.parse('2027-01-04T09:00:00+07:00'), false);
  assert.ok(db.store.has('meda_checklist_weeks/' + week));
  const queuedPubDocs = [...db.store.entries()].filter(([k, v]) => k.startsWith('meda_zalo_queue/') && v.eventType === 'published');
  assert.equal(queuedPubDocs.length, 1);

  const formActivated = await checklist.activateChecklist(db, 'new_form_id_123', 2000, {
    publishedUrl: 'https://docs.google.com/forms/d/e/1FAIpQLSf_demo/viewform',
  });
  assert.equal(formActivated, 2000);
  assert.equal(db.store.get('meda_operations/checklist').formId, 'new_form_id_123');
});

test('Google Sheet auto-sync rejects HTML responses, fixes Firestore ">" operator, creates 3 tabs, and syncs incrementally', async () => {
  const { createFirestore, encodeFields } = firestoreRest;
  const origFetch = globalThis.fetch;

  // 1. Client helpers must reject HTML / non-JSON responses instead of reporting fake success
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === 'sync-sheet') {
      return {
        ok: true,
        status: 200,
        text: async () => '<!DOCTYPE html><html><body>Google Accounts Login</body></html>',
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        status: 200,
        data: { added: 2, dauCaAdded: 1, cuoiCaAdded: 1, perfCount: 3, sheetTitle: 'Mê Đá Sheet', tabNames: ['Checklist_DauCa', 'Checklist_CuoiCa_KiemKe', 'DanhGia_HieuSuat'] },
        added: 2,
        error: null,
      }),
    };
  };
  try {
    await assert.rejects(
      syncToGoogleSheetWebhook('https://script.google.com/macros/s/demo-deploy/exec', '', {
        sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz_12345',
        month: '2027-01',
        submissions: [],
      }),
      /không trả về JSON hợp lệ/i,
    );

    const autoRes = await triggerAutoSheetSync('https://script.google.com/macros/s/demo-deploy/exec', { month: '2027-01' });
    assert.equal(autoRes.ok, true);
    assert.equal(autoRes.added, 2);
    assert.equal(autoRes.perfCount, 3);
    assert.equal(autoRes.sheetTitle, 'Mê Đá Sheet');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 2. firestore-rest.cjs must encode ">" as GREATER_THAN
  let capturedQuery = null;
  const fsClient = createFirestore({
    projectId: 'lichlammeda',
    newId: () => 'id1',
    async request(path, data) {
      capturedQuery = { path, data };
      return [];
    },
  });
  await fsClient.collection('meda_checklist_submissions').where('submittedAt', '>', 1000).orderBy('submittedAt', 'asc').get();
  assert.equal(capturedQuery.data.structuredQuery.where.fieldFilter.op, 'GREATER_THAN');
  assert.equal(capturedQuery.data.structuredQuery.where.fieldFilter.value.integerValue, '1000');

  // 3. Apps Script backend handleWebhook & handleGet with mocked Google Apps Script runtime
  const require = createRequire(import.meta.url);
  const gasEntry = require('../scripts/apps-script-entry.cjs');

  const propMap = new Map([['MEDA_WEBHOOK_SECRET', 'sec_live']]);
  const books = new Map();
  function makeMockSpreadsheet(id, title = 'MeDa Sheet ' + id) {
    const sheets = new Map();
    const createTab = name => {
      const grid = [];
      return {
        _name: name,
        _grid: grid,
        appendRow(row) {
          grid.push([...row]);
        },
        insertSheet() {
          throw new Error('use spreadsheet');
        },
        setFrozenRows() {},
        getLastRow() {
          return grid.length;
        },
        getRange(row, col, numRows, numCols) {
          return {
            setFontWeight() {},
            clearContent() {
              grid.splice(row - 1, numRows);
            },
            getValues() {
              const out = [];
              for (let r = 0; r < numRows; r++) {
                const src = grid[row - 1 + r] || [];
                const slice = [];
                for (let c = 0; c < numCols; c++) slice.push(src[col - 1 + c] ?? '');
                out.push(slice);
              }
              return out;
            },
            setValues(vals) {
              for (let r = 0; r < vals.length; r++) {
                while (grid.length < row - 1 + r + 1) grid.push([]);
                for (let c = 0; c < vals[r].length; c++) {
                  grid[row - 1 + r][col - 1 + c] = vals[r][c];
                }
              }
            },
          };
        },
      };
    };
    return {
      _sheets: sheets,
      getName: () => title,
      getSheetByName: name => sheets.get(name) || null,
      insertSheet: name => {
        const s = createTab(name);
        sheets.set(name, s);
        return s;
      },
    };
  }
  books.set('1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET1', makeMockSpreadsheet('1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET1', 'Mê Đá Chính'));
  books.set('1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET2', makeMockSpreadsheet('1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET2', 'Mê Đá Mới'));

  const fsDocs = new Map([
    ['meda_operations/sheets', { sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET1', autoSync: true }],
    ['meda_staff/NV01', { name: 'Đỗ Hà', active: true }],
    ['meda_checklist_submissions/sub_100', {
      reportType: 'dau_ca',
      employee: 'Đỗ Hà',
      matchedCode: 'NV01',
      date: '2027-01-04',
      shift: 'C',
      submittedAt: 100,
      status: 'on-time',
      lateMinutes: 0,
      assessment: { completed: 8, incomplete: 0 },
      structured: { openCheckin: 'Đạt' },
    }],
    ['meda_checklist_submissions/sub_200', {
      reportType: 'cuoi_ca',
      employee: 'Đỗ Hà',
      matchedCode: 'NV01',
      date: '2027-01-04',
      shift: 'C',
      submittedAt: 200,
      status: 'on-time',
      seedingCount: 3,
      assessment: { completed: 6, incomplete: 0 },
      structured: { dailyOrders: '45' },
    }],
  ]);

  const savedGlobals = {
    PropertiesService: globalThis.PropertiesService,
    LockService: globalThis.LockService,
    SpreadsheetApp: globalThis.SpreadsheetApp,
    UrlFetchApp: globalThis.UrlFetchApp,
    ContentService: globalThis.ContentService,
    ScriptApp: globalThis.ScriptApp,
    Session: globalThis.Session,
  };

  globalThis.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: k => (propMap.has(k) ? propMap.get(k) : null),
      setProperty: (k, v) => propMap.set(k, String(v)),
      setProperties: obj => {
        for (const [k, v] of Object.entries(obj)) propMap.set(k, String(v));
      },
      deleteProperty: k => propMap.delete(k),
    }),
  };
  globalThis.LockService = {
    getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
  };
  globalThis.SpreadsheetApp = {
    openById: id => {
      if (id === '1AbCdEfGhIjKlMnOpQrStUvWxYz_FORBID') throw new Error('You do not have permission');
      const book = books.get(id);
      if (!book) throw new Error('Not found');
      return book;
    },
  };
  globalThis.ScriptApp = {
    getOAuthToken: () => 'mock-oauth-token',
    getProjectTriggers: () => [{ getHandlerFunction: () => 'medaScheduledWork' }],
  };
  globalThis.Session = {
    getEffectiveUser: () => ({ getEmail: () => 'deployer@meda.test' }),
  };
  globalThis.ContentService = {
    MimeType: { JSON: 'application/json' },
    createTextOutput: text => ({ getContentText: () => text, setMimeType() { return this; } }),
  };
  globalThis.UrlFetchApp = {
    fetch(url, opts) {
      const method = String(opts?.method || 'get').toLowerCase();
      if (url.includes(':runQuery')) {
        const sq = JSON.parse(opts.payload).structuredQuery;
        const col = sq.from[0].collectionId;
        const rows = [];
        for (const [path, data] of fsDocs.entries()) {
          if (!path.startsWith(col + '/')) continue;
          const filter = sq.where?.fieldFilter;
          if (filter?.field?.fieldPath === 'submittedAt' && filter.op === 'GREATER_THAN') {
            const threshold = Number(filter.value.integerValue);
            if (!(Number(data.submittedAt) > threshold)) continue;
          }
          rows.push({
            document: {
              name: 'projects/lichlammeda/databases/(default)/documents/' + path,
              fields: encodeFields(data),
            },
          });
        }
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(rows) };
      }
      const docMatch = url.match(/\/documents\/([^?]+)/);
      if (docMatch) {
        const docPath = decodeURIComponent(docMatch[1]);
        if (method === 'get') {
          if (!fsDocs.has(docPath)) return { getResponseCode: () => 404, getContentText: () => '{}' };
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({ fields: encodeFields(fsDocs.get(docPath)) }),
          };
        }
        if (method === 'patch') {
          const prev = fsDocs.get(docPath) || {};
          const incomingFields = JSON.parse(opts.payload).fields || {};
          const decoded = firestoreRest.decodeFields(incomingFields);
          fsDocs.set(docPath, { ...prev, ...decoded });
          return { getResponseCode: () => 200, getContentText: () => '{}' };
        }
      }
      return { getResponseCode: () => 404, getContentText: () => '{}' };
    },
  };

  try {
    // 3a. syncSheetAuto works WITHOUT secret & syncs all 3 tabs + Firestore submissions
    const r1 = JSON.parse(
      gasEntry.handleWebhook({ postData: { contents: JSON.stringify({ action: 'syncSheetAuto', month: '2027-01' }) } }).getContentText(),
    );
    assert.equal(r1.ok, true);
    assert.equal(r1.data.added, 2);
    assert.equal(r1.data.sheetTitle, 'Mê Đá Chính');
    assert.deepEqual(r1.data.tabNames, ['Checklist_DauCa', 'Checklist_CuoiCa_KiemKe', 'DanhGia_HieuSuat', 'DanhGia_Leader']);
    const book1 = books.get('1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET1');
    assert.equal(book1.getSheetByName('Checklist_DauCa').getLastRow(), 2);
    assert.equal(book1.getSheetByName('Checklist_CuoiCa_KiemKe').getLastRow(), 2);
    assert.equal(book1.getSheetByName('DanhGia_HieuSuat').getLastRow(), 3);
    assert.equal(book1.getSheetByName('DanhGia_Leader').getLastRow(), 1);
    assert.equal(propMap.get('MEDA_SHEET_CURSOR'), '200');

    // 3b. Adding 1 new submission syncs only the new row incrementally
    fsDocs.set('meda_checklist_submissions/sub_300', {
      reportType: 'dau_ca',
      employee: 'Đỗ Hà',
      matchedCode: 'NV01',
      date: '2027-01-05',
      shift: 'C',
      submittedAt: 300,
      status: 'late',
      lateMinutes: 12,
      assessment: { completed: 7, incomplete: 1 },
    });
    const r2 = JSON.parse(
      gasEntry.handleWebhook({ postData: { contents: JSON.stringify({ action: 'syncSheetAuto', month: '2027-01' }) } }).getContentText(),
    );
    assert.equal(r2.ok, true);
    assert.equal(r2.data.added, 1);
    assert.equal(book1.getSheetByName('Checklist_DauCa').getLastRow(), 3);
    assert.equal(propMap.get('MEDA_SHEET_CURSOR'), '300');

    // 3c. Switching to a new sheetId via meda_operations/sheets auto-resets cursor & backfills all 3 rows!
    fsDocs.set('meda_operations/sheets', { sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET2', autoSync: true });
    const r3 = JSON.parse(
      gasEntry.handleWebhook({ postData: { contents: JSON.stringify({ action: 'syncSheetAuto', month: '2027-01' }) } }).getContentText(),
    );
    assert.equal(r3.ok, true);
    assert.equal(r3.data.added, 3);
    assert.equal(r3.data.sheetTitle, 'Mê Đá Mới');

    // 3d. autoSync = false skips background/employee triggers
    fsDocs.set('meda_operations/sheets', { sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz_SHEET2', autoSync: false });
    const r4 = JSON.parse(
      gasEntry.handleWebhook({ postData: { contents: JSON.stringify({ action: 'syncSheetAuto', month: '2027-01' }) } }).getContentText(),
    );
    assert.equal(r4.ok, true);
    assert.equal(r4.data.skipped, true);

    // 3e. Unshared Google Sheet returns actionable Editor email hint & records lastSyncError
    const r5 = JSON.parse(
      gasEntry.handleWebhook({
        postData: {
          contents: JSON.stringify({
            action: 'sync-sheet',
            secret: 'sec_live',
            sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz_FORBID',
            month: '2027-01',
          }),
        },
      }).getContentText(),
    );
    assert.equal(r5.ok, false);
    assert.match(r5.error, /deployer@meda\.test/);
    assert.match(fsDocs.get('meda_operations/sheets').lastSyncError, /deployer@meda\.test/);

    // 3f. handleGet() reports sheets summary cleanly
    const health = JSON.parse(gasEntry.handleGet({}).getContentText());
    assert.equal(health.ok, true);
    assert.equal(health.data.sheets.configured, true);
    assert.match(health.data.sheets.lastError, /deployer@meda\.test/);
  } finally {
    Object.assign(globalThis, savedGlobals);
  }
});

test('Leader shift evaluation reproduces Google Sheet HieuSuat_HangNgay formula/KPIs and syncs DanhGia_Leader tab', () => {
  // Exact 7 sample rows from Quản lý nhân sự Mê Đá -> HieuSuat_HangNgay
  const sampleRows = [
    { id: 'le_1', date: '2026-11-02', employee: 'Văn', employeeCode: 'NV02', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Đúng giờ', stage2Setup: 'Đạt', stage3Service: 'Chưa đạt', stage4Closing: 'Đạt', cupsSold: 3 },
    { id: 'le_2', date: '2026-11-03', employee: 'Văn', employeeCode: 'NV02', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Đúng giờ', stage2Setup: 'Muộn', stage3Service: 'Đạt', stage4Closing: 'Chưa đạt', cupsSold: 3 },
    { id: 'le_3', date: '2026-11-04', employee: 'Nguyên', employeeCode: 'NV01', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Đi muộn không phép', stage2Setup: 'Đạt', stage3Service: 'Chưa đạt', stage4Closing: 'Đạt', cupsSold: 1 },
    { id: 'le_4', date: '2026-11-05', employee: 'Nguyên', employeeCode: 'NV01', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Đúng giờ', stage2Setup: 'Đạt', stage3Service: 'Đạt', stage4Closing: 'Đạt', cupsSold: 11 },
    { id: 'le_5', date: '2026-11-06', employee: 'Nguyên', employeeCode: 'NV01', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Nghỉ có phép', stage2Setup: 'Chưa đạt', stage3Service: 'Chưa đạt', stage4Closing: 'Chưa đạt', cupsSold: 18 },
    { id: 'le_6', date: '2026-11-07', employee: 'Văn', employeeCode: 'NV02', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Đúng giờ', stage2Setup: 'Đạt', stage3Service: 'Tốt', stage4Closing: 'Đạt', cupsSold: null },
    { id: 'le_7', date: '2026-11-08', employee: 'Nguyên', employeeCode: 'NV01', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Đúng giờ', stage2Setup: 'Đạt', stage3Service: 'Tốt', stage4Closing: 'Đạt', cupsSold: null },
  ];

  const expectedRatesAndGrades = [
    [85.0, 'Đạt chuẩn'],
    [45.0, 'Cần nhắc nhở'],
    [60.0, 'Cần nhắc nhở'],
    [95.0, 'Xuất sắc'],
    [10.0, 'Cần nhắc nhở'],
    [100.0, 'Xuất sắc'],
    [100.0, 'Xuất sắc'],
  ];

  sampleRows.forEach((row, i) => {
    const res = evaluateLeaderShift(row);
    assert.equal(res.complianceRate, expectedRatesAndGrades[i][0]);
    assert.equal(res.grade, expectedRatesAndGrades[i][1]);
  });

  assert.equal(evaluateLeaderShift({ stage1PreShift: 'Đi muộn có phép', stage2Setup: 'Đạt', stage3Service: 'Tốt', stage4Closing: 'Đạt' }).complianceRate, 87.5);
  assert.equal(formatCompliancePct(85), '85,0%');

  const summary = summarizeLeaderEvaluations(sampleRows);
  assert.equal(summary.totalShifts, 7);
  assert.equal(summary.onTimeRate, 71.4);
  assert.equal(summary.totalCups, 36);
  assert.equal(summary.excellentCount, 3);
  const nguyen = summary.byEmployee.find(e => e.employee === 'Nguyên');
  const van = summary.byEmployee.find(e => e.employee === 'Văn');
  assert.equal(nguyen.avgCompliance, 66.3);
  assert.equal(van.avgCompliance, 76.7);

  const sheetRowBlankCups = leaderEvalToSheetRow(sampleRows[5]);
  assert.equal(sheetRowBlankCups.length, LEADER_EVAL_HEADERS.length);
  assert.equal(sheetRowBlankCups[10], '');
  assert.equal(sheetRowBlankCups[11], '100,0%');
  assert.equal(sheetRowBlankCups[12], 'Xuất sắc');

  // Verify Apps Script syncs meda_leader_evaluations to DanhGia_Leader on main + dedicated leaderSheetId and propagates deletions
  const require = createRequire(import.meta.url);
  const gasEntry = require('../scripts/apps-script-entry.cjs');
  const { encodeFields, decodeFields } = firestoreRest;
  const propMap = new Map();
  const makeBook = title => {
    const tabs = new Map();
    const createTab = () => {
      const grid = [];
      return {
        appendRow: r => grid.push([...r]),
        setFrozenRows() {},
        getLastRow: () => grid.length,
        getRange: (row, col, numRows, numCols) => ({
          setFontWeight() {},
          clearContent: () => grid.splice(row - 1, numRows),
          getValues: () => grid.slice(row - 1, row - 1 + numRows).map(r => r.slice(col - 1, col - 1 + numCols)),
          setValues: vals => {
            for (let r = 0; r < vals.length; r++) {
              while (grid.length < row - 1 + r + 1) grid.push([]);
              for (let c = 0; c < vals[r].length; c++) grid[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          },
        }),
      };
    };
    return {
      getName: () => title,
      getSheetByName: n => tabs.get(n) || null,
      insertSheet: n => {
        const t = createTab();
        tabs.set(n, t);
        return t;
      },
    };
  };
  const books = new Map([
    ['MAIN_SHEET_ID_1234567890', makeBook('Chấm nhân sự MÊ Đá')],
    ['LEADER_SHEET_ID_1234567890', makeBook('Quản lý nhân sự Mê Đá')],
  ]);
  const fsDocs = new Map([
    ['meda_operations/sheets', { sheetId: 'MAIN_SHEET_ID_1234567890', leaderSheetId: 'LEADER_SHEET_ID_1234567890', autoSync: true }],
    ['meda_leader_evaluations/le_1', { ...sampleRows[0], createdAt: 1000, updatedAt: 1000 }],
    ['meda_leader_evaluations/le_2', { ...sampleRows[3], createdAt: 2000, updatedAt: 2000 }],
  ]);

  const saved = {
    PropertiesService: globalThis.PropertiesService,
    LockService: globalThis.LockService,
    SpreadsheetApp: globalThis.SpreadsheetApp,
    UrlFetchApp: globalThis.UrlFetchApp,
    ContentService: globalThis.ContentService,
    ScriptApp: globalThis.ScriptApp,
  };
  globalThis.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: k => (propMap.has(k) ? propMap.get(k) : null),
      setProperty: (k, v) => propMap.set(k, String(v)),
      setProperties: obj => { for (const [k, v] of Object.entries(obj)) propMap.set(k, String(v)); },
      deleteProperty: k => propMap.delete(k),
    }),
  };
  globalThis.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) };
  globalThis.SpreadsheetApp = { openById: id => books.get(id) };
  globalThis.ScriptApp = { getOAuthToken: () => 'tok', getProjectTriggers: () => [{ getHandlerFunction: () => 'medaScheduledWork' }] };
  globalThis.ContentService = { MimeType: { JSON: 'application/json' }, createTextOutput: t => ({ getContentText: () => t, setMimeType() { return this; } }) };
  globalThis.UrlFetchApp = {
    fetch(url, opts) {
      const m = String(opts?.method || 'get').toLowerCase();
      if (url.includes(':runQuery')) {
        const col = JSON.parse(opts.payload).structuredQuery.from[0].collectionId;
        const rows = [];
        for (const [p, d] of fsDocs.entries()) {
          if (p.startsWith(col + '/')) {
            rows.push({ document: { name: 'projects/lichlammeda/databases/(default)/documents/' + p, fields: encodeFields(d) } });
          }
        }
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(rows) };
      }
      const dm = url.match(/\/documents\/([^?]+)/);
      if (dm) {
        const dp = decodeURIComponent(dm[1]);
        if (m === 'get') {
          if (!fsDocs.has(dp)) return { getResponseCode: () => 404, getContentText: () => '{}' };
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ fields: encodeFields(fsDocs.get(dp)) }) };
        }
        if (m === 'patch') {
          fsDocs.set(dp, { ...(fsDocs.get(dp) || {}), ...decodeFields(JSON.parse(opts.payload).fields || {}) });
          return { getResponseCode: () => 200, getContentText: () => '{}' };
        }
      }
      return { getResponseCode: () => 404, getContentText: () => '{}' };
    },
  };

  try {
    const res1 = JSON.parse(gasEntry.handleWebhook({ postData: { contents: JSON.stringify({ action: 'syncSheetAuto' }) } }).getContentText());
    assert.equal(res1.ok, true);
    assert.equal(res1.data.leaderCount, 2);
    assert.equal(res1.data.leaderSheetTitle, 'Quản lý nhân sự Mê Đá');
    assert.equal(books.get('MAIN_SHEET_ID_1234567890').getSheetByName('DanhGia_Leader').getLastRow(), 3);
    assert.equal(books.get('LEADER_SHEET_ID_1234567890').getSheetByName('DanhGia_Leader').getLastRow(), 3);

    // Deleting an evaluation clears it cleanly on next sync
    fsDocs.delete('meda_leader_evaluations/le_2');
    const res2 = JSON.parse(gasEntry.handleWebhook({ postData: { contents: JSON.stringify({ action: 'syncSheetAuto' }) } }).getContentText());
    assert.equal(res2.ok, true);
    assert.equal(res2.data.leaderCount, 1);
    assert.equal(books.get('MAIN_SHEET_ID_1234567890').getSheetByName('DanhGia_Leader').getLastRow(), 2);
    assert.equal(books.get('LEADER_SHEET_ID_1234567890').getSheetByName('DanhGia_Leader').getLastRow(), 2);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('buildDailyShiftRoster auto-loads today staff shifts from published schedule or registrations', () => {
  const staff = [
    { code: 'NV01', name: 'Nguyên', active: true },
    { code: 'NV02', name: 'Văn', active: true },
  ];

  // 1. Published schedule for week 2026-12-14 -> Tuesday 2026-12-15 (dayIdx = 1)
  const schedule = {
    week: '2026-12-14',
    cells: {
      '1C': ['Nguyên (NV01)'],
      '1T1': ['Văn'],
      '1T2': ['Văn'],
      '2T1': [{ name: 'Nguyên', employeeCode: 'NV01' }],
    },
  };
  const rSched = buildDailyShiftRoster({
    date: '2026-12-15',
    configWeek: '2026-12-14',
    schedule,
    registrations: [],
    staff,
  });
  assert.equal(rSched.source, 'schedule');
  assert.equal(rSched.items.length, 2);
  assert.deepEqual(rSched.items[0], {
    key: '2026-12-15|NV01|Ca chiều',
    date: '2026-12-15',
    employee: 'Nguyên',
    employeeCode: 'NV01',
    shiftLabel: 'Ca chiều',
    workingHours: '14h - 16h',
    shiftCodes: ['C'],
  });
  assert.deepEqual(rSched.items[1], {
    key: '2026-12-15|NV02|Ca tối',
    date: '2026-12-15',
    employee: 'Văn',
    employeeCode: 'NV02',
    shiftLabel: 'Ca tối',
    workingHours: '18h - 22h',
    shiftCodes: ['T1', 'T2'],
  });

  // Wednesday 2026-12-16 has only T1 for Nguyên -> 18h - 20h
  const rWed = buildDailyShiftRoster({
    date: '2026-12-16',
    configWeek: '2026-12-14',
    schedule,
    registrations: [],
    staff,
  });
  assert.equal(rWed.items[0].workingHours, '18h - 20h');

  // 2. Fallback to employee registrations when schedule is unpublished
  const regs = [
    { week: '2026-12-14', name: 'Nguyên', employeeCode: 'NV01', slots: { '1T1': true, '1T2': true } },
    { week: '2026-12-14', name: 'Văn', slots: { '1C': true, '1T2': true } },
  ];
  const rReg = buildDailyShiftRoster({
    date: '2026-12-15',
    configWeek: '2026-12-14',
    schedule: null,
    registrations: regs,
    staff,
  });
  assert.equal(rReg.source, 'registration');
  assert.equal(rReg.items.length, 3);
  assert.equal(rReg.items.find(i => i.employee === 'Nguyên').workingHours, '18h - 22h');
  assert.equal(rReg.items.find(i => i.employee === 'Văn' && i.shiftLabel === 'Ca tối').workingHours, '20h - 22h');

  // 3. Weekend returns empty cleanly
  const rSat = buildDailyShiftRoster({
    date: '2026-12-19',
    configWeek: '2026-12-14',
    schedule,
    registrations: regs,
    staff,
  });
  assert.equal(rSat.source, 'none');
  assert.equal(rSat.items.length, 0);

  // 4. findMatchingEvaluation matches by code or name + date + shiftLabel
  const matched = findMatchingEvaluation(
    [{ id: 'e1', date: '2026-12-15', employee: 'Văn', employeeCode: 'NV02', shiftLabel: 'Ca tối', workingHours: '18h - 22h', stage1PreShift: 'Đúng giờ', stage2Setup: 'Đạt', stage3Service: 'Tốt', stage4Closing: 'Đạt' }],
    rSched.items[1],
  );
  assert.equal(matched?.id, 'e1');
  assert.equal(findMatchingEvaluation([], rSched.items[0]), null);
});

test('dailyPerformanceRows + Apps Script upsertPerformanceRows cleans legacy Date-coerced duplicates and stays idempotent', () => {
  const month = '2026-12';
  const range = monthRange(month);
  const staff = [
    { code: 'NV01', name: 'Nguyên', active: true },
    { code: 'NV02', name: 'Văn', active: true },
  ];
  const submissions = [
    { id: 's1', reportType: 'dau_ca', employee: 'Văn', matchedCode: 'NV02', date: '2026-12-14', shift: 'C', submittedAt: 1000, status: 'on-time', assessment: { completed: 8, incomplete: 0 } },
    { id: 's2', reportType: 'cuoi_ca', employee: 'Văn', matchedCode: 'NV02', date: '2026-12-15', shift: 'T1', submittedAt: 2000, status: 'on-time', seedingCount: 2, assessment: { completed: 7, incomplete: 0 } },
  ];

  const daily = dailyPerformanceRows(staff, { checklists: [], registrations: [], submissions }, range, null);
  const monthly = performanceSummaryRows(staff, { checklists: [], registrations: [], submissions }, range, null);
  assert.equal(daily.length, 2);
  assert.equal(daily[0].date, '2026-12-14');
  assert.equal(daily[1].date, '2026-12-15');
  assert.equal(daily[1].seedingCount, 2);
  const vanMonth = monthly.find(r => r.code === 'NV02');
  assert.equal(vanMonth.onTime, 2);
  assert.equal(vanMonth.completed, 15);
  assert.equal(vanMonth.seedingCount, 2);

  // Mock Google Sheet pre-seeded with legacy 15-col headers + 8 duplicated Date(2026-12-01) rows + 1 prior month Date row
  const require = createRequire(import.meta.url);
  const gasEntry = require('../scripts/apps-script-entry.cjs');
  const { encodeFields } = firestoreRest;
  const legacyHeaders15 = PERFORMANCE_HEADERS.filter((_, i) => i !== 1);
  const decDate = new Date('2026-12-01T00:00:00+07:00');
  const novDate = new Date('2026-11-01T00:00:00+07:00');

  const perfGrid = [
    legacyHeaders15,
    [novDate, 'NV02', 'Văn', 5, 5, 0, 0, 5, 0, 40, 0, '100%', 0, 100, 'Xuất sắc'],
    [decDate, 'NV01', 'Nguyên', 0, 0, 0, 0, 0, 0, 0, 0, '—', 0, '—', 'Chưa có dữ liệu'],
    [decDate, 'NV02', 'Văn', 2, 1, 0, 0, 1, 0, 15, 0, '100%', 0, 100, 'Xuất sắc'],
    [decDate, 'NV01', 'Nguyên', 0, 0, 0, 0, 0, 0, 0, 0, '—', 0, '—', 'Chưa có dữ liệu'],
    [decDate, 'NV02', 'Văn', 2, 1, 0, 0, 1, 0, 15, 0, '100%', 0, 100, 'Xuất sắc'],
    [decDate, 'NV01', 'Nguyên', 0, 0, 0, 0, 0, 0, 0, 0, '—', 0, '—', 'Chưa có dữ liệu'],
    [decDate, 'NV02', 'Văn', 2, 1, 0, 0, 1, 0, 15, 0, '100%', 0, 100, 'Xuất sắc'],
  ];

  const numberFormatsApplied = [];
  const makeGridTab = initialGrid => ({
    _grid: initialGrid,
    appendRow: r => initialGrid.push([...r]),
    setFrozenRows() {},
    getLastRow: () => initialGrid.length,
    getLastColumn: () => initialGrid.reduce((m, r) => Math.max(m, r.length), 0),
    getRange: (row, col, numRows, numCols) => ({
      setFontWeight() {},
      setFontWeights() {},
      setBackground() {},
      setBackgrounds() {},
      setNumberFormat: fmt => numberFormatsApplied.push({ row, col, numRows, numCols, fmt }),
      clearContent: () => initialGrid.splice(row - 1, numRows),
      getValues: () => initialGrid.slice(row - 1, row - 1 + numRows).map(r => Array.from({ length: numCols }, (_, i) => r[col - 1 + i] ?? '')),
      setValues: vals => {
        for (let r = 0; r < vals.length; r++) {
          while (initialGrid.length < row - 1 + r + 1) initialGrid.push([]);
          for (let c = 0; c < vals[r].length; c++) initialGrid[row - 1 + r][col - 1 + c] = vals[r][c];
        }
      },
    }),
  });

  const tabs = new Map([['DanhGia_HieuSuat', makeGridTab(perfGrid)]]);
  const book = {
    getName: () => 'Chấm nhân sự MÊ Đá',
    getSheetByName: n => tabs.get(n) || null,
    insertSheet: n => {
      const t = makeGridTab([]);
      tabs.set(n, t);
      return t;
    },
  };
  const fsDocs = new Map([
    ['meda_operations/sheets', { sheetId: 'CLEAN_DEDUP_SHEET_123456', autoSync: true }],
    ['meda_staff/NV01', staff[0]],
    ['meda_staff/NV02', staff[1]],
    ['meda_checklist_submissions/s1', submissions[0]],
    ['meda_checklist_submissions/s2', submissions[1]],
  ]);
  const propMap = new Map();

  const saved = {
    PropertiesService: globalThis.PropertiesService,
    LockService: globalThis.LockService,
    SpreadsheetApp: globalThis.SpreadsheetApp,
    UrlFetchApp: globalThis.UrlFetchApp,
    ContentService: globalThis.ContentService,
    ScriptApp: globalThis.ScriptApp,
  };
  globalThis.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: k => (propMap.has(k) ? propMap.get(k) : null),
      setProperty: (k, v) => propMap.set(k, String(v)),
      setProperties: obj => { for (const [k, v] of Object.entries(obj)) propMap.set(k, String(v)); },
      deleteProperty: k => propMap.delete(k),
    }),
  };
  globalThis.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) };
  globalThis.SpreadsheetApp = { openById: () => book };
  globalThis.ScriptApp = { getOAuthToken: () => 'tok', getProjectTriggers: () => [{ getHandlerFunction: () => 'medaScheduledWork' }] };
  globalThis.ContentService = { MimeType: { JSON: 'application/json' }, createTextOutput: t => ({ getContentText: () => t, setMimeType() { return this; } }) };
  globalThis.UrlFetchApp = {
    fetch(url, opts) {
      const m = String(opts?.method || 'get').toLowerCase();
      if (url.includes(':runQuery')) {
        const col = JSON.parse(opts.payload).structuredQuery.from[0].collectionId;
        const rows = [];
        for (const [p, d] of fsDocs.entries()) {
          if (p.startsWith(col + '/')) {
            rows.push({ document: { name: 'projects/lichlammeda/databases/(default)/documents/' + p, fields: encodeFields(d) } });
          }
        }
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(rows) };
      }
      const dm = url.match(/\/documents\/([^?]+)/);
      if (dm) {
        const dp = decodeURIComponent(dm[1]);
        if (m === 'get') {
          if (!fsDocs.has(dp)) return { getResponseCode: () => 404, getContentText: () => '{}' };
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ fields: encodeFields(fsDocs.get(dp)) }) };
        }
        if (m === 'patch') {
          fsDocs.set(dp, { ...(fsDocs.get(dp) || {}), ...firestoreRest.decodeFields(JSON.parse(opts.payload).fields || {}) });
          return { getResponseCode: () => 200, getContentText: () => '{}' };
        }
      }
      return { getResponseCode: () => 404, getContentText: () => '{}' };
    },
  };

  try {
    // Run 3 times consecutively — 2026-12 duplicates vanish, 2026-11 preserved/upgraded, zero new duplicates!
    for (let run = 0; run < 3; run++) {
      const res = JSON.parse(gasEntry.handleWebhook({ postData: { contents: JSON.stringify({ action: 'syncSheetAuto', month: '2026-12' }) } }).getContentText());
      assert.equal(res.ok, true);
    }
    const finalGrid = tabs.get('DanhGia_HieuSuat')._grid;
    // 1 header + 1 migrated 2026-11 row + 2 daily 2026-12 rows + 2 monthly total 2026-12 rows = 6 rows total
    assert.equal(finalGrid.length, 6);
    assert.equal(finalGrid[0].length, 18);
    assert.equal(finalGrid[0][1], 'Ngày / Tổng hợp');
    assert.equal(finalGrid[1][0], '2026-11');
    assert.equal(finalGrid[1][1], 'TỔNG THÁNG 2026-11');
    assert.equal(finalGrid[2][1], '2026-12-14');
    assert.equal(finalGrid[3][1], '2026-12-15');
    assert.equal(finalGrid[4][1], 'TỔNG THÁNG 2026-12');
    assert.equal(finalGrid[5][1], 'TỔNG THÁNG 2026-12');
    assert.equal(numberFormatsApplied.at(-1).fmt, '@');
    assert.equal(numberFormatsApplied.at(-1).numCols, 2);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('Combined performance integrates Checklist, Leader evaluation, 5 cups/day & 5 seeding/day KPIs', () => {
  assert.equal(DAILY_CUPS_KPI, 5);
  assert.equal(DAILY_SEEDING_KPI, 5);

  const month = '2026-12';
  const range = monthRange(month);
  const staff = [
    { code: 'NV01', name: 'Nguyên', active: true },
    { code: 'NV02', name: 'Văn', active: true },
  ];
  const submissions = [
    // NV01 on 2026-12-15: on-time open + close, 14 completed items, 0 seeding -> relies on Leader cupsSold = 3
    { id: 'c1', reportType: 'dau_ca', employee: 'Nguyên', matchedCode: 'NV01', date: '2026-12-15', shift: 'C', submittedAt: 1000, status: 'on-time', assessment: { completed: 8, incomplete: 0 } },
    { id: 'c2', reportType: 'cuoi_ca', employee: 'Nguyên', matchedCode: 'NV01', date: '2026-12-15', shift: 'T1', submittedAt: 2000, status: 'on-time', seedingCount: 0, assessment: { completed: 6, incomplete: 0 } },
    // NV02 on 2026-12-15: on-time open + close, 6 seeding, structured dailyOrders = '7 đơn' (used as fallback when Leader cupsSold is null)
    { id: 'c3', reportType: 'dau_ca', employee: 'Văn', matchedCode: 'NV02', date: '2026-12-15', shift: 'C', submittedAt: 3000, status: 'on-time', assessment: { completed: 8, incomplete: 0 } },
    { id: 'c4', reportType: 'cuoi_ca', employee: 'Văn', matchedCode: 'NV02', date: '2026-12-15', shift: 'T1', submittedAt: 4000, status: 'on-time', seedingCount: 6, assessment: { completed: 6, incomplete: 0 }, structured: { dailyOrders: '7 đơn' } },
  ];
  const leaderEvaluations = [
    { id: 'le1', date: '2026-12-15', employee: 'Nguyên', employeeCode: 'NV01', stage1PreShift: 'Đúng giờ', stage2Setup: 'Đạt', stage3Service: 'Chưa đạt', stage4Closing: 'Đạt', cupsSold: 3 },
    { id: 'le2', date: '2026-12-15', employee: 'Văn', employeeCode: 'NV02', stage1PreShift: 'Đúng giờ', stage2Setup: 'Đạt', stage3Service: 'Tốt', stage4Closing: 'Đạt', cupsSold: null },
  ];

  const daily = dailyPerformanceRows(staff, { checklists: [], registrations: [], submissions, leaderEvaluations }, range, null);
  const nv01Day = daily.find(r => r.code === 'NV01');
  const nv02Day = daily.find(r => r.code === 'NV02');

  // NV01: timely=100(0.2), quality=100(0.15), leader=85(0.3), cups=3/5=60%(0.15), seeding=0/5=0%(0.15) -> 69.5/0.95 = 73
  assert.equal(nv01Day.leaderAvgScore, 85);
  assert.equal(nv01Day.cupsSold, 3);
  assert.equal(nv01Day.cupsTarget, 5);
  assert.equal(nv01Day.cupsKpiPct, 60);
  assert.equal(nv01Day.seedingCount, 0);
  assert.equal(nv01Day.seedingTarget, 5);
  assert.equal(nv01Day.seedingKpiPct, 0);
  assert.equal(nv01Day.score, 73);
  assert.equal(nv01Day.grade, 'Cần cải thiện');

  // NV02: fallback dailyOrders 7 -> 100%, seeding 6/5 -> 100%, leader 100% -> 100/100 Xuất sắc
  assert.equal(nv02Day.leaderAvgScore, 100);
  assert.equal(nv02Day.cupsSold, 7);
  assert.equal(nv02Day.cupsKpiPct, 100);
  assert.equal(nv02Day.seedingKpiPct, 100);
  assert.equal(nv02Day.score, 100);
  assert.equal(nv02Day.grade, 'Xuất sắc');

  const sheetRow = performanceToSheetRow(month, nv01Day);
  assert.equal(sheetRow.length, 18);
  assert.equal(sheetRow[13], '85,0%');
  assert.equal(sheetRow[14], '3/5 (60%)');
  assert.equal(sheetRow[15], '0/5 (0%)');
  assert.equal(sheetRow[16], 73);

  const monthly = performanceSummaryRows(staff, { checklists: [], registrations: [], submissions, leaderEvaluations }, range, null);
  assert.equal(monthly.find(r => r.code === 'NV01').score, 73);
  assert.equal(monthly.find(r => r.code === 'NV02').score, 100);
});
