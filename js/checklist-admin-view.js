import { SHIFTS, DAY_NAMES } from './constants.js';
import { $, h, fmtDateTime, dayDate, ymd } from './utils.js';
import { isPublished } from './scheduler.js';
import { toast } from './toast.js';
import {
  OPEN_CHECKLIST_GRACE_MINUTES,
  cloneDefaultTemplates,
  normalizeTemplates,
  todayVietnam,
  shiftStartMs,
  shiftOpenDeadlineMs,
  isSafePhotoUrl,
  isLowStockWarning,
} from './checklist-templates.js';
import {
  DAU_CA_HEADERS,
  CUOI_CA_HEADERS,
  PERFORMANCE_HEADERS,
  submissionToDauCaRow,
  submissionToCuoiCaRow,
  performanceToSheetRow,
  parseSheetId,
  sheetUrlFromId,
  downloadCsv,
  syncToGoogleSheetWebhook,
} from './sheets-export.js';
import { formatZaloMessage, dispatchZaloNotification } from './zalo-flow.js';

const STATUS_BADGE = {
  'on-time': { label: 'Đúng hạn', cls: 'status-locked' },
  late: { label: 'Nộp muộn', cls: 'status-failed' },
  submitted: { label: 'Đã nộp', cls: 'status-open' },
  unmatched: { label: 'Chưa ghép ca', cls: 'status-muted' },
};

const shiftTitle = code => SHIFTS.find(([c]) => c === code)?.[1] || code;
const nameKey = name => String(name || '').trim().normalize('NFC').replace(/\p{Diacritic}/gu, '')
  .replace(/[đĐ]/g, 'd').replace(/\s+/g, ' ').toLowerCase();

function safeHttpUrl(text) {
  try {
    const u = new URL(text.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function renderAnswerBody(ans) {
  if (ans.rows?.length) {
    return ans.rows.map(r => r.label + ': ' + (r.value || 'Bỏ trống')).join('\n');
  }
  const text = String(ans.value || '').trim();
  if (!text) return 'Bỏ trống';
  const lines = text.split('\n');
  if (lines.some(line => safeHttpUrl(line))) {
    return h('div', { class: 'link-list' }, lines.map(line => {
      const href = safeHttpUrl(line);
      return href
        ? h('div', {}, h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, href))
        : h('div', {}, line);
    }));
  }
  return text;
}

export function mountChecklistAdmin(api, getContext = () => ({})) {
  const container = $('#admin-checklists');
  if (!container) return { getRecentSubmissions: () => [], getTemplates: () => [], stop() {} };

  let templates = cloneDefaultTemplates();
  let submissions = [];
  let sheetsConfig = { sheetId: '', lastSyncedAt: null, lastSyncedCount: 0 };
  let activeSubTab = 'submissions';
  let editingId = null;
  let filterTemplate = 'all';
  let filterDate = '';
  let filterQuery = '';
  let filterOnlyIncomplete = false;
  let filterOnlyLate30 = false;
  let filterOnlyLowStock = false;
  let closed = false;
  const autoNotifiedKeys = new Set();

  const alertBannerBox = h('div', { class: 'admin-alerts-stack' });
  const subTabs = h('div', { class: 'sub-tabs' });
  const subBody = h('div', { class: 'checklist-admin-body' });

  function computeLateOpenEntries() {
    const ctx = getContext();
    const config = ctx.config;
    const schedule = ctx.schedule;
    if (!config || !isPublished(schedule, config)) return [];
    const today = todayVietnam();
    let dayIdx = -1;
    for (let i = 0; i < DAY_NAMES.length; i++) {
      if (ymd(dayDate(config.week, i)) === today) {
        dayIdx = i;
        break;
      }
    }
    if (dayIdx < 0) return [];
    const now = Date.now();
    const lateList = [];
    for (const [shiftCode] of SHIFTS) {
      const startMs = shiftStartMs(today, shiftCode);
      const dueMs = shiftOpenDeadlineMs(today, shiftCode, OPEN_CHECKLIST_GRACE_MINUTES);
      if (!startMs || !dueMs || now <= dueMs) continue;
      const assigned = Array.isArray(schedule.cells?.[dayIdx + shiftCode])
        ? schedule.cells[dayIdx + shiftCode] : [];
      for (const empName of assigned) {
        const key = nameKey(empName);
        const submitted = submissions.some(sub =>
          sub.date === today &&
          sub.shift === shiftCode &&
          (sub.reportType === 'dau_ca' || !sub.reportType) &&
          nameKey(sub.employee) === key
        );
        if (!submitted) {
          lateList.push({
            name: String(empName),
            shift: shiftCode,
            date: today,
            lateMinutes: Math.max(1, Math.ceil((now - dueMs) / 60000)),
          });
        }
      }
    }
    return lateList;
  }

  function renderTopAlerts(autoDispatch = false) {
    const lateOpen = computeLateOpenEntries();
    const today = todayVietnam();
    const lowStockToday = submissions.filter(s => s.date === today && isLowStockWarning(s.lowStockAlert));

    const cards = [];
    if (lateOpen.length) {
      const sendAlertBtn = h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm btn-danger-outline',
        onclick: async () => {
          const ctx = getContext();
          const text = formatZaloMessage('late-30m', { date: today, items: lateOpen }, ctx.zaloPublic);
          sendAlertBtn.disabled = true;
          try {
            const res = await dispatchZaloNotification(api, {
              eventType: 'late-30m',
              target: 'admin',
              title: 'Cảnh báo muộn >30p đầu ca (' + lateOpen.length + ')',
              text,
              isAdmin: true,
              manual: true,
              publicConfig: ctx.zaloPublic,
              opsConfig: ctx.zaloOps,
            });
            toast(res.delivered ? 'Đã gửi cảnh báo muộn >30p qua Zalo ✓' : 'Đã đưa cảnh báo muộn >30p vào hàng đợi Zalo ✓');
          } catch (error) {
            toast('Không gửi được cảnh báo Zalo: ' + (error?.message || 'lỗi'), true);
          } finally {
            sendAlertBtn.disabled = false;
          }
        },
      }, '🚨 Gửi cảnh báo Zalo ngay');

      cards.push(h('div', { class: 'alert-card alert-card-danger' },
        h('div', { class: 'zalo-queue-head' },
          h('strong', {}, '🚨 Cảnh báo nhân viên muộn ĐẦU CA quá 30 phút hôm nay (' + lateOpen.length + ')'),
          sendAlertBtn,
        ),
        h('ul', { class: 'alert-list' }, lateOpen.map(item =>
          h('li', {}, item.name + ' · Ca ' + shiftTitle(item.shift) + ' · Đã quá hạn 30p (+' + item.lateMinutes + ' phút)')
        )),
      ));

      if (autoDispatch) {
        const ctx = getContext();
        const unseen = lateOpen.filter(item => {
          const k = [item.date, item.shift, nameKey(item.name)].join('|');
          if (autoNotifiedKeys.has(k)) return false;
          autoNotifiedKeys.add(k);
          return true;
        });
        if (unseen.length && ctx.zaloPublic?.events?.checklistMissing !== false) {
          const dedupId = 'late30_' + today + '_' + unseen.map(u => u.shift + '_' + nameKey(u.name).replace(/\s+/g, '')).join('_').slice(0, 64);
          const text = formatZaloMessage('late-30m', { date: today, items: unseen }, ctx.zaloPublic);
          dispatchZaloNotification(api, {
            eventType: 'late-30m',
            target: 'admin',
            title: 'Cảnh báo muộn >30p đầu ca (' + unseen.length + ')',
            text,
            dedupId,
            isAdmin: true,
            publicConfig: ctx.zaloPublic,
            opsConfig: ctx.zaloOps,
          }).catch(() => {});
        }
      }
    }

    if (lowStockToday.length) {
      cards.push(h('div', { class: 'alert-card alert-card-warn' },
        h('strong', {}, '⚠️ Nguyên liệu SẮP HẾT / ĐÃ HẾT được báo hôm nay (' + lowStockToday.length + ')'),
        h('ul', { class: 'alert-list' }, lowStockToday.map(item =>
          h('li', {}, item.employee + ' (Ca ' + shiftTitle(item.shift) + '): ' + item.lowStockAlert)
        )),
      ));
    }

    alertBannerBox.replaceChildren(...cards);

    // Also mirror the 30p alert banner to the Schedule tab if present
    const scheduleBanner = $('#late-30m-banner');
    if (scheduleBanner) {
      if (lateOpen.length) {
        scheduleBanner.replaceChildren(h('div', { class: 'alert-card alert-card-danger' },
          h('strong', {}, '🚨 Có ' + lateOpen.length + ' ca chưa nộp checklist ĐẦU CA quá 30p: '),
          h('span', {}, lateOpen.map(i => i.name + ' (Ca ' + shiftTitle(i.shift) + ' +' + i.lateMinutes + 'p)').join(', ')),
        ));
      } else {
        scheduleBanner.replaceChildren();
      }
    }
  }

  function setSubTab(tab) {
    activeSubTab = tab;
    renderSubTabs();
    renderBody();
  }

  function renderSubTabs() {
    subTabs.replaceChildren(
      h('button', {
        type: 'button',
        class: 'nav-tab' + (activeSubTab === 'submissions' ? ' active' : ''),
        onclick: () => setSubTab('submissions'),
      }, '📋 Phiếu đã nộp (' + submissions.length + ')'),
      h('button', {
        type: 'button',
        class: 'nav-tab' + (activeSubTab === 'sheets' ? ' active' : ''),
        onclick: () => setSubTab('sheets'),
      }, '📊 Google Sheet & Xuất file'),
      h('button', {
        type: 'button',
        class: 'nav-tab' + (activeSubTab === 'templates' ? ' active' : ''),
        onclick: () => setSubTab('templates'),
      }, '⚙️ Bộ mẫu Checklist (' + templates.length + ')'),
    );
  }

  async function saveTemplatesToCloud(nextList, message) {
    const normalized = normalizeTemplates(nextList);
    await api.saveChecklistTemplates(normalized);
    templates = normalized;
    toast(message || 'Đã lưu danh sách checklist ✓');
  }

  function renderSubmissionsTab() {
    const searchInput = h('input', {
      type: 'search',
      class: 'input',
      value: filterQuery,
      placeholder: 'Tìm theo tên nhân viên, mã, nguyên liệu, seeding…',
      oninput: () => { filterQuery = searchInput.value.trim().toLowerCase(); renderListOnly(); },
    });
    const dateFilterInput = h('input', {
      type: 'date',
      class: 'input',
      value: filterDate,
      onchange: () => { filterDate = dateFilterInput.value; renderBody(); },
    });
    const templateFilterSelect = h('select', {
      class: 'input',
      onchange: () => { filterTemplate = templateFilterSelect.value; renderBody(); },
    },
    h('option', { value: 'all' }, 'Tất cả loại báo cáo'),
    h('option', { value: 'dau_ca' }, '☀️ Báo cáo Đầu ca'),
    h('option', { value: 'cuoi_ca' }, '🌙 Báo cáo Cuối ca & Kiểm kê'),
    ...templates.filter(t => !['dau_ca', 'cuoi_ca'].includes(t.id)).map(tpl =>
      h('option', { value: tpl.id }, tpl.title)));
    templateFilterSelect.value = filterTemplate;

    const incompleteCheck = h('input', {
      type: 'checkbox',
      checked: filterOnlyIncomplete,
      onchange: () => { filterOnlyIncomplete = incompleteCheck.checked; renderListOnly(); },
    });
    const late30Check = h('input', {
      type: 'checkbox',
      checked: filterOnlyLate30,
      onchange: () => { filterOnlyLate30 = late30Check.checked; renderListOnly(); },
    });
    const lowStockCheck = h('input', {
      type: 'checkbox',
      checked: filterOnlyLowStock,
      onchange: () => { filterOnlyLowStock = lowStockCheck.checked; renderListOnly(); },
    });

    const sendSummaryBtn = h('button', {
      type: 'button',
      class: 'btn btn-accent btn-sm',
      onclick: async () => {
        const targetDate = filterDate || todayVietnam();
        const daySubs = submissions.filter(s => s.date === targetDate);
        const ctx = getContext();
        const text = formatZaloMessage('checklist-summary', { date: targetDate, submissions: daySubs }, ctx.zaloPublic);
        sendSummaryBtn.disabled = true;
        try {
          const res = await dispatchZaloNotification(api, {
            eventType: 'checklist-summary',
            target: 'admin',
            title: 'Tổng hợp checklist ngày ' + targetDate,
            text,
            isAdmin: true,
            manual: true,
            publicConfig: ctx.zaloPublic,
            opsConfig: ctx.zaloOps,
          });
          toast(res.delivered ? 'Đã gửi tổng hợp checklist qua Webhook Zalo ✓' : 'Đã đưa tổng hợp checklist vào hàng đợi Zalo ✓');
        } catch (error) {
          toast('Chưa gửi được tổng hợp Zalo: ' + (error?.message || 'lỗi'), true);
        } finally {
          sendSummaryBtn.disabled = false;
        }
      },
    }, '📨 Gửi tổng hợp ngày qua Zalo');

    const listHost = h('div', { class: 'checklist-admin-list' });

    function renderListOnly() {
      const visible = submissions.filter(item => {
        if (filterDate && item.date !== filterDate) return false;
        if (filterTemplate !== 'all' && item.templateId !== filterTemplate && item.reportType !== filterTemplate) return false;
        if (filterOnlyIncomplete && !(item.assessment?.incomplete > 0)) return false;
        if (filterOnlyLate30 && !(item.reportType === 'dau_ca' && item.status === 'late')) return false;
        if (filterOnlyLowStock && !isLowStockWarning(item.lowStockAlert)) return false;
        if (filterQuery) {
          const haystack = [
            item.employee, item.matchedCode, item.templateTitle, item.lowStockAlert,
            ...(item.answers || []).map(a => a.label + ' ' + a.value),
          ].join(' ').toLowerCase();
          if (!haystack.includes(filterQuery)) return false;
        }
        return true;
      });

      if (!visible.length) {
        listHost.replaceChildren(h('p', { class: 'text-secondary' }, 'Chưa có phiếu checklist phù hợp với bộ lọc.'));
        return;
      }

      listHost.replaceChildren(...visible.map(item => {
        const isLate30 = item.reportType === 'dau_ca' && item.status === 'late';
        const st = isLate30
          ? { label: '🚨 Muộn >30p (+' + (item.lateMinutes || 1) + 'p)', cls: 'status-failed' }
          : (STATUS_BADGE[item.status] || STATUS_BADGE.submitted);
        const ok = item.assessment?.completed ?? 0;
        const fail = item.assessment?.incomplete ?? 0;
        const who = item.matchedCode && item.matchedCode !== item.employee
          ? item.employee + ' (' + item.matchedCode + ')'
          : (item.employee || item.matchedCode || 'Chưa rõ nhân viên');
        const hasLowStock = isLowStockWarning(item.lowStockAlert);
        const photos = Array.isArray(item.photos) ? item.photos.filter(p => isSafePhotoUrl(p?.dataUrl)) : [];

        return h('details', { class: 'checklist-response' },
          h('summary', {},
            h('span', {}, (item.templateTitle || 'Google Form Checklist') + ' · ' + who + ' · ' + (item.date || '') + ' (' + shiftTitle(item.shift) + ') '),
            h('span', { class: 'status-indicator ' + st.cls }, st.label),
            fail > 0 && h('span', { class: 'status-indicator status-failed' }, fail + ' chưa đạt'),
            hasLowStock && h('span', { class: 'status-indicator status-warning' }, '⚠️ Sắp hết hàng'),
            Number(item.seedingCount) > 0 && h('span', { class: 'summary-tag' }, 'Seeding: ' + item.seedingCount),
          ),
          h('p', { class: 'text-sm text-muted' },
            'Nộp lúc ' + fmtDateTime(item.submittedAt) +
            (item.dueAtMs ? ' · Hạn: ' + fmtDateTime(item.dueAtMs) : '') +
            (ok + fail > 0 ? ' · Kết quả: ' + ok + '/' + (ok + fail) + ' đạt' : '') +
            (item.source === 'web' ? ' · Nguồn: Trên trang' : ' · Nguồn: Google Form')),
          hasLowStock && h('p', { class: 'alert-inline-warn' }, '⚠️ Cảnh báo nguyên liệu: ' + item.lowStockAlert),
          photos.length > 0 && h('div', { class: 'photo-thumbs' }, photos.map(p =>
            h('figure', { class: 'photo-thumb' },
              h('img', { src: p.dataUrl, alt: p.label || 'Ảnh checklist', loading: 'lazy' }),
              h('figcaption', {}, p.label || 'Ảnh thực tế'),
            )
          )),
          h('dl', { class: 'checklist-answers' }, (item.answers || []).flatMap(ans => [
            h('dt', {}, ans.label),
            h('dd', {}, renderAnswerBody(ans)),
          ])),
        );
      }));
    }

    renderListOnly();

    return h('div', {},
      h('div', { class: 'form-row' },
        h('div', { class: 'form-group' }, h('label', {}, 'Tìm kiếm nhanh'), searchInput),
        h('div', { class: 'form-group' }, h('label', {}, 'Loại báo cáo'), templateFilterSelect),
        h('div', { class: 'form-group' }, h('label', {}, 'Lọc theo ngày'), dateFilterInput),
      ),
      h('div', { class: 'form-actions', style: 'align-items: center; margin-top: 4px;' },
        h('label', { class: 'checkbox-line' }, late30Check, h('span', {}, 'Chỉ muộn >30p')),
        h('label', { class: 'checkbox-line' }, lowStockCheck, h('span', {}, 'Chỉ cảnh báo sắp hết')),
        h('label', { class: 'checkbox-line' }, incompleteCheck, h('span', {}, 'Chỉ mục chưa đạt')),
        filterDate && h('button', {
          type: 'button', class: 'btn btn-outline btn-sm',
          onclick: () => { filterDate = ''; renderBody(); },
        }, 'Xóa lọc ngày'),
        sendSummaryBtn,
      ),
      listHost,
    );
  }

  function renderSheetsTab() {
    const sheetInput = h('input', {
      id: 'sheets-id-input',
      type: 'text',
      class: 'input',
      value: sheetsConfig.sheetId || '',
      placeholder: 'Dán link Google Sheet (https://docs.google.com/spreadsheets/d/.../edit) hoặc ID Sheet',
    });
    const statusText = h('p', { class: 'text-sm text-secondary', role: 'status' },
      sheetsConfig.lastSyncedAt
        ? 'Lần đồng bộ gần nhất: ' + fmtDateTime(sheetsConfig.lastSyncedAt) + ' (' + (sheetsConfig.lastSyncedCount || 0) + ' dòng mới).'
        : 'Chưa đồng bộ tự động qua Apps Script. Có thể dán Sheet ID hoặc tải file CSV trực tiếp ngay bên dưới.');

    const saveSheetBtn = h('button', {
      type: 'button',
      class: 'btn btn-primary btn-sm',
      onclick: async () => {
        const parsed = parseSheetId(sheetInput.value);
        if (!parsed) return toast('Link hoặc ID Google Sheet không hợp lệ.', true);
        saveSheetBtn.disabled = true;
        try {
          await api.saveSheetsConfig({ ...sheetsConfig, sheetId: parsed });
          sheetsConfig = { ...sheetsConfig, sheetId: parsed };
          sheetInput.value = parsed;
          toast('Đã lưu ID Google Sheet ✓');
          renderBody();
        } catch (error) {
          toast('Chưa lưu được cấu hình Sheet: ' + (error?.message || 'lỗi'), true);
        } finally {
          saveSheetBtn.disabled = false;
        }
      },
    }, 'Lưu cấu hình Sheet');

    const syncNowBtn = h('button', {
      type: 'button',
      class: 'btn btn-accent btn-sm',
      onclick: async () => {
        const ctx = getContext();
        const parsed = parseSheetId(sheetInput.value || sheetsConfig.sheetId);
        if (!parsed) return toast('Hãy nhập và lưu ID Google Sheet trước.', true);
        if (!ctx.zaloOps?.webhookUrl) {
          return toast('Hãy mở khóa tab 🤖 Luồng Zalo (nhập Mã bảo mật) và lưu Apps Script Webhook URL trước — hoặc dùng nút Tải CSV bên dưới!', true, 5000);
        }
        syncNowBtn.disabled = true;
        statusText.textContent = 'Đang đẩy dữ liệu checklist & hiệu suất lên Google Sheet…';
        try {
          const perfRows = ctx.getPerformanceRows ? ctx.getPerformanceRows() : [];
          const month = ctx.getPerformanceMonth ? ctx.getPerformanceMonth() : todayVietnam().slice(0, 7);
          const res = await syncToGoogleSheetWebhook(ctx.zaloOps.webhookUrl, ctx.zaloOps.webhookSecret, {
            sheetId: parsed,
            month,
            submissions,
            performanceRows: perfRows,
          });
          await api.saveSheetsConfig({ ...sheetsConfig, sheetId: parsed, lastSyncedAt: Date.now(), lastSyncedCount: res.added || 0 });
          statusText.textContent = '✓ Đã đồng bộ lên Google Sheet (' + (res.added ?? 0) + ' dòng mới + bảng hiệu suất ' + month + ').';
          toast('Đã đồng bộ Google Sheet ✓');
        } catch (error) {
          statusText.textContent = 'Chưa đẩy được qua Webhook: ' + (error?.message || 'lỗi') + '. Bạn vẫn có thể tải file CSV để mở trên Google Sheets.';
          toast('Lỗi đồng bộ Webhook Sheet', true);
        } finally {
          syncNowBtn.disabled = false;
        }
      },
    }, '🔄 Đẩy lên Google Sheet ngay');

    const validId = parseSheetId(sheetsConfig.sheetId);
    const openLink = validId && h('a', {
      href: sheetUrlFromId(validId),
      target: '_blank',
      rel: 'noopener noreferrer',
      class: 'btn btn-outline btn-sm',
    }, '↗ Mở Google Sheet');

    const dauCaSubs = submissions.filter(s => s.reportType === 'dau_ca');
    const cuoiCaSubs = submissions.filter(s => s.reportType !== 'dau_ca');

    return h('div', { class: 'sheets-panel' },
      h('p', { class: 'text-secondary' },
        'Mọi phiếu Đầu ca, Cuối ca / Kiểm kê / Seeding và Đánh giá hiệu suất được chuẩn hóa thành 3 bảng: Checklist_DauCa, Checklist_CuoiCa_KiemKe, DanhGia_HieuSuat.'),
      h('div', { class: 'form-group' },
        h('label', { for: 'sheets-id-input' }, 'Google Sheet đích (Link hoặc ID)'),
        sheetInput,
      ),
      h('div', { class: 'form-actions' }, saveSheetBtn, syncNowBtn, openLink),
      statusText,
      h('h3', {}, 'Xuất file CSV chuẩn Google Sheets (1 chạm)'),
      h('div', { class: 'form-actions' },
        h('button', {
          type: 'button',
          class: 'btn btn-outline btn-sm',
          onclick: () => {
            if (!dauCaSubs.length) return toast('Chưa có phiếu Đầu ca để xuất.', true);
            downloadCsv('MeDa_Checklist_DauCa.csv', DAU_CA_HEADERS, dauCaSubs.map(submissionToDauCaRow));
            toast('Đã tải CSV Đầu ca (' + dauCaSubs.length + ' phiếu) ✓');
          },
        }, '⬇️ Tải CSV Đầu ca (' + dauCaSubs.length + ')'),
        h('button', {
          type: 'button',
          class: 'btn btn-outline btn-sm',
          onclick: () => {
            if (!cuoiCaSubs.length) return toast('Chưa có phiếu Cuối ca / Kiểm kê để xuất.', true);
            downloadCsv('MeDa_Checklist_CuoiCa_KiemKe.csv', CUOI_CA_HEADERS, cuoiCaSubs.map(submissionToCuoiCaRow));
            toast('Đã tải CSV Cuối ca & Kiểm kê (' + cuoiCaSubs.length + ' phiếu) ✓');
          },
        }, '⬇️ Tải CSV Cuối ca & Kiểm kê (' + cuoiCaSubs.length + ')'),
        h('button', {
          type: 'button',
          class: 'btn btn-outline btn-sm',
          onclick: () => {
            const ctx = getContext();
            const rows = ctx.getPerformanceRows ? ctx.getPerformanceRows() : [];
            const month = ctx.getPerformanceMonth ? ctx.getPerformanceMonth() : todayVietnam().slice(0, 7);
            if (!rows.length) return toast('Chưa có dữ liệu hiệu suất tháng.', true);
            downloadCsv('MeDa_DanhGia_HieuSuat_' + month + '.csv', PERFORMANCE_HEADERS, rows.map(r => performanceToSheetRow(month, r)));
            toast('Đã tải CSV Đánh giá hiệu suất (' + rows.length + ' NV) ✓');
          },
        }, '⬇️ Tải CSV Đánh giá hiệu suất'),
      ),
      h('details', { class: 'zalo-guide' },
        h('summary', {}, 'Hướng dẫn bật tự động đẩy Google Sheet & ảnh Google Drive qua Apps Script'),
        h('ol', { class: 'zalo-guide-steps' },
          h('li', {}, 'Tạo 1 Google Sheet mới và cấp quyền Chỉnh sửa cho tài khoản Google chạy Apps Script.'),
          h('li', {}, 'Dán link/ID Sheet vào ô trên và lưu lại (hoặc đặt Script Property MEDA_SHEET_ID trong Apps Script).'),
          h('li', {}, 'Cập nhật mã mới nhất từ scripts/google-form-checklist.gs và scripts/appsscript.json lên Apps Script, sau đó chạy lại medaInstall() (hoặc medaSyncSheet()).'),
          h('li', {}, 'Apps Script sẽ tự động tạo 3 sheet, lưu ảnh thực tế vào thư mục Drive MeDa_Checklist_Photos và gắn link vào ô ảnh.'),
        ),
      ),
    );
  }

  function renderTemplateEditor(tpl) {
    const draft = {
      id: tpl.id,
      reportType: tpl.reportType || 'custom',
      dueMode: tpl.dueMode || 'end',
      title: tpl.title,
      description: tpl.description || '',
      shifts: [...tpl.shifts],
      enabled: tpl.enabled !== false,
      notifyZalo: tpl.notifyZalo !== false,
      items: tpl.items.map(i => ({ ...i })),
    };

    const titleInput = h('input', { type: 'text', class: 'input', value: draft.title, maxlength: 120 });
    const descInput = h('input', { type: 'text', class: 'input', value: draft.description, maxlength: 260 });
    const enabledCb = h('input', { type: 'checkbox', checked: draft.enabled });
    const zaloCb = h('input', { type: 'checkbox', checked: draft.notifyZalo });
    const shiftCheckboxes = SHIFTS.map(([code, label]) => {
      const cb = h('input', { type: 'checkbox', checked: draft.shifts.includes(code) });
      cb.dataset.code = code;
      return h('label', { class: 'checkbox-line' }, cb, h('span', {}, label));
    });

    const itemsContainer = h('div', { class: 'template-items-editor' });
    function renderItemsEditor() {
      itemsContainer.replaceChildren(...draft.items.map((item, idx) => {
        const labelInput = h('input', {
          type: 'text', class: 'input', value: item.label, maxlength: 200,
          placeholder: 'Nội dung hạng mục…',
          oninput: () => { item.label = labelInput.value; },
        });
        const typeSelect = h('select', {
          class: 'input',
          onchange: () => { item.type = typeSelect.value; },
        },
        h('option', { value: 'status' }, 'Đạt / Chưa xong'),
        h('option', { value: 'text' }, 'Văn bản / Kiểm kê'),
        h('option', { value: 'photo' }, 'Chụp ảnh thực tế'),
        h('option', { value: 'number' }, 'Số lượng (Số nguyên)'),
        h('option', { value: 'multi' }, 'Chọn nhiều kênh'));
        typeSelect.value = item.type;

        const reqCb = h('input', {
          type: 'checkbox', checked: item.required !== false,
          onchange: () => { item.required = reqCb.checked; },
        });

        return h('div', { class: 'template-item-row' },
          h('span', { class: 'summary-tag' }, '#' + (idx + 1)),
          labelInput,
          typeSelect,
          h('label', { class: 'checkbox-line' }, reqCb, h('span', {}, 'Bắt buộc')),
          h('button', {
            type: 'button', class: 'btn btn-outline btn-sm', disabled: idx === 0,
            onclick: () => {
              [draft.items[idx - 1], draft.items[idx]] = [draft.items[idx], draft.items[idx - 1]];
              renderItemsEditor();
            },
          }, '↑'),
          h('button', {
            type: 'button', class: 'btn btn-outline btn-sm', disabled: idx === draft.items.length - 1,
            onclick: () => {
              [draft.items[idx + 1], draft.items[idx]] = [draft.items[idx], draft.items[idx + 1]];
              renderItemsEditor();
            },
          }, '↓'),
          h('button', {
            type: 'button', class: 'btn btn-outline btn-sm btn-danger-outline',
            disabled: draft.items.length <= 1,
            onclick: () => {
              draft.items.splice(idx, 1);
              renderItemsEditor();
            },
          }, 'Xóa'),
        );
      }));
    }
    renderItemsEditor();

    const saveBtn = h('button', {
      type: 'button', class: 'btn btn-primary btn-sm',
      onclick: async () => {
        const cleanTitle = titleInput.value.trim();
        if (!cleanTitle) return toast('Tên checklist không được để trống.', true);
        const pickedShifts = shiftCheckboxes
          .map(lbl => lbl.querySelector('input'))
          .filter(cb => cb.checked)
          .map(cb => cb.dataset.code);
        if (!pickedShifts.length) return toast('Chọn ít nhất 1 ca áp dụng.', true);
        const cleanItems = draft.items.filter(i => i.label.trim());
        if (!cleanItems.length) return toast('Cần ít nhất 1 hạng mục hợp lệ.', true);

        const updated = {
          ...draft,
          title: cleanTitle,
          description: descInput.value.trim(),
          shifts: pickedShifts,
          enabled: enabledCb.checked,
          notifyZalo: zaloCb.checked,
          items: cleanItems,
        };
        const exists = templates.some(t => t.id === updated.id);
        const nextList = exists
          ? templates.map(t => (t.id === updated.id ? updated : t))
          : [...templates, updated];
        saveBtn.disabled = true;
        try {
          await saveTemplatesToCloud(nextList, 'Đã cập nhật bộ checklist ✓');
          editingId = null;
          renderSubTabs();
          renderBody();
        } catch (error) {
          toast('Chưa lưu được checklist: ' + (error?.message || 'lỗi'), true);
        } finally {
          saveBtn.disabled = false;
        }
      },
    }, 'Lưu bộ checklist');

    return h('div', { class: 'template-editor-card' },
      h('h4', {}, 'Chỉnh sửa: ' + draft.title),
      h('div', { class: 'form-row' },
        h('div', { class: 'form-group' }, h('label', {}, 'Tên bộ checklist'), titleInput),
        h('div', { class: 'form-group' }, h('label', {}, 'Mô tả ngắn'), descInput),
      ),
      h('div', { class: 'form-actions' },
        h('label', { class: 'checkbox-line' }, enabledCb, h('span', {}, 'Hiển thị cho nhân viên')),
        h('label', { class: 'checkbox-line' }, zaloCb, h('span', {}, 'Gửi thông báo qua Zalo khi nộp')),
        ...shiftCheckboxes,
      ),
      h('p', { class: 'text-sm text-secondary' }, 'Danh sách hạng mục:'),
      itemsContainer,
      h('div', { class: 'form-actions' },
        h('button', {
          type: 'button', class: 'btn btn-outline btn-sm',
          onclick: () => {
            draft.items.push({ id: draft.id + '_' + Date.now(), label: '', type: 'status', required: true });
            renderItemsEditor();
          },
        }, '+ Thêm hạng mục'),
        saveBtn,
        h('button', {
          type: 'button', class: 'btn btn-outline btn-sm',
          onclick: () => { editingId = null; renderBody(); },
        }, 'Hủy'),
      ),
    );
  }

  function renderTemplatesTab() {
    const newBtn = h('button', {
      type: 'button', class: 'btn btn-primary btn-sm',
      onclick: () => {
        const newTpl = {
          id: 'custom_' + Date.now(),
          reportType: 'custom',
          dueMode: 'end',
          title: 'Checklist bổ sung mới',
          description: '',
          shifts: ['C', 'T1', 'T2'],
          enabled: true,
          notifyZalo: true,
          items: [{ id: 'item_' + Date.now(), label: 'Hạng mục kiểm tra 1', type: 'status', required: true }],
        };
        editingId = newTpl.id;
        subBody.replaceChildren(renderTemplateEditor(newTpl));
      },
    }, '+ Thêm bộ checklist mới');

    const resetBtn = h('button', {
      type: 'button', class: 'btn btn-outline btn-sm',
      onclick: async () => {
        if (!window.confirm('Khôi phục bộ mẫu chuẩn từ Google Form Mê Đá (Đầu ca + Cuối ca/Kiểm kê/Seeding)?')) return;
        try {
          await saveTemplatesToCloud(cloneDefaultTemplates(), 'Đã khôi phục bộ mẫu Google Form Mê Đá ✓');
          editingId = null;
          renderSubTabs();
          renderBody();
        } catch (error) {
          toast('Không khôi phục được: ' + (error?.message || 'lỗi'), true);
        }
      },
    }, '↺ Khôi phục mẫu Google Form Mê Đá');

    const cards = templates.map(tpl => {
      if (editingId === tpl.id) return renderTemplateEditor(tpl);
      return h('div', { class: 'template-summary-card' },
        h('div', { class: 'zalo-queue-head' },
          h('strong', {}, tpl.title),
          h('div', { class: 'zalo-badges' },
            h('span', { class: 'summary-tag' }, tpl.items.length + ' mục'),
            h('span', { class: 'summary-tag' }, tpl.shifts.map(shiftTitle).join(', ')),
            h('span', { class: 'status-indicator ' + (tpl.enabled ? 'status-locked' : 'status-muted') },
              tpl.enabled ? 'Đang bật' : 'Đang ẩn'),
            tpl.notifyZalo && h('span', { class: 'summary-tag zalo-tag' }, 'Zalo'),
          ),
        ),
        tpl.description && h('p', { class: 'text-sm text-secondary' }, tpl.description),
        h('div', { class: 'form-actions' },
          h('button', {
            type: 'button', class: 'btn btn-outline btn-sm',
            onclick: () => { editingId = tpl.id; renderBody(); },
          }, 'Sửa hạng mục'),
          h('button', {
            type: 'button', class: 'btn btn-outline btn-sm',
            onclick: async () => {
              try {
                const next = templates.map(t => (t.id === tpl.id ? { ...t, enabled: !t.enabled } : t));
                await saveTemplatesToCloud(next, tpl.enabled ? 'Đã ẩn checklist.' : 'Đã bật checklist ✓');
                renderBody();
              } catch (error) {
                toast('Chưa cập nhật được checklist: ' + (error?.message || 'lỗi'), true);
              }
            },
          }, tpl.enabled ? 'Ẩn bớt' : 'Bật lại'),
          templates.length > 1 && h('button', {
            type: 'button', class: 'btn btn-outline btn-sm btn-danger-outline',
            onclick: async () => {
              if (!window.confirm('Xóa bộ checklist "' + tpl.title + '"?')) return;
              try {
                const next = templates.filter(t => t.id !== tpl.id);
                await saveTemplatesToCloud(next, 'Đã xóa bộ checklist.');
                renderSubTabs();
                renderBody();
              } catch (error) {
                toast('Chưa xóa được checklist: ' + (error?.message || 'lỗi'), true);
              }
            },
          }, 'Xóa'),
        ),
      );
    });

    return h('div', {},
      h('div', { class: 'form-actions' }, newBtn, resetBtn),
      h('div', { class: 'template-summary-list' }, cards),
    );
  }

  function renderBody() {
    if (activeSubTab === 'templates') subBody.replaceChildren(renderTemplatesTab());
    else if (activeSubTab === 'sheets') subBody.replaceChildren(renderSheetsTab());
    else subBody.replaceChildren(renderSubmissionsTab());
  }

  container.replaceChildren(alertBannerBox, subTabs, subBody);
  renderSubTabs();
  renderBody();
  renderTopAlerts(false);

  const stopTemplates = api.watchChecklistTemplates(raw => {
    if (closed) return;
    templates = normalizeTemplates(raw);
    renderSubTabs();
    if (!editingId) renderBody();
  }, () => {});

  const stopRecent = api.watchRecentChecklists(items => {
    if (closed) return;
    submissions = items || [];
    renderSubTabs();
    renderTopAlerts(true);
    if (activeSubTab === 'submissions' || activeSubTab === 'sheets') renderBody();
  }, () => {});

  const stopSheets = api.watchSheetsConfig ? api.watchSheetsConfig(cfg => {
    if (closed || !cfg) return;
    sheetsConfig = cfg;
    if (activeSubTab === 'sheets') renderBody();
  }, () => {}) : () => {};

  const alertTick = setInterval(() => {
    if (!closed) renderTopAlerts(true);
  }, 60000);

  return {
    getRecentSubmissions: () => submissions,
    getTemplates: () => templates,
    refreshAlerts: () => renderTopAlerts(false),
    stop() {
      closed = true;
      clearInterval(alertTick);
      stopTemplates();
      stopRecent();
      stopSheets();
    },
  };
}
