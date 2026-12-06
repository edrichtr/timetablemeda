import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithEmailAndPassword, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, collection, getDocs, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { DAY_NAMES, SHIFTS } from '../js/constants.js';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp: adminApp } = require('firebase-admin/app');
const { getFirestore: database } = require('firebase-admin/firestore');
const { getAuth: accounts } = require('firebase-admin/auth');
const { changeCycle, activeMonday } = require('./cycle.js');
const { createFirestore } = require('../scripts/firestore-rest.cjs');
const projectId = process.env.GCLOUD_PROJECT || 'demo-meda';
assert.match(projectId, /^demo-/, 'Use a disposable demo project');
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  assert.match(process.env[key] || '', /^(localhost|127\.0\.0\.1):\d+$/, 'Run inside the local Emulator Suite');
}
const server = adminApp({ projectId }, 'fixtures');
const db = database(server);
const restDb = createFirestore({ projectId, newId: randomUUID, wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  async request(path, body) {
    const response = await fetch('http://' + process.env.FIRESTORE_EMULATOR_HOST + '/v1/' + path, {
      method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (response.ok) return result;
    throw Object.assign(new Error(JSON.stringify(result)), { code: result.error?.status });
  },
});
const site = process.env.MEDA_TEST_SITE || 'http://127.0.0.1:5000';
const week = activeMonday(new Date());
const offsetDay = days => new Date(Date.parse(week) + days * 86400000).toISOString().slice(0, 10);
const oldWeek = offsetDay(-7), nextWeek = offsetDay(7);
const saturday = new Date(offsetDay(5) + 'T00:00:00+07:00').toISOString();
const password = 'Test-only-80692';
const updatedPassword = 'Updated-local-pass1';
const fullName = 'Đặng Nguyễn Thảo Vy';
const nextName = 'Trần Minh Khôi';
const key = d => String(d).padStart(3, '0');
const records = Array.from({ length: 147 }, (_, i) => {
  const slot = (i % 7) + SHIFTS[Math.floor(i / 7) % 3][0];
  return { week: oldWeek, name: 'Đỗ Thị Ánh ' + key(i), id: key(i), slots: { [slot]: true }, ts: i + 1 };
});
const cells = {};
for (const r of records) (cells[Object.keys(r.slots)[0]] ??= []).push(r.name);
const archive = { config: { week: oldWeek, per: 2 }, schedule: { week: oldWeek, cells }, registrations: records, archivedAt: 100 };
const future = Date.now() + 86400000;
await db.doc('meda/config').set({ week, per: 3, deadline: new Date(future).toISOString() });
await changeCycle(db, { prepare: true });
assert.equal((await db.doc('meda/config').get()).get('deadlineMs'), future);
await db.doc('meda_archive/' + oldWeek).set(archive);
await db.doc('meda_regs/legacy').set({ id: 'legacy', week: oldWeek, name: 'Hồ An', slots: { '0C': true }, ts: 1 });
const legacyId = week + '_nguyen-ha';
await db.doc('meda_regs/' + legacyId).set({ id: legacyId, week, name: 'Nguyễn Hà', slots: { '5T2': true }, ts: 2 });
for (const role of ['employee', 'admin', 'unassigned', 'legacy']) {
  await accounts(server).createUser({ uid: role, email: role + '@meda.test', password });
  if (role !== 'unassigned') await db.doc('meda_roles/' + role).set(
    role === 'legacy' ? { role: 'employee', legacyRegistrationId: legacyId } : { role });
}
const clients = [];
async function client(role, loginPassword = password) {
  const app = initializeApp({ apiKey: 'demo-key', projectId }, role);
  clients.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://' + process.env.FIREBASE_AUTH_EMULATOR_HOST, { disableWarnings: true });
  const store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port));
  if (role === 'anonymous') await signInAnonymously(auth);
  else if (role !== 'guest') await signInWithEmailAndPassword(auth, role + '@meda.test', loginPassword);
  return store;
}
const denied = operation => assert.rejects(operation, e => e.code === 'permission-denied');
const staff = await client('anonymous'), guest = await client('guest'), unknown = await client('unassigned');
const staffUid = getAuth(staff.app).currentUser.uid;
assert.equal((await getDoc(doc(staff, 'meda/config'))).get('week'), week);
await denied(getDoc(doc(staff, 'meda_roles/' + staffUid)));
await denied(getDocs(collection(staff, 'meda_archive')));
await denied(getDocs(collection(staff, 'meda_regs')));
for (const name of ['meda_staff', 'meda_checklist_weeks', 'meda_checklist_submissions', 'meda_registration_weeks', 'meda_publications']) {
  await denied(getDocs(collection(staff, name)));
}
await denied(getDoc(doc(staff, 'meda_operations/checklist')));
await denied(getDoc(doc(guest, 'meda/config')));
await denied(getDocs(collection(guest, 'meda')));
await denied(setDoc(doc(staff, 'meda/checklistForm'), { url: 'https://example.com/' }));
await denied(getDoc(doc(unknown, 'meda/config')));
await denied(setDoc(doc(staff, 'meda_roles/' + staffUid), { role: 'admin' }));
await denied(updateDoc(doc(staff, 'meda/config'), { locked: true }));
await denied(getDoc(doc(staff, 'meda_regs/' + legacyId)));
const legacy = await client('legacy');
await updateDoc(doc(legacy, 'meda_regs/' + legacyId), { owner: 'legacy', slots: { '5T2': true, '2C': true } });
assert.equal((await db.doc('meda_regs/' + legacyId).get()).get('ts'), 2);
console.log('PASS membership, least-privilege access and legacy record ownership');

await mkdir('test-results', { recursive: true });
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true });
const issues = [];
async function openView(role, width, context) {
  context ??= await browser.newContext({ timezoneId: 'America/New_York' });
  const page = await context.newPage();
  await page.setViewportSize({ width, height: 800 });
  page.on('pageerror', error => issues.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') issues.push(msg.text()); });
  await page.goto(site + '/medatime.html?emulators=1#registration');
  await page.waitForURL('**/index.html?emulators=1#registration');
  if (role === 'admin') {
    await page.locator('#switch-view').click();
    assert.equal(new URL(page.url()).searchParams.get('view'), 'admin');
    await page.locator('#login-user').fill('admin');
    await page.locator('#login-pass').fill(password);
    await page.locator('#login-btn').click();
    await page.locator('#admin-week').waitFor();
    assert.equal(await page.locator('#registration').isVisible(), false);
  } else {
    await page.locator('#emp-name').waitFor().catch(async error => {
      throw new Error('Employee page did not show the registration form.\n' +
        (await page.locator('main').innerText()) + '\n' + issues.join('\n'), { cause: error });
    });
    assert.equal(await page.locator('#login-view').isVisible(), false);
  }
  return page;
}
async function textAppears(page, selector, value) {
  await page.locator(selector).filter({ hasText: value }).first().waitFor();
}
async function pdfDownload(page, button, filename) {
  const timeout = 30000;
  const [download] = await Promise.all([page.waitForEvent('download', { timeout }), button.click()]);
  assert.match(download.suggestedFilename(), /^MeDa_Lich_[0-9-]+\.pdf$/);
  await download.saveAs(filename);
  const pdf = await getDocument({ data: new Uint8Array(await readFile(filename)), useSystemFonts: false }).promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const [, , width, height] = page.view;
    assert.ok(width > height);
    const { items } = await page.getTextContent();
    for (const word of items.filter(w => w.str?.trim())) {
      assert.ok(word.transform[4] >= 0 && word.transform[4] + word.width <= width + 0.5 &&
        word.transform[5] >= 0 && word.transform[5] + word.height <= height + 0.5, word.str);
    }
    const text = items.map(w => w.str || '').join(' ').replace(/\s+/g, ' ').normalize('NFC');
    assert.ok(text.includes('Trang ' + p + ' / ' + pdf.numPages), text.slice(-150));
    assert.ok(text.includes('Ca đăng ký') || SHIFTS.every(([, name, time]) => text.includes(name) && text.includes(time)));
    pages.push(text);
  }
  await pdf.destroy();
  return pages;
}

try {
  const emp = await openView('employee', 360);
  const manager = await openView('admin', 1200, emp.context());
  await manager.reload();
  await manager.locator('#admin-week').waitFor();
  const separateTab = await emp.context().newPage();
  await separateTab.goto(manager.url());
  await separateTab.locator('#login-btn').waitFor();
  await separateTab.locator('#login-user').fill('employee@meda.test');
  await separateTab.locator('#login-pass').fill(password);
  await separateTab.locator('#login-btn').click();
  await textAppears(separateTab, '#login-error', 'quyền quản lý');
  assert.equal(await separateTab.locator('#management').isVisible(), false);
  await separateTab.close();
  assert.equal(await emp.locator('#history').isVisible(), false);
  assert.equal(await emp.locator('#performance').isVisible(), false);
  assert.ok(await emp.locator('img.header-logo').evaluate(img => img.complete && img.naturalWidth === 960));
  await emp.route('https://docs.google.com/forms/**', route =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>Checklist giả lập</h1>' }));
  await emp.locator('#employee-actions a[href="#checklist"]').click();
  await emp.frameLocator('#checklist-frame').getByText('Checklist giả lập').waitFor();
  assert.equal(await emp.locator('#checklist-external').getAttribute('href'), 'https://forms.gle/AKAbMHwniQSS1ptg9');
  assert.match(await emp.locator('#checklist-frame').getAttribute('src'), /1FAIpQLSfVIlcPTrKjf4EWkSth-qwfevBXUHHTj-zSu2L90gkDoJGxTA\/viewform\?embedded=true$/);
  const currentForm = 'https://docs.google.com/forms/d/e/demo-responder/viewform?resourcekey=testing';
  await db.doc('meda/checklistForm').set({ url: currentForm });
  assert.equal((await getDoc(doc(guest, 'meda/checklistForm'))).get('url'), currentForm);
  await emp.reload();
  await emp.frameLocator('#checklist-frame').getByText('Checklist giả lập').waitFor();
  assert.equal(await emp.locator('#checklist-frame').getAttribute('src'), currentForm + '&embedded=true');
  await emp.locator('#employee-actions a[href="#registration"]').click();
  await emp.locator('#checklist').waitFor({ state: 'hidden' });
  for (const [code, name] of [['NV01', fullName], ['NV02', nextName]]) {
    await manager.locator('#staff-code').fill(code);
    await manager.locator('#staff-name').fill(name);
    await manager.locator('#admin-staff button[type=submit]').click();
    await textAppears(manager, '#admin-staff table', code);
  }
  await emp.locator('#emp-name').fill(fullName);
  await emp.locator('#emp-code').fill('nv01');
  await emp.locator('[data-k="0C"]').click();
  await emp.locator('[data-k="6T2"]').click();
  await textAppears(emp, '#selected-count', '2 ca');
  await textAppears(emp, '#save-status', 'Đã lưu');
  await textAppears(emp, '#my-review', fullName);
  await textAppears(manager, '#roster', fullName);
  await emp.reload();
  await textAppears(emp, '#my-review', 'Chủ nhật');
  await emp.locator('[data-k="1T1"]').click();
  await emp.reload(); // A pending local draft resumes even before its debounce fires.
  await textAppears(emp, '#my-review', 'Thứ 3');
  await manager.locator('#lock-toggle').click();
  await textAppears(emp, '#status-badge', 'Đã khóa');
  const regId = week + '_' + staffUid;
  await denied(setDoc(doc(staff, 'meda_regs/' + regId), {
    id: regId, name: 'Đã khóa', owner: staffUid, week, slots: { '0C': true }, ts: serverTimestamp(),
  }));
  const submitted = (await db.collection('meda_regs').where('name', '==', fullName).get()).docs[0];
  assert.notEqual(submitted.get('owner'), staffUid);
  assert.equal(submitted.get('employeeCode'), 'NV01');
  await denied(getDoc(doc(staff, 'meda_regs/' + submitted.id)));
  await manager.locator('#admin-schedule .btn-primary').click();
  await textAppears(emp, '#emp-schedule', fullName);
  assert.ok((await db.doc('meda_publications/' + week).get()).get('assignments.0C')
    .some(assignment => assignment.name === fullName && assignment.employeeCode === 'NV01'));
  await denied(getDoc(doc(staff, 'meda_publications/' + week)));
  await manager.setViewportSize({ width: 360, height: 740 });
  assert.ok(await manager.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await emp.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const current = await pdfDownload(manager, manager.locator('#admin-schedule .btn-accent'), 'test-results/current-week.pdf');
  for (const day of DAY_NAMES) assert.ok(current[0].includes(day));
  assert.ok(current.join(' ').includes(fullName));
  await manager.locator('#history summary').first().click();
  await textAppears(manager, '.archive-body', '147 người');
  const pages = await pdfDownload(manager, manager.locator('.archive-body button'), 'test-results/archived-week.pdf');
  assert.ok(pages.length > 3);
  const scheduleText = pages.filter(p => !p.includes('Danh sách đăng ký')).join(' ');
  const rosterText = pages.filter(p => p.includes('Danh sách đăng ký')).join(' ');
  for (const record of records) {
    assert.ok(scheduleText.includes(record.name), 'Missing assignment ' + record.name);
    assert.ok(rosterText.includes(record.name), 'Missing roster entry ' + record.name);
  }
  for (const day of DAY_NAMES) assert.ok(scheduleText.includes(day));
  console.log('PASS mobile and desktop, submit/edit, publication, current PDF and ' + pages.length + '-page historical PDF (147 assignments + 147 roster entries)');
  await manager.locator('#admin-deadline').fill('2020-01-01T18:00');
  await manager.locator('#admin-config .btn-primary').click();
  await textAppears(manager, '#dl-text', '2020');
  await manager.locator('#lock-toggle').click();
  await emp.locator('#emp-name').waitFor();
  await emp.locator('[data-k="2C"]').click();
  await textAppears(emp, '#my-review', 'Thứ 4');
  await denied(updateDoc(doc(staff, 'meda_regs/' + submitted.id), { name: 'Khác' }));
  assert.equal(await emp.locator('#emp-name').getAttribute('readonly'), '');
  const otherStaffTab = await emp.context().newPage();
  await otherStaffTab.goto(site + '/index.html?emulators=1');
  await textAppears(otherStaffTab, '#my-review', fullName);
  await emp.locator('[data-k="4T1"]').click();
  await emp.locator('#next-employee').click(); // Must flush the first person's last edit.
  await emp.waitForFunction(() => document.querySelector('#emp-name')?.value === '' &&
    !document.querySelector('#emp-name').disabled);
  assert.equal(await emp.locator('#emp-code').inputValue(), '');
  assert.equal(await emp.locator('.chip[aria-pressed="true"]').count(), 0);
  await emp.locator('#emp-name').fill(nextName);
  await emp.locator('[data-k="3T2"]').click();
  await textAppears(emp, '#save-status', 'Đã lưu đăng ký của ' + nextName);
  await textAppears(otherStaffTab, '#my-review', nextName);
  await otherStaffTab.close();
  await textAppears(manager, '#roster', nextName);
  await textAppears(manager, '#roster', fullName);
  const first = await submitted.ref.get();
  const second = (await db.collection('meda_regs').where('name', '==', nextName).get()).docs[0];
  assert.notEqual(second.get('owner'), first.get('owner'));
  assert.deepEqual(first.get('slots'), { '0C': true, '6T2': true, '1T1': true, '2C': true, '4T1': true });
  assert.equal(first.get('ts').toMillis(), submitted.get('ts').toMillis());
  assert.deepEqual(second.get('slots'), { '3T2': true });
  await emp.reload();
  await textAppears(emp, '#my-review', nextName);
  console.log('PASS two employees registered on one device, pending edit survived refresh and handoff, both records preserved');
  await manager.locator('#admin-schedule .btn-outline').click();
  await textAppears(emp, '#emp-schedule', 'chưa được');
  assert.equal((await db.doc('meda_publications/' + week).get()).exists, false);
  await manager.locator('#lock-toggle').click();
  await manager.locator('#admin-schedule .btn-primary').click();
  await textAppears(emp, '#emp-schedule', fullName);
  await manager.locator('#tab-logout').click();
  await manager.locator('#login-btn').waitFor();
  assert.equal(await manager.locator('.archive-record').count(), 0);
  await manager.locator('#switch-view').click();
  await textAppears(manager, '#my-review', nextName);
  await emp.close();
  await manager.context().close();

  // The Apps Script worker uses the same archival transaction over Firestore REST.
  const trigger = () => changeCycle(restDb, { instant: saturday });
  await Promise.all([trigger(), trigger()]);
  const newConfig = (await db.doc('meda/config').get()).data();
  assert.equal(newConfig.week, nextWeek);
  assert.equal(newConfig.locked, false);
  assert.equal(newConfig.per, 3);
  assert.equal((await db.collection('meda_regs').where('week', '==', nextWeek).get()).size, 0);
  assert.equal((await db.collection('meda_regs').where('week', '==', week).get()).size, 3);
  assert.equal((await db.doc('meda/schedule').get()).exists, false);
  assert.ok((await db.doc('meda_publications/' + week).get()).exists);
  assert.deepEqual((await db.doc('meda_archive/' + oldWeek).get()).data(), archive);
  assert.equal((await db.collection('meda_archive').get()).size, 2);
  assert.ok((await db.doc('meda_archive/' + week).get()).get('schedule').cells['0C'].includes(fullName));
  const adminAfter = await openView('admin', 1024);
  await adminAfter.locator('#history summary').first().click();
  await textAppears(adminAfter, '.archive-body', fullName);
  await textAppears(adminAfter, '.archive-body', '3 người');
  const empAfter = await openView('employee', 390);
  assert.equal(await empAfter.locator('#emp-name').inputValue(), '');
  await empAfter.locator('#emp-name').fill(fullName);
  await empAfter.locator('[data-k="0C"]').click();
  await textAppears(empAfter, '#my-review', fullName);
  await adminAfter.locator('#lock-toggle').click();
  await textAppears(empAfter, '#status-badge', 'Đã khóa');
  await trigger();
  assert.equal((await db.doc('meda/config').get()).get('locked'), true);
  assert.equal((await db.collection('meda_archive').get()).size, 2);
  // A manual switch must also preserve a pre-existing legacy archive with the same ID.
  const previousArchive = { ...archive, config: { week: nextWeek }, archivedAt: 1 };
  await db.doc('meda_archive/' + nextWeek).set(previousArchive);
  adminAfter.once('dialog', dialog => dialog.accept());
  await adminAfter.locator('#admin-week').fill(offsetDay(14));
  await adminAfter.locator('#admin-config .btn-primary').click();
  await textAppears(empAfter, '#status-badge', 'Đang mở');
  await empAfter.locator('#emp-name').waitFor();
  assert.equal(await empAfter.locator('#emp-name').inputValue(), '');
  assert.deepEqual((await db.doc('meda_archive/' + nextWeek).get()).data(), previousArchive);
  assert.equal((await db.doc('meda_archive/' + nextWeek + '~' + offsetDay(14)).get()).get('config.week'), nextWeek);
  const saved = await db.collection('meda_regs').where('week', '==', nextWeek).get();
  assert.equal(saved.size, 1);
  assert.equal(saved.docs[0].get('name'), fullName);
  await adminAfter.locator('#current-pass').fill(password);
  await adminAfter.locator('#new-pass').fill(updatedPassword);
  await adminAfter.locator('#admin-account button').click();
  await textAppears(adminAfter, '#toast', 'Đã cập nhật mật khẩu');
  await adminAfter.locator('#tab-logout').click();
  await adminAfter.locator('#login-user').fill('admin@meda.test');
  await adminAfter.locator('#login-pass').fill(updatedPassword);
  await adminAfter.locator('#login-btn').click();
  await adminAfter.locator('#admin-week').waitFor();
  await empAfter.context().close();
  // A stale publication left by the old week picker also survives cutover.
  const oldPublication = { week: oldWeek, cells: { '6C': ['Lê Ánh'] }, at: 4 };
  await db.doc('meda/schedule').set(oldPublication);
  await changeCycle(db, { prepare: true });
  await changeCycle(db, { prepare: true });
  assert.equal((await db.doc('meda/schedule').get()).exists, false);
  const preserved = await db.collection('meda_archive').get();
  assert.equal(preserved.docs.filter(d => d.get('schedule.at') === 4).length, 1);
  await checkOperations(adminAfter);
  await checkPlannedWindow();
  await adminAfter.context().close();
  assert.deepEqual(issues, [], 'Unexpected browser errors');
  console.log('PASS deadline override, unpublish, logout, background Saturday reset, concurrent replay, preserved history and next-week registration. No browser errors.');
} finally {
  await browser.close();
  await Promise.all(clients.map(app => deleteApp(app)));
  await db.terminate();
}

async function checkOperations(manager) {
  const { syncPublication, reviewMissingChecklists, reviewRegistrationDeadline, queueRegistration } = require('./workforce.js');
  const { activateChecklist, recordSubmission } = require('./checklist.js');
  const { pollRegistrations } = require('../scripts/spark-operations.cjs');
  const { messageRef, queueEntry, deliverMessage } = require('./zalo.js');
  const formId = 'demo-checklist-form';
  const fixtureWeek = '2025-12-29';
  const activatedAt = Date.parse('2025-12-28T08:00:00+07:00');
  const endsAt = Date.parse(fixtureWeek + 'T16:00:00+07:00');
  assert.equal(await activateChecklist(restDb, formId, activatedAt), activatedAt);
  await db.doc('meda_archive/' + fixtureWeek).set({
    config: { week: fixtureWeek },
    schedule: { week: fixtureWeek, cells: { '0C': [fullName, nextName] }, at: activatedAt },
  });
  await syncPublication(restDb, fixtureWeek, endsAt, true);
  const send = body => recordSubmission(restDb, body, Date.now());
  const form = { type: 'submission', formId, responseId: 'checklist-1', employee: 'NV01',
    date: fixtureWeek, shift: 'Chiều', submittedAt: endsAt,
    answers: [{ label: 'Vệ sinh', type: 'MULTIPLE_CHOICE', value: 'Hoàn thành' },
      { label: 'Kiểm tra quầy', type: 'GRID', value: '', rows: [{ label: 'Lau máy pha', value: 'Chưa hoàn thành' }] },
      { label: 'Bàn giao', type: 'PARAGRAPH_TEXT', value: 'Đã chốt sổ.\n<img src=x onerror=alert(1)>' }] };
  assert.deepEqual((await Promise.all([send(form), send(form)])).sort(), ['accepted', 'duplicate']);
  const responsePath = 'meda_checklist_submissions/' + messageRef(db, 'checklist', formId, form.responseId).id;
  assert.deepEqual((await db.doc(responsePath).get()).get('assessment'), { completed: 1, incomplete: 1 });
  for (const user of [staff, guest, unknown, legacy]) await denied(getDoc(doc(user, responsePath)));
  await denied(setDoc(doc(await client('admin', updatedPassword), responsePath), { answers: [] }));
  await reviewMissingChecklists(restDb, endsAt + 60000);
  await reviewMissingChecklists(restDb, endsAt + 60000);
  const readQueue = async () => (await db.collection('meda_zalo_queue').get()).docs.map(doc => doc.get('parts').join('\n'));
  const missing = (await readQueue()).filter(message => message.includes('Thiếu checklist cuối ca'));
  assert.equal(missing.length, 1);
  assert.match(missing[0], /NV02/);
  assert.doesNotMatch(missing[0], /NV01/);
  assert.equal(await send({ ...form, responseId: 'checklist-2', employee: 'NV02', submittedAt: endsAt + 90000 }), 'accepted');
  const messages = await readQueue();
  assert.equal(messages.filter(message => message.startsWith('Checklist đúng hạn')).length, 1);
  assert.ok(messages.some(message => message.includes('Checklist nộp muộn') && message.includes('Đã chốt sổ.')));
  assert.equal(await send({ ...form, responseId: 'checklist-3', submittedAt: endsAt + 120000,
    answers: [{ label: 'Vệ sinh', type: 'MULTIPLE_CHOICE', value: 'Đạt' }] }), 'accepted');
  assert.equal(await send({ ...form, responseId: 'checklist-4', submittedAt: endsAt + 60000 }), 'accepted');
  const recorded = (await db.doc('meda_checklist_weeks/' + fixtureWeek).get()).get('items')[fixtureWeek + '|C|NV01'];
  assert.equal(recorded.submittedAt, endsAt);
  assert.deepEqual(recorded.assessment, { completed: 1, incomplete: 0 });

  const deadline = Date.now();
  await db.doc('meda/config').set({ week: fixtureWeek, per: 2, deadlineMs: deadline, deadline: new Date(deadline).toISOString() });
  await db.doc('meda_operations/registration').set({ activatedAt });
  const registration = db.doc('meda_regs/operations-test');
  await registration.set({ name: fullName, employeeCode: 'NV01', week: fixtureWeek, ts: deadline - 1, slots: { '0C': true } });
  await Promise.all([reviewRegistrationDeadline(restDb, deadline), reviewRegistrationDeadline(restDb, deadline)]);
  const result = (await db.doc('meda_registration_weeks/' + fixtureWeek).get()).get('employees');
  assert.deepEqual(result.map(person => [person.code, person.registered]), [['NV01', true], ['NV02', false]]);
  const closure = (await readQueue()).filter(message => message.includes('Lịch dự kiến sau khi chốt đăng ký'));
  assert.equal(closure.length, 1);
  assert.ok(closure[0].includes('Chưa đăng ký đúng hạn: ' + nextName + ' (NV02)'));
  await queueRegistration(restDb, registration.id);
  await registration.update({ slots: { '0C': true, '5T1': true }, updatedAt: new Date() });
  await pollRegistrations(restDb, deadline, deadline, Date.now());
  const queuedRegistration = (await messageRef(db, 'registration', registration.id).get()).get('parts').join('\n');
  assert.match(queuedRegistration, /Thứ 7 2026-01-03: Ca 1 tối/);
  await manager.locator('#performance-month').fill('2025-12');
  await manager.getByRole('button', { name: 'Cập nhật', exact: true }).click();
  await textAppears(manager, '#admin-performance tr', '100%');
  const first = manager.locator('#admin-performance tbody tr').filter({ hasText: 'NV01' });
  const second = manager.locator('#admin-performance tbody tr').filter({ hasText: 'NV02' });
  assert.deepEqual((await first.locator('td').allTextContents()).slice(5, 8), ['1', '0', '100%']);
  assert.deepEqual((await second.locator('td').allTextContents()).slice(0, 4), ['1', '0', '1', '0']);
  assert.deepEqual((await second.locator('td').allTextContents()).slice(5, 8), ['1', '1', '50%']);

  const batch = db.batch();
  for (let i = -1; i < 20; i++) {
    batch.set(db.doc('meda_checklist_submissions/pagination-' + i), { employee: 'Phiếu ' + i,
      submittedAt: Date.parse('2025-12-01T00:00:00+07:00') + i, status: 'unmatched', answers: [] });
  }
  await batch.commit();
  await manager.getByText('Câu trả lời checklist theo ngày nộp', { exact: true }).click();
  const raw = manager.locator('.checklist-response').filter({ hasText: 'NV02' });
  await raw.locator('summary').click();
  await textAppears(manager, '.checklist-response[open] dl', 'Lau máy pha');
  assert.equal(await raw.locator('img').count(), 0);
  assert.match(await raw.innerText(), /<img src=x onerror=alert\(1\)>/);
  await manager.getByRole('button', { name: 'Tải thêm', exact: true }).click();
  await textAppears(manager, '.checklist-response summary', 'Phiếu 0');
  assert.equal(await manager.locator('.checklist-response').count(), 24);
  assert.equal(await manager.locator('.checklist-response').filter({ hasText: 'Phiếu -1' }).count(), 0);

  const nextId = 'demo-form-replacement';
  const nextUrl = 'https://docs.google.com/forms/d/e/replaced-checklist/viewform';
  assert.equal(await activateChecklist(restDb, nextId, deadline, { publishedUrl: nextUrl }), null);
  assert.equal(await activateChecklist(restDb, nextId, deadline, { replacesFormId: formId,
    publishedUrl: nextUrl, matchingEnabled: false }), deadline);
  assert.equal(await send(form), 'wrong-form');
  assert.equal(await send({ ...form, formId: nextId, responseId: 'checklist-5', submittedAt: deadline }), 'accepted');
  assert.equal((await db.doc('meda/checklistForm').get()).get('url'), nextUrl);
  const unmatchedRef = messageRef(db, 'checklist', nextId, 'checklist-5');
  assert.equal((await db.doc('meda_checklist_submissions/' + unmatchedRef.id).get()).get('status'), 'unmatched');

  const outgoing = messageRef(db, 'retry-test');
  const text = 'Bàn giao '.repeat(260);
  await outgoing.set(queueEntry(text, deadline));
  const delivered = [];
  await assert.rejects(deliverMessage(restDb, restDb.doc(outgoing.path), async message => {
    if (delivered.length) throw new Error('fake Zalo timeout');
    delivered.push(message);
  }), /fake Zalo timeout/);
  const pending = (await outgoing.get()).data();
  assert.equal(pending.nextPart, 1);
  await deliverMessage(restDb, restDb.doc(outgoing.path), async message => { delivered.push(message); }, pending.nextAttemptAt);
  assert.equal(delivered.length, pending.parts.length);
  assert.ok((await outgoing.get()).get('sentAt'));
  console.log('PASS Google Form selection, private staff records, duplicate/late/missing checklist, weekly Zalo summary, monthly report and Zalo retry.');
}

async function checkPlannedWindow() {
  const plannedWeek = '2080-01-08';
  const currentWeek = '2080-01-01';
  const now = Date.now();
  const current = { week: currentWeek, per: 3, deadlineMs: now + 60000, deadline: new Date(now + 60000).toISOString() };
  const nextCycle = { ...current, week: plannedWeek, opensAtMs: now + 60000 };
  const config = db.doc('meda/config');
  await config.set({ ...current, nextCycle });
  const draft = week => ({ id: week + '_' + staffUid, week, owner: staffUid,
    name: 'Kiểm tra ngày chốt', slots: { '0C': true }, ts: serverTimestamp(), updatedAt: serverTimestamp() });
  const planned = draft(plannedWeek);
  const plannedRef = doc(staff, 'meda_regs/' + planned.id);
  await denied(setDoc(plannedRef, planned));
  await config.update({ nextCycle: { ...nextCycle, opensAtMs: now - 1 } });
  assert.equal((await config.get()).get('week'), currentWeek);
  await denied(setDoc(doc(staff, 'meda_regs/' + draft(currentWeek).id), draft(currentWeek)));
  await setDoc(plannedRef, planned);
  await config.update({ nextCycle: { ...nextCycle, opensAtMs: now - 1, deadlineMs: now - 1 } });
  await denied(updateDoc(plannedRef, { slots: { '1T1': true }, updatedAt: serverTimestamp() }));
  console.log('PASS Firestore opens and closes the preplanned week using server time before archival.');
}
