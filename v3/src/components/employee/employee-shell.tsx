'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  CalendarPlus,
  ClipboardCheck,
  History,
  Home,
  Shield,
  UserPlus,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ThemeToggle } from '@/components/ui/theme-toggle';
import { SHIFTS, ShiftCode, assetPath } from '@/lib/constants';
import {
  ChecklistTemplate,
  guessCurrentShift,
  normalizeTemplates,
} from '@/lib/checklist-templates';
import { WeekConfig, registrationSettings } from '@/lib/cycle';
import { createFirebaseClient, FirebaseApi } from '@/lib/firebase-service';
import { DEFAULT_ZALO_PUBLIC, ZaloPublicConfig, normalizeZaloPublic } from '@/lib/zalo-flow';
import { cn } from '@/lib/utils';
import { ChecklistDrawer, LocalSubmittedItem } from './checklist-drawer';
import { TodayView } from './today-view';
import { RegistrationView } from './registration-view';
import { HistoryView } from './history-view';

type EmployeeTab = 'today' | 'register' | 'checklist' | 'history';

const PROFILE_KEY = 'meda_v3_emp_profile';
const HISTORY_KEY = 'meda_v3_emp_checklists';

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
  const [zaloPublic, setZaloPublic] = React.useState<ZaloPublicConfig>(() => normalizeZaloPublic(DEFAULT_ZALO_PUBLIC));

  const [employeeName, setEmployeeName] = React.useState('');
  const [employeeCode, setEmployeeCode] = React.useState('');
  const [submittedHistory, setSubmittedHistory] = React.useState<LocalSubmittedItem[]>([]);

  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [drawerTemplateId, setDrawerTemplateId] = React.useState('dau_ca');
  const [drawerShift, setDrawerShift] = React.useState<ShiftCode>('C');
  const [emuQuery, setEmuQuery] = React.useState('');

  React.useEffect(() => {
    setEmuQuery(new URLSearchParams(window.location.search).get('emulators') === '1' ? '?emulators=1' : '');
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
        if (Array.isArray(list)) setSubmittedHistory(list);
      }
    } catch { /* ignore storage errors */ }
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
      ];
    });

    return () => {
      stopAuth();
      stopRole();
      for (const unsub of stopData) unsub();
    };
  }, []);

  const config = React.useMemo(() => registrationSettings(rawConfig), [rawConfig]);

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

  const handleProfileChange = (nextName: string, nextCode: string) => {
    setEmployeeName(nextName);
    setEmployeeCode(nextCode);
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({ name: nextName, employeeCode: nextCode }));
    } catch { /* ignore */ }
  };

  const handleChecklistSubmitted = (entry: LocalSubmittedItem, nextName: string, nextCode: string) => {
    handleProfileChange(nextName, nextCode);
    setSubmittedHistory(prev => {
      const updated = [entry, ...prev].slice(0, 30);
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
      setSubmittedHistory([]);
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
    <div className="min-h-screen pb-24 md:pb-10">
      <header className="sticky top-0 z-30 border-b bg-card/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-2 px-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={assetPath('/me-da.jpg')}
              alt="Mê Đá"
              className="h-9 w-9 rounded-lg object-cover border shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm truncate">Mê Đá · Nhân viên</span>
                {config?.week && (
                  <Badge variant="outline" className="hidden sm:inline-flex text-[10px]">
                    {config.week}
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground truncate">Văn Khê · Ca &amp; Checklist</p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleNextEmployee}
              className="text-xs px-2"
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

        {/* Desktop top tabs */}
        <div className="hidden md:block border-t bg-secondary/35">
          <div className="mx-auto flex max-w-3xl items-center gap-1 px-4 py-1.5">
            {navItems.map(item => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={cn(
                    'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer',
                    active
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:bg-card hover:text-foreground',
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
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
            employeeName={employeeName}
            employeeCode={employeeCode}
            onProfileChange={handleProfileChange}
            submittedHistory={submittedHistory}
            onOpenChecklist={openChecklist}
            onGoRegister={() => setTab('register')}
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
                    className="flex flex-col items-start gap-2 rounded-2xl border bg-background/60 p-4 text-left transition-all hover:border-primary hover:bg-card cursor-pointer"
                  >
                    <div className="flex w-full items-center justify-between">
                      <Badge variant={tpl.reportType === 'dau_ca' ? 'default' : 'secondary'}>
                        {tpl.reportType === 'dau_ca' ? 'Mốc 30p đầu ca' : 'Cuối ca & Kho'}
                      </Badge>
                      <ClipboardCheck className="h-4 w-4 text-primary" />
                    </div>
                    <strong className="text-sm">{tpl.title}</strong>
                    <p className="text-xs text-muted-foreground">{tpl.description}</p>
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
          <HistoryView config={config} myReg={myReg} submittedHistory={submittedHistory} />
        )}
      </main>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav
        aria-label="Menu điều hướng nhân viên"
        className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 backdrop-blur-md pb-safe md:hidden"
      >
        <div className="grid grid-cols-4 h-15">
          {navItems.map(item => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  'flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                  active ? 'text-primary font-semibold' : 'text-muted-foreground',
                )}
              >
                <Icon className={cn('h-5 w-5', active && 'scale-105')} />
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
