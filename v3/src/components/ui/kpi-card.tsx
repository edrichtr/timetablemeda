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
  className?: string;
}

const TONE_STYLES: Record<
  KpiTone,
  {
    iconBox: string;
    bar: string;
    value: string;
    badgeVariant: NonNullable<BadgeProps['variant']>;
  }
> = {
  default: {
    iconBox: 'bg-secondary text-foreground',
    bar: 'bg-foreground/70',
    value: 'text-foreground',
    badgeVariant: 'secondary',
  },
  primary: {
    iconBox: 'bg-primary/12 text-primary',
    bar: 'bg-primary',
    value: 'text-primary',
    badgeVariant: 'default',
  },
  success: {
    iconBox: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    bar: 'bg-emerald-600 dark:bg-emerald-400',
    value: 'text-emerald-700 dark:text-emerald-300',
    badgeVariant: 'success',
  },
  warning: {
    iconBox: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    bar: 'bg-amber-500 dark:bg-amber-400',
    value: 'text-amber-800 dark:text-amber-300',
    badgeVariant: 'warning',
  },
  danger: {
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
  className,
}: KpiCardProps) {
  const styles = TONE_STYLES[tone];
  const clampedProgress =
    typeof progress === 'number' && Number.isFinite(progress)
      ? Math.max(0, Math.min(100, progress))
      : null;

  return (
    <div
      data-slot="kpi-card"
      className={cn(
        'min-w-0 rounded-2xl border bg-card p-3 sm:p-4 text-card-foreground shadow-sm transition-colors',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="text-xs font-medium text-muted-foreground">{title}</div>
          <div className={cn('text-2xl font-bold tracking-tight tabular-nums', styles.value)}>
            {value}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {badge && <Badge variant={styles.badgeVariant}>{badge}</Badge>}
          {icon && (
            <div
              className={cn(
                'flex h-9 w-9 items-center justify-center rounded-xl [&_svg]:h-4 [&_svg]:w-4',
                styles.iconBox,
              )}
            >
              {icon}
            </div>
          )}
        </div>
      </div>

      {subtitle && <p className="mt-1.5 text-xs text-muted-foreground">{subtitle}</p>}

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
    </div>
  );
}
