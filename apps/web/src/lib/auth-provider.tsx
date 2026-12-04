/**
 * Auth provider.
 *
 * On mount, ensures the visitor has a Supabase session — anonymous if no
 * other identity is present. Exposes the current user/session via context.
 *
 * When Supabase is not configured (dev fallback), `user` stays null and
 * `accessToken` stays undefined; the API still works in dev mode by
 * deriving a deterministic user id from the request on the server side.
 *
 * M1-14 (UX-13): if no session can be obtained (sign-in error, or
 * getSession/signInAnonymously throwing), `isReady` still turns true and
 * `authFailed` is set, so screens can show a retryable error instead of
 * waiting forever or sending an anonymous request that 401s.
 * `retryAuth()` runs the whole sequence again.
 */

'use client';

import type { Session, User } from '@supabase/supabase-js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { hasSupabase } from './env';
import { getSupabaseClient } from './supabase';

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  accessToken: string | undefined;
  isReady: boolean;
  /** Ready, but without a session: API calls would 401. */
  authFailed: boolean;
  retryAuth: () => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  session: null,
  accessToken: undefined,
  isReady: false,
  authFailed: false,
  retryAuth: () => {},
});

export function AuthProvider({ children }: { children: ReactNode }): React.ReactElement {
  const [session, setSession] = useState<Session | null>(null);
  // Without Supabase (dev fallback) there is no session to wait for.
  const [isReady, setIsReady] = useState(!hasSupabase);
  const [authFailed, setAuthFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) return;

    let cancelled = false;

    void (async () => {
      let next: Session | null = null;
      try {
        const { data } = await supabase.auth.getSession();
        next = data.session;
        if (!next) {
          // No session: sign in anonymously.
          const { data: anonData, error } = await supabase.auth.signInAnonymously();
          if (error) console.error('[auth] anonymous sign-in failed', error);
          next = anonData?.session ?? null;
        }
      } catch (err) {
        console.error('[auth] session setup threw', err);
      }
      if (cancelled) return;
      setSession(next);
      setAuthFailed(next === null);
      setIsReady(true);
    })();

    const { data: sub } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [attempt]);

  const retryAuth = useCallback(() => {
    if (!hasSupabase) return;
    setIsReady(false);
    setAuthFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      session,
      accessToken: session?.access_token,
      isReady,
      authFailed,
      retryAuth,
    }),
    [session, isReady, authFailed, retryAuth],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

/**
 * Lightweight token getter for the API client. Reads from a module-level
 * variable updated by `AuthProvider`. Avoids prop-drilling into the
 * non-React API client.
 */
let currentToken: string | undefined;
export function setAuthToken(token: string | undefined): void {
  currentToken = token;
}
export function getAuthToken(): string | undefined {
  return currentToken;
}

/** Bridge component to keep `currentToken` in sync with the provider. */
export function AuthTokenBridge(): null {
  const { accessToken } = useAuth();
  useEffect(() => {
    setAuthToken(accessToken);
  }, [accessToken]);
  return null;
}

export { hasSupabase };
