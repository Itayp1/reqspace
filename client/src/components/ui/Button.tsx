import { forwardRef, type ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-primary-strong text-white hover:bg-primary-strong-hover',
  secondary: 'bg-background text-text border border-border hover:bg-hover',
  ghost: 'text-text hover:bg-hover',
  danger: 'bg-danger text-white hover:opacity-90',
};
const SIZE: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-xs',
  md: 'h-8 px-3 text-sm',
  lg: 'h-9 px-4 text-sm',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

/** The one button: a disabled button keeps its real colour at 50% opacity (never a pale tint). */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', className = '', type = 'button', ...rest }, ref,
) {
  return (
    <button ref={ref} type={type} {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors pointer-coarse:h-11 disabled:opacity-50 disabled:cursor-not-allowed ${VARIANT[variant]} ${SIZE[size]} ${className}`} />
  );
});

/** Square icon-only button; `aria-label` is required. */
export const IconButton = forwardRef<HTMLButtonElement, ButtonProps & { 'aria-label': string }>(function IconButton(
  { variant = 'ghost', size = 'md', className = '', ...rest }, ref,
) {
  const sq = size === 'sm' ? 'w-7 px-0' : size === 'lg' ? 'w-9 px-0' : 'w-8 px-0';
  return <Button ref={ref} variant={variant} size={size} className={`${sq} pointer-coarse:w-11 ${className}`} {...rest} />;
});
