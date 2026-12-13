'use client';

import { forwardRef, type ButtonHTMLAttributes } from 'react';

/**
 * The ✕ in a dialog's top-right corner (every dialog has one, besides Escape and its own buttons). Works inside a
 * Radix `<Dialog.Close asChild>` too, which passes its own onClick and ref.
 */
const DialogCloseButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { onClose?: () => void }>(
  function DialogCloseButton({ onClose, onClick, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        className="dialog-close-x"
        aria-label="Close"
        title="Close (Esc)"
        onClick={(event) => { onClick?.(event); onClose?.(); }}
        {...rest}
      >
        ✕
      </button>
    );
  },
);

export default DialogCloseButton;
