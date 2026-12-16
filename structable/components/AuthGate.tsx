'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { enabledProviders, sendSignInLink, setSignInSkipped, signInWithGoogle, useSession, useSignInSkipped } from '../services/auth';
import logger from '../utils/logger';
import { showProblem } from './problemToast';

/** Shows the app to signed-in users and a sign-in screen to everyone else. */
export default function AuthGate({ children }: { children: ReactNode }) {
  const session = useSession();
  const skipped = useSignInSkipped();
  if (session === undefined) return null; // reading the stored session (instant, also offline)
  if (!session && !skipped) return <SignInScreen />;
  return <>{children}</>;
}

function SignInScreen() {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [providers, setProviders] = useState<string[]>([]);

  useEffect(() => {
    enabledProviders()
      .then(setProviders)
      .catch((error: unknown) => logger.warn({ error: String(error) }, 'sign-in: could not read enabled providers'));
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
        {sentTo ? (
          <>
            <p className="sign-in-text">
              We sent a sign-in link to <strong>{sentTo}</strong>. Open it on this device to continue.
            </p>
            <button type="button" className="dialog-btn-secondary" onClick={() => setSentTo(null)}>Use a different email</button>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="sign-in-form">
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
            {providers.includes('google') && (
              <button
                type="button"
                className="dialog-btn-secondary"
                onClick={() => signInWithGoogle().catch((error: unknown) => showProblem('Google sign-in failed', error))}
              >
                Continue with Google
              </button>
            )}
          </form>
        )}
        <button type="button" className="sign-in-skip" onClick={() => setSignInSkipped(true)}>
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
