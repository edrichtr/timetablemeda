'use client';

import * as React from 'react';
import { Check, ChevronDown, Users } from 'lucide-react';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { PublicStaffMember } from '@/lib/firebase-service';

interface StaffIdentityFieldsProps {
  staff: PublicStaffMember[];
  nameId: string;
  codeId: string;
  nameLabel?: string;
  codeLabel?: string;
  namePlaceholder?: string;
  codePlaceholder?: string;
  nameMaxLength?: number;
  nameValue: string;
  codeValue: string;
  disabled?: boolean;
  required?: boolean;
  onChange: (name: string, code: string) => void;
}

const normText = (v: unknown) =>
  String(v || '')
    .trim()
    .normalize('NFC')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/\s+/g, ' ')
    .toLowerCase();

export function StaffIdentityFields({
  staff,
  nameId,
  codeId,
  nameLabel = 'Tên nhân viên *',
  codeLabel = 'Mã NV (tùy chọn)',
  namePlaceholder = 'Chọn hoặc nhập tên nhân viên…',
  codePlaceholder = 'VD: NV01',
  nameMaxLength = 60,
  nameValue,
  codeValue,
  disabled = false,
  required = true,
  onChange,
}: StaffIdentityFieldsProps) {
  const [open, setOpen] = React.useState(false);
  const [searchFocused, setSearchFocused] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement | null>(null);

  const sorted = React.useMemo(() => {
    const seen = new Set<string>();
    const list: PublicStaffMember[] = [];
    for (const s of staff) {
      const name = String(s.name || '').trim();
      const code = String(s.code || '').trim().toUpperCase();
      if (!name) continue;
      const dedupKey = code || `NAME:${normText(name)}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      list.push({ code, name });
    }
    return list.sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code));
  }, [staff]);

  React.useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [open]);

  const trimmedNormName = normText(nameValue);
  const upperCode = String(codeValue || '').trim().toUpperCase();

  const matchedPerson = React.useMemo(() => {
    if (upperCode) {
      const byCode = sorted.find(s => s.code && s.code === upperCode);
      if (byCode && (!trimmedNormName || normText(byCode.name) === trimmedNormName)) {
        return byCode;
      }
    }
    if (trimmedNormName) {
      const nameHits = sorted.filter(s => normText(s.name) === trimmedNormName);
      if (nameHits.length === 1) return nameHits[0];
    }
    return null;
  }, [sorted, upperCode, trimmedNormName]);

  // Show all staff when the field exactly matches the already-selected person or hasn't been searched yet,
  // and filter live while the user types a new query.
  const filtered = React.useMemo(() => {
    if (!searchFocused || !trimmedNormName || (matchedPerson && normText(matchedPerson.name) === trimmedNormName)) {
      return sorted;
    }
    return sorted.filter(
      s => normText(s.name).includes(trimmedNormName) || s.code.toLowerCase().includes(trimmedNormName),
    );
  }, [sorted, searchFocused, trimmedNormName, matchedPerson]);

  const handlePick = (person: PublicStaffMember) => {
    onChange(person.name.slice(0, nameMaxLength), person.code);
    setOpen(false);
    setSearchFocused(false);
  };

  const handleNameChange = (nextName: string) => {
    const nextNorm = normText(nextName);
    const exactMatches = nextNorm ? sorted.filter(s => normText(s.name) === nextNorm) : [];
    if (exactMatches.length === 1 && exactMatches[0].code) {
      onChange(nextName, exactMatches[0].code);
    } else if (upperCode) {
      const ownerOfCurrentCode = sorted.find(s => s.code && s.code === upperCode);
      if (ownerOfCurrentCode && normText(ownerOfCurrentCode.name) !== nextNorm) {
        onChange(nextName, '');
      } else {
        onChange(nextName, codeValue);
      }
    } else {
      onChange(nextName, codeValue);
    }
    if (!disabled) {
      setOpen(true);
      setSearchFocused(true);
    }
  };

  const handleCodeChange = (rawCode: string) => {
    const nextCode = rawCode.toUpperCase();
    const cleanCode = nextCode.trim();
    const matchByCode = cleanCode ? sorted.find(s => s.code && s.code === cleanCode) : undefined;
    if (matchByCode) {
      onChange(matchByCode.name.slice(0, nameMaxLength), cleanCode);
    } else {
      onChange(nameValue, nextCode);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="space-y-1.5 relative" ref={rootRef}>
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={nameId}>{nameLabel}</Label>
          {sorted.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <Users className="h-3 w-3 text-primary" />
              {sorted.length} NV
            </span>
          )}
        </div>
        <div className="relative">
          <Input
            id={nameId}
            value={nameValue}
            autoComplete="off"
            onFocus={() => {
              if (!disabled) setOpen(true);
            }}
            onClick={() => {
              if (!disabled) setOpen(true);
            }}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                setOpen(false);
                setSearchFocused(false);
              }
            }}
            onChange={e => handleNameChange(e.target.value)}
            placeholder={namePlaceholder}
            maxLength={nameMaxLength}
            disabled={disabled}
            required={required}
            className="pr-9"
          />
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label="Mở danh sách nhân viên"
            aria-expanded={open}
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              if (disabled) return;
              setOpen(prev => {
                const next = !prev;
                if (next) setSearchFocused(false);
                return next;
              });
            }}
            className="absolute right-1 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} />
          </button>
        </div>

        {open && !disabled && (
          <div
            role="listbox"
            aria-label="Danh sách nhân viên"
            className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
          >
            {filtered.length > 0 ? (
              filtered.map(person => {
                const isSelected = Boolean(
                  matchedPerson &&
                  ((person.code && matchedPerson.code === person.code) ||
                    normText(matchedPerson.name) === normText(person.name)),
                );
                return (
                  <button
                    key={person.code || person.name}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => handlePick(person)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs sm:text-sm transition-colors cursor-pointer',
                      isSelected ? 'bg-primary/12 text-primary font-semibold' : 'hover:bg-secondary/70',
                    )}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                      <span className="truncate">{person.name}</span>
                    </span>
                    {person.code && (
                      <Badge variant="outline" className="font-mono text-[10px] shrink-0">
                        {person.code}
                      </Badge>
                    )}
                  </button>
                );
              })
            ) : sorted.length === 0 ? (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                Chưa có danh sách nhân sự đồng bộ — Admin mở trang Quản lý để đồng bộ, hoặc nhập tay tên &amp; mã NV.
              </div>
            ) : (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                Không có tên khớp — bạn có thể nhập tay tên nhân viên mới.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={codeId}>{codeLabel}</Label>
          {matchedPerson?.code && (
            <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              Tự khớp {matchedPerson.code} ✓
            </span>
          )}
        </div>
        <Input
          id={codeId}
          value={codeValue}
          onChange={e => handleCodeChange(e.target.value)}
          placeholder={codePlaceholder}
          maxLength={24}
          disabled={disabled}
        />
      </div>
    </div>
  );
}
