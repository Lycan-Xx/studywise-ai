import type { ReactNode } from 'react';

interface PageHeaderProps {
  title: ReactNode;
  /** One line under the title. */
  description?: ReactNode;
  /** Buttons on the right; they wrap under the title on narrow screens. */
  actions?: ReactNode;
  className?: string;
}

/** The title block every page starts with, so they all look the same. */
export function PageHeader({ title, description, actions, className = '' }: PageHeaderProps) {
  return (
    <header className={`mb-6 flex flex-wrap items-center justify-between gap-3 sm:gap-4 ${className}`}>
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold text-studywise-gray-900 [overflow-wrap:anywhere]">{title}</h1>
        {description && <p className="mt-1 text-sm text-studywise-gray-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
