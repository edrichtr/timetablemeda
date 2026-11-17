import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
const projectId = process.env.GCLOUD_PROJECT || 'demo-meda';
assert.match(projectId, /^demo-/, 'Use a disposable demo project');
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  assert.match(process.env[key] || '', /^(localhost|127\.0\.0\.1):\d+$/, 'Run inside the local Emulator Suite');
}
const server = adminApp({ projectId }, 'fixtures');
const db = database(server);
const site = process.env.MEDA_TEST_SITE || 'http://127.0.0.1:5000';
const week = activeMonday(new Date());
const offsetDay = days => new Date(Date.parse(week) + days * 86400000).toISOString().slice(0, 10);
const oldWeek = offsetDay(-7), nextWeek = offsetDay(7);
const saturday = new Date(offsetDay(5) + 'T00:00:00+07:00').toISOString();
const password = 'Test-only-80692';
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
async function client(role) {
  const app = initializeApp({ apiKey: 'demo-key', projectId }, role);
  clients.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://' + process.env.FIREBASE_AUTH_EMULATOR_HOST, { disableWarnings: true });
  const store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port));
  if (role === 'anonymous') await signInAnonymously(auth);
  else if (role !== 'guest') await signInWithEmailAndPassword(auth, role + '@meda.test', password);
  return store;
}
const denied = operation => assert.rejects(operation, e => e.code === 'permission-denied');
const staff = await client('anonymous'), guest = await client('guest'), unknown = await client('unassigned');
const staffUid = getAuth(staff.app).currentUser.uid;
assert.equal((await getDoc(doc(staff, 'meda/config'))).get('week'), week);
await denied(getDoc(doc(staff, 'meda_roles/' + staffUid)));
await denied(getDocs(collection(staff, 'meda_archive')));
await denied(getDocs(collection(staff, 'meda_regs')));
await denied(getDoc(doc(guest, 'meda/config')));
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
    await page.locator('#emp-name').waitFor();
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
  assert.ok(await emp.locator('img.header-logo').evaluate(img => img.complete && img.naturalWidth === 960));
  await emp.locator('#emp-name').fill(fullName);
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
  await denied(getDoc(doc(staff, 'meda_regs/' + submitted.id)));
  await manager.locator('#admin-schedule .btn-primary').click();
  await textAppears(emp, '#emp-schedule', fullName);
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

  // Cloud Scheduler itself has no emulator. Invoke the exported Gen 2 handler
  // with the same event it receives in production and the real emulated database.
  const { weeklyReset } = require('./index.js');
  const trigger = () => weeklyReset.run({ scheduleTime: saturday, jobName: 'weeklyReset' });
  await Promise.all([trigger(), trigger()]);
  const newConfig = (await db.doc('meda/config').get()).data();
  assert.equal(newConfig.week, nextWeek);
  assert.equal(newConfig.locked, false);
  assert.equal(newConfig.per, 3);
  assert.equal((await db.collection('meda_regs').where('week', '==', nextWeek).get()).size, 0);
  assert.equal((await db.collection('meda_regs').where('week', '==', week).get()).size, 3);
  assert.equal((await db.doc('meda/schedule').get()).exists, false);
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
  await adminAfter.locator('#new-pass').fill('Updated-local-pass1');
  await adminAfter.locator('#admin-account button').click();
  await textAppears(adminAfter, '#toast', 'Đã cập nhật mật khẩu');
  await adminAfter.locator('#tab-logout').click();
  await adminAfter.locator('#login-user').fill('admin@meda.test');
  await adminAfter.locator('#login-pass').fill('Updated-local-pass1');
  await adminAfter.locator('#login-btn').click();
  await adminAfter.locator('#admin-week').waitFor();
  await adminAfter.context().close();
  await empAfter.context().close();
  // A stale publication left by the old week picker also survives cutover.
  const oldPublication = { week: oldWeek, cells: { '6C': ['Lê Ánh'] }, at: 4 };
  await db.doc('meda/schedule').set(oldPublication);
  await changeCycle(db, { prepare: true });
  await changeCycle(db, { prepare: true });
  assert.equal((await db.doc('meda/schedule').get()).exists, false);
  const preserved = await db.collection('meda_archive').get();
  assert.equal(preserved.docs.filter(d => d.get('schedule.at') === 4).length, 1);
  assert.deepEqual(issues, [], 'Unexpected browser errors');
  console.log('PASS deadline override, unpublish, logout, background Saturday reset, concurrent replay, preserved history and next-week registration. No browser errors.');
} finally {
  await browser.close();
  await Promise.all(clients.map(app => deleteApp(app)));
  await db.terminate();
}
