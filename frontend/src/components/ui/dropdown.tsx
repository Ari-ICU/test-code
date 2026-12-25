'use client';

import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown, Check } from 'lucide-react';

export interface DropdownOption<T = string> {
  value: T;
  label: string;
  description?: string;
  badge?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

interface DropdownProps<T = string> {
  value?: T;
  defaultValue?: T;
  onChange?: (value: T) => void;
  options: DropdownOption<T>[];
  placeholder?: string;
  className?: string;
  triggerClassName?: string;
  popoverClassName?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  name?: string;
  ariaLabel?: string;
  title?: string;
  align?: 'left' | 'right';
}

export function Dropdown<T = string>({
  value,
  defaultValue,
  onChange,
  options,
  placeholder = 'Select…',
  className = '',
  triggerClassName = '',
  popoverClassName = '',
  disabled = false,
  size = 'md',
  name,
  ariaLabel,
  title,
  align = 'left'
}: DropdownProps<T>) {
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState<T | undefined>(defaultValue);
  const currentValue = isControlled ? value : internalValue;
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = options.find((opt) => opt.value === currentValue);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const heightClass = size === 'sm' ? 'h-7 px-2.5 text-[11px] rounded-md' : 'h-9 px-3 text-xs rounded-lg';

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      {name && (
        <input
          type="hidden"
          name={name}
          value={currentValue === undefined || currentValue === null ? '' : String(currentValue)}
        />
      )}
      {/* shadcn/ui-inspired Select Trigger */}
      <button
        type="button"
        role="combobox"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        onClick={() => !disabled && setIsOpen((prev) => !prev)}
        className={`w-full ${heightClass} border bg-[#0e1218] text-zinc-100 flex items-center justify-between gap-2 transition-all shadow-sm focus:outline-none ${
          isOpen
            ? 'border-teal-400/60 ring-2 ring-teal-400/15 bg-[#121822]'
            : 'border-[#2b3444] hover:border-[#3e4b62] hover:bg-[#121720]'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${triggerClassName}`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {selectedOption?.icon && (
            <span className="flex-shrink-0 text-zinc-400">{selectedOption.icon}</span>
          )}
          <span className={`truncate font-medium ${selectedOption ? 'text-zinc-100' : 'text-zinc-400'}`}>
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </div>
        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-400 flex-shrink-0 transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-teal-300' : ''
          }`}
        />
      </button>

      {/* shadcn/ui-inspired Floating Select Content */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            role="listbox"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.12, ease: 'easeOut' }}
            className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} min-w-full top-full mt-1.5 z-50 max-h-64 overflow-y-auto rounded-xl border border-[#2f394a] bg-[#121721]/95 backdrop-blur-md p-1 shadow-2xl shadow-black/60 space-y-0.5 ${popoverClassName}`}
          >
            {options.map((option) => {
              const isSelected = option.value === currentValue;
              return (
                <button
                  key={String(option.value)}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={option.disabled}
                  onClick={() => {
                    if (option.disabled) return;
                    if (!isControlled) setInternalValue(option.value);
                    onChange?.(option.value);
                    setIsOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors text-left ${
                    option.disabled
                      ? 'opacity-40 cursor-not-allowed text-zinc-500'
                      : isSelected
                      ? 'bg-teal-400/15 text-teal-100'
                      : 'text-zinc-200 hover:bg-white/[0.06] hover:text-white cursor-pointer'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      {option.icon && <span className="flex-shrink-0 text-zinc-400">{option.icon}</span>}
                      <span className={`truncate ${isSelected ? 'font-semibold text-teal-100' : 'font-medium text-zinc-200'}`}>
                        {option.label}
                      </span>
                      {option.badge && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-teal-400/15 border border-teal-400/25 text-teal-300 font-semibold font-mono flex-shrink-0">
                          {option.badge}
                        </span>
                      )}
                    </div>
                    {option.description && (
                      <div className="text-[11px] text-zinc-400 line-clamp-2 mt-0.5 leading-snug">
                        {option.description}
                      </div>
                    )}
                  </div>
                  {isSelected && <Check className="w-3.5 h-3.5 text-teal-300 flex-shrink-0" />}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
