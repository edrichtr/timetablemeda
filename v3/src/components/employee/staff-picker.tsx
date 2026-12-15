'use client';

import * as React from 'react';
import { Users } from 'lucide-react';
import { Label } from '@/components/ui/input';
import type { PublicStaffMember } from '@/lib/firebase-service';

interface StaffPickerProps {
  staff: PublicStaffMember[];
  selectedCode?: string;
  selectedName?: string;
  disabled?: boolean;
  onSelect: (name: string, code: string) => void;
  id?: string;
}

export function StaffPicker({
  staff,
  selectedCode,
  selectedName,
  disabled = false,
  onSelect,
  id,
}: StaffPickerProps) {
  const autoId = React.useId();
  const selectId = id || autoId;

  const sorted = React.useMemo(
    () => [...staff].filter(s => s.code && s.name).sort((a, b) => a.name.localeCompare(b.name, 'vi')),
    [staff],
  );

  if (sorted.length === 0) return null;

  const upperCode = String(selectedCode || '').trim().toUpperCase();
  const normSelectedName = String(selectedName || '').trim().toLowerCase();
  const matched =
    sorted.find(s => upperCode && s.code.toUpperCase() === upperCode) ||
    sorted.find(s => normSelectedName && s.name.trim().toLowerCase() === normSelectedName);

  return (
    <div className="space-y-1">
      <Label htmlFor={selectId} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Users className="h-3.5 w-3.5 text-primary" />
        Chọn nhanh nhân viên trong danh sách (hoặc nhập tay bên dưới)
      </Label>
      <select
        id={selectId}
        aria-label="Chọn nhanh nhân viên"
        value={matched ? matched.code : ''}
        disabled={disabled}
        onChange={e => {
          const picked = sorted.find(s => s.code === e.target.value);
          if (picked) onSelect(picked.name, picked.code);
        }}
        className="flex h-9 w-full rounded-lg border border-input bg-card px-3 py-1 text-xs sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <option value="">-- Chọn nhân viên ({sorted.length}) hoặc tự nhập bên dưới --</option>
        {sorted.map(person => (
          <option key={person.code} value={person.code}>
            {person.code} — {person.name}
          </option>
        ))}
      </select>
    </div>
  );
}
