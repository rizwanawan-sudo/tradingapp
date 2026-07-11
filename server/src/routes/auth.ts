import { Router } from 'express';
import { z } from 'zod';
import { hashPassword, requireAuth, requireRole, signToken, verifyPassword } from '../auth.js';
import { audit } from '../audit.js';
import { prisma } from '../db.js';
import { ApiError, asyncHandler } from '../errors.js';

export const authRouter = Router();

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw new ApiError(401, 'Invalid email or password');
    }
    const authUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role as 'ADMIN' | 'SCORER' | 'PLAYER' | 'VIEWER',
      playerId: user.playerId,
    };
    res.json({ token: signToken(authUser), user: authUser });
  }),
);

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1),
  role: z.enum(['ADMIN', 'SCORER', 'PLAYER', 'VIEWER']),
  playerId: z.string().uuid().nullish(),
});

authRouter.post(
  '/users',
  requireAuth,
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = createUserSchema.parse(req.body);
    const user = await prisma.user.create({
      data: {
        email: input.email.toLowerCase(),
        passwordHash: await hashPassword(input.password),
        name: input.name,
        role: input.role,
        playerId: input.playerId ?? null,
      },
    });
    await audit(req.user!.id, 'USER_CREATED', 'User', user.id, { role: user.role });
    res.status(201).json({ id: user.id, email: user.email, name: user.name, role: user.role });
  }),
);

authRouter.get(
  '/users',
  requireAuth,
  requireRole('ADMIN'),
  asyncHandler(async (_req, res) => {
    const users = await prisma.user.findMany({
      select: { id: true, email: true, name: true, role: true, playerId: true, createdAt: true },
      orderBy: { name: 'asc' },
    });
    res.json(users);
  }),
);
