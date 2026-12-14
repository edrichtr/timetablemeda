'use client';

import * as React from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Award, FileDown, RefreshCw, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Label } from '@/components/ui/input';
import { DataTable } from '@/components/ui/data-table';
import { TIMEZONE } from '@/lib/constants';
import {
  ChecklistSubmission,
  PerformanceSummaryRow,
  StaffMember,
  monthRange,
  performanceSummaryRows,
} from '@/lib/workforce-report';
import { PERFORMANCE_HEADERS, downloadCsv, performanceToSheetRow } from '@/lib/sheets-export';
import { ZaloOperationsConfig, ZaloPublicConfig, dispatchZaloNotification, formatZaloMessage } from '@/lib/zalo-flow';
import type { FirebaseApi } from '@/lib/firebase-service';

interface PerformancePanelProps {
  api: FirebaseApi;
  staff: StaffMember[];
  recentSubmissions: ChecklistSubmission[];
  zaloPublic: ZaloPublicConfig;
  zaloOps: ZaloOperationsConfig;
  onRowsUpdated?: (rows: PerformanceSummaryRow[]) => void;
}

export function PerformancePanel({
  api,
  staff,
  recentSubmissions,
  zaloPublic,
  zaloOps,
  onRowsUpdated,
}: PerformancePanelProps) {
  const [month, setMonth] = React.useState('');
  const [rows, setRows] = React.useState<PerformanceSummaryRow[]>([]);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (!month) {
      setMonth(new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(new Date()).slice(0, 7));
    }
  }, [month]);

  const loadPerformance = React.useCallback(async (targetMonth = month) => {
    if (!targetMonth) return;
    const range = monthRange(targetMonth);
    if (!range) return;
    setLoading(true);
    try {
      const data = await api.performance(range);
      const mergedSubs: ChecklistSubmission[] = [...(data.submissions || [])];
      const knownIds = new Set(mergedSubs.map(s => s.id).filter(Boolean));
      for (const s of recentSubmissions) {
        if (!s.id || !knownIds.has(s.id)) mergedSubs.push(s);
      }
      const computed = performanceSummaryRows(staff, { ...data, submissions: mergedSubs }, range, null);
      setRows(computed);
      onRowsUpdated?.(computed);
    } catch (err) {
      toast.error('Không tải được báo cáo hiệu suất: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setLoading(false);
    }
  }, [api, month, recentSubmissions, staff, onRowsUpdated]);

  React.useEffect(() => {
    loadPerformance(month);
  }, [loadPerformance, month]);

  const columns: ColumnDef<PerformanceSummaryRow>[] = React.useMemo(() => [
    {
      accessorKey: 'code',
      header: 'Mã NV',
      cell: ({ row }) => <span className="font-mono text-xs">{row.original.code}</span>,
    },
    {
      accessorKey: 'name',
      header: 'Nhân viên',
      cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
    },
    {
      accessorKey: 'openOnTime',
      header: 'Đầu ca <=30p',
    },
    {
      accessorKey: 'openLate',
      header: 'Muộn >30p',
      cell: ({ row }) => (
        row.original.openLate > 0
          ? <Badge variant="destructive">{row.original.openLate} (+{row.original.totalLateMinutes}p)</Badge>
          : <span className="text-muted-foreground">0</span>
      ),
    },
    {
      accessorKey: 'missing',
      header: 'Thiếu phiếu',
    },
    {
      accessorKey: 'seedingCount',
      header: 'Seeding',
    },
    {
      accessorKey: 'score',
      header: 'Điểm (/100)',
      cell: ({ row }) => (
        <span className="font-semibold">
          {row.original.score != null ? `${row.original.score}/100` : '—'}
        </span>
      ),
    },
    {
      accessorKey: 'grade',
      header: 'Xếp loại',
      cell: ({ row }) => {
        const s = row.original.score;
        const variant = s == null ? 'outline' : s >= 90 ? 'success' : s >= 75 ? 'default' : s >= 60 ? 'warning' : 'destructive';
        return <Badge variant={variant}>{row.original.grade}</Badge>;
      },
    },
  ], []);

  const handleSendZaloReport = async () => {
    const text = formatZaloMessage('performance-report', { month, rows }, zaloPublic);
    const res = await dispatchZaloNotification(api, {
      eventType: 'performance-report',
      target: 'admin',
      title: `Báo cáo hiệu suất tháng ${month}`,
      text,
      isAdmin: true,
      manual: true,
      publicConfig: zaloPublic,
      opsConfig: zaloOps,
    });
    toast[res.delivered ? 'success' : 'info'](
      res.delivered ? 'Đã gửi báo cáo hiệu suất lên Zalo ✓' : 'Đã lưu báo cáo vào hàng đợi Zalo.',
    );
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Award className="h-4 w-4 text-primary" />
              Bảng Đánh Giá Hiệu Suất Nhân Sự
            </CardTitle>
            <CardDescription>
              Tính theo mốc 30 phút đầu ca (50%), chất lượng đầu việc (40%) và đăng ký đúng hạn (10%)
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="v3-perf-month">Tháng:</Label>
              <Input
                id="v3-perf-month"
                type="month"
                value={month}
                onChange={e => setMonth(e.target.value)}
                className="w-40 h-9"
              />
            </div>
            <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => loadPerformance(month)}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                downloadCsv(
                  `MeDa_HieuSuat_${month}.csv`,
                  PERFORMANCE_HEADERS,
                  rows.map(r => performanceToSheetRow(month, r)),
                );
                toast.success('Đã xuất CSV hiệu suất ✓');
              }}
            >
              <FileDown className="h-3.5 w-3.5" />
              CSV
            </Button>
            <Button type="button" size="sm" variant="accent" onClick={handleSendZaloReport}>
              <Send className="h-3.5 w-3.5" />
              Gửi Zalo
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <DataTable columns={columns} data={rows} searchPlaceholder="Tìm theo mã NV hoặc tên…" />
      </CardContent>
    </Card>
  );
}
