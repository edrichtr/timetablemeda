'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  CalendarPlus,
  ClipboardCheck,
  History,
  Home,
  RefreshCw,
  Shield,
  UserPlus,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { useLiveQuery } from 'dexie-react-hooks';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ThemeToggle } from '@/components/ui/theme-toggle';
import { SHIFTS, ShiftCode, assetPath } from '@/lib/constants';
import {
  ChecklistTemplate,
  guessCurrentShift,
  isLowStockWarning,
  normalizeTemplates,
} from '@/lib/checklist-templates';
import { WeekConfig, registrationSettings } from '@/lib/cycle';
import {
  OfflineHistoryItem,
  OfflineOutboxItem,
  deleteOutboxItem,
  getProfileKey,
  listLocalHistory,
  listPendingOutbox,
  markOutboxError,
  saveLocalHistory,
} from '@/lib/employee-db';
import { createFirebaseClient, FirebaseApi, PublicStaffMember } from '@/lib/firebase-service';
import { ChecklistSubmission } from '@/lib/workforce-report';
import { triggerAutoSheetSync } from '@/lib/sheets-export';
import { DEFAULT_ZALO_PUBLIC, ZaloPublicConfig, dispatchZaloNotification, formatZaloMessage, normalizeZaloPublic } from '@/lib/zalo-flow';
import { cn } from '@/lib/utils';
import { ChecklistDrawer, LocalSubmittedItem } from './checklist-drawer';
import { TodayView } from './today-view';
import { RegistrationView } from './registration-view';
import { HistoryView } from './history-view';

type EmployeeTab = 'today' | 'register' | 'checklist' | 'history';

const PROFILE_KEY = 'meda_v3_emp_profile';
const HISTORY_KEY = 'meda_v3_emp_checklists';

function toLocalSubmittedItem(
  item: ChecklistSubmission & { syncStatus?: 'synced' | 'pending' },
  defaultSyncStatus: 'synced' | 'pending' = 'synced',
): LocalSubmittedItem {
  return {
    id: String(item.id || `local_${item.submittedAt}`),
    templateId: String(item.templateId || 'dau_ca'),
    templateTitle: String(item.templateTitle || 'Checklist'),
    reportType: String(item.reportType || 'dau_ca'),
    employee: String(item.employee || ''),
    matchedCode: item.matchedCode ?? null,
    date: String(item.date || ''),
    shift: String(item.shift || 'C'),
    submittedAt: Number(item.submittedAt || 0),
    status: String(item.status || 'submitted'),
    lateMinutes: Number(item.lateMinutes || 0),
    completed: Number(item.assessment?.completed ?? 0),
    incomplete: Number(item.assessment?.incomplete ?? 0),
    syncStatus: item.syncStatus ?? defaultSyncStatus,
  };
}

function outboxToSubmittedItem(item: OfflineOutboxItem): LocalSubmittedItem {
  const p = item.payload || {};
  const assessment =
    p.assessment && typeof p.assessment === 'object'
      ? (p.assessment as { completed?: number; incomplete?: number })
      : {};
  const submittedAt = Number(p.submittedAt || item.createdAt || Date.now());
  return {
    id: `offline_${submittedAt}`,
    templateId: String(p.templateId || 'dau_ca'),
    templateTitle: String(p.templateTitle || item.templateTitle || 'Checklist'),
    reportType: String(p.reportType || 'dau_ca'),
    employee: String(p.employee || ''),
    matchedCode: typeof p.matchedCode === 'string' ? p.matchedCode : null,
    date: String(p.date || ''),
    shift: String(p.shift || 'C'),
    submittedAt,
    status: String(p.status || 'submitted'),
    lateMinutes: Number(p.lateMinutes || 0),
    completed: Number(assessment.completed ?? 0),
    incomplete: Number(assessment.incomplete ?? 0),
    syncStatus: 'pending',
  };
}

export function EmployeeShell() {
  const [tab, setTab] = React.useState<EmployeeTab>('today');
  const [api, setApi] = React.useState<FirebaseApi | null>(null);
  const [uid, setUid] = React.useState<string | null>(null);
  const [legacyId, setLegacyId] = React.useState<string | null>(null);
  const [authError, setAuthError] = React.useState<string | null>(null);

  const [rawConfig, setRawConfig] = React.useState<WeekConfig | null>(null);
  const [schedule, setSchedule] = React.useState<{ week?: string; cells?: Record<string, Array<string | { name: string; employeeCode?: string }>> } | null>(null);
  const [myReg, setMyReg] = React.useState<Record<string, unknown> | null>(null);
  const [templates, setTemplates] = React.useState<ChecklistTemplate[]>(() => normalizeTemplates(null));
  const [staffPublic, setStaffPublic] = React.useState<PublicStaffMember[]>([]);
  const [zaloPublic, setZaloPublic] = React.useState<ZaloPublicConfig>(() => normalizeZaloPublic(DEFAULT_ZALO_PUBLIC));
  const zaloPublicRef = React.useRef(zaloPublic);
  React.useEffect(() => {
    zaloPublicRef.current = zaloPublic;
  }, [zaloPublic]);

  const [employeeName, setEmployeeName] = React.useState('');
  const [employeeCode, setEmployeeCode] = React.useState('');
  const [sessionHistory, setSessionHistory] = React.useState<LocalSubmittedItem[]>([]);
  const [myServerChecklists, setMyServerChecklists] = React.useState<ChecklistSubmission[]>([]);
  const [isOnline, setIsOnline] = React.useState(true);
  const [syncing, setSyncing] = React.useState(false);
  const syncingRef = React.useRef(false);

  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [drawerTemplateId, setDrawerTemplateId] = React.useState('dau_ca');
  const [drawerShift, setDrawerShift] = React.useState<ShiftCode>('C');
  const [emuQuery, setEmuQuery] = React.useState('');

  React.useEffect(() => {
    setEmuQuery(new URLSearchParams(window.location.search).get('emulators') === '1' ? '?emulators=1' : '');
    setIsOnline(typeof navigator === 'undefined' ? true : navigator.onLine);
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    try {
      const savedProfile = localStorage.getItem(PROFILE_KEY);
      if (savedProfile) {
        const parsed = JSON.parse(savedProfile) as { name?: string; employeeCode?: string };
        if (parsed.name) setEmployeeName(parsed.name);
        if (parsed.employeeCode) setEmployeeCode(parsed.employeeCode);
      }
      const savedHistory = localStorage.getItem(HISTORY_KEY);
      if (savedHistory) {
        const list = JSON.parse(savedHistory) as LocalSubmittedItem[];
        if (Array.isArray(list)) setSessionHistory(list);
      }
    } catch { /* ignore storage errors */ }
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  React.useEffect(() => {
    const client = createFirebaseClient('employee');
    setApi(client);
    let stopRole = () => {};
    let stopData: Array<() => void> = [];

    const stopAuth = client.onAuth(user => {
      stopRole();
      for (const unsub of stopData) unsub();
      stopData = [];

      if (!user) {
        setUid(null);
        client.startEmployee().catch(err => {
          setAuthError('Không kết nối được phiên nhân viên Firebase: ' + (err?.message || 'lỗi mạng'));
        });
        return;
      }

      setAuthError(null);
      setUid(user.uid);
      if (!user.isAnonymous) {
        stopRole = client.watchRole(user.uid, r => setLegacyId(r.legacyRegistrationId || null));
      } else {
        setLegacyId(null);
      }

      stopData = [
        client.watchState<WeekConfig>('config', c => setRawConfig(c)),
        client.watchState('schedule', s => setSchedule(s as typeof schedule)),
        client.watchZaloPublic(pub => setZaloPublic(normalizeZaloPublic(pub))),
        client.watchChecklistTemplates(list => setTemplates(normalizeTemplates(list))),
        client.watchStaffPublic(list => setStaffPublic(list)),
      ];
    });

    return () => {
      stopAuth();
      stopRole();
      for (const unsub of stopData) unsub();
    };
  }, []);

  React.useEffect(() => {
    if (!api || !uid) {
      setMyServerChecklists([]);
      return;
    }
    let stopMyChecklists = api.watchMyChecklists(
      uid,
      list => setMyServerChecklists(list),
      () => { /* Keep Dexie local history when offline */ },
    );
    return () => {
      stopMyChecklists();
      stopMyChecklists = () => {};
    };
  }, [api, uid]);

  const config = React.useMemo(() => registrationSettings(rawConfig), [rawConfig]);

  const effectiveStaffPublic = React.useMemo(() => {
    if (staffPublic.length > 0) return staffPublic;
    if (!schedule?.cells) return [] as PublicStaffMember[];
    const byKey = new Map<string, PublicStaffMember>();
    for (const list of Object.values(schedule.cells)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const name = typeof item === 'string' ? item.trim() : String(item?.name || '').trim();
        const code = typeof item === 'string' ? '' : String(item?.employeeCode || '').trim().toUpperCase();
        if (!name) continue;
        const key = code || `NAME:${name.toLowerCase()}`;
        if (!byKey.has(key)) byKey.set(key, { code, name });
      }
    }
    return [...byKey.values()];
  }, [staffPublic, schedule]);

  React.useEffect(() => {
    if (!api || !uid || !config?.week) {
      setMyReg(null);
      return;
    }
    const targetId = legacyId && legacyId.startsWith(config.week + '_') ? legacyId : `${config.week}_${uid}`;
    return api.watchMine(targetId, reg => {
      setMyReg(reg);
      if (reg && !employeeName && typeof reg.name === 'string') {
        setEmployeeName(reg.name);
        if (typeof reg.employeeCode === 'string') setEmployeeCode(reg.employeeCode);
      }
    });
  }, [api, uid, legacyId, config?.week]);

  const profileKey = React.useMemo(() => getProfileKey(employeeName, employeeCode), [employeeName, employeeCode]);

  const dexieData = useLiveQuery(
    async (): Promise<{ history: OfflineHistoryItem[]; outbox: OfflineOutboxItem[] }> => {
      const [history, outbox] = await Promise.all([
        listLocalHistory(profileKey !== 'anonymous' ? profileKey : undefined, 50),
        listPendingOutbox(),
      ]);
      return { history, outbox };
    },
    [profileKey],
    { history: [] as OfflineHistoryItem[], outbox: [] as OfflineOutboxItem[] },
  );

  const pendingOutbox = dexieData.outbox;
  const pendingCount = pendingOutbox.length;

  const submittedHistory = React.useMemo(() => {
    const byId = new Map<string, LocalSubmittedItem>();
    for (const item of myServerChecklists) {
      const mapped = toLocalSubmittedItem(item, 'synced');
      byId.set(mapped.id, mapped);
    }
    for (const item of sessionHistory) {
      if (!byId.has(item.id)) {
        byId.set(item.id, { ...item, syncStatus: item.syncStatus ?? 'synced' });
      }
    }
    for (const item of dexieData.history) {
      if (profileKey === 'anonymous' && (!uid || item.uid !== uid)) continue;
      const mapped = toLocalSubmittedItem(item, item.syncStatus);
      const existing = byId.get(mapped.id);
      if (!existing || (existing.syncStatus === 'pending' && mapped.syncStatus === 'synced')) {
        byId.set(mapped.id, mapped);
      }
    }
    for (const item of pendingOutbox) {
      const mapped = outboxToSubmittedItem(item);
      byId.set(mapped.id, mapped);
    }

    const syncedServerSignatures = new Set<string>();
    for (const item of byId.values()) {
      if (item.syncStatus !== 'pending' && !item.id.startsWith('offline_')) {
        syncedServerSignatures.add(`${item.submittedAt}|${item.employee}|${item.templateId}|${item.date}|${item.shift}`);
      }
    }

    return Array.from(byId.values())
      .filter(item => {
        if (item.syncStatus !== 'pending' && item.id.startsWith('offline_')) {
          const sig = `${item.submittedAt}|${item.employee}|${item.templateId}|${item.date}|${item.shift}`;
          return !syncedServerSignatures.has(sig);
        }
        return true;
      })
      .sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0))
      .slice(0, 30);
  }, [myServerChecklists, sessionHistory, dexieData.history, pendingOutbox, profileKey, uid]);

  const syncOutboxNow = React.useCallback(async (silent = false) => {
    if (!api || !uid || syncingRef.current) return;
    if (!isOnline) {
      if (!silent) toast.error('Thiết bị đang ngoại tuyến, chưa thể đồng bộ.');
      return;
    }
    syncingRef.current = true;
    setSyncing(true);
    let syncedCount = 0;
    let failedCount = 0;
    try {
      const items = await listPendingOutbox();
      if (!items.length) {
        if (!silent) toast.info('Không có phiếu nào đang chờ đồng bộ.');
        return;
      }
      for (const item of items) {
        try {
          const payload: Record<string, unknown> = { ...item.payload, owner: uid };
          const docId = await api.submitWebChecklist(payload);
          if (item.notifyZalo) {
            const alertText = typeof payload.lowStockAlert === 'string' ? payload.lowStockAlert : '';
            const empName = typeof payload.employee === 'string' ? payload.employee : '';
            const text = formatZaloMessage('checklist', { ...payload, id: docId }, zaloPublicRef.current);
            await dispatchZaloNotification(api, {
              eventType: 'checklist',
              target: alertText && isLowStockWarning(alertText) ? 'both' : 'admin',
              title: `${item.templateTitle} · ${empName}`,
              text,
              dedupId: 'cl_' + docId,
              owner: uid,
              publicConfig: zaloPublicRef.current,
            }).catch(() => ({ delivered: false }));
          }
          const submittedAt = Number(payload.submittedAt || item.createdAt);
          const offlineId = `offline_${submittedAt}`;
          const assessment =
            payload.assessment && typeof payload.assessment === 'object'
              ? (payload.assessment as { completed?: number; incomplete?: number })
              : undefined;
          await saveLocalHistory({
            id: offlineId,
            uid,
            profileKey: item.profileKey,
            templateId: String(payload.templateId || ''),
            templateTitle: String(payload.templateTitle || item.templateTitle),
            reportType: String(payload.reportType || 'dau_ca'),
            employee: String(payload.employee || ''),
            matchedCode: typeof payload.matchedCode === 'string' ? payload.matchedCode : null,
            date: String(payload.date || ''),
            shift: String(payload.shift || 'C'),
            submittedAt,
            status: String(payload.status || 'submitted'),
            lateMinutes: Number(payload.lateMinutes || 0),
            assessment,
            seedingCount: typeof payload.seedingCount === 'number' ? payload.seedingCount : undefined,
            lowStockAlert: typeof payload.lowStockAlert === 'string' ? payload.lowStockAlert : undefined,
            syncStatus: 'synced',
          });
          setSessionHistory(prev => {
            const next = prev.map(entry =>
              entry.id === offlineId ? { ...entry, id: docId, syncStatus: 'synced' as const } : entry,
            );
            try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* ignore */ }
            return next;
          });
          if (item.localId !== undefined) {
            await deleteOutboxItem(item.localId);
          }
          syncedCount++;
        } catch (err) {
          failedCount++;
          if (item.localId !== undefined) {
            await markOutboxError(item.localId, (err as Error)?.message || 'Lỗi đồng bộ');
          }
        }
      }
      if (syncedCount > 0) {
        if (zaloPublicRef.current.relayUrl) {
          void triggerAutoSheetSync(zaloPublicRef.current.relayUrl).catch(() => {});
        }
        toast.success(`Đã đồng bộ ${syncedCount} phiếu checklist lên máy chủ ✓`);
      } else if (!silent && failedCount > 0) {
        toast.error(`Chưa đồng bộ được ${failedCount} phiếu, sẽ thử lại khi mạng ổn định.`);
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [api, uid, isOnline]);

  React.useEffect(() => {
    if (isOnline && api && uid) {
      void syncOutboxNow(true);
    }
  }, [isOnline, api, uid, syncOutboxNow]);

  const handleProfileChange = (nextName: string, nextCode: string) => {
    setEmployeeName(nextName);
    setEmployeeCode(nextCode);
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({ name: nextName, employeeCode: nextCode }));
    } catch { /* ignore */ }
  };

  const handleChecklistSubmitted = (entry: LocalSubmittedItem, nextName: string, nextCode: string) => {
    handleProfileChange(nextName, nextCode);
    setSessionHistory(prev => {
      const updated = [entry, ...prev.filter(p => p.id !== entry.id)].slice(0, 30);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(updated)); } catch { /* ignore */ }
      return updated;
    });
  };

  const openChecklist = (tplId: string, shiftCode: ShiftCode) => {
    setDrawerTemplateId(tplId);
    setDrawerShift(shiftCode);
    setDrawerOpen(true);
  };

  const handleNextEmployee = async () => {
    if (!api) return;
    if (!window.confirm('Chuyển sang phiên mới cho nhân viên tiếp theo trên thiết bị này?')) return;
    try {
      await api.nextEmployee();
      setEmployeeName('');
      setEmployeeCode('');
      setSessionHistory([]);
      setMyServerChecklists([]);
      setMyReg(null);
      localStorage.removeItem(PROFILE_KEY);
      localStorage.removeItem(HISTORY_KEY);
      toast.success('Đã mở phiên mới cho nhân viên tiếp theo ✓');
    } catch (err) {
      toast.error('Chưa chuyển được phiên: ' + ((err as Error)?.message || 'lỗi'));
    }
  };

  const navItems: Array<{ id: EmployeeTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'today', label: 'Hôm nay', icon: Home },
    { id: 'register', label: 'Đăng ký ca', icon: CalendarPlus },
    { id: 'checklist', label: 'Checklist', icon: ClipboardCheck },
    { id: 'history', label: 'Lịch sử', icon: History },
  ];

  return (
    <div className="min-h-dvh pb-28 md:pb-10">
      <header className="sticky top-0 z-30 border-b bg-card/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-2 px-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={assetPath('/me-da.jpg')}
              alt="Mê Đá"
              className="h-9 w-9 rounded-xl object-cover border shadow-2xs shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm tracking-tight truncate">
                  Mê Đá<span className="hidden sm:inline"> · Nhân viên</span>
                </span>
                {config?.week && (
                  <Badge variant="outline" className="hidden sm:inline-flex text-[10px]">
                    {config.week}
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground truncate">
                <span className="hidden sm:inline">Văn Khê · </span>Ca &amp; Checklist
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleNextEmployee}
              className="text-xs px-2.5"
              aria-label="Người tiếp theo"
              title="Dùng khi nhiều nhân viên bấm chung 1 điện thoại/máy tính bảng"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Người tiếp theo</span>
            </Button>
            <ThemeToggle />
            <Button asChild variant="outline" size="sm" className="text-xs px-2.5">
              <Link href={`/admin${emuQuery}`}>
                <Shield className="h-3.5 w-3.5" />
                <span>Quản lý</span>
              </Link>
            </Button>
          </div>
        </div>

        {(!isOnline || pendingCount > 0) && (
          <div className="border-t bg-amber-500/10">
            <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 px-4 py-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {!isOnline ? (
                  <Badge variant="warning" className="text-[11px]">
                    <WifiOff className="h-3 w-3" />
                    Ngoại tuyến{pendingCount > 0 ? ` · ${pendingCount} phiếu chờ` : ''}
                  </Badge>
                ) : (
                  <Badge variant="warning" className="text-[11px]">
                    Chờ đồng bộ ({pendingCount})
                  </Badge>
                )}
              </div>
              {isOnline && pendingCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void syncOutboxNow(false)}
                  disabled={syncing}
                  className="h-7 px-2.5 text-[11px]"
                >
                  <RefreshCw className={cn('h-3 w-3', syncing && 'animate-spin')} />
                  {syncing ? 'Đang đồng bộ…' : 'Đồng bộ ngay'}
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Desktop top tabs */}
        <div className="hidden md:block border-t bg-secondary/40">
          <div className="mx-auto flex max-w-3xl items-center gap-1.5 px-4 py-1.5">
            {navItems.map(item => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    'flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:bg-card hover:text-foreground',
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                  {item.id === 'history' && pendingCount > 0 && (
                    <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white tabular-nums">
                      {pendingCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-5 space-y-4">
        {authError && (
          <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {authError}
          </div>
        )}

        {tab === 'today' && (
          <TodayView
            config={config}
            schedule={schedule}
            templates={templates}
            staffPublic={effectiveStaffPublic}
            employeeName={employeeName}
            employeeCode={employeeCode}
            onProfileChange={handleProfileChange}
            submittedHistory={submittedHistory}
            onOpenChecklist={openChecklist}
            onGoRegister={() => setTab('register')}
            pendingCount={pendingCount}
            onSyncNow={() => void syncOutboxNow(false)}
          />
        )}

        {tab === 'register' && (
          <RegistrationView
            config={config}
            schedule={schedule}
            myReg={myReg}
            uid={uid}
            legacyId={legacyId}
            api={api}
            staffPublic={effectiveStaffPublic}
            employeeName={employeeName}
            employeeCode={employeeCode}
            onProfileChange={handleProfileChange}
            zaloPublic={zaloPublic}
          />
        )}

        {tab === 'checklist' && (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Chọn loại Checklist cần nộp</CardTitle>
                <CardDescription>
                  Mở phiếu trượt từ đáy màn hình — tự điền sẵn tên &amp; ca hiện tại
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {templates.filter(t => t.enabled !== false).map(tpl => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => openChecklist(tpl.id, guessCurrentShift())}
                    className="group flex flex-col items-start gap-2.5 rounded-2xl border bg-background/60 p-4 text-left transition-all duration-150 hover:border-primary/60 hover:bg-card hover:shadow-sm active:scale-[0.99] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="flex w-full items-center justify-between">
                      <Badge variant={tpl.reportType === 'dau_ca' ? 'default' : 'secondary'}>
                        {tpl.reportType === 'dau_ca' ? 'Mốc 30p đầu ca' : 'Cuối ca & Kho'}
                      </Badge>
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
                        <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                      </span>
                    </div>
                    <strong className="text-sm font-semibold text-foreground">{tpl.title}</strong>
                    <p className="text-xs text-muted-foreground leading-relaxed">{tpl.description}</p>
                  </button>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Mở nhanh theo từng ca hôm nay</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {SHIFTS.map(([code, label, time]) => (
                  <Button
                    key={code}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-10 rounded-xl tabular-nums"
                    onClick={() => openChecklist(templates[0]?.id || 'dau_ca', code)}
                  >
                    Ca {label} ({time})
                  </Button>
                ))}
              </CardContent>
            </Card>
          </div>
        )}

        {tab === 'history' && (
          <HistoryView
            config={config}
            myReg={myReg}
            submittedHistory={submittedHistory}
            pendingCount={pendingCount}
            onSyncNow={() => void syncOutboxNow(false)}
            syncing={syncing}
          />
        )}
      </main>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav
        aria-label="Menu điều hướng nhân viên"
        className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 backdrop-blur-lg shadow-[0_-6px_24px_-10px_rgba(44,30,20,0.16)] pb-safe md:hidden"
      >
        <div className="grid grid-cols-4 h-16">
          {navItems.map(item => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(item.id)}
                className={cn(
                  'relative flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  active ? 'text-primary font-semibold' : 'text-muted-foreground font-medium',
                )}
              >
                <span
                  className={cn(
                    'relative inline-flex items-center justify-center rounded-full px-3.5 py-1 transition-all duration-150',
                    active && 'bg-primary/14',
                  )}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  {item.id === 'history' && pendingCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute right-2.5 top-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-card"
                    />
                  )}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <ChecklistDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        templates={templates}
        staffPublic={effectiveStaffPublic}
        initialTemplateId={drawerTemplateId}
        initialShift={drawerShift}
        initialName={employeeName}
        initialCode={employeeCode}
        api={api}
        uid={uid}
        zaloPublic={zaloPublic}
        onSubmitted={handleChecklistSubmitted}
      />
    </div>
  );
}
