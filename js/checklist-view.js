import { SHIFTS } from './constants.js';
import { $, h, fmtDateTime } from './utils.js';
import { EMPLOYEE_CODE } from './vendor/scheduling.js';
import { toast } from './toast.js';
import { checklistResponderUrl, checklistEmbedUrl } from './checklist-form-url.js';
import {
  CHECKLIST_RULES,
  OPEN_CHECKLIST_GRACE_MINUTES,
  cloneDefaultTemplates,
  normalizeTemplates,
  todayVietnam,
  guessCurrentShift,
  guessPreferredReportType,
  shiftStartMs,
  shiftOpenDeadlineMs,
  evaluateSubmissionTimeliness,
  assessWebAnswers,
  extractStructuredFields,
  buildAnswersList,
  isSafePhotoUrl,
} from './checklist-templates.js';
import { formatZaloMessage, dispatchZaloNotification } from './zalo-flow.js';

const STORAGE_PREFIX = 'meda.webChecklists.v2.';

function loadLocalSubmissions(date) {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + date);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalSubmission(date, entry) {
  try {
    const list = loadLocalSubmissions(date);
    list.unshift(entry);
    localStorage.setItem(STORAGE_PREFIX + date, JSON.stringify(list.slice(0, 40)));
  } catch { /* ignore storage issues */ }
}

const shiftTitle = code => SHIFTS.find(([c]) => c === code)?.[1] || code;

async function compressPhotoFile(file) {
  const readerUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
    reader.readAsDataURL(file);
  });
  if (readerUrl.length <= 75000 && isSafePhotoUrl(readerUrl)) return readerUrl;

  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Tệp không phải hình ảnh hợp lệ.'));
    el.src = readerUrl;
  });
  const maxDim = 920;
  const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
  const width = Math.max(1, Math.round(img.width * ratio));
  const height = Math.max(1, Math.round(img.height * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);
  let quality = 0.72;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  while (dataUrl.length > 90000 && quality > 0.35) {
    quality -= 0.12;
    dataUrl = canvas.toDataURL('image/jpeg', quality);
  }
  return dataUrl;
}

export function mountChecklistView(api, getContext = () => ({})) {
  const section = $('#checklist');
  const workspace = $('#checklist-workspace');
  const submittedSection = $('#checklist-submitted-list') || $('#checklist-submitted');
  if (!section || !workspace) return { syncIdentity() {}, stop() {} };

  let templates = cloneDefaultTemplates();
  let activeFilter = guessPreferredReportType();
  let itemSearch = '';
  let closed = false;
  let userTouchedIdentity = false;
  const drafts = new Map();

  const getDraft = id => {
    if (!drafts.has(id)) drafts.set(id, { values: {}, note: '' });
    return drafts.get(id);
  };

  const rulesBox = h('div', { class: 'rules-callout' },
    h('strong', {}, 'Quy định vận hành Mê Đá'),
    h('ul', {}, CHECKLIST_RULES.map(rule => h('li', {}, rule))),
  );

  const nameInput = h('input', {
    id: 'cl-emp-name',
    class: 'input',
    maxlength: 60,
    placeholder: 'Nhập họ và tên của bạn…',
    autocomplete: 'off',
    oninput: () => { userTouchedIdentity = true; },
  });
  const codeInput = h('input', {
    id: 'cl-emp-code',
    class: 'input',
    maxlength: 24,
    placeholder: 'VD: NV01 (nếu có)',
    autocomplete: 'off',
    autocapitalize: 'characters',
    oninput: () => { userTouchedIdentity = true; },
  });
  const dateInput = h('input', {
    id: 'cl-date',
    type: 'date',
    class: 'input',
    value: todayVietnam(),
    onchange: () => { updateOpenTimer(); renderHistory(); renderCards(); },
  });
  const shiftSelect = h('select', {
    id: 'cl-shift',
    class: 'input',
    onchange: () => { updateOpenTimer(); renderCards(); },
  }, SHIFTS.map(([code, label, time]) =>
    h('option', { value: code }, label + ' (' + time + ')')
  ));
  shiftSelect.value = guessCurrentShift();

  const openTimerBanner = h('div', { id: 'cl-open-timer', class: 'cl-timer-banner', role: 'status' });

  const searchItemsInput = h('input', {
    id: 'cl-item-search',
    type: 'search',
    class: 'input',
    placeholder: 'Tìm nhanh mục cần kiểm tra (VD: siro, seeding, xe, điều hòa)…',
    oninput: () => {
      itemSearch = searchItemsInput.value.trim().toLowerCase();
      renderCards();
    },
  });

  const metaBox = h('div', { class: 'checklist-meta-bar' },
    h('div', { class: 'form-row' },
      h('div', { class: 'form-group' }, h('label', { for: 'cl-emp-name' }, '1. Họ và tên nhân viên *'), nameInput),
      h('div', { class: 'form-group' }, h('label', { for: 'cl-emp-code' }, 'Mã nhân viên'), codeInput),
      h('div', { class: 'form-group' }, h('label', { for: 'cl-date' }, '2. Ngày làm việc *'), dateInput),
      h('div', { class: 'form-group' }, h('label', { for: 'cl-shift' }, '3. Ca làm việc *'), shiftSelect),
    ),
    openTimerBanner,
  );

  const filterBar = h('div', { class: 'checklist-tabs', id: 'checklist-tabs', role: 'tablist', 'aria-label': '4. Chọn loại báo cáo checklist' });
  const searchBar = h('div', { class: 'form-group', style: 'margin-bottom: 12px' }, searchItemsInput);
  const cardsBox = h('div', { class: 'checklist-cards', id: 'checklist-cards' });
  const historyBox = h('div', { class: 'checklist-history', id: 'checklist-history' });

  workspace.replaceChildren(rulesBox, metaBox, filterBar, searchBar, cardsBox);
  if (submittedSection) submittedSection.replaceChildren(historyBox);
  else workspace.append(historyBox);

  function updateOpenTimer() {
    const date = dateInput.value || todayVietnam();
    const shift = shiftSelect.value || guessCurrentShift();
    const startMs = shiftStartMs(date, shift);
    const dueMs = shiftOpenDeadlineMs(date, shift, OPEN_CHECKLIST_GRACE_MINUTES);
    if (!startMs || !dueMs) {
      openTimerBanner.textContent = '';
      return;
    }
    const now = Date.now();
    const todaySubs = loadLocalSubmissions(date);
    const doneOpen = todaySubs.find(s => s.reportType === 'dau_ca' && s.shift === shift);
    if (doneOpen) {
      openTimerBanner.className = 'cl-timer-banner timer-ok';
      openTimerBanner.textContent = '✓ Đã nộp Báo cáo ĐẦU CA (' + shiftTitle(shift) + ') lúc ' + fmtDateTime(doneOpen.submittedAt) + '.';
      return;
    }
    if (date !== todayVietnam(new Date(now))) {
      openTimerBanner.className = 'cl-timer-banner timer-info';
      openTimerBanner.textContent = 'Hạn nộp Báo cáo ĐẦU CA chuẩn: trong vòng 30 phút kể từ lúc vào ca (' + fmtDateTime(dueMs) + ').';
      return;
    }
    if (now < startMs) {
      const waitMin = Math.ceil((startMs - now) / 60000);
      openTimerBanner.className = 'cl-timer-banner timer-info';
      openTimerBanner.textContent = '⏳ Ca ' + shiftTitle(shift) + ' bắt đầu sau ' + waitMin + ' phút · Hạn nộp ĐẦU CA: trước ' + fmtDateTime(dueMs) + '.';
    } else if (now <= dueMs) {
      const leftMin = Math.max(0, Math.ceil((dueMs - now) / 60000));
      openTimerBanner.className = 'cl-timer-banner timer-ok';
      openTimerBanner.textContent = '🟢 Trong thời gian ĐẦU CA · Còn ' + leftMin + ' phút để nộp đúng hạn (trước ' + fmtDateTime(dueMs) + ').';
    } else {
      const lateMin = Math.max(1, Math.ceil((now - dueMs) / 60000));
      openTimerBanner.className = 'cl-timer-banner timer-late';
      openTimerBanner.textContent = '🚨 Đã quá 30 phút vào ca (+' + lateMin + ' phút) · Nếu nộp ĐẦU CA bây giờ sẽ tự báo muộn qua Zalo & trừ điểm hiệu suất.';
    }
  }

  function syncIdentityFromRegistration() {
    if (userTouchedIdentity) return;
    const ctx = getContext();
    if (ctx.employeeName !== undefined && nameInput.value !== ctx.employeeName) {
      nameInput.value = ctx.employeeName;
    }
    if (ctx.employeeCode !== undefined && codeInput.value !== ctx.employeeCode) {
      codeInput.value = ctx.employeeCode;
    }
  }

  function isItemFilled(item, entry = {}) {
    if (item.type === 'status') return Boolean(entry.status);
    if (item.type === 'photo') return isSafePhotoUrl(entry.dataUrl) || Boolean(String(entry.note || '').trim());
    if (item.type === 'number') return entry.value !== undefined && String(entry.value).trim() !== '';
    if (item.type === 'multi') return Boolean(entry.selected?.length || String(entry.otherText || '').trim());
    return Boolean(String(entry.value || '').trim());
  }

  function countFilled(tpl) {
    const draft = getDraft(tpl.id);
    return tpl.items.filter(item => isItemFilled(item, draft.values[item.id])).length;
  }

  function renderFilterBar() {
    const enabled = templates.filter(tpl => tpl.enabled);
    const todaySubs = loadLocalSubmissions(dateInput.value || todayVietnam());
    if (activeFilter !== 'all' && !enabled.some(t => t.id === activeFilter)) {
      activeFilter = enabled[0]?.id || 'all';
    }

    filterBar.replaceChildren(
      ...enabled.map(tpl => {
        const doneCount = countFilled(tpl);
        const submittedToday = todaySubs.some(s => s.templateId === tpl.id);
        const icon = tpl.reportType === 'dau_ca' ? '☀️ ' : tpl.reportType === 'cuoi_ca' ? '🌙 ' : '📋 ';
        const badge = submittedToday ? ' ✓' : ' (' + doneCount + '/' + tpl.items.length + ')';
        return h('button', {
          type: 'button',
          class: 'nav-tab flow-choice-pill' + (activeFilter === tpl.id ? ' active' : ''),
          onclick: () => { activeFilter = tpl.id; renderFilterBar(); renderCards(); },
        }, icon + tpl.title + badge);
      }),
      h('button', {
        type: 'button',
        class: 'nav-tab' + (activeFilter === 'all' ? ' active' : ''),
        onclick: () => { activeFilter = 'all'; renderFilterBar(); renderCards(); },
      }, 'Hiện tất cả (' + enabled.length + ')'),
    );
  }

  async function submitChecklist(tpl, cardRefs) {
    syncIdentityFromRegistration();
    const empName = nameInput.value.trim();
    const empCode = codeInput.value.trim().toUpperCase();
    const date = dateInput.value || todayVietnam();
    const shift = shiftSelect.value || guessCurrentShift();
    if (!empName) {
      nameInput.focus();
      return toast('Hãy nhập Họ và tên nhân viên trước khi nộp.', true);
    }
    if (empCode && !EMPLOYEE_CODE.test(empCode)) {
      codeInput.focus();
      return toast('Mã nhân viên không hợp lệ (chỉ dùng chữ không dấu, số, _ hoặc -).', true);
    }

    const draft = getDraft(tpl.id);
    const seedingEntry = draft.values.cc_seed_count;
    const seedingZero = seedingEntry !== undefined && String(seedingEntry.value).trim() === '0';

    const missingItems = [];
    for (const item of tpl.items) {
      if (!item.required) continue;
      if (item.fieldKey === 'seedingChannels' && seedingZero) {
        if (!isItemFilled(item, draft.values[item.id])) {
          draft.values[item.id] = { selected: ['Không có'] };
        }
        continue;
      }
      if (item.fieldKey === 'seedingLinks' && seedingZero && !isItemFilled(item, draft.values[item.id])) {
        draft.values[item.id] = { value: 'Không có' };
        continue;
      }
      if (!isItemFilled(item, draft.values[item.id])) {
        missingItems.push(item.label);
      }
    }
    if (missingItems.length) {
      return toast('Thiếu mục bắt buộc: ' + missingItems[0], true, 4500);
    }

    const ctx = getContext();
    if (!ctx.uid) {
      return toast('Đang kết nối phiên làm việc. Vui lòng thử lại sau giây lát.', true);
    }

    cardRefs.submitBtn.disabled = true;
    cardRefs.statusLine.textContent = 'Đang lưu checklist, đồng bộ Google Sheet & gửi Zalo…';
    cardRefs.statusLine.className = 'text-sm text-secondary';

    const now = Date.now();
    const reportType = tpl.reportType || (tpl.id === 'dau_ca' ? 'dau_ca' : tpl.id === 'cuoi_ca' ? 'cuoi_ca' : 'custom');
    const { dueAtMs, status, lateMinutes } = evaluateSubmissionTimeliness({
      reportType,
      date,
      shift,
      submittedAt: now,
    });
    const assessment = assessWebAnswers(tpl.items, draft.values);
    const { structured, photos, seedingCount, lowStockAlert } = extractStructuredFields(tpl, draft.values);
    const answers = buildAnswersList(tpl, draft.values, draft.note);

    const record = {
      source: 'web',
      owner: ctx.uid,
      templateId: tpl.id,
      templateTitle: tpl.title,
      reportType,
      employee: empName.slice(0, 60),
      matchedCode: empCode || null,
      date,
      shift,
      submittedAt: now,
      receivedAt: now,
      dueAtMs,
      lateMinutes,
      status,
      assessment,
      seedingCount,
      lowStockAlert,
      photos,
      structured,
      answers,
    };

    try {
      const submissionId = await api.submitWebChecklist(record);
      let zaloQueued = false;
      if (tpl.notifyZalo !== false) {
        const text = formatZaloMessage('checklist', record, ctx.zaloPublic);
        const dispatchRes = await dispatchZaloNotification(api, {
          eventType: 'checklist',
          target: 'admin',
          title: (reportType === 'dau_ca' && status === 'late' ? '🚨 Muộn >30p · ' : '') + tpl.title + ' · ' + record.employee,
          text,
          dedupId: 'cl_' + submissionId,
          owner: ctx.uid,
          publicConfig: ctx.zaloPublic,
        }).catch(() => ({ skipped: true }));
        zaloQueued = Boolean(dispatchRes?.queued);
      }

      saveLocalSubmission(date, {
        id: submissionId,
        templateId: tpl.id,
        templateTitle: tpl.title,
        reportType,
        employee: record.employee,
        shift,
        submittedAt: now,
        lateMinutes,
        status,
        assessment,
        seedingCount,
        lowStockAlert,
        zaloQueued,
      });

      drafts.delete(tpl.id);
      updateOpenTimer();
      renderFilterBar();
      renderCards();
      renderHistory();
      toast(
        reportType === 'dau_ca' && status === 'late'
          ? 'Đã nộp ĐẦU CA (muộn +' + lateMinutes + 'p) & đã báo Zalo!'
          : 'Đã nộp ' + tpl.title + (zaloQueued ? ' & gửi luồng Zalo ✓' : ' ✓'),
        reportType === 'dau_ca' && status === 'late',
      );
    } catch (error) {
      cardRefs.statusLine.textContent = 'Chưa nộp được: ' + (error?.message || error?.code || 'lỗi kết nối');
      cardRefs.statusLine.className = 'field-error text-sm';
      toast('Chưa nộp được checklist. Vui lòng thử lại.', true);
    } finally {
      if (cardRefs.submitBtn.isConnected) cardRefs.submitBtn.disabled = false;
    }
  }

  function renderItemRow(tpl, item, draft, updateProgress) {
    const entry = draft.values[item.id] || {};
    const labelEl = h('div', { class: 'checklist-item-label' },
      h('span', {}, item.label),
      item.required && h('span', { class: 'req-mark' }, '*'),
    );
    const helperEl = item.helper && h('p', { class: 'text-sm text-muted checklist-helper' }, item.helper);

    if (item.type === 'photo') {
      const previewWrap = h('div', { class: 'photo-preview-wrap' });
      const noteInput = h('input', {
        type: 'text',
        class: 'input checklist-note-input',
        maxlength: 200,
        placeholder: 'Hoặc ghi chú minh chứng (VD: Đã chụp & gửi nhóm Zalo lúc ...)',
        oninput: () => {
          draft.values[item.id] = { ...draft.values[item.id], note: noteInput.value };
          updateProgress();
        },
      });
      noteInput.value = entry.note || '';

      const renderPreview = () => {
        const cur = draft.values[item.id]?.dataUrl;
        if (!isSafePhotoUrl(cur)) {
          previewWrap.replaceChildren();
          return;
        }
        previewWrap.replaceChildren(
          h('img', { src: cur, alt: item.label, class: 'photo-preview-img' }),
          h('button', {
            type: 'button',
            class: 'btn btn-outline btn-sm btn-danger-outline',
            onclick: () => {
              draft.values[item.id] = { ...draft.values[item.id], dataUrl: '' };
              renderPreview();
              updateProgress();
            },
          }, 'Xóa ảnh'),
        );
      };
      renderPreview();

      const fileInput = h('input', {
        type: 'file',
        accept: 'image/*',
        capture: 'environment',
        class: 'sr-only-input',
        onchange: async () => {
          const file = fileInput.files?.[0];
          if (!file) return;
          try {
            const compressed = await compressPhotoFile(file);
            draft.values[item.id] = { ...draft.values[item.id], dataUrl: compressed };
            renderPreview();
            updateProgress();
          } catch (error) {
            toast(error?.message || 'Không xử lý được ảnh.', true);
          }
        },
      });

      const pickBtn = h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm',
        onclick: () => fileInput.click(),
      }, '📷 Chụp / Chọn ảnh thực tế');

      return h('div', { class: 'checklist-item checklist-item-photo' },
        labelEl,
        helperEl,
        h('div', { class: 'form-actions', style: 'margin-top: 8px;' }, fileInput, pickBtn),
        previewWrap,
        noteInput,
      );
    }

    if (item.type === 'number') {
      const numInput = h('input', {
        type: 'number',
        min: 0,
        step: 1,
        class: 'input',
        style: 'max-width: 180px;',
        placeholder: item.placeholder || '0',
        oninput: () => {
          draft.values[item.id] = { ...draft.values[item.id], value: numInput.value };
          updateProgress();
        },
      });
      numInput.value = entry.value ?? '';
      return h('div', { class: 'checklist-item checklist-item-text' },
        labelEl,
        helperEl,
        h('div', { class: 'form-actions', style: 'margin-top: 8px; align-items: center;' },
          numInput,
          item.fieldKey === 'seedingCount' && h('button', {
            type: 'button',
            class: 'btn btn-outline btn-sm',
            onclick: () => {
              numInput.value = '0';
              draft.values[item.id] = { value: '0' };
              draft.values.cc_seed_channels = { selected: ['Không có'] };
              draft.values.cc_seed_links = { value: 'Không có' };
              renderCards();
              updateProgress();
            },
          }, 'Điền nhanh: 0 bài Seeding'),
        ),
      );
    }

    if (item.type === 'multi') {
      const selectedSet = new Set(Array.isArray(entry.selected) ? entry.selected : []);
      const otherInput = item.allowOther && h('input', {
        type: 'text',
        class: 'input checklist-note-input',
        maxlength: 120,
        placeholder: 'Mục khác (tùy chọn)…',
        oninput: () => {
          draft.values[item.id] = { ...draft.values[item.id], otherText: otherInput.value };
          updateProgress();
        },
      });
      if (otherInput) otherInput.value = entry.otherText || '';

      return h('div', { class: 'checklist-item' },
        labelEl,
        helperEl,
        h('div', { class: 'multi-options-grid' }, (item.options || []).map(opt => {
          const cb = h('input', {
            type: 'checkbox',
            checked: selectedSet.has(opt),
            onchange: () => {
              if (cb.checked) selectedSet.add(opt);
              else selectedSet.delete(opt);
              draft.values[item.id] = { ...draft.values[item.id], selected: [...selectedSet] };
              updateProgress();
            },
          });
          return h('label', { class: 'checkbox-line' }, cb, h('span', {}, opt));
        })),
        otherInput,
      );
    }

    if (item.type === 'text') {
      const rows = (item.placeholder || '').includes('\n') ? 5 : 2;
      const input = h('textarea', {
        class: 'input checklist-text-input',
        rows,
        maxlength: 1200,
        placeholder: item.placeholder || 'Nhập thông tin…',
        oninput: () => {
          draft.values[item.id] = { ...draft.values[item.id], value: input.value };
          updateProgress();
        },
      });
      input.value = entry.value || '';
      return h('div', { class: 'checklist-item checklist-item-text' },
        labelEl,
        helperEl,
        input,
      );
    }

    const noteInput = h('input', {
      type: 'text',
      class: 'input checklist-note-input',
      maxlength: 200,
      placeholder: 'Ghi rõ lý do / vấn đề nếu chưa hoàn thành…',
      hidden: entry.status !== 'Chưa hoàn thành',
      oninput: () => {
        draft.values[item.id] = { ...draft.values[item.id], note: noteInput.value };
      },
    });
    noteInput.value = entry.note || '';

    const choices = [
      ['Đạt', '✓ Đạt', 'ok'],
      ['Chưa hoàn thành', '✕ Chưa xong', 'fail'],
      ['Không áp dụng', '— K/A', 'na'],
    ];
    const buttons = choices.map(([val, text, tone]) => {
      const btn = h('button', {
        type: 'button',
        class: 'cl-choice cl-choice-' + tone,
        'aria-pressed': String(entry.status === val),
        onclick: () => {
          const nextStatus = draft.values[item.id]?.status === val ? '' : val;
          draft.values[item.id] = { ...draft.values[item.id], status: nextStatus };
          buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.val === nextStatus)));
          noteInput.hidden = nextStatus !== 'Chưa hoàn thành';
          updateProgress();
        },
      }, text);
      btn.dataset.val = val;
      return btn;
    });

    return h('div', { class: 'checklist-item' },
      h('div', { class: 'checklist-item-top' },
        labelEl,
        h('div', { class: 'cl-choice-group' }, buttons),
      ),
      helperEl,
      noteInput,
    );
  }

  function buildChecklistCard(tpl) {
    const draft = getDraft(tpl.id);
    const todaySubs = loadLocalSubmissions(dateInput.value || todayVietnam()).filter(s => s.templateId === tpl.id);
    const progressEl = h('span', { class: 'summary-tag' }, countFilled(tpl) + '/' + tpl.items.length + ' mục');
    const statusLine = h('p', { class: 'text-sm text-muted', role: 'status' });
    const submitBtn = h('button', { type: 'button', class: 'btn btn-primary' }, 'Nộp checklist & gửi Zalo');
    const cardRefs = { submitBtn, statusLine };
    submitBtn.onclick = () => submitChecklist(tpl, cardRefs);

    const updateProgress = () => {
      progressEl.textContent = countFilled(tpl) + '/' + tpl.items.length + ' mục';
      renderFilterBar();
    };

    const itemsBox = h('div', { class: 'checklist-items' });
    const refreshItems = () => {
      const filteredItems = itemSearch
        ? tpl.items.filter(it =>
          it.label.toLowerCase().includes(itemSearch) ||
          (it.helper || '').toLowerCase().includes(itemSearch) ||
          (it.group || '').toLowerCase().includes(itemSearch))
        : tpl.items;

      if (!filteredItems.length) {
        itemsBox.replaceChildren(h('p', { class: 'text-secondary text-sm' }, 'Không có mục nào khớp từ khóa tìm kiếm.'));
        return;
      }

      const nodes = [];
      let lastGroup = '';
      for (const item of filteredItems) {
        if (item.group && item.group !== lastGroup) {
          lastGroup = item.group;
          nodes.push(h('h4', { class: 'checklist-group-title' }, item.group));
        }
        nodes.push(renderItemRow(tpl, item, draft, updateProgress));
      }
      itemsBox.replaceChildren(...nodes);
    };
    refreshItems();

    const hasStatusItems = tpl.items.some(item => item.type === 'status');
    const markAllOkBtn = hasStatusItems && h('button', {
      type: 'button',
      class: 'btn btn-outline btn-sm',
      onclick: () => {
        for (const item of tpl.items) {
          if (item.type === 'status') {
            draft.values[item.id] = { ...draft.values[item.id], status: 'Đạt' };
          }
        }
        refreshItems();
        updateProgress();
      },
    }, '✓ Chọn tất cả đầu việc Đạt');

    const generalNote = h('input', {
      type: 'text',
      class: 'input',
      maxlength: 300,
      placeholder: 'Ghi chú chung thêm (tùy chọn)…',
      oninput: () => { draft.note = generalNote.value; },
    });
    generalNote.value = draft.note || '';

    return h('details', { class: 'checklist-card', open: true },
      h('summary', { class: 'checklist-card-summary' },
        h('div', { class: 'checklist-card-title' },
          h('strong', {}, tpl.title),
          h('div', { class: 'checklist-badges' },
            tpl.reportType === 'dau_ca' && h('span', { class: 'summary-tag' }, 'Hạn: <=30p vào ca'),
            progressEl,
            todaySubs.length > 0 && h('span', { class: 'status-indicator status-locked' }, '✓ Đã nộp (' + todaySubs.length + ')'),
            tpl.notifyZalo !== false && h('span', { class: 'summary-tag zalo-tag' }, 'Zalo'),
          ),
        ),
      ),
      h('div', { class: 'checklist-card-body' },
        tpl.description && h('p', { class: 'text-secondary text-sm' }, tpl.description),
        markAllOkBtn && h('div', { class: 'checklist-quick-row' }, markAllOkBtn),
        itemsBox,
        h('div', { class: 'form-group', style: 'margin-top: 12px' },
          h('label', {}, 'Ghi chú chung cuối phiếu'),
          generalNote,
        ),
        h('div', { class: 'form-actions' }, submitBtn),
        statusLine,
      ),
    );
  }

  function renderCards() {
    const enabled = templates.filter(tpl => tpl.enabled);
    if (!enabled.length) {
      cardsBox.replaceChildren(h('div', { class: 'empty-state' },
        h('div', { class: 'empty-icon' }, '📋'),
        h('p', {}, 'Quản lý chưa bật bộ checklist nào.'),
      ));
      return;
    }
    const visible = activeFilter === 'all' ? enabled : enabled.filter(tpl => tpl.id === activeFilter);
    cardsBox.replaceChildren(...visible.map(buildChecklistCard));
  }

  function renderHistory() {
    const date = dateInput.value || todayVietnam();
    const subs = loadLocalSubmissions(date);
    if (!subs.length) {
      historyBox.replaceChildren(h('p', { class: 'text-secondary' }, 'Chưa có checklist nào được nộp trên máy này ngày ' + date + '.'));
      return;
    }
    historyBox.replaceChildren(
      h('h3', {}, 'Checklist đã nộp trên máy này (' + date + ')'),
      h('div', { class: 'checklist-history-list' }, subs.map(s => {
        const ok = s.assessment?.completed ?? 0;
        const fail = s.assessment?.incomplete ?? 0;
        const score = ok + fail > 0 ? ' · ' + ok + '/' + (ok + fail) + ' đạt' : '';
        const lateTag = s.reportType === 'dau_ca' && s.status === 'late'
          ? ' · 🚨 Muộn +' + (s.lateMinutes || 1) + 'p'
          : '';
        const seedTag = Number(s.seedingCount) > 0 ? ' · Seeding: ' + s.seedingCount : '';
        return h('div', { class: 'checklist-history-item' },
          h('strong', {}, s.templateTitle),
          h('span', { class: 'text-sm text-secondary' },
            s.employee + ' · ' + shiftTitle(s.shift) + ' · ' + fmtDateTime(s.submittedAt) + score + lateTag + seedTag +
            (s.zaloQueued ? ' · Đã gửi luồng Zalo' : '')),
        );
      })),
    );
  }

  async function setupOptionalGoogleFormFallback() {
    const fallback = $('#checklist-fallback');
    const external = $('#checklist-external');
    const frame = $('#checklist-frame');
    if (!fallback || !external || !frame) return;
    try {
      const formUrl = checklistResponderUrl((await api.checklistForm())?.url);
      if (!formUrl) {
        fallback.hidden = true;
        return;
      }
      external.href = formUrl;
      fallback.hidden = false;
      fallback.ontoggle = () => {
        if (fallback.open && !frame.src) {
          frame.src = checklistEmbedUrl(formUrl);
          frame.hidden = false;
        }
      };
    } catch {
      fallback.hidden = true;
    }
  }

  syncIdentityFromRegistration();
  updateOpenTimer();
  renderFilterBar();
  renderCards();
  renderHistory();
  setupOptionalGoogleFormFallback();

  const timerInterval = setInterval(updateOpenTimer, 30000);

  const stopTemplates = api.watchChecklistTemplates(raw => {
    if (closed) return;
    templates = normalizeTemplates(raw);
    renderFilterBar();
    renderCards();
  }, () => {});

  return {
    syncIdentity: syncIdentityFromRegistration,
    selectReportType(type) {
      if (type) {
        activeFilter = type;
        renderFilterBar();
        renderCards();
      }
    },
    stop() {
      closed = true;
      clearInterval(timerInterval);
      stopTemplates();
    },
  };
}
