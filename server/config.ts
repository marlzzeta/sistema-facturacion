import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ORIGIN: z.string().min(1).optional(),
  VERCEL_URL: z.string().min(1).optional(),
  DATABASE_URL: z.string().min(1),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  INIT_COMPANY_SLUG: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/).optional(),
  INIT_COMPANY_NAME: z.string().min(1).max(200).optional(),
  INIT_ADMIN_USERNAME: z.string().min(1).max(100).optional(),
  INIT_ADMIN_PASSWORD: z.string().min(8).optional(),
  CRON_SECRET: z.string().min(1).optional(),
});

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      'Configuración inválida: ' + parsed.error.issues.map(i => i.path.join('.')).join(', '),
    );
  }
  const config = parsed.data;
  const appOrigin =
    config.APP_ORIGIN ?? (config.VERCEL_URL ? 'https://' + config.VERCEL_URL : undefined);
  if (!appOrigin) throw new Error('APP_ORIGIN es obligatorio fuera de Vercel.');
  const origins = appOrigin
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  const database = new URL(config.DATABASE_URL);
  for (const allowedOrigin of origins) {
    const parsedOrigin = new URL(allowedOrigin);
    if (
      parsedOrigin.origin !== allowedOrigin ||
      parsedOrigin.username ||
      parsedOrigin.password
    ) {
      throw new Error('APP_ORIGIN debe contener orígenes exactos.');
    }
  }
  if (!['postgres:', 'postgresql:'].includes(database.protocol)) {
    throw new Error('DATABASE_URL debe apuntar a PostgreSQL.');
  }
  if (config.NODE_ENV === 'production') {
    if (origins.some(value => new URL(value).protocol !== 'https:')) {
      throw new Error('Producción requiere APP_ORIGIN HTTPS.');
    }
    if (!['require', 'verify-full'].includes(database.searchParams.get('sslmode') ?? '')) {
      throw new Error('Producción requiere SSL en DATABASE_URL.');
    }
  }
  return { ...config, APP_ORIGIN: appOrigin };
}

export function readDatabaseConfig(env: NodeJS.ProcessEnv = process.env) {
  const databaseUrl = z.string().min(1).parse(env.DATABASE_URL);
  const database = new URL(databaseUrl);
  if (!['postgres:', 'postgresql:'].includes(database.protocol)) {
    throw new Error('DATABASE_URL debe apuntar a PostgreSQL.');
  }
  if (
    env.NODE_ENV === 'production' &&
    !['require', 'verify-full'].includes(database.searchParams.get('sslmode') ?? '')
  ) {
    throw new Error('Producción requiere SSL en DATABASE_URL.');
  }
  return { DATABASE_URL: databaseUrl };
}
