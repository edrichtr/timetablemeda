import * as React from 'react';
import { cn } from '@/lib/utils';
import { Badge, type BadgeProps } from './badge';

export type KpiTone = 'default' | 'primary' | 'success' | 'warning' | 'danger';

export interface KpiCardProps {
  title: React.ReactNode;
  value: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  progress?: number;
  tone?: KpiTone;
  badge?: string;
  onClick?: () => void;
  className?: string;
}

const TONE_STYLES: Record<
  KpiTone,
  {
    topBorder: string;
    iconBox: string;
    bar: string;
    value: string;
    badgeVariant: NonNullable<BadgeProps['variant']>;
  }
> = {
  default: {
    topBorder: 'border-t-border',
    iconBox: 'bg-secondary text-foreground',
    bar: 'bg-foreground/70',
    value: 'text-foreground',
    badgeVariant: 'secondary',
  },
  primary: {
    topBorder: 'border-t-primary/65',
    iconBox: 'bg-primary/12 text-primary',
    bar: 'bg-primary',
    value: 'text-primary',
    badgeVariant: 'default',
  },
  success: {
    topBorder: 'border-t-emerald-500/75',
    iconBox: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    bar: 'bg-emerald-600 dark:bg-emerald-400',
    value: 'text-emerald-700 dark:text-emerald-300',
    badgeVariant: 'success',
  },
  warning: {
    topBorder: 'border-t-amber-500/80',
    iconBox: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    bar: 'bg-amber-500 dark:bg-amber-400',
    value: 'text-amber-800 dark:text-amber-300',
    badgeVariant: 'warning',
  },
  danger: {
    topBorder: 'border-t-destructive/80',
    iconBox: 'bg-destructive/15 text-destructive',
    bar: 'bg-destructive',
    value: 'text-destructive',
    badgeVariant: 'destructive',
  },
};

export function KpiCard({
  title,
  value,
  subtitle,
  icon,
  progress,
  tone = 'default',
  badge,
  onClick,
  className,
}: KpiCardProps) {
  const styles = TONE_STYLES[tone];
  const clampedProgress =
    typeof progress === 'number' && Number.isFinite(progress)
      ? Math.max(0, Math.min(100, progress))
      : null;

  const baseClass = cn(
    'min-w-0 w-full rounded-2xl border border-t-2 bg-card p-3.5 sm:p-4 text-left text-card-foreground shadow-[0_1px_2px_rgba(44,30,20,0.04),0_6px_16px_-10px_rgba(44,30,20,0.09)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.28),0_8px_20px_-10px_rgba(0,0,0,0.45)] transition-all duration-150',
    styles.topBorder,
    onClick && 'cursor-pointer hover:border-primary/45 hover:-translate-y-0.5 hover:shadow-md active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    className,
  );

  const inner = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="text-xs font-medium text-muted-foreground truncate">{title}</div>
          <div className={cn('text-2xl font-bold tracking-tight tabular-nums', styles.value)}>
            {value}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {badge && <Badge variant={styles.badgeVariant}>{badge}</Badge>}
          {icon && (
            <div
              aria-hidden="true"
              className={cn(
                'flex h-9 w-9 items-center justify-center rounded-xl ring-1 ring-inset ring-black/5 dark:ring-white/10 [&_svg]:h-4 [&_svg]:w-4',
                styles.iconBox,
              )}
            >
              {icon}
            </div>
          )}
        </div>
      </div>

      {subtitle && <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">{subtitle}</p>}

      {clampedProgress !== null && (
        <div className="mt-3 space-y-1">
          <div
            role="progressbar"
            aria-valuenow={Math.round(clampedProgress)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 w-full overflow-hidden rounded-full bg-secondary"
          >
            <div
              className={cn('h-full rounded-full transition-all duration-300', styles.bar)}
              style={{ width: `${clampedProgress}%` }}
            />
          </div>
        </div>
      )}
    </>
  );

  if (onClick) {
    return (
      <button type="button" data-slot="kpi-card" onClick={onClick} className={baseClass}>
        {inner}
      </button>
    );
  }

  return (
    <div data-slot="kpi-card" className={baseClass}>
      {inner}
    </div>
  );
}
