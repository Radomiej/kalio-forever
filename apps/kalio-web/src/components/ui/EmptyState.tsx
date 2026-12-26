import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  hint?: ReactNode;
  testId?: string;
  className?: string;
}

/** One look for "there is nothing here yet": icon, short title, optional next step. */
export function EmptyState({ icon: Icon, title, hint, testId, className = 'px-3 py-6' }: EmptyStateProps) {
  return (
    <div data-testid={testId} className={`flex flex-col items-center gap-2 text-center ${className}`}>
      <span className="grid size-10 place-items-center rounded-full bg-primary/10 text-primary">
        <Icon size={20} aria-hidden="true" />
      </span>
      <p className="text-sm font-medium text-base-content">{title}</p>
      {hint && <p className="max-w-xs text-xs text-muted">{hint}</p>}
    </div>
  );
}
