'use client';

import * as React from 'react';
import { CalendarCheck2, CalendarX2, CheckCircle2, ClipboardList, Clock, Cloud, CloudOff, FileCheck2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { DAY_NAMES, SHIFTS } from '@/lib/constants';
import { WeekConfig } from '@/lib/cycle';
import { cn, dayDate, fmtDateTime, fmtDayMonth, shortSubmissionCode } from '@/lib/utils';
import type { LocalSubmittedItem } from './checklist-drawer';

interface HistoryViewProps {
  config: WeekConfig | null;
  myReg: Record<string, unknown> | null;
  submittedHistory: LocalSubmittedItem[];
  pendingCount?: number;
  onSyncNow?: () => void;
  syncing?: boolean;
}

export function HistoryView({
  config,
  myReg,
  submittedHistory,
  pendingCount = 0,
  onSyncNow,
  syncing = false,
}: HistoryViewProps) {
  const regSlots = React.useMemo(() => {
    if (!config?.week || !myReg?.slots || typeof myReg.slots !== 'object') return [];
    const slotMap = myReg.slots as Record<string, boolean>;
    const list: string[] = [];
    DAY_NAMES.forEach((dayName, dayIdx) => {
      SHIFTS.forEach(([code, shiftLabel]) => {
        if (slotMap[dayIdx + code]) {
          list.push(`${dayName} (${fmtDayMonth(dayDate(config.week, dayIdx))}) · ${shiftLabel}`);
        }
      });
    });
    return list;
  }, [config?.week, myReg]);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <CalendarCheck2 className="h-4 w-4 text-primary" />
            Ca đã đăng ký · Tuần {config?.week || '—'}
          </CardTitle>
          <CardDescription>
            {myReg ? `${String(myReg.name || '')}${myReg.employeeCode ? ` (${String(myReg.employeeCode)})` : ''}` : 'Chưa gửi đăng ký trên thiết bị này'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {regSlots.length ? (
            <div className="flex flex-wrap gap-1.5">
              {regSlots.map(s => (
                <Badge key={s} variant="secondary" className="text-xs py-1">
                  <CheckCircle2 className="h-3 w-3 text-primary" />
                  {s}
                </Badge>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-xl border border-dashed bg-secondary/25 px-3.5 py-4 text-sm text-muted-foreground">
              <CalendarX2 className="h-4 w-4 shrink-0 opacity-60" aria-hidden="true" />
              <span>Bạn chưa lưu ca nào cho tuần {config?.week || 'hiện tại'}.</span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <FileCheck2 className="h-4 w-4 text-primary" />
            Checklist đã nộp gần đây (trên thiết bị này)
          </CardTitle>
        </CardHeader>
        <CardContent>
          {pendingCount > 0 && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs">
              <div className="flex items-center gap-2 font-medium text-amber-900 dark:text-amber-200">
                <CloudOff className="h-4 w-4 shrink-0" />
                <span>Có {pendingCount} phiếu checklist đang chờ đồng bộ mạng.</span>
              </div>
              {onSyncNow && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onSyncNow}
                  disabled={syncing}
                  className="h-7 text-xs"
                >
                  <RefreshCw className={cn('h-3 w-3', syncing && 'animate-spin')} />
                  {syncing ? 'Đang đồng bộ…' : 'Đồng bộ ngay'}
                </Button>
              )}
            </div>
          )}

          {submittedHistory.length ? (
            <div className="space-y-2.5">
              {submittedHistory.map(item => {
                const shiftName = SHIFTS.find(([c]) => c === item.shift)?.[1] || item.shift;
                const borderAccent =
                  item.syncStatus === 'pending'
                    ? 'border-l-amber-500'
                    : item.status === 'late'
                      ? 'border-l-destructive'
                      : 'border-l-emerald-600 dark:border-l-emerald-400';
                return (
                  <div
                    key={item.id}
                    className={cn(
                      'rounded-xl border border-l-4 bg-background/60 p-3.5 space-y-1.5 transition-colors hover:bg-card',
                      borderAccent,
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="text-sm font-semibold">{item.templateTitle}</strong>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {shortSubmissionCode(item.id) && (
                          <Badge variant="outline" className="font-mono text-[11px]">
                            {shortSubmissionCode(item.id)}
                          </Badge>
                        )}
                        {item.syncStatus === 'pending' ? (
                          <Badge variant="warning">
                            <CloudOff className="h-3 w-3" />
                            Chờ đồng bộ mạng
                          </Badge>
                        ) : (
                          <Badge variant="outline">
                            <Cloud className="h-3 w-3 text-primary" />
                            Đã đồng bộ
                          </Badge>
                        )}
                        {item.status === 'late' ? (
                          <Badge variant="destructive" className="tabular-nums">Muộn +{item.lateMinutes}p</Badge>
                        ) : (
                          <Badge variant="success">Đúng hạn</Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                      <span>{item.employee}{item.matchedCode ? ` (${item.matchedCode})` : ''}</span>
                      <span>{item.date} · Ca {shiftName}</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {fmtDateTime(item.submittedAt)}
                      </span>
                      <span>Đạt {item.completed}/{item.completed + item.incomplete}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-secondary/25 px-4 py-6 text-center text-sm text-muted-foreground">
              <ClipboardList className="h-6 w-6 opacity-55" aria-hidden="true" />
              <span>Chưa có phiếu checklist nào được nộp trong phiên này.</span>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
