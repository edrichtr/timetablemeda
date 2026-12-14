'use client';

import * as React from 'react';
import { Camera, CheckCheck, Clock, Send, Sparkles, TriangleAlert, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { EMPLOYEE_CODE, SHIFTS, ShiftCode } from '@/lib/constants';
import {
  ChecklistAnswerValue,
  ChecklistTemplate,
  OPEN_CHECKLIST_GRACE_MINUTES,
  assessWebAnswers,
  buildAnswersList,
  evaluateSubmissionTimeliness,
  extractStructuredFields,
  isLowStockWarning,
  todayVietnam,
} from '@/lib/checklist-templates';
import { compressPhotoToDataUrl, cn } from '@/lib/utils';
import { ZaloPublicConfig, dispatchZaloNotification, formatZaloMessage } from '@/lib/zalo-flow';
import type { FirebaseApi } from '@/lib/firebase-service';

export interface LocalSubmittedItem {
  id: string;
  templateId: string;
  templateTitle: string;
  reportType: string;
  employee: string;
  matchedCode: string | null;
  date: string;
  shift: string;
  submittedAt: number;
  status: string;
  lateMinutes: number;
  completed: number;
  incomplete: number;
  zaloDelivered?: boolean;
}

interface ChecklistDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: ChecklistTemplate[];
  initialTemplateId: string;
  initialShift: ShiftCode;
  initialName: string;
  initialCode: string;
  api: FirebaseApi | null;
  uid: string | null;
  zaloPublic: ZaloPublicConfig;
  onSubmitted: (entry: LocalSubmittedItem, nextName: string, nextCode: string) => void;
}

export function ChecklistDrawer({
  open,
  onOpenChange,
  templates,
  initialTemplateId,
  initialShift,
  initialName,
  initialCode,
  api,
  uid,
  zaloPublic,
  onSubmitted,
}: ChecklistDrawerProps) {
  const [templateId, setTemplateId] = React.useState(initialTemplateId);
  const [employeeName, setEmployeeName] = React.useState(initialName);
  const [employeeCode, setEmployeeCode] = React.useState(initialCode);
  const [workDate, setWorkDate] = React.useState('');
  const [shift, setShift] = React.useState<ShiftCode>(initialShift);
  const [values, setValues] = React.useState<Record<string, ChecklistAnswerValue>>({});
  const [generalNote, setGeneralNote] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setTemplateId(initialTemplateId || templates[0]?.id || 'dau_ca');
      setShift(initialShift);
      setWorkDate(todayVietnam());
      if (initialName) setEmployeeName(initialName);
      if (initialCode) setEmployeeCode(initialCode);
    }
  }, [open, initialTemplateId, initialShift, initialName, initialCode, templates]);

  const activeTemplate = React.useMemo(
    () => templates.find(t => t.id === templateId && t.enabled !== false) || templates[0] || null,
    [templates, templateId],
  );

  const liveTimeliness = React.useMemo(() => {
    if (!open || !activeTemplate || !workDate) return null;
    return evaluateSubmissionTimeliness({
      reportType: activeTemplate.reportType,
      date: workDate,
      shift,
      submittedAt: Date.now(),
    });
  }, [open, activeTemplate, workDate, shift]);

  const setItemValue = (itemId: string, patch: Partial<ChecklistAnswerValue>) => {
    setValues(prev => ({
      ...prev,
      [itemId]: { ...prev[itemId], ...patch },
    }));
  };

  const quickPassAll = () => {
    if (!activeTemplate) return;
    const next: Record<string, ChecklistAnswerValue> = { ...values };
    let marked = 0;
    for (const item of activeTemplate.items) {
      if (item.type === 'status') {
        next[item.id] = { ...next[item.id], status: 'Đạt' };
        marked++;
      }
    }
    setValues(next);
    toast.success(`Đã đánh dấu "Đạt" cho ${marked} đầu việc tiêu chuẩn`);
  };

  const handlePhotoUpload = async (itemId: string, file: File | undefined) => {
    if (!file) return;
    const loadingId = toast.loading('Đang nén ảnh chụp thực tế…');
    try {
      const dataUrl = await compressPhotoToDataUrl(file);
      setItemValue(itemId, { dataUrl });
      toast.success('Đã đính kèm ảnh chụp ✓', { id: loadingId });
    } catch (err) {
      toast.error((err as Error)?.message || 'Không đọc được ảnh.', { id: loadingId });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTemplate || !api || !uid) {
      toast.error('Hệ thống chưa kết nối xong, vui lòng đợi 1 giây.');
      return;
    }

    const name = employeeName.trim();
    const code = employeeCode.trim().toUpperCase();
    if (!name || name.length > 60) {
      toast.error('Vui lòng nhập họ tên nhân viên (tối đa 60 ký tự).');
      return;
    }
    if (code && !EMPLOYEE_CODE.test(code)) {
      toast.error('Mã nhân viên chỉ gồm chữ in hoa, số, gạch ngang/dưới (tối đa 24 ký tự).');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
      toast.error('Ngày làm việc chưa hợp lệ.');
      return;
    }

    for (const item of activeTemplate.items) {
      if (!item.required) continue;
      const entry = values[item.id] || {};
      if (item.type === 'status' && !entry.status) {
        toast.error(`Chưa chọn trạng thái cho: "${item.label}"`);
        return;
      }
      if ((item.type === 'text' || item.type === 'number') && String(entry.value ?? '').trim() === '') {
        toast.error(`Vui lòng nhập thông tin: "${item.label}"`);
        return;
      }
      if (item.type === 'photo' && !entry.dataUrl && !String(entry.note || '').trim()) {
        toast.error(`Mục ảnh bắt buộc chưa có ảnh hoặc ghi chú: "${item.label}"`);
        return;
      }
      if (item.type === 'multi' && (!entry.selected || !entry.selected.length) && !String(entry.otherText || '').trim()) {
        toast.error(`Vui lòng chọn ít nhất 1 lựa chọn cho: "${item.label}"`);
        return;
      }
    }

    setSubmitting(true);
    const submittedAt = Date.now();
    try {
      const timeliness = evaluateSubmissionTimeliness({
        reportType: activeTemplate.reportType,
        date: workDate,
        shift,
        submittedAt,
      });
      const assessment = assessWebAnswers(activeTemplate.items, values);
      const { structured, photos, seedingCount, lowStockAlert } = extractStructuredFields(activeTemplate, values);
      const answers = buildAnswersList(activeTemplate, values, generalNote);

      const payload = {
        source: 'web',
        owner: uid,
        templateId: activeTemplate.id,
        templateTitle: activeTemplate.title.slice(0, 140),
        reportType: activeTemplate.reportType,
        employee: name.slice(0, 60),
        matchedCode: code || null,
        date: workDate,
        shift,
        submittedAt,
        receivedAt: submittedAt,
        dueAtMs: timeliness.dueAtMs,
        lateMinutes: timeliness.lateMinutes,
        status: timeliness.status,
        assessment,
        seedingCount,
        lowStockAlert,
        photos,
        structured,
        answers,
      };

      const docId = await api.submitWebChecklist(payload);

      let zaloDelivered = false;
      if (activeTemplate.notifyZalo !== false) {
        const text = formatZaloMessage('checklist', { ...payload, id: docId }, zaloPublic);
        const dispatchRes = await dispatchZaloNotification(api, {
          eventType: 'checklist',
          target: lowStockAlert && isLowStockWarning(lowStockAlert) ? 'both' : 'admin',
          title: `${activeTemplate.title} · ${name}`,
          text,
          dedupId: 'cl_' + docId,
          owner: uid,
          publicConfig: zaloPublic,
        }).catch(() => ({ delivered: false }));
        zaloDelivered = Boolean(dispatchRes?.delivered);
      }

      onSubmitted(
        {
          id: docId,
          templateId: activeTemplate.id,
          templateTitle: activeTemplate.title,
          reportType: activeTemplate.reportType,
          employee: name,
          matchedCode: code || null,
          date: workDate,
          shift,
          submittedAt,
          status: timeliness.status,
          lateMinutes: timeliness.lateMinutes,
          completed: assessment.completed,
          incomplete: assessment.incomplete,
          zaloDelivered,
        },
        name,
        code,
      );

      setValues({});
      setGeneralNote('');
      onOpenChange(false);

      if (timeliness.status === 'late' && activeTemplate.reportType === 'dau_ca') {
        toast.warning(`Đã nộp Checklist đầu ca (muộn ${timeliness.lateMinutes}p sau mốc ${OPEN_CHECKLIST_GRACE_MINUTES}p).`);
      } else {
        toast.success(zaloDelivered ? 'Đã nộp Checklist & báo ngay lên Zalo ✓' : 'Đã nộp Checklist thành công ✓');
      }
    } catch (error) {
      toast.error('Không gửi được checklist: ' + ((error as Error)?.message || 'lỗi quyền Firestore'));
    } finally {
      setSubmitting(false);
    }
  };

  if (!activeTemplate) return null;

  const groupedItems: Array<{ group: string; items: typeof activeTemplate.items }> = [];
  for (const item of activeTemplate.items) {
    const group = item.group || 'Nội dung kiểm tra';
    const last = groupedItems.at(-1);
    if (last && last.group === group) last.items.push(item);
    else groupedItems.push({ group, items: [item] });
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="mx-auto max-w-2xl">
        <DrawerHeader className="border-b pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DrawerTitle className="flex items-center gap-2">
              <span>{activeTemplate.reportType === 'dau_ca' ? 'Checklist Đầu ca' : 'Checklist Cuối ca & Kiểm kê'}</span>
            </DrawerTitle>
            <div className="flex items-center gap-1.5">
              {templates.filter(t => t.enabled !== false).map(t => (
                <Button
                  key={t.id}
                  type="button"
                  size="sm"
                  variant={t.id === activeTemplate.id ? 'default' : 'outline'}
                  onClick={() => setTemplateId(t.id)}
                >
                  {t.reportType === 'dau_ca' ? 'Đầu ca' : 'Cuối ca'}
                </Button>
              ))}
            </div>
          </div>
          {liveTimeliness && (
            <div className="flex items-center gap-2 text-xs">
              {liveTimeliness.status === 'late' ? (
                <Badge variant="destructive">
                  <TriangleAlert className="h-3 w-3" />
                  Đang trễ {liveTimeliness.lateMinutes}p so với hạn
                </Badge>
              ) : (
                <Badge variant="success">
                  <Clock className="h-3 w-3" />
                  Đang trong khung nộp đúng hạn
                </Badge>
              )}
              <span className="text-muted-foreground">{activeTemplate.description}</span>
            </div>
          )}
        </DrawerHeader>

        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="v3-cl-name">Tên nhân viên *</Label>
              <Input
                id="v3-cl-name"
                value={employeeName}
                onChange={e => setEmployeeName(e.target.value)}
                placeholder="VD: Nguyễn Thảo Vy"
                required
                maxLength={60}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="v3-cl-code">Mã NV (nếu có)</Label>
              <Input
                id="v3-cl-code"
                value={employeeCode}
                onChange={e => setEmployeeCode(e.target.value.toUpperCase())}
                placeholder="VD: NV01"
                maxLength={24}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="v3-cl-date">Ngày làm việc *</Label>
              <Input
                id="v3-cl-date"
                type="date"
                value={workDate}
                onChange={e => setWorkDate(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="v3-cl-shift">Ca làm việc *</Label>
              <select
                id="v3-cl-shift"
                value={shift}
                onChange={e => setShift(e.target.value as ShiftCode)}
                className="flex h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {SHIFTS.map(([code, label, time]) => (
                  <option key={code} value={code}>
                    Ca {label} ({time})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border bg-secondary/45 px-3 py-2">
            <span className="text-xs text-muted-foreground flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              Thao tác nhanh cho các mục đã hoàn tất chuẩn
            </span>
            <Button type="button" size="sm" variant="secondary" onClick={quickPassAll}>
              <CheckCheck className="h-3.5 w-3.5" />
              Đạt nhanh tất cả
            </Button>
          </div>

          {groupedItems.map(section => (
            <div key={section.group} className="space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-primary border-b pb-1">
                {section.group}
              </h4>
              {section.items.map(item => {
                const entry = values[item.id] || {};
                return (
                  <div key={item.id} className="rounded-xl border bg-background/50 p-3 space-y-2">
                    <div className="text-sm font-medium leading-snug">
                      {item.label} {item.required && <span className="text-destructive">*</span>}
                    </div>
                    {item.helper && <p className="text-xs text-muted-foreground">{item.helper}</p>}

                    {item.type === 'status' && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          {['Đạt', 'Chưa hoàn thành'].map(opt => {
                            const active = entry.status === opt;
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => setItemValue(item.id, { status: opt })}
                                className={cn(
                                  'flex-1 min-w-[120px] rounded-xl border px-3 py-2.5 text-xs font-semibold transition-all cursor-pointer',
                                  active
                                    ? opt === 'Đạt'
                                      ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                                      : 'border-destructive bg-destructive text-destructive-foreground shadow-xs'
                                    : 'bg-card hover:bg-secondary/60',
                                )}
                              >
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                        {entry.status === 'Chưa hoàn thành' && (
                          <Input
                            placeholder="Ghi rõ lý do chưa hoàn thành…"
                            value={entry.note || ''}
                            onChange={e => setItemValue(item.id, { note: e.target.value })}
                          />
                        )}
                      </div>
                    )}

                    {item.type === 'photo' && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 text-xs font-semibold text-primary hover:bg-primary/15">
                            <Camera className="h-4 w-4" />
                            Chụp / Chọn ảnh
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              className="hidden"
                              onChange={e => handlePhotoUpload(item.id, e.target.files?.[0])}
                            />
                          </label>
                          {entry.dataUrl && <Badge variant="success">Đã đính kèm ảnh ✓</Badge>}
                        </div>
                        {entry.dataUrl && (
                          <img
                            src={entry.dataUrl}
                            alt={item.label}
                            className="max-h-40 rounded-lg border object-cover"
                          />
                        )}
                        <Input
                          placeholder="Ghi chú ảnh (tuỳ chọn hoặc thay thế khi camera lỗi)…"
                          value={entry.note || ''}
                          onChange={e => setItemValue(item.id, { note: e.target.value })}
                        />
                      </div>
                    )}

                    {item.type === 'text' && (
                      <Textarea
                        rows={3}
                        placeholder={item.placeholder || 'Nhập câu trả lời…'}
                        value={String(entry.value ?? '')}
                        onChange={e => setItemValue(item.id, { value: e.target.value })}
                      />
                    )}

                    {item.type === 'number' && (
                      <Input
                        type="number"
                        min={0}
                        inputMode="numeric"
                        placeholder={item.placeholder || '0'}
                        value={String(entry.value ?? '')}
                        onChange={e => setItemValue(item.id, { value: e.target.value })}
                      />
                    )}

                    {item.type === 'multi' && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-1.5">
                          {(item.options || []).map(opt => {
                            const selected = Array.isArray(entry.selected) ? entry.selected : [];
                            const checked = selected.includes(opt);
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => {
                                  const next = checked
                                    ? selected.filter(x => x !== opt)
                                    : [...selected, opt];
                                  setItemValue(item.id, { selected: next });
                                }}
                                className={cn(
                                  'rounded-full border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors',
                                  checked
                                    ? 'border-primary bg-primary text-primary-foreground'
                                    : 'bg-card hover:bg-secondary/60',
                                )}
                              >
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                        {item.allowOther && (
                          <Input
                            placeholder="Kênh khác (nếu có)…"
                            value={entry.otherText || ''}
                            onChange={e => setItemValue(item.id, { otherText: e.target.value })}
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

          <div className="space-y-1.5">
            <Label htmlFor="v3-cl-general-note">Ghi chú chung cuối phiếu</Label>
            <Textarea
              id="v3-cl-general-note"
              rows={2}
              value={generalNote}
              onChange={e => setGeneralNote(e.target.value)}
              placeholder="Ghi chú thêm gửi leader…"
            />
          </div>

          <div className="sticky bottom-0 -mx-4 border-t bg-card px-4 py-3 pb-safe sm:-mx-6 sm:px-6">
            <Button type="submit" size="lg" className="w-full" disabled={submitting}>
              {submitting ? (
                <>
                  <Upload className="h-4 w-4 animate-pulse" />
                  Đang gửi Checklist & đồng bộ Zalo…
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" />
                  Nộp {activeTemplate.reportType === 'dau_ca' ? 'Checklist Đầu ca' : 'Checklist Cuối ca'}
                </>
              )}
            </Button>
          </div>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
