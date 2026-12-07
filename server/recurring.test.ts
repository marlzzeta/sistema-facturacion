import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { embeddedDatabase } from './db/embedded';
import { migrate } from './db/migrate';
import { createApp } from './app';
import { hashPassword } from './auth/crypto';
import type { Database } from './db/database';
import { businessToday, generateDueDrafts, scheduledDateFor } from './recurring/service';

const companyId = '00000000-0000-4000-8000-000000000020';
const otherCompanyId = '00000000-0000-4000-8000-000000000030';

describe('facturas recurrentes', () => {
  let db: Database;
  let app: FastifyInstance;
  let cookie = '';
  let csrf = '';
  let clientId = '';
  let templateId = '';

  const headers = () => ({ cookie, 'x-csrf-token': csrf });
  const template = (overrides: Record<string, unknown> = {}) => ({
    clienteId: clientId, establecimientoId: 'est00001', puntoEmisionId: 'pe000001', monedaId: 'mon00001', formaPagoId: 'fp000001',
    diaMes: 1, primerPeriodo: '2026-12', nota: 'Mensualidad',
    lineas: [{ itemId: 'srv00001', cantidad: 1, precio: 1500, descuento: 0, detalle: 'Servicio mensual' }],
    ...overrides,
  });
  const payloadOf = (tpl: Record<string, unknown>) => {
    const payload = { ...tpl };
    for (const key of ['id', 'estado', 'version', 'createdAt', 'updatedAt']) delete payload[key];
    return payload;
  };
  const invoice = (numero: string) => ({ numero, clienteId: clientId, fecha: '2026-12-07', total: '1725.00', estado: 'emitido', payload: { numero, clienteId: clientId, total: 1725 } });

  beforeAll(async () => {
    db = await embeddedDatabase();
    await migrate(db);
    const password = await hashPassword('StrongPassword123!');
    await db.query(`INSERT INTO companies(id, slug, name) VALUES ($1,'rec','Rec'), ($2,'otra','Otra')`, [companyId, otherCompanyId]);
    await db.query(`INSERT INTO users(id, username, display_name, password_hash) VALUES ('00000000-0000-4000-8000-000000000021','admin','Admin',$1)`, [password]);
    await db.query(`INSERT INTO memberships(company_id, user_id, role) VALUES ($1,'00000000-0000-4000-8000-000000000021','administrador')`, [companyId]);
    app = await createApp({ db, appOrigin: 'http://localhost:5173', nodeEnv: 'test', secureCookies: false, cronSecret: 'secreto-de-prueba-123456' });
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { company: 'rec', username: 'admin', password: 'StrongPassword123!' } });
    const setCookie = login.headers['set-cookie'];
    cookie = (Array.isArray(setCookie) ? setCookie : [setCookie ?? '']).map(v => v.split(';', 1)[0]).join('; ');
    csrf = login.json().csrfToken;
    const client = await app.inject({ method: 'POST', url: '/api/v1/clients', headers: headers(), payload: { nombre: 'Cliente Mensual' } });
    clientId = client.json().data.id;
  });

  afterAll(async () => { await app.close(); await db.close(); });

  it('calcula el día programado y usa el último día en meses cortos', () => {
    expect(scheduledDateFor('2027-02', 31)).toBe('2027-02-28');
    expect(scheduledDateFor('2028-02', 30)).toBe('2028-02-29');
    expect(scheduledDateFor('2026-12', 5)).toBe('2026-12-05');
  });

  it('usa la hora de Honduras para decidir el día', () => {
    // 03:00 UTC del 1 de enero aún es 31 de diciembre en Honduras (UTC-6).
    expect(businessToday(new Date('2027-01-01T03:00:00Z'))).toBe('2026-12-31');
    expect(businessToday(new Date('2027-01-01T07:00:00Z'))).toBe('2027-01-01');
  });

  it('crea, lista y valida plantillas', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: headers(), payload: template() });
    expect(created.statusCode).toBe(201);
    templateId = created.json().data.id;
    expect(created.json().data).toMatchObject({ estado: 'activa', version: 1, diaMes: 1, nota: 'Mensualidad' });
    const list = await app.inject({ method: 'GET', url: '/api/v1/recurring/templates', headers: { cookie } });
    expect(list.json().data).toHaveLength(1);
    const invalid = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: headers(), payload: template({ diaMes: 32 }) });
    expect(invalid.statusCode).toBe(400);
    const noLines = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: headers(), payload: template({ lineas: [] }) });
    expect(noLines.statusCode).toBe(400);
    const otherClient = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: headers(), payload: template({ clienteId: '00000000-0000-4000-8000-000000000099' }) });
    expect(otherClient.statusCode).toBe(422);
    const noCsrf = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: { cookie }, payload: template() });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('genera un solo borrador por mes, solo cuando llega el día', async () => {
    const before = await generateDueDrafts(db, { today: '2026-11-30', requestId: 'test' });
    expect(before.created).toBe(0); // antes del primer mes
    const first = await generateDueDrafts(db, { today: '2026-12-01', requestId: 'test' });
    expect(first.created).toBe(1);
    const again = await generateDueDrafts(db, { today: '2026-12-15', requestId: 'test' });
    expect(again.created).toBe(0);
    const result = await db.query<{ period: string; scheduled_date: string }>('SELECT period, scheduled_date::text AS scheduled_date FROM recurring_drafts WHERE template_id=$1', [templateId]);
    expect(result.rows).toEqual([{ period: '2026-12', scheduled_date: '2026-12-01' }]);
  });

  it('las ediciones no cambian un borrador ya generado', async () => {
    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/recurring/templates/${templateId}`, headers: headers(),
      payload: { ...template({ lineas: [{ itemId: 'srv00001', cantidad: 1, precio: 2000, descuento: 0, detalle: '' }] }), estado: 'activa', version: 1 } });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().data.version).toBe(2);
    const drafts = await app.inject({ method: 'GET', url: '/api/v1/recurring/drafts', headers: { cookie } });
    expect(drafts.statusCode).toBe(200);
    const pending = drafts.json().data;
    expect(pending).toHaveLength(1);
    expect(pending[0].plantilla.lineas[0].precio).toBe(1500);
    const stale = await app.inject({ method: 'PATCH', url: `/api/v1/recurring/templates/${templateId}`, headers: headers(), payload: { ...template(), estado: 'activa', version: 1 } });
    expect(stale.statusCode).toBe(409);
  });

  it('confirma borradores creando la factura y no permite confirmar dos veces', async () => {
    const drafts = await app.inject({ method: 'GET', url: '/api/v1/recurring/drafts', headers: { cookie } });
    const draftId = drafts.json().data[0].id;
    const confirmed = await app.inject({ method: 'POST', url: '/api/v1/recurring/drafts/confirm', headers: headers(), payload: { items: [{ draftId, invoice: invoice('001-001-01-00000001') }] } });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data[0].numero).toBe('001-001-01-00000001');
    const invoices = await app.inject({ method: 'GET', url: '/api/v1/invoices', headers: { cookie } });
    expect(invoices.json().data).toHaveLength(1);
    const twice = await app.inject({ method: 'POST', url: '/api/v1/recurring/drafts/confirm', headers: headers(), payload: { items: [{ draftId, invoice: invoice('001-001-01-00000002') }] } });
    expect(twice.statusCode).toBe(409);
    const remaining = await app.inject({ method: 'GET', url: '/api/v1/recurring/drafts', headers: { cookie } });
    expect(remaining.json().data).toHaveLength(0);
  });

  it('si una factura del lote falla, no se confirma ninguna', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: headers(), payload: template({ diaMes: 3 }) });
    const second = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: headers(), payload: template({ diaMes: 4 }) });
    await generateDueDrafts(db, { today: '2026-12-07', requestId: 'test' });
    const drafts = (await app.inject({ method: 'GET', url: '/api/v1/recurring/drafts', headers: { cookie } })).json().data as { id: string; plantillaId: string }[];
    expect(drafts.map(d => d.plantillaId).sort()).toEqual([created.json().data.id, second.json().data.id].sort());
    // El segundo número ya existe: el lote completo se revierte.
    const batch = await app.inject({ method: 'POST', url: '/api/v1/recurring/drafts/confirm', headers: headers(), payload: { items: [
      { draftId: drafts[0].id, invoice: invoice('001-001-01-00000002') },
      { draftId: drafts[1].id, invoice: invoice('001-001-01-00000001') },
    ] } });
    expect(batch.statusCode).toBe(409);
    const invoices = await app.inject({ method: 'GET', url: '/api/v1/invoices', headers: { cookie } });
    expect(invoices.json().data).toHaveLength(1);
    const stillPending = await app.inject({ method: 'GET', url: '/api/v1/recurring/drafts', headers: { cookie } });
    expect(stillPending.json().data).toHaveLength(2);
    // Descartar uno y terminar la otra plantilla deja la bandeja vacía.
    const discard = await app.inject({ method: 'POST', url: `/api/v1/recurring/drafts/${drafts[0].id}/discard`, headers: headers() });
    expect(discard.statusCode).toBe(200);
    const otherTemplate = drafts[1].plantillaId;
    const tpl = (await app.inject({ method: 'GET', url: '/api/v1/recurring/templates', headers: { cookie } })).json().data.find((t: { id: string }) => t.id === otherTemplate);
    const payload = payloadOf(tpl); const version = tpl.version as number;
    const ended = await app.inject({ method: 'PATCH', url: `/api/v1/recurring/templates/${otherTemplate}`, headers: headers(), payload: { ...payload, estado: 'terminada', version } });
    expect(ended.statusCode).toBe(200);
    const empty = await app.inject({ method: 'GET', url: '/api/v1/recurring/drafts', headers: { cookie } });
    expect(empty.json().data).toHaveLength(0);
    const reopen = await app.inject({ method: 'PATCH', url: `/api/v1/recurring/templates/${otherTemplate}`, headers: headers(), payload: { ...payload, estado: 'activa', version: version + 1 } });
    expect(reopen.statusCode).toBe(422);
  });

  it('una plantilla pausada no genera borradores', async () => {
    const tpl = (await app.inject({ method: 'GET', url: '/api/v1/recurring/templates', headers: { cookie } })).json().data.find((t: { id: string }) => t.id === templateId);
    const payload = payloadOf(tpl); const version = tpl.version as number;
    const paused = await app.inject({ method: 'PATCH', url: `/api/v1/recurring/templates/${templateId}`, headers: headers(), payload: { ...payload, estado: 'pausada', version } });
    expect(paused.statusCode).toBe(200);
    const result = await generateDueDrafts(db, { today: '2027-01-02', requestId: 'test' });
    const january = await db.query('SELECT 1 FROM recurring_drafts WHERE template_id=$1 AND period=$2', [templateId, '2027-01']);
    expect(january.rows).toHaveLength(0);
    expect(result.period).toBe('2027-01');
  });

  it('el proceso diario exige autorización', async () => {
    const denied = await app.inject({ method: 'GET', url: '/api/v1/cron/recurring-invoices' });
    expect(denied.statusCode).toBe(401);
    const spoofed = await app.inject({ method: 'GET', url: '/api/v1/cron/recurring-invoices', headers: { 'user-agent': 'vercel-cron/1.0' } });
    expect(spoofed.statusCode).toBe(401); // con secreto configurado, el user-agent no basta
    const allowed = await app.inject({ method: 'GET', url: '/api/v1/cron/recurring-invoices', headers: { authorization: 'Bearer secreto-de-prueba-123456' } });
    expect(allowed.statusCode).toBe(200);
  });

  it('otra empresa no ve plantillas ajenas y el auditor no puede crearlas', async () => {
    const password = await hashPassword('StrongPassword123!');
    await db.query(`INSERT INTO users(id, username, display_name, password_hash) VALUES ('00000000-0000-4000-8000-000000000031','otro','Otro',$1), ('00000000-0000-4000-8000-000000000032','audita','Audita',$1)`, [password]);
    await db.query(`INSERT INTO memberships(company_id, user_id, role) VALUES ($1,'00000000-0000-4000-8000-000000000031','administrador'), ($2,'00000000-0000-4000-8000-000000000032','auditor')`, [otherCompanyId, companyId]);
    const loginAs = async (company: string, username: string) => {
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { company, username, password: 'StrongPassword123!' } });
      const setCookie = login.headers['set-cookie'];
      return { cookie: (Array.isArray(setCookie) ? setCookie : [setCookie ?? '']).map(v => v.split(';', 1)[0]).join('; '), csrf: login.json().csrfToken as string };
    };
    const other = await loginAs('otra', 'otro');
    const list = await app.inject({ method: 'GET', url: '/api/v1/recurring/templates', headers: { cookie: other.cookie } });
    expect(list.json().data).toHaveLength(0);
    const patch = await app.inject({ method: 'PATCH', url: `/api/v1/recurring/templates/${templateId}`, headers: { cookie: other.cookie, 'x-csrf-token': other.csrf }, payload: { ...template(), estado: 'activa', version: 3 } });
    expect(patch.statusCode).toBe(404);
    const auditor = await loginAs('rec', 'audita');
    const denied = await app.inject({ method: 'POST', url: '/api/v1/recurring/templates', headers: { cookie: auditor.cookie, 'x-csrf-token': auditor.csrf }, payload: template() });
    expect(denied.statusCode).toBe(403);
  });
});
