'use client';

import * as React from 'react';
import {
  DndContext,
  DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Plus,
  RotateCcw,
  Save,
  Settings2,
  Trash2,
} from 'lucide-react';
import { Controller, Control, FieldErrors, UseFormRegister, UseFormWatch, useFieldArray, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  ChecklistItemDef,
  ChecklistItemType,
  ChecklistTemplate,
  cloneDefaultTemplates,
  normalizeTemplates,
} from '@/lib/checklist-templates';
import { SHIFTS, ShiftCode } from '@/lib/constants';
import type { FirebaseApi } from '@/lib/firebase-service';
import { cn } from '@/lib/utils';

const ITEM_TYPE_LABELS: ReadonlyArray<{ value: ChecklistItemType; label: string }> = [
  { value: 'status', label: 'Đạt / Chưa hoàn thành (status)' },
  { value: 'photo', label: 'Chụp ảnh thực tế (photo)' },
  { value: 'text', label: 'Văn bản tự do (text)' },
  { value: 'number', label: 'Số nguyên (number)' },
  { value: 'multi', label: 'Chọn nhiều mục (multi)' },
];

const templateItemSchema = z
  .object({
    id: z.string(),
    fieldKey: z.string().optional(),
    group: z.string().max(100, 'Tên nhóm tối đa 100 ký tự'),
    label: z
      .string()
      .trim()
      .min(1, 'Nội dung câu hỏi không được để trống')
      .max(200, 'Câu hỏi tối đa 200 ký tự'),
    helper: z.string().max(320, 'Hướng dẫn tối đa 320 ký tự'),
    placeholder: z.string().max(500, 'Gợi ý tối đa 500 ký tự'),
    type: z.enum(['status', 'photo', 'text', 'number', 'multi']),
    required: z.boolean(),
    optionsText: z.string(),
    allowOther: z.boolean(),
  })
  .superRefine((item, ctx) => {
    if (item.type === 'multi') {
      const opts = item.optionsText
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (opts.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['optionsText'],
          message: 'Nhập ít nhất 1 lựa chọn (cách nhau bằng dấu phẩy)',
        });
      }
    }
  });

const templateSchema = z.object({
  id: z.string().min(1),
  reportType: z.enum(['dau_ca', 'cuoi_ca', 'custom']),
  dueMode: z.enum(['start+30m', 'end']),
  title: z
    .string()
    .trim()
    .min(1, 'Tên mẫu checklist không được để trống')
    .max(120, 'Tên mẫu checklist tối đa 120 ký tự'),
  description: z.string().max(260, 'Mô tả tối đa 260 ký tự'),
  shifts: z.array(z.enum(['C', 'T1', 'T2'])).min(1, 'Chọn ít nhất 1 ca áp dụng'),
  enabled: z.boolean(),
  notifyZalo: z.boolean(),
  items: z
    .array(templateItemSchema)
    .min(1, 'Cần ít nhất 1 câu hỏi trong mẫu')
    .max(40, 'Tối đa 40 câu hỏi mỗi mẫu (giới hạn Firestore)')
    .refine(
      items => items.filter(i => i.type === 'photo').length <= 5,
      'Tối đa 5 mục chụp ảnh (photo) mỗi mẫu checklist',
    ),
});

type TemplateFormValues = z.infer<typeof templateSchema>;

function templateToFormValues(tpl: ChecklistTemplate): TemplateFormValues {
  return {
    id: tpl.id,
    reportType: tpl.reportType,
    dueMode: tpl.dueMode,
    title: tpl.title,
    description: tpl.description || '',
    shifts: tpl.shifts.length ? [...tpl.shifts] : ['C', 'T1', 'T2'],
    enabled: tpl.enabled !== false,
    notifyZalo: tpl.notifyZalo !== false,
    items: tpl.items.map(item => ({
      id: item.id,
      fieldKey: item.fieldKey,
      group: item.group || '',
      label: item.label,
      helper: item.helper || '',
      placeholder: item.placeholder || '',
      type: item.type,
      required: item.required !== false,
      optionsText: Array.isArray(item.options) ? item.options.join(', ') : '',
      allowOther: item.allowOther !== false,
    })),
  };
}

function formValuesToTemplate(values: TemplateFormValues): ChecklistTemplate {
  return {
    id: values.id,
    reportType: values.reportType,
    dueMode: values.reportType === 'dau_ca' ? 'start+30m' : values.dueMode,
    title: values.title.trim().slice(0, 120),
    description: values.description.trim().slice(0, 260),
    shifts: values.shifts as ShiftCode[],
    enabled: values.enabled,
    notifyZalo: values.notifyZalo,
    items: values.items.map((item, idx): ChecklistItemDef => {
      const clean: ChecklistItemDef = {
        id: item.id || `${values.id}_${idx + 1}`,
        label: item.label.trim().slice(0, 200),
        type: item.type,
        required: item.required,
      };
      if (item.group.trim()) clean.group = item.group.trim().slice(0, 100);
      if (item.fieldKey?.trim()) clean.fieldKey = item.fieldKey.trim().slice(0, 48);
      if (item.helper.trim()) clean.helper = item.helper.trim().slice(0, 320);
      if (item.placeholder.trim()) clean.placeholder = item.placeholder.trim().slice(0, 500);
      if (item.type === 'multi') {
        const opts = item.optionsText
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
          .slice(0, 15);
        clean.options = opts.length ? opts : ['Tuỳ chọn 1', 'Tuỳ chọn 2'];
        clean.allowOther = item.allowOther;
      }
      return clean;
    }),
  };
}

interface SortableItemCardProps {
  sortId: string;
  index: number;
  total: number;
  register: UseFormRegister<TemplateFormValues>;
  control: Control<TemplateFormValues>;
  watch: UseFormWatch<TemplateFormValues>;
  errors: FieldErrors<TemplateFormValues>;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
}

function SortableItemCard({
  sortId,
  index,
  total,
  register,
  control,
  watch,
  errors,
  onMoveUp,
  onMoveDown,
  onRemove,
}: SortableItemCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: sortId });
  const itemType = watch(`items.${index}.type`);
  const itemErrors = errors.items?.[index];

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'rounded-xl border bg-card p-3 space-y-3 transition-shadow',
        isDragging && 'opacity-75 ring-2 ring-primary shadow-lg z-40 relative',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`Kéo thả sắp xếp mục ${index + 1}`}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground hover:text-foreground touch-none cursor-grab active:cursor-grabbing"
          >
            <GripVertical className="h-4 w-4" />
          </button>
          <Badge variant="outline" className="font-mono text-xs">
            #{index + 1}
          </Badge>
          {itemType === 'photo' && <Badge variant="secondary">Ảnh</Badge>}
        </div>

        <div className="flex items-center gap-1.5">
          <Controller
            control={control}
            name={`items.${index}.required`}
            render={({ field }) => (
              <label className="inline-flex items-center gap-1.5 mr-2 text-xs font-medium cursor-pointer">
                <Switch checked={field.value} onCheckedChange={field.onChange} />
                <span>Bắt buộc</span>
              </label>
            )}
          />
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="h-8 w-8"
            disabled={index === 0}
            onClick={onMoveUp}
            aria-label={`Di chuyển mục ${index + 1} lên`}
            title="Di chuyển lên"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="h-8 w-8"
            disabled={index === total - 1}
            onClick={onMoveDown}
            aria-label={`Di chuyển mục ${index + 1} xuống`}
            title="Di chuyển xuống"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-8 w-8 text-destructive hover:text-destructive"
            disabled={total <= 1}
            onClick={onRemove}
            aria-label={`Xoá mục ${index + 1}`}
            title="Xoá câu hỏi"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="space-y-1 sm:col-span-7">
          <Label htmlFor={`item-label-${sortId}`}>Nội dung câu hỏi *</Label>
          <Input
            id={`item-label-${sortId}`}
            {...register(`items.${index}.label`)}
            placeholder="VD: Đã vệ sinh máy pha cà phê"
          />
          {itemErrors?.label && (
            <p className="text-xs text-destructive">{itemErrors.label.message}</p>
          )}
        </div>

        <div className="space-y-1 sm:col-span-5">
          <Label htmlFor={`item-type-${sortId}`}>Loại câu hỏi</Label>
          <select
            id={`item-type-${sortId}`}
            {...register(`items.${index}.type`)}
            className="flex h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {ITEM_TYPE_LABELS.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1 sm:col-span-6">
          <Label htmlFor={`item-group-${sortId}`}>Nhóm mục (tuỳ chọn)</Label>
          <Input
            id={`item-group-${sortId}`}
            {...register(`items.${index}.group`)}
            placeholder="VD: Kiểm kê nguyên liệu"
          />
          {itemErrors?.group && (
            <p className="text-xs text-destructive">{itemErrors.group.message}</p>
          )}
        </div>

        <div className="space-y-1 sm:col-span-6">
          <Label htmlFor={`item-helper-${sortId}`}>Hướng dẫn ngắn (tuỳ chọn)</Label>
          <Input
            id={`item-helper-${sortId}`}
            {...register(`items.${index}.helper`)}
            placeholder="Ghi chú hướng dẫn cho nhân viên"
          />
        </div>

        {(itemType === 'text' || itemType === 'number') && (
          <div className="space-y-1 sm:col-span-12">
            <Label htmlFor={`item-placeholder-${sortId}`}>Placeholder gợi ý</Label>
            <Input
              id={`item-placeholder-${sortId}`}
              {...register(`items.${index}.placeholder`)}
              placeholder={itemType === 'number' ? '0' : 'Nhập gợi ý trả lời…'}
            />
          </div>
        )}

        {itemType === 'multi' && (
          <div className="space-y-2 sm:col-span-12 rounded-lg border border-dashed bg-secondary/30 p-2.5">
            <div className="space-y-1">
              <Label htmlFor={`item-options-${sortId}`}>Các lựa chọn (phân tách bằng dấu phẩy) *</Label>
              <Input
                id={`item-options-${sortId}`}
                {...register(`items.${index}.optionsText`)}
                placeholder="Group Facebook, Fanpage, TikTok, Zalo"
              />
              {itemErrors?.optionsText && (
                <p className="text-xs text-destructive">{itemErrors.optionsText.message}</p>
              )}
            </div>
            <Controller
              control={control}
              name={`items.${index}.allowOther`}
              render={({ field }) => (
                <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                  <Switch checked={field.value} onCheckedChange={field.onChange} />
                  <span>Cho phép nhân viên nhập thêm &ldquo;Mục khác&rdquo;</span>
                </label>
              )}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function ChecklistTemplateEditor({ api }: { api: FirebaseApi }) {
  const [templates, setTemplates] = React.useState<ChecklistTemplate[]>(() => cloneDefaultTemplates());
  const [selectedId, setSelectedId] = React.useState<string>('dau_ca');
  const [saving, setSaving] = React.useState(false);

  const selectedTemplate = React.useMemo(
    () => templates.find(t => t.id === selectedId) || templates[0],
    [templates, selectedId],
  );

  const {
    register,
    control,
    handleSubmit,
    reset,
    watch,
    getValues,
    trigger,
    formState: { errors, isDirty },
  } = useForm<TemplateFormValues>({
    resolver: zodResolver(templateSchema),
    defaultValues: templateToFormValues(selectedTemplate),
  });

  const { fields, append, remove, move } = useFieldArray({
    control,
    name: 'items',
    keyName: 'rhfKey',
  });

  const isDirtyRef = React.useRef(isDirty);
  isDirtyRef.current = isDirty;
  const selectedIdRef = React.useRef(selectedId);
  selectedIdRef.current = selectedId;

  React.useEffect(() => {
    return api.watchChecklistTemplates(raw => {
      const normalized = normalizeTemplates(raw);
      setTemplates(normalized);
      if (!isDirtyRef.current) {
        const target = normalized.find(t => t.id === selectedIdRef.current) || normalized[0];
        if (target) {
          setSelectedId(target.id);
          reset(templateToFormValues(target));
        }
      }
    });
  }, [api, reset]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const watchedItems = watch('items');
  const photoCount = React.useMemo(
    () => (watchedItems || []).filter(item => item.type === 'photo').length,
    [watchedItems],
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = fields.findIndex(f => f.rhfKey === active.id);
    const newIndex = fields.findIndex(f => f.rhfKey === over.id);
    if (oldIndex !== -1 && newIndex !== -1) {
      move(oldIndex, newIndex);
    }
  };

  const handleSelectTemplate = async (nextId: string) => {
    if (nextId === selectedId) return;
    let nextTemplates = templates;
    if (isDirty) {
      const ok = await trigger();
      if (!ok) {
        toast.error('Vui lòng sửa các lỗi ở mẫu hiện tại trước khi chuyển mẫu khác.');
        return;
      }
      const updatedCurrent = formValuesToTemplate(getValues());
      nextTemplates = templates.map(t => (t.id === updatedCurrent.id ? updatedCurrent : t));
      setTemplates(nextTemplates);
    }
    const target = nextTemplates.find(t => t.id === nextId);
    if (target) {
      setSelectedId(target.id);
      reset(templateToFormValues(target));
    }
  };

  const handleAddCustomTemplate = async () => {
    let nextTemplates = templates;
    if (isDirty) {
      const ok = await trigger();
      if (!ok) {
        toast.error('Vui lòng hoàn tất mẫu hiện tại trước khi tạo mẫu mới.');
        return;
      }
      const updatedCurrent = formValuesToTemplate(getValues());
      nextTemplates = templates.map(t => (t.id === updatedCurrent.id ? updatedCurrent : t));
    }
    const newId = 'custom_' + Date.now().toString(36);
    const created: ChecklistTemplate = {
      id: newId,
      reportType: 'custom',
      dueMode: 'end',
      title: `Mẫu Checklist tuỳ chỉnh (${nextTemplates.length + 1})`,
      description: 'Checklist bổ sung do quản lý cấu hình.',
      shifts: ['C', 'T1', 'T2'],
      enabled: true,
      notifyZalo: true,
      items: [
        {
          id: `${newId}_1`,
          group: 'Nội dung kiểm tra',
          label: 'Kiểm tra đầu việc mới',
          type: 'status',
          required: true,
        },
      ],
    };
    const merged = [...nextTemplates, created];
    setTemplates(merged);
    setSelectedId(created.id);
    reset(templateToFormValues(created));
  };

  const handleDeleteCustomTemplate = async () => {
    if (selectedTemplate.reportType !== 'custom' || templates.length <= 1) return;
    if (!window.confirm(`Xoá mẫu "${selectedTemplate.title}"?`)) return;
    const remaining = templates.filter(t => t.id !== selectedTemplate.id);
    setSaving(true);
    try {
      await api.saveChecklistTemplates(remaining);
      setTemplates(remaining);
      setSelectedId(remaining[0].id);
      reset(templateToFormValues(remaining[0]));
      toast.success('Đã xoá mẫu tuỳ chỉnh ✓');
    } catch (err) {
      toast.error('Không xoá được mẫu: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreDefaults = async () => {
    if (!window.confirm('Khôi phục toàn bộ mẫu Checklist về mặc định ban đầu của Mê Đá?')) return;
    const defaults = cloneDefaultTemplates();
    setSaving(true);
    try {
      await api.saveChecklistTemplates(defaults);
      setTemplates(defaults);
      const next = defaults.find(t => t.id === selectedId) || defaults[0];
      setSelectedId(next.id);
      reset(templateToFormValues(next));
      toast.success('Đã khôi phục mẫu Checklist mặc định ✓');
    } catch (err) {
      toast.error('Không khôi phục được mẫu: ' + ((err as Error)?.message || 'lỗi'));
    } finally {
      setSaving(false);
    }
  };

  const handleAddItem = () => {
    if (fields.length >= 40) {
      toast.error('Mỗi mẫu checklist tối đa 40 câu hỏi.');
      return;
    }
    const newItemId = `${selectedId}_${Date.now().toString(36)}_${fields.length + 1}`;
    append({
      id: newItemId,
      group: '',
      label: '',
      helper: '',
      placeholder: '',
      type: 'status',
      required: true,
      optionsText: '',
      allowOther: true,
    });
  };

  const onSave = async (values: TemplateFormValues) => {
    setSaving(true);
    try {
      const updated = formValuesToTemplate(values);
      const exists = templates.some(t => t.id === updated.id);
      const nextTemplates = exists
        ? templates.map(t => (t.id === updated.id ? updated : t))
        : [...templates, updated];
      await api.saveChecklistTemplates(nextTemplates);
      setTemplates(nextTemplates);
      reset(templateToFormValues(updated));
      toast.success('Đã lưu cấu hình mẫu Checklist ✓');
    } catch (err) {
      toast.error('Lưu mẫu Checklist thất bại: ' + ((err as Error)?.message || 'lỗi quyền Firestore'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Settings2 className="h-4 w-4 text-primary" />
              Trình chỉnh sửa Mẫu Checklist
            </CardTitle>
            <CardDescription>
              Tuỳ chỉnh câu hỏi, thứ tự kéo-thả, loại câu trả lời và giới hạn tối đa 40 mục / 5 ảnh theo quy tắc Firestore.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={handleAddCustomTemplate}>
              <Plus className="h-3.5 w-3.5" />
              Thêm mẫu mới
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={handleRestoreDefaults}>
              <RotateCcw className="h-3.5 w-3.5" />
              Khôi phục mẫu mặc định
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {templates.map(tpl => (
            <Button
              key={tpl.id}
              type="button"
              size="sm"
              variant={tpl.id === selectedId ? 'default' : 'outline'}
              onClick={() => handleSelectTemplate(tpl.id)}
            >
              <span>{tpl.reportType === 'dau_ca' ? 'Đầu ca' : tpl.reportType === 'cuoi_ca' ? 'Cuối ca' : tpl.title}</span>
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                {tpl.items.length}
              </Badge>
            </Button>
          ))}
        </div>

        <form
          onSubmit={handleSubmit(onSave, () => {
            toast.error('Vui lòng kiểm tra lại các trường báo lỗi trong mẫu checklist.');
          })}
          className="space-y-4"
        >
          <div className="rounded-xl border bg-secondary/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-4">
                <Controller
                  control={control}
                  name="enabled"
                  render={({ field }) => (
                    <label className="inline-flex items-center gap-2 text-sm font-medium cursor-pointer">
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                      <span>Hiển thị cho nhân viên</span>
                    </label>
                  )}
                />
                <Controller
                  control={control}
                  name="notifyZalo"
                  render={({ field }) => (
                    <label className="inline-flex items-center gap-2 text-sm font-medium cursor-pointer">
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                      <span>Báo cáo lên Zalo khi nộp</span>
                    </label>
                  )}
                />
              </div>

              {selectedTemplate.reportType === 'custom' && templates.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  disabled={saving}
                  onClick={handleDeleteCustomTemplate}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Xoá mẫu này
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="tpl-title">Tiêu đề mẫu checklist *</Label>
                <Input id="tpl-title" {...register('title')} placeholder="VD: Báo cáo ĐẦU CA" />
                {errors.title && <p className="text-xs text-destructive">{errors.title.message}</p>}
              </div>

              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="tpl-desc">Mô tả hướng dẫn</Label>
                <Textarea
                  id="tpl-desc"
                  rows={2}
                  className="min-h-[64px]"
                  {...register('description')}
                  placeholder="Hướng dẫn ngắn cho nhân viên khi mở biểu mẫu…"
                />
                {errors.description && <p className="text-xs text-destructive">{errors.description.message}</p>}
              </div>

              <div className="space-y-1.5">
                <Label>Ca làm việc áp dụng *</Label>
                <Controller
                  control={control}
                  name="shifts"
                  render={({ field }) => (
                    <div className="flex flex-wrap gap-1.5">
                      {SHIFTS.map(([code, label]) => {
                        const checked = field.value.includes(code);
                        return (
                          <Button
                            key={code}
                            type="button"
                            size="sm"
                            variant={checked ? 'default' : 'outline'}
                            onClick={() => {
                              const next = checked
                                ? field.value.filter(s => s !== code)
                                : [...field.value, code];
                              field.onChange(next);
                            }}
                          >
                            {label} ({code})
                          </Button>
                        );
                      })}
                    </div>
                  )}
                />
                {errors.shifts && <p className="text-xs text-destructive">{errors.shifts.message}</p>}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="tpl-due-mode">Mốc thời gian đánh giá</Label>
                <select
                  id="tpl-due-mode"
                  {...register('dueMode')}
                  disabled={selectedTemplate.reportType === 'dau_ca'}
                  className="flex h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  <option value="start+30m">Trong 30 phút đầu ca (start+30m)</option>
                  <option value="end">Trước khi kết thúc ca (end)</option>
                </select>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">Danh sách câu hỏi ({fields.length}/40)</span>
              <Badge variant={photoCount > 5 ? 'destructive' : 'outline'}>
                Mục chụp ảnh: {photoCount}/5
              </Badge>
            </div>
            <Button type="button" size="sm" variant="secondary" disabled={fields.length >= 40} onClick={handleAddItem}>
              <Plus className="h-3.5 w-3.5" />
              Thêm câu hỏi
            </Button>
          </div>

          {errors.items?.root?.message && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive font-medium">
              {errors.items.root.message}
            </p>
          )}
          {typeof errors.items?.message === 'string' && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive font-medium">
              {errors.items.message}
            </p>
          )}

          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={fields.map(f => f.rhfKey)} strategy={verticalListSortingStrategy}>
              <div className="space-y-3">
                {fields.map((field, index) => (
                  <SortableItemCard
                    key={field.rhfKey}
                    sortId={field.rhfKey}
                    index={index}
                    total={fields.length}
                    register={register}
                    control={control}
                    watch={watch}
                    errors={errors}
                    onMoveUp={() => index > 0 && move(index, index - 1)}
                    onMoveDown={() => index < fields.length - 1 && move(index, index + 1)}
                    onRemove={() => fields.length > 1 && remove(index)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <span className="text-xs text-muted-foreground">
              {isDirty ? 'Có thay đổi chưa lưu.' : 'Đã đồng bộ với Firestore.'}
            </span>
            <Button type="submit" disabled={saving}>
              <Save className="h-4 w-4" />
              {saving ? 'Đang lưu…' : 'Lưu mẫu Checklist'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
