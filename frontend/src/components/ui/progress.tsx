import * as React from 'react';
import { cn } from '@/lib/utils';

export function Progress({
  value = 0,
  className
}: {
  value?: number;
  className?: string;
}) {
  const safeVal = Math.min(100, Math.max(0, Number(value) || 0));
  return (
    <div
      className={cn(
        'relative h-2 w-full overflow-hidden rounded-full bg-zinc-900 border border-zinc-800',
        className
      )}
    >
      <div
        className="h-full bg-blue-600 transition-all duration-300 ease-out"
        style={{ width: `${safeVal}%` }}
      />
    </div>
  );
}

