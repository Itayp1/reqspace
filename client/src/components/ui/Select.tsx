import { ChevronDown } from 'lucide-react';
import type { SelectHTMLAttributes } from 'react';

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  /** `bordered`: a field. `inline`: borderless text + chevron, for a value edited in a row. */
  variant?: 'bordered' | 'inline';
}

/** A themed native select (keeps OS keyboard, typeahead and mobile pickers) with one consistent look. */
export function Select({ variant = 'bordered', className = '', children, ...rest }: SelectProps) {
  const look = variant === 'inline'
    ? 'bg-transparent border border-transparent hover:bg-hover pl-1.5 pr-6 h-7 text-sm'
    : 'bg-background border border-border pl-2 pr-7 h-8 text-sm hover:bg-hover';
  return (
    <span className="relative inline-flex items-center min-w-0">
      <select {...rest} className={`appearance-none rounded-md cursor-pointer text-text disabled:opacity-50 pointer-coarse:h-11 ${look} ${className}`}>
        {children}
      </select>
      <ChevronDown aria-hidden="true" className={`pointer-events-none absolute w-3.5 h-3.5 text-text-muted ${variant === 'inline' ? 'right-1.5' : 'right-2'}`} />
    </span>
  );
}
