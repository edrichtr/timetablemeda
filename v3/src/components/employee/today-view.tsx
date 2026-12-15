'use client';

import * as React from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  CalendarPlus,
  CheckCircle2,
  ChevronRight,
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
import { Input, Label } from '@/components/ui/input';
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
import { StaffPicker } from './staff-picker';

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

  return (
    <div className="space-y-4">
      <Card className="border-primary/25 bg-gradient-to-br from-card via-card to-secondary/35">
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardDescription className="flex items-center gap-1.5 text-xs font-medium text-primary">
                <CalendarCheck className="h-3.5 w-3.5" />
                {todayIso ? `Hôm nay · ${todayIso}` : 'Hôm nay'}
              </CardDescription>
              <CardTitle className="mt-1 text-xl">
                {employeeName ? `Chào ${employeeName}` : 'Chào bạn đến ca Mê Đá'}
              </CardTitle>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditingProfile(v => !v)}
              className="shrink-0"
            >
              <UserCheck className="h-3.5 w-3.5" />
              {employeeName ? 'Đổi tên' : 'Nhập tên'}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {editingProfile && (
            <div className="space-y-2.5 rounded-xl border bg-background/70 p-3">
              <StaffPicker
                staff={staffPublic}
                selectedName={employeeName}
                selectedCode={employeeCode}
                onSelect={(name, code) => onProfileChange(name, code)}
              />
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="today-emp-name">Tên của bạn</Label>
                  <Input
                    id="today-emp-name"
                    value={employeeName}
                    onChange={e => onProfileChange(e.target.value, employeeCode)}
                    placeholder="VD: Nguyễn Thảo Vy"
                    maxLength={30}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="today-emp-code">Mã NV (nếu có)</Label>
                  <Input
                    id="today-emp-code"
                    value={employeeCode}
                    onChange={e => onProfileChange(employeeName, e.target.value.toUpperCase())}
                    placeholder="VD: NV01"
                    maxLength={24}
                  />
                </div>
              </div>
            </div>
          )}

          <div className="rounded-xl border bg-card/90 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-primary/12 text-primary font-bold text-xs">
                  {shiftInfo[0]}
                </span>
                <div>
                  <div className="text-sm font-semibold">
                    {todayShifts.length ? `Ca được xếp hôm nay: ${shiftInfo[1]}` : `Ca hiện tại: ${shiftInfo[1]}`}
                  </div>
                  <div className="text-xs text-muted-foreground">Khung giờ {shiftInfo[2]}</div>
                </div>
              </div>

              {openSubmittedToday ? (
                <Badge variant="success">
                  <CheckCircle2 className="h-3 w-3" />
                  Đã nộp đầu ca
                </Badge>
              ) : isOverdueOpen ? (
                <Badge variant="destructive">
                  <AlertTriangle className="h-3 w-3" />
                  Quá 30p đầu ca (+{Math.max(1, Math.ceil((effectiveMs - openDue!) / 60000))}p)
                </Badge>
              ) : isInGrace ? (
                <Badge variant="warning">
                  <Clock className="h-3 w-3" />
                  Còn {fmtCountdown(openDue! - effectiveMs)}
                </Badge>
              ) : isBeforeShift ? (
                <Badge variant="outline">
                  <Clock className="h-3 w-3" />
                  Bắt đầu sau {fmtCountdown(openStart! - effectiveMs)}
                </Badge>
              ) : (
                <Badge variant="secondary">Trong ca làm việc</Badge>
              )}
            </div>

            {closeSubmittedToday && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Checklist cuối ca hôm nay đã ghi nhận ✓
              </div>
            )}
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
                className="w-full h-13 text-base shadow-md"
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
          <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            <div className="rounded-lg bg-secondary/50 px-3 py-2">
              <span className="text-muted-foreground block">Hạn đóng đơn (giờ VN)</span>
              {config === null ? (
                <Skeleton className="mt-1 h-4 w-32" />
              ) : (
                <strong className="text-foreground">{formatDeadlineVietnam(config?.deadlineMs ?? config?.deadline)}</strong>
              )}
            </div>
            <div className="rounded-lg bg-secondary/50 px-3 py-2">
              <span className="text-muted-foreground block">Tự mở đơn tuần tới</span>
              {config === null ? (
                <Skeleton className="mt-1 h-4 w-32" />
              ) : (
                <strong className="text-foreground">{nextReset ? nextReset.formatted : '—'}</strong>
              )}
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
          <ul className="space-y-1.5 text-xs text-muted-foreground list-disc pl-4">
            {CHECKLIST_RULES.map(rule => (
              <li key={rule} className={cn(rule.includes('30 phút') && 'text-foreground font-medium')}>
                {rule}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
