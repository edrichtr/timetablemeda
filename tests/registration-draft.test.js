import test from 'node:test';
import assert from 'node:assert/strict';
import { RegistrationDraft } from '../js/registration-draft.js';

const options = { week: '2026-11-16', owner: 'staff', namespace: 'test', isOpen: () => true, notify() {} };

test('edits made during a pending save win over its older server snapshot', async () => {
  let acknowledge;
  const writes = [];
  const draft = new RegistrationDraft({ ...options, save: async record => {
    writes.push(record);
    if (writes.length === 1) await new Promise(resolve => { acknowledge = resolve; });
  } });
  draft.receive(null);
  draft.edit('Ánh', { '0C': true });
  const pending = draft.flush();
  draft.edit('Ánh', { '0C': true, '3T1': true });
  draft.receive(writes[0]);
  assert.ok(draft.slots['3T1']);
  acknowledge();
  assert.ok(await pending);
  assert.equal(writes.length, 2);
  assert.deepEqual(draft.confirmed.slots, writes[1].slots);
  assert.equal(draft.dirty, false);
  draft.close();
});

test('a failed write stays unsaved and a retry commits to the same employee record', async () => {
  let offline = true;
  const draft = new RegistrationDraft({ ...options, save: async () => {
    if (offline) throw new Error('offline');
  } });
  draft.receive(null);
  draft.edit('Đỗ Hà', { '6T2': true });
  assert.equal(await draft.flush(), false);
  assert.equal(draft.confirmed, null);
  assert.ok(draft.dirty && draft.error);
  offline = false;
  assert.equal(await draft.flush(), true);
  assert.equal(draft.confirmed.id, '2026-11-16_staff');
  assert.equal(draft.error, '');
  draft.close();
});
