import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithEmailAndPassword, connectAuthEmulator } from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  collection,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { DAY_NAMES, SHIFTS } from '../js/constants.js';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp: adminApp } = require('firebase-admin/app');
const { getFirestore: database } = require('firebase-admin/firestore');
const { getAuth: accounts } = require('firebase-admin/auth');
const { changeCycle, activeMonday } = require('./cycle.js');
const { createFirestore } = require('../scripts/firestore-rest.cjs');

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const projectId = process.env.GCLOUD_PROJECT || 'demo-meda';
assert.match(projectId, /^demo-/, 'Use a disposable demo project');
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  assert.match(process.env[key] || '', /^(localhost|127\.0\.0\.1):\d+$/, 'Run inside the local Emulator Suite');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

let localServer = null;
async function ensureStaticSite() {
  if (process.env.MEDA_TEST_SITE) return process.env.MEDA_TEST_SITE.replace(/\/+$/, '');
  localServer = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/' || reqUrl.pathname === '/timetablemeda') {
        res.writeHead(302, { Location: '/timetablemeda/' + reqUrl.search });
        res.end();
        return;
      }
      let rel = decodeURIComponent(reqUrl.pathname);
      if (rel.startsWith('/timetablemeda/')) rel = rel.slice('/timetablemeda'.length);
      rel = rel.replace(/^\/+/, '');
      if (!rel || rel.endsWith('/')) rel += 'index.html';
      let target = resolve(repoRoot, rel);
      if (!target.startsWith(repoRoot)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      try {
        const info = await stat(target);
        if (info.isDirectory()) target = join(target, 'index.html');
      } catch { /* fall through to readFile / 404 */ }
      const body = await readFile(target);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(target).toLowerCase()] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  });
  await new Promise(resolveListen => localServer.listen(0, '127.0.0.1', resolveListen));
  const addr = localServer.address();
  return `http://127.0.0.1:${addr.port}/timetablemeda`;
}

const server = adminApp({ projectId }, 'fixtures');
const db = database(server);
const restDb = createFirestore({
  projectId,
  newId: randomUUID,
  wait: ms => new Promise(resolveWait => setTimeout(resolveWait, ms)),
  async request(path, body) {
    const response = await fetch('http://' + process.env.FIRESTORE_EMULATOR_HOST + '/v1/' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (response.ok) return result;
    throw Object.assign(new Error(JSON.stringify(result)), { code: result.error?.status });
  },
});

const site = await ensureStaticSite();
const week = activeMonday(new Date());
const offsetDay = days => new Date(Date.parse(week) + days * 86400000).toISOString().slice(0, 10);
const oldWeek = offsetDay(-7);
const nextWeek = offsetDay(7);
const saturday = new Date(offsetDay(5) + 'T00:00:00+07:00').toISOString();
const password = 'Test-only-80692';
const fullName = 'Đặng Nguyễn Thảo Vy';
const nextName = 'Trần Minh Khôi';
const key = d => String(d).padStart(3, '0');
const records = Array.from({ length: 147 }, (_, i) => {
  const slot = (i % DAY_NAMES.length) + SHIFTS[Math.floor(i / DAY_NAMES.length) % 3][0];
  return { week: oldWeek, name: 'Đỗ Thị Ánh ' + key(i), id: key(i), slots: { [slot]: true }, ts: i + 1 };
});
const cells = {};
for (const r of records) (cells[Object.keys(r.slots)[0]] ??= []).push(r.name);
const archive = { config: { week: oldWeek, per: 2 }, schedule: { week: oldWeek, cells }, registrations: records, archivedAt: 100 };
const future = Date.now() + 86400000;
await db.doc('meda/config').set({ week, per: 3, deadline: new Date(future).toISOString(), locked: false, forceOpen: true });
await changeCycle(db, { prepare: true });
assert.equal((await db.doc('meda/config').get()).get('deadlineMs'), future);
await db.doc('meda_archive/' + oldWeek).set(archive);
await db.doc('meda_regs/legacy').set({ id: 'legacy', week: oldWeek, name: 'Hồ An', slots: { '0C': true }, ts: 1 });
const legacyId = week + '_nguyen-ha';
await db.doc('meda_regs/' + legacyId).set({ id: legacyId, week, name: 'Nguyễn Hà', slots: { '4T2': true }, ts: 2 });

for (const role of ['employee', 'admin', 'unassigned', 'legacy']) {
  await accounts(server).createUser({ uid: role, email: role + '@meda.test', password });
  if (role !== 'unassigned') {
    await db.doc('meda_roles/' + role).set(
      role === 'legacy' ? { role: 'employee', legacyRegistrationId: legacyId } : { role },
    );
  }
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
const staff = await client('anonymous');
const guest = await client('guest');
const unknown = await client('unassigned');
const adminClient = await client('admin');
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
await updateDoc(doc(legacy, 'meda_regs/' + legacyId), { owner: 'legacy', slots: { '4T2': true, '2C': true } });
assert.equal((await db.doc('meda_regs/' + legacyId).get()).get('ts'), 2);

// Employee delete rules: own open registration can be cancelled, locked or foreign cannot
const ownRuleDocId = week + '_' + staffUid;
await setDoc(doc(staff, 'meda_regs/' + ownRuleDocId), {
  id: ownRuleDocId, name: 'Test Delete', owner: staffUid, week, slots: { '0C': true }, ts: serverTimestamp(), updatedAt: serverTimestamp(),
});
await denied(deleteDoc(doc(legacy, 'meda_regs/' + ownRuleDocId)));
await deleteDoc(doc(staff, 'meda_regs/' + ownRuleDocId));
assert.equal((await db.doc('meda_regs/' + ownRuleDocId).get()).exists, false);

await db.doc('meda/config').update({ locked: true });
await db.doc('meda_regs/' + ownRuleDocId).set({
  id: ownRuleDocId, name: 'Locked Delete', owner: staffUid, week, slots: { '0C': true }, ts: new Date(),
});
await denied(deleteDoc(doc(staff, 'meda_regs/' + ownRuleDocId)));
await db.doc('meda_regs/' + ownRuleDocId).delete();
await db.doc('meda/config').update({ locked: false });

// Zalo Vault list protection: even admin cannot list zalo_vault
const testVaultPass = 'TestVaultPass123';
const vaultDocId = createHash('sha256').update('meda-zalo-vault:doc:' + testVaultPass).digest('hex');
await db.doc('meda_operations/zaloVaultMeta').set({ initialized: true, updatedAt: Date.now() });
await db.doc('zalo_vault/' + vaultDocId).set({
  apiType: 'zalo-bot', botToken: '', apiEndpoint: 'https://bot-api.zaloplatforms.com/bot{TOKEN}/sendMessage',
  deliveryMode: 'direct-with-queue', webhookUrl: '', webhookSecret: '', adminChatId: '', groupChatId: '',
  lastTestedAt: null, lastTestError: '', version: 1, updatedAt: Date.now(),
});
await denied(getDocs(collection(staff, 'zalo_vault')));
await denied(getDocs(collection(adminClient, 'zalo_vault')));
await denied(getDoc(doc(staff, 'zalo_vault/' + vaultDocId)));
assert.equal((await getDoc(doc(adminClient, 'zalo_vault/' + vaultDocId))).exists(), true);
console.log('PASS membership, least-privilege access, cancel-delete rules, zalo_vault isolation and legacy ownership');

await mkdir('test-results', { recursive: true });
const screenshotDir = process.env.MEDA_SCREENSHOT_DIR || '';
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
async function snap(page, filename) {
  if (!screenshotDir) return;
  await page.screenshot({ path: join(screenshotDir, filename), fullPage: true });
}
const swResponse = await fetch(site + '/sw.js');
assert.equal(swResponse.status, 200);
const swBody = await swResponse.text();
assert.ok(swBody.includes('precacheAndRoute') && !swBody.includes('DejaVuSans.ttf'), 'sw.js must precache app shell and exclude DejaVuSans.ttf');
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true });
const issues = [];

async function openView(role, width, context, expectedWeek = week) {
  context ??= await browser.newContext({ timezoneId: 'America/New_York' });
  const page = await context.newPage();
  await page.setViewportSize({ width, height: 800 });
  page.on('pageerror', error => issues.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') issues.push(msg.text()); });

  if (role === 'admin') {
    await page.goto(site + '/?view=admin&emulators=1');
    await page.locator('#admin-login-user').fill('admin');
    await page.locator('#admin-login-pass').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập Dashboard' }).click();
    await page.getByRole('heading', { name: 'Xếp lịch & Mở đơn' }).waitFor();
    await page.getByText('Điều phối Tuần ' + expectedWeek).waitFor();
  } else {
    await page.goto(site + '/medatime.html?emulators=1');
    await page.waitForURL('**/timetablemeda/?emulators=1');
    await page.getByText('Đơn đăng ký ca tuần ' + expectedWeek).waitFor();
  }
  return page;
}

async function pdfDownload(page, button, filename) {
  const timeout = 30000;
  const [download] = await Promise.all([page.waitForEvent('download', { timeout }), button.click()]);
  assert.match(download.suggestedFilename(), /^MeDa_Lich_[0-9-]+\.pdf$/);
  await download.saveAs(filename);
  const pdf = await getDocument({ data: new Uint8Array(await readFile(filename)), useSystemFonts: false }).promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const pdfPage = await pdf.getPage(p);
    const [, , width, height] = pdfPage.view;
    assert.ok(width > height);
    const { items } = await pdfPage.getTextContent();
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

const navEmp = (page, label) => page.locator('nav[aria-label="Menu điều hướng nhân viên"] button', { hasText: label });
const navAdmin = (page, label) => page.locator('aside button', { hasText: label });

try {
  const emp = await openView('employee', 360);
  const manager = await openView('admin', 1280, emp.context());
  await manager.reload();
  await manager.getByRole('heading', { name: 'Xếp lịch & Mở đơn' }).waitFor();

  // Reject non-admin account on Admin login screen
  const separateTab = await emp.context().newPage();
  await separateTab.goto(site + '/?view=admin&emulators=1');
  await separateTab.locator('#admin-login-user').fill('employee@meda.test');
  await separateTab.locator('#admin-login-pass').fill(password);
  await separateTab.getByRole('button', { name: 'Đăng nhập Dashboard' }).click();
  await separateTab.getByText(/quyền admin/).waitFor();
  assert.equal(await separateTab.locator('aside').isVisible(), false);
  await separateTab.close();

  // Verify brand logo loaded cleanly on mobile
  assert.ok(await emp.locator('img[alt="Mê Đá"]').first().evaluate(img => img.complete && img.naturalWidth === 960));
  assert.ok(await emp.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // Admin creates NV01 & NV02 in Nhân sự & Lưu trữ
  await navAdmin(manager, 'Nhân sự & Lưu trữ').click();
  for (const [code, name] of [['NV01', fullName], ['NV02', nextName]]) {
    await manager.locator('#v3-staff-code').fill(code);
    await manager.locator('#v3-staff-name').fill(name);
    await manager.getByRole('button', { name: 'Thêm nhân viên' }).click();
    await manager.getByText(code, { exact: true }).waitFor();
  }
  await denied(setDoc(doc(staff, 'meda/staffPublic'), { staff: [], updatedAt: Date.now() }));

  // Employee uses integrated StaffIdentityFields combobox (auto-sync name <-> code) on Đăng ký ca tab
  await navEmp(emp, 'Đăng ký ca').click();
  await emp.getByText('2 NV', { exact: true }).waitFor();
  await emp.locator('#reg-emp-code').fill('nv02');
  await emp.waitForFunction((expectedName) => document.querySelector('#reg-emp-name')?.value === expectedName, nextName);
  await emp.locator('button[aria-label="Mở danh sách nhân viên"]').click();
  await emp.locator('[role="listbox"] [role="option"]', { hasText: 'NV01' }).click();
  await emp.waitForFunction(
    (expectedName) =>
      document.querySelector('#reg-emp-name')?.value === expectedName &&
      document.querySelector('#reg-emp-code')?.value === 'NV01',
    fullName,
  );
  await emp.getByText('Tự khớp NV01 ✓').waitFor();
  await emp.locator('form div.rounded-xl', { hasText: 'Thứ 2' }).getByRole('button', { name: /Chiều/ }).click();
  await emp.locator('form div.rounded-xl', { hasText: 'Thứ 6' }).getByRole('button', { name: /Ca 2 tối/ }).click();
  await emp.getByText('2 ca đã chọn').waitFor();
  await emp.getByRole('button', { name: 'Gửi đăng ký ca' }).click();
  await emp.getByRole('button', { name: 'Cập nhật ca đăng ký' }).waitFor();

  // Verify persistence after reload
  await emp.reload();
  await navEmp(emp, 'Đăng ký ca').click();
  await emp.getByRole('button', { name: 'Cập nhật ca đăng ký' }).waitFor();
  await emp.getByText('2 ca đã chọn').waitFor();
  const submitted = (await db.collection('meda_regs').where('name', '==', fullName).get()).docs[0];
  assert.notEqual(submitted.get('owner'), staffUid);
  assert.equal(submitted.get('employeeCode'), 'NV01');
  assert.deepEqual(submitted.get('slots'), { '0C': true, '4T2': true });
  await denied(getDoc(doc(staff, 'meda_regs/' + submitted.id)));

  // Employee submits Web Checklist Đầu ca via Drawer (including Dexie draft auto-save restore + short receipt code)
  await navEmp(emp, 'Checklist').click();
  await emp.getByRole('button', { name: /Báo cáo ĐẦU CA/ }).click();
  const drawer = emp.locator('[role="dialog"]');
  await drawer.waitFor();
  await drawer.getByRole('button', { name: 'Đạt nhanh tất cả' }).click();
  await emp.waitForTimeout(550);
  await emp.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await emp.getByRole('button', { name: /Báo cáo ĐẦU CA/ }).click();
  await drawer.waitFor();
  await drawer.getByText('Đã khôi phục bản nháp chưa nộp ✓').waitFor();
  await drawer.locator('button[aria-label="Mở danh sách nhân viên"]').click();
  await drawer.locator('[role="listbox"] [role="option"]', { hasText: 'NV01' }).click();
  await drawer.getByText('Tự khớp NV01 ✓').waitFor();
  const photoNotes = drawer.getByPlaceholder('Ghi chú ảnh (tuỳ chọn hoặc thay thế khi camera lỗi)…');
  for (let i = 0; i < 3; i++) {
    await photoNotes.nth(i).fill('Đã kiểm tra thực tế ' + (i + 1));
  }
  await drawer.getByRole('button', { name: 'Nộp Checklist Đầu ca' }).click();
  await drawer.waitFor({ state: 'hidden' });
  const webChecklists = (await db.collection('meda_checklist_submissions').where('employee', '==', fullName).get()).docs;
  assert.equal(webChecklists.length, 1);
  assert.equal(webChecklists[0].get('source'), 'web');
  assert.equal(webChecklists[0].get('templateId'), 'dau_ca');
  const receiptShort = '#' + webChecklists[0].id.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase();
  await navEmp(emp, 'Lịch sử').click();
  await emp.getByText(receiptShort, { exact: true }).waitFor();

  // Verify employee can read own checklist submission but cannot read another employee's submission
  const ownChecklistRef = doc(staff, 'meda_checklist_submissions/own-read-check');
  await setDoc(ownChecklistRef, {
    source: 'web',
    owner: staffUid,
    templateId: 'dau_ca',
    templateTitle: 'Checklist Kiểm tra quyền đọc',
    employee: 'NV Quyền Riêng',
    matchedCode: null,
    date: week,
    shift: 'C',
    submittedAt: Date.now(),
    receivedAt: Date.now(),
    status: 'on-time',
    assessment: { completed: 1, incomplete: 0 },
    answers: [{ label: 'Kiểm tra', type: 'MULTIPLE_CHOICE', value: 'Đạt' }],
  });
  assert.equal((await getDoc(ownChecklistRef)).get('owner'), staffUid);
  await denied(getDoc(doc(staff, 'meda_checklist_submissions/' + webChecklists[0].id)));
  await db.doc('meda_checklist_submissions/own-read-check').delete();

  await navEmp(emp, 'Hôm nay').click();
  await emp.getByText('Chào ' + fullName).waitFor();
  await snap(emp, 'employee-today.png');

  // Shared device handoff ("Người tiếp theo") + Cancellation ("Hủy đơn")
  await navEmp(emp, 'Đăng ký ca').click();
  emp.once('dialog', d => d.accept());
  await emp.getByRole('button', { name: /Người tiếp theo/ }).click();
  await emp.waitForFunction(() => document.querySelector('#reg-emp-name')?.value === '');
  await emp.locator('#reg-emp-name').fill(nextName);
  await emp.locator('form div.rounded-xl', { hasText: 'Thứ 5' }).getByRole('button', { name: /Ca 2 tối/ }).click();
  await emp.getByRole('button', { name: 'Gửi đăng ký ca' }).click();
  await emp.getByRole('button', { name: 'Cập nhật ca đăng ký' }).waitFor();

  const secondRegSnap = await db.collection('meda_regs').where('name', '==', nextName).get();
  assert.equal(secondRegSnap.size, 1);
  assert.notEqual(secondRegSnap.docs[0].get('owner'), submitted.get('owner'));

  emp.once('dialog', d => d.accept());
  await emp.getByRole('button', { name: 'Hủy đơn' }).click();
  await emp.getByText('Đã hủy phiếu đăng ký tuần này.').waitFor();
  await emp.getByRole('button', { name: 'Gửi đăng ký ca' }).waitFor();
  const afterCancel = await db.collection('meda_regs').where('name', '==', nextName).get();
  assert.equal(afterCancel.size, 0, 'Remaining docs: ' + JSON.stringify(afterCancel.docs.map(d => d.id)));
  assert.equal((await db.collection('meda_regs').where('name', '==', fullName).get()).size, 1);
  console.log('PASS v3 mobile registration, web checklist drawer submission, shared-device handoff & cancel deletion');

  // Admin: Xếp lịch & Mở đơn -> save perSlot -> lock -> publish -> PDF (current & 147-person archive)
  await navAdmin(manager, 'Xếp lịch & Mở đơn').click();
  await manager.getByText(fullName).first().waitFor();
  await snap(manager, 'admin-schedule.png');
  await manager.locator('#v3-per-slot').fill('4');
  await manager.getByRole('button', { name: 'Lưu định mức' }).click();
  await manager.getByText('Đã lưu định mức 4 nhân viên/ca ✓').waitFor();
  assert.equal((await db.doc('meda/config').get()).get('per'), 4);
  // Restore per=3 via UI before publish/rollover check
  await manager.locator('#v3-per-slot').fill('3');
  await manager.getByRole('button', { name: 'Lưu định mức' }).click();
  await manager.getByText('Đã lưu định mức 3 nhân viên/ca ✓').waitFor();
  assert.equal((await db.doc('meda/config').get()).get('per'), 3);

  await manager.getByRole('button', { name: 'Đóng đơn ngay' }).click();
  await manager.getByText('Đã đóng đăng ký').waitFor();
  await emp.getByText('Đã đóng đơn').waitFor();

  const closedRegId = week + '_' + staffUid;
  await denied(setDoc(doc(staff, 'meda_regs/' + closedRegId), {
    id: closedRegId, name: 'Đã khóa', owner: staffUid, week, slots: { '0C': true }, ts: serverTimestamp(),
  }));

  await manager.getByRole('button', { name: 'Công bố & Gửi Zalo' }).click();
  await emp.getByText('Lịch làm việc đã công bố · Tuần ' + week).waitFor();
  assert.ok((await db.doc('meda_publications/' + week).get()).get('assignments.0C')
    .some(a => a.name === fullName && a.employeeCode === 'NV01'));
  await denied(getDoc(doc(staff, 'meda_publications/' + week)));

  await manager.setViewportSize({ width: 360, height: 740 });
  const layoutCheck = await manager.evaluate(() => {
    const sw = document.documentElement.scrollWidth;
    const iw = innerWidth;
    const offenders = sw > iw
      ? [...document.querySelectorAll('*')]
        .filter(el => el.getBoundingClientRect().right > iw + 1)
        .slice(0, 5)
        .map(el => `${el.tagName}.${String(el.className || '').slice(0, 60)} right=${Math.round(el.getBoundingClientRect().right)}`)
      : [];
    return { sw, iw, offenders };
  });
  assert.ok(
    layoutCheck.sw <= layoutCheck.iw,
    `Mobile overflow at 360px: scrollWidth=${layoutCheck.sw} > innerWidth=${layoutCheck.iw} (${layoutCheck.offenders.join('; ')})`,
  );
  await manager.setViewportSize({ width: 1280, height: 800 });

  const currentPdf = await pdfDownload(manager, manager.getByRole('button', { name: 'Xuất PDF' }), 'test-results/current-week.pdf');
  for (const day of DAY_NAMES) assert.ok(currentPdf[0].includes(day));
  assert.ok(currentPdf.join(' ').includes(fullName));

  await navAdmin(manager, 'Nhân sự & Lưu trữ').click();
  await manager.getByText('Đổi mật khẩu / Email quản trị').waitFor();
  const archiveRow = manager.locator('div.divide-y > div', { hasText: 'Tuần ' + oldWeek });
  const pages = await pdfDownload(manager, archiveRow.getByRole('button', { name: 'Xuất PDF' }), 'test-results/archived-week.pdf');
  assert.ok(pages.length > 3);
  const scheduleText = pages.filter(p => !p.includes('Danh sách đăng ký')).join(' ');
  const rosterText = pages.filter(p => p.includes('Danh sách đăng ký')).join(' ');
  for (const record of records) {
    assert.ok(scheduleText.includes(record.name), 'Missing assignment ' + record.name);
    assert.ok(rosterText.includes(record.name), 'Missing roster entry ' + record.name);
  }
  for (const day of DAY_NAMES) assert.ok(scheduleText.includes(day));
  console.log('PASS v3 lock, publication, perSlot save, current PDF and ' + pages.length + '-page 147-person archive PDF');

  // Admin Zalo Vault UI test (wrong passcode rejected -> right passcode unlocks -> Lock Now resets)
  await navAdmin(manager, 'Luồng Zalo 24/7').click();
  await manager.locator('input[name="zalo_vault_unlock_code_v3"]').fill('WrongPass999');
  await manager.getByRole('button', { name: 'Mở khóa' }).click();
  await manager.getByText(/Mã bảo mật không đúng/).waitFor();
  await manager.locator('input[name="zalo_vault_unlock_code_v3"]').fill(testVaultPass);
  await manager.getByRole('button', { name: 'Mở khóa' }).click();
  await manager.getByText('Đang mở khóa (phiên RAM)').waitFor();
  await manager.locator('input[name="zalo_bot_token_v3"]').waitFor();
  await manager.getByRole('button', { name: 'Khóa ngay' }).click();
  await manager.getByText('Khu vực cấu hình Chatbot Zalo đang được khóa').waitFor();
  console.log('PASS Zalo Vault UI unlock/lock security flow');

  await emp.close();

  // Automated Saturday rollover & concurrent idempotency test
  const trigger = () => changeCycle(restDb, { instant: saturday });
  await Promise.all([trigger(), trigger()]);
  const newConfig = (await db.doc('meda/config').get()).data();
  assert.equal(newConfig.week, nextWeek);
  assert.equal(newConfig.locked, false);
  assert.equal(newConfig.per, 3);
  assert.equal((await db.collection('meda_regs').where('week', '==', nextWeek).get()).size, 0);
  assert.equal((await db.collection('meda_regs').where('week', '==', week).get()).size, 2);
  assert.equal((await db.doc('meda/schedule').get()).exists, false);
  assert.ok((await db.doc('meda_publications/' + week).get()).exists);
  assert.deepEqual((await db.doc('meda_archive/' + oldWeek).get()).data(), archive);
  assert.equal((await db.collection('meda_archive').get()).size, 2);
  assert.ok((await db.doc('meda_archive/' + week).get()).get('schedule').cells['0C'].includes(fullName));

  // Verify manual override on rolled-over week & manual "Mở tuần kế tiếp" preserving colliding archive IDs
  const empAfter = await openView('employee', 390, manager.context(), nextWeek);
  await navAdmin(manager, 'Xếp lịch & Mở đơn').click();
  await manager.getByText('Điều phối Tuần ' + nextWeek).waitFor();
  // Real host clock is before simulated Saturday opensAtMs, so admin explicitly opens the window early:
  await manager.getByRole('button', { name: 'Mở lại đơn' }).click();
  await manager.getByText('Đang mở đăng ký').waitFor();
  await navEmp(empAfter, 'Đăng ký ca').click();
  await empAfter.waitForFunction(() => !document.querySelector('#reg-emp-name')?.disabled);
  await empAfter.locator('#reg-emp-name').fill(fullName);
  await empAfter.locator('form div.rounded-xl', { hasText: 'Thứ 2' }).getByRole('button', { name: /Chiều/ }).click();
  await empAfter.getByRole('button', { name: 'Gửi đăng ký ca' }).click();
  await empAfter.getByRole('button', { name: 'Cập nhật ca đăng ký' }).waitFor();

  await manager.getByRole('button', { name: 'Đóng đơn ngay' }).click();
  await manager.getByText('Đã đóng đăng ký').waitFor();
  await trigger();
  assert.equal((await db.doc('meda/config').get()).get('locked'), true);
  assert.equal((await db.collection('meda_archive').get()).size, 2);

  const previousArchive = { ...archive, config: { week: nextWeek }, archivedAt: 1 };
  await db.doc('meda_archive/' + nextWeek).set(previousArchive);
  manager.once('dialog', d => d.accept());
  await manager.getByRole('button', { name: 'Mở tuần kế tiếp' }).click();
  await manager.getByText('Điều phối Tuần ' + offsetDay(14)).waitFor();
  await manager.getByText('Đang mở đăng ký').waitFor();
  await empAfter.getByText('Đăng ký ca làm · Tuần ' + offsetDay(14)).waitFor();
  await empAfter.waitForFunction(() => !document.querySelector('#reg-emp-name')?.disabled);
  assert.deepEqual((await db.doc('meda_archive/' + nextWeek).get()).data(), previousArchive);
  assert.equal((await db.doc('meda_archive/' + nextWeek + '~' + offsetDay(14)).get()).get('config.week'), nextWeek);
  await empAfter.close();

  // Stale publication cleanup check
  const oldPublication = { week: oldWeek, cells: { '4C': ['Lê Ánh'] }, at: 4 };
  await db.doc('meda/schedule').set(oldPublication);
  await changeCycle(db, { prepare: true });
  await changeCycle(db, { prepare: true });
  assert.equal((await db.doc('meda/schedule').get()).exists, false);
  const preserved = await db.collection('meda_archive').get();
  assert.equal(preserved.docs.filter(d => d.get('schedule.at') === 4).length, 1);

  await checkOperations(manager);
  await checkPlannedWindow();
  await manager.context().close();
  await checkOfflineOutboxSync();
  assert.deepEqual(issues, [], 'Unexpected browser errors');
  console.log('PASS automated Saturday rollover, manual next-week advance, archive collision safety & zero browser errors');
} finally {
  await browser.close();
  if (localServer) await new Promise(resolveClose => localServer.close(resolveClose));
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
  const form = {
    type: 'submission',
    formId,
    responseId: 'checklist-1',
    employee: 'NV01',
    date: fixtureWeek,
    shift: 'Chiều',
    submittedAt: endsAt,
    answers: [
      { label: 'Vệ sinh', type: 'MULTIPLE_CHOICE', value: 'Hoàn thành' },
      { label: 'Kiểm tra quầy', type: 'GRID', value: '', rows: [{ label: 'Lau máy pha', value: 'Chưa hoàn thành' }] },
      { label: 'Bàn giao', type: 'PARAGRAPH_TEXT', value: 'Đã chốt sổ.\n<img src=x onerror=alert(1)>' },
    ],
  };
  assert.deepEqual((await Promise.all([send(form), send(form)])).sort(), ['accepted', 'duplicate']);
  const responsePath = 'meda_checklist_submissions/' + messageRef(db, 'checklist', formId, form.responseId).id;
  assert.deepEqual((await db.doc(responsePath).get()).get('assessment'), { completed: 1, incomplete: 1 });
  for (const user of [staff, guest, unknown, legacy]) await denied(getDoc(doc(user, responsePath)));
  await denied(setDoc(doc(adminClient, responsePath), { answers: [] }));

  await reviewMissingChecklists(restDb, endsAt + 60000);
  await reviewMissingChecklists(restDb, endsAt + 60000);
  const readQueue = async () => (await db.collection('meda_zalo_queue').get()).docs.map(d => d.get('parts').join('\n'));
  const missing = (await readQueue()).filter(message => message.includes('Thiếu checklist cuối ca'));
  assert.equal(missing.length, 1);
  assert.match(missing[0], /NV02/);
  assert.doesNotMatch(missing[0], /NV01/);
  assert.equal(await send({ ...form, responseId: 'checklist-2', employee: 'NV02', submittedAt: endsAt + 90000 }), 'accepted');
  const messages = await readQueue();
  assert.equal(messages.filter(message => message.startsWith('Checklist đúng hạn')).length, 1);
  assert.ok(messages.some(message => message.includes('Checklist nộp muộn') && message.includes('Đã chốt sổ.')));
  assert.equal(await send({
    ...form,
    responseId: 'checklist-3',
    submittedAt: endsAt + 120000,
    answers: [{ label: 'Vệ sinh', type: 'MULTIPLE_CHOICE', value: 'Đạt' }],
  }), 'accepted');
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
  await registration.update({ slots: { '0C': true, '4T1': true }, updatedAt: new Date() });
  await pollRegistrations(restDb, deadline, deadline, Date.now());
  const queuedRegistration = (await messageRef(db, 'registration', registration.id).get()).get('parts').join('\n');
  assert.match(queuedRegistration, /Thứ 6 2026-01-02: Ca 1 tối/);

  // Verify v3 PerformancePanel renders combined score for NV01 (64/100) and NV02 (32/100) in month 2025-12
  await navAdmin(manager, 'Hiệu suất tháng').click();
  await manager.locator('#v3-perf-month').fill('2025-12');
  const firstRow = manager.locator('tbody tr', { hasText: 'NV01' });
  const secondRow = manager.locator('tbody tr', { hasText: 'NV02' });
  await firstRow.getByText('64/100').waitFor();
  await secondRow.getByText('32/100').waitFor();
  await snap(manager, 'admin-performance.png');

  // Verify v3 ChecklistsPanel renders submissions cleanly and escapes HTML/XSS payloads
  const batch = db.batch();
  for (let i = -1; i < 20; i++) {
    batch.set(db.doc('meda_checklist_submissions/pagination-' + i), {
      employee: 'Phiếu ' + i,
      date: '2025-12-01',
      shift: 'C',
      submittedAt: Date.parse('2025-12-01T00:00:00+07:00') + i,
      status: 'unmatched',
      answers: [],
    });
  }
  await batch.commit();
  await navAdmin(manager, 'Checklist & Sheet').click();
  await manager.locator('tbody tr', { hasText: 'NV02' }).first().click();
  const detailDialog = manager.locator('[role="dialog"]');
  await detailDialog.waitFor();
  await detailDialog.getByText('Lau máy pha').waitFor();
  assert.equal(await detailDialog.locator('img').count(), 0);
  assert.match(await detailDialog.innerText(), /<img src=x onerror=alert\(1\)>/);
  await manager.keyboard.press('Escape');
  await detailDialog.waitFor({ state: 'hidden' });
  await manager.getByRole('tab', { name: 'Cấu hình mẫu Checklist' }).click();
  await manager.getByRole('button', { name: /Khôi phục mẫu mặc định/ }).waitFor();

  const nextId = 'demo-form-replacement';
  const nextUrl = 'https://docs.google.com/forms/d/e/replaced-checklist/viewform';
  assert.equal(await activateChecklist(restDb, nextId, deadline, { publishedUrl: nextUrl }), null);
  assert.equal(await activateChecklist(restDb, nextId, deadline, {
    replacesFormId: formId,
    publishedUrl: nextUrl,
    matchingEnabled: false,
  }), deadline);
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
  console.log('PASS Google Form selection, private staff records, duplicate/late/missing checklist, v3 UI reports, XSS escaping and Zalo retry.');
}

async function checkPlannedWindow() {
  const plannedWeek = '2080-01-08';
  const currentWeek = '2080-01-01';
  const now = Date.now();
  const current = { week: currentWeek, per: 3, deadlineMs: now + 60000, deadline: new Date(now + 60000).toISOString() };
  const nextCycle = { ...current, week: plannedWeek, opensAtMs: now + 60000 };
  const config = db.doc('meda/config');
  await config.set({ ...current, nextCycle });
  const draft = targetWeek => ({
    id: targetWeek + '_' + staffUid,
    week: targetWeek,
    owner: staffUid,
    name: 'Kiểm tra ngày chốt',
    slots: { '0C': true },
    ts: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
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

async function checkOfflineOutboxSync() {
  const offlineCtx = await browser.newContext({ timezoneId: 'Asia/Ho_Chi_Minh' });
  const page = await offlineCtx.newPage();
  const offlinePageErrors = [];
  page.on('pageerror', err => offlinePageErrors.push(err.message));
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(site + '/?emulators=1');
    await page.getByText(/Đơn đăng ký ca tuần/).waitFor();
    await navEmp(page, 'Checklist').click();
    await page.getByRole('button', { name: /Báo cáo ĐẦU CA/ }).waitFor();

    await offlineCtx.setOffline(true);
    await page.waitForFunction(() => navigator.onLine === false);
    await page.getByText('Ngoại tuyến').waitFor();

    await page.getByRole('button', { name: /Báo cáo ĐẦU CA/ }).click();
    const drawer = page.locator('[role="dialog"]');
    await drawer.waitFor();
    await drawer.locator('#v3-cl-name').fill('NV Ngoại Tuyến');
    await drawer.locator('#v3-cl-code').fill('NV99');
    await drawer.getByRole('button', { name: 'Đạt nhanh tất cả' }).click();
    const notes = drawer.getByPlaceholder('Ghi chú ảnh (tuỳ chọn hoặc thay thế khi camera lỗi)…');
    for (let i = 0; i < 3; i++) await notes.nth(i).fill('Ngoại tuyến ' + (i + 1));
    await drawer.getByRole('button', { name: 'Nộp Checklist Đầu ca' }).click();
    await drawer.waitFor({ state: 'hidden' });

    await page.getByText(/Ngoại tuyến · 1 phiếu chờ/).waitFor();
    await navEmp(page, 'Lịch sử').click();
    await page.getByText('Chờ đồng bộ mạng', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Đồng bộ ngay' }).first().waitFor();
    assert.equal((await db.collection('meda_checklist_submissions').where('matchedCode', '==', 'NV99').get()).size, 0);

    await offlineCtx.setOffline(false);
    await page.waitForFunction(() => navigator.onLine === true);
    await page.getByText('Chờ đồng bộ mạng', { exact: true }).waitFor({ state: 'hidden', timeout: 25000 });
    await page.getByText('Đã đồng bộ', { exact: true }).first().waitFor({ timeout: 25000 });
    const syncedSnap = await db.collection('meda_checklist_submissions').where('matchedCode', '==', 'NV99').get();
    assert.equal(syncedSnap.size, 1);
    assert.equal(syncedSnap.docs[0].get('employee'), 'NV Ngoại Tuyến');
    assert.equal(syncedSnap.docs[0].get('source'), 'web');
    for (const d of syncedSnap.docs) await d.ref.delete();

    assert.deepEqual(offlinePageErrors, [], 'Unexpected page errors during offline-to-online sync');
    console.log('PASS offline Dexie outbox queue -> reconnect auto-sync to Firestore Emulator');
  } finally {
    await offlineCtx.close();
  }
}
