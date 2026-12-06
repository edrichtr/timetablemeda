import { TIMEZONE } from './constants.js';
import { $, h, fmtDateTime } from './utils.js';
import { EMPLOYEE_CODE } from './vendor/scheduling.js';
import { monthRange, performanceRows } from './workforce-report.js';
import { checklistResponsesView } from './checklist-responses-view.js';

function table(labels, rows) {
  return h('div', { class: 'table-scroll workforce-table' },
    h('table', { class: 'schedule-table' },
      h('thead', {}, h('tr', {}, labels.map(label => h('th', { scope: 'col' }, label)))),
      h('tbody', {}, rows.map(cells =>
        h('tr', {}, cells.map((cell, index) => index === 0 ? h('th', { scope: 'row' }, cell) : h('td', {}, cell)))
      )),
    )
  );
}

const rate = (onTime, total) => total ? new Intl.NumberFormat('vi-VN', {
  style: 'percent', maximumFractionDigits: 1,
}).format(onTime / total) : '—';

export function mountWorkforce(api) {
  let staff = [];
  let checklistStart;
  let report;
  let editing;
  let requestNumber = 0;
  let closed = false;
  const staffStatus = h('p', { role: 'status', class: 'text-sm' });
  const staffList = h('div', {}, 'Đang tải danh sách…');
  const codeInput = h('input', {
    id: 'staff-code', class: 'input', required: true, maxlength: 24, autocomplete: 'off',
    placeholder: 'NV01',
  });
  const nameInput = h('input', { id: 'staff-name', class: 'input', required: true, maxlength: 30 });
  const activeInput = h('input', { type: 'checkbox', checked: true });
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, 'Thêm nhân viên');
  const cancel = h('button', { type: 'button', class: 'btn btn-outline btn-sm', hidden: true }, 'Hủy sửa');
  function edit(person) {
    editing = person?.code;
    codeInput.readOnly = !!editing;
    codeInput.value = person?.code || '';
    nameInput.value = person?.name || '';
    activeInput.checked = person?.active ?? true;
    submit.textContent = editing ? 'Lưu nhân viên' : 'Thêm nhân viên';
    cancel.hidden = !editing;
    staffStatus.textContent = '';
  }
  cancel.onclick = () => edit();
  const staffForm = h('form', { onsubmit: async event => {
    event.preventDefault();
    const code = codeInput.value.trim().toUpperCase();
    const name = nameInput.value.trim();
    if (!EMPLOYEE_CODE.test(code) || !name) {
      staffStatus.textContent = 'Nhập tên và mã nhân viên hợp lệ, ví dụ NV01.';
      return;
    }
    submit.disabled = true;
    try {
      await api.saveStaff(code, name, activeInput.checked, !editing);
      edit();
      staffStatus.textContent = 'Đã lưu nhân viên ' + name + '.';
    } catch (error) {
      staffStatus.textContent = error.code ? 'Chưa lưu được danh sách nhân viên.' : error.message;
    } finally {
      submit.disabled = false;
    }
  } },
  h('div', { class: 'form-row' },
    h('div', { class: 'form-group' }, h('label', { for: 'staff-code' }, 'Mã nhân viên'), codeInput),
    h('div', { class: 'form-group' }, h('label', { for: 'staff-name' }, 'Tên nhân viên'), nameInput),
  ),
  h('label', {}, activeInput, ' Đang làm việc'),
  h('div', { class: 'form-actions' }, submit, cancel),
  staffStatus);
  $('#admin-staff').replaceChildren(
    h('p', { class: 'text-secondary' }, 'Nhân viên đang làm việc được theo dõi hạn đăng ký. Dùng cùng mã khi đăng ký ca và nộp checklist.'),
    staffForm, staffList);

  const month = h('input', {
    id: 'performance-month', class: 'input', type: 'month', required: true,
    value: new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(new Date()).slice(0, 7),
    onchange: () => loadReport(),
  });
  const connection = h('p', { class: 'text-sm text-muted', role: 'status' });
  const output = h('div', { 'aria-live': 'polite' });
  const responses = h('div');
  $('#admin-performance').replaceChildren(
    h('div', { class: 'form-actions' },
      h('div', { class: 'form-group' }, h('label', { for: 'performance-month' }, 'Tháng'), month),
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => loadReport() }, 'Cập nhật'),
    ),
    connection,
    output,
    responses,
  );

  function renderReport() {
    if (!report) return;
    const rows = performanceRows(staff, report.data, report.range, checklistStart);
    const hasActivity = rows.some(row => row.onTime || row.late || row.missing || row.registered || row.missedRegistration);
    output.replaceChildren(
      !hasActivity && h('p', { class: 'text-secondary' }, 'Chưa có ca hoặc tuần đăng ký đến hạn trong tháng này.'),
      !!rows.length && table(
        ['Nhân viên', 'Ca đến hạn', 'Checklist đúng hạn', 'Nộp muộn', 'Chưa nộp', '% checklist đúng hạn',
          'Mục đạt', 'Mục chưa đạt', '% mục đạt', 'Tuần đăng ký đúng hạn', 'Tuần trễ hoặc thiếu'],
        rows.map(row => {
          const shifts = row.onTime + row.late + row.missing;
          const assessed = row.completed + row.incomplete;
          return [row.name + ' (' + row.code + ')', String(shifts), String(row.onTime), String(row.late),
            String(row.missing), rate(row.onTime, shifts), assessed ? String(row.completed) : '—',
            assessed ? String(row.incomplete) : '—', rate(row.completed, assessed),
            String(row.registered), String(row.missedRegistration)];
        })
      ),
      !!rows.length && h('p', { class: 'text-sm text-muted' },
        'Tỷ lệ mục đạt tính trên những mục có kết quả đạt hoặc chưa đạt trong phiếu mới nhất của từng ca.'),
    );
  }
  async function loadReport() {
    const request = ++requestNumber;
    const range = monthRange(month.value);
    report = null;
    const open = responses.firstElementChild?.open;
    responses.replaceChildren(...(range ? [checklistResponsesView(api, range, open)] : []));
    if (!range) {
      output.textContent = 'Hãy chọn tháng cần xem.';
      return;
    }
    output.textContent = 'Đang tải dữ liệu tháng…';
    try {
      const data = await api.performance(range);
      if (closed || request !== requestNumber) return;
      report = { data, range };
      renderReport();
    } catch {
      if (!closed && request === requestNumber) output.textContent = 'Chưa tải được báo cáo. Vui lòng thử lại.';
    }
  }
  const stopStaff = api.watchStaff(people => {
    staff = people.sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
    staffList.replaceChildren(staff.length ? table(['Nhân viên', 'Trạng thái', 'Chỉnh sửa'], staff.map(person => [
      person.name + ' (' + person.code + ')',
      person.active ? 'Đang làm việc' : 'Ngừng theo dõi',
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', 'aria-label': 'Sửa ' + person.name,
        onclick: () => { edit(person); nameInput.focus(); } }, 'Sửa'),
    ])) : h('p', { class: 'text-secondary' }, 'Chưa có nhân viên trong danh sách.'));
    renderReport();
  }, () => { staffList.textContent = 'Chưa tải được danh sách nhân viên.'; });
  const stopConnection = api.watchChecklistConnection(settings => {
    checklistStart = settings?.matchingEnabled === false ? null : settings?.matchingSince ?? settings?.activatedAt;
    if (Number.isFinite(checklistStart)) {
      connection.textContent = 'Theo dõi checklist từ ' + fmtDateTime(checklistStart) + ' · giờ Việt Nam.';
    } else {
      connection.textContent = settings?.matchingEnabled === false
        ? 'Đang nhận câu trả lời. Cần xác định câu hỏi nhân viên, ngày và ca để tính hiệu suất từng người.'
        : 'Google Form chưa gửi dữ liệu vào hệ thống.';
    }
    renderReport();
  }, () => { connection.textContent = 'Chưa đọc được trạng thái kết nối Google Form.'; });
  loadReport();
  return () => {
    closed = true;
    stopStaff();
    stopConnection();
  };
}
