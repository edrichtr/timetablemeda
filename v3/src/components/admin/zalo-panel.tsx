'use client';

import * as React from 'react';
import {
  Bot,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Play,
  Power,
  RefreshCw,
  Save,
  Search,
  Send,
  Trash2,
  Unlock,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { WeekConfig } from '@/lib/cycle';
import { buildSchedule, isPublishedSchedule, resultToCells, weekRegistrations, RegistrationRecord } from '@/lib/scheduling';
import { BASE_PATH } from '@/lib/constants';
import { todayVietnam } from '@/lib/checklist-templates';
import type { ChecklistSubmission } from '@/lib/workforce-report';
import {
  DEFAULT_ZALO_API_ENDPOINT,
  DEFAULT_ZALO_OPERATIONS,
  ZALO_EVENT_LABELS,
  ZaloChatCandidate,
  ZaloOperationsConfig,
  ZaloPublicConfig,
  ZaloQueueEntry,
  WorkerStatus,
  controlZaloWorker,
  dispatchZaloNotification,
  fetchZaloUpdatesViaServerOrProxy,
  fetchZaloWorkerStatus,
  flushZaloQueueViaRelay,
  formatZaloMessage,
  normalizeZaloOperations,
  normalizeZaloPublic,
  safeWebhookUrl,
  splitMessage,
  syncZaloConfigToProxy,
  validateChatId,
} from '@/lib/zalo-flow';
import { changeZaloVaultPasscode, unlockZaloVault } from '@/lib/zalo-vault';
import { fmtDateTime } from '@/lib/utils';
import type { FirebaseApi } from '@/lib/firebase-service';

const EVENT_TOGGLES: Array<[keyof ZaloPublicConfig['events'], string]> = [
  ['windowOpened', 'Mở đơn đăng ký tuần mới (tự động Thứ 7)'],
  ['windowClosed', 'Đóng đơn & tổng hợp người chưa đăng ký'],
  ['registrationSaved', 'Nhân viên gửi hoặc cập nhật ca đăng ký'],
  ['schedulePublished', 'Quản lý công bố lịch làm việc tuần'],
  ['checklistSubmitted', 'Nhân viên nộp checklist trên trang'],
  ['checklistMissing', 'Cảnh báo muộn >30p đầu ca & thiếu checklist cuối ca'],
];

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60000;

interface ZaloPanelProps {
  api: FirebaseApi;
  config: WeekConfig | null;
  schedule: { week?: string; cells?: Record<string, string[]> } | null;
  registrations: RegistrationRecord[];
  recentChecklists: ChecklistSubmission[];
  publicConfig: ZaloPublicConfig;
  opsConfig: ZaloOperationsConfig;
  onVaultChange: (ops: ZaloOperationsConfig | null) => void;
}

export function ZaloPanel({
  api,
  config,
  schedule,
  registrations,
  recentChecklists,
  publicConfig,
  opsConfig,
  onVaultChange,
}: ZaloPanelProps) {
  const [queueItems, setQueueItems] = React.useState<ZaloQueueEntry[]>([]);
  const [statusFilter, setStatusFilter] = React.useState<'all' | 'queued' | 'sent' | 'failed'>('all');
  const [queueQuery, setQueueQuery] = React.useState('');

  // Vault lock state held only in React RAM — cleared on refresh/lock
  const [unlockedDocId, setUnlockedDocId] = React.useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = React.useState('');
  const [showPasscode, setShowPasscode] = React.useState(false);
  const [failedAttempts, setFailedAttempts] = React.useState(0);
  const [lockoutUntil, setLockoutUntil] = React.useState(0);
  const [lockoutSeconds, setLockoutSeconds] = React.useState(0);
  const [unlockError, setUnlockError] = React.useState('');
  const [unlocking, setUnlocking] = React.useState(false);

  // Change passcode state
  const [showChangePass, setShowChangePass] = React.useState(false);
  const [oldPass, setOldPass] = React.useState('');
  const [newPass, setNewPass] = React.useState('');
  const [confirmPass, setConfirmPass] = React.useState('');
  const [changingPass, setChangingPass] = React.useState(false);

  // Form state when unlocked
  const [pubDraft, setPubDraft] = React.useState<ZaloPublicConfig>(publicConfig);
  const [opsDraft, setOpsDraft] = React.useState<ZaloOperationsConfig>(opsConfig);
  const [formDirty, setFormDirty] = React.useState(false);
  const [showToken, setShowToken] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);

  // Discovered chats via getUpdates
  const [fetchingIds, setFetchingIds] = React.useState(false);
  const [discoveredChats, setDiscoveredChats] = React.useState<ZaloChatCandidate[]>([]);
  const [fetchIdNote, setFetchIdNote] = React.useState('');

  // Quick custom message
  const [customTarget, setCustomTarget] = React.useState<'admin' | 'group' | 'both'>('admin');
  const [customText, setCustomText] = React.useState('');
  const [sendingCustom, setSendingCustom] = React.useState(false);

  // 24/7 Cloud Worker status
  const [workerLoading, setWorkerLoading] = React.useState(false);
  const [workerData, setWorkerData] = React.useState<{
    checkedAt: number | null;
    hasBotToken: boolean;
    hasChatId: boolean;
    worker: WorkerStatus | null;
    error: string;
  }>({ checkedAt: null, hasBotToken: false, hasChatId: false, worker: null, error: '' });
  const lastAutoCheckedRelayRef = React.useRef('');

  React.useEffect(() => {
    return api.watchZaloQueue(items => setQueueItems(items));
  }, [api]);

  React.useEffect(() => {
    if (!formDirty) {
      setPubDraft(publicConfig);
      if (!unlockedDocId) setOpsDraft(opsConfig);
    }
  }, [publicConfig, opsConfig, formDirty, unlockedDocId]);

  React.useEffect(() => {
    if (!lockoutUntil) {
      setLockoutSeconds(0);
      return;
    }
    const tick = () => {
      const rem = Math.ceil((lockoutUntil - Date.now()) / 1000);
      if (rem <= 0) {
        setLockoutUntil(0);
        setLockoutSeconds(0);
        setFailedAttempts(0);
        setUnlockError('');
      } else {
        setLockoutSeconds(rem);
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [lockoutUntil]);

  const activeRelayUrl = React.useMemo(() => {
    return (unlockedDocId && safeWebhookUrl(opsDraft.webhookUrl))
      || safeWebhookUrl(opsConfig.webhookUrl)
      || safeWebhookUrl(publicConfig.relayUrl)
      || '';
  }, [unlockedDocId, opsDraft.webhookUrl, opsConfig.webhookUrl, publicConfig.relayUrl]);

  const refreshWorker = React.useCallback(async (silent = false) => {
    if (!activeRelayUrl) return;
    lastAutoCheckedRelayRef.current = activeRelayUrl;
    setWorkerLoading(true);
    try {
      const res = await fetchZaloWorkerStatus(activeRelayUrl);
      if (!res.ok) {
        setWorkerData({ checkedAt: Date.now(), hasBotToken: false, hasChatId: false, worker: null, error: res.error || 'Lỗi kiểm tra' });
        if (!silent) toast.error(res.error || 'Chưa kết nối được Worker 24/7');
      } else {
        setWorkerData({ checkedAt: Date.now(), hasBotToken: res.hasBotToken, hasChatId: res.hasChatId, worker: res.worker, error: '' });
      }
    } catch (err) {
      const msg = (err as Error)?.message || 'Lỗi mạng';
      setWorkerData({ checkedAt: Date.now(), hasBotToken: false, hasChatId: false, worker: null, error: msg });
      if (!silent) toast.error(msg);
    } finally {
      setWorkerLoading(false);
    }
  }, [activeRelayUrl]);

  React.useEffect(() => {
    if (activeRelayUrl && activeRelayUrl !== lastAutoCheckedRelayRef.current) {
      refreshWorker(true);
    }
  }, [activeRelayUrl, refreshWorker]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockoutSeconds > 0) return;
    const raw = passcodeInput.trim();
    if (!raw) {
      setUnlockError('Vui lòng nhập Mã bảo mật.');
      return;
    }
    setUnlocking(true);
    setUnlockError('');
    try {
      const res = await unlockZaloVault(api, raw);
      if (!res.ok) {
        const nextAttempts = failedAttempts + 1;
        setFailedAttempts(nextAttempts);
        setPasscodeInput('');
        if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
          setLockoutUntil(Date.now() + LOCKOUT_MS);
          toast.error('Nhập sai quá 5 lần — đã tạm khóa ô nhập 60 giây.');
        } else {
          setUnlockError(`${res.error} (Còn ${MAX_FAILED_ATTEMPTS - nextAttempts} lần thử).`);
        }
        return;
      }
      setFailedAttempts(0);
      setLockoutUntil(0);
      setUnlockedDocId(res.docId);
      setOpsDraft(res.ops);
      setPubDraft(publicConfig);
      setFormDirty(false);
      setPasscodeInput('');
      setShowPasscode(false);
      setShowToken(false);
      onVaultChange(res.ops);
      toast.success(res.initialized ? 'Đã khởi tạo & mở khóa cấu hình Zalo ✓' : 'Đã mở khóa cấu hình Zalo ✓');
    } catch (err) {
      setUnlockError('Không mở khóa được Vault: ' + ((err as Error)?.message || 'lỗi quyền'));
    } finally {
      setUnlocking(false);
    }
  };

  const handleLockNow = () => {
    setUnlockedDocId(null);
    setOpsDraft(normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS));
    setShowToken(false);
    setShowChangePass(false);
    setOldPass('');
    setNewPass('');
    setConfirmPass('');
    setFormDirty(false);
    setDiscoveredChats([]);
    onVaultChange(null);
    toast.success('Đã khóa khu vực Zalo & xóa dữ liệu phiên khỏi RAM 🔒');
  };

  const handleChangePasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockedDocId) return;
    if (newPass.trim() !== confirmPass.trim()) {
      return toast.error('Hai ô Mã bảo mật mới không khớp.');
    }
    setChangingPass(true);
    try {
      const res = await changeZaloVaultPasscode(api, {
        currentPasscode: oldPass,
        currentDocId: unlockedDocId,
        newPasscode: newPass,
        ops: opsDraft,
      });
      if (!res.ok) return toast.error(res.error);
      setUnlockedDocId(res.docId);
      setShowChangePass(false);
      setOldPass('');
      setNewPass('');
      setConfirmPass('');
      toast.success('Đã đổi mã bảo mật Zalo & bảo toàn cấu hình ✓');
    } catch (err) {
      toast.error('Không đổi được mã: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setChangingPass(false);
    }
  };

  const adminCheck = validateChatId(opsDraft.adminChatId, { required: false, label: 'Admin Chat ID' });
  const groupCheck = validateChatId(opsDraft.groupChatId, { required: false, label: 'Mã ID Nhóm Zalo' });

  const persistAll = async (showFeedback = true) => {
    if (!unlockedDocId) throw new Error('Khu vực Zalo đang khóa.');
    const nextPub = normalizeZaloPublic({
      ...pubDraft,
      siteUrl: pubDraft.siteUrl || (window.location.origin + (BASE_PATH ? BASE_PATH + '/' : '/')),
      relayUrl: safeWebhookUrl(opsDraft.webhookUrl) || '',
    });
    const nextOps = normalizeZaloOperations(opsDraft);
    await Promise.all([api.saveZaloPublic(nextPub), api.saveZaloVault(unlockedDocId, nextOps)]);
    setPubDraft(nextPub);
    setOpsDraft(nextOps);
    setFormDirty(false);
    onVaultChange(nextOps);

    let proxySyncError = '';
    let proxySynced = false;
    if (safeWebhookUrl(nextOps.webhookUrl)) {
      try {
        const syncRes = await syncZaloConfigToProxy({
          webhookUrl: nextOps.webhookUrl,
          webhookSecret: nextOps.webhookSecret,
          apiEndpoint: nextOps.apiEndpoint,
          botToken: nextOps.botToken,
          adminChatId: nextOps.adminChatId,
          groupChatId: nextOps.groupChatId,
        });
        proxySynced = true;
        const worker = (syncRes?.data as { worker?: WorkerStatus } | undefined)?.worker;
        if (worker) {
          setWorkerData({
            checkedAt: Date.now(),
            hasBotToken: Boolean(nextOps.botToken),
            hasChatId: Boolean(nextOps.adminChatId || nextOps.groupChatId),
            worker,
            error: '',
          });
        }
      } catch (err) {
        proxySyncError = (err as Error)?.message || 'Lỗi đồng bộ Apps Script';
      }
    }

    if (showFeedback) {
      if (proxySyncError) toast.error('Đã lưu Firebase, nhưng đồng bộ Apps Script lỗi: ' + proxySyncError);
      else toast.success(proxySynced ? 'Đã lưu & đồng bộ cấu hình sang Apps Script 24/7 ✓' : 'Đã lưu cấu hình Zalo ✓');
    }
    return { nextPub, nextOps };
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pubDraft.enabled && !validateChatId(opsDraft.adminChatId, { required: true, label: 'Admin Chat ID' }).valid) {
      return toast.error(validateChatId(opsDraft.adminChatId, { required: true, label: 'Admin Chat ID' }).error);
    }
    if (!groupCheck.valid) return toast.error(groupCheck.error);
    setSaving(true);
    try {
      await persistAll(true);
    } catch (err) {
      toast.error('Lỗi lưu cấu hình: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setSaving(false);
    }
  };

  const handleTestSend = async () => {
    const check = validateChatId(opsDraft.adminChatId, { required: true, label: 'Admin Chat ID' });
    if (!check.valid) return toast.error(check.error);
    setTesting(true);
    try {
      const { nextPub, nextOps } = await persistAll(false);
      const text = formatZaloMessage('test', { now: Date.now() }, nextPub);
      const res = await dispatchZaloNotification(api, {
        eventType: 'test',
        target: 'admin',
        title: 'Kiểm tra kết nối Chatbot Zalo (v3)',
        text,
        isAdmin: true,
        manual: true,
        publicConfig: nextPub,
        opsConfig: nextOps,
      });
      const patch = { ...nextOps, lastTestedAt: Date.now(), lastTestError: res.error || '' };
      if (unlockedDocId) {
        await api.saveZaloVault(unlockedDocId, patch);
        onVaultChange(patch);
      }
      setOpsDraft(patch);
      toast[res.delivered ? 'success' : 'error'](
        res.delivered
          ? `Đã gửi tin thử tới Admin Chat ID (${nextOps.adminChatId}) thành công ✓`
          : `Chưa gửi được tin thử: ${res.error || 'Kiểm tra Token và Chat ID'}`,
      );
    } catch (err) {
      toast.error('Lỗi gửi tin thử: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setTesting(false);
    }
  };

  const handleFetchIds = async () => {
    setFetchingIds(true);
    setFetchIdNote('');
    try {
      const res = await fetchZaloUpdatesViaServerOrProxy({
        webhookUrl: opsDraft.webhookUrl,
        webhookSecret: opsDraft.webhookSecret,
        apiEndpoint: opsDraft.apiEndpoint,
        botToken: opsDraft.botToken,
      });
      if (!res.ok) {
        toast.error(res.error);
        setFetchIdNote(res.error || '');
        setDiscoveredChats([]);
        return;
      }
      setDiscoveredChats(res.chats);
      if (res.chats.length === 1) {
        setOpsDraft(prev => ({ ...prev, adminChatId: res.chats[0].id }));
        setFormDirty(true);
        toast.success(`Đã tự động điền Admin Chat ID: ${res.chats[0].id} ✓`);
      } else if (!res.chats.length) {
        setFetchIdNote(res.error || 'Chưa có tin nhắn tới Bot. Hãy mở Zalo nhắn 1 tin (VD: "hello") rồi thử lại.');
      } else {
        setFetchIdNote(`Tìm thấy ${res.chats.length} cuộc hội thoại — bấm chọn để gán:`);
      }
    } catch (err) {
      toast.error('Lỗi lấy ID: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setFetchingIds(false);
    }
  };

  const handleWorkerControl = async (mode: 'enable' | 'disable' | 'runNow') => {
    if (!activeRelayUrl) return toast.error('Chưa gắn URL Apps Script Proxy (/exec).');
    setWorkerLoading(true);
    try {
      if (!unlockedDocId && mode === 'runNow') {
        const res = await flushZaloQueueViaRelay(activeRelayUrl);
        toast[res.ok ? 'success' : 'error'](
          res.ok ? (res.delivered > 0 ? `Đã gửi ngay ${res.delivered} tin chờ ✓` : 'Không có tin đến hạn chờ gửi.') : (res.error || 'Lỗi xả hàng đợi'),
        );
        await refreshWorker(true);
        return;
      }
      const res = await controlZaloWorker(activeRelayUrl, {
        mode,
        secret: opsDraft.webhookSecret,
        force: mode === 'runNow',
      });
      if (!res.ok) {
        toast.error(res.error || 'Không điều khiển được Worker 24/7');
      } else {
        if (res.worker) setWorkerData(prev => ({ ...prev, checkedAt: Date.now(), worker: res.worker, error: '' }));
        if (mode === 'enable') toast.success('Đã bật Worker tự động 24/7 (mỗi 5 phút) ✓');
        else if (mode === 'disable') toast.info('Đã tạm tắt trigger chạy ngầm 24/7.');
        else toast.success(`Đã xả hàng đợi (${res.flushed?.delivered || 0} tin) & đặt lịch quét nền ✓`);
      }
    } finally {
      setWorkerLoading(false);
    }
  };

  const counts = React.useMemo(() => {
    const out = { queued: 0, sent: 0, failed: 0 };
    for (const item of queueItems) {
      if (item.status === 'sent') out.sent++;
      else if (item.status === 'failed') out.failed++;
      else if (item.status === 'queued') out.queued++;
    }
    return out;
  }, [queueItems]);

  const visibleQueue = React.useMemo(() => {
    return queueItems.filter(item => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (queueQuery) {
        const txt = [item.title, item.eventType, item.preview, item.fullText, item.lastError].join(' ').toLowerCase();
        if (!txt.includes(queueQuery.toLowerCase())) return false;
      }
      return true;
    });
  }, [queueItems, statusFilter, queueQuery]);

  const w = workerData.worker;

  return (
    <div className="space-y-4">
      {/* Live 24/7 Cloud Worker Card (visible even while Vault is locked) */}
      <Card className="border-primary/25">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Bot className="h-4 w-4 text-primary" />
              Tự động chạy ngầm 24/7 (Google Apps Script Cloud)
            </CardTitle>
            {!activeRelayUrl ? (
              <Badge variant="outline">Chưa gắn URL /exec</Badge>
            ) : workerLoading ? (
              <Badge variant="secondary">Đang kiểm tra…</Badge>
            ) : workerData.error ? (
              <Badge variant="destructive">Lỗi kết nối Proxy</Badge>
            ) : w?.enabled ? (
              workerData.hasBotToken && workerData.hasChatId ? (
                <Badge variant="success">Đang chạy 24/7 · Mỗi {w.intervalMinutes || 5} phút</Badge>
              ) : (
                <Badge variant="warning">Worker bật — thiếu Token/ID</Badge>
              )
            ) : (
              <Badge variant="destructive">Worker 24/7 chưa bật</Badge>
            )}
          </div>
          <CardDescription>
            {!activeRelayUrl
              ? 'Mở khóa Zalo bên dưới và dán URL Apps Script Web App (/exec) để hệ thống tự mở/đóng đơn tuần, cảnh báo muộn >30p và xả tin nhắn cả khi tắt máy.'
              : workerData.error
                ? workerData.error
                : w?.enabled
                  ? `Đã chạy ${w.runCount || 0} lượt · Thành công gần nhất: ${fmtDateTime(w.lastOkAt)} · Đã gửi gần nhất: ${w.lastDelivered || 0} tin`
                  : 'Trigger chạy ngầm đang tắt — mở khóa Zalo để bật chạy tự động 24/7.'}
          </CardDescription>
        </CardHeader>
        {activeRelayUrl && (
          <CardContent className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={workerLoading} onClick={() => refreshWorker(false)}>
              <RefreshCw className="h-3.5 w-3.5" />
              Kiểm tra
            </Button>
            <Button type="button" size="sm" variant="accent" disabled={workerLoading} onClick={() => handleWorkerControl('runNow')}>
              <Zap className="h-3.5 w-3.5" />
              Quét &amp; gửi ngay
            </Button>
            {unlockedDocId && (
              <Button
                type="button"
                size="sm"
                variant={w?.enabled ? 'outline' : 'default'}
                disabled={workerLoading}
                onClick={() => handleWorkerControl(w?.enabled ? 'disable' : 'enable')}
              >
                <Power className="h-3.5 w-3.5" />
                {w?.enabled ? 'Tạm tắt 24/7' : 'Bật tự động 24/7'}
              </Button>
            )}
            {w?.lastError && <p className="w-full text-xs text-destructive">Lỗi lượt chạy gần nhất: {w.lastError}</p>}
          </CardContent>
        )}
      </Card>

      {/* Vault Lock / Unlocked Config Area */}
      {!unlockedDocId ? (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Lock className="h-4 w-4 text-primary" />
                Khu vực cấu hình Chatbot Zalo đang được khóa
              </CardTitle>
              <Badge variant="secondary">Bảo mật SHA-256</Badge>
            </div>
            <CardDescription>
              Nhập Mã bảo mật để mở khóa Token, Mã ID chat và thao tác gửi tin. Chỉ lưu tạm trong RAM (tự khóa khi tải lại trang).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleUnlock} autoComplete="off" className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Input
                    type={showPasscode ? 'text' : 'password'}
                    name="zalo_vault_unlock_code_v3"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={passcodeInput}
                    disabled={lockoutSeconds > 0}
                    onChange={e => setPasscodeInput(e.target.value)}
                    placeholder="Nhập Mã bảo mật khu vực Zalo…"
                  />
                </div>
                <Button type="button" variant="outline" onClick={() => setShowPasscode(s => !s)}>
                  {showPasscode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
                <Button type="submit" disabled={unlocking || lockoutSeconds > 0}>
                  <Unlock className="h-4 w-4" />
                  {unlocking ? 'Đang kiểm tra…' : 'Mở khóa'}
                </Button>
              </div>
              {(lockoutSeconds > 0 || unlockError) && (
                <p className="text-xs text-destructive font-medium">
                  {lockoutSeconds > 0
                    ? `Đã nhập sai ${MAX_FAILED_ATTEMPTS} lần liên tiếp. Tạm khóa trong ${lockoutSeconds} giây…`
                    : unlockError}
                </p>
              )}
            </form>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border bg-primary/8 px-4 py-3">
            <div className="flex items-center gap-2 text-xs sm:text-sm">
              <Badge variant="success">Đang mở khóa (phiên RAM)</Badge>
              <span className="text-muted-foreground hidden sm:inline">Tự động khóa lại khi tải lại trang</span>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setShowChangePass(s => !s)}>
                <KeyRound className="h-3.5 w-3.5" />
                Đổi mã bảo mật
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={handleLockNow}>
                <Lock className="h-3.5 w-3.5" />
                Khóa ngay
              </Button>
            </div>
          </div>

          {showChangePass && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Đổi mã bảo mật khu vực Zalo</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleChangePasscode} autoComplete="off" className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder="Mã hiện tại"
                    value={oldPass}
                    onChange={e => setOldPass(e.target.value)}
                    required
                  />
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder="Mã mới (8–64 ký tự)"
                    value={newPass}
                    onChange={e => setNewPass(e.target.value)}
                    required
                  />
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder="Nhập lại mã mới"
                    value={confirmPass}
                    onChange={e => setConfirmPass(e.target.value)}
                    required
                  />
                  <div className="sm:col-span-3 flex gap-2">
                    <Button type="submit" size="sm" disabled={changingPass}>Cập nhật mã</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setShowChangePass(false)}>Hủy</Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Kết nối API Chatbot Zalo &amp; Mã ID</CardTitle>
                  <CardDescription>Gọi qua Apps Script Proxy (/exec) không dính CORS &amp; đồng bộ chạy ngầm 24/7</CardDescription>
                </div>
                <Switch
                  checked={pubDraft.enabled}
                  onCheckedChange={checked => {
                    setFormDirty(true);
                    setPubDraft(prev => ({ ...prev, enabled: checked }));
                  }}
                />
              </div>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveConfig} autoComplete="off" className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label>API Token Chatbot Zalo</Label>
                    <div className="flex gap-1.5">
                      <Input
                        type={showToken ? 'text' : 'password'}
                        name="zalo_bot_token_v3"
                        autoComplete="new-password"
                        spellCheck={false}
                        value={opsDraft.botToken}
                        onChange={e => { setFormDirty(true); setOpsDraft(prev => ({ ...prev, botToken: e.target.value })); }}
                        placeholder="Dán Token Bot Zalo (VD: 123456:ABC...)"
                      />
                      <Button type="button" variant="outline" size="icon" onClick={() => setShowToken(s => !s)}>
                        {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label>URL API Chatbot Zalo</Label>
                    <Input
                      type="url"
                      autoComplete="off"
                      value={opsDraft.apiEndpoint}
                      onChange={e => { setFormDirty(true); setOpsDraft(prev => ({ ...prev, apiEndpoint: e.target.value })); }}
                      placeholder={DEFAULT_ZALO_API_ENDPOINT}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Mã ID chính (Admin Chat ID)</Label>
                    <div className="flex gap-1.5">
                      <Input
                        type="text"
                        name="zalo_primary_chat_v3"
                        autoComplete="new-password"
                        spellCheck={false}
                        value={opsDraft.adminChatId}
                        onChange={e => { setFormDirty(true); setOpsDraft(prev => ({ ...prev, adminChatId: e.target.value })); }}
                        placeholder="Bấm Lấy mã ID từ Bot"
                      />
                      <Button type="button" variant="outline" size="sm" disabled={fetchingIds} onClick={handleFetchIds}>
                        <Search className="h-3.5 w-3.5" />
                        {fetchingIds ? 'Đang lấy…' : 'Lấy ID'}
                      </Button>
                    </div>
                    {!adminCheck.valid && <p className="text-xs text-destructive">{adminCheck.error}</p>}
                  </div>
                  <div className="space-y-1">
                    <Label>Mã ID Nhóm NV (tùy chọn)</Label>
                    <Input
                      type="text"
                      name="zalo_group_chat_v3"
                      autoComplete="new-password"
                      spellCheck={false}
                      value={opsDraft.groupChatId}
                      onChange={e => { setFormDirty(true); setOpsDraft(prev => ({ ...prev, groupChatId: e.target.value })); }}
                      placeholder="Nhập Mã ID nhóm Zalo nhân viên"
                    />
                    {!groupCheck.valid && <p className="text-xs text-destructive">{groupCheck.error}</p>}
                  </div>
                </div>

                {(fetchIdNote || discoveredChats.length > 0) && (
                  <div className="rounded-xl border bg-secondary/40 p-3 space-y-2 text-xs">
                    {fetchIdNote && <p className="font-medium">{fetchIdNote}</p>}
                    {discoveredChats.map(c => (
                      <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
                        <div className="flex items-center gap-2">
                          <strong>{c.name}</strong>
                          <Badge variant="outline">{c.type === 'group' ? 'Nhóm' : 'Cá nhân'}</Badge>
                          <code className="rounded bg-secondary px-1.5 py-0.5">{c.id}</code>
                        </div>
                        <div className="flex gap-1.5">
                          <Button type="button" size="sm" onClick={() => { setFormDirty(true); setOpsDraft(p => ({ ...p, adminChatId: c.id })); }}>
                            Gán Admin ID
                          </Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => { setFormDirty(true); setOpsDraft(p => ({ ...p, groupChatId: c.id })); }}>
                            Gán Nhóm ID
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-xl border bg-secondary/25 p-3">
                  <div className="space-y-1">
                    <Label>URL Apps Script 24/7 (/exec)</Label>
                    <Input
                      type="url"
                      autoComplete="off"
                      value={opsDraft.webhookUrl}
                      onChange={e => { setFormDirty(true); setOpsDraft(prev => ({ ...prev, webhookUrl: e.target.value })); }}
                      placeholder="https://script.google.com/macros/s/.../exec"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Webhook Secret (tùy chọn)</Label>
                    <Input
                      type="password"
                      autoComplete="new-password"
                      value={opsDraft.webhookSecret}
                      onChange={e => { setFormDirty(true); setOpsDraft(prev => ({ ...prev, webhookSecret: e.target.value })); }}
                      placeholder="Khớp MEDA_WEBHOOK_SECRET"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {EVENT_TOGGLES.map(([key, label]) => (
                    <label key={key} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs">
                      <span>{label}</span>
                      <Switch
                        checked={pubDraft.events[key] !== false}
                        onCheckedChange={checked => {
                          setFormDirty(true);
                          setPubDraft(prev => ({ ...prev, events: { ...prev.events, [key]: checked } }));
                        }}
                      />
                    </label>
                  ))}
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={saving}>
                    <Save className="h-4 w-4" />
                    {saving ? 'Đang lưu…' : 'Lưu & Đồng bộ'}
                  </Button>
                  <Button type="button" variant="accent" disabled={testing} onClick={handleTestSend}>
                    <Zap className="h-4 w-4" />
                    {testing ? 'Đang gửi thử…' : 'Lưu & Gửi tin thử'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Thao tác gửi nhanh qua Zalo</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    if (!config) return toast.error('Chưa có tuần đang mở.');
                    const text = formatZaloMessage('window-opened', {
                      week: config.week,
                      opensAt: config.opensAtMs ?? Date.now(),
                      deadline: config.deadlineMs ?? Date.parse(config.deadline),
                      per: config.per || 2,
                    }, pubDraft);
                    const res = await dispatchZaloNotification(api, {
                      eventType: 'window-opened',
                      target: 'both',
                      title: 'Mở đơn tuần ' + config.week,
                      text,
                      isAdmin: true,
                      manual: true,
                      publicConfig: pubDraft,
                      opsConfig: opsDraft,
                    });
                    toast[res.delivered ? 'success' : 'info'](res.delivered ? 'Đã gửi thông báo mở đơn ✓' : 'Đã xếp hàng đợi Zalo');
                  }}
                >
                  Báo mở đơn tuần này
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    if (!config) return toast.error('Chưa có lịch tuần.');
                    const regs = weekRegistrations(registrations, config);
                    const cells = isPublishedSchedule(schedule, config)
                      ? schedule!.cells
                      : resultToCells(buildSchedule(regs, config.per || 2).result);
                    const text = formatZaloMessage('published', { week: config.week, cells }, pubDraft);
                    const res = await dispatchZaloNotification(api, {
                      eventType: 'published',
                      target: 'both',
                      title: 'Lịch tuần ' + config.week,
                      text,
                      isAdmin: true,
                      manual: true,
                      publicConfig: pubDraft,
                      opsConfig: opsDraft,
                    });
                    toast[res.delivered ? 'success' : 'info'](res.delivered ? 'Đã gửi lịch tuần qua Zalo ✓' : 'Đã xếp hàng đợi Zalo');
                  }}
                >
                  Gửi lịch tuần hiện tại
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const today = todayVietnam();
                    const subs = recentChecklists.filter(s => s.date === today);
                    const text = formatZaloMessage('checklist-summary', { date: today, submissions: subs }, pubDraft);
                    const res = await dispatchZaloNotification(api, {
                      eventType: 'checklist-summary',
                      target: 'admin',
                      title: 'Tổng hợp checklist ' + today,
                      text,
                      isAdmin: true,
                      manual: true,
                      publicConfig: pubDraft,
                      opsConfig: opsDraft,
                    });
                    toast[res.delivered ? 'success' : 'info'](res.delivered ? 'Đã gửi tổng hợp checklist hôm nay ✓' : 'Đã xếp hàng đợi Zalo');
                  }}
                >
                  Tổng hợp checklist hôm nay
                </Button>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <select
                  value={customTarget}
                  onChange={e => setCustomTarget(e.target.value as 'admin' | 'group' | 'both')}
                  className="h-10 rounded-lg border border-input bg-card px-3 text-sm sm:w-44"
                >
                  <option value="admin">Admin Chat ID</option>
                  <option value="group">Nhóm NV</option>
                  <option value="both">Cả Admin &amp; Nhóm</option>
                </select>
                <Textarea
                  rows={2}
                  value={customText}
                  onChange={e => setCustomText(e.target.value)}
                  placeholder="Nhập tin nhắn nhanh gửi qua Bot Zalo…"
                  className="flex-1"
                />
                <Button
                  type="button"
                  disabled={sendingCustom}
                  onClick={async () => {
                    if (!customText.trim()) return toast.error('Nhập nội dung tin nhắn.');
                    setSendingCustom(true);
                    try {
                      const res = await dispatchZaloNotification(api, {
                        eventType: 'general',
                        target: customTarget,
                        title: 'Thông báo từ Quản lý',
                        text: customText.trim(),
                        isAdmin: true,
                        manual: true,
                        publicConfig: pubDraft,
                        opsConfig: opsDraft,
                      });
                      setCustomText('');
                      toast[res.delivered ? 'success' : 'info'](res.delivered ? 'Đã gửi tin Zalo ✓' : 'Đã xếp hàng đợi Zalo');
                    } finally {
                      setSendingCustom(false);
                    }
                  }}
                >
                  <Send className="h-4 w-4" />
                  Gửi ngay
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Queue Monitor */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Hàng đợi &amp; Nhật ký Chatbot Zalo</CardTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">Chờ: {counts.queued}</Badge>
              <Badge variant="success">Đã gửi: {counts.sent}</Badge>
              <Badge variant="destructive">Lỗi: {counts.failed}</Badge>
              {(counts.queued > 0 || counts.failed > 0) && activeRelayUrl && (
                <Button type="button" size="sm" variant="accent" onClick={() => handleWorkerControl('runNow')}>
                  <Zap className="h-3.5 w-3.5" />
                  Gửi ngay tất cả tin chờ
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <Input
              type="search"
              value={queueQuery}
              onChange={e => setQueueQuery(e.target.value)}
              placeholder="Tìm tin nhắn theo tiêu đề, sự kiện, nội dung…"
              className="sm:max-w-xs"
            />
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'queued', 'sent', 'failed'] as const).map(st => (
                <Button
                  key={st}
                  type="button"
                  size="sm"
                  variant={statusFilter === st ? 'default' : 'outline'}
                  onClick={() => setStatusFilter(st)}
                >
                  {{ all: 'Tất cả', queued: 'Chờ gửi', sent: 'Đã gửi', failed: 'Lỗi' }[st]}
                </Button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            {visibleQueue.map(item => (
              <div key={item.id} className="rounded-xl border bg-background/50 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-sm">{item.title || ZALO_EVENT_LABELS[item.eventType] || 'Thông báo Zalo'}</strong>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline">{{ admin: 'Admin', group: 'Nhóm NV', both: 'Admin & Nhóm' }[item.target] || 'Admin'}</Badge>
                    <Badge variant={item.status === 'sent' ? 'success' : item.status === 'failed' ? 'destructive' : 'warning'}>
                      {item.status === 'sent' ? 'Đã gửi' : item.status === 'failed' ? 'Lỗi gửi' : 'Chờ gửi'}
                    </Badge>
                  </div>
                </div>
                <div className="text-xs text-muted-foreground">
                  {item.sentAt ? `Gửi lúc ${fmtDateTime(item.sentAt)}` : `Tạo lúc ${fmtDateTime(item.createdAt)}`}
                </div>
                {item.lastError && <p className="text-xs text-destructive">{item.lastError}</p>}
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                    {(item.preview || item.fullText).slice(0, 120)}…
                  </summary>
                  <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-secondary/50 p-2.5 font-sans text-xs">
                    {item.fullText}
                  </pre>
                </details>
                <div className="flex flex-wrap gap-1.5">
                  {unlockedDocId && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        await api.updateZaloQueueItem(item.id, {
                          status: 'queued',
                          nextPart: 0,
                          attempts: 0,
                          lease: null,
                          nextAttemptAt: Date.now(),
                          lastError: null,
                          parts: splitMessage(item.fullText),
                        });
                        await dispatchZaloNotification(api, {
                          eventType: item.eventType || 'general',
                          target: item.target || 'admin',
                          title: item.title,
                          text: item.fullText,
                          dedupId: item.id,
                          isAdmin: true,
                          manual: true,
                          publicConfig: pubDraft,
                          opsConfig: opsDraft,
                        });
                        toast.success('Đã xử lý gửi lại ✓');
                      }}
                    >
                      <Play className="h-3 w-3" />
                      Gửi lại
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      await navigator.clipboard.writeText(item.fullText || '');
                      toast.success('Đã sao chép ✓');
                    }}
                  >
                    <Copy className="h-3 w-3" />
                    Sao chép
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await api.deleteZaloQueueItem(item.id);
                      toast.success('Đã xóa bản ghi.');
                    }}
                  >
                    <Trash2 className="h-3 w-3 text-destructive" />
                  </Button>
                </div>
              </div>
            ))}
            {!visibleQueue.length && (
              <p className="py-6 text-center text-sm text-muted-foreground">Chưa có tin nhắn nào trong bộ lọc này.</p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
