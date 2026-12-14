'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Award,
  Bot,
  CalendarDays,
  ClipboardList,
  Home,
  LogOut,
  Menu,
  PackageOpen,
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
import { ThemeToggle } from '@/components/ui/theme-toggle';
import { isLowStockWarning, todayVietnam } from '@/lib/checklist-templates';
import { assetPath } from '@/lib/constants';
import { WeekConfig } from '@/lib/cycle';
import { createFirebaseClient, FirebaseApi } from '@/lib/firebase-service';
import { RegistrationRecord, weekRegistrations } from '@/lib/scheduling';
import {
  ChecklistSubmission,
  PerformanceSummaryRow,
  StaffMember,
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
import { ScheduleBoard } from './schedule-board';
import { ChecklistsPanel } from './checklists-panel';
import { PerformancePanel } from './performance-panel';
import { ZaloPanel } from './zalo-panel';
import { StaffPanel } from './staff-panel';

type AdminSection = 'schedule' | 'checklists' | 'performance' | 'zalo' | 'staff';

const NAV_ITEMS: Array<{ id: AdminSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'schedule', label: 'Xếp lịch & Mở đơn', icon: CalendarDays },
  { id: 'checklists', label: 'Checklist & Sheet', icon: ClipboardList },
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

  const [loginUser, setLoginUser] = React.useState('');
  const [loginPass, setLoginPass] = React.useState('');
  const [loggingIn, setLoggingIn] = React.useState(false);

  const [section, setSection] = React.useState<AdminSection>('schedule');

  const [config, setConfig] = React.useState<WeekConfig | null>(null);
  const [schedule, setSchedule] = React.useState<{ week?: string; cells?: Record<string, string[]>; at?: number } | null>(null);
  const [registrations, setRegistrations] = React.useState<RegistrationRecord[]>([]);
  const [staff, setStaff] = React.useState<StaffMember[]>([]);
  const [recentChecklists, setRecentChecklists] = React.useState<ChecklistSubmission[]>([]);
  const [archives, setArchives] = React.useState<Array<Record<string, unknown> & { id: string }>>([]);
  const [zaloPublic, setZaloPublic] = React.useState<ZaloPublicConfig>(() => normalizeZaloPublic(DEFAULT_ZALO_PUBLIC));
  const [zaloOps, setZaloOps] = React.useState<ZaloOperationsConfig>(() => normalizeZaloOperations(DEFAULT_ZALO_OPERATIONS));
  const [perfRows, setPerfRows] = React.useState<PerformanceSummaryRow[]>([]);
  const [emuQuery, setEmuQuery] = React.useState('');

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
            client.watchStaff(list => setStaff(list)),
            client.watchRecentChecklists(list => setRecentChecklists(list)),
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
      <div className="min-h-screen flex flex-col">
        <header className="border-b bg-card/85 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
            <div className="flex items-center gap-2.5">
              <img src={assetPath('/me-da.jpg')} alt="Mê Đá" className="h-9 w-9 rounded-lg object-cover border" />
              <span className="font-bold text-sm">Mê Đá · Quản trị viên v3</span>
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
          <Card className="w-full max-w-md shadow-lg">
            <CardHeader>
              <div className="mb-2 inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <CardTitle className="text-xl">Đăng nhập Quản lý Mê Đá</CardTitle>
              <CardDescription>
                Sử dụng tài khoản quản trị Firebase `lichlammeda` để xếp lịch kéo-thả, xem hiệu suất và quản lý Zalo 24/7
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
                {authError && <p className="text-xs text-destructive font-medium">{authError}</p>}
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

  return (
    <div className="min-h-screen flex bg-background">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r bg-card">
        <div className="flex h-15 items-center gap-2.5 border-b px-4">
          <img src={assetPath('/me-da.jpg')} alt="Mê Đá" className="h-9 w-9 rounded-lg object-cover border shrink-0" />
          <div className="min-w-0">
            <div className="font-bold text-sm truncate">Mê Đá Workspace</div>
            <div className="text-[11px] text-muted-foreground truncate">SaaS v3 · Admin</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map(item => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer',
                  active
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t p-3 space-y-2">
          <Button asChild variant="outline" className="w-full justify-start" size="sm">
            <Link href={`/${emuQuery}`}>
              <Home className="h-4 w-4" />
              Giao diện Nhân viên
            </Link>
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full justify-start text-destructive hover:text-destructive"
            size="sm"
            onClick={async () => {
              if (api) {
                await api.logout();
                toast.info('Đã đăng xuất.');
              }
            }}
          >
            <LogOut className="h-4 w-4" />
            Đăng xuất ({uid?.slice(0, 6)})
          </Button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 flex h-15 items-center justify-between gap-2 border-b bg-card/90 backdrop-blur-md px-4 lg:px-6">
          <div className="flex items-center gap-2 min-w-0">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileMenuOpen(o => !o)}
              aria-label="Mở menu quản trị"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
            <h1 className="font-semibold text-base sm:text-lg truncate">
              {NAV_ITEMS.find(n => n.id === section)?.label}
            </h1>
            {config?.week && <Badge variant="outline" className="hidden sm:inline-flex">Tuần {config.week}</Badge>}
          </div>

          <div className="flex items-center gap-1.5">
            <ThemeToggle />
            <Button asChild variant="outline" size="sm" className="lg:hidden">
              <Link href={`/${emuQuery}`}>Nhân viên</Link>
            </Button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="border-b bg-card px-4 py-3 space-y-1 lg:hidden">
            {NAV_ITEMS.map(item => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => { setSection(item.id); setMobileMenuOpen(false); }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium cursor-pointer',
                    section === item.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start text-destructive"
              onClick={() => api?.logout()}
            >
              <LogOut className="h-4 w-4" />
              Đăng xuất
            </Button>
          </div>
        )}

        <main className="flex-1 px-4 py-5 lg:px-6 space-y-5 max-w-7xl w-full mx-auto">
          {/* 4 Top KPI Cards */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card>
              <CardContent className="p-4 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-muted-foreground">Trễ &gt;30p hôm nay</p>
                  <p className="text-2xl font-bold mt-0.5">{kpis.lateCount}</p>
                </div>
                <div className={cn('h-10 w-10 rounded-xl flex items-center justify-center', kpis.lateCount > 0 ? 'bg-destructive/15 text-destructive' : 'bg-secondary text-muted-foreground')}>
                  <AlertTriangle className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-muted-foreground">Cảnh báo sắp hết NL</p>
                  <p className="text-2xl font-bold mt-0.5">{kpis.lowStockCount}</p>
                </div>
                <div className={cn('h-10 w-10 rounded-xl flex items-center justify-center', kpis.lowStockCount > 0 ? 'bg-amber-500/15 text-amber-600' : 'bg-secondary text-muted-foreground')}>
                  <PackageOpen className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-muted-foreground">Chưa ĐK tuần hiện tại</p>
                  <p className="text-2xl font-bold mt-0.5">{kpis.missingRegCount}</p>
                </div>
                <div className="h-10 w-10 rounded-xl bg-secondary text-primary flex items-center justify-center">
                  <UserX className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-muted-foreground">Hiệu suất TB tháng</p>
                  <p className="text-2xl font-bold mt-0.5">{kpis.avgScore != null ? `${kpis.avgScore}đ` : '—'}</p>
                </div>
                <div className="h-10 w-10 rounded-xl bg-primary/12 text-primary flex items-center justify-center">
                  <TrendingUp className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          </div>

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
