/**
 * validate() middleware: the 400 envelope is a client contract
 * (ApiClientError.details on web), so its shape must survive Zod upgrades.
 */
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { ERROR_CODES, LIMITS, transformCustomSchema } from '@styleme/shared';

import { validate } from '../src/middleware/validate';

function run(body: unknown) {
  const req = { body } as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn() as NextFunction;
  validate(transformCustomSchema)(req, res as unknown as Response, next);
  return { req, res, next };
}

describe('validate middleware', () => {
  it('replaces the source with the parsed value and calls next', () => {
    const { req, res, next } = run({ hairstyle: '  short curly bob  ' });
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
    expect(req.body).toEqual({ hairstyle: 'short curly bob' });
  });

  it('answers 400 with per-field messages in details.fields', () => {
    const { res, next } = run({ hairstyle: 'ab' });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'Request validation failed',
        details: {
          fields: {
            hairstyle: [
              `Hairstyle description must be at least ${LIMITS.MIN_CUSTOM_PROMPT_LENGTH} characters`,
            ],
          },
        },
      },
    });
  });

  it('reports a missing field under its own key', () => {
    const { res } = run({});
    const fields = res.json.mock.calls[0]?.[0].error.details.fields;
    expect(Object.keys(fields)).toEqual(['hairstyle']);
    expect(fields.hairstyle).toHaveLength(1);
  });
});
