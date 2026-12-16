import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-[0.01em] transition-colors whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground shadow-2xs',
        secondary: 'border-border/60 bg-secondary text-secondary-foreground',
        destructive: 'border-destructive/30 bg-destructive/12 text-destructive dark:bg-destructive/20',
        success: 'border-emerald-600/30 bg-emerald-500/12 text-emerald-800 dark:text-emerald-300',
        warning: 'border-amber-600/35 bg-amber-500/15 text-amber-900 dark:text-amber-200',
        outline: 'text-foreground border-border bg-card/50',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
