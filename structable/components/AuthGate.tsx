'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { useOpenByLink } from '../hooks/useOpenByLink';
import { continueSignedOut, enabledProviders, sendSignInLink, signInAsked$, signInFailure, signInWithGoogle, useSession, useSignInSkipped } from '../services/auth';
import { keepSetupCode } from '../services/ownership';
import { returnAfterFailure } from '../services/signInReturn';
import logger from '../utils/logger';
import GoogleLogo from './GoogleLogo';
import { showProblem } from './problemToast';
import { LoadingLabel } from './Spinner';

/**
 * Shows the app to signed-in users, to those who chose to go on signed out, and to anyone who opens what is open to
 * everyone with its link. Others get the sign-in screen.
 */
export default function AuthGate({ children }: { children: ReactNode }) {
  const session = useSession();
  const skipped = useSignInSkipped();
  const isAsked = useBehaviorSubject(signInAsked$, false);
  const needsLink = session === null && !skipped;
  const isOpen = useOpenByLink(needsLink);
  useEffect(keepSetupCode, []); // before anyone can sign in
  useEffect(tellSignInFailure, []);
  if (session === undefined) return null; // reading the stored session (instant, also offline)
  if (!session && isAsked) return <SignInScreen />;
  if (needsLink && isOpen === undefined) return <main className="table-loading-state"><LoadingLabel /></main>;
  if (needsLink && isOpen !== 'open') return <SignInScreen isLinkClosed={isOpen === 'closed'} />;
  // Someone else, or nobody any more: everything is read again, as them.
  return <Fragment key={session?.user.id ?? 'visitor'}>{children}</Fragment>;
}

/** Says why the sign-in failed that this page was opened by (once the page can show messages). */
function tellSignInFailure(): (() => void) | undefined {
  if (!signInFailure) return undefined;
  returnAfterFailure();
  const timer = setTimeout(() => showProblem('Could not sign in', new Error(signInFailure ?? ''), { id: 'sign-in-failed' }));
  return () => clearTimeout(timer);
}

/** `isLinkClosed`: they came by a link to something that is not open to everyone. */
function SignInScreen({ isLinkClosed = false }: { isLinkClosed?: boolean }) {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** null: not told yet (Google's button keeps its room, so nothing moves under the pointer when it is offered). */
  const [providers, setProviders] = useState<string[] | null>(null);

  useEffect(() => {
    enabledProviders()
      .then(setProviders)
      .catch((error: unknown) => {
        logger.warn({ error: String(error) }, 'sign-in: could not read enabled providers');
        setProviders([]);
      });
  }, []);

  const send = async () => {
    const address = email.trim();
    if (!address) return;
    setSending(true);
    try {
      await sendSignInLink(address);
      setSentTo(address);
    } catch (error) {
      toast.error(signInLinkError(error), { duration: 10_000 });
    } finally {
      setSending(false);
    }
  };

  return (
    <main className="sign-in-screen">
      <div className="sign-in-card">
        <h1 className="sign-in-title">Sign in to Structable</h1>
        {isLinkClosed && !sentTo && (
          <p className="sign-in-text">What this link opens is private, or the link is wrong. If it was shared with you, sign in to open it.</p>
        )}
        {sentTo ? (
          <>
            <p className="sign-in-text">
              We sent a sign-in link to <strong>{sentTo}</strong>. Open it on this device to continue.
            </p>
            <button type="button" className="dialog-btn-secondary" onClick={() => setSentTo(null)}>Use a different email</button>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="sign-in-form">
            {(providers === null || providers.includes('google')) && (
              <div className={`sign-in-google${providers === null ? ' invisible' : ''}`}>
                <button
                  type="button"
                  className="sign-in-google-button"
                  onClick={() => signInWithGoogle().catch((error: unknown) => showProblem('Google sign-in failed', error))}
                >
                  <GoogleLogo />
                  Continue with Google
                </button>
                <span className="sign-in-or">or</span>
              </div>
            )}
            <label className="dialog-field">
              <span className="dialog-label">Email</span>
              <input
                type="email"
                autoComplete="email"
                autoFocus
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </label>
            <button type="submit" className="dialog-btn-primary" disabled={sending || !email.trim()}>
              {sending ? 'Sending…' : 'Email me a sign-in link'}
            </button>
          </form>
        )}
        <button type="button" className="sign-in-skip" onClick={continueSignedOut}>
          Continue without signing in
        </button>
      </div>
    </main>
  );
}

/** Why a sign-in link was not sent, in words the user can act on. */
function signInLinkError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/rate limit/i.test(message)) {
    return 'Too many sign-in emails were sent in the last hour. Try again later, or sign in with Google if it is available.';
  }
  if (/sending (confirmation|magic link)? ?email|error sending/i.test(message)) {
    return 'The sign-in email could not be sent (the project’s email settings refused it). Try again later, or sign in with Google if it is available.';
  }
  return `Could not send the sign-in link: ${message}`;
}
