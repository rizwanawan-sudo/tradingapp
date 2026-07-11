import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}

export function notFound(what = 'Resource'): ApiError {
  return new ApiError(404, `${what} not found`);
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.message, detail: err.detail ?? null });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: 'Validation failed', detail: err.flatten() });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}

/** Wrap an async route handler so rejections reach the error middleware. */
export function asyncHandler<
  T extends (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
>(fn: T) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}
