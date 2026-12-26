import { roleLabel } from '../../utils/collectionAccess';
import { useState, useEffect, useRef, useId } from 'react';
import api from '../../api/axios';
import { Search } from 'lucide-react';

export interface AutocompleteUser {
  _id: string;
  name: string;
  email: string;
  avatar?: string;
  isSuperAdmin?: boolean;
}

interface Props {
  /** Called with the picked person's email (and the person, unless the typed address was used). */
  onSelect: (email: string, user?: AutocompleteUser) => void;
  value: string;
  onChange: (val: string) => void;
  onBlur?: () => void;
  inputRef?: React.Ref<HTMLInputElement>;
  /** id of the error element shown for this input; marks the input invalid. */
  error?: string;
  ariaLabel?: string;
  placeholder?: string;
  /** Existing members, user id -> role: their rows are shown disabled as "Already a member". */
  memberIds?: Record<string, string>;
  /** Test ids become `<prefix>-user-input|option|loading|invite-email-option`; default is `user-autocomplete-input|result`. */
  testIdPrefix?: string;
  /** Show hint / loading / no-match / error states in the dropdown and offer "Invite <email> by email". */
  states?: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function UserAutocomplete({ onSelect, value, onChange, onBlur, inputRef, error, ariaLabel = 'Email to invite', placeholder = 'name@example.com…', memberIds, testIdPrefix, states }: Props) {
  const [results, setResults] = useState<AutocompleteUser[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [active, setActive] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const listId = `${uid}-list`;
  const optId = (n: number) => `${uid}-opt-${n}`;
  const inputTid = testIdPrefix ? `${testIdPrefix}-user-input` : 'user-autocomplete-input';
  const optionTid = testIdPrefix ? `${testIdPrefix}-user-option` : 'user-autocomplete-result';

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounced search; the cleanup cancels the timer and aborts the in-flight
  // request so a slow earlier response can never overwrite a newer one.
  const q = value.trim();
  useEffect(() => {
    setActive(-1);
    if (value.length < 2) {
      setResults([]);
      setStatus('idle');
      if (!states) setShowDropdown(false); // the hint stays while the box is focused
      return;
    }
    setStatus('loading');
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.get('/users/search?q=' + encodeURIComponent(value), { signal: controller.signal })
        .then(res => {
          setResults(res.data);
          setStatus('done');
          setShowDropdown(true);
        })
        .catch(err => {
          if (controller.signal.aborted) return;
          console.error(err);
          setStatus('error');
          setShowDropdown(true);
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const inviteOption = !!states && status === 'done' && results.length === 0 && EMAIL_RE.test(q);
  // Rows the keyboard can reach: every non-member result, then the invite option.
  const rows = results.map(u => ({ kind: 'user' as const, user: u, disabled: !!memberIds?.[u._id] }));
  const optionCount = rows.length + (inviteOption ? 1 : 0);
  const pick = (n: number) => {
    if (n < rows.length) {
      const r = rows[n];
      if (r.disabled) return;
      onSelect(r.user.email, r.user);
    } else if (inviteOption) onSelect(q);
    setShowDropdown(false);
  };
  const move = (dir: 1 | -1) => {
    for (let k = 1; k <= optionCount; k++) {
      const n = (active + dir * k + optionCount * 2) % optionCount;
      if (n >= rows.length || !rows[n].disabled) return setActive(n);
    }
  };

  const open = showDropdown && (states ? value.length >= 2 : results.length > 0);
  const hintOpen = !!states && showDropdown;
  let message: React.ReactNode = null;
  if (states) {
    if (value.length < 2) message = 'Type at least 2 letters of a name or email.';
    else if (status === 'loading') message = <span data-testid={`${testIdPrefix}-user-loading`}>Searching…</span>;
    else if (status === 'error') message = 'Search failed. Try again.';
    else if (status === 'done' && results.length === 0) message = `No user matches '${q}'.`;
  }

  return (
    <div className="relative w-full" ref={containerRef}>
      <div className="relative">
        <input
          data-testid={inputTid} dir="auto"
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open || hintOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
          autoComplete="off"
          spellCheck={false}
          aria-label={ariaLabel}
          aria-invalid={error ? true : undefined}
          aria-describedby={error}
          onBlur={onBlur}
          value={value}
          onChange={(e) => { onChange(e.target.value); if (states) setShowDropdown(true); }}
          onFocus={() => {
            if (states ? true : results.length > 0) setShowDropdown(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              if (!open) { setShowDropdown(true); return; }
              e.preventDefault();
              if (optionCount) move(e.key === 'ArrowDown' ? 1 : -1);
            } else if (e.key === 'Enter' && open && active >= 0) {
              e.preventDefault();
              pick(active);
            } else if (e.key === 'Escape' && (open || hintOpen)) {
              e.nativeEvent.stopImmediatePropagation(); // closes the list, not the dialog around it
              setShowDropdown(false);
            }
          }}
          placeholder={placeholder}
          className={`w-full pl-8 p-2 border rounded bg-background text-text text-sm focus:border-focus focus-visible:ring-2 focus-visible:ring-focus outline-none ${error ? 'border-delete' : 'border-border'}`}
        />
        <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-text-muted" aria-hidden="true" />
      </div>

      <div id={listId} role="listbox" aria-label="People" hidden={!(open || hintOpen)}
        className="absolute z-50 w-full mt-1 bg-surface border border-border rounded shadow-lg max-h-60 overflow-y-auto">
        {message && <div role="status" aria-live="polite" className="p-2 text-sm text-text-muted">{message}</div>}
        {open && rows.map((r, n) => {
          const u = r.user;
          const role = memberIds?.[u._id];
          return (
            <div
              key={u._id}
              id={optId(n)}
              role="option"
              aria-selected={active === n}
              aria-disabled={r.disabled || undefined}
              data-testid={optionTid}
              data-email={u.email}
              className={`p-2 flex items-center gap-2 ${r.disabled ? 'opacity-60 cursor-not-allowed' : 'hover:bg-background cursor-pointer'} ${active === n ? 'bg-background' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(n); }}
            >
              <div className="w-6 h-6 rounded-full bg-primary-strong text-white flex items-center justify-center text-xs font-bold shrink-0">
                {u.name?.charAt(0).toUpperCase()}
              </div>
              <div className="overflow-hidden flex-1 min-w-0">
                <div className="text-sm font-medium truncate">{u.name}</div>
                <div className="text-xs text-text-muted truncate">{u.email}</div>
              </div>
              {(role || u.isSuperAdmin) && (
                <div className="shrink-0 flex items-center gap-1.5 text-xs text-text-muted">
                  {role && <span>Already a member · {roleLabel(role)}</span>}
                  {u.isSuperAdmin && <span className="px-1.5 py-0.5 rounded bg-info-subtle text-text">Super admin</span>}
                </div>
              )}
            </div>
          );
        })}
        {open && inviteOption && (
          <div
            id={optId(rows.length)}
            role="option"
            aria-selected={active === rows.length}
            data-testid={`${testIdPrefix}-invite-email-option`}
            className={`p-2 text-sm cursor-pointer hover:bg-background ${active === rows.length ? 'bg-background' : ''}`}
            onMouseDown={(e) => { e.preventDefault(); pick(rows.length); }}
          >
            Invite <strong>{q}</strong> by email
          </div>
        )}
      </div>
    </div>
  );
}
