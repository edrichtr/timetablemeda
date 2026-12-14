import { SHIFTS, DAY_NAMES } from './constants.js';
import { $, h, pad, ymd, fromYmd, mondayOf, fmtDayMonth, fmtDateTime, dayDate } from './utils.js';
import api, { localTest, loopback, managerView } from './firebase-service.js';
import { buildSchedule, resultToCells, sameCells, registrationPhase, isLocked, weekRegistrations, isPublished } from './scheduler.js';
import { exportSchedulePDF } from './pdf-export.js';
import { getNextResetTime } from './weekly-reset.js';
import { toast } from './toast.js';
import { RegistrationDraft } from './registration-draft.js';
import {
  DEFAULT_AUTO_SCHEDULE, WEEKDAY_LABELS, normalizeAutoSchedule, windowForWeek,
  activeMonday, defaultSettings, registrationSettings,
} from './vendor/firebase.js';
import { mountWorkforce } from './workforce-view.js';
import { mountChecklistView } from './checklist-view.js';
import { mountChecklistAdmin } from './checklist-admin-view.js';
import { mountZaloView } from './zalo-view.js';
import {
  DEFAULT_ZALO_PUBLIC, DEFAULT_ZALO_OPERATIONS, normalizeZaloPublic, normalizeZaloOperations,
  formatZaloMessage, dispatchZaloNotification,
} from './zalo-flow.js';

const state = {
  zaloPublic: normalizeZaloPublic(DEFAULT_ZALO_PUBLIC),
  zaloOps: normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS),
  rosterQuery: '',
  activeFlow: null,
};
const currentWeekRegs = () => weekRegistrations(state.registrations, state.config);
const currentDayDate = i => dayDate(state.config.week, i);
let session = 0;
let stopRole;
let dataListeners = [];
let weekListeners = [];

function renderStatus() {
  const phase = registrationPhase(state.config);
  $('#timer').hidden = !state.config || phase === 'closed' || state.config.forceOpen;
  if (!state.config) {
    $('#wk-range').textContent = 'Chưa mở đăng ký';
    $('#dl-text').textContent = '—';
    $('#status-badge').textContent = '—';
    $('#status-badge').className = 'status-badge';
    $('#reg-count').textContent = '0';
    $('#next-reset').textContent = getNextResetTime(new Date(), DEFAULT_AUTO_SCHEDULE).formatted;
    return;
  }

  const weekStart = fromYmd(state.config.week);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + DAY_NAMES.length - 1);
  $('#wk-range').textContent = fmtDayMonth(weekStart) + ' – ' + fmtDayMonth(weekEnd) + '/' + weekEnd.getFullYear();

  $('#dl-text').textContent = fmtDateTime(state.config.deadline);

  const badge = $('#status-badge');
  badge.textContent = phase === 'open' ? '✅ Đang mở' : phase === 'scheduled' ? '⏳ Chờ mở tự động' : '🔒 Đã khóa';
  badge.className = 'status-badge ' + (phase === 'open' ? 'open' : phase === 'scheduled' ? 'scheduled' : 'locked');

  const regs = currentWeekRegs();
  $('#reg-count').textContent = String(regs.length);

  $('#next-reset').textContent = getNextResetTime(new Date(), state.config.autoSchedule).formatted;
}

/* ========================================
 * Countdown Timer
 * ======================================== */

function maybeAutoRolloverAdmin() {
  if (!state.isAdmin || !state.savedConfig) return;
  const cur = state.savedConfig;
  const auto = normalizeAutoSchedule(cur.autoSchedule);
  if (!auto.enabled) return;
  const targetWeek = activeMonday(new Date(), auto);
  if (!cur.week || cur.week >= targetWeek || state.autoRollingWeek === cur.week) return;
  state.autoRollingWeek = cur.week;
  api.updateWeek({ expectedWeek: cur.week }).then(newWeek => {
    const win = windowForWeek(newWeek, auto);
    const text = formatZaloMessage('window-opened', {
      week: newWeek,
      opensAt: win.opensAtMs,
      deadline: win.deadlineMs,
      per: cur.per || 2,
    }, state.zaloPublic);
    dispatchZaloNotification(api, {
      eventType: 'window-opened',
      target: 'both',
      title: 'Mở đơn đăng ký tuần ' + newWeek,
      text,
      dedupId: 'open_' + newWeek,
      isAdmin: true,
      publicConfig: state.zaloPublic,
      opsConfig: state.zaloOps,
    }).catch(() => {});
    toast('Đã hết Thứ 6 — tự động mở đơn tuần ' + newWeek + ' ✓');
  }).catch(() => {
    state.autoRollingWeek = null;
  });
}

function tick() {
  if (!state.role) return;
  if (!state.isAdmin) {
    const active = registrationSettings(state.savedConfig);
    if (state.config !== active) applyConfig(active);
  } else {
    maybeAutoRolloverAdmin();
  }
  const phase = registrationPhase(state.config);
  const locked = isLocked(state.config);
  if (phase !== state.lastPhase || locked !== state.lastLockState) {
    state.lastPhase = phase;
    state.lastLockState = locked;
    if (phase === 'open') state.editor?.schedule();
    renderAll();
  }

  if (!state.config) {
    $('#cd-msg').textContent = '';
    return;
  }

  const targetMs = phase === 'scheduled'
    ? state.config.opensAtMs
    : (state.config.deadlineMs ?? Date.parse(state.config.deadline));
  const ms = Math.max(0, targetMs - Date.now());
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
  $('#cd-msg').textContent = phase === 'scheduled'
    ? 'Đơn sẽ tự động mở lúc ' + fmtDateTime(state.config.opensAtMs) + '.'
    : locked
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
  
  const phase = registrationPhase(state.config);
  const locked = isLocked(state.config);
  const editor = state.editor;
  const key = (state.config ? state.config.week : '') + '|' + phase + '|' + Boolean(editor?.ready);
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
      h('div', { class: 'empty-icon' }, phase === 'scheduled' ? '⏳' : '⏰'),
      h('p', {}, phase === 'scheduled'
        ? 'Đơn đăng ký tuần này sẽ tự động mở lúc ' + fmtDateTime(state.config.opensAtMs) + '.'
        : 'Đăng ký đã khóa. Quản lý sẽ công bố lịch chung khi sẵn sàng.'),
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
  const rosterTitle = $('#roster-title');
  if (rosterTitle) {
    rosterTitle.textContent = 'Danh sách đăng ký' + (state.config ? ' (' + regs.length + ' người)' : '');
  }

  if (!regs.length) {
    box.replaceChildren(h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, '👥'),
      h('p', {}, state.config ? 'Chưa có ai đăng ký.' : '—'),
    ));
    return;
  }

  const list = h('div', { class: 'roster-list' });
  const renderFiltered = () => {
    const q = (state.rosterQuery || '').trim().toLowerCase();
    const filtered = q
      ? regs.filter(r => r.name.toLowerCase().includes(q) || (r.employeeCode || '').toLowerCase().includes(q))
      : regs;
    if (!filtered.length) {
      list.replaceChildren(h('p', { class: 'text-secondary text-sm' }, 'Không tìm thấy nhân viên khớp từ khóa.'));
      return;
    }
    list.replaceChildren(...filtered.map(reg => {
      const label = reg.employeeCode ? reg.name + ' (' + reg.employeeCode + ')' : reg.name;
      const shiftSummary = DAY_NAMES.flatMap((d, idx) =>
        SHIFTS.filter(([code]) => reg.slots[idx + code]).map(([, s]) => d + ' ' + s)
      ).join(', ');
      return h('div', { class: 'roster-item', title: shiftSummary },
        h('span', { class: 'roster-name' }, label),
        h('span', { class: 'roster-shifts' }, Object.keys(reg.slots).length + ' ca'),
        h('button', {
          class: 'btn-icon btn-danger-icon',
          title: 'Xóa đăng ký',
          onclick: () => deleteRegistration(reg.id),
        }, '✕'),
      );
    }));
  };

  let searchInput = box.querySelector('#roster-search');
  if (!searchInput) {
    searchInput = h('input', {
      id: 'roster-search',
      type: 'search',
      class: 'input',
      style: 'margin-bottom: 10px; max-width: 340px;',
      placeholder: 'Tìm nhanh người đã đăng ký…',
      value: state.rosterQuery || '',
      oninput: () => {
        state.rosterQuery = searchInput.value;
        renderFiltered();
      },
    });
    box.replaceChildren(searchInput, list);
  } else {
    box.replaceChildren(searchInput, list);
  }
  renderFiltered();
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

  const phase = registrationPhase(state.config);
  // Status info
  box.append(
    h('div', { class: 'schedule-status' },
      h('span', { class: 'status-indicator ' + (locked ? 'status-locked' : 'status-open') },
        phase === 'scheduled'
          ? 'Chờ tự động mở đơn · Lịch dự kiến'
          : locked
            ? 'Đã khóa đăng ký · Sẵn sàng công bố'
            : 'Đang mở đăng ký · Lịch dự kiến'),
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

    const zaloText = formatZaloMessage('published', { week: state.config.week, cells }, state.zaloPublic);
    dispatchZaloNotification(api, {
      eventType: 'published',
      target: 'both',
      title: 'Lịch đã công bố · Tuần ' + state.config.week,
      text: zaloText,
      dedupId: 'pub_' + state.config.week + '_' + schedDoc.at,
      isAdmin: true,
      publicConfig: state.zaloPublic,
      opsConfig: state.zaloOps,
    }).catch(() => {});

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

function readAutoScheduleForm() {
  return {
    enabled: Boolean($('#auto-enabled')?.checked ?? true),
    openDay: Number($('#auto-open-day')?.value ?? DEFAULT_AUTO_SCHEDULE.openDay),
    openTime: $('#auto-open-time')?.value || DEFAULT_AUTO_SCHEDULE.openTime,
    closeDay: Number($('#auto-close-day')?.value ?? DEFAULT_AUTO_SCHEDULE.closeDay),
    closeTime: $('#auto-close-time')?.value || DEFAULT_AUTO_SCHEDULE.closeTime,
  };
}

function updateAutoPreview() {
  const preview = $('#auto-preview');
  if (!preview) return;
  const auto = readAutoScheduleForm();
  if (!auto.enabled) {
    preview.textContent = 'Đang tắt tự động mở/đóng đơn theo lịch tuần. Quản lý chủ động thao tác thủ công.';
    return;
  }
  if (auto.openDay === auto.closeDay && auto.openTime === auto.closeTime) {
    preview.textContent = 'Thời điểm mở đơn và đóng đơn không được trùng nhau.';
    return;
  }
  const targetWeek = state.config?.week || activeMonday(new Date(), auto);
  const win = windowForWeek(targetWeek, auto);
  const nextReset = getNextResetTime(new Date(), auto);
  preview.textContent = 'Chu kỳ tuần ' + targetWeek + ': mở ' + fmtDateTime(win.opensAtMs) +
    ' → đóng ' + fmtDateTime(win.deadlineMs) + '. Lần mở kế tiếp: ' + nextReset.formatted + '.';
}

function fillAdminForm() {
  const c = state.config || defaultSettings(activeMonday(new Date()));
  const auto = normalizeAutoSchedule(c.autoSchedule);
  const aw = $('#admin-week');
  const ad = $('#admin-deadline');
  const ap = $('#admin-per');
  if (aw) aw.value = c.week;
  if (ad) ad.value = localDeadline(c.deadline);
  if (ap) ap.value = c.per || 2;
  const ae = $('#auto-enabled');
  const aod = $('#auto-open-day');
  const aot = $('#auto-open-time');
  const acd = $('#auto-close-day');
  const act = $('#auto-close-time');
  if (ae) ae.checked = auto.enabled;
  if (aod) aod.value = String(auto.openDay);
  if (aot) aot.value = auto.openTime;
  if (acd) acd.value = String(auto.closeDay);
  if (act) act.value = auto.closeTime;
  updateAutoPreview();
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

async function saveAutoScheduleConfig() {
  const autoSchedule = readAutoScheduleForm();
  if (autoSchedule.enabled && autoSchedule.openDay === autoSchedule.closeDay &&
      autoSchedule.openTime === autoSchedule.closeTime) {
    return toast('Thời điểm mở và đóng đơn không được trùng nhau.', true);
  }
  const applyToCurrent = Boolean($('#auto-apply-current')?.checked);
  const btn = $('#auto-save-btn');
  if (btn) btn.disabled = true;
  try {
    await api.updateWeek({
      expectedWeek: state.config?.week || null,
      autoSchedule,
      applyToCurrent,
    });
    toast('Đã lưu lịch tự động mở/đóng đơn ✓');
  } catch (e) {
    toast('Chưa lưu được lịch tự động: ' + (e.message || e.code || 'lỗi'), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function buildAdminConfigUI() {
  const box = $('#admin-config');
  if (!box || box.children.length > 0) return;

  const dayOptions = () => WEEKDAY_LABELS.map((label, idx) => h('option', { value: String(idx) }, label));

  box.append(
    h('div', { class: 'form-row' },
      h('div', { class: 'form-group' },
        h('label', { for: 'admin-week' }, 'Tuần bắt đầu (tự chuyển về Thứ 2)'),
        h('input', { type: 'date', id: 'admin-week', class: 'input', onchange: event => {
          if (!event.target.value) return;
          const week = ymd(mondayOf(fromYmd(event.target.value)));
          const auto = state.config?.autoSchedule || DEFAULT_AUTO_SCHEDULE;
          const deadline = state.config?.week === week
            ? state.config.deadline
            : defaultSettings(week, state.config?.per || 2, auto).deadline;
          $('#admin-deadline').value = localDeadline(deadline);
        } }),
      ),
      h('div', { class: 'form-group' },
        h('label', { for: 'admin-deadline' }, 'Hạn đóng đơn (giờ Việt Nam)'),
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
    h('div', { class: 'auto-schedule-box' },
      h('h3', {}, 'Tự động mở & đóng đơn hàng tuần (lịch làm Thứ 2 – Thứ 6)'),
      h('p', { class: 'text-sm text-secondary' },
        'Tuần làm việc hiện tại tính từ Thứ 2 đến Thứ 6. Sau khi hết Thứ 6, mặc định Thứ 7 lúc 00:00 hệ thống tự mở đơn cho tuần kế tiếp và đóng vào Thứ 2 lúc 00:00 (quản lý có thể tùy chỉnh bên dưới).'),
      h('label', { class: 'checkbox-line checkbox-strong' },
        h('input', { type: 'checkbox', id: 'auto-enabled', checked: true, onchange: updateAutoPreview }),
        h('span', {}, 'Tự động mở đơn & đóng đơn định kỳ mỗi tuần (giờ Việt Nam)'),
      ),
      h('div', { class: 'form-row' },
        h('div', { class: 'form-group' },
          h('label', { for: 'auto-open-day' }, 'Ngày tự động mở đơn (mặc định Thứ 7)'),
          h('select', { id: 'auto-open-day', class: 'input', onchange: updateAutoPreview }, dayOptions()),
        ),
        h('div', { class: 'form-group' },
          h('label', { for: 'auto-open-time' }, 'Giờ mở đơn'),
          h('input', { type: 'time', id: 'auto-open-time', class: 'input', onchange: updateAutoPreview }),
        ),
        h('div', { class: 'form-group' },
          h('label', { for: 'auto-close-day' }, 'Ngày tự động đóng đơn (mặc định Thứ 2)'),
          h('select', { id: 'auto-close-day', class: 'input', onchange: updateAutoPreview }, dayOptions()),
        ),
        h('div', { class: 'form-group' },
          h('label', { for: 'auto-close-time' }, 'Giờ đóng đơn'),
          h('input', { type: 'time', id: 'auto-close-time', class: 'input', onchange: updateAutoPreview }),
        ),
      ),
      h('label', { class: 'checkbox-line' },
        h('input', { type: 'checkbox', id: 'auto-apply-current' }),
        h('span', {}, 'Áp dụng luôn hạn mở/đóng mới này cho tuần đang hiển thị'),
      ),
      h('p', { id: 'auto-preview', class: 'text-sm text-secondary' }),
      h('div', { class: 'form-actions' },
        h('button', { class: 'btn btn-accent', type: 'button', id: 'auto-save-btn', onclick: saveAutoScheduleConfig }, 'Lưu lịch tự động'),
      ),
    ),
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
      dayDate(week, DAY_NAMES.length - 1).toLocaleDateString('vi-VN')), content);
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
  if (state.regZaloTimer) {
    clearTimeout(state.regZaloTimer);
    state.regZaloTimer = null;
  }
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
    week, owner: uid, namespace: localTest ? 'local' : 'live',
    save: async record => {
      await api.saveReg(record);
      if (state.uid === uid) {
        state.checklistView?.syncIdentity();
        if (state.regZaloTimer) clearTimeout(state.regZaloTimer);
        state.regZaloTimer = setTimeout(() => {
          state.regZaloTimer = null;
          if (!active()) return;
          const text = formatZaloMessage('registration', record, state.zaloPublic);
          dispatchZaloNotification(api, {
            eventType: 'registration',
            target: 'admin',
            title: 'Đăng ký ca · ' + record.name,
            text,
            dedupId: 'reg_' + record.week + '_' + uid,
            delayMs: 0,
            owner: uid,
            publicConfig: state.zaloPublic,
          }).catch(() => {});
        }, 8000);
      }
    },
    isOpen: () => active() && !isLocked(state.config),
    notify: () => {
      if (state.editor === editor) {
        renderForm();
        renderReview();
        state.checklistView?.syncIdentity();
      }
    },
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
  Object.assign(state, {
    role: null, isAdmin: false, config: null, savedConfig: null, schedule: null,
    lastLockState: null, lastPhase: null, checklistView: null, checklistAdmin: null, activeFlow: null, autoRollingWeek: null,
    zaloOps: normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS),
  });
  $('#dashboard').hidden = true;
  $('#banner').textContent = '';
  for (const id of ['form', 'my-review', 'roster', 'emp-schedule', 'checklist-workspace', 'checklist-submitted-list',
    'late-30m-banner', 'admin-config', 'admin-account', 'admin-schedule', 'admin-checklists', 'admin-zalo',
    'admin-archives', 'admin-staff', 'admin-performance']) {
    $('#' + id)?.replaceChildren();
  }
}

function applyConfig(config) {
  const previous = state.config;
  state.config = config;
  if (previous?.week !== config?.week) watchWeek(config?.week);
  if (state.isAdmin && (!previous || previous.week !== config?.week ||
      previous.deadline !== config?.deadline || previous.per !== config?.per ||
      JSON.stringify(previous.autoSchedule) !== JSON.stringify(config?.autoSchedule))) {
    fillAdminForm();
  }
  renderAll();
  if (state.isAdmin) state.checklistAdmin?.refreshAlerts();
}

function flowFromHash(hash, isAdmin) {
  if (isAdmin) {
    if (hash === '#checklists-admin') return 'admin-checklist';
    if (hash === '#performance') return 'admin-performance';
    if (hash === '#zalo') return 'admin-zalo-flow';
    if (hash === '#staff' || hash === '#account-card') return 'admin-staff';
    if (['#management', '#history', '#status-card', '#weekly', '#review'].includes(hash)) return 'admin-schedule';
    return null;
  }
  if (hash === '#checklist') return 'emp-checklist';
  if (hash === '#checklist-submitted') return 'emp-history';
  if (['#registration', '#weekly', '#status-card', '#review'].includes(hash)) return 'emp-schedule';
  return null;
}

function setFlow(flowId) {
  if (!state.role) return;
  const fallback = state.isAdmin ? 'admin-schedule' : 'emp-schedule';
  const nextFlow = flowId || state.activeFlow || fallback;
  state.activeFlow = nextFlow;
  const showAll = nextFlow === (state.isAdmin ? 'admin-all' : 'emp-all');

  document.querySelectorAll('[data-flow-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.flowTab === nextFlow);
  });
  document.querySelectorAll('[data-flow]').forEach(el => {
    const flows = (el.dataset.flow || '').split(/\s+/).filter(Boolean);
    const visible = showAll || flows.includes(nextFlow);
    el.classList.toggle('flow-hidden', !visible);
  });
  if (nextFlow === 'admin-checklist' || nextFlow === 'admin-schedule') {
    state.checklistAdmin?.refreshAlerts();
  }
}

function syncNavTabs() {
  if (!state.role) return;
  const mapped = flowFromHash(location.hash, state.isAdmin);
  if (mapped) {
    setFlow(mapped);
    if (location.hash) {
      document.querySelector(location.hash)?.scrollIntoView?.({ block: 'start' });
    }
  } else {
    setFlow(state.activeFlow || (state.isAdmin ? 'admin-schedule' : 'emp-schedule'));
  }
}

function enter(role) {
  closeDashboard();
  state.role = role;
  state.isAdmin = role === 'admin';
  $('#dashboard').hidden = false;
  $('#loading').hidden = true;
  $('#page-subtitle').textContent = state.isAdmin ? 'Quản lý · ' + state.email : 'Nhân viên · Lịch tuần & Checklist';
  document.querySelectorAll('[data-admin]').forEach(el => { el.hidden = !state.isAdmin; });
  document.querySelectorAll('[data-employee]').forEach(el => { el.hidden = state.isAdmin; });

  dataListeners.push(api.watchZaloPublic(pub => {
    state.zaloPublic = normalizeZaloPublic(pub);
  }, () => {}));

  if (state.isAdmin) {
    buildAdminConfigUI();
    buildAccountUI();
    state.zaloOps = normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS);
    const workforce = mountWorkforce(api, () => ({
      zaloPublic: state.zaloPublic,
      zaloOps: state.zaloOps,
    }));
    const checklistAdmin = mountChecklistAdmin(api, () => ({
      config: state.config,
      schedule: state.schedule,
      zaloPublic: state.zaloPublic,
      zaloOps: state.zaloOps,
      getPerformanceRows: () => workforce.getSummaryRows(),
      getPerformanceMonth: () => workforce.getCurrentMonth(),
    }));
    state.checklistAdmin = checklistAdmin;
    dataListeners.push(() => checklistAdmin.stop());
    dataListeners.push(mountZaloView(
      api,
      () => ({
        config: state.config,
        schedule: state.schedule,
        registrations: state.registrations || [],
        templates: checklistAdmin.getTemplates(),
        recentChecklists: checklistAdmin.getRecentSubmissions(),
        zaloPublic: state.zaloPublic,
        zaloOps: state.zaloOps,
      }),
      unlockedOps => {
        state.zaloOps = unlockedOps ? normalizeZaloOperations(unlockedOps) : normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS);
      },
    ));
    dataListeners.push(workforce);
    $('#admin-archives').textContent = 'Đang tải lịch sử…';
    dataListeners.push(api.watchArchives(renderArchives, error => {
      $('#admin-archives').textContent = 'Không tải được lịch sử. Kiểm tra quyền quản trị và tải lại trang.';
      showError(error);
    }));
  } else {
    const clView = mountChecklistView(api, () => ({
      uid: state.uid,
      employeeName: state.editor?.name?.trim() || state.editor?.confirmed?.name || '',
      employeeCode: state.editor?.employeeCode?.trim()?.toUpperCase() || state.editor?.confirmed?.employeeCode || '',
      zaloPublic: state.zaloPublic,
    }));
    state.checklistView = clView;
    dataListeners.push(() => clView.stop());
  }

  setFlow(flowFromHash(location.hash, state.isAdmin) || (state.isAdmin ? 'admin-schedule' : 'emp-schedule'));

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
    if (state.isAdmin) {
      renderAdminSchedule();
      state.checklistAdmin?.refreshAlerts();
    }
  }, showError));
}

export function initApp() {
  window.addEventListener('online', () => state.editor?.schedule());
  window.addEventListener('hashchange', syncNavTabs);
  document.querySelectorAll('[data-flow-tab]').forEach(btn => {
    btn.addEventListener('click', () => setFlow(btn.dataset.flowTab));
  });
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
