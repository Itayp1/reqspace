import { useEffect } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { useScrollFade } from '../common/useScrollFade';

export interface TabItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  /** Small trailing text (count, dot) */
  badge?: ReactNode;
  testId?: string;
  /** DOM id of the tab button (for aria-labelledby on the panel) */
  domId?: string;
  /** DOM id of the panel this tab controls */
  controls?: string;
  hidden?: boolean;
  disabled?: boolean;
}

interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel: string;
  className?: string;
  /** Extra classes on every trigger */
  triggerClassName?: string;
}

/** The one tab strip: single row, scrolls horizontally with an edge fade, 2px primary indicator. */
export function Tabs({ items, value, onChange, ariaLabel, className = '', triggerClassName = '' }: TabsProps) {
  const fade = useScrollFade();
  const visible = items.filter(i => !i.hidden);
  // keep the selected tab visible when the strip scrolls (narrow screens)
  useEffect(() => {
    (fade.ref.current?.querySelector('[aria-selected="true"]') as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [value]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    const idx = visible.findIndex(i => i.id === value);
    const next = visible[(idx + dir + visible.length) % visible.length];
    if (!next) return;
    e.preventDefault();
    const strip = e.currentTarget;
    onChange(next.id);
    requestAnimationFrame(() => (strip.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus());
  };
  return (
    <div role="tablist" aria-label={ariaLabel} onKeyDown={onKey} {...fade}
      className={`flex overflow-x-auto scrollbar-hide border-b border-border ${className}`}>
      {visible.map(t => {
        const on = t.id === value;
        return (
          <button key={t.id} type="button" role="tab" id={t.domId} aria-controls={t.controls} aria-selected={on}
            tabIndex={on ? 0 : -1} disabled={t.disabled} data-testid={t.testId} onClick={() => onChange(t.id)}
            className={`shrink-0 whitespace-nowrap h-9 px-3 text-sm font-medium inline-flex items-center gap-1.5 border-b-2 -mb-px transition-colors pointer-coarse:h-11 focus-visible:outline-offset-[-2px]! ${
              on ? 'border-primary text-text' : 'border-transparent text-text-muted hover:text-text'
            } ${triggerClassName}`}>
            {t.icon}
            <span>{t.label}</span>
            {t.badge != null && <span className="text-xs font-mono text-text-muted">{t.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
