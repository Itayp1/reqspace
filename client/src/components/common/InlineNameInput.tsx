import { useState, useRef, useEffect } from 'react';
import { Check, X } from 'lucide-react';

// Inline name field for tree rows: Enter saves, Esc cancels, blur saves when
// there is text and cancels when empty. Used for rename and for "new ..." rows.
export const InlineNameInput = ({
  value = '',
  onSave,
  onCancel,
  testId = 'inline-rename-input',
  label = 'Name',
  placeholder,
}: {
  value?: string;
  /** A promise that rejects leaves the row open: Enter or the check button tries again. */
  onSave: (name: string) => unknown;
  onCancel: () => void;
  testId?: string;
  label?: string;
  placeholder?: string;
}) => {
  const [val, setVal] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);
  // Enter unmounts the input, which can also fire blur: save only once.
  const doneRef = useRef(false);
  // After a failure, leaving the field must not try again on its own.
  const failedRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    // R5-FOLDER-PLUS: something else (an open tab's editor, the clicked "+" button) can take focus back right after
    // the row mounts; typing and Ctrl+S then went to that editor. Claim it again once the click has settled.
    const t = setTimeout(() => {
      const el = inputRef.current;
      if (el && document.activeElement !== el && !doneRef.current) { el.focus(); el.select(); }
    }, 60);
    return () => clearTimeout(t);
  }, []);

  const finish = (save: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (!save || !val.trim()) { onCancel(); return; }
    const saving = onSave(val.trim());
    if (saving instanceof Promise) saving.catch(() => { doneRef.current = false; failedRef.current = true; });
  };

  return (
    <div className="flex items-center gap-1 flex-1 min-w-0 w-full" onClick={e => e.stopPropagation()}>
      <input
        ref={inputRef}
        data-testid={testId} dir="auto"
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="flex-1 h-8 bg-background text-text text-sm px-2 rounded border border-primary outline-none focus-visible:ring-1 focus-visible:ring-focus min-w-0"
        value={val}
        onChange={e => { failedRef.current = false; setVal(e.target.value); }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); if (val.trim()) finish(true); }
          if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        }}
        onBlur={(e) => {
          if (e.relatedTarget && (e.relatedTarget as HTMLElement).dataset?.testid === 'prompt-submit') return;
          if (!failedRef.current) finish(true);
        }}
      />
      <button
        type="button"
        data-testid="prompt-submit"
        aria-label="Confirm"
        className="p-1.5 pointer-coarse:p-2.5 rounded text-primary-strong dark:text-primary hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus focus:outline-none shrink-0"
        onMouseDown={e => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          finish(true);
        }}
      >
        <Check size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        data-testid="prompt-cancel"
        aria-label="Cancel"
        title="Cancel (Esc)"
        className="p-1.5 pointer-coarse:p-2.5 rounded text-text-muted hover:text-text hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus focus:outline-none shrink-0"
        onMouseDown={e => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          finish(false);
        }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
};

/** Row shown while a new item is being named. It closes once the item exists; a failure keeps the name and says why. */
export function InlineCreateRow({ icon, label, onCreate, onDone, testId = 'prompt-input' }: {
  icon: React.ReactNode;
  label: string;
  onCreate: (name: string) => unknown;
  onDone: () => void;
  testId?: string;
}) {
  const [error, setError] = useState('');
  return (
    <div className="px-2 py-1.5 rounded bg-border">
      <div className="flex items-center">
        {icon && <span className="mr-2 shrink-0 text-text-muted inline-flex">{icon}</span>}
        <InlineNameInput
          testId={testId}
          label={label}
          placeholder={label}
          onCancel={onDone}
          onSave={async (name) => {
            setError('');
            try {
              await onCreate(name);
            } catch (err: any) {
              console.error(err);
              const why = err?.response?.data?.message || (err?.message === 'Network Error' ? 'You seem to be offline. Try again when you are back online.' : err?.message);
              setError(`Could not create it. ${why || ''}`.trim());
              throw err;
            }
            onDone();
          }}
        />
      </div>
      {error && <p role="alert" data-testid="inline-create-error" className="mt-1 text-xs text-danger select-text">{error}</p>}
    </div>
  );
}
