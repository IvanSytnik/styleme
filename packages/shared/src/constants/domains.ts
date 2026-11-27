/**
 * Catalog domains (ADR-010 seam 1).
 *
 * A domain is a family of transformations that share one catalog, one prompt
 * set and one i18n namespace (`catalog.<domain>.*`). Only `hairstyle` exists
 * today. Every generation row records its domain in `generations.domain`, so
 * adding a second domain later is additive: a new value here, a new catalog
 * and prompt map, and the matching value in the DB check constraint
 * (`generations_domain_check`). The check constraint and this list must stay
 * in sync.
 */

export const CATALOG_DOMAINS = ['hairstyle'] as const;

export type CatalogDomain = (typeof CATALOG_DOMAINS)[number];
