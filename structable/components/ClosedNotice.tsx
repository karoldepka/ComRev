'use client';

import type { ReactNode } from 'react';
import { signOut, askToSignIn, useSession } from '../services/auth';
import { showProblem } from './problemToast';

type ClosedProps = {
  what: string;
  /** They had it open: it was closed to them meanwhile. */
  wasOpen?: boolean;
};

/** In place of a table or board that can't be opened: it is private, or not there. (The server does not say which.) */
export default function ClosedNotice({ what, wasOpen = false }: ClosedProps) {
  const session = useSession();
  return (
    <Notice title={wasOpen ? `This ${what} is no longer open to you` : `This ${what} is private, or the link is wrong`}>
      {wasOpen && (
        <p className="sign-in-text">
          It was deleted, or it is no longer shared with you. What this device kept of it is removed. Changes of yours that did
          not reach the server are kept in the sync status, top right.
        </p>
      )}
      {session ? (
        <>
          <p className="sign-in-text">
            You are signed in as <strong>{session.user.email ?? 'someone without an email address'}</strong>. Ask whoever sent
            you the link to share the {what} with this address.
          </p>
          <button type="button" className="dialog-btn-secondary" onClick={() => signOut().catch((error: unknown) => showProblem('Sign out failed', error))}>
            Sign in as someone else
          </button>
        </>
      ) : (
        <>
          <p className="sign-in-text">If it was shared with you, sign in to open it.</p>
          <button type="button" className="dialog-btn-primary" onClick={askToSignIn}>Sign in</button>
        </>
      )}
    </Notice>
  );
}

/** In place of a table that was deleted, for those who may bring it back. */
export function DeletedNotice({ name, onRestore }: { name: string; onRestore: () => void }) {
  return (
    <Notice title={`“${name}” was deleted`}>
      <p className="sign-in-text">Its rows are kept. Restored, it opens for everyone who had it before.</p>
      <button type="button" className="dialog-btn-primary" onClick={onRestore}>Restore the table</button>
    </Notice>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="closed-notice" role="status">
      <div className="sign-in-card">
        <h1 className="sign-in-title">{title}</h1>
        {children}
      </div>
    </section>
  );
}
