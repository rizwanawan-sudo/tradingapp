import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '@cricket/shared';
import { env } from './env.js';
import { ApiError } from './errors.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  playerId: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signToken(user: AuthUser): string {
  return jwt.sign(user as unknown as object, env.jwtSecret, { expiresIn: '30d' });
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    next(new ApiError(401, 'Authentication required'));
    return;
  }
  try {
    const payload = jwt.verify(header.slice(7), env.jwtSecret) as AuthUser & jwt.JwtPayload;
    req.user = {
      id: payload.id,
      email: payload.email,
      name: payload.name,
      role: payload.role,
      playerId: payload.playerId ?? null,
    };
    next();
  } catch {
    next(new ApiError(401, 'Invalid or expired token'));
  }
}

/** Role gate. ADMIN passes every gate. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      next(new ApiError(401, 'Authentication required'));
      return;
    }
    if (user.role === 'ADMIN' || roles.includes(user.role)) {
      next();
      return;
    }
    next(new ApiError(403, `Requires role: ${roles.join(' or ')}`));
  };
}
