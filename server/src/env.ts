export const env = {
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-in-production',
  nodeEnv: process.env.NODE_ENV ?? 'development',
};

if (env.nodeEnv === 'production' && env.jwtSecret === 'dev-only-secret-change-in-production') {
  throw new Error('JWT_SECRET must be set in production');
}
