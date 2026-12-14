'use client';

import * as React from 'react';
import { Archive, FileDown, UserPlus, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Label } from '@/components/ui/input';
import { EMPLOYEE_CODE } from '@/lib/constants';
import { exportSchedulePDF } from '@/lib/pdf-export';
import { WeekConfig } from '@/lib/cycle';
import { fmtDateTime, formatWeekRange } from '@/lib/utils';
import type { FirebaseApi } from '@/lib/firebase-service';
import type { StaffMember } from '@/lib/workforce-report';

interface StaffPanelProps {
  api: FirebaseApi;
  staff: StaffMember[];
  archives: Array<Record<string, unknown> & { id: string }>;
}

export function StaffPanel({ api, staff, archives }: StaffPanelProps) {
  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [saving, setSaving] = React.useState(false);

  const sortedStaff = React.useMemo(
    () => [...staff].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'vi')),
    [staff],
  );

  const sortedArchives = React.useMemo(
    () => [...archives].sort((a, b) => Number(b.archivedAt || 0) - Number(a.archivedAt || 0)),
    [archives],
  );

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    if (!EMPLOYEE_CODE.test(cleanCode)) {
      return toast.error('Mã NV chỉ gồm chữ in hoa, số, gạch ngang/dưới (VD: NV01).');
    }
    if (!cleanName || cleanName.length > 30) {
      return toast.error('Tên nhân viên phải từ 1–30 ký tự.');
    }
    setSaving(true);
    try {
      await api.saveStaff(cleanCode, cleanName, true, true);
      setCode('');
      setName('');
      toast.success(`Đã thêm nhân viên ${cleanName} (${cleanCode}) ✓`);
    } catch (err) {
      toast.error((err as Error)?.message || 'Không thêm được nhân viên.');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (person: StaffMember) => {
    try {
      await api.saveStaff(person.code, person.name, !person.active, false);
      toast.success(person.active ? `Đã tạm ngưng ${person.name}` : `Đã kích hoạt lại ${person.name}`);
    } catch (err) {
      toast.error((err as Error)?.message || 'Lỗi cập nhật nhân sự.');
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" />
            Danh sách Nhân sự ({staff.length})
          </CardTitle>
          <CardDescription>Quản lý mã nhân viên để ghép lịch tự động, chấm công 30p và tính hiệu suất</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleAddStaff} className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:items-end rounded-xl border bg-secondary/35 p-3">
            <div className="space-y-1">
              <Label htmlFor="v3-staff-code">Mã NV *</Label>
              <Input
                id="v3-staff-code"
                value={code}
                onChange={e => setCode(e.target.value.toUpperCase())}
                placeholder="VD: NV05"
                maxLength={24}
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="v3-staff-name">Họ tên *</Label>
              <Input
                id="v3-staff-name"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="VD: Trần Minh Khôi"
                maxLength={30}
                required
              />
            </div>
            <Button type="submit" disabled={saving}>
              <UserPlus className="h-4 w-4" />
              {saving ? 'Đang thêm…' : 'Thêm nhân viên'}
            </Button>
          </form>

          <div className="divide-y rounded-xl border">
            {sortedStaff.map(p => (
              <div key={p.code} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="font-mono">{p.code}</Badge>
                  <span className="font-medium">{p.name}</span>
                  <Badge variant={p.active ? 'success' : 'secondary'}>
                    {p.active ? 'Đang làm' : 'Tạm nghỉ'}
                  </Badge>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => toggleActive(p)}>
                  {p.active ? 'Tạm ngưng' : 'Kích hoạt'}
                </Button>
              </div>
            ))}
            {!sortedStaff.length && (
              <p className="p-4 text-sm text-muted-foreground text-center">Chưa có nhân viên nào được cấu hình.</p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Archive className="h-4 w-4 text-primary" />
            Lưu trữ Lịch các tuần trước ({sortedArchives.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="divide-y rounded-xl border">
            {sortedArchives.slice(0, 12).map(arch => {
              const cfg = arch.config as WeekConfig | undefined;
              const sched = arch.schedule as { cells?: Record<string, string[]> } | undefined;
              return (
                <div key={arch.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs sm:text-sm">
                  <div>
                    <div className="font-semibold">Tuần {cfg?.week || arch.id}</div>
                    <div className="text-xs text-muted-foreground">
                      {formatWeekRange(cfg?.week)} · Lưu lúc {fmtDateTime(Number(arch.archivedAt))}
                    </div>
                  </div>
                  {cfg && sched?.cells && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const regs = await api.archiveRegistrations({
                          config: { week: cfg.week },
                          registrationsSource: String(arch.registrationsSource || ''),
                          registrations: arch.registrations as never[],
                        });
                        await exportSchedulePDF({ cells: sched.cells!, config: cfg, registrations: regs });
                      }}
                    >
                      <FileDown className="h-3.5 w-3.5" />
                      Xuất PDF
                    </Button>
                  )}
                </div>
              );
            })}
            {!sortedArchives.length && (
              <p className="p-4 text-sm text-muted-foreground text-center">Chưa có lịch tuần lưu trữ.</p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
