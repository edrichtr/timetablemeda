import test from 'node:test';
import assert from 'node:assert/strict';
import cycle from '../functions/cycle.js';
import { getNextResetTime } from '../js/weekly-reset.js';
import { isLocked } from '../js/scheduler.js';

test('Vietnam midnight and the next reset refer to the same instant on any host', () => {
  const before = new Date('2027-01-01T16:59:59.999Z');
  const saturday = new Date('2027-01-01T17:00:00Z');
  assert.equal(cycle.activeMonday(before), '2026-12-28');
  assert.equal(cycle.activeMonday(saturday), '2027-01-04');
  assert.equal(getNextResetTime(before).date.toISOString(), saturday.toISOString());
  assert.equal(getNextResetTime(saturday).date.toISOString(), '2027-01-08T17:00:00.000Z');
  assert.equal(cycle.defaultSettings('2027-01-04', 3).deadline, '2027-01-08T11:00:00.000Z');
});

test('ordinary deadlines, manual locks, and explicit reopening agree', () => {
  const expired = { deadline: '2000-01-01T00:00:00Z' };
  assert.equal(isLocked(expired), true);
  assert.equal(isLocked({ ...expired, forceOpen: true }), false);
  assert.equal(isLocked({ deadline: '2100-01-01T00:00:00Z', locked: true }), true);
});
