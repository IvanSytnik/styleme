/**
 * CATALOG_DOMAINS ↔ `generations_domain_check` drift guard (ADR-010 seam 1).
 *
 * The allowed domains live in two places: the TS list the api writes from,
 * and the Postgres check constraint. If they diverge, inserts for the new
 * domain fail at runtime — and insertGeneration treats insert failures as
 * non-fatal, so the only symptom would be silently missing history rows.
 *
 * Migrations are re-runnable and may redefine the constraint, so the LAST
 * definition (in filename order) wins.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CATALOG_DOMAINS } from '../src/constants/domains';

const MIGRATIONS_DIR = join(__dirname, '../../../supabase/migrations');

function lastDomainCheckValues(): string[] | null {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let values: string[] | null = null;
  const re = /add constraint generations_domain_check\s+check\s*\(\s*domain\s+in\s*\(([^)]*)\)\s*\)/gi;
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    for (const match of sql.matchAll(re)) {
      values = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    }
  }
  return values;
}

describe('CATALOG_DOMAINS', () => {
  it('matches the latest generations_domain_check constraint', () => {
    const dbValues = lastDomainCheckValues();
    expect(dbValues, 'no generations_domain_check found in supabase/migrations').not.toBeNull();
    expect([...(dbValues ?? [])].sort()).toEqual([...CATALOG_DOMAINS].sort());
  });
});
