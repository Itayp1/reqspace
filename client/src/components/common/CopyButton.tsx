import { useState } from 'react';
import { copyText } from '../../utils/clipboard';

/** A text button that copies, and reads "Copied" for two seconds when it really did. */
export function CopyButton({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
    <button
      type="button"
      className={className}
      onMouseDown={(e) => e.preventDefault()}
      onClick={async (e) => {
        e.preventDefault();
        if (!(await copyText(text))) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? 'Copied' : label}
    </button>
    {/* Outside the button: a status region inside it leaves the button without a name. */}
    <span role="status" className="sr-only">{copied ? 'Copied' : ''}</span>
    </>
  );
}
