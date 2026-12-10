import { useRef, useState, type ChangeEvent } from 'react';

/**
 * Styled replacement for the native file input (UX-223): the real input stays in the DOM (sr-only,
 * so Playwright setInputFiles and labels keep working), a button opens it, the name is shown next to it.
 */
export function FilePicker({ id, testId, accept, onChange, label, multiple }: {
  id: string; testId: string; accept?: string; onChange: (e: ChangeEvent<HTMLInputElement>) => void; label: string; multiple?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  return (
    <div className="flex items-center gap-2 min-w-0 mb-2 text-xs">
      <input
        ref={ref} id={id} data-testid={testId} type="file" accept={accept} multiple={multiple} tabIndex={-1} className="sr-only" aria-label={label}
        onChange={e => { const f = Array.from(e.target.files ?? []); setName(f.length > 1 ? `${f.length} files: ${f.map((x) => x.name).join(', ')}` : f[0]?.name ?? ''); onChange(e); }}
      />
      <button type="button" data-testid={`${testId}-btn`} onClick={() => ref.current?.click()}
        className="h-8 px-3 rounded border border-border bg-surface text-text hover:bg-hover transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        {multiple ? 'Choose files' : 'Choose file'}
      </button>
      <span className={`truncate ${name ? 'text-text' : 'text-text-muted'}`} title={name || undefined}>{name || (multiple ? 'No files chosen' : 'No file chosen')}</span>
    </div>
  );
}
