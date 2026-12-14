'use client';

import * as React from 'react';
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
  CalendarClock,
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
import { cn, dayDate, fmtDayMonth } from '@/lib/utils';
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
        'inline-flex items-center gap-1.5 rounded-full border bg-card px-2.5 py-1.5 text-xs font-medium shadow-xs touch-none cursor-grab active:cursor-grabbing select-none',
        isDragging && 'opacity-70 ring-2 ring-primary z-50',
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
  assigned: ScheduleAssignment[];
  candidates: RegistrationRecord[];
  onAdd: (slotKey: string, person: ScheduleAssignment) => void;
  onRemove: (slotKey: string, index: number) => void;
}

function DroppableSlotCell({ slotKey, assigned, candidates, onAdd, onRemove }: DroppableSlotCellProps) {
  const { setNodeRef, isOver } = useDroppable({ id: 'slot:' + slotKey });
  const unassignedCandidates = candidates.filter(
    c => !assigned.some(a => a.name === c.name && (a.employeeCode || '') === (c.employeeCode || '')),
  );

  return (
    <div
      ref={setNodeRef}
      className={cn(
        'min-h-[82px] rounded-xl border p-2 transition-colors space-y-1.5',
        isOver ? 'border-primary bg-primary/10 ring-1 ring-primary' : 'bg-background/60',
      )}
    >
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
  const [autoCfg, setAutoCfg] = React.useState<AutoSchedule>(() => normalizeAutoSchedule(config?.autoSchedule));
  const [savingAuto, setSavingAuto] = React.useState(false);

  React.useEffect(() => {
    if (config) {
      setPerSlot(config.per || 2);
      setAutoCfg(normalizeAutoSchedule(config.autoSchedule));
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
        const key = a.employeeCode || a.name.toLowerCase();
        counts[key] = (counts[key] || 0) + 1;
      }
    }
    return counts;
  }, [draftCells]);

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

  const handleSavePerSlot = async () => {
    if (!config?.week) return;
    setSavingPer(true);
    try {
      const deadlineMs = Number.isFinite(config.deadlineMs) ? config.deadlineMs : Date.parse(config.deadline);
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
      toast.success(`Đã lưu định mức ${perSlot} nhân viên/ca ✓`);
    } catch (err) {
      toast.error('Lỗi lưu định mức: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setSavingPer(false);
    }
  };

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
    <div className="space-y-4">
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
                className="w-20 h-9"
              />
              <Button type="button" variant="outline" size="sm" disabled={savingPer} onClick={handleSavePerSlot}>
                {savingPer ? 'Đang lưu…' : 'Lưu định mức'}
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
                <Label>Ngày mở đơn</Label>
                <select
                  value={autoCfg.openDay}
                  onChange={e => setAutoCfg(prev => ({ ...prev, openDay: Number(e.target.value) }))}
                  className="flex h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs"
                >
                  {WEEKDAY_LABELS.map((lbl, idx) => (
                    <option key={idx} value={idx}>{lbl}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label>Giờ mở</Label>
                <Input
                  type="time"
                  value={autoCfg.openTime}
                  onChange={e => setAutoCfg(prev => ({ ...prev, openTime: e.target.value }))}
                  className="h-9"
                />
              </div>
              <div className="space-y-1">
                <Label>Ngày đóng đơn</Label>
                <select
                  value={autoCfg.closeDay}
                  onChange={e => setAutoCfg(prev => ({ ...prev, closeDay: Number(e.target.value) }))}
                  className="flex h-9 w-full rounded-lg border border-input bg-card px-2.5 text-xs"
                >
                  {WEEKDAY_LABELS.map((lbl, idx) => (
                    <option key={idx} value={idx}>{lbl}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label>Giờ đóng</Label>
                <Input
                  type="time"
                  value={autoCfg.closeTime}
                  onChange={e => setAutoCfg(prev => ({ ...prev, closeTime: e.target.value }))}
                  className="h-9"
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
                              assigned={draftCells[slotKey] || []}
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
    </div>
  );
}
