import { forwardRef, type ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-primary-strong text-white hover:bg-primary-strong-hover',
  secondary: 'bg-background text-text border border-border hover:bg-hover',
  ghost: 'text-text hover:bg-hover',
  danger: 'bg-danger-strong text-white hover:bg-danger-strong-hover',
};
const HEIGHT: Record<Size, string> = { sm: 'h-7 text-xs', md: 'h-8 text-sm', lg: 'h-9 text-sm' };
const PAD: Record<Size, string> = { sm: 'px-2.5', md: 'px-3', lg: 'px-4' };
const SQUARE: Record<Size, string> = { sm: 'w-7 p-0 pointer-coarse:w-11', md: 'w-8 p-0 pointer-coarse:w-11', lg: 'w-9 p-0 pointer-coarse:w-11' };

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** internal: square icon-only (width = height, no padding) */
  square?: boolean;
}

/** The one button: a disabled button keeps its real colour at 50% opacity (never a pale tint). */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', square = false, className = '', type = 'button', ...rest }, ref,
) {
  return (
    <button ref={ref} type={type} {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors pointer-coarse:h-11 [&>svg]:shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${VARIANT[variant]} ${HEIGHT[size]} ${square ? SQUARE[size] : PAD[size]} ${className}`} />
  );
});

/** Square icon-only button; `aria-label` is required. */
export const IconButton = forwardRef<HTMLButtonElement, ButtonProps & { 'aria-label': string }>(function IconButton(
  { variant = 'ghost', size = 'md', className = '', ...rest }, ref,
) {
  return <Button ref={ref} variant={variant} size={size} square className={className} {...rest} />;
});
