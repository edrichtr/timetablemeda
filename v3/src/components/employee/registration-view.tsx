'use client';

import * as React from 'react';
import { CalendarDays, Check, Lock, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { DAY_NAMES, EMPLOYEE_CODE, SHIFTS } from '@/lib/constants';
import { WeekConfig, isRegistrationOpen } from '@/lib/cycle';
import { cn, dayDate, fmtDayMonth, formatWeekRange } from '@/lib/utils';
import { ZaloPublicConfig, dispatchZaloNotification, formatZaloMessage } from '@/lib/zalo-flow';
import type { FirebaseApi, PublicStaffMember } from '@/lib/firebase-service';
import { StaffIdentityFields } from './staff-picker';

interface RegistrationViewProps {
  config: WeekConfig | null;
  schedule: { week?: string; cells?: Record<string, Array<string | { name: string; employeeCode?: string }>> } | null;
  myReg: Record<string, unknown> | null;
  uid: string | null;
  legacyId: string | null;
  api: FirebaseApi | null;
  staffPublic?: PublicStaffMember[];
  employeeName: string;
  employeeCode: string;
  onProfileChange: (name: string, code: string) => void;
  zaloPublic: ZaloPublicConfig;
}

export function RegistrationView({
  config,
  schedule,
  myReg,
  uid,
  legacyId,
  api,
  staffPublic = [],
  employeeName,
  employeeCode,
  onProfileChange,
  zaloPublic,
}: RegistrationViewProps) {
  const [slots, setSlots] = React.useState<Record<string, boolean>>({});
  const [saving, setSaving] = React.useState(false);
  const zaloTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    if (myReg?.slots && typeof myReg.slots === 'object') {
      setSlots({ ...(myReg.slots as Record<string, boolean>) });
    } else if (!myReg) {
      setSlots({});
    }
  }, [myReg]);

  React.useEffect(() => {
    return () => {
      if (zaloTimerRef.current) {
        clearTimeout(zaloTimerRef.current);
        zaloTimerRef.current = null;
      }
    };
  }, [uid]);

  const isOpen = isRegistrationOpen(config);
  const regId = config?.week && uid
    ? (legacyId && legacyId.startsWith(config.week + '_') ? legacyId : `${config.week}_${uid}`)
    : null;

  const selectedCount = Object.values(slots).filter(Boolean).length;

  const toggleSlot = (key: string) => {
    if (!isOpen) {
      toast.error('Cổng đăng ký hiện đã đóng.');
      return;
    }
    setSlots(prev => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = true;
      return next;
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!api || !uid || !config?.week || !regId) {
      toast.error('Chưa sẵn sàng kết nối Firebase.');
      return;
    }
    if (!isOpen) {
      toast.error('Đã hết hạn đăng ký tuần này.');
      return;
    }
    const cleanName = employeeName.trim();
    const cleanCode = employeeCode.trim().toUpperCase();
    if (!cleanName || cleanName.length > 30) {
      toast.error('Vui lòng nhập họ tên (1–30 ký tự).');
      return;
    }
    if (cleanCode && !EMPLOYEE_CODE.test(cleanCode)) {
      toast.error('Mã nhân viên không đúng định dạng (chữ in hoa, số, -, _).');
      return;
    }
    if (selectedCount === 0) {
      toast.error('Hãy chọn ít nhất 1 ca làm việc trước khi lưu.');
      return;
    }

    setSaving(true);
    try {
      const cleanSlots: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(slots)) {
        if (v === true) cleanSlots[k] = true;
      }
      await api.saveReg({
        id: regId,
        name: cleanName,
        week: config.week,
        owner: uid,
        slots: cleanSlots,
        ...(cleanCode ? { employeeCode: cleanCode } : {}),
      });
      toast.success(`Đã lưu đăng ký ${selectedCount} ca cho tuần ${config.week} ✓`);

      if (zaloTimerRef.current) clearTimeout(zaloTimerRef.current);
      zaloTimerRef.current = setTimeout(() => {
        const text = formatZaloMessage('registration', {
          week: config.week,
          name: cleanName,
          employeeCode: cleanCode,
          slots: cleanSlots,
        }, zaloPublic);
        dispatchZaloNotification(api, {
          eventType: 'registration',
          target: 'admin',
          title: `Đăng ký ca · ${cleanName}`,
          text,
          dedupId: 'reg_' + regId,
          delayMs: 0,
          owner: uid,
          publicConfig: zaloPublic,
        }).catch(() => {});
      }, 8000);
    } catch (error) {
      toast.error('Lưu đăng ký lỗi: ' + ((error as Error)?.message || 'kiểm tra quyền Firebase'));
    } finally {
      setSaving(false);
    }
  };

  const handleCancelReg = async () => {
    if (!api || !regId || !myReg) return;
    if (!isOpen) return toast.error('Không thể hủy sau khi đã đóng đơn.');
    if (!window.confirm('Xác nhận hủy đăng ký ca tuần này?')) return;
    try {
      if (zaloTimerRef.current) {
        clearTimeout(zaloTimerRef.current);
        zaloTimerRef.current = null;
      }
      await api.deleteReg(regId);
      setSlots({});
      toast.success('Đã hủy phiếu đăng ký tuần này.');
    } catch (err) {
      toast.error('Chưa hủy được: ' + ((err as Error)?.message || 'lỗi'));
    }
  };

  const showPublished = schedule && config && schedule.week === config.week && schedule.cells;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Đăng ký ca làm · Tuần {config?.week || '—'}</CardTitle>
              <CardDescription>{formatWeekRange(config?.week)}</CardDescription>
            </div>
            {isOpen ? (
              <Badge variant="success">Đang nhận đơn ({selectedCount} ca)</Badge>
            ) : (
              <Badge variant="secondary">
                <Lock className="h-3 w-3" />
                Đã đóng đơn
              </Badge>
            )}
          </div>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSave} className="space-y-4">
            <StaffIdentityFields
              staff={staffPublic}
              nameId="reg-emp-name"
              codeId="reg-emp-code"
              nameLabel="Họ tên nhân viên *"
              codeLabel="Mã NV (tùy chọn)"
              namePlaceholder="Chọn hoặc nhập họ tên (tối đa 30 ký tự)"
              nameMaxLength={30}
              nameValue={employeeName}
              codeValue={employeeCode}
              disabled={!isOpen}
              onChange={onProfileChange}
            />

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Chạm để chọn ca bạn rảnh từ Thứ 2 đến Thứ 6</span>
                <span className="font-semibold text-foreground">{selectedCount} ca đã chọn</span>
              </div>

              <div className="space-y-2">
                {DAY_NAMES.map((dayName, dayIdx) => {
                  const dateLabel = config?.week ? fmtDayMonth(dayDate(config.week, dayIdx)) : '';
                  return (
                    <div key={dayName} className="rounded-xl border bg-background/50 p-2.5 sm:flex sm:items-center sm:justify-between sm:gap-3">
                      <div className="mb-2 flex items-center gap-2 sm:mb-0 sm:w-28 shrink-0">
                        <span className="text-sm font-semibold">{dayName}</span>
                        {dateLabel && <span className="text-xs text-muted-foreground">{dateLabel}</span>}
                      </div>
                      <div className="grid grid-cols-3 gap-2 flex-1">
                        {SHIFTS.map(([code, label, time]) => {
                          const key = dayIdx + code;
                          const picked = Boolean(slots[key]);
                          return (
                            <button
                              key={key}
                              type="button"
                              aria-pressed={picked}
                              disabled={!isOpen}
                              onClick={() => toggleSlot(key)}
                              className={cn(
                                'flex flex-col items-center justify-center rounded-xl border px-2 py-2.5 text-center transition-all duration-150 active:scale-[0.98] cursor-pointer min-h-[56px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                picked
                                  ? 'border-primary bg-primary text-primary-foreground shadow-sm ring-2 ring-primary/20'
                                  : 'bg-card hover:border-primary/45 hover:bg-secondary/45',
                                !isOpen && 'opacity-65 cursor-not-allowed active:scale-100',
                              )}
                            >
                              <span className="flex items-center gap-1 text-xs font-semibold">
                                {picked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                                {label}
                              </span>
                              <span className={cn('text-[10px] tabular-nums', picked ? 'text-primary-foreground/85' : 'text-muted-foreground')}>
                                {time}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="lg" className="flex-1" disabled={!isOpen || saving}>
                <Save className="h-4 w-4" />
                {saving ? 'Đang lưu…' : myReg ? 'Cập nhật ca đăng ký' : 'Gửi đăng ký ca'}
              </Button>
              {myReg && isOpen && (
                <Button type="button" variant="outline" size="lg" onClick={handleCancelReg}>
                  <Trash2 className="h-4 w-4 text-destructive" />
                  Hủy đơn
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {showPublished && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-primary" />
              Lịch làm việc đã công bố · Tuần {config.week}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-xl border border-border/85">
              <table className="w-full text-xs sm:text-sm">
                <thead className="border-b bg-secondary/55 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Ngày</th>
                    {SHIFTS.map(([code, label, time]) => (
                      <th key={code} className="px-3 py-2.5 text-left">
                        <div>{label}</div>
                        <div className="text-[10px] font-normal normal-case tabular-nums">{time}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {DAY_NAMES.map((dayName, dayIdx) => (
                    <tr key={dayName} className="hover:bg-secondary/25 transition-colors">
                      <td className="px-3 py-2.5 font-medium whitespace-nowrap tabular-nums">
                        {dayName} · {fmtDayMonth(dayDate(config.week, dayIdx))}
                      </td>
                      {SHIFTS.map(([code]) => {
                        const list = schedule.cells![dayIdx + code] || [];
                        return (
                          <td key={code} className="px-3 py-2.5">
                            {list.length ? (
                              <div className="flex flex-wrap gap-1">
                                {list.map((entry, idx) => {
                                  const eName = typeof entry === 'string' ? entry : entry.name;
                                  const eCode = typeof entry === 'string' ? '' : (entry.employeeCode || '');
                                  const label = eCode ? `${eName} (${eCode})` : eName;
                                  const isMe =
                                    (employeeCode && eCode && eCode.toUpperCase() === employeeCode.trim().toUpperCase()) ||
                                    (employeeName && eName.trim().toLowerCase() === employeeName.trim().toLowerCase());
                                  return (
                                    <Badge key={idx} variant={isMe ? 'default' : 'secondary'}>
                                      {label}
                                    </Badge>
                                  );
                                })}
                              </div>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
