'use client';

import * as React from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { ExternalLink, FileSpreadsheet, FileText, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Label } from '@/components/ui/input';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SHIFTS } from '@/lib/constants';
import { isLowStockWarning } from '@/lib/checklist-templates';
import {
  CUOI_CA_HEADERS,
  DAU_CA_HEADERS,
  downloadCsv,
  parseSheetId,
  sheetUrlFromId,
  submissionToCuoiCaRow,
  submissionToDauCaRow,
  syncToGoogleSheetWebhook,
} from '@/lib/sheets-export';
import { fmtDateTime } from '@/lib/utils';
import type { FirebaseApi } from '@/lib/firebase-service';
import type { ChecklistSubmission } from '@/lib/workforce-report';

interface ChecklistsPanelProps {
  api: FirebaseApi;
  submissions: ChecklistSubmission[];
  relayUrl: string;
  webhookSecret?: string;
}

export function ChecklistsPanel({ api, submissions, relayUrl, webhookSecret }: ChecklistsPanelProps) {
  const [filterType, setFilterType] = React.useState<'all' | 'dau_ca' | 'cuoi_ca' | 'late' | 'low_stock'>('all');
  const [selectedSub, setSelectedSub] = React.useState<ChecklistSubmission | null>(null);
  const [sheetInput, setSheetInput] = React.useState('');
  const [sheetMeta, setSheetMeta] = React.useState<{ sheetId?: string; lastSyncedAt?: number; lastSyncedCount?: number } | null>(null);
  const [syncing, setSyncing] = React.useState(false);

  React.useEffect(() => {
    return api.watchSheetsConfig(cfg => {
      setSheetMeta(cfg);
      if (cfg?.sheetId) setSheetInput(cfg.sheetId);
    });
  }, [api]);

  const filtered = React.useMemo(() => {
    return submissions.filter(s => {
      if (filterType === 'dau_ca') return s.reportType === 'dau_ca';
      if (filterType === 'cuoi_ca') return s.reportType !== 'dau_ca';
      if (filterType === 'late') return s.status === 'late';
      if (filterType === 'low_stock') return isLowStockWarning(s.lowStockAlert);
      return true;
    });
  }, [submissions, filterType]);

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
          {row.original.reportType === 'dau_ca' ? 'Đầu ca' : 'Cuối ca'}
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

  const handleSaveSheet = async (syncNow: boolean) => {
    const id = parseSheetId(sheetInput);
    if (!id) return toast.error('Hãy dán link hoặc ID Google Sheet hợp lệ.');
    setSyncing(true);
    try {
      await api.saveSheetsConfig({ ...sheetMeta, sheetId: id });
      if (!syncNow) {
        toast.success('Đã lưu Google Sheet ID ✓');
        return;
      }
      if (!relayUrl) {
        toast.error('Cần cấu hình URL Apps Script Web App (/exec) trong Luồng Zalo để đẩy tự động.');
        return;
      }
      const res = await syncToGoogleSheetWebhook(relayUrl, webhookSecret, {
        sheetId: id,
        month: new Date().toISOString().slice(0, 7),
        submissions,
      });
      toast.success(`Đã đồng bộ ${res.added} dòng mới sang Google Sheet ✓`);
    } catch (err) {
      toast.error('Lỗi đồng bộ Sheet: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileSpreadsheet className="h-4 w-4 text-primary" />
                Google Sheet &amp; Xuất CSV Checklist
              </CardTitle>
              <CardDescription>
                {sheetMeta?.lastSyncedAt
                  ? `Đồng bộ gần nhất: ${fmtDateTime(sheetMeta.lastSyncedAt)} (${sheetMeta.lastSyncedCount || 0} dòng)`
                  : 'Gắn link Google Sheet để tự động đẩy dữ liệu Đầu ca & Cuối ca'}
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
                <RefreshCw className="h-3.5 w-3.5" />
                Đẩy Sheet ngay
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                const rows = submissions.filter(s => s.reportType === 'dau_ca').map(submissionToDauCaRow);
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
                const rows = submissions.filter(s => s.reportType !== 'dau_ca').map(submissionToCuoiCaRow);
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
          <CardTitle>Danh sách Phiếu Checklist đã nộp ({filtered.length})</CardTitle>
          <CardDescription>Bấm vào từng dòng để xem toàn bộ câu trả lời và ảnh chụp thực tế</CardDescription>
        </CardHeader>
        <CardContent>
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
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedSub)} onOpenChange={open => { if (!open) setSelectedSub(null); }}>
        <DialogContent>
          {selectedSub && (
            <>
              <DialogHeader>
                <DialogTitle>{selectedSub.templateTitle || 'Chi tiết Checklist'}</DialogTitle>
                <div className="text-xs text-muted-foreground">
                  {selectedSub.employee}{selectedSub.matchedCode ? ` (${selectedSub.matchedCode})` : ''} · {selectedSub.date} · {fmtDateTime(selectedSub.submittedAt)}
                </div>
              </DialogHeader>
              <div className="space-y-3">
                {Array.isArray(selectedSub.photos) && selectedSub.photos.some(p => p.dataUrl) && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {selectedSub.photos.map((p, idx) => (
                      <div key={idx} className="rounded-xl border p-2 space-y-1">
                        <div className="text-xs font-medium">{p.label}</div>
                        {p.dataUrl && p.dataUrl.startsWith('data:image/') ? (
                          <img src={p.dataUrl} alt={p.label} className="max-h-48 w-full rounded-lg object-cover" />
                        ) : p.dataUrl ? (
                          <a href={p.dataUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">
                            Mở ảnh trên Google Drive ↗
                          </a>
                        ) : null}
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
