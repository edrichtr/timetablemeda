'use client';

import * as React from 'react';
import { Camera, ImagePlus, Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from './badge';
import { Button } from './button';
import { Input } from './input';

export interface PhotoDropzoneProps {
  label?: string;
  helper?: string;
  previewUrl?: string | null;
  noteValue: string;
  onNoteChange: (value: string) => void;
  onFileSelect: (file: File) => void | Promise<void>;
  onClear: () => void;
  loading?: boolean;
  disabled?: boolean;
  className?: string;
}

export function PhotoDropzone({
  label,
  helper,
  previewUrl,
  noteValue,
  onNoteChange,
  onFileSelect,
  onClear,
  loading = false,
  disabled = false,
  className,
}: PhotoDropzoneProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const inputId = React.useId();
  const [dragging, setDragging] = React.useState(false);

  const isDisabled = disabled || loading;

  const handlePickedFile = (file: File | undefined) => {
    if (!file || isDisabled) return;
    void onFileSelect(file);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    handlePickedFile(file);
  };

  const handleClear = () => {
    if (inputRef.current) inputRef.current.value = '';
    onClear();
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDisabled) setDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (isDisabled) return;
    const files = Array.from(e.dataTransfer.files || []);
    const imageFile = files.find((f) => f.type.startsWith('image/')) || files[0];
    handlePickedFile(imageFile);
  };

  return (
    <div data-slot="photo-dropzone" className={cn('space-y-2', className)}>
      {(label || helper) && (
        <div className="space-y-0.5">
          {label && <div className="text-sm font-medium leading-snug">{label}</div>}
          {helper && <p className="text-xs text-muted-foreground">{helper}</p>}
        </div>
      )}

      <div
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          'relative rounded-xl border-2 border-dashed p-3 transition-colors',
          dragging
            ? 'border-primary bg-primary/10'
            : 'border-input bg-card/60 hover:border-primary/50',
          isDisabled && 'opacity-70',
        )}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept="image/*"
          capture="environment"
          disabled={isDisabled}
          onChange={handleInputChange}
          className="sr-only"
        />

        {previewUrl ? (
          <div className="space-y-2.5">
            <div className="relative overflow-hidden rounded-lg border bg-background">
              <img
                src={previewUrl}
                alt={label || 'Ảnh đính kèm'}
                className="max-h-48 w-full object-cover"
              />
              <Button
                type="button"
                variant="destructive"
                size="icon"
                disabled={isDisabled}
                onClick={handleClear}
                aria-label="Xoá ảnh đã chọn"
                className="absolute top-2 right-2 h-7 w-7 rounded-full shadow-sm"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="success">Đã đính kèm ảnh ✓</Badge>
              <label
                htmlFor={inputId}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary/60',
                  isDisabled && 'pointer-events-none opacity-50',
                )}
              >
                <Camera className="h-3.5 w-3.5 text-primary" />
                Chụp / Đổi ảnh
              </label>
            </div>
          </div>
        ) : (
          <label
            htmlFor={inputId}
            className={cn(
              'flex cursor-pointer flex-col items-center justify-center gap-1.5 py-3 text-center',
              isDisabled && 'pointer-events-none',
            )}
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary">
              {loading ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : dragging ? (
                <ImagePlus className="h-5 w-5" />
              ) : (
                <Camera className="h-5 w-5" />
              )}
            </div>
            <div className="text-xs font-semibold text-primary">
              {loading
                ? 'Đang nén và xử lý ảnh…'
                : dragging
                  ? 'Thả ảnh vào đây để đính kèm'
                  : 'Chụp / Chọn ảnh hoặc kéo thả vào đây'}
            </div>
            <span className="text-[11px] text-muted-foreground">
              Hỗ trợ camera điện thoại &amp; ảnh JPG, PNG, WebP
            </span>
          </label>
        )}

        {loading && previewUrl && (
          <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-background/70 backdrop-blur-[1px]">
            <div className="inline-flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5 text-xs font-medium shadow-sm">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              Đang xử lý ảnh…
            </div>
          </div>
        )}
      </div>

      <Input
        placeholder="Ghi chú ảnh (tuỳ chọn hoặc thay thế khi camera lỗi)…"
        value={noteValue}
        onChange={(e) => onNoteChange(e.target.value)}
        disabled={disabled}
      />
    </div>
  );
}
