'use client';

import * as React from 'react';
import { format } from 'date-fns';
import { ColumnDef } from '@tanstack/react-table';
import {
  DndContext,
  DragEndEvent,
  PointerSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  AlertTriangle,
  CalendarClock,
  ClipboardList,
  FileDown,
  GripVertical,
  Lock,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { DataTable } from '@/components/ui/data-table';
import { Input, Label } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { DAY_NAMES, SHIFTS } from '@/lib/constants';
import {
  AutoSchedule,
  WEEKDAY_LABELS,
  WeekConfig,
  formatDeadlineVietnam,
  getNextResetTime,
  isRegistrationOpen,
  normalizeAutoSchedule,
  windowForWeek,
} from '@/lib/cycle';
import {
  RegistrationRecord,
  ScheduleAssignment,
  buildSchedule,
  resultToCells,
  weekRegistrations,
} from '@/lib/scheduling';
import { exportSchedulePDF } from '@/lib/pdf-export';
import { ZaloOperationsConfig, ZaloPublicConfig, dispatchZaloNotification, formatZaloMessage } from '@/lib/zalo-flow';
import { cn, dayDate, fmtDateTime, fmtDayMonth } from '@/lib/utils';
import type { FirebaseApi } from '@/lib/firebase-service';
import type { StaffMember } from '@/lib/workforce-report';

interface DraggablePersonProps {
  id: string;
  name: string;
  code?: string;
  regCount?: number;
  assignedCount: number;
}

function DraggablePerson({ id, name, code, regCount, assignedCount }: DraggablePersonProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: 'person:' + id,
    data: { name, code },
  });
  const style = transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border bg-card px-2.5 py-1.5 text-xs font-medium shadow-xs transition-all duration-150 hover:border-primary/45 hover:shadow-sm touch-none cursor-grab active:cursor-grabbing select-none',
        isDragging && 'opacity-75 ring-2 ring-primary z-50 scale-[1.02]',
      )}
    >
      <GripVertical className="h-3 w-3 text-muted-foreground" />
      <span>{name}</span>
      {code && <span className="text-[10px] text-muted-foreground">({code})</span>}
      <Badge variant={assignedCount > 0 ? 'default' : 'outline'} className="px-1.5 py-0 text-[10px]">
        {assignedCount}{regCount != null ? `/${regCount}` : ''}
      </Badge>
    </div>
  );
}

interface DroppableSlotCellProps {
  slotKey: string;
  perSlot: number;
  assigned: ScheduleAssignment[];
  adjacentNames: string[];
  candidates: RegistrationRecord[];
  onAdd: (slotKey: string, person: ScheduleAssignment) => void;
  onRemove: (slotKey: string, index: number) => void;
}

function DroppableSlotCell({
  slotKey,
  perSlot,
  assigned,
  adjacentNames,
  candidates,
  onAdd,
  onRemove,
}: DroppableSlotCellProps) {
  const { setNodeRef, isOver } = useDroppable({ id: 'slot:' + slotKey });
  const unassignedCandidates = candidates.filter(
    c => !assigned.some(a => a.name === c.name && (a.employeeCode || '') === (c.employeeCode || '')),
  );
  const missingCount = assigned.length > 0 && assigned.length < perSlot ? perSlot - assigned.length : 0;
  const hasAdjacent = adjacentNames.length > 0;

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'min-h-[88px] rounded-xl border p-2.5 transition-all duration-150 space-y-1.5',
        isOver
          ? 'border-primary bg-primary/10 ring-2 ring-primary/30'
          : hasAdjacent
            ? 'border-destructive/55 bg-destructive/[0.06]'
            : assigned.length === 0
              ? 'border-dashed border-border bg-secondary/25'
              : missingCount > 0
                ? 'border-amber-500/45 bg-amber-500/[0.06]'
                : 'border-emerald-600/30 bg-emerald-500/[0.04]',
      )}
    >
      {(assigned.length === 0 || missingCount > 0 || hasAdjacent) && (
        <div className="flex flex-wrap items-center gap-1">
          {assigned.length === 0 && (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px] text-muted-foreground">
              Trống
            </Badge>
          )}
          {missingCount > 0 && (
            <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
              Thiếu {missingCount}
            </Badge>
          )}
          {hasAdjacent && (
            <Badge
              variant="destructive"
              className="px-1.5 py-0 text-[10px]"
              title={`Làm liên ca: ${adjacentNames.join(', ')}`}
            >
              Liên ca
            </Badge>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-1">
        {assigned.map((person, idx) => (
          <span
            key={person.name + idx}
            className="inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground"
          >
            {person.name}
            <button
              type="button"
              onClick={() => onRemove(slotKey, idx)}
              aria-label={`Bỏ ${person.name}`}
              className="rounded-full hover:bg-black/20 p-0.5 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        {!assigned.length && <span className="text-[11px] text-muted-foreground italic">Kéo vào đây</span>}
      </div>

      {unassignedCandidates.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-1 border-t border-dashed">
          {unassignedCandidates.slice(0, 4).map(c => (
            <button
              key={c.id}
              type="button"
              onClick={() => onAdd(slotKey, { name: c.name, ...(c.employeeCode ? { employeeCode: c.employeeCode } : {}) })}
              className="inline-flex items-center gap-0.5 rounded-full border bg-card px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-primary hover:text-foreground cursor-pointer"
              title={`Thêm nhanh ${c.name} (đã đăng ký ca này)`}
            >
              <Plus className="h-2.5 w-2.5" />
              {c.name.split(' ').slice(-1)[0]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface ScheduleBoardProps {
  api: FirebaseApi;
  config: WeekConfig | null;
  schedule: { week?: string; cells?: Record<string, Array<string | ScheduleAssignment>>; at?: number } | null;
  registrations: RegistrationRecord[];
  staff: StaffMember[];
  zaloPublic: ZaloPublicConfig;
  zaloOps: ZaloOperationsConfig;
}

function toVietnamDatetimeLocal(ms: number | string | undefined): string {
  if (ms == null) return '';
  const num = typeof ms === 'number' ? ms : Date.parse(ms);
  if (!Number.isFinite(num)) return '';
  const vn = new Date(num + 7 * 3600000);
  const datePart = format(new Date(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), 12, 0, 0), 'yyyy-MM-dd');
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mm = String(vn.getUTCMinutes()).padStart(2, '0');
  return `${datePart}T${hh}:${mm}`;
}

function parseVietnamDatetimeLocal(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return NaN;
  const withSeconds = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed) ? `${trimmed}:00` : trimmed;
  return Date.parse(`${withSeconds}+07:00`);
}

function assignmentKey(person: ScheduleAssignment): string {
  return person.employeeCode || person.name.trim().toLowerCase();
}

function toAssignments(raw: Record<string, Array<string | ScheduleAssignment>> | undefined): Record<string, ScheduleAssignment[]> {
  if (!raw) return {};
  const out: Record<string, ScheduleAssignment[]> = {};
  for (const [k, list] of Object.entries(raw)) {
    out[k] = (list || []).map(item =>
      typeof item === 'string' ? { name: item } : { name: item.name, ...(item.employeeCode ? { employeeCode: item.employeeCode } : {}) },
    );
  }
  return out;
}

export function ScheduleBoard({
  api,
  config,
  schedule,
  registrations,
  staff,
  zaloPublic,
  zaloOps,
}: ScheduleBoardProps) {
  const weekRegs = React.useMemo(() => weekRegistrations(registrations, config), [registrations, config]);

  const [draftCells, setDraftCells] = React.useState<Record<string, ScheduleAssignment[]>>({});
  const [dirty, setDirty] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);

  const [perSlot, setPerSlot] = React.useState(config?.per || 2);
  const [savingPer, setSavingPer] = React.useState(false);
  const [deadlineInput, setDeadlineInput] = React.useState(() =>
    toVietnamDatetimeLocal(config?.deadlineMs ?? config?.deadline),
  );
  const [savingDeadline, setSavingDeadline] = React.useState(false);
  const [autoCfg, setAutoCfg] = React.useState<AutoSchedule>(() => normalizeAutoSchedule(config?.autoSchedule));
  const [savingAuto, setSavingAuto] = React.useState(false);

  React.useEffect(() => {
    if (config) {
      setPerSlot(config.per || 2);
      setAutoCfg(normalizeAutoSchedule(config.autoSchedule));
      setDeadlineInput(toVietnamDatetimeLocal(config.deadlineMs ?? config.deadline));
    }
  }, [config]);

  React.useEffect(() => {
    if (!dirty && schedule && config && schedule.week === config.week && schedule.cells) {
      setDraftCells(toAssignments(schedule.cells));
    } else if (!dirty && weekRegs.length && config?.week) {
      const built = buildSchedule(weekRegs, config.per || 2);
      setDraftCells(resultToCells(built.result, r => ({ name: r.name, ...(r.employeeCode ? { employeeCode: r.employeeCode } : {}) })));
    }
  }, [dirty, schedule, config, weekRegs]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 6 } }),
  );

  const rosterPeople = React.useMemo(() => {
    const byKey = new Map<string, { id: string; name: string; code?: string; regCount?: number }>();
    for (const r of weekRegs) {
      const regCount = Object.values(r.slots || {}).filter(Boolean).length;
      const key = r.employeeCode || r.name.toLowerCase();
      byKey.set(key, { id: key, name: r.name, ...(r.employeeCode ? { code: r.employeeCode } : {}), regCount });
    }
    for (const s of staff) {
      if (!s.active) continue;
      if (!byKey.has(s.code)) byKey.set(s.code, { id: s.code, name: s.name, code: s.code });
    }
    return [...byKey.values()];
  }, [weekRegs, staff]);

  const assignedCounts = React.useMemo(() => {
    const counts: Record<string, number> = {};
    for (const list of Object.values(draftCells)) {
      for (const a of list) {
        const key = assignmentKey(a);
        counts[key] = (counts[key] || 0) + 1;
      }
    }
    return counts;
  }, [draftCells]);

  const unregisteredStaff = React.useMemo(() => {
    const registeredCodes = new Set(weekRegs.map(r => r.employeeCode).filter(Boolean));
    const registeredNames = new Set(weekRegs.map(r => r.name.trim().toLowerCase()));
    return staff.filter(
      s => s.active && !registeredCodes.has(s.code) && !registeredNames.has(s.name.trim().toLowerCase()),
    );
  }, [staff, weekRegs]);

  const slotWarnings = React.useMemo(() => {
    const adjacentBySlot: Record<string, string[]> = {};
    let emptySlots = 0;
    let understaffedSlots = 0;
    let adjacentPairs = 0;

    const addAdjacent = (slotKey: string, name: string) => {
      const list = (adjacentBySlot[slotKey] ??= []);
      if (!list.includes(name)) list.push(name);
    };

    for (let dayIdx = 0; dayIdx < DAY_NAMES.length; dayIdx++) {
      for (const [code] of SHIFTS) {
        const count = (draftCells[dayIdx + code] || []).length;
        if (count === 0) emptySlots++;
        else if (count < perSlot) understaffedSlots++;
      }

      const pairs: Array<[string, string]> = [
        [dayIdx + 'C', dayIdx + 'T1'],
        [dayIdx + 'T1', dayIdx + 'T2'],
      ];
      for (const [firstKey, secondKey] of pairs) {
        const firstKeys = new Set((draftCells[firstKey] || []).map(assignmentKey));
        for (const p of draftCells[secondKey] || []) {
          if (firstKeys.has(assignmentKey(p))) {
            adjacentPairs++;
            addAdjacent(firstKey, p.name);
            addAdjacent(secondKey, p.name);
          }
        }
      }
    }

    return { adjacentBySlot, emptySlots, understaffedSlots, adjacentPairs };
  }, [draftCells, perSlot]);

  const handleAddPerson = (slotKey: string, person: ScheduleAssignment) => {
    setDirty(true);
    setDraftCells(prev => {
      const current = prev[slotKey] || [];
      if (current.some(x => x.name === person.name && (x.employeeCode || '') === (person.employeeCode || ''))) {
        return prev;
      }
      return { ...prev, [slotKey]: [...current, person] };
    });
  };

  const handleRemovePerson = (slotKey: string, index: number) => {
    setDirty(true);
    setDraftCells(prev => ({
      ...prev,
      [slotKey]: (prev[slotKey] || []).filter((_, i) => i !== index),
    }));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const overId = event.over?.id;
    const data = event.active.data.current as { name?: string; code?: string } | undefined;
    if (typeof overId === 'string' && overId.startsWith('slot:') && data?.name) {
      const slotKey = overId.slice(5);
      handleAddPerson(slotKey, { name: data.name, ...(data.code ? { employeeCode: data.code } : {}) });
    }
  };

  const handleAutoBuild = () => {
    if (!weekRegs.length) return toast.error('Chưa có nhân viên đăng ký ca tuần này.');
    const built = buildSchedule(weekRegs, perSlot);
    setDraftCells(resultToCells(built.result, r => ({ name: r.name, ...(r.employeeCode ? { employeeCode: r.employeeCode } : {}) })));
    setDirty(true);
    toast.success('Đã tự động xếp lịch cân bằng theo số người/ca ✓');
  };

  const handlePublish = async () => {
    if (!config?.week) return;
    if (isRegistrationOpen(config)) {
      toast.error('Cần đóng/khóa đơn đăng ký trước khi công bố lịch tuần.');
      return;
    }
    setPublishing(true);
    try {
      const cellsNames: Record<string, string[]> = {};
      const assignments: Record<string, ScheduleAssignment[]> = {};
      for (const [k, list] of Object.entries(draftCells)) {
        if (list.length) {
          cellsNames[k] = list.map(a => a.name);
          assignments[k] = list;
        }
      }
      const at = Date.now();
      await api.setSchedule({ week: config.week, cells: cellsNames, at }, assignments);
      setDirty(false);

      const text = formatZaloMessage('published', { week: config.week, cells: cellsNames }, zaloPublic);
      const res = await dispatchZaloNotification(api, {
        eventType: 'published',
        target: 'both',
        title: 'Lịch đã công bố · Tuần ' + config.week,
        text,
        dedupId: 'pub_' + config.week + '_' + at,
        isAdmin: true,
        publicConfig: zaloPublic,
        opsConfig: zaloOps,
      }).catch(() => ({ delivered: false }));

      toast.success(res?.delivered
        ? `Đã công bố lịch tuần ${config.week} & gửi ngay lên Zalo ✓`
        : `Đã công bố lịch tuần ${config.week} (tin Zalo đã vào hàng đợi) ✓`);
    } catch (err) {
      toast.error('Không công bố được lịch: ' + ((err as Error)?.message || 'lỗi Firestore'));
    } finally {
      setPublishing(false);
    }
  };

  const handleToggleLock = async () => {
    if (!config?.week) return;
    const isOpen = isRegistrationOpen(config);
    try {
      await api.updateWeek({ expectedWeek: config.week, lock: isOpen });
      toast.success(isOpen ? 'Đã đóng đơn đăng ký tuần này ✓' : 'Đã mở lại đơn đăng ký tuần này ✓');
    } catch (err) {
      toast.error('Lỗi cập nhật khóa: ' + ((err as Error)?.message || 'lỗi'));
    }
  };

  const handleAdvanceWeek = async () => {
    if (!config?.week) return;
    if (!window.confirm('Mở đơn đăng ký cho tuần kế tiếp và lưu trữ tuần hiện tại?')) return;
    try {
      const nextWeek = new Date(Date.parse(config.week + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
      const win = windowForWeek(nextWeek, autoCfg);
      const next = await api.updateWeek({
        expectedWeek: config.week,
        settings: {
          week: nextWeek,
          per: perSlot,
          deadlineMs: win.deadlineMs,
          opensAtMs: Math.min(win.opensAtMs, Date.now()),
          autoSchedule: autoCfg,
        },
      });
      setDirty(false);
      toast.success(`Đã mở tuần mới: ${next} ✓`);
    } catch (err) {
      toast.error('Không mở được tuần mới: ' + ((err as Error)?.message || 'lỗi'));
    }
  };

  const saveWeekSettings = async (
    deadlineMs: number,
    successMessage: string,
    setBusy: (busy: boolean) => void,
    errorPrefix: string,
  ) => {
    if (!config?.week) return;
    setBusy(true);
    try {
      await api.updateWeek({
        expectedWeek: config.week,
        settings: {
          week: config.week,
          per: perSlot,
          deadlineMs,
          opensAtMs: config.opensAtMs ?? null,
          autoSchedule: autoCfg,
        },
      });
      toast.success(successMessage);
    } catch (err) {
      toast.error(`${errorPrefix}: ` + ((err as Error)?.message || 'lỗi'));
    } finally {
      setBusy(false);
    }
  };

  const handleSavePerSlot = async () => {
    if (!config?.week) return;
    const deadlineMs = Number.isFinite(config.deadlineMs) ? config.deadlineMs : Date.parse(config.deadline);
    await saveWeekSettings(deadlineMs, `Đã lưu định mức ${perSlot} nhân viên/ca ✓`, setSavingPer, 'Lỗi lưu định mức');
  };

  const handleSaveDeadline = async () => {
    if (!config?.week) return;
    const deadlineMs = parseVietnamDatetimeLocal(deadlineInput);
    if (!Number.isSafeInteger(deadlineMs) || !Number.isFinite(deadlineMs)) {
      toast.error('Vui lòng chọn thời hạn đóng đơn hợp lệ.');
      return;
    }
    await saveWeekSettings(
      deadlineMs,
      `Đã lưu hạn đóng đơn: ${formatDeadlineVietnam(deadlineMs)} ✓`,
      setSavingDeadline,
      'Lỗi lưu hạn đóng',
    );
  };

  const handleDeleteReg = React.useCallback(async (reg: RegistrationRecord) => {
    if (!window.confirm(`Xóa phiếu đăng ký của ${reg.name}?`)) return;
    try {
      await api.deleteReg(reg.id);
      toast.success(`Đã xóa phiếu đăng ký của ${reg.name} ✓`);
    } catch (err) {
      toast.error('Không xóa được phiếu đăng ký: ' + ((err as Error)?.message || 'lỗi'));
    }
  }, [api]);

  const regColumns: ColumnDef<RegistrationRecord>[] = React.useMemo(() => [
    {
      accessorKey: 'name',
      header: 'Nhân viên',
      cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
    },
    {
      accessorKey: 'employeeCode',
      header: 'Mã NV',
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.employeeCode || '—'}
        </span>
      ),
    },
    {
      id: 'slotCount',
      accessorFn: row => Object.values(row.slots || {}).filter(Boolean).length,
      header: 'Số ca ĐK',
      cell: ({ row }) => {
        const count = Object.values(row.original.slots || {}).filter(Boolean).length;
        return <Badge variant="secondary">{count} ca</Badge>;
      },
    },
    {
      accessorKey: 'ts',
      header: 'Thời gian nộp',
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {fmtDateTime(row.original.ts)}
        </span>
      ),
    },
    {
      id: 'actions',
      enableSorting: false,
      header: '',
      cell: ({ row }) => (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-8 w-8 text-destructive hover:text-destructive"
          aria-label={`Xóa phiếu của ${row.original.name}`}
          onClick={() => handleDeleteReg(row.original)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      ),
    },
  ], [handleDeleteReg]);

  const handleSaveAutoSchedule = async (applyToCurrent: boolean) => {
    if (!config?.week) return;
    setSavingAuto(true);
    try {
      await api.updateWeek({ expectedWeek: config.week, autoSchedule: autoCfg, applyToCurrent });
      toast.success(applyToCurrent
        ? 'Đã lưu lịch tự động & áp dụng luôn cho tuần hiện tại ✓'
        : 'Đã lưu cấu hình tự mở/đóng đơn hàng tuần ✓');
    } catch (err) {
      toast.error('Lỗi lưu lịch tự động: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setSavingAuto(false);
    }
  };

  const handleExportPdf = async () => {
    if (!config?.week) return;
    const cellsNames: Record<string, string[]> = {};
    for (const [k, list] of Object.entries(draftCells)) cellsNames[k] = list.map(a => a.name);
    const id = toast.loading('Đang tạo tệp PDF lịch tuần…');
    try {
      await exportSchedulePDF({ cells: cellsNames, config, registrations: weekRegs });
      toast.success(`Đã xuất PDF lịch tuần ${config.week} ✓`, { id });
    } catch (err) {
      toast.error((err as Error)?.message || 'Xuất PDF thất bại.', { id });
    }
  };

  const [mountNow, setMountNow] = React.useState<number | null>(null);
  React.useEffect(() => {
    setMountNow(Date.now());
  }, [config]);
  React.useEffect(() => {
    const id = setInterval(() => setMountNow(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);

  const openNow = mountNow ? isRegistrationOpen(config, mountNow) : false;
  const resetInfo = mountNow ? getNextResetTime(new Date(mountNow), autoCfg) : null;

  return (
    <div className="space-y-4 min-w-0">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Điều phối Tuần {config?.week || '—'}</CardTitle>
                <CardDescription>Hạn chốt: {formatDeadlineVietnam(config?.deadlineMs ?? config?.deadline)}</CardDescription>
              </div>
              <Badge variant={openNow ? 'success' : 'secondary'}>
                {openNow ? 'Đang mở đăng ký' : 'Đã đóng đăng ký'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant={openNow ? 'outline' : 'default'} size="sm" onClick={handleToggleLock}>
                {openNow ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                {openNow ? 'Đóng đơn ngay' : 'Mở lại đơn'}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleAdvanceWeek}>
                Mở tuần kế tiếp
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleExportPdf}>
                <FileDown className="h-3.5 w-3.5" />
                Xuất PDF
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Label htmlFor="v3-per-slot">Số nhân viên mỗi ca:</Label>
              <Input
                id="v3-per-slot"
                type="number"
                min={1}
                max={10}
                value={perSlot}
                onChange={e => setPerSlot(Math.max(1, Math.min(10, Number(e.target.value) || 2)))}
                className="w-20 h-10 tabular-nums"
              />
              <Button type="button" variant="outline" size="sm" disabled={savingPer} onClick={handleSavePerSlot}>
                {savingPer ? 'Đang lưu…' : 'Lưu định mức'}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-dashed">
              <Label htmlFor="v3-manual-deadline">Hạn đóng đơn (VN):</Label>
              <Input
                id="v3-manual-deadline"
                type="datetime-local"
                value={deadlineInput}
                onChange={e => setDeadlineInput(e.target.value)}
                className="w-full min-w-0 max-w-full sm:w-auto sm:min-w-[205px] h-10 tabular-nums"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingDeadline || !deadlineInput}
                onClick={handleSaveDeadline}
              >
                {savingDeadline ? 'Đang lưu…' : 'Lưu hạn đóng'}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-1.5 text-base">
                  <CalendarClock className="h-4 w-4 text-primary" />
                  Tự động mở &amp; đóng đơn hàng tuần
                </CardTitle>
                <CardDescription>{resetInfo ? resetInfo.scheduleLabel : 'Thứ 7 00:00 → Thứ 2 00:00'}</CardDescription>
              </div>
              <Switch
                checked={autoCfg.enabled}
                onCheckedChange={checked => setAutoCfg(prev => ({ ...prev, enabled: checked }))}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="space-y-1">
                <Label htmlFor="v3-open-day">Ngày mở đơn</Label>
                <select
                  id="v3-open-day"
                  value={autoCfg.openDay}
                  onChange={e => setAutoCfg(prev => ({ ...prev, openDay: Number(e.target.value) }))}
                  className="flex h-10 w-full rounded-lg border border-input bg-card px-3 text-base sm:text-sm text-foreground shadow-xs transition-colors hover:border-primary/40 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {WEEKDAY_LABELS.map((lbl, idx) => (
                    <option key={idx} value={idx}>{lbl}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="v3-open-time">Giờ mở</Label>
                <Input
                  id="v3-open-time"
                  type="time"
                  value={autoCfg.openTime}
                  onChange={e => setAutoCfg(prev => ({ ...prev, openTime: e.target.value }))}
                  className="h-10 tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="v3-close-day">Ngày đóng đơn</Label>
                <select
                  id="v3-close-day"
                  value={autoCfg.closeDay}
                  onChange={e => setAutoCfg(prev => ({ ...prev, closeDay: Number(e.target.value) }))}
                  className="flex h-10 w-full rounded-lg border border-input bg-card px-3 text-base sm:text-sm text-foreground shadow-xs transition-colors hover:border-primary/40 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {WEEKDAY_LABELS.map((lbl, idx) => (
                    <option key={idx} value={idx}>{lbl}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="v3-close-time">Giờ đóng</Label>
                <Input
                  id="v3-close-time"
                  type="time"
                  value={autoCfg.closeTime}
                  onChange={e => setAutoCfg(prev => ({ ...prev, closeTime: e.target.value }))}
                  className="h-10 tabular-nums"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={savingAuto} onClick={() => handleSaveAutoSchedule(false)}>
                Lưu lịch tuần sau
              </Button>
              <Button type="button" size="sm" disabled={savingAuto} onClick={() => handleSaveAutoSchedule(true)}>
                Lưu &amp; Áp dụng tuần này
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Bảng Xếp Lịch Kéo-Thả ({weekRegs.length} người đăng ký)</CardTitle>
              <CardDescription>
                Kéo tên nhân viên thả vào ô ca làm hoặc bấm nút + nhanh trên điện thoại
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={handleAutoBuild}>
                <Sparkles className="h-3.5 w-3.5" />
                Tự động xếp cân bằng
              </Button>
              <Button type="button" size="sm" variant="accent" disabled={publishing} onClick={handlePublish}>
                <Send className="h-3.5 w-3.5" />
                {publishing ? 'Đang công bố…' : 'Công bố & Gửi Zalo'}
              </Button>
              {schedule?.week === config?.week && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    if (config?.week && window.confirm('Gỡ công bố lịch tuần này?')) {
                      await api.clearSchedule(config.week);
                      toast.success('Đã gỡ lịch công bố.');
                    }
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
            <div className="mb-4 rounded-xl border bg-secondary/40 p-3 space-y-2">
              <div className="text-xs font-medium text-muted-foreground">
                Danh sách nhân sự (kéo vào ô ca bên dưới · số ca xếp / số ca đăng ký):
              </div>
              <div className="flex flex-wrap gap-2">
                {rosterPeople.length ? (
                  rosterPeople.map(p => (
                    <DraggablePerson
                      key={p.id}
                      id={p.id}
                      name={p.name}
                      code={p.code}
                      regCount={p.regCount}
                      assignedCount={assignedCounts[p.id] || 0}
                    />
                  ))
                ) : (
                  <span className="text-xs text-muted-foreground">Chưa có dữ liệu nhân viên hoặc phiếu đăng ký.</span>
                )}
              </div>
            </div>

            {staff.some(s => s.active) && (
              <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-xl border bg-card px-3 py-2 text-xs">
                <span className="font-medium text-muted-foreground">
                  Nhân sự chưa đăng ký tuần này ({unregisteredStaff.length}):
                </span>
                {unregisteredStaff.length ? (
                  unregisteredStaff.map(s => (
                    <Badge key={s.code} variant="warning" className="text-[11px]">
                      {s.name} ({s.code})
                    </Badge>
                  ))
                ) : (
                  <Badge variant="success" className="text-[11px]">Tất cả đã đăng ký ✓</Badge>
                )}
              </div>
            )}

            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border bg-secondary/25 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                Cảnh báo xếp ca:
              </span>
              {slotWarnings.emptySlots === 0 && slotWarnings.understaffedSlots === 0 && slotWarnings.adjacentPairs === 0 ? (
                <Badge variant="success" className="whitespace-normal">Đủ định mức {perSlot} người/ca &amp; không có liên ca ✓</Badge>
              ) : (
                <>
                  {slotWarnings.emptySlots > 0 && (
                    <Badge variant="outline">{slotWarnings.emptySlots} ca trống</Badge>
                  )}
                  {slotWarnings.understaffedSlots > 0 && (
                    <Badge variant="warning">{slotWarnings.understaffedSlots} ca thiếu người</Badge>
                  )}
                  {slotWarnings.adjacentPairs > 0 && (
                    <Badge variant="destructive">{slotWarnings.adjacentPairs} lượt làm liên ca</Badge>
                  )}
                </>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] border-separate border-spacing-2 text-xs">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th className="w-28 px-2 py-1">Ngày</th>
                    {SHIFTS.map(([code, label, time]) => (
                      <th key={code} className="px-2 py-1">
                        {label} <span className="font-normal">({time})</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {DAY_NAMES.map((dayName, dayIdx) => (
                    <tr key={dayName}>
                      <td className="align-top px-2 py-2 font-semibold whitespace-nowrap">
                        <div>{dayName}</div>
                        {config?.week && (
                          <div className="text-[11px] font-normal text-muted-foreground">
                            {fmtDayMonth(dayDate(config.week, dayIdx))}
                          </div>
                        )}
                      </td>
                      {SHIFTS.map(([code]) => {
                        const slotKey = dayIdx + code;
                        return (
                          <td key={slotKey} className="align-top w-1/3">
                            <DroppableSlotCell
                              slotKey={slotKey}
                              perSlot={perSlot}
                              assigned={draftCells[slotKey] || []}
                              adjacentNames={slotWarnings.adjacentBySlot[slotKey] || []}
                              candidates={weekRegs.filter(r => Boolean(r.slots?.[slotKey]))}
                              onAdd={handleAddPerson}
                              onRemove={handleRemovePerson}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DndContext>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ClipboardList className="h-4 w-4 text-primary" />
            Danh sách phiếu đăng ký tuần này ({weekRegs.length})
          </CardTitle>
          <CardDescription>
            Tra cứu nhanh từng phiếu đăng ký ca trong tuần {config?.week || '—'} và xóa phiếu sai/trùng nếu cần
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable
            columns={regColumns}
            data={weekRegs}
            searchPlaceholder="Tìm theo tên hoặc mã NV…"
            emptyText="Chưa có phiếu đăng ký nào trong tuần này."
          />
        </CardContent>
      </Card>
    </div>
  );
}
