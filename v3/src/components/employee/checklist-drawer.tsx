'use client';

import * as React from 'react';
import { CheckCheck, Clock, RotateCcw, Send, Sparkles, TriangleAlert, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { PhotoDropzone } from '@/components/ui/dropzone';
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
import {
  deleteChecklistDraft,
  enqueueOfflineChecklist,
  getProfileKey,
  loadChecklistDraft,
  makeDraftKey,
  saveChecklistDraft,
  saveLocalHistory,
} from '@/lib/employee-db';
import { compressPhotoToBlob, compressPhotoToDataUrl, cn, fmtDateTime, shortSubmissionCode } from '@/lib/utils';
import { ZaloPublicConfig, dispatchZaloNotification, formatZaloMessage } from '@/lib/zalo-flow';
import type { FirebaseApi, PublicStaffMember } from '@/lib/firebase-service';
import { StaffPicker } from './staff-picker';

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
  syncStatus?: 'synced' | 'pending';
}

function isNetworkOrOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const code = String((err as { code?: unknown })?.code || '').toLowerCase();
  const msg = String((err as Error)?.message || err || '').toLowerCase();
  if (
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    code === 'invalid-argument' ||
    code === 'failed-precondition' ||
    msg.includes('permission-denied') ||
    msg.includes('insufficient permissions')
  ) {
    return false;
  }
  if (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'aborted' ||
    code === 'network-request-failed'
  ) {
    return true;
  }
  return /offline|network|unavailable|failed to fetch|timeout|internet|connection/.test(msg);
}

interface ChecklistDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: ChecklistTemplate[];
  staffPublic?: PublicStaffMember[];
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
  staffPublic = [],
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
  const [uploadingPhotoId, setUploadingPhotoId] = React.useState<string | null>(null);
  const [stalePhotos, setStalePhotos] = React.useState<Record<string, number>>({});
  const [draftRestored, setDraftRestored] = React.useState(false);
  const draftLoadedKeyRef = React.useRef('');

  React.useEffect(() => {
    if (open) {
      setTemplateId(initialTemplateId || templates[0]?.id || 'dau_ca');
      setShift(initialShift);
      setWorkDate(todayVietnam());
      setEmployeeName(initialName);
      setEmployeeCode(initialCode);
      setStalePhotos({});
    } else {
      draftLoadedKeyRef.current = '';
    }
  }, [open, initialTemplateId, initialShift, initialName, initialCode, templates]);

  const activeTemplate = React.useMemo(
    () => templates.find(t => t.id === templateId && t.enabled !== false) || templates[0] || null,
    [templates, templateId],
  );

  const draftKey = React.useMemo(
    () => (open && activeTemplate && /^\d{4}-\d{2}-\d{2}$/.test(workDate) ? makeDraftKey(activeTemplate.id, workDate, shift) : ''),
    [open, activeTemplate, workDate, shift],
  );

  React.useEffect(() => {
    if (!open || !draftKey) {
      setDraftRestored(false);
      return;
    }
    let cancelled = false;
    draftLoadedKeyRef.current = '';
    setDraftRestored(false);

    void loadChecklistDraft(draftKey).then(draft => {
      if (cancelled) return;
      const hasDraftContent =
        Boolean(draft) &&
        ((draft?.values && Object.keys(draft.values).length > 0) || Boolean(draft?.generalNote?.trim()));
      if (draft && hasDraftContent) {
        setValues((draft.values || {}) as Record<string, ChecklistAnswerValue>);
        setGeneralNote(draft.generalNote || '');
        if (!initialName && draft.employeeName) {
          setEmployeeName(draft.employeeName);
          if (draft.employeeCode) setEmployeeCode(draft.employeeCode);
        }
        setDraftRestored(true);
      } else {
        setValues({});
        setGeneralNote('');
        setDraftRestored(false);
      }
      draftLoadedKeyRef.current = draftKey;
    });

    return () => {
      cancelled = true;
    };
  }, [open, draftKey, initialName]);

  React.useEffect(() => {
    if (!open || !draftKey || !activeTemplate || draftLoadedKeyRef.current !== draftKey) return;
    const hasContent = Object.keys(values).length > 0 || generalNote.trim().length > 0;
    const timer = setTimeout(() => {
      if (hasContent) {
        void saveChecklistDraft({
          draftKey,
          templateId: activeTemplate.id,
          date: workDate,
          shift,
          employeeName,
          employeeCode,
          values,
          generalNote,
          updatedAt: Date.now(),
        });
      } else {
        void deleteChecklistDraft(draftKey);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [open, draftKey, activeTemplate, workDate, shift, employeeName, employeeCode, values, generalNote]);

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
    setUploadingPhotoId(itemId);
    const loadingId = toast.loading('Đang nén & đóng dấu ca lên ảnh…');
    try {
      const now = Date.now();
      const watermark = `${(employeeName.trim() || 'Mê Đá').slice(0, 24)} · Ca ${shift} · ${fmtDateTime(now)}`;
      const isStaleFile =
        Number.isFinite(file.lastModified) && file.lastModified > 0 && Math.abs(now - file.lastModified) > 15 * 60000;
      const staleMinutes = isStaleFile ? Math.max(16, Math.round(Math.abs(now - file.lastModified) / 60000)) : 0;

      let dataUrl = '';
      const online = typeof navigator === 'undefined' || navigator.onLine;
      try {
        const { blob, ext } = await compressPhotoToBlob(file, 900, 140000, watermark);
        if (online && api && uid) {
          const uploadedUrl = await api.uploadChecklistPhoto(uid, blob, ext);
          if (uploadedUrl && uploadedUrl.startsWith('https://')) {
            dataUrl = uploadedUrl;
          }
        }
      } catch {
        // Fallback to DataURL below
      }
      if (!dataUrl) {
        dataUrl = await compressPhotoToDataUrl(file, 900, 140000, watermark);
      }
      setItemValue(itemId, { dataUrl });
      setStalePhotos(prev => {
        const next = { ...prev };
        if (staleMinutes > 0) next[itemId] = staleMinutes;
        else delete next[itemId];
        return next;
      });
      if (staleMinutes > 0) {
        toast.warning('Ảnh chụp cách đây hơn 15 phút — đã gắn ghi chú đối soát.', { id: loadingId });
      } else {
        toast.success(
          dataUrl.startsWith('https://') ? 'Đã đóng dấu & tải ảnh lên đám mây ✓' : 'Đã nén & đóng dấu ảnh chụp ✓',
          { id: loadingId },
        );
      }
    } catch (err) {
      toast.error((err as Error)?.message || 'Không đọc được ảnh.', { id: loadingId });
    } finally {
      setUploadingPhotoId(prev => (prev === itemId ? null : prev));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const isOnline = typeof navigator === 'undefined' || navigator.onLine;
    if (!activeTemplate) {
      toast.error('Chưa tải được mẫu checklist.');
      return;
    }
    if (isOnline && (!api || !uid)) {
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
    const profileKey = getProfileKey(name, code);
    const timeliness = evaluateSubmissionTimeliness({
      reportType: activeTemplate.reportType,
      date: workDate,
      shift,
      submittedAt,
    });
    const assessment = assessWebAnswers(activeTemplate.items, values);
    const { structured, photos, seedingCount, lowStockAlert } = extractStructuredFields(activeTemplate, values);
    const staleList = activeTemplate.items
      .filter(it => it.type === 'photo' && stalePhotos[it.id] && values[it.id]?.dataUrl)
      .map(it => `${it.label} (${stalePhotos[it.id]}p trước)`);
    if (staleList.length > 0) {
      structured.photoStaleWarning = staleList.join('; ').slice(0, 400);
    }
    const answers = buildAnswersList(activeTemplate, values, generalNote);

    const payload = {
      source: 'web',
      owner: uid || '',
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

    const saveOfflineSubmission = async () => {
      const offlineId = `offline_${submittedAt}`;
      await enqueueOfflineChecklist({
        uid: uid || '',
        profileKey,
        payload,
        templateTitle: activeTemplate.title,
        notifyZalo: activeTemplate.notifyZalo !== false,
        createdAt: submittedAt,
      });
      await saveLocalHistory({
        id: offlineId,
        uid: uid || undefined,
        profileKey,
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
        assessment,
        seedingCount,
        lowStockAlert,
        syncStatus: 'pending',
      });

      onSubmitted(
        {
          id: offlineId,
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
          zaloDelivered: false,
          syncStatus: 'pending',
        },
        name,
        code,
      );

      setValues({});
      setGeneralNote('');
      setStalePhotos({});
      setDraftRestored(false);
      if (draftKey) void deleteChecklistDraft(draftKey);
      onOpenChange(false);
      toast.warning('Đang ngoại tuyến — đã lưu phiếu vào thiết bị, sẽ tự đồng bộ khi có mạng ✓');
    };

    try {
      if (!isOnline || !api || !uid) {
        await saveOfflineSubmission();
        return;
      }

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

      await saveLocalHistory({
        id: docId,
        uid,
        profileKey,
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
        assessment,
        seedingCount,
        lowStockAlert,
        syncStatus: 'synced',
      });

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
          syncStatus: 'synced',
        },
        name,
        code,
      );

      setValues({});
      setGeneralNote('');
      setStalePhotos({});
      setDraftRestored(false);
      if (draftKey) void deleteChecklistDraft(draftKey);
      onOpenChange(false);

      const receiptCode = shortSubmissionCode(docId);
      const codeTag = receiptCode ? ` (${receiptCode})` : '';
      if (timeliness.status === 'late' && activeTemplate.reportType === 'dau_ca') {
        toast.warning(`Đã nộp Checklist đầu ca${codeTag} (muộn ${timeliness.lateMinutes}p sau mốc ${OPEN_CHECKLIST_GRACE_MINUTES}p).`);
      } else {
        toast.success(
          zaloDelivered
            ? `Đã nộp Checklist${codeTag} & báo ngay lên Zalo ✓`
            : `Đã nộp Checklist thành công${codeTag} ✓`,
        );
      }
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        await saveOfflineSubmission();
        return;
      }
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
          {draftRestored && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/8 px-3 py-2 text-xs">
              <span className="font-medium text-primary">Đã khôi phục bản nháp chưa nộp ✓</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                onClick={() => {
                  setValues({});
                  setGeneralNote('');
                  setStalePhotos({});
                  setDraftRestored(false);
                  if (draftKey) void deleteChecklistDraft(draftKey);
                  toast.info('Đã xóa bản nháp.');
                }}
              >
                <RotateCcw className="h-3 w-3" />
                Xóa nháp
              </Button>
            </div>
          )}

          <StaffPicker
            staff={staffPublic}
            selectedName={employeeName}
            selectedCode={employeeCode}
            disabled={submitting}
            onSelect={(name, code) => {
              setEmployeeName(name);
              setEmployeeCode(code);
            }}
          />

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
                      <div className="space-y-1.5">
                        <PhotoDropzone
                          previewUrl={entry.dataUrl || null}
                          noteValue={entry.note || ''}
                          onNoteChange={val => setItemValue(item.id, { note: val })}
                          onFileSelect={file => handlePhotoUpload(item.id, file)}
                          onClear={() => {
                            setItemValue(item.id, { dataUrl: undefined });
                            setStalePhotos(prev => {
                              if (!prev[item.id]) return prev;
                              const next = { ...prev };
                              delete next[item.id];
                              return next;
                            });
                          }}
                          loading={uploadingPhotoId === item.id}
                          disabled={submitting}
                        />
                        {Boolean(stalePhotos[item.id]) && Boolean(entry.dataUrl) && (
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
                            <span>Ảnh chụp cách đây ~{stalePhotos[item.id]} phút (sẽ ghi chú đối soát gửi quản lý).</span>
                          </div>
                        )}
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
            <Button type="submit" size="lg" className="w-full" disabled={submitting || uploadingPhotoId !== null}>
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
