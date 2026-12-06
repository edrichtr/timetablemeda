import { EMPLOYEE_CODE } from './vendor/scheduling.js';

// A registration belongs to one employee session in one week. Keep the latest
// edits across reloads until Firestore acknowledges that exact revision.
export class RegistrationDraft {
  constructor({ week, owner, namespace, save, isOpen, notify }) {
    this.week = week;
    this.owner = owner;
    this.id = week + '_' + owner;
    this.key = 'meda.draft.' + namespace + '.' + this.id;
    this.save = save;
    this.isOpen = isOpen;
    this.notify = notify;
    this.name = '';
    this.employeeCode = '';
    this.slots = {};
    this.revision = 0;
    this.confirmed = null;
    this.ready = false;
    this.dirty = false;
    this.closed = false;
    this.error = '';
    try {
      const cached = JSON.parse(localStorage.getItem(this.key));
      if (typeof cached?.name === 'string' && cached.slots && typeof cached.slots === 'object') {
        this.name = cached.name;
        this.employeeCode = cached.employeeCode || '';
        this.slots = cached.slots;
        this.dirty = true;
      }
    } catch { /* Storage can be unavailable in private browsing. */ }
  }

  get validCode() {
    const code = this.employeeCode.trim().toUpperCase();
    return !code || EMPLOYEE_CODE.test(code);
  }

  get valid() { return Boolean(this.name.trim() && this.validCode && Object.keys(this.slots).length); }

  receive(record) {
    if (this.closed) return;
    const initial = !this.ready;
    this.ready = true;
    this.confirmed = record;
    if (!this.dirty && !this.pending) {
      this.name = record?.name || '';
      this.employeeCode = record?.employeeCode || '';
      this.slots = { ...record?.slots };
    }
    if (initial && this.dirty) this.schedule();
    this.notify();
  }

  edit(name, slots, employeeCode = this.employeeCode) {
    this.name = name;
    this.slots = slots;
    this.employeeCode = employeeCode;
    this.revision++;
    this.dirty = true;
    this.error = '';
    try { localStorage.setItem(this.key, JSON.stringify({ name, slots, employeeCode })); } catch {}
    this.schedule();
    this.notify();
  }

  schedule() {
    clearTimeout(this.timer);
    if (!this.closed && this.ready && this.dirty && this.valid && this.isOpen()) {
      this.timer = setTimeout(() => this.flush(), 450);
    }
  }

  flush() {
    clearTimeout(this.timer);
    if (this.pending) return this.pending;
    if (!this.dirty) return Promise.resolve(Boolean(this.confirmed));
    this.pending = this.writeChanges().finally(() => {
      this.pending = null;
      if (!this.closed) this.notify();
    });
    this.notify();
    return this.pending;
  }

  async writeChanges() {
    while (this.dirty && !this.closed && this.ready && this.valid && this.isOpen()) {
      const revision = this.revision;
      const record = { id: this.id, owner: this.owner, week: this.week,
        name: this.name.trim(), slots: { ...this.slots } };
      const employeeCode = this.employeeCode.trim().toUpperCase();
      if (employeeCode) record.employeeCode = employeeCode;
      const cached = JSON.stringify({ name: this.name, slots: this.slots, employeeCode: this.employeeCode });
      this.error = '';
      try {
        await this.save(record);
      } catch (error) {
        this.error = error.code === 'permission-denied'
          ? 'Chưa lưu được. Kiểm tra trạng thái khóa đăng ký.'
          : 'Chưa lưu được. Kiểm tra kết nối rồi nhấn Lưu ngay.';
        return false;
      }
      if (this.closed) return false;
      this.confirmed = { ...this.confirmed, ...record };
      if (revision === this.revision) {
        this.dirty = false;
        try { if (localStorage.getItem(this.key) === cached) localStorage.removeItem(this.key); } catch {}
      }
    }
    return !this.closed && !this.dirty && Boolean(this.confirmed);
  }

  close() {
    clearTimeout(this.timer);
    this.closed = true;
  }
}
