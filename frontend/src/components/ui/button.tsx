import * as React from 'react';
import { cn } from '@/lib/utils';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'success';
  size?: 'default' | 'sm' | 'lg' | 'icon';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', ...props }, ref) => {
    const variants: Record<string, string> = {
      default: 'bg-blue-600 text-white hover:bg-blue-500 border border-transparent',
      secondary: 'bg-[#18191f] text-zinc-200 hover:bg-zinc-800 border border-zinc-800',
      outline: 'bg-transparent text-zinc-300 hover:bg-[#18191f] border border-zinc-800',
      ghost: 'bg-transparent text-zinc-400 hover:bg-[#18191f] hover:text-zinc-100 border border-transparent',
      destructive: 'bg-red-950/50 text-red-300 hover:bg-red-900/50 border border-red-800/50',
      success: 'bg-emerald-600 text-white hover:bg-emerald-500 border border-transparent'
    };

    const sizes: Record<string, string> = {
      default: 'h-9 px-3.5 py-2 text-xs font-medium',
      sm: 'h-8 px-2.5 text-xs font-medium',
      lg: 'h-10 px-5 text-sm font-semibold',
      icon: 'h-9 w-9'
    };

    return (
      <button
        ref={ref}
        className={cn(
          'inline-flex items-center justify-center gap-2 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 disabled:pointer-events-none disabled:opacity-50 select-none',
          variants[variant],
          sizes[size],
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

