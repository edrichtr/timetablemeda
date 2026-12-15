'use client';

import * as React from 'react';
import { QueryClient, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { ColumnDef } from '@tanstack/react-table';
import type { DocumentSnapshot } from 'firebase/firestore';
import { AlertTriangle, ExternalLink, FileSpreadsheet, FileText, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Label } from '@/components/ui/input';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SHIFTS } from '@/lib/constants';
import { isLowStockWarning, todayVietnam } from '@/lib/checklist-templates';
import {
  CUOI_CA_HEADERS,
  DAU_CA_HEADERS,
  downloadCsv,
  parseSheetId,
  sheetUrlFromId,
  submissionToCuoiCaRow,
  submissionToDauCaRow,
  syncToGoogleSheetWebhook,
  triggerAutoSheetSync,
} from '@/lib/sheets-export';
import { fmtDateTime, shortSubmissionCode } from '@/lib/utils';
import type { FirebaseApi, SheetsConfig } from '@/lib/firebase-service';
import { ChecklistSubmission, PerformanceSummaryRow, monthRange } from '@/lib/workforce-report';
import { ChecklistTemplateEditor } from './checklist-template-editor';

interface ChecklistsPanelProps {
  api: FirebaseApi;
  submissions: ChecklistSubmission[];
  performanceRows?: PerformanceSummaryRow[];
  relayUrl: string;
  webhookSecret?: string;
}

function isRenderablePhotoUrl(url: string | undefined): url is string {
  return Boolean(
    url &&
      (url.startsWith('data:image/') ||
        url.startsWith('https://firebasestorage.googleapis.com/') ||
        url.startsWith('https://storage.googleapis.com/')),
  );
}

function isDrivePhotoUrl(url: string | undefined): url is string {
  return Boolean(url && url.startsWith('https://drive.google.com/'));
}

function ChecklistsSubmissionsView({ api, submissions, performanceRows, relayUrl, webhookSecret }: ChecklistsPanelProps) {
  const [filterType, setFilterType] = React.useState<'all' | 'dau_ca' | 'cuoi_ca' | 'late' | 'low_stock'>('all');
  const [month, setMonth] = React.useState('');
  const [selectedSub, setSelectedSub] = React.useState<ChecklistSubmission | null>(null);
  const [sheetInput, setSheetInput] = React.useState('');
  const [sheetMeta, setSheetMeta] = React.useState<SheetsConfig | null>(null);
  const [autoSync, setAutoSync] = React.useState(true);
  const [syncing, setSyncing] = React.useState(false);

  const currentMonth = React.useMemo(() => todayVietnam().slice(0, 7), []);
  const range = React.useMemo(() => monthRange(month), [month]);

  React.useEffect(() => {
    return api.watchSheetsConfig(cfg => {
      setSheetMeta(cfg);
      if (cfg?.sheetId) setSheetInput(cfg.sheetId);
      setAutoSync(cfg?.autoSync !== false);
    });
  }, [api]);

  const {
    data: pagedData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: isLoadingMonth,
    isError: isMonthError,
  } = useInfiniteQuery({
    queryKey: ['checklist-responses', month],
    enabled: Boolean(range),
    initialPageParam: null as DocumentSnapshot | null,
    queryFn: ({ pageParam }) => api.checklistResponses(range!, pageParam),
    getNextPageParam: last => last.next ?? undefined,
  });

  const mergedSubmissions = React.useMemo(() => {
    if (!range) return submissions;
    const startMs = Date.parse(range.firstDay + 'T00:00:00+07:00');
    const endMs = Date.parse(range.nextMonth + 'T00:00:00+07:00');
    const byId = new Map<string, ChecklistSubmission>();
    const keyOf = (s: ChecklistSubmission) =>
      s.id || `${s.employee}|${s.date}|${s.shift}|${s.submittedAt}`;

    for (const s of submissions) {
      const inRange = Number.isFinite(s.submittedAt)
        ? s.submittedAt >= startMs && s.submittedAt < endMs
        : Boolean(s.date && s.date >= range.firstDay && s.date < range.nextMonth);
      if (inRange) byId.set(keyOf(s), s);
    }

    for (const page of pagedData?.pages || []) {
      for (const s of page.responses) {
        const key = keyOf(s);
        if (!byId.has(key)) byId.set(key, s);
      }
    }

    return [...byId.values()].sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
  }, [range, submissions, pagedData]);

  const filtered = React.useMemo(() => {
    return mergedSubmissions.filter(s => {
      if (filterType === 'dau_ca') return s.reportType === 'dau_ca';
      if (filterType === 'cuoi_ca') return s.reportType !== 'dau_ca';
      if (filterType === 'late') return s.status === 'late';
      if (filterType === 'low_stock') return isLowStockWarning(s.lowStockAlert);
      return true;
    });
  }, [mergedSubmissions, filterType]);

  const columns: ColumnDef<ChecklistSubmission>[] = React.useMemo(() => [
    {
      accessorKey: 'employee',
      header: 'Nhân viên',
      cell: ({ row }) => (
        <div>
          <div className="font-medium">{row.original.employee}</div>
          {row.original.matchedCode && (
            <div className="text-xs text-muted-foreground">{row.original.matchedCode}</div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'reportType',
      header: 'Loại phiếu',
      cell: ({ row }) => (
        <Badge variant={row.original.reportType === 'dau_ca' ? 'default' : 'secondary'}>
          {row.original.reportType === 'dau_ca' ? 'Đầu ca' : row.original.reportType === 'custom' ? 'Tuỳ chỉnh' : 'Cuối ca'}
        </Badge>
      ),
    },
    {
      accessorKey: 'date',
      header: 'Ngày & Ca',
      cell: ({ row }) => {
        const sh = SHIFTS.find(([c]) => c === row.original.shift)?.[1] || row.original.shift;
        return (
          <div className="text-xs whitespace-nowrap">
            <div className="font-medium">{row.original.date}</div>
            <div className="text-muted-foreground">Ca {sh}</div>
          </div>
        );
      },
    },
    {
      accessorKey: 'status',
      header: 'Đúng hạn',
      cell: ({ row }) => {
        const s = row.original;
        if (s.status === 'late') {
          return (
            <Badge variant="destructive">
              {s.reportType === 'dau_ca' ? `Muộn >30p (+${s.lateMinutes || 1}p)` : 'Nộp muộn'}
            </Badge>
          );
        }
        return <Badge variant="success">Đúng hạn</Badge>;
      },
    },
    {
      id: 'score',
      header: 'Đầu việc / Seeding',
      cell: ({ row }) => {
        const ok = row.original.assessment?.completed ?? 0;
        const fail = row.original.assessment?.incomplete ?? 0;
        return (
          <div className="text-xs">
            <span>{ok}/{ok + fail} đạt</span>
            {Number(row.original.seedingCount) > 0 && (
              <span className="ml-2 text-primary font-medium">· {row.original.seedingCount} seeding</span>
            )}
            {isLowStockWarning(row.original.lowStockAlert) && (
              <div className="text-destructive font-medium truncate max-w-[180px]">
                ⚠ {row.original.lowStockAlert}
              </div>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: 'submittedAt',
      header: 'Giờ nộp',
      cell: ({ row }) => <span className="text-xs text-muted-foreground whitespace-nowrap">{fmtDateTime(row.original.submittedAt)}</span>,
    },
  ], []);

  const runAutoSyncWithFallback = async (targetMonth: string, forceFullBackfill: boolean) => {
    try {
      return await triggerAutoSheetSync(relayUrl, {
        secret: webhookSecret,
        month: targetMonth,
        forceManual: true,
        forceFullBackfill,
        throwOnError: true,
      });
    } catch (err) {
      if ((err as { status?: number })?.status === 403) {
        return await triggerAutoSheetSync(relayUrl, {
          month: targetMonth,
          throwOnError: true,
        });
      }
      throw err;
    }
  };

  const handleToggleAutoSync = async (checked: boolean) => {
    setAutoSync(checked);
    const id = parseSheetId(sheetInput) || sheetMeta?.sheetId || '';
    if (!id) return;
    setSyncing(true);
    try {
      await api.saveSheetsConfig({
        ...sheetMeta,
        sheetId: id,
        autoSync: checked,
        ...(checked ? { lastSyncError: '' } : {}),
      });
      if (checked && relayUrl) {
        const res = await runAutoSyncWithFallback(month || currentMonth, false);
        await api.saveSheetsConfig({
          ...sheetMeta,
          sheetId: id,
          autoSync: true,
          sheetTitle: res.sheetTitle || sheetMeta?.sheetTitle || '',
          lastSyncedAt: Date.now(),
          lastSyncedCount: res.added,
          lastSyncError: '',
        });
        toast.success(
          res.added > 0
            ? `Đã bật tự động đồng bộ & đẩy thêm ${res.added} dòng mới ✓`
            : 'Đã bật tự động đồng bộ Google Sheet ✓',
        );
      } else {
        toast.success(checked ? 'Đã bật tự động đồng bộ Google Sheet ✓' : 'Đã tạm tắt tự động đồng bộ Google Sheet');
      }
    } catch (err) {
      const msg = (err as Error)?.message || 'lỗi';
      void api.saveSheetsConfig({ ...sheetMeta, sheetId: id, autoSync: checked, lastSyncError: msg }).catch(() => {});
      toast.error('Lỗi đồng bộ Sheet: ' + msg);
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveSheet = async (syncNow: boolean) => {
    const id = parseSheetId(sheetInput);
    if (!id) return toast.error('Hãy dán link hoặc ID Google Sheet hợp lệ.');
    const targetMonth = month || currentMonth;
    const changedSheet = Boolean(sheetMeta?.sheetId && sheetMeta.sheetId !== id);
    setSyncing(true);
    try {
      await api.saveSheetsConfig({ ...sheetMeta, sheetId: id, autoSync, lastSyncError: '' });
      if (!syncNow) {
        if (relayUrl && autoSync) {
          const res = await runAutoSyncWithFallback(targetMonth, changedSheet);
          await api.saveSheetsConfig({
            ...sheetMeta,
            sheetId: id,
            autoSync,
            sheetTitle: res.sheetTitle || sheetMeta?.sheetTitle || '',
            lastSyncedAt: Date.now(),
            lastSyncedCount: res.added,
            lastSyncError: '',
          });
          toast.success(
            res.added > 0
              ? `Đã lưu Google Sheet ID & tự động đồng bộ ${res.added} dòng ✓`
              : 'Đã lưu Google Sheet ID & sẵn sàng 3 tab tự động ✓',
          );
        } else {
          toast.success('Đã lưu Google Sheet ID ✓');
        }
        return;
      }
      if (!relayUrl) {
        toast.error('Cần cấu hình URL Apps Script Web App (/exec) trong Luồng Zalo 24/7 để đẩy tự động.');
        return;
      }
      let res;
      try {
        res = await syncToGoogleSheetWebhook(relayUrl, webhookSecret, {
          sheetId: id,
          month: targetMonth,
          submissions: mergedSubmissions,
          performanceRows: performanceRows || [],
          pullFromFirestore: true,
          forceFullBackfill: true,
          autoSync,
        });
      } catch (err) {
        if ((err as { status?: number })?.status === 403) {
          res = await triggerAutoSheetSync(relayUrl, {
            month: targetMonth,
            throwOnError: true,
          });
        } else {
          throw err;
        }
      }
      await api.saveSheetsConfig({
        ...sheetMeta,
        sheetId: id,
        autoSync,
        sheetTitle: res.sheetTitle || sheetMeta?.sheetTitle || '',
        lastSyncedAt: Date.now(),
        lastSyncedCount: res.added,
        lastSyncError: '',
      });
      const baseMsg = res.added > 0
        ? `Đã đồng bộ ${res.added} dòng checklist mới`
        : 'Dữ liệu checklist đã khớp mới nhất (0 dòng mới)';
      const perfPart = res.perfCount > 0 ? ` · ${res.perfCount} dòng hiệu suất` : '';
      toast.success(`${baseMsg}${perfPart} sang 3 tab Google Sheet ✓`);
    } catch (err) {
      const msg = (err as Error)?.message || 'lỗi';
      void api.saveSheetsConfig({ ...sheetMeta, sheetId: id, autoSync, lastSyncError: msg }).catch(() => {});
      toast.error('Lỗi đồng bộ Sheet: ' + msg);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileSpreadsheet className="h-4 w-4 text-primary" />
                  Google Sheet &amp; Xuất CSV Checklist
                </CardTitle>
                {sheetMeta?.sheetId && (
                  <Badge variant={autoSync ? 'success' : 'secondary'}>
                    {autoSync ? 'Tự động đồng bộ: BẬT' : 'Tự động đồng bộ: TẮT'}
                  </Badge>
                )}
              </div>
              <CardDescription>
                {sheetMeta?.lastSyncedAt
                  ? `${sheetMeta.sheetTitle ? sheetMeta.sheetTitle + ' · ' : ''}Đồng bộ gần nhất: ${fmtDateTime(sheetMeta.lastSyncedAt)} (${sheetMeta.lastSyncedCount || 0} dòng mới)`
                  : 'Gắn link Google Sheet để tự động đẩy dữ liệu Đầu ca, Cuối ca & Đánh giá hiệu suất'}
              </CardDescription>
            </div>
            {sheetMeta?.sheetId && (
              <Button asChild size="sm" variant="outline">
                <a href={sheetUrlFromId(sheetMeta.sheetId)} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" />
                  Mở Google Sheet
                </a>
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {sheetMeta?.lastSyncError && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{sheetMeta.lastSyncError}</span>
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1">
              <Label htmlFor="v3-sheet-id">Link hoặc ID Google Sheet</Label>
              <Input
                id="v3-sheet-id"
                value={sheetInput}
                onChange={e => setSheetInput(e.target.value)}
                placeholder="https://docs.google.com/spreadsheets/d/.../edit"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={syncing} onClick={() => handleSaveSheet(false)}>
                Lưu ID
              </Button>
              <Button type="button" size="sm" disabled={syncing} onClick={() => handleSaveSheet(true)}>
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Đang đẩy…' : 'Đẩy Sheet ngay'}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/40 px-3 py-2">
            <label className="flex items-center gap-2.5 text-xs font-medium cursor-pointer select-none">
              <Switch checked={autoSync} disabled={syncing} onCheckedChange={handleToggleAutoSync} />
              <span>Tự động đồng bộ Google Sheet (ngay khi nhân viên nộp + định kỳ 5 phút)</span>
            </label>
            <span className="text-[11px] text-muted-foreground">
              4 tab: Checklist_DauCa · Checklist_CuoiCa_KiemKe · DanhGia_HieuSuat · DanhGia_Leader
            </span>
          </div>

          <p className="text-[11px] text-muted-foreground">
            Nếu Google Sheet thuộc tài khoản Gmail khác, hãy bấm Chia sẻ (Share) quyền Người chỉnh sửa (Editor) cho tài khoản đã deploy Apps Script.
          </p>

          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                const rows = mergedSubmissions.filter(s => s.reportType === 'dau_ca').map(submissionToDauCaRow);
                downloadCsv('MeDa_Checklist_DauCa.csv', DAU_CA_HEADERS, rows);
                toast.success('Đã tải CSV Checklist Đầu ca ✓');
              }}
            >
              <FileText className="h-3.5 w-3.5" />
              Xuất CSV Đầu ca
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                const rows = mergedSubmissions.filter(s => s.reportType !== 'dau_ca').map(submissionToCuoiCaRow);
                downloadCsv('MeDa_Checklist_CuoiCa.csv', CUOI_CA_HEADERS, rows);
                toast.success('Đã tải CSV Checklist Cuối ca ✓');
              }}
            >
              <FileText className="h-3.5 w-3.5" />
              Xuất CSV Cuối ca
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Danh sách Phiếu Checklist đã nộp ({filtered.length})</CardTitle>
              <CardDescription>Bấm vào từng dòng để xem toàn bộ câu trả lời và ảnh chụp thực tế</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={month === '' ? 'default' : 'outline'}
                onClick={() => setMonth('')}
              >
                Gần đây
              </Button>
              <Button
                type="button"
                size="sm"
                variant={month === currentMonth ? 'default' : 'outline'}
                onClick={() => setMonth(currentMonth)}
              >
                Tháng này
              </Button>
              <Input
                aria-label="Lọc theo tháng"
                type="month"
                value={month}
                onChange={e => setMonth(e.target.value)}
                className="w-40 h-8 text-xs"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {range && isLoadingMonth && mergedSubmissions.length === 0 && (
            <div className="space-y-2 py-1" aria-label="Đang tải danh sách phiếu">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          )}
          {isMonthError && (
            <p className="text-xs text-destructive">Không tải được danh sách phân trang tháng {month}.</p>
          )}

          <DataTable
            columns={columns}
            data={filtered}
            searchPlaceholder="Tìm nhân viên, ngày, cảnh báo nguyên liệu…"
            onRowClick={setSelectedSub}
            toolbar={
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['all', 'Tất cả'],
                    ['dau_ca', 'Đầu ca'],
                    ['cuoi_ca', 'Cuối ca'],
                    ['late', 'Muộn >30p'],
                    ['low_stock', 'Sắp hết hàng'],
                  ] as const
                ).map(([val, lbl]) => (
                  <Button
                    key={val}
                    type="button"
                    size="sm"
                    variant={filterType === val ? 'default' : 'outline'}
                    onClick={() => setFilterType(val)}
                  >
                    {lbl}
                  </Button>
                ))}
              </div>
            }
          />

          {range && hasNextPage && (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isFetchingNextPage}
                onClick={() => fetchNextPage()}
              >
                {isFetchingNextPage ? 'Đang tải thêm…' : 'Tải thêm phiếu cũ'}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedSub)} onOpenChange={open => { if (!open) setSelectedSub(null); }}>
        <DialogContent>
          {selectedSub && (
            <>
              <DialogHeader>
                <DialogTitle>{selectedSub.templateTitle || 'Chi tiết Checklist'}</DialogTitle>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {shortSubmissionCode(selectedSub.id) && (
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {shortSubmissionCode(selectedSub.id)}
                    </Badge>
                  )}
                  <span>
                    {selectedSub.employee}{selectedSub.matchedCode ? ` (${selectedSub.matchedCode})` : ''} · {selectedSub.date} · {fmtDateTime(selectedSub.submittedAt)}
                  </span>
                </div>
              </DialogHeader>
              <div className="space-y-3">
                {typeof selectedSub.structured?.photoStaleWarning === 'string' && selectedSub.structured.photoStaleWarning.trim() && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                    ⚠ Ảnh đối soát: {selectedSub.structured.photoStaleWarning}
                  </div>
                )}
                {Array.isArray(selectedSub.photos) && selectedSub.photos.some(p => p.dataUrl || p.note) && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {selectedSub.photos.map((p, idx) => (
                      <div key={idx} className="rounded-xl border p-2 space-y-1">
                        <div className="text-xs font-medium">{p.label}</div>
                        {isRenderablePhotoUrl(p.dataUrl) ? (
                          <img src={p.dataUrl} alt={p.label} className="max-h-48 w-full rounded-lg object-cover" />
                        ) : isDrivePhotoUrl(p.dataUrl) ? (
                          <a href={p.dataUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">
                            Mở ảnh trên Google Drive ↗
                          </a>
                        ) : null}
                        {p.note && <div className="text-xs text-muted-foreground">{p.note}</div>}
                      </div>
                    ))}
                  </div>
                )}
                <div className="divide-y rounded-xl border">
                  {(selectedSub.answers || []).map((ans, idx) => (
                    <div key={idx} className="p-2.5 text-xs space-y-1">
                      <div className="font-semibold">{ans.label}</div>
                      {Array.isArray(ans.rows) && ans.rows.length > 0 ? (
                        <div className="space-y-0.5 pl-2 border-l-2 border-primary/25 text-muted-foreground">
                          {ans.rows.map((row, rIdx) => (
                            <div key={rIdx}>
                              <span className="font-medium text-foreground">{row.label}:</span> {row.value || '—'}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-muted-foreground whitespace-pre-wrap">{ans.value || '—'}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function ChecklistsPanel(props: ChecklistsPanelProps) {
  const [queryClient] = React.useState(() => new QueryClient());

  return (
    <QueryClientProvider client={queryClient}>
      <Tabs defaultValue="submissions">
        <TabsList>
          <TabsTrigger value="submissions">Phiếu đã nộp</TabsTrigger>
          <TabsTrigger value="templates">Cấu hình mẫu Checklist</TabsTrigger>
        </TabsList>

        <TabsContent value="submissions">
          <ChecklistsSubmissionsView {...props} />
        </TabsContent>

        <TabsContent value="templates">
          <ChecklistTemplateEditor api={props.api} />
        </TabsContent>
      </Tabs>
    </QueryClientProvider>
  );
}
