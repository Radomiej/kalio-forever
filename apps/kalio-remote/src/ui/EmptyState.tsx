import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export function EmptyState({ icon: Icon, title, heading: Heading = 'h2', children }: { icon: LucideIcon; title: string; heading?: 'h1' | 'h2'; children?: ReactNode }) {
  return <div className="empty"><span className="empty-icon"><Icon size={20} aria-hidden/></span><Heading>{title}</Heading>{children}</div>;
}
