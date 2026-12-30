import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { AdminUser } from '../../../src/admin/admin.types.ts';

/** What a dialog about one account gets. user null: it is closed. */
export interface ForUser {
  user: AdminUser | null;
  close(): void;
  /** Asks the list of accounts again. */
  reload(): Promise<unknown>;
}

interface DialogProps {
  id: string;
  open: boolean;
  /** The value of the button that closed it, '' for Escape, and what its form held. */
  closed(value: string, form: FormData): void;
  children: ReactNode;
}

/** A modal dialog of a page. It stays in the document while it is closed, as when it was in the HTML of the page. */
export function Dialog({ id, open, closed, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // Before the effects of what is inside: one of them puts the focus in a field.
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    ref.current.returnValue = '';
    ref.current.showModal();
  }, [open]);
  return createPortal(
    <dialog id={id} ref={ref} onClose={(e) => closed(e.currentTarget.returnValue, new FormData(e.currentTarget.querySelector('form') ?? undefined))}>{children}</dialog>,
    document.body,
  );
}
