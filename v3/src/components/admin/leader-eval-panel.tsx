'use client';

import * as React from 'react';
import { ColumnDef } from '@tanstack/react-table';
import {
  AlertTriangle,
  Award,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ClipboardCheck,
  Clock,
  Coffee,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { DataTable } from '@/components/ui/data-table';
import { Input, Label, Textarea } from '@/components/ui/input';
import { KpiCard } from '@/components/ui/kpi-card';
import { todayVietnam } from '@/lib/checklist-templates';
import { TIMEZONE } from '@/lib/constants';
import type { WeekConfig } from '@/lib/cycle';
import type { RegistrationRecord } from '@/lib/scheduling';
import {
  DailyShiftRosterItem,
  LEADER_EVAL_HEADERS,
  LEADER_SHIFT_LABELS,
  LEADER_WORKING_HOURS_PRESETS,
  LeaderEvaluationEntry,
  RosterScheduleLike,
  STAGE1_OPTIONS,
  STAGE2_OPTIONS,
  STAGE3_OPTIONS,
  STAGE4_OPTIONS,
  buildDailyShiftRoster,
  evaluateLeaderShift,
  findMatchingEvaluation,
  formatCompliancePct,
  leaderEvalToSheetRow,
  summarizeLeaderEvaluations,
} from '@/lib/leader-evaluation';
import { downloadCsv, parseSheetId, sheetUrlFromId, triggerAutoSheetSync } from '@/lib/sheets-export';
import { cn, fmtDateTime } from '@/lib/utils';
import type { FirebaseApi, SheetsConfig } from '@/lib/firebase-service';
import type { StaffMember } from '@/lib/workforce-report';

interface LeaderEvalPanelProps {
  api: FirebaseApi;
  config: WeekConfig | null;
  schedule: RosterScheduleLike | null;
  registrations: RegistrationRecord[];
  staff: StaffMember[];
  relayUrl: string;
  webhookSecret?: string;
}

const CUSTOM_STAFF_VALUE = '__custom__';

function shiftIsoDate(iso: string, deltaDays: number): string {
  const base = Date.parse(iso + 'T12:00:00Z');
  if (!Number.isFinite(base)) return iso;
  return new Date(base + deltaDays * 86400000).toISOString().slice(0, 10);
}

function formatViDateLabel(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: TIMEZONE,
    }).format(new Date(iso + 'T12:00:00+07:00'));
  } catch {
    return iso;
  }
}

function gradeBadgeVariant(grade?: string): 'success' | 'default' | 'destructive' {
  if (grade === 'Xuất sắc') return 'success';
  if (grade === 'Đạt chuẩn') return 'default';
  return 'destructive';
}

function optionActiveTone(opt: string): string {
  if (opt === 'Đúng giờ' || opt === 'Đạt' || opt === 'Tốt') {
    return 'border-emerald-600 bg-emerald-600 text-white shadow-xs';
  }
  if (opt === 'Đi muộn có phép') {
    return 'border-amber-600 bg-amber-600 text-white shadow-xs';
  }
  return 'border-destructive bg-destructive text-destructive-foreground shadow-xs';
}

function StageOptionGroup({
  title,
  weightHint,
  options,
  value,
  onChange,
  scoreHint,
}: {
  title: string;
  weightHint: string;
  options: readonly string[];
  value: string;
  onChange: (next: string) => void;
  scoreHint: (opt: string) => string;
}) {
  return (
    <div className="rounded-xl border bg-muted/25 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">{title}</span>
        <span className="text-[11px] text-muted-foreground">{weightHint}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {options.map(opt => {
          const active = value === opt;
          return (
            <button
              key={opt}
              type="button"
              onClick={() => onChange(opt)}
              aria-pressed={active}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                active
                  ? optionActiveTone(opt)
                  : 'bg-background text-foreground border-border hover:bg-secondary/70',
              )}
            >
              <span>{opt}</span>
              <span className={cn('text-[10px]', active ? 'opacity-85' : 'text-muted-foreground')}>
                ({scoreHint(opt)})
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LeaderEvalPanel({
  api,
  config,
  schedule,
  registrations,
  staff,
  relayUrl,
  webhookSecret,
}: LeaderEvalPanelProps) {
  const [evaluations, setEvaluations] = React.useState<LeaderEvaluationEntry[]>([]);
  const [sheetMeta, setSheetMeta] = React.useState<SheetsConfig | null>(null);
  const [leaderSheetInput, setLeaderSheetInput] = React.useState('');

  const todayIso = React.useMemo(() => todayVietnam(), []);
  const yesterdayIso = React.useMemo(() => shiftIsoDate(todayIso, -1), [todayIso]);
  const [targetDate, setTargetDate] = React.useState(todayIso);
  const [activeRosterKey, setActiveRosterKey] = React.useState('');
  const [manualMode, setManualMode] = React.useState(false);

  const currentMonth = React.useMemo(() => todayIso.slice(0, 7), [todayIso]);
  const [monthFilter, setMonthFilter] = React.useState(currentMonth);
  const [staffFilter, setStaffFilter] = React.useState('all');
  const [gradeFilter, setGradeFilter] = React.useState<'all' | 'Xuất sắc' | 'Đạt chuẩn' | 'Cần nhắc nhở'>('all');

  const activeStaff = React.useMemo(
    () =>
      staff
        .filter(s => s.active)
        .sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code)),
    [staff],
  );

  // Automatic daily shift roster derived from published schedule or employee shift registrations
  const roster = React.useMemo(
    () =>
      buildDailyShiftRoster({
        date: targetDate,
        configWeek: config?.week,
        schedule,
        registrations,
        staff,
      }),
    [targetDate, config?.week, schedule, registrations, staff],
  );

  const rosterMatches = React.useMemo(
    () => roster.items.map(item => ({ item, existing: findMatchingEvaluation(evaluations, item) })),
    [roster.items, evaluations],
  );

  const doneCount = React.useMemo(() => rosterMatches.filter(m => Boolean(m.existing)).length, [rosterMatches]);
  const allRosterDone = rosterMatches.length > 0 && doneCount === rosterMatches.length;

  // Evaluation form state (shared cleanly by auto-roster and optional manual fallback)
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingCreatedAt, setEditingCreatedAt] = React.useState<number | undefined>(undefined);
  const [manualStaffCode, setManualStaffCode] = React.useState('');
  const [manualCustomEmployee, setManualCustomEmployee] = React.useState('');
  const [manualDate, setManualDate] = React.useState(todayIso);
  const [manualShiftLabel, setManualShiftLabel] = React.useState<string>('Ca tối');
  const [manualWorkingHours, setManualWorkingHours] = React.useState<string>('18h - 22h');

  const [stage1PreShift, setStage1PreShift] = React.useState<string>('Đúng giờ');
  const [stage2Setup, setStage2Setup] = React.useState<string>('Đạt');
  const [stage3Service, setStage3Service] = React.useState<string>('Đạt');
  const [stage4Closing, setStage4Closing] = React.useState<string>('Đạt');
  const [cupsSold, setCupsSold] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [syncingSheet, setSyncingSheet] = React.useState(false);

  React.useEffect(() => {
    const unsubEvals = api.watchLeaderEvaluations(setEvaluations, err => {
      toast.error('Không tải được danh sách đánh giá Leader: ' + err.message);
    });
    const unsubSheets = api.watchSheetsConfig(cfg => {
      setSheetMeta(cfg);
      setLeaderSheetInput(cfg?.leaderSheetId || '');
    });
    return () => {
      unsubEvals();
      unsubSheets();
    };
  }, [api]);

  const applyEvaluationFields = React.useCallback((existing: LeaderEvaluationEntry | null) => {
    if (existing) {
      setEditingId(existing.id);
      setEditingCreatedAt(existing.createdAt);
      setStage1PreShift(existing.stage1PreShift || 'Đúng giờ');
      setStage2Setup(existing.stage2Setup || 'Đạt');
      setStage3Service(existing.stage3Service || 'Đạt');
      setStage4Closing(existing.stage4Closing || 'Đạt');
      setCupsSold(existing.cupsSold === null || existing.cupsSold === undefined ? '' : String(existing.cupsSold));
      setNotes(existing.notes || '');
    } else {
      setEditingId(null);
      setEditingCreatedAt(undefined);
      setStage1PreShift('Đúng giờ');
      setStage2Setup('Đạt');
      setStage3Service('Đạt');
      setStage4Closing('Đạt');
      setCupsSold('');
      setNotes('');
    }
  }, []);

  const selectRosterItem = React.useCallback(
    (item: DailyShiftRosterItem) => {
      setManualMode(false);
      setActiveRosterKey(item.key);
      applyEvaluationFields(findMatchingEvaluation(evaluations, item));
    },
    [evaluations, applyEvaluationFields],
  );

  // Auto-select first pending shift card whenever roster changes and nothing valid is selected
  React.useEffect(() => {
    if (manualMode) return;
    if (!rosterMatches.length) {
      setActiveRosterKey('');
      return;
    }
    const existingSelection = rosterMatches.find(m => m.item.key === activeRosterKey);
    if (!existingSelection) {
      const nextTarget = rosterMatches.find(m => !m.existing) || rosterMatches[0];
      setActiveRosterKey(nextTarget.item.key);
      applyEvaluationFields(nextTarget.existing);
    }
  }, [rosterMatches, activeRosterKey, manualMode, applyEvaluationFields]);

  React.useEffect(() => {
    if (!manualStaffCode && activeStaff.length > 0) {
      setManualStaffCode(activeStaff[0].code);
    } else if (!manualStaffCode && activeStaff.length === 0) {
      setManualStaffCode(CUSTOM_STAFF_VALUE);
    }
  }, [activeStaff, manualStaffCode]);

  const activeEntry = React.useMemo(
    () => rosterMatches.find(m => m.item.key === activeRosterKey) || null,
    [rosterMatches, activeRosterKey],
  );

  const preview = React.useMemo(
    () =>
      evaluateLeaderShift({
        stage1PreShift,
        stage2Setup,
        stage3Service,
        stage4Closing,
      }),
    [stage1PreShift, stage2Setup, stage3Service, stage4Closing],
  );

  const monthEntries = React.useMemo(() => {
    if (!monthFilter) return evaluations;
    return evaluations.filter(e => String(e.date || '').startsWith(monthFilter));
  }, [evaluations, monthFilter]);

  const summary = React.useMemo(() => summarizeLeaderEvaluations(monthEntries), [monthEntries]);

  const filteredEntries = React.useMemo(() => {
    return monthEntries.filter(item => {
      if (staffFilter !== 'all') {
        const key = item.employeeCode || item.employee;
        if (key !== staffFilter) return false;
      }
      if (gradeFilter !== 'all') {
        const g = item.grade || evaluateLeaderShift(item).grade;
        if (g !== gradeFilter) return false;
      }
      return true;
    });
  }, [monthEntries, staffFilter, gradeFilter]);

  const staffFilterOptions = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const s of activeStaff) map.set(s.code, `${s.name} (${s.code})`);
    for (const e of evaluations) {
      const k = e.employeeCode || e.employee;
      if (k && !map.has(k)) map.set(k, e.employeeCode ? `${e.employee} (${e.employeeCode})` : e.employee);
    }
    return [...map.entries()];
  }, [activeStaff, evaluations]);

  const runSheetSyncNow = async (forceManual = true) => {
    if (!relayUrl) {
      return {
        ok: false,
        skipped: true,
        added: 0,
        dauCaAdded: 0,
        cuoiCaAdded: 0,
        perfCount: 0,
        leaderCount: 0,
        sheetTitle: '',
        leaderSheetTitle: '',
        tabNames: [] as string[],
      };
    }
    try {
      return await triggerAutoSheetSync(relayUrl, {
        secret: webhookSecret,
        forceManual,
        throwOnError: true,
      });
    } catch (err) {
      if ((err as { status?: number })?.status === 403) {
        return await triggerAutoSheetSync(relayUrl, { throwOnError: true });
      }
      throw err;
    }
  };

  const fillPerfect = () => {
    setStage1PreShift('Đúng giờ');
    setStage2Setup('Đạt');
    setStage3Service('Tốt');
    setStage4Closing('Đạt');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    let employee = '';
    let employeeCode = '';
    let evalDate = targetDate;
    let evalShift = 'Ca tối';
    let evalHours = '18h - 22h';

    if (!manualMode && activeEntry) {
      employee = activeEntry.item.employee;
      employeeCode = activeEntry.item.employeeCode;
      evalDate = activeEntry.item.date;
      evalShift = activeEntry.item.shiftLabel;
      evalHours = activeEntry.item.workingHours;
    } else {
      const chosenStaff = activeStaff.find(s => s.code === manualStaffCode);
      employee = chosenStaff ? chosenStaff.name : manualCustomEmployee.trim();
      employeeCode = chosenStaff ? chosenStaff.code : '';
      evalDate = manualDate;
      evalShift = manualShiftLabel;
      evalHours = manualWorkingHours.trim() || '18h - 22h';
    }

    if (!employee) {
      toast.error('Chưa xác định được nhân viên để đánh giá.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(evalDate)) {
      toast.error('Ngày làm việc không hợp lệ.');
      return;
    }
    const parsedCups = cupsSold.trim() === '' ? null : Math.max(0, Math.round(Number(cupsSold)));
    if (parsedCups !== null && !Number.isFinite(parsedCups)) {
      toast.error('Số cốc bán ra không hợp lệ.');
      return;
    }

    setSaving(true);
    try {
      const payload: Omit<LeaderEvaluationEntry, 'id'> = {
        date: evalDate,
        employee: employee.slice(0, 60),
        employeeCode,
        shiftLabel: evalShift,
        workingHours: evalHours,
        stage1PreShift,
        stage2Setup,
        stage3Service,
        stage4Closing,
        cupsSold: parsedCups,
        complianceRate: preview.complianceRate,
        grade: preview.grade,
        notes: notes.trim().slice(0, 500),
        evaluator: api.getCurrentEmail() || 'Leader',
        ...(editingCreatedAt ? { createdAt: editingCreatedAt } : {}),
      };

      const targetDocId = editingId || activeEntry?.existing?.id;
      const savedId = await api.saveLeaderEvaluation(payload, targetDocId);

      const hasSheetTarget = Boolean(sheetMeta?.leaderSheetId || sheetMeta?.sheetId);
      const canSyncNow = Boolean(relayUrl && hasSheetTarget && sheetMeta?.autoSync !== false);
      let syncNote = '';
      if (canSyncNow) {
        try {
          await runSheetSyncNow(true);
          syncNote = ' & đã đồng bộ tab DanhGia_Leader ✓';
        } catch (syncErr) {
          syncNote = ' (lưu DB xong, đồng bộ Sheet lỗi: ' + ((syncErr as Error)?.message || 'lỗi') + ')';
        }
      }

      toast.success(
        `${targetDocId ? 'Đã cập nhật' : 'Đã chấm'} ca ${employee}: ${formatCompliancePct(preview.complianceRate)} (${preview.grade})${syncNote}`,
      );

      if (!manualMode && activeEntry) {
        // Auto-advance to the next unevaluated person on today's schedule
        const nextPending = rosterMatches.find(m => m.item.key !== activeEntry.item.key && !m.existing);
        if (nextPending) {
          setActiveRosterKey(nextPending.item.key);
          applyEvaluationFields(null);
        } else {
          setEditingId(savedId);
        }
      } else {
        setManualMode(false);
        setEditingId(null);
        setEditingCreatedAt(undefined);
        applyEvaluationFields(null);
      }
    } catch (err) {
      toast.error('Không lưu được đánh giá: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (row: LeaderEvaluationEntry) => {
    const inCurrentRoster = rosterMatches.find(
      m => m.existing?.id === row.id || (m.item.date === row.date && m.item.shiftLabel === row.shiftLabel && ((row.employeeCode && m.item.employeeCode === row.employeeCode) || m.item.employee.toLowerCase() === row.employee.toLowerCase())),
    );
    if (inCurrentRoster && row.date === targetDate) {
      setManualMode(false);
      setActiveRosterKey(inCurrentRoster.item.key);
      applyEvaluationFields(row);
    } else {
      setManualMode(true);
      applyEvaluationFields(row);
      const match = activeStaff.find(
        s => (row.employeeCode && s.code === row.employeeCode) || s.name.toLowerCase() === row.employee.toLowerCase(),
      );
      if (match) {
        setManualStaffCode(match.code);
        setManualCustomEmployee('');
      } else {
        setManualStaffCode(CUSTOM_STAFF_VALUE);
        setManualCustomEmployee(row.employee);
      }
      setManualDate(row.date || todayIso);
      setManualShiftLabel(row.shiftLabel || 'Ca tối');
      setManualWorkingHours(row.workingHours || '18h - 22h');
    }
    document.getElementById('leader-eval-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleDelete = async (row: LeaderEvaluationEntry) => {
    try {
      await api.deleteLeaderEvaluation(row.id);
      if (editingId === row.id) applyEvaluationFields(null);
      if (relayUrl && (sheetMeta?.leaderSheetId || sheetMeta?.sheetId) && sheetMeta?.autoSync !== false) {
        void runSheetSyncNow(true).catch(() => {});
      }
      toast.success(`Đã xóa đánh giá của ${row.employee} (${row.date}) ✓`);
    } catch (err) {
      toast.error('Lỗi xóa đánh giá: ' + ((err as Error)?.message || 'lỗi'));
    }
  };

  const handleSaveLeaderSheet = async (syncNow: boolean) => {
    const trimmed = leaderSheetInput.trim();
    const parsedExtra = trimmed ? parseSheetId(trimmed) : '';
    if (trimmed && !parsedExtra) {
      toast.error('Link hoặc ID Google Sheet Leader không hợp lệ.');
      return;
    }
    const baseSheetId = sheetMeta?.sheetId || parsedExtra || '';
    if (!baseSheetId) {
      toast.error('Hãy gắn Google Sheet chính trong mục Checklist & Sheet hoặc dán link Google Sheet Leader.');
      return;
    }

    setSyncingSheet(true);
    try {
      await api.saveSheetsConfig({
        ...sheetMeta,
        sheetId: baseSheetId,
        leaderSheetId: parsedExtra || '',
        autoSync: sheetMeta?.autoSync !== false,
        lastSyncError: '',
      });
      if (!syncNow) {
        if (relayUrl) {
          const res = await runSheetSyncNow(true);
          toast.success(
            parsedExtra
              ? `Đã gắn Sheet Leader (${res.leaderSheetTitle || 'OK'}) & đồng bộ ${res.leaderCount} dòng ✓`
              : `Đã lưu cấu hình đồng bộ tab DanhGia_Leader (${res.leaderCount} dòng) ✓`,
          );
        } else {
          toast.success('Đã lưu cấu hình Google Sheet Leader ✓');
        }
        return;
      }
      if (!relayUrl) {
        toast.error('Cần cấu hình URL Apps Script Web App (/exec) trong Luồng Zalo 24/7 để đẩy Sheet.');
        return;
      }
      const res = await runSheetSyncNow(true);
      toast.success(`Đã đồng bộ ${res.leaderCount} phiếu đánh giá Leader lên tab DanhGia_Leader ✓`);
    } catch (err) {
      const msg = (err as Error)?.message || 'lỗi';
      void api.saveSheetsConfig({ ...sheetMeta, sheetId: baseSheetId, leaderSheetId: parsedExtra || '', lastSyncError: msg }).catch(() => {});
      toast.error('Lỗi đồng bộ Sheet Leader: ' + msg);
    } finally {
      setSyncingSheet(false);
    }
  };

  const columns: ColumnDef<LeaderEvaluationEntry>[] = React.useMemo(
    () => [
      {
        accessorKey: 'date',
        header: 'Ngày & Ca',
        cell: ({ row }) => (
          <div className="text-xs whitespace-nowrap">
            <div className="font-medium">{row.original.date}</div>
            <div className="text-muted-foreground">
              {row.original.shiftLabel} · {row.original.workingHours}
            </div>
          </div>
        ),
      },
      {
        accessorKey: 'employee',
        header: 'Nhân viên',
        cell: ({ row }) => (
          <div>
            <div className="font-medium text-sm">{row.original.employee}</div>
            {row.original.employeeCode && (
              <div className="text-xs font-mono text-muted-foreground">{row.original.employeeCode}</div>
            )}
          </div>
        ),
      },
      {
        id: 'stages',
        header: '4 giai đoạn (I → IV)',
        cell: ({ row }) => (
          <div className="text-xs space-y-0.5 min-w-[190px]">
            <div>
              <span className="text-muted-foreground">I:</span> {row.original.stage1PreShift} ·{' '}
              <span className="text-muted-foreground">II:</span> {row.original.stage2Setup}
            </div>
            <div>
              <span className="text-muted-foreground">III:</span> {row.original.stage3Service} ·{' '}
              <span className="text-muted-foreground">IV:</span> {row.original.stage4Closing}
            </div>
          </div>
        ),
      },
      {
        accessorKey: 'cupsSold',
        header: 'Cốc bán',
        cell: ({ row }) => (
          <span className="text-xs font-medium tabular-nums">
            {row.original.cupsSold === null || row.original.cupsSold === undefined ? '—' : row.original.cupsSold}
          </span>
        ),
      },
      {
        id: 'compliance',
        header: 'Tuân thủ & Xếp loại',
        cell: ({ row }) => {
          const calc = evaluateLeaderShift(row.original);
          const rate = row.original.complianceRate ?? calc.complianceRate;
          const grade = row.original.grade || calc.grade;
          return (
            <div className="flex flex-col items-start gap-1">
              <span className="text-xs font-bold tabular-nums">{formatCompliancePct(rate)}</span>
              <Badge variant={gradeBadgeVariant(grade)}>{grade}</Badge>
            </div>
          );
        },
      },
      {
        accessorKey: 'notes',
        header: 'Ghi chú vận hành',
        cell: ({ row }) => (
          <div className="text-xs text-muted-foreground max-w-[240px] line-clamp-2" title={row.original.notes || ''}>
            {row.original.notes || '—'}
          </div>
        ),
      },
      {
        id: 'actions',
        header: 'Thao tác',
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`Sửa đánh giá ${row.original.employee}`}
              onClick={() => handleEdit(row.original)}
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              aria-label={`Xóa đánh giá ${row.original.employee}`}
              onClick={() => handleDelete(row.original)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rosterMatches, activeStaff, targetDate, editingId, relayUrl, sheetMeta],
  );

  const activeSheetId = sheetMeta?.leaderSheetId || sheetMeta?.sheetId || '';
  const showQuickRosterForm = !manualMode && Boolean(activeEntry);

  return (
    <div className="space-y-4">
      {/* 1. Primary Workflow: Auto-Loaded Today Working Shifts */}
      <Card id="leader-eval-form">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <UserCheck className="h-4 w-4 text-primary" />
                  Chấm ca làm hôm nay (tự động từ lịch làm)
                </CardTitle>
                {roster.source === 'schedule' && <Badge variant="success">Theo lịch công bố</Badge>}
                {roster.source === 'registration' && <Badge variant="warning">Theo đơn đăng ký nhân viên</Badge>}
                {roster.items.length > 0 && (
                  <Badge variant={allRosterDone ? 'success' : 'secondary'}>
                    {doneCount}/{roster.items.length} ca đã chấm
                  </Badge>
                )}
              </div>
              <CardDescription className="capitalize">
                {formatViDateLabel(targetDate)} ({targetDate}) — chỉ cần chọn thẻ nhân viên làm ca rồi chấm 4 giai đoạn
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={targetDate === yesterdayIso ? 'default' : 'outline'}
                onClick={() => {
                  setManualMode(false);
                  setActiveRosterKey('');
                  setTargetDate(yesterdayIso);
                }}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Hôm qua
              </Button>
              <Button
                type="button"
                size="sm"
                variant={targetDate === todayIso ? 'default' : 'outline'}
                onClick={() => {
                  setManualMode(false);
                  setActiveRosterKey('');
                  setTargetDate(todayIso);
                }}
              >
                <CalendarDays className="h-3.5 w-3.5" />
                Hôm nay
              </Button>
              <Button
                type="button"
                size="sm"
                variant={manualMode ? 'default' : 'ghost'}
                onClick={() => {
                  if (manualMode) {
                    setManualMode(false);
                  } else {
                    setManualMode(true);
                    setManualDate(targetDate);
                    applyEvaluationFields(null);
                  }
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                {manualMode ? 'Quay lại lịch hôm nay' : 'Chấm ngoài lịch'}
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Today's Auto-Loaded Employee Cards */}
          {rosterMatches.length > 0 ? (
            <div className="space-y-2">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {rosterMatches.map(({ item, existing }) => {
                  const selected = !manualMode && activeRosterKey === item.key;
                  const evalSummary = existing
                    ? {
                        rate: existing.complianceRate ?? evaluateLeaderShift(existing).complianceRate,
                        grade: existing.grade || evaluateLeaderShift(existing).grade,
                      }
                    : null;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => selectRosterItem(item)}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-xl border p-3 text-left transition-all cursor-pointer',
                        selected
                          ? 'border-primary bg-primary/8 ring-2 ring-primary/25 shadow-xs'
                          : 'bg-background hover:bg-secondary/50',
                      )}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-sm truncate">
                          {item.employee}
                          {item.employeeCode && (
                            <span className="ml-1.5 font-mono text-xs text-muted-foreground">({item.employeeCode})</span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {item.shiftLabel} · {item.workingHours}
                        </div>
                      </div>
                      {evalSummary ? (
                        <Badge variant={gradeBadgeVariant(evalSummary.grade)}>
                          {formatCompliancePct(evalSummary.rate)}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-amber-700 border-amber-500/40 bg-amber-500/10">
                          Chưa chấm
                        </Badge>
                      )}
                    </button>
                  );
                })}
              </div>

              {allRosterDone && !manualMode && (
                <div className="rounded-xl border border-emerald-600/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
                  Đã chấm xong toàn bộ {roster.items.length} ca làm trong ngày {targetDate} ✓ — bấm vào từng thẻ phía trên nếu muốn cập nhật lại.
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed bg-muted/25 px-4 py-3 text-xs text-muted-foreground">
              <span>
                Chưa có ca làm nào được công bố hoặc nhân viên đăng ký cho ngày {targetDate}
                {roster.dayIdx > 4 ? ' (Cuối tuần Thứ 7/CN nghỉ)' : ''}.
              </span>
              {!manualMode && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setManualMode(true);
                    setManualDate(targetDate);
                    applyEvaluationFields(null);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Chấm ngoài lịch
                </Button>
              )}
            </div>
          )}

          {/* Evaluation Form (Auto-filled identity/date from selected shift card, or optional manual fallback) */}
          {(showQuickRosterForm || manualMode) && (
            <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border bg-muted/15 p-3.5 sm:p-4">
              {showQuickRosterForm && activeEntry ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold">
                        Đang chấm: {activeEntry.item.employee}
                        {activeEntry.item.employeeCode ? ` (${activeEntry.item.employeeCode})` : ''}
                      </span>
                      <Badge variant="outline">
                        {activeEntry.item.shiftLabel} · {activeEntry.item.workingHours}
                      </Badge>
                      {activeEntry.existing && <Badge variant="warning">Đang sửa phiếu đã chấm</Badge>}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Tự động lấy ngày {activeEntry.item.date} và thông tin ca từ lịch làm việc
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={fillPerfect}>
                    <Sparkles className="h-3.5 w-3.5" />
                    Điền nhanh Xuất sắc (100%)
                  </Button>
                </div>
              ) : (
                <div className="space-y-3 border-b pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold">
                      {editingId ? 'Sửa phiếu Đánh giá Leader' : 'Chấm bổ sung ngoài lịch'}
                    </span>
                    <Button type="button" size="sm" variant="outline" onClick={fillPerfect}>
                      <Sparkles className="h-3.5 w-3.5" />
                      Điền nhanh Xuất sắc (100%)
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor="leader-staff-select">Nhân viên *</Label>
                      {activeStaff.length > 0 ? (
                        <div className="space-y-1.5">
                          <select
                            id="leader-staff-select"
                            value={manualStaffCode}
                            onChange={e => setManualStaffCode(e.target.value)}
                            className="flex h-10 w-full rounded-xl border border-input bg-background px-3 text-sm"
                          >
                            {activeStaff.map(s => (
                              <option key={s.code} value={s.code}>
                                {s.name} ({s.code})
                              </option>
                            ))}
                            <option value={CUSTOM_STAFF_VALUE}>Khác (nhập tay tên)…</option>
                          </select>
                          {manualStaffCode === CUSTOM_STAFF_VALUE && (
                            <Input
                              value={manualCustomEmployee}
                              onChange={e => setManualCustomEmployee(e.target.value)}
                              placeholder="Nhập tên nhân viên…"
                              required
                            />
                          )}
                        </div>
                      ) : (
                        <Input
                          id="leader-staff-select"
                          value={manualCustomEmployee}
                          onChange={e => setManualCustomEmployee(e.target.value)}
                          placeholder="VD: Nguyên, Văn…"
                          required
                        />
                      )}
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="leader-eval-date">Ngày làm việc *</Label>
                      <Input
                        id="leader-eval-date"
                        type="date"
                        value={manualDate}
                        onChange={e => setManualDate(e.target.value)}
                        required
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label>Ca &amp; Giờ làm việc</Label>
                      <div className="flex flex-wrap gap-1">
                        {LEADER_SHIFT_LABELS.map(label => (
                          <Button
                            key={label}
                            type="button"
                            size="sm"
                            variant={manualShiftLabel === label ? 'default' : 'outline'}
                            onClick={() => setManualShiftLabel(label)}
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                      <Input
                        value={manualWorkingHours}
                        onChange={e => setManualWorkingHours(e.target.value)}
                        placeholder="VD: 18h - 22h"
                        list="leader-hours-presets"
                      />
                      <datalist id="leader-hours-presets">
                        {LEADER_WORKING_HOURS_PRESETS.map(p => (
                          <option key={p} value={p} />
                        ))}
                      </datalist>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <StageOptionGroup
                  title="I. Trước ca (Giờ giấc)"
                  weightHint="Trọng số 25%"
                  options={STAGE1_OPTIONS}
                  value={stage1PreShift}
                  onChange={setStage1PreShift}
                  scoreHint={opt => (opt === 'Đúng giờ' ? '100%' : opt === 'Đi muộn có phép' ? '50%' : '0%')}
                />
                <StageOptionGroup
                  title="II. Đầu ca (Setup)"
                  weightHint="Trọng số 25%"
                  options={STAGE2_OPTIONS}
                  value={stage2Setup}
                  onChange={setStage2Setup}
                  scoreHint={opt => (opt === 'Đạt' ? '100%' : '0%')}
                />
                <StageOptionGroup
                  title="III. Trong ca (Phục vụ)"
                  weightHint="Trọng số 25%"
                  options={STAGE3_OPTIONS}
                  value={stage3Service}
                  onChange={setStage3Service}
                  scoreHint={opt => (opt === 'Tốt' ? '100%' : opt === 'Đạt' ? '80%' : '40%')}
                />
                <StageOptionGroup
                  title="IV. Cuối ca (Báo cáo)"
                  weightHint="Trọng số 25%"
                  options={STAGE4_OPTIONS}
                  value={stage4Closing}
                  onChange={setStage4Closing}
                  scoreHint={opt => (opt === 'Đạt' ? '100%' : '0%')}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="leader-cups-sold">Cốc bán ra (không bắt buộc)</Label>
                  <Input
                    id="leader-cups-sold"
                    type="number"
                    min={0}
                    value={cupsSold}
                    onChange={e => setCupsSold(e.target.value)}
                    placeholder="Để trống hoặc nhập số cốc"
                  />
                </div>
                <div className="md:col-span-2 space-y-1">
                  <Label htmlFor="leader-eval-notes">Ghi chú vận hành</Label>
                  <Textarea
                    id="leader-eval-notes"
                    rows={2}
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="Nhận xét giao tiếp khách, pha chế, vệ sinh, KPI bán hàng hoặc vấn đề cần cải thiện…"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background px-4 py-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xs font-medium text-muted-foreground">Tuân thủ:</span>
                  <span className="text-xl font-bold tabular-nums">{formatCompliancePct(preview.complianceRate)}</span>
                  <Badge variant={gradeBadgeVariant(preview.grade)} className="text-xs px-3 py-1">
                    {preview.grade}
                  </Badge>
                </div>
                <Button type="submit" disabled={saving}>
                  <CheckCircle2 className="h-4 w-4" />
                  {saving
                    ? 'Đang lưu & đồng bộ…'
                    : (editingId || activeEntry?.existing)
                      ? 'Cập nhật đánh giá & Đồng bộ Sheet'
                      : 'Lưu đánh giá & Đồng bộ Sheet'}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* 2. 4 Leader KPIs + Per-Employee Compliance Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard title="Tổng số ca đánh giá" value={`${summary.totalShifts} ca`} icon={<ClipboardCheck />} />
        <KpiCard
          title="Tỷ lệ đúng giờ"
          value={formatCompliancePct(summary.onTimeRate)}
          icon={<Clock />}
          tone={summary.onTimeRate >= 85 ? 'success' : summary.onTimeRate >= 65 ? 'warning' : 'danger'}
          progress={summary.onTimeRate}
        />
        <KpiCard title="Tổng cốc bán ra" value={`${summary.totalCups} cốc`} icon={<Coffee />} tone="primary" />
        <KpiCard title="Ca xuất sắc (>=90%)" value={`${summary.excellentCount} ca`} icon={<Award />} tone="success" />
      </div>

      {summary.byEmployee.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">So sánh tuân thủ theo nhân sự ({monthFilter || 'Tất cả'})</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {summary.byEmployee.map(item => {
                const grade = item.avgCompliance >= 90 ? 'Xuất sắc' : item.avgCompliance >= 75 ? 'Đạt chuẩn' : 'Cần nhắc nhở';
                return (
                  <div key={`${item.employeeCode}-${item.employee}`} className="rounded-xl border bg-muted/30 p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm truncate">
                        {item.employee}
                        {item.employeeCode ? ` (${item.employeeCode})` : ''}
                      </span>
                      <Badge variant={gradeBadgeVariant(grade)}>{formatCompliancePct(item.avgCompliance)}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {item.count} ca · {item.excellentCount} ca xuất sắc · {item.totalCups} cốc
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 3. Sync Sheet & CSV Card */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileSpreadsheet className="h-4 w-4 text-primary" />
                Đồng bộ tab DanhGia_Leader sang Google Sheet
              </CardTitle>
              <CardDescription>
                {activeSheetId
                  ? `Đang đồng bộ tự động vào tab DanhGia_Leader (${sheetMeta?.leaderSheetTitle || sheetMeta?.sheetTitle || activeSheetId})`
                  : 'Hãy gắn Google Sheet ở mục Checklist & Sheet hoặc dán link Google Sheet Leader bên dưới'}
              </CardDescription>
            </div>
            {activeSheetId && (
              <Button asChild size="sm" variant="outline">
                <a href={sheetUrlFromId(activeSheetId)} target="_blank" rel="noopener noreferrer">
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
              <Label htmlFor="leader-sheet-id">Link Google Sheet riêng cho Leader (để trống = dùng chung Sheet chính)</Label>
              <Input
                id="leader-sheet-id"
                value={leaderSheetInput}
                onChange={e => setLeaderSheetInput(e.target.value)}
                placeholder="Để trống để đồng bộ vào tab DanhGia_Leader của Sheet chính, hoặc dán URL Sheet riêng…"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={syncingSheet} onClick={() => handleSaveLeaderSheet(false)}>
                Lưu cấu hình
              </Button>
              <Button type="button" size="sm" disabled={syncingSheet} onClick={() => handleSaveLeaderSheet(true)}>
                <RefreshCw className={cn('h-3.5 w-3.5', syncingSheet && 'animate-spin')} />
                {syncingSheet ? 'Đang đẩy…' : 'Đẩy Sheet ngay'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  const rows = filteredEntries.map(leaderEvalToSheetRow);
                  downloadCsv('MeDa_DanhGia_Leader.csv', LEADER_EVAL_HEADERS, rows);
                  toast.success('Đã tải CSV Đánh giá Leader ✓');
                }}
              >
                <FileText className="h-3.5 w-3.5" />
                Xuất CSV
              </Button>
            </div>
          </div>

          {sheetMeta?.lastSyncedAt && (
            <p className="text-[11px] text-muted-foreground">
              Lần đồng bộ hệ thống gần nhất: {fmtDateTime(sheetMeta.lastSyncedAt)} · Tự động chạy ngay khi lưu/sửa/xóa và mỗi 5 phút 24/7.
            </p>
          )}
        </CardContent>
      </Card>

      {/* 4. History Table */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Bảng theo dõi Đánh giá Leader ({filteredEntries.length})</CardTitle>
              <CardDescription>Lịch sử chấm điểm 4 giai đoạn theo từng ca &amp; nhân sự</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={monthFilter === '' ? 'default' : 'outline'}
                onClick={() => setMonthFilter('')}
              >
                Tất cả
              </Button>
              <Button
                type="button"
                size="sm"
                variant={monthFilter === currentMonth ? 'default' : 'outline'}
                onClick={() => setMonthFilter(currentMonth)}
              >
                Tháng này
              </Button>
              <Input
                aria-label="Lọc đánh giá theo tháng"
                type="month"
                value={monthFilter}
                onChange={e => setMonthFilter(e.target.value)}
                className="w-40 h-8 text-xs"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <DataTable
            columns={columns}
            data={filteredEntries}
            searchPlaceholder="Tìm nhân viên, ca làm, ghi chú vận hành…"
            toolbar={
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Lọc theo nhân viên"
                  value={staffFilter}
                  onChange={e => setStaffFilter(e.target.value)}
                  className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                >
                  <option value="all">Tất cả nhân sự</option>
                  {staffFilterOptions.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                {(['all', 'Xuất sắc', 'Đạt chuẩn', 'Cần nhắc nhở'] as const).map(val => (
                  <Button
                    key={val}
                    type="button"
                    size="sm"
                    variant={gradeFilter === val ? 'default' : 'outline'}
                    onClick={() => setGradeFilter(val)}
                  >
                    {val === 'all' ? 'Tất cả xếp loại' : val}
                  </Button>
                ))}
              </div>
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}
