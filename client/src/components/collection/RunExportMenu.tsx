import { ChevronDown } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { useEscape } from '../../hooks/useEscape';
import type { ReportKind } from '../../utils/runReport';

const ITEMS: { kind: ReportKind; label: string; hint: string }[] = [
  { kind: 'html', label: 'HTML report', hint: 'A page to read or send to someone (.html)' },
  { kind: 'junit', label: 'JUnit XML', hint: 'For CI tools such as Jenkins or GitHub Actions (.xml)' },
  { kind: 'json', label: 'JSON', hint: 'Raw results (.json)' },
];

const Menu: React.FC<{ onPick: (kind: ReportKind) => void; onClose: () => void }> = ({ onPick, onClose }) => {
  useEscape(onClose);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector('button')?.focus(); }, []);
  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Export results"
      className="absolute bottom-full right-0 mb-1 w-80 max-sm:w-full z-10 rounded-lg border border-border bg-surface shadow-xl py-1"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const items = [...ref.current!.querySelectorAll('button')];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }}
    >
      {ITEMS.map((item) => (
        <button key={item.kind} type="button" role="menuitem" onClick={() => onPick(item.kind)}
          className="block w-full text-left px-3 py-1.5 hover:bg-hover focus-visible:bg-hover focus-visible:outline-none">
          <span className="block text-xs text-text">{item.label}</span>
          <span className="block text-2xs text-text-muted">{item.hint}</span>
        </button>
      ))}
    </div>
  );
};

export const RunExportMenu: React.FC<{ onPick: (kind: ReportKind) => void }> = ({ onPick }) => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  return (
    // On a narrow screen the footer is the positioning parent, so the menu is as wide as the dialog.
    <div ref={root} className="sm:relative">
      <button
        type="button"
        data-testid="collection-runner-export-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="px-4 py-1.5 text-xs rounded border border-border text-text-muted hover:bg-surface"
      >
        Export results <ChevronDown size={12} className="inline" aria-hidden="true" />
      </button>
      {open && <Menu onClose={() => setOpen(false)} onPick={(kind) => { setOpen(false); onPick(kind); }} />}
    </div>
  );
};
