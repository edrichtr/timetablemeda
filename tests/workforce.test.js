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
    '5T2': [{ name: 'Minh An' }],
  }, roster, {}, start);
  assert.deepEqual(unmatched, ['Đỗ Hà']);
  assert.equal(Object.keys(items).length, 2);
  const shift = workforce.matchChecklist(items, 'nv01', monday, 'C');
  assert.equal(shift.endsAt, Date.parse('2027-01-04T16:00:00+07:00'));
  assert.equal(workforce.nextCheckAt(items, start), shift.endsAt + 60000);
  assert.equal(workforce.shiftFor('Ca 2 tối'), 'T2');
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
  assert.equal(spark.workSlot(at('2027-01-03', '16:01')), at('2027-01-03', '16:01') - 30000);
  assert.equal(spark.workSlot(at('2027-01-03', '23:51')), at('2027-01-03', '23:51') - 30000);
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
