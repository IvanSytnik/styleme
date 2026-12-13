/**
 * Security headers for every web response (M1-17, SEC-04), applied from
 * next.config.ts. Pure and dependency-free so next.config can import it.
 *
 * The CSP is an allowlist built from the same public env the bundle uses,
 * so dev, E2E, preview and production each allow exactly their own API,
 * Supabase project and Sentry ingest host.
 *
 * Known gap: script-src keeps 'unsafe-inline'. next-themes injects an
 * inline FOUC-guard script and Next adds inline bootstrap scripts; moving
 * to nonces needs a proxy-generated nonce threaded into both. Everything
 * else (frames, objects, base, forms, connections, images) is locked down.
 *
 * Turning on the 'gpt' ad provider will need Google's ad hosts in
 * script-src, frame-src and connect-src (it is a skeleton today).
 */

export interface SecurityHeaderEnv {
  apiUrl: string;
  supabaseUrl?: string;
  sentryDsn?: string;
  /** next dev: React needs eval for debugging, HMR needs websockets. */
  isDev: boolean;
}

/** Where result images come from when they are not (yet) in our Storage. */
const REPLICATE_DELIVERY = ['https://replicate.delivery', 'https://*.replicate.delivery'];

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** wss://… for a https://… origin (Supabase realtime/auth websockets). */
const toWebSocket = (origin: string): string => origin.replace(/^http/, 'ws');

const present = (values: (string | null | false | undefined)[]): string[] =>
  values.filter((v): v is string => Boolean(v));

export function contentSecurityPolicy(env: SecurityHeaderEnv): string {
  const api = originOf(env.apiUrl);
  const supabase = originOf(env.supabaseUrl);
  const sentry = originOf(env.sentryDsn);

  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': present(["'self'", "'unsafe-inline'", env.isDev && "'unsafe-eval'"]),
    'style-src': ["'self'", "'unsafe-inline'"],
    // blob: upload/capture previews; data: the Replicate mock and tiny icons.
    'img-src': present(["'self'", 'data:', 'blob:', supabase, ...REPLICATE_DELIVERY]),
    // fetch(): the api, Supabase auth + Storage downloads, Replicate
    // fallback downloads, Sentry events. data: is the Replicate mock's result
    // (Download fetches it); a data: fetch sends nothing anywhere.
    'connect-src': present([
      "'self'",
      'data:',
      api,
      supabase,
      supabase && toWebSocket(supabase),
      sentry,
      ...REPLICATE_DELIVERY,
      env.isDev && 'ws:',
    ]),
    'media-src': ["'self'", 'blob:'],
    'font-src': ["'self'", 'data:'],
    'worker-src': ["'self'", 'blob:'],
    'frame-src': ["'none'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };

  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`);
  // Only where the api itself is https: a local `next start` against
  // http://localhost:3001 would otherwise have every api call upgraded.
  if (!env.isDev && env.apiUrl.startsWith('https:')) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

export function securityHeaders(env: SecurityHeaderEnv): { key: string; value: string }[] {
  return [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy(env) },
    // camera=(self): the in-app camera (ADR-018). Everything else off.
    {
      key: 'Permissions-Policy',
      value: 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
    },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  ];
}
