import { SHIFTS, DAY_NAMES } from './constants.js';
import { $, h, pad, ymd, fromYmd, mondayOf, fmtDayMonth, fmtDateTime, dayDate } from './utils.js';
import api, { localTest, loopback, managerView } from './firebase-service.js';
import { buildSchedule, resultToCells, sameCells, isLocked, weekRegistrations, isPublished } from './scheduler.js';
import { exportSchedulePDF } from './pdf-export.js';
import { getNextResetTime } from './weekly-reset.js';
import { toast } from './toast.js';
import { RegistrationDraft } from './registration-draft.js';
import { activeMonday, defaultSettings, registrationSettings } from './vendor/firebase.js';
import { mountWorkforce } from './workforce-view.js';

const state = {};
const currentWeekRegs = () => weekRegistrations(state.registrations, state.config);
const currentDayDate = i => dayDate(state.config.week, i);
let session = 0;
let stopRole;
let dataListeners = [];
let weekListeners = [];

function renderStatus() {
  $('#timer').hidden = !state.config || isLocked(state.config) || state.config.forceOpen;
  if (!state.config) {
    $('#wk-range').textContent = 'Chưa mở đăng ký';
    $('#dl-text').textContent = '—';
    $('#status-badge').textContent = '—';
    $('#status-badge').className = 'status-badge';
    $('#reg-count').textContent = '0';
    $('#next-reset').textContent = getNextResetTime().formatted;
    return;
  }

  const weekStart = fromYmd(state.config.week);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);
  $('#wk-range').textContent = fmtDayMonth(weekStart) + ' – ' + fmtDayMonth(weekEnd) + '/' + weekEnd.getFullYear();

  $('#dl-text').textContent = fmtDateTime(state.config.deadline);

  const locked = isLocked(state.config);
  const badge = $('#status-badge');
  badge.textContent = locked ? '🔒 Đã khóa' : '✅ Đang mở';
  badge.className = 'status-badge ' + (locked ? 'locked' : 'open');

  const regs = currentWeekRegs();
  $('#reg-count').textContent = String(regs.length);
  
  $('#next-reset').textContent = getNextResetTime().formatted;
}

/* ========================================
 * Countdown Timer
 * ======================================== */

function tick() {
  if (!state.role) return;
  if (!state.isAdmin) {
    const active = registrationSettings(state.savedConfig);
    if (state.config !== active) applyConfig(active);
  }
  const locked = isLocked(state.config);
  if (locked !== state.lastLockState) {
    state.lastLockState = locked;
    if (!locked) state.editor?.schedule();
    renderAll();
  }

  if (!state.config) {
    $('#cd-msg').textContent = '';
    return;
  }

  const ms = Math.max(0, new Date(state.config.deadline) - Date.now());
  const vals = {
    d: Math.floor(ms / 86400000),
    h: Math.floor(ms / 3600000) % 24,
    m: Math.floor(ms / 60000) % 60,
    s: Math.floor(ms / 1000) % 60,
  };
  for (const k in vals) {
    const el = $('#cd-' + k);
    if (el) el.textContent = pad(vals[k]);
  }
  $('#cd-msg').textContent = locked
    ? 'Đã hết hạn đăng ký.'
    : 'Thời gian còn lại để đăng ký.';
}

function paintEditor() {
  const editor = state.editor;
  const input = $('#emp-name');
  if (!editor || !input) return;
  if (!editor.composing && input.value !== editor.name) input.value = editor.name;
  const code = $('#emp-code');
  if (code.value !== editor.employeeCode) code.value = editor.employeeCode;
  code.disabled = Boolean(editor.handoff);
  input.readOnly = Boolean(editor.confirmed && !editor.editingName);
  input.disabled = Boolean(editor.handoff);
  $('#edit-name').hidden = !input.readOnly;
  $('#edit-name').disabled = Boolean(editor.handoff);
  $('#selected-count').textContent = Object.keys(editor.slots).length + ' ca đã chọn';
  document.querySelectorAll('.chip').forEach(c => {
    const on = !!editor.slots[c.dataset.k];
    c.disabled = Boolean(editor.handoff);
    c.setAttribute('aria-pressed', on);
    c.textContent = on ? '✓ Đã chọn' : 'Chọn';
  });
  $('#save-now').disabled = !editor.valid || !editor.dirty || Boolean(editor.pending || editor.handoff);
  $('#next-employee').disabled = !editor.valid || Boolean(editor.handoff);
  const status = $('#save-status');
  let message = 'Nhập tên và chọn ít nhất một ca.';
  if (editor.handoff) message = 'Đang mở phiếu mới…';
  else if (!editor.validCode) message = 'Mã nhân viên chỉ gồm chữ cái không dấu, số, dấu gạch ngang hoặc gạch dưới.';
  else if (editor.error) message = editor.error;
  else if (editor.pending) message = 'Đang lưu…';
  else if (editor.valid && editor.dirty) message = 'Đang chờ lưu…';
  else if (!editor.dirty && editor.confirmed) message = '✓ Đã lưu đăng ký của ' + editor.confirmed.name + '.';
  else if (editor.confirmed) message = 'Chọn ít nhất một ca và nhập tên để lưu thay đổi.';
  status.className = editor.error || !editor.validCode ? 'field-error' : editor.confirmed && !editor.dirty ? 'text-success' : '';
  if (status.textContent !== message) status.textContent = message;
}

function renderForm() {
  const box = $('#form');
  if (!box) return;
  
  const locked = isLocked(state.config);
  const editor = state.editor;
  const key = (state.config ? state.config.week : '') + '|' + locked + '|' + Boolean(editor?.ready);
  if (key === state.formKey) { paintEditor(); return; }
  state.formKey = key;
  box.replaceChildren();

  if (!state.config) {
    box.append(h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, '📋'),
      h('p', {}, 'Quản lý chưa mở đăng ký. Bạn quay lại sau nhé!'),
    ));
    return;
  }

  if (!editor?.ready) { box.textContent = 'Đang tải đăng ký…'; return; }

  if (locked) {
    box.append(h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, '⏰'),
      h('p', {}, 'Đăng ký đã khóa. Quản lý sẽ công bố lịch chung khi sẵn sàng.'),
    ));
    return;
  }

  const nameInput = h('input', {
    id: 'emp-name',
    placeholder: 'Nhập tên của bạn...',
    maxlength: 30,
    autocomplete: 'off',
    class: 'input',
  });
  nameInput.onfocus = () => { if (!nameInput.readOnly) editor.editingName = true; };
  nameInput.onblur = () => { editor.editingName = false; paintEditor(); };
  nameInput.oninput = event => {
    if (!event.isComposing) editor.edit(nameInput.value, editor.slots);
  };
  nameInput.oncompositionstart = () => { editor.composing = true; };
  nameInput.oncompositionend = () => {
    editor.composing = false;
    editor.edit(nameInput.value, editor.slots);
  };
  const codeInput = h('input', {
    id: 'emp-code', class: 'input', maxlength: 24, autocomplete: 'off', autocapitalize: 'characters',
    oninput: () => editor.edit(editor.name, editor.slots, codeInput.value),
  });

  // Shift selection grid
  const grid = h('div', { class: 'shift-grid' },
    h('div', { class: 'shift-grid-header' }),
    SHIFTS.map(([, label, time]) =>
      h('div', { class: 'shift-grid-header' },
        h('span', { class: 'shift-label' }, label),
        h('small', {}, time),
      )
    ),
  );

  DAY_NAMES.forEach((dayName, dayIdx) => {
    grid.append(
      h('div', { class: 'shift-day-label' },
        h('span', {}, dayName),
        h('small', {}, fmtDayMonth(currentDayDate(dayIdx))),
      ),
      ...SHIFTS.map(([code, label]) =>
        h('button', {
          class: 'chip',
          type: 'button',
          'data-k': dayIdx + code,
          'aria-label': dayName + ' · ' + label,
          onclick: () => {
            const key = dayIdx + code;
            const slots = { ...editor.slots };
            if (slots[key]) delete slots[key];
            else slots[key] = true;
            editor.edit(editor.name, slots);
          },
        })
      ),
    );
  });

  box.append(
    h('div', { class: 'form-group' },
      h('label', { for: 'emp-name' }, 'Tên nhân viên'),
      nameInput,
      h('button', { type: 'button', id: 'edit-name', class: 'btn btn-outline btn-sm', hidden: true, onclick: () => {
        editor.editingName = true;
        paintEditor();
        nameInput.focus();
      } }, 'Sửa tên trên phiếu này'),
    ),
    h('div', { class: 'form-group' },
      h('label', { for: 'emp-code' }, 'Mã nhân viên (nếu đã được cấp)'),
      codeInput,
    ),
    grid,
    h('div', { class: 'form-meta' },
      h('span', { id: 'selected-count' }),
      h('span', { id: 'save-status', role: 'status' }),
    ),
    h('div', { class: 'form-actions' },
      h('button', { class: 'btn btn-primary', id: 'save-now', type: 'button', onclick: () => editor.flush() }, 'Lưu ngay'),
      h('button', { class: 'btn btn-outline', id: 'next-employee', type: 'button', onclick: nextEmployee }, 'Người tiếp theo'),
    ),
  );
  paintEditor();
}

async function nextEmployee() {
  const editor = state.editor;
  if (!editor || editor.handoff || !editor.valid) return;
  editor.handoff = true;
  paintEditor();
  try {
    if (!await editor.flush() || state.editor !== editor) return;
    await api.nextEmployee();
    toast('Đã lưu phiếu của ' + editor.confirmed.name + '. Mời người tiếp theo đăng ký.');
  } catch {
    toast('Chưa mở được phiếu mới. Vui lòng thử lại.', true);
  } finally {
    editor.handoff = false;
    if (state.editor === editor) paintEditor();
  }
}

function renderEmployeeSchedule() {
  const box = $('#emp-schedule');
  if (!box) return;
  box.replaceChildren();

  if (!state.config) {
    box.append(h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, '📅'),
      h('p', {}, 'Chưa có tuần nào được mở.'),
    ));
    return;
  }

  if (!isPublished(state.schedule, state.config)) {
    box.append(h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, '🔒'),
      h('p', {}, 'Lịch chung chưa được quản lý công bố. Bạn quay lại xem sau nhé!'),
    ));
    return;
  }

  const { el, miss } = buildScheduleTable(
    (d, s) => Array.isArray(state.schedule.cells[d + s]) ? state.schedule.cells[d + s].map(String) : []
  );
  box.append(
    el,
    missNote(miss),
    h('p', { class: 'text-muted text-sm' }, 'Quản lý công bố lúc ' + fmtDateTime(state.schedule.at)),
  );
}

/* ========================================
 * Schedule Table Builder (shared)
 * ======================================== */

function buildScheduleTable(getCellNames, week = state.config.week) {
  let missingCount = 0;

  const table = h('table', { class: 'schedule-table' },
    h('thead', {},
      h('tr', {},
        h('th', { class: 'day-header' }, 'Ngày'),
        SHIFTS.map(([, label, time]) =>
          h('th', {}, label, h('small', {}, time))
        ),
      ),
    ),
    h('tbody', {},
      DAY_NAMES.map((dayName, dayIdx) => {
        const row = SHIFTS.map(([code]) => getCellNames(dayIdx, code));
        const isEmpty = row.every(c => !c.length);

        return h('tr', { class: isEmpty ? 'empty-row' : '' },
          h('th', { class: 'day-cell' },
            dayName,
            h('small', {}, fmtDayMonth(dayDate(week, dayIdx))),
          ),
          row.map(names => {
            if (!names.length) {
              missingCount++;
              return h('td', { class: 'missing-cell', title: 'Chưa có ai đăng ký ca này' }, '?');
            }
            return h('td', {}, names.map(n => h('span', { class: 'name-tag' }, n)));
          }),
        );
      }),
    ),
  );

  return { el: h('div', { class: 'table-scroll' }, table), miss: missingCount };
}

function missNote(count) {
  return h('p', { class: 'text-sm text-muted' },
    count
      ? '❓ Có ' + count + ' ca chưa ai đăng ký (hiện dấu "?").'
      : '✅ Tất cả các ca đều đã có người.',
  );
}

/* ========================================
 * Admin: Roster View
 * ======================================== */

function renderRoster() {
  const box = $('#roster');
  if (!box) return;
  
  const regs = currentWeekRegs().sort((a, b) => a.ts - b.ts);
  box.replaceChildren();

  const rosterTitle = $('#roster-title');
  if (rosterTitle) {
    rosterTitle.textContent = 'Danh sách đăng ký' + (state.config ? ' (' + regs.length + ' người)' : '');
  }

  if (!regs.length) {
    box.append(h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, '👥'),
      h('p', {}, state.config ? 'Chưa có ai đăng ký.' : '—'),
    ));
    return;
  }

  const list = h('div', { class: 'roster-list' });
  regs.forEach(reg => {
    list.append(h('div', { class: 'roster-item' },
      h('span', { class: 'roster-name' }, reg.name),
      h('span', { class: 'roster-shifts' }, Object.keys(reg.slots).length + ' ca'),
      h('button', {
        class: 'btn-icon btn-danger-icon',
        title: 'Xóa đăng ký',
        onclick: () => deleteRegistration(reg.id),
      }, '✕'),
    ));
  });
  box.append(list);
}

async function deleteRegistration(id) {
  if (!window.confirm('Xóa đăng ký này khỏi tuần đang mở?')) return;
  try {
    await api.deleteReg(id);

    toast('Đã xóa đăng ký');
  } catch (e) {
    toast('Không xóa được', true);
  }
}

/* ========================================
 * Admin: Auto-Schedule & Publish
 * ======================================== */

function renderAdminSchedule() {
  const box = $('#admin-schedule');
  if (!box) return;

  const locked = isLocked(state.config);
  box.replaceChildren();

  if (!state.config) {
    box.append(h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, '⚙️'),
      h('p', {}, 'Hãy lưu cài đặt để mở tuần làm việc.'),
    ));
    return;
  }

  const regs = currentWeekRegs();
  const { result, counts, registrations: sorted } = buildSchedule(regs, state.config.per || 2);
  const cells = resultToCells(result);
  const { el, miss } = buildScheduleTable(
    (d, s) => result[d][SHIFTS.findIndex(x => x[0] === s)].map(r => r.name)
  );

  const published = isPublished(state.schedule, state.config);
  const same = published && sameCells(cells, state.schedule.cells);

  // Status info
  box.append(
    h('div', { class: 'schedule-status' },
      h('span', { class: 'status-indicator ' + (locked ? 'status-locked' : 'status-open') },
        locked ? 'Đã khóa đăng ký · Sẵn sàng công bố' : 'Đang mở đăng ký · Lịch dự kiến'),
    ),
    el,
    missNote(miss),
  );

  // Employee shift summary
  if (sorted.length > 0) {
    const summary = h('div', { class: 'shift-summary' });
    sorted.forEach(r => {
      summary.append(h('span', { class: 'summary-tag' }, r.name + ': ' + counts[r.id] + ' ca'));
    });
    box.append(summary);
  }

  // Publish status
  box.append(
    h('div', { class: 'publish-status ' + (published ? 'published' : 'unpublished') },
      published
        ? '👁 Nhân viên ĐANG xem được lịch' + (same ? '.' : '. Bản công bố khác bản hiện tại → bấm "Công bố lại".')
        : '🙈 Lịch đang ẨN với nhân viên.',
    ),
  );

  // Action buttons
  box.append(
    h('div', { class: 'form-actions' },
      h('button', {
        class: 'btn btn-primary',
        type: 'button',
        disabled: !locked || !state.rosterReady,
        onclick: publishSchedule,
      }, published ? '🔄 Công bố lại' : '✅ Công bố cho nhân viên'),
      published && h('button', {
        class: 'btn btn-outline',
        type: 'button',
        onclick: unpublishSchedule,
      }, '🙈 Ẩn lịch'),
      h('button', {
        class: 'btn btn-accent',
        type: 'button',
        disabled: !state.rosterReady,
        onclick: () => exportCurrentSchedule(),
      }, published ? 'Xuất PDF đã công bố' : 'Xuất PDF dự kiến'),
    ),
  );
}

async function publishSchedule() {
  if (!isLocked(state.config)) return toast('Chỉ công bố được sau hạn chót', true);
  const regs = currentWeekRegs();
  const { result } = buildSchedule(regs, state.config.per || 2);
  const cells = resultToCells(result);
  const schedDoc = { week: state.config.week, cells, at: Date.now() };

  try {
    await api.setSchedule(schedDoc, resultToCells(result, ({ name, employeeCode }) => ({ name, employeeCode })));

    renderAdminSchedule();
    renderEmployeeSchedule();
    toast('Đã công bố lịch cho nhân viên ✓');
  } catch (e) {
    toast('Chưa công bố được: ' + (e.message || e.code || 'lỗi'), true);
  }
}

async function unpublishSchedule() {
  try {
    await api.clearSchedule(state.config.week);
    renderAdminSchedule();
    renderEmployeeSchedule();
    toast('Đã ẩn lịch');
  } catch (e) {
    toast('Chưa ẩn được: ' + (e.message || e.code || 'lỗi'), true);
  }
}

async function exportCurrentSchedule() {
  try {
    if (!state.config || !state.rosterReady) {
      return toast('Chưa có lịch để xuất', true);
    }
    toast('Đang tạo PDF...');
    const published = isPublished(state.schedule, state.config);
    const registrations = currentWeekRegs();
    await exportSchedulePDF({
      cells: published ? state.schedule.cells : resultToCells(buildSchedule(registrations, state.config.per || 2).result),
      config: state.config,
      title: published ? 'Mê Đá · Lịch đã công bố' : 'Mê Đá · Lịch dự kiến',
      registrations,
    });
    toast('Đã xuất PDF thành công ✓');
  } catch (e) {
    console.error('PDF export error:', e);
    toast('Lỗi xuất PDF: ' + (e.message || 'unknown'), true);
  }
}

const localDeadline = deadline => new Date(Date.parse(deadline) + 7 * 3600000).toISOString().slice(0, 16);

function fillAdminForm() {
  const c = state.config || defaultSettings(activeMonday(new Date()));
  const aw = $('#admin-week');
  const ad = $('#admin-deadline');
  const ap = $('#admin-per');
  if (aw) aw.value = c.week;
  if (ad) ad.value = localDeadline(c.deadline);
  if (ap) ap.value = c.per || 2;
}

async function saveConfig() {
  const w = $('#admin-week').value;
  const d = $('#admin-deadline').value;
  if (!w || !d) return toast('Hãy chọn đủ tuần và hạn chót', true);

  const config = {
    week: ymd(mondayOf(fromYmd(w))),
    deadlineMs: Date.parse(d + '+07:00'),
    per: Math.min(10, Math.max(1, +$('#admin-per').value || 2)),
  };

  try {
    if (state.config && config.week > state.config.week &&
        !window.confirm('Lưu trữ tuần hiện tại và mở tuần ' + config.week + '?')) return;
    await api.updateWeek({ expectedWeek: state.config?.week || null, settings: config });
    toast('Đã lưu cài đặt ✓');
  } catch (e) {
    toast('Chưa lưu được: ' + (e.message || e.code || 'lỗi'), true);
  }
}

function buildAdminConfigUI() {
  const box = $('#admin-config');
  if (!box || box.children.length > 0) return;

  box.append(
    h('div', { class: 'form-row' },
      h('div', { class: 'form-group' },
        h('label', { for: 'admin-week' }, 'Tuần bắt đầu (tự chuyển về Thứ 2)'),
        h('input', { type: 'date', id: 'admin-week', class: 'input', onchange: event => {
          if (!event.target.value) return;
          const week = ymd(mondayOf(fromYmd(event.target.value)));
          const deadline = state.config?.week === week ? state.config.deadline : defaultSettings(week).deadline;
          $('#admin-deadline').value = localDeadline(deadline);
        } }),
      ),
      h('div', { class: 'form-group' },
        h('label', { for: 'admin-deadline' }, 'Hạn chót (giờ Việt Nam)'),
        h('input', { type: 'datetime-local', id: 'admin-deadline', class: 'input' }),
      ),
      h('div', { class: 'form-group' },
        h('label', { for: 'admin-per' }, 'Số người mỗi ca'),
        h('input', { type: 'number', id: 'admin-per', class: 'input', min: 1, max: 10 }),
      ),
    ),
    h('div', { class: 'form-actions' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: saveConfig }, 'Lưu cài đặt'),
      h('button', { class: 'btn btn-outline', type: 'button', id: 'lock-toggle', onclick: toggleLock }, 'Khóa đăng ký'),
    ),
    h('p', { class: 'text-muted text-sm' },
      'Chọn tuần sau để lưu tuần hiện tại vào lịch sử và mở đăng ký cho tuần mới.'),
  );
  fillAdminForm();
}


async function toggleLock() {
  if (!state.config) return;
  try {
    await api.updateWeek({ expectedWeek: state.config.week, lock: !isLocked(state.config) });
    toast('Đã cập nhật trạng thái đăng ký.');
  } catch (error) { toast(error.message, true); }
}

function buildAccountUI() {
  const field = (id, label, type, autocomplete) => h('div', { class: 'form-group' },
    h('label', { for: id }, label), h('input', { id, type, autocomplete, class: 'input' }));
  const form = h('form', {},
    h('div', { class: 'form-row' },
      field('current-pass', 'Mật khẩu hiện tại', 'password', 'current-password'),
      field('new-user', 'Email mới (tùy chọn)', 'email', 'email'),
      field('new-pass', 'Mật khẩu mới (từ 8 ký tự)', 'password', 'new-password')),
    h('button', { class: 'btn btn-outline', type: 'submit' }, 'Cập nhật tài khoản'));
  form.onsubmit = async event => {
    event.preventDefault();
    const email = $('#new-user').value.trim(), pass = $('#new-pass').value;
    if (!$('#current-pass').value || (!email && !pass) || (pass && pass.length < 8)) {
      return toast('Nhập mật khẩu hiện tại và thông tin cần thay đổi.', true);
    }
    try {
      await api.changeAccount($('#current-pass').value, pass, email);
      form.reset();
      toast(email ? 'Kiểm tra email mới để xác nhận thay đổi.' : 'Đã cập nhật mật khẩu.');
    } catch { toast('Không cập nhật được. Kiểm tra mật khẩu hiện tại và email mới.', true); }
  };
  $('#admin-account').replaceChildren(form);
}

function renderArchives(archives) {
  const box = $('#admin-archives');
  const items = [...archives].sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0));
  box.replaceChildren();
  if (!items.length) { box.textContent = 'Chưa có tuần được lưu trữ.'; return; }
  for (const archive of items) {
    const config = archive.config || { week: archive.id };
    const week = config.week;
    const section = h('details', { class: 'archive-record' });
    const content = h('div', { class: 'archive-body' });
    section.append(h('summary', {}, 'Tuần ' + fmtDayMonth(dayDate(week, 0)) + ' – ' +
      dayDate(week, 6).toLocaleDateString('vi-VN')), content);
    let loaded = false;
    section.ontoggle = async () => {
      if (!section.open || loaded) return;
      loaded = true;
      content.textContent = 'Đang tải lịch…';
      try {
        const regs = await api.archiveRegistrations({ ...archive, config });
        if (!state.isAdmin || !section.isConnected) return;
        const published = isPublished(archive.schedule, config);
        const cells = published ? archive.schedule.cells : resultToCells(buildSchedule(regs, config.per || 2).result);
        const title = published ? 'Mê Đá · Lịch đã công bố' : 'Mê Đá · Lịch dự kiến';
        content.replaceChildren(
          h('p', { class: 'text-secondary' }, (published ? 'Đã công bố' : 'Dự kiến theo đăng ký đã lưu') + ' · ' + regs.length + ' người đăng ký'),
          buildScheduleTable((d, s) => cells[d + s] || [], week).el,
          h('button', { class: 'btn btn-accent', type: 'button', onclick: async () => {
            try { await exportSchedulePDF({ config, cells, title, registrations: regs }); toast('Đã xuất PDF lưu trữ.'); }
            catch (error) { toast(error.message, true); }
          } }, 'Xuất PDF tuần này'));
      } catch (error) {
        loaded = false;
        content.textContent = 'Không tải được tuần này. Đóng rồi mở lại để thử.';
      }
    };
    box.append(section);
  }
}

function renderReview() {
  const box = $('#my-review');
  const mine = state.editor?.confirmed;
  if (!mine) {
    box.textContent = !state.editor?.ready && state.config ? 'Đang tải…' : 'Bạn chưa gửi đăng ký cho tuần này.';
    return;
  }
  box.replaceChildren(h('strong', {}, mine.name), h('ul', { class: 'review-days' },
    DAY_NAMES.flatMap((day, i) => {
      const labels = SHIFTS.filter(([code]) => mine.slots[i + code]).map(([, label]) => label);
      return labels.length ? [h('li', {}, day + ' · ' + labels.join(', '))] : [];
    })));
}

function renderAll() {
  if (!state.role) return;
  renderStatus();
  renderEmployeeSchedule();
  if (state.isAdmin) {
    renderRoster();
    renderAdminSchedule();
    const toggle = $('#lock-toggle');
    toggle.disabled = !state.config;
    toggle.textContent = isLocked(state.config) ? 'Mở lại đăng ký' : 'Khóa đăng ký';
  } else {
    renderForm();
    renderReview();
  }
}

function showError(error) {
  $('#banner').textContent = error?.code === 'permission-denied'
    ? 'Tài khoản chưa có quyền truy cập dữ liệu này. Vui lòng liên hệ quản lý.'
    : 'Không tải được dữ liệu. Kiểm tra kết nối và tải lại trang.';
}

function closeWeek() {
  weekListeners.splice(0).forEach(stop => stop());
  state.editor?.close();
  Object.assign(state, { registrations: [], rosterReady: false, editor: null, formKey: '' });
}

function watchWeek(week) {
  closeWeek();
  if (!week) return;
  const uid = state.uid;
  const active = () => state.config?.week === week && state.uid === uid;
  if (state.isAdmin) {
    weekListeners.push(api.watchRoster(week, regs => {
      if (!active()) return;
      state.registrations = regs;
      state.rosterReady = true;
      renderStatus();
      renderRoster();
      renderAdminSchedule();
    }, showError));
    return;
  }
  const editor = new RegistrationDraft({
    week, owner: uid, namespace: localTest ? 'local' : 'live', save: api.saveReg,
    isOpen: () => active() && !isLocked(state.config),
    notify: () => { if (state.editor === editor) { renderForm(); renderReview(); } },
  });
  state.editor = editor;
  weekListeners.push(api.watchMine(editor.id, mine => {
    if (active()) editor.receive(mine);
  }, async error => {
    // Rules can see the new config before its snapshot reaches this tab.
    try { if (active() && await api.currentWeek() === week && active()) showError(error); }
    catch { if (active()) showError(error); }
  }));
}

function closeDashboard() {
  dataListeners.splice(0).forEach(stop => stop());
  closeWeek();
  Object.assign(state, { role: null, isAdmin: false, config: null, savedConfig: null, schedule: null, lastLockState: null });
  $('#dashboard').hidden = true;
  $('#banner').textContent = '';
  for (const id of ['form', 'my-review', 'roster', 'emp-schedule', 'admin-config', 'admin-account',
    'admin-schedule', 'admin-archives', 'admin-staff', 'admin-performance']) {
    $('#' + id).replaceChildren();
  }
}

function applyConfig(config) {
  const previous = state.config;
  state.config = config;
  if (previous?.week !== config?.week) watchWeek(config?.week);
  if (state.isAdmin && (!previous || previous.week !== config?.week ||
      previous.deadline !== config?.deadline || previous.per !== config?.per)) fillAdminForm();
  renderAll();
}

function enter(role) {
  closeDashboard();
  state.role = role;
  state.isAdmin = role === 'admin';
  $('#dashboard').hidden = false;
  $('#loading').hidden = true;
  $('#page-subtitle').textContent = state.isAdmin ? 'Quản lý · ' + state.email : 'Nhân viên · Lịch tuần và checklist';
  document.querySelectorAll('[data-admin]').forEach(el => { el.hidden = !state.isAdmin; });
  document.querySelectorAll('[data-employee]').forEach(el => { el.hidden = state.isAdmin; });
  if (state.isAdmin) {
    buildAdminConfigUI();
    buildAccountUI();
    dataListeners.push(mountWorkforce(api));
    $('#admin-archives').textContent = 'Đang tải lịch sử…';
    dataListeners.push(api.watchArchives(renderArchives, error => {
      $('#admin-archives').textContent = 'Không tải được lịch sử. Kiểm tra quyền quản trị và tải lại trang.';
      showError(error);
    }));
  }
  dataListeners.push(api.watchState('config', config => {
    state.savedConfig = config;
    applyConfig(state.isAdmin ? config : registrationSettings(config));
    tick();
  }, showError));
  let receivedSchedule = false;
  dataListeners.push(api.watchState('schedule', schedule => {
    if (!state.isAdmin && receivedSchedule && isPublished(schedule, state.config) &&
        (!state.schedule || state.schedule.week !== schedule.week || state.schedule.at !== schedule.at)) {
      toast('Quản lý vừa công bố lịch. Xem mục Lịch tuần.');
    }
    receivedSchedule = true;
    state.schedule = schedule;
    renderEmployeeSchedule();
    if (state.isAdmin) renderAdminSchedule();
  }, showError));
}

export function initApp() {
  window.addEventListener('online', () => state.editor?.schedule());
  const connectionError = localTest
    ? 'Không kết nối được dịch vụ trên máy. Hãy mở scripts/start-local.cmd rồi tải lại trang.'
    : 'Không kết nối được dịch vụ đăng nhập. Kiểm tra kết nối rồi thử lại.';
  function showAuthError(target, error) {
    const provider = managerView ? 'Email/Password' : 'Anonymous';
    if (error.code === 'auth/configuration-not-found') {
      target.textContent = 'Dự án lichlammeda chưa thiết lập Firebase Authentication. Quản lý cần bật ' + provider + ' để tiếp tục.';
    } else if (['auth/operation-not-allowed', 'auth/admin-restricted-operation'].includes(error.code)) {
      target.textContent = 'Quản lý cần bật ' + provider + ' trong Firebase Authentication.';
    } else {
      target.textContent = managerView && ['auth/invalid-credential', 'auth/invalid-email', 'auth/wrong-password', 'auth/user-not-found'].includes(error.code)
        ? 'Đăng nhập thất bại. Kiểm tra tên đăng nhập và mật khẩu.' : connectionError;
    }
    if (loopback && !localTest) {
      const demo = new URL(location.href);
      demo.searchParams.set('emulators', '1');
      target.append(' ', h('a', { href: demo.href }, 'Mở bản dữ liệu trên máy'));
    }
  }
  const link = $('#switch-view');
  const destination = new URL(location.href);
  destination.hash = '';
  if (managerView) destination.searchParams.delete('view');
  else destination.searchParams.set('view', 'admin');
  link.href = destination.href;
  link.textContent = managerView ? 'Trang nhân viên' : 'Dành cho quản lý';
  link.hidden = false;
  $('#login-form').onsubmit = async event => {
    event.preventDefault();
    $('#login-btn').disabled = true;
    $('#login-error').textContent = '';
    try {
      await api.login($('#login-user').value.trim(), $('#login-pass').value);
      $('#login-pass').value = '';
    } catch (error) {
      showAuthError($('#login-error'), error);
    } finally { $('#login-btn').disabled = false; }
  };
  $('#tab-logout').onclick = () => api.logout().catch(showError);
  setInterval(tick, 1000);
  api.onAuth(user => {
    const version = ++session;
    stopRole?.();
    closeDashboard();
    state.uid = user?.uid;
    state.email = user?.email;
    $('#login-view').hidden = !managerView || !!user;
    $('#tab-logout').hidden = !managerView || !user;
    $('#loading').hidden = managerView && !user;
    if (!managerView) {
      if (user?.isAnonymous) {
        enter('employee');
      } else {
        api.startEmployee().catch(error => {
          if (version !== session) return;
          $('#loading').hidden = true;
          showAuthError($('#banner'), error);
        });
      }
      return;
    }
    $('#page-subtitle').textContent = 'Khu vực quản lý lịch';
    if (!user) return;
    stopRole = api.watchRole(user.uid, profile => {
      if (version !== session) return;
      if (profile.role !== 'admin') {
        closeDashboard();
        $('#login-error').textContent = 'Tài khoản này chưa được cấp quyền quản lý.';
        api.logout().catch(showError);
      } else if (!state.isAdmin) {
        enter('admin');
      }
    }, error => {
      if (version === session) { closeDashboard(); $('#loading').hidden = true; showError(error); }
    });
  });
}
