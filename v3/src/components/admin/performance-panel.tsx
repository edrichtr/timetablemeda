'use client';

import * as React from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Award, CheckCircle2, ClockAlert, FileDown, RefreshCw, Send, Sparkles } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from 'recharts';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Label } from '@/components/ui/input';
import { DataTable } from '@/components/ui/data-table';
import { KpiCard } from '@/components/ui/kpi-card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';
import { TIMEZONE } from '@/lib/constants';
import {
  ChecklistSubmission,
  DailyPerformanceRow,
  PerformanceSummaryRow,
  StaffMember,
  dailyPerformanceRows,
  monthRange,
  performanceSummaryRows,
} from '@/lib/workforce-report';
import { PERFORMANCE_HEADERS, downloadCsv, performanceToSheetRow } from '@/lib/sheets-export';
import { ZaloOperationsConfig, ZaloPublicConfig, dispatchZaloNotification, formatZaloMessage } from '@/lib/zalo-flow';
import type { FirebaseApi } from '@/lib/firebase-service';

type GradeFilter = 'all' | 'Xuất sắc' | 'Tốt' | 'Cần cải thiện' | 'Cảnh báo';

const GRADE_FILTERS: ReadonlyArray<{ value: GradeFilter; label: string }> = [
  { value: 'all', label: 'Tất cả' },
  { value: 'Xuất sắc', label: 'Xuất sắc' },
  { value: 'Tốt', label: 'Tốt' },
  { value: 'Cần cải thiện', label: 'Cần cải thiện' },
  { value: 'Cảnh báo', label: 'Cảnh báo' },
];

const STAFF_CHART_CONFIG = {
  openOnTime: { label: 'Đầu ca <=30p', color: 'var(--chart-1)' },
  openLate: { label: 'Muộn >30p', color: 'var(--chart-2)' },
  missing: { label: 'Thiếu phiếu', color: 'var(--chart-3)' },
} satisfies ChartConfig;

const GRADE_CHART_CONFIG = {
  count: { label: 'Số nhân viên', color: 'var(--chart-1)' },
  excellent: { label: 'Xuất sắc', color: 'var(--chart-1)' },
  good: { label: 'Tốt', color: 'var(--chart-4)' },
  improve: { label: 'Cần cải thiện', color: 'var(--chart-2)' },
  warn: { label: 'Cảnh báo', color: 'var(--chart-3)' },
} satisfies ChartConfig;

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
  const [dailyRows, setDailyRows] = React.useState<DailyPerformanceRow[]>([]);
  const [viewMode, setViewMode] = React.useState<'monthly' | 'daily'>('monthly');
  const [loading, setLoading] = React.useState(false);
  const [checklistStart, setChecklistStart] = React.useState<number | null>(null);
  const [gradeFilter, setGradeFilter] = React.useState<GradeFilter>('all');

  React.useEffect(() => {
    if (!month) {
      setMonth(new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(new Date()).slice(0, 7));
    }
  }, [month]);

  React.useEffect(() => {
    return api.watchChecklistConnection(conn => {
      const rawStart = conn?.matchingSince ?? conn?.activatedAt;
      const start = conn?.matchingEnabled === false
        ? null
        : (typeof rawStart === 'number' && Number.isFinite(rawStart) ? Number(rawStart) : null);
      setChecklistStart(start);
    });
  }, [api]);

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
      const perfInput = { ...data, submissions: mergedSubs };
      const computed = performanceSummaryRows(staff, perfInput, range, checklistStart);
      const computedDaily = dailyPerformanceRows(staff, perfInput, range, checklistStart);
      setRows(computed);
      setDailyRows(computedDaily);
      onRowsUpdated?.(computed);
    } catch (err) {
      toast.error('Không tải được báo cáo hiệu suất: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setLoading(false);
    }
  }, [api, month, recentSubmissions, staff, checklistStart, onRowsUpdated]);

  React.useEffect(() => {
    loadPerformance(month);
  }, [loadPerformance, month]);

  const summary = React.useMemo(() => {
    const scored = rows.filter(r => r.score != null);
    const avgScore = scored.length
      ? Math.round(scored.reduce((acc, r) => acc + (r.score || 0), 0) / scored.length)
      : null;
    const totalOpenOnTime = rows.reduce((acc, r) => acc + r.openOnTime, 0);
    const totalOpenLate = rows.reduce((acc, r) => acc + r.openLate, 0);
    const totalOpenMissing = rows.reduce((acc, r) => acc + r.openMissing, 0);
    const totalLateMinutes = rows.reduce((acc, r) => acc + r.totalLateMinutes, 0);
    const totalMissing = rows.reduce((acc, r) => acc + r.missing, 0);
    const totalSeeding = rows.reduce((acc, r) => acc + r.seedingCount, 0);
    const totalCups = rows.reduce((acc, r) => acc + r.cupsSold, 0);
    const totalLeaderEvals = rows.reduce((acc, r) => acc + r.leaderEvalCount, 0);
    const seedingStaff = rows.filter(r => r.seedingCount > 0).length;
    const openTotal = totalOpenOnTime + totalOpenLate + totalOpenMissing;
    const onTimePct = openTotal > 0 ? Math.round((totalOpenOnTime / openTotal) * 100) : undefined;
    return {
      scoredCount: scored.length,
      avgScore,
      totalOpenOnTime,
      totalOpenLate,
      totalLateMinutes,
      totalMissing,
      totalSeeding,
      totalCups,
      totalLeaderEvals,
      seedingStaff,
      openTotal,
      onTimePct,
    };
  }, [rows]);

  const filteredRows = React.useMemo(() => {
    if (gradeFilter === 'all') return rows;
    return rows.filter(r => r.grade === gradeFilter);
  }, [rows, gradeFilter]);

  const filteredDailyRows = React.useMemo(() => {
    if (gradeFilter === 'all') return dailyRows;
    return dailyRows.filter(r => r.grade === gradeFilter);
  }, [dailyRows, gradeFilter]);

  const staffChartData = React.useMemo(() => {
    const top = [...rows]
      .sort((a, b) => (b.openOnTime + b.openLate + b.missing) - (a.openOnTime + a.openLate + a.missing))
      .slice(0, 12);
    const shortNames = top.map(r => r.name.split(' ').slice(-2).join(' ') || r.code);
    const counts = new Map<string, number>();
    for (const n of shortNames) counts.set(n, (counts.get(n) || 0) + 1);
    return top.map((r, i) => ({
      name: (counts.get(shortNames[i]) || 0) > 1 ? `${shortNames[i]} (${r.code})` : shortNames[i],
      openOnTime: r.openOnTime,
      openLate: r.openLate,
      missing: r.missing,
    }));
  }, [rows]);

  const gradeChartData = React.useMemo(() => {
    return [
      { grade: 'Xuất sắc', count: rows.filter(r => r.grade === 'Xuất sắc').length, fill: 'var(--color-excellent)' },
      { grade: 'Tốt', count: rows.filter(r => r.grade === 'Tốt').length, fill: 'var(--color-good)' },
      { grade: 'Cần cải thiện', count: rows.filter(r => r.grade === 'Cần cải thiện').length, fill: 'var(--color-improve)' },
      { grade: 'Cảnh báo', count: rows.filter(r => r.grade === 'Cảnh báo').length, fill: 'var(--color-warn)' },
    ];
  }, [rows]);

  const renderKpiBadge = (actual: number, target: number, pct: number | null) => {
    if (pct === null || target <= 0) {
      return actual > 0
        ? <span className="text-xs font-medium">{actual}</span>
        : <span className="text-xs text-muted-foreground">—</span>;
    }
    const variant = pct >= 100 ? 'success' : pct >= 60 ? 'warning' : 'destructive';
    return <Badge variant={variant}>{actual}/{target} ({pct}%)</Badge>;
  };

  const columns: ColumnDef<PerformanceSummaryRow>[] = React.useMemo(() => [
    {
      accessorKey: 'code',
      header: 'Mã NV',
      cell: ({ row }) => <span className="font-mono text-xs">{row.original.code}</span>,
    },
    {
      accessorKey: 'name',
      header: 'Nhân viên',
      cell: ({ row }) => <span className="font-medium whitespace-nowrap">{row.original.name}</span>,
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
      accessorKey: 'leaderAvgScore',
      header: 'Leader',
      cell: ({ row }) => {
        const val = row.original.leaderAvgScore;
        if (val == null) return <span className="text-xs text-muted-foreground">—</span>;
        const variant = val >= 90 ? 'success' : val >= 75 ? 'default' : 'destructive';
        return <Badge variant={variant}>{Number(val).toFixed(1).replace('.', ',')}%</Badge>;
      },
    },
    {
      accessorKey: 'cupsSold',
      header: 'Cốc / KPI (5/ngày)',
      cell: ({ row }) => renderKpiBadge(row.original.cupsSold, row.original.cupsTarget, row.original.cupsKpiPct),
    },
    {
      accessorKey: 'seedingCount',
      header: 'Seeding / KPI (5/ngày)',
      cell: ({ row }) => renderKpiBadge(row.original.seedingCount, row.original.seedingTarget, row.original.seedingKpiPct),
    },
    {
      accessorKey: 'score',
      header: 'Điểm (/100)',
      cell: ({ row }) => (
        <span className="font-semibold tabular-nums">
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

  const activeColumns: ColumnDef<PerformanceSummaryRow>[] = React.useMemo(() => {
    if (viewMode !== 'daily') return columns;
    const dateCol: ColumnDef<PerformanceSummaryRow> = {
      accessorKey: 'date',
      header: 'Ngày',
      cell: ({ row }) => <span className="font-mono text-xs whitespace-nowrap">{row.original.date || '—'}</span>,
    };
    return [dateCol, ...columns];
  }, [viewMode, columns]);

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
    <div className="space-y-4">
      {loading && rows.length === 0 ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Đang tải hiệu suất">
          <Skeleton className="h-24 w-full rounded-2xl" />
          <Skeleton className="h-24 w-full rounded-2xl" />
          <Skeleton className="h-24 w-full rounded-2xl" />
          <Skeleton className="h-24 w-full rounded-2xl" />
        </div>
      ) : (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          title="Điểm TB nhóm"
          value={summary.avgScore != null ? `${summary.avgScore}/100` : '—'}
          badge={rows.length > 0 ? `${summary.scoredCount}/${rows.length} NV` : undefined}
          progress={summary.avgScore ?? undefined}
          tone={
            summary.avgScore == null
              ? 'default'
              : summary.avgScore >= 75
                ? 'success'
                : summary.avgScore >= 60
                  ? 'warning'
                  : 'danger'
          }
          subtitle="Điểm hiệu suất trung bình tháng"
          icon={<Award />}
        />
        <KpiCard
          title="Đúng hạn <=30p"
          value={summary.totalOpenOnTime}
          progress={summary.onTimePct}
          tone="success"
          subtitle={summary.openTotal > 0 ? `${summary.onTimePct}% ca đầu ca đúng mốc 30p` : 'Chưa có ca đầu ca'}
          icon={<CheckCircle2 />}
        />
        <KpiCard
          title="Số ca muộn >30p"
          value={summary.totalOpenLate}
          badge={summary.totalMissing > 0 ? `Thiếu ${summary.totalMissing}` : undefined}
          tone={summary.totalOpenLate > 0 ? 'danger' : 'default'}
          subtitle={summary.totalOpenLate > 0 ? `Tổng trễ +${summary.totalLateMinutes} phút` : 'Không có ca muộn >30p'}
          icon={<ClockAlert />}
        />
        <KpiCard
          title="Tổng Cốc / Seeding"
          value={`${summary.totalCups} / ${summary.totalSeeding}`}
          badge={summary.totalLeaderEvals > 0 ? `${summary.totalLeaderEvals} ca Leader` : undefined}
          tone="primary"
          subtitle={`Mục tiêu KPI: >=5 cốc/ngày & >=5 seeding/ngày (${summary.seedingStaff} NV đăng seeding)`}
          icon={<Sparkles />}
        />
      </div>
      )}

      {rows.length > 0 && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className="min-w-0">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Tuân thủ đầu ca theo nhân sự (Top 12)</CardTitle>
              <CardDescription>So sánh số ca đầu ca đúng hạn ≤30p, muộn &gt;30p và thiếu phiếu</CardDescription>
            </CardHeader>
            <CardContent>
              <ChartContainer config={STAFF_CHART_CONFIG} className="h-64 w-full">
                <BarChart data={staffChartData} margin={{ top: 8, right: 8, left: -16, bottom: 4 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" strokeOpacity={0.75} />
                  <XAxis
                    dataKey="name"
                    tickLine={false}
                    axisLine={false}
                    fontSize={11}
                    interval={0}
                    angle={-15}
                    textAnchor="end"
                    height={44}
                  />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar dataKey="openOnTime" stackId="shifts" fill="var(--color-openOnTime)" />
                  <Bar dataKey="openLate" stackId="shifts" fill="var(--color-openLate)" />
                  <Bar dataKey="missing" stackId="shifts" fill="var(--color-missing)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ChartContainer>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Phân bổ xếp loại nhân sự</CardTitle>
              <CardDescription>Số lượng nhân viên theo từng ngưỡng điểm hiệu suất</CardDescription>
            </CardHeader>
            <CardContent>
              <ChartContainer config={GRADE_CHART_CONFIG} className="h-64 w-full">
                <BarChart data={gradeChartData} margin={{ top: 8, right: 8, left: -16, bottom: 4 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" strokeOpacity={0.75} />
                  <XAxis dataKey="grade" tickLine={false} axisLine={false} fontSize={11} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar dataKey="count" name="Số nhân viên" radius={[6, 6, 0, 0]}>
                    {gradeChartData.map(entry => (
                      <Cell key={entry.grade} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Award className="h-4 w-4 text-primary" />
                Bảng Đánh Giá Hiệu Suất Nhân Sự
              </CardTitle>
              <CardDescription>
                Checklist (đúng hạn 20% + đầu việc 15%) · Đánh giá Leader (30%) · KPI ≥5 cốc/ngày (15%) · KPI ≥5 seeding/ngày (15%) · ĐK ca (5%)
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
                  className="w-40 h-10 tabular-nums"
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label="Làm mới hiệu suất"
                title="Làm mới dữ liệu"
                disabled={loading}
                onClick={() => loadPerformance(month)}
              >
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
                    [...dailyRows, ...rows].map(r => performanceToSheetRow(month, r)),
                  );
                  toast.success('Đã xuất CSV hiệu suất từng ngày + tổng tháng ✓');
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
          {loading && rows.length === 0 ? (
            <div className="space-y-2 py-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : (
          <DataTable
            columns={activeColumns}
            data={viewMode === 'daily' ? filteredDailyRows : filteredRows}
            searchPlaceholder={viewMode === 'daily' ? 'Tìm theo ngày, mã NV hoặc tên…' : 'Tìm theo mã NV hoặc tên…'}
            toolbar={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div className="inline-flex flex-wrap rounded-xl bg-secondary/75 p-1 gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={viewMode === 'monthly' ? 'default' : 'ghost'}
                    className={viewMode === 'monthly' ? 'shadow-xs' : 'text-muted-foreground hover:text-foreground'}
                    onClick={() => setViewMode('monthly')}
                  >
                    Tổng hợp cả tháng ({rows.length})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={viewMode === 'daily' ? 'default' : 'ghost'}
                    className={viewMode === 'daily' ? 'shadow-xs' : 'text-muted-foreground hover:text-foreground'}
                    onClick={() => setViewMode('daily')}
                  >
                    Chi tiết từng ngày ({dailyRows.length})
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {GRADE_FILTERS.map(({ value, label }) => (
                    <Button
                      key={value}
                      type="button"
                      size="sm"
                      variant={gradeFilter === value ? 'default' : 'outline'}
                      onClick={() => setGradeFilter(value)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
            }
          />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
