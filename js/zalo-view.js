import { $, h, fmtDateTime } from './utils.js';
import { toast } from './toast.js';
import { buildSchedule, resultToCells, isPublished, weekRegistrations } from './scheduler.js';
import { todayVietnam } from './checklist-templates.js';
import {
  DEFAULT_ZALO_PUBLIC,
  DEFAULT_ZALO_OPERATIONS,
  DEFAULT_ZALO_API_ENDPOINT,
  ZALO_EVENT_LABELS,
  normalizeZaloPublic,
  normalizeZaloOperations,
  validateChatId,
  resolveZaloEndpoint,
  resolveGetUpdatesUrl,
  parseZaloUpdatesPayload,
  fetchZaloUpdatesViaProxy,
  syncZaloConfigToProxy,
  flushZaloQueueViaRelay,
  fetchZaloWorkerStatus,
  controlZaloWorker,
  safeWebhookUrl,
  splitMessage,
  formatZaloMessage,
  dispatchZaloNotification,
} from './zalo-flow.js';
import { unlockZaloVault, changeZaloVaultPasscode } from './zalo-vault.js';

const EVENT_TOGGLES = [
  ['windowOpened', 'Mở đơn đăng ký tuần mới (tự động Thứ 7)'],
  ['windowClosed', 'Đóng đơn & tổng hợp người chưa đăng ký'],
  ['registrationSaved', 'Nhân viên gửi hoặc cập nhật ca đăng ký'],
  ['schedulePublished', 'Quản lý công bố lịch làm việc tuần'],
  ['checklistSubmitted', 'Nhân viên nộp checklist (trên trang & Form)'],
  ['checklistMissing', 'Cảnh báo muộn >30p đầu ca & thiếu checklist cuối ca'],
];

const TARGET_LABELS = {
  admin: 'Admin',
  group: 'Nhóm NV',
  both: 'Admin & Nhóm',
};

const STATUS_META = {
  queued: { label: 'Chờ gửi', cls: 'status-open' },
  sent: { label: 'Đã gửi', cls: 'status-locked' },
  failed: { label: 'Lỗi gửi', cls: 'status-failed' },
  cancelled: { label: 'Đã hủy', cls: 'status-muted' },
};

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 60000;

export function mountZaloView(api, getContext = () => ({}), onVaultChange = () => {}) {
  const container = $('#admin-zalo');
  if (!container) return () => {};

  let publicConfig = normalizeZaloPublic(DEFAULT_ZALO_PUBLIC);
  let opsConfig = normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS);
  let queueItems = [];
  let statusFilter = 'all';
  let queueQuery = '';
  let formDirty = false;
  let closed = false;

  // Trạng thái mở khóa Vault chỉ giữ tạm trong RAM, tự xóa khi tải lại trang hoặc bấm Khóa ngay.
  let unlockedDocId = null;
  let failedAttempts = 0;
  let lockoutUntilMs = 0;
  let lockoutTimer = null;
  let changePassOpen = false;

  const pipeline = h('div', { class: 'zalo-pipeline', 'aria-label': 'Sơ đồ luồng thông báo Zalo' },
    [
      ['1. Sự kiện hệ thống', 'Mở đơn T7 · Đóng T2 · Đăng ký · Checklist 30p'],
      ['2. Hàng đợi & Chia tin', 'Chống trùng · Tách <= 2000 ký tự'],
      ['3. Kết nối API & Mã ID', 'Zalo Bot API trực tiếp / Apps Script'],
      ['4. Tự động 24/7', 'Apps Script quét & gửi mỗi 5 phút dù tắt máy'],
    ].map(([title, desc]) =>
      h('div', { class: 'zalo-step' }, h('strong', {}, title), h('small', {}, desc))
    ),
  );

  let workerState = {
    loading: false,
    checkedAt: null,
    hasBotToken: false,
    hasChatId: false,
    worker: null,
    error: '',
  };
  let lastCheckedRelayUrl = '';
  const workerCard = h('div', { id: 'zalo-worker-card', class: 'zalo-conn-card', role: 'status' });

  function activeRelayUrl() {
    return (unlockedDocId && safeWebhookUrl(webhookUrlInput.value)) ||
      safeWebhookUrl(opsConfig.webhookUrl) ||
      safeWebhookUrl(publicConfig.relayUrl) ||
      '';
  }

  async function refreshWorkerStatus({ silent = false } = {}) {
    const relayUrl = activeRelayUrl();
    if (!relayUrl) {
      renderWorkerCard();
      return;
    }
    lastCheckedRelayUrl = relayUrl;
    workerState = { ...workerState, loading: true, error: '' };
    renderWorkerCard();
    try {
      const res = await fetchZaloWorkerStatus(relayUrl);
      if (closed) return;
      if (!res.ok) {
        workerState = {
          loading: false,
          checkedAt: Date.now(),
          hasBotToken: false,
          hasChatId: false,
          worker: null,
          error: res.error || 'Không kiểm tra được Worker 24/7.',
        };
        if (!silent) toast('Chưa kiểm tra được Worker 24/7: ' + workerState.error, true);
      } else {
        workerState = {
          loading: false,
          checkedAt: Date.now(),
          hasBotToken: res.hasBotToken,
          hasChatId: res.hasChatId,
          worker: res.worker,
          error: '',
        };
      }
    } catch (err) {
      if (closed) return;
      workerState = {
        loading: false,
        checkedAt: Date.now(),
        hasBotToken: false,
        hasChatId: false,
        worker: null,
        error: String(err?.message || 'Lỗi kết nối Apps Script'),
      };
      if (!silent) toast('Lỗi kiểm tra Worker 24/7: ' + workerState.error, true);
    } finally {
      if (!closed) renderWorkerCard();
    }
  }

  function renderWorkerCard() {
    const relayUrl = activeRelayUrl();
    const w = workerState.worker;
    let badgeText = '🟡 Chưa kiểm tra Worker 24/7';
    let badgeCls = 'status-warning';
    let detail = 'Bấm "🔄 Kiểm tra" để xem trạng thái trigger chạy ngầm 24/7 trên Google Apps Script.';

    if (!relayUrl) {
      badgeText = '⚪ Chưa gắn URL Apps Script Proxy';
      badgeCls = 'status-muted';
      detail = 'Mở khóa khu vực Zalo bên dưới và dán URL Apps Script Web App (/exec) để hệ thống tự chạy ngầm 24/7 không cần mở trình duyệt.';
    } else if (workerState.loading) {
      badgeText = '⏳ Đang kiểm tra Worker 24/7…';
      badgeCls = 'status-muted';
      detail = 'Đang kết nối tới Google Apps Script (/exec)…';
    } else if (workerState.error) {
      badgeText = '🔴 Chưa kết nối được Worker 24/7';
      badgeCls = 'status-failed';
      detail = workerState.error;
    } else if (w?.enabled) {
      const interval = w.intervalMinutes || 5;
      if (!workerState.hasBotToken || !workerState.hasChatId) {
        badgeText = '🟡 Worker 24/7 đang bật — thiếu Token/ID';
        badgeCls = 'status-warning';
        detail = 'Apps Script chạy mỗi ' + interval + ' phút nhưng chưa đủ API Token hoặc Mã ID nhận tin (mở khóa Zalo và bấm Lưu kết nối).';
      } else {
        badgeText = '🟢 Tự động 24/7 đang chạy (mỗi ' + interval + ' phút)';
        badgeCls = 'status-locked';
        detail = [
          'Đã chạy ' + (w.runCount || 0) + ' lượt',
          w.lastOkAt ? 'Thành công gần nhất: ' + fmtDateTime(w.lastOkAt) : (w.lastRunAt ? 'Chạy gần nhất: ' + fmtDateTime(w.lastRunAt) : 'Đang chờ lượt chạy kế tiếp'),
          w.lastDelivered ? 'Đã gửi gần nhất: ' + w.lastDelivered + ' tin' : null,
        ].filter(Boolean).join(' · ');
      }
    } else if (workerState.checkedAt) {
      badgeText = '🔴 Worker 24/7 chưa bật';
      badgeCls = 'status-failed';
      detail = unlockedDocId
        ? 'Trigger chạy ngầm trên Apps Script chưa bật. Bấm "🟢 Bật tự động 24/7" để kích hoạt chạy liên tục dù tắt trình duyệt.'
        : 'Hãy mở khóa khu vực Zalo để bật Worker tự động 24/7 trên Apps Script.';
    }

    const actions = [];
    if (relayUrl) {
      actions.push(h('button', {
        type: 'button',
        id: 'zalo-worker-check-btn',
        class: 'btn btn-outline btn-sm',
        disabled: workerState.loading,
        onclick: () => refreshWorkerStatus({ silent: false }),
      }, '🔄 Kiểm tra'));

      const runNowBtn = h('button', {
        type: 'button',
        id: 'zalo-worker-run-btn',
        class: 'btn btn-accent btn-sm',
        disabled: workerState.loading,
        onclick: async () => {
          runNowBtn.disabled = true;
          runNowBtn.textContent = '⏳ Đang chạy…';
          try {
            if (unlockedDocId) {
              const { ops } = readFormValues();
              const res = await controlZaloWorker(relayUrl, {
                mode: 'runNow',
                secret: ops.webhookSecret,
                force: true,
              });
              if (!res.ok) {
                toast('Chưa chạy được: ' + (res.error || 'lỗi'), true, 5000);
              } else {
                const delivered = Number(res.flushed?.delivered || 0);
                toast(delivered > 0
                  ? 'Đã gửi ' + delivered + ' tin & đặt lịch quét chu kỳ nền ngay ✓'
                  : 'Đã xả hàng đợi & đặt lịch quét chu kỳ nền trên Apps Script ✓');
              }
              if (res.worker) workerState = { ...workerState, worker: res.worker, checkedAt: Date.now() };
            } else {
              const res = await flushZaloQueueViaRelay(relayUrl, { force: false });
              if (!res.ok) {
                toast('Chưa xả được hàng đợi: ' + (res.error || 'lỗi'), true, 5000);
              } else {
                toast(res.delivered > 0
                  ? 'Đã gửi ngay ' + res.delivered + ' tin chờ ✓'
                  : 'Không có tin đến hạn chờ gửi.');
              }
              await refreshWorkerStatus({ silent: true });
            }
          } catch (err) {
            toast('Lỗi gọi Apps Script: ' + (err?.message || 'lỗi'), true);
          } finally {
            renderWorkerCard();
          }
        },
      }, '⚡ Quét & gửi ngay');
      actions.push(runNowBtn);

      if (unlockedDocId) {
        const enableMode = w?.enabled ? 'disable' : 'enable';
        const toggleWorkerBtn = h('button', {
          type: 'button',
          id: 'zalo-worker-toggle-btn',
          class: w?.enabled ? 'btn btn-outline btn-sm' : 'btn btn-primary btn-sm',
          disabled: workerState.loading,
          onclick: async () => {
            toggleWorkerBtn.disabled = true;
            try {
              const { ops } = readFormValues();
              const res = await controlZaloWorker(relayUrl, {
                mode: enableMode,
                secret: ops.webhookSecret,
              });
              if (!res.ok) {
                toast('Không cập nhật được Worker 24/7: ' + (res.error || 'lỗi'), true, 5000);
              } else {
                workerState = { ...workerState, worker: res.worker, checkedAt: Date.now(), error: '' };
                toast(enableMode === 'enable'
                  ? 'Đã bật Worker tự động 24/7 (chạy mỗi 5 phút) ✓'
                  : 'Đã tạm tắt trigger chạy ngầm 24/7.');
              }
            } catch (err) {
              toast('Lỗi điều khiển Worker 24/7: ' + (err?.message || 'lỗi'), true);
            } finally {
              renderWorkerCard();
            }
          },
        }, w?.enabled ? '⏸️ Tạm tắt 24/7' : '🟢 Bật tự động 24/7');
        actions.push(toggleWorkerBtn);
      }
    }

    workerCard.replaceChildren(
      h('div', { class: 'zalo-queue-head' },
        h('strong', {}, '🤖 Tự động chạy ngầm 24/7 (Apps Script Cloud)'),
        h('span', { class: 'status-indicator ' + badgeCls }, badgeText),
      ),
      h('p', { class: 'text-sm text-secondary', style: 'margin: 6px 0 0;' }, detail),
      w?.lastError && h('p', { class: 'field-error text-sm', style: 'margin: 4px 0 0;' }, 'Lỗi lượt chạy gần nhất: ' + w.lastError),
      actions.length > 0 && h('div', { class: 'form-actions', style: 'margin-top: 10px;' }, ...actions),
    );
  }

  const connStatusBox = h('div', { id: 'zalo-conn-status', class: 'zalo-conn-card', role: 'status' });

  const enabledInput = h('input', { type: 'checkbox', id: 'zalo-enabled', checked: true });
  const apiTypeSelect = h('select', { id: 'zalo-api-type', class: 'input' },
    h('option', { value: 'zalo-bot' }, 'Chatbot Zalo API trực tiếp (bot-api.zaloplatforms.com)'),
    h('option', { value: 'webhook' }, 'Webhook trung gian / Apps Script Web App'),
  );
  const botTokenInput = h('input', {
    type: 'password',
    id: 'zalo-bot-token',
    name: 'zalo_bot_api_secret',
    class: 'input',
    maxlength: 300,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'Dán API Token của Chatbot Zalo (VD: 123456:ABCdef...)',
  });
  const toggleTokenBtn = h('button', {
    type: 'button',
    id: 'zalo-toggle-token',
    class: 'btn btn-outline btn-sm',
    onclick: () => {
      const showing = botTokenInput.type === 'text';
      botTokenInput.type = showing ? 'password' : 'text';
      toggleTokenBtn.textContent = showing ? '👁️ Hiện' : '🙈 Ẩn';
    },
  }, '👁️ Hiện');

  const apiEndpointInput = h('input', {
    type: 'url',
    id: 'zalo-api-endpoint',
    name: 'zalo_bot_api_url',
    class: 'input',
    maxlength: 500,
    autocomplete: 'off',
    spellcheck: 'false',
    value: DEFAULT_ZALO_API_ENDPOINT,
    placeholder: DEFAULT_ZALO_API_ENDPOINT,
  });
  const resetEndpointBtn = h('button', {
    type: 'button',
    class: 'btn btn-outline btn-sm',
    onclick: () => {
      apiEndpointInput.value = DEFAULT_ZALO_API_ENDPOINT;
      formDirty = true;
      updateConnectionCard();
    },
  }, 'Mặc định');

  const adminChatInput = h('input', {
    type: 'text',
    id: 'zalo-primary-chat-target',
    name: 'zalo_primary_chat_target',
    class: 'input',
    maxlength: 128,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'VD: 4a8b9c... (bấm Lấy mã ID từ Bot)',
  });
  const adminChatError = h('p', { id: 'zalo-primary-chat-error', class: 'field-error text-sm flow-hidden', style: 'margin: 4px 0 0;' });

  const groupChatInput = h('input', {
    type: 'text',
    id: 'zalo-group-chat-target',
    name: 'zalo_group_chat_target',
    class: 'input',
    maxlength: 128,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'Nhập Mã ID nhóm Zalo nhân viên (tùy chọn)',
  });
  const groupChatError = h('p', { id: 'zalo-group-chat-error', class: 'field-error text-sm flow-hidden', style: 'margin: 4px 0 0;' });

  const discoveredIdsBox = h('div', { id: 'zalo-discovered-ids', class: 'zalo-id-helper', 'aria-live': 'polite' });
  const corsHintBox = h('div', { id: 'zalo-cors-hint', class: 'zalo-cors-hint text-sm text-secondary' });

  function renderDiscoveredChats(chats, { source = '', note = '' } = {}) {
    discoveredIdsBox.dataset.mode = 'results';
    if (!chats.length) {
      discoveredIdsBox.replaceChildren(
        h('p', { class: 'field-error text-sm' },
          'Chưa thấy tin nhắn mới tới Bot. Hãy mở Zalo nhắn 1 tin bất kỳ (VD: "hello") cho Bot rồi bấm "🔍 Lấy mã ID từ Bot" lại.'),
      );
      return;
    }

    if (chats.length === 1) {
      const single = chats[0];
      adminChatInput.value = single.id;
      formDirty = true;
      updateConnectionCard();
      toast('Đã tự động điền Admin Chat ID: ' + single.id + ' ✓');
      const badgeLabel = single.type === 'group' ? 'Nhóm' : 'Cá nhân';
      discoveredIdsBox.replaceChildren(
        h('div', { class: 'zalo-chat-picker' },
          h('p', { class: 'text-sm', style: 'margin: 0 0 6px;' },
            '✓ Tìm thấy 1 cuộc hội thoại và đã tự động điền vào Admin Chat ID:',
            note ? ' ' + note : '',
          ),
          h('div', { class: 'zalo-chat-option' },
            h('div', { class: 'zalo-chat-meta' },
              h('strong', {}, single.name),
              h('span', { class: 'zalo-type-badge' }, badgeLabel),
              h('code', { class: 'zalo-id-code' }, single.id),
              single.lastText && h('small', { class: 'text-muted' }, '“' + single.lastText + '”'),
            ),
            h('div', { class: 'zalo-chat-actions' },
              h('button', {
                type: 'button',
                class: 'btn btn-outline btn-sm',
                onclick: () => {
                  groupChatInput.value = single.id;
                  formDirty = true;
                  updateConnectionCard();
                  toast('Đã gán vào Mã ID Nhóm Zalo: ' + single.id + ' ✓');
                },
              }, 'Gán Nhóm ID'),
            ),
          ),
        ),
      );
      return;
    }

    const sourceNote = source === 'webhook-cache'
      ? ' (ghi nhận từ Webhook)'
      : '';
    discoveredIdsBox.replaceChildren(
      h('div', { class: 'zalo-chat-picker' },
        h('p', { class: 'text-sm', style: 'margin: 0 0 8px;' },
          'Tìm thấy ' + chats.length + ' cuộc hội thoại gần nhất' + sourceNote + ' — bấm chọn để gán nhanh Mã ID:',
          note ? ' ' + note : '',
        ),
        ...chats.map(c =>
          h('div', { class: 'zalo-chat-option' },
            h('div', { class: 'zalo-chat-meta' },
              h('strong', {}, c.name),
              h('span', { class: 'zalo-type-badge' }, c.type === 'group' ? 'Nhóm' : 'Cá nhân'),
              h('code', { class: 'zalo-id-code' }, c.id),
              c.lastText && h('small', { class: 'text-muted' }, '“' + c.lastText + '”'),
            ),
            h('div', { class: 'zalo-chat-actions' },
              h('button', {
                type: 'button',
                class: 'btn btn-primary btn-sm',
                onclick: () => {
                  adminChatInput.value = c.id;
                  formDirty = true;
                  updateConnectionCard();
                  toast('Đã gán Admin Chat ID: ' + c.id + ' ✓');
                },
              }, 'Gán Admin ID'),
              h('button', {
                type: 'button',
                class: 'btn btn-outline btn-sm',
                onclick: () => {
                  groupChatInput.value = c.id;
                  formDirty = true;
                  updateConnectionCard();
                  toast('Đã gán Mã ID Nhóm NV: ' + c.id + ' ✓');
                },
              }, 'Gán Nhóm ID'),
            ),
          )
        ),
      ),
    );
  }

  const fetchIdsBtn = h('button', {
    type: 'button',
    id: 'zalo-fetch-ids',
    class: 'btn btn-outline btn-sm',
    onclick: async () => {
      const { ops } = readFormValues();
      const proxyUrl = safeWebhookUrl(ops.webhookUrl);
      const getUpdatesUrl = resolveGetUpdatesUrl(ops.apiEndpoint, ops.botToken);

      if (!proxyUrl && !getUpdatesUrl) {
        return toast('Hãy nhập API Token Chatbot Zalo (hoặc URL Apps Script Proxy) trước khi lấy mã ID.', true);
      }

      fetchIdsBtn.disabled = true;
      fetchIdsBtn.textContent = '⏳ Đang lấy mã ID…';
      discoveredIdsBox.dataset.mode = 'loading';
      discoveredIdsBox.replaceChildren(
        h('p', { class: 'text-sm text-secondary' },
          proxyUrl
            ? 'Đang gọi Apps Script Proxy lấy danh sách chat từ Chatbot Zalo…'
            : 'Đang kiểm tra getUpdates trực tiếp từ Chatbot Zalo…'),
      );

      try {
        if (proxyUrl) {
          const res = await fetchZaloUpdatesViaProxy({
            webhookUrl: proxyUrl,
            webhookSecret: ops.webhookSecret,
            apiEndpoint: ops.apiEndpoint,
            botToken: ops.botToken,
          });
          if (!res.ok) {
            discoveredIdsBox.dataset.mode = 'error';
            discoveredIdsBox.replaceChildren(
              h('p', { class: 'field-error text-sm' }, res.error || 'Không lấy được danh sách chat từ Proxy.'),
            );
            toast(res.error || 'Lỗi lấy Mã ID từ Proxy', true);
            return;
          }
          if (!res.chats.length) {
            discoveredIdsBox.dataset.mode = 'empty';
            discoveredIdsBox.replaceChildren(
              h('p', { class: 'field-error text-sm' },
                res.error || 'Chưa thấy tin nhắn mới tới Bot. Hãy mở Zalo nhắn 1 tin (VD: "hello") cho Bot rồi bấm "🔍 Lấy mã ID từ Bot" lại.'),
            );
            return;
          }
          renderDiscoveredChats(res.chats, { source: res.source, note: res.note });
          return;
        }

        const res = await fetch(getUpdatesUrl);
        const data = await res.json();
        if (data?.ok === false) {
          discoveredIdsBox.dataset.mode = 'error';
          discoveredIdsBox.replaceChildren(
            h('p', { class: 'field-error text-sm' },
              'Zalo Bot API báo lỗi: ' + (data.description || data.message || 'Không rõ lỗi') + '. Hãy kiểm tra Token hoặc nhắn 1 tin cho Bot rồi thử lại.'),
          );
          return;
        }
        const chats = parseZaloUpdatesPayload(data);
        renderDiscoveredChats(chats, { source: 'direct' });
      } catch (err) {
        if (proxyUrl) {
          discoveredIdsBox.dataset.mode = 'error';
          discoveredIdsBox.replaceChildren(
            h('p', { class: 'field-error text-sm' },
              'Không kết nối được Apps Script Web App Proxy (' + (err?.message || 'lỗi mạng') + '). Kiểm tra lại URL /exec và quyền Deploy "Anyone".'),
          );
        } else {
          discoveredIdsBox.dataset.mode = 'cors-fallback';
          discoveredIdsBox.replaceChildren(
            h('p', { class: 'text-sm text-secondary' },
              'Trình duyệt chặn gọi trực tiếp getUpdates (CORS). Hãy dán URL Apps Script Proxy ở dưới để lấy tự động, hoặc mở tạm link sau rồi dán lại ID: '),
            h('a', { href: getUpdatesUrl, target: '_blank', rel: 'noopener noreferrer', class: 'btn btn-outline btn-sm' },
              '↗ Mở trang lấy Mã ID (getUpdates)'),
          );
        }
      } finally {
        fetchIdsBtn.disabled = false;
        fetchIdsBtn.textContent = '🔍 Lấy mã ID từ Bot';
      }
    },
  }, '🔍 Lấy mã ID từ Bot');

  const modeSelect = h('select', { id: 'zalo-delivery-mode', class: 'input' },
    h('option', { value: 'direct-with-queue' }, 'Gửi ngay qua API / Webhook + Dự phòng hàng đợi Apps Script (khuyên dùng)'),
    h('option', { value: 'webhook' }, 'Chỉ gửi qua Webhook / Apps Script Web App'),
    h('option', { value: 'queue' }, 'Chỉ lưu hàng đợi để Apps Script tự gửi định kỳ'),
  );
  const webhookUrlInput = h('input', {
    type: 'url',
    id: 'zalo-webhook-url',
    name: 'zalo_apps_script_proxy_url',
    class: 'input',
    maxlength: 500,
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'https://script.google.com/macros/s/.../exec',
  });
  const webhookSecretInput = h('input', {
    type: 'password',
    id: 'zalo-webhook-secret',
    name: 'zalo_proxy_secret_key',
    class: 'input',
    maxlength: 128,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'Khóa bảo mật khớp MEDA_WEBHOOK_SECRET (tùy chọn)',
  });
  const relayBadge = h('span', { class: 'status-indicator status-locked flow-hidden', style: 'margin-left: 8px;' }, '✓ Proxy chống CORS đang bật');

  const botNameInput = h('input', { type: 'text', id: 'zalo-bot-name', class: 'input', maxlength: 40, placeholder: 'Mê Đá Bot' });
  const siteUrlInput = h('input', { type: 'url', id: 'zalo-site-url', class: 'input', maxlength: 200, placeholder: location.origin + location.pathname });

  const eventInputs = {};
  const eventBox = h('div', { class: 'zalo-events-grid' },
    EVENT_TOGGLES.map(([key, label]) => {
      const cb = h('input', { type: 'checkbox', checked: true, onchange: () => { formDirty = true; } });
      eventInputs[key] = cb;
      return h('label', { class: 'checkbox-line' }, cb, h('span', {}, label));
    })
  );

  for (const el of [enabledInput, apiTypeSelect, botTokenInput, apiEndpointInput, adminChatInput, groupChatInput, modeSelect, webhookUrlInput, webhookSecretInput, botNameInput, siteUrlInput]) {
    el.addEventListener('input', () => { formDirty = true; updateConnectionCard(); });
    el.addEventListener('change', () => { formDirty = true; updateConnectionCard(); });
  }

  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, '💾 Lưu kết nối API & Mã ID');
  const testBtn = h('button', { type: 'button', class: 'btn btn-accent', onclick: sendTestMessage }, '⚡ Lưu & Gửi tin thử kết nối');
  const configStatus = h('p', { class: 'text-sm text-muted', role: 'status' });

  function readFormValues() {
    const events = {};
    for (const [key] of EVENT_TOGGLES) events[key] = !!eventInputs[key].checked;
    return {
      pub: normalizeZaloPublic({
        enabled: enabledInput.checked,
        botName: botNameInput.value,
        siteUrl: siteUrlInput.value,
        relayUrl: unlockedDocId ? (safeWebhookUrl(webhookUrlInput.value) || '') : publicConfig.relayUrl,
        events,
      }),
      ops: normalizeZaloOperations({
        apiType: apiTypeSelect.value,
        botToken: botTokenInput.value,
        apiEndpoint: apiEndpointInput.value,
        deliveryMode: modeSelect.value,
        webhookUrl: webhookUrlInput.value,
        webhookSecret: webhookSecretInput.value,
        adminChatId: adminChatInput.value,
        groupChatId: groupChatInput.value,
        lastTestedAt: opsConfig.lastTestedAt,
        lastTestError: opsConfig.lastTestError,
      }),
    };
  }

  function updateConnectionCard() {
    const { pub, ops } = readFormValues();
    const hasEndpoint = Boolean(resolveZaloEndpoint(ops.apiEndpoint, ops.botToken));
    const hasProxy = Boolean(safeWebhookUrl(ops.webhookUrl));
    const adminCheck = validateChatId(ops.adminChatId, { required: false, label: 'Admin Chat ID' });
    const groupCheck = validateChatId(ops.groupChatId, { required: false, label: 'Mã ID Nhóm Zalo' });
    const validAdminId = adminCheck.valid ? adminCheck.value : '';
    const validGroupId = groupCheck.valid ? groupCheck.value : '';
    const hasChatId = Boolean(validAdminId || validGroupId);
    const hasInvalidId = !adminCheck.valid || !groupCheck.valid;
    const ready = pub.enabled && !hasInvalidId && ((hasEndpoint && hasChatId) || (hasProxy && hasChatId) || (hasProxy && !ops.adminChatId && !ops.groupChatId && ops.apiType === 'webhook'));

    adminChatError.textContent = adminCheck.valid ? '' : adminCheck.error;
    adminChatError.classList.toggle('flow-hidden', adminCheck.valid);
    groupChatError.textContent = groupCheck.valid ? '' : groupCheck.error;
    groupChatError.classList.toggle('flow-hidden', groupCheck.valid);

    relayBadge.classList.toggle('flow-hidden', !hasProxy);
    if (hasProxy) {
      corsHintBox.classList.add('flow-hidden');
      corsHintBox.replaceChildren();
      if (discoveredIdsBox.dataset.mode === 'cors-fallback') {
        delete discoveredIdsBox.dataset.mode;
        discoveredIdsBox.replaceChildren();
      }
    } else {
      const getUpdatesUrl = resolveGetUpdatesUrl(ops.apiEndpoint, ops.botToken);
      corsHintBox.classList.remove('flow-hidden');
      corsHintBox.replaceChildren(
        h('span', {}, '💡 Khuyên dùng: Dán URL Apps Script Web App (/exec) bên dưới để bỏ qua lỗi CORS trình duyệt khi lấy Mã ID & gửi tin. '),
        getUpdatesUrl && h('a', {
          href: getUpdatesUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          class: 'btn btn-outline btn-sm',
          style: 'margin-left: 6px;',
        }, '↗ Mở trang lấy Mã ID (getUpdates)'),
      );
    }

    let badgeText = '🔴 Chưa nhập API Chatbot Zalo & Mã ID';
    let badgeClass = 'status-failed';
    let detail = 'Nhập API Token của Chatbot Zalo, Mã ID chat (hoặc dán URL Apps Script Proxy) bên dưới để kết nối.';
    if (!pub.enabled) {
      badgeText = '⏸️ Luồng Zalo đang tắt';
      badgeClass = 'status-muted';
      detail = 'Bật lại công tắc bên dưới nếu muốn thông báo tự động gửi qua Chatbot Zalo.';
    } else if (hasInvalidId) {
      badgeText = '⚠️ Mã ID kết nối không hợp lệ';
      badgeClass = 'status-failed';
      detail = !adminCheck.valid ? adminCheck.error : groupCheck.error;
    } else if (ready) {
      badgeText = hasProxy ? '🟢 Sẵn sàng qua Apps Script Proxy' : '🟢 Sẵn sàng kết nối Chatbot Zalo';
      badgeClass = 'status-locked';
      detail = [
        hasProxy ? 'Đã bật Apps Script Proxy (bỏ qua CORS)' : null,
        ops.botToken ? 'Đã nhập API Token' : (hasProxy ? 'Dùng Token tại Apps Script / URL' : null),
        validAdminId ? 'Admin Chat ID: ' + validAdminId : null,
        validGroupId ? 'Nhóm NV: ' + validGroupId : null,
        ops.lastTestedAt ? 'Kiểm tra gần nhất: ' + fmtDateTime(ops.lastTestedAt) : null,
      ].filter(Boolean).join(' · ');
    } else if (hasEndpoint && !hasChatId) {
      badgeText = '🟡 Thiếu Mã ID kết nối (Chat ID)';
      badgeClass = 'status-warning';
      detail = 'Đã có API Chatbot Zalo — hãy bấm "🔍 Lấy mã ID từ Bot" hoặc nhập Admin Chat ID.';
    } else if (hasChatId && !hasEndpoint && !hasProxy) {
      badgeText = '🟡 Thiếu API Token Chatbot Zalo';
      badgeClass = 'status-warning';
      detail = 'Đã có Mã ID (' + (validAdminId || validGroupId) + ') — hãy dán API Token của Bot hoặc URL Apps Script Proxy.';
    }

    connStatusBox.replaceChildren(
      h('div', { class: 'zalo-queue-head' },
        h('strong', {}, 'Trạng thái kết nối Chatbot Zalo'),
        h('span', { class: 'status-indicator ' + badgeClass }, badgeText),
      ),
      h('p', { class: 'text-sm text-secondary', style: 'margin: 6px 0 0;' }, detail),
      ops.lastTestError && h('p', { class: 'field-error text-sm', style: 'margin: 4px 0 0;' }, 'Ghi chú kiểm tra gần nhất: ' + ops.lastTestError),
    );
  }

  function validateConfigForm({ requireAdminId = false } = {}) {
    const { pub, ops } = readFormValues();
    const adminCheck = validateChatId(ops.adminChatId, {
      required: requireAdminId,
      label: 'Admin Chat ID',
    });

    if (!adminCheck.valid) {
      adminChatError.textContent = adminCheck.error;
      adminChatError.classList.remove('flow-hidden');
      configStatus.className = 'field-error text-sm';
      configStatus.textContent = adminCheck.error;
      adminChatInput.focus();
      toast(adminCheck.error, true);
      return null;
    }

    const groupCheck = validateChatId(ops.groupChatId, { required: false, label: 'Mã ID Nhóm Zalo' });
    if (!groupCheck.valid) {
      groupChatError.textContent = groupCheck.error;
      groupChatError.classList.remove('flow-hidden');
      configStatus.className = 'field-error text-sm';
      configStatus.textContent = groupCheck.error;
      groupChatInput.focus();
      toast(groupCheck.error, true);
      return null;
    }

    return { pub, ops };
  }

  function applyFormValues() {
    enabledInput.checked = publicConfig.enabled;
    botNameInput.value = publicConfig.botName;
    siteUrlInput.value = publicConfig.siteUrl || (location.origin + location.pathname);
    for (const [key] of EVENT_TOGGLES) {
      eventInputs[key].checked = publicConfig.events[key] !== false;
    }
    apiTypeSelect.value = opsConfig.apiType;
    botTokenInput.value = opsConfig.botToken;
    apiEndpointInput.value = opsConfig.apiEndpoint || DEFAULT_ZALO_API_ENDPOINT;
    modeSelect.value = opsConfig.deliveryMode;
    webhookUrlInput.value = opsConfig.webhookUrl;
    webhookSecretInput.value = opsConfig.webhookSecret;
    adminChatInput.value = opsConfig.adminChatId;
    groupChatInput.value = opsConfig.groupChatId;
    updateConnectionCard();
  }

  async function persistConfig(showToast = true) {
    if (!unlockedDocId) {
      throw new Error('Khu vực Zalo đang khóa — hãy mở khóa bằng Mã bảo mật trước khi lưu.');
    }
    const { pub, ops } = readFormValues();
    await Promise.all([
      api.saveZaloPublic(pub),
      api.saveZaloVault(unlockedDocId, ops),
    ]);
    publicConfig = pub;
    opsConfig = ops;
    formDirty = false;
    onVaultChange(ops);

    let proxySynced = false;
    let proxySyncError = '';
    if (safeWebhookUrl(ops.webhookUrl)) {
      try {
        const syncRes = await syncZaloConfigToProxy({
          webhookUrl: ops.webhookUrl,
          webhookSecret: ops.webhookSecret,
          apiEndpoint: ops.apiEndpoint,
          botToken: ops.botToken,
          adminChatId: ops.adminChatId,
          groupChatId: ops.groupChatId,
        });
        proxySynced = true;
        if (syncRes?.data?.worker) {
          workerState = {
            ...workerState,
            checkedAt: Date.now(),
            hasBotToken: Boolean(ops.botToken) || workerState.hasBotToken,
            hasChatId: Boolean(ops.adminChatId || ops.groupChatId) || workerState.hasChatId,
            worker: syncRes.data.worker,
            error: '',
          };
        }
      } catch (err) {
        proxySyncError = String(err?.message || err || 'Lỗi đồng bộ Apps Script');
      }
    }
    updateConnectionCard();
    renderWorkerCard();
    if (showToast) {
      if (proxySyncError) {
        toast('Đã lưu trên Firebase, nhưng đồng bộ sang Apps Script lỗi: ' + proxySyncError, true, 5000);
      } else {
        toast(proxySynced ? 'Đã lưu & đồng bộ cấu hình sang Apps Script ✓' : 'Đã lưu API & Mã ID kết nối Zalo ✓');
      }
    }
    return { pub, ops, proxySynced, proxySyncError };
  }

  async function saveConfig(event) {
    event.preventDefault();
    const { pub } = readFormValues();
    if (!validateConfigForm({ requireAdminId: pub.enabled })) {
      return;
    }
    saveBtn.disabled = true;
    configStatus.className = 'text-sm text-muted';
    configStatus.textContent = 'Đang lưu cấu hình API, Mã ID và đồng bộ Apps Script…';
    try {
      const { proxySynced, proxySyncError } = await persistConfig(true);
      if (proxySyncError) {
        configStatus.className = 'field-error text-sm';
        configStatus.textContent = '✓ Đã lưu Vault trên Firebase, nhưng chưa đồng bộ được sang Apps Script: ' + proxySyncError;
      } else {
        configStatus.className = 'text-sm';
        configStatus.textContent = proxySynced
          ? '✓ Đã lưu kết nối API Chatbot Zalo, Mã ID & đồng bộ Apps Script (nhân viên & các tab tự gửi ngay).'
          : '✓ Đã lưu kết nối API Chatbot Zalo & Mã ID thành công.';
      }
    } catch (error) {
      configStatus.className = 'field-error text-sm';
      configStatus.textContent = 'Chưa lưu được cấu hình: ' + (error?.message || 'lỗi');
      toast('Lỗi lưu cấu hình Zalo', true);
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function sendDispatch({ eventType, target, title, text, manual = true }) {
    try {
      const { pub, ops } = readFormValues();
      const res = await dispatchZaloNotification(api, {
        eventType,
        target,
        title,
        text,
        isAdmin: true,
        manual,
        publicConfig: pub,
        opsConfig: ops,
      });
      if (res.skipped) {
        toast('Thông báo bị bỏ qua (' + res.reason + ')', true);
        return res;
      }
      if (res.mode === 'validation-error') {
        toast(res.error || 'Mã ID chat không hợp lệ', true);
        return res;
      }
      if (res.delivered) toast('Đã gửi thẳng qua API / Proxy Zalo ✓');
      else toast('Chưa gửi trực tiếp được — đã giữ trong hàng đợi Chatbot Zalo' + (res.error ? ': ' + res.error : ''), true);
      return res;
    } catch (error) {
      toast('Chưa gửi được tin Zalo: ' + (error?.message || 'lỗi'), true);
      return null;
    }
  }

  async function sendTestMessage() {
    if (!validateConfigForm({ requireAdminId: true })) return;
    testBtn.disabled = true;
    testBtn.textContent = '⏳ Đang gửi tin thử…';
    configStatus.className = 'text-sm text-muted';
    configStatus.textContent = 'Đang lưu cấu hình và gửi tin thử tới Chatbot Zalo…';
    try {
      const { pub, ops } = await persistConfig(false);
      const text = formatZaloMessage('test', { now: Date.now() }, pub);
      const res = await sendDispatch({ eventType: 'test', target: 'admin', title: 'Kiểm tra kết nối Chatbot Zalo', text });
      const patch = {
        ...ops,
        lastTestedAt: Date.now(),
        lastTestError: res?.error ? String(res.error) : '',
      };
      if (unlockedDocId) {
        await api.saveZaloVault(unlockedDocId, patch);
        onVaultChange(patch);
      }
      opsConfig = patch;
      updateConnectionCard();
      if (res?.delivered) {
        configStatus.className = 'text-sm';
        configStatus.textContent = '✓ Đã gửi tin thử tới Admin Chat ID (' + ops.adminChatId + ') thành công!';
      } else {
        configStatus.className = 'field-error text-sm';
        configStatus.textContent = 'Chưa gửi được tin thử: ' + (res?.error || 'Hãy kiểm tra API Token, Admin Chat ID và đảm bảo bạn đã nhắn 1 tin cho Bot trên Zalo.');
      }
    } catch (error) {
      configStatus.className = 'field-error text-sm';
      configStatus.textContent = 'Không gửi được tin thử: ' + (error?.message || 'lỗi');
      toast('Không gửi được tin thử: ' + (error?.message || 'lỗi'), true);
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = '⚡ Lưu & Gửi tin thử kết nối';
    }
  }

  async function sendWindowOpenedNow() {
    const ctx = getContext();
    if (!ctx.config) return toast('Chưa có tuần đang mở.', true);
    const { pub } = readFormValues();
    const text = formatZaloMessage('window-opened', {
      week: ctx.config.week,
      opensAt: ctx.config.opensAtMs ?? Date.now(),
      deadline: ctx.config.deadlineMs ?? Date.parse(ctx.config.deadline),
      per: ctx.config.per || 2,
    }, pub);
    await sendDispatch({
      eventType: 'window-opened',
      target: 'both',
      title: 'Thông báo mở đơn tuần ' + ctx.config.week,
      text,
    });
  }

  async function sendScheduleNow() {
    const ctx = getContext();
    if (!ctx.config) return toast('Chưa có lịch tuần.', true);
    const { pub } = readFormValues();
    const regs = weekRegistrations(ctx.registrations || [], ctx.config);
    const published = isPublished(ctx.schedule, ctx.config);
    const cells = published
      ? ctx.schedule.cells
      : resultToCells(buildSchedule(regs, ctx.config.per || 2).result);
    const text = formatZaloMessage('published', { week: ctx.config.week, cells }, pub);
    await sendDispatch({
      eventType: 'published',
      target: 'both',
      title: (published ? 'Lịch đã công bố' : 'Lịch dự kiến') + ' · Tuần ' + ctx.config.week,
      text,
    });
  }

  async function sendTodayChecklistSummary() {
    const ctx = getContext();
    const today = todayVietnam();
    const todaySubs = (ctx.recentChecklists || []).filter(item => item.date === today);
    const { pub } = readFormValues();
    const text = formatZaloMessage('checklist-summary', { date: today, submissions: todaySubs }, pub);
    await sendDispatch({
      eventType: 'checklist-summary',
      target: 'admin',
      title: 'Tổng hợp checklist ngày ' + today,
      text,
    });
  }

  const customTarget = h('select', { class: 'input', 'aria-label': 'Đích nhận' },
    h('option', { value: 'admin' }, 'Mã ID Admin'),
    h('option', { value: 'group' }, 'Mã ID Nhóm NV'),
    h('option', { value: 'both' }, 'Cả Admin & Nhóm'),
  );
  const customInput = h('textarea', {
    class: 'input', rows: 2, maxlength: 1800,
    placeholder: 'Nhập tin nhắn nhanh gửi qua luồng Chatbot Zalo…',
  });
  const customSendBtn = h('button', {
    type: 'button',
    class: 'btn btn-accent btn-sm',
    onclick: async () => {
      const body = customInput.value.trim();
      if (!body) return toast('Hãy nhập nội dung tin nhắn.', true);
      customSendBtn.disabled = true;
      try {
        await sendDispatch({
          eventType: 'general',
          target: customTarget.value,
          title: 'Thông báo thủ công từ Quản lý',
          text: body,
        });
        customInput.value = '';
      } finally {
        customSendBtn.disabled = false;
      }
    },
  }, 'Gửi ngay qua Zalo');

  const configForm = h('form', { onsubmit: saveConfig, class: 'zalo-config-form' },
    h('label', { class: 'checkbox-line checkbox-strong' }, enabledInput, h('span', {}, 'Bật luồng thông báo qua Chatbot Zalo')),
    h('div', { class: 'zalo-connect-panel' },
      h('h3', { style: 'margin-top: 0;' }, 'Kết nối API Chatbot Zalo & Mã ID'),
      h('div', { class: 'form-row' },
        h('div', { class: 'form-group' }, h('label', { for: 'zalo-api-type' }, 'Kiểu kết nối Bot'), apiTypeSelect),
        h('div', { class: 'form-group' }, h('label', { for: 'zalo-delivery-mode' }, 'Cách thức gửi tin'), modeSelect),
      ),
      h('div', { class: 'form-row' },
        h('div', { class: 'form-group' },
          h('label', { for: 'zalo-bot-token' }, 'API Token của Chatbot Zalo'),
          h('div', { class: 'input-with-action' }, botTokenInput, toggleTokenBtn),
        ),
        h('div', { class: 'form-group' },
          h('label', { for: 'zalo-api-endpoint' }, 'URL API Chatbot Zalo (giữ {TOKEN} hoặc dán URL đầy đủ)'),
          h('div', { class: 'input-with-action' }, apiEndpointInput, resetEndpointBtn),
        ),
      ),
      h('div', { class: 'form-row' },
        h('div', { class: 'form-group' },
          h('label', { for: 'zalo-primary-chat-target' }, 'Mã ID kết nối chính (Admin Chat ID)'),
          h('div', { class: 'input-with-action' }, adminChatInput, fetchIdsBtn),
          adminChatError,
        ),
        h('div', { class: 'form-group' },
          h('label', { for: 'zalo-group-chat-target' }, 'Mã ID Nhóm Zalo nhân viên (tùy chọn)'),
          groupChatInput,
          groupChatError,
        ),
      ),
      discoveredIdsBox,
      corsHintBox,
      h('details', { class: 'zalo-relay-details', open: true },
        h('summary', {}, 'Cấu hình Webhook / Apps Script Web App trung gian', relayBadge),
        h('div', { class: 'form-row', style: 'margin-top: 10px;' },
          h('div', { class: 'form-group' }, h('label', { for: 'zalo-webhook-url' }, 'Webhook Relay URL (Apps Script /exec)'), webhookUrlInput),
          h('div', { class: 'form-group' }, h('label', { for: 'zalo-webhook-secret' }, 'Webhook Secret (MEDA_WEBHOOK_SECRET)'), webhookSecretInput),
        ),
      ),
    ),
    h('div', { class: 'form-row', style: 'margin-top: 12px;' },
      h('div', { class: 'form-group' }, h('label', { for: 'zalo-bot-name' }, 'Tên Bot hiển thị đầu tin nhắn'), botNameInput),
      h('div', { class: 'form-group' }, h('label', { for: 'zalo-site-url' }, 'Link trang web đính kèm'), siteUrlInput),
    ),
    h('p', { class: 'text-sm text-secondary' }, 'Sự kiện tự động đẩy tin vào luồng Zalo:'),
    eventBox,
    h('div', { class: 'form-actions' }, saveBtn, testBtn),
    configStatus,
  );

  const quickActions = h('div', { class: 'zalo-quick-box' },
    h('h3', {}, 'Thao tác gửi nhanh qua luồng Zalo'),
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: sendWindowOpenedNow }, '📢 Báo mở đơn tuần này'),
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: sendScheduleNow }, '📅 Gửi lịch tuần hiện tại'),
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: sendTodayChecklistSummary }, '📋 Gửi tổng hợp checklist hôm nay'),
    ),
    h('div', { class: 'zalo-custom-send' },
      h('div', { class: 'form-row' },
        h('div', { class: 'form-group', style: 'max-width: 190px' }, customTarget),
        h('div', { class: 'form-group' }, customInput),
      ),
      customSendBtn,
    ),
  );

  const queueSummary = h('div', { class: 'zalo-queue-summary' });
  const flushQueueBtn = h('button', {
    type: 'button',
    id: 'zalo-flush-queue-btn',
    class: 'btn btn-accent btn-sm',
    onclick: async () => {
      const { ops } = unlockedDocId ? readFormValues() : { ops: opsConfig };
      const relayUrl = safeWebhookUrl(ops.webhookUrl) || safeWebhookUrl(publicConfig.relayUrl);
      if (!relayUrl) {
        return toast('Chưa có URL Apps Script Proxy (/exec). Hãy mở khóa Zalo, dán URL /exec và bấm Lưu trước.', true, 5000);
      }
      flushQueueBtn.disabled = true;
      flushQueueBtn.textContent = '⏳ Đang xả hàng đợi…';
      try {
        const res = await flushZaloQueueViaRelay(relayUrl, {
          secret: unlockedDocId ? ops.webhookSecret : undefined,
          force: Boolean(unlockedDocId),
        });
        if (!res.ok) {
          toast('Chưa xả được hàng đợi: ' + (res.error || 'lỗi'), true, 5000);
        } else if (res.delivered > 0) {
          toast('Đã gửi ' + res.delivered + ' tin nhắn Zalo thành công ✓');
        } else {
          toast('Không có tin nào gửi thêm được' + (res.error ? ': ' + res.error : ' (kiểm tra lại danh sách chờ).'));
        }
      } catch (err) {
        toast('Lỗi gọi Apps Script Proxy: ' + (err?.message || 'lỗi'), true);
      } finally {
        flushQueueBtn.disabled = false;
        flushQueueBtn.textContent = '⚡ Gửi ngay tất cả tin chờ';
      }
    },
  }, '⚡ Gửi ngay tất cả tin chờ');
  const queueSearchInput = h('input', {
    id: 'zalo-queue-search',
    type: 'search',
    class: 'input',
    placeholder: 'Tìm nhanh tin nhắn Zalo theo tên, sự kiện, nội dung…',
    oninput: () => { queueQuery = queueSearchInput.value.trim().toLowerCase(); renderQueue(); },
  });
  const filterTabs = h('div', { class: 'sub-tabs' },
    [['all', 'Tất cả'], ['queued', 'Chờ gửi'], ['sent', 'Đã gửi'], ['failed', 'Lỗi']].map(([val, label]) =>
      h('button', {
        type: 'button',
        class: 'nav-tab' + (val === statusFilter ? ' active' : ''),
        'data-filter': val,
        onclick: () => {
          statusFilter = val;
          filterTabs.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.filter === val));
          renderQueue();
        },
      }, label)
    )
  );
  const queueList = h('div', { class: 'zalo-queue-list', 'aria-live': 'polite' });

  function itemStatus(item) {
    if (item.status && STATUS_META[item.status]) return item.status;
    if (item.sentAt && !Number.isFinite(item.nextAttemptAt)) return 'sent';
    if (item.attempts > 0 && item.lastError) return 'failed';
    return 'queued';
  }

  function renderQueue() {
    const counts = { queued: 0, sent: 0, failed: 0 };
    for (const item of queueItems) {
      const st = itemStatus(item);
      if (counts[st] !== undefined) counts[st]++;
    }
    queueSummary.replaceChildren(
      h('span', { class: 'summary-tag' }, 'Chờ gửi: ' + counts.queued),
      h('span', { class: 'summary-tag' }, 'Đã gửi: ' + counts.sent),
      h('span', { class: 'summary-tag' }, 'Lỗi: ' + counts.failed),
      (counts.queued > 0 || counts.failed > 0) && flushQueueBtn,
    );

    const visible = queueItems.filter(item => {
      if (statusFilter !== 'all' && itemStatus(item) !== statusFilter) return false;
      if (queueQuery) {
        const text = [item.title, item.eventType, item.preview, item.fullText, item.lastError].join(' ').toLowerCase();
        if (!text.includes(queueQuery)) return false;
      }
      return true;
    });

    if (!visible.length) {
      queueList.replaceChildren(h('p', { class: 'text-secondary' }, 'Chưa có tin nhắn nào trong bộ lọc này.'));
      return;
    }

    queueList.replaceChildren(...visible.map(item => {
      const st = itemStatus(item);
      const stMeta = STATUS_META[st] || STATUS_META.queued;
      const fullText = item.fullText || (Array.isArray(item.parts) && item.parts.length ? item.parts.join('\n') : item.preview) || '';
      const when = item.sentAt ? 'Gửi lúc ' + fmtDateTime(item.sentAt)
        : item.createdAt ? 'Tạo lúc ' + fmtDateTime(item.createdAt)
          : Number.isFinite(item.nextAttemptAt) ? 'Dự kiến ' + fmtDateTime(item.nextAttemptAt) : '';

      const retryBtn = h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm',
        onclick: async () => {
          retryBtn.disabled = true;
          try {
            const parts = splitMessage(fullText);
            const { ops } = readFormValues();
            await api.updateZaloQueueItem(item.id, {
              status: 'queued',
              nextPart: 0,
              attempts: 0,
              lease: null,
              nextAttemptAt: Date.now(),
              lastError: null,
              parts,
            });
            if (ops.deliveryMode !== 'queue') {
              await dispatchZaloNotification(api, {
                eventType: item.eventType || 'general',
                target: item.target || 'admin',
                title: item.title || '',
                text: fullText,
                dedupId: item.id,
                isAdmin: true,
                manual: true,
                publicConfig,
                opsConfig: ops,
              });
            }
            toast('Đã đưa tin vào hàng đợi gửi lại ✓');
          } catch (error) {
            toast('Chưa gửi lại được: ' + (error?.message || 'lỗi'), true);
          } finally {
            retryBtn.disabled = false;
          }
        },
      }, 'Gửi lại');

      const copyBtn = h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(fullText);
            toast('Đã sao chép nội dung tin Zalo ✓');
          } catch {
            toast('Trình duyệt không hỗ trợ sao chép tự động.', true);
          }
        },
      }, 'Sao chép');

      const deleteBtn = h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm btn-danger-outline',
        onclick: async () => {
          try {
            await api.deleteZaloQueueItem(item.id);
            toast('Đã xóa bản ghi hàng đợi.');
          } catch {
            toast('Không xóa được.', true);
          }
        },
      }, 'Xóa');

      return h('div', { class: 'zalo-queue-item' },
        h('div', { class: 'zalo-queue-head' },
          h('strong', {}, item.title || ZALO_EVENT_LABELS[item.eventType] || 'Thông báo Zalo'),
          h('div', { class: 'zalo-badges' },
            h('span', { class: 'summary-tag' }, TARGET_LABELS[item.target] || 'Admin'),
            h('span', { class: 'status-indicator ' + stMeta.cls }, stMeta.label),
          ),
        ),
        when && h('p', { class: 'text-sm text-muted' }, when + (item.attempts ? ' · Thử lại: ' + item.attempts : '')),
        item.lastError && h('p', { class: 'field-error text-sm' }, item.lastError),
        h('details', { class: 'zalo-preview' },
          h('summary', {}, (item.preview || fullText).slice(0, 120) + ((item.preview || fullText).length > 120 ? '…' : '')),
          h('pre', { class: 'zalo-message-pre' }, fullText),
        ),
        h('div', { class: 'form-actions' }, unlockedDocId && retryBtn, copyBtn, deleteBtn),
      );
    }));
  }

  // ---- Giao diện Khóa bảo mật & Đổi mã cho phần cấu hình Zalo ----
  const passcodeInput = h('input', {
    type: 'password',
    id: 'zalo-vault-passcode',
    name: 'zalo_vault_unlock_code',
    class: 'input',
    maxlength: 64,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'Nhập Mã bảo mật để mở khóa…',
  });
  const togglePassBtn = h('button', {
    type: 'button',
    id: 'zalo-toggle-vault-pass',
    class: 'btn btn-outline btn-sm',
    onclick: () => {
      const showing = passcodeInput.type === 'text';
      passcodeInput.type = showing ? 'password' : 'text';
      togglePassBtn.textContent = showing ? '👁️ Hiện' : '🙈 Ẩn';
    },
  }, '👁️ Hiện');
  const unlockBtn = h('button', { type: 'submit', id: 'zalo-vault-unlock-btn', class: 'btn btn-primary' }, '🔓 Mở khóa cấu hình Zalo');
  const lockError = h('p', { id: 'zalo-vault-lock-error', class: 'field-error text-sm', role: 'alert', 'aria-live': 'polite' });

  function stopLockoutTimer() {
    if (lockoutTimer) {
      clearInterval(lockoutTimer);
      lockoutTimer = null;
    }
  }

  function refreshLockoutState() {
    const remainingMs = lockoutUntilMs - Date.now();
    if (remainingMs > 0) {
      const secs = Math.ceil(remainingMs / 1000);
      passcodeInput.disabled = true;
      unlockBtn.disabled = true;
      lockError.textContent = '🚫 Đã nhập sai ' + MAX_FAILED_ATTEMPTS + ' lần liên tiếp. Tạm khóa nhập trong ' + secs + ' giây…';
      if (!lockoutTimer) {
        lockoutTimer = setInterval(() => {
          if (closed) {
            stopLockoutTimer();
            return;
          }
          refreshLockoutState();
        }, 1000);
      }
      return true;
    }
    if (lockoutUntilMs > 0) {
      lockoutUntilMs = 0;
      failedAttempts = 0;
      lockError.textContent = '';
    }
    stopLockoutTimer();
    passcodeInput.disabled = false;
    unlockBtn.disabled = false;
    return false;
  }

  async function handleUnlockSubmit(event) {
    event.preventDefault();
    if (refreshLockoutState()) return;
    const rawCode = passcodeInput.value.trim();
    if (!rawCode) {
      lockError.textContent = 'Vui lòng nhập Mã bảo mật.';
      passcodeInput.focus();
      return;
    }
    unlockBtn.disabled = true;
    unlockBtn.textContent = '⏳ Đang kiểm tra…';
    lockError.textContent = '';
    try {
      const res = await unlockZaloVault(api, rawCode);
      if (!res.ok) {
        failedAttempts++;
        passcodeInput.value = '';
        if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
          lockoutUntilMs = Date.now() + LOCKOUT_DURATION_MS;
          refreshLockoutState();
          toast('Nhập sai quá 5 lần — đã tạm khóa ô nhập 60 giây.', true);
        } else {
          const left = MAX_FAILED_ATTEMPTS - failedAttempts;
          lockError.textContent = (res.error || 'Mã bảo mật không đúng.') + ' (Còn ' + left + ' lần thử trước khi khóa 60 giây).';
          passcodeInput.focus();
        }
        return;
      }

      failedAttempts = 0;
      lockoutUntilMs = 0;
      stopLockoutTimer();
      unlockedDocId = res.docId;
      opsConfig = normalizeZaloOperations(res.ops);
      formDirty = false;
      changePassOpen = false;
      passcodeInput.value = '';
      passcodeInput.type = 'password';
      togglePassBtn.textContent = '👁️ Hiện';
      botTokenInput.type = 'password';
      toggleTokenBtn.textContent = '👁️ Hiện';
      configStatus.textContent = '';
      discoveredIdsBox.replaceChildren();
      delete discoveredIdsBox.dataset.mode;

      onVaultChange(opsConfig);
      applyFormValues();
      renderVaultView();
      renderQueue();
      toast(res.initialized ? 'Đã khởi tạo & mở khóa cấu hình Zalo ✓' : 'Đã mở khóa cấu hình Zalo ✓');
    } catch (error) {
      lockError.textContent = 'Không mở khóa được Vault trên Firestore: ' + (error?.message || 'lỗi quyền truy cập');
      toast('Lỗi mở khóa Vault Zalo', true);
    } finally {
      if (!refreshLockoutState()) {
        unlockBtn.disabled = false;
        unlockBtn.textContent = '🔓 Mở khóa cấu hình Zalo';
      }
    }
  }

  const lockSection = h('section', { id: 'zalo-vault-locked', class: 'zalo-lock-card' },
    h('div', { class: 'zalo-queue-head' },
      h('h3', { style: 'margin: 0;' }, '🔒 Khu vực cấu hình Chatbot Zalo đang được khóa'),
      h('span', { class: 'status-indicator status-locked' }, 'Đã ẩn thông tin nhạy cảm'),
    ),
    h('p', { class: 'text-sm text-secondary', style: 'margin: 8px 0 12px;' },
      'Nhập Mã bảo mật để mở khóa ô API Token, Mã ID chat và thao tác gửi tin. Trạng thái mở khóa chỉ giữ tạm trong bộ nhớ phiên hiện tại (tự khóa khi tải lại trang hoặc đóng tab).'),
    h('form', { onsubmit: handleUnlockSubmit, autocomplete: 'off' },
      h('div', { class: 'form-group' },
        h('label', { for: 'zalo-vault-passcode' }, 'Mã bảo mật Zalo'),
        h('div', { class: 'input-with-action' }, passcodeInput, togglePassBtn, unlockBtn),
      ),
      lockError,
    ),
  );

  const oldPassInput = h('input', {
    type: 'password',
    id: 'zalo-vault-old-pass',
    name: 'zalo_vault_current_code',
    class: 'input',
    maxlength: 64,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'Nhập mã bảo mật hiện tại',
  });
  const newPassInput = h('input', {
    type: 'password',
    id: 'zalo-vault-new-pass',
    name: 'zalo_vault_next_code',
    class: 'input',
    maxlength: 64,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'Mã mới (8–64 ký tự, không khoảng trắng)',
  });
  const confirmPassInput = h('input', {
    type: 'password',
    id: 'zalo-vault-confirm-pass',
    name: 'zalo_vault_confirm_code',
    class: 'input',
    maxlength: 64,
    autocomplete: 'new-password',
    spellcheck: 'false',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    placeholder: 'Nhập lại mã bảo mật mới',
  });
  const changePassStatus = h('p', { id: 'zalo-change-pass-status', class: 'field-error text-sm', role: 'status' });
  const savePassBtn = h('button', { type: 'submit', id: 'zalo-save-new-pass', class: 'btn btn-primary btn-sm' }, '💾 Cập nhật mã bảo mật');

  function wipeSensitiveInputs() {
    botTokenInput.value = '';
    botTokenInput.type = 'password';
    toggleTokenBtn.textContent = '👁️ Hiện';
    adminChatInput.value = '';
    groupChatInput.value = '';
    webhookUrlInput.value = '';
    webhookSecretInput.value = '';
    passcodeInput.value = '';
    passcodeInput.type = 'password';
    togglePassBtn.textContent = '👁️ Hiện';
    oldPassInput.value = '';
    newPassInput.value = '';
    confirmPassInput.value = '';
    customInput.value = '';
    configStatus.textContent = '';
    changePassStatus.textContent = '';
    adminChatError.textContent = '';
    adminChatError.classList.add('flow-hidden');
    groupChatError.textContent = '';
    groupChatError.classList.add('flow-hidden');
    discoveredIdsBox.replaceChildren();
    delete discoveredIdsBox.dataset.mode;
  }

  function lockVaultNow(showFeedback = true) {
    unlockedDocId = null;
    changePassOpen = false;
    formDirty = false;
    opsConfig = normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS);
    wipeSensitiveInputs();
    onVaultChange(null);
    renderVaultView();
    renderQueue();
    if (showFeedback) toast('Đã khóa khu vực Zalo & xóa dữ liệu phiên khỏi RAM 🔒');
  }

  const changePassForm = h('form', {
    id: 'zalo-change-pass-form',
    class: 'zalo-change-pass-card flow-hidden',
    autocomplete: 'off',
    onsubmit: async event => {
      event.preventDefault();
      if (!unlockedDocId) return;
      const oldCode = oldPassInput.value.trim();
      const newCode = newPassInput.value.trim();
      const confirmCode = confirmPassInput.value.trim();
      if (newCode !== confirmCode) {
        changePassStatus.textContent = 'Hai ô Mã bảo mật mới không khớp.';
        confirmPassInput.focus();
        return;
      }
      savePassBtn.disabled = true;
      changePassStatus.textContent = 'Đang cập nhật mã bảo mật và di chuyển cấu hình…';
      try {
        const res = await changeZaloVaultPasscode(api, {
          currentPasscode: oldCode,
          currentDocId: unlockedDocId,
          newPasscode: newCode,
          ops: readFormValues().ops,
        });
        if (!res.ok) {
          changePassStatus.textContent = res.error || 'Không đổi được mã bảo mật.';
          return;
        }
        unlockedDocId = res.docId;
        oldPassInput.value = '';
        newPassInput.value = '';
        confirmPassInput.value = '';
        changePassStatus.textContent = '';
        changePassOpen = false;
        changePassForm.classList.add('flow-hidden');
        toast('Đã đổi mã bảo mật Zalo & bảo toàn cấu hình Bot ✓');
      } catch (error) {
        changePassStatus.textContent = 'Lỗi cập nhật mã: ' + (error?.message || 'lỗi');
        toast('Không đổi được mã bảo mật', true);
      } finally {
        savePassBtn.disabled = false;
      }
    },
  },
  h('h4', { style: 'margin: 0 0 8px;' }, '🔑 Đổi mã bảo mật khu vực Zalo'),
  h('div', { class: 'form-row' },
    h('div', { class: 'form-group' }, h('label', { for: 'zalo-vault-old-pass' }, 'Mã bảo mật hiện tại'), oldPassInput),
    h('div', { class: 'form-group' }, h('label', { for: 'zalo-vault-new-pass' }, 'Mã bảo mật mới'), newPassInput),
    h('div', { class: 'form-group' }, h('label', { for: 'zalo-vault-confirm-pass' }, 'Xác nhận mã mới'), confirmPassInput),
  ),
  changePassStatus,
  h('div', { class: 'form-actions' },
    savePassBtn,
    h('button', {
      type: 'button',
      class: 'btn btn-outline btn-sm',
      onclick: () => {
        changePassOpen = false;
        oldPassInput.value = '';
        newPassInput.value = '';
        confirmPassInput.value = '';
        changePassStatus.textContent = '';
        changePassForm.classList.add('flow-hidden');
      },
    }, 'Hủy'),
  ));

  const lockNowBtn = h('button', {
    type: 'button',
    id: 'zalo-vault-lock-btn',
    class: 'btn btn-outline btn-sm',
    onclick: () => lockVaultNow(true),
  }, '🔒 Khóa ngay');

  const changePassToggleBtn = h('button', {
    type: 'button',
    id: 'zalo-vault-change-btn',
    class: 'btn btn-outline btn-sm',
    onclick: () => {
      changePassOpen = !changePassOpen;
      changePassForm.classList.toggle('flow-hidden', !changePassOpen);
      changePassStatus.textContent = '';
      if (changePassOpen) oldPassInput.focus();
    },
  }, '🔑 Đổi mã bảo mật');

  const unlockedBar = h('div', { id: 'zalo-vault-unlocked-bar', class: 'zalo-unlocked-bar' },
    h('div', { class: 'zalo-chat-meta' },
      h('span', { class: 'status-indicator status-locked' }, '🔓 Đang mở khóa (phiên RAM)'),
      h('small', { class: 'text-secondary' }, 'Tự khóa lại khi tải lại trang hoặc bấm Khóa ngay.'),
    ),
    h('div', { class: 'zalo-chat-actions' }, changePassToggleBtn, lockNowBtn),
  );

  const vaultHost = h('div', { id: 'zalo-vault-host' });

  function renderVaultView() {
    if (!unlockedDocId) {
      vaultHost.replaceChildren(lockSection);
      refreshLockoutState();
      renderWorkerCard();
      return;
    }
    changePassForm.classList.toggle('flow-hidden', !changePassOpen);
    vaultHost.replaceChildren(unlockedBar, changePassForm, connStatusBox, configForm, quickActions);
    renderWorkerCard();
  }

  const guide = h('details', { class: 'zalo-guide' },
    h('summary', {}, 'Hướng dẫn cấu hình Proxy Apps Script & lấy Mã ID Chatbot Zalo'),
    h('ol', { class: 'zalo-guide-steps' },
      h('li', {}, 'Mở Google Apps Script -> dán toàn bộ code trong file scripts/google-form-checklist.gs -> chọn Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).'),
      h('li', {}, 'Sao chép URL kết thúc bằng /exec dán vào ô "Webhook Relay URL (Apps Script /exec)" để trình duyệt gọi qua proxy bỏ qua CORS.'),
      h('li', {}, 'Dán API Token của Chatbot Zalo vào ô Token -> mở Zalo nhắn 1 tin bất kỳ (VD: "hello") cho Bot -> bấm "🔍 Lấy mã ID từ Bot" để gán nhanh Admin Chat ID / Nhóm ID.'),
      h('li', {}, 'Bấm "💾 Lưu kết nối API & Mã ID" rồi "⚡ Lưu & Gửi tin thử kết nối": Apps Script tự kích hoạt chạy ngầm 24/7 mỗi 5 phút (mở/đóng đơn tuần, cảnh báo muộn >30p đầu ca, xả hàng đợi & đồng bộ Google Sheet) ngay cả khi tắt trình duyệt.'),
    ),
  );

  container.replaceChildren(
    pipeline,
    workerCard,
    vaultHost,
    h('h3', {}, 'Hàng đợi & Nhật ký gửi Chatbot Zalo'),
    queueSummary,
    h('div', { class: 'form-group', style: 'margin-bottom: 10px' }, queueSearchInput),
    filterTabs,
    queueList,
    guide,
  );

  renderVaultView();
  renderQueue();

  const stopPublic = api.watchZaloPublic(data => {
    if (closed) return;
    publicConfig = normalizeZaloPublic(data);
    if (unlockedDocId && !formDirty) applyFormValues();
    renderWorkerCard();
    const relayUrl = activeRelayUrl();
    if (relayUrl && relayUrl !== lastCheckedRelayUrl) {
      refreshWorkerStatus({ silent: true });
    }
  }, () => {});

  const stopQueue = api.watchZaloQueue(items => {
    if (closed) return;
    queueItems = items || [];
    renderQueue();
  }, () => {
    if (!closed) queueList.textContent = 'Không tải được hàng đợi Zalo.';
  });

  return () => {
    closed = true;
    stopLockoutTimer();
    unlockedDocId = null;
    wipeSensitiveInputs();
    onVaultChange(null);
    stopPublic();
    stopQueue();
  };
}
