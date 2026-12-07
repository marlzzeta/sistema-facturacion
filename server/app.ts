import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { randomUUID } from 'node:crypto';
import type { Database } from './db/database.js';
import { ApiError } from './errors.js';
import { createUser, deleteUser, listUsers, login, loadSession, logout, renewSession, updateUser } from './auth/service.js';
import { validCsrf } from './auth/crypto.js';
import { listClients, createClient, updateClient } from './clients/service.js';
import { cancelInvoice, listInvoices, createInvoice } from './invoices/service.js';
import { getCompany, getPublicBranding, updateCompany } from './company/service.js';
import { getWorkspace, updateWorkspace } from './workspace/service.js';
import { confirmDrafts, createTemplate, discardDraft, generateDueDrafts, listDrafts, listTemplates, updateTemplate } from './recurring/service.js';
import { clientSchema, companySchema, updateClientSchema, invoiceSchema, confirmDraftsSchema, recurringTemplateSchema, updateRecurringTemplateSchema, loginSchema, newUserSchema, updateUserSchema, updateWorkspaceSchema, type Permission, type SessionUser } from '../shared/contracts.js';

declare module 'fastify' {
  interface FastifyRequest { authUser?: SessionUser; sessionToken?: string; }
}

type AppOptions = { db: Database; appOrigin: string; nodeEnv?: string; secureCookies?: boolean; cronSecret?: string };

const sessionCookie = 'fac_session';
const csrfCookie = 'fac_csrf';

function requirePermission(request: FastifyRequest, permission: Permission): SessionUser {
  if (!request.authUser) throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión requerida');
  if (!request.authUser.permissions.includes(permission)) throw new ApiError(403, 'FORBIDDEN', 'No tienes permisos para esta operación');
  return request.authUser;
}

function requireCsrf(request: FastifyRequest): void {
  const csrf = request.headers['x-csrf-token'];
  const cookieValue = request.cookies[csrfCookie];
  if (typeof csrf !== 'string' || !cookieValue || csrf !== cookieValue || !request.sessionToken || !validCsrf(request.sessionToken, csrf)) throw new ApiError(403, 'CSRF_INVALID', 'Token CSRF inválido');
}

function setSession(reply: FastifyReply, token: string, csrfToken: string, secure: boolean): void {
  reply.setCookie(sessionCookie, token, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 1800 });
  reply.setCookie(csrfCookie, csrfToken, { httpOnly: false, secure, sameSite: 'lax', path: '/', maxAge: 1800 });
}

export async function createApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.nodeEnv === 'production' ? { level: 'warn' } : false, genReqId: () => randomUUID(), bodyLimit: 3 * 1024 * 1024 });
  const secure = options.secureCookies ?? options.nodeEnv === 'production';
  await app.register(cookie);
  await app.register(helmet);
  if (options.nodeEnv !== 'test') {
    await app.register(rateLimit, {
      max: 20,
      timeWindow: '1 minute',
      keyGenerator: (request) => {
        const fwd = request.headers['x-forwarded-for'];
        return (typeof fwd === 'string' ? fwd.split(',')[0].trim() : fwd?.[0]) ?? request.ip ?? 'unknown';
      },
    });
  }

  app.addHook('onRequest', async (request) => {
    const origin = request.headers.origin;
    const allowedOrigins = options.appOrigin.split(',').map(value => value.trim()).filter(Boolean);
    const sameOrigin = request.headers.host && origin === `https://${request.headers.host}`; if (origin && !allowedOrigins.includes(origin) && !sameOrigin) throw new ApiError(403, 'ORIGIN_FORBIDDEN', 'Origen no permitido');
    const token = request.cookies[sessionCookie];
    if (token) {
      const session = await loadSession(options.db, token);
      if (session) { request.authUser = session.session.user; request.sessionToken = token; }
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
    if (error instanceof ZodError) return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Datos inválidos', details: error.flatten() } });
    request.log.error(error as Error);
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Error interno del servidor' } });
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_request, reply) => { await options.db.query('SELECT 1'); return reply.send({ status: 'ready' }); });

  app.get('/api/v1/companies', async (_request, reply) => {
    const result = await options.db.query<{ slug: string; name: string }>(
      'SELECT slug, name FROM companies WHERE active = true ORDER BY name',
    );
    return reply.send({ data: result.rows });
  });

  app.get('/api/v1/branding/:slug', async (request, reply) => {
    const params = request.params as { slug: string };
    return reply.send({ data: await getPublicBranding(options.db, params.slug.toLowerCase()) });
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const input = loginSchema.parse(request.body);
    const result = await login(options.db, input.company, input.username, input.password, request.id);
    setSession(reply, result.token, result.session.csrfToken, secure);
    return reply.send({ user: result.session.user, csrfToken: result.session.csrfToken });
  });

  app.get('/api/v1/auth/session', async (request, reply) => {
    if (!request.authUser) throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión requerida');
    return reply.send({ user: request.authUser, csrfToken: request.cookies[csrfCookie] ?? null });
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    if (request.authUser) { requireCsrf(request); await logout(options.db, request.sessionToken!, request.id); }
    reply.clearCookie(sessionCookie, { path: '/' }); reply.clearCookie(csrfCookie, { path: '/' });
    return reply.send({ ok: true });
  });

  app.post('/api/v1/auth/renew', {
    schema: { response: { 200: { type: 'object', properties: { expiresAt: { type: 'string' }, absoluteExpiresAt: { type: 'string' } }, required: ['expiresAt', 'absoluteExpiresAt'] } } },
  }, async (request, reply) => {
    if (!request.authUser || !request.sessionToken) throw new ApiError(401, 'UNAUTHENTICATED', 'Sesión requerida.');
    requireCsrf(request);
    const result = await renewSession(options.db, request.sessionToken);
    if (!result) throw new ApiError(401, 'SESSION_EXPIRED', 'La sesión ha expirado.');
    setSession(reply, result.token, result.session.csrfToken, secure);
    return reply.send({ expiresAt: result.session.expiresAt, absoluteExpiresAt: result.session.absoluteExpiresAt });
  });

  app.get('/api/v1/users', async (request, reply) => {
    const user = requirePermission(request, 'users:read');
    return reply.send({ data: await listUsers(options.db, user.companyId) });
  });
  app.post('/api/v1/users', async (request, reply) => {
    const user = requirePermission(request, 'users:write'); requireCsrf(request);
    const input = newUserSchema.parse(request.body);
    return reply.code(201).send({ data: await createUser(options.db, user.id, { ...input, companyId: user.companyId }, request.id) });
  });
  app.patch('/api/v1/users/:id', async (request, reply) => {
    const user = requirePermission(request, 'users:write'); requireCsrf(request);
    const params = request.params as { id: string };
    return reply.send({ data: await updateUser(options.db, user.companyId, user.id, params.id, updateUserSchema.parse(request.body), request.id) });
  });
  app.delete('/api/v1/users/:id', async (request, reply) => {
    const user = requirePermission(request, 'users:write'); requireCsrf(request);
    const params = request.params as { id: string };
    return reply.send({ data: await deleteUser(options.db, user.companyId, user.id, params.id, request.id) });
  });

  app.get('/api/v1/workspace', async (request, reply) => {
    const user = requirePermission(request, 'workspace:read');
    return reply.send(await getWorkspace(options.db, user.companyId));
  });
  app.put('/api/v1/workspace', async (request, reply) => {
    const user = requirePermission(request, 'workspace:write'); requireCsrf(request);
    const input = updateWorkspaceSchema.parse(request.body);
    return reply.send(await updateWorkspace(options.db, user.companyId, user.id, input.data, input.version, request.id));
  });

  app.get('/api/v1/company', async (request, reply) => {
    const user = requirePermission(request, 'company:read');
    return reply.send({ data: await getCompany(options.db, user.companyId) });
  });
  app.patch('/api/v1/company', async (request, reply) => {
    const user = requirePermission(request, 'company:write'); requireCsrf(request);
    return reply.send({ data: await updateCompany(options.db, user.companyId, user.id, companySchema.parse(request.body), request.id) });
  });

  app.get('/api/v1/clients', async (request, reply) => {
    const user = requirePermission(request, 'clients:read');
    return reply.send({ data: await listClients(options.db, user.companyId) });
  });
  app.post('/api/v1/clients', async (request, reply) => {
    const user = requirePermission(request, 'clients:write'); requireCsrf(request);
    return reply.code(201).send({ data: await createClient(options.db, user.companyId, user.id, clientSchema.parse(request.body), request.id) });
  });
  app.patch('/api/v1/clients/:id', async (request, reply) => {
    const user = requirePermission(request, 'clients:write'); requireCsrf(request);
    const params = request.params as { id: string };
    const input = updateClientSchema.parse(request.body);
    return reply.send({ data: await updateClient(options.db, user.companyId, user.id, params.id, input.version, input, request.id) });
  });

  app.get('/api/v1/invoices', async (request, reply) => {
    const user = requirePermission(request, 'invoices:read');
    return reply.send({ data: await listInvoices(options.db, user.companyId) });
  });
  app.post('/api/v1/invoices', async (request, reply) => {
    const user = requirePermission(request, 'invoices:write'); requireCsrf(request);
    return reply.code(201).send({ data: await createInvoice(options.db, user.companyId, user.id, invoiceSchema.parse(request.body), request.id) });
  });
  app.patch('/api/v1/invoices/:id/cancel', async (request, reply) => {
    const user = requirePermission(request, 'invoices:write'); requireCsrf(request);
    const params = request.params as { id: string };
    return reply.send({ data: await cancelInvoice(options.db, user.companyId, user.id, params.id, request.id) });
  });

  // ── Facturas recurrentes ───────────────────────────────────────────────────
  app.get('/api/v1/recurring/templates', async (request, reply) => {
    const user = requirePermission(request, 'invoices:read');
    return reply.send({ data: await listTemplates(options.db, user.companyId) });
  });
  app.post('/api/v1/recurring/templates', async (request, reply) => {
    const user = requirePermission(request, 'invoices:write'); requireCsrf(request);
    return reply.code(201).send({ data: await createTemplate(options.db, user.companyId, user.id, recurringTemplateSchema.parse(request.body), request.id) });
  });
  app.patch('/api/v1/recurring/templates/:id', async (request, reply) => {
    const user = requirePermission(request, 'invoices:write'); requireCsrf(request);
    const params = request.params as { id: string };
    return reply.send({ data: await updateTemplate(options.db, user.companyId, user.id, params.id, updateRecurringTemplateSchema.parse(request.body), request.id) });
  });
  app.get('/api/v1/recurring/drafts', async (request, reply) => {
    const user = requirePermission(request, 'invoices:read');
    // Respaldo del proceso diario: al consultar, se generan los borradores que ya tocan.
    await generateDueDrafts(options.db, { companyId: user.companyId, requestId: request.id });
    return reply.send({ data: await listDrafts(options.db, user.companyId) });
  });
  app.post('/api/v1/recurring/drafts/confirm', async (request, reply) => {
    const user = requirePermission(request, 'invoices:write'); requireCsrf(request);
    const input = confirmDraftsSchema.parse(request.body);
    return reply.send({ data: await confirmDrafts(options.db, user.companyId, user.id, input.items, request.id) });
  });
  app.post('/api/v1/recurring/drafts/:id/discard', async (request, reply) => {
    const user = requirePermission(request, 'invoices:write'); requireCsrf(request);
    const params = request.params as { id: string };
    return reply.send({ data: await discardDraft(options.db, user.companyId, user.id, params.id, request.id) });
  });

  // Proceso diario (Vercel Cron). Solo crea borradores: nunca emite facturas ni usa correlativos.
  app.get('/api/v1/cron/recurring-invoices', async (request, reply) => {
    const authorization = request.headers.authorization;
    const userAgent = String(request.headers['user-agent'] ?? '');
    const authorized = options.cronSecret
      ? authorization === `Bearer ${options.cronSecret}`
      : userAgent.startsWith('vercel-cron/');
    if (!authorized) throw new ApiError(401, 'UNAUTHENTICATED', 'No autorizado');
    return reply.send({ data: await generateDueDrafts(options.db, { requestId: request.id }) });
  });

  return app;
}
