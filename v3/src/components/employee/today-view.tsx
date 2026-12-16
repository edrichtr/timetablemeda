'use client';

import * as React from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  ChevronRight,
  Circle,
  ClipboardCheck,
  Clock,
  CloudOff,
  RefreshCw,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { DAY_NAMES, SHIFTS, ShiftCode } from '@/lib/constants';
import {
  CHECKLIST_RULES,
  ChecklistTemplate,
  OPEN_CHECKLIST_GRACE_MINUTES,
  guessCurrentShift,
  guessPreferredReportType,
  shiftDeadlineMs,
  shiftOpenDeadlineMs,
  shiftStartMs,
  todayVietnam,
} from '@/lib/checklist-templates';
import { WeekConfig, formatDeadlineVietnam, formatIsoDate, getNextResetTime, isRegistrationOpen } from '@/lib/cycle';
import { cn, dayDate, fmtCountdown, formatWeekRange } from '@/lib/utils';
import type { PublicStaffMember } from '@/lib/firebase-service';
import type { LocalSubmittedItem } from './checklist-drawer';
import { StaffIdentityFields } from './staff-picker';

interface TodayViewProps {
  config: WeekConfig | null;
  schedule: { week?: string; cells?: Record<string, Array<string | { name: string; employeeCode?: string }>> } | null;
  templates: ChecklistTemplate[];
  staffPublic?: PublicStaffMember[];
  employeeName: string;
  employeeCode: string;
  onProfileChange: (name: string, code: string) => void;
  submittedHistory: LocalSubmittedItem[];
  onOpenChecklist: (templateId: string, shift: ShiftCode) => void;
  onGoRegister: () => void;
  pendingCount?: number;
  onSyncNow?: () => void;
}

const normName = (v: unknown) =>
  String(v || '').trim().normalize('NFC').replace(/\p{Diacritic}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();

function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MĐ';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export function TodayView({
  config,
  schedule,
  templates,
  staffPublic = [],
  employeeName,
  employeeCode,
  onProfileChange,
  submittedHistory,
  onOpenChecklist,
  onGoRegister,
  pendingCount = 0,
  onSyncNow,
}: TodayViewProps) {
  const [nowMs, setNowMs] = React.useState<number | null>(null);
  const [editingProfile, setEditingProfile] = React.useState(!employeeName);

  React.useEffect(() => {
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const ready = nowMs !== null;
  const effectiveMs = nowMs ?? 0;
  const todayIso = ready ? todayVietnam(new Date(effectiveMs)) : '';
  const guessedShift: ShiftCode = ready ? guessCurrentShift(new Date(effectiveMs)) : 'C';

  const todayShifts = React.useMemo(() => {
    if (!ready || !config?.week || !schedule?.cells || schedule.week !== config.week) return [] as ShiftCode[];
    const dayIdx = DAY_NAMES.findIndex((_, i) => formatIsoDate(dayDate(config.week, i)) === todayIso);
    if (dayIdx < 0) return [];
    const codeUpper = employeeCode.trim().toUpperCase();
    const myNorm = normName(employeeName);
    const hits: ShiftCode[] = [];
    for (const [code] of SHIFTS) {
      const list = schedule.cells[dayIdx + code] || [];
      const matched = list.some(item => {
        if (typeof item === 'string') return Boolean(myNorm && normName(item) === myNorm);
        return (codeUpper && item.employeeCode === codeUpper) || (myNorm && normName(item.name) === myNorm);
      });
      if (matched) hits.push(code);
    }
    return hits;
  }, [ready, config?.week, schedule, todayIso, employeeCode, employeeName]);

  const activeShift: ShiftCode = todayShifts[0] || guessedShift;
  const shiftInfo = SHIFTS.find(([c]) => c === activeShift) || SHIFTS[0];
  const myCodeUpper = employeeCode.trim().toUpperCase();
  const myNorm = normName(employeeName);
  const matchesMe = (s: LocalSubmittedItem) => {
    if (!myNorm && !myCodeUpper) return s.syncStatus !== 'pending';
    if (myCodeUpper && s.matchedCode) return s.matchedCode.toUpperCase() === myCodeUpper;
    return myNorm ? normName(s.employee) === myNorm : false;
  };
  const openSubmittedToday = ready && submittedHistory.some(
    s => s.date === todayIso && s.shift === activeShift && s.reportType === 'dau_ca' && matchesMe(s),
  );
  const closeSubmittedToday = ready && submittedHistory.some(
    s => s.date === todayIso && s.shift === activeShift && s.reportType !== 'dau_ca' && matchesMe(s),
  );

  const openStart = ready ? shiftStartMs(todayIso, activeShift) : null;
  const openDue = ready ? shiftOpenDeadlineMs(todayIso, activeShift, OPEN_CHECKLIST_GRACE_MINUTES) : null;
  const shiftEnd = ready ? shiftDeadlineMs(todayIso, activeShift) : null;
  const preferredReport = openSubmittedToday
    ? 'cuoi_ca'
    : ready
      ? guessPreferredReportType(new Date(effectiveMs), activeShift)
      : 'dau_ca';

  const preferredTpl = templates.find(t => t.reportType === preferredReport && t.enabled !== false)
    || templates[0];
  const secondaryTpl = templates.find(t => t.id !== preferredTpl?.id && t.enabled !== false) || null;

  const isBeforeShift = ready && openStart != null && effectiveMs < openStart;
  const isInGrace = ready && openStart != null && openDue != null && effectiveMs >= openStart && effectiveMs <= openDue;
  const isOverdueOpen = ready && openDue != null && shiftEnd != null && effectiveMs > openDue && effectiveMs <= shiftEnd + 2 * 3600000 && !openSubmittedToday;

  const regOpen = ready ? isRegistrationOpen(config, effectiveMs) : !config?.locked;
  const nextReset = ready ? getNextResetTime(new Date(effectiveMs), config?.autoSchedule) : null;
  const graceProgressPct =
    isInGrace && openDue != null
      ? Math.max(0, Math.min(100, ((openDue - effectiveMs) / (OPEN_CHECKLIST_GRACE_MINUTES * 60000)) * 100))
      : 0;

  return (
    <div className="space-y-4">
      <Card className="border-primary/25 bg-gradient-to-br from-card via-card to-secondary/40">
        <CardHeader className="pb-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <CardDescription className="flex items-center gap-1.5 text-xs font-semibold text-primary whitespace-nowrap">
              <CalendarCheck className="h-3.5 w-3.5 shrink-0" />
              <span className="tabular-nums">{todayIso ? `Hôm nay · ${todayIso}` : 'Hôm nay'}</span>
            </CardDescription>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditingProfile(v => !v)}
              className="shrink-0 h-8 px-2.5 text-xs"
            >
              <UserCheck className="h-3.5 w-3.5" />
              {employeeName ? 'Đổi tên' : 'Nhập tên'}
            </Button>
          </div>
          <div className="flex items-center gap-3 min-w-0">
            <div
              aria-hidden="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground font-bold text-sm shadow-xs"
            >
              {initialsFromName(employeeName)}
            </div>
            <CardTitle className="text-lg sm:text-xl leading-snug text-balance min-w-0">
              {employeeName ? `Chào ${employeeName}` : 'Chào bạn đến ca Mê Đá'}
            </CardTitle>
          </div>
        </CardHeader>

        <CardContent className="space-y-3.5">
          {editingProfile && (
            <div className="rounded-xl border bg-background/80 p-3.5">
              <StaffIdentityFields
                staff={staffPublic}
                nameId="today-emp-name"
                codeId="today-emp-code"
                nameLabel="Tên của bạn"
                codeLabel="Mã NV (nếu có)"
                namePlaceholder="Chọn hoặc nhập VD: Nguyễn Thảo Vy"
                nameMaxLength={30}
                nameValue={employeeName}
                codeValue={employeeCode}
                required={false}
                onChange={onProfileChange}
              />
            </div>
          )}

          <div className="rounded-xl border border-border/75 bg-secondary/45 dark:bg-secondary/55 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/14 text-primary font-bold text-xs">
                  {shiftInfo[0]}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">
                    {todayShifts.length ? `Ca được xếp hôm nay: ${shiftInfo[1]}` : `Ca hiện tại: ${shiftInfo[1]}`}
                  </div>
                  <div className="text-xs text-muted-foreground tabular-nums">Khung giờ {shiftInfo[2]}</div>
                </div>
              </div>

              {openSubmittedToday ? (
                <Badge variant="success">
                  <CheckCircle2 className="h-3 w-3" />
                  Đã nộp đầu ca
                </Badge>
              ) : isOverdueOpen ? (
                <Badge variant="destructive" className="tabular-nums">
                  <AlertTriangle className="h-3 w-3" />
                  Quá 30p đầu ca (+{Math.max(1, Math.ceil((effectiveMs - openDue!) / 60000))}p)
                </Badge>
              ) : isInGrace ? (
                <Badge variant="warning" className="tabular-nums">
                  <Clock className="h-3 w-3" />
                  Còn {fmtCountdown(openDue! - effectiveMs)}
                </Badge>
              ) : isBeforeShift ? (
                <Badge variant="outline" className="tabular-nums">
                  <Clock className="h-3 w-3" />
                  Bắt đầu sau {fmtCountdown(openStart! - effectiveMs)}
                </Badge>
              ) : (
                <Badge variant="secondary">Trong ca làm việc</Badge>
              )}
            </div>

            {isInGrace && (
              <div className="space-y-1">
                <div
                  role="progressbar"
                  aria-label="Thời gian còn lại của mốc 30 phút đầu ca"
                  aria-valuenow={Math.round(graceProgressPct)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-background/80"
                >
                  <div
                    className="h-full rounded-full bg-amber-500 transition-all duration-500"
                    style={{ width: `${graceProgressPct}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium',
                  openSubmittedToday
                    ? 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300'
                    : 'bg-background/70 text-muted-foreground',
                )}
              >
                {openSubmittedToday ? <CheckCircle2 className="h-3 w-3" /> : <Circle className="h-3 w-3 opacity-60" />}
                Đầu ca {openSubmittedToday ? 'đã xong' : 'chưa nộp'}
              </span>
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium',
                  closeSubmittedToday
                    ? 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300'
                    : 'bg-background/70 text-muted-foreground',
                )}
              >
                {closeSubmittedToday ? <CheckCircle2 className="h-3 w-3" /> : <Circle className="h-3 w-3 opacity-60" />}
                Cuối ca {closeSubmittedToday ? 'đã xong ✓' : 'chờ cuối ca'}
              </span>
            </div>
          </div>

          {pendingCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs">
              <Badge variant="warning">
                <CloudOff className="h-3 w-3" />
                Chờ đồng bộ {pendingCount} phiếu
              </Badge>
              {onSyncNow && (
                <Button type="button" size="sm" variant="outline" onClick={onSyncNow} className="h-7 text-xs">
                  <RefreshCw className="h-3 w-3" />
                  Đồng bộ ngay
                </Button>
              )}
            </div>
          )}

          {preferredTpl && (
            <div className="space-y-2">
              <Button
                type="button"
                size="lg"
                variant={isOverdueOpen && preferredTpl.reportType === 'dau_ca' ? 'accent' : 'default'}
                className="w-full h-13 text-base shadow-md hover:shadow-lg"
                onClick={() => onOpenChecklist(preferredTpl.id, activeShift)}
              >
                <ClipboardCheck className="h-5 w-5" />
                {preferredTpl.reportType === 'dau_ca'
                  ? `Làm Checklist Đầu ca (${shiftInfo[1]})`
                  : `Làm Checklist Cuối ca (${shiftInfo[1]})`}
              </Button>

              {secondaryTpl && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-between"
                  onClick={() => onOpenChecklist(secondaryTpl.id, activeShift)}
                >
                  <span>
                    {secondaryTpl.reportType === 'dau_ca'
                      ? 'Mở phiếu Checklist Đầu ca'
                      : 'Mở phiếu Checklist Cuối ca & Kiểm kê'}
                  </span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Đơn đăng ký ca tuần {config?.week || '…'}</CardTitle>
            {regOpen ? (
              <Badge variant="success">Đang mở đơn</Badge>
            ) : (
              <Badge variant="secondary">Đã đóng đơn</Badge>
            )}
          </div>
          <CardDescription>{formatWeekRange(config?.week)}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
            <div className="flex items-start gap-2.5 rounded-xl border border-border/50 bg-secondary/45 px-3 py-2.5">
              <Clock className="h-4 w-4 shrink-0 text-primary mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <span className="text-muted-foreground block">Hạn đóng đơn (giờ VN)</span>
                {config === null ? (
                  <Skeleton className="mt-1 h-4 w-32" />
                ) : (
                  <strong className="text-foreground tabular-nums">
                    {formatDeadlineVietnam(config?.deadlineMs ?? config?.deadline)}
                  </strong>
                )}
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-xl border border-border/50 bg-secondary/45 px-3 py-2.5">
              <CalendarClock className="h-4 w-4 shrink-0 text-primary mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <span className="text-muted-foreground block">Tự mở đơn tuần tới</span>
                {config === null ? (
                  <Skeleton className="mt-1 h-4 w-32" />
                ) : (
                  <strong className="text-foreground tabular-nums">{nextReset ? nextReset.formatted : '—'}</strong>
                )}
              </div>
            </div>
          </div>

          <Button type="button" variant={regOpen ? 'accent' : 'outline'} className="w-full" onClick={onGoRegister}>
            <CalendarPlus className="h-4 w-4" />
            {regOpen ? 'Chọn ca tuần mới ngay' : 'Xem lịch tuần & Ca đã đăng ký'}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-1.5 text-muted-foreground">
            <ShieldAlert className="h-4 w-4 text-primary" />
            Lưu ý vận hành ca Mê Đá
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2 text-xs text-muted-foreground">
            {CHECKLIST_RULES.map(rule => {
              const critical = rule.includes('30 phút');
              return (
                <li
                  key={rule}
                  className={cn(
                    'flex items-start gap-2 leading-relaxed',
                    critical && 'text-foreground font-medium rounded-lg bg-amber-500/10 px-2.5 py-2 border border-amber-500/25',
                  )}
                >
                  {critical ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary mt-0.5" aria-hidden="true" />
                  )}
                  <span>{rule}</span>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
