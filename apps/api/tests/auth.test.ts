/**
 * requireAuth against a real (loopback) JWKS endpoint (M1-04, SEC-09):
 * aud/iss are enforced, and an unreachable key set is a 503, not a 401.
 *
 * env.ts is mocked so no .env loads; the auth module is re-imported per test
 * so its JWKS cache never carries keys from one case into the next.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { NextFunction, Request, Response } from 'express';
import { SignJWT, errors as joseErrors, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES } from '@styleme/shared';

const stubs = vi.hoisted(() => ({
  env: {
    SUPABASE_URL: undefined as string | undefined,
    SUPABASE_JWT_SECRET: undefined as string | undefined,
  },
}));

vi.mock('../src/env', () => ({ env: stubs.env, hasSupabase: true, isProd: false }));
vi.mock('../src/logger', async () => {
  const { default: pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});

type JwksMode = 'ok' | 'error' | 'garbage';

const HS_SECRET = 'stub-hs256-secret-at-least-32-bytes-long';

let privateKey: CryptoKey;
let publicJwk: JWK;
let jwksMode: JwksMode;
let server: Server | undefined;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256');
  privateKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
});

const startJwks = (): Promise<string> =>
  new Promise((resolve) => {
    server = createServer((_req, res) => {
      if (jwksMode === 'error') {
        res.writeHead(500).end();
      } else if (jwksMode === 'garbage') {
        res.writeHead(200, { 'content-type': 'text/html' }).end('<html>maintenance</html>');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [publicJwk] }));
      }
    }).listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`);
    });
  });

beforeEach(async () => {
  vi.resetModules();
  jwksMode = 'ok';
  stubs.env.SUPABASE_JWT_SECRET = undefined;
  stubs.env.SUPABASE_URL = await startJwks();
});

afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server!.close(resolve));
  server = undefined;
});

const issuer = (): string => `${stubs.env.SUPABASE_URL}/auth/v1`;

interface Claims {
  aud?: string;
  iss?: string;
}

const es256Token = ({ aud = 'authenticated', iss = issuer() }: Claims = {}): Promise<string> =>
  new SignJWT({ is_anonymous: true, role: 'authenticated' })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject('user-1')
    .setAudience(aud)
    .setIssuer(iss)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);

const hs256Token = ({ aud = 'authenticated', iss = issuer() }: Claims = {}): Promise<string> =>
  new SignJWT({ is_anonymous: true })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-hs')
    .setAudience(aud)
    .setIssuer(iss)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(HS_SECRET));

type Outcome =
  | { kind: 'next'; err?: unknown; user?: Request['user'] }
  | { kind: 'response'; status: number; body: { error: { code: string } } };

/** Run requireAuth once and resolve with whatever it did. */
async function runRequireAuth(token: string): Promise<Outcome> {
  const { requireAuth } = await import('../src/middleware/auth');
  return new Promise<Outcome>((resolve) => {
    const req = {
      header: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined),
    } as unknown as Request;
    let status = 200;
    const res = {
      status: (s: number) => {
        status = s;
        return res;
      },
      json: (body: { error: { code: string } }) => resolve({ kind: 'response', status, body }),
    } as unknown as Response;
    const next: NextFunction = (err?: unknown) => resolve({ kind: 'next', err, user: req.user });
    requireAuth(req, res, next);
  });
}

describe('requireAuth claims', () => {
  it('accepts a JWKS-signed token with the Supabase audience and issuer', async () => {
    const outcome = await runRequireAuth(await es256Token());

    expect(outcome).toEqual({
      kind: 'next',
      err: undefined,
      user: { id: 'user-1', isAnonymous: true, email: undefined },
    });
  });

  it.each([
    ['audience', { aud: 'anon' }],
    ['issuer', { iss: 'https://evil.example/auth/v1' }],
  ])('rejects a token with the wrong %s as 401', async (_label, claims) => {
    const outcome = await runRequireAuth(await es256Token(claims));

    expect(outcome).toMatchObject({ kind: 'response', status: 401, body: { error: { code: ERROR_CODES.UNAUTHORIZED } } });
  });

  it('applies the same claim checks on the HS256 fallback', async () => {
    stubs.env.SUPABASE_JWT_SECRET = HS_SECRET;

    expect(await runRequireAuth(await hs256Token())).toMatchObject({ kind: 'next', user: { id: 'user-hs' } });
    expect(await runRequireAuth(await hs256Token({ aud: 'anon' }))).toMatchObject({ kind: 'response', status: 401 });
  });

  it('rejects a forged token as 401 while the key set is healthy', async () => {
    const forged = (await es256Token()).replace(/\.[^.]+$/, '.AAAA');

    expect(await runRequireAuth(forged)).toMatchObject({ kind: 'response', status: 401 });
  });
});

describe('requireAuth when the key set is unavailable', () => {
  const expect503 = (outcome: Outcome): void => {
    expect(outcome.kind).toBe('next');
    const { err } = outcome as { err: { status: number; code: string } };
    expect(err).toMatchObject({ status: 503, code: ERROR_CODES.SERVICE_UNAVAILABLE });
  };

  it('answers 503 when the JWKS endpoint returns 500', async () => {
    jwksMode = 'error';

    expect503(await runRequireAuth(await es256Token()));
  });

  it('answers 503 when the JWKS endpoint returns something that is not JSON', async () => {
    jwksMode = 'garbage';

    expect503(await runRequireAuth(await es256Token()));
  });

  it('answers 503 when the JWKS endpoint is unreachable', async () => {
    const token = await es256Token();
    server!.closeAllConnections();
    await new Promise((resolve) => server!.close(resolve));
    server = undefined;

    expect503(await runRequireAuth(token));
  });

  it('still accepts a token the HS256 secret verifies', async () => {
    jwksMode = 'error';
    stubs.env.SUPABASE_JWT_SECRET = HS_SECRET;

    expect(await runRequireAuth(await hs256Token())).toMatchObject({ kind: 'next', user: { id: 'user-hs' } });
  });
});

describe('isKeySourceFailure', () => {
  it('treats fetch failures as key-source failures and token faults as not', async () => {
    const { isKeySourceFailure } = await import('../src/middleware/auth');

    expect(isKeySourceFailure(new joseErrors.JWKSTimeout())).toBe(true);
    expect(isKeySourceFailure(new joseErrors.JWKSInvalid())).toBe(true);
    expect(isKeySourceFailure(new joseErrors.JOSEError('Expected 200 OK'))).toBe(true);
    expect(isKeySourceFailure(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))).toBe(true);

    expect(isKeySourceFailure(new joseErrors.JWSSignatureVerificationFailed())).toBe(false);
    expect(isKeySourceFailure(new joseErrors.JWKSNoMatchingKey())).toBe(false);
    expect(isKeySourceFailure(new joseErrors.JWTExpired('expired', {}))).toBe(false);
    expect(isKeySourceFailure(new joseErrors.JWTClaimValidationFailed('aud', {}))).toBe(false);
  });
});
