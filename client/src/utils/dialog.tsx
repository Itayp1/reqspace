import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ConfirmModal from '../components/common/ConfirmModal';

function mountDialog(render: (close: () => void) => React.ReactNode) {
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root: Root = createRoot(div);

  return new Promise<void>((resolve) => {
    const close = () => {
      root.unmount();
      if (div.parentNode) {
        div.parentNode.removeChild(div);
      }
      resolve();
    };

    root.render(render(close));
  });
}

export async function customConfirm(title: string, message: React.ReactNode, confirmLabel: string = 'Confirm'): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let result = false;
    mountDialog((close) => (
      <ConfirmModal
        title={title}
        message={message}
        confirmLabel={confirmLabel}
        onConfirm={() => {
          result = true;
          close();
        }}
        onCancel={() => {
          result = false;
          close();
        }}
      />
    )).then(() => {
      resolve(result);
    });
  });
}

/** A save conflict: Overwrite the server version, Load it (dropping local edits; the caller confirms that), or Cancel. */
export async function conflictChoice(message: string, details?: React.ReactNode): Promise<'overwrite' | 'load' | 'cancel'> {
  let result: 'overwrite' | 'load' | 'cancel' = 'cancel';
  await mountDialog((close) => (
    <ConfirmModal
      title="Conflict Detected"
      message={message}
      confirmLabel="Overwrite"
      extraAction={{ label: 'Load server version', onClick: () => { result = 'load'; close(); } }}
      onConfirm={() => { result = 'overwrite'; close(); }}
      onCancel={() => { result = 'cancel'; close(); }}
    >
      {details}
    </ConfirmModal>
  ));
  return result;
}

/** Asked before a server version replaces unsaved edits. */
export const confirmDiscardEdits = (where: 'tab' | 'dialog' = 'tab') => customConfirm('Load server version',
  `Your unsaved edits in this ${where} will be discarded and replaced by the version on the server.`, 'Discard my edits');

/** Asked when a tab with unsaved changes is closed. `canSave` offers "Save and close". */
export async function unsavedChoice(name: string, canSave: boolean): Promise<'save' | 'discard' | 'cancel'> {
  let result: 'save' | 'discard' | 'cancel' = 'cancel';
  await mountDialog((close) => (
    <ConfirmModal
      title="Unsaved Changes"
      message={<>"<bdi className="font-semibold text-text">{name}</bdi>" has changes that are not saved.</>}
      confirmLabel="Close without saving"
      saveAction={canSave ? { label: 'Save and close', onClick: () => { result = 'save'; close(); } } : undefined}
      onConfirm={() => { result = 'discard'; close(); }}
      onCancel={close}
    />
  ));
  return result;
}
