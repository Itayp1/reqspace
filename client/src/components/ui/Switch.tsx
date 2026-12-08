import type { InputHTMLAttributes } from 'react';

/** A boolean setting as a switch. Renders a real checkbox input (role=switch) so ids, labels and test ids keep working. */
export function Switch({ className = '', ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <input type="checkbox" role="switch" {...rest} className={`ui-switch ${className}`} />;
}
