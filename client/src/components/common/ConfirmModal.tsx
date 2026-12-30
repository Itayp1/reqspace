import { useEscape } from '../../hooks/useEscape';
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { ModalOverlay, CONFIRM_Z } from './ModalOverlay';

interface ConfirmModalProps {
  title: React.ReactNode;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  testId?: string;
  /** Test ids of the confirm and cancel buttons (default confirm-btn / confirm-cancel-btn). */
  confirmTestId?: string;
  cancelTestId?: string;
  /** 'primary' for a confirm that destroys nothing. */
  tone?: 'danger' | 'primary';
  /** false: Enter only presses the focused button (Cancel). Default: true only for 'primary' and saveAction dialogs. */
  enterConfirms?: boolean;
  children?: React.ReactNode;
  /** The confirm button stays off until exactly this text is typed (for the most destructive actions). */
  requireText?: string;
  /** A third choice between Cancel and the confirm button (e.g. a conflict's "Load server version"). */
  extraAction?: { label: string; onClick: () => void };
  /** The safe primary choice (e.g. "Save and close"): Enter runs it, and the confirm button becomes the outlined, destructive one. */
  saveAction?: { label: string; onClick: () => void };
  onConfirm: () => void;
  onCancel: () => void;
  /** Extra classes of the dialog box (a width, a colored top line). */
  className?: string;
  /** The second click of a double click (on the button that opened the dialog) neither confirms nor closes it. */
  noDoubleClick?: boolean;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  title,
  message,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  testId,
  confirmTestId = 'confirm-btn',
  cancelTestId = 'confirm-cancel-btn',
  tone = 'danger',
  enterConfirms: enterConfirmsProp,
  children,
  requireText,
  extraAction,
  saveAction,
  onConfirm,
  onCancel,
  className,
  noDoubleClick,
}) => {
  // A destructive dialog opens with Cancel focused, so Enter must not confirm it from there.
  const enterConfirms = enterConfirmsProp ?? (tone === 'primary' || !!saveAction);
  const hasSave = !!saveAction;
  const saveBtnRef = useRef<HTMLButtonElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  // A fast double click / double Enter must run the action once, not twice,
  // before the parent has had a chance to unmount the modal.
  const settledRef = useRef(false);
  const [typed, setTyped] = useState('');
  const locked = requireText !== undefined && typed.trim() !== requireText.trim();
  const confirmOnce = () => {
    if (settledRef.current || locked) return;
    settledRef.current = true;
    onConfirm();
  };
  const saveOnce = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    saveAction!.onClick();
  };
  const enterRef = useRef(confirmOnce);
  enterRef.current = saveAction ? saveOnce : confirmOnce;

  // Focus the safe button on open (save, else cancel); global Enter (when enabled) confirms, or saves when saving is offered
  useEffect(() => {
    (saveBtnRef.current ?? cancelBtnRef.current)?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && enterConfirms) {
        if (hasSave && e.target instanceof HTMLButtonElement && e.target !== saveBtnRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        enterRef.current();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [enterConfirms, hasSave]);
  useEscape(onCancel); // on top of the dialog that opened it

  return (
    <ModalOverlay
      z={CONFIRM_Z}
      onClick={(e) => { if (!(noDoubleClick && e.detail > 1)) onCancel(); }}
      role="presentation"
      aria-hidden="false"
    >
      <div
        role="alertdialog"
        data-testid={testId}
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        aria-describedby={message ? 'confirm-modal-description' : undefined}
        className={`bg-background border border-border rounded-lg shadow-xl w-full p-6 ${className ?? (children ? 'max-w-2xl' : saveAction ? 'max-w-md' : 'max-w-sm')}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-4">
          {tone === 'primary' ? (
            <div className="bg-primary/10 p-2 rounded-lg" aria-hidden="true"><Info size={20} className="text-primary-strong dark:text-primary" /></div>
          ) : (
            <div className="bg-danger-subtle p-2 rounded-lg" aria-hidden="true">
              <AlertTriangle size={20} className="text-danger" />
            </div>
          )}
          <h2 id="confirm-modal-title" className="min-w-0 text-base font-semibold text-text [overflow-wrap:anywhere]">{title}</h2>
        </div>
        {message ? <p id="confirm-modal-description" className="text-sm text-text-muted mb-6 leading-relaxed">{message}</p> : null}
        {children}
        {requireText !== undefined && (
          <label className="block text-sm text-text mb-6 [overflow-wrap:anywhere]">
            Type <strong>{requireText}</strong> to confirm
            <input
              data-testid="confirm-type-input"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="mt-1.5 w-full p-2 text-sm border border-border rounded bg-surface outline-none focus-visible:ring-2 focus-visible:ring-focus"
            />
          </label>
        )}
        <div className="flex gap-3 justify-end max-md:flex-col-reverse">
          {saveAction && (
            <button
              data-testid={confirmTestId}
              onClick={confirmOnce}
              className="md:mr-auto px-4 py-2 text-sm rounded-lg text-danger border border-danger hover:bg-danger-subtle font-medium transition-colors max-md:min-h-11"
            >
              {confirmLabel}
            </button>
          )}
          <button
            ref={cancelBtnRef}
            data-testid={cancelTestId}
            onClick={onCancel}
            className="px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border transition-colors max-md:min-h-11"
          >
            {cancelLabel}
          </button>
          {extraAction && (
            <button
              data-testid="confirm-extra-btn"
              onClick={extraAction.onClick}
              className="px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border transition-colors max-md:min-h-11"
            >
              {extraAction.label}
            </button>
          )}
          {saveAction ? (
            <button
              ref={saveBtnRef}
              data-testid="confirm-save-btn"
              onClick={saveOnce}
              className="px-4 py-2 text-sm rounded-lg bg-primary-strong hover:bg-primary-strong-hover text-white font-medium transition-colors max-md:min-h-11"
            >
              {saveAction.label}
            </button>
          ) : (
            <button
              data-testid={confirmTestId}
              onClick={(e) => { if (!(noDoubleClick && e.detail > 1)) confirmOnce(); }}
              disabled={locked}
              className={`disabled:opacity-60 disabled:cursor-not-allowed px-4 py-2 text-sm rounded-lg ${tone === 'danger' ? 'bg-danger-strong hover:bg-danger-strong-hover' : 'bg-primary-strong hover:bg-primary-strong-hover'} text-white font-medium transition-colors max-md:min-h-11`}
            >
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </ModalOverlay>
  );
};

export default ConfirmModal;
