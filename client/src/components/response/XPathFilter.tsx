import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useEscape } from '../../hooks/useEscape';

function Help({ namespaces, onPick, onClose }: { namespaces: Record<string, string>; onPick: (expr: string) => void; onClose: () => void }) {
  useEscape(onClose);
  const prefix = Object.keys(namespaces)[0];
  const p = prefix ? `${prefix}:` : '';
  const examples = [`//${p}Item`, `//${p}Item[1]/${p}Name`, `count(//${p}Item)`, "//*[local-name()='Name']"];
  return (
    <div role="dialog" aria-label="XPath help" data-testid="xpath-help" className="absolute right-0 top-full z-30 mt-1 w-80 max-w-[85vw] max-h-72 overflow-auto rounded border border-border bg-surface p-2 text-left shadow-lg">
      <div className="font-semibold text-text mb-1">Examples</div>
      {examples.map((e) => (
        <button key={e} type="button" onClick={() => onPick(e)} className="block w-full text-left font-mono rounded px-1 py-1 pointer-coarse:py-2 text-text hover:bg-hover" dir="ltr">{e}</button>
      ))}
      <div className="font-semibold text-text mt-2 mb-1">Namespaces in this response</div>
      {Object.keys(namespaces).length === 0 && <div className="text-text-muted">None</div>}
      {Object.entries(namespaces).map(([name, uri]) => (
        <div key={name} className="flex gap-2 font-mono py-0.5" dir="ltr">
          <span className="text-text shrink-0">{name}</span><span className="text-text-muted break-all">{uri}</span>
        </div>
      ))}
    </div>
  );
}

export function XPathFilter({ value, onChange, namespaces }: { value: string; onChange: (v: string) => void; namespaces: () => Record<string, string> }) {
  const [help, setHelp] = useState<Record<string, string> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!help) return;
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setHelp(null); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [help]);
  return (
    <div ref={root} className="relative flex items-center border border-border rounded px-1.5 py-0.5 w-[340px] max-w-full @max-[560px]:w-full pointer-coarse:min-h-8 max-sm:min-h-8 focus-within:border-primary">
      <Search className="w-3 h-3 shrink-0 text-text-muted mr-1" aria-hidden="true" />
      <input
        type="text"
        placeholder="Filter XML (XPath)..."
        aria-label="Filter XML by XPath"
        autoComplete="off"
        spellCheck={false}
        dir="ltr"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-transparent outline-none flex-1 min-w-0 w-0 text-text font-mono"
      />
      {value && (
        <button type="button" aria-label="Clear filter" onClick={() => onChange('')} className="shrink-0 p-0.5 pointer-coarse:p-2 text-text-muted hover:text-text rounded">
          <X className="w-3 h-3" aria-hidden="true" />
        </button>
      )}
      <button type="button" aria-label="XPath help" aria-expanded={!!help} onClick={() => setHelp(help ? null : namespaces())} className="shrink-0 px-1.5 pointer-coarse:px-3 pointer-coarse:py-1 text-text-muted hover:text-text rounded">?</button>
      {help && <Help namespaces={help} onClose={() => setHelp(null)} onPick={(e) => { onChange(e); setHelp(null); }} />}
    </div>
  );
}
