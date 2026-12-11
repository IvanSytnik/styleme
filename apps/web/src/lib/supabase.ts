/**
 * Browser-side Supabase Auth client.
 *
 * The web app uses Supabase only for (anonymous) auth, so it loads
 * `@supabase/auth-js` alone instead of `@supabase/supabase-js`, which also
 * bundles realtime, postgrest, storage and functions (M2-09, PERF-01).
 *
 * The options reproduce what `createClient` passed to its auth client, so
 * sessions stored by earlier builds keep working. Above all the storage key:
 * a different key would sign every returning visitor in as a new anonymous
 * user, cutting them off from their history and credits.
 *
 * Singleton; persists the session in localStorage so anonymous sign-in
 * survives page reloads. Returns `null` if Supabase env vars are not
 * configured: code that needs the client must check first.
 */

'use client';

import { GoTrueClient } from '@supabase/auth-js';

import { hasSupabase, publicEnv } from './env';

/** The auth URL and storage key exactly as `createClient` derives them. */
function authClientSettings(supabaseUrl: string): { url: string; storageKey: string } {
  const base = new URL(supabaseUrl.endsWith('/') ? supabaseUrl : `${supabaseUrl}/`);
  return {
    url: new URL('auth/v1', base).href,
    storageKey: `sb-${base.hostname.split('.')[0]}-auth-token`,
  };
}

let _client: GoTrueClient | null = null;

export function getAuthClient(): GoTrueClient | null {
  if (!hasSupabase) return null;
  if (_client) return _client;
  const anonKey = publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const { url, storageKey } = authClientSettings(publicEnv.NEXT_PUBLIC_SUPABASE_URL!);
  _client = new GoTrueClient({
    url,
    storageKey,
    headers: { Authorization: `Bearer ${anonKey}`, apikey: anonKey },
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    flowType: 'implicit',
  });
  return _client;
}
