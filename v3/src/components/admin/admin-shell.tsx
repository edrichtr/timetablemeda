'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  AlertTriangle,
  Award,
  Bot,
  CalendarDays,
  ClipboardCheck,
  ClipboardList,
  Home,
  LogOut,
  Menu,
  PackageOpen,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  TrendingUp,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Label } from '@/components/ui/input';
import { KpiCard } from '@/components/ui/kpi-card';
import { Skeleton } from '@/components/ui/skeleton';
import { ThemeToggle } from '@/components/ui/theme-toggle';
import { isLowStockWarning, todayVietnam } from '@/lib/checklist-templates';
import { TIMEZONE, assetPath } from '@/lib/constants';
import { WeekConfig } from '@/lib/cycle';
import { createFirebaseClient, FirebaseApi } from '@/lib/firebase-service';
import { RegistrationRecord, weekRegistrations } from '@/lib/scheduling';
import {
  ChecklistSubmission,
  PerformanceSummaryRow,
  StaffMember,
  monthRange,
  performanceSummaryRows,
} from '@/lib/workforce-report';
import {
  DEFAULT_ZALO_OPERATIONS,
  DEFAULT_ZALO_PUBLIC,
  ZaloOperationsConfig,
  ZaloPublicConfig,
  normalizeZaloOperations,
  normalizeZaloPublic,
  safeWebhookUrl,
} from '@/lib/zalo-flow';
import { cn } from '@/lib/utils';

const panelLoading = () => (
  <div className="space-y-4">
    <Skeleton className="h-32 w-full" />
    <Skeleton className="h-64 w-full" />
  </div>
);

const ScheduleBoard = dynamic(
  () => import('./schedule-board').then(m => m.ScheduleBoard),
  { ssr: false, loading: panelLoading },
);
const ChecklistsPanel = dynamic(
  () => import('./checklists-panel').then(m => m.ChecklistsPanel),
  { ssr: false, loading: panelLoading },
);
const LeaderEvalPanel = dynamic(
  () => import('./leader-eval-panel').then(m => m.LeaderEvalPanel),
  { ssr: false, loading: panelLoading },
);
const PerformancePanel = dynamic(
  () => import('./performance-panel').then(m => m.PerformancePanel),
  { ssr: false, loading: panelLoading },
);
const ZaloPanel = dynamic(
  () => import('./zalo-panel').then(m => m.ZaloPanel),
  { ssr: false, loading: panelLoading },
);
const StaffPanel = dynamic(
  () => import('./staff-panel').then(m => m.StaffPanel),
  { ssr: false, loading: panelLoading },
);

const SIDEBAR_STORAGE_KEY = 'meda_v3_sidebar_collapsed';

type AdminSection = 'schedule' | 'checklists' | 'leader' | 'performance' | 'zalo' | 'staff';

const NAV_ITEMS: Array<{ id: AdminSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'schedule', label: 'Xếp lịch & Mở đơn', icon: CalendarDays },
  { id: 'checklists', label: 'Checklist & Sheet', icon: ClipboardList },
  { id: 'leader', label: 'Đánh giá Leader', icon: ClipboardCheck },
  { id: 'performance', label: 'Hiệu suất tháng', icon: Award },
  { id: 'zalo', label: 'Luồng Zalo 24/7', icon: Bot },
  { id: 'staff', label: 'Nhân sự & Lưu trữ', icon: Users },
];

export function AdminShell() {
  const [api, setApi] = React.useState<FirebaseApi | null>(null);
  const [uid, setUid] = React.useState<string | null>(null);
  const [isAdmin, setIsAdmin] = React.useState<boolean | null>(null);
  const [authError, setAuthError] = React.useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);

  const [loginUser, setLoginUser] = React.useState('');
  const [loginPass, setLoginPass] = React.useState('');
  const [loggingIn, setLoggingIn] = React.useState(false);

  const [section, setSection] = React.useState<AdminSection>('schedule');

  const [config, setConfig] = React.useState<WeekConfig | null>(null);
  const [schedule, setSchedule] = React.useState<{ week?: string; cells?: Record<string, string[]>; at?: number } | null>(null);
  const [registrations, setRegistrations] = React.useState<RegistrationRecord[]>([]);
  const [staff, setStaff] = React.useState<StaffMember[]>([]);
  const [staffLoaded, setStaffLoaded] = React.useState(false);
  const [recentChecklists, setRecentChecklists] = React.useState<ChecklistSubmission[]>([]);
  const [checklistConn, setChecklistConn] = React.useState<Record<string, unknown> | null>(null);
  const [archives, setArchives] = React.useState<Array<Record<string, unknown> & { id: string }>>([]);
  const [zaloPublic, setZaloPublic] = React.useState<ZaloPublicConfig>(() => normalizeZaloPublic(DEFAULT_ZALO_PUBLIC));
  const [zaloOps, setZaloOps] = React.useState<ZaloOperationsConfig>(() => normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS));
  const [perfRows, setPerfRows] = React.useState<PerformanceSummaryRow[]>([]);
  const [emuQuery, setEmuQuery] = React.useState('');
  const lastStaffPublicJsonRef = React.useRef('');

  const recentChecklistsRef = React.useRef<ChecklistSubmission[]>(recentChecklists);
  recentChecklistsRef.current = recentChecklists;

  React.useEffect(() => {
    try {
      setSidebarCollapsed(window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true');
    } catch {
      // Ignore storage access failures
    }
  }, []);

  const toggleSidebar = React.useCallback(() => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage access failures
      }
      return next;
    });
  }, []);

  React.useEffect(() => {
    setEmuQuery(new URLSearchParams(window.location.search).get('emulators') === '1' ? '?emulators=1' : '');
    const client = createFirebaseClient('admin');
    setApi(client);
    let stopRole = () => {};
    let stopData: Array<() => void> = [];

    const stopAuth = client.onAuth(user => {
      stopRole();
      for (const unsub of stopData) unsub();
      stopData = [];

      if (!user || user.isAnonymous) {
        setUid(null);
        setIsAdmin(false);
        setStaffLoaded(false);
        setChecklistConn(null);
        setPerfRows([]);
        return;
      }

      setUid(user.uid);
      stopRole = client.watchRole(
        user.uid,
        roleDoc => {
          const ok = roleDoc.role === 'admin';
          setIsAdmin(ok);
          if (!ok) {
            setAuthError('Tài khoản này chưa được cấp quyền admin trong meda_roles.');
            return;
          }
          setAuthError('');
          stopData = [
            client.watchState<WeekConfig>('config', c => setConfig(c)),
            client.watchState('schedule', s => setSchedule(s as typeof schedule)),
            client.watchStaff(list => {
              setStaff(list);
              setStaffLoaded(true);
            }),
            client.watchRecentChecklists(list => setRecentChecklists(list)),
            client.watchChecklistConnection(conn => setChecklistConn(conn), () => setChecklistConn(null)),
            client.watchArchives(list => setArchives(list)),
            client.watchZaloPublic(pub => setZaloPublic(normalizeZaloPublic(pub))),
          ];
        },
        err => {
          setIsAdmin(false);
          setAuthError(err.message);
        },
      );
    });

    return () => {
      stopAuth();
      stopRole();
      for (const unsub of stopData) unsub();
    };
  }, []);

  React.useEffect(() => {
    if (!api || !isAdmin || !config?.week) {
      setRegistrations([]);
      return;
    }
    return api.watchRoster(config.week, list => setRegistrations(list));
  }, [api, isAdmin, config?.week]);

  React.useEffect(() => {
    if (!api || !isAdmin || !staffLoaded) return;
    const activeList = staff
      .filter(s => s.active !== false)
      .map(s => ({ code: s.code, name: s.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
    const serialized = JSON.stringify(activeList);
    if (serialized === lastStaffPublicJsonRef.current) return;
    lastStaffPublicJsonRef.current = serialized;
    api.saveStaffPublic(activeList).catch(() => {
      // Allow retry if sync failed
      lastStaffPublicJsonRef.current = '';
    });
  }, [api, isAdmin, staff, staffLoaded]);

  const checklistStart = React.useMemo(() => {
    if (!checklistConn || checklistConn.matchingEnabled === false) return null;
    return Number(checklistConn.matchingSince ?? checklistConn.activatedAt) || null;
  }, [checklistConn]);

  React.useEffect(() => {
    if (!api || !isAdmin || staff.length === 0) return;
    let cancelled = false;
    const currentMonth = new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(new Date()).slice(0, 7);
    const range = monthRange(currentMonth);
    if (!range) return;

    api.performance(range)
      .then(data => {
        if (cancelled) return;
        const mergedSubs: ChecklistSubmission[] = [...(data.submissions || [])];
        const knownIds = new Set(mergedSubs.map(s => s.id).filter(Boolean));
        for (const s of recentChecklistsRef.current) {
          if (!s.id || !knownIds.has(s.id)) mergedSubs.push(s);
        }
        const computed = performanceSummaryRows(staff, { ...data, submissions: mergedSubs }, range, checklistStart);
        setPerfRows(computed);
      })
      .catch(() => {
        // Keep fallback value if preloading fails
      });

    return () => {
      cancelled = true;
    };
  }, [api, isAdmin, staff, checklistStart, recentChecklists.length]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!api) return;
    setLoggingIn(true);
    setAuthError('');
    try {
      await api.login(loginUser, loginPass);
      setLoginPass('');
    } catch (err) {
      setAuthError('Đăng nhập thất bại: ' + ((err as Error)?.message || 'sai tài khoản hoặc mật khẩu'));
    } finally {
      setLoggingIn(false);
    }
  };

  // Top 4 SaaS KPI metrics
  const kpis = React.useMemo(() => {
    const today = todayVietnam();
    const lateCount = recentChecklists.filter(c => c.date === today && c.reportType === 'dau_ca' && c.status === 'late').length;
    const lowStockCount = recentChecklists.filter(c => c.date === today && isLowStockWarning(c.lowStockAlert)).length;

    const weekRegs = weekRegistrations(registrations, config);
    const activeStaff = staff.filter(s => s.active);
    const registeredCodes = new Set(weekRegs.map(r => r.employeeCode).filter(Boolean));
    const registeredNames = new Set(weekRegs.map(r => r.name.trim().toLowerCase()));
    const missingRegCount = activeStaff.filter(
      s => !registeredCodes.has(s.code) && !registeredNames.has(s.name.trim().toLowerCase()),
    ).length;

    const scored = perfRows.filter(r => r.score != null);
    const avgScore = scored.length
      ? Math.round(scored.reduce((acc, r) => acc + (r.score || 0), 0) / scored.length)
      : null;

    return { lateCount, lowStockCount, missingRegCount, avgScore };
  }, [recentChecklists, registrations, config, staff, perfRows]);

  if (!isAdmin) {
    return (
      <div className="min-h-dvh flex flex-col bg-[radial-gradient(ellipse_at_top,_var(--color-secondary)_0%,_transparent_65%)]">
        <header className="sticky top-0 z-20 border-b bg-card/90 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
            <div className="flex items-center gap-2.5">
              <img src={assetPath('/me-da.jpg')} alt="Mê Đá" className="h-9 w-9 rounded-xl object-cover border shadow-xs" />
              <span className="font-bold text-sm tracking-tight">Mê Đá · Quản trị viên v3</span>
            </div>
            <div className="flex items-center gap-1.5">
              <ThemeToggle />
              <Button asChild variant="outline" size="sm">
                <Link href={`/${emuQuery}`}>Trang Nhân viên</Link>
              </Button>
            </div>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center px-4 py-10">
          <Card className="w-full max-w-md shadow-xl">
            <CardHeader className="space-y-2 pb-4">
              <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/12 text-primary ring-1 ring-inset ring-primary/15">
                <ShieldCheck className="h-6 w-6" aria-hidden="true" />
              </div>
              <CardTitle className="text-xl">Đăng nhập Quản lý Mê Đá</CardTitle>
              <CardDescription>
                Sử dụng tài khoản quản trị Firebase lichlammeda để xếp lịch kéo-thả, xem hiệu suất và quản lý Zalo 24/7.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleLogin} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="admin-login-user">Tên đăng nhập hoặc Email</Label>
                  <Input
                    id="admin-login-user"
                    type="text"
                    autoComplete="username"
                    value={loginUser}
                    onChange={e => setLoginUser(e.target.value)}
                    placeholder="admin hoặc email quản lý"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="admin-login-pass">Mật khẩu</Label>
                  <Input
                    id="admin-login-pass"
                    type="password"
                    autoComplete="current-password"
                    value={loginPass}
                    onChange={e => setLoginPass(e.target.value)}
                    required
                  />
                </div>
                {authError && (
                  <p role="alert" className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive font-medium">
                    {authError}
                  </p>
                )}
                <Button type="submit" size="lg" className="w-full" disabled={loggingIn || isAdmin === null}>
                  {loggingIn ? 'Đang đăng nhập…' : 'Đăng nhập Dashboard'}
                </Button>
              </form>
            </CardContent>
          </Card>
        </main>
      </div>
    );
  }

  const alertChecklistCount = kpis.lateCount + kpis.lowStockCount;
  const todayStr = todayVietnam();

  return (
    <div className="min-h-dvh flex bg-background">
      {/* Desktop Left Sidebar — sticky flex track eliminates content overlap cleanly */}
      <aside
        aria-label="Menu quản trị"
        className={cn(
          'hidden lg:flex lg:flex-col lg:sticky lg:top-0 lg:h-dvh shrink-0 z-30 border-r bg-card/95 backdrop-blur-sm transition-[width] duration-200',
          sidebarCollapsed ? 'lg:w-20' : 'lg:w-64',
        )}
      >
        <div
          className={cn(
            'flex h-14 items-center border-b shrink-0',
            sidebarCollapsed ? 'justify-center gap-1 px-1.5' : 'justify-between gap-2 px-4',
          )}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={assetPath('/me-da.jpg')}
              alt="Mê Đá"
              className={cn('rounded-xl object-cover border shadow-2xs shrink-0', sidebarCollapsed ? 'h-8 w-8' : 'h-9 w-9')}
            />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="font-bold text-sm tracking-tight truncate">Mê Đá Workspace</div>
                <div className="text-[11px] text-muted-foreground truncate">Điều phối · Văn Khê</div>
              </div>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
            title={sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
            className={cn('shrink-0', sidebarCollapsed ? 'h-7 w-7' : 'h-8 w-8')}
          >
            {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </Button>
        </div>

        <nav className={cn('flex-1 overflow-y-auto space-y-1', sidebarCollapsed ? 'p-2' : 'p-3')}>
          {NAV_ITEMS.map(item => {
            const Icon = item.icon;
            const active = section === item.id;
            const badgeCount =
              item.id === 'checklists'
                ? alertChecklistCount
                : item.id === 'schedule'
                  ? kpis.missingRegCount
                  : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                aria-current={active ? 'page' : undefined}
                title={sidebarCollapsed ? item.label : undefined}
                className={cn(
                  'relative flex w-full items-center rounded-xl py-2.5 text-sm font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  sidebarCollapsed ? 'justify-center px-2' : 'justify-between gap-2.5 px-3',
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:bg-secondary/75 hover:text-foreground',
                )}
              >
                <span className={cn('flex items-center min-w-0', !sidebarCollapsed && 'gap-2.5')}>
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className={cn('truncate', sidebarCollapsed && 'sr-only')}>{item.label}</span>
                </span>
                {badgeCount > 0 && !sidebarCollapsed && (
                  <span
                    className={cn(
                      'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums',
                      active
                        ? 'bg-primary-foreground/20 text-primary-foreground'
                        : item.id === 'checklists'
                          ? 'bg-destructive/15 text-destructive'
                          : 'bg-amber-500/20 text-amber-900 dark:text-amber-200',
                    )}
                  >
                    {badgeCount}
                  </span>
                )}
                {badgeCount > 0 && sidebarCollapsed && (
                  <span
                    aria-hidden="true"
                    className="absolute right-2 top-2 h-2 w-2 rounded-full bg-accent ring-2 ring-card"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className={cn('border-t space-y-2 shrink-0', sidebarCollapsed ? 'p-2' : 'p-3')}>
          <Button
            asChild
            variant="outline"
            className={cn('w-full', sidebarCollapsed ? 'justify-center px-2' : 'justify-start')}
            size="sm"
            title={sidebarCollapsed ? 'Giao diện Nhân viên' : undefined}
          >
            <Link href={`/${emuQuery}`}>
              <Home className="h-4 w-4 shrink-0" />
              <span className={cn(sidebarCollapsed && 'sr-only')}>Giao diện Nhân viên</span>
            </Link>
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={cn(
              'w-full text-destructive hover:bg-destructive/10 hover:text-destructive',
              sidebarCollapsed ? 'justify-center px-2' : 'justify-start',
            )}
            size="sm"
            title={sidebarCollapsed ? `Đăng xuất (${uid?.slice(0, 6)})` : undefined}
            onClick={async () => {
              if (api) {
                await api.logout();
                toast.info('Đã đăng xuất.');
              }
            }}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span className={cn(sidebarCollapsed && 'sr-only')}>Đăng xuất ({uid?.slice(0, 6)})</span>
          </Button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-2 border-b bg-card/90 backdrop-blur-md px-4 lg:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileMenuOpen(o => !o)}
              aria-label="Mở menu quản trị"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
            <h1 className="font-semibold text-base sm:text-lg tracking-tight truncate">
              {NAV_ITEMS.find(n => n.id === section)?.label}
            </h1>
            {config?.week && <Badge variant="outline" className="hidden sm:inline-flex">Tuần {config.week}</Badge>}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Badge variant="secondary" className="hidden md:inline-flex font-mono text-[11px] tabular-nums">
              {todayStr}
            </Badge>
            <ThemeToggle />
            <Button asChild variant="outline" size="sm" className="lg:hidden">
              <Link href={`/${emuQuery}`}>Nhân viên</Link>
            </Button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="border-b bg-card px-4 py-3 space-y-1.5 lg:hidden shadow-md">
            {NAV_ITEMS.map(item => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => { setSection(item.id); setMobileMenuOpen(false); }}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 min-h-11 text-sm font-medium cursor-pointer transition-colors',
                    active ? 'bg-primary text-primary-foreground shadow-xs' : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {item.label}
                </button>
              );
            })}
            <div className="pt-1 border-t">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-start min-h-10 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => api?.logout()}
              >
                <LogOut className="h-4 w-4" />
                Đăng xuất
              </Button>
            </div>
          </div>
        )}

        <main className="flex-1 px-4 py-5 lg:px-6 space-y-5 max-w-7xl w-full min-w-0 mx-auto">
          {/* 4 Top SaaS KPI Cards — hidden on dedicated sub-KPI views to prevent double KPI stacking */}
          {section !== 'performance' && section !== 'leader' && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <KpiCard
                title="Trễ >30p hôm nay"
                value={kpis.lateCount}
                subtitle={kpis.lateCount > 0 ? 'Bấm để kiểm tra phiếu trễ' : 'Đúng mốc 30p đầu ca'}
                icon={<AlertTriangle />}
                tone={kpis.lateCount > 0 ? 'danger' : 'default'}
                onClick={() => setSection('checklists')}
              />

              <KpiCard
                title="Cảnh báo sắp hết NL"
                value={kpis.lowStockCount}
                subtitle={kpis.lowStockCount > 0 ? 'Có mục báo sắp hết/thiếu' : 'Kho nguyên liệu ổn định'}
                icon={<PackageOpen />}
                tone={kpis.lowStockCount > 0 ? 'warning' : 'default'}
                onClick={() => setSection('checklists')}
              />

              <KpiCard
                title="Chưa ĐK tuần hiện tại"
                value={kpis.missingRegCount}
                subtitle={kpis.missingRegCount > 0 ? 'Nhân viên đang hoạt động chưa nộp' : 'Đủ nhân sự đăng ký ca'}
                icon={<UserX />}
                tone={kpis.missingRegCount > 0 ? 'warning' : 'primary'}
                onClick={() => setSection('schedule')}
              />

              <KpiCard
                title="Hiệu suất TB tháng"
                value={kpis.avgScore != null ? `${kpis.avgScore}đ` : '—'}
                subtitle="Xem bảng điểm & KPI tháng"
                icon={<TrendingUp />}
                tone={kpis.avgScore == null ? 'default' : kpis.avgScore >= 80 ? 'success' : kpis.avgScore >= 60 ? 'warning' : 'danger'}
                progress={kpis.avgScore ?? undefined}
                onClick={() => setSection('performance')}
              />
            </div>
          )}

          {api && section === 'schedule' && (
            <ScheduleBoard
              api={api}
              config={config}
              schedule={schedule}
              registrations={registrations}
              staff={staff}
              zaloPublic={zaloPublic}
              zaloOps={zaloOps}
            />
          )}

          {api && section === 'checklists' && (
            <ChecklistsPanel
              api={api}
              submissions={recentChecklists}
              performanceRows={perfRows}
              relayUrl={safeWebhookUrl(zaloOps.webhookUrl) || safeWebhookUrl(zaloPublic.relayUrl) || ''}
              webhookSecret={zaloOps.webhookSecret}
            />
          )}

          {api && section === 'leader' && (
            <LeaderEvalPanel
              api={api}
              config={config}
              schedule={schedule}
              registrations={registrations}
              staff={staff}
              relayUrl={safeWebhookUrl(zaloOps.webhookUrl) || safeWebhookUrl(zaloPublic.relayUrl) || ''}
              webhookSecret={zaloOps.webhookSecret}
            />
          )}

          {api && section === 'performance' && (
            <PerformancePanel
              api={api}
              staff={staff}
              recentSubmissions={recentChecklists}
              zaloPublic={zaloPublic}
              zaloOps={zaloOps}
              onRowsUpdated={setPerfRows}
            />
          )}

          {api && section === 'zalo' && (
            <ZaloPanel
              api={api}
              config={config}
              schedule={schedule}
              registrations={registrations}
              recentChecklists={recentChecklists}
              publicConfig={zaloPublic}
              opsConfig={zaloOps}
              onVaultChange={next => setZaloOps(next ? normalizeZaloOperations(next) : normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS))}
            />
          )}

          {api && section === 'staff' && (
            <StaffPanel api={api} staff={staff} archives={archives} />
          )}
        </main>
      </div>
    </div>
  );
}
