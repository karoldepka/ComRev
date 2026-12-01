'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { enabledProviders, sendSignInLink, signInWithGoogle, useSession } from '../services/auth';
import logger from '../utils/logger';

/** Shows the app to signed-in users and a sign-in screen to everyone else. */
export default function AuthGate({ children }: { children: ReactNode }) {
  const session = useSession();
  if (session === undefined) return null; // reading the stored session (instant, also offline)
  if (!session) return <SignInScreen />;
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
      toast.error(`Could not send the sign-in link: ${error instanceof Error ? error.message : String(error)}`);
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
                onClick={() => signInWithGoogle().catch((error: unknown) => toast.error(`Google sign-in failed: ${String(error)}`))}
              >
                Continue with Google
              </button>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
