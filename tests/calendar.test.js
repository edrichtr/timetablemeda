import test from 'node:test';
import assert from 'node:assert/strict';
import cycle from '../functions/cycle.js';
import { getNextResetTime } from '../js/weekly-reset.js';
import { isLocked, registrationPhase } from '../js/scheduler.js';

test('Vietnam midnight and the default Saturday-open to Monday-close window align on any host', () => {
  const before = new Date('2027-01-01T16:59:59.999Z'); // Fri 23:59:59.999 +07:00
  const saturday = new Date('2027-01-01T17:00:00Z'); // Sat 00:00:00 +07:00
  assert.equal(cycle.activeMonday(before), '2026-12-28');
  assert.equal(cycle.activeMonday(saturday), '2027-01-04');
  assert.equal(getNextResetTime(before).date.toISOString(), saturday.toISOString());
  assert.equal(getNextResetTime(saturday).date.toISOString(), '2027-01-08T17:00:00.000Z');

  const settings = cycle.defaultSettings('2027-01-04', 3);
  assert.equal(settings.opensAtMs, Date.parse('2027-01-02T00:00:00+07:00'));
  assert.equal(settings.deadline, '2027-01-03T17:00:00.000Z'); // Mon 00:00 +07:00
  assert.deepEqual(settings.autoSchedule, cycle.DEFAULT_AUTO_SCHEDULE);
});

test('Monday 00:00 in Vietnam is the first closed instant by default', () => {
  const config = cycle.defaultSettings('2027-01-04');
  assert.equal(isLocked(config, Date.parse('2027-01-02T00:00:00+07:00') - 1), true);
  assert.equal(registrationPhase(config, Date.parse('2027-01-02T00:00:00+07:00') - 1), 'scheduled');
  assert.equal(isLocked(config, Date.parse('2027-01-02T00:00:00+07:00')), false);
  assert.equal(isLocked(config, Date.parse('2027-01-03T23:59:59.999+07:00')), false);
  assert.equal(isLocked(config, Date.parse('2027-01-04T00:00:00+07:00')), true);
  assert.equal(registrationPhase(config, Date.parse('2027-01-04T00:00:00+07:00')), 'closed');
});

test('admin-configured auto schedule adjusts open and close instants and can be disabled', () => {
  const custom = { enabled: true, openDay: 5, openTime: '18:30', closeDay: 1, closeTime: '12:00' };
  const win = cycle.windowForWeek('2027-01-04', custom);
  assert.equal(win.opensAtMs, Date.parse('2027-01-01T18:30:00+07:00'));
  assert.equal(win.deadlineMs, Date.parse('2027-01-04T12:00:00+07:00'));
  assert.equal(cycle.activeMonday(Date.parse('2027-01-01T18:29:59+07:00'), custom), '2026-12-28');
  assert.equal(cycle.activeMonday(Date.parse('2027-01-01T18:30:00+07:00'), custom), '2027-01-04');

  const nextCustom = getNextResetTime(new Date('2027-01-01T17:00:00+07:00'), custom);
  assert.equal(nextCustom.date.toISOString(), new Date('2027-01-01T18:30:00+07:00').toISOString());
  assert.equal(nextCustom.enabled, true);

  const disabled = { ...custom, enabled: false };
  const base = cycle.defaultSettings('2026-12-28', 2, disabled);
  assert.equal(cycle.upcomingCycle(base), null);
  assert.equal(cycle.registrationSettings({ ...base, nextCycle: cycle.defaultSettings('2027-01-04') }, Date.parse('2027-01-03T12:00:00+07:00')).week, '2026-12-28');
  assert.equal(getNextResetTime(new Date(), disabled).formatted, 'Đang tắt tự động');

  assert.throws(() => cycle.validateAutoSchedule({ enabled: true, openDay: 6, openTime: '00:00', closeDay: 6, closeTime: '00:00' }));
});

test('the planned week becomes current at the scheduled opening instant before archival', () => {
  const current = cycle.defaultSettings('2026-12-28', 3);
  const next = cycle.upcomingCycle(current);
  const config = { ...current, nextCycle: next };
  const opens = Date.parse('2027-01-02T00:00:00+07:00');
  assert.equal(next.opensAtMs, opens);
  assert.equal(next.per, 3);
  assert.equal(cycle.registrationSettings(config, opens - 1).week, '2026-12-28');
  assert.equal(cycle.registrationSettings(config, opens).week, '2027-01-04');
  assert.equal(cycle.needsCyclePreparation(config), false);
});

test('ordinary deadlines, manual locks, and explicit reopening agree', () => {
  const expired = { deadline: '2000-01-01T00:00:00Z' };
  assert.equal(isLocked(expired), true);
  assert.equal(isLocked({ ...expired, forceOpen: true }), false);
  assert.equal(isLocked({ deadline: '2100-01-01T00:00:00Z', locked: true }), true);
});
