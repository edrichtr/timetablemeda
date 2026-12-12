import { TIMEZONE } from './constants.js';
import { $, h, fmtDateTime } from './utils.js';
import { EMPLOYEE_CODE } from './vendor/scheduling.js';
import { monthRange, performanceSummaryRows } from './workforce-report.js';
import { checklistResponsesView } from './checklist-responses-view.js';
import { PERFORMANCE_HEADERS, performanceToSheetRow, downloadCsv } from './sheets-export.js';
import { formatZaloMessage, dispatchZaloNotification } from './zalo-flow.js';
import { toast } from './toast.js';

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

const GRADE_CLASS = {
  'Xuất sắc': 'status-locked',
  'Tốt': 'status-open',
  'Cần cải thiện': 'status-warning',
  'Cảnh báo': 'status-failed',
  'Chưa có dữ liệu': 'status-muted',
};

export function mountWorkforce(api, getContext = () => ({})) {
  let staff = [];
  let checklistStart;
  let report;
  let editing;
  let requestNumber = 0;
  let closed = false;
  let staffQuery = '';
  let perfQuery = '';
  let perfGradeFilter = 'all';

  const staffStatus = h('p', { role: 'status', class: 'text-sm' });
  const staffSearch = h('input', {
    id: 'staff-search',
    type: 'search',
    class: 'input',
    placeholder: 'Tìm nhanh nhân viên theo tên hoặc mã…',
    oninput: () => { staffQuery = staffSearch.value.trim().toLowerCase(); renderStaffList(); },
  });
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
  h('label', { class: 'checkbox-line' }, activeInput, h('span', {}, 'Đang làm việc (theo dõi lịch & checklist)')),
  h('div', { class: 'form-actions' }, submit, cancel),
  staffStatus);

  $('#admin-staff').replaceChildren(
    h('p', { class: 'text-secondary' }, 'Nhân viên đang làm việc được theo dõi hạn đăng ký, mốc 30p vào ca và hiệu suất tháng.'),
    staffForm,
    h('div', { class: 'form-group', style: 'margin-top: 12px' }, staffSearch),
    staffList,
  );

  const month = h('input', {
    id: 'performance-month', class: 'input', type: 'month', required: true,
    value: new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(new Date()).slice(0, 7),
    onchange: () => loadReport(),
  });
  const perfSearch = h('input', {
    id: 'perf-search',
    type: 'search',
    class: 'input',
    placeholder: 'Tìm theo tên hoặc mã nhân viên…',
    oninput: () => { perfQuery = perfSearch.value.trim().toLowerCase(); renderReport(); },
  });
  const perfGrade = h('select', {
    id: 'perf-grade',
    class: 'input',
    onchange: () => { perfGradeFilter = perfGrade.value; renderReport(); },
  },
  h('option', { value: 'all' }, 'Tất cả xếp loại'),
  h('option', { value: 'Xuất sắc' }, 'Xuất sắc (>=90đ)'),
  h('option', { value: 'Tốt' }, 'Tốt (75–89đ)'),
  h('option', { value: 'Cần cải thiện' }, 'Cần cải thiện (60–74đ)'),
  h('option', { value: 'Cảnh báo' }, 'Cảnh báo (<60đ)'),
  );

  const connection = h('p', { class: 'text-sm text-muted', role: 'status' });
  const kpiBox = h('div', { class: 'kpi-grid' });
  const output = h('div', { 'aria-live': 'polite' });
  const responses = h('div');

  function currentSummaryRows() {
    if (!report) return [];
    return performanceSummaryRows(staff, report.data, report.range, checklistStart);
  }

  const exportCsvBtn = h('button', {
    type: 'button',
    class: 'btn btn-outline btn-sm',
    onclick: () => {
      const rows = currentSummaryRows();
      if (!rows.length) return toast('Chưa có dữ liệu hiệu suất để xuất.', true);
      downloadCsv(
        'MeDa_HieuSuat_' + month.value + '.csv',
        PERFORMANCE_HEADERS,
        rows.map(r => performanceToSheetRow(month.value, r)),
      );
      toast('Đã tải file CSV hiệu suất (mở được bằng Google Sheets) ✓');
    },
  }, '⬇️ Xuất CSV (Google Sheets)');

  const sendZaloPerfBtn = h('button', {
    type: 'button',
    class: 'btn btn-accent btn-sm',
    onclick: async () => {
      const rows = currentSummaryRows().filter(r => r.score !== null);
      if (!rows.length) return toast('Chưa có dữ liệu điểm hiệu suất tháng này.', true);
      const ctx = getContext();
      const text = formatZaloMessage('performance-report', { month: month.value, rows }, ctx.zaloPublic);
      sendZaloPerfBtn.disabled = true;
      try {
        const res = await dispatchZaloNotification(api, {
          eventType: 'performance-report',
          target: 'admin',
          title: 'Đánh giá hiệu suất tháng ' + month.value,
          text,
          isAdmin: true,
          manual: true,
          publicConfig: ctx.zaloPublic,
          opsConfig: ctx.zaloOps,
        });
        toast(res.delivered ? 'Đã gửi đánh giá hiệu suất qua Zalo ✓' : 'Đã đưa đánh giá hiệu suất vào hàng đợi Zalo ✓');
      } catch (error) {
        toast('Chưa gửi được báo cáo Zalo: ' + (error?.message || 'lỗi'), true);
      } finally {
        sendZaloPerfBtn.disabled = false;
      }
    },
  }, '📨 Gửi đánh giá qua Zalo');

  $('#admin-performance').replaceChildren(
    h('div', { class: 'form-row' },
      h('div', { class: 'form-group' }, h('label', { for: 'performance-month' }, 'Tháng'), month),
      h('div', { class: 'form-group' }, h('label', { for: 'perf-search' }, 'Tìm nhân viên'), perfSearch),
      h('div', { class: 'form-group' }, h('label', { for: 'perf-grade' }, 'Lọc xếp loại'), perfGrade),
    ),
    h('div', { class: 'form-actions', style: 'margin-top: 0; margin-bottom: 12px;' },
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => loadReport() }, 'Cập nhật'),
      exportCsvBtn,
      sendZaloPerfBtn,
    ),
    connection,
    kpiBox,
    output,
    responses,
  );

  function renderStaffList() {
    const filtered = staffQuery
      ? staff.filter(p => p.name.toLowerCase().includes(staffQuery) || p.code.toLowerCase().includes(staffQuery))
      : staff;
    staffList.replaceChildren(filtered.length ? table(['Nhân viên', 'Trạng thái', 'Chỉnh sửa'], filtered.map(person => [
      person.name + ' (' + person.code + ')',
      person.active ? 'Đang làm việc' : 'Ngừng theo dõi',
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', 'aria-label': 'Sửa ' + person.name,
        onclick: () => { edit(person); nameInput.focus(); } }, 'Sửa'),
    ])) : h('p', { class: 'text-secondary' }, staff.length ? 'Không tìm thấy nhân viên khớp từ khóa.' : 'Chưa có nhân viên trong danh sách.'));
  }

  function renderReport() {
    if (!report) return;
    const allRows = currentSummaryRows();
    const totals = allRows.reduce((acc, r) => {
      acc.onTime += r.onTime;
      acc.late += r.late;
      acc.missing += r.missing;
      acc.openLate += r.openLate;
      acc.seeding += r.seedingCount;
      if (r.score !== null) { acc.scoreSum += r.score; acc.scoredCount++; }
      return acc;
    }, { onTime: 0, late: 0, missing: 0, openLate: 0, seeding: 0, scoreSum: 0, scoredCount: 0 });
    const totalShifts = totals.onTime + totals.late + totals.missing;

    kpiBox.replaceChildren(
      h('div', { class: 'kpi-card' },
        h('span', { class: 'status-label' }, 'Đúng giờ / Tổng lượt'),
        h('strong', {}, totals.onTime + '/' + totalShifts + ' (' + rate(totals.onTime, totalShifts) + ')'),
      ),
      h('div', { class: 'kpi-card' },
        h('span', { class: 'status-label' }, 'Muộn >30p đầu ca'),
        h('strong', { class: totals.openLate ? 'text-danger' : '' }, totals.openLate + ' lần'),
      ),
      h('div', { class: 'kpi-card' },
        h('span', { class: 'status-label' }, 'Tổng bài Seeding'),
        h('strong', {}, totals.seeding + ' bài'),
      ),
      h('div', { class: 'kpi-card' },
        h('span', { class: 'status-label' }, 'Điểm TB tháng'),
        h('strong', {}, totals.scoredCount ? Math.round(totals.scoreSum / totals.scoredCount) + '/100đ' : '—'),
      ),
    );

    const rows = allRows.filter(row => {
      if (perfQuery && !row.name.toLowerCase().includes(perfQuery) && !row.code.toLowerCase().includes(perfQuery)) return false;
      if (perfGradeFilter !== 'all' && row.grade !== perfGradeFilter) return false;
      return true;
    });

    const hasActivity = allRows.some(row => row.onTime || row.late || row.missing || row.registered || row.missedRegistration);
    output.replaceChildren(
      !hasActivity && h('p', { class: 'text-secondary' }, 'Chưa có ca hoặc tuần đăng ký đến hạn trong tháng này.'),
      !!rows.length && table(
        [
          'Nhân viên', 'Ca đến hạn', 'Checklist đúng hạn', 'Nộp muộn', 'Chưa nộp', '% đúng hạn',
          'Mục đạt', 'Mục chưa đạt', '% mục đạt', 'Tuần ĐK đúng hạn', 'Tuần trễ/thiếu',
          'Đầu ca <=30p', 'Muộn >30p', 'Seeding', 'Điểm /100', 'Xếp loại',
        ],
        rows.map(row => {
          const shifts = row.onTime + row.late + row.missing;
          const assessed = row.completed + row.incomplete;
          return [
            row.name + ' (' + row.code + ')',
            String(shifts),
            String(row.onTime),
            String(row.late),
            String(row.missing),
            rate(row.onTime, shifts),
            assessed ? String(row.completed) : '—',
            assessed ? String(row.incomplete) : '—',
            rate(row.completed, assessed),
            String(row.registered),
            String(row.missedRegistration),
            String(row.openOnTime),
            row.openLate ? row.openLate + ' (' + row.totalLateMinutes + 'p)' : '0',
            String(row.seedingCount),
            row.score !== null ? row.score + 'đ' : '—',
            h('span', { class: 'status-indicator ' + (GRADE_CLASS[row.grade] || 'status-muted') }, row.grade),
          ];
        })
      ),
      !!rows.length && h('p', { class: 'text-sm text-muted' },
        'Công thức điểm: 50% Đúng giờ (đầu ca <=30p & cuối ca; muộn giảm 50%) + 40% Mục checklist đạt + 10% Đăng ký ca đúng hạn.'),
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
    renderStaffList();
    renderReport();
  }, () => { staffList.textContent = 'Chưa tải được danh sách nhân viên.'; });

  const stopConnection = api.watchChecklistConnection(settings => {
    checklistStart = settings?.matchingEnabled === false ? null : settings?.matchingSince ?? settings?.activatedAt;
    if (Number.isFinite(checklistStart)) {
      connection.textContent = 'Theo dõi checklist từ ' + fmtDateTime(checklistStart) + ' · giờ Việt Nam.';
    } else {
      connection.textContent = settings?.matchingEnabled === false
        ? 'Đang nhận câu trả lời. Cần xác định câu hỏi nhân viên, ngày và ca để tính hiệu suất từng người.'
        : 'Đang tính hiệu suất trực tiếp từ các phiếu checklist nộp trên trang (Đầu ca <=30p & Cuối ca).';
    }
    renderReport();
  }, () => { connection.textContent = 'Chưa đọc được trạng thái kết nối Google Form.'; });

  loadReport();

  return Object.assign(() => {
    closed = true;
    stopStaff();
    stopConnection();
  }, {
    getCurrentMonth: () => month.value,
    getSummaryRows: currentSummaryRows,
    refresh: loadReport,
  });
}
